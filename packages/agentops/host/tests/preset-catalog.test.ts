import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'

import { createPresetCatalogTool, type PresetCatalogSource } from '../src/preset-catalog.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'agentops-preset-catalog-'))
  const agents = join(root, 'agents')
  const skills = join(root, 'skills')
  mkdirSync(agents, { recursive: true })
  mkdirSync(join(skills, 'system-ops-guide'), { recursive: true })
  writeFileSync(join(skills, 'system-ops-guide', 'SKILL.md'), '---\nname: system-ops-guide\ndescription: route\n---\n')
  writeFileSync(join(agents, 'system_ops.yaml'), [
    'agent_id: system_ops',
    'display_name: 系统运维',
    'domain: system_ops',
    'description: CRM/OA account operations',
    'model: auto',
    'required_skills: [system-ops-guide]',
    'knowledge_bases: [system_ops_kb]',
    'permissions:',
    '  allowed_tools: [read_skill, query_kb]',
    '  denied_tools: []',
  ].join('\n'))
  return { root, agents, skills, disabled: join(root, 'skills-disabled.json') }
}

function source(): PresetCatalogSource {
  return {
    list: async () => [
      { id: 'manager', name: '小辰同学', description: 'dispatch', hidden: false },
      { id: 'system_ops', name: '系统运维', description: 'CRM/OA account operations', hidden: false },
      { id: 'performance_evaluator', name: '评估器', description: 'hidden', hidden: true },
    ],
    readDocument: async id => ({ agentPreset: id, description: 'declared' }),
  }
}

void test('list omits hidden presets and reports dependency readiness', async () => {
  const f = fixture()
  try {
    const tool = createPresetCatalogTool(source(), { agentDir: f.agents, skillsDir: f.skills, disabledSkillsFile: f.disabled })
    const value = await tool.execute({ action: 'list' }, {} as never) as { presets: { id: string; readiness: string }[] }
    assert.deepEqual(value.presets.map(row => row.id).sort(), ['manager', 'system_ops'])
    assert.equal(value.presets.find(row => row.id === 'system_ops')?.readiness, 'ready')
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

void test('read returns bounded routing metadata, not the full prompt', async () => {
  const f = fixture()
  try {
    const tool = createPresetCatalogTool(source(), { agentDir: f.agents, skillsDir: f.skills, disabledSkillsFile: f.disabled })
    const value = await tool.execute({ action: 'read', agent_preset: 'system_ops' }, {} as never) as {
      presets: { allowedTools: string[]; knowledgeBases: string[]; dependencyStatus: { state: string }[]; systemPromptSummary: string }[]
    }
    assert.deepEqual(value.presets[0]?.allowedTools, ['read_skill', 'query_kb'])
    assert.deepEqual(value.presets[0]?.knowledgeBases, ['system_ops_kb'])
    assert.equal(value.presets[0]?.dependencyStatus[0]?.state, 'ready')
    assert.equal(value.presets[0]?.systemPromptSummary, 'declared')
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

void test('hidden preset and missing id are rejected', async () => {
  const f = fixture()
  try {
    const tool = createPresetCatalogTool(source(), { agentDir: f.agents, skillsDir: f.skills, disabledSkillsFile: f.disabled })
    await assert.rejects(() => tool.execute({ action: 'read', agent_preset: 'performance_evaluator' }, {} as never), /not visible/)
    await assert.rejects(() => tool.execute({ action: 'read' }, {} as never), /required/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

void test('missing or disabled Skill marks the preset broken', async () => {
  const f = fixture()
  try {
    writeFileSync(f.disabled, JSON.stringify({ skills: ['system-ops-guide'] }))
    const tool = createPresetCatalogTool(source(), { agentDir: f.agents, skillsDir: f.skills, disabledSkillsFile: f.disabled })
    const value = await tool.execute({ action: 'list' }, {} as never) as { presets: { id: string; readiness: string }[] }
    assert.equal(value.presets.find(row => row.id === 'system_ops')?.readiness, 'broken')
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})
void test('全部内置 Skill 的 front matter 可解析且 name 与目录一致', () => {
  const skillsDir = fileURLToPath(new URL('../../skills/', import.meta.url))
  for (const name of readdirSync(skillsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)) {
    const text = readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8')
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
    assert.ok(match, `${name}: missing front matter`)
    const frontmatter = load(match[1] ?? '') as { name?: unknown }
    assert.equal(frontmatter.name, name)
  }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadBindingSeed, seedEvaluationBindings } from '../src/bindings.ts'
import { loadStandards } from '../src/standards.ts'
import { SqliteEvaluationStore } from '../src/store.ts'

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))
const standardsDir = join(repoRoot, 'agentops', 'evaluation', 'standards')

void test('日志巡检工作流有独立评估标准和版本化绑定', () => {
  const standard = loadStandards(standardsDir).find(item => item.id === 'log-patrol')
  assert.ok(standard)
  assert.equal(standard.version, 1)
  assert.equal(standard.taskFamily, 'log-patrol')
  assert.deepEqual(standard.variants[0]?.steps.map(step => step.actionId), [
    'scan', 'analyze', 'report', 'notify',
  ])

  const seed = loadBindingSeed(join(repoRoot, 'agentops', 'evaluation', 'bindings.yaml'))
  assert.ok(seed.some(binding =>
    binding.subjectKind === 'workflow'
    && binding.subjectId === 'log-patrol'
    && binding.standardId === 'log-patrol'
    && binding.standardVersion === 1))

  const store = new SqliteEvaluationStore(':memory:')
  try {
    seedEvaluationBindings(store, standardsDir)
    assert.equal(store.getBinding('workflow', 'log-patrol')?.standardId, 'log-patrol')
    assert.equal(store.getBinding('workflow', 'crm-ops-workflow'), null)
  } finally {
    store.close()
  }
})

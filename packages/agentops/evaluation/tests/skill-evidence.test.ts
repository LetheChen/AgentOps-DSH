import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

import { evaluateSkillInvocation } from '../src/evaluate.ts'
import { resolveInvocationStandard } from '../src/relay.ts'
import { readSkillInvocationEvidence } from '../src/skill-evidence.ts'
import type { SkillSessionSnapshot } from '../src/relay.ts'
import { parseEvaluationStandard } from '../src/standards.ts'
import { SqliteEvaluationStore } from '../src/store.ts'
import type { AgentInvocationRecord } from '../src/types.ts'

const STANDARD = `
id: crm-user-password-reset
version: 1
taskFamily: crm-user-password-reset
appliesToAgents: [system_ops]
skillKeywords: [重置密码]
skillEvidence:
  version: 1
  ignoredToolNames: [list_pages, take_snapshot]
  mappings:
    - toolName: web_login_fill
      actionId: login
    - toolName: fill_form
      actionId: locate-user
    - toolName: click
      actionId: reset-password
      contextContains: 重置
    - toolName: click
      actionId: verify
      contextContains: 登录
variants:
  - id: cold
    default: true
    steps:
      - actionId: login
        baselineMs: 1000
      - actionId: locate-user
        baselineMs: 1000
      - actionId: reset-password
        baselineMs: 2000
      - actionId: verify
        baselineMs: 1000
`

const invocation: AgentInvocationRecord = {
  invocationId: 'run-skill-1',
  runId: 'run-skill-1',
  childSessionId: 'child-1',
  parentSessionId: 'parent-1',
  agentId: 'system_ops',
  label: 'CRM密码重置',
  mode: 'skill',
  stopReason: 'completed',
  startedAt: '2026-12-11T00:00:00.000Z',
  finishedAt: '2026-12-11T00:00:08.000Z',
}

function event(type: string, time: number, data: Readonly<Record<string, unknown>>): SessionEvent {
  return { type, seq: SessionSeq(time), time, data, surfaceOp: 'append' } as SessionEvent
}

function call(callId: string, name: string, time: number, args: Readonly<Record<string, unknown>> = {}): SessionEvent {
  return event('tool/call', time, { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) })
}

function result(callId: string, time: number, text: string, isError = false): SessionEvent {
  return event('tool/result', time, {
    turn: 1,
    step: 1,
    message: {
      id: `message-${callId}`,
      role: 'tool',
      source: { kind: 'tool', callId },
      toolCallId: callId,
      content: [{ type: 'text', text }],
      isError,
    },
  })
}

function snapshot(events: readonly SessionEvent[]): SkillSessionSnapshot {
  return {
    session: {
      id: SessionId('child-1'),
      createdAt: Date.parse('2026-12-11T00:00:00.000Z'),
      parentSession: SessionId('parent-1'),
      agentPreset: 'system_ops',
      origin: 'subagent',
      version: 4,
      isSeeded: false,
    },
    events: [...events],
  }
}

void test('工具调用与结果按 callId 配对，并生成带耗时的业务动作', () => {
  const standard = parseEvaluationStandard(STANDARD)
  const evidence = readSkillInvocationEvidence(invocation, snapshot([
    call('c1', 'mcp__chrome-devtools-mcp__web_login_fill', 1_000),
    result('c1', 2_000, 'filled'),
    call('c2', 'mcp__chrome-devtools-mcp__fill_form', 2_100, { elements: [{ uid: 'u1', value: 'zhangsan' }] }),
    result('c2', 3_100, 'filled'),
    call('c3', 'mcp__chrome-devtools-mcp__click', 3_200, { uid: 'u2' }),
    result('c3', 5_200, 'Successfully clicked 重置密码'),
    call('c4', 'mcp__chrome-devtools-mcp__click', 5_300, { uid: 'u3' }),
    result('c4', 6_300, 'Successfully clicked 登录验证'),
  ]), standard)

  assert.deepEqual(evidence.actions.map(action => action.actionId), ['login', 'locate-user', 'reset-password', 'verify'])
  assert.deepEqual(evidence.actions.map(action => action.durationMs), [1_000, 1_000, 2_000, 1_000])
  assert.deepEqual(evidence.unresolvedToolNames, [])
  const record = evaluateSkillInvocation(standard, invocation, evidence)
  assert.equal(record.status, 'scored')
  assert.equal(record.resultStatus, 'verified')
  assert.equal(record.invocationId, invocation.invocationId)
})

void test('未声明映射的工具进入 unresolved，不伪装成缺失步骤', () => {
  const standard = parseEvaluationStandard(STANDARD)
  const evidence = readSkillInvocationEvidence(invocation, snapshot([
    call('c1', 'mcp__chrome-devtools-mcp__web_login_fill', 1_000),
    result('c1', 2_000, 'filled'),
    call('c2', 'mcp__chrome-devtools-mcp__unknown_business_tool', 2_100),
    result('c2', 2_500, 'ok'),
  ]), standard)
  assert.deepEqual(evidence.unresolvedToolNames, ['unknown_business_tool'])
  const record = evaluateSkillInvocation(standard, invocation, evidence)
  assert.ok(record.findings.some(item => item.code === 'unresolved_tool_evidence'))
})

void test('Skill 加载失败归为依赖故障，不生成 Agent 低分', () => {
  const standard = parseEvaluationStandard(STANDARD)
  const evidence = readSkillInvocationEvidence(invocation, snapshot([
    call('c1', 'read_skill', 1_000, { name: 'system-ops-guide' }),
    result('c1', 1_100, 'skill "system-ops-guide" is unknown or no longer available', true),
  ]), standard)
  assert.match(evidence.dependencyFailure ?? '', /system-ops-guide/)
  const record = evaluateSkillInvocation(standard, invocation, evidence)
  assert.equal(record.status, 'blocked_dependency')
  assert.equal(record.failureAttribution, 'dependency_failure')
  assert.equal(record.scores.overall, null)
})

void test('只有结果没有调用时不能伪造完成动作', () => {
  const standard = parseEvaluationStandard(STANDARD)
  const evidence = readSkillInvocationEvidence(invocation, snapshot([
    result('orphan', 2_000, 'Successfully clicked 重置密码'),
  ]), standard)
  assert.deepEqual(evidence.actions, [])
  assert.deepEqual(evidence.unresolvedToolNames, [])
})

void test('工具调用缺少结果时进入证据不足而不是伪造 Agent 失败', () => {
  const standard = parseEvaluationStandard(STANDARD)
  const evidence = readSkillInvocationEvidence(invocation, snapshot([
    call('c1', 'mcp__chrome-devtools-mcp__web_login_fill', 1_000),
    result('c1', 2_000, 'filled'),
    call('c2', 'mcp__chrome-devtools-mcp__fill_form', 2_100),
  ]), standard)
  assert.equal(evidence.actions[1]?.status, 'skipped')
  assert.equal(evidence.actions[1]?.evidenceComplete, false)
  const record = evaluateSkillInvocation(standard, invocation, evidence)
  assert.equal(record.status, 'insufficient_evidence')
  assert.equal(record.failureAttribution, 'evidence_gap')
  assert.equal(record.scores.overall, null)
})

void test('同一 Agent 的多个 Skill 标准只按标签唯一匹配', () => {
  const store = new SqliteEvaluationStore(':memory:')
  const reset = parseEvaluationStandard(STANDARD.replace('skillKeywords: [重置密码]', 'skillKeywords: [密码重置]'))
  const create = parseEvaluationStandard(STANDARD
    .replaceAll('crm-user-password-reset', 'crm-user-create')
    .replace('skillKeywords: [重置密码]', 'skillKeywords: [创建用户]'))
  store.upsertBinding({
    subjectKind: 'agent', subjectId: 'system_ops', scopeKey: 'crm-user-password-reset',
    standardId: reset.id, standardVersion: reset.version,
  })
  store.upsertBinding({
    subjectKind: 'agent', subjectId: 'system_ops', scopeKey: 'crm-user-create',
    standardId: create.id, standardVersion: create.version,
  })
  assert.equal(resolveInvocationStandard(store, [reset, create], invocation).standard?.id, 'crm-user-password-reset')
  const ambiguous = resolveInvocationStandard(store, [reset, create], {
    ...invocation, label: 'CRM 用户操作',
  })
  assert.equal(ambiguous.standard, undefined)
  assert.match(ambiguous.error, /no unique Skill standard/)
  store.close()
})

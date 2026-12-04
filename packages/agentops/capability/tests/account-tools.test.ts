import assert from 'node:assert/strict'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'

import * as accountTools from '../src/account-tools.ts'
import { CapabilityError } from '../src/errors.ts'
import { BUILTIN_CAPABILITIES } from '../src/catalog.ts'
import type { CapabilityRuntime } from '../src/types.ts'

function runtime(overrides: Partial<CapabilityRuntime> = {}): CapabilityRuntime {
  return {
    agentPreset: 'manager',
    capabilityId: 'account-host',
    instanceId: 'web-login',
    name: 'Web login',
    config: {
      login_url: 'https://oa.example.com/login',
      username: 'zhangsan',
    },
    accessPolicy: {},
    secret: 'web-password',
    credentialGeneration: 'gen-1',
    ...overrides,
  }
}

interface RegisteredTool {
  readonly name: string
  execute(args: Record<string, unknown>, exec?: Record<string, unknown>): Promise<Record<string, unknown>>
}

async function mountTool(
  account: CapabilityRuntime,
  browserResults: readonly { isError: boolean; content: readonly { type: string; text?: string }[] }[],
  resolve: (agentPreset: string, capabilityId: string, requested?: string) => CapabilityRuntime = () => account,
): Promise<{ tool: RegisteredTool; calls: { name: string; arguments: Record<string, unknown> }[]; resolved: string[] }> {
  const ctx = new Context()
  const registered: RegisteredTool[] = []
  const calls: { name: string; arguments: Record<string, unknown> }[] = []
  const resolved: string[] = []
  await ctx.plugin({
    name: 'account-host-test',
    inject: [],
    apply: (c) => {
      c.reflect.provide('tools', {
        get: () => ({}),
        register: (tool: RegisteredTool) => { registered.push(tool) },
        execute: async (input: { calls: readonly { name: string; arguments: string }[] }) => {
          const call = input.calls[0]
          if (call === undefined) throw new Error('missing browser call')
          calls.push({ name: call.name, arguments: JSON.parse(call.arguments) as Record<string, unknown> })
          const result = browserResults[calls.length - 1]
          if (result === undefined) throw new Error('missing browser result')
          return { results: [{ callId: 'call', result }], additionalContexts: [], concluded: false }
        },
      })
      c.reflect.provide('capabilityRuntime', {
        resolve: (agentPreset: string, capabilityId: string, requested?: string) => {
          resolved.push(requested ?? '')
          return resolve(agentPreset, capabilityId, requested)
        },
        resolveSet: () => ({ configured: true, runtimes: [account] }),
      })
    },
  })
  await ctx.plugin(accountTools, { agentPreset: 'manager' })
  const tool = registered[0]
  if (tool === undefined) throw new Error('account tool was not registered')
  return { tool, calls, resolved }
}

void test('account-host is a standalone browser capability with only login URL, account, and sealed password', () => {
  const capability = BUILTIN_CAPABILITIES.find(item => item.capabilityId === 'account-host')
  assert.ok(capability)
  assert.equal(capability.name, '账号托管')
  assert.deepEqual(capability.transports, ['browser'])
  assert.deepEqual(capability.configSchema.map(field => field.key), ['login_url', 'username', 'secret'])
  assert.equal(capability.configSchema.find(field => field.key === 'secret')?.label, '密码')
})

void test('web_login_fill selects the same-origin page and sends its pageId with sealed credentials', async () => {
  const { tool, calls } = await mountTool(runtime(), [
    {
      isError: false,
      content: [{
        type: 'text',
        text: ['## Pages', '5: 辰安科技协同办公系统 (https://oa.example.com/seeyon/main.do?admin=true) [selected]', '9: Other (https://other.example.com/)'].join('\n'),
      }],
    },
    { isError: false, content: [{ type: 'text', text: 'Successfully filled out the form' }] },
  ])
  const result = await tool.execute(
    { account_input_uid: '5_2', password_input_uid: '5_3', login_url: 'https://oa.example.com/login' },
    { agent: { id: 'agent' }, signal: AbortSignal.timeout(1000) },
  )
  assert.equal(result.ok, true)
  assert.equal(result.filled, true)
  assert.equal(calls[0]?.name, 'mcp__chrome-devtools-mcp__list_pages')
  assert.deepEqual(calls[0]?.arguments, {})
  assert.equal(calls[1]?.name, 'mcp__chrome-devtools-mcp__fill_form')
  assert.deepEqual(calls[1]?.arguments, {
    pageId: 5,
    includeSnapshot: false,
    elements: [
      { uid: '5_2', value: 'zhangsan' },
      { uid: '5_3', value: 'web-password' },
    ],
  })
  assert.equal(JSON.stringify(result).includes('web-password'), false)
})

void test('web_login_fill refuses when no page matches the configured login origin', async () => {
  const { tool, calls } = await mountTool(runtime(), [
    {
      isError: false,
      content: [{
        type: 'text',
        text: ['## Pages', '5: Other (https://attacker.example/login) [selected]'].join('\n'),
      }],
    },
  ])
  const result = await tool.execute(
    { account_input_uid: 'u1', password_input_uid: 'u2', login_url: 'https://oa.example.com/login' },
    { agent: { id: 'agent' }, signal: AbortSignal.timeout(1000) },
  )
  assert.equal(result.ok, false)
  assert.match(String(result.note), /同源/)
  assert.equal(calls.length, 1)
  assert.equal(JSON.stringify(calls).includes('web-password'), false)
})

void test('web_login_fill does not guess between multiple same-origin pages', async () => {
  const { tool, calls } = await mountTool(runtime(), [
    {
      isError: false,
      content: [{
        type: 'text',
        text: ['## Pages', '5: Login (https://oa.example.com/login)', '9: Home (https://oa.example.com/home)'].join('\n'),
      }],
    },
  ])
  const result = await tool.execute(
    { account_input_uid: 'u1', password_input_uid: 'u2', login_url: 'https://oa.example.com/login' },
    { agent: { id: 'agent' }, signal: AbortSignal.timeout(1000) },
  )
  assert.equal(result.ok, false)
  assert.match(String(result.note), /唯一可选/)
  assert.equal(calls.length, 1)
})


void test('web_login_fill forwards the account selector so OA and CRM can be distinguished', async () => {
  const { tool, resolved } = await mountTool(runtime(), [
    {
      isError: false,
      content: [{ type: 'text', text: ['## Pages', '5: Login (https://oa.example.com/login) [selected]'].join('\n') }],
    },
    { isError: false, content: [{ type: 'text', text: 'Successfully filled out the form' }] },
  ])
  const result = await tool.execute(
    { account: 'CRM系统', account_input_uid: 'u1', password_input_uid: 'u2', login_url: 'https://oa.example.com/login' },
    { agent: { id: 'agent' }, signal: AbortSignal.timeout(1000) },
  )
  assert.equal(result.ok, true)
  assert.deepEqual(resolved, ['CRM系统'])
})

void test('web_login_fill lists bound account instances when selection is ambiguous', async () => {
  const { tool } = await mountTool(
    runtime(),
    [],
    () => { throw new CapabilityError('CAPABILITY_BINDING_AMBIGUOUS', 'multiple account-host instances') },
  )
  const result = await tool.execute(
    { account_input_uid: 'u1', password_input_uid: 'u2', login_url: 'https://oa.example.com/login' },
    { agent: { id: 'agent' }, signal: AbortSignal.timeout(1000) },
  )
  assert.equal(result.ok, false)
  assert.match(String(result.note), /多个实例/)
  assert.match(String(result.note), /Web login/)
})

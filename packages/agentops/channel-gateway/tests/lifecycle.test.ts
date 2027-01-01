import assert from 'node:assert/strict'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import type { ChannelSession } from '@agentops/dsh-capability'

import { ChannelSessionService } from '../src/session.ts'

function channel(status: ChannelSession['status']): ChannelSession {
  return {
    id: 'channel_a',
    channelInstanceId: 'feishu_personal',
    platform: 'feishu',
    externalChatId: 'oc_a',
    externalThreadId: '',
    externalConversationKey: '["oc_a",""]',
    sessionId: 'session-a',
    agentPresetSnapshot: 'manager',
    title: null,
    status,
    lastActiveAt: '2026-11-29T00:00:00.000Z',
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z',
  }
}

const input = {
  channel: channel('creating'),
  workspacePath: 'C:/workspace/manager',
  title: 'Manager channel',
  permissionPreset: 'standard',
}

void test('reuses a live Agent without resuming it', async () => {
  const ctx = new Context()
  const live = { id: 'session-a', session: {}, followup() {} }
  let resumes = 0
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'test', model: 'test' }) } as never)
  ctx.provide('agents', {
    get: () => live,
    resume: async () => { resumes += 1; throw new Error('unexpected resume') },
    create: async () => { throw new Error('unexpected create') },
  } as never)
  ctx.provide('agentPresets', { resolve: async () => ({ id: 'manager' }), mount: async () => undefined } as never)
  ctx.provide('permissionPresets', { resolve: () => ({}), set() {} } as never)
  ctx.provide('sessionTitle', { rename() {}, get: () => undefined } as never)
  ctx.provide('workspaceRegistry', { archivedSessionIds: [], unarchiveSession: async () => undefined } as never)
  try {
    const service = new ChannelSessionService(ctx)
    assert.equal(await service.ensure(input), live)
    assert.equal(resumes, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})

void test('resumes a cold ready Session, mounts its preset, and owns the handle', async () => {
  const ctx = new Context()
  const agent = { id: 'session-a', session: {}, followup() {} }
  let disposed = 0
  let mounted: string | undefined
  let resumeOptions: { setup: (agentCtx: object) => Promise<void> } | undefined
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'test', model: 'test' }) } as never)
  ctx.provide('agents', {
    get: () => undefined,
    resume: async (options: typeof resumeOptions) => {
      resumeOptions = options
      return { agent, dispose: async () => { disposed += 1 } }
    },
    create: async () => { throw new Error('unexpected create') },
  } as never)
  ctx.provide('agentPresets', {
    resolve: async () => ({ id: 'manager' }),
    mount: async (_agentCtx: object, id: string) => { mounted = id },
  } as never)
  ctx.provide('permissionPresets', { resolve: () => ({}), set() {} } as never)
  ctx.provide('sessionTitle', { rename() {}, get: () => undefined } as never)
  ctx.provide('workspaceRegistry', { archivedSessionIds: [], unarchiveSession: async () => undefined } as never)
  try {
    const service = new ChannelSessionService(ctx)
    assert.equal(await service.ensure({ ...input, channel: channel('ready') }), agent)
    await resumeOptions?.setup({})
    assert.equal(mounted, 'manager')
    await ctx.fiber.dispose()
    assert.equal(disposed, 1)
  } finally {
    await ctx.fiber.dispose()
  }
})

void test('creates, mounts, attaches, titles, and permissions a new Session', async () => {
  const ctx = new Context()
  const agent = { id: 'session-a', session: {}, followup() {} }
  const attached: string[] = []
  const permissions: string[] = []
  const titles: string[] = []
  let mounted: string | undefined
  let disposed = 0
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'test', model: 'test' }) } as never)
  ctx.provide('agents', {
    get: () => undefined,
    resume: async () => { throw new Error('unexpected resume') },
    create: async (options: { setup: (agentCtx: object) => Promise<void> }) => {
      await options.setup({})
      return { agent, dispose: async () => { disposed += 1 } }
    },
  } as never)
  ctx.provide('agentPresets', {
    resolve: async () => ({ id: 'manager' }),
    mount: async (_agentCtx: object, id: string) => { mounted = id },
  } as never)
  ctx.provide('permissionPresets', {
    resolve: () => ({}),
    set: (_session: object, name: string) => { permissions.push(name) },
  } as never)
  ctx.provide('sessionTitle', { rename: (_session: object, title: string) => { titles.push(title) } } as never)
  ctx.provide('workspaceRegistry', {
    archivedSessionIds: [],
    unarchiveSession: async () => undefined,
    create: async () => ({
      path: 'C:/workspace/manager',
      attachSession: async (id: string) => { attached.push(id) },
    }),
  } as never)
  try {
    const service = new ChannelSessionService(ctx)
    assert.equal(await service.ensure(input), agent)
    assert.equal(mounted, 'manager')
    assert.deepEqual(attached, ['session-a'])
    assert.deepEqual(permissions, ['standard'])
    assert.deepEqual(titles, ['Manager channel'])
    await ctx.fiber.dispose()
    assert.equal(disposed, 1)
  } finally {
    await ctx.fiber.dispose()
  }
})

void test('reports whether the Workspace archive owns a Session', () => {
  const ctx = new Context()
  ctx.provide('workspaceRegistry', { archivedSessionIds: ['session-a'] } as never)
  try {
    const service = new ChannelSessionService(ctx)
    assert.equal(service.isArchived('session-a'), true)
    assert.equal(service.isArchived('session-b'), false)
  } finally {
    void ctx.fiber.dispose()
  }
})

void test('creates a Session without the optional workspaceRegistry service', async () => {
  const ctx = new Context()
  const agent = { id: 'session-a', session: {}, followup() {} }
  const permissions: string[] = []
  let mounted: string | undefined
  let createMeta: { cwd?: string } | undefined
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'test', model: 'test' }) } as never)
  ctx.provide('agents', {
    get: () => undefined,
    resume: async () => { throw new Error('unexpected resume') },
    create: async (options: { meta: { cwd?: string }; setup: (agentCtx: object) => Promise<void> }) => {
      createMeta = options.meta
      await options.setup({})
      return { agent, dispose: async () => undefined }
    },
  } as never)
  ctx.provide('agentPresets', {
    resolve: async () => ({ id: 'manager' }),
    mount: async (_agentCtx: object, id: string) => { mounted = id },
  } as never)
  ctx.provide('permissionPresets', {
    resolve: () => ({}),
    set: (_session: object, name: string) => { permissions.push(name) },
  } as never)
  ctx.provide('sessionTitle', { rename() {}, get: () => undefined } as never)
  try {
    const service = new ChannelSessionService(ctx)
    assert.equal(await service.ensure(input), agent)
    assert.equal(mounted, 'manager')
    assert.equal(createMeta?.cwd, 'C:/workspace/manager')
    assert.deepEqual(permissions, ['standard'])
    assert.equal(service.isArchived('session-a'), false)
  } finally {
    await ctx.fiber.dispose()
  }
})

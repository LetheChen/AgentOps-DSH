/**
 * Host-side bridge from one durable channel conversation to one DSH Agent.
 *
 * The bridge owns only Agents it creates or resumes. A live Agent already in
 * `ctx.agents` is reused and must not be resumed again.
 *
 * @module @agentops/dsh-channel-gateway/session
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-workspace'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'

import type { ChannelInbound, ChannelSession } from '@agentops/dsh-capability'
import './source.ts'

/** Inputs for creating or resuming the Agent behind one channel session. */
export interface ChannelSessionEnsureInput {
  readonly channel: ChannelSession
  readonly workspacePath: string
  readonly title: string
  readonly permissionPreset: string
  readonly agentOptions?: AgentOptions
}

/** Inputs for one inbound text submission. */
export interface ChannelSubmissionInput extends ChannelSessionEnsureInput {
  readonly inbound: ChannelInbound
  readonly text: string
}

/**
 * Build the durable user message for one channel request.
 * @param channel - external conversation and Session binding.
 * @param inbound - durable platform delivery.
 * @param text - normalized user-visible text.
 * @returns a user message carrying the channel source metadata.
 */
export function channelUserMessage(
  channel: ChannelSession,
  inbound: Pick<ChannelInbound, 'externalUserId' | 'platformMessageId'>,
  text: string,
): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'channel',
      form: 'request',
      platform: channel.platform,
      channelInstanceId: channel.channelInstanceId,
      externalChatId: channel.externalChatId,
      externalThreadId: channel.externalThreadId,
      externalUserId: inbound.externalUserId,
      externalMessageId: inbound.platformMessageId,
    },
  })
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    channelSessions: ChannelSessionService
  }
}

/** Root-owned channel session service shared by platform adapters. */
export class ChannelSessionService extends Service {
  static inject = ['agents', 'agentDefaultModel', 'agentPresets', 'permissionPresets', 'sessionTitle']

  readonly #handles = new Map<string, AgentHandle>()
  readonly #ensuring = new Map<string, Promise<Agent>>()

  /**
   * @param ctx - Host context carrying Agent, preset, permission and title services.
   */
  constructor(ctx: Context) {
    super(ctx, 'channelSessions')
    ctx.effect(() => () => this.dispose(), 'channelSessions.lifecycle()')
  }

  /**
   * Resolve a live Agent, resume a cold Session, or create a new Session.
   * @param input - channel binding, workspace and Agent composition.
   * @returns the live Agent that owns the channel conversation.
   */
  async ensure(input: ChannelSessionEnsureInput): Promise<Agent> {
    const key = input.channel.sessionId
    const pending = this.#ensuring.get(key)
    if (pending !== undefined) return pending
    const operation = this.#ensureOnce(input).finally(() => {
      this.#ensuring.delete(key)
    })
    this.#ensuring.set(key, operation)
    return operation
  }

  /**
   * Keep one live Session native title in sync with the channel conversation title.
   * @param agent - live Agent whose Session owns the title.
   * @param title - desired display title.
   */
  #syncTitle(agent: Agent, title: string): void {
    const current = this.ctx.sessionTitle.get(agent.session)?.title
    if (current !== title) this.ctx.sessionTitle.rename(agent.session, title)
  }

  /**
   * Whether the Workspace archive owns this Session.
   * @param sessionId - Session bound to the external conversation.
   * @returns true when the Session is archived.
   */
  isArchived(sessionId: string): boolean {
    return this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(SessionId(sessionId)) ?? false
  }


  async #ensureOnce(input: ChannelSessionEnsureInput): Promise<Agent> {
    const sessionId = SessionId(input.channel.sessionId)
    const live = this.ctx.agents.get(sessionId)
    if (live !== undefined) {
      this.#syncTitle(live, input.title)
      return live
    }

    this.ctx.permissionPresets.resolve(input.permissionPreset)
    const preset = await this.ctx.agentPresets.resolve(input.channel.agentPresetSnapshot)
    const agentOptions = input.agentOptions ?? this.ctx.agentDefaultModel.currentSelection()
    if (input.channel.status === 'ready') {
      const handle = await this.ctx.agents.resume({
        resumeSessionId: sessionId,
        agentOptions,
        setup: async (agentCtx) => {
          await this.ctx.agentPresets.mount(agentCtx, preset.id)
        },
      })
      this.#handles.set(String(handle.agent.id), handle)
      this.#syncTitle(handle.agent, input.title)
      return handle.agent
    }

    // workspaceRegistry is an optional host service: a profile without it still
    // activates the gateway and creates the Session at workspacePath directly.
    const workspaceRegistry = this.ctx.get('workspaceRegistry')
    const workspace = await workspaceRegistry?.create(input.workspacePath, input.title)
    const handle = await this.ctx.agents.create({
      sessionId,
      meta: { cwd: workspace === undefined ? input.workspacePath : workspace.path, agentPreset: preset.id },
      agentOptions,
      setup: async (agentCtx) => {
        await this.ctx.agentPresets.mount(agentCtx, preset.id)
      },
    })
    let attached = false
    try {
      if (workspace !== undefined) {
        await workspace.attachSession(handle.agent.id)
        attached = true
      }
      this.ctx.permissionPresets.set(handle.agent.session, input.permissionPreset)
      this.ctx.sessionTitle.rename(handle.agent.session, input.title)
      this.#handles.set(String(handle.agent.id), handle)
      return handle.agent
    } catch (error) {
      if (attached && workspace !== undefined) {
        try {
          await workspace.detachSession(handle.agent.id)
        } catch (rollbackError) {
          this.ctx.logger.warn(`channel Session workspace detach failed for ${handle.agent.id}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
        }
      }
      await handle.dispose().catch(() => undefined)
      throw error
    }
  }

  /**
   * Submit one normalized channel text as the next Agent turn.
   * @param input - channel, inbound delivery, workspace and message text.
   * @returns the Agent that accepted the message.
   */
  async submit(input: ChannelSubmissionInput): Promise<Agent> {
    const agent = await this.ensure(input)
    agent.followup(channelUserMessage(input.channel, input.inbound, input.text))
    return agent
  }

  /**
   * Stop and drain every Agent handle owned by this bridge.
   * @returns completion after all owned handles settle.
   */
  async dispose(): Promise<void> {
    const handles = [...this.#handles.values()]
    this.#handles.clear()
    await Promise.allSettled(handles.map(handle => handle.dispose()))
  }
}

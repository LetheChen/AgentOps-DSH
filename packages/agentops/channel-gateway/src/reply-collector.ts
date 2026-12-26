/**
 * Correlates channel-origin Session events with outbound reply rows and live
 * streaming card updates.
 *
 * A platform acknowledgement never waits for the Agent. This observer turns
 * the eventual assistant text and turn boundary into a durable channel outbox
 * delivery, which a separate worker sends with retry and dead-letter state.
 * When a streaming transport is available, intermediate assistant text is
 * pushed into one live card while the turn runs.
 *
 * @module @agentops/dsh-channel-gateway/reply-collector
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { CapabilityStore, ChannelInbound, ChannelSession, ChannelTurn } from '@agentops/dsh-capability'

import type { ChannelInstanceResolver, ChannelStreamTransport } from './outbox.ts'
import type { WeComAiBotService } from './wecom-aibot-ws.ts'
import './source.ts'

interface StreamState {
  text: string
  messageId: string | null
  timer: NodeJS.Timeout | null
  flushing: boolean
  lastFlushAt: number
  failed: boolean
}

interface ActiveTurn {
  readonly turn: number
  readonly channelTurns: ChannelTurn[]
  readonly channelSession: ChannelSession | null
  readonly text: string[]
  readonly stream: StreamState
  sawChannelInput: boolean
  sawDirectUserInput: boolean
  sawUserMessage: boolean
}

const STREAM_FLUSH_INTERVAL_MS = 800

function assistantText(content: readonly { readonly type: string; readonly text?: string }[]): string {
  return content
    .filter(block => block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')
    .map(block => block.text?.trim() ?? '')
    .join('\n\n')
}

/** Session-event observer that owns turn completion, outbox creation, and live streaming. */
export class ChannelReplyCollector {
  readonly #store: CapabilityStore
  readonly #runtime: ChannelInstanceResolver | undefined
  readonly #stream: ChannelStreamTransport | undefined
  readonly #aibot: WeComAiBotService | undefined
  readonly #active = new Map<string, ActiveTurn>()

  /**
   * @param ctx - host context whose lifetime owns the observer.
   * @param store - shared capability control-plane store.
   * @param runtime - optional decrypted channel instance resolver enabling streaming.
   * @param stream - optional streaming card transport.
   */
  constructor(
    ctx: Context,
    store: CapabilityStore,
    runtime?: ChannelInstanceResolver,
    stream?: ChannelStreamTransport,
    aibot?: WeComAiBotService,
  ) {
    this.#store = store
    this.#runtime = runtime
    this.#stream = stream
    this.#aibot = aibot
    ctx.effect(() => ctx.on('session/event', (session, event) => {
      try {
        this.#observe(session, event)
      } catch (error: unknown) {
        ctx.logger.warn('channel reply collection failed for Session ' + session.id + ': ' + (error instanceof Error ? error.message : String(error)))
      }
    }), 'agentops-channel-gateway: reply collector')
    ctx.effect(() => ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      try {
        this.#observeStream(agent.session.id, frame)
      } catch (error: unknown) {
        ctx.logger.warn('channel stream collection failed for Session ' + agent.session.id + ': ' + (error instanceof Error ? error.message : String(error)))
      }
    }, { global: true }), 'agentops-channel-gateway: reply stream')
    ctx.effect(() => ctx.on('session/disposed', (session) => {
      const state = this.#active.get(session.id)
      if (state !== undefined && state.stream.timer !== null) clearTimeout(state.stream.timer)
      this.#active.delete(session.id)
    }), 'agentops-channel-gateway: reply collector cleanup')
  }

  #observe(session: Session, event: SessionEvent): void {
    switch (event.type) {
      case 'turn/start':
        this.#active.set(session.id, {
          turn: event.data.turn,
          channelTurns: [],
          channelSession: this.#store.getChannelSessionBySessionId(session.id),
          text: [],
          stream: { text: '', messageId: null, timer: null, flushing: false, lastFlushAt: 0, failed: false },
          sawChannelInput: false,
          sawDirectUserInput: false,
          sawUserMessage: false,
        })
        return
      case 'user/message': {
        const state = this.#active.get(session.id)
        if (state === undefined) return
        state.sawUserMessage = true
        if (event.data.source.kind === 'user') {
          state.sawDirectUserInput = true
          return
        }
        if (event.data.source.kind !== 'channel') return
        state.sawChannelInput = true
        const inbound = this.#store.getChannelInboundByPlatformMessage(
          event.data.source.channelInstanceId,
          event.data.source.externalMessageId,
        )
        if (inbound === null) return
        const saved = this.#store.saveChannelTurn({
          inboundId: inbound.id,
          sessionId: session.id,
          turn: state.turn,
        })
        if (!state.channelTurns.some(turn => turn.inboundId === saved.inboundId)) state.channelTurns.push(saved)
        return
      }
      case 'assistant/message': {
        const state = this.#active.get(session.id)
        if (state === undefined || state.turn !== event.data.turn) return
        const text = assistantText(event.data.message.content)
        if (text !== '') state.text.push(text)
        return
      }
      case 'turn/end': {
        const state = this.#active.get(session.id)
        if (state === undefined || state.turn !== event.data.turn) return
        this.#active.delete(session.id)
        this.#finish(session, state, event)
        return
      }
      default:
        return
    }
  }

  #finish(session: Session, state: ActiveTurn, event: SessionEvent & { type: 'turn/end' }): void {
    if (state.stream.timer !== null) clearTimeout(state.stream.timer)
    const succeeded = event.data.reason.kind === 'completed' || event.data.reason.kind === 'max-tokens'
    const status = succeeded ? 'completed' : 'failed'
    for (const turn of state.channelTurns) {
      this.#store.completeChannelTurn(turn.inboundId, status)
      this.#store.setChannelInboundStatus(turn.inboundId, succeeded ? 'done' : 'failed')
    }
    const first = state.channelTurns[0]
    let resolved: ChannelInbound | null = null
    if (first !== undefined) {
      resolved = this.#store.getChannelInboundById(first.inboundId)
    } else if (state.channelSession !== null
      && state.sawUserMessage
      && !state.sawChannelInput
      && !state.sawDirectUserInput) {
      resolved = this.#store.getLatestChannelInboundBySession(session.id)
    }
    if (resolved === null) return
    const inbound = resolved
    let text = state.text.join('\n\n').trim()
    if (text === '' && !succeeded) text = 'Agent 处理失败，请稍后重试。'
    if (text === '') return
    if (first !== undefined) {
      const messageId = state.stream.messageId
      if (messageId !== null && !state.stream.failed) {
        const fallback = (): void => { this.#enqueueFinal(session, state, inbound, text, succeeded) }
        void this.#flushFinal(inbound, messageId, text, fallback)
        return
      }
    }
    this.#enqueueFinal(session, state, inbound, text, succeeded)
  }

  #enqueueFinal(session: Session, state: ActiveTurn, inbound: ChannelInbound, text: string, succeeded: boolean): void {
    this.#store.enqueueChannelOutbox({
      inboundId: inbound.id,
      sessionId: session.id,
      turn: state.turn,
      replyKey: session.id + ':final:' + String(state.turn) + ':' + inbound.id,
      platformMessageId: inbound.platformMessageId,
      replyKind: succeeded ? 'final' : 'error',
      payload: { text },
    })
  }

  async #flushFinal(inbound: ChannelInbound, messageId: string, text: string, fallback: () => void): Promise<void> {
    if (messageId.startsWith('aibot:')) {
      const streamId = messageId.slice('aibot:'.length)
      const replier = this.#aibot?.replier(inbound.platformMessageId, streamId)
      if (replier !== undefined) {
        try {
          await replier.stream('', text, true)
          return
        } catch {
          fallback()
          return
        }
      }
      fallback()
      return
    }
    const runtime = this.#runtime?.resolveChannelInstance(inbound.channelInstanceId)
    const stream = this.#stream
    if (runtime === undefined || stream === undefined) {
      fallback()
      return
    }
    try {
      await stream.updateCard(runtime, messageId, text)
    } catch {
      fallback()
    }
  }

  #observeStream(sessionId: string, frame: AssistantStreamFrame): void {
    if (this.#stream === undefined || this.#runtime === undefined) return
    if (frame.type !== 'chunk') return
    if (frame.chunk.type !== 'text-delta') return
    const state = this.#active.get(sessionId)
    if (state === undefined || state.channelTurns.length === 0) return
    state.stream.text += frame.chunk.text
    this.#scheduleFlush(sessionId, state)
  }

  #scheduleFlush(sessionId: string, state: ActiveTurn): void {
    if (state.stream.failed || state.stream.timer !== null) return
    const delay = Math.max(0, STREAM_FLUSH_INTERVAL_MS - (Date.now() - state.stream.lastFlushAt))
    state.stream.timer = setTimeout(() => {
      state.stream.timer = null
      void this.#flushStream(sessionId, state)
    }, delay)
    state.stream.timer.unref()
  }

  async #flushStream(sessionId: string, state: ActiveTurn): Promise<void> {
    if (state.stream.flushing || state.stream.failed) return
    if (this.#active.get(sessionId) !== state) return
    const first = state.channelTurns[0]
    if (first === undefined) return
    const inbound = this.#store.getChannelInboundById(first.inboundId)
    if (inbound === null) return
    const markdown = state.stream.text.trim()
    if (markdown === '') return
    const streamId = sessionId + ':' + String(state.turn)
    const aibot = this.#aibot?.replier(inbound.platformMessageId, streamId)
    if (aibot !== undefined) {
      state.stream.flushing = true
      state.stream.lastFlushAt = Date.now()
      try {
        await aibot.stream('', markdown, false)
        state.stream.messageId = 'aibot:' + streamId
      } catch {
        state.stream.failed = true
      } finally {
        state.stream.flushing = false
      }
      return
    }
    const runtime = this.#runtime?.resolveChannelInstance(inbound.channelInstanceId)
    const stream = this.#stream
    if (runtime === undefined || stream === undefined) return
    state.stream.flushing = true
    state.stream.lastFlushAt = Date.now()
    try {
      if (state.stream.messageId === null) {
        const id = await stream.sendCard(runtime, inbound.externalChatId, inbound.platformMessageId, markdown)
        state.stream.messageId = id === '' ? null : id
      } else {
        await stream.updateCard(runtime, state.stream.messageId, markdown)
      }
    } catch {
      state.stream.failed = true
    } finally {
      state.stream.flushing = false
    }
  }
}

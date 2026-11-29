/**
 * Correlates channel-origin Session events with outbound reply rows.
 *
 * A platform acknowledgement never waits for the Agent. This observer turns
 * the eventual assistant text and turn boundary into a durable channel outbox
 * delivery, which a separate worker sends with retry and dead-letter state.
 *
 * @module @agentops/dsh-channel-gateway/reply-collector
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { CapabilityStore, ChannelTurn } from '@agentops/dsh-capability'

import './source.ts'

interface ActiveTurn {
  readonly turn: number
  readonly channelTurns: ChannelTurn[]
  readonly text: string[]
}

function assistantText(content: readonly { readonly type: string; readonly text?: string }[]): string {
  return content
    .filter(block => block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')
    .map(block => block.text?.trim() ?? '')
    .join('\n\n')
}

/** Session-event observer that owns turn completion and outbox creation. */
export class ChannelReplyCollector {
  readonly #store: CapabilityStore
  readonly #active = new Map<string, ActiveTurn>()

  /**
   * @param ctx - host context whose lifetime owns the observer.
   * @param store - shared capability control-plane store.
   */
  constructor(ctx: Context, store: CapabilityStore) {
    this.#store = store
    ctx.effect(() => ctx.on('session/event', (session, event) => {
      try {
        this.#observe(session, event)
      } catch (error: unknown) {
        ctx.logger.warn(`channel reply collection failed for Session ${session.id}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }), 'agentops-channel-gateway: reply collector')
    ctx.effect(() => ctx.on('session/disposed', (session) => {
      this.#active.delete(session.id)
    }), 'agentops-channel-gateway: reply collector cleanup')
  }

  #observe(session: Session, event: SessionEvent): void {
    switch (event.type) {
      case 'turn/start':
        this.#active.set(session.id, { turn: event.data.turn, channelTurns: [], text: [] })
        return
      case 'user/message': {
        if (event.data.source.kind !== 'channel') return
        const state = this.#active.get(session.id)
        if (state === undefined) return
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
        if (state.channelTurns.length === 0) return
        const text = assistantText(event.data.message.content)
        if (text !== '') state.text.push(text)
        return
      }
      case 'turn/end': {
        const state = this.#active.get(session.id)
        if (state === undefined || state.turn !== event.data.turn) return
        this.#active.delete(session.id)
        if (state.channelTurns.length === 0) return
        const succeeded = event.data.reason.kind === 'completed' || event.data.reason.kind === 'max-tokens'
        const status = succeeded ? 'completed' : 'failed'
        for (const turn of state.channelTurns) {
          this.#store.completeChannelTurn(turn.inboundId, status)
          this.#store.setChannelInboundStatus(turn.inboundId, succeeded ? 'done' : 'failed')
        }
        let text = state.text.join('\n\n').trim()
        if (text === '' && !succeeded) text = 'Agent 处理失败，请稍后重试。'
        if (text === '') return
        const first = state.channelTurns[0]
        if (first === undefined) return
        const inbound = this.#store.getChannelInboundById(first.inboundId)
        if (inbound === null) return
        this.#store.enqueueChannelOutbox({
          inboundId: first.inboundId,
          sessionId: session.id,
          turn: state.turn,
          replyKey: `${session.id}:${state.turn}:final:${first.inboundId}`,
          platformMessageId: inbound.platformMessageId,
          replyKind: succeeded ? 'final' : 'error',
          payload: { text },
        })
        return
      }
      default:
        return
    }
  }
}

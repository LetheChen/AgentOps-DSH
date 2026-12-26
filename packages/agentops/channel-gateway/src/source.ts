/** Message-source vocabulary for inbound channel conversations. */

import type { ChannelPlatform } from '@agentops/dsh-capability'
import type { ContextSnapshotSection } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** One human request admitted through an external IM channel. */
    channel: {
      readonly kind: 'channel'
      readonly form: 'request'
      readonly platform: ChannelPlatform
      readonly channelInstanceId: string
      readonly externalChatId: string
      readonly externalThreadId: string
      readonly externalUserId: string
      readonly externalMessageId: string
    }

    /**
     * Durable, model-visible facts about the external conversation bound to
     * one DSH Session. A later snapshot from this producer supersedes an
     * earlier one.
     */
    'channel-context': {
      readonly kind: 'channel-context'
      readonly form: 'snapshot'
      readonly sections: readonly ContextSnapshotSection[]
      readonly channelInstanceId: string
      readonly platform: ChannelPlatform
      readonly externalChatId: string
      readonly externalThreadId: string
      readonly externalUserId: string | null
    }
  }
}

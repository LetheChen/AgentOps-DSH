/** Message-source vocabulary for inbound channel conversations. */

import type { ChannelPlatform } from '@agentops/dsh-capability'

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
  }
}

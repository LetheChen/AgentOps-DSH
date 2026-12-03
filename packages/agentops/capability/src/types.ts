/**
 * Capability-center domain types.
 *
 * @module @agentops/dsh-capability/types
 */

/** Lifecycle of one connector instance. */
export type InstanceStatus = 'enabled' | 'disabled' | 'error'

/** Runtime protocols a capability can expose. */
export type CapabilityTransport = 'rest' | 'mcp' | 'cli' | 'webhook' | 'oauth' | 'skill' | 'browser' | 'websocket'

/** One form field declared by a capability definition. */
export interface CapabilityConfigField {
  readonly key: string
  readonly type: 'string' | 'number' | 'boolean' | 'array' | 'select'
  readonly label: string
  readonly required: boolean
  readonly placeholder?: string
  readonly description?: string
  readonly options?: readonly string[]
  readonly default?: unknown
}

/** A platform capability available to connector instances. */
export interface CapabilityDefinition {
  readonly capabilityId: string
  readonly name: string
  readonly category: string
  readonly provider: string
  readonly description: string
  readonly transports: readonly CapabilityTransport[]
  readonly configSchema: readonly CapabilityConfigField[]
  readonly riskLevel: 'low' | 'medium' | 'high'
  readonly authorizationCapabilityId: string
  readonly supportsInstances: boolean
  readonly credentialRequired: boolean
}

/** One tool or declared interface exposed by the capability center. */
export interface CapabilityToolView {
  readonly toolId: string
  readonly displayName: string
  readonly description: string
  readonly capabilityId: string
  readonly capabilityTransport: CapabilityTransport
  readonly authorizationCapabilityId: string
  readonly requiresCapabilityInstance: boolean
  readonly handlerModule: string
  readonly handlerFunction: string
  readonly allowedDomains: readonly string[]
  readonly allowedAgents: readonly string[]
  readonly deniedAgents: readonly string[]
  readonly runtimeAvailable: boolean
  readonly runtimeNote: string
  readonly declarationKind: 'runtime_tool' | 'interface'
}

/** The browser-safe representation of one instance. */
export interface IntegrationInstanceView {
  readonly instanceId: string
  readonly capabilityId: string
  readonly name: string
  readonly config: Readonly<Record<string, unknown>>
  readonly accessPolicy: Readonly<Record<string, unknown>>
  readonly credentialConfigured: boolean
  readonly credentialGeneration: string
  readonly status: InstanceStatus
  readonly lastTestStatus: 'succeeded' | 'failed' | null
  readonly lastTestAt: string | null
  readonly lastTestError: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

/** One authorized instance for an Agent preset. */
export interface CapabilityBinding {
  readonly agentPreset: string
  readonly capabilityId: string
  readonly instanceId: string
  readonly enabled: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

/** Input for creating or replacing an instance. */
export interface InstanceInput {
  readonly instanceId?: string
  readonly capabilityId: string
  readonly name: string
  readonly config: Readonly<Record<string, unknown>>
  readonly accessPolicy?: Readonly<Record<string, unknown>>
  readonly status?: InstanceStatus
  readonly secret?: string
}

/** The runtime data a resolved tool call may receive. */
export interface CapabilityRuntime {
  readonly agentPreset: string
  readonly capabilityId: string
  readonly instanceId: string
  readonly name: string
  readonly config: Readonly<Record<string, unknown>>
  readonly accessPolicy: Readonly<Record<string, unknown>>
  readonly secret: string | null
  /**
   * The revision stamp of the stored credential. A token minted from an older
   * generation is not reused after the credential rotates.
   */
  readonly credentialGeneration: string
}

/** Stable capability error codes. */
export type CapabilityErrorCode =
  | 'CAPABILITY_BINDING_MISSING'
  | 'CAPABILITY_BINDING_AMBIGUOUS'
  | 'CAPABILITY_INSTANCE_UNAVAILABLE'
  | 'CAPABILITY_INSTANCE_MISMATCH'
  | 'CAPABILITY_CONFIG_INVALID'
  | 'CREDENTIAL_UNAVAILABLE'
  | 'CREDENTIAL_DECRYPT_FAILED'
  | 'CAPABILITY_AUTH_INVALID'
  | 'TOKEN_ACQUISITION_FAILED'
  | 'TOKEN_INVALID'
  | 'CAPABILITY_HTTP_FAILED'
  | 'CAPABILITY_RESPONSE_INVALID'
  | 'CAPABILITY_IDENTITY_UNBOUND'

/** Supported inbound bot platforms for a channel instance. */
export type ChannelPlatform = 'feishu' | 'wecom'

/** Feishu event delivery transport. */
export type FeishuSubscriptionMode = 'websocket' | 'webhook'

/** Deployment policy for one bot-to-preset binding. */
export type ChannelDeploymentMode = 'personal' | 'trusted_group'

/** Lifecycle of one external conversation mapping. */
export type ChannelSessionStatus = 'creating' | 'ready' | 'archived' | 'error'

/** Processing lifecycle of one inbound platform delivery. */
export type ChannelInboundStatus = 'received' | 'processing' | 'done' | 'failed'

/** Lifecycle of one inbound delivery's agent turn. */
export type ChannelTurnStatus = 'open' | 'completed' | 'failed'

/** Delivery lifecycle of one outbound channel reply. */
export type ChannelOutboxStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'dead'

/** Capability ids that accept inbound platform events. */
export type ChannelCapabilityId = 'feishu-im' | 'wecom-app' | 'wecom-aibot'

/** Decrypted host-only runtime data for one inbound bot instance. */
export interface ChannelInstanceRuntime {
  readonly instanceId: string
  readonly capabilityId: ChannelCapabilityId
  readonly name: string
  readonly config: Readonly<Record<string, unknown>>
  readonly secret: string | null
  readonly credentialGeneration: string
}

/** One platform application identity mapped to a capability instance. */
export interface ChannelAppIdentity {
  readonly platform: ChannelPlatform
  readonly externalAppId: string
  readonly channelInstanceId: string
  readonly installationGeneration: number
  readonly createdAt: string
  readonly updatedAt: string
}

/** One bot instance's routing and deployment policy. */
export interface BotBinding {
  readonly channelInstanceId: string
  readonly agentPreset: string
  readonly permissionPreset: string
  readonly workspacePath: string
  readonly deploymentMode: ChannelDeploymentMode
  readonly ownerExternalUserId: string | null
  readonly allowedChatIds: readonly string[]
  readonly enabled: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

/** One external conversation mapped to one DSH Session. */
export interface ChannelSession {
  readonly id: string
  readonly channelInstanceId: string
  readonly platform: ChannelPlatform
  readonly externalChatId: string
  readonly externalThreadId: string
  readonly externalConversationKey: string
  readonly sessionId: string
  readonly agentPresetSnapshot: string
  readonly title: string | null
  readonly status: ChannelSessionStatus
  readonly lastActiveAt: string
  readonly createdAt: string
  readonly updatedAt: string
}

/** One durable inbound platform event. */
export interface ChannelInbound {
  readonly id: string
  readonly channelInstanceId: string
  readonly platformEventId: string
  readonly platformMessageId: string
  readonly externalChatId: string
  readonly externalThreadId: string
  readonly externalUserId: string
  readonly source: Readonly<Record<string, unknown>>
  readonly status: ChannelInboundStatus
  readonly createdAt: string
  readonly updatedAt: string
}

/** One persisted association between an inbound delivery and an Agent turn. */
export interface ChannelTurn {
  readonly id: string
  readonly inboundId: string
  readonly sessionId: string
  readonly turn: number
  readonly status: ChannelTurnStatus
  readonly createdAt: string
  readonly completedAt: string | null
}

/** One outbound reply delivery owned by the channel gateway. */
export interface ChannelOutbox {
  readonly id: string
  readonly inboundId: string
  readonly sessionId: string
  readonly turn: number
  readonly replyKey: string
  readonly platformMessageId: string
  readonly replyKind: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly status: ChannelOutboxStatus
  readonly attemptCount: number
  readonly nextAttemptAt: string
  readonly leaseUntil: string | null
  readonly lastError: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly sentAt: string | null
}

/** Input for registering one platform application identity. */
export interface ChannelAppIdentityInput {
  readonly platform: ChannelPlatform
  readonly externalAppId: string
  readonly channelInstanceId: string
  readonly installationGeneration?: number
}

/** Input for creating or replacing one bot-to-preset binding. */
export interface BotBindingInput {
  readonly channelInstanceId: string
  readonly agentPreset: string
  readonly permissionPreset: string
  readonly workspacePath: string
  readonly deploymentMode: ChannelDeploymentMode
  readonly ownerExternalUserId?: string | null
  readonly allowedChatIds?: readonly string[]
  readonly enabled?: boolean
}

/** Input for resolving or creating one external-conversation Session binding. */
export interface ChannelSessionInput {
  readonly id?: string
  readonly channelInstanceId: string
  readonly platform: ChannelPlatform
  readonly externalChatId: string
  readonly externalThreadId: string
  readonly externalConversationKey: string
  readonly sessionId: string
  readonly agentPresetSnapshot: string
  readonly title?: string
  readonly status?: ChannelSessionStatus
}

/** Result of an idempotent inbound insertion. */
export interface ChannelInboundInsertResult {
  readonly row: ChannelInbound
  readonly duplicate: boolean
}

/** Input for inserting one durable inbound event. */
export interface ChannelInboundInput {
  readonly id?: string
  readonly channelInstanceId: string
  readonly platformEventId: string
  readonly platformMessageId: string
  readonly externalChatId: string
  readonly externalThreadId: string
  readonly externalUserId: string
  readonly source: Readonly<Record<string, unknown>>
}

/** Input for persisting one inbound delivery to Agent turn association. */
export interface ChannelTurnInput {
  readonly id?: string
  readonly inboundId: string
  readonly sessionId: string
  readonly turn: number
}

/** Input for enqueueing one outbound channel reply. */
export interface ChannelOutboxInput {
  readonly id?: string
  readonly inboundId: string
  readonly sessionId: string
  readonly turn: number
  readonly replyKey: string
  readonly platformMessageId: string
  readonly replyKind: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly nextAttemptAt?: string
}

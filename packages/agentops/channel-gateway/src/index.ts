/** Root plugin for the AgentOps channel session bridge. */

export { apply, Config, inject, name, type Config as ChannelGatewayConfig } from './dsh.ts'
export * from './credentials.ts'
export * from './feishu.ts'
export * from './feishu-ws.ts'
export * from './http.ts'
export * from './ingress.ts'
export * from './outbox.ts'
export * from './reply-collector.ts'
export * from './session.ts'
export * from './source.ts'
export * from './wecom.ts'

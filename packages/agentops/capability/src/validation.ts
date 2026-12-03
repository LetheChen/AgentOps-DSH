/**
 * Non-secret instance configuration validation, mirroring the original AgentOps
 * `application/capability_validation.py` rules.
 *
 * Storage used to accept any JSON object, so a mistyped webhook host or a
 * malformed endpoint only failed at send time. Validation runs before the
 * transaction and reports the offending field by name.
 *
 * @module @agentops/dsh-capability/validation
 */

import { parseAuthSpec } from './auth.ts'
import type { CapabilityDefinition } from './types.ts'

/** One rejected configuration, shaped like the store's configuration errors. */
export class CapabilityConfigValidationError extends Error {
  /** Stable error code shared with the HTTP layer. */
  readonly code = 'CAPABILITY_CONFIG_INVALID'

  /**
   * @param message - operator-facing reason naming the offending field.
   */
  constructor(message: string) {
    super(message)
    this.name = 'CapabilityConfigValidationError'
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}


/**
 * Split one host into the hostname the operator meant, rejecting anything that
 * is really a URL or a path.
 * @param raw - the configured `webhook_host` value.
 * @param field - schema field used in the failure message.
 * @returns the normalized hostname.
 */
function webhookHost(raw: unknown, field: string): string {
  const host = text(raw)
  if (host === '') throw new CapabilityConfigValidationError(`${field} 必填：请填写 Webhook 主机名，例如 qyapi.weixin.qq.com`)
  if (host.includes('://')) {
    throw new CapabilityConfigValidationError(`${field} 只填主机名，不要带协议；完整 Webhook URL 请写入加密凭证`)
  }
  if (/[/?#]/.test(host)) {
    throw new CapabilityConfigValidationError(`${field} 只填主机名，不要带路径；完整 Webhook URL 请写入加密凭证`)
  }
  if (host.includes(' ')) throw new CapabilityConfigValidationError(`${field} 不能包含空格`)
  if (!/^[A-Za-z0-9.-]+$/.test(host)) {
    throw new CapabilityConfigValidationError(`${field} 不是合法主机名：${host}`)
  }
  return host.toLowerCase()
}

/**
 * Validate the timeout field shared by the message connectors.
 * @param value - configured seconds.
 * @returns the clamped timeout, or undefined when unset.
 */
function timeoutSeconds(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string'
      ? Number.parseInt(value, 10)
      : Number.NaN
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 30) {
    throw new CapabilityConfigValidationError('超时时间必须是 1–30 秒之间的整数')
  }
  return Math.trunc(parsed)
}

/**
 * Normalize one array-valued field into a trimmed string list.
 * @param value - configured value, either a list or a comma-separated string.
 * @returns the normalized values.
 */
function stringList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const result: string[] = []
  for (const item of raw) {
    const entry = text(item)
    if (entry !== '' && !result.includes(entry)) result.push(entry)
  }
  return result
}

/** Engines this build can actually connect to. */
const DATABASE_ENGINES = new Set(['mysql', 'pg', 'postgres', 'postgresql', 'sqlite'])

const FEISHU_DOCS_DEFAULT_BASE_URL = 'https://open.feishu.cn'
const FEISHU_DOCS_API_HOSTS = new Set(['open.feishu.cn', 'open.larksuite.com'])

/**
 * Resolve the official Feishu or Lark API origin for a docs instance.
 *
 * The app secret is sent to this origin when minting a tenant token, so a
 * configured URL may not redirect that credential to an arbitrary host.
 * @param value - configured API address, or an empty value for Feishu.
 * @returns the canonical HTTPS origin without a trailing slash.
 */
export function resolveFeishuDocsBaseUrl(value: unknown): string {
  const raw = text(value) || FEISHU_DOCS_DEFAULT_BASE_URL
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new CapabilityConfigValidationError('飞书 API 地址必须是合法 URL')
  }
  if (parsed.protocol !== 'https:') {
    throw new CapabilityConfigValidationError('飞书 API 地址必须使用 https://')
  }
  if (!FEISHU_DOCS_API_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new CapabilityConfigValidationError('飞书 API 地址仅支持 open.feishu.cn 或 open.larksuite.com')
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== ''
    || (parsed.pathname !== '' && parsed.pathname !== '/') || parsed.search !== '' || parsed.hash !== '') {
    throw new CapabilityConfigValidationError('飞书 API 地址只能填写官方 HTTPS 主机，不能包含路径、端口或查询参数')
  }
  return parsed.origin
}

function requiredText(config: Readonly<Record<string, unknown>>, key: string, label: string): string {
  const value = text(config[key])
  if (value === '') throw new CapabilityConfigValidationError(`${label} 必填`)
  return value
}

function databasePort(config: Readonly<Record<string, unknown>>, engine: string): number {
  const raw = config.port
  if (raw === undefined || raw === null || raw === '') return engine === 'sqlite' ? 0 : engine === 'mysql' ? 3306 : 5432
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw, 10) : Number.NaN
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new CapabilityConfigValidationError('端口必须是 1–65535 之间的整数')
  }
  return parsed
}
/**
 * Validate one capability's non-secret configuration.
 *
 * Capabilities without a declared rule are returned unchanged: the centre must
 * not reject a connector it does not yet model.
 * @param capability - the capability definition being instantiated.
 * @param config - the submitted non-secret configuration.
 * @returns the normalized configuration to persist.
 */
export function validateInstanceConfig(
  capability: CapabilityDefinition,
  config: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...config }

  // Every schema field marked required must be present; this catches a request
  // that bypasses the form without inventing per-capability rules.
  if (capability.capabilityId === 'feishu-bot' || capability.capabilityId === 'wecom') {
    normalized.webhook_host = webhookHost(config.webhook_host, 'Webhook 主机')
    const timeout = timeoutSeconds(config.timeout_seconds)
    if (timeout === undefined) delete normalized.timeout_seconds
    else normalized.timeout_seconds = timeout
    if (capability.capabilityId === 'wecom') {
      const mentions = stringList(config.mentions)
      if (mentions.length === 0) delete normalized.mentions
      else normalized.mentions = mentions
    } else {
      delete normalized.mentions
    }
  }


  if (capability.capabilityId === 'feishu-docs') {
    normalized.app_id = requiredText(config, 'app_id', 'App ID')
    normalized.base_url = resolveFeishuDocsBaseUrl(config.base_url)
    delete normalized.app_secret
  }

  if (capability.capabilityId === 'feishu-im') {
    normalized.app_id = requiredText(config, 'app_id', 'App ID')
    normalized.base_url = resolveFeishuDocsBaseUrl(config.base_url)
    const transport = text(config.transport) || 'websocket'
    if (transport !== 'websocket' && transport !== 'webhook') {
      throw new CapabilityConfigValidationError('飞书事件订阅方式仅支持 websocket 或 webhook')
    }
    normalized.transport = transport
    delete normalized.app_secret
  }

  if (capability.capabilityId === 'wecom-app') {
    normalized.corp_id = requiredText(config, 'corp_id', '企业 ID')
    normalized.agent_id = requiredText(config, 'agent_id', '应用 Agent ID')
  }

  if (capability.capabilityId === 'account-host') {
    const loginUrl = requiredText(config, 'login_url', '登录地址')
    let parsed: URL
    try {
      parsed = new URL(loginUrl)
    } catch {
      throw new CapabilityConfigValidationError('登录地址必须是合法 URL')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new CapabilityConfigValidationError('登录地址必须使用 http:// 或 https://')
    }
    if (parsed.username !== '' || parsed.password !== '') {
      throw new CapabilityConfigValidationError('登录地址不能包含用户名或密码')
    }
    normalized.login_url = parsed.toString()
    normalized.username = requiredText(config, 'username', '账号')
  }

  if (capability.capabilityId === 'oa') {
    const baseUrl = requiredText(config, 'base_url', 'OA 地址')
    let parsed: URL
    try {
      parsed = new URL(baseUrl)
    } catch {
      throw new CapabilityConfigValidationError('OA 地址必须是合法 URL')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new CapabilityConfigValidationError('OA 地址必须使用 http:// 或 https://')
    }
    normalized.base_url = baseUrl.replace(/\/+$/, '')
    normalized.username = requiredText(config, 'username', 'REST 服务账号')
    normalized.login_name = text(config.login_name)
    normalized.member_code = text(config.member_code)
    normalized.member_id = text(config.member_id)
    if (normalized.member_code === '' && normalized.member_id === '') {
      throw new CapabilityConfigValidationError('人员编码或成员 ID 至少填写一个；待办/已办查询需要可寻址的人员身份')
    }
    if (config.auth === undefined || config.auth === null
      || (typeof config.auth === 'string' && config.auth.trim() === '')) {
      throw new CapabilityConfigValidationError('认证配置 JSON 必填：致远 OA 需要声明 token 获取接口')
    }
    let auth
    try {
      auth = parseAuthSpec(config.auth)
    } catch (error) {
      throw new CapabilityConfigValidationError(error instanceof Error ? error.message : String(error))
    }
    if (auth.type !== 'token-endpoint') {
      throw new CapabilityConfigValidationError('致远 OA 认证配置必须使用 token-endpoint')
    }
    if (!auth.invalidTokenValues.includes('-1')) {
      throw new CapabilityConfigValidationError('致远 OA 的 token_invalid_values 必须包含 -1')
    }
    for (const [name, param] of Object.entries(auth.tokenParams)) {
      if (param.source.startsWith('config.')) {
        const key = param.source.slice('config.'.length)
        if (text(config[key]) === '') {
          throw new CapabilityConfigValidationError(`token 参数 ${name} 需要实例配置 ${key}`)
        }
      }
      if (param.source === 'subject.memberCode' && text(config.member_code) === '') {
        throw new CapabilityConfigValidationError(`token 参数 ${name} 需要人员编码`)
      }
      if (param.source === 'subject.memberId' && text(config.member_id) === '') {
        throw new CapabilityConfigValidationError(`token 参数 ${name} 需要成员 ID`)
      }
      if (param.source === 'subject.loginName' && text(config.login_name) === '') {
        throw new CapabilityConfigValidationError(`token 参数 ${name} 需要绑定登录名`)
      }
    }
    normalized.auth = config.auth
  }

  if (capability.capabilityId === 'database') {
    const engine = text(config.engine).toLowerCase() || 'mysql'
    if (!DATABASE_ENGINES.has(engine)) {
      throw new CapabilityConfigValidationError(`数据库引擎必须是 mysql / pg / sqlite 之一，收到 ${engine}`)
    }
    const normalizedEngine = engine === 'postgres' || engine === 'postgresql' ? 'pg' : engine
    normalized.engine = normalizedEngine === 'pg' ? 'postgres' : normalizedEngine
    normalized.host = requiredText(config, 'host', '主机')
    if (normalizedEngine === 'sqlite') {
      normalized.port = 0
      delete normalized.username
      delete normalized.database
    } else {
      normalized.username = requiredText(config, 'username', '用户名')
      normalized.database = requiredText(config, 'database', '数据库')
      normalized.port = databasePort(config, normalizedEngine)
      normalized.auth_type = text(config.auth_type) || 'password'
    }
    if (normalizedEngine === 'pg') {
      normalized.schema = text(config.schema) || 'public'
    }
  }

  // Remaining schema-wide required fields. Capability rules above already
  // produced precise messages for the fields they own.
  const capabilityOwned = capability.capabilityId === 'database'
    ? new Set(['host', 'port', 'username', 'database', 'schema', 'auth_type'])
    : capability.capabilityId === 'account-host'
      ? new Set(['login_url', 'username'])
      : capability.capabilityId === 'oa'
        ? new Set(['base_url', 'username', 'auth', 'login_name', 'member_code', 'member_id'])
        : capability.capabilityId === 'feishu-docs'
          ? new Set(['app_id', 'base_url'])
          : capability.capabilityId === 'feishu-bot' || capability.capabilityId === 'wecom'
            ? new Set(['webhook_host'])
            : new Set<string>()
  for (const field of capability.configSchema) {
    if (field.key === 'secret' || capabilityOwned.has(field.key)) continue
    if (!field.required) continue
    const value = config[field.key]
    const present = field.type === 'boolean'
      ? typeof value === 'boolean'
      : field.type === 'number'
        ? typeof value === 'number' || text(value) !== ''
        : field.type === 'array'
          ? (Array.isArray(value) && value.length > 0) || text(value) !== ''
          : text(value) !== ''
    if (!present) throw new CapabilityConfigValidationError(`${field.label} 必填`)
  }

  return normalized
}

/**
 * Reject a configuration that does not match the declared schema types.
 * @param capability - capability definition.
 * @param config - submitted configuration.
 */
export function assertConfigShape(
  capability: CapabilityDefinition,
  config: Readonly<Record<string, unknown>>,
): void {
  for (const field of capability.configSchema) {
    if (field.key === 'secret') continue
    const value = config[field.key]
    if (value === undefined) continue
    if (field.type === 'number' && typeof value !== 'number' && text(value) === '') {
      throw new CapabilityConfigValidationError(`${field.label} 必须是数字`)
    }
    if (field.type === 'array' && !Array.isArray(value) && typeof value !== 'string') {
      throw new CapabilityConfigValidationError(`${field.label} 必须是数组`)
    }
    if (field.type === 'select' && field.options !== undefined && typeof value === 'string' && !field.options.includes(value)) {
      throw new CapabilityConfigValidationError(`${field.label} 必须是 ${field.options.join(' / ')} 之一`)
    }
  }
}

/**
 * Validate the versioned credential envelope for inbound bot capabilities.
 * @param capabilityId - capability receiving the secret.
 * @param secret - submitted plaintext secret, or undefined when unchanged.
 * @param config - normalized capability configuration selecting the Feishu transport.
 */
export function validateCapabilitySecret(
  capabilityId: string,
  secret: string | undefined,
  config: Readonly<Record<string, unknown>> = {},
): void {
  if (secret === undefined || secret === '') return
  if (capabilityId !== 'feishu-im' && capabilityId !== 'wecom-app' && capabilityId !== 'wecom-aibot') return
  let parsed: unknown
  try {
    parsed = JSON.parse(secret)
  } catch {
    throw new CapabilityConfigValidationError('应用凭证必须是 JSON 对象')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CapabilityConfigValidationError('应用凭证必须是 JSON 对象')
  }
  const record = parsed as Record<string, unknown>
  if (record.version !== 1) throw new CapabilityConfigValidationError('应用凭证 version 必须为 1')
  const feishuTransport = text(config.transport) || 'websocket'
  const fields = capabilityId === 'feishu-im'
    ? feishuTransport === 'webhook'
      ? ['app_secret', 'verification_token', 'encrypt_key']
      : ['app_secret']
    : capabilityId === 'wecom-aibot' ? ['secret'] : ['corp_secret', 'token', 'encoding_aes_key']
  for (const field of fields) {
    if (text(record[field]) === '') throw new CapabilityConfigValidationError(`应用凭证缺少 ${field}`)
  }
}

/** Capabilities whose credential is a complete webhook URL. */
export const WEBHOOK_URL_CAPABILITIES: readonly string[] = ['feishu-bot', 'wecom']

/** Allowed hosts per webhook capability, used by the connection test. */
export const WEBHOOK_ALLOWED_HOSTS: Readonly<Record<string, readonly string[]>> = {
  'feishu-bot': ['open.feishu.cn', 'open.larksuite.com'],
  wecom: ['qyapi.weixin.qq.com'],
}

/**
 * Check one webhook credential against its configured host.
 * @param capabilityId - `feishu-bot` or `wecom`.
 * @param config - instance configuration containing `webhook_host`.
 * @param secret - the sealed webhook URL, already opened.
 * @returns the URL to post to, or the reason it is rejected.
 */
export function resolveWebhookUrl(
  capabilityId: string,
  config: Readonly<Record<string, unknown>>,
  secret: string | null,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string } {
  const raw = secret?.trim() ?? ''
  if (raw === '') {
    return { ok: false, reason: 'Webhook 未配置：请在加密凭证里粘贴完整 Webhook URL' }
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, reason: 'Webhook 凭证不是合法 URL：请粘贴完整 https:// 地址' }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Webhook 必须是 https:// 地址' }
  }
  const configured = text(config.webhook_host).toLowerCase()
  const allowed = configured === ''
    ? (WEBHOOK_ALLOWED_HOSTS[capabilityId] ?? [])
    : [configured]
  const hostname = parsed.hostname.toLowerCase()
  if (!allowed.includes(hostname)) {
    return { ok: false, reason: `Webhook 主机不在允许范围：凭证指向 ${hostname}，实例配置为 ${configured || allowed.join(' / ')}` }
  }
  return { ok: true, url: parsed.toString() }
}

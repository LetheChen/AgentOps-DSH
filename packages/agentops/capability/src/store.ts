/**
 * Transactional capability repository.
 *
 * The store owns one SQLite handle. Instance state, sealed credentials, audit
 * rows and outbox rows commit together; a failure at any point rolls all four
 * back. Browser reads are projected without credential references or ciphertext.
 *
 * @module @agentops/dsh-capability/store
 */

import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'

import { BUILTIN_CAPABILITIES, listCapabilityTools } from './catalog.ts'
import { openCapabilitySecret, sealCapabilitySecret, loadCapabilityMasterKey } from './crypto.ts'
import { CapabilityError } from './errors.ts'
import { createCapabilitySchema, migrateCapabilitySchema, assertCapabilitySchema, readSchemaVersion, SCHEMA_VERSION } from './schema.ts'
import { assertConfigShape, validateCapabilitySecret, validateInstanceConfig } from './validation.ts'
import type { MasterKey } from '@agentops/dsh-vault/crypto'
import type {
  BotBinding,
  BotBindingInput,
  CapabilityBinding,
  CapabilityDefinition,
  CapabilityRuntime,
  CapabilityToolView,
  ChannelAppIdentity,
  ChannelAppIdentityInput,
  ChannelInbound,
  ChannelInboundInput,
  ChannelInboundInsertResult,
  ChannelInboundStatus,
  ChannelInstanceRuntime,
  ChannelOutbox,
  ChannelOutboxInput,
  ChannelOutboxStatus,
  ChannelPlatform,
  ChannelSession,
  ChannelSessionInput,
  ChannelSessionStatus,
  ChannelTurn,
  ChannelTurnInput,
  ChannelTurnStatus,
  InstanceInput,
  IntegrationInstanceView,
} from './types.ts'

interface DefinitionRow extends Record<string, SQLOutputValue> {
  capability_id: string
  name: string
  category: string
  provider: string
  description: string
  transports: string
  config_schema: string
  risk_level: string
  authorization_capability_id: string
  supports_instances: number
  credential_required: number
  created_at: string
  updated_at: string
}

interface InstanceRow extends Record<string, SQLOutputValue> {
  instance_id: string
  capability_id: string
  name: string
  config_json: string
  access_policy_json: string
  credential_cipher: string | null
  credential_updated_at: string | null
  status: string
  last_test_status: string | null
  last_test_at: string | null
  last_test_error: string | null
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

interface BindingRow extends Record<string, SQLOutputValue> {
  agent_preset: string
  capability_id: string
  instance_id: string
  enabled: number
  created_at: string
  updated_at: string
}

interface ChannelAppIdentityRow extends Record<string, SQLOutputValue> {
  platform: string
  external_app_id: string
  channel_instance_id: string
  installation_generation: number
  created_at: string
  updated_at: string
}

interface BotBindingRow extends Record<string, SQLOutputValue> {
  channel_instance_id: string
  agent_preset: string
  permission_preset: string
  workspace_path: string
  deployment_mode: string
  owner_external_user_id: string | null
  allowed_chat_ids_json: string
  enabled: number
  created_at: string
  updated_at: string
}

interface ChannelSessionRow extends Record<string, SQLOutputValue> {
  id: string
  channel_instance_id: string
  platform: string
  external_chat_id: string
  external_thread_id: string
  external_conversation_key: string
  session_id: string
  agent_preset_snapshot: string
  title: string | null
  status: string
  last_active_at: string
  created_at: string
  updated_at: string
}

interface ChannelInboundRow extends Record<string, SQLOutputValue> {
  id: string
  channel_instance_id: string
  platform_event_id: string
  platform_message_id: string
  external_chat_id: string
  external_thread_id: string
  external_user_id: string
  source_json: string
  status: string
  created_at: string
  updated_at: string
}

interface ChannelTurnRow extends Record<string, SQLOutputValue> {
  id: string
  inbound_id: string
  session_id: string
  turn: number
  status: string
  created_at: string
  completed_at: string | null
}

interface ChannelOutboxRow extends Record<string, SQLOutputValue> {
  id: string
  inbound_id: string
  session_id: string
  turn: number
  reply_key: string
  platform_message_id: string
  reply_kind: string
  payload_json: string
  status: string
  attempt_count: number
  next_attempt_at: string
  lease_until: string | null
  last_error: string | null
  created_at: string
  updated_at: string
  sent_at: string | null
}

/** One mutation is rejected before any row changes. */
/**
 * Wrap a raw WeCom aibot secret into the sealed envelope the adapter expects.
 * Operators can paste either the bare Secret or a full {version, secret} JSON.
 * @param capabilityId - capability receiving the credential.
 * @param secret - operator-entered credential.
 * @returns the enveloped secret, or the input unchanged for other capabilities.
 */
function normalizeInstanceSecret(capabilityId: string, secret: string | undefined): string | undefined {
  if (secret === undefined || secret.trim() === '') return secret
  if (capabilityId !== 'wecom-aibot') return secret
  const trimmed = secret.trim()
  if (trimmed.startsWith('{')) return trimmed
  return JSON.stringify({ version: 1, secret: trimmed })
}

/** Stable capability-store failure carrying its public error code. */
export class CapabilityStoreError extends Error {
  /**
   * @param code - stable error code.
   * @param message - human-readable detail.
   */
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'CapabilityStoreError'
  }
}

function now(): string {
  return new Date().toISOString()
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function definition(row: DefinitionRow): CapabilityDefinition {
  return {
    capabilityId: row.capability_id,
    name: row.name,
    category: row.category,
    provider: row.provider,
    description: row.description,
    transports: parseJsonArray(row.transports) as CapabilityDefinition['transports'],
    configSchema: parseJsonArray(row.config_schema) as CapabilityDefinition['configSchema'],
    riskLevel: row.risk_level === 'high' ? 'high' : row.risk_level === 'medium' ? 'medium' : 'low',
    authorizationCapabilityId: row.authorization_capability_id,
    supportsInstances: row.supports_instances === 1,
    credentialRequired: row.credential_required === 1,
  }
}

function parseJsonArray(raw: string): unknown[] {
  try {
    const value: unknown = JSON.parse(raw)
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function view(row: InstanceRow): IntegrationInstanceView {
  return {
    instanceId: row.instance_id,
    capabilityId: row.capability_id,
    name: row.name,
    config: parseJsonObject(row.config_json),
    accessPolicy: parseJsonObject(row.access_policy_json),
    credentialConfigured: row.credential_cipher !== null,
    credentialGeneration: row.credential_updated_at ?? row.updated_at,
    status: row.status === 'enabled' || row.status === 'disabled' ? row.status : 'error',
    lastTestStatus: row.last_test_status === 'succeeded' || row.last_test_status === 'failed'
      ? row.last_test_status
      : null,
    lastTestAt: row.last_test_at,
    lastTestError: row.last_test_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function binding(row: BindingRow): CapabilityBinding {
  return {
    agentPreset: row.agent_preset,
    capabilityId: row.capability_id,
    instanceId: row.instance_id,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function channelPlatform(value: string): ChannelPlatform {
  return value === 'wecom' ? 'wecom' : 'feishu'
}

function channelSessionStatus(value: string): ChannelSessionStatus {
  return value === 'creating' || value === 'archived' || value === 'error' ? value : 'ready'
}

function channelInboundStatus(value: string): ChannelInboundStatus {
  return value === 'processing' || value === 'done' || value === 'failed' ? value : 'received'
}

function channelTurnStatus(value: string): ChannelTurnStatus {
  return value === 'completed' || value === 'failed' ? value : 'open'
}

function channelOutboxStatus(value: string): ChannelOutboxStatus {
  return value === 'sending' || value === 'sent' || value === 'failed' || value === 'dead' ? value : 'pending'
}

function appIdentity(row: ChannelAppIdentityRow): ChannelAppIdentity {
  return {
    platform: channelPlatform(row.platform),
    externalAppId: row.external_app_id,
    channelInstanceId: row.channel_instance_id,
    installationGeneration: row.installation_generation,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function botBinding(row: BotBindingRow): BotBinding {
  return {
    channelInstanceId: row.channel_instance_id,
    agentPreset: row.agent_preset,
    permissionPreset: row.permission_preset,
    workspacePath: row.workspace_path,
    deploymentMode: row.deployment_mode === 'trusted_group' ? 'trusted_group' : 'personal',
    ownerExternalUserId: row.owner_external_user_id,
    allowedChatIds: parseJsonArray(row.allowed_chat_ids_json).filter((item): item is string => typeof item === 'string'),
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function channelSession(row: ChannelSessionRow): ChannelSession {
  return {
    id: row.id,
    channelInstanceId: row.channel_instance_id,
    platform: channelPlatform(row.platform),
    externalChatId: row.external_chat_id,
    externalThreadId: row.external_thread_id,
    externalConversationKey: row.external_conversation_key,
    sessionId: row.session_id,
    agentPresetSnapshot: row.agent_preset_snapshot,
    title: row.title ?? null,
    status: channelSessionStatus(row.status),
    lastActiveAt: row.last_active_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function channelInbound(row: ChannelInboundRow): ChannelInbound {
  return {
    id: row.id,
    channelInstanceId: row.channel_instance_id,
    platformEventId: row.platform_event_id,
    platformMessageId: row.platform_message_id,
    externalChatId: row.external_chat_id,
    externalThreadId: row.external_thread_id,
    externalUserId: row.external_user_id,
    source: parseJsonObject(row.source_json),
    status: channelInboundStatus(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function channelTurn(row: ChannelTurnRow): ChannelTurn {
  return {
    id: row.id,
    inboundId: row.inbound_id,
    sessionId: row.session_id,
    turn: row.turn,
    status: channelTurnStatus(row.status),
    createdAt: row.created_at,
    completedAt: row.completed_at,
  }
}

function channelOutbox(row: ChannelOutboxRow): ChannelOutbox {
  return {
    id: row.id,
    inboundId: row.inbound_id,
    sessionId: row.session_id,
    turn: row.turn,
    replyKey: row.reply_key,
    platformMessageId: row.platform_message_id,
    replyKind: row.reply_kind,
    payload: parseJsonObject(row.payload_json),
    status: channelOutboxStatus(row.status),
    attemptCount: row.attempt_count,
    nextAttemptAt: row.next_attempt_at,
    leaseUntil: row.lease_until,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sentAt: row.sent_at,
  }
}

/** SQLite-backed capability repository. */
export class CapabilityStore {
  readonly #db: DatabaseSync
  readonly #key: MasterKey

  /**
   * Open and migrate an empty capability database.
   * @param path - SQLite path, or `:memory:`.
   * @param key - optional test key; production loads the AgentOps master key.
   */
  constructor(path: string, key: MasterKey = loadCapabilityMasterKey()) {
    this.#db = new DatabaseSync(path)
    this.#db.exec('PRAGMA foreign_keys = ON')
    this.#key = key
    const version = readSchemaVersion(this.#db)
    try {
      if (version === 0) {
        this.#transaction(() => {
          createCapabilitySchema(this.#db)
          this.#seed(this.#db)
        })
      } else if (version !== SCHEMA_VERSION) {
        this.#transaction(() => {
          migrateCapabilitySchema(this.#db, version)
          this.#db.prepare(
            'INSERT INTO capability_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          ).run('schema_version', String(SCHEMA_VERSION))
        })
      }
      assertCapabilitySchema(this.#db)
      this.#syncDefinitions()
    } catch (error) {
      this.#db.close()
      throw error
    }
  }

  /** Close the database handle. */
  close(): void {
    this.#db.close()
  }

  /**
   * List all built-in definitions.
   * @returns definitions in category and id order.
   */
  listCapabilities(): CapabilityDefinition[] {
    const rows = this.#db.prepare(
      'SELECT * FROM capability_definitions ORDER BY category, capability_id',
    ).all() as DefinitionRow[]
    return rows.map(definition)
  }

  /**
   * Read one migration marker written by the legacy credential import.
   * @param key - marker key.
   * @returns the marker value, or null when the marker is absent.
   */
  readMeta(key: string): string | null {
    const row = this.#db.prepare('SELECT value FROM capability_meta WHERE key = ?')
      .get(key) as { value?: string } | undefined
    return typeof row?.value === 'string' ? row.value : null
  }

  /**
   * Write one migration marker. Markers are idempotency facts, not credentials.
   * @param key - marker key.
   * @param value - marker value.
   */
  writeMeta(key: string, value: string): void {
    this.#db.prepare(
      'INSERT INTO capability_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(key, value)
  }

  /**
   * Copy legacy vault connections into capability instances exactly once.
   * Existing capability rows win; missing rows are created with the source id.
   * The caller supplies plaintext passwords only for this in-process import.
   * @param connections - browser-safe connection metadata plus optional plaintext secret.
   * @param actor - authenticated owner id used in audit.
   * @returns number of newly created instances.
   */
  importLegacyConnections(
    connections: readonly {
      readonly id: string
      readonly kind: 'database' | 'server'
      readonly name: string
      readonly driver: string
      readonly host: string
      readonly port: number | null
      readonly username: string
      readonly defaultDatabase: string | null
      readonly enabled: boolean
      readonly secret: string | null
    }[],
    actor: string = 'migration',
  ): number {
    let imported = 0
    for (const connection of connections) {
      if (this.getInstance(connection.id) !== null) continue
      const capabilityId = connection.kind === 'database' ? 'database' : 'ssh'
      const config: Record<string, unknown> = {
        host: connection.host,
        port: connection.port,
        username: connection.username,
        ...(connection.kind === 'database'
          ? { engine: connection.driver, database: connection.defaultDatabase ?? '' }
          : { driver: connection.driver }),
      }
      this.saveInstance({
        instanceId: connection.id,
        capabilityId,
        name: connection.name,
        config,
        accessPolicy: {},
        status: connection.enabled ? 'enabled' : 'disabled',
        ...(connection.secret === null ? {} : { secret: connection.secret }),
      }, actor)
      imported += 1
    }
    return imported
  }

  /**
   * List static tool and interface declarations, optionally for one capability.
   * @param capabilityId - optional capability filter.
   * @returns tool rows sorted by capability and tool id.
   */
  listTools(capabilityId?: string): CapabilityToolView[] {
    return listCapabilityTools(capabilityId)
  }

  /**
   * Read one capability definition.
   * @param capabilityId - stable capability id.
   * @returns the definition, or null.
   */
  getCapability(capabilityId: string): CapabilityDefinition | null {
    const row = this.#db.prepare(
      'SELECT * FROM capability_definitions WHERE capability_id = ?',
    ).get(capabilityId) as DefinitionRow | undefined
    return row === undefined ? null : definition(row)
  }

  /**
   * List instances, optionally restricted by capability.
   * @param capabilityId - optional capability filter.
   * @returns browser-safe instance views.
   */
  listInstances(capabilityId?: string): IntegrationInstanceView[] {
    const rows = (capabilityId === undefined
      ? this.#db.prepare('SELECT * FROM capability_instances ORDER BY created_at DESC, instance_id').all()
      : this.#db.prepare(
        'SELECT * FROM capability_instances WHERE capability_id = ? ORDER BY created_at DESC, instance_id',
      ).all(capabilityId)) as InstanceRow[]
    return rows.map(view)
  }

  /**
   * Read decrypted runtime data for one inbound bot instance.
   *
   * This host-only path does not consult Agent capability bindings: ingress
   * authenticates the platform application first, then routes through the
   * separate bot binding.
   * @param instanceId - channel capability instance id.
   * @returns the enabled bot instance and its decrypted credential envelope.
   */
  getChannelInstanceRuntime(instanceId: string): ChannelInstanceRuntime {
    const row = this.#db.prepare('SELECT * FROM capability_instances WHERE instance_id = ?').get(instanceId) as InstanceRow | undefined
    if (row === undefined || (row.capability_id !== 'feishu-im' && row.capability_id !== 'wecom-app' && row.capability_id !== 'wecom-aibot')) {
      throw new CapabilityError('CAPABILITY_INSTANCE_UNAVAILABLE', `channel instance ${instanceId} is not a bot instance`)
    }
    if (row.status !== 'enabled') {
      throw new CapabilityError('CAPABILITY_INSTANCE_UNAVAILABLE', `channel instance ${instanceId} is not enabled`)
    }
    if (row.credential_cipher === null) {
      throw new CapabilityError('CREDENTIAL_UNAVAILABLE', `channel instance ${instanceId} has no credential`)
    }
    let secret: string
    try {
      secret = openCapabilitySecret(this.#key, row.instance_id, row.credential_cipher)
    } catch {
      throw new CapabilityError('CREDENTIAL_DECRYPT_FAILED', `credential for ${instanceId} cannot be decrypted`)
    }
    return {
      instanceId: row.instance_id,
      capabilityId: row.capability_id,
      name: row.name,
      config: parseJsonObject(row.config_json),
      secret,
      credentialGeneration: row.credential_updated_at ?? row.updated_at,
    }
  }

  /**
   * Read one instance without exposing its credential cipher.
   * @param instanceId - stable instance id.
   * @returns the projected instance, or null.
   */
  getInstance(instanceId: string): IntegrationInstanceView | null {
    const row = this.#db.prepare(
      'SELECT * FROM capability_instances WHERE instance_id = ?',
    ).get(instanceId) as InstanceRow | undefined
    return row === undefined ? null : view(row)
  }

  /**
   * Create or update one instance and its credential in one transaction.
   * @param input - instance fields and optional plaintext secret.
   * @param actor - authenticated owner id used in audit.
   * @returns the browser-safe saved instance.
   */
  saveInstance(input: InstanceInput, actor: string = 'owner'): IntegrationInstanceView {
    const capability = this.getCapability(input.capabilityId)
    if (capability === null) {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', `unknown capability ${input.capabilityId}`)
    }
    if (!capability.supportsInstances) {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', `capability ${input.capabilityId} does not support instances`)
    }
    if (input.name.trim() === '') {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'instance name is required')
    }
    const secret = normalizeInstanceSecret(input.capabilityId, input.secret)
    // Reject a malformed connector before the transaction opens, so an
    // operator sees which field is wrong instead of a later send-time failure.
    assertConfigShape(capability, input.config)
    const config = validateInstanceConfig(capability, input.config)
    validateCapabilitySecret(input.capabilityId, secret, config)
    const instanceId = input.instanceId?.trim() || `int_${randomUUID().replaceAll('-', '')}`
    const existing = this.getInstance(instanceId)
    const at = now()
    this.#transaction(() => {
      if (existing === null) {
        this.#db.prepare(
          'INSERT INTO capability_instances ' +
          '(instance_id, capability_id, name, config_json, access_policy_json, credential_cipher, credential_updated_at, status, created_by, updated_by, created_at, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(
          instanceId,
          input.capabilityId,
          input.name.trim(),
          JSON.stringify(config),
          JSON.stringify(input.accessPolicy ?? {}),
          secret === undefined || secret.length === 0 ? null : sealCapabilitySecret(this.#key, instanceId, secret),
          secret === undefined || secret.length === 0 ? null : at,
          input.status ?? 'enabled',
          actor,
          actor,
          at,
          at,
        )
      } else {
        const secretClause = secret !== undefined && secret.length > 0
          ? { cipher: sealCapabilitySecret(this.#key, instanceId, secret), at }
          : { cipher: null, at: null }
        this.#db.prepare(
          'UPDATE capability_instances SET capability_id = ?, name = ?, config_json = ?, access_policy_json = ?, ' +
          'credential_cipher = COALESCE(?, credential_cipher), credential_updated_at = COALESCE(?, credential_updated_at), ' +
          'status = ?, updated_by = ?, updated_at = ? WHERE instance_id = ?',
        ).run(
          input.capabilityId,
          input.name.trim(),
          JSON.stringify(config),
          JSON.stringify(input.accessPolicy ?? existing.accessPolicy),
          secretClause.cipher,
          secretClause.at,
          input.status ?? existing.status,
          actor,
          at,
          instanceId,
        )
      }
      this.#appendAudit(actor, existing === null ? 'integration.create' : 'integration.update', instanceId, 'ok', {
        capability_id: input.capabilityId,
        credential_rotated: secret !== undefined && secret.length > 0,
      })
      this.#appendOutbox(existing === null ? 'capability.created' : 'capability.updated', {
        instance_id: instanceId,
        capability_id: input.capabilityId,
      })
    })
    const saved = this.getInstance(instanceId)
    if (saved === null) throw new Error('saved instance disappeared')
    return saved
  }

  /**
   * Delete one instance and append its audit/outbox event.
   * @param instanceId - instance to delete.
   * @param actor - authenticated owner id.
   * @returns whether a row was deleted.
   */
  deleteInstance(instanceId: string, actor: string = 'owner'): boolean {
    return this.#transaction(() => {
      const result = this.#db.prepare('DELETE FROM capability_instances WHERE instance_id = ?').run(instanceId)
      if (result.changes === 0) return false
      this.#appendAudit(actor, 'integration.delete', instanceId, 'ok', {})
      this.#appendOutbox('capability.deleted', { instance_id: instanceId })
      return true
    })
  }

  /**
   * Read one resolvable runtime instance for an explicit probe without checking a preset binding.
   * Control-plane tests validate the saved connector itself; preset authorization is enforced
   * separately whenever a tool consumes it.
   * @param instanceId - instance to resolve.
   * @returns the instance with its opened credential, or null when it does not exist.
   */
  resolveInstanceRuntime(instanceId: string): CapabilityRuntime | null {
    const row = this.#db.prepare(
      'SELECT * FROM capability_instances WHERE instance_id = ?',
    ).get(instanceId) as InstanceRow | undefined
    if (row === undefined) return null
    const credentialRequired = this.getCapability(row.capability_id)?.credentialRequired ?? true
    let secret: string | null = null
    if (row.credential_cipher !== null) {
      try {
        secret = openCapabilitySecret(this.#key, row.instance_id, row.credential_cipher)
      } catch {
        throw new CapabilityError('CREDENTIAL_DECRYPT_FAILED', `credential for ${row.instance_id} cannot be decrypted`)
      }
    } else if (credentialRequired) {
      throw new CapabilityError('CREDENTIAL_UNAVAILABLE', `credential missing for ${row.instance_id}`)
    }
    return {
      agentPreset: '',
      capabilityId: row.capability_id,
      instanceId: row.instance_id,
      name: row.name,
      config: parseJsonObject(row.config_json),
      accessPolicy: parseJsonObject(row.access_policy_json),
      secret,
      credentialGeneration: row.credential_updated_at ?? row.updated_at,
    }
  }

  /**
   * Persist a probe result without accepting secret material.
   * @param instanceId - probed instance.
   * @param ok - probe outcome.
   * @param error - failure detail, if any.
   * @param actor - authenticated owner id used in audit.
   * @returns the updated browser-safe instance, or null.
   */
  recordTest(instanceId: string, ok: boolean, error: string | null, actor: string = 'owner'): IntegrationInstanceView | null {
    const at = now()
    return this.#transaction(() => {
      const result = this.#db.prepare(
        'UPDATE capability_instances SET last_test_status = ?, last_test_at = ?, last_test_error = ?, updated_at = ? WHERE instance_id = ?',
      ).run(ok ? 'succeeded' : 'failed', at, error, at, instanceId)
      if (result.changes === 0) return null
      this.#appendAudit(actor, 'integration.test', instanceId, ok ? 'ok' : 'fail', { error })
      return this.getInstance(instanceId)
    })
  }

  /**
   * Register or refresh one platform application identity.
   * @param input - platform, external app id, channel instance and generation.
   * @param actor - authenticated owner id used in audit.
   * @returns the saved identity.
   */
  saveChannelAppIdentity(input: ChannelAppIdentityInput, actor: string = 'owner'): ChannelAppIdentity {
    const instance = this.getInstance(input.channelInstanceId)
    if (instance === null) throw new CapabilityStoreError('CAPABILITY_INSTANCE_MISMATCH', `channel instance ${input.channelInstanceId} is missing`)
    const expectedCapability = input.platform === 'feishu' ? ['feishu-im'] : ['wecom-app', 'wecom-aibot']
    if (!expectedCapability.includes(instance.capabilityId)) {
      throw new CapabilityStoreError('CAPABILITY_INSTANCE_MISMATCH',`instance ${input.channelInstanceId} is not a ${expectedCapability.join(' / ')} instance`)
    }
    const externalAppId = input.externalAppId.trim()
    if (externalAppId === '') throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'external app id is required')
    const generation = input.installationGeneration ?? 1
    if (!Number.isSafeInteger(generation) || generation < 1) {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'installation generation must be a positive integer')
    }
    const at = now()
    this.#transaction(() => {
      const current = this.#db.prepare(
        'SELECT * FROM channel_app_identities WHERE channel_instance_id = ?',
      ).get(input.channelInstanceId) as ChannelAppIdentityRow | undefined
      if (current !== undefined && (current.platform !== input.platform || current.external_app_id !== externalAppId)) {
        throw new CapabilityStoreError('CAPABILITY_INSTANCE_MISMATCH', `channel instance ${input.channelInstanceId} already has a different app identity`)
      }
      const existing = this.#db.prepare(
        'SELECT * FROM channel_app_identities WHERE platform = ? AND external_app_id = ?',
      ).get(input.platform, externalAppId) as ChannelAppIdentityRow | undefined
      if (existing !== undefined && existing.channel_instance_id !== input.channelInstanceId) {
        throw new CapabilityStoreError('CAPABILITY_INSTANCE_MISMATCH', `app identity ${input.platform}/${externalAppId} belongs to another instance`)
      }
      this.#db.prepare(
        'INSERT INTO channel_app_identities(platform, external_app_id, channel_instance_id, installation_generation, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(platform, external_app_id) DO UPDATE SET ' +
        'channel_instance_id = excluded.channel_instance_id, installation_generation = excluded.installation_generation, updated_at = excluded.updated_at',
      ).run(input.platform, externalAppId, input.channelInstanceId, generation, at, at)
      this.#appendAudit(actor, 'channel.app_identity.upsert', input.channelInstanceId, 'ok', {
        platform: input.platform,
        external_app_id: externalAppId,
      })
      this.#appendOutbox('channel.app_identity.upserted', {
        platform: input.platform,
        external_app_id: externalAppId,
        channel_instance_id: input.channelInstanceId,
      })
    })
    const saved = this.getChannelAppIdentity(input.platform, externalAppId)
    if (saved === null) throw new Error('saved channel app identity disappeared')
    return saved
  }

  /**
   * Read one platform application identity.
   * @param platform - platform family.
   * @param externalAppId - provider application id.
   * @returns the identity, or null.
   */
  getChannelAppIdentity(platform: ChannelPlatform, externalAppId: string): ChannelAppIdentity | null {
    const row = this.#db.prepare(
      'SELECT * FROM channel_app_identities WHERE platform = ? AND external_app_id = ?',
    ).get(platform, externalAppId.trim()) as ChannelAppIdentityRow | undefined
    return row === undefined ? null : appIdentity(row)
  }

  /**
   * Create or replace the one bot binding for a channel instance.
   * @param input - routing and deployment policy.
   * @param actor - authenticated owner id used in audit.
   * @returns the saved binding.
   */
  saveBotBinding(input: BotBindingInput, actor: string = 'owner'): BotBinding {
    const instance = this.getInstance(input.channelInstanceId)
    if (instance === null) throw new CapabilityStoreError('CAPABILITY_INSTANCE_MISMATCH', `channel instance ${input.channelInstanceId} is missing`)
    if (instance.capabilityId !== 'feishu-im' && instance.capabilityId !== 'wecom-app' && instance.capabilityId !== 'wecom-aibot') {
      throw new CapabilityStoreError('CAPABILITY_INSTANCE_MISMATCH', `instance ${input.channelInstanceId} is not an inbound bot instance`)
    }
    const agentPreset = input.agentPreset.trim()
    const permissionPreset = input.permissionPreset.trim()
    const workspacePath = input.workspacePath.trim()
    if (agentPreset === '' || permissionPreset === '' || workspacePath === '') {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'agent preset, permission preset, and workspace path are required')
    }
    const owner = input.ownerExternalUserId?.trim() || null
    if (input.deploymentMode === 'personal' && owner === null) {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'personal deployment requires an owner external user id')
    }
    if (input.deploymentMode === 'trusted_group' && owner !== null) {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'trusted group deployment must not set an owner external user id')
    }
    const allowedChatIds = [...new Set((input.allowedChatIds ?? []).map(item => item.trim()).filter(Boolean))]
    if (input.deploymentMode === 'trusted_group' && allowedChatIds.length === 0) {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'trusted group deployment requires allowed chat ids')
    }
    const enabled = input.enabled ?? true
    const at = now()
    this.#transaction(() => {
      this.#db.prepare(
        'INSERT INTO bot_bindings(channel_instance_id, agent_preset, permission_preset, workspace_path, deployment_mode, owner_external_user_id, allowed_chat_ids_json, enabled, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(channel_instance_id) DO UPDATE SET ' +
        'agent_preset = excluded.agent_preset, permission_preset = excluded.permission_preset, workspace_path = excluded.workspace_path, deployment_mode = excluded.deployment_mode, ' +
        'owner_external_user_id = excluded.owner_external_user_id, allowed_chat_ids_json = excluded.allowed_chat_ids_json, enabled = excluded.enabled, updated_at = excluded.updated_at',
      ).run(
        input.channelInstanceId, agentPreset, permissionPreset, workspacePath, input.deploymentMode, owner,
        JSON.stringify(allowedChatIds), enabled ? 1 : 0, at, at,
      )
      this.#appendAudit(actor, 'channel.bot_binding.upsert', input.channelInstanceId, 'ok', {
        agent_preset: agentPreset,
        permission_preset: permissionPreset,
        workspace_path: workspacePath,
        deployment_mode: input.deploymentMode,
      })
      this.#appendOutbox('channel.bot_binding.upserted', {
        channel_instance_id: input.channelInstanceId,
        agent_preset: agentPreset,
      })
    })
    const saved = this.getBotBinding(input.channelInstanceId)
    if (saved === null) throw new Error('saved bot binding disappeared')
    return saved
  }

  /**
   * Read one bot binding.
   * @param channelInstanceId - channel instance id.
   * @returns the binding, or null.
   */
  getBotBinding(channelInstanceId: string): BotBinding | null {
    const row = this.#db.prepare(
      'SELECT * FROM bot_bindings WHERE channel_instance_id = ?',
    ).get(channelInstanceId) as BotBindingRow | undefined
    return row === undefined ? null : botBinding(row)
  }

  /**
   * List every bot binding.
   * @returns bindings sorted by channel instance id.
   */
  listBotBindings(): BotBinding[] {
    const rows = this.#db.prepare('SELECT * FROM bot_bindings ORDER BY channel_instance_id').all() as BotBindingRow[]
    return rows.map(botBinding)
  }

  /**
   * Resolve or create the Session binding for one external conversation.
   * @param input - channel instance, conversation key and preallocated session id.
   * @param actor - authenticated owner id used in audit.
   * @returns the existing or newly created channel session.
   */
  getOrCreateChannelSession(input: ChannelSessionInput, actor: string = 'owner'): ChannelSession {
    const conversationKey = input.externalConversationKey.trim()
    if (conversationKey === '' || input.sessionId.trim() === '') {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'external conversation key and session id are required')
    }
    const existing = this.getChannelSessionByConversation(input.channelInstanceId, conversationKey)
    if (existing !== null) {
      const at = now()
      this.#db.prepare('UPDATE channel_sessions SET last_active_at = ?, updated_at = ? WHERE id = ?').run(at, at, existing.id)
      if (existing.title === null && input.title !== undefined && input.title !== '') {
        this.#db.prepare('UPDATE channel_sessions SET title = ?, updated_at = ? WHERE id = ?').run(input.title, at, existing.id)
      }
      return this.getChannelSessionByConversation(input.channelInstanceId, conversationKey) ?? existing
    }
    const id = input.id?.trim() || `channel_session_${randomUUID().replaceAll('-', '')}`
    const status = input.status ?? 'creating'
    const at = now()
    let inserted = false
    this.#transaction(() => {
      const result = this.#db.prepare(
        'INSERT OR IGNORE INTO channel_sessions(id, channel_instance_id, platform, external_chat_id, external_thread_id, external_conversation_key, session_id, agent_preset_snapshot, title, status, last_active_at, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        id, input.channelInstanceId, input.platform, input.externalChatId, input.externalThreadId,
        conversationKey, input.sessionId, input.agentPresetSnapshot, input.title ?? null, status, at, at, at,
      )
      inserted = result.changes > 0
      if (inserted) {
        this.#appendAudit(actor, 'channel.session.create', id, 'ok', {
          channel_instance_id: input.channelInstanceId,
          session_id: input.sessionId,
        })
        this.#appendOutbox('channel.session.created', { id, session_id: input.sessionId })
      }
    })
    const saved = this.getChannelSessionByConversation(input.channelInstanceId, conversationKey)
    if (saved === null) throw new Error('saved channel session disappeared')
    return saved
  }

  /**
   * Read one channel Session binding by DSH Session id.
   * @param sessionId - shared Agent and Session id.
   * @returns the channel session, or null.
   */
  getChannelSessionBySessionId(sessionId: string): ChannelSession | null {
    const row = this.#db.prepare('SELECT * FROM channel_sessions WHERE session_id = ?').get(sessionId) as ChannelSessionRow | undefined
    return row === undefined ? null : channelSession(row)
  }

  /**
   * Read one external conversation Session binding.
   * @param channelInstanceId - channel instance id.
   * @param externalConversationKey - normalized conversation key.
   * @returns the channel session, or null.
   */
  getChannelSessionByConversation(channelInstanceId: string, externalConversationKey: string): ChannelSession | null {
    const row = this.#db.prepare(
      'SELECT * FROM channel_sessions WHERE channel_instance_id = ? AND external_conversation_key = ?',
    ).get(channelInstanceId, externalConversationKey) as ChannelSessionRow | undefined
    return row === undefined ? null : channelSession(row)
  }

  /**
   * List channel session mappings, optionally for one channel instance.
   * @param channelInstanceId - optional channel instance filter.
   * @returns mappings in last-active order.
   */
  listChannelSessions(channelInstanceId?: string): ChannelSession[] {
    const rows = (channelInstanceId === undefined
      ? this.#db.prepare('SELECT * FROM channel_sessions ORDER BY last_active_at DESC, id').all()
      : this.#db.prepare(
        'SELECT * FROM channel_sessions WHERE channel_instance_id = ? ORDER BY last_active_at DESC, id',
      ).all(channelInstanceId)) as ChannelSessionRow[]
    return rows.map(channelSession)
  }

  /**
   * Update one channel session lifecycle state.
   * @param id - channel session id.
   * @param status - next lifecycle state.
   * @returns the updated row, or null.
   */
  setChannelSessionStatus(id: string, status: ChannelSessionStatus): ChannelSession | null {
    const at = now()
    this.#db.prepare('UPDATE channel_sessions SET status = ?, last_active_at = ?, updated_at = ? WHERE id = ?')
      .run(status, at, at, id)
    const row = this.#db.prepare('SELECT * FROM channel_sessions WHERE id = ?').get(id) as ChannelSessionRow | undefined
    return row === undefined ? null : channelSession(row)
  }

  /**
   * Rebind one external conversation to a fresh DSH Session.
   *
   * The row keeps its identity and conversation key while the DSH Session id,
   * title and lifecycle state restart. Archiving a conversation therefore
   * closes it instead of resuming the archived Session on the next message.
   * @param id - channel session row id.
   * @param sessionId - new DSH Session id.
   * @param title - display title for the new conversation, or null before its first message.
   * @param actor - authenticated owner id used in audit.
   * @returns the updated row, or null when absent.
   */
  recycleChannelSession(id: string, sessionId: string, title: string | null, actor: string = 'owner'): ChannelSession | null {
    if (sessionId.trim() === '') {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'session id is required')
    }
    const at = now()
    this.#transaction(() => {
      const result = this.#db.prepare(
        'UPDATE channel_sessions SET session_id = ?, title = ?, status = ?, last_active_at = ?, updated_at = ? WHERE id = ?',
      ).run(sessionId, title, 'creating', at, at, id)
      if (result.changes === 0) return
      this.#appendAudit(actor, 'channel.session.recycle', id, 'ok', { session_id: sessionId })
      this.#appendOutbox('channel.session.recycled', { id, session_id: sessionId })
    })
    const row = this.#db.prepare('SELECT * FROM channel_sessions WHERE id = ?').get(id) as ChannelSessionRow | undefined
    return row === undefined ? null : channelSession(row)
  }

  /**
   * Insert one inbound platform event idempotently.
   * @param input - normalized event identity and source.
   * @param actor - authenticated owner id used in audit.
   * @returns the persisted row and whether this was a duplicate.
   */
  recordChannelInbound(input: ChannelInboundInput, actor: string = 'owner'): ChannelInboundInsertResult {
    const eventId = input.platformEventId.trim()
    const messageId = input.platformMessageId.trim()
    if (eventId === '' || messageId === '') {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'platform event and message ids are required')
    }
    const existing = this.#db.prepare(
      'SELECT * FROM channel_inbound WHERE channel_instance_id = ? AND (platform_event_id = ? OR platform_message_id = ?) LIMIT 1',
    ).get(input.channelInstanceId, eventId, messageId) as ChannelInboundRow | undefined
    if (existing !== undefined) return { row: channelInbound(existing), duplicate: true }
    const id = input.id?.trim() || `channel_inbound_${randomUUID().replaceAll('-', '')}`
    const at = now()
    let inserted = false
    this.#transaction(() => {
      const result = this.#db.prepare(
        'INSERT OR IGNORE INTO channel_inbound(id, channel_instance_id, platform_event_id, platform_message_id, external_chat_id, external_thread_id, external_user_id, source_json, status, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        id, input.channelInstanceId, eventId, messageId, input.externalChatId, input.externalThreadId,
        input.externalUserId, JSON.stringify(input.source), 'received', at, at,
      )
      inserted = result.changes > 0
      if (inserted) {
        this.#appendAudit(actor, 'channel.inbound.received', id, 'ok', { event_id: eventId, message_id: messageId })
      }
    })
    const saved = this.#db.prepare('SELECT * FROM channel_inbound WHERE id = ?').get(id) as ChannelInboundRow | undefined
      ?? this.#db.prepare(
        'SELECT * FROM channel_inbound WHERE channel_instance_id = ? AND (platform_event_id = ? OR platform_message_id = ?) LIMIT 1',
      ).get(input.channelInstanceId, eventId, messageId) as ChannelInboundRow | undefined
    if (saved === undefined) throw new Error('saved channel inbound disappeared')
    return { row: channelInbound(saved), duplicate: !inserted }
  }

  /**
   * Read one inbound delivery by its local row id.
   * @param inboundId - inbound row id.
   * @returns the inbound row, or null.
   */
  getChannelInboundById(inboundId: string): ChannelInbound | null {
    const row = this.#db.prepare('SELECT * FROM channel_inbound WHERE id = ?').get(inboundId) as ChannelInboundRow | undefined
    return row === undefined ? null : channelInbound(row)
  }

  /**
   * List inbound deliveries that have not opened an Agent turn.
   *
   * Startup recovery uses this to retry a delivery that was admitted before a
   * process exit and never reached the user-message event.
   * @param limit - maximum rows to return.
   * @returns received or processing rows without a channel turn.
   */
  listRecoverableChannelInbound(limit: number = 50): ChannelInbound[] {
    const rows = this.#db.prepare(
      "SELECT i.* FROM channel_inbound i WHERE i.status IN ('received','processing') AND NOT EXISTS (SELECT 1 FROM channel_turns t WHERE t.inbound_id = i.id) ORDER BY i.created_at LIMIT ?",
    ).all(limit) as ChannelInboundRow[]
    return rows.map(channelInbound)
  }

  /**
   * Read one inbound delivery by its platform message id.
   * @param channelInstanceId - channel instance id.
   * @param platformMessageId - provider message identity.
   * @returns the inbound row, or null.
   */
  getChannelInboundByPlatformMessage(channelInstanceId: string, platformMessageId: string): ChannelInbound | null {
    const row = this.#db.prepare(
      'SELECT * FROM channel_inbound WHERE channel_instance_id = ? AND platform_message_id = ?',
    ).get(channelInstanceId, platformMessageId) as ChannelInboundRow | undefined
    return row === undefined ? null : channelInbound(row)
  }

  /**
   * Read the newest inbound delivery correlated with a channel Session.
   *
   * A continuation turn has no channel input of its own; the reply collector
   * addresses the conversation that owns the Session through the latest
   * inbound row already associated with one of its turns.
   * @param sessionId - DSH Session id bound to a channel conversation.
   * @returns the newest correlated inbound, or null when the Session has no channel turn.
   */
  getLatestChannelInboundBySession(sessionId: string): ChannelInbound | null {
    const row = this.#db.prepare(
      'SELECT i.* FROM channel_inbound i JOIN channel_turns t ON t.inbound_id = i.id ' +
      'WHERE t.session_id = ? ORDER BY t.turn DESC, t.created_at DESC LIMIT 1',
    ).get(sessionId) as ChannelInboundRow | undefined
    return row === undefined ? null : channelInbound(row)
  }

  /**
   * List inbound rows waiting for a worker.
   * @param limit - maximum rows to return.
   * @returns received rows in creation order.
   */
  listPendingChannelInbound(limit: number = 50): ChannelInbound[] {
    const rows = this.#db.prepare(
      'SELECT * FROM channel_inbound WHERE status = ? ORDER BY created_at LIMIT ?',
    ).all('received', limit) as ChannelInboundRow[]
    return rows.map(channelInbound)
  }

  /**
   * Update one inbound row's lifecycle state.
   * @param id - inbound row id.
   * @param status - next state.
   * @returns the updated row, or null.
   */
  setChannelInboundStatus(id: string, status: ChannelInboundStatus): ChannelInbound | null {
    this.#db.prepare('UPDATE channel_inbound SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id)
    const row = this.#db.prepare('SELECT * FROM channel_inbound WHERE id = ?').get(id) as ChannelInboundRow | undefined
    return row === undefined ? null : channelInbound(row)
  }

  /**
   * Persist the turn associated with one inbound row idempotently.
   * @param input - inbound, Session and allocated turn.
   * @returns the existing or newly inserted turn.
   */
  saveChannelTurn(input: ChannelTurnInput): ChannelTurn {
    if (!Number.isSafeInteger(input.turn) || input.turn < 1) {
      throw new CapabilityStoreError('CAPABILITY_CONFIG_INVALID', 'turn must be a positive integer')
    }
    const existing = this.#db.prepare('SELECT * FROM channel_turns WHERE inbound_id = ?').get(input.inboundId) as ChannelTurnRow | undefined
    if (existing !== undefined) return channelTurn(existing)
    const id = input.id?.trim() || `channel_turn_${randomUUID().replaceAll('-', '')}`
    this.#db.prepare(
      'INSERT OR IGNORE INTO channel_turns(id, inbound_id, session_id, turn, status, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
    ).run(id, input.inboundId, input.sessionId, input.turn, 'open', now())
    const saved = this.#db.prepare('SELECT * FROM channel_turns WHERE inbound_id = ?').get(input.inboundId) as ChannelTurnRow | undefined
    if (saved === undefined) throw new Error('saved channel turn disappeared')
    return channelTurn(saved)
  }

  /**
   * Read one turn by inbound row.
   * @param inboundId - inbound row id.
   * @returns the turn, or null.
   */
  getChannelTurnByInbound(inboundId: string): ChannelTurn | null {
    const row = this.#db.prepare('SELECT * FROM channel_turns WHERE inbound_id = ?').get(inboundId) as ChannelTurnRow | undefined
    return row === undefined ? null : channelTurn(row)
  }

  /**
   * Complete or fail one channel turn.
   * @param inboundId - inbound row id.
   * @param status - completed or failed.
   * @returns the updated turn, or null.
   */
  completeChannelTurn(inboundId: string, status: 'completed' | 'failed'): ChannelTurn | null {
    const at = now()
    this.#db.prepare('UPDATE channel_turns SET status = ?, completed_at = ? WHERE inbound_id = ?').run(status, at, inboundId)
    return this.getChannelTurnByInbound(inboundId)
  }

  /**
   * Insert one outbound reply delivery idempotently.
   * @param input - reply identity, payload and retry baseline.
   * @returns the existing or newly inserted outbox row.
   */
  enqueueChannelOutbox(input: ChannelOutboxInput): ChannelOutbox {
    const existing = this.#db.prepare('SELECT * FROM channel_outbox WHERE reply_key = ?').get(input.replyKey) as ChannelOutboxRow | undefined
    if (existing !== undefined) return channelOutbox(existing)
    const id = input.id?.trim() || `channel_outbox_${randomUUID().replaceAll('-', '')}`
    const at = now()
    this.#db.prepare(
      'INSERT OR IGNORE INTO channel_outbox(id, inbound_id, session_id, turn, reply_key, platform_message_id, reply_kind, payload_json, status, attempt_count, next_attempt_at, lease_until, last_error, created_at, updated_at, sent_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?, NULL)',
    ).run(
      id, input.inboundId, input.sessionId, input.turn, input.replyKey, input.platformMessageId,
      input.replyKind, JSON.stringify(input.payload), 'pending', input.nextAttemptAt ?? at, at, at,
    )
    const saved = this.#db.prepare('SELECT * FROM channel_outbox WHERE reply_key = ?').get(input.replyKey) as ChannelOutboxRow | undefined
    if (saved === undefined) throw new Error('saved channel outbox disappeared')
    return channelOutbox(saved)
  }

  /**
   * List due outbox rows.
   * @param limit - maximum rows to return.
   * @returns pending/failed rows whose retry time has arrived.
   */
  listDueChannelOutbox(limit: number = 50): ChannelOutbox[] {
    const rows = this.#db.prepare(
      "SELECT * FROM channel_outbox WHERE status IN ('pending','failed') AND next_attempt_at <= ? AND (lease_until IS NULL OR lease_until <= ?) ORDER BY next_attempt_at, created_at LIMIT ?",
    ).all(now(), now(), limit) as ChannelOutboxRow[]
    return rows.map(channelOutbox)
  }

  /**
   * Claim one outbox row for delivery.
   * @param id - outbox row id.
   * @param leaseMs - delivery lease duration.
   * @returns the claimed row, or null when unavailable.
   */
  claimChannelOutbox(id: string, leaseMs: number = 60_000): ChannelOutbox | null {
    const at = now()
    const leaseUntil = new Date(Date.now() + leaseMs).toISOString()
    const result = this.#db.prepare(
      "UPDATE channel_outbox SET status = 'sending', lease_until = ?, updated_at = ? WHERE id = ? AND status IN ('pending','failed') AND (lease_until IS NULL OR lease_until <= ?)",
    ).run(leaseUntil, at, id, at)
    if (result.changes === 0) return null
    const row = this.#db.prepare('SELECT * FROM channel_outbox WHERE id = ?').get(id) as ChannelOutboxRow | undefined
    return row === undefined ? null : channelOutbox(row)
  }

  /**
   * Mark one outbox row sent.
   * @param id - outbox row id.
   * @returns the updated row, or null.
   */
  completeChannelOutbox(id: string): ChannelOutbox | null {
    const at = now()
    this.#db.prepare("UPDATE channel_outbox SET status = 'sent', sent_at = ?, lease_until = NULL, last_error = NULL, updated_at = ? WHERE id = ?")
      .run(at, at, id)
    const row = this.#db.prepare('SELECT * FROM channel_outbox WHERE id = ?').get(id) as ChannelOutboxRow | undefined
    return row === undefined ? null : channelOutbox(row)
  }

  /**
   * Record one outbox delivery failure and schedule a retry or dead-letter it.
   * @param id - outbox row id.
   * @param error - redacted delivery error.
   * @param maxAttempts - maximum attempts before dead-letter.
   * @returns the updated row, or null.
   */
  failChannelOutbox(id: string, error: string, maxAttempts: number = 5): ChannelOutbox | null {
    const row = this.#db.prepare('SELECT * FROM channel_outbox WHERE id = ?').get(id) as ChannelOutboxRow | undefined
    if (row === undefined) return null
    const attempts = row.attempt_count + 1
    const at = now()
    const status: ChannelOutboxStatus = attempts >= maxAttempts ? 'dead' : 'failed'
    const nextAttemptAt = new Date(Date.now() + Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 3_600_000)).toISOString()
    this.#db.prepare(
      'UPDATE channel_outbox SET status = ?, attempt_count = ?, next_attempt_at = ?, lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ?',
    ).run(status, attempts, nextAttemptAt, error.slice(0, 500), at, id)
    const saved = this.#db.prepare('SELECT * FROM channel_outbox WHERE id = ?').get(id) as ChannelOutboxRow | undefined
    return saved === undefined ? null : channelOutbox(saved)
  }
  /**
   * Read bindings for one Agent preset.
   * @param agentPreset - preset id.
   * @returns enabled and disabled bindings.
   */
  listBindings(agentPreset: string): CapabilityBinding[] {
    const rows = this.#db.prepare(
      'SELECT * FROM capability_bindings WHERE agent_preset = ? ORDER BY capability_id, instance_id',
    ).all(agentPreset) as BindingRow[]
    return rows.map(binding)
  }

  /**
   * Replace all bindings for one Agent preset in one transaction.
   * @param agentPreset - preset id.
   * @param bindings - complete new binding set.
   * @param actor - authenticated owner id.
   * @returns the saved bindings.
   */
  replaceBindings(agentPreset: string, bindings: readonly { capabilityId: string; instanceId: string; enabled: boolean }[], actor: string = 'owner'): CapabilityBinding[] {
    const at = now()
    this.#transaction(() => {
      this.#db.prepare('DELETE FROM capability_bindings WHERE agent_preset = ?').run(agentPreset)
      for (const item of bindings) {
        const instance = this.getInstance(item.instanceId)
        if (instance === null || instance.capabilityId !== item.capabilityId) {
          throw new CapabilityStoreError('CAPABILITY_INSTANCE_MISMATCH', `instance ${item.instanceId} does not belong to ${item.capabilityId}`)
        }
        if (item.enabled && instance.status !== 'enabled') {
          throw new CapabilityStoreError('CAPABILITY_INSTANCE_UNAVAILABLE', `instance ${item.instanceId} is not enabled`)
        }
        if (item.enabled && instance.capabilityId === 'database') {
          const allowed = instance.accessPolicy.allowed_tables
          const hasTable = Array.isArray(allowed)
            ? allowed.length > 0
            : typeof allowed === 'object' && allowed !== null
              && Object.values(allowed as Record<string, unknown>).some(value => Array.isArray(value) && value.length > 0)
          if (!hasTable) {
            throw new CapabilityStoreError(
              'CAPABILITY_CONFIG_INVALID',
              `database instance ${item.instanceId} must authorize at least one table before binding`,
            )
          }
        }
        this.#db.prepare(
          'INSERT INTO capability_bindings(agent_preset, capability_id, instance_id, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(agentPreset, item.capabilityId, item.instanceId, item.enabled ? 1 : 0, at, at)
      }
      this.#appendAudit(actor, 'capability.bindings.update', agentPreset, 'ok', { count: bindings.length })
      this.#appendOutbox('capability.bindings.updated', { agent_preset: agentPreset, count: bindings.length })
    })
    return this.listBindings(agentPreset)
  }

  /**
   * Whether this preset has ever been configured by the capability center.
   * replaceBindings persists an audit row even for an empty set, so this is
   * the explicit fail-closed signal rather than presence of a binding row.
   * @param agentPreset - preset whose configuration state is read.
   * @returns whether the preset has ever been configured in the capability center.
   */
  hasBindings(agentPreset: string): boolean {
    const row = this.#db.prepare(
      "SELECT 1 AS present FROM capability_audit WHERE action = 'capability.bindings.update' AND target = ? LIMIT 1",
    ).get(agentPreset) as { present?: number } | undefined
    return row?.present === 1
  }

  /**
   * Find one instance by its id, display name or configured default database.
   *
   * This is the key collision check the database tools use before falling back
   * to the legacy datasource file: a capability-managed instance must never be
   * reachable through a second, unaudited resolver.
   * @param capabilityId - capability family to search.
   * @param key - model-supplied identifier.
   * @returns the matching instance view, or null when no instance claims the key.
   */
  findInstanceByKey(capabilityId: string, key: string): IntegrationInstanceView | null {
    const wanted = key.trim()
    if (wanted === '') return null
    return this.listInstances(capabilityId).find(item =>
      item.instanceId === wanted
      || item.name === wanted
      || item.config.database === wanted,
    ) ?? null
  }

  /**
   * List every enabled, authorized runtime instance for one capability.
   * @param agentPreset - preset whose enabled bindings are authorized.
   * @param capabilityId - capability family, normally `database`.
   * @returns runtime rows with sealed credentials already opened for this call.
   */
  listRuntimes(agentPreset: string, capabilityId: string): CapabilityRuntime[] {
    const bindings = this.listBindings(agentPreset)
      .filter(item => item.enabled && item.capabilityId === capabilityId)
    const rows: CapabilityRuntime[] = []
    for (const item of bindings) {
      try {
        rows.push(this.resolveRuntime(agentPreset, capabilityId, item.instanceId))
      } catch (error) {
        if (error instanceof CapabilityError && error.code === 'CAPABILITY_INSTANCE_UNAVAILABLE') continue
        throw error
      }
    }
    return rows
  }

  /**
   * Resolve exactly one enabled instance for a capability and open its secret.
   * @param agentPreset - authenticated preset id.
   * @param capabilityId - capability to resolve.
   * @param requestedInstanceId - optional explicit instance id or alias.
   * @returns runtime data for a handler.
   */
  resolveRuntime(agentPreset: string, capabilityId: string, requestedInstanceId?: string): CapabilityRuntime {
    const candidates = this.listBindings(agentPreset).filter(item => item.enabled && item.capabilityId === capabilityId)
    if (candidates.length === 0) {
      throw new CapabilityError('CAPABILITY_BINDING_MISSING', `Agent ${agentPreset} has no authorized ${capabilityId} instance`)
    }
    const requested = requestedInstanceId?.trim() ?? ''
    const selected = requested === ''
      ? candidates
      : candidates.filter((item) => {
        const instance = this.getInstance(item.instanceId)
        return item.instanceId === requested
          || instance?.name === requested
          || instance?.config.database === requested
      })
    if (selected.length === 0) {
      const available = candidates.map((item) => {
        const instance = this.getInstance(item.instanceId)
        return instance === null ? item.instanceId : `${instance.name}（${item.instanceId}）`
      }).join('、')
      throw new CapabilityError(
        'CAPABILITY_BINDING_MISSING',
        `Agent ${agentPreset} has no authorized ${capabilityId} instance named "${requested}". Authorized instances: ${available}`,
      )
    }
    if (selected.length > 1) {
      throw new CapabilityError('CAPABILITY_BINDING_AMBIGUOUS', `Agent ${agentPreset} has multiple ${capabilityId} instances`)
    }
    const selectedBinding = selected[0]
    if (selectedBinding === undefined) {
      throw new CapabilityError('CAPABILITY_BINDING_MISSING', `Agent ${agentPreset} has no authorized ${capabilityId} instance`)
    }
    const row = this.#db.prepare(
      'SELECT * FROM capability_instances WHERE instance_id = ?',
    ).get(selectedBinding.instanceId) as InstanceRow | undefined
    if (row === undefined) {
      throw new CapabilityError('CAPABILITY_INSTANCE_UNAVAILABLE', `instance ${selectedBinding.instanceId} is missing`)
    }
    if (row.status !== 'enabled') {
      throw new CapabilityError('CAPABILITY_INSTANCE_UNAVAILABLE', `instance ${row.instance_id} is disabled`)
    }
    const credentialRequired = this.getCapability(row.capability_id)?.credentialRequired ?? true
    let secret: string | null = null
    if (row.credential_cipher !== null) {
      try {
        secret = openCapabilitySecret(this.#key, row.instance_id, row.credential_cipher)
      } catch {
        throw new CapabilityError('CREDENTIAL_DECRYPT_FAILED', `credential for ${row.instance_id} cannot be decrypted`)
      }
    } else if (credentialRequired) {
      throw new CapabilityError('CREDENTIAL_UNAVAILABLE', `credential missing for ${row.instance_id}`)
    }
    return {
      agentPreset,
      capabilityId: row.capability_id,
      instanceId: row.instance_id,
      name: row.name,
      config: parseJsonObject(row.config_json),
      accessPolicy: parseJsonObject(row.access_policy_json),
      secret,
      credentialGeneration: row.credential_updated_at ?? row.updated_at,
    }
  }

  /**
   * Read the newest control-plane audit rows.
   * @param limit - maximum rows.
   * @returns newest rows first, without secret material.
   */
  listAudit(limit: number = 50): readonly Record<string, unknown>[] {
    const rows = this.#db.prepare(
      'SELECT seq, actor, action, target, result, detail_json, at FROM capability_audit ORDER BY seq DESC LIMIT ?',
    ).all(limit) as Record<string, unknown>[]
    return rows.map(row => ({
      seq: row.seq,
      actor: row.actor,
      action: row.action,
      target: row.target,
      result: row.result,
      detail: parseJsonObject(String(row.detail_json)),
      at: row.at,
    }))
  }

  /** Refresh built-in definitions without touching deployment data. */
  #syncDefinitions(): void {
    const existing = new Set(
      (this.#db.prepare('SELECT capability_id FROM capability_definitions').all() as { capability_id: string }[])
        .map(row => row.capability_id),
    )
    const at = now()
    const update = this.#db.prepare(
      'UPDATE capability_definitions SET name = ?, category = ?, provider = ?, description = ?, transports = ?, ' +
      'config_schema = ?, risk_level = ?, authorization_capability_id = ?, supports_instances = ?, ' +
      'credential_required = ?, updated_at = ? WHERE capability_id = ?',
    )
    const insert = this.#db.prepare(
      'INSERT INTO capability_definitions ' +
      '(capability_id, name, category, provider, description, transports, config_schema, risk_level, ' +
      'authorization_capability_id, supports_instances, credential_required, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    this.#transaction(() => {
      const builtIn = new Set(BUILTIN_CAPABILITIES.map(item => item.capabilityId))
      const remove = this.#db.prepare('DELETE FROM capability_definitions WHERE capability_id = ?')
      for (const capabilityId of existing) {
        if (!builtIn.has(capabilityId)) remove.run(capabilityId)
      }
      for (const item of BUILTIN_CAPABILITIES) {
        const transports = JSON.stringify(item.transports)
        const schema = JSON.stringify(item.configSchema)
        if (existing.has(item.capabilityId)) {
          update.run(
            item.name, item.category, item.provider, item.description, transports, schema,
            item.riskLevel, item.authorizationCapabilityId, item.supportsInstances ? 1 : 0,
            item.credentialRequired ? 1 : 0, at, item.capabilityId,
          )
        } else {
          insert.run(
            item.capabilityId, item.name, item.category, item.provider, item.description,
            transports, schema, item.riskLevel, item.authorizationCapabilityId,
            item.supportsInstances ? 1 : 0, item.credentialRequired ? 1 : 0, at, at,
          )
        }
      }
    })
  }

  #seed(db: DatabaseSync): void {
    const at = now()
    const statement = db.prepare(
      'INSERT INTO capability_definitions ' +
      '(capability_id, name, category, provider, description, transports, config_schema, risk_level, authorization_capability_id, supports_instances, credential_required, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    for (const item of BUILTIN_CAPABILITIES) {
      statement.run(
        item.capabilityId,
        item.name,
        item.category,
        item.provider,
        item.description,
        JSON.stringify(item.transports),
        JSON.stringify(item.configSchema),
        item.riskLevel,
        item.authorizationCapabilityId,
        item.supportsInstances ? 1 : 0,
        item.credentialRequired ? 1 : 0,
        at,
        at,
      )
    }
    db.prepare('INSERT INTO capability_meta(key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION))
  }

  #appendAudit(actor: string, action: string, target: string, result: 'ok' | 'fail', detail: Record<string, unknown>): void {
    this.#db.prepare(
      'INSERT INTO capability_audit(actor, action, target, result, detail_json, at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(actor, action, target, result, JSON.stringify(detail), now())
  }

  #appendOutbox(eventType: string, payload: Record<string, unknown>): void {
    this.#db.prepare(
      'INSERT INTO capability_outbox(event_type, payload_json, created_at) VALUES (?, ?, ?)',
    ).run(eventType, JSON.stringify(payload), now())
  }

  #transaction<T>(fn: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }
}

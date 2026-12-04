/**
 * Versioned SQLite schema for the capability and channel control plane.
 *
 * One database owns definitions, instances, sealed credential ciphertext,
 * Agent bindings, channel routing, durable inbound/outbound state, audit and
 * the outbox. Mutations that span those tables use the same connection and
 * transaction.
 *
 * @module @agentops/dsh-capability/schema
 */

import type { DatabaseSync } from 'node:sqlite'

/** Schema generation written to `PRAGMA user_version`. */
export const SCHEMA_VERSION = 3

/** Table names owned by this package. */
export const CAPABILITY_TABLES = [
  'capability_definitions',
  'capability_instances',
  'capability_bindings',
  'capability_audit',
  'capability_outbox',
  'capability_meta',
  'channel_app_identities',
  'bot_bindings',
  'channel_sessions',
  'channel_inbound',
  'channel_turns',
  'channel_outbox',
] as const

const CAPABILITY_SCHEMA_SQL = `
  CREATE TABLE capability_definitions (
    capability_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    provider TEXT NOT NULL,
    description TEXT NOT NULL,
    transports TEXT NOT NULL,
    config_schema TEXT NOT NULL,
    risk_level TEXT NOT NULL CHECK (risk_level IN ('low','medium','high')),
    authorization_capability_id TEXT NOT NULL,
    supports_instances INTEGER NOT NULL CHECK (supports_instances IN (0,1)),
    credential_required INTEGER NOT NULL CHECK (credential_required IN (0,1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE capability_instances (
    instance_id TEXT PRIMARY KEY,
    capability_id TEXT NOT NULL REFERENCES capability_definitions(capability_id),
    name TEXT NOT NULL,
    config_json TEXT NOT NULL,
    access_policy_json TEXT NOT NULL,
    credential_cipher TEXT,
    credential_updated_at TEXT,
    status TEXT NOT NULL CHECK (status IN ('enabled','disabled','error')),
    last_test_status TEXT CHECK (last_test_status IN ('succeeded','failed')),
    last_test_at TEXT,
    last_test_error TEXT,
    created_by TEXT,
    updated_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX capability_instances_capability
    ON capability_instances(capability_id, created_at DESC);

  CREATE TABLE capability_bindings (
    agent_preset TEXT NOT NULL,
    capability_id TEXT NOT NULL,
    instance_id TEXT NOT NULL REFERENCES capability_instances(instance_id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (agent_preset, capability_id, instance_id)
  );
  CREATE INDEX capability_bindings_agent ON capability_bindings(agent_preset, enabled);

  CREATE TABLE capability_audit (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('ok','fail')),
    detail_json TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX capability_audit_target ON capability_audit(target, seq DESC);

  CREATE TABLE capability_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    published_at TEXT
  );
  CREATE INDEX capability_outbox_pending ON capability_outbox(published_at, seq);

  CREATE TABLE capability_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`

const CHANNEL_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS channel_app_identities (
    platform TEXT NOT NULL CHECK (platform IN ('feishu','wecom')),
    external_app_id TEXT NOT NULL,
    channel_instance_id TEXT NOT NULL UNIQUE REFERENCES capability_instances(instance_id) ON DELETE CASCADE,
    installation_generation INTEGER NOT NULL CHECK (installation_generation >= 1),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (platform, external_app_id)
  );
  CREATE INDEX IF NOT EXISTS channel_app_identities_instance
    ON channel_app_identities(channel_instance_id);

  CREATE TABLE IF NOT EXISTS bot_bindings (
    channel_instance_id TEXT PRIMARY KEY REFERENCES capability_instances(instance_id) ON DELETE CASCADE,
    agent_preset TEXT NOT NULL,
    permission_preset TEXT NOT NULL,
    workspace_path TEXT NOT NULL,
    deployment_mode TEXT NOT NULL CHECK (deployment_mode IN ('personal','trusted_group')),
    owner_external_user_id TEXT,
    allowed_chat_ids_json TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
      (deployment_mode = 'personal' AND owner_external_user_id IS NOT NULL)
      OR (deployment_mode = 'trusted_group' AND owner_external_user_id IS NULL)
    )
  );

  CREATE TABLE IF NOT EXISTS channel_sessions (
    id TEXT PRIMARY KEY,
    channel_instance_id TEXT NOT NULL REFERENCES capability_instances(instance_id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('feishu','wecom')),
    external_chat_id TEXT NOT NULL,
    external_thread_id TEXT NOT NULL,
    external_conversation_key TEXT NOT NULL,
    session_id TEXT NOT NULL UNIQUE,
    agent_preset_snapshot TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('creating','ready','archived','error')),
    title TEXT,
    last_active_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(channel_instance_id, external_conversation_key)
  );
  CREATE INDEX IF NOT EXISTS channel_sessions_instance_status
    ON channel_sessions(channel_instance_id, status, last_active_at DESC);

  CREATE TABLE IF NOT EXISTS channel_inbound (
    id TEXT PRIMARY KEY,
    channel_instance_id TEXT NOT NULL REFERENCES capability_instances(instance_id) ON DELETE CASCADE,
    platform_event_id TEXT NOT NULL,
    platform_message_id TEXT NOT NULL,
    external_chat_id TEXT NOT NULL,
    external_thread_id TEXT NOT NULL,
    external_user_id TEXT NOT NULL,
    source_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('received','processing','done','failed')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(channel_instance_id, platform_event_id),
    UNIQUE(channel_instance_id, platform_message_id)
  );
  CREATE INDEX IF NOT EXISTS channel_inbound_status
    ON channel_inbound(status, created_at);

  CREATE TABLE IF NOT EXISTS channel_turns (
    id TEXT PRIMARY KEY,
    inbound_id TEXT NOT NULL UNIQUE REFERENCES channel_inbound(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    turn INTEGER NOT NULL CHECK (turn >= 1),
    status TEXT NOT NULL CHECK (status IN ('open','completed','failed')),
    created_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS channel_turns_session
    ON channel_turns(session_id, turn);

  CREATE TABLE IF NOT EXISTS channel_outbox (
    id TEXT PRIMARY KEY,
    inbound_id TEXT NOT NULL REFERENCES channel_inbound(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    turn INTEGER NOT NULL CHECK (turn >= 1),
    reply_key TEXT NOT NULL UNIQUE,
    platform_message_id TEXT NOT NULL,
    reply_kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','sending','sent','failed','dead')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    next_attempt_at TEXT NOT NULL,
    lease_until TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    sent_at TEXT
  );
  CREATE INDEX IF NOT EXISTS channel_outbox_due
    ON channel_outbox(status, next_attempt_at, lease_until);
`

/**
 * Create the current schema in an empty database.
 * @param db - open handle; the caller owns the surrounding transaction.
 */
export function createCapabilitySchema(db: DatabaseSync): void {
  db.exec(CAPABILITY_SCHEMA_SQL)
  db.exec(CHANNEL_SCHEMA_SQL)
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
}

/**
 * Migrate a valid predecessor schema to the current version.
 * @param db - open handle; the caller owns the surrounding transaction.
 * @param version - the already-read predecessor version.
 */
export function migrateCapabilitySchema(db: DatabaseSync, version: number): void {
  if (version === 0) {
    createCapabilitySchema(db)
    return
  }
  if (version === 1) {
    db.exec(CHANNEL_SCHEMA_SQL)
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    return
  }
  if (version === 2) {
    db.exec('ALTER TABLE channel_sessions ADD COLUMN title TEXT')
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    return
  }

  if (version !== SCHEMA_VERSION) {
    throw new Error(`capability database schema version ${version} cannot migrate to ${SCHEMA_VERSION}`)
  }
}

/**
 * Read the stored schema version.
 * @param db - open handle.
 * @returns the user-version integer, or 0 when absent.
 */
export function readSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as Record<string, number> | undefined
  const value = row === undefined ? 0 : Object.values(row)[0]
  return typeof value === 'number' ? value : 0
}

/**
 * Reject a database that is not exactly at this package's schema generation.
 * @param db - open handle.
 */
export function assertCapabilitySchema(db: DatabaseSync): void {
  const version = readSchemaVersion(db)
  if (version !== SCHEMA_VERSION) {
    throw new Error(`capability database schema version ${version} is not ${SCHEMA_VERSION}`)
  }
}

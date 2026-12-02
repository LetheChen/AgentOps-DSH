import assert from 'node:assert/strict'
import test from 'node:test'

import { CAPABILITY_TABLES, SCHEMA_VERSION, createCapabilitySchema, migrateCapabilitySchema, readSchemaVersion } from '../src/schema.ts'
import { DatabaseSync } from 'node:sqlite'

void test('schema creates the versioned capability tables', () => {
  const db = new DatabaseSync(':memory:')
  try {
    createCapabilitySchema(db)
    assert.equal(readSchemaVersion(db), SCHEMA_VERSION)
    const names = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(row => row.name))
    for (const name of CAPABILITY_TABLES) assert.equal(names.has(name), true, name)
  } finally {
    db.close()
  }
})

void test('migrates a version-one database by adding channel tables', () => {
  const db = new DatabaseSync(':memory:')
  try {
    createCapabilitySchema(db)
    for (const table of [
      'channel_outbox',
      'channel_turns',
      'channel_inbound',
      'channel_sessions',
      'bot_bindings',
      'channel_app_identities',
    ]) db.exec(`DROP TABLE ${table}`)
    db.exec('PRAGMA user_version = 1')
    migrateCapabilitySchema(db, 1)
    assert.equal(readSchemaVersion(db), SCHEMA_VERSION)
    const names = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(row => row.name))
    for (const table of ['channel_app_identities', 'bot_bindings', 'channel_sessions', 'channel_inbound', 'channel_turns', 'channel_outbox']) {
      assert.equal(names.has(table), true, table)
    }
  } finally {
    db.close()
  }
})

void test('migrates a version-two database by adding the session title column', () => {
  const db = new DatabaseSync(':memory:')
  try {
    createCapabilitySchema(db)
    db.exec('ALTER TABLE channel_sessions DROP COLUMN title')
    db.exec('PRAGMA user_version = 2')
    migrateCapabilitySchema(db, 2)
    assert.equal(readSchemaVersion(db), SCHEMA_VERSION)
    const names = new Set((db.prepare("SELECT name FROM pragma_table_info('channel_sessions')").all() as { name: string }[]).map(row => row.name))
    assert.equal(names.has('title'), true)
  } finally {
    db.close()
  }
})

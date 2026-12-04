---
kind: upgrade-guide
description: 'The AgentOps capability database moves to schema version 3 and channel sessions gain a title column.'
---

# AgentOps capability database v3 channel session titles

English | [中文](guide.zh.md)

## Change

@agentops/dsh-capability moves $DSH_HOME/agentops/capabilities.db from schema version 2 to version 3. Opening a version-2 database now adds a title column to channel_sessions; every existing row keeps a null title and keeps its session id.

The channel gateway records the first user message text of each external conversation, trimmed and truncated to 40 characters, as that conversation session title. The capability-center external-session list shows this title in place of the raw DSH Session id whenever a title exists, and falls back to the session id for older rows without one.

The store refuses a database at an unsupported version. A downgrade to a build that only accepts version 2 cannot open a migrated database.

## Migration

1. Stop every profile or process that opens $DSH_HOME/agentops/capabilities.db.
2. Copy the database and any -wal/-shm files to a backup location.
3. Start the upgraded dsh profile. The capability store migrates the database in one transaction and records PRAGMA user_version = 3.
4. Confirm the migration: run PRAGMA table_info(channel_sessions) on capabilities.db and check that it lists a title column, then open the capability-center external-session list and check that new conversations show their first message as the session title.
5. Do not point an older build at the migrated file. If rollback is required, restore the backup and keep the older build isolated from the migrated database.

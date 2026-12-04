---
kind: upgrade-guide
description: "The AgentOps capability database adds v2 channel tables and new Feishu/WeCom application bot definitions."
---

# AgentOps capability database v2

English | [中文](guide.zh.md)

## Change

`@agentops/dsh-capability` moves `$DSH_HOME/agentops/capabilities.db` from schema version 1 to version 2. Opening a version-1 database now adds the channel application identity, bot binding, conversation session, inbound delivery, turn correlation and reply outbox tables. Existing capability definitions, instances, preset bindings, audit rows and capability outbox rows remain in place.

The package also adds the `feishu-im` and `wecom-app` capability definitions. The AgentOps bundle mounts `@agentops/dsh-channel-gateway`, which supports Feishu WebSocket or signed callback ingress, supports WeCom callbacks, and routes each external conversation to one preset Agent Session. Bot bindings require an absolute `workspace_path`; bot routing remains separate from preset tool bindings. Profiles that do not expose callbacks or create bot bindings keep their existing tool behavior.

The store refuses a database at an unsupported version. A downgrade to a build that only accepts version 1 cannot open a migrated database.

## Migration

1. Stop every profile or process that opens `$DSH_HOME/agentops/capabilities.db`.
2. Copy the database and any `-wal`/`-shm` files to a backup location.
3. Start the upgraded `dsh` profile. The capability store migrates the database in one transaction and records `PRAGMA user_version = 2`.
4. Confirm that `capabilities.db` contains `channel_app_identities`, `bot_bindings`, `channel_sessions`, `channel_inbound`, `channel_turns` and `channel_outbox`, and that the capability catalogue lists `feishu-im` and `wecom-app`.
5. Do not point an older build at the migrated file. If rollback is required, restore the backup and keep the older build isolated from the migrated database.

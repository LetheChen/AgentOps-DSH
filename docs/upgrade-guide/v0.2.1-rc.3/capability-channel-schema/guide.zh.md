---
kind: upgrade-guide
description: "AgentOps 能力数据库新增 v2 渠道表与飞书/企微应用机器人定义。"
---

# AgentOps 能力数据库 v2

[English](guide.md) | 中文

## 变更

`@agentops/dsh-capability` 将 `$DSH_HOME/agentops/capabilities.db` 从 schema version 1 升到 2。打开 version 1 数据库时会新增渠道应用身份、机器人绑定、外部会话、入站消息、turn 关联和回复 outbox 表；已有的能力定义、实例、preset 绑定、审计和 capability outbox 数据保持不变。

包内新增 `feishu-im` 与 `wecom-app` 能力定义。AgentOps bundle 会挂载 `@agentops/dsh-channel-gateway`，支持飞书 WebSocket 或带签名回调入站，也支持企业微信回调，并把每个外部会话路由到一个 preset Agent Session。机器人绑定必须填写绝对 `workspace_path`；机器人路由仍与 preset 工具绑定分离。没有开放回调或没有创建机器人绑定的 profile 保持现有工具行为。

存储会拒绝不支持的数据库版本。降级到只接受 version 1 的旧构建时，旧构建无法打开已迁移的数据库。

## 迁移

1. 停止所有打开 `$DSH_HOME/agentops/capabilities.db` 的 profile 或进程。
2. 备份数据库以及同目录中的 `-wal`/`-shm` 文件。
3. 启动升级后的 `dsh` profile。能力存储会在一个事务中完成迁移，并写入 `PRAGMA user_version = 2`。
4. 确认 `capabilities.db` 中存在 `channel_app_identities`、`bot_bindings`、`channel_sessions`、`channel_inbound`、`channel_turns` 和 `channel_outbox`，且能力目录中出现 `feishu-im` 与 `wecom-app`。
5. 不要让旧构建指向已迁移的数据库。如果需要回滚，恢复备份，并让旧构建与迁移后的数据库隔离。

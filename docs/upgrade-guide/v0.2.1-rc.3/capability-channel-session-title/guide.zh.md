---
kind: upgrade-guide
description: 'AgentOps 能力数据库升到 schema version 3，外部会话新增标题列。'
---

# AgentOps 能力数据库 v3 外部会话标题

[English](guide.md) | 中文

## 变更

@agentops/dsh-capability 将 /agentops/capabilities.db 从 schema version 2 升到 3。打开 version 2 数据库时，channel_sessions 表新增 title 列；已有数据行的 title 保持为空，会话 ID 保持不变。

渠道网关会把每个外部会话的首条用户消息文本（去空白并截断到 40 个字符）记录为该会话的标题。能力中心的外部会话列表在存在标题时显示该标题，替代原始 DSH Session ID；对没有标题的历史数据行，仍回退显示会话 ID。

存储会拒绝不支持的数据库版本。降级到只接受 version 2 的旧构建时，旧构建无法打开已迁移的数据库。

## 迁移

1. 停止所有打开 /agentops/capabilities.db 的 profile 或进程。
2. 备份数据库以及同目录中的 -wal/-shm 文件。
3. 启动升级后的 dsh profile。能力存储会在一个事务中完成迁移，并写入 PRAGMA user_version = 3。
4. 确认迁移结果：对 capabilities.db 执行 PRAGMA table_info(channel_sessions)，确认其中包含 title 列；再打开能力中心外部会话列表，确认新会话以首条消息作为会话标题显示。
5. 不要让旧构建指向已迁移的数据库。如果需要回滚，恢复备份，并让旧构建与迁移后的数据库隔离。

---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-29-channel-message-source

[English](2026-11-29-channel-message-source.md) | 中文

## 概述

新增飞书与企业微信入站会话使用的 channel 消息来源变体。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-channel-message-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-22-action-card-status"
    after: "10b02368c98edbfde86c2bafe0dfe98e8238faf326e9c1053cd354d63874c509"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-22-action-card-status"
    after: "21fb6cb3afee6ce6f1fcf34953627352a32389d36627d972aed87fa02f052b38"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-22-action-card-status"
    after: "2e00a054f3672583dea4e2cddb2b8d6cd66b16e92d41bf75a658bc7df81bf1c6"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-22-action-card-status"
    after: "f0a2800b9f8b6b38dee807f01a43bc703ecbbc57d05397125ce3fcc9b8105261"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有持久化消息保持有效，因为本次只增加可合并扩展的 source 变体。本版本写入的记录携带 source.kind = channel 以及平台、实例、会话、用户和消息标识；读取方保留这些 JSON 字段，即使不渲染频道输入，也仍保留消息内容与 turn 结构。

<a id="verification"></a>
## 验证

pnpm --filter @agentops/dsh-channel-gateway test：12 个测试通过。pnpm run build:check：Host 与 Client 聚合检查通过。

<a id="dev-note"></a>
## 开发备注

无。

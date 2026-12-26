---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-27-channel-context-source

[English](2026-12-27-channel-context-source.md) | 中文

## 概述

新增 channel-context 消息来源变体，用于模型可见的频道上下文快照。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-27-channel-context-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-29-channel-message-source"
    after: "3760d51a078758d7f9e43c252c7f85c0ece2d43864a13e1875e2401af8859b4b"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-29-channel-message-source"
    after: "3d6f9406e252de53dfb11a17ffd391eac54cda1ac20064f6dc3cce88c6330c37"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-29-channel-message-source"
    after: "f8acd96d9982e0dcaabe2a776078b5c0a6782b7e90c83aca12e5ecebce21cbc8"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-29-channel-message-source"
    after: "cd5a9226a09ddebe711da1371b920c9be0cd3d0c899476453fd8be17636b9427"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有持久化记录仍然有效，因为该变体只是向可合并扩展的 MessageSourceMap 追加一个新种类。当前 V4 读取器接受任意非空的生产者来源 kind，并保留未知来源的 JSON 元数据；不支持 channel-gateway 的读取器仍会把该用户消息内容送入模型请求，并忽略其来源元数据。新读取器兼容全部旧来源种类，只把 channel-context 作为信息性快照处理，不依赖它做校验、回放或权限判断。

<a id="verification"></a>
## 验证

pnpm --filter @agentops/dsh-channel-gateway test：29 个测试通过。pnpm run build：10 项门禁通过。

<a id="dev-note"></a>
## 开发备注

无。

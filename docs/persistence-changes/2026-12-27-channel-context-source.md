---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-27-channel-context-source

English | [中文](2026-12-27-channel-context-source.zh.md)

## Summary

Adds the channel-context message-source variant used by model-visible channel snapshots.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing persisted records remain valid because the variant is additive to the merge-extensible MessageSourceMap. Current V4 readers admit any nonempty producer source kind and preserve unknown attribution JSON; readers without channel-gateway support still include the user message content in model requests and ignore the source metadata. New readers preserve all old source kinds and treat only channel-context as an informational snapshot with no validation, replay, or authority decision attached to it.

<a id="verification"></a>
## Verification

pnpm --filter @agentops/dsh-channel-gateway test: 29 tests passed. pnpm run build: 10 gates passed.

<a id="dev-note"></a>
## Dev Note

None.

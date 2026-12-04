---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-29-channel-message-source

English | [中文](2026-11-29-channel-message-source.zh.md)

## Summary

Adds the channel message-source variant used by inbound Feishu and WeCom conversations.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing persisted messages remain valid because this change only adds a merge-extensible source variant. Records written by this release carry source.kind = channel with platform, instance, conversation, user, and message identifiers; readers preserve those JSON fields, while readers that do not render channel input still retain the message content and turn structure.

<a id="verification"></a>
## Verification

pnpm --filter @agentops/dsh-channel-gateway test: 12 tests passed. pnpm run build:check: host and client aggregate checks passed.

<a id="dev-note"></a>
## Dev Note

None.

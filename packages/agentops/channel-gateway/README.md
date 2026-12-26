---
description: "Route signed Feishu and WeCom bot callbacks into one preset Agent Session, then stream or deliver durable replies through the platform application API."
kind: "package-reference"
---

# @agentops/dsh-channel-gateway

English | [中文](README.zh.md)

## Summary

Mount this Host plugin to let one Feishu or WeCom bot drive one preset Agent over WebSocket or signed, encrypted callbacks. Bindings choose the preset, permissions, workspace, and deployment policy; one DSH Session serves each chat. Every channel-bound turn has a durable model-visible channel snapshot; continuation turns reply back to the channel. Accepted messages get immediate acknowledgement, assistant deltas update one Feishu card, and turn completion falls back to outbox delivery. Archived Sessions restart fresh.

Bot routing is separate from capability authorization: a bot instance chooses a preset Agent, which keeps its existing capability bindings.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount it after `@agentops/dsh-capability` and a Web profile that provides `webServer`. Create a `feishu-im` or `wecom-app` instance with its application credential, then save one bot binding with the target preset, permission preset, absolute workspace path, deployment mode, owner or trusted chat ids. Feishu WebSocket delivery needs only the App ID and App Secret and the matching event subscription; Feishu webhook delivery additionally needs its Verification Token and Encrypt Key.

```yaml
- id: agentops-channel-gateway
  name: '@agentops/dsh-channel-gateway'
  config:
    basePath: /agentops/channels
    maxBodyBytes: 1048576
    outboxIntervalMs: 2000
    outboxMaxAttempts: 5
    outboxLeaseMs: 60000
```

WebSocket-mode Feishu instances need no public callback URL. Webhook-mode Feishu and WeCom instances use:

| Platform | Callback URL |
|---|---|
| Feishu | `https://<host>/agentops/channels/<instanceId>/feishu` |
| WeCom | `https://<host>/agentops/channels/<instanceId>/wecom` |

WeCom intelligent robots use `wecom-aibot` instances: create the instance with the robot Bot ID and a `{version, secret}` credential; the gateway connects to `wss://openws.work.weixin.qq.com` and needs no public callback URL.

Feishu WebSocket delivery requires `im.message.receive_v1` to be enabled on the application. The callback routes are public at the HTTP carrier layer but authenticate every event with the platform signature and the sealed instance credential. They do not accept the Web GUI owner cookie as platform authentication.

-----


<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Responsibility |
|---|---|
| `src/dsh.ts` | Root plugin composition, route registration, and outbox lifecycle |
| `src/context.ts` | Model-visible channel snapshot injection from `agent/pre-step` |
| `src/http.ts` | Public Feishu and WeCom callback routes |
| `src/feishu.ts` | Feishu signature verification, payload decryption, normalization, markdown card replies, and card updates |
| `src/feishu-ws.ts` | Official Feishu WebSocket long connection and flattened-event normalization |
| `src/wecom.ts` | WeCom signature verification, AES-CBC decryption, XML normalization, and application-message delivery |
| `src/wecom-aibot-ws.ts` | WeCom intelligent-robot WebSocket long connection, frame registry, and streaming replies |
| `src/ingress.ts` | Deployment policy, inbound deduplication, conversation-to-Session binding, and Agent submission |
| `src/session.ts` | Live reuse, cold `resume`, new `create`, and explicit preset mount |
| `src/reply-collector.ts` | `user/message` correlation, continuation-turn channel routing, assistant-stream card updates, turn completion, and outbox fallback |
| `src/outbox.ts` | Leased retry worker for Feishu and WeCom replies, including proactive WeCom aibot fallback |

The first message in an external conversation fixes its preset snapshot. A live Agent is reused without calling `resume`; a cold ready Session uses `agents.resume`; a new conversation uses `agents.create`. Every cold or new Agent mounts the selected preset explicitly. The inbound delivery is committed before Agent submission, and a failed setup marks both the channel Session and inbound row failed.

Before the first model request of each turn, the gateway prepends a `channel-context` user message to a channel-bound Session. The snapshot names the platform, channel instance, external chat or thread, latest sender, and whether the turn is a channel request, continuation, or Web-originated prompt. The message is logged with the other admitted user messages, so request reconstruction and resume keep seeing it. A continuation turn with no channel input of its own resolves the Session's latest correlated inbound and routes its final assistant text to that conversation; a Web-originated turn stays Web-only.

Every accepted message enqueues an immediate acknowledgement. While the turn runs, `agent/assistant-stream` text deltas are throttled into one interactive markdown card. `turn/end` finalizes that card and skips the final outbox row; if the card cannot be created or updated, the collector writes one final outbox row instead. The worker claims with a lease, sends through the platform API, and records retries or a dead letter. A Feishu reply targets the original message id so thread attribution remains correct. WeCom application replies use the inbound sender id as `touser` and are delivered as plain text at turn end. A WeCom intelligent robot first replies through the originating callback frame; when that frame is unavailable or rejected, the outbox falls back to proactive `aibot_send_msg` delivery to the chat id. Each outbox row carries its own stream identity so it cannot reuse the acknowledgement stream.

</details>

-----


<a id="further-exploration"></a>
## Further Exploration

- [`../capability/`](../capability/README.md) — the credential store, bot binding, channel state, and control-plane routes
- [`../ui-capability/`](../ui-capability/README.md) — the Bot bindings page
- [`../bundle/`](../bundle/README.md) — the AgentOps bundle row and callback configuration

-----


<a id="model-experience"></a>
## Model Experience

Indirectly, through normalized channel user messages and one durable `channel-context` snapshot per channel-bound turn injected at `agent/pre-step`, which states the platform, external conversation, latest sender, and reply routing and distinguishes channel requests and continuations from Web-originated turns.

#### KV Cache effect

Channel traffic uses the selected preset, model route, and system prompt unchanged; the snapshot is appended to the turn's user history as a logged `user/message` event, so it can be reconstructed from the Session log without rewriting the system prompt or earlier committed messages.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Inbound text only** — Feishu text and rich-text posts and WeCom text messages are accepted; inbound cards, files, images, and voice are not. Outbound Feishu replies use interactive markdown cards with a plain-text fallback; WeCom replies are plain text.
- **Streaming scope** — Feishu and WeCom intelligent robots stream assistant deltas into one live message; WeCom self-built application replies are delivered once at turn end.
- **Ingress deployment** — Feishu WebSocket mode requires the `im.message.receive_v1` event subscription and a running Host process. Webhook mode and WeCom require a public HTTPS callback or tunnel.
- **Personal-agent routing** — there is no external-user principal model, staff-number parameter binding, or multi-player Session sharing. A trusted group still uses the bot binding's one preset and permission policy.
- **Continuation delivery** — continuation turns triggered by subagent reports, adjacent-agent messages, goals, or schedules are delivered once at turn end as one outbox reply and do not stream partial assistant text to the chat. A turn entered directly from the Web UI in a channel-bound Session stays in the Web UI.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

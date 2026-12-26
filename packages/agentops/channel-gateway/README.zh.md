---
description: "把带签名的飞书与企业微信机器人回调路由到一个 preset Agent Session，并通过平台应用 API 流式或持久投递回复。"
kind: "package-reference"
---

# @agentops/dsh-channel-gateway

[English](README.md) | 中文

## 概述

挂载这个 Host 插件后，一个飞书或企业微信机器人可通过 WebSocket 或签名、加密回调驱动一个 preset Agent。绑定选择 preset、权限、工作区与投放策略；每个会话使用一个 DSH Session。频道绑定的每一轮都会带有持久、模型可见的频道快照；续跑轮次会把回复发回频道。消息接受后立即确认，assistant 增量刷新一张飞书卡片，turn 完成时回退到 outbox 投递。已归档的 Session 会用新 Session 重新开始。

机器人路由与能力授权分离：机器人实例选择一个 preset Agent，该 Agent 继续通过既有的能力绑定访问连接器实例。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 `@agentops/dsh-capability` 和提供 `webServer` 的 Web profile 之后挂载。先创建带应用凭证的 `feishu-im` 或 `wecom-app` 实例，再保存一条机器人绑定，填写目标 preset、权限 preset、绝对工作区路径、投放模式以及 owner 或受信群 ID。飞书 WebSocket 只依赖 App ID、App Secret 和对应的事件订阅；飞书 Webhook 还需 Verification Token 与 Encrypt Key。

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

飞书 WebSocket 实例不需要公网回调地址。飞书 Webhook 与企业微信实例使用：

| 平台 | 回调地址 |
|---|---|
| 飞书 | `https://<host>/agentops/channels/<instanceId>/feishu` |
| 企业微信 | `https://<host>/agentops/channels/<instanceId>/wecom` |

企业微信智能机器人使用 `wecom-aibot` 实例：创建时填写机器人 Bot ID 与 `{version, secret}` 凭证；网关连接 `wss://openws.work.weixin.qq.com`，无需公网回调地址。

飞书 WebSocket 需要在应用中启用 `im.message.receive_v1` 事件。回调在 HTTP 传输层是公开路由，但每个事件都要通过平台签名和密封实例凭证认证；Web GUI 的 owner cookie 不能替代平台认证。

-----


<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内部结构 — 点击展开</summary>

| 文件 | 责任 |
|---|---|
| `src/dsh.ts` | 根插件装配、路由注册与 outbox 生命周期 |
| `src/context.ts` | 通过 `agent/pre-step` 注入模型可见的频道快照 |
| `src/http.ts` | 飞书与企业微信公开回调路由 |
| `src/feishu.ts` | 飞书签名校验、载荷解密、事件归一、Markdown 卡片回复与卡片更新 |
| `src/feishu-ws.ts` | 飞书官方 WebSocket 长连接与扁平事件归一 |
| `src/wecom.ts` | 企业微信签名校验、AES-CBC 解密、XML 归一与应用消息投递 |
| `src/wecom-aibot-ws.ts` | 企业微信智能机器人 WebSocket 长连接、帧注册与流式回复 |
| `src/ingress.ts` | 投放策略、入站去重、外部会话到 Session 的绑定与 Agent 提交 |
| `src/session.ts` | 热 Agent 复用、冷 `resume`、新 `create` 与显式 preset 挂载 |
| `src/reply-collector.ts` | `user/message` 关联、续跑轮次频道路由、assistant-stream 卡片刷新、turn 完成与 outbox 回退 |
| `src/outbox.ts` | 飞书与企业微信回复的租约重试 worker，含企业微信智能机器人主动发送回退 |

外部会话的第一条消息固定 preset 快照。热 Agent 直接复用，不重复 `resume`；冷但已就绪的 Session 使用 `agents.resume`；新会话使用 `agents.create`。所有冷启动或新建 Agent 都显式挂载所选 preset。入站消息在提交 Agent 前落库；初始化失败会同时把频道 Session 与入站行标记为失败。

每轮首次模型请求前，网关会向频道绑定的 Session 前置一条 `channel-context` 用户消息。快照注明平台、渠道实例、外部会话或话题、最近发送者，以及本轮是频道请求、续跑还是 Web 端直接输入。该消息与其他准入用户消息一起写入会话日志，因此请求重建与恢复到后续轮次仍能看到它。没有自身频道输入的续跑轮次会解析该 Session 最近关联的入站投递，并把本轮最终 assistant 文本路由回该会话；Web 端直接输入的轮次只在 Web 端显示。

每条被接受的消息都会先入队一条即时确认。turn 运行期间，`agent/assistant-stream` 的文本增量按节流刷新到同一张交互式 Markdown 卡片；`turn/end` 定稿该卡片并跳过最终 outbox 行。卡片创建或更新失败时，恢复器改为写一条最终 outbox 行。worker 带 lease 领取，通过平台 API 发送，并记录重试或死信。飞书回复目标为原消息 id，以保留话题归属；企业微信应用回复把入站发送者 id 作为 `touser`，并在 turn 结束时一次性发送纯文本。企业微信智能机器人优先通过原回调帧被动回复；帧不可用或被拒绝时，outbox 回退为按会话 id 主动 `aibot_send_msg` 投递。每条 outbox 行使用独立 stream 标识，避免复用确认流的 id。

</details>

-----


<a id="further-exploration"></a>
## 进一步阅读

- [`../capability/`](../capability/README.zh.md) — 凭证存储、机器人绑定、频道状态与控制面路由
- [`../ui-capability/`](../ui-capability/README.zh.md) — 机器人绑定页面
- [`../bundle/`](../bundle/README.zh.md) — AgentOps bundle 行与回调配置

-----


<a id="model-experience"></a>
## 模型体验

间接地，通过归一后的频道用户消息以及每轮由 `agent/pre-step` 注入的一条持久 `channel-context` 快照，沿用该 Agent 的模型请求组合；该快照注明平台、外部会话、最近发送者与回复路由，并区分频道请求、续跑与 Web 端直接输入。

#### KV Cache 影响

频道流量沿用所选 preset、模型路由与 system prompt 不变；该快照以已记录的 `user/message` 事件追加在本轮用户历史中，可从 Session 日志重建，不重写系统提示或更早提交的消息。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **入站仅文本** — 接受飞书文本与富文本 post、企业微信文本；入站卡片、文件、图片与语音尚未支持。出站飞书回复使用交互式 Markdown 卡片并带纯文本兜底；企业微信回复为纯文本。
- **流式范围** — 飞书与企业微信智能机器人把 assistant 增量刷新到一条实时消息；企业微信自建应用在 turn 结束时一次性投递。
- **入站部署** — 飞书 WebSocket 模式需要启用 `im.message.receive_v1` 事件订阅并保持 Host 进程运行；Webhook 与企业微信模式需要公网 HTTPS 回调或隧道。
- **个人 Agent 路由** — 尚无外部用户主体模型、员工编号参数绑定或多用户 Session 共享；受信群仍使用机器人绑定的一个 preset 与权限策略。
- **续跑投递** — 由子代理回报、相邻 Agent 消息、目标或定时计划触发的续跑轮次在 turn 结束时一次性投递为一条 outbox 回复，不向聊天流式刷新中间 assistant 文本。在频道绑定 Session 中由 Web 端直接输入的轮次只在 Web 端显示。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>

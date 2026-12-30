---
description: "AgentOps 宿主路由：Agent、调度、归档、表面与工具目录端点，集中在一个插件里。"
kind: "package-reference"
---

# @agentops/dsh-host

[English](README.md) | 中文

## 概述

本包是 Agent 管理界面的读取侧。它扫描旧的 `config/agents/*.yaml` 目录，暴露调度与归档元信息，发布客户端渲染所需的表面清单与校验过的图片资产，并提供旧工具目录及其 DSH 迁移目标。目录型与文件型路由只在部署提供对应目录或文件时才注册，因此未配置的 profile 不提供数据，而不是在请求时才失败。

## 目录

- [何时使用](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用此包

提供 Agent 管理读取时使用；写入走迁移契约包。Agent 通过 `present_content` 的 `content_type: "image"` 发布图片卡片；该路径把截图、工作区或远程图片按 SHA-256 摘要存储，并且只服务校验过的光栅格式。`present_content` 接受对象形式的 `data`、`surface` 与 `content`；为兼容模型工具调用，工具边界也会解析 JSON 字符串形式的对象。

本包提供以下路由：

| 路由 | 返回内容 |
|---|---|
| `GET /api/agentops/agents` | 从指定 YAML 目录读取的 Agent 目录 |
| `GET /api/agentops/schedules` | 调度记录及其归档元信息 |
| `GET /api/agentops/archive` | Agent 产出的文件 |
| `GET /api/agentops/surfaces` | 生成式 UI 表面清单 |
| `GET /api/agentops/surfaces/asset?digest=<sha256>` | 与表面一起发布的一张 PNG、JPEG、WebP 或 GIF 内容寻址图片 |
| `GET /api/agentops/tools` | 旧工具目录及每个工具的 DSH 迁移目标 |
| `POST /api/agentops/session-fleet` | 请求 Session 的有界消息、委派、回报、任务事件、步数与估算成本 |

定时条目同时固定 `workflow_id` 与 `agent_preset`。到期后为对应 Agent preset 创建会话，并用已保存的输入发送一条固定的 `dag_run` 指令；不再创建通用 `agentops` 调度 Agent，同时要求目标 Agent 不得重跑节点、启动其他工作流、查询业务数据或写知识库。`agent_preset` 为空时，只有工作流中的全部 Agent 节点都指向同一个 preset 才自动推断，否则触发会显式失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部结构——点击展开</summary>

| 文件 | 职责 |
|---|---|
| `src/agents.ts` | 基于旧 YAML 目录的 Agent 目录路由 |
| `src/schedules.ts` | 调度与归档读取 |
| `src/tool-catalog.ts` | 权限矩阵所用的工具目录与 DSH 迁移目标 |
| `src/surfaces.ts` | 表面存储、图片资产、发布路由，以及 `present_content` 工具 |
| `src/preset-catalog.ts` | 只读 Agent preset 发现与 Skill 依赖就绪检查 |
| `src/dsh.ts` | 插件入口与路由注册 |
| `src/session-fleet.ts` | 只读 Session Fleet 详情路由与有界日志折叠 |
| `src/model-pricing.ts` | 后台拉取 models.dev 价格目录并估算 Session 成本 |

Session Fleet 详情包含 Session 创建时间、`step/start` 步数、有界的逐步 `usagePoints` 与可选的 `costUsd` 估算。成本使用 `modelSelection` 和累计 `tokenUsage`，按 `https://models.dev/api.json` 的列表价格计算；目录拉取完成前可用 DeepSeek 系列内置费率兜底。结果是参考估算，不是供应商账单。价格目录在后台刷新，并在内存中缓存一小时。

工具目录来自 `agentops/mappings/tool-map.yaml`，其中列出每个旧工具的显示名、描述、允许的业务域与是否需要人工审批，并给出替代它的 DSH 插件与工具。没有 DSH 对应物的工具带一条 `note` 说明原因。

`agent_preset_catalog` 为调度器提供有界的只读目录与路由摘要。`list` 隐藏内部 preset，并报告 broken 或依赖未就绪的行；`read` 返回工具、知识库、产物和 Skill 就绪状态，不返回完整系统提示词。`system_ops` 在 `required_skills` 中声明 `system-ops-guide`，因此缺失或禁用的 Skill 会在派发前可见。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`../client/`](../client/README.zh.md) — 消费这些路由的面板

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包只提供路由、存储与固定工具定义，不构造模型输入。

#### KV 缓存影响

无；本包既不构造也不发送模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **目录型路由需要配置** — 只有 `agentDir`、`schedulesFile`、`archiveDir` 非空时 `/agents`、`/schedules`、`/archive` 才注册。
- **工具目录路由需要配置** — 只有 `toolMapFile`（或 `AGENTOPS_TOOL_MAP_FILE`）非空时 `/tools` 才注册。
- **工具映射文件非法时提供空目录** — 无法解析的 YAML 返回空目录而不是「部署缺失」，页面因此显示无工具，而不是声称部署不存在。
- **卡片顺序由用户维护** — 新卡追加到末尾，重发同一 view id 保持原位置，`/api/agentops/surfaces/reorder` 写入拖动后的完整顺序；缺项、重复项或未知 view id 会被拒绝。
- **只读** — 本包从不写 Agent YAML；保存需要走迁移契约路径。没有剩余卡片引用某个图片摘要时，该图片会被删除。
- **宿主图片仅限光栅** — 存储的图片资产只服务 PNG、JPEG、WebP 与 GIF；排除 SVG 与 HTML，避免宿主发布活动内容。
- **SurfaceStore 从不关闭** — 表面注册表在整个进程生命周期内持有存储。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

---
name: container-hosting-onboarding
description: 把新项目接入 AgentOps 容器化托管时使用：识别项目形态、选择容器化方案、生成构建与部署实例草案、准备发布脚本、生成项目部署档案、校验并落库托管实例。用于“新项目容器化托管 / 接入一键部署 / 初始化部署实例”等任务。
---

# 容器化托管接入

本 skill 负责**初始化托管实例**，不负责日常发布。日常发布由 `production-deployment` 负责。

先检索知识库：`knowledge_search`，空间 `ops`（`运维管理`），关键词 `容器化托管`、`部署脚本契约`、`发布清单`、`健康检查与回滚`、`项目部署档案维护规范`。规则细节在知识库，不在本文件里重复。

## 铁律

1. 只引用已存在的 SSH 实例 id，绝不创建 SSH 实例、绝不接收或传递密码与私钥。
2. 实例先出草案，人工确认后才落库；落库默认 `status=disabled`。
3. 本 Agent 不持有 `deployment_release`、`deployment_rollback`、通用 shell 或任意 SSH 执行权限。
4. 发布脚本必须固定路径、版本与 SHA-256，变更需同时更新版本和摘要。
5. sudo 只放行脚本哈希校验与受控脚本入口，禁止 `docker load -i *`、`docker tag *`、`docker compose *` 通配。
6. 构建产物必须走 release manifest；`latest` 不是回滚身份。
7. 导出镜像前先打目标 `latest` 标签，再 `docker save`；否则远端导入后 `latest` 不更新。
8. 真实生产资料不得写入公开主仓库。项目部署档案放在 `packages/agentops/knowledge-base/运维管理/项目部署档案/`，由私有知识库仓库 `AgentOps-Knowledge-Base` 维护。

## 阶段一：识别项目

读取项目事实，不猜：

- 语言与运行时版本、包管理器与锁文件。
- 构建命令、产物目录、启动命令、监听端口。
- 是否依赖 MySQL、Redis、消息队列或其他中间件。
- 持久化目录、日志目录、上传目录。
- 是否需要数据库迁移，迁移是否可逆。
- 健康检查路径（存活与就绪分开）。
- 现有 Dockerfile、Compose、部署脚本、`.dockerignore` 是否可用。

结论写成一张“项目事实表”，每项都要有文件或命令证据。

## 阶段二：选择方案

按知识库 `容器化方案选型` 选择单容器、应用加中间件或多服务 Compose，并说明理由与被否决的替代方案。

同时确定：

- 首次安装与日常更新是否需要两个入口。
- 应用容器是否只重建自身、保留中间件。
- 数据卷清单与备份目录。
- 回滚边界（应用镜像回滚是否足够）。

## 阶段三：准备构建、发布入口与部署档案

产出或校验五件东西：

1. 构建脚本：放在 `agentops/deployment/scripts/build-<project>.ps1`，只负责确定性 artifact 与镜像导出。
2. release manifest 生成：由 `artifact_build` 写入，字段与摘要规则见知识库。
3. 发布脚本：放在 `agentops/deployment/scripts/deploy-<project>.sh`，与服务器脚本逐字节一致，记录路径、版本和 SHA-256。
4. sudoers 示例：放在 `agentops/deployment/sudoers-<project>.example`，只放行受控脚本和固定 docker 命令。
5. 部署档案：按 `项目部署档案维护规范` 整理固定信息与当前发布，输出 `知识库更新记录`；由 Manager 或人工写入 `运维管理/项目部署档案/<项目>.md`，档案不进入公开主仓库。本 Agent 没有文件写入权限。

若项目已有脚本，先审查再复用；不要为了统一而重写可用脚本。

## 阶段四：生成实例草案

用 `deployment_instance_draft` 生成两份草案：

- artifact-build 实例：本地根、工作目录、命令、超时、产物、manifest、镜像名。
- deployment 实例：SSH 实例、artifact 根与文件、环境文件、远端目录、锁路径、镜像名、备份前缀、容器名、Compose 文件、脚本路径/版本/摘要、命令模板、迁移策略、健康检查。

草案必须包含“待人工确认项”，至少覆盖：目标目录、SSH 实例、端口、数据卷、迁移策略。

## 阶段五：校验与落库

1. 人工确认草案后调用 `deployment_instance_create`，实例以 `disabled` 落库。
2. 调用 `deployment_instance_bind` 绑定 preset 与 SSH。
3. 调用 `deployment_instance_verify` 执行只读预检。
4. 预检全部通过后启用实例。
5. 首次部署另行审批，不在本流程内自动执行。
6. `hosting_operator` 没有文件写入和 shell 权限：把实例 id、脚本版本/SHA-256、部署档案路径和当前发布整理成 `知识库更新记录`，转交 Manager 或人工写入 `项目部署档案` 并同步本机知识库；私有档案同步到 `AgentOps-Knowledge-Base`。

## 输出

最终回复必须报告：

- 项目事实表摘要
- 选择的容器化方案与理由
- 生成的实例 id 与状态
- 构建脚本、发布脚本、sudoers 示例和部署档案路径
- 预检结果（artifact / SSH / 脚本 / 远端前置条件）
- `知识库更新记录` 区块，以及待 Manager/人工执行的写入、`sync-knowledge.ts --write` 与私有仓库同步步骤
- 待人工确认或未解决的风险

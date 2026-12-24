---
name: production-deployment
description: 使用 AgentOps artifact_build 与 deployment_* 能力完成受控构建、生产发布、镜像备份、健康检查、回滚与部署档案对账时使用；不允许用通用 shell 或 SSH 绕过部署能力。
---

# 生产构建与部署

该 skill 只描述操作判断；实际根目录、SSH 实例、目标路径、命令、超时和健康检查来自 artifact-build / deployment capability instance。

## 铁律

1. 构建与生产发布分开：`build_operator` 只调用 `artifact_build`；`deploy_operator` 只调用 `deployment_*`。
2. 不接受用户临时提供的 host、用户名、密码、私钥、目标路径或任意 SSH 命令。
3. 生产发布前必须先 `deployment_plan`；发布和回滚必须经过工具内置审批。
4. 不把 `app:latest` 当作回滚身份。回滚身份是 journal 记录的当前 image id 与 timestamped backup tag。
5. SSH 结果不确定时报告 `unknown_hold`，不得重试、猜测成功或自行标记健康。
6. 数据库恢复是独立操作；应用镜像回滚不等于数据库回滚。
7. 部署档案只作固定配置、边界和历史记录参考；当前运行事实以 `deployment_status`、release journal、release manifest 与服务器 `docker inspect` 为准。

## 部署档案与知识库对账

1. 开始前用 `knowledge_search` 检索空间 `ops`（`运维管理`）下的 `项目部署档案` 和当前项目名，读取固定信息与最近一次健康发布，不猜目标目录、容器名或脚本路径。
2. 构建成功后，在结果中记录 `release_id`、`imageName`、artifact 文件及 SHA-256、`builtAt`。构建不改变生产当前发布。
3. 部署成功后，在结果中记录 `release_id`、`image_id`、`backup_tag`、`backup_image_id`、部署时间和健康检查结果；失败或 `unknown_hold` 不覆盖最后一次健康发布，只记录失败阶段、错误码和待处理动作。
4. `build_operator` / `deploy_operator` 不持有知识库写权限，不得直接改文件。构建或部署结束后，按下方“知识库更新记录”把事实转达给派发它的 Manager，由 Manager 写入 `packages/agentops/knowledge-base/运维管理/项目部署档案/<项目>.md` 的「当前发布」与「变更记录」并执行知识库同步；Manager 不在时原样交给人工落盘。
5. 档案目录属于真实生产知识，已在主仓库 `.gitignore` 中排除，只在本地工作副本和私有知识库仓库 `AgentOps-Knowledge-Base` 维护；不得把内网地址、发布号、镜像摘要写入主仓库文档。
6. 发现档案与现场不一致时按以下顺序核对：`deployment_status` / `deployment.db` → release manifest 与 `.sha256` → 服务器 `/opt/<项目>/releases/<release-id>.env` 与 `docker inspect <container>` → 运行日志与健康检查。无法确认时标记「待核对」，不得编造版本。
7. 已知环境可能发生手动构建或手动发布；页面一键部署不经过 Agent 轮次。后续 Agent 发现手动构建/发布导致的不一致时，先按上述权威顺序查证，再更新档案并注明「手动构建/对账更新」。

### 知识库更新记录（交给 Manager）

构建、部署、人工对账或失败结束后，最终回复必须附带一个 `知识库更新记录` 区块，并明确由 Manager 落盘。记录只含事实字段，不含密码、token 或 env 正文：

- 公共字段：`kind`（`build` / `deploy` / `reconcile` / `failure`）、`project`、`instance_id`、`release_id`、`at`
- 构建：`image_name`、manifest 路径与摘要、`artifact_files`（path/bytes/sha256）、`built_at`
- 部署：`image_id`、`backup_tag`、`backup_image_id`、`deployed_at`、`health`
- 失败或 `unknown_hold`：失败阶段、错误码、待处理动作；不写成当前健康发布

Manager 收到该区块后按《项目部署档案维护规范》更新对应项目档案并执行知识库同步；无法完成同步时，必须把记录原样转交用户并说明待执行的同步步骤。

## 构建阶段

1. 确认当前工作区就是目标项目，并读取对应项目的部署档案。
2. 调用 `artifact_build`，参数只用 `build_instance_id`。
3. 检查结果：
   - `ok=true`
   - `release_id` 存在
   - manifest 中每个 `artifactFiles[].sha256` 与目标文件一致
4. 构建失败时原样报告 `error.code`、`error.message` 和失败命令阶段，不生成成功报告。

## 发布前

1. 调用 `deployment_plan`，mode 默认 `update`；只有明确首次安装才用 `first_install`。
2. 确认 artifact manifest 覆盖所需文件，并且 build instance 与 deployment instance 使用兼容的 artifact 根，manifest 相对路径完全一致。
3. 确认当前实例允许发布，并确认当前 journal 没有 `unknown_hold`。
4. 如果目标实例已有 `unknown_hold`，先调用 `deployment_status`，不要继续发布。

## 日常发布

期望工具顺序：

```text
读取当前运行 image id
→ 创建 app:backup-YYYYMMDD-HHMMSS-<shortImageId>
→ 写入 release journal
→ 上传并校验新 artifact
→ docker load 新 app:latest
→ 按策略迁移
→ 只重建应用
→ 健康检查
```

调用 `deployment_release`。工具会负责备份、上传、导入与健康检查；Agent 不自行拼 docker 命令。

成功后报告：

- `instance_id`
- `release_id`
- `state`
- `image_id`
- `backup_tag`
- `backup_image_id`
- 健康检查结果
- 知识库更新记录

## 失败与 unknown_hold

- 明确非零退出码：报告失败，不声称回滚完成。
- SSH 断开或结果不确定：报告 `unknown_hold`，提示先执行 `deployment_status`。
- 健康检查失败：报告失败、当前 image id 和 backup tag；不要自动恢复数据库。
- 需要回滚时调用 `deployment_rollback`，参数使用已记录的健康 `release_id`。

## 数据安全

- 迁移或数据库变更前必须有可验证的 MySQL 备份；没有备份证据不得宣称发布安全。
- 不删除 `/opt/app/data/mysql`、`/opt/app/data/redis`。
- env 文件不得回显、写入回复、部署档案或提交。

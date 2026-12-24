# 托管项目构建与部署脚本

[English](README.md) | 中文

本目录保存 4 个托管项目的构建脚本、生产发布脚本和 sudoers 示例。脚本不含密码、令牌或私钥，随主仓库管理。

## 脚本清单

| 项目 | 本地构建脚本 | 服务器发布脚本源文件 | 远端发布脚本 | 发布脚本 SHA-256 |
|---|---|---|---|---|
| AgentOps-DSH | `scripts/build-agentops-dsh.ps1` | `scripts/deploy-agentops-dsh.sh` | `/opt/AgentOps-DSH/deploy-agentops-dsh.sh` | `eedb3e34d6369f787e1083b63f9e0d69318ee04f246d33483be09d2fe5562a3a` |
| AI Agent Platform | `scripts/build-ai-agent-platform.ps1` | `scripts/deploy-ai-agent-platform.sh` | `/opt/AI_Agent_Platform/platform-deploy.sh` | `d604340442d470b1c89c699f66f3d848f7b58b52a7f4d6feda3134af7ce3ff66` |
| ESHP | `scripts/build-eshp.ps1` | `scripts/deploy-eshp.sh` | `/opt/ESHP/deploy-image.sh` | `3641a6cd3a32f817f3ef52991b3305cf7d98fc461d7793c3907c9729e1a1f931` |
| Process Prediction | `scripts/build-process-prediction.ps1` | `scripts/deploy-process-prediction.sh` | `/opt/Process_Prediction/deploy-image.sh` | `2bf4eaee65711247d969c3103e62cbb9f817b0f956b5e660bd67f9e8b7d10165` |

本地发布脚本与服务器脚本保持逐字节一致；部署实例中的 `scriptSha256` 必须与本表一致。修改任何一个发布脚本后，必须同步更新服务器脚本、部署实例的版本号和 SHA-256、部署档案以及 sudoers 检查。

## sudoers 示例

- `sudoers-agentops-dsh.example`
- `sudoers-ai-agent-platform.example`
- `sudoers-eshp.example`
- `sudoers-process-prediction.example`

sudoers 只放行受控脚本、脚本哈希校验以及部署服务需要的固定 `docker compose version`、`docker inspect`、`docker tag` 命令，禁止放行 `docker load -i *`、`docker compose *`、`docker tag *` 等通配权限。

## 部署档案

具体项目的生产服务器、目录、实例 id、当前 Release、Image ID、备份 tag 和验证记录不放在本目录，也不进入主仓库。它们保存在：

```text
packages/agentops/knowledge-base/运维管理/项目部署档案/
```

该目录已在根 `.gitignore` 中排除，由单独的私有知识库仓库 [`LetheChen/AgentOps-Knowledge-Base`](https://github.com/LetheChen/AgentOps-Knowledge-Base) 维护。本机同步脚本为 `agentops/scripts/sync-private-knowledge.ps1`（默认 `Push`，`-Direction Pull` 可把私有仓库内容拉回工作副本）。通用维护规则见：

```text
packages/agentops/knowledge-base/运维管理/系统运维手册/项目部署档案维护规范.md
```

## 构建与部署边界

- 构建脚本只负责 `docker build` 和 `docker save`；release manifest 与摘要由 AgentOps-DSH 的 `artifact_build` 生成。
- 发布脚本只负责镜像备份、导入、按需迁移、仅重建应用容器、健康检查和写入 release 元数据。
- 部署前必须通过 `deployment_plan`，脚本 SHA-256、artifact 哈希、SSH host key 和远端锁目录全部核验通过后才能发布。
- `.env`、数据库目录、对象存储数据和密钥不写入本目录，也不进入镜像。

# AI Agent Platform 托管部署

更新时间：2026-12-10

## 生产环境

```text
服务器：<production-host>
目录：/opt/AI_Agent_Platform
Compose project：ai-agent-platform
网络：ai-agent-platform-net
```

容器：

```text
ai-agent-platform
ai-mysql
redis
celery-api
celery-worker
```

## 当前发布

```text
Git commit：8817526
镜像：ai-agent-platform:latest
Image ID：69bdf04e0c6a688f4aef185901782032003d69876623bc80504181d212362e26
镜像包：E:\GitHub\AgentOps-DSH\output\migration\ai-agent-platform_latest-20261209-full.tar
SHA-256：0c0422dafd43ed54e1e517aac3233822673f49d9aa57823f7b7a39a30ba4def8
```

生产回滚镜像：

```text
ai-agent-platform:backup-20261209-030338-ec4204ea
```

上一版本本地导出：

```text
E:\GitHub\AgentOps-DSH\output\migration\ai-agent-platform_previous-before-full-build-20261209.tar
SHA-256：16026ffbca00a8bb36e9e4665c7b1860871cdf1d400a71d7502ca72ac8241d74
```

## 构建

构建实例使用：

```text
E:\GitHub\AgentOps-DSH\agentops\deployment\scripts\build-ai-agent-platform.ps1
```

命令：

```powershell
pwsh -NoProfile -NonInteractive `
  -File E:\GitHub\AgentOps-DSH\agentops\deployment\scripts\build-ai-agent-platform.ps1 `
  -ProjectRoot E:\GitHub\AI_Agent_Platform `
  -Output E:\GitHub\AgentOps-DSH\output\migration\ai-agent-platform_latest-20261209-full.tar
```

该脚本执行完整 `docker build`，不使用增量层。

## 发布

服务器发布脚本：

```text
/opt/AI_Agent_Platform/platform-deploy.sh
```

部署脚本负责：

- 备份当前 `ai-agent-platform` 镜像
- 导入新镜像
- 只重建 `ai-agent-platform` 容器
- 检查 18080 和 16000 健康接口
- 记录 release journal 与回滚镜像

## 日志采集

```text
SSH 实例：<ssh-instance-id>
日志任务：oa_approval
远程路径：/opt/AI_Agent_Platform/logs/app/oa_audit.log*
本地目录：<DSH_HOME>\agentops\log-collections\smart-approval\logs
```

## 验证

```bash
curl -fsS http://127.0.0.1:18080/api/v1/health
curl -fsS http://127.0.0.1:18080/api/v1/smart-parse/rules
curl -fsS http://127.0.0.1:16000/api/health
```

## 能力中心实例

```text
deploy_ai_agent_platform   AI Agent Platform 生产部署
build_ai_agent_platform    AI Agent Platform 镜像构建
```

生产实例：

```text
sshInstanceId: <ssh-instance-id>
targetPath: /opt/AI_Agent_Platform
containerName: ai-agent-platform
composeFile: /opt/AI_Agent_Platform/docker-compose.yml
scriptPath: /opt/AI_Agent_Platform/platform-deploy.sh
scriptVersion: v3-20261202
scriptSha256: d604340442d470b1c89c699f66f3d848f7b58b52a7f4d6feda3134af7ce3ff66
```

构建实例：

```text
localRoot: E:\GitHub\AI_Agent_Platform\docker
outputs: Image/ai-agent-platform_latest.tar
manifest: Image/release-manifest.json
manifestDigest: Image/release-manifest.sha256
```

## 已知边界

- 生产镜像更新不会自动更新 Celery API/Worker 镜像。
- OA 二次发送必须继续携带 `form_app_id`；缺失时 Gateway 会返回 404，不会按默认应用路由。
- 智能解析模板绑定已包含生产模板 `<production-template-id>`。
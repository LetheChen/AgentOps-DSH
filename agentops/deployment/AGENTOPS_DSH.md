# AgentOps-DSH 托管部署

更新时间：2026-12-10

## 生产目标

```text
服务器：<production-host>
SSH 实例：<ssh-instance-id>
目录：/opt/AgentOps-DSH
容器：agentops-dsh
Compose 项目：agentops-dsh
Web 端口：3080
持久化目录：/opt/AgentOps-DSH/data/dsh
归档目录：/opt/AgentOps-DSH/data/agentops-outputs
日志目录：/opt/AgentOps-DSH/data/dsh/logs
日志文件：/opt/AgentOps-DSH/data/dsh/logs/agentops-dsh.log
发布脚本：/opt/AgentOps-DSH/deploy-agentops-dsh.sh
```

## 本地镜像

```text
镜像：agentops-dsh:latest
Image ID：d83d45d614ca
镜像包：E:\GitHub\AgentOps-DSH\output\migration\agentops-dsh_latest.tar
大小：1158145536 bytes
SHA-256：bd931e08184d90dcc9e68e3db303fa54e98d66905cd2d17dfb82f2c509f4f951
```

本地验证结果：

- `agentops-dsh` 容器状态为 healthy。
- 3080 端口可访问。
- token 换 cookie 返回 303，首页返回 HTTP 200。
- `/data/dsh` 下已生成 capabilities、knowledge、deployment、evaluation 等持久化数据库。

## 构建

构建实例使用：

```text
E:\GitHub\AgentOps-DSH\agentops\deployment\scripts\build-agentops-dsh.ps1
```

命令：

```powershell
pwsh -NoProfile -NonInteractive `
  -File E:\GitHub\AgentOps-DSH\agentops\deployment\scripts\build-agentops-dsh.ps1
```

脚本执行 `docker build`、`docker save`，并生成与部署工具兼容的 release manifest 和 SHA-256 sidecar。

## 发布

服务器发布脚本：

```text
/opt/AgentOps-DSH/deploy-agentops-dsh.sh
```

首次安装命令：

```bash
sudo /opt/AgentOps-DSH/deploy-agentops-dsh.sh \
  --image /tmp/agentops-dsh-release/agentops-dsh_latest.tar \
  --bundle-dir /tmp/agentops-dsh-release \
  --install-files \
  --release-id <release-id> \
  --base-dir /opt/AgentOps-DSH
```

日常更新命令：

```bash
sudo /opt/AgentOps-DSH/deploy-agentops-dsh.sh \
  --image /tmp/agentops-dsh-release/agentops-dsh_latest.tar \
  --release-id <release-id> \
  --base-dir /opt/AgentOps-DSH
```

发布脚本职责：

- 备份当前 `agentops-dsh` 镜像为 `agentops-dsh:backup-YYYYMMDD-HHMMSS-<imageId>`。
- 导入新的 `agentops-dsh:latest`。
- 只重建 `agentops-dsh` 容器，保留持久化目录。
- 等待容器 healthy，并检查首页响应。
- 写入 `/opt/AgentOps-DSH/releases/<release-id>.env` 作为回滚元数据。
- `--install-files` 同时安装 Compose、AgentOps 补丁、启动 bootstrap 和部署脚本；发布包由构建脚本一并生成。

## 能力中心实例

```text
deploy_agentops_dsh   AgentOps-DSH 生产部署
build_agentops_dsh    AgentOps-DSH 镜像构建
```

部署实例：

```text
sshInstanceId: <ssh-instance-id>
targetPath: /opt/AgentOps-DSH
containerName: agentops-dsh
composeFile: /opt/AgentOps-DSH/docker-compose.yml
scriptPath: /opt/AgentOps-DSH/deploy-agentops-dsh.sh
scriptVersion: v3-20261210-trusted
scriptSha256: eedb3e34d6369f787e1083b63f9e0d69318ee04f246d33483be09d2fe5562a3a
```

构建实例：

```text
localRoot: E:\GitHub\AgentOps-DSH\output\migration
outputs: agentops-dsh_latest.tar
manifest: agentops-dsh-release-manifest.json
manifestDigest: agentops-dsh-release-manifest.sha256
imageName: agentops-dsh:latest
```

## 日志采集任务

```text
任务 oa_approval
  名称：智能审批日志
  远程：/opt/AI_Agent_Platform/logs/app/oa_audit.log*
  本地：<DSH_HOME>\agentops\log-collections\smart-approval\logs

任务 eshp_logs
  名称：ESHP 日志
  远程：/opt/ESHP/data/logs/eshp.log*；/opt/ESHP/data/logs/eshp-access.log*
  本地：<DSH_HOME>\agentops\log-collections\eshp\logs

任务 agentops_dsh_logs
  名称：AgentOps-DSH 日志
  远程：/opt/AgentOps-DSH/data/dsh/logs/agentops-dsh.log*
  本地：<DSH_HOME>\agentops\log-collections\agentops-dsh\logs

SSH 实例：<ssh-instance-id>
```

三个任务均已启用，并分别完成一次实际采集；`log_puller` 有采集 ACL，`log_analyst` 有查询 ACL。

## 当前状态

生产首次安装已完成：容器 `agentops-dsh` 已启动并处于 healthy，当前镜像为 `sha256:d83d45d614ca...`，日志文件为 `/opt/AgentOps-DSH/data/dsh/logs/agentops-dsh.log`，release 记录为 `/opt/AgentOps-DSH/releases/logs-20261210-1300.env`。

- 容器内 3080 返回 401 是 DSH 的浏览器认证保护，不是服务故障。
- 带 token 的入口 URL 可从 `sudo docker logs agentops-dsh 2>&1 | grep 'dsh web:'` 获取。
- 本次发布前的备份标签为 `agentops-dsh:backup-20261210-000051-85ebf63f`。
- DSH 只接受具体的非通配监听地址；`bootstrap.mjs` 启动时读取容器非回环 IPv4，并以该地址启动 Web。Compose 健康检查也使用同一容器地址。
- 当前工作机访问 `<production-host>:3080` 的 TCP 连接成功，HTTP 返回 401；使用日志中的 token 入口可换取登录 cookie 并打开首页。

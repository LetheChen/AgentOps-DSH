# Build and deployment scripts for hosted projects

English | [中文](README.zh.md)

This directory holds build scripts, production deployment scripts, and sudoers examples for the four hosted projects. Scripts contain no passwords, tokens, or private keys and are managed with the main repository.

## Script inventory

| Project | Local build script | Server deployment script source | Remote deployment script | Deployment script SHA-256 |
|---|---|---|---|---|
| AgentOps-DSH | `scripts/build-agentops-dsh.ps1` | `scripts/deploy-agentops-dsh.sh` | `/opt/AgentOps-DSH/deploy-agentops-dsh.sh` | `eedb3e34d6369f787e1083b63f9e0d69318ee04f246d33483be09d2fe5562a3a` |
| AI Agent Platform | `scripts/build-ai-agent-platform.ps1` | `scripts/deploy-ai-agent-platform.sh` | `/opt/AI_Agent_Platform/platform-deploy.sh` | `d604340442d470b1c89c699f66f3d848f7b58b52a7f4d6feda3134af7ce3ff66` |
| ESHP | `scripts/build-eshp.ps1` | `scripts/deploy-eshp.sh` | `/opt/ESHP/deploy-image.sh` | `3641a6cd3a32f817f3ef52991b3305cf7d98fc461d7793c3907c9729e1a1f931` |
| Process Prediction | `scripts/build-process-prediction.ps1` | `scripts/deploy-process-prediction.sh` | `/opt/Process_Prediction/deploy-image.sh` | `2bf4eaee65711247d969c3103e62cbb9f817b0f956b5e660bd67f9e8b7d10165` |

Each local deployment script is byte-identical to its server copy; `scriptSha256` in a deployment instance must match this table. After changing any deployment script, update the server script, the deployment instance version and SHA-256, the deployment archive, and the sudoers check together.

## sudoers examples

- `sudoers-agentops-dsh.example`
- `sudoers-ai-agent-platform.example`
- `sudoers-eshp.example`
- `sudoers-process-prediction.example`

sudoers allows only controlled scripts, script hash verification, and the fixed `docker compose version`, `docker inspect`, and `docker tag` commands required by the deployment service. It must not allow wildcards such as `docker load -i *`, `docker compose *`, or `docker tag *`.

## Deployment archives

Per-project production servers, directories, instance ids, current Release, Image ID, backup tag, and verification records do not live in this directory or the main repository. They are stored at:

```text
packages/agentops/knowledge-base/运维管理/项目部署档案/
```

This directory is excluded in the root `.gitignore` and maintained in the separate private knowledge-base repository [`LetheChen/AgentOps-Knowledge-Base`](https://github.com/LetheChen/AgentOps-Knowledge-Base). The local sync helper is `agentops/scripts/sync-private-knowledge.ps1` (`Push` by default; `-Direction Pull` restores the private repository content into the working copy). The shared maintenance rules are at:

```text
packages/agentops/knowledge-base/运维管理/系统运维手册/项目部署档案维护规范.md
```

## Build and deployment boundaries

- Build scripts only run `docker build` and `docker save`; AgentOps-DSH `artifact_build` writes the release manifest and digest.
- Deployment scripts only back up the image, import the new image, migrate when required, recreate only the application container, run health checks, and write release metadata.
- A deployment must pass `deployment_plan`; script SHA-256, artifact hashes, SSH host key, and the remote lock directory must all be verified first.
- `.env`, database directories, object storage data, and keys are never written to this directory or baked into images.

# AgentOps on DeepSeek Harness — multi-stage Web host and migrated assets.
#
# Build context MUST be the repository root:
#   docker build -f packages/agentops/deploy/Dockerfile -t agentops-dsh:latest .

FROM node:24-bookworm-slim AS builder

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NODE_ENV=production \
    NPM_CONFIG_REGISTRY=https://registry.npmmirror.com

RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list 2>/dev/null || true

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    python3 \
    build-essential \
    git \
  && rm -rf /var/lib/apt/lists/* \
  && npm install --global pnpm@11.28.5 --registry=https://registry.npmmirror.com \
  && npm cache clean --force

WORKDIR /app

# The image build has no .git directory. Pass the source commit explicitly so
# client metadata is reproducible without weakening the source build.
ARG GIT_COMMIT=0000000
ENV DSH_CLIENT_COMMIT_HASH=$GIT_COMMIT

# The .dockerignore keeps nested node_modules, reports, output, local databases,
# credentials and build residue out of the context. The full workspace is
# required because the DSH build reads apps, scripts, vendor packages and root
# TypeScript configs.
COPY . .

RUN pnpm config set registry https://registry.npmmirror.com \
  && pnpm install --frozen-lockfile --prod=false --registry=https://registry.npmmirror.com
RUN pnpm build:native-system
RUN pnpm build:lib
RUN pnpm build:web

# The build needs the full workspace, but the container only runs the Web host
# and the AgentOps bundles. Rebuild node_modules from the production closure.
# Hoisting makes workspace peer dependencies resolvable from the hoisted root;
# production-only workspace installs otherwise omit links declared as peers.
# Drop the dev-only root postinstall before the production reinstall; Lefthook
# is intentionally absent from the production dependency closure. Restore the
# manifest afterwards so the runtime carries the repository copy unchanged.
RUN cp package.json package.json.builder \
  && node -e 'const fs=require("node:fs");const p=JSON.parse(fs.readFileSync("package.json","utf8"));delete p.scripts.postinstall;fs.writeFileSync("package.json",JSON.stringify(p,null,2)+"\n")' \
  && find /app -type d -name node_modules -prune -exec rm -rf {} + \
  && CI=true pnpm install \
    --prod \
    --frozen-lockfile \
    --shamefully-hoist \
    --filter-prod '@deepseek-ai/dsh...' \
    --filter-prod '@agentops/dsh-bundle...' \
    --filter-prod '@agentops/dsh-browser...' \
    --registry=https://registry.npmmirror.com \
  && mv package.json.builder package.json

# Keep runtime code and package assets; drop TypeScript sources, tests,
# declaration/source-map/debug artifacts, and documentation-site material.
RUN find /app/packages /app/apps /app/vendor /app/native \
      -type d \( \
        -name src -o -name tests -o -name test -o -name docs -o -name snapshots \
        -o -name benchmarks -o -name coverage \
      \) -prune -exec rm -rf {} + \
  && find /app/packages /app/apps /app/vendor /app/native \
      -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.tsbuildinfo' \) -delete \
  && rm -rf \
    /app/.agents \
    /app/.github \
    /app/.claude \
    /app/.vscode \
    /app/website \
    /app/snapshots \
    /app/docs \
    /app/benchmarks \
    /app/scripts \
    /app/assets \
    /app/patches \
    /app/python \
    /app/examples \
    /app/ops \
    /app/apps/desktop \
    /app/apps/desktop-host

FROM node:24-bookworm-slim AS runtime

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NODE_ENV=production \
    DSH_HOME=/data/dsh \
    AGENTOPS_SIDECAR_HOST=0.0.0.0 \
    AGENTOPS_SIDECAR_PORT=8791 \
    NPM_CONFIG_REGISTRY=https://registry.npmmirror.com

RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list 2>/dev/null || true

# git, python3, and pnpm remain available for AgentOps tasks and the plugin
# manager. The compiler toolchain is builder-only.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    git \
    python3 \
  && rm -rf /var/lib/apt/lists/* \
  && npm install --global pnpm@11.28.5 --registry=https://registry.npmmirror.com \
  && npm cache clean --force

WORKDIR /app
COPY --from=builder /app /app

ENV AGENTOPS_SIDECAR_DIR=/app

RUN mkdir -p /data/dsh /etc/agentops && chown -R node:node /data

USER node

EXPOSE 3080

ENV AGENTOPS_PATCH=/etc/agentops/agentops.patch.yml

CMD ["node", "/app/packages/agentops/deploy/bootstrap.mjs"]

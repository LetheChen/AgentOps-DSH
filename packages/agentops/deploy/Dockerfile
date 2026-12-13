# AgentOps on DeepSeek Harness — one image for the Web host and migrated assets.
#
# Build context MUST be the repository root:
#   docker build -f packages/agentops/deploy/Dockerfile -t agentops-dsh:latest .

FROM node:24-bookworm-slim AS base

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NODE_ENV=production \
    DSH_HOME=/data/dsh \
    AGENTOPS_SIDECAR_HOST=0.0.0.0 \
    AGENTOPS_SIDECAR_PORT=8791 \
    NPM_CONFIG_REGISTRY=https://registry.npmmirror.com \
    COREPACK_NPM_REGISTRY=https://registry.npmmirror.com

RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list 2>/dev/null || true

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    python3 \
    python3-pip \
    build-essential \
    git \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /app

# The image build has no .git directory. Pass the source commit explicitly so
# client metadata is reproducible without weakening the source build.
ARG GIT_COMMIT=0000000
ENV DSH_CLIENT_COMMIT_HASH=$GIT_COMMIT

# The .dockerignore keeps reports, output, local databases, credentials and
# build residue out of the context. The full workspace is required because the
# DSH build reads apps, scripts, vendor packages and root TypeScript configs.
COPY . .

RUN pnpm config set registry https://registry.npmmirror.com
RUN pnpm install --frozen-lockfile --prod=false --registry=https://registry.npmmirror.com
RUN pnpm build:native-system
RUN pnpm build:lib
RUN pnpm build:web

ENV AGENTOPS_SIDECAR_DIR=/app

RUN mkdir -p /data/dsh /etc/agentops && chown -R node:node /data

USER node

EXPOSE 3080

ENV AGENTOPS_PATCH=/etc/agentops/agentops.patch.yml

CMD ["node", "/app/packages/agentops/deploy/bootstrap.mjs"]

ARG NODE_IMAGE=node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214

FROM ${NODE_IMAGE} AS native
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend
COPY backend/natives/manifest.json package.json
COPY backend/natives/manifest-lock.json package-lock.json
RUN npm ci --no-audit --no-fund

FROM ${NODE_IMAGE} AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=native /app/backend/node_modules backend/node_modules
COPY backend/main.js backend/main.js
COPY backend/migrations backend/migrations
COPY backend/assets backend/assets
COPY backend/packages backend/packages
COPY backend-runtime/assets backend/assets

FROM runtime AS workspace
RUN install -d -o 1000 -g 1000 -m 0700 /var/lib/pi-kit /run/pi-kit
COPY remote-connector/main.cjs remote-connector/main.cjs
COPY --chmod=755 remote-connector/workspace.mjs /usr/local/bin/pi-kit-workspace
USER 1000:1000
ENTRYPOINT ["/usr/bin/tini","--","pi-kit-workspace"]
CMD ["serve"]

FROM runtime AS runner-base
COPY remote-runner/main.cjs remote-runner/main.cjs
USER 1000:1000
ENTRYPOINT ["/usr/bin/tini","--","node","/app/remote-runner/main.cjs"]

FROM docker:29.10.1-cli@sha256:f65e9c50deb9606383e317aabf6ea5336a5e81721ff038de7ec988b998a6336c AS docker-cli

FROM runner-base AS coordinator
USER root
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
RUN install -d -o 1000 -g 1000 -m 0700 /var/lib/pi-kit-runner /var/lib/pi-kit-runner-jobs
ENV HOME=/var/lib/pi-kit-runner
USER 1000:1000

FROM runner-base AS runner

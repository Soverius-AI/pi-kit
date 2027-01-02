FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    PI_KIT_REMOTE_BIND=0.0.0.0 \
    PI_KIT_REMOTE_PORT=8443 \
    PI_KIT_REMOTE_WEB_DIR=/app/web \
    PI_KIT_REMOTE_WORKBENCH_DIR=/app/workbench

COPY remote-api/main.js /app/main.js
COPY remote-api/drizzle/ /app/drizzle/
COPY remote-client/browser/ /app/web/
COPY renderer/browser/ /app/workbench/

ARG PI_KIT_CLOUD_VERSION=
ENV PI_KIT_CLOUD_VERSION=$PI_KIT_CLOUD_VERSION

USER node
EXPOSE 8443
ENTRYPOINT ["node", "/app/main.js"]

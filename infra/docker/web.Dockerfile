# Static build of the web client served by Caddy (see infra/Caddyfile).
# Build context = repo root:  docker build -f infra/docker/web.Dockerfile -t keyif-web .
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages/legal/package.json packages/legal/
COPY packages/scene-schema/package.json packages/scene-schema/
COPY packages/scene-engine/package.json packages/scene-engine/
RUN pnpm install --frozen-lockfile --filter @keyif/web...
COPY packages ./packages
COPY apps/web ./apps/web
ARG VITE_MAPTILER_KEY=
ENV VITE_MAPTILER_KEY=$VITE_MAPTILER_KEY
# CV2-16c2 ops guard: `off` stops placing default ceiling spots in new rooms (existing spots stay). Empty = on.
ARG VITE_DEFAULT_SPOTS=
ENV VITE_DEFAULT_SPOTS=$VITE_DEFAULT_SPOTS
RUN pnpm --filter './packages/*' --filter '!@keyif/photo-model' build && pnpm --filter @keyif/web exec vite build

FROM caddy:2-alpine AS runtime
COPY --from=build /app/apps/web/dist /srv/web
COPY infra/Caddyfile /etc/caddy/Caddyfile

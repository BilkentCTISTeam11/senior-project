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
# M9-4 scan-to-editor matcher UI (default off; `1` turns it on). Baked in at build time: rebuild the web image to change it. The server flag
# (ROOM_MATCH_ENABLED) decides the rest. The calibration admin page has its own flag.
ARG VITE_ROOM_MATCH=
ENV VITE_ROOM_MATCH=$VITE_ROOM_MATCH
ARG VITE_ROOM_MATCH_CALIBRATION=
ENV VITE_ROOM_MATCH_CALIBRATION=$VITE_ROOM_MATCH_CALIBRATION
# OC-19 iPhone scan buttons on the vendor model page (default off; `1` shows them, test stack only). Pairs with the API's
# OBJECT_CAPTURE_SCAN_ENABLED and the app build's EXPO_PUBLIC_OBJECT_CAPTURE_SCAN.
ARG VITE_OBJECT_CAPTURE_SCAN=
ENV VITE_OBJECT_CAPTURE_SCAN=$VITE_OBJECT_CAPTURE_SCAN
RUN pnpm --filter './packages/*' --filter '!@keyif/photo-model' build && pnpm --filter @keyif/web exec vite build

FROM caddy:2-alpine AS runtime
COPY --from=build /app/apps/web/dist /srv/web
COPY infra/Caddyfile /etc/caddy/Caddyfile

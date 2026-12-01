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
# Host-to-surface map (docs/architecture/subdomains-partner-admin.md 2.4), e.g. `partner=partner.renoda.app;admin=admin.renoda.app;default=all`.
# Empty = every host `all`, today's router. Baked in: rebuild the web image to change it.
ARG VITE_SURFACE_HOSTS=
ENV VITE_SURFACE_HOSTS=$VITE_SURFACE_HOSTS
RUN pnpm --filter './packages/*' build && pnpm --filter @keyif/web exec vite build

FROM caddy:2-alpine AS runtime
COPY --from=build /app/apps/web/dist /srv/web
# The VPS Caddyfile (single host, `all` surface). The tunnel setup mounts infra/Caddyfile.tunnel over it.
COPY infra/Caddyfile /etc/caddy/Caddyfile

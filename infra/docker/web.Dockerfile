# Static build of the web client served by Caddy (see infra/Caddyfile).
# Build context = repo root:  docker build -f infra/docker/web.Dockerfile -t keyif-web .
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
# The patches pnpm applies at install (patchedDependencies in pnpm-workspace.yaml).
COPY patches ./patches
COPY apps/web/package.json apps/web/
COPY apps/landing/package.json apps/landing/
COPY packages/api-client/package.json packages/api-client/
COPY packages/legal/package.json packages/legal/
COPY packages/scene-schema/package.json packages/scene-schema/
COPY packages/scene-engine/package.json packages/scene-engine/
RUN pnpm install --frozen-lockfile --filter @keyif/web... --filter @keyif/landing...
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
# LV-8i render (S1-04); empty = off (no render code, no denoiser weights in the bundle); `true` only for a non-production image,
# built under its own repository name (docs/ops/deploy-ai-server.md 3, "Render build"). Baked in: rebuild the web image to change it.
ARG VITE_RENDER=
ENV VITE_RENDER=$VITE_RENDER
# v1-7a lens panel (default off; `1` shows it, only with an API that knows `verticalShift`). Baked in: rebuild the web image to change it.
ARG VITE_CAMERA_LENS=
ENV VITE_CAMERA_LENS=$VITE_CAMERA_LENS
# v2-11 ceiling plan in the plan export dialog (default off; `1` shows it). Baked in: rebuild the web image to change it.
ARG VITE_CEILING_PLAN=
ENV VITE_CEILING_PLAN=$VITE_CEILING_PLAN
# PRO-V2-13 wall unfolding in the camera menu of the editor (default off; `1` shows it). Baked in: rebuild the web image to change it.
ARG VITE_WALL_UNFOLDING=
ENV VITE_WALL_UNFOLDING=$VITE_WALL_UNFOLDING
# GENEL-14 edge handles of a door/window in the 3D view (default off; `1` shows them). Baked in: rebuild the web image to change it.
ARG VITE_OPENING_RESIZE_3D=
ENV VITE_OPENING_RESIZE_3D=$VITE_OPENING_RESIZE_3D
# PRO-V2-14 room lengths in mm for Pro and the exact wall drawing (default off; `1` turns them on). Baked in: rebuild the web image to change it.
ARG VITE_MM_INPUT=
ENV VITE_MM_INPUT=$VITE_MM_INPUT
# OC-19 iPhone scan buttons on the vendor model page (default off; `1` shows them, test stack only). Pairs with the API's
# OBJECT_CAPTURE_SCAN_ENABLED and the app build's EXPO_PUBLIC_OBJECT_CAPTURE_SCAN.
ARG VITE_OBJECT_CAPTURE_SCAN=
ENV VITE_OBJECT_CAPTURE_SCAN=$VITE_OBJECT_CAPTURE_SCAN
# 66-E draped bedding (default off; `1` declares bedding-fold-v1 / bedding-drape-v1). Pairs with the API's BEDDING_DRAPE_ENABLED, which must be
# on wherever this is on (docs/ops/deploy-ai-server.md, "Light lines and draped bedding").
ARG VITE_DECLARE_BEDDING_DRAPE=
ENV VITE_DECLARE_BEDDING_DRAPE=$VITE_DECLARE_BEDDING_DRAPE
# LV-8a area lists and LV-8d frame profile (default off; `1` turns each on; the profile editor needs both). They are the only UI that gives a
# ceiling frame the lip a CV3-11 cove light needs. Baked in: rebuild the web image to change them.
ARG VITE_AREA_LISTS=
ENV VITE_AREA_LISTS=$VITE_AREA_LISTS
ARG VITE_FRAME_PROFILE=
ENV VITE_FRAME_PROFILE=$VITE_FRAME_PROFILE
# LV-8b edge handles of raised/dropped areas (default off; `1` turns each on): the 2D plan needs VITE_AREA_LISTS, the 3D view both others.
ARG VITE_AREA_EDIT=
ENV VITE_AREA_EDIT=$VITE_AREA_EDIT
ARG VITE_AREA_EDIT_3D=
ENV VITE_AREA_EDIT_3D=$VITE_AREA_EDIT_3D
RUN pnpm --filter './packages/*' --filter '!@keyif/photo-model' build && pnpm --filter @keyif/web exec vite build
# LP-01 public landing pages (apps/landing/README.md), built after the web client so flag changes keep its layer cache.
# Empty = the landing defaults. A landing build error (e.g. a mistyped LANDING_CTA_MODE) fails this image.
COPY apps/landing ./apps/landing
ARG LANDING_SHOW_PRICING=
ARG LANDING_CTA_MODE=
ARG LANDING_INDEXING=
ARG LANDING_ORIGIN=
ARG APP_URL=
ARG PARTNER_URL=
RUN LANDING_SHOW_PRICING=$LANDING_SHOW_PRICING LANDING_CTA_MODE=$LANDING_CTA_MODE LANDING_INDEXING=$LANDING_INDEXING \
    LANDING_ORIGIN=$LANDING_ORIGIN APP_URL=$APP_URL PARTNER_URL=$PARTNER_URL \
    pnpm --filter @keyif/landing exec vite build

FROM caddy:2-alpine AS runtime
COPY --from=build /app/apps/web/dist /srv/web
# Served only on LANDING_HOST (infra/Caddyfile.tunnel); the VPS Caddyfile does not use it.
COPY --from=build /app/apps/landing/dist /srv/landing
# The VPS Caddyfile (single host, `all` surface). The tunnel setup mounts infra/Caddyfile.tunnel over it.
COPY infra/Caddyfile /etc/caddy/Caddyfile

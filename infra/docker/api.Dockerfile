# Multi-stage build for the API, the worker and the catalogue importer (same image, different command).
# Build context = repo root:  docker build -f infra/docker/api.Dockerfile --build-arg GIT_SHA=$(git rev-parse --short=12 HEAD) -t keyif-api .
# The importer (CV2-05h) is `node /app/worker/dist/catalog-import/cli.js`, run only through infra/catalog-import.sh.
# The detector model register CLI (M9-1a) is `node /app/api/dist/scripts/detector-register.js`, run only through
# infra/detector-register.sh.
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# The patches pnpm applies at install (patchedDependencies in pnpm-workspace.yaml).
COPY patches ./patches
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY packages/scene-schema/package.json packages/scene-schema/
COPY packages/scene-engine/package.json packages/scene-engine/
COPY packages/jobs/package.json packages/jobs/
COPY packages/legal/package.json packages/legal/
COPY packages/photo-model/package.json packages/photo-model/
COPY packages/catalog-manifest/package.json packages/catalog-manifest/
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN pnpm install --frozen-lockfile --filter @keyif/api... --filter @keyif/worker...

FROM deps AS build
# prisma.config.ts resolves DATABASE_URL at load time; generate needs no real database.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
RUN pnpm --filter './packages/*' build \
 && pnpm --filter @keyif/api prisma:generate \
 && pnpm --filter @keyif/api build \
 && pnpm --filter @keyif/worker build \
 && pnpm --filter @keyif/api deploy --prod --legacy /out/api \
 && pnpm --filter @keyif/worker deploy --prod --legacy /out/worker
# No development seed and no env templates in the image (owner decision 2026-11-30). `pnpm deploy` copies the whole package,
# so the seed code under apps/api/prisma goes here; runtime needs only prisma/schema.prisma + prisma/migrations (`migrate deploy`).
# The room templates of the production bootstrap are runtime assets (apps/api/assets/rooms -> /app/api/assets/rooms).
# The TypeScript sources and tests (fixtures and eval seed data among them) are not needed either: the image runs dist/.
# The 24 CC0 IES light profiles (S7-02) are a runtime asset too, for `node dist/catalog/light-profiles-cli.js` (S9 audit):
# copied out of the seed directory before it goes (prisma/seed/ies -> /app/api/assets/light-profiles).
RUN mkdir -p /out/api/assets \
 && cp -r /out/api/prisma/seed/ies /out/api/assets/light-profiles \
 && rm -rf /out/api/prisma/seed /out/api/prisma/seed.ts /out/api/prisma/seed-bootstrap.ts /out/api/prisma/dev \
   /out/api/src /out/api/test \
 && find /out -name node_modules -prune -o \( -name '.env' -o -name '.env.*' -o -name '*.example' \) -print -exec rm -rf {} + \
 && test -f /out/api/assets/rooms/index.json \
 && test -f /out/api/assets/light-profiles/profiles.json \
 && test ! -e /out/api/seed && test ! -e /out/worker/seed

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN useradd -m -u 10001 app
COPY --from=build --chown=app:app /out /app
# Prisma CLI is needed at runtime for `migrate deploy`: the schema and the migrations only (no seed code).
COPY --from=build --chown=app:app /app/apps/api/prisma/schema.prisma /app/api/prisma/schema.prisma
COPY --from=build --chown=app:app /app/apps/api/prisma/migrations /app/api/prisma/migrations
COPY --from=build --chown=app:app /app/apps/api/prisma.config.ts /app/api/prisma.config.ts
# The commit this image was built from (infra/docker-compose.tunnel.yml passes IMAGE_TAG). The catalogue importer
# records it as `catalog_import_batches.tool_commit` and infra/catalog-import.sh refuses an image whose revision is not
# the checkout's. Declared last so a new commit does not invalidate the layers above. `unknown` fails the importer closed.
ARG GIT_SHA=unknown
ENV GIT_SHA=$GIT_SHA
LABEL org.opencontainers.image.revision=$GIT_SHA
USER app
EXPOSE 3000
# Default: API. The worker service overrides the command (see docker-compose.prod.yml).
CMD ["node", "/app/api/dist/main.js"]

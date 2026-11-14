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
# Room templates for the production bootstrap (`node /app/api/dist/bootstrap/cli.js`); database rows only, no catalogue.
COPY seed/rooms ./seed/rooms
RUN pnpm --filter './packages/*' build \
 && pnpm --filter @keyif/api prisma:generate \
 && pnpm --filter @keyif/api build \
 && pnpm --filter @keyif/worker build \
 && pnpm --filter @keyif/api deploy --prod --legacy /out/api \
 && pnpm --filter @keyif/worker deploy --prod --legacy /out/worker

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN useradd -m -u 10001 app
COPY --from=build --chown=app:app /out /app
COPY --from=build --chown=app:app /app/seed/rooms /app/seed/rooms
# Prisma CLI is needed at runtime for `migrate deploy`.
COPY --from=build --chown=app:app /app/apps/api/prisma /app/api/prisma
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

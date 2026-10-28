# Multi-stage build for the API and the worker (same image, different command).
# Build context = repo root:  docker build -f infra/docker/api.Dockerfile -t keyif-api .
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
USER app
EXPOSE 3000
# Default: API. The worker service overrides the command (see docker-compose.prod.yml).
CMD ["node", "/app/api/dist/main.js"]

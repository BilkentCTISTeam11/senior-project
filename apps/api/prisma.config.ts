import { config as loadEnv } from 'dotenv';
import { defineConfig, env } from 'prisma/config';

// App-local .env first, then the shared repo-root .env (first hit wins per key).
loadEnv({ path: ['.env', '../../.env'], quiet: true });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});

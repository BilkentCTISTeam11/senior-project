import 'reflect-metadata';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { config as loadEnv } from 'dotenv';
import { buildOpenApiDocument, configureRouting } from './openapi';

if (process.env.NODE_ENV === 'production') {
  throw new Error('openapi-export is a development tool; refusing to run with NODE_ENV=production.');
}

const root = resolve(__dirname, '../../..');
if (existsSync(resolve(root, '.env'))) loadEnv({ path: resolve(root, '.env') });
const defaults: Record<string, string> = {
  DATABASE_URL: 'postgresql://placeholder:placeholder@localhost:5432/keyif',
  JWT_ACCESS_SECRET: 'placeholder-access-secret-at-least-32-characters',
  JWT_REFRESH_SECRET: 'placeholder-refresh-secret-at-least-32-characters',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'placeholder',
  S3_ACCESS_KEY_ID: 'placeholder',
  S3_SECRET_ACCESS_KEY: 'placeholder',
  ASSET_PUBLIC_URL: 'http://localhost:9000/placeholder',
};
for (const [key, value] of Object.entries(defaults)) process.env[key] ??= value;

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, stable(item)]),
    );
  }
  return value;
}

async function exportOpenApi(): Promise<void> {
  // Include the development contract in the committed client schema. The running API uses its own flag.
  process.env.COMMERCE_ENABLED = 'on';
  const { AppModule } = await import('./app.module');
  const app = await NestFactory.create(AppModule, { preview: true, logger: false });
  try {
    configureRouting(app);
    const document = buildOpenApiDocument(app);
    const path = resolve(root, 'packages/api-client/openapi.json');
    mkdirSync(resolve(root, 'packages/api-client'), { recursive: true });
    writeFileSync(path, `${JSON.stringify(stable(document), null, 2)}\n`);
  } finally {
    await app.close();
  }
}

void exportOpenApi().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

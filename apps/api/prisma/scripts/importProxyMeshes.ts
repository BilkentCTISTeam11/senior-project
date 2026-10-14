import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client';
import { importProxyMeshes } from '../../src/admin/proxy-import';
import { envSchema } from '../../src/config/env.schema';
import { AppConfigService } from '../../src/config/app-config.service';
import { ConfigService } from '@nestjs/config';
import { StorageService } from '../../src/storage/storage.service';
import { prepareProxyImportBucket } from '../../src/storage/ensure-bucket';

async function main() {
  loadEnv({ path: ['.env', '../../.env'], quiet: true });
  const args = process.argv.slice(2);
  const adminIndex = args.indexOf('--admin');
  const adminEmail = adminIndex >= 0 ? args[adminIndex + 1] : undefined;
  if (!adminEmail || adminEmail.startsWith('--'))
    throw new Error(
      'Usage: proxy-meshes:import --admin <email> [--dry-run] [--yes] [--ensure-bucket] [--allow-partial]',
    );
  if (
    args.some(
      (arg, i) =>
        i !== adminIndex + 1 &&
        !['--admin', '--dry-run', '--yes', '--ensure-bucket', '--allow-partial'].includes(arg),
    )
  )
    throw new Error('Unknown import argument');
  const options = {
    directory: path.resolve(__dirname, '../../../../seed/proxy-meshes'),
    adminEmail,
    dryRun: args.includes('--dry-run'),
    production: process.env.NODE_ENV === 'production',
    yes: args.includes('--yes'),
    ensureBucket: args.includes('--ensure-bucket'),
    allowPartial: args.includes('--allow-partial'),
  };
  const entries: unknown = JSON.parse(
    await readFile(path.join(options.directory, 'manifest.json'), 'utf8'),
  );
  if (options.dryRun) {
    const result = await importProxyMeshes(entries, options);
    if (result.invalid) process.exitCode = 1;
    return;
  }
  if (options.production && !options.yes) throw new Error('Production requires --yes');
  const env = envSchema.parse(process.env);
  const storage = new StorageService(new AppConfigService(new ConfigService(env)));
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
  try {
    const result = await importProxyMeshes(entries, options, db, {
      newKey: storage.newKey.bind(storage),
      put: storage.put.bind(storage),
      delete: storage.delete.bind(storage),
      checkBucket: (options) => prepareProxyImportBucket(storage.client, storage.bucket, options),
    });
    if (result.invalid) process.exitCode = 1;
  } finally {
    await db.$disconnect();
    storage.client.destroy();
  }
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

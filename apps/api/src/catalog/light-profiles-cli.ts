import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import {
  assertExpectedDatabase,
  createEnvLightProfileStorage,
  defaultIesSeedDir,
  inspectSeedProfiles,
  missingProductionStorageSettings,
  s3PublicUrl,
  seedLightProfiles,
} from './seed-light-profiles';

/**
 * S7-02 light profiles, production seed (S9 audit should-fix S6). In the API image:
 *
 *   node /app/api/dist/catalog/light-profiles-cli.js --expect-database keyif [--dry-run]
 *
 * locally: `pnpm --filter @keyif/api seed:light-profiles --expect-database <db> [--dry-run]`.
 * Reads DATABASE_URL, NODE_ENV and the S3_* / ASSET_PUBLIC_URL storage settings from the process environment only (no .env
 * file here). `--dry-run` validates the manifest and the 24 IES files and prints the target, writing nothing. Without it the
 * seed uploads `light-profiles/<id>.ies` (same bytes, same keys on every run) and upserts the profiles and their type mappings
 * in one transaction: idempotent. Prints the database name and the public base, never credentials.
 */
export function parseArgs(argv: readonly string[]): { expectDatabase?: string; dryRun: boolean } {
  const options: { expectDatabase?: string; dryRun: boolean } = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--expect-database' || arg.startsWith('--expect-database=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (!value || value.startsWith('--')) throw new Error('--expect-database needs a database name');
      options.expectDatabase = value;
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

export async function main(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const url = env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    return 1;
  }
  let options: ReturnType<typeof parseArgs>;
  try {
    options = parseArgs(argv);
    assertExpectedDatabase(url, options.expectDatabase);
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  // Production refuses before anything else (dry run too): no development default may stand in for a missing setting.
  const missing = missingProductionStorageSettings(env);
  if (missing.length) {
    console.error(`light-profiles: production storage settings missing: ${missing.join(', ')}`);
    return 2;
  }
  const database = new URL(url).pathname.replace(/^\//, '');
  const publicBase = s3PublicUrl(env, 'light-profiles/');
  console.log(`light-profiles: database=${database} NODE_ENV=${env.NODE_ENV ?? '(unset)'} bucket=${env.S3_BUCKET ?? '(unset)'} public=${publicBase}`);
  let iesDir: string;
  try {
    iesDir = defaultIesSeedDir();
    if (options.dryRun) {
      const planned = inspectSeedProfiles(iesDir);
      console.log(`light-profiles: dry run, ${planned.profiles} profiles and ${planned.typeMappings} type mappings valid; nothing written`);
      return 0;
    }
  } catch (error) {
    console.error(`light-profiles: ${(error as Error).message}`);
    return 1;
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const storage = await createEnvLightProfileStorage(env);
    const result = await seedLightProfiles(prisma, storage, iesDir);
    console.log(`light-profiles: ${result.profiles} profiles, ${result.typeMappings} type mappings seeded`);
    return 0;
  } catch (error) {
    console.error(`light-profiles: seed failed: ${(error as Error).message}`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main().then((code) => {
    process.exitCode = code;
  });
}

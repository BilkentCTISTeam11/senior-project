/**
 * S7-02 (Işık-2): Production-safe CLI seeder for the 24 built-in CC0-1.0 IES light profiles.
 *
 * Usage:
 *   pnpm --filter @keyif/api seed:light-profiles --expect-database keyif_s7
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { config as loadEnv } from 'dotenv';
import { PrismaClient } from '../../src/generated/prisma/client';
import {
  assertExpectedDatabase,
  createEnvLightProfileStorage,
  seedLightProfiles,
} from '../../src/catalog/seed-light-profiles';

loadEnv({ path: ['.env', '../../.env'], quiet: true });

function parseExpectDatabase(argv: string[]): string | undefined {
  const idx = argv.indexOf('--expect-database');
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  const eq = argv.find((arg) => arg.startsWith('--expect-database='));
  return eq ? eq.slice('--expect-database='.length) : undefined;
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required.');
  assertExpectedDatabase(databaseUrl, parseExpectDatabase(process.argv.slice(2)));

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const storage = await createEnvLightProfileStorage(process.env);
    const result = await seedLightProfiles(prisma, storage);
    console.log(`light-profiles: ${result.profiles} profiles, ${result.typeMappings} type mappings seeded`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

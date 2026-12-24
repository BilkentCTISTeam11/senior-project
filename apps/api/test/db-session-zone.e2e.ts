import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client';
import { createPgAdapter } from '../src/prisma/pg-adapter';

loadEnv({ path: [resolve(__dirname, '../.env'), resolve(__dirname, '../../../.env')], quiet: true });

/** R-082: the application's connections run in UTC whatever the zone they would otherwise get. */
describe('database session time zone', () => {
  const before = process.env.PGOPTIONS;
  afterAll(() => {
    if (before === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = before;
  });

  it('is UTC, and a Date keeps its instant through a timestamptz round trip', async () => {
    process.env.PGOPTIONS = '-c TimeZone=Europe/Istanbul'; // a default from outside, weaker than the adapter's own option
    const prisma = new PrismaClient({ adapter: createPgAdapter(process.env.DATABASE_URL!) });
    const at = new Date('2026-06-01T12:00:00.000Z');
    try {
      const [row] = await prisma.$queryRaw<{ zone: string; echoed: Date }[]>`
        SELECT current_setting('TimeZone') AS zone, ${at}::timestamptz AS echoed`;
      expect(row).toEqual({ zone: 'UTC', echoed: at });
    } finally {
      await prisma.$disconnect();
    }
  });
});

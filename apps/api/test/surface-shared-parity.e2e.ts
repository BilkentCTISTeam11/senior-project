import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SURFACE_ROOT_SLUG,
  surfaceCategoryEligiblePgSql,
} from '@keyif/catalog-manifest/surface-spec';
import { Prisma } from '../src/generated/prisma/client';
import { surfaceCategoryEligibleSql } from '../src/catalog/surface-readiness';

/**
 * CV2-16b1a §3: the API's category verdict (`surfaceCategoryEligibleSql`, Prisma-bound) and the importer's (`$1, $1, $2`) agree for
 * every category, on the S3 chain fixture (test/fixtures/chain-head.sql) and with the surface chain hidden at three levels. Everything
 * runs in ONE transaction that is rolled back: the database keeps no row.
 */
describe('CV2-16b1a API and importer surface verdicts are identical', () => {
  let db: Client;
  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query('BEGIN');
    await db.query(readFileSync(join(__dirname, 'fixtures/chain-head.sql'), 'utf8'));
  });
  afterAll(async () => {
    await db.query('ROLLBACK');
    await db.end();
  });
  const verdicts = async () => {
    const ids = (
      await db.query<{ id: string; slug: string }>('SELECT id, slug FROM categories ORDER BY slug')
    ).rows;
    const out: [string, boolean, boolean][] = [];
    for (const { id, slug } of ids) {
      const api = surfaceCategoryEligibleSql(Prisma.sql`${id}`);
      const a = (await db.query(`SELECT ${api.text} AS ok`, api.values)).rows[0].ok as boolean;
      const w = (
        await db.query(`SELECT ${surfaceCategoryEligiblePgSql()} AS ok`, [id, SURFACE_ROOT_SLUG])
      ).rows[0].ok as boolean;
      out.push([slug, a, w]);
    }
    return out;
  };
  it('agrees on every category, with eligible and ineligible verdicts present', async () => {
    const rows = await verdicts();
    expect(rows.length).toBeGreaterThan(50);
    for (const [slug, a, w] of rows) expect([slug, a]).toEqual([slug, w]);
    expect(rows.find((r) => r[0] === 'boya')?.[1]).toBe(true);
    expect(rows.find((r) => r[0] === 'chain-leaf')?.[1]).toBe(false);
    expect(rows.find((r) => r[0] === SURFACE_ROOT_SLUG)?.[1]).toBe(false);
  });
  it.each([['boya'], ['parke'], [SURFACE_ROOT_SLUG]])('agrees with %s HIDDEN', async (slug) => {
    await db.query('SAVEPOINT s');
    const hidden = await db.query("UPDATE categories SET status = 'HIDDEN' WHERE slug = $1", [
      slug,
    ]);
    const rows = await verdicts();
    for (const [s, a, w] of rows) expect([s, a]).toEqual([s, w]);
    expect(hidden.rowCount).toBe(1);
    expect(rows.find((r) => r[0] === 'boya')?.[1]).toBe(slug === 'parke');
    await db.query('ROLLBACK TO SAVEPOINT s');
  });
});

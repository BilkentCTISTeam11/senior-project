import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

loadEnv({ path: [resolve(__dirname, '../.env'), resolve(__dirname, '../../../.env')], quiet: true });

/**
 * CV2-09a1 real-schema checks. The migrated CHECK constraints are copied onto temporary tables
 * (LIKE ... INCLUDING CONSTRAINTS) so no real row is ever written; the session rolls everything back.
 */
let db: Client;
const id = '00000000-0000-7000-8000-000000000001';

const insertAsset = (depth: number | string | null, shape: string | null) =>
  db.query(
    `INSERT INTO t_assets (id, product_id, tier, source_format, recess_depth, recess_shape, updated_at)
     VALUES ($1, $1, 'TIER3_VENDOR_SCAN', 'GLB', $2::float8, $3, now())`,
    [id, depth, shape],
  );
const insertRule = (depth: number | string | null) =>
  db.query(
    `INSERT INTO t_rules (category_id, default_anchor, allowed_anchors, default_recess_depth, updated_at)
     VALUES ($1, 'SURFACE', ARRAY['SURFACE']::"AnchorType"[], $2::float8, now())`,
    [id, depth],
  );
/** Each probe runs in a savepoint so a rejected row does not abort the session. */
async function probe(run: () => Promise<unknown>): Promise<string> {
  await db.query('SAVEPOINT p');
  try {
    await run();
    return 'accepted';
  } catch (error) {
    return (error as { constraint?: string; message: string }).constraint ?? (error as Error).message;
  } finally {
    await db.query('ROLLBACK TO p');
  }
}

beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query('BEGIN');
  await db.query('CREATE TEMP TABLE t_assets (LIKE assets_3d INCLUDING DEFAULTS INCLUDING CONSTRAINTS) ON COMMIT DROP');
  await db.query('CREATE TEMP TABLE t_rules (LIKE category_placement_rules INCLUDING DEFAULTS INCLUDING CONSTRAINTS) ON COMMIT DROP');
});
afterAll(async () => {
  await db.query('ROLLBACK');
  await db.end();
});

describe('migrated recess columns and constraints (copied onto temporary tables)', () => {
  it('has the four columns and no origin column (E1)', async () => {
    const { rows } = await db.query<{ n: string }>(
      `SELECT table_name || '.' || column_name AS n FROM information_schema.columns
        WHERE table_schema = 'public' AND (column_name LIKE '%recess%' OR column_name LIKE '%origin_verified%') ORDER BY 1`,
    );
    expect(rows.map((r) => r.n)).toEqual([
      'assets_3d.recess_depth',
      'assets_3d.recess_shape',
      'category_placement_rules.accepts_recessed',
      'category_placement_rules.default_recess_depth',
    ]);
  });

  it.each([
    [null, null],
    [0, null],
    [0, 'RECTANGLE'],
    [0.005, 'RECTANGLE'],
    [0.2, 'RECTANGLE'],
    [1.5, 'RECTANGLE'],
    [null, 'RECTANGLE'],
    // CV2-04g: CIRCLE is admitted (ceiling spots).
    [0.065, 'CIRCLE'],
    [0, 'CIRCLE'],
    [null, 'CIRCLE'],
  ])('accepts depth %s with shape %s', async (depth, shape) => {
    expect(await probe(() => insertAsset(depth, shape))).toBe('accepted');
  });

  it.each([
    ['NaN', 'RECTANGLE', 'assets_3d_recess_depth_check'],
    ['Infinity', 'RECTANGLE', 'assets_3d_recess_depth_check'],
    ['-Infinity', 'RECTANGLE', 'assets_3d_recess_depth_check'],
    ['NaN', null, 'assets_3d_recess_depth_check'],
    [-0.01, 'RECTANGLE', 'assets_3d_recess_depth_check'],
    [0.0049999, 'RECTANGLE', 'assets_3d_recess_depth_check'],
    [1e-9, 'RECTANGLE', 'assets_3d_recess_depth_check'],
    [1.5000001, 'RECTANGLE', 'assets_3d_recess_depth_check'],
    [0.2, null, 'assets_3d_recess_positive_shape_check'],
    [0.2, 'OVAL', 'assets_3d_recess_positive_shape_check'],
    [null, 'OVAL', 'assets_3d_recess_shape_check'],
    [0, 'rectangle', 'assets_3d_recess_shape_check'],
    [0.2, 'circle', 'assets_3d_recess_positive_shape_check'],
    [null, 'circle', 'assets_3d_recess_shape_check'],
    [0.065, '', 'assets_3d_recess_positive_shape_check'],
  ])('rejects depth %s with shape %s (%s)', async (depth, shape, constraint) => {
    expect(await probe(() => insertAsset(depth, shape))).toBe(constraint);
  });

  it.each([null, 0.005, 0.01, 0.2, 1.5])('accepts rule default %s', async (depth) => {
    expect(await probe(() => insertRule(depth))).toBe('accepted');
  });

  it.each([0, 0.004, 1e-9, -0.2, 1.5000001, 1.6, 'NaN', 'Infinity', '-Infinity'])('rejects rule default %s', async (depth) => {
    expect(await probe(() => insertRule(depth))).toBe('category_placement_rules_default_recess_depth_check');
  });

  it('defaults accepts_recessed to false and refuses null', async () => {
    await insertRule(null);
    const { rows } = await db.query<{ accepts_recessed: boolean }>('SELECT accepts_recessed FROM t_rules');
    expect(rows[0]!.accepts_recessed).toBe(false);
    expect(await probe(() => db.query('UPDATE t_rules SET accepts_recessed = NULL'))).toContain('not-null');
  });
});

describe('migrated host assignment on the real category rules (read only)', () => {
  it('flags exactly the three approved hosts (plus the CV3-01b template leaf) and leaves every default depth null', async () => {
    const hosts = await db.query<{ slug: string }>(
      `SELECT c.slug FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE r.accepts_recessed ORDER BY 1`,
    );
    // CV3-01b §3.4: the HIDDEN mutfak-modulu leaf (migration 20261030120100) is created as a recess host too, and so is
    // CV3-09f's dolap-modulu leaf (migration 20261204120100).
    expect(hosts.rows.map((r) => r.slug)).toEqual(['dolap-modulu', 'lavabo-dolabi', 'mutfak-dolabi', 'mutfak-modulu', 'tezgah']);
    const defaults = await db.query<{ n: string }>('SELECT count(*) AS n FROM category_placement_rules WHERE default_recess_depth IS NOT NULL');
    expect(defaults.rows[0]!.n).toBe('0');
    const withDepth = await db.query<{ n: string }>('SELECT count(*) AS n FROM assets_3d WHERE recess_depth IS NOT NULL OR recess_shape IS NOT NULL');
    expect(withDepth.rows[0]!.n).toBe('0');
  });
});

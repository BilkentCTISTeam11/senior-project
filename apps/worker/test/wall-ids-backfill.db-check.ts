/**
 * REVIEW GATED (CV3-01a-1 review C1/S3). Runs the real `wall-ids:backfill` statements on the isolated e2e
 * database `keyif_cv3_e2e` only (forced, local host), with fixture rooms of this run:
 *
 *   CV3_WALL_IDS_DB_REVIEWED=1 pnpm --filter @keyif/worker test:wall-ids-backfill:reviewed
 *
 * It refuses to start while any other room in that database is eligible, so every write it makes is to
 * its own fixtures, and it deletes them afterwards. No storage, Redis or HTTP.
 */
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  backfillWallIds,
  parseWallIdsBackfillArgs,
  WALL_IDS_UPDATE_SQL,
  type WallIdsBackfillDb,
} from '../src/wall-ids-backfill.js';

const DATABASE = 'keyif_cv3_e2e';
const run = randomUUID().slice(0, 8);
const id = (name: string) => `wallids-${run}-${name}`;
const rect = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];
const doc = (floorPolygon: number[][], extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon,
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});
const pentagon = [...rect, [-1, 1.5]];
// Names sort in this order, so with --batch 2 the invalid row heads the first batch.
const fixtures = [
  { name: '0-invalid', document: { legacy: true }, updatedAt: '2026-10-30 10:00:00.5' },
  { name: '1-legacy', document: doc(rect), updatedAt: '2026-10-30 10:00:00.123' },
  { name: '2-legacy-rollover', document: doc(pentagon), updatedAt: '2026-10-30 10:00:00.999' },
  { name: '3-raced', document: doc(rect), updatedAt: '2026-10-30 10:00:02.2' },
  { name: '4-template', document: doc(rect), updatedAt: '2026-10-30 10:00:03', template: true },
  { name: '5-deleted', document: doc(rect), updatedAt: '2026-10-30 10:00:04', deleted: true },
  {
    name: '6-has-walls',
    document: doc(rect, { walls: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] }),
    updatedAt: '2026-10-30 10:00:05',
  },
];
const ids = fixtures.map((f) => id(f.name));
let db: pg.Client | undefined;
let databaseUrl = '';
let inserted = false;

/** The backfill closes its connection when done; the check keeps its own and can race one update. */
function connection(raceId?: string): WallIdsBackfillDb {
  return {
    async query<T>(sql: string, values: unknown[]) {
      if (sql === WALL_IDS_UPDATE_SQL && values[0] === raceId)
        // Another writer saves the room between the backfill's select and its update.
        await db!.query(
          `UPDATE rooms SET updated_at = updated_at + interval '5 milliseconds' WHERE id = $1`,
          [raceId],
        );
      const result = await db!.query(sql, values);
      return { rows: result.rows as T[], rowCount: result.rowCount };
    },
    end: async () => undefined,
  };
}
const backfill = (args: string[], raceId?: string) =>
  backfillWallIds(
    parseWallIdsBackfillArgs(args),
    connection(raceId),
    { databaseUrl },
    () => undefined,
  );
async function row(name: string) {
  return (
    await db!.query<{ document: Record<string, unknown>; updated_at: string; fingerprint: string }>(
      `SELECT document, updated_at::text AS updated_at, md5(to_jsonb(r)::text) AS fingerprint FROM rooms r WHERE id = $1`,
      [id(name)],
    )
  ).rows[0]!;
}
async function tableFingerprint() {
  return (
    await db!.query<{ f: string }>(
      `SELECT md5(COALESCE(jsonb_agg(to_jsonb(r) ORDER BY id)::text, '')) AS f FROM rooms r`,
    )
  ).rows[0]!.f;
}

describe('wall-ids:backfill on Postgres', () => {
  const before: Record<string, Awaited<ReturnType<typeof row>>> = {};

  beforeAll(async () => {
    if (process.env.CV3_WALL_IDS_DB_REVIEWED !== '1')
      throw new Error('Requires reviewed CV3_WALL_IDS_DB_REVIEWED=1');
    loadEnv({
      path: [
        fileURLToPath(new URL('../.env', import.meta.url)),
        fileURLToPath(new URL('../../../.env', import.meta.url)),
      ],
      quiet: true,
    });
    let url: URL;
    try {
      url = new URL(process.env.DATABASE_URL ?? '');
    } catch {
      throw new Error('Invalid database connection configuration');
    }
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      throw new Error('Local database host required');
    url.pathname = `/${DATABASE}`;
    databaseUrl = url.href;
    db = new pg.Client({ connectionString: databaseUrl, application_name: `cv3-wall-ids-${run}` });
    await db.connect();
    expect((await db.query('SELECT current_database() AS name')).rows).toEqual([
      { name: DATABASE },
    ]);
    // The compare-and-set round-trips updated_at as text, which is exact only for timestamp(3) without zone.
    expect(
      (
        await db.query(`SELECT data_type, datetime_precision FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'rooms' AND column_name = 'updated_at'`)
      ).rows,
    ).toEqual([{ data_type: 'timestamp without time zone', datetime_precision: 3 }]);
    const others = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM rooms WHERE deleted_at IS NULL AND is_template = false AND NOT (document ? 'walls')`,
    );
    if (others.rows[0]!.n !== 0)
      throw new Error(`${others.rows[0]!.n} other eligible rooms in ${DATABASE}; refusing to run`);
    inserted = true;
    for (const f of fixtures)
      await db.query(
        `INSERT INTO rooms (id, name, source, is_template, floor_polygon, ceiling_height, document, updated_at, deleted_at)
         VALUES ($1, 'wall-ids db-check', 'CONFIGURATOR_POLYGON', $2, $3::jsonb, 2.7, $4::jsonb, $5::timestamp, $6)`,
        [
          id(f.name),
          f.template === true,
          JSON.stringify(rect),
          JSON.stringify(f.document),
          f.updatedAt,
          f.deleted ? new Date() : null,
        ],
      );
    for (const f of fixtures) before[f.name] = await row(f.name);
  });

  afterAll(async () => {
    if (db && inserted) await db.query('DELETE FROM rooms WHERE id = ANY($1::text[])', [ids]);
    await db?.end();
  });

  it('a dry run writes nothing and reports the eligible rooms', async () => {
    const fingerprint = await tableFingerprint();
    const result = await backfill(['--dry-run', '--batch', '2']);
    console.log('dry run', JSON.stringify(result));
    expect(result).toEqual({
      eligible: 4,
      batches: 2,
      selected: 4,
      updated: 0,
      skipped: 0,
      invalid: 1,
      remaining: 4,
    });
    expect(await tableFingerprint()).toBe(fingerprint);
  });

  it('apply pages past the invalid row, writes one id per edge with a 1 ms bump, and skips a lost compare-and-set', async () => {
    const result = await backfill(['--apply', '--batch', '2'], id('3-raced'));
    console.log('apply 1', JSON.stringify(result));
    expect(result).toEqual({
      eligible: 4,
      batches: 2,
      selected: 4,
      updated: 2,
      skipped: 1,
      invalid: 1,
      remaining: 2,
    });

    for (const [name, edges, updatedAt] of [
      ['1-legacy', 4, '2026-10-30 10:00:00.124'],
      ['2-legacy-rollover', 5, '2026-10-30 10:00:01'],
    ] as const) {
      const after = await row(name);
      const walls = after.document.walls as { id: string }[];
      expect(walls).toHaveLength(edges);
      expect(new Set(walls.map((w) => w.id)).size).toBe(edges);
      walls.forEach((w) => expect(w.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/));
      // Only the key was added; the rest of the document is as stored.
      const { walls: _walls, ...rest } = after.document;
      expect(rest).toEqual(before[name]!.document);
      expect(after.updated_at).toBe(updatedAt);
    }
    // The raced row only carries the other writer's change.
    const raced = await row('3-raced');
    expect(raced.document).not.toHaveProperty('walls');
    expect(raced.updated_at).toBe('2026-10-30 10:00:02.205');
    for (const name of ['0-invalid', '4-template', '5-deleted', '6-has-walls'])
      expect((await row(name)).fingerprint, name).toBe(before[name]!.fingerprint);
  });

  it('the next run fixes the raced room; after that a run updates nothing', async () => {
    const second = await backfill(['--apply', '--batch', '2']);
    console.log('apply 2', JSON.stringify(second));
    expect(second).toMatchObject({
      eligible: 2,
      selected: 2,
      updated: 1,
      skipped: 0,
      invalid: 1,
      remaining: 1,
    });
    expect(((await row('3-raced')).document.walls as unknown[]).length).toBe(4);
    const fingerprint = await tableFingerprint();
    const third = await backfill(['--apply', '--batch', '2']);
    console.log('apply 3', JSON.stringify(third));
    expect(third).toEqual({
      eligible: 1,
      batches: 1,
      selected: 1,
      updated: 0,
      skipped: 0,
      invalid: 1,
      remaining: 1,
    });
    expect(await tableFingerprint()).toBe(fingerprint);
  });
});

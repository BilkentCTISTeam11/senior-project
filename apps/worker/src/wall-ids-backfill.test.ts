import { expect, it, vi } from 'vitest';
import {
  backfillWallIds,
  parseWallIdsBackfillArgs,
  WALL_IDS_SELECT_SQL,
  WALL_IDS_UPDATE_SQL,
} from './wall-ids-backfill.js';

const environment = { databaseUrl: 'postgres://secret:secret@db:5432/isolated' };
const document = (n = 4) => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
    [-1, 1.5],
  ].slice(0, n),
  ceilingHeight: 2.7,
});
function stubs(
  rows = [
    { id: 'r-1', document: document(4), updated_at: '2026-10-30 10:00:00.123' },
    { id: 'r-2', document: document(5), updated_at: '2026-10-30 10:00:01.456' },
    { id: 'r-3', document: { legacy: true }, updated_at: '2026-10-30 10:00:02' },
  ],
) {
  const db = {
    query: vi
      .fn()
      .mockImplementation(async (sql: string) =>
        sql === WALL_IDS_SELECT_SQL ? { rows, rowCount: rows.length } : { rows: [], rowCount: 1 },
      ),
    end: vi.fn(),
  };
  let next = 0;
  const print = vi.fn();
  const run = (args: string[] = [], env: { databaseUrl: string; nodeEnv?: string } = environment) =>
    backfillWallIds(parseWallIdsBackfillArgs(args), db, env, print, () => `w${next++}`);
  return { db, print, run };
}

it('selects only live, non-template rooms without ids, ordered and bounded', () => {
  expect(WALL_IDS_SELECT_SQL).toContain(
    "deleted_at IS NULL AND is_template = false AND NOT (document ? 'walls')",
  );
  expect(WALL_IDS_SELECT_SQL).toContain('ORDER BY id LIMIT $1');
});

it('defaults to a read-only dry run and closes the connection', async () => {
  const { db, print, run } = stubs();
  expect(await run()).toEqual({ selected: 3, updated: 0, skipped: 0, invalid: 1 });
  expect(db.query).toHaveBeenCalledTimes(1);
  expect(db.query).toHaveBeenCalledWith(WALL_IDS_SELECT_SQL, [200]);
  expect(print).toHaveBeenCalledWith('Database db:5432/isolated');
  expect(print).toHaveBeenCalledWith('Invalid document, skipped: r-3');
  expect(print.mock.calls.flat().join('\n')).not.toContain('secret');
  expect(db.end).toHaveBeenCalled();
});

it('apply writes one id per edge under the updated_at compare-and-set, never the invalid document', async () => {
  const { db, run } = stubs();
  expect(await run(['--apply', '--limit', '10'])).toEqual({
    selected: 3,
    updated: 2,
    skipped: 0,
    invalid: 1,
  });
  expect(db.query).toHaveBeenNthCalledWith(1, WALL_IDS_SELECT_SQL, [10]);
  expect(db.query).toHaveBeenNthCalledWith(2, WALL_IDS_UPDATE_SQL, [
    'r-1',
    JSON.stringify([{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }]),
    '2026-10-30 10:00:00.123',
  ]);
  expect(JSON.parse(db.query.mock.calls[2]![1][1])).toHaveLength(5);
  expect(db.query).toHaveBeenCalledTimes(3);
  expect(WALL_IDS_UPDATE_SQL).toContain(
    "WHERE id = $1 AND updated_at = $3::timestamp AND deleted_at IS NULL AND is_template = false AND NOT (document ? 'walls')",
  );
  expect(WALL_IDS_UPDATE_SQL).toContain("jsonb_set(document, '{walls}', $2::jsonb)");
});

it('counts a room changed since the select as skipped (lost compare-and-set)', async () => {
  const { db, run } = stubs();
  db.query.mockImplementation(async (sql: string, values: unknown[]) =>
    sql === WALL_IDS_SELECT_SQL
      ? { rows: [{ id: 'r-1', document: document(), updated_at: 't' }], rowCount: 1 }
      : { rows: [], rowCount: values[0] === 'r-1' ? 0 : 1 },
  );
  expect(await run(['--apply'])).toEqual({ selected: 1, updated: 0, skipped: 1, invalid: 0 });
});

it('refuses production without --yes and closes the connection on any failure', async () => {
  const { db, run } = stubs();
  await expect(run(['--apply'], { ...environment, nodeEnv: 'production' })).rejects.toThrow(
    'requires --yes',
  );
  expect(db.query).not.toHaveBeenCalled();
  expect(db.end).toHaveBeenCalledTimes(1);
  db.query.mockRejectedValueOnce(Error('DB error'));
  await expect(run()).rejects.toThrow('DB error');
  expect(db.end).toHaveBeenCalledTimes(2);
});

it.each([['--limit', '0'], ['--limit'], ['--unknown'], ['--apply', '--dry-run']])(
  'rejects arguments %j',
  (...args) => {
    expect(() => parseWallIdsBackfillArgs(args)).toThrow();
  },
);

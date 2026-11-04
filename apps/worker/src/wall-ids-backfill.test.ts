import { expect, it, vi } from 'vitest';
import {
  backfillWallIds,
  parseWallIdsBackfillArgs,
  WALL_IDS_COUNT_SQL,
  WALL_IDS_SELECT_SQL,
  WALL_IDS_UPDATE_SQL,
} from './wall-ids-backfill.js';

// Statement shapes and control flow only; test/wall-ids-backfill.db-check.ts runs the SQL on Postgres.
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
type Row = { id: string; document: unknown; updated_at: string };
const defaultRows: Row[] = [
  { id: 'r-1', document: document(4), updated_at: '2026-10-30 10:00:00.123' },
  { id: 'r-2', document: document(5), updated_at: '2026-10-30 10:00:01.456' },
  { id: 'r-3', document: { legacy: true }, updated_at: '2026-10-30 10:00:02' },
];
/** A fake table: keyset pages over `rows`; an update removes a row from the eligible set. */
function stubs(rows: Row[] = defaultRows, lost = new Set<string>()) {
  const eligible = new Map(rows.map((row) => [row.id, row]));
  const db = {
    query: vi.fn().mockImplementation(async (sql: string, values: unknown[]) => {
      if (sql === WALL_IDS_COUNT_SQL) return { rows: [{ count: eligible.size }], rowCount: 1 };
      if (sql === WALL_IDS_SELECT_SQL) {
        const [limit, cursor] = values as [number, string];
        const page = [...eligible.values()].filter((row) => row.id > cursor).slice(0, limit);
        return { rows: page, rowCount: page.length };
      }
      const id = values[0] as string;
      if (lost.has(id)) return { rows: [], rowCount: 0 };
      eligible.delete(id);
      return { rows: [], rowCount: 1 };
    }),
    end: vi.fn(),
  };
  let next = 0;
  const print = vi.fn();
  const run = (args: string[] = [], env: { databaseUrl: string; nodeEnv?: string } = environment) =>
    backfillWallIds(parseWallIdsBackfillArgs(args), db, env, print, () => `w${next++}`);
  return { db, print, run };
}
const updates = (db: ReturnType<typeof stubs>['db']) =>
  db.query.mock.calls.filter(([sql]) => sql === WALL_IDS_UPDATE_SQL);

it('selects only live, non-template rooms without ids, in id order after a cursor', () => {
  const eligible = "deleted_at IS NULL AND is_template = false AND NOT (document ? 'walls')";
  expect(WALL_IDS_SELECT_SQL).toContain(`${eligible} AND id > $2`);
  expect(WALL_IDS_SELECT_SQL).toContain('ORDER BY id LIMIT $1');
  expect(WALL_IDS_COUNT_SQL).toContain(eligible);
  expect(WALL_IDS_UPDATE_SQL).toContain(
    `WHERE id = $1 AND updated_at = $3::timestamp AND ${eligible}`,
  );
  expect(WALL_IDS_UPDATE_SQL).toContain("jsonb_set(document, '{walls}', $2::jsonb)");
  expect(WALL_IDS_UPDATE_SQL).toContain("updated_at = updated_at + interval '1 millisecond'");
});

it('defaults to a read-only dry run that reports totals and closes the connection', async () => {
  const { db, print, run } = stubs();
  expect(await run()).toEqual({
    eligible: 3,
    batches: 1,
    selected: 3,
    updated: 0,
    skipped: 0,
    invalid: 1,
    remaining: 3,
  });
  expect(updates(db)).toHaveLength(0);
  expect(db.query).toHaveBeenCalledWith(WALL_IDS_SELECT_SQL, [200, '']);
  expect(print).toHaveBeenCalledWith('Database db:5432/isolated');
  expect(print).toHaveBeenCalledWith('Invalid document, skipped: r-3');
  expect(print).toHaveBeenLastCalledWith(
    'Dry run: eligible 3, batches 1 of 200, selected 3, updated 0, skipped 0, invalid 1, remaining 3',
  );
  expect(print.mock.calls.flat().join('\n')).not.toContain('secret');
  expect(db.end).toHaveBeenCalled();
});

it('apply writes one id per edge under the updated_at compare-and-set, never the invalid document', async () => {
  const { db, run } = stubs();
  expect(await run(['--apply'])).toMatchObject({
    updated: 2,
    skipped: 0,
    invalid: 1,
    remaining: 1,
  });
  expect(updates(db)[0]).toEqual([
    WALL_IDS_UPDATE_SQL,
    [
      'r-1',
      JSON.stringify([{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }]),
      '2026-10-30 10:00:00.123',
    ],
  ]);
  expect(JSON.parse(updates(db)[1]![1][1])).toHaveLength(5);
  expect(updates(db)).toHaveLength(2);
});

it('pages past rows it cannot fix: invalid rows ahead of a whole batch never block the rest', async () => {
  const invalidRows = Array.from({ length: 4 }, (_, i) => ({
    id: `a-${i}`,
    document: { legacy: true },
    updated_at: 't',
  }));
  const { db, run } = stubs([...invalidRows, { id: 'b-0', document: document(), updated_at: 't' }]);
  expect(await run(['--apply', '--batch', '2'])).toEqual({
    eligible: 5,
    batches: 3,
    selected: 5,
    updated: 1,
    skipped: 0,
    invalid: 4,
    remaining: 4,
  });
  const cursors = db.query.mock.calls
    .filter(([sql]) => sql === WALL_IDS_SELECT_SQL)
    .map(([, values]) => values[1]);
  expect(cursors).toEqual(['', 'a-1', 'a-3']);
});

it('counts a room changed since the select as skipped (lost compare-and-set)', async () => {
  const { run } = stubs([{ id: 'r-1', document: document(), updated_at: 't' }], new Set(['r-1']));
  expect(await run(['--apply'])).toMatchObject({
    selected: 1,
    updated: 0,
    skipped: 1,
    remaining: 1,
  });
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

it.each([['--batch', '0'], ['--batch'], ['--limit', '5'], ['--unknown'], ['--apply', '--dry-run']])(
  'rejects arguments %j',
  (...args) => {
    expect(() => parseWallIdsBackfillArgs(args)).toThrow();
  },
);

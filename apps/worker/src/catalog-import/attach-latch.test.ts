import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import {
  assertNotHalted,
  clearAttachHalt,
  haltAttach,
  haltKey,
  haltKeysFor,
  HALT_PREFIX,
} from './attach-latch.js';
import type { ImportTarget } from './profile.js';

const target = { profile: 'e2e', database: 'x' } as unknown as ImportTarget;
const sha = 'a'.repeat(64);
const recorder = (answer: (sql: string) => unknown[]) => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      const rows = answer(sql);
      return { rows, rowCount: rows.length };
    },
  } as unknown as pg.Client;
  return { client, calls };
};

describe('attach latch (R2)', () => {
  it('keys are per families file and scope; a chunk is covered by the whole file and by its own wave', () => {
    expect(haltKey(sha, 'seeded')).toBe(`${HALT_PREFIX}${sha}.seeded`);
    expect(haltKeysFor(sha, 'seeded')).toEqual([haltKey(sha, 'all'), haltKey(sha, 'seeded')]);
    expect(haltKeysFor(sha, 'new')).toEqual([haltKey(sha, 'all'), haltKey(sha, 'new')]);
  });
  it('assertNotHalted passes without a mark and stops with attach_halted when one covers the wave', async () => {
    await expect(assertNotHalted(recorder(() => []).client, sha, 'new')).resolves.toBeUndefined();
    const { client, calls } = recorder(() => [{ key: 'x' }]);
    await expect(assertNotHalted(client, sha, 'new')).rejects.toThrow('attach_halted');
    expect(calls[0]!.values).toEqual([haltKeysFor(sha, 'new')]);
  });
  it('haltAttach upserts one mark under the importer lock; clearAttachHalt reports what it removed', async () => {
    const { client, calls } = recorder((sql) =>
      /current_database/.test(sql)
        ? [{ db: 'x' }]
        : /RETURNING key/.test(sql)
          ? [{ key: haltKey(sha, 'new') }]
          : [],
    );
    await haltAttach(client, target, sha, 'new', 'deactivate');
    const insert = calls.find((c) => /INSERT INTO system_settings/.test(c.sql))!;
    expect(insert.sql).toMatch(/ON CONFLICT \(key\) DO UPDATE/);
    expect(insert.values[0]).toBe(haltKey(sha, 'new'));
    expect(calls.some((c) => /pg_advisory_xact_lock/.test(c.sql))).toBe(true);
    expect(await clearAttachHalt(client, target, sha, ['all', 'new'])).toEqual(['new']);
  });
});

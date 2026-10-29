import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { attachBatchesOf, attachKillSwitch, rollbackAttach } from './attach-rollback.js';
import type { ImportTarget } from './profile.js';

const target = {
  profile: 'e2e',
  database: 'x',
  publicUrl: 'http://localhost/b',
} as unknown as ImportTarget;
const sha = 'a'.repeat(64);
const recorder = (rows: unknown[] = []) => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return { rows, rowCount: rows.length };
    },
  } as unknown as pg.Client;
  return { client, calls };
};

/** DB-free parts; the transactions themselves are proved against a real database by test/catalog-attach.db-check.ts. */
describe('attachBatchesOf', () => {
  it('walks FAMILY_ATTACH batches of one families file that are not rolled back, newest first, optionally one sub-wave', async () => {
    const { client, calls } = recorder([
      { id: 'b2', plan_sha256: 'p2', wave: 'new' },
      { id: 'b1', plan_sha256: 'p1', wave: null },
    ]);
    const rows = await attachBatchesOf(client, sha, 'new');
    expect(rows).toEqual([
      { id: 'b2', planSha256: 'p2', wave: 'new' },
      { id: 'b1', planSha256: 'p1', wave: null },
    ]);
    expect(calls[0]!.sql).toMatch(/kind='FAMILY_ATTACH'/);
    expect(calls[0]!.sql).toMatch(/selection_sha256=\$1/);
    expect(calls[0]!.sql).toMatch(/status<>'ROLLED_BACK'/);
    expect(calls[0]!.sql).toMatch(/ORDER BY created_at DESC/);
    expect(calls[0]!.values).toEqual([sha, 'new', false]);
    await attachBatchesOf(client, sha, undefined, { includeRolledBack: true });
    expect(calls[1]!.values).toEqual([sha, null, true]);
  });
});

describe('attachKillSwitch argument checks', () => {
  it.each(['deactivate', 'reactivate', 'rollback'] as const)(
    '%s needs --yes and a 64-hex digest',
    async (mode) => {
      const { client, calls } = recorder();
      await expect(
        attachKillSwitch(client, mode, { target, yes: false, planSha256: sha }),
      ).rejects.toThrow('mutation_ack_required');
      await expect(
        attachKillSwitch(client, mode, { target, yes: true, planSha256: 'abc' }),
      ).rejects.toThrow('mutation_ack_required');
      expect(calls).toEqual([]);
    },
  );
  it('--wave cannot be combined with --batch', async () => {
    const { client } = recorder();
    await expect(
      attachKillSwitch(client, 'deactivate', {
        target,
        yes: true,
        planSha256: sha,
        batchId: 'b',
        wave: 'new',
      }),
    ).rejects.toThrow('invalid_arguments');
  });
  it.each(['deactivate', 'reactivate', 'rollback'] as const)(
    'R1: %s with a digest that matches no batch fails with no_matching_batches and sets nothing',
    async (mode) => {
      const { client, calls } = recorder([]);
      await expect(
        attachKillSwitch(client, mode, { target, yes: true, planSha256: sha }),
      ).rejects.toThrow('no_matching_batches');
      expect(calls.some((c) => /system_settings|UPDATE|DELETE|INSERT/.test(c.sql))).toBe(false);
    },
  );
});

describe('rollbackAttach', () => {
  it('refuses without --yes or with a bad digest inside its transaction, which is rolled back with no write', async () => {
    for (const input of [
      { batchId: 'b', planSha256: sha, yes: false, target },
      { batchId: 'b', planSha256: 'abc', yes: true, target },
    ]) {
      const { client, calls } = recorder([{ db: 'x' }]);
      await expect(rollbackAttach(client, input)).rejects.toThrow('mutation_ack_required');
      expect(calls.map((c) => c.sql).filter((q) => /^(BEGIN|ROLLBACK|COMMIT)/.test(q))).toEqual([
        'BEGIN',
        'ROLLBACK',
      ]);
      expect(calls.some((c) => /^(DELETE|UPDATE|INSERT)/.test(c.sql))).toBe(false);
    }
  });
  it('refuses a batch of another kind or digest (batch_mismatch) and writes nothing', async () => {
    const { client, calls } = recorder([
      { db: 'x', kind: 'SEED', plan_sha256: sha, status: 'APPLIED' },
    ]);
    await expect(
      rollbackAttach(client, { batchId: 'b', planSha256: sha, yes: true, target }),
    ).rejects.toThrow('batch_mismatch');
    expect(calls.some((c) => /^(DELETE|UPDATE|INSERT)/.test(c.sql))).toBe(false);
  });
});

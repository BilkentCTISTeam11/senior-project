import { describe, expect, it, vi } from 'vitest';
import { purgeDetectionSummaries, purgeSurfaceData, sweepSurfaceData } from './surface-purge';

const sqls = () => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const tx = { $executeRaw: vi.fn(async (s: TemplateStringsArray, ...values: unknown[]) => { calls.push({ sql: s.join('?'), values }); return 1; }) };
  return { tx: tx as never, calls };
};

describe('surface purge SQL (M9-4 P3 review S1, S4, N7)', () => {
  it('account scope: runs and design states of the user, summaries nulled first', async () => {
    const { tx, calls } = sqls();
    await purgeDetectionSummaries(tx, 'u1');
    expect(calls.map((c) => c.sql.trim().split(/\s+/).slice(0, 3).join(' '))).toEqual(['UPDATE rooms SET', 'UPDATE room_match_runs SET', 'UPDATE room_match_design_state s']);
    expect(calls.map((c) => c.values)).toEqual([['u1'], ['u1'], ['u1']]);
    await purgeSurfaceData(tx, 'u1');
    expect(calls).toHaveLength(5);
  });
  it('one room (operator purge): every statement is scoped to the room as well', async () => {
    const { tx, calls } = sqls();
    await purgeDetectionSummaries(tx, 'u1', 'r1');
    expect(calls.map((c) => c.values)).toEqual([['u1', 'r1'], ['u1', 'r1'], ['u1', 'r1']]);
    for (const c of calls) expect(c.sql).toMatch(/room_id = \?|AND id = \?/);
  });
  it('the sweep never depends on an age or a consent row', async () => {
    const { tx, calls } = sqls();
    expect(await sweepSurfaceData(tx)).toEqual({ summaries: 1, runs: 1, states: 1 });
    expect(calls).toHaveLength(3);
    for (const c of calls) {
      expect(c.values).toEqual([]);
      expect(c.sql).not.toMatch(/user_consents|created_at|interval/i);
    }
  });
});

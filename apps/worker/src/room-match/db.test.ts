import { describe, expect, it, vi } from 'vitest';
import { photoAllowed, roomAllowed, supersedeRun } from './db.js';

describe('the gate functions (S4)', () => {
  it('answer true only for an explicit yes; null and no rows are no', async () => {
    const answer = (rows: unknown[]) => ({ query: vi.fn(async () => ({ rows, rowCount: rows.length })) });
    expect(await roomAllowed(answer([{ ok: true }]), 'u')).toBe(true);
    expect(await roomAllowed(answer([{ ok: false }]), 'u')).toBe(false);
    expect(await photoAllowed(answer([{ ok: null }]), 'u')).toBe(false);
    expect(await photoAllowed(answer([]), 'u')).toBe(false);
  });
  it('a missing or ungranted function throws (the job is retried), it never answers no and supersedes the run for good', async () => {
    for (const code of ['42883', '42501']) {
      const db = { query: vi.fn(async () => { throw Object.assign(new Error('x'), { code }); }) };
      await expect(roomAllowed(db, 'u')).rejects.toMatchObject({ code });
      await expect(photoAllowed(db, 'u')).rejects.toMatchObject({ code });
    }
  });
});

describe('supersedeRun (S1)', () => {
  it('never reads a column the matcher role cannot SELECT: finished_at is only assigned', async () => {
    const db = { query: vi.fn(async () => ({ rows: [], rowCount: 1 })) };
    await supersedeRun(db, 'run-1');
    const sql = String((db.query.mock.calls[0] as unknown as [string])[0]);
    expect(sql).toContain('finished_at = now()');
    expect(sql).not.toMatch(/coalesce\s*\(\s*finished_at/i);
    expect(sql.replace(/finished_at = now\(\)/g, '')).not.toContain('finished_at');
  });
});

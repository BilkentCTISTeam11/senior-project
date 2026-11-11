import { describe, expect, it, vi } from 'vitest';
import { type AuditDb, type AuditRow, main, needsPurge, parseArgs, summarise } from './consent-audit';

const row = (over: Partial<AuditRow>): AuditRow => ({ userId: 'u', cropRows: 0, genCropRows: 0, roomsWithModels: 0, hasPhotos: false, hasGen: false, ...over });

describe('consent-audit', () => {
  it('lists crops without OBJECT_PHOTOS and GEN crops or models without OBJECT_PHOTOS_GEN only', () => {
    const rows = [
      row({ userId: 'a', cropRows: 2 }),
      row({ userId: 'b', cropRows: 2, hasPhotos: true }),
      row({ userId: 'c', cropRows: 2, genCropRows: 1, hasPhotos: true }),
      row({ userId: 'd', roomsWithModels: 1, hasPhotos: true, hasGen: true }),
      row({ userId: 'e', roomsWithModels: 1, hasPhotos: true }),
    ];
    expect(needsPurge(rows).map((r) => r.userId)).toEqual(['a', 'c', 'e']);
    expect(summarise(needsPurge(rows))).toEqual({ accounts: 3, cropRows: 4, genCropRows: 1, roomsWithModels: 1 });
  });
  it('requires --expect-database and refuses another database; it only reads', async () => {
    expect(() => parseArgs([])).toThrow();
    const db: AuditDb = { currentDatabase: async () => 'keyif', rows: vi.fn(async () => []), close: vi.fn(async () => undefined) };
    const err = vi.fn();
    expect(await main(['--expect-database', 'other'], { DATABASE_URL: 'postgresql://x' }, () => db, vi.fn(), err)).toBe(1);
    expect(db.rows).not.toHaveBeenCalled();
    const out = vi.fn();
    expect(await main(['--expect-database', 'keyif', '--list'], { DATABASE_URL: 'postgresql://x' }, () => ({ ...db, rows: async () => [row({ userId: 'a', cropRows: 1 })] }), out, err)).toBe(0);
    expect(out.mock.calls.flat().join('\n')).toContain('1 account(s)');
    expect(out.mock.calls.flat().join('\n')).toContain('Nothing was changed');
  });
});

import { describe, expect, it } from 'vitest';
import { migrationHistoryProblems, readMigrationDirectories } from '../../test/migration-history.cjs';
import { resolve } from 'node:path';

const dirs = [{ name: '20260101_a', checksum: 'aa' }, { name: '20260102_b', checksum: 'bb' }];
const done = (name: string, checksum: string) => ({ migration_name: name, checksum, finished_at: new Date(1), rolled_back_at: null });
const failed = (name: string) => ({ migration_name: name, checksum: 'zz', finished_at: null, rolled_back_at: null });
const resolved = (name: string) => ({ migration_name: name, checksum: 'zz', finished_at: null, rolled_back_at: new Date(2) });
const clean = [done('20260101_a', 'aa'), done('20260102_b', 'bb')];

describe('migrationHistoryProblems (shared by the reviewed runner and the db-check, R1/R2)', () => {
  it('accepts a clean history', () => {
    expect(migrationHistoryProblems(clean, dirs)).toEqual([]);
  });

  it('accepts the documented recovery shape: a resolved rollback row plus one successful retry row', () => {
    expect(migrationHistoryProblems([resolved('20260102_b'), ...clean], dirs)).toEqual([]);
    // the resolved row may even carry a different checksum or sit in front of the successful one
    expect(migrationHistoryProblems([done('20260101_a', 'aa'), resolved('20260102_b'), done('20260102_b', 'bb')], dirs)).toEqual([]);
  });

  it('accepts applied migrations that are not in this checkout', () => {
    expect(migrationHistoryProblems([...clean, done('20260103_from_another_branch', 'cc')], dirs)).toEqual([]);
  });

  it('R1: rejects an unresolved failed row whatever its name, even next to a successful row of the same name', () => {
    expect(migrationHistoryProblems([...clean, failed('20990101_not_in_checkout')], dirs)).toEqual(['unresolved failed or in-progress migration row: 20990101_not_in_checkout']);
    expect(migrationHistoryProblems([failed('20260102_b'), ...clean], dirs)).toEqual(['unresolved failed or in-progress migration row: 20260102_b']);
  });

  it('R2: rejects zero successful rows, a checksum mismatch and duplicate active successful rows', () => {
    expect(migrationHistoryProblems([done('20260101_a', 'aa')], dirs)).toEqual(['pending migration (no successful row): 20260102_b']);
    expect(migrationHistoryProblems([done('20260101_a', 'aa'), resolved('20260102_b')], dirs)).toEqual(['pending migration (no successful row): 20260102_b']);
    expect(migrationHistoryProblems([done('20260101_a', 'aa'), done('20260102_b', 'tampered')], dirs)).toEqual(['checksum mismatch: 20260102_b']);
    expect(migrationHistoryProblems([...clean, done('20260102_b', 'bb')], dirs)).toEqual(['duplicate successful rows (2): 20260102_b']);
  });

  it('reports every problem, not just the first', () => {
    expect(migrationHistoryProblems([failed('x'), done('20260101_a', 'bad')], dirs)).toHaveLength(3);
  });

  it('reads the real migration directories with sha-256 checksums', () => {
    const real = readMigrationDirectories(resolve(__dirname, '../../prisma/migrations'));
    expect(real.length).toBeGreaterThan(30);
    expect(real.every((d) => /^[0-9a-f]{64}$/.test(d.checksum))).toBe(true);
    expect(real.some((d) => d.name === '20261027213000_surface_integrity_on_specs')).toBe(true);
  });
});

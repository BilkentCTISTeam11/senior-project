import { describe, expect, it } from 'vitest';
import { databaseRoleProblem, detectionSummaryGrantMissing, openingSpecGrantMissing, thresholdConfigGrantMissing } from './role-check.js';

const db = (row?: { super: boolean; users: boolean; designs: boolean }) => ({ query: async () => ({ rows: row ? [row] : [], rowCount: row ? 1 : 0 }) }) as never;

describe('databaseRoleProblem', () => {
  it('accepts a role that is no superuser and cannot read users or designs', async () => {
    expect(await databaseRoleProblem(db({ super: false, users: false, designs: false }))).toBeUndefined();
  });
  it('refuses a superuser and a role that reads users or designs, and an empty answer', async () => {
    expect(await databaseRoleProblem(db({ super: true, users: false, designs: false }))).toMatch(/superuser/);
    expect(await databaseRoleProblem(db({ super: false, users: true, designs: false }))).toMatch(/users or designs/);
    expect(await databaseRoleProblem(db({ super: false, users: false, designs: true }))).toMatch(/users or designs/);
    expect(await databaseRoleProblem(db())).toMatch(/nothing/);
  });
});

describe('openingSpecGrantMissing (P2)', () => {
  const ask = (rows: unknown[] | Error) => ({ query: async () => { if (rows instanceof Error) throw rows; return { rows, rowCount: rows.length }; } }) as never;
  it('is false only when every granted column is readable; a missing one, an error or an empty answer counts as missing', async () => {
    expect(await openingSpecGrantMissing(ask([{ ok: true }]))).toBe(false);
    expect(await openingSpecGrantMissing(ask([{ ok: false }]))).toBe(true);
    expect(await openingSpecGrantMissing(ask([{ ok: null }]))).toBe(true);
    expect(await openingSpecGrantMissing(ask([]))).toBe(true);
    expect(await openingSpecGrantMissing(ask(new Error('relation does not exist')))).toBe(true);
  });
});

describe('detectionSummaryGrantMissing (P3)', () => {
  const ask = (rows: unknown[] | Error) => ({ query: async () => { if (rows instanceof Error) throw rows; return { rows, rowCount: rows.length }; } }) as never;
  it('is false only when the column privilege is held; a missing grant, a missing column (error), null or an empty answer counts as missing', async () => {
    expect(await detectionSummaryGrantMissing(ask([{ ok: true }]))).toBe(false);
    expect(await detectionSummaryGrantMissing(ask([{ ok: false }]))).toBe(true);
    expect(await detectionSummaryGrantMissing(ask([{ ok: null }]))).toBe(true);
    expect(await detectionSummaryGrantMissing(ask([]))).toBe(true);
    expect(await detectionSummaryGrantMissing(ask(new Error('column "detection_summary" does not exist')))).toBe(true);
  });
  it('asks about rooms.detection_summary with has_column_privilege for the current user', async () => {
    let sql = '';
    await detectionSummaryGrantMissing({ query: async (q: string) => { sql = q; return { rows: [{ ok: true }], rowCount: 1 }; } } as never);
    expect(sql).toContain("has_column_privilege(current_user, 'rooms', 'detection_summary', 'SELECT')");
  });
});

describe('thresholdConfigGrantMissing (P1d-2)', () => {
  const ask = (rows: unknown[] | Error) => ({ query: async () => { if (rows instanceof Error) throw rows; return { rows, rowCount: rows.length }; } }) as never;
  it('is false only when every named column can be read; a missing grant, a missing table (error), null or an empty answer counts as missing', async () => {
    expect(await thresholdConfigGrantMissing(ask([{ ok: true }]))).toBe(false);
    expect(await thresholdConfigGrantMissing(ask([{ ok: false }]))).toBe(true);
    expect(await thresholdConfigGrantMissing(ask([{ ok: null }]))).toBe(true);
    expect(await thresholdConfigGrantMissing(ask([]))).toBe(true);
    expect(await thresholdConfigGrantMissing(ask(new Error('relation "room_match_threshold_configs" does not exist')))).toBe(true);
  });
  it('asks about exactly the five columns the worker reads', async () => {
    let sql = '';
    await thresholdConfigGrantMissing({ query: async (q: string) => { sql = q; return { rows: [{ ok: true }], rowCount: 1 }; } } as never);
    for (const c of ['id', 'status', 'matcher_version', 'params', 'decided_at']) expect(sql).toContain(`'${c}'`);
    expect(sql).toContain("'room_match_threshold_configs'");
  });
});

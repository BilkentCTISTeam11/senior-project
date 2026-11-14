import { describe, expect, it } from 'vitest';
import { databaseRoleProblem, openingSpecGrantMissing } from './role-check.js';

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

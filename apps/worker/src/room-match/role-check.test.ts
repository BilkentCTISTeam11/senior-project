import { describe, expect, it } from 'vitest';
import { databaseRoleProblem } from './role-check.js';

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

import { describe, expect, it } from 'vitest';
import { type Part } from '../carcass/partFormat';
import { isShellPart, shellParts } from './shell';

const part = (role: Part['role'], extra: Partial<Part> = {}): Part => ({ role, ...extra }) as Part;

describe('shell part rule', () => {
  it('treats a part with neither zone nor group as shell', () => {
    expect(isShellPart(part('SIDE'))).toBe(true);
  });
  it('excludes zoned parts and grouped parts (drawer boxes)', () => {
    expect(isShellPart(part('SHELF', { zone: 'b1z1' }))).toBe(false);
    expect(isShellPart(part('SIDE', { group: 'drawer-1' }))).toBe(false);
    expect(isShellPart(part('BOTTOM', { zone: 'top', group: 'g' }))).toBe(false);
  });
  it('filters by role', () => {
    const parts = [part('SIDE'), part('SIDE', { group: 'g' }), part('BOTTOM'), part('BOTTOM', { zone: 'top' })];
    expect(shellParts(parts, 'SIDE')).toHaveLength(1);
    expect(shellParts(parts, 'BOTTOM')).toHaveLength(1);
  });
});

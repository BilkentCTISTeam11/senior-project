import { describe, expect, it } from 'vitest';
import { isCompactRow } from './matchSheetFocus';

describe('compact rows at the collapsed stop', () => {
  it('only the row in focus keeps its full body while the sheet is collapsed', () => {
    expect(isCompactRow(true, false)).toBe(true);
    expect(isCompactRow(true, true)).toBe(false);
  });
  it('every row is full at the taller stop', () => {
    expect(isCompactRow(false, false)).toBe(false);
  });
});

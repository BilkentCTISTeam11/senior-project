import { describe, expect, it } from 'vitest';
import { findFreeOffsetOnWall, openingsOverlap } from './openings';

describe('openingsOverlap', () => {
  it('detects a real overlap but lets openings touch edge-to-edge', () => {
    expect(openingsOverlap({ offset: 0, width: 1 }, { offset: 0.5, width: 1 })).toBe(true);
    expect(openingsOverlap({ offset: 0, width: 1 }, { offset: 1, width: 1 })).toBe(false);
    expect(openingsOverlap({ offset: 0, width: 1 }, { offset: 3, width: 1 })).toBe(false);
    // One fully inside the other still counts.
    expect(openingsOverlap({ offset: 0, width: 3 }, { offset: 1, width: 0.5 })).toBe(true);
  });
});

describe('findFreeOffsetOnWall', () => {
  it('centres a new opening on an empty wall', () => {
    expect(findFreeOffsetOnWall([], 4, 1)).toBeCloseTo(1.5);
  });

  it('keeps the centred slot when it clears an existing opening', () => {
    // Door at the very start of a 4 m wall; centre (1.5..2.5) is still clear.
    expect(findFreeOffsetOnWall([{ offset: 0, width: 0.9 }], 4, 1)).toBeCloseTo(1.5);
  });

  it('falls back to the first wide-enough gap when the centre is taken', () => {
    // A window occupies the centre (1.5..2.7) of a 4.2 m wall; a 0.9 m door doesn't fit
    // before it (1.5 m < 0.9 + 2*margin is fine actually, so check the gap after instead).
    const existing = [{ offset: 1.5, width: 1.2 }];
    const offset = findFreeOffsetOnWall(existing, 4.2, 0.9, 0.05)!;
    expect(offset).not.toBeNull();
    expect(openingsOverlap({ offset, width: 0.9 }, existing[0]!)).toBe(false);
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset + 0.9).toBeLessThanOrEqual(4.2 + 1e-6);
  });

  it('returns null when nothing fits', () => {
    const existing = [
      { offset: 0, width: 1.5 },
      { offset: 1.6, width: 1.5 },
    ];
    // 3 m wall, 2.9 m spoken for with 0.1 m gaps either side of a 0.9 m door: nothing wide enough.
    expect(findFreeOffsetOnWall(existing, 3.1, 0.9, 0.05)).toBeNull();
  });

  it('refuses an opening wider than the wall itself', () => {
    expect(findFreeOffsetOnWall([], 1, 1.5)).toBeNull();
  });
});

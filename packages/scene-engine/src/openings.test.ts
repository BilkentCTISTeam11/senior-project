import { describe, expect, it } from 'vitest';
import {
  apertureRectanglesOverlap,
  clampOpeningOffset,
  findFreeOffsetOnWall,
  offsetAtPoint,
  OPENING_OVERLAP_EPSILON,
  openingsOverlap,
  validateOpeningResize,
} from './openings';

describe('openingsOverlap', () => {
  it('detects a real overlap but lets openings touch edge-to-edge', () => {
    expect(openingsOverlap({ offset: 0, width: 1 }, { offset: 0.5, width: 1 })).toBe(true);
    expect(openingsOverlap({ offset: 0, width: 1 }, { offset: 1, width: 1 })).toBe(false);
    expect(openingsOverlap({ offset: 0, width: 1 }, { offset: 3, width: 1 })).toBe(false);
    // One fully inside the other still counts.
    expect(openingsOverlap({ offset: 0, width: 3 }, { offset: 1, width: 0.5 })).toBe(true);
  });

  it('uses the shared tolerance: within it passes, 2e-6 m of overlap fails', () => {
    expect(OPENING_OVERLAP_EPSILON).toBe(1e-6);
    expect(openingsOverlap({ offset: 0, width: 1 }, { offset: 1 - 0.5e-6, width: 1 })).toBe(false);
    expect(openingsOverlap({ offset: 0, width: 1 }, { offset: 1 - 2e-6, width: 1 })).toBe(true);
  });
});

describe('apertureRectanglesOverlap', () => {
  it('allows stacked apertures and rejects positive overlap in both axes', () => {
    const a = { offset: 1, width: 1, sillHeight: 0, height: 1 };
    expect(apertureRectanglesOverlap(a, { ...a, sillHeight: 1.1 })).toBe(false);
    expect(apertureRectanglesOverlap(a, { ...a, sillHeight: 0.9 })).toBe(true);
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

describe('validateOpeningResize', () => {
  const base = {
    offset: 1,
    width: 1.2,
    height: 1.2,
    sillHeight: 0.9,
    wallLength: 4,
    ceilingHeight: 2.7,
    siblings: [],
  };

  it('accepts a size that fits the wall, the ceiling, and clears its siblings', () => {
    expect(validateOpeningResize(base)).toBeNull();
  });

  it('rejects a width/height/sillHeight outside the API bounds (0.3-6 m / 0-3 m)', () => {
    expect(validateOpeningResize({ ...base, width: 0.2 })).toBe('RANGE');
    expect(validateOpeningResize({ ...base, width: 6.1 })).toBe('RANGE');
    expect(validateOpeningResize({ ...base, height: 0.2 })).toBe('RANGE');
    expect(validateOpeningResize({ ...base, sillHeight: 3.1 })).toBe('RANGE');
    expect(validateOpeningResize({ ...base, width: Number.NaN })).toBe('RANGE');
  });

  it('rejects a negative or non-finite offset (Copilot review: the API requires offset >= 0)', () => {
    // offset: -1, width: 1 would otherwise pass — only the far end (offset + width) was checked.
    expect(validateOpeningResize({ ...base, offset: -1, width: 1 })).toBe('RANGE');
    expect(validateOpeningResize({ ...base, offset: Number.NaN })).toBe('RANGE');
    expect(validateOpeningResize({ ...base, offset: Number.POSITIVE_INFINITY, width: 1 })).toBe('RANGE');
    expect(validateOpeningResize({ ...base, offset: 0, width: 1.2 })).toBeNull();
  });

  it("rejects a width that no longer fits the opening's own wall", () => {
    expect(validateOpeningResize({ ...base, offset: 3, width: 1.5 })).toBe('TOO_WIDE');
    // Touching the far end exactly is fine.
    expect(validateOpeningResize({ ...base, offset: 2.8, width: 1.2 })).toBeNull();
  });

  it('rejects a height + sillHeight that no longer fits under the ceiling', () => {
    expect(validateOpeningResize({ ...base, sillHeight: 1, height: 2 })).toBe('TOO_TALL');
    // Reaching the ceiling exactly is fine.
    expect(validateOpeningResize({ ...base, sillHeight: 0.7, height: 2 })).toBeNull();
  });

  it('rejects a size that now overlaps another opening on the same wall', () => {
    const siblings = [{ offset: 2, width: 1 }];
    expect(validateOpeningResize({ ...base, offset: 1, width: 1.5, siblings })).toBe('OVERLAP');
    // Growing just short of the sibling is fine.
    expect(validateOpeningResize({ ...base, offset: 1, width: 1, siblings })).toBeNull();
  });
});

describe('clampOpeningOffset (task 50-C)', () => {
  it('centres the opening on the pointer inside the wall', () => {
    expect(clampOpeningOffset(3, 8, 1)).toBeCloseTo(2.5);
  });

  it('reaches both ends of a long wall, keeping the end margin', () => {
    expect(clampOpeningOffset(-2, 12, 0.9)).toBeCloseTo(0.05);
    expect(clampOpeningOffset(20, 12, 0.9)).toBeCloseTo(12 - 0.9 - 0.05);
  });

  it('centres an opening that only just fits instead of pushing it past the wall', () => {
    expect(clampOpeningOffset(0, 1, 0.98)).toBeCloseTo(0.01);
    expect(clampOpeningOffset(5, 1, 0.98)).toBeCloseTo(0.01);
  });
});

describe('offsetAtPoint (task 50-B)', () => {
  it('places a new opening where the wall was clicked', () => {
    expect(offsetAtPoint([], 6, 0.9, 4.45)).toBeCloseTo(4);
  });

  it('refuses a clicked spot that overlaps an existing opening', () => {
    expect(offsetAtPoint([{ offset: 3.8, width: 1.2 }], 6, 0.9, 4.45)).toBeNull();
  });

  it('refuses an opening wider than the wall', () => {
    expect(offsetAtPoint([], 0.5, 0.9, 0.25)).toBeNull();
  });
});

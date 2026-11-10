import { describe, expect, it } from 'vitest';
import { fitsBound, fitsRoomAndMax, openingFits, roomBounds } from './candidate-fit';

const rect = (w: number, d: number, h = 2.6) => ({ floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]] as [number, number][], ceilingHeight: h });

describe('roomBounds', () => {
  it('returns the XZ bounding rectangle and ceiling height', () => {
    expect(roomBounds({ floorPolygon: [[1, 1], [5, 1], [5, 4], [3, 4], [3, 3], [1, 3]], ceilingHeight: 2.5 })).toEqual({ width: 4, depth: 3, height: 2.5 });
  });
  it('rejects degenerate or non-finite polygons', () => {
    expect(roomBounds({ floorPolygon: [[0, 0], [1, 0], [2, 0]], ceilingHeight: 2.5 })).toBeNull();
    expect(roomBounds({ floorPolygon: [[0, 0], [Number.NaN, 0], [2, 2]], ceilingHeight: 2.5 })).toBeNull();
    expect(roomBounds({ floorPolygon: [[0, 0], [1, 0]] as [number, number][], ceilingHeight: 2.5 })).toBeNull();
  });
});

describe('fitsBound', () => {
  const room = { width: 4, depth: 3, height: 2.6 };
  it('accepts a product that fits', () => expect(fitsBound({ width: 2, depth: 1, height: 1 }, room)).toBe(true));
  it('rejects a too tall product', () => expect(fitsBound({ width: 1, depth: 1, height: 2.7 }, room)).toBe(false));
  it('rejects a footprint larger than the area', () => expect(fitsBound({ width: 3.9, depth: 3.9, height: 1 }, room)).toBe(false));
  it('rejects by diagonal even when area fits', () => expect(fitsBound({ width: 5.1, depth: 0.1, height: 1 }, room)).toBe(false));
  it('rejects by shorter side even when area and diagonal fit', () => {
    // 3.2 x 3.2 = 10.24 <= 4*3.5 area, diagonal 4.53 <= 5.32, but the 3.2 shorter side exceeds the room's 3.
    expect(fitsBound({ width: 3.2, depth: 3.2, height: 1 }, { width: 4, depth: 3, height: 2.6 })).toBe(false);
  });
  it('does not reject a product that only fits rotated (yaw conservative)', () => {
    expect(fitsBound({ width: 3.5, depth: 0.5, height: 1 }, { width: 1, depth: 4, height: 2.6 })).toBe(true);
  });
  it('allows epsilon on equality', () => {
    expect(fitsBound({ width: 4 + 2e-7, depth: 3, height: 2.6 }, room)).toBe(true);
    expect(fitsBound({ width: 4 + 1e-3, depth: 3, height: 2.6 }, room)).toBe(false);
  });
  it('rejects invalid sizes', () => {
    expect(fitsBound({ width: 0, depth: 1, height: 1 }, room)).toBe(false);
    expect(fitsBound({ width: Number.NaN, depth: 1, height: 1 }, room)).toBe(false);
    expect(fitsBound({ width: 1, depth: 1, height: -1 }, room)).toBe(false);
    expect(fitsBound({ width: 1, depth: 1, height: 1 }, { width: 0, depth: 1, height: 1 })).toBe(false);
  });
});

describe('fitsRoomAndMax', () => {
  it('applies maxDims in addition to the room', () => {
    const item = { width: 2, depth: 1, height: 1 };
    expect(fitsRoomAndMax(item, rect(4, 3))).toBe(true);
    expect(fitsRoomAndMax(item, rect(4, 3), { width: 1, depth: 1, height: 2 })).toBe(false);
    expect(fitsRoomAndMax(item, rect(4, 3), { width: 3, depth: 1.2, height: 1 })).toBe(true);
  });
  it('is conservative for non-rectangular rooms (uses the bounding rectangle)', () => {
    const l = { floorPolygon: [[0, 0], [6, 0], [6, 2], [2, 2], [2, 5], [0, 5]] as [number, number][], ceilingHeight: 2.5 };
    expect(fitsRoomAndMax({ width: 5, depth: 4, height: 1 }, l)).toBe(true);
  });
  it('rejects a degenerate room', () => {
    expect(fitsRoomAndMax({ width: 1, depth: 1, height: 1 }, { floorPolygon: [[0, 0], [1, 0], [2, 0]], ceilingHeight: 2.5 })).toBe(false);
  });
});

describe('openingFits', () => {
  const opening = { width: 0.9, height: 2.1 };
  it('accepts within the 5 cm tolerance and rejects beyond', () => {
    expect(openingFits({ width: 0.95, height: 2.15 }, opening)).toBe(true);
    expect(openingFits({ width: 0.96, height: 2.1 }, opening)).toBe(false);
    expect(openingFits({ width: 0.9, height: 2.04 }, opening)).toBe(false);
  });
  it('rejects non-positive or non-finite sizes', () => {
    expect(openingFits({ width: 0, height: 2.1 }, { width: 0, height: 2.1 })).toBe(false);
    expect(openingFits({ width: Number.NaN, height: 2.1 }, opening)).toBe(false);
  });
});

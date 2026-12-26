import { describe, expect, it } from 'vitest';
import { fitsBound, fitsRoomAndMax, openingFits, roomBounds, roomFit } from './candidate-fit';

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

describe('roomFit (GENEL-29)', () => {
  const size = (width: number, depth: number, height = 0.8) => ({ width, depth, height });
  /** Reference: the smallest bounding rectangle over 9001 turns, not the closed form under test. */
  const scan = (p: number, q: number, a: number, b: number) => {
    for (let i = 0; i <= 9000; i++) {
      const t = (i / 9000) * (Math.PI / 2);
      if (p * Math.cos(t) + q * Math.sin(t) <= a + 1e-9 && p * Math.sin(t) + q * Math.cos(t) <= b + 1e-9) return true;
    }
    return false;
  };
  it('says no to a 4.80 x 1.00 m sofa in a 4 x 4 m room, which passes the screen', () => {
    expect(fitsRoomAndMax(size(4.8, 1), rect(4, 4))).toBe(true);
    expect(roomFit(size(4.8, 1), rect(4, 4))).toBe('NO');
  });
  it('tells a straight place from one that needs an angle', () => {
    expect(roomFit(size(2.1, 0.9), rect(4, 4))).toBe('STRAIGHT');
    expect(roomFit(size(0.9, 4), rect(4, 3))).toBe('STRAIGHT');
    expect(roomFit(size(4, 3), rect(4, 3))).toBe('STRAIGHT');
    expect(roomFit(size(4.4, 0.4), rect(4, 4))).toBe('ANGLED');
  });
  it('agrees with a scan over the turns in rectangular rooms', () => {
    for (const [a, b] of [[4, 4], [5, 3], [6, 2.4]] as const) for (let p = 0.5; p <= 7; p += 0.37) for (let q = 0.2; q <= p; q += 0.31) {
      expect(roomFit(size(p, q), rect(a, b)) !== 'NO', `${p} x ${q} in ${a} x ${b}`).toBe(scan(p, q, a, b));
    }
  });
  it('knows a turned rectangle and a rectangle with a point in the middle of a wall', () => {
    const turn = (x: number, z: number): [number, number] => [x * Math.cos(0.5) - z * Math.sin(0.5), x * Math.sin(0.5) + z * Math.cos(0.5)];
    const turned = { floorPolygon: [turn(0, 0), turn(4, 0), turn(4, 4), turn(0, 4)], ceilingHeight: 2.6 };
    expect(roomFit(size(4.8, 1), turned)).toBe('NO');
    expect(roomFit(size(3.9, 1), turned)).toBe('STRAIGHT');
    const split = { floorPolygon: [[0, 0], [2, 0], [4, 0], [4, 4], [0, 4]] as [number, number][], ceilingHeight: 2.6 };
    expect(roomFit(size(4.8, 1), split)).toBe('NO');
  });
  it('claims no more than it knows in an L-shaped room', () => {
    const l = { floorPolygon: [[0, 0], [6, 0], [6, 2], [2, 2], [2, 5], [0, 5]] as [number, number][], ceilingHeight: 2.5 };
    expect(roomFit(size(5.5, 1), l)).toBe('STRAIGHT');
    expect(roomFit(size(1, 4.9), l)).toBe('STRAIGHT');
    expect(roomFit(size(5, 4), l)).toBe('UNKNOWN');
    expect(roomFit(size(9, 1), l)).toBe('NO');
  });
  it('finds a place as long as the wall in a turned L-shaped room', () => {
    const turn = ([x, z]: number[]): [number, number] => [x! * Math.cos(0.3217) - z! * Math.sin(0.3217), x! * Math.sin(0.3217) + z! * Math.cos(0.3217)];
    const l = { floorPolygon: [[0, 0], [6, 0], [6, 2], [2, 2], [2, 5], [0, 5]].map(turn), ceilingHeight: 2.5 };
    expect(roomFit(size(6, 2), l)).toBe('STRAIGHT');
    expect(roomFit(size(6, 2.1), l)).toBe('UNKNOWN');
  });
  it.each([40, 400])('stays quick for an outline with %i corners', (n) => {
    const round = { floorPolygon: Array.from({ length: n }, (_, i): [number, number] => [3 * Math.cos((2 * Math.PI * i) / n), 3 * Math.sin((2 * Math.PI * i) / n)]), ceilingHeight: 2.5 };
    const start = performance.now();
    expect(roomFit(size(4.3, 4.3), round)).toBe('UNKNOWN');
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it('does not lay a product over a notch whose mouth lies on its edge', () => {
    const u = { floorPolygon: [[0, 0], [5, 0], [5, 3], [3, 3], [3, 1], [2, 1], [2, 3], [0, 3]] as [number, number][], ceilingHeight: 2.5 };
    expect(roomFit(size(5, 3), u)).toBe('UNKNOWN');
    expect(roomFit(size(5, 1), u)).toBe('STRAIGHT');
  });
  it('refuses what is too tall, invalid sizes and a degenerate room', () => {
    expect(roomFit(size(1, 1, 2.7), rect(4, 4))).toBe('NO');
    expect(roomFit(size(0, 1), rect(4, 4))).toBe('NO');
    expect(roomFit(size(1, 1), { floorPolygon: [[0, 0], [1, 0], [2, 0]], ceilingHeight: 2.5 })).toBe('NO');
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

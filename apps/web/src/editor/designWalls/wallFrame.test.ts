import { describe, expect, it } from 'vitest';
import { dragRect, MIN_SIDE, rectBetween, snapTargets, snapValue, wallZonePieces, type Rect } from './wallFrame';

const area = (r: Rect) => (r.u1 - r.u0) * (r.y1 - r.y0);
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.u1, b.u1) - Math.max(a.u0, b.u0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

describe('wallZonePieces: the zone rectangle minus the scanned openings', () => {
  const zone: Rect = { u0: 0.5, u1: 3.5, y0: 0.4, y1: 2.4 };
  const door: Rect = { u0: 1, u1: 1.9, y0: 0, y1: 2.1 };
  const window: Rect = { u0: 2.5, u1: 3.2, y0: 0.9, y1: 1.9 };

  it('without openings the piece is the rectangle itself', () => {
    expect(wallZonePieces(zone, [])).toEqual([zone]);
  });

  it('the pieces are disjoint, lie inside the zone, miss every opening and their area is rect - openings', () => {
    const pieces = wallZonePieces(zone, [door, window]);
    for (const p of pieces) {
      expect(p.u0).toBeGreaterThanOrEqual(zone.u0 - 1e-9);
      expect(p.u1).toBeLessThanOrEqual(zone.u1 + 1e-9);
      expect(p.y0).toBeGreaterThanOrEqual(zone.y0 - 1e-9);
      expect(p.y1).toBeLessThanOrEqual(zone.y1 + 1e-9);
      expect(overlap(p, door)).toBeLessThan(1e-9);
      expect(overlap(p, window)).toBeLessThan(1e-9);
    }
    for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) expect(overlap(pieces[i]!, pieces[j]!)).toBeLessThan(1e-9);
    const sum = pieces.reduce((a, p) => a + area(p), 0);
    expect(sum).toBeCloseTo(area(zone) - overlap(zone, door) - overlap(zone, window), 9);
  });

  it('an opening covering the whole zone leaves nothing; an opening outside leaves the rectangle', () => {
    expect(wallZonePieces(zone, [{ u0: 0, u1: 4, y0: 0, y1: 3 }])).toEqual([]);
    expect(wallZonePieces(zone, [{ u0: 3.6, u1: 4, y0: 0, y1: 3 }])).toEqual([zone]);
  });
});

describe('snapping in the strip', () => {
  const room = { ceilingHeight: 2.6, openings: [{ id: 'o', wallIndex: 0, type: 'DOOR', offset: 1, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }] } as never;
  it('targets: wall ends, opening edges, floor, ceiling and the head', () => {
    const t = snapTargets(room, 0, 4);
    expect(t.along).toEqual(expect.arrayContaining([0, 4, 1, 1.9]));
    expect(t.up).toEqual(expect.arrayContaining([0, 2.6, 2.1]));
    expect(snapTargets(room, 1, 4).along).toEqual([0, 4]);
  });
  it('snaps to a target within the radius, else the 5 cm grid, and off = plain 1 cm', () => {
    expect(snapValue(1.04, [1, 1.9], 0.12, true, 4)).toBe(1);
    expect(snapValue(1.43, [1, 1.9], 0.12, true, 4)).toBe(1.45);
    expect(snapValue(1.434, [1, 1.9], 0.12, false, 4)).toBe(1.43);
    expect(snapValue(-1, [], 0.1, true, 4)).toBe(0);
    expect(snapValue(9, [], 0.1, true, 4)).toBe(4);
  });
});

describe('dragRect: sides and body', () => {
  const limits = { length: 4, height: 2.6, min: MIN_SIDE };
  const r: Rect = { u0: 1, u1: 2, y0: 0.5, y1: 1.5 };
  it('a side moves alone and stops short of its opposite by the minimum', () => {
    expect(dragRect(r, 'from', 0.4, 0, limits)).toEqual({ ...r, u0: 0.4 });
    expect(dragRect(r, 'from', 5, 0, limits).u0).toBeCloseTo(2 - MIN_SIDE, 9);
    expect(dragRect(r, 'to', 3, 0, limits)).toEqual({ ...r, u1: 3 });
    expect(dragRect(r, 'to', 9, 0, limits).u1).toBe(4);
    expect(dragRect(r, 'top', 0, 2.2, limits)).toEqual({ ...r, y1: 2.2 });
    expect(dragRect(r, 'top', 0, 9, limits).y1).toBe(2.6);
    expect(dragRect(r, 'bottom', 0, -1, limits).y0).toBe(0);
    expect(dragRect(r, 'bottom', 0, 9, limits).y0).toBeCloseTo(1.5 - MIN_SIDE, 9);
  });
  it('the body moves both edges by the pointer offset, size kept, inside the wall', () => {
    expect(dragRect(r, 'body', 1.5, 1.0, limits, { u: 1.2, y: 0.9 })).toEqual({ u0: 1.3, u1: 2.3, y0: 0.6, y1: 1.6 });
    const edge = dragRect(r, 'body', 9, 9, limits, { u: 1.5, y: 1 });
    expect(edge.u1).toBe(4);
    expect(edge.y1).toBe(2.6);
    expect(edge.u1 - edge.u0).toBeCloseTo(1, 9);
  });
  it('a drawn rectangle takes any corner order and refuses a sliver', () => {
    expect(rectBetween({ u: 2, y: 1.5 }, { u: 1, y: 0.5 }, limits)).toEqual({ u0: 1, u1: 2, y0: 0.5, y1: 1.5 });
    expect(rectBetween({ u: 1, y: 1 }, { u: 1.02, y: 2 }, limits)).toBeNull();
  });
});

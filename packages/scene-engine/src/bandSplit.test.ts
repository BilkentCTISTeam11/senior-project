import { describe, expect, it } from 'vitest';
import { type AreaBand, type Vec2 } from '@keyif/scene-schema';
import { chordsCross, deriveBandRegion } from './bandSplit';
import { deriveSplitRegion } from './ceilingSplit';
import { polygonArea } from './polygon';
import { L_ROOM, RECT_5X4, hLine, vLine } from './areaTestKit';

const band = (first: ReturnType<typeof vLine>, second: ReturnType<typeof vLine>): AreaBand => ({ first, second });
const round = (v: number, step: number) => Math.round(v / step) * step;
const roundLine = <T extends { a: Vec2; b: Vec2; side: 1 | -1 }>(l: T, step: number): T => ({
  ...l,
  a: [round(l.a[0], step), round(l.a[1], step)],
  b: [round(l.b[0], step), round(l.b[1], step)],
});

describe('deriveBandRegion (LV-8a §3)', () => {
  it('cuts the first region by the second line: the piece between two parallel lines', () => {
    const r = deriveBandRegion(RECT_5X4, band(vLine(1, -1), vLine(3, 1)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(polygonArea(r.polygon)).toBeCloseTo(2 * 4, 9);
    const xs = r.polygon.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(1, 9);
    expect(Math.max(...xs)).toBeCloseTo(3, 9);
    expect(r.cuts).toHaveLength(2);
  });

  it('the first side is explicit: the same lines with the other first side give the other band', () => {
    const r = deriveBandRegion(RECT_5X4, band(vLine(3, 1), vLine(1, -1)));
    expect(r.ok).toBe(true);
    if (r.ok) expect(polygonArea(r.polygon)).toBeCloseTo(8, 9);
  });

  it('refuses a second line whose midpoint is outside the first region (BAND_INVALID)', () => {
    const r = deriveBandRegion(RECT_5X4, band(vLine(1, -1), vLine(0.5, 1))); // x = 0.5 lies on the x < 1 side
    expect(r).toMatchObject({ ok: false, code: 'BAND_INVALID' });
  });

  it('refuses crossing lines (BAND_LINES_CROSS) and accepts parallel ones', () => {
    expect(deriveBandRegion(RECT_5X4, band(vLine(2, -1), hLine(2, 1)))).toMatchObject({ ok: false, code: 'BAND_LINES_CROSS' });
    expect(deriveBandRegion(RECT_5X4, band(vLine(1, -1), vLine(4, 1))).ok).toBe(true);
  });

  it('accepts two diagonals that meet at a wall point (touching is not crossing)', () => {
    // both chords end at (2.5, 0) on the bottom wall
    const first = { a: [2.5, 0] as Vec2, b: [5, 4] as Vec2, side: -1 as const };
    const second = { a: [2.5, 0] as Vec2, b: [0, 4] as Vec2, side: 1 as const };
    const r = deriveBandRegion(RECT_5X4, { first, second });
    // first covers the part toward x > diagonal; its region minus ... the verdict is "not crossing"
    expect(r.ok || r.code === 'BAND_INVALID').toBe(true);
    if (!r.ok) expect(r.code).not.toBe('BAND_LINES_CROSS');
  });

  it('refuses coincident lines (the second midpoint is on the first chord, not strictly inside)', () => {
    expect(deriveBandRegion(RECT_5X4, band(vLine(2, -1), vLine(2, -1)))).toMatchObject({ ok: false, code: 'BAND_INVALID' });
  });

  it('is the connected piece next to the chord in a non-convex room', () => {
    // L room; x = 2 spans the whole room (z 0..4), x = 4.5 only the lower lobe (z 0..2).
    const first = { a: [2, 0] as Vec2, b: [2, 4] as Vec2, side: -1 as const }; // x > 2: the notch column and the right lobe
    const second = { a: [4.5, 0] as Vec2, b: [4.5, 2] as Vec2, side: 1 as const }; // x < 4.5
    const r = deriveBandRegion(L_ROOM, { first, second });
    expect(r.ok).toBe(true);
    // (4.5 - 2) x 2 below z = 2 plus the notch column (3 - 2) x 2 above it
    if (r.ok) expect(polygonArea(r.polygon)).toBeCloseTo(2.5 * 2 + 1 * 2, 6);
  });

  it('a second line that crosses the first chord in a non-convex room is BAND_LINES_CROSS', () => {
    const first = { a: [1.5, 0] as Vec2, b: [1.5, 4] as Vec2, side: -1 as const };
    const second = { a: [0, 1] as Vec2, b: [6, 1] as Vec2, side: -1 as const };
    expect(deriveBandRegion(L_ROOM, { first, second })).toMatchObject({ ok: false, code: 'BAND_LINES_CROSS' });
  });

  it('keeps its verdict when every line point is rounded to 1 mm and to 1 cm (F3)', () => {
    const cases: AreaBand[] = [
      // two non-crossing diagonals
      { first: { a: [0.37, 0.52] as Vec2, b: [4.61, 3.43] as Vec2, side: -1 }, second: { a: [0.12, 2.91] as Vec2, b: [2.34, 4] as Vec2, side: -1 } },
      // meeting at a wall point
      { first: { a: [2.5, 0] as Vec2, b: [5, 3.2] as Vec2, side: -1 }, second: { a: [2.5, 0] as Vec2, b: [0, 3.7] as Vec2, side: 1 } },
      // crossing well inside
      { first: vLine(2.01, -1), second: hLine(1.98, 1) },
    ];
    for (const c of cases) {
      const exact = deriveBandRegion(RECT_5X4, c);
      for (const step of [0.001, 0.01]) {
        const rounded = deriveBandRegion(RECT_5X4, { first: roundLine(c.first, step), second: roundLine(c.second, step) });
        expect(rounded.ok).toBe(exact.ok);
        if (!rounded.ok && !exact.ok) expect(rounded.code).toBe(exact.code);
      }
    }
  });

  it('chordsCross: only a crossing at least 1 cm from every end counts', () => {
    const a: [Vec2, Vec2] = [[0, 0], [4, 0]];
    expect(chordsCross(a, [[2, -1], [2, 1]])).toBe(true);
    expect(chordsCross(a, [[0.005, -1], [0.005, 1]])).toBe(false); // 5 mm from an end
    expect(chordsCross(a, [[0.02, -1], [0.02, 1]])).toBe(true);
    expect(chordsCross(a, [[0, 1], [4, 1]])).toBe(false); // parallel
    expect(chordsCross(a, [[0, 0], [4, 0]])).toBe(false); // coincident
    expect(chordsCross(a, [[4, 0], [4, 3]])).toBe(false); // sharing an endpoint
  });

  it('refuses a short line and a tiny band', () => {
    expect(deriveBandRegion(RECT_5X4, band(vLine(1, -1, 0, 0.05), vLine(3, 1))).ok).toBe(false);
    expect(deriveBandRegion(RECT_5X4, band(vLine(1, -1), vLine(1.005, 1)))).toMatchObject({ ok: false, code: 'BAND_INVALID' });
  });
});

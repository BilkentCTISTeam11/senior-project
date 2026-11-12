import { describe, expect, it } from 'vitest';
import type { StairParams, Vec2 } from '@keyif/scene-schema';
import type { HomePlanInput } from './homePlan';
import { defaultStairParams, fitStair, stairFits } from './stairDefaults';
import { fitStairBest } from './stairFitBest';
import { createStairEditorState, stairEditorReducer } from './stairEditor';
import { createStairSolidChecker } from './stairSolidCheck';
import { stairLayout } from './stairs';

/**
 * "Alana sığdır" regression: a small stair hall (a 2.66 x 1.64 m room with a 0.33 x 0.19 m tab) under a 3.2 m rise. Geometry only,
 * rounded; the stairs the owner tried are bigger than the room, so nothing fits, but the fit must still seat the stair as far
 * inside as it can (it used to leave it sticking out by almost a metre) and must fit what does fit.
 */
const HALL: Vec2[] = [[0, 0], [2.99, 0], [2.99, 0.19], [2.66, 0.19], [2.66, 1.64], [0, 1.64]];
const LOWER = 0;
const UPPER = 3.2;
const uWinders: StairParams = {
  version: 2, type: 'U', turn: 'LEFT', origin: [0, 0], direction: 0, width: 1, riserCount: 15, treadDepth: 0.15, flightSplit: 2, landingDepth: 1.1, flightGap: 0.5,
  landing: { kind: 'WINDERS', winderCount: 4 }, well: { mode: 'COLUMN', column: { size: 0.4, shape: 'ROUND' } },
};
const bounds = (p: StairParams) => {
  const fp = stairLayout(p, LOWER, UPPER).footprint;
  const xs = fp.map((v) => v[0]);
  const zs = fp.map((v) => v[1]);
  return { w: Math.max(...xs) - Math.min(...xs), d: Math.max(...zs) - Math.min(...zs) };
};

describe('fitStairBest', () => {
  it('the owner stair is about 2.5 x 1.85 m: wider than the room is deep, so fitStair leaves it far outside', () => {
    const b = bounds({ ...uWinders, origin: [0, 0], direction: 0 });
    expect(Math.min(b.w, b.d)).toBeGreaterThan(1.64);
    const f = fitStair(uWinders, HALL, LOWER, UPPER);
    expect(f.fits).toBe(false);
  });
  it('reports impossible dimensions without claiming success', () => {
    expect(fitStairBest(uWinders, HALL, LOWER, UPPER).fits).toBe(false);
  });
  it('a spiral fits the hall, as the primary pose does', () => {
    const p = defaultStairParams('SPIRAL', UPPER - LOWER);
    const best = fitStairBest(p, HALL, LOWER, UPPER);
    expect(best.fits).toBe(true);
    expect(stairFits({ ...p, origin: best.origin, direction: best.direction }, HALL, LOWER, UPPER)).toBe(true);
  });
  it('turns a stair that is wider than long when that is what fits (primary pose fails, a quarter turn fits)', () => {
    const room: Vec2[] = [[0, 0], [2.7, 0], [2.7, 2], [0, 2]];
    const b = bounds({ ...uWinders, origin: [0, 0], direction: 0 }); // about 1.85 along the walking line, 2.5 across
    expect(b.d).toBeGreaterThan(2);
    expect(b.w).toBeLessThan(2);
    expect(fitStair(uWinders, room, LOWER, UPPER).fits).toBe(false);
    const best = fitStairBest(uWinders, room, LOWER, UPPER);
    expect(best.fits).toBe(true);
    expect(stairFits({ ...uWinders, origin: best.origin, direction: best.direction }, room, LOWER, UPPER)).toBe(true);
  });
  it('seats a fitting stair against a wall', () => {
    const room: Vec2[] = [[0, 0], [8, 0], [8, 4], [0, 4]];
    const p = defaultStairParams('STRAIGHT', 2.8);
    const best = fitStairBest(p, room, 0, 2.8);
    expect(best.fits).toBe(true);
    const fp = stairLayout({ ...p, origin: best.origin, direction: best.direction }, 0, 2.8).footprint;
    expect(fp.some(([x, z]) => Math.abs(x) < 1e-6 || Math.abs(z) < 1e-6 || Math.abs(x - 8) < 1e-6 || Math.abs(z - 4) < 1e-6)).toBe(true);
  });
  it('avoid: a fitting pose that hits another stair is skipped for a free one that also fits', () => {
    const room: Vec2[] = [[0, 0], [8, 0], [8, 4], [0, 4]];
    const p = defaultStairParams('STRAIGHT', 2.8);
    const f = fitStair(p, room, 0, 2.8);
    const best = fitStairBest(p, room, 0, 2.8, (c) => Math.hypot(c.origin[0] - f.origin[0], c.origin[1] - f.origin[1]) < 0.5);
    expect(best.fits).toBe(true);
    expect(Math.hypot(best.origin[0] - f.origin[0], best.origin[1] - f.origin[1])).toBeGreaterThanOrEqual(0.5);
  });
  it('an invalid rise or a degenerate room falls back to the fitted pose', () => {
    const p = defaultStairParams('STRAIGHT', 2.8);
    expect(fitStairBest(p, HALL, 0, 0.05).fits).toBe(false);
    expect(fitStairBest(p, [], 0, 2.8).fits).toBe(false);
  });
  it('the editor fit action and a new stair use it', () => {
    const lv = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 3.2 }];
    const room = (id: string, poly: Vec2[]) => ({ id: `r-${id}`, name: id, floorPolygon: poly, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false });
    const sp = (id: string, levelId: string, kind: string, poly: Vec2[]) => ({ id, levelId, kind, roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(id, poly) });
    const ctx = { levels: lv, spaces: [sp('a', 'L0', 'STAIR_HALL', HALL), sp('b', 'L1', 'ROOM', [[0, 0], [6, 0], [6, 5], [0, 5]])], connections: [] } as unknown as HomePlanInput;
    let st = createStairEditorState(ctx, { lowerSpaceId: 'a', upperSpaceId: 'b' });
    st = stairEditorReducer(st, { type: 'setType', value: 'U' }, ctx);
    const before = st.draft;
    st = stairEditorReducer(st, { type: 'fit' }, ctx);
    expect(st.fitFailed).toBe(true);
    expect(st.draft).toEqual(before);
  });
});

describe('fitStairBest with the solid check on a hall with a tab (E22d review: a physical flush seat must be found)', () => {
  // Rounded synthetic copies of the owner's 2.99 x 1.64 m hall with its 0.33 x 0.19 m tab, grown until an L stair physically fits.
  const hallOf = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, 0.19], [w - 0.33, 0.19], [w - 0.33, d], [0, d]];
  const lvls = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: UPPER }];
  const rails = [undefined, { outer: { kind: 'BALUSTER' }, inner: { kind: 'BALUSTER' } }, { wallHandrail: 'BOTH', newel: { at: 'START_TURNS', finial: 'BALL' } }];
  for (const [w, d] of [[3.4, 2.2], [3.8, 2.4]] as [number, number][]) for (const winders of [3, 4]) for (const width of [0.9, 1.0]) for (const [k, railings] of rails.entries()) {
    it(`${w} x ${d} hall, L, ${winders} winders, width ${width}, rails #${k}: finds a conflict-free seat whenever the footprint fits`, () => {
      const hall = hallOf(w, d);
      const p = { ...defaultStairParams('L', UPPER), version: 2, landing: { kind: 'WINDERS', winderCount: winders }, width, riserCount: 15, treadDepth: 0.22, origin: [1, 1], direction: 0, ...(railings ? { railings } : {}) } as unknown as StairParams;
      const space = (id: string, levelId: string, polygon: Vec2[], kind: string) => ({ id, levelId, kind, roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: { id: `r-${id}`, name: id, floorPolygon: polygon, openings: [], structureOpenings: [], structures: [], invalid: false, ceilingHeight: 2.6 } });
      const input = { levels: lvls, spaces: [space('a', 'L0', hall, 'STAIR_HALL'), space('b', 'L1', [[0, 0], [8, 0], [8, 4], [0, 4]], 'ROOM')], connections: [] } as unknown as HomePlanInput;
      const check = createStairSolidChecker(input);
      const conflicts = (c: StairParams) => check({ id: 'c', spaceAId: 'a', spaceBId: 'b', params: c })?.status === 'CONFIRMED_MODEL_INTERSECTION';
      const plain = fitStairBest(p, hall, LOWER, UPPER);
      const safe = fitStairBest(p, hall, LOWER, UPPER, conflicts);
      expect(plain.fits).toBe(true);
      expect(safe.fits).toBe(true);
      expect(conflicts({ ...p, origin: safe.origin, direction: safe.direction })).toBe(false);
      // the plain seat is already clear, so the solid check never has to move a flush stair away from the wall
      expect(conflicts({ ...p, origin: plain.origin, direction: plain.direction })).toBe(false);
    });
  }
});

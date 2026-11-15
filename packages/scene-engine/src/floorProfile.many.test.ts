import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { extrudeRoom } from './extrude';
import { floorProfileAlong, raisedRiserSegments, raisedWallCapSegments, stepEdges, wallFloorProfile } from './floorProfile';
import {  } from './areaSteps';
import { RECT_5X4, rectArea, room, vLine, addStepMany } from './areaTestKit';

/** Rounds every number to 1e-9 so the golden values do not depend on float noise. */
const tidy = (v: unknown): unknown =>
  typeof v === 'number' ? Math.round(v * 1e9) / 1e9 : Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)])) : v;

const fromSteps = (...steps: { a: Vec2; b: Vec2; side: 1 | -1; rise: number }[]) => {
  let r = room();
  for (const s of steps) {
    const res = addStepMany(r, 'raised', s);
    if (!res.ok) throw new Error(res.message);
    r = { ...r, raisedAreas: res.areas as typeof r.raisedAreas };
  }
  return r;
};

/** LV-8a / CV2-25: GOLDEN spans of the wall profiles with raised areas. Skirting reads these per raised area (one shared span helper), so they are pinned. */
describe('floorProfile golden spans (LV-8a, shared with skirting)', () => {
  const rectRoom = room(RECT_5X4, { raisedAreas: [rectArea('r', 3, 0, 2, 2, 0.2)] });
  const splitRoom = fromSteps({ a: [0, 3], b: [3, 0], side: -1, rise: 0.3 });
  const twoRoom = fromSteps({ ...vLine(1, -1), rise: 0.15 }, { ...vLine(3, -1), rise: 0.15 });
  const GOLDEN: Record<string, Record<number, unknown>> = {"rect": {"0": {"length": 5, "spans": [{"kind": "FLAT", "s0": 0, "s1": 3, "y": 0}, {"kind": "STEP", "s": 3, "y0": 0, "y1": 0.2, "sourceId": "r"}, {"kind": "FLAT", "s0": 3, "s1": 5, "y": 0.2, "sourceId": "r"}]}, "1": {"length": 4, "spans": [{"kind": "FLAT", "s0": 0, "s1": 2, "y": 0.2, "sourceId": "r"}, {"kind": "STEP", "s": 2, "y0": 0.2, "y1": 0, "sourceId": "r"}, {"kind": "FLAT", "s0": 2, "s1": 4, "y": 0}]}, "2": {"length": 5, "spans": [{"kind": "FLAT", "s0": 0, "s1": 5, "y": 0}]}, "3": {"length": 4, "spans": [{"kind": "FLAT", "s0": 0, "s1": 4, "y": 0}]}}, "split": {"0": {"length": 5, "spans": [{"kind": "FLAT", "s0": 0, "s1": 3, "y": 0.3, "sourceId": "step-1"}, {"kind": "STEP", "s": 3, "y0": 0.3, "y1": 0, "sourceId": "step-1"}, {"kind": "FLAT", "s0": 3, "s1": 5, "y": 0}]}, "1": {"length": 4, "spans": [{"kind": "FLAT", "s0": 0, "s1": 4, "y": 0}]}, "2": {"length": 5, "spans": [{"kind": "FLAT", "s0": 0, "s1": 5, "y": 0}]}, "3": {"length": 4, "spans": [{"kind": "FLAT", "s0": 0, "s1": 1, "y": 0}, {"kind": "STEP", "s": 1, "y0": 0, "y1": 0.3, "sourceId": "step-1"}, {"kind": "FLAT", "s0": 1, "s1": 4, "y": 0.3, "sourceId": "step-1"}]}}, "two": {"0": {"length": 5, "spans": [{"kind": "FLAT", "s0": 0, "s1": 1, "y": 0}, {"kind": "STEP", "s": 1, "y0": 0, "y1": 0.15, "sourceId": "step-1"}, {"kind": "FLAT", "s0": 1, "s1": 3, "y": 0.15, "sourceId": "step-1"}, {"kind": "STEP", "s": 3, "y0": 0.15, "y1": 0.3, "sourceId": "step-2"}, {"kind": "FLAT", "s0": 3, "s1": 5, "y": 0.3, "sourceId": "step-2"}]}, "1": {"length": 4, "spans": [{"kind": "FLAT", "s0": 0, "s1": 4, "y": 0.3, "sourceId": "step-2"}]}, "2": {"length": 5, "spans": [{"kind": "FLAT", "s0": 0, "s1": 2, "y": 0.3, "sourceId": "step-2"}, {"kind": "STEP", "s": 2, "y0": 0.3, "y1": 0.15, "sourceId": "step-2"}, {"kind": "FLAT", "s0": 2, "s1": 4, "y": 0.15, "sourceId": "step-1"}, {"kind": "STEP", "s": 4, "y0": 0.15, "y1": 0, "sourceId": "step-1"}, {"kind": "FLAT", "s0": 4, "s1": 5, "y": 0}]}, "3": {"length": 4, "spans": [{"kind": "FLAT", "s0": 0, "s1": 4, "y": 0}]}}};
  const cases = { rect: rectRoom, split: splitRoom, two: twoRoom } as const;
  for (const [name, r] of Object.entries(cases)) {
    for (let wall = 0; wall < 4; wall++) {
      it(`${name}: wall ${wall}`, () => {
        expect(tidy(wallFloorProfile(r, wall))).toEqual(GOLDEN[name]![wall]);
      });
    }
  }
  it('floorProfileAlong a free line across two areas reads the highest level per piece', () => {
    const p = floorProfileAlong(twoRoom, [0, 2], [5, 2], [0, 1]);
    expect(p.spans.filter((s) => s.kind === 'FLAT').map((s) => (s as { y: number }).y)).toEqual([0, 0.15, 0.3]);
  });
});

describe('floorProfile with several areas (LV-8a)', () => {
  const twoRoom = fromSteps({ ...vLine(1, -1), rise: 0.15 }, { ...vLine(3, -1), rise: 0.15 });

  it('stepEdges equals the emitted risers (LV-FP invariant), with yLow from the neighbour', () => {
    const geo = extrudeRoom(twoRoom);
    const segments = raisedRiserSegments(twoRoom.floorPolygon, twoRoom.raisedAreas);
    expect(segments).toHaveLength(geo.raisedRisers.length);
    const edges = stepEdges(twoRoom);
    expect(edges).toHaveLength(geo.raisedRisers.length);
    edges.forEach((e, i) => {
      const m = geo.raisedRisers[i]!;
      const ys = Array.from(m.positions).filter((_, k) => k % 3 === 1);
      expect(Math.min(...ys)).toBeCloseTo(e.yLow, 6);
      expect(Math.max(...ys)).toBeCloseTo(e.yHigh, 6);
    });
    expect(edges.map((e) => [e.yLow, e.yHigh])).toContainEqual([0.15, 0.3]);
  });

  it('a 0 or 1 area room keeps the old segments: no yLow key, yLow 0 in stepEdges', () => {
    const one = room(RECT_5X4, { raisedAreas: [rectArea('r', 1, 1, 1, 1, 0.2)] });
    for (const s of raisedRiserSegments(one.floorPolygon, one.raisedAreas)) expect('yLow' in s).toBe(false);
    for (const e of stepEdges(one)) expect(e.yLow).toBe(0);
  });

  it('wall caps keep their meaning: the covered pieces of each outline, from the floor to its own level', () => {
    const caps = raisedWallCapSegments(twoRoom.floorPolygon, twoRoom.raisedAreas);
    expect(caps.length).toBeGreaterThan(0);
    for (const c of caps) expect(c.elevation).toBeGreaterThan(0);
  });

  it('a hole edge gets a riser facing into the hole from the base to the area level', () => {
    const ringRoom = room(RECT_5X4, {
      raisedAreas: [
        { id: 'ring', x: 0.5, z: 0.5, width: 4, depth: 3, elevation: 0.2, polygon: [[0.5, 0.5], [4.5, 0.5], [4.5, 3.5], [0.5, 3.5]], holes: [[[1.5, 1.5], [3.5, 1.5], [3.5, 2.5], [1.5, 2.5]]] },
      ],
    });
    const risers = raisedRiserSegments(ringRoom.floorPolygon, ringRoom.raisedAreas);
    expect(risers).toHaveLength(8); // 4 outer + 4 hole edges
    expect(risers.every((r) => r.yLow === 0 && r.elevation === 0.2)).toBe(true);
    expect(extrudeRoom(ringRoom).raisedRisers).toHaveLength(8);
  });
});

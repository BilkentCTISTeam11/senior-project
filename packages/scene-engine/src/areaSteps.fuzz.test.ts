import { describe, expect, it } from 'vitest';
import { type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import {  type StepRoom } from './areaSteps';
import { deriveSplitRegion } from './ceilingSplit';
import { deriveBandRegion } from './bandSplit';
import { extrudeRoom } from './extrude';
import { floorElevationAt, validateRaisedAreas } from './raisedAreas';
import { polygonArea, pointInPolygon } from './polygon';
import { L_ROOM, RECT_5X4, room, addStepMany } from './areaTestKit';

/** Small seeded generator (mulberry32) so a failure reproduces. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const bbox = (poly: Vec2[]) => ({
  x0: Math.min(...poly.map((p) => p[0])),
  x1: Math.max(...poly.map((p) => p[0])),
  z0: Math.min(...poly.map((p) => p[1])),
  z1: Math.max(...poly.map((p) => p[1])),
});

/** The height of the top mesh triangle containing (x, z), or 0 when no raised top covers it. */
function topHeightAt(room: StepRoom, x: number, z: number): number {
  const geo = extrudeRoom(room);
  let best = 0;
  for (const m of geo.raisedTops) {
    for (let i = 0; i < m.indices.length; i += 3) {
      const t = [0, 1, 2].map((k) => [m.positions[m.indices[i + k]! * 3]!, m.positions[m.indices[i + k]! * 3 + 2]!] as Vec2);
      if (pointInPolygon([x, z], t)) best = Math.max(best, m.positions[m.indices[i]! * 3 + 1]!);
    }
  }
  return best;
}

describe('fuzz: random lines (LV-8a)', () => {
  for (const [name, poly] of [['rect', RECT_5X4], ['L', L_ROOM]] as const) {
    it(`${name}: split region + rest = room; band region inside the room; addStep results validate and tops equal floorElevationAt`, () => {
      const rand = rng(20260514);
      const b = bbox(poly);
      const roomArea = polygonArea(poly);
      let accepted = 0;
      for (let trial = 0; trial < 40; trial++) {
        const pt = (): Vec2 => [b.x0 + rand() * (b.x1 - b.x0), b.z0 + rand() * (b.z1 - b.z0)];
        const a = pt();
        const c = pt();
        const side = rand() < 0.5 ? 1 : -1;
        const line = { a, b: c, side: side as 1 | -1 };
        const split = deriveSplitRegion(poly, line);
        if (split.ok) expect(polygonArea(split.polygon) + split.restArea).toBeCloseTo(roomArea, 6);
        const second = { a: pt(), b: pt(), side: (rand() < 0.5 ? 1 : -1) as 1 | -1 };
        const band = deriveBandRegion(poly, { first: line, second });
        if (band.ok) {
          expect(polygonArea(band.polygon)).toBeLessThanOrEqual(roomArea + 1e-9);
          if (split.ok) expect(polygonArea(band.polygon)).toBeLessThanOrEqual(polygonArea(split.polygon) + 1e-9);
        }
      }
      // sequences of steps: whatever is accepted must validate, tile without cracks and read consistently
      for (let seq = 0; seq < 12; seq++) {
        let r: StepRoom = room(poly as Vec2[]);
        for (let k = 0; k < 3; k++) {
          const pt = (): Vec2 => [b.x0 + rand() * (b.x1 - b.x0), b.z0 + rand() * (b.z1 - b.z0)];
          const res = addStepMany(r, 'raised', { a: pt(), b: pt(), side: rand() < 0.5 ? 1 : -1, rise: 0.05 + Math.round(rand() * 6) * 0.05 });
          if (!res.ok) continue;
          r = { ...r, raisedAreas: res.areas as RaisedArea[] };
          accepted++;
          expect(validateRaisedAreas(r, { raisedMax: 32 })).toEqual([]);
        }
        const sum = r.raisedAreas.reduce((s, a) => s + (a.polygon ? polygonArea(a.polygon) : a.width * a.depth), 0);
        expect(sum).toBeLessThanOrEqual(roomArea + 1e-6);
        for (let s = 0; s < 25; s++) {
          const p: Vec2 = [b.x0 + rand() * (b.x1 - b.x0), b.z0 + rand() * (b.z1 - b.z0)];
          if (!pointInPolygon(p, poly as Vec2[])) continue;
          expect(topHeightAt(r, p[0], p[1])).toBeCloseTo(floorElevationAt(r, p[0], p[1]), 5);
        }
      }
      expect(accepted).toBeGreaterThan(0);
    });
  }
});

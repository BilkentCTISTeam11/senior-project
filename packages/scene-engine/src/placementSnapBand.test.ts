import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import type { HomePlanSpace } from './homePlan';
import { placementToHome, type PlacementPose } from './placementDraft';
import { PLACEMENT_ROOM_BAND, placementSnap, type PlacementSnapBand, type PlacementSnapInput } from './placementSnap';
import { SHARED_D_FLAG_MAX, SHARED_D_HINT_MAX, SHARED_D_MAX } from './sharedWalls';

/** R3-2: the optional `band` and `pivot` of `placementSnap`. The room behaviour itself stays pinned by placementSnap.test.ts. */

const deg = (d: number) => (d * Math.PI) / 180;
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
function space(id: string, polygon: Vec2[] = rect(4, 3), pose: PlacementPose = { x: 0, z: 0, rotationY: 0 }): HomePlanSpace {
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, ...pose, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: polygon, openings: [], structureOpenings: [], structures: [], invalid: false },
  };
}
const pose = (x: number, z: number, rotationY = 0): PlacementPose => ({ x, z, rotationY });
const R = 0.1;
function snap(start: PlacementPose, raw: PlacementPose, options: Parameters<typeof placementSnap>[1], extra: Partial<PlacementSnapInput> = {}) {
  return placementSnap({ space: space('b'), start, pose: raw, others: [space('a')], connections: [], ...extra }, options);
}

const UNIT_BAND: PlacementSnapBand = { flagMax: 0.15, max: 0.4, hintMax: 0.5, gapTarget: 0.2 };

describe('PLACEMENT_ROOM_BAND', () => {
  it('is today\'s hard-wired room band', () => {
    expect(PLACEMENT_ROOM_BAND).toEqual({ flagMax: SHARED_D_FLAG_MAX, max: SHARED_D_MAX, hintMax: SHARED_D_HINT_MAX, gapTarget: SHARED_D_FLAG_MAX });
  });

  it('gives exactly the result of no band, over a sweep of poses', () => {
    for (let gap = -0.6; gap <= 0.7; gap += 0.0173) {
      for (const [start, rot] of [[4.2, 0], [4.5, 2], [4.0, -3.5], [4.1, 4]] as const) {
        const raw = pose(4 + gap, 0.2, deg(rot));
        const without = snap(pose(start, 0), raw, { radius: R });
        const withBand = snap(pose(start, 0), raw, { radius: R, band: PLACEMENT_ROOM_BAND });
        expect(withBand).toEqual(without);
      }
    }
  });
});

describe('a custom band (the unit party band 0.15 - 0.40, default 0.20)', () => {
  it('brings a pair closer than flagMax (inside the radius) to gapTarget, not to flagMax', () => {
    const r = snap(pose(4.5, 0), pose(4.12, 0), { radius: R, band: UNIT_BAND });
    expect(r.pose.x - 4).toBeCloseTo(0.2, 9);
    expect(r.snaps[0]!.kind).toBe('gap');
    expect(r.snaps[0]!.distance).toBeCloseTo(0.2, 9);
    expect(r.state.distance).toBe('gap');
  });

  it('the room band still goes to 0.10 for the same pair', () => {
    const r = snap(pose(4.5, 0), pose(4.06, 0), { radius: R });
    expect(r.pose.x - 4).toBeCloseTo(0.1, 9);
  });

  it('holds a start gap anywhere inside the custom band, and a gap above max + radius is no pair', () => {
    const held = snap(pose(4.35, 0), pose(4.3, 0), { radius: R, band: UNIT_BAND });
    expect(held.snaps[0]!.kind).toBe('hold');
    expect(held.pose.x - 4).toBeCloseTo(0.35, 9);
    const far = snap(pose(4.6, 0), pose(4.55, 0), { radius: R, band: UNIT_BAND });
    expect(far.state.pairKey).toBeNull();
    expect(far.snapped).toBe(false);
  });

  it('a wider hint depth keeps a crossing pair a candidate (parallel turn), a narrower one drops it', () => {
    const raw = pose(3.6, 0, deg(2)); // the faces cross by 0.4 m
    const wide = snap(pose(3.6, 0, deg(2)), raw, { radius: R, band: { ...UNIT_BAND, hintMax: 0.6 } });
    expect(wide.pose.rotationY).toBeCloseTo(0, 9);
    const narrow = snap(pose(3.6, 0, deg(2)), raw, { radius: R, band: { ...UNIT_BAND, hintMax: 0.3 } });
    expect(narrow.pose.rotationY).toBeCloseTo(deg(2), 12);
  });

  it('falls back to the room band when a field is not finite', () => {
    const bad = snap(pose(4.5, 0), pose(4.06, 0), { radius: R, band: { ...UNIT_BAND, gapTarget: Number.NaN } });
    const plain = snap(pose(4.5, 0), pose(4.06, 0), { radius: R });
    expect(bad).toEqual(plain);
  });
});

describe('the pivot of the parallel turn', () => {
  it('turns about the given room-local pivot instead of the polygon centroid', () => {
    const raw = pose(4.3, 0.4, deg(2));
    const about = (p: Vec2) => {
      const r = snap(raw, raw, { radius: R }, { pivot: p });
      return { r, at: placementToHome(r.pose, p), was: placementToHome(raw, p) };
    };
    const far = about([30, 30]);
    // the distance part is a translation along x only, so the pivot keeps its z (a turn about the centroid would move it)
    expect(far.r.pose.rotationY).toBeCloseTo(0, 9);
    expect(far.at[1]).toBeCloseTo(far.was[1], 9);
    const centroid = snap(raw, raw, { radius: R });
    expect(centroid.pose.z).not.toBeCloseTo(far.r.pose.z, 3);
  });
});

import { describe, expect, it } from 'vitest';
import type { CeilingArea, Vec2 } from '@keyif/scene-schema';
import { extrudeRoom, WALL_THICKNESS, type MeshData } from './extrude';
import { homeStairs } from './homeStairs';
import { applyStairwellCut, cutCeilingForStairwell, ringsOverlapOutlines, stairwellRingsFor } from './roomStairwell';
import { roomStairView } from './roomStairView';
import { homeOf, meshAreaXZ, meshBox, rect, space, stairConn, STRAIGHT } from './roomStairTestKit';

const poly = rect(4, 3);
const room = { floorPolygon: poly, ceilingHeight: 2.6 };
const hole: Vec2[][] = [[[1, 1], [2, 1], [2, 2], [1, 2]]];

describe('applyStairwellCut', () => {
  it('replaces floor, underside and raised parts and adds the hole sides', () => {
    const geo = extrudeRoom(room);
    const cut = applyStairwellCut(geo, room, hole);
    expect(cut).not.toBe(geo);
    expect(meshAreaXZ(cut.floor)).toBeCloseTo(12 - 1, 6);
    expect(meshAreaXZ(cut.floorBottom)).toBeCloseTo(12 - 1, 6);
    // 4 sides of 1 m, from y 0 to -WALL_THICKNESS.
    const box = meshBox(cut.floorHoleSides!);
    expect(box.y0).toBeCloseTo(-WALL_THICKNESS, 6);
    expect(box.y1).toBeCloseTo(0, 6);
    expect(cut.ceiling).toBe(geo.ceiling); // untouched parts keep their identity
    expect(cut.walls).toBe(geo.walls);
    // The input stays uncut and unmodified.
    expect(meshAreaXZ(geo.floor)).toBeCloseTo(12, 6);
    expect((geo as { floorHoleSides?: MeshData }).floorHoleSides).toBeUndefined();
  });

  it('cuts a raised platform under the hole with the live raised areas, and trims its risers', () => {
    // The platform (x 0.5 to 1.5) is crossed by the hole (x 1 to 2): its top loses 0.5 m2 and the riser on x = 1.5 is split around the hole.
    const live = { ...room, raisedAreas: [{ id: 'ra', x: 0.5, z: 0.5, width: 1, depth: 2, elevation: 0.15 }] };
    const geo = extrudeRoom(live);
    const cut = applyStairwellCut(geo, live, hole);
    expect(cut.raisedTops).toHaveLength(1);
    expect(meshAreaXZ(geo.raisedTops[0]!)).toBeCloseTo(2, 6);
    expect(meshAreaXZ(cut.raisedTops[0]!)).toBeCloseTo(1.5, 6);
    expect(cut.raisedRisers.length).toBeGreaterThan(0);
    expect(cut.raisedRisers).not.toEqual(geo.raisedRisers);
  });

  it('a raised area the hole misses keeps its mesh', () => {
    const live = { ...room, raisedAreas: [{ id: 'ra', x: 3, z: 0, width: 1, depth: 1, elevation: 0.15 }] };
    const geo = extrudeRoom(live);
    const cut = applyStairwellCut(geo, live, hole);
    expect(cut.raisedTops[0]).toBe(geo.raisedTops[0]);
  });

  it('returns the input object when there are no rings, when the openings miss the room, and on failure', () => {
    const geo = extrudeRoom(room);
    expect(applyStairwellCut(geo, room, [])).toBe(geo);
    expect(applyStairwellCut(geo, room, [[[10, 10], [11, 10], [11, 11], [10, 11]]])).toBe(geo);
    const broken = { floorPolygon: poly, get raisedAreas(): never[] { throw new Error('boom'); } };
    expect(applyStairwellCut(geo, broken, hole)).toBe(geo);
    const nan: Vec2[][] = [[[NaN, 0], [1, NaN], [1, 1]]];
    expect(applyStairwellCut(geo, room, nan)).toBe(geo);
  });

  it('falls back to the input when a raised wall cap is not finite, like a non-finite raised part', () => {
    const live = { ...room, raisedAreas: [{ id: 'ra', x: 0, z: 0.5, width: 1.5, depth: 2, elevation: 0.15 }] };
    const geo = extrudeRoom(live);
    expect(geo.raisedWallCaps.length).toBeGreaterThan(0);
    expect(applyStairwellCut(geo, live, hole)).not.toBe(geo);
    const bad = { ...geo.raisedWallCaps[0]!, positions: geo.raisedWallCaps[0]!.positions.map((v, i) => (i === 0 ? NaN : v)) };
    const broken = { ...geo, raisedWallCaps: [bad, ...geo.raisedWallCaps.slice(1)] };
    expect(applyStairwellCut(broken, live, hole)).toBe(broken);
  });

  it('a hole covering the whole floor leaves an empty floor and still returns a cut', () => {
    const geo = extrudeRoom(room);
    const cut = applyStairwellCut(geo, room, [[[-1, -1], [5, -1], [5, 4], [-1, 4]]]);
    expect(cut.floor.positions.length).toBe(0);
    expect(cut).not.toBe(geo);
  });
});

describe('stairwellRingsFor', () => {
  const input = homeOf(
    [space('a', 'L0'), space('b', 'L1', { room: { floorPolygon: rect(3, 3) } }), space('c', 'L1', { x: 3, room: { floorPolygon: rect(3, 3) } })],
    [stairConn(STRAIGHT)],
  );
  const stairs = homeStairs(input);
  it('gives the room-frame rings of the stairs whose upper level is the room level', () => {
    const b = input.spaces[1]!;
    const rings = stairwellRingsFor(b, 2.8, stairs);
    expect(rings).toHaveLength(1);
    expect(stairwellRingsFor(input.spaces[0]!, 0, stairs)).toEqual([]); // the lower level has none
  });
  it('re-derives the opening at the room own floor height when it differs from the stair upper floor', () => {
    const raised = space('b2', 'L1', { elevation: 0.3, room: { floorPolygon: rect(3, 3) } });
    const same = stairwellRingsFor(input.spaces[1]!, 2.8, stairs);
    const other = stairwellRingsFor(raised, 3.1, stairs);
    expect(other).toHaveLength(1);
    expect(other[0]).not.toEqual(same[0]);
  });
  it('skips stairs without layout and rooms far from the opening', () => {
    const none = homeStairs(homeOf([...input.spaces], [stairConn({ nope: 1 })]));
    expect(stairwellRingsFor(input.spaces[1]!, 2.8, none)).toEqual([]);
    const far = space('far', 'L1', { x: 30 });
    expect(stairwellRingsFor(far, 2.8, stairs)).toEqual([]);
  });
});

describe('cutCeilingForStairwell', () => {
  const rings = hole;
  it('cuts the flat ceiling and the slab top and lifts the hole sides to the slab', () => {
    const cut = cutCeilingForStairwell({ ...room, ceilingAreas: [] }, rings)!;
    expect(cut).not.toBeNull();
    expect(meshAreaXZ(cut.ceiling)).toBeCloseTo(12 - 1, 6);
    expect(meshAreaXZ(cut.slabTop)).toBeCloseTo(12 - 1, 6);
    expect(meshBox(cut.ceiling).y0).toBeCloseTo(2.6, 6);
    expect(meshBox(cut.ceiling).y1).toBeCloseTo(2.6, 6);
    expect(meshBox(cut.slabTop).y0).toBeCloseTo(2.7, 6);
    const sides = meshBox(cut.holeSides);
    expect(sides.y0).toBeCloseTo(2.6, 6);
    expect(sides.y1).toBeCloseTo(2.7, 6);
    // Same orientation as the uncut ceiling: the plane faces down, the slab top faces up.
    const geo = extrudeRoom(room);
    expect(cut.ceiling.normals[1]).toBe(geo.ceiling.normals[1]);
    expect(cut.slabTop.normals[1]).toBe(1);
  });

  it('null without rings or when the openings miss the room', () => {
    expect(cutCeilingForStairwell({ ...room, ceilingAreas: [] }, [])).toBeNull();
    expect(cutCeilingForStairwell({ ...room, ceilingAreas: [] }, [[[10, 10], [11, 10], [11, 11], [10, 11]]])).toBeNull();
  });

  it('a dropped area elsewhere in the room does not stop the cut; one under the ring does (all or nothing)', () => {
    const area = (x: number, z: number): CeilingArea => ({ id: 'd', x, z, width: 0.8, depth: 0.8, elevation: 0.3 });
    expect(cutCeilingForStairwell({ ...room, ceilingAreas: [area(3, 2)] }, rings)).not.toBeNull();
    expect(cutCeilingForStairwell({ ...room, ceilingAreas: [area(1.5, 1.5)] }, rings)).toBeNull();
    // Touching only along an edge is not an overlap.
    expect(cutCeilingForStairwell({ ...room, ceilingAreas: [area(2, 1)] }, rings)).not.toBeNull();
  });

  it('a ceiling frame whose border meets the ring leaves the ceiling uncut; one whose open centre holds it does not', () => {
    expect(cutCeilingForStairwell({ ...room, ceilingAreas: [], ceilingFrame: { width: 1.2, elevation: 0.2 } }, rings)).toBeNull();
    expect(cutCeilingForStairwell({ ...room, ceilingAreas: [], ceilingFrame: { width: 0.4, elevation: 0.2 } }, rings)).not.toBeNull();
  });

  it('a sloped transition (chamfer or full) overlapping the ring leaves the ceiling uncut', () => {
    const chamfer: CeilingArea = { id: 'c', x: 0, z: 0.5, width: 1.4, depth: 2, elevation: 0.3, transition: { kind: 'CHAMFER', run: 0.5 } };
    // The flat part of the area is x 0..0.9 and the slope runs 0.9..1.4 into the hole at x 1..2.
    expect(cutCeilingForStairwell({ ...room, ceilingAreas: [chamfer] }, rings)).toBeNull();
    const farChamfer: CeilingArea = { ...chamfer, x: 3, width: 1 };
    expect(cutCeilingForStairwell({ ...room, ceilingAreas: [farChamfer] }, rings)).not.toBeNull();
  });

  it('does not mutate the room and survives a bad ring', () => {
    const r = { ...room, ceilingAreas: [] as CeilingArea[] };
    const before = JSON.stringify(r);
    cutCeilingForStairwell(r, rings);
    expect(JSON.stringify(r)).toBe(before);
    expect(cutCeilingForStairwell(r, [[[NaN, 0], [1, NaN], [1, 1]]])).toBeNull();
  });

  it('works end to end with the lower room of a stair view', () => {
    const input = homeOf([space('a', 'L0'), space('b', 'L1', { room: { floorPolygon: rect(4.6, 3) } })], [stairConn(STRAIGHT)]);
    const v = roomStairView(input, 'a');
    const cut = cutCeilingForStairwell({ floorPolygon: poly, ceilingHeight: 2.6, ceilingAreas: [] }, v.ceilingRings)!;
    expect(cut).not.toBeNull();
    expect(meshAreaXZ(cut.ceiling)).toBeLessThan(12);
  });
});

describe('ringsOverlapOutlines', () => {
  it('detects real overlap, ignores edge contact and degenerate outlines', () => {
    expect(ringsOverlapOutlines(hole, [[[1.5, 1.5], [3, 1.5], [3, 3], [1.5, 3]]])).toBe(true);
    expect(ringsOverlapOutlines(hole, [[[2, 1], [3, 1], [3, 2], [2, 2]]])).toBe(false);
    expect(ringsOverlapOutlines(hole, [[[0, 0], [1, 1]]])).toBe(false);
    expect(ringsOverlapOutlines(hole, [])).toBe(false);
  });
});

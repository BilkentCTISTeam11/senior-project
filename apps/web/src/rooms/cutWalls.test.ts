import { describe, expect, it } from 'vitest';
import { ensureCounterClockwise, wallsOf } from '@keyif/scene-engine';
import type { DollhouseRoomGeometry, SharedWallBody } from '@keyif/scene-engine';
import { bodyCapFor } from './wallCap';
import { bodyBandCutY, bodyCutY, bodyStance, buildBodyBand, buildWallCaps, contextCapY, EMPTY_CONTEXT_CAPS, buildContextCaps } from './cutWalls';
import type { HomeDetail } from './homes.api';

it('contextCapY: the cap sits at the band top only while that top passes through the wall', () => {
  expect(contextCapY(3.65, 0, 5)).toBe(3.65); // a 5 m hall wall cut at 3.65
  expect(contextCapY(3.65, 0, 2.6)).toBeNull(); // a wall that ends under the band top: it has its own top
  expect(contextCapY(3.65, 3.65, 5)).toBeNull(); // the wall starts at the band top
  expect(contextCapY(3.65, 4, 5)).toBeNull(); // a wall above the band
  expect(contextCapY(undefined, 0, 5)).toBeNull(); // a full band (no band top)
});

it('buildContextCaps: nothing without a chosen level or a band top', () => {
  expect(buildContextCaps({ spaces: [] } as unknown as HomeDetail, [], [], null, 3)).toBe(EMPTY_CONTEXT_CAPS);
  expect(buildContextCaps({ spaces: [] } as unknown as HomeDetail, [], [], 'L1', null)).toBe(EMPTY_CONTEXT_CAPS);
});

describe('P3-6o: tall (uncut) rooms', () => {
  const poly: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const geo = (spaceId: string) => ({ spaceId, levelId: 'L1', height: 2.6, transform: { x: 0, y: 0, z: 0, rotationY: 0 }, walls: wallsOf(ensureCounterClockwise(poly)) }) as unknown as DollhouseRoomGeometry;
  const home = { spaces: ['a', 'b'].map((id) => ({ id, room: { openings: [], structures: [], structureOpenings: [] } })) } as unknown as HomeDetail;

  it('buildWallCaps: an excluded room gets no cap, the others do', () => {
    const rooms = [geo('a'), geo('b')];
    expect([...buildWallCaps(home, rooms).keys()].sort()).toEqual(['a', 'b']);
    expect([...buildWallCaps(home, rooms, [], new Set(['a'])).keys()]).toEqual(['b']);
  });

  it('bodyCutY: unchanged for rooms that are not tall', () => {
    expect(bodyCutY(0.8, 1.2)).toBe(1.2);
    expect(bodyCutY(1.2, 0.8, false, false)).toBe(1.2);
    expect(bodyCutY(undefined, 0.8)).toBe(0.8);
    expect(bodyCutY(undefined, undefined)).toBeUndefined();
  });

  it('bodyCutY: a body between a tall room and a low one is uncut', () => {
    expect(bodyCutY(undefined, 0.8, true, false)).toBeUndefined();
    expect(bodyCutY(0.8, undefined, false, true)).toBeUndefined();
    expect(bodyCutY(0.8, 0.8, true, false)).toBeUndefined();
  });

  it('bodyCutY: one tall room and one not on this stage is uncut', () => {
    expect(bodyCutY(undefined, undefined, true, false)).toBeUndefined();
    expect(bodyCutY(undefined, undefined, false, true)).toBeUndefined();
  });

  it('P3-6p bodyBandCutY: one tall side -> the other room\'s cut; both tall, lifted or one tall with an unknown cut -> none; no tall side -> bodyCutY (unchanged)', () => {
    expect(bodyBandCutY(2.0, 0.9, true, false)).toBe(0.9);
    expect(bodyBandCutY(0.9, 2.0, false, true)).toBe(0.9);
    expect(bodyBandCutY(0.9, 0.9, true, true)).toBeUndefined();
    expect(bodyBandCutY(0.9, 0.9, true, false, true)).toBeUndefined();
    expect(bodyBandCutY(undefined, 0.9, false, true)).toBeUndefined();
    expect(bodyBandCutY(0.9, 1.2)).toBe(1.2);
    expect(bodyBandCutY(undefined, 0.8)).toBe(0.8);
    expect(bodyCutY(0.8, 1.2)).toBe(1.2); // bodyCutY itself did not change
  });
});

describe('P3-6p bodyStance and the band cap', () => {
  const body = { a: { spaceId: 'A' }, b: { spaceId: 'B' }, yMax: 2.6 };
  const cuts = new Map([['A', { y: 0.9 }], ['B', { y: 0.9 }]]);
  it('neither tall: low at the cut (as before); no cut known or a cut above the top: whole', () => {
    expect(bodyStance(body, cuts, new Set(), null, false)).toEqual({ mode: 'low', cutY: 0.9 });
    expect(bodyStance(body, new Map(), new Set(), null, false)).toEqual({ mode: 'whole' });
    expect(bodyStance({ ...body, yMax: 0.9 }, cuts, new Set(), null, false)).toEqual({ mode: 'whole' });
  });
  it('the open room wins as the inside; the neighbour keeps its cut as the band', () => {
    expect(bodyStance(body, cuts, new Set(['A']), 'A', false)).toEqual({ mode: 'split', cutY: 0.9, inside: 'a' });
    expect(bodyStance(body, cuts, new Set(['B']), 'B', false)).toEqual({ mode: 'split', cutY: 0.9, inside: 'b' });
  });
  it('a stair room (tall, not selected) is the inside of its inner body; a neighbour that is not cut leaves nothing to split', () => {
    expect(bodyStance(body, cuts, new Set(['B']), null, false)).toEqual({ mode: 'split', cutY: 0.9, inside: 'b' });
    expect(bodyStance({ ...body, yMax: 0.9 }, cuts, new Set(['B']), null, false)).toEqual({ mode: 'low' });
    expect(bodyStance(body, new Map([['B', { y: 0.9 }]]), new Set(['B']), null, false)).toEqual({ mode: 'whole', inside: 'b' });
  });
  it('both tall: whole, the selection still gives the inside, two stair rooms none; lifted: whole', () => {
    expect(bodyStance(body, cuts, new Set(['A', 'B']), null, false)).toEqual({ mode: 'whole' });
    expect(bodyStance(body, cuts, new Set(['A', 'B']), 'A', false)).toEqual({ mode: 'whole', inside: 'a' });
    expect(bodyStance(body, cuts, new Set(['A']), 'A', true)).toEqual({ mode: 'whole', inside: 'a' });
  });

  // Unverified point 2 of the spec: the band's cap, built for the real cut of a body SHORTER than the room, matches the section there.
  const shortBody = (): SharedWallBody => ({
    id: 'S', levelId: 'l1', a: { spaceId: 'A', wallIndex: 1 }, b: { spaceId: 'B', wallIndex: 3 },
    polygon: [[4, 0], [4, 3], [4.2, 3], [4.2, 0]], yMin: 0.5, yMax: 2.1, thickness: 0.2, u0: 0, u1: 3, bInterval: [0, 3],
    // A door from the body's foot to 2.0 m and a window whose sill (1.2 m) lies above the 0.9 m cut (home frame heights).
    openings: [{ u0: 0.4, u1: 1.3, y0: 0.5, y1: 2.0 }, { u0: 1.8, u1: 2.6, y0: 1.2, y1: 1.8 }],
    confidence: 'normal', placementFlag: false, loadBearingNote: false, thickHint: false,
  } as unknown as SharedWallBody);
  const area = (positions: ArrayLike<number>, indices: ArrayLike<number>) => {
    let a = 0;
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const p = (k: number) => [positions[indices[i + k]! * 3]!, positions[indices[i + k]! * 3 + 2]!] as const;
      const [p0, p1, p2] = [p(0), p(1), p(2)];
      a += Math.abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1])) / 2;
    }
    return a;
  };
  it('bodyCapFor at the real cut of a body shorter than the room: the door (spans the cut) is a gap, the window above the cut is not', () => {
    const b = shortBody();
    const mesh = bodyCapFor(b, 0.9)!;
    expect(mesh).not.toBeNull();
    // 3 m x 0.2 m wall section minus the door's 0.9 m x 0.2 m: 0.6 - 0.18 (the gap reaches a little past both faces, so a hair more).
    expect(area(mesh.positions, mesh.indices)).toBeCloseTo(0.6 - 0.9 * 0.2, 1);
    // No cap where the cut is not inside the body's span.
    expect(bodyCapFor(b, 0.5)).toBeNull();
    expect(bodyCapFor(b, 2.1)).toBeNull();
    // At 1.5 m both openings span the cut: two gaps.
    const high = bodyCapFor(b, 1.5)!;
    expect(area(high.positions, high.indices)).toBeCloseTo(0.6 - (0.9 + 0.8) * 0.2, 1);
  });
  it('buildBodyBand: the band keeps y <= cut, the upper part y >= cut, the cap is for that cut and pushed back in depth', () => {
    const v = buildBodyBand(shortBody(), 0.9);
    const keep = (m: { clippingPlanes: { distanceToPoint: (p: { x: number; y: number; z: number }) => number }[] | null }, y: number) => m.clippingPlanes![0]!.distanceToPoint({ x: 0, y, z: 0 }) >= 0;
    expect(keep(v.band as never, 0.8)).toBe(true);
    expect(keep(v.band as never, 1.0)).toBe(false);
    expect(keep(v.upper as never, 1.0)).toBe(true);
    expect(keep(v.upper as never, 0.8)).toBe(false);
    expect(v.cap).not.toBeNull();
    expect(v.cap!.mat.polygonOffset).toBe(true);
    expect(v.cap!.mat.userData.noClip).toBe(true);
  });
});

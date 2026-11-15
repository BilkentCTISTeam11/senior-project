import { describe, expect, it } from 'vitest';
import { SceneDocumentSchema, emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { designOf, effectiveRoom, maxWindowFills, windowFillSlots, type ResolvedDesign, type WindowFillLight } from '@keyif/scene-engine';
import { ceilingCutRings, skylightMeshes, skylightRings, wellFaceCount } from './skylightGeometry';
import { mergeFillLights, skylightFillLights } from './skylightFill';
import { cameraNearRoom, skyCardVisible, skyGradient } from './skylightSky';

const room = (): RoomDocument => ({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(8, 8), ceilingHeight: 3, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
const sky = (id: string, over: object = {}) => ({ id, kind: 'CEILING_OPENING', x: 4, z: 4, width: 1, depth: 1, wellDepth: 0.2, host: 'ROOF', ...over });
const designOfList = (list: unknown[]): ResolvedDesign => designOf(effectiveRoom(room(), SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list })));
const ys = (positions: Float32Array) => Array.from({ length: positions.length / 3 }, (_, i) => Math.round(positions[i * 3 + 1]! * 1e6) / 1e6);
const xzExtent = (positions: Float32Array, y: number) => {
  const xs: number[] = [];
  for (let i = 0; i < positions.length; i += 3) if (Math.abs(positions[i + 1]! - y) < 1e-6) xs.push(positions[i]!);
  return [Math.min(...xs), Math.max(...xs)].map((n) => Math.round(n * 1e6) / 1e6);
};
const exterior = { direction: [0, 1, 0] as [number, number, number], sunIntensity: 1.2, color: '#ffffff', elevation: 90 };

describe('skylight geometry (spec 4.2.4)', () => {
  it('a room without an opening builds nothing and the cut rings are the stair rings untouched', () => {
    expect(skylightMeshes(room(), [])).toEqual({ wells: null, glass: null });
    const stair = [[[0, 0], [1, 0], [1, 1]]] as [number, number][][];
    expect(ceilingCutRings(stair, [], 0)).toEqual({ rings: stair, stairLeftUncut: false });
    expect(ceilingCutRings([], [], 3)).toEqual({ rings: [], stairLeftUncut: false });
  });

  it('a vertical well: 4 faces (16 vertices, 24 indices) from the slab top (3.1) to the glass (3.3), one flat glass quad at 3.3', () => {
    const { ceilingOpenings } = designOfList([sky('s')]);
    expect(wellFaceCount(ceilingOpenings[0]!)).toBe(4);
    const { wells, glass } = skylightMeshes(room(), ceilingOpenings);
    expect(wells!.positions.length / 3).toBe(16);
    expect(wells!.indices.length).toBe(24);
    expect([...new Set(ys(wells!.positions))].sort()).toEqual([3.1, 3.3]);
    expect(xzExtent(wells!.positions, 3.1)).toEqual([3.5, 4.5]);
    expect(xzExtent(wells!.positions, 3.3)).toEqual([3.5, 4.5]);
    expect(glass!.positions.length / 3).toBe(4);
    expect([...new Set(ys(glass!.positions))]).toEqual([3.3]);
    expect(Array.from(glass!.normals).filter((_, i) => i % 3 === 1).every((n) => n === 1)).toBe(true);
    // every shaft normal points into the shaft (towards the opening centre in plan)
    for (let v = 0; v < 16; v++) {
      const [px, pz] = [wells!.positions[v * 3]!, wells!.positions[v * 3 + 2]!];
      const [nx, nz] = [wells!.normals[v * 3]!, wells!.normals[v * 3 + 2]!];
      expect(nx * (4 - px) + nz * (4 - pz)).toBeGreaterThan(0);
    }
  });

  it('splay widens the top ring on every side (trapezoids) and the glass takes the wide ring', () => {
    const { ceilingOpenings } = designOfList([sky('s', { splay: 0.2 })]);
    const { wells, glass } = skylightMeshes(room(), ceilingOpenings);
    expect(xzExtent(wells!.positions, 3.1)).toEqual([3.5, 4.5]);
    expect(xzExtent(wells!.positions, 3.3)).toEqual([3.3, 4.7]);
    expect(xzExtent(glass!.positions, 3.3)).toEqual([3.3, 4.7]);
  });

  it('wellDepth 0: no side faces, the glass lies flush with the slab top on the hole polygon', () => {
    const { ceilingOpenings } = designOfList([sky('s', { wellDepth: 0, splay: 0.2 })]);
    expect(wellFaceCount(ceilingOpenings[0]!)).toBe(0);
    const { wells, glass } = skylightMeshes(room(), ceilingOpenings);
    expect(wells).toBeNull();
    expect([...new Set(ys(glass!.positions))]).toEqual([3.1]);
    expect(xzExtent(glass!.positions, 3.1)).toEqual([3.5, 4.5]);
  });

  it('a rotated opening keeps its centre; two openings merge into one well mesh and one glass mesh', () => {
    const { ceilingOpenings } = designOfList([sky('a', { rotationY: Math.PI / 6 }), sky('b', { x: 6.5, z: 4 })]);
    expect(ceilingOpenings).toHaveLength(2);
    const { wells, glass } = skylightMeshes(room(), ceilingOpenings);
    expect(wells!.positions.length / 3).toBe(32);
    expect(glass!.positions.length / 3).toBe(8);
    expect(skylightRings(ceilingOpenings)).toHaveLength(2);
  });

  it('the stairwell guard: recess holes leave the stair rings out (warn), the skylight rings are always cut', () => {
    const stair = [[[0, 0], [1, 0], [1, 1]]] as [number, number][][];
    const ring = [[2, 2], [3, 2], [3, 3]] as [number, number][];
    expect(ceilingCutRings(stair, [ring], 0)).toEqual({ rings: [stair[0], ring], stairLeftUncut: false });
    expect(ceilingCutRings(stair, [ring], 2)).toEqual({ rings: [ring], stairLeftUncut: true });
  });
});

describe('sky card gating (spec 4.4.1)', () => {
  it('draws only with an opening, a non-COVERED exposure and the camera below the ceiling plane', () => {
    const ok = { openings: 1, exposure: 'TOP' as const, cameraBelowCeiling: true, cameraNearRoom: true };
    expect(skyCardVisible(ok)).toBe(true);
    expect(skyCardVisible({ ...ok, exposure: 'UNKNOWN' })).toBe(true);
    expect(skyCardVisible({ ...ok, exposure: null })).toBe(true);
    expect(skyCardVisible({ ...ok, exposure: 'COVERED' })).toBe(false);
    expect(skyCardVisible({ ...ok, cameraBelowCeiling: false })).toBe(false); // TOP_3D / dollhouse: the card would sit in front of the camera
    expect(skyCardVisible({ ...ok, openings: 0 })).toBe(false);
    expect(skyCardVisible({ ...ok, cameraNearRoom: false })).toBe(false); // a low orbit camera outside the house would see a floating disc
  });
  it('the camera must be inside the room plan bounds or within 1 m of them', () => {
    const b = { minX: 0, maxX: 4, minZ: 0, maxZ: 3 };
    expect(cameraNearRoom({ x: 2, z: 1 }, b)).toBe(true);
    expect(cameraNearRoom({ x: -1, z: 3.9 }, b)).toBe(true);
    expect(cameraNearRoom({ x: -1.01, z: 1 }, b)).toBe(false);
    expect(cameraNearRoom({ x: 2, z: 9 }, b)).toBe(false);
    expect(cameraNearRoom({ x: 2, z: 9 }, b, 10)).toBe(true);
  });
  it('MOON darkens the gradient and every rim melts into the scene background', () => {
    const day = skyGradient(false, '#abcdef');
    const night = skyGradient(true, '#abcdef');
    expect(day.rim).toBe('#abcdef');
    expect(night.rim).toBe('#abcdef');
    expect(night.zenith).not.toBe(day.zenith);
    expect(parseInt(night.zenith.slice(1, 3), 16)).toBeLessThan(parseInt(day.zenith.slice(1, 3), 16));
  });
});

describe('skylightFillLights (spec 4.4.3)', () => {
  it('returns the WindowFillLight shape: just under the glass, facing down, intensity gain x sun x max(sin(elevation), floor)', () => {
    const design = designOfList([sky('s', { width: 2, depth: 1, rotationY: 0.3 })]);
    const [fill] = skylightFillLights(room(), design, exterior, { max: 4 });
    expect(fill).toMatchObject({ openingId: 's', direction: [0, -1, 0], rotationY: 0.3, width: 2, height: 1, facing: 1 });
    expect(fill!.position[0]).toBeCloseTo(4, 9);
    expect(fill!.position[1]).toBeCloseTo(3 + 0.1 + 0.2 - 0.02, 9);
    expect(fill!.intensity).toBeCloseTo(3 * 1.2 * 1, 9);
    const low = skylightFillLights(room(), design, { ...exterior, elevation: 5 }, { max: 4 })[0]!;
    expect(low.facing).toBe(0.25); // the floor: a low sun still lights through the roof
  });
  it('no opening, a dead sun or no slot returns []', () => {
    expect(skylightFillLights(room(), designOfList([]), exterior, { max: 4 })).toEqual([]);
    const design = designOfList([sky('s')]);
    expect(skylightFillLights(room(), design, { ...exterior, sunIntensity: 0 }, { max: 4 })).toEqual([]);
    expect(skylightFillLights(room(), design, exterior, { max: 0 })).toEqual([]);
  });
  it('largest area first, cut to max', () => {
    const design = designOfList([sky('a', { x: 2, z: 2, width: 0.5, depth: 0.5 }), sky('b', { x: 6, z: 2, width: 2, depth: 2 }), sky('c', { x: 4, z: 6, width: 1, depth: 1 })]);
    expect(skylightFillLights(room(), design, exterior, { max: 2 }).map((f) => f.openingId)).toEqual(['b', 'c']);
  });
});

describe('window and sky fills share the slot budget (spec 4.4.3, touch 2 / desktop 4)', () => {
  const fill = (id: string, w: number, h: number, facing = 1): WindowFillLight => ({ openingId: id, position: [0, 0, 0], direction: [0, 0, 1], rotationY: 0, width: w, height: h, intensity: 1, color: '#fff', facing });
  it('without a sky fill the window list comes back untouched (same array)', () => {
    const windows = [fill('w1', 1, 1)];
    expect(mergeFillLights(windows, [], 2)).toBe(windows);
  });
  it('touch: one window plus one skylight show both; three sources keep the two largest; the shader slot bucket stays 2', () => {
    const max = maxWindowFills('touch');
    expect(max).toBe(2);
    const both = mergeFillLights([fill('w1', 1, 1)], [fill('s1', 2, 1)], max);
    expect(both.map((f) => f.openingId)).toEqual(['s1', 'w1']);
    expect(windowFillSlots(both.length, max)).toBe(2);
    const three = mergeFillLights([fill('w1', 1, 1), fill('w2', 3, 1)], [fill('s1', 2, 1)], max);
    expect(three.map((f) => f.openingId)).toEqual(['w2', 's1']);
    expect(windowFillSlots(three.length, max)).toBe(2);
  });
  it('desktop: up to 4 and the bucket rule rounds to 4 for 3 or 4 lights', () => {
    const max = maxWindowFills('desktop');
    const list = mergeFillLights([fill('w1', 1, 1), fill('w2', 1, 1)], [fill('s1', 1, 1), fill('s2', 1, 1), fill('s3', 1, 1)], max);
    expect(list).toHaveLength(4);
    expect(windowFillSlots(list.length, max)).toBe(4);
  });
});

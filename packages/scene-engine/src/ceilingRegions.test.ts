import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ceilingHome, type CeilingRoomId } from './__fixtures__/ceilingHome';
import { ceilingElevationAt } from './ceilingAreas';
import { ceilingBorders, ceilingRegions, regionHeightAt, type CeilingRegion } from './ceilingRegions';
import { effectiveRoom } from './effectiveRoom';
import { extrudeRoom, type MeshData } from './extrude';
import { polyArea } from './offsetRing';
import { pointInPolygon } from './polygon';
import * as clip from './polygonClip';

const home = ceilingHome();
const roomOf = (id: CeilingRoomId): RoomDocument => {
  const r = home.rooms.rooms.find((x) => x.spaceId === id)!;
  return effectiveRoom(r.document!, r.scene ?? undefined);
};
const heights = (r: CeilingRegion): string => (r.yMin === r.yMax ? r.yMin.toFixed(2) : `${r.yMin.toFixed(2)}-${r.yMax.toFixed(2)}`);
const list = (id: CeilingRoomId) => ceilingRegions(roomOf(id)).map(heights).sort();

/** The lowest ceiling mesh over a point: what the 3D view shows from below. */
function meshHeight(meshes: readonly MeshData[], x: number, z: number): number {
  let low = Infinity;
  for (const m of meshes) {
    for (let i = 0; i < m.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => { const v = m.indices[i + k]! * 3; return [m.positions[v]!, m.positions[v + 1]!, m.positions[v + 2]!] as const; }) as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
      const det = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
      if (Math.abs(det) < 1e-12) continue;
      const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / det, v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / det;
      if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9) low = Math.min(low, u * a[1] + v * b[1] + (1 - u - v) * c[1]);
    }
  }
  return low;
}

describe('ceilingRegions: the visible regions of a ceiling', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each<[CeilingRoomId, string[]]>([
    ['salon', ['2.60', '2.80']],
    ['mutfak', ['2.45', '2.50', '2.50-2.70', '2.50-2.70', '2.50-2.70', '2.50-2.70', '2.60', '2.70']],
    ['hol', ['2.60']],
    ['koridor', ['2.30-2.60', '2.60']],
    ['banyo', ['2.30']],
    ['giris', ['2.60']],
    ['calisma', ['2.58', '2.70']],
    ['cati', ['2.60', '2.75', '2.90']],
    ['ebeveyn', ['2.55-2.80', '2.55-2.80', '2.55-2.80', '2.55-2.80', '2.80']],
    ['yemek', ['2.57', '2.75', '2.75']],
    ['yatak', ['2.55', '2.70']],
  ])('%s has the regions %j', (id, expected) => { expect(list(id)).toEqual(expected); });

  it.each(home.rooms.rooms.map((r) => r.spaceId as CeilingRoomId))('%s: every point has one region, at the height of the 3D ceiling', (id) => {
    const room = roomOf(id), regions = ceilingRegions(room);
    const shell = extrudeRoom(room);
    const meshes = [shell.ceiling, ...shell.droppedCeilingTops, ...shell.ceilingFrameTops];
    let points = 0;
    // An odd step, so that no point lies on an edge.
    for (let x = 0.0137; x < 6; x += 0.0931) {
      for (let z = 0.0171; z < 4.5; z += 0.0873) {
        if (!pointInPolygon([x, z], room.floorPolygon)) continue;
        points++;
        const own = regions.filter((r) => r.polygon.every((ring, i) => pointInPolygon([x, z], ring) === (i === 0)));
        expect(own.length, `${x},${z}`).toBe(1);
        const h = regionHeightAt(own[0]!, x, z);
        expect(h).toBeCloseTo(meshHeight(meshes, x, z), 6);
        if (id !== 'giris') expect(h).toBeCloseTo(ceilingElevationAt(room, x, z), 6);
      }
    }
    expect(points).toBeGreaterThan(300);
    expect(regions.reduce((s, r) => s + polyArea(r.polygon), 0)).toBeCloseTo(id === 'calisma' ? 15.5 : room.floorPolygon[2]![0] * room.floorPolygon[2]![1], 6);
  });

  it('a slope says which way is down, and the slopes of one step share a group', () => {
    const ramp = ceilingRegions(roomOf('koridor')).find((r) => r.down)!;
    expect(ramp.down![0]).toBeCloseTo(1, 9);
    expect(ramp.down![1]).toBeCloseTo(0, 9);
    expect(ramp.label).toBe('own');
    const frame = ceilingRegions(roomOf('ebeveyn')).filter((r) => r.down);
    expect(new Set(frame.map((r) => r.group))).toEqual(new Set(['frame']));
    // Down to the walls: 2.55 at the wall line, 2.80 at the open centre.
    expect(frame.map((r) => r.down!.map((v) => Math.round(v) + 0)).sort()).toEqual([[-1, 0], [0, -1], [0, 1], [1, 0]]);
    expect(frame.every((r) => r.label === 'group')).toBe(true);
    const chamfer = ceilingRegions(roomOf('mutfak')).filter((r) => r.down);
    expect(chamfer.map((r) => r.label)).toEqual(['none', 'none', 'none', 'none']);
  });

  it('two slopes that cross are split where their planes meet', () => {
    const base = roomOf('koridor');
    const room = { ...base, ceilingAreas: [
      ...base.ceilingAreas,
      { ...base.ceilingAreas[0]!, id: 'other', x: 0, width: 3, polygon: [[0, 0], [3, 0], [3, 2], [0, 2]] as Vec2[], split: { a: [3, 0] as Vec2, b: [3, 2] as Vec2, side: 1 as const } },
    ] };
    const regions = ceilingRegions(room);
    for (const x of [0.4, 1.2, 1.9, 2.1, 2.8, 3.6]) {
      const own = regions.filter((r) => pointInPolygon([x, 1], r.polygon[0]!));
      expect(own).toHaveLength(1);
      expect(regionHeightAt(own[0]!, x, 1)).toBeCloseTo(2.3 + 0.1 * Math.min(4 - x, x), 6);
    }
  });

  it('leaves out what is smaller than 0.001 m²', () => {
    const base = roomOf('hol');
    const strip = (width: number) => ({ ...base, ceilingAreas: [{ id: 's', x: 1, z: 1, width, depth: 1, elevation: 0.1 }] });
    expect(ceilingRegions(strip(0.0009)).map(heights)).toEqual(['2.60']);
    expect(ceilingRegions(strip(0.0009))[0]!.polygon).toHaveLength(1);
    expect(ceilingRegions(strip(0.002)).map(heights).sort()).toEqual(['2.50', '2.60']);
  });

  it('cuts the openings out of the regions', () => {
    const [region] = ceilingRegions(roomOf('hol'), [[[1, 1], [3, 1], [3, 2], [1, 2]]]);
    expect(region!.polygon).toHaveLength(2);
    expect(polyArea(region!.polygon)).toBeCloseTo(4 * 2.4 - 2, 9);
  });

  it('passes the error of the polygon library on', () => {
    vi.spyOn(clip.default, 'difference').mockImplementation(() => { throw new Error('no result'); });
    expect(() => ceilingRegions(roomOf('salon'))).toThrow('no result');
  });
});

describe('ceilingBorders: the lines between the regions', () => {
  const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
  /** Lines as sorted texts, each from its smallest corner on, so that neither the start nor the direction counts. */
  const lines = (id: CeilingRoomId, openings: Vec2[][] = []) => ceilingBorders(ceilingRegions(roomOf(id), openings), [roomOf(id).floorPolygon, ...openings]).map(({ points, closed }) => {
    const texts = points.map((p) => `${r3(p[0])},${r3(p[1])}`);
    const turns = closed ? texts.map((_, i) => [...texts.slice(i), ...texts.slice(0, i)]) : [texts];
    return `${closed ? 'closed' : 'open'} ${[...turns, ...turns.map((t) => [...t].reverse())].map((t) => t.join(' ')).sort()[0]!}`;
  }).sort();

  it.each<[CeilingRoomId, string[]]>([
    ['hol', []],
    ['banyo', []],
    ['giris', []],
    ['salon', ['closed 0.45,0.45 0.45,3.55 5.55,3.55 5.55,0.45']],
    ['koridor', ['open 1,0 1,2']],
    ['yatak', ['open 0,2.3 4,2.3']],
    ['calisma', ['closed 3.1,0.4 3.1,1.3 4.3,1.3 4.3,0.4']],
    ['yemek', ['closed 0.7,0.6 0.7,2.8 3.3,2.8 3.3,0.6', 'closed 1.3,1.1 1.3,2.3 2.7,2.3 2.7,1.1']],
    ['cati', ['closed 0.4,0.4 0.4,3.6 4.6,3.6 4.6,0.4', 'closed 0.7,0.7 0.7,3.3 4.3,3.3 4.3,0.7']],
  ])('%s has each border once, and none on a wall', (id, expected) => { expect(lines(id)).toEqual(expected); });

  it('draws the ridge between two slopes once', () => {
    const length = ceilingBorders(ceilingRegions(roomOf('ebeveyn')), [roomOf('ebeveyn').floorPolygon])
      .reduce((s, { points, closed }) => s + points.reduce((t, p, i) => { const q = points[i + 1] ?? (closed ? points[0]! : p); return t + Math.hypot(q[0] - p[0], q[1] - p[1]); }, 0), 0);
    expect(length).toBeCloseTo(2 * (3 + 2.6) + 4 * Math.SQRT1_2, 6);
  });

  it('draws nothing on the rim of an opening', () => {
    expect(lines('hol', [[[1, 1], [3, 1], [3, 2], [1, 2]]])).toEqual([]);
  });
});

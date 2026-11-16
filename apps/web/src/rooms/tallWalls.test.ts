import { Group, Mesh, MeshStandardMaterial, BufferGeometry, type Plane } from 'three';
import { describe, expect, it } from 'vitest';
import { wallsOf, type DollhouseRoomGeometry } from '@keyif/scene-engine';
import { exteriorLifts, liftedWallRects, liftRangePlanes, mergeWallLifts, nestedLowWalls, nestedTwinWalls, setGroupAlpha, wallsCoplanar, wholeWallLifts } from './tallWalls';

const rect = (w: number, d: number, x = 0, z = 0): DollhouseRoomGeometry => {
  const pts: [number, number][] = [[0, 0], [w, 0], [w, d], [0, d]];
  return {
    spaceId: `r${x}-${w}`, roomId: 'x', levelId: 'l', kind: 'ROOM', roomType: null, transform: { x, y: 0, z, rotationY: 0 }, height: 2.6,
    walls: pts.map((p, i) => ({ index: i, start: p, end: pts[(i + 1) % 4]!, length: 0, dir: [1, 0], inwardNormal: [0, 1] })),
    parts: {} as never,
  } as unknown as DollhouseRoomGeometry;
};
const keeps = (planes: Plane[], p: [number, number, number]) => planes.every((pl) => pl.distanceToPoint({ x: p[0], y: p[1], z: p[2] } as never) >= 0);

describe('liftRangePlanes', () => {
  const room = rect(4, 3);
  it('keeps y >= cut and the u-range only, so the base (y <= cut) and the range never overlap', () => {
    const [planes] = liftRangePlanes(room, [{ spaceId: room.spaceId, wallIndex: 0, u0: 1, u1: 2 }], 0.8).get(0)!;
    expect(keeps(planes!, [1.5, 2, 0])).toBe(true);
    expect(keeps(planes!, [1.5, 0.5, 0])).toBe(false); // below the cut: the base mesh draws it
    expect(keeps(planes!, [0.5, 2, 0])).toBe(false); // outside the range
    expect(keeps(planes!, [2.5, 2, 0])).toBe(false);
  });
  it('leaves out a lateral plane where the range reaches the wall end', () => {
    const [planes] = liftRangePlanes(room, [{ spaceId: room.spaceId, wallIndex: 0, u0: 0, u1: 4 }], 0.8).get(0)!;
    expect(planes).toHaveLength(1);
  });
  it('ignores body lifts and other rooms', () => {
    expect(liftRangePlanes(room, [{ spaceId: room.spaceId, wallIndex: 0, bodyId: 'b', u0: 0, u1: 1 }, { spaceId: 'other', wallIndex: 0, u0: 0, u1: 1 }], 0.8).size).toBe(0);
  });
});

describe('nestedLowWalls', () => {
  it('only the larger of two tall nested rooms keeps the low cut, and only on the walls that share a plane with the smaller one', () => {
    const big = { ...rect(6, 4), spaceId: 'big' } as DollhouseRoomGeometry;
    const small = { ...rect(2, 2, 0.07, 0), spaceId: 'small' } as DollhouseRoomGeometry; // its wall 0 is 7 cm from big's wall 0
    const low = nestedLowWalls([big, small], [{ aId: 'big', bId: 'small', share: 1 }], new Set(['big', 'small']));
    expect([...low].sort()).toEqual(['big:0', 'big:3']);
  });
  it('does nothing when either room is not tall', () => {
    const big = { ...rect(6, 4), spaceId: 'big' } as DollhouseRoomGeometry;
    const small = { ...rect(2, 2), spaceId: 'small' } as DollhouseRoomGeometry;
    expect(nestedLowWalls([big, small], [{ aId: 'big', bId: 'small', share: 1 }], new Set(['small'])).size).toBe(0);
  });
  it('nestedTwinWalls: each low wall maps to the smaller room\'s wall standing in its plane; none when either room is not tall', () => {
    const big = { ...rect(6, 4), spaceId: 'big' } as DollhouseRoomGeometry;
    const small = { ...rect(2, 2, 0.07, 0), spaceId: 'small' } as DollhouseRoomGeometry;
    const pairs = [{ aId: 'big', bId: 'small', share: 1 }];
    const twins = nestedTwinWalls([big, small], pairs, new Set(['big', 'small']));
    expect([...twins].sort()).toEqual([['big:0', 'small:0'], ['big:3', 'small:3']]);
    // The twins and the low walls are the same walls.
    expect([...twins.keys()].sort()).toEqual([...nestedLowWalls([big, small], pairs, new Set(['big', 'small']))].sort());
    expect(nestedTwinWalls([big, small], pairs, new Set(['small'])).size).toBe(0);
  });
  it('wallsCoplanar needs parallel walls within the distance that overlap', () => {
    const a = { id: 'a', ax: 0, az: 0, bx: 4, bz: 0, y0: 0, y1: 2 };
    expect(wallsCoplanar(a, { ...a, id: 'b', az: 0.1, bz: 0.1 })).toBe(true);
    expect(wallsCoplanar(a, { ...a, id: 'b', az: 0.3, bz: 0.3 })).toBe(false);
    expect(wallsCoplanar(a, { ...a, id: 'b', ax: 5, bx: 8 })).toBe(false);
    expect(wallsCoplanar(a, { id: 'b', ax: 0, az: 0.1, bx: 0, bz: 3, y0: 0, y1: 2 })).toBe(false);
  });
});

/** A w x d room at (x, z) with real wall normals. */
const box = (spaceId: string, w: number, d: number, x = 0, z = 0): DollhouseRoomGeometry => ({
  spaceId, roomId: 'x', levelId: 'l', kind: 'ROOM', roomType: null, transform: { x, y: 0, z, rotationY: 0 }, height: 2.6,
  walls: wallsOf([[0, 0], [w, 0], [w, d], [0, d]]), parts: {} as never,
}) as unknown as DollhouseRoomGeometry;

describe('exteriorLifts (E31)', () => {
  it('the outer walls of two rooms side by side are lifted over their whole length, the walls between them are not', () => {
    const lifts = exteriorLifts([box('a', 4, 3), box('b', 4, 3, 4.2)], []);
    expect(lifts.filter((l) => l.spaceId === 'a').map((l) => [l.wallIndex, l.u0, l.u1])).toEqual([[0, 0, 4], [2, 0, 4], [3, 0, 3]]);
    expect(lifts.filter((l) => l.spaceId === 'b').map((l) => l.wallIndex)).toEqual([0, 1, 2]);
    expect(lifts.every((l) => l.bodyId === undefined)).toBe(true);
  });
  it('rooms scanned inside each other: only the stretch of the larger room\'s wall that the smaller room\'s wall doubles is left out', () => {
    // small (2 x 2) sits 7 cm inside big's (6 x 4) wall 0 and wall 3; both rooms have those two sides free.
    const big = box('big', 6, 4), small = box('small', 2, 2, 0.07, 0.07);
    const lifts = exteriorLifts([big, small], [{ aId: 'big', bId: 'small', share: 1 }]);
    const of = (id: string) => lifts.filter((l) => l.spaceId === id).map((l) => [l.wallIndex, +l.u0.toFixed(2), +l.u1.toFixed(2)]).sort((a, b) => a[0]! - b[0]!);
    expect(of('small').map((l) => l[0])).toEqual([0, 3]);
    // big's wall 0 runs x 0..6: the first 2.07 m is the closet's wall, the other 3.93 m stays an outer wall of its own.
    // big's wall 3 runs z 4..0: its last 2.07 m is doubled; the sliver beyond the closet (7 cm) is dropped.
    expect(of('big')).toEqual([[0, 2.07, 6], [1, 0, 4], [2, 0, 6], [3, 0, 1.93]]);
    // Without the pair both copies would stand over their whole length.
    expect(exteriorLifts([big, small], []).filter((l) => l.spaceId === 'big').map((l) => [l.wallIndex, l.u0, l.u1])).toEqual([[0, 0, 6], [1, 0, 4], [2, 0, 6], [3, 0, 4]]);
  });
  it('a room scanned twice (the same walls a few centimetres apart): the larger copy keeps no outer wall there', () => {
    const big = box('big', 2.67, 2.43), small = box('small', 2.6, 2.3, 0.03, 0.06);
    const lifts = exteriorLifts([big, small], [{ aId: 'big', bId: 'small', share: 0.96 }]);
    expect(lifts.filter((l) => l.spaceId === 'big')).toEqual([]);
    expect(lifts.filter((l) => l.spaceId === 'small').map((l) => l.wallIndex).sort()).toEqual([0, 1, 2, 3]);
  });
});

describe('mergeWallLifts (E31)', () => {
  it('merges overlapping stretches of one wall, keeps separate ones and body lifts', () => {
    const merged = mergeWallLifts([
      { spaceId: 'a', wallIndex: 0, u0: 1, u1: 2 },
      { spaceId: 'a', wallIndex: 0, u0: 0, u1: 1.5 },
      { spaceId: 'a', wallIndex: 0, u0: 3, u1: 4 },
      { spaceId: 'a', wallIndex: 1, u0: 0, u1: 1 },
      { spaceId: 'a', wallIndex: 0, bodyId: 'b', u0: 0, u1: 1 },
    ]);
    expect(merged.filter((l) => l.bodyId === undefined && l.wallIndex === 0).map((l) => [l.u0, l.u1])).toEqual([[0, 2], [3, 4]]);
    expect(merged.filter((l) => l.wallIndex === 1)).toHaveLength(1);
    expect(merged.filter((l) => l.bodyId === 'b')).toHaveLength(1);
    expect(mergeWallLifts([])).toEqual([]);
  });
});

describe('liftedWallRects (E31)', () => {
  it('one rectangle per lifted stretch, trimmed to it, with the wall id and its outward normal', () => {
    const room = box('a', 4, 3);
    const rects = liftedWallRects(room, [{ spaceId: 'a', wallIndex: 0, u0: 1, u1: 2.5 }, { spaceId: 'a', wallIndex: 0, bodyId: 'b', u0: 0, u1: 1 }, { spaceId: 'other', wallIndex: 0, u0: 0, u1: 1 }]);
    expect(rects).toHaveLength(1);
    const r = rects[0]!;
    expect(r.id).toBe('a:0:lift'); // a partly lifted wall: only its lifted part fades, under its own id
    expect([r.ax, r.az, r.bx, r.bz]).toEqual([1, 0, 2.5, 0]);
    expect([r.y0, r.y1]).toEqual([0, 2.6]);
    expect(r.nx).toBeCloseTo(0); expect(r.nz).toBeCloseTo(-1);
  });
  it('a wall lifted over its whole length fades under the wall id; wholeWallLifts names those walls', () => {
    const room = box('a', 4, 3);
    const lifts = [{ spaceId: 'a', wallIndex: 0, u0: 0, u1: 4 }, { spaceId: 'a', wallIndex: 1, u0: 0, u1: 2.9 }, { spaceId: 'a', wallIndex: 2, u0: 0.5, u1: 4 }, { spaceId: 'a', wallIndex: 3, bodyId: 'b', u0: 0, u1: 3 }, { spaceId: 'other', wallIndex: 3, u0: 0, u1: 3 }];
    const whole = wholeWallLifts(room, lifts);
    expect([...whole]).toEqual([0]);
    expect(liftedWallRects(room, lifts, whole).map((r) => r.id)).toEqual(['a:0', 'a:1:lift', 'a:2:lift']);
  });
});

describe('setGroupAlpha', () => {
  it('flips transparent and depthWrite only when needed and restores the originals', () => {
    const mat = new MeshStandardMaterial({ color: '#fff' });
    const g = new Group();
    g.add(new Mesh(new BufferGeometry(), mat));
    setGroupAlpha(g, 0.15);
    expect([mat.opacity, mat.transparent, mat.depthWrite]).toEqual([0.15, true, false]);
    setGroupAlpha(g, 0.7);
    expect([mat.opacity, mat.transparent, mat.depthWrite]).toEqual([0.7, true, true]);
    setGroupAlpha(g, 1);
    expect([mat.opacity, mat.transparent, mat.depthWrite]).toEqual([1, false, true]);
  });
  it('hides a fully faded mesh and shows only the ones it hid again', () => {
    const g = new Group();
    const shown = new Mesh(new BufferGeometry(), new MeshStandardMaterial());
    const hiddenElsewhere = new Mesh(new BufferGeometry(), new MeshStandardMaterial());
    hiddenElsewhere.visible = false;
    g.add(shown, hiddenElsewhere);
    setGroupAlpha(g, 0);
    expect([shown.visible, hiddenElsewhere.visible]).toEqual([false, false]);
    setGroupAlpha(g, 0.5);
    expect([shown.visible, hiddenElsewhere.visible]).toEqual([true, false]);
  });
});

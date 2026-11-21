import { describe, expect, it } from 'vitest';
import { type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import { cachedWallIndex, chordInfo, createWallIndex, labelsFor, wallNames, WALL_NAME_LIMIT, type WallNameRoom } from './wallNames';
import { distancePointToSegment } from './geometry';
import { L_ROOM, RECT_5X4 } from './areaTestKit';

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

type O = Pick<RoomOpening, 'wallIndex' | 'type' | 'kind'>;
const open = (wallIndex: number, type: O['type'], kind?: O['kind']): O => ({ wallIndex, type, ...(kind ? { kind } : {}) });
const roomOf = (poly: Vec2[], openings: O[] = []): WallNameRoom => ({ floorPolygon: poly, openings });

describe('wallNames (spec §2.1)', () => {
  it('door wins, then window, then passage; none = null; the kinds come from effectiveOpeningKind', () => {
    const names = wallNames(roomOf(RECT_5X4, [open(0, 'WINDOW'), open(0, 'DOOR'), open(1, 'WINDOW', 'FIXED_GLAZING'), open(2, 'OPENING'), open(0, 'DOOR', 'SLIDING_DOOR')]));
    expect(names.map((n) => n.kind)).toEqual(['door', 'window', 'passage', null]);
    expect(names.map((n) => n.number)).toEqual([1, 2, 3, 4]);
    // folding glazing on a DOOR type counts as a window kind
    expect(wallNames(roomOf(RECT_5X4, [open(3, 'DOOR', 'FOLDING_GLAZING')]))[3]!.kind).toBe('window');
  });

  it('duplicate kinds are numbered, unique ones stay clean', () => {
    const names = wallNames(roomOf(RECT_5X4, [open(0, 'WINDOW'), open(2, 'WINDOW'), open(1, 'DOOR')]));
    expect(names.map((n) => n.numbered)).toEqual([true, false, true, false]);
  });

  it('above 12 walls the names are number-only', () => {
    const n = WALL_NAME_LIMIT + 1;
    const poly: Vec2[] = Array.from({ length: n }, (_, i) => [Math.cos((2 * Math.PI * i) / n) * 3, Math.sin((2 * Math.PI * i) / n) * 3] as Vec2);
    const names = wallNames(roomOf(poly, [open(0, 'DOOR')]));
    expect(names.every((x) => x.kind === null && x.numberOnly)).toBe(true);
    expect(wallNames(roomOf(RECT_5X4, [open(0, 'DOOR')]))[0]!.numberOnly).toBe(false);
  });

  it('P7: stable under adding an unrelated opening, changes when a door is added, follows the index', () => {
    const base = roomOf(RECT_5X4, [open(1, 'WINDOW')]);
    const n0 = wallNames(base);
    const unrelated = wallNames(roomOf(RECT_5X4, [open(1, 'WINDOW'), open(1, 'WINDOW', 'FIXED_GLAZING')]));
    expect(unrelated).toEqual(n0);
    const withDoor = wallNames(roomOf(RECT_5X4, [open(1, 'WINDOW'), open(3, 'DOOR')]));
    expect(withDoor[3]!.kind).toBe('door');
    expect(withDoor[1]).toEqual(n0[1]);
    expect(withDoor[0]).toEqual(n0[0]);
    // names follow the index: a re-indexed room (rotated outline, openings re-keyed) names the other wall
    const rotated = wallNames(roomOf([RECT_5X4[1]!, RECT_5X4[2]!, RECT_5X4[3]!, RECT_5X4[0]!], [open(0, 'WINDOW')]));
    expect(rotated[0]!.kind).toBe('window');
    expect(rotated[1]!.kind).toBeNull();
    // an out-of-range wallIndex is ignored
    expect(wallNames(roomOf(RECT_5X4, [open(9, 'DOOR')])).every((x) => x.kind === null)).toBe(true);
  });

  it('the memoised index is rebuilt when the polygon, openings or walls identity changes', () => {
    const a = roomOf(RECT_5X4, [open(0, 'DOOR')]);
    expect(cachedWallIndex(a)).toBe(cachedWallIndex(a));
    const b = { ...a, floorPolygon: [...RECT_5X4] };
    expect(cachedWallIndex(b)).not.toBe(cachedWallIndex(a));
    const c = { ...b, openings: [open(1, 'DOOR')] };
    expect(cachedWallIndex(c).names[1]!.kind).toBe('door');
  });
});

describe('labelsFor (spec §2.2)', () => {
  const doorWindow = roomOf(RECT_5X4, [open(0, 'WINDOW'), open(3, 'DOOR')]);
  const idx = createWallIndex(doorWindow);

  it('interior point: the nearest wall and the nearest NON-parallel wall, whole cm', () => {
    const l = labelsFor(idx, [1.2, 0.8]);
    expect(l.kind).toBe('interior');
    if (l.kind !== 'interior') return;
    expect(l.labels).toHaveLength(2);
    expect(l.labels[0]).toMatchObject({ wall: 0, cm: 80 }); // the window wall (z = 0), 0.8 m: the nearer one
    expect(l.labels[1]).toMatchObject({ wall: 3, cm: 120 }); // then the door wall (x = 0), non-parallel
    expect(l.labels.map((x) => x.name.kind)).toEqual(['window', 'door']);
  });

  it('on a wall: the host is named and the distance runs ALONG it to the nearer end, to the adjacent named wall', () => {
    const l = labelsFor(idx, [1.2, 0]);
    expect(l.kind).toBe('onWall');
    if (l.kind !== 'onWall') return;
    expect(l.host.kind).toBe('window');
    expect(l.along).toMatchObject({ wall: 3, cm: 120 });
    expect(l.along!.name.kind).toBe('door');
    // the far end: nearer end is wall 1
    const far = labelsFor(idx, [4.1, 0]);
    if (far.kind === 'onWall') expect(far.along).toMatchObject({ wall: 1, cm: 90 });
  });

  it('on a corner: the two walls that meet there', () => {
    const l = labelsFor(idx, [0, 0.004]);
    expect(l.kind).toBe('corner');
    if (l.kind === 'corner') expect(l.walls.map((w) => w.index).sort()).toEqual([0, 3]);
  });

  it('a collinear neighbour is skipped: the next non-parallel wall along the outline is named', () => {
    const poly: Vec2[] = [[0, 0], [2, 0], [5, 0], [5, 4], [0, 4]]; // walls 0 and 1 are collinear
    const i = createWallIndex(roomOf(poly));
    const l = labelsFor(i, [3.5, 0]);
    expect(l.kind).toBe('onWall');
    if (l.kind === 'onWall') expect(l.along!.wall).toBe(2);
  });

  it('P6: distances equal an independent brute force; interior labels name two non-parallel walls; on-wall points name the host', () => {
    const rand = rng(606);
    for (const poly of [RECT_5X4, L_ROOM, [[0, 0], [6, 0], [6, 2], [4, 2], [4, 5], [2, 5], [2, 2], [0, 2]] as Vec2[]]) {
      const index = createWallIndex(roomOf(poly));
      let interior = 0;
      for (let t = 0; t < 300; t++) {
        const p: Vec2 = [Math.round(rand() * 600) / 100, Math.round(rand() * 500) / 100];
        const walls = poly.map((a, i) => ({ i, d: distancePointToSegment(p, a, poly[(i + 1) % poly.length]!) }));
        const min = Math.min(...walls.map((w) => w.d));
        const l = labelsFor(index, p);
        if (min <= 0.01) {
          expect(['onWall', 'corner']).toContain(l.kind);
          if (l.kind === 'onWall') expect(walls.find((w) => w.i === l.host.index)!.d).toBeLessThanOrEqual(min + 1e-9);
          continue;
        }
        expect(l.kind).toBe('interior');
        if (l.kind !== 'interior') continue;
        interior++;
        expect(l.labels[0]!.cm).toBe(Math.round(min * 100));
        expect(walls.find((w) => w.i === l.labels[0]!.wall)!.d).toBeCloseTo(min, 9);
        if (l.labels.length === 2) {
          const a = index.walls[l.labels[0]!.wall]!;
          const b = index.walls[l.labels[1]!.wall]!;
          expect(Math.abs(a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0])).toBeGreaterThan(0.26);
          // brute force: the nearest wall non-parallel to W1
          const best = Math.min(...walls.filter((w) => w.i !== l.labels[0]!.wall && Math.abs(a.dir[0] * index.walls[w.i]!.dir[1] - a.dir[1] * index.walls[w.i]!.dir[0]) > 0.26).map((w) => w.d));
          expect(l.labels[1]!.cm).toBe(Math.round(best * 100));
        }
      }
      expect(interior).toBeGreaterThan(50);
    }
  });

  it('chordInfo gives the length and the angle to the host wall', () => {
    const info = chordInfo(idx, [[1, 0], [5, 4]]);
    expect(info.lengthM).toBeCloseTo(Math.hypot(4, 4), 9);
    expect(info.angleDeg).toBeCloseTo(45, 6);
    expect(info.hostWall).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import { type RoomStructure, type RoomWall, type Vec2 } from '@keyif/scene-schema';
import { wallsOf } from './polygon';
import { interiorWallFaces } from './structureOpenings';
import {
  collapseWall,
  deleteVertex,
  insertVertex,
  mintWallIds,
  reconcileWallIds,
  facedWall,
  resolveWall,
  splitWall,
  type WallTopologyEdit,
} from './wallIds';

const counter = (prefix = 'n') => {
  let next = 0;
  return () => `${prefix}${next++}`;
};
const ids = (walls: readonly RoomWall[]) => walls.map((wall) => wall.id);
const rect: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];
const rectWalls = [{ id: 'S' }, { id: 'E' }, { id: 'N' }, { id: 'W' }];

describe('mintWallIds', () => {
  it('falls back to a pattern-safe id where crypto.randomUUID is missing (Hermes, insecure http)', () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
    try {
      const fallback = ids(mintWallIds(3));
      expect(new Set(fallback).size).toBe(3);
      fallback.forEach((id) => expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/));
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
  });

  it('mints one id per edge', () => {
    expect(ids(mintWallIds(4, counter()))).toEqual(['n0', 'n1', 'n2', 'n3']);
    const real = ids(mintWallIds(5));
    expect(new Set(real).size).toBe(5);
    real.forEach((id) => expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/));
  });
});

describe('reconcileWallIds with sent ids', () => {
  it('keeps ids that name a wall of the room', () => {
    const result = reconcileWallIds(rect, rectWalls, rect, ['S', 'E', 'N', 'W'], counter());
    expect(ids(result.walls)).toEqual(['S', 'E', 'N', 'W']);
    expect(result).toMatchObject({ minted: [], retired: [] });
  });

  it('follows the sent order, even when it differs from the stored one', () => {
    const result = reconcileWallIds(rect, rectWalls, rect, ['E', 'N', 'W', 'S'], counter());
    expect(ids(result.walls)).toEqual(['E', 'N', 'W', 'S']);
  });

  it('mints foreign and repeated ids and retires the ones no longer sent', () => {
    const result = reconcileWallIds(
      rect,
      rectWalls,
      rect,
      ['S', 'other-room', 'S', 'W'],
      counter(),
    );
    expect(ids(result.walls)).toEqual(['S', 'n0', 'n1', 'W']);
    expect(result.minted).toEqual(['n0', 'n1']);
    expect(result.retired).toEqual(['E', 'N']);
  });

  it('mints everything for a room without ids', () => {
    const result = reconcileWallIds(rect, undefined, rect, ['S', 'E', 'N', 'W'], counter());
    expect(ids(result.walls)).toEqual(['n0', 'n1', 'n2', 'n3']);
    expect(result.retired).toEqual([]);
  });

  it('throws on a length mismatch (the API answers WALL_IDS_INVALID before)', () => {
    expect(() => reconcileWallIds(rect, rectWalls, rect, ['S', 'E', 'N'])).toThrow(RangeError);
  });
});

describe('reconcileWallIds without sent ids', () => {
  it('mints one id per edge for a room saved before wall ids', () => {
    const result = reconcileWallIds(rect, undefined, rect, undefined, counter());
    expect(ids(result.walls)).toEqual(['n0', 'n1', 'n2', 'n3']);
    expect(result).toMatchObject({ minted: ['n0', 'n1', 'n2', 'n3'], retired: [] });
  });

  it('carries ids by index for the same order and a resize', () => {
    expect(ids(reconcileWallIds(rect, rectWalls, rect, undefined, counter()).walls)).toEqual(
      ids(rectWalls),
    );
    const wider: Vec2[] = [
      [0, 0],
      [5.2, 0],
      [5.2, 3.4],
      [0, 3.4],
    ];
    expect(ids(reconcileWallIds(rect, rectWalls, wider, undefined, counter()).walls)).toEqual(
      ids(rectWalls),
    );
  });

  it('carries ids when the west wall moves outward in the stored frame (before re-anchoring)', () => {
    const moved: Vec2[] = [
      [-0.8, 0],
      [4, 0],
      [4, 3],
      [-0.8, 3],
    ];
    expect(ids(reconcileWallIds(rect, rectWalls, moved, undefined, counter()).walls)).toEqual(
      ids(rectWalls),
    );
  });

  it('does not carry by index across a cyclic shift: the ids stay with the unchanged edges', () => {
    const shifted: Vec2[] = [rect[1]!, rect[2]!, rect[3]!, rect[0]!];
    const result = reconcileWallIds(rect, rectWalls, shifted, undefined, counter());
    expect(ids(result.walls)).toEqual(['E', 'N', 'W', 'S']);
    expect(result).toMatchObject({ minted: [], retired: [] });
  });

  it('mints every id for a reversed ring (no edge keeps its direction)', () => {
    const reversed = [...rect].reverse();
    const result = reconcileWallIds(rect, rectWalls, reversed, undefined, counter());
    expect(result.minted).toHaveLength(4);
    expect(result.retired).toEqual(ids(rectWalls));
  });

  it('falls back to unchanged edges when an edge turns more than 45°', () => {
    const turned: Vec2[] = [
      [0, 0],
      [4, 0],
      [0.5, 3],
      [0, 3],
    ];
    const result = reconcileWallIds(rect, rectWalls, turned, undefined, counter());
    expect(ids(result.walls)).toEqual(['S', 'n0', 'n1', 'W']);
    expect(result.retired).toEqual(['E', 'N']);
  });

  it('carries by index while every edge stays within 45°', () => {
    const leaning: Vec2[] = [
      [0, 0],
      [4, 0],
      [2, 3],
      [0, 3],
    ];
    expect(ids(reconcileWallIds(rect, rectWalls, leaning, undefined, counter()).walls)).toEqual(
      ids(rectWalls),
    );
  });

  it('keeps unchanged edges (±1 mm) when the vertex count changes', () => {
    const notched: Vec2[] = [
      [0, 0],
      [4.001, 0],
      [4.001, 3],
      [2, 3],
      [2, 2.5],
      [0, 2.5],
    ];
    const result = reconcileWallIds(rect, rectWalls, notched, undefined, counter());
    expect(ids(result.walls)).toEqual(['S', 'E', 'n0', 'n1', 'n2', 'n3']);
    expect(result.retired).toEqual(['N', 'W']);
    // 2 mm is a value mm rounding really produces, and it is past the ±1 mm tolerance.
    const tooFar: Vec2[] = notched.map(([x, z]) => [x === 4.001 ? 4.002 : x, z]);
    expect(
      ids(reconcileWallIds(rect, rectWalls, tooFar, undefined, counter()).walls).slice(0, 2),
    ).toEqual(['n0', 'n1']);
    // Exactly 1 mm off after float noise from a re-anchor still counts as unchanged.
    const noisy: Vec2[] = notched.map(([x, z]) => [x === 4.001 ? 4.001 + 0.3 - 0.3 : x, z]);
    expect(
      ids(reconcileWallIds(rect, rectWalls, noisy, undefined, counter()).walls).slice(0, 2),
    ).toEqual(['S', 'E']);
  });

  it('carries an edge turned by exactly 45° (the limit is inclusive)', () => {
    const turned: Vec2[] = [
      [0, 0],
      [4, 0],
      [1, 3],
      [0, 3],
    ];
    expect(ids(reconcileWallIds(rect, rectWalls, turned, undefined, counter()).walls)).toEqual(
      ids(rectWalls),
    );
  });

  it('does not carry on a tie: a regular octagon turned by half a step mints every id', () => {
    const ring = (turn: number): Vec2[] =>
      Array.from({ length: 8 }, (_, i) => {
        const a = ((i + turn) * Math.PI) / 4;
        return [3 * Math.cos(a), 3 * Math.sin(a)] as Vec2;
      });
    const walls = mintWallIds(8, counter('o'));
    const result = reconcileWallIds(ring(0), walls, ring(0.5), undefined, counter());
    expect(result.minted).toHaveLength(8);
    expect(result.retired).toEqual(ids(walls));
  });
});

// ───────────────────────────── topology property tests ─────────────────────────────

/** Deterministic PRNG (mulberry32), so failures reproduce. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random convex counter-clockwise ring (points on a circle at sorted angles). */
function randomRoom(
  next: () => number,
  mint: () => string,
): { polygon: Vec2[]; walls: RoomWall[] } {
  const n = 4 + Math.floor(next() * 9);
  const angles = Array.from({ length: n }, (_, i) => ((i + 0.2 + next() * 0.6) / n) * 2 * Math.PI);
  const r = 2 + next() * 3;
  const polygon = angles.map(
    (a) =>
      [
        Math.round(r * Math.cos(a) * 1000) / 1000,
        Math.round(r * Math.sin(a) * 1000) / 1000,
      ] as Vec2,
  );
  return { polygon, walls: mintWallIds(n, mint) };
}

const edgeOf = (polygon: readonly Vec2[], i: number) => [
  polygon[i]!,
  polygon[(i + 1) % polygon.length]!,
];
const edgeById = (polygon: readonly Vec2[], walls: readonly RoomWall[], id: string) => {
  const i = walls.findIndex((wall) => wall.id === id);
  return i < 0 ? null : edgeOf(polygon, i);
};

function expectWellFormed(edit: WallTopologyEdit, before: readonly RoomWall[]) {
  expect(edit.walls).toHaveLength(edit.polygon.length);
  expect(new Set(ids(edit.walls)).size).toBe(edit.walls.length);
  const now = new Set(ids(edit.walls));
  const old = new Set(ids(before));
  expect(edit.retired.sort()).toEqual(
    ids(before)
      .filter((id) => !now.has(id))
      .sort(),
  );
  expect(edit.minted.sort()).toEqual(
    ids(edit.walls)
      .filter((id) => !old.has(id))
      .sort(),
  );
}

/** Sending the edit's ids keeps every surviving id on the server; only the client's new ids are re-minted. */
function expectServerKeeps(
  polygon: readonly Vec2[],
  walls: readonly RoomWall[],
  edit: WallTopologyEdit,
) {
  const result = reconcileWallIds(polygon, walls, edit.polygon, ids(edit.walls), counter('srv'));
  const minted = new Set(edit.minted);
  result.walls.forEach((wall, i) => {
    const sent = edit.walls[i]!.id;
    if (minted.has(sent)) expect(wall.id).toMatch(/^srv/);
    else expect(wall.id).toBe(sent);
  });
  expect(result.retired.sort()).toEqual([...edit.retired].sort());
}

describe('wall topology edits (property tests)', () => {
  const runs = 200;

  it('split: the part with the original start keeps the id, the rest is new, other walls are untouched', () => {
    const next = random(1);
    for (let run = 0; run < runs; run++) {
      const { polygon, walls } = randomRoom(next, counter(`r${run}-`));
      const i = Math.floor(next() * polygon.length);
      const [a, b] = edgeOf(polygon, i) as [Vec2, Vec2];
      const t = 0.1 + next() * 0.8;
      const point: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const edit = splitWall(polygon, walls, i, point, counter('new'));
      expectWellFormed(edit, walls);
      expect(edit.retired).toEqual([]);
      expect(edit.minted).toHaveLength(1);
      expect(edgeById(edit.polygon, edit.walls, walls[i]!.id)).toEqual([a, point]);
      expect(edgeById(edit.polygon, edit.walls, edit.minted[0]!)).toEqual([point, b]);
      walls.forEach((wall, k) => {
        if (k !== i)
          expect(edgeById(edit.polygon, edit.walls, wall.id)).toEqual(edgeOf(polygon, k));
      });
      expectServerKeeps(polygon, walls, edit);
      // Without ids the count changes, so only untouched edges keep theirs: the split wall loses its id.
      const blind = reconcileWallIds(polygon, walls, edit.polygon, undefined, counter('srv'));
      expect(blind.retired).toEqual([walls[i]!.id]);
    }
  });

  it('insert vertex is a split', () => {
    expect(insertVertex).toBe(splitWall);
  });

  it('delete vertex: the merged wall keeps the id of the wall before the corner; the next id is retired', () => {
    const next = random(2);
    for (let run = 0; run < runs; run++) {
      const { polygon, walls } = randomRoom(next, counter(`r${run}-`));
      const n = polygon.length;
      const v = Math.floor(next() * n);
      const before = (v - 1 + n) % n;
      const edit = deleteVertex(polygon, walls, v);
      expectWellFormed(edit, walls);
      expect(edit.retired).toEqual([walls[v]!.id]);
      expect(edgeById(edit.polygon, edit.walls, walls[before]!.id)).toEqual([
        polygon[before],
        polygon[(v + 1) % n],
      ]);
      walls.forEach((wall, k) => {
        if (k !== v && k !== before)
          expect(edgeById(edit.polygon, edit.walls, wall.id)).toEqual(edgeOf(polygon, k));
      });
      expectServerKeeps(polygon, walls, edit);
    }
  });

  it('collapse edge: its id is retired and both neighbours keep theirs', () => {
    const next = random(3);
    for (let run = 0; run < runs; run++) {
      const { polygon, walls } = randomRoom(next, counter(`r${run}-`));
      const n = polygon.length;
      const i = Math.floor(next() * n);
      const edit = collapseWall(polygon, walls, i);
      expectWellFormed(edit, walls);
      expect(edit.retired).toEqual([walls[i]!.id]);
      const [a, b] = edgeOf(polygon, i) as [Vec2, Vec2];
      const corner: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const prev = (i - 1 + n) % n;
      const after = (i + 1) % n;
      expect(edgeById(edit.polygon, edit.walls, walls[prev]!.id)).toEqual([polygon[prev], corner]);
      expect(edgeById(edit.polygon, edit.walls, walls[after]!.id)).toEqual([
        corner,
        polygon[(i + 2) % n],
      ]);
      walls.forEach((wall, k) => {
        if (k !== i && k !== prev && k !== after)
          expect(edgeById(edit.polygon, edit.walls, wall.id)).toEqual(edgeOf(polygon, k));
      });
      expectServerKeeps(polygon, walls, edit);
    }
  });

  it('refuses edits that would leave fewer than three corners or name no edge', () => {
    const triangle: Vec2[] = [
      [0, 0],
      [3, 0],
      [0, 3],
    ];
    const walls = mintWallIds(3, counter());
    expect(() => deleteVertex(triangle, walls, 0)).toThrow(RangeError);
    expect(() => collapseWall(triangle, walls, 0)).toThrow(RangeError);
    expect(() => splitWall(triangle, walls, 3, [1, 1])).toThrow(RangeError);
    expect(() => splitWall(triangle, walls.slice(1), 0, [1, 0])).toThrow(RangeError);
  });
});

describe('resolveWall', () => {
  const interior: RoomStructure = {
    id: 'iw',
    kind: 'WALL',
    shape: 'RECT',
    x: 2,
    z: 1.5,
    width: 2,
    depth: 0.1,
    rotationY: 0,
  };
  const column: RoomStructure = { ...interior, id: 'col', kind: 'COLUMN', width: 0.4, depth: 0.4 };
  const room = { floorPolygon: rect, walls: rectWalls, structures: [column, interior] };

  it('resolves a room wall id to its edge', () => {
    expect(resolveWall(room, { wallId: 'N' })).toEqual({ index: 2, segment: wallsOf(rect)[2] });
    expect(resolveWall(room, { wallId: 'gone' })).toBeNull();
    expect(resolveWall({ ...room, walls: undefined }, { wallId: 'N' })).toBeNull();
  });

  it('resolves an interior wall side: A is interiorWallFaces[0], B is [1]', () => {
    const [a, b] = interiorWallFaces(interior, 0);
    expect(resolveWall(room, { structureId: 'iw', side: 'A' })).toEqual({
      index: a.index,
      segment: a,
    });
    expect(resolveWall(room, { structureId: 'iw', side: 'B' })).toEqual({
      index: b.index,
      segment: b,
    });
    expect(resolveWall(room, { structureId: 'col', side: 'A' })).toBeNull();
    expect(resolveWall(room, { structureId: 'gone', side: 'A' })).toBeNull();
  });

  it('a rotation that swaps the faces swaps the sides, so references must be re-validated', () => {
    const before = resolveWall(room, { structureId: 'iw', side: 'A' })!.segment;
    const turned = { ...room, structures: [column, { ...interior, rotationY: Math.PI }] };
    const after = resolveWall(turned, { structureId: 'iw', side: 'B' })!.segment;
    expect(after.inwardNormal[0]).toBeCloseTo(before.inwardNormal[0]);
    expect(after.inwardNormal[1]).toBeCloseTo(before.inwardNormal[1]);
    const sameSide = resolveWall(turned, { structureId: 'iw', side: 'A' })!.segment;
    expect(sameSide.inwardNormal[1]).toBeCloseTo(-before.inwardNormal[1]);
  });
});

describe('facedWall', () => {
  // 3 m from x = 1 to x = 4 at z = 2, 10 cm thick; side A looks to +z.
  const wall = { id: 's', kind: 'WALL' as const, shape: 'RECT' as const, x: 2.5, z: 2, width: 3, depth: 0.1, rotationY: 0 };
  const room = { floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]] as [number, number][], walls: [{ id: 'S' }, { id: 'E' }, { id: 'N' }, { id: 'W' }], structures: [wall] };
  const near = (p: readonly number[], q: readonly number[]) => p.forEach((v, i) => expect(v).toBeCloseTo(q[i]!, 9));
  it('a wall of the room and side A run from the left to the right already', () => {
    for (const ref of [{ wallId: 'S' }, { wallId: 'E' }, { wallId: 'N' }, { wallId: 'W' }, { structureId: 's', side: 'A' as const }]) {
      const faced = facedWall(room, ref)!;
      expect(faced.segment).toEqual(resolveWall(room, ref)!.segment);
      expect(faced.alongOf(0.7)).toBe(0.7);
    }
  });
  it('side B begins at the other end: its left is the right of side A', () => {
    const { segment, alongOf } = facedWall(room, { structureId: 's', side: 'B' })!;
    near(segment.start, [4, 1.95]);
    near(segment.end, [1, 1.95]);
    near(segment.dir, [-1, 0]);
    near(segment.inwardNormal, [0, -1]);
    expect(segment.length).toBe(3);
    // Stored 0.7 m along the wall from x = 1, so at x = 1.7: 2.3 m from the left of whoever stands in front of B.
    expect(alongOf(0.7)).toBeCloseTo(2.3, 12);
  });
  it('a point stored along resolveWall is the same point of the room, also on a turned wall', () => {
    for (const rotationY of [0, 0.4, Math.PI / 2, 2.5, -1.2]) for (const side of ['A', 'B'] as const) {
      const turned = { ...room, structures: [{ ...wall, rotationY }] }, ref = { structureId: 's', side }, stored = resolveWall(turned, ref)!.segment, { segment, alongOf } = facedWall(turned, ref)!;
      const at = (s: typeof stored, t: number) => [s.start[0] + s.dir[0] * t, s.start[1] + s.dir[1] * t];
      near(at(segment, alongOf(0.7)), at(stored, 0.7));
      // The right hand of someone who looks at the face from in front of it.
      near(segment.dir, [segment.inwardNormal[1], -segment.inwardNormal[0]]);
    }
  });
  it('is null when the wall is gone', () => {
    expect(facedWall(room, { wallId: 'gone' })).toBeNull();
    expect(facedWall(room, { structureId: 'gone', side: 'B' })).toBeNull();
  });
});

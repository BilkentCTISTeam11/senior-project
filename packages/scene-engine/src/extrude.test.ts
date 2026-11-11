import { describe, expect, it } from 'vitest';
import { type RoomDocument, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import {
  baseboardGeometry,
  baseboardStrips,
  CEILING_EDGE_THICKNESS,
  DEFAULT_BASEBOARD_THICKNESS,
  extrudeRoom,
  WALL_THICKNESS,
} from './extrude';
import { offsetPolygon } from './offset';
import { pointInPolygon, polygonArea, wallsOf } from './polygon';

/** Sum of a mesh's triangle areas in 3D — used to check a wall face's cut-out size, not just its winding. */
function meshArea(mesh: { positions: Float32Array; indices: Uint32Array }): number {
  const p = (i: number): [number, number, number] => [
    mesh.positions[i * 3]!,
    mesh.positions[i * 3 + 1]!,
    mesh.positions[i * 3 + 2]!,
  ];
  let area = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [ax, ay, az] = p(mesh.indices[t]!);
    const [bx, by, bz] = p(mesh.indices[t + 1]!);
    const [cx, cy, cz] = p(mesh.indices[t + 2]!);
    const ux = bx - ax,
      uy = by - ay,
      uz = bz - az;
    const vx = cx - ax,
      vy = cy - ay,
      vz = cz - az;
    const crossX = uy * vz - uz * vy;
    const crossY = uz * vx - ux * vz;
    const crossZ = ux * vy - uy * vx;
    area += Math.hypot(crossX, crossY, crossZ) / 2;
  }
  return area;
}

function expectWindingMatchesNormals(mesh: {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}) {
  const { positions, normals, indices } = mesh;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]! * 3;
    const b = indices[t + 1]! * 3;
    const c = indices[t + 2]! * 3;
    const ux = positions[b]! - positions[a]!;
    const uy = positions[b + 1]! - positions[a + 1]!;
    const uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!;
    const vy = positions[c + 1]! - positions[a + 1]!;
    const vz = positions[c + 2]! - positions[a + 2]!;
    const facing =
      (uy * vz - uz * vy) * normals[a]! +
      (uz * vx - ux * vz) * normals[a + 1]! +
      (ux * vy - uy * vx) * normals[a + 2]!;
    expect(facing).toBeGreaterThan(0);
  }
}

const rectangle: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];
const lShape: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 3],
  [3, 3],
  [3, 5],
  [0, 5],
];

function room(floorPolygon: Vec2[]): Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'> {
  return { floorPolygon, ceilingHeight: 2.7 };
}

function vertex(mesh: Float32Array, index: number): Vec2 {
  return [mesh[index * 3]!, mesh[index * 3 + 2]!];
}

describe('extrudeRoom wall body', () => {
  it.each([[rectangle], [lShape]])(
    'keeps inner faces and emits connected outward faces for %#',
    (poly) => {
    const geometry = extrudeRoom(room(poly));
    const walls = wallsOf(poly);

    for (const wall of geometry.walls) {
      const source = walls[wall.wallIndex]!;
      expect(wall.positions).toEqual(
        new Float32Array([
        source.start[0],
        0,
        source.start[1],
        source.end[0],
        0,
        source.end[1],
        source.end[0],
        2.7,
        source.end[1],
        source.start[0],
        2.7,
        source.start[1],
        ]),
      );
      expect(wall.normals).toEqual(
        new Float32Array([
        source.inwardNormal[0],
        0,
        source.inwardNormal[1],
        source.inwardNormal[0],
        0,
        source.inwardNormal[1],
        source.inwardNormal[0],
        0,
        source.inwardNormal[1],
        source.inwardNormal[0],
        0,
        source.inwardNormal[1],
        ]),
      );

      for (const point of [vertex(wall.outer.positions, 0), vertex(wall.outer.positions, 1)]) {
        const signedDistance =
          (point[0] - source.start[0]) * -source.inwardNormal[0] +
          (point[1] - source.start[1]) * -source.inwardNormal[1];
        expect(signedDistance).toBeCloseTo(WALL_THICKNESS, 6);
      }
      expect(Array.from(wall.outer.normals)).toEqual([
        -source.inwardNormal[0],
        0,
        -source.inwardNormal[1],
        -source.inwardNormal[0],
        0,
        -source.inwardNormal[1],
        -source.inwardNormal[0],
        0,
        -source.inwardNormal[1],
        -source.inwardNormal[0],
        0,
        -source.inwardNormal[1],
      ]);
      expect(Array.from(wall.cap.normals)).toEqual([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
    }

    for (let i = 0; i < geometry.walls.length; i++) {
      const current = geometry.walls[i]!;
      const following = geometry.walls[(i + 1) % geometry.walls.length]!;
      const corner = geometry.corners.find((c) => c.nextWall === following.wallIndex);
      if (!corner) {
        // A concave corner stays mitred inside the two walls, which share the outer vertex.
        expect(vertex(current.outer.positions, 1)).toEqual(vertex(following.outer.positions, 0));
      } else {
        // A convex corner: both walls stop square, and the corner block joins their outer faces.
        expect(vertex(corner.prev.positions, 1)).toEqual(vertex(current.outer.positions, 1));
        expect(vertex(corner.next.positions, 2)).toEqual(vertex(following.outer.positions, 0));
      }
    }
    },
  );

  it('gives each rectangular cap a square-ended strip: the corner blocks are separate', () => {
    const wall = extrudeRoom(room(rectangle)).walls[0]!;
    const [a, b, c, d] = [0, 1, 2, 3].map((index) => vertex(wall.cap.positions, index));
    const triangleArea = (p: Vec2, q: Vec2, r: Vec2) =>
      Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / 2;
    expect(triangleArea(a, b, c) + triangleArea(a, c, d)).toBeCloseTo(wall.length * WALL_THICKNESS);
  });
});

describe('extrudeRoom face winding', () => {
  /** Geometric normal of a mesh's first triangle (right-hand rule on its index order). */
  function windingNormal(mesh: { positions: Float32Array; indices: Uint32Array }): number[] {
    const point = (k: number) => [0, 1, 2].map((axis) => mesh.positions[mesh.indices[k]! * 3 + axis]!);
    const [a, b, c] = [point(0), point(1), point(2)] as [number[], number[], number[]];
    const u = b.map((value, i) => value - a[i]!);
    const v = c.map((value, i) => value - a[i]!);
    return [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  }
  const facing = (declared: ArrayLike<number>, geometric: number[]) =>
    declared[0]! * geometric[0]! + declared[1]! * geometric[1]! + declared[2]! * geometric[2]!;

  it.each([[rectangle], [lShape]])(
    'front faces point the way the declared normals say: the inner face into the room, the outer face and the cap out',
    (polygon) => {
      // A double-sided wall material flips its shading normal on back faces, so a backwards inner
      // quad makes lamps and the sun light the wall from behind.
      for (const wall of extrudeRoom(room(polygon)).walls) {
        expect(facing(wall.normals, windingNormal(wall))).toBeGreaterThan(0);
        expect(facing(wall.outer.normals, windingNormal(wall.outer))).toBeGreaterThan(0);
        expect(facing(wall.cap.normals, windingNormal(wall.cap))).toBeGreaterThan(0);
        expect(facing(wall.startCap.normals, windingNormal(wall.startCap))).toBeGreaterThan(0);
        expect(facing(wall.endCap.normals, windingNormal(wall.endCap))).toBeGreaterThan(0);
      }
    },
  );
});

describe('extrudeRoom wall ends', () => {
  const directionOf = (mesh: { normals: Float32Array }) => [mesh.normals[0]!, mesh.normals[2]!];

  it.each([[rectangle], [lShape]])(
    'closes each wall with a cross-section that faces away from the body, along the wall',
    (polygon) => {
      const walls = wallsOf(polygon);
      for (const wall of extrudeRoom(room(polygon)).walls) {
        const dir = walls[wall.wallIndex]!.dir;
        const [ex, ez] = directionOf(wall.endCap);
        const [sx, sz] = directionOf(wall.startCap);
        // Mitre planes are not square to the wall, so "along" is a positive component, not parallel.
        expect(ex! * dir[0] + ez! * dir[1]).toBeGreaterThan(0.3);
        expect(sx! * dir[0] + sz! * dir[1]).toBeLessThan(-0.3);
      }
    },
  );

  it.each([[rectangle], [lShape]])(
    'shares the end plane of two walls at a concave corner, so it closes with no gap',
    (polygon) => {
      const { walls, corners: blocks } = extrudeRoom(room(polygon));
      const corners = (mesh: { positions: Float32Array }) =>
        Array.from({ length: 4 }, (_, i) =>
          [0, 1, 2].map((axis) => Math.round(mesh.positions[i * 3 + axis]! * 1e5)).join(','),
        ).sort();
      walls.forEach((wall, i) => {
        const next = walls[(i + 1) % walls.length]!;
        if (blocks.some((block) => block.nextWall === next.wallIndex)) return; // convex: has a block
        expect(corners(wall.endCap)).toEqual(corners(next.startCap));
      });
    },
  );
});

describe('extrudeRoom corner blocks', () => {
  const topTriangleArea = (mesh: { positions: Float32Array }) => {
    const p = (i: number): Vec2 => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 2]!];
    const [a, b, c] = [p(0), p(1), p(2)];
    return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  };
  const quadArea = (mesh: { positions: Float32Array }) => {
    const p = (i: number): Vec2 => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 2]!];
    const shoelace = (pts: Vec2[]) =>
      Math.abs(pts.reduce((sum, [x1, z1], i) => {
        const [x2, z2] = pts[(i + 1) % pts.length]!;
        return sum + x1 * z2 - x2 * z1;
      }, 0)) / 2;
    return shoelace([p(0), p(1), p(2), p(3)]);
  };

  it('has one block per convex corner only', () => {
    expect(extrudeRoom(room(rectangle)).corners).toHaveLength(4);
    // The L-shape has one concave corner, at (3, 3).
    const l = extrudeRoom(room(lShape)).corners;
    expect(l).toHaveLength(5);
    expect(l.some((corner) => corner.vertexIndex === 3)).toBe(false);
    for (const corner of extrudeRoom(room(rectangle)).corners)
      expect(corner.prevWall).toBe((corner.nextWall + 3) % 4);
  });

  it.each([[rectangle], [lShape]])(
    'the wall tops and corner blocks add up to exactly the ring around the room (no gap, no overlap) for %#',
    (polygon) => {
      const geometry = extrudeRoom(room(polygon));
      const ringArea = polygonArea(offsetPolygon(polygon, WALL_THICKNESS)) - polygonArea(polygon);
      const tops =
        geometry.walls.reduce((sum, wall) => sum + quadArea(wall.cap), 0) +
        geometry.corners.reduce(
          (sum, corner) => sum + topTriangleArea(corner.prev) + topTriangleArea(corner.next),
          0,
        );
      expect(tops).toBeCloseTo(ringArea, 4);
    },
  );

  it.each([[rectangle], [lShape]])(
    'every corner half keeps to the outer plane of the wall it continues, at the wall thickness for %#',
    (polygon) => {
      const walls = wallsOf(polygon);
      for (const corner of extrudeRoom(room(polygon)).corners) {
        for (const [half, wallIndex] of [
          [corner.prev, corner.prevWall],
          [corner.next, corner.nextWall],
        ] as const) {
          const wall = walls[wallIndex]!;
          // Vertices 3 and 4 are the bottom of the outer face (b, c): both on the wall's outer plane.
          for (const index of [3, 4]) {
            const [x, z] = vertex(half.positions, index);
            const distance =
              (x - wall.start[0]) * -wall.inwardNormal[0] + (z - wall.start[1]) * -wall.inwardNormal[1];
            expect(distance).toBeCloseTo(WALL_THICKNESS, 6);
          }
        }
      }
    },
  );

  it.each([[rectangle], [lShape]])('winds every corner triangle toward its declared normal for %#', (polygon) => {
    for (const corner of extrudeRoom(room(polygon)).corners) {
      for (const half of [corner.prev, corner.next]) {
        for (let t = 0; t < half.indices.length; t += 3) {
          const point = (k: number) =>
            [0, 1, 2].map((axis) => half.positions[half.indices[t + k]! * 3 + axis]!);
          const [a, b, c] = [point(0), point(1), point(2)] as [number[], number[], number[]];
          const u = b.map((value, i) => value - a[i]!);
          const v = c.map((value, i) => value - a[i]!);
          const geometric = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
          const i0 = half.indices[t]! * 3;
          const declared = [half.normals[i0]!, half.normals[i0 + 1]!, half.normals[i0 + 2]!];
          expect(declared[0]! * geometric[0]! + declared[1]! * geometric[1]! + declared[2]! * geometric[2]!).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('extrudeRoom door/window cut-outs', () => {
  function roomWith(
    openings: RoomOpening[],
  ): Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'openings'> {
    return { floorPolygon: rectangle, ceilingHeight: 2.7, openings };
  }
  const door: RoomOpening = {
    id: 'door-1',
    wallIndex: 0,
    type: 'DOOR',
    width: 0.9,
    height: 2.1,
    sillHeight: 0,
    offset: 1,
    swing: 'NONE',
  };
  const windowOpening: RoomOpening = {
    id: 'window-1',
    wallIndex: 0,
    type: 'WINDOW',
    width: 1.2,
    height: 1.2,
    sillHeight: 0.9,
    offset: 2.5,
    swing: 'NONE',
  };

  it('cuts the opening area out of both the inner and outer face, leaving the rest solid', () => {
    const wall0 = extrudeRoom(roomWith([door])).walls[0]!;
    const fullFaceArea = wall0.length * 2.7;
    expect(meshArea(wall0)).toBeCloseTo(fullFaceArea - door.width * door.height, 5);
    expect(meshArea(wall0.outer)).toBeCloseTo(fullFaceArea - door.width * door.height, 5);
  });

  it('keeps the solid strip between stacked apertures on both faces', () => {
    const lower = { ...door, width: 0.8, height: 0.7, sillHeight: 0.2 };
    const upper = { ...lower, id: 'upper', sillHeight: 1.6 };
    const wall = extrudeRoom(roomWith([lower, upper])).walls[0]!;
    expect(meshArea(wall)).toBeCloseTo(wall.length * 2.7 - 2 * 0.8 * 0.7, 5);
    expect(meshArea(wall.outer)).toBeCloseTo(wall.length * 2.7 - 2 * 0.8 * 0.7, 5);
    expect(meshArea(wall.reveals)).toBeCloseTo(2 * (2 * 0.7 + 2 * 0.8) * 0.1, 5);
  });

  it('stacked apertures (2-D grid path): valid indices, no NaN, opposite face normals, winding matches, solid stays merged', () => {
    const lower = { ...door, width: 0.8, height: 0.7, sillHeight: 0.2 };
    const upper = { ...lower, id: 'upper', sillHeight: 1.6 };
    const wall = extrudeRoom(roomWith([lower, upper])).walls[0]!;
    for (const mesh of [wall, wall.outer, wall.reveals]) {
      const vertexCount = mesh.positions.length / 3;
      expect(mesh.positions.every(Number.isFinite)).toBe(true);
      expect(mesh.normals.every(Number.isFinite)).toBe(true);
      expect(mesh.uvs.every(Number.isFinite)).toBe(true);
      expect(mesh.normals.length).toBe(mesh.positions.length);
      expect(mesh.indices.length % 3).toBe(0);
      expect(mesh.indices.every((i) => i < vertexCount)).toBe(true);
      expectWindingMatchesNormals(mesh);
    }
    // Inner and outer faces look in opposite directions (wall 0 runs along +x, the room lies on +z).
    expect(new Set(Array.from({ length: wall.normals.length / 3 }, (_, i) => wall.normals[i * 3 + 2]!.toFixed(3)))).toEqual(new Set(['1.000']));
    expect(new Set(Array.from({ length: wall.outer.normals.length / 3 }, (_, i) => wall.outer.normals[i * 3 + 2]!.toFixed(3)))).toEqual(new Set(['-1.000']));
    // Solid cells of one column are one quad: of the 9 columns/rows grid cells only the 4 cut ones are missing; the left strip, the
    // right strip and the three bands (below, between, above) of the aperture column are 5 quads, 10 triangles.
    expect(wall.indices.length / 3).toBe(10);
    // An aperture reaching the ceiling removes the cap over its span.
    const tall = { ...upper, sillHeight: 2.0, height: 0.7 };
    const capped = extrudeRoom(roomWith([lower, tall])).walls[0]!;
    expect(meshArea(capped.cap)).toBeCloseTo((capped.length - 0.8) * WALL_THICKNESS, 5);
  });

  it('leaves walls without an opening exactly as solid as before (no `openings` at all, or an empty array)', () => {
    const noField = extrudeRoom(room(rectangle)).walls[0]!;
    const emptyField = extrudeRoom(roomWith([])).walls[0]!;
    for (const wall of [noField, emptyField]) {
      expect(meshArea(wall)).toBeCloseTo(wall.length * 2.7, 5);
      expect(wall.reveals.indices.length).toBe(0);
    }
  });

  it("does not touch a different wall's face", () => {
    const wall2 = extrudeRoom(roomWith([door])).walls[2]!;
    expect(meshArea(wall2)).toBeCloseTo(wall2.length * 2.7, 5);
    expect(wall2.reveals.indices.length).toBe(0);
  });

  it('cuts a door (sill at the floor) with three reveal faces: two jambs and a head, no sill', () => {
    const wall0 = extrudeRoom(roomWith([door])).walls[0]!;
    const expected = 2 * (door.height * WALL_THICKNESS) + door.width * WALL_THICKNESS;
    expect(meshArea(wall0.reveals)).toBeCloseTo(expected, 5);
  });

  it('cuts a window (raised sill) with four reveal faces: two jambs, a head, and a sill', () => {
    const wall0 = extrudeRoom(roomWith([windowOpening])).walls[0]!;
    const expected =
      2 * (windowOpening.height * WALL_THICKNESS) + 2 * (windowOpening.width * WALL_THICKNESS);
    expect(meshArea(wall0.reveals)).toBeCloseTo(expected, 5);
  });

  it('cuts two non-overlapping openings on the same wall independently', () => {
    const wall0 = extrudeRoom(roomWith([door, windowOpening])).walls[0]!;
    const fullFaceArea = wall0.length * 2.7;
    const cutArea = door.width * door.height + windowOpening.width * windowOpening.height;
    expect(meshArea(wall0)).toBeCloseTo(fullFaceArea - cutArea, 5);
    expect(meshArea(wall0.outer)).toBeCloseTo(fullFaceArea - cutArea, 5);
  });

  it('every partial inner/outer/reveal triangle still winds toward its declared normal', () => {
    for (const wall of extrudeRoom(roomWith([door, windowOpening])).walls) {
      for (const mesh of [wall, wall.outer, wall.reveals]) {
        for (let t = 0; t < mesh.indices.length; t += 3) {
          const point = (k: number) =>
            [0, 1, 2].map((axis) => mesh.positions[mesh.indices[t + k]! * 3 + axis]!);
          const [a, b, c] = [point(0), point(1), point(2)] as [number[], number[], number[]];
          const u = b.map((value, i) => value - a[i]!);
          const v = c.map((value, i) => value - a[i]!);
          const geometric = [
            u[1]! * v[2]! - u[2]! * v[1]!,
            u[2]! * v[0]! - u[0]! * v[2]!,
            u[0]! * v[1]! - u[1]! * v[0]!,
          ];
          const i0 = mesh.indices[t]! * 3;
          const declared = [mesh.normals[i0]!, mesh.normals[i0 + 1]!, mesh.normals[i0 + 2]!];
          expect(
            declared[0]! * geometric[0]! + declared[1]! * geometric[1]! + declared[2]! * geometric[2]!,
          ).toBeGreaterThan(0);
        }
      }
    }
  });

  it('a door spanning a wall end to end leaves nothing solid on that wall (or its reveals unbalanced)', () => {
    const wide: RoomOpening = { ...door, width: 4, offset: 0, height: 2.7, sillHeight: 0 };
    const wall0 = extrudeRoom(roomWith([wide])).walls[0]!;
    expect(meshArea(wall0)).toBeCloseTo(0, 5);
    expect(meshArea(wall0.outer)).toBeCloseTo(0, 5);
  });

  it('a whole-wall passage (P3-2f) leaves only the lintel strip on that wall and the other walls intact', () => {
    const passage: RoomOpening = {
      id: 'passage-1',
      wallIndex: 0,
      type: 'OPENING',
      kind: 'PASSAGE',
      width: 4,
      height: 2.7 - 0.05,
      sillHeight: 0,
      offset: 0,
      swing: 'NONE',
    };
    const walls = extrudeRoom(roomWith([passage])).walls;
    expect(meshArea(walls[0]!)).toBeCloseTo(walls[0]!.length * 0.05, 5);
    expect(meshArea(walls[0]!.outer)).toBeCloseTo(walls[0]!.length * 0.05, 5);
    for (const wall of walls.slice(1)) expect(meshArea(wall)).toBeCloseTo(wall.length * 2.7, 5);
  });
});

describe('baseboardStrips (§13)', () => {
  const height = 0.1;
  const thickness = DEFAULT_BASEBOARD_THICKNESS;
  const runArea = (length: number) => length * height + length * thickness;
  const cappedRunArea = (length: number) => runArea(length) + 2 * thickness * height;
  function roomWith(
    openings: RoomOpening[],
  ): Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'openings'> {
    return { floorPolygon: rectangle, ceilingHeight: 2.7, openings };
  }
  const door: RoomOpening = {
    id: 'door-1',
    wallIndex: 0,
    type: 'DOOR',
    width: 0.9,
    height: 2.1,
    sillHeight: 0,
    offset: 1,
    swing: 'NONE',
  };
  const windowOpening: RoomOpening = {
    id: 'window-1',
    wallIndex: 0,
    type: 'WINDOW',
    width: 1.2,
    height: 1.2,
    sillHeight: 0.9,
    offset: 2.5,
    swing: 'NONE',
  };

  it('covers a plain rectangular room with square-ended strips and no posts', () => {
    const { strips, corners } = baseboardGeometry(room(rectangle), height);
    const walls = wallsOf(rectangle);
    expect(strips).toHaveLength(walls.length);
    expect(corners).toHaveLength(0);
    for (const wall of walls) {
      const strip = strips.find((s) => s.wallIndex === wall.index)!;
      expect(strip).toBeDefined();
      expect(meshArea(strip.mesh)).toBeCloseTo(cappedRunArea(wall.length), 5);
    }
  });

  it.each([0.008, DEFAULT_BASEBOARD_THICKNESS, 0.03])('places the front face %s m inward from the wall', (depth) => {
    const wall = wallsOf(rectangle)[0]!;
    const strip = baseboardStrips(room(rectangle), height, depth).find(
      (candidate) => candidate.wallIndex === wall.index,
    )!;
    const { positions, normals } = strip.mesh;
    let frontVertices = 0;
    for (let i = 0; i < positions.length; i += 3) {
      const facingInward =
        normals[i]! * wall.inwardNormal[0] + normals[i + 2]! * wall.inwardNormal[1];
      if (facingInward < 0.99) continue;
      const inwardDepth =
        (positions[i]! - wall.start[0]) * wall.inwardNormal[0] +
        (positions[i + 2]! - wall.start[1]) * wall.inwardNormal[1];
      expect(inwardDepth).toBeCloseTo(depth, 5);
      frontVertices++;
    }
    expect(frontVertices).toBeGreaterThan(0);
  });

  it('covers an L-shaped room the same way, wall by wall', () => {
    const { strips, corners } = baseboardGeometry(room(lShape), height);
    const walls = wallsOf(lShape);
    expect(strips).toHaveLength(walls.length);
    expect(corners.map((corner) => corner.vertexIndex)).toEqual([3]);
    const totalLength = walls.reduce((sum, wall) => sum + wall.length, 0);
    const totalExpected = totalLength * (height + thickness) + walls.length * 2 * thickness * height;
    const totalActual = strips.reduce((sum, s) => sum + meshArea(s.mesh), 0);
    expect(totalActual).toBeCloseTo(totalExpected, 5);
  });

  it.each([0.008, 0.015, 0.03])('runs convex strips to the vertex and fills the reflex notch with a post at %s m', (depth) => {
    const { strips, corners } = baseboardGeometry(room(lShape), height, depth);
    const walls = wallsOf(lShape);
    expect(corners.map((corner) => corner.vertexIndex)).toEqual([3]);
    for (const corner of [3, 1]) {
      const previous = walls[(corner - 1 + walls.length) % walls.length]!;
      const next = walls[corner]!;
      const before = strips.find((s) => s.wallIndex === previous.index)!.mesh;
      const after = strips.find((s) => s.wallIndex === next.index)!.mesh;
      const beforeEnd = vertex(before.positions, 12);
      const afterStart = vertex(after.positions, 8);
      for (const actual of [beforeEnd, afterStart]) {
        expect(actual[0]).toBeCloseTo(lShape[corner]![0], 5);
        expect(actual[1]).toBeCloseTo(lShape[corner]![1], 5);
      }
      if (corner === 3) {
        const post = corners[0]!.mesh;
        expect(post.positions.length / 3).toBe(24); // four sides, top, bottom
        expect(post.indices.length).toBe(36);
        const xs = Array.from(post.positions.filter((_, i) => i % 3 === 0));
        const ys = Array.from(post.positions.filter((_, i) => i % 3 === 1));
        const zs = Array.from(post.positions.filter((_, i) => i % 3 === 2));
        expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(depth, 5);
        expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(depth, 5);
        expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(height, 5);
        expect(Math.max(...xs)).toBeCloseTo(beforeEnd[0], 5);
        expect(Math.max(...zs)).toBeCloseTo(afterStart[1], 5);
        expectWindingMatchesNormals(post);
      } else {
        // At this ordinary corner the two strip footprints overlap in exactly one depth-square.
        const beforeXs = Array.from(before.positions.filter((_, i) => i % 3 === 0));
        const beforeZs = Array.from(before.positions.filter((_, i) => i % 3 === 2));
        const afterXs = Array.from(after.positions.filter((_, i) => i % 3 === 0));
        const afterZs = Array.from(after.positions.filter((_, i) => i % 3 === 2));
        expect(Math.min(Math.max(...beforeXs), Math.max(...afterXs)) -
          Math.max(Math.min(...beforeXs), Math.min(...afterXs))).toBeCloseTo(depth, 5);
        expect(Math.min(Math.max(...beforeZs), Math.max(...afterZs)) -
          Math.max(Math.min(...beforeZs), Math.min(...afterZs))).toBeCloseTo(depth, 5);
      }
    }
    for (const strip of strips) expectWindingMatchesNormals(strip.mesh);
  });

  it.each([0.008, 0.015, 0.03])('keeps the reflex post disjoint from every L-room strip at %s m', (depth) => {
    const { strips, corners } = baseboardGeometry(room(lShape), height, depth);
    const pieces = [
      corners[0]!.mesh,
      ...strips.map((strip) => strip.mesh),
    ].map((mesh) => {
      const xs = Array.from(mesh.positions.filter((_, i) => i % 3 === 0));
      const zs = Array.from(mesh.positions.filter((_, i) => i % 3 === 2));
      return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
    });
    for (const b of pieces.slice(1)) {
      const a = pieces[0]!;
      const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
      const overlapZ = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
      expect(Math.min(overlapX, overlapZ)).toBeLessThan(1e-6);
    }
  });

  it.each([0.008, 0.015, 0.03])('closes every L-room strip with outward caps at %s m', (depth) => {
    const strips = baseboardStrips(room(lShape), height, depth);
    const walls = wallsOf(lShape);
    for (const wall of walls) {
      const mesh = strips.find((strip) => strip.wallIndex === wall.index)!.mesh;
      expect(mesh.positions.length / 3).toBe(16); // front, top, start cap, end cap
      for (const value of [...mesh.positions, ...mesh.normals, ...mesh.uvs]) {
        expect(Number.isFinite(value)).toBe(true);
      }
      const startBack = vertex(mesh.positions, 8);
      const startFront = vertex(mesh.positions, 9);
      const endBack = vertex(mesh.positions, 12);
      const endFront = vertex(mesh.positions, 13);
      for (const [actual, expected] of [
        [startBack, wall.start],
        [startFront, [wall.start[0] + wall.inwardNormal[0] * depth, wall.start[1] + wall.inwardNormal[1] * depth]],
        [endBack, wall.end],
        [endFront, [wall.end[0] + wall.inwardNormal[0] * depth, wall.end[1] + wall.inwardNormal[1] * depth]],
      ] as const) {
        expect(actual[0]).toBeCloseTo(expected[0], 5);
        expect(actual[1]).toBeCloseTo(expected[1], 5);
      }
      const startNormalAlongWall = mesh.normals[8 * 3]! * wall.dir[0] + mesh.normals[8 * 3 + 2]! * wall.dir[1];
      const endNormalAlongWall = mesh.normals[12 * 3]! * wall.dir[0] + mesh.normals[12 * 3 + 2]! * wall.dir[1];
      expect(startNormalAlongWall).toBeCloseTo(-1, 5);
      expect(endNormalAlongWall).toBeCloseTo(1, 5);
      for (let i = 0; i < mesh.normals.length; i += 3) {
        const [nx, ny, nz] = [mesh.normals[i]!, mesh.normals[i + 1]!, mesh.normals[i + 2]!];
        const alongWall = nx * wall.dir[0] + nz * wall.dir[1];
        const inward = nx * wall.inwardNormal[0] + nz * wall.inwardNormal[1];
        expect(Math.max(Math.abs(alongWall), Math.abs(inward), Math.abs(ny))).toBeCloseTo(1, 5);
      }
      expectWindingMatchesNormals(mesh);
    }
  });

  it('closes both exposed ends when a door starts at the reflex corner', () => {
    const depth = 0.03;
    const flushDoor: RoomOpening = { ...door, wallIndex: 3, offset: 0 };
    const { strips, corners } = baseboardGeometry({ ...room(lShape), openings: [flushDoor] }, height, depth);
    const walls = wallsOf(lShape);
    const before = strips.find((s) => s.wallIndex === 2)!.mesh;
    const after = strips.find((s) => s.wallIndex === 3)!.mesh;
    expect(corners).toHaveLength(0);
    expect(before.positions.length / 3).toBe(16);
    expect(after.positions.length / 3).toBe(16);
    expect(vertex(before.positions, 12)).toEqual(lShape[3]);
    expect(vertex(before.positions, 13)[0]).toBeCloseTo(lShape[3]![0] + walls[2]!.inwardNormal[0] * depth, 5);
    expect(vertex(before.positions, 13)[1]).toBeCloseTo(lShape[3]![1] + walls[2]!.inwardNormal[1] * depth, 5);
    for (let i = 0; i < 4; i++) {
      const beforeCap = (12 + i) * 3;
      const afterCap = (8 + i) * 3;
      expect(before.normals[beforeCap]).toBeCloseTo(walls[2]!.dir[0], 5);
      expect(before.normals[beforeCap + 2]).toBeCloseTo(walls[2]!.dir[1], 5);
      expect(after.normals[afterCap]).toBeCloseTo(-walls[3]!.dir[0], 5);
      expect(after.normals[afterCap + 2]).toBeCloseTo(-walls[3]!.dir[1], 5);
    }
    for (const strip of strips) expectWindingMatchesNormals(strip.mesh);
  });

  it('cuts a gap at a door (sillHeight 0), leaving the rest of the wall exactly covered', () => {
    const strips = baseboardStrips(roomWith([door]), height);
    const wall0 = wallsOf(rectangle)[0]!;
    const strip0 = strips.find((s) => s.wallIndex === 0)!;
    const expected = runArea(wall0.length - door.width) + 4 * thickness * height;
    expect(meshArea(strip0.mesh)).toBeCloseTo(expected, 5);
  });

  it('does not cut anything under a window (sillHeight > 0)', () => {
    const strips = baseboardStrips(roomWith([windowOpening]), height);
    const wall0 = wallsOf(rectangle)[0]!;
    const strip0 = strips.find((s) => s.wallIndex === 0)!;
    expect(meshArea(strip0.mesh)).toBeCloseTo(cappedRunArea(wall0.length), 5);
  });

  it('splits into two runs around a door in the middle of the wall, covering the rest exactly', () => {
    const midDoor: RoomOpening = { ...door, offset: 1.5, width: 0.9 };
    const strips = baseboardStrips(roomWith([midDoor]), height);
    const wall0 = wallsOf(rectangle)[0]!;
    const strip0 = strips.find((s) => s.wallIndex === 0)!;
    expect(meshArea(strip0.mesh)).toBeCloseTo(
      runArea(wall0.length - midDoor.width) + 4 * thickness * height,
      5,
    );
    expect(strip0.mesh.positions.length / 3).toBe(32); // two runs, each with both caps
    // UV `u` follows metres from the wall start across the cut; the second run does not reset.
    expect(strip0.mesh.uvs[0]).toBeCloseTo(0, 5);
    expect(strip0.mesh.uvs[2]).toBeCloseTo(midDoor.offset, 5);
    expect(strip0.mesh.uvs[32]).toBeCloseTo(midDoor.offset + midDoor.width, 5);
    expect(strip0.mesh.uvs[34]).toBeCloseTo(wall0.length, 5);
    expectWindingMatchesNormals(strip0.mesh);
  });

  it("leaves a different wall's coverage untouched by another wall's door", () => {
    const strips = baseboardStrips(roomWith([door]), height);
    const wall2 = wallsOf(rectangle)[2]!;
    const strip2 = strips.find((s) => s.wallIndex === 2)!;
    expect(meshArea(strip2.mesh)).toBeCloseTo(cappedRunArea(wall2.length), 5);
  });

  it('omits a wall entirely covered by a floor-to-ceiling opening rather than emitting an empty strip', () => {
    const wide: RoomOpening = { ...door, width: 4, offset: 0, height: 2.7, sillHeight: 0 };
    const strips = baseboardStrips(roomWith([wide]), height);
    expect(strips.some((s) => s.wallIndex === 0)).toBe(false);
  });
});

describe('extrudeRoom floor/ceiling slab (§14)', () => {
  it('leaves floor and ceiling exactly as before — unchanged vertex count and height', () => {
    const geometry = extrudeRoom(room(rectangle));
    expect(geometry.floor.positions.length / 3).toBe(rectangle.length);
    for (let i = 0; i < rectangle.length; i++) expect(geometry.floor.positions[i * 3 + 1]).toBe(0);
    expect(geometry.ceiling.positions.length / 3).toBe(rectangle.length);
    for (let i = 0; i < rectangle.length; i++) {
      expect(geometry.ceiling.positions[i * 3 + 1]).toBeCloseTo(2.7, 5);
    }
  });

  it.each([[rectangle], [lShape]])(
    'gives floorBottom the same footprint area as floor, one WALL_THICKNESS below it, for %#',
    (poly) => {
      const geometry = extrudeRoom(room(poly));
      expect(meshArea(geometry.floorBottom)).toBeCloseTo(polygonArea(poly), 5);
      expect(geometry.floorBottom.positions[1]).toBeCloseTo(-WALL_THICKNESS, 6);
    },
  );

  it.each([[rectangle], [lShape]])(
    'gives floorEdge a total area of perimeter × WALL_THICKNESS for %#',
    (poly) => {
      const geometry = extrudeRoom(room(poly));
      const perimeter = wallsOf(poly).reduce((s, w) => s + w.length, 0);
      expect(meshArea(geometry.floorEdge)).toBeCloseTo(perimeter * WALL_THICKNESS, 5);
    },
  );

  it.each([[rectangle], [lShape]])(
    "has no gap or overlap between adjacent walls' floor-edge strips — corners meet exactly for %#",
    (poly) => {
      const geometry = extrudeRoom(room(poly));
      const walls = wallsOf(poly);
      for (let i = 0; i < walls.length; i++) {
        const next = (i + 1) % walls.length;
        // Each wall contributes one quad (4 vertices) to the merged mesh, in order.
        const endOfThis = vertex(geometry.floorEdge.positions, i * 4 + 1);
        const startOfNext = vertex(geometry.floorEdge.positions, next * 4 + 0);
        expect(endOfThis[0]).toBeCloseTo(startOfNext[0], 6);
        expect(endOfThis[1]).toBeCloseTo(startOfNext[1], 6);
      }
    },
  );

  // Task 44: the roof slab is split so each piece fades with what it sits on. The pieces' tops
  // must still cover the wall body's outer footprint exactly — no hole at a corner, no overlap.
  const ROOF_Y = 2.7 + CEILING_EDGE_THICKNESS;
  /** Area of a mesh's horizontal triangles at height `y` (a roof piece's top, without its sides). */
  function topArea(mesh: { positions: Float32Array; indices: Uint32Array }, y: number): number {
    const level = (i: number) => Math.abs(mesh.positions[i * 3 + 1]! - y) < 1e-6;
    const tops: number[] = [];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const tri = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
      if (tri.every(level)) tops.push(...tri);
    }
    return meshArea({ positions: mesh.positions, indices: new Uint32Array(tops) });
  }

  it.each([[rectangle], [lShape]])(
    "tiles the roof's outer footprint with the room part, one band per wall and one square per convex corner, for %#",
    (poly) => {
      const geometry = extrudeRoom(room(poly));
      const outer = offsetPolygon(poly, WALL_THICKNESS);
      expect(geometry.roofBands).toHaveLength(wallsOf(poly).length);
      const total =
        topArea(geometry.ceilingTop, ROOF_Y) +
        geometry.roofBands.reduce((s, b) => s + topArea(b.mesh, ROOF_Y), 0) +
        geometry.corners.reduce((s, c) => s + topArea(c.roof, ROOF_Y), 0);
      expect(total).toBeCloseTo(polygonArea(outer), 5);
      expect(topArea(geometry.ceilingTop, ROOF_Y)).toBeCloseTo(polygonArea(poly), 5);
    },
  );

  it.each([[rectangle], [lShape]])(
    'closes the room part of the roof along every inner wall line, so a faded wall leaves no open edge, for %#',
    (poly) => {
      const geometry = extrudeRoom(room(poly));
      const perimeter = wallsOf(poly).reduce((s, w) => s + w.length, 0);
      const sides = meshArea(geometry.ceilingTop) - topArea(geometry.ceilingTop, ROOF_Y);
      expect(sides).toBeCloseTo(perimeter * CEILING_EDGE_THICKNESS, 5);
    },
  );

  it('gives each wall band an outer edge, two end faces and a face toward the room, and each corner square its two outer edges (rectangle)', () => {
    const geometry = extrudeRoom(room(rectangle));
    for (const band of geometry.roofBands) {
      const wall = wallsOf(rectangle)[band.wallIndex]!;
      // 54-A: the face toward the room stays with the top (ceiling colour); the outer edge and both
      // end faces are `side` (wall colour). Square corners: each runs the wall's own length.
      // 61-G: `mesh` also has the underside at h, the same footprint as the top.
      expect(topArea(band.mesh, 2.7)).toBeCloseTo(topArea(band.mesh, ROOF_Y), 6);
      expect(meshArea(band.mesh) - topArea(band.mesh, ROOF_Y) - topArea(band.mesh, 2.7)).toBeCloseTo(
        wall.length * CEILING_EDGE_THICKNESS,
        5,
      );
      expect(meshArea(band.side)).toBeCloseTo((wall.length + 2 * WALL_THICKNESS) * CEILING_EDGE_THICKNESS, 5);
    }
    expect(geometry.corners).toHaveLength(4);
    for (const corner of geometry.corners) {
      // 61-G: top and underside.
      expect(meshArea(corner.roof)).toBeCloseTo(2 * WALL_THICKNESS * WALL_THICKNESS, 6);
      expect(topArea(corner.roof, 2.7)).toBeCloseTo(WALL_THICKNESS * WALL_THICKNESS, 6);
      expect(meshArea(corner.roofPrevSide)).toBeCloseTo(WALL_THICKNESS * CEILING_EDGE_THICKNESS, 6);
      expect(meshArea(corner.roofNextSide)).toBeCloseTo(WALL_THICKNESS * CEILING_EDGE_THICKNESS, 6);
    }
    // As thick as the floor slab.
    expect(CEILING_EDGE_THICKNESS).toBe(WALL_THICKNESS);
  });

  // Task 57-C: the rim (bands + convex corner pieces) is one continuous ring all round the room,
  // bays and L shapes included: its tops cover exactly the outer polygon minus the room (no gap at a
  // reflex corner, no overlap), and every piece spans exactly [h, h + CEILING_EDGE_THICKNESS].
  const bay: Vec2[] = [
    [0, 0],
    [8, 0],
    [8, 2],
    [9, 2],
    [9, 4],
    [8, 4],
    [8, 6],
    [0, 6],
  ];
  const bigL: Vec2[] = [
    [0, 0],
    [8, 0],
    [8, 3],
    [3, 3],
    [3, 6],
    [0, 6],
  ];
  it.each([
    ['bay', bay],
    ['L', bigL],
    ['small L', lShape],
  ])('57-C: the slab rim is a continuous ring at [h, h + 0.1] round a %s room', (_, poly) => {
    const h = 2.7;
    const geometry = extrudeRoom(room(poly));
    // Each rim piece: one wall's band (top + inner face + outer edge + ends) or one convex
    // corner (top + two outer edges).
    const rimPieces = [
      ...geometry.roofBands.map((b) => [b.mesh, b.side]),
      ...geometry.corners.map((c) => [c.roof, c.roofPrevSide, c.roofNextSide]),
    ];
    const rimTop =
      geometry.roofBands.reduce((s, b) => s + topArea(b.mesh, ROOF_Y), 0) +
      geometry.corners.reduce((s, c) => s + topArea(c.roof, ROOF_Y), 0);
    const ring = polygonArea(offsetPolygon(poly, WALL_THICKNESS)) - polygonArea(poly);
    expect(Math.abs(rimTop - ring)).toBeLessThan(1e-4);
    // Sum = union only if the tops do not overlap; with every top triangle inside the ring (outside
    // the room, inside the outer polygon) and the areas equal, the tops tile the ring with no gap.
    const outer = offsetPolygon(poly, WALL_THICKNESS);
    for (const mesh of [...geometry.roofBands.map((b) => b.mesh), ...geometry.corners.map((c) => c.roof)]) {
      for (let t = 0; t < mesh.indices.length; t += 3) {
        const tri = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
        if (!tri.every((i) => Math.abs(mesh.positions[i * 3 + 1]! - ROOF_Y) < 1e-6)) continue;
        const c: Vec2 = [
          tri.reduce((s, i) => s + mesh.positions[i * 3]!, 0) / 3,
          tri.reduce((s, i) => s + mesh.positions[i * 3 + 2]!, 0) / 3,
        ];
        expect(pointInPolygon(c, poly)).toBe(false);
        expect(pointInPolygon(c, outer)).toBe(true);
      }
    }
    for (const piece of rimPieces) {
      let min = Infinity;
      let max = -Infinity;
      for (const mesh of piece)
        for (let i = 1; i < mesh.positions.length; i += 3) {
          min = Math.min(min, mesh.positions[i]!);
          max = Math.max(max, mesh.positions[i]!);
        }
      expect(min).toBeCloseTo(h, 6);
      expect(max).toBeCloseTo(h + CEILING_EDGE_THICKNESS, 6);
    }
    expect(CEILING_EDGE_THICKNESS).toBeCloseTo(0.1, 9);
  });

  it.each([
    ['bay', bay],
    ['L', bigL],
    ['small L', lShape],
  ])('61-G: every rim piece is closed underneath at h, facing down, like the floor bands (%s)', (_, poly) => {
    const h = 2.7;
    const geometry = extrudeRoom(room(poly));
    for (const mesh of [...geometry.roofBands.map((b) => b.mesh), ...geometry.corners.map((c) => c.roof)]) {
      const under = topArea(mesh, h);
      expect(under).toBeGreaterThan(0);
      expect(under).toBeCloseTo(topArea(mesh, ROOF_Y), 6);
      for (let i = 0; i < mesh.positions.length / 3; i++) {
        if (Math.abs(mesh.positions[i * 3 + 1]! - h) > 1e-6) continue;
        // Vertices at h belong to the underside (normal down) or the inner face (horizontal normal).
        expect(mesh.normals[i * 3 + 1]!).toBeLessThanOrEqual(1e-6);
      }
    }
  });

  it.each([[rectangle], [lShape]])(
    "61-G: the ceiling's edge runs along every inner wall line over [h, h + 0.1], facing out, like floorEdge (%#)",
    (poly) => {
      const h = 2.7;
      const geometry = extrudeRoom(room(poly));
      const perimeter = wallsOf(poly).reduce((s, w) => s + w.length, 0);
      expect(meshArea(geometry.ceilingEdge)).toBeCloseTo(perimeter * CEILING_EDGE_THICKNESS, 5);
      const ys = Array.from(geometry.ceilingEdge.positions).filter((_, i) => i % 3 === 1);
      expect(Math.min(...ys)).toBeCloseTo(h, 6);
      expect(Math.max(...ys)).toBeCloseTo(h + CEILING_EDGE_THICKNESS, 6);
      expectWindingMatchesNormals(geometry.ceilingEdge);
      // Facing away from the room: the first quad's normal is the first wall's outward direction.
      const wall = wallsOf(poly)[0]!;
      expect(geometry.ceilingEdge.normals[0]!).toBeCloseTo(-wall.inwardNormal[0], 6);
      expect(geometry.ceilingEdge.normals[2]!).toBeCloseTo(-wall.inwardNormal[1], 6);
    },
  );

  it.each([[rectangle], [lShape]])('winds every roof piece toward its declared normals for %#', (poly) => {
    const geometry = extrudeRoom(room(poly));
    expectWindingMatchesNormals(geometry.ceilingTop);
    geometry.roofBands.forEach((b) => {
      expectWindingMatchesNormals(b.mesh);
      expectWindingMatchesNormals(b.side);
    });
    geometry.corners.forEach((c) => {
      expectWindingMatchesNormals(c.roof);
      expectWindingMatchesNormals(c.roofPrevSide);
      expectWindingMatchesNormals(c.roofNextSide);
    });
  });

  // Task 45: the floor slab reaches the wall body's outer line too, split the same way.
  const FLOOR_Y = -WALL_THICKNESS;
  it.each([[rectangle], [lShape]])(
    "tiles the floor slab's underside out to the wall body's outer line, for %#",
    (poly) => {
      const geometry = extrudeRoom(room(poly));
      const outer = offsetPolygon(poly, WALL_THICKNESS);
      expect(geometry.floorBands).toHaveLength(wallsOf(poly).length);
      const total =
        topArea(geometry.floorBottom, FLOOR_Y) +
        geometry.floorBands.reduce((s, b) => s + topArea(b.mesh, FLOOR_Y), 0) +
        geometry.corners.reduce((s, c) => s + topArea(c.floor, FLOOR_Y), 0);
      expect(total).toBeCloseTo(polygonArea(outer), 5);
      // Each band and corner piece also closes its own top, under the wall body (y = 0).
      const tops =
        geometry.floorBands.reduce((s, b) => s + topArea(b.mesh, 0), 0) +
        geometry.corners.reduce((s, c) => s + topArea(c.floor, 0), 0);
      expect(tops).toBeCloseTo(polygonArea(outer) - polygonArea(poly), 5);
    },
  );

  it('gives each floor band an outer edge and two end faces, and each corner piece two outer edges (rectangle)', () => {
    const geometry = extrudeRoom(room(rectangle));
    for (const band of geometry.floorBands) {
      const wall = wallsOf(rectangle)[band.wallIndex]!;
      // 51-A: the sides are their own mesh (wall colour); `mesh` keeps only top and bottom.
      expect(meshArea(band.mesh)).toBeCloseTo(topArea(band.mesh, 0) + topArea(band.mesh, FLOOR_Y), 6);
      expect(meshArea(band.side)).toBeCloseTo((wall.length + 2 * WALL_THICKNESS) * WALL_THICKNESS, 5);
    }
    for (const corner of geometry.corners) {
      expect(meshArea(corner.floor)).toBeCloseTo(topArea(corner.floor, 0) + topArea(corner.floor, FLOOR_Y), 6);
      // Each half continues one wall's outer plane: one wall thickness wide, one slab thick.
      expect(meshArea(corner.floorPrevSide)).toBeCloseTo(WALL_THICKNESS * WALL_THICKNESS, 6);
      expect(meshArea(corner.floorNextSide)).toBeCloseTo(WALL_THICKNESS * WALL_THICKNESS, 6);
    }
  });

  it.each([[rectangle], [lShape]])('winds every floor slab piece toward its declared normals for %#', (poly) => {
    const geometry = extrudeRoom(room(poly));
    geometry.floorBands.forEach((b) => {
      expectWindingMatchesNormals(b.mesh);
      expectWindingMatchesNormals(b.side);
    });
    geometry.corners.forEach((c) => {
      expectWindingMatchesNormals(c.floor);
      expectWindingMatchesNormals(c.floorPrevSide);
      expectWindingMatchesNormals(c.floorNextSide);
    });
  });
});

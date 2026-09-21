import { describe, expect, it } from 'vitest';
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { extrudeRoom, WALL_THICKNESS } from './extrude';
import { wallsOf } from './polygon';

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
      expect(vertex(current.outer.positions, 1)).toEqual(vertex(following.outer.positions, 0));
    }
    },
  );

  it('gives each rectangular cap the expected mitred strip area', () => {
    const wall = extrudeRoom(room(rectangle)).walls[0]!;
    const [a, b, c, d] = [0, 1, 2, 3].map((index) => vertex(wall.cap.positions, index));
    const triangleArea = (p: Vec2, q: Vec2, r: Vec2) =>
      Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / 2;
    // The cap uses the specified mitred outer edge, so each end contributes half a thickness square.
    expect(triangleArea(a, b, c) + triangleArea(a, c, d)).toBeCloseTo(
      (wall.length + WALL_THICKNESS) * WALL_THICKNESS,
    );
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
    'shares each end plane with the next wall, so a corner closes with no gap',
    (polygon) => {
      const { walls } = extrudeRoom(room(polygon));
      const corners = (mesh: { positions: Float32Array }) =>
        Array.from({ length: 4 }, (_, i) =>
          [0, 1, 2].map((axis) => Math.round(mesh.positions[i * 3 + axis]! * 1e5)).join(','),
        ).sort();
      walls.forEach((wall, i) => {
        const next = walls[(i + 1) % walls.length]!;
        expect(corners(wall.endCap)).toEqual(corners(next.startCap));
      });
    },
  );
});

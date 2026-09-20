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

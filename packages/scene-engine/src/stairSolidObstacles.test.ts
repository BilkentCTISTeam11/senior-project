import { describe, expect, it } from 'vitest';
import type { DollhouseSpace } from './homeDollhouse';
import { stairOuterWallObstacles, stairStructureObstacles } from './stairSolidObstacles';
import { intersectSolidPrisms, type SolidPrism } from './stairSolidPrimitives';

const probe = (x: number, y: number): SolidPrism => ({ polygon: [[x, -0.04], [x + 0.05, -0.04], [x + 0.05, 0.04], [x, 0.04]], minY: y, maxY: y + 0.05 });
const space = { id: 'a', x: 0, z: 0, rotationY: 0, elevation: 1, room: { ceilingHeight: 3, structures: [{ id: 'w', kind: 'WALL', shape: 'RECT', x: 1.5, z: 0, width: 3, depth: 0.1, rotationY: 0 }], structureOpenings: [
  { id: 'd', structureId: 'w', type: 'DOOR', offset: 1, width: 1, sillHeight: 0, height: 2, swing: 'NONE' },
  { id: 'window', structureId: 'w', type: 'WINDOW', offset: 1, width: 1, sillHeight: 2.4, height: 0.4, swing: 'NONE' },
] } } as unknown as DollhouseSpace;
const hits = (pieces: readonly SolidPrism[], p: SolidPrism) => pieces.some((piece) => intersectSolidPrisms(piece, p));
describe('captured structure solids', () => {
  it('retains sill/lintel and the solid strip between stacked openings at actual elevation', () => {
    const result = stairStructureObstacles(space, 5)!;
    const pieces = result[0]!.prisms!;
    expect(hits(pieces, probe(1.2, 6.5))).toBe(false);
    expect(hits(pieces, probe(1.2, 8.1))).toBe(true);
    expect(hits(pieces, probe(1.2, 8.5))).toBe(false);
    expect(hits(pieces, probe(1.2, 8.85))).toBe(true);
  });
  it('keeps independently captured columns as obstacles', () => {
    const column = { ...space, room: { ...space.room, structures: [{ id: 'column', kind: 'COLUMN', shape: 'ROUND', x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 }], structureOpenings: [] } } as DollhouseSpace;
    const result = stairStructureObstacles(column, 5)!;
    expect(result[0]).toMatchObject({ obstacleId: 'column', part: 'column' });
    expect(result[0]!.prisms![0]!.polygon).toHaveLength(24);
    expect(result[0]!.prisms![0]!.minY).toBe(6);
  });
});


describe('captured outer walls', () => {
  it('keeps the lintel and solid band between stacked apertures', () => {
    const room = { ...space, elevation: 0, room: { ...space.room, invalid: false, floorPolygon: [[0, 0], [3, 0], [3, 3], [0, 3]], openings: [
      { id: 'door', wallIndex: 0, type: 'DOOR', offset: 1, width: 1, sillHeight: 0, height: 2, swing: 'NONE' },
      { id: 'upper', wallIndex: 0, type: 'WINDOW', offset: 1, width: 1, sillHeight: 2.4, height: 0.4, swing: 'NONE' },
    ] } } as unknown as DollhouseSpace;
    const pieces = stairOuterWallObstacles(room, 0, [])!.find((o) => o.obstacleId === 'wall:0')!.prisms!;
    const test = (y: number) => ({ ...probe(1.2, y), polygon: [[1.2, -0.09], [1.25, -0.09], [1.25, -0.01], [1.2, -0.01]] as [number, number][] });
    expect(hits(pieces, test(0.5))).toBe(false);
    expect(hits(pieces, test(2.1))).toBe(true);
    expect(hits(pieces, test(2.5))).toBe(false);
    expect(hits(pieces, test(2.85))).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import type { MeshData } from './extrude';
import { isDollhouseDrawable, type DollhouseInput } from './homeDollhouse';
import { homeLevelGrounds, homeShellMeshes } from './homeShell';
import { homeStairs } from './homeStairs';
import { pointInPolygon } from './polygon';
import evim from './__fixtures__/evimStairHome.json';

const area = (m: MeshData): number => {
  let a = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const [p, q, r] = [0, 1, 2].map((k) => m.indices[i + k]! * 3) as [number, number, number];
    a += Math.abs((m.positions[q]! - m.positions[p]!) * (m.positions[r + 2]! - m.positions[p + 2]!) - (m.positions[r]! - m.positions[p]!) * (m.positions[q + 2]! - m.positions[p + 2]!)) / 2;
  }
  return a;
};
/** Is the plan point covered by a triangle of the mesh? */
const covers = (m: MeshData, x: number, z: number): boolean => {
  for (let i = 0; i < m.indices.length; i += 3) {
    const tri = [0, 1, 2].map((k) => [m.positions[m.indices[i + k]! * 3]!, m.positions[m.indices[i + k]! * 3 + 2]!] as [number, number]);
    if (pointInPolygon([x, z], tri)) return true;
  }
  return false;
};
const ys = (m: MeshData): number[] => [...m.positions].filter((_, i) => i % 3 === 1);

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, levelId: string) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `r-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: square, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
});
const twoLevels = { levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 3 }], spaces: [space('a', 'L0'), space('b', 'L1')], connections: [] } as unknown as DollhouseInput;

describe('homeLevelGrounds', () => {
  it('one ground per level above the base, none for the lowest level; both meshes lie at the base ground height', () => {
    const shell = homeShellMeshes(twoLevels);
    const grounds = homeLevelGrounds(twoLevels, shell);
    expect(grounds.map((g) => g.levelId)).toEqual(['L1']);
    const baseY = ys(shell.ground!)[0]!;
    for (const m of [grounds[0]!.plate, grounds[0]!.occluder]) expect(ys(m).every((y) => Math.abs(y - baseY) < 1e-6)).toBe(true);
    // No stair arrives on L1: the plate is the base plate.
    expect(area(grounds[0]!.plate)).toBeCloseTo(area(shell.ground!), 3);
  });

  it('the occluder surrounds the plate and never covers it', () => {
    const shell = homeShellMeshes(twoLevels);
    const { plate, occluder } = homeLevelGrounds(twoLevels, shell)[0]!;
    expect(covers(plate, 2, 1.5)).toBe(true);
    expect(covers(occluder, 2, 1.5)).toBe(false);
    expect(covers(occluder, -2, 1.5)).toBe(false); // still on the plate (3 m margin)
    expect(covers(occluder, -20, 1.5)).toBe(true);
    expect(covers(occluder, 2, 40)).toBe(true);
    for (let i = 1; i < occluder.normals.length; i += 3) expect(occluder.normals[i]).toBe(1);
  });

  it('nothing without a ground plate', () => {
    const empty = { ...twoLevels, spaces: [] } as unknown as DollhouseInput;
    expect(homeLevelGrounds(empty, homeShellMeshes(empty))).toEqual([]);
  });

  it('Evim: the plate under Floor 1 has a hole at the stairwell, so the stair shows through it', () => {
    const input = evim as never as DollhouseInput;
    const shell = homeShellMeshes(input);
    const stair = homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels))[0]!;
    const grounds = homeLevelGrounds(input, shell);
    expect(grounds.map((g) => g.levelId)).toEqual([stair.upperLevelId]);
    const { plate } = grounds[0]!;
    const well = stair.stairwell[0]!;
    const wellArea = Math.abs(well.reduce((s, p, i) => { const q = well[(i + 1) % well.length]!; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    expect(wellArea).toBeGreaterThan(1);
    expect(area(plate)).toBeCloseTo(area(shell.ground!) - wellArea, 2);
    // A point inside the stairwell is not on the plate (it is on the base plate, the floor the stair stands on).
    let inside: [number, number] | null = null;
    for (let i = 0; i < well.length && !inside; i++) {
      const a = well[i]!, b = well[(i + 1) % well.length]!, c = well[(i + 2) % well.length]!;
      const m: [number, number] = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
      if (pointInPolygon(m, well)) inside = m;
    }
    expect(inside).not.toBeNull();
    expect(covers(plate, inside![0], inside![1])).toBe(false);
    expect(covers(shell.ground!, inside![0], inside![1])).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { home, inRing, room } from './__fixtures__/envelopeHomes';
import { multiArea } from './offsetRing';
import { surroundingsGroundOf, surroundingsInputFor, surroundingsLayout } from './surroundings';

/**
 * Review 2, E3: the plot, the trees and the neighbours were laid out against the LOWEST level's outline only. With a small cellar under a
 * larger ground floor, trees and neighbours stood inside the house. Every clearance and the plot size now use the home's whole
 * footprint: the union of every level's outer outline.
 */
const cellarUnderGround = () =>
  home([
    room({ id: 'cellar', levelId: 'L0', x: 0, z: 0, w: 3, d: 3 }),
    room({ id: 'ground', levelId: 'L1', x: -8, z: -6, w: 20, d: 14 }),
  ], 2);

describe('E3: surroundings keep clear of the whole footprint', () => {
  it('the ground outline is the union of all levels (the 20 x 14 floor above the 3 x 3 cellar)', () => {
    const g = surroundingsGroundOf(cellarUnderGround(), { wallThickness: 0.3 })!;
    expect(g).not.toBeNull();
    expect(multiArea(g.outline)).toBeGreaterThan(20.5 * 14.5 - 1e-6);
  });
  it('200 seeds: no tree and no neighbour inside the upper footprint, and the plot is larger than the upper floor', () => {
    const upper: Vec2[] = [[-8.3, -6.3], [12.3, -6.3], [12.3, 8.3], [-8.3, 8.3]];
    const g = surroundingsGroundOf(cellarUnderGround(), { wallThickness: 0.3 })!;
    let treesInside = 0, neighboursInside = 0, plotTooSmall = 0, trees = 0, neighbours = 0;
    for (let seed = 0; seed < 200; seed++) {
      const lay = surroundingsLayout(surroundingsInputFor(g, { homeId: 'h', plot: { style: 'SUBURB', seed } as never, lod: 'HIGH' }));
      if (lay.plot && lay.plot.width * lay.plot.depth < 20.6 * 14.6) plotTooSmall++;
      trees += lay.trees.length;
      neighbours += lay.neighbours.length;
      for (const t of lay.trees) if (inRing([t.x, t.z], upper)) treesInside++;
      for (const n of lay.neighbours) if (n.corners.some((c) => inRing(c, upper)) || upper.some((c) => inRing(c, n.corners))) neighboursInside++;
    }
    expect(trees).toBeGreaterThan(200);
    expect(neighbours).toBeGreaterThan(200);
    expect({ treesInside, neighboursInside, plotTooSmall }).toEqual({ treesInside: 0, neighboursInside: 0, plotTooSmall: 0 });
  });
  it('a home whose levels have the same outline lays out exactly as before (the union of equal outlines is that outline)', () => {
    const one = home([room({ id: 'a', levelId: 'L0', x: 0, z: 0, w: 8, d: 6 }), room({ id: 'b', levelId: 'L1', x: 0, z: 0, w: 8, d: 6 })], 2);
    const g = surroundingsGroundOf(one, { wallThickness: 0.3 })!;
    expect(multiArea(g.outline)).toBeCloseTo(8.6 * 6.6, 6);
  });
});

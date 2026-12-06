/** The polygon clipper failing must be uncertain, never "no overlap" (stairOverlap.polygonIntersectionArea returns 0 on failure). */
import type { Vec2 } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../stairOverlap', () => ({ polygonIntersectionArea: () => 0 }));

const { protectedRegionVerdict } = await import('./regions');
const { geometricHostsDetailed } = await import('./carried');
const { intersectionAreaChecked, certainlyOverlap } = await import('./geometry');
const { item } = await import('../../graph/kit.fixture');

const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

describe('clipper failure is uncertain', () => {
  it('overlap detection is independent of the clipper: apart and flush contact are not overlaps, real overlaps are', () => {
    expect(certainlyOverlap(rect(0, 0, 1, 1), rect(2, 0, 3, 1))).toBe(false);
    expect(certainlyOverlap(rect(0, 0, 1, 1), rect(1, 0, 2, 1))).toBe(false);
    expect(certainlyOverlap(rect(0, 0, 1, 1), rect(0.5, 0.5, 1.5, 1.5))).toBe(true);
    expect(certainlyOverlap(rect(0, 0.4, 3, 0.6), rect(1, 0, 1.2, 1))).toBe(true); // a cross: no vertex inside, edges cross
    expect(intersectionAreaChecked(rect(0, 0, 1, 1), rect(2, 0, 3, 1))).toBe(0);
    expect(intersectionAreaChecked(rect(0, 0, 1, 1), rect(0.5, 0.5, 1.5, 1.5))).toBeUndefined();
  });
  it('a shared edge (also with float noise), a 0.5 mm and a 0.9 mm overlap give area 0; a real 5 mm overlap is a clipper failure (undefined)', () => {
    const base = rect(0, 0, 1, 1);
    expect(intersectionAreaChecked(base, rect(1, 0, 2, 1))).toBe(0);
    expect(intersectionAreaChecked(base, rect(1 - 1e-12, 0, 2, 1))).toBe(0);
    expect(intersectionAreaChecked(base, rect(1 - 0.0005, 0, 2, 1))).toBe(0);
    expect(intersectionAreaChecked(base, rect(1 - 0.0009, 0, 2, 1))).toBe(0);
    expect(intersectionAreaChecked(base, rect(1 - 0.005, 0, 2, 1))).toBeUndefined();
    // a rotated shared edge (corner touching a diagonal) is contact, not overlap
    expect(intersectionAreaChecked(base, [[1, 1], [2, 1.5], [1.5, 2]])).toBe(0);
  });
  it('regions: flush contact and a 0.5 mm overlap with a failing clipper pass; a 5 mm overlap is uncertain', () => {
    const region = [{ id: 'r', polygon: rect(0, 0, 1, 1) }];
    const run = (x0: number) => protectedRegionVerdict([{ id: 'a', shape: rect(x0, 0, x0 + 1, 1), heightM: 0.8 }], region, new Set(), new Set());
    for (const x0 of [1, 1 - 0.0005]) { const v = run(x0); expect(v.uncertain, String(x0)).toHaveLength(0); expect(v.intrusions, String(x0)).toHaveLength(0); }
    expect(run(1 - 0.005).uncertain.map((x) => x.itemId)).toEqual(['a']);
  });
  it('protected regions: overlapping footprints with a failing clipper are uncertain (not skipped); apart stays clear', () => {
    const region = [{ id: 'r', polygon: rect(0, 0, 1, 1) }];
    const v = protectedRegionVerdict([{ id: 'a', shape: rect(0.5, 0.5, 1.5, 1.5), heightM: 0.8 }], region, new Set(), new Set());
    expect(v.uncertain.map((x) => x.itemId)).toEqual(['a']);
    expect(v.intrusions).toHaveLength(0);
    expect(protectedRegionVerdict([{ id: 'b', shape: rect(2, 2, 3, 3), heightM: 0.8 }], region, new Set(), new Set()).uncertain).toHaveLength(0);
  });
  it('carry: a non-convex host whose containment cannot be decided yields an uncertain relation, not a dropped one', () => {
    const L: Vec2[] = [[0, 0], [4, 0], [4, 0.5], [0.5, 0.5], [0.5, 3], [0, 3]];
    const host = { ...item('desk', 'shelf', 1, 1), position: { x: 1, y: 0, z: 1 } };
    const child = { ...item('lamp', 'lamp', 1, 0.2), anchor: 'SURFACE' as const, position: { x: 1, y: 0.75, z: 0.2 } };
    const r = geometricHostsDetailed(new Map([['desk', { item: host, shape: L, heightM: 0.75 }], ['lamp', { item: child, shape: rect(0.9, 0.1, 1.1, 0.3), heightM: 0.2 }]]));
    expect(r.hosts.size).toBe(0);
    expect(r.uncertain.get('lamp')).toEqual(['desk']);
  });
});

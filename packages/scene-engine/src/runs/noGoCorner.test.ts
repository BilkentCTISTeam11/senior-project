/**
 * Property sweep #526 (found after the 2026-11-16 main merge, pre-existing on the CV3 branch): a combi boiler hung 0.34 m
 * from a corner on one wall and a wall-unit run starting at that corner on the next wall. The no-go reach was 0.30 m from
 * the run's own wall, so the boiler was never an obstacle and the 0.35 m wall units overlapped it (ITEM_OVERLAP BLOCK).
 */
import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { lineDims } from './parts.testkit';
import { issuesOf, plan, request, sceneFor } from './plan.testkit';
import { rectRoom } from './runs.testkit';
import { runObstacles } from './obstacles';
import { layoutRuns } from './layout';

const DIMS: ReadonlyMap<string, ProductDims> = new Map([
  ...lineDims,
  ['kombi', { productId: 'kombi', width: 0.45, depth: 0.35, height: 0.75, anchorType: 'WALL', categorySlug: 'kombi' }],
]);

describe('a no-go item on the next wall at a corner', () => {
  it('a combi 0.34 m from the corner is an obstacle for the wall units on the next wall, and the plan has no BLOCK', () => {
    const room = rectRoom(2.4, 4.3, { ceilingHeight: 2.4 });
    // Wall 0 runs along x at z = 0; its right end is the corner with wall 1 (x = 2.4). Boiler edge at x = 2.06.
    const kombi: PlacedItem = { id: 'kombi', productId: 'kombi', variantId: null, assetVersion: 1, position: { x: 1.835, y: 1.5, z: 0.18 }, rotationY: 0, anchor: 'WALL', origin: 'MANUAL', wallIndex: 0 };
    const scene = sceneFor(room, [kombi]);
    const req = request({ picks: [{ wallId: 'w0' }, { wallId: 'w1' }, { wallId: 'w2' }], fridge: { kind: 'BUILT_IN' }, extras: { ovenTall: true, pantry: false }, wallUnits: true });
    const first = plan(room, req, scene, { dims: DIMS });
    if ('refused' in first) throw new Error('refused');
    const corners = Object.fromEntries(first.summary.corners.filter((o) => o.blindOwners.includes('Q')).map((o) => [o.vertex, { type: 'BLIND' as const, owner: 'Q' as const }]));
    const result = plan(room, { ...req, corners }, scene, { dims: DIMS });
    if ('refused' in result) throw new Error('refused');
    expect(issuesOf(room, result, scene, DIMS).filter((i) => i.severity === 'BLOCK').map((i) => `${i.code} ${i.itemIds}`)).toEqual([]);
  });

  it('runObstacles lists the boiler for a WALL run on the next wall (soft span), not only within 0.30 m of its own wall', () => {
    const room = rectRoom(2.4, 4.3, { ceilingHeight: 2.4 });
    const kombi: PlacedItem = { id: 'kombi', productId: 'kombi', variantId: null, assetVersion: 1, position: { x: 1.835, y: 1.5, z: 0.18 }, rotationY: 0, anchor: 'WALL', origin: 'MANUAL', wallIndex: 0 };
    const scene = { ...sceneFor(room, [kombi]), kitchenRuns: [{ id: 'r', kind: 'WALL' as const, wall: { wallId: 'w1' }, fixedEnd: 'START' as const, inset: 0 }] };
    const runs = layoutRuns(room, scene, new Map());
    const spans = runObstacles(runs, 'r', scene, DIMS, { room, wallBand: [1.45, 2.17] });
    expect(spans.filter((s) => s.id === 'kombi').map((s) => s.kind)).toEqual(['noGo']);
  });
});

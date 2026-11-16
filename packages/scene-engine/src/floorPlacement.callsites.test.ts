import { describe, expect, it } from 'vitest';
import type { PlacedItem, RaisedArea, Vec2 } from '@keyif/scene-schema';
import type { Footprint } from './geometry';
import { floorYForFootprint, resolveFloorPlacement } from './floorPlacement';
import { floorElevationAt } from './raisedAreas';
import { relevelDiffs } from './relevelDiffs';
import { settleFloorItems } from './ceilingCheck';
import { rectArea } from './areaTestKit';
import type { ProductDims } from './validation';

/** LV-8h step 3, engine call sites (budget 0 solver paths, relevel report): differential against the pre-change behaviour. */
const R6X4: Vec2[] = [[0, 0], [6, 0], [6, 4], [0, 4]];
const room = (raisedAreas: RaisedArea[]) => ({ floorPolygon: R6X4, raisedAreas });
const PODIUM = rectArea('P', 3, 0, 3, 4, 0.15);

/** The reference: what the three `layout/candidates.ts` rows did before the switch. */
const reference = (r: ReturnType<typeof room>, f: Footprint) => floorElevationAt(r, f.cx, f.cz);

function* grid(): Generator<Footprint> {
  for (let cx = 0.3; cx < 6; cx += 0.37)
    for (let cz = 0.3; cz < 4; cz += 0.41)
      for (const rotationY of [0, Math.PI / 2, 0.6]) yield { cx, cz, width: 0.9, depth: 0.5, rotationY };
}

describe('floorYForFootprint (candidates.ts rows 627/651/687, budget 0)', () => {
  it('a room without raised areas gives exactly floorElevationAt (Object.is), for every footprint', () => {
    const flat = room([]);
    for (const f of grid()) expect(Object.is(floorYForFootprint(flat, f), reference(flat, f))).toBe(true);
  });
  it('with raised areas, every footprint that fits a level gets floorElevationAt of its centre', () => {
    const r = room([PODIUM]);
    let fitted = 0;
    for (const f of grid()) {
      const res = resolveFloorPlacement({ room: r, footprint: f });
      if (res.reason === 'BLOCKED_STRADDLE') continue;
      fitted++;
      expect(floorYForFootprint(r, f)).toBe(reference(r, f));
    }
    expect(fitted).toBeGreaterThan(100);
  });
  it('never moves anything and a straddler keeps the lower level (the solver still drops it by STEP_STRADDLE)', () => {
    const r = room([PODIUM]);
    const straddle: Footprint = { cx: 3.1, cz: 2, width: 1, depth: 1, rotationY: 0 }; // centre on the podium, body over the edge
    expect(resolveFloorPlacement({ room: r, footprint: straddle }).position).toEqual([3.1, 2]);
    expect(floorYForFootprint(r, straddle)).toBe(0);
    expect(reference(r, straddle)).toBe(0.15);
  });
});

describe('relevelDiffs (report only, the writers are not switched)', () => {
  const dims = new Map<string, ProductDims>([
    ['box', { productId: 'box', width: 1, depth: 1, height: 0.5, anchorType: 'FLOOR' }],
  ]);
  const item = (id: string, x: number, z: number, y: number): PlacedItem =>
    ({ id, productId: 'box', variantId: null, assetVersion: 1, position: { x, y, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem;

  it('is empty without raised areas', () => {
    expect(relevelDiffs(room([]), [item('a', 1, 1, 0)], dims)).toEqual([]);
  });
  it('is empty for items that fit a level', () => {
    expect(relevelDiffs(room([PODIUM]), [item('a', 1, 1, 0), item('b', 4.5, 2, 0.15)], dims)).toEqual([]);
  });
  it('reports a straddler whose centre is on the higher level, and settleFloorItems still writes the centre rule', () => {
    const r = room([PODIUM]);
    const straddler = item('s', 3.1, 2, 0);
    expect(relevelDiffs(r, [straddler], dims)).toEqual([{ itemId: 's', writerY: 0.15, footprintY: 0, footprintLevelId: null }]);
    const scene = { items: [straddler] } as never;
    expect((settleFloorItems(r, scene) as { items: PlacedItem[] }).items[0]!.position.y).toBe(0.15);
  });
});

describe('floorYForFootprint cost', () => {
  it('a flat room never builds the footprint', () => {
    let calls = 0;
    const flat = room([]);
    floorYForFootprint(flat, () => {
      calls++;
      return { cx: 1, cz: 1, width: 1, depth: 1, rotationY: 0 };
    });
    expect(calls).toBe(0);
  });
  it('a raised room reuses one memoised index per room revision', async () => {
    const { createLevelIndex } = await import('./floorPlacement');
    const r = room([PODIUM]);
    expect(createLevelIndex(r)).toBe(createLevelIndex(r));
    expect(floorYForFootprint(r, () => ({ cx: 4.5, cz: 2, width: 1, depth: 1, rotationY: 0 }))).toBe(0.15);
  });
});

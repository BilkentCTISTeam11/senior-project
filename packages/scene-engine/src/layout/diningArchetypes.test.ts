import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { footprintCorners, convexPolygonsOverlap } from '../geometry';
import { footprintOf, validateScene, type ProductDims } from '../validation';
import { diningArchetypesWithReasons, evaluateDiningLayout } from './diningArchetypes';
import { chairAtTable, tableFrameOf } from './diningMeasure';
import type { LayoutInput } from './types';

const fixture = JSON.parse(readFileSync(join(__dirname, '__fixtures__/dining-office.json'), 'utf8'));
const products = new Map((fixture.products as ProductDims[]).map((d) => [d.productId, d]));
const TABLE = 'liman-alti-kisilik-yemek-masasi', CHAIR = 'doruk-dosemeli-sandalye', CASE = 'rota-acik-kitaplik';
const item = (id: string, productId: string, x: number, z: number, rotationY = 0): PlacedItem => ({
  id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 });

function inputOf(opts: { chairs?: number; items?: PlacedItem[]; room?: unknown; keepBookcase?: boolean } = {}): LayoutInput {
  const base = (fixture.items as PlacedItem[]).filter((i) => i.productId !== CHAIR);
  const chairs = (fixture.items as PlacedItem[]).filter((i) => i.productId === CHAIR).slice(0, opts.chairs ?? 4);
  const scene = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: opts.items ?? [...base, ...chairs] };
  const moving = scene.items.filter((i) => opts.keepBookcase ? i.productId !== CASE : true);
  return {
    room: RoomDocumentSchema.parse(opts.room ?? fixture.room), scene, products, fixtures: new Map(),
    requests: moving.map((i) => ({ itemId: i.id, productId: i.productId, variantId: null, assetVersion: 1, anchor: i.anchor })),
    relations: { zones: [], items: [] }, allowMoveManual: true,
  };
}
const shape = (input: LayoutInput, i: PlacedItem) => footprintCorners(footprintOf(i, input.products.get(i.productId)!, input.room.floorPolygon));

describe('AI-29 step 3a dining group generator', () => {
  it('golden a-dining-office: valid, symmetric about the table, chairs face it, pull-out >= 0.75, deterministic, input untouched', () => {
    const input = inputOf(), before = JSON.stringify(input.scene);
    const g = diningArchetypesWithReasons(input);
    expect(g.reasons).toEqual([]);
    expect(g.candidates.length).toBeGreaterThanOrEqual(3);
    const best = g.candidates[0]!;
    const table = best.items.find((i) => i.productId === TABLE)!, chairs = best.items.filter((i) => i.productId === CHAIR);
    expect(chairs).toHaveLength(4);
    expect(best.items.map((i) => i.id).sort()).toEqual(input.scene.items.filter((i) => i.productId !== CASE).map((i) => i.id).sort());
    expect(validateScene(input.room, { ...input.scene, items: best.items }, input.products, { skipWalkway: true }).ok).toBe(true);
    expect(best.walkwayWidthM).toBeGreaterThanOrEqual(0.6);
    expect(best.metrics.minPulloutM).toBeGreaterThanOrEqual(0.75);
    // two chairs per long side, mirrored about the table centre line (0 for a table along x; mean offset of each side ~ 0)
    const along = chairs.map((c) => c.position.x - table.position.x).sort((a, b) => a - b);
    expect(along[0]! + along[3]!).toBeCloseTo(0, 2);
    expect(along[1]! + along[2]!).toBeCloseTo(0, 2);
    expect(along[2]! - along[1]!).toBeGreaterThan(0.5);
    for (const c of chairs) {
      // table along x (turn 0): chairs north of it face +z (rotation 0), south of it face -z (rotation pi)
      expect(Math.cos(c.rotationY) * Math.sign(table.position.z - c.position.z)).toBeGreaterThan(0.99);
      // D3 (owner decision 2026-12-01): two chairs a side fit 10 cm inside the side ends, so each tucks 8 cm under the top (was 6 cm out),
      // its centre outside the top (validator seat-centre rule) and no tuck beyond its geometric limit.
      const at = chairAtTable(c, input.products.get(CHAIR)!, tableFrameOf(table, input.products.get(TABLE)!, input.room.floorPolygon), input.products.get(TABLE)!, input.room.floorPolygon);
      expect(at.offsetM).toBeCloseTo(-0.08, 6);
      expect(at.overTuckM).toBe(0);
      expect(convexPolygonsOverlap(shape(input, c), shape(input, table))).toBe(true);
    }
    for (const i of best.items) expect(Math.sin(i.rotationY * 2)).toBeCloseTo(0, 7);
    expect(best.costs.symmetry).toBeCloseTo(0, 6);
    expect(Object.keys(best.costs)).toEqual(expect.arrayContaining(['symmetry', 'pullout', 'centring', 'windowBlock', 'doorSwing', 'path', 'rug']));
    expect(Object.values(best.costs).reduce((a, b) => a + b, 0)).toBeCloseTo(best.score, 8);
    expect(JSON.stringify(input.scene)).toBe(before);
    expect(JSON.stringify(diningArchetypesWithReasons(inputOf())[('candidates')])).toBe(JSON.stringify(g.candidates));
    // order of requests/items does not matter
    const rev = inputOf();
    expect(diningArchetypesWithReasons({ ...rev, requests: [...rev.requests].reverse(), scene: { ...rev.scene, items: [...rev.scene.items].reverse() } }).candidates[0]!.items.map((i) => [i.id, i.position.x, i.position.z, i.rotationY]))
      .toEqual(best.items.map((i) => [i.id, i.position.x, i.position.z, i.rotationY]));
  }, 20_000);

  it('the existing a-dining-office layout (chairs overlapping the table edge) is scored worse than the best candidate and not "good"', () => {
    const input = inputOf(), g = diningArchetypesWithReasons(input);
    // the pipeline result seen in the bench: four chairs bunched on x 3.0 / 3.6, their fronts 5 cm inside the table edge
    const bunched = input.scene.items.map((i) => (i.id === 'item-2' ? { ...i, position: { ...i.position, x: 3.0, z: 2.2 } } : i.id === 'item-3' ? { ...i, position: { ...i.position, x: 3.6, z: 2.2 } }
      : i.id === 'item-4' ? { ...i, position: { ...i.position, x: 3.0, z: 3.0 } } : i.id === 'item-5' ? { ...i, position: { ...i.position, x: 3.6, z: 3.0 } } : i));
    const ev = evaluateDiningLayout(input, bunched, g.candidates)!;
    expect(ev).not.toBeNull();
    expect(ev.costs.overlap).toBeGreaterThan(0);
    expect(ev.score - g.candidates[0]!.score).toBeGreaterThan(5);
    const own = evaluateDiningLayout(input, g.candidates[0]!.items, g.candidates)!;
    expect(own.valid).toBe(true);
    expect(own.rank).toBe(1);
    expect(own.score).toBeCloseTo(g.candidates[0]!.score, 6);
  }, 20_000);

  it('reason codes: no table, chair count outside 2..8, locked item, too small', () => {
    const noChairs = diningArchetypesWithReasons(inputOf({ chairs: 0 }));
    expect(noChairs.reasons).toEqual(['NO_DINING']);
    expect(diningArchetypesWithReasons(inputOf({ chairs: 1 })).reasons).toEqual(['CHAIR_COUNT']);
    const nine = (fixture.items as PlacedItem[]).filter((i) => i.productId === TABLE)
      .concat(Array.from({ length: 9 }, (_, n) => item(`c${n}`, CHAIR, 1 + n * 0.1, 1)));
    expect(diningArchetypesWithReasons(inputOf({ items: nine })).reasons).toEqual(['CHAIR_COUNT']);
    const locked = inputOf();
    locked.scene.items = locked.scene.items.map((i) => (i.productId === TABLE ? { ...i, config: {} as never } : i));
    expect(diningArchetypesWithReasons(locked).reasons).toEqual(['LOCKED_OR_UNSUPPORTED']);
    const tiny = { ...fixture.room, floorPolygon: [[0, 0], [2.2, 0], [2.2, 2.2], [0, 2.2]], openings: [] };
    const small = diningArchetypesWithReasons(inputOf({ room: tiny }));
    expect(small.reasons).toEqual(['NO_FEASIBLE_CANDIDATE']);
    expect(small.candidates).toEqual([]);
    expect(Object.values(small.rejected).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  }, 20_000);

  it('a small room puts the table against a wall (chairs on the free side, TABLE_AGAINST_WALL) with >= 0.6 m pull-out', () => {
    const narrow = { ...fixture.room, floorPolygon: [[0, 0], [3.4, 0], [3.4, 2.6], [0, 2.6]], openings: [] };
    const input = inputOf({ room: narrow, chairs: 4 });
    const g = diningArchetypesWithReasons(input);
    expect(g.candidates.length).toBeGreaterThan(0);
    const best = g.candidates[0]!;
    expect(best.metrics.minPulloutM).toBeGreaterThanOrEqual(0.6);
    expect(best.walkwayWidthM).toBeGreaterThanOrEqual(0.6);
    expect(validateScene(input.room, { ...input.scene, items: best.items }, input.products, { skipWalkway: true }).ok).toBe(true);
  }, 20_000);

  it('2 chairs and 6 chairs are supported, and an optional rug extends >= 0.6 m beyond the table when it fits', () => {
    const two = diningArchetypesWithReasons(inputOf({ chairs: 2 }));
    expect(two.candidates[0]!.items).toHaveLength(3);
    const six = (fixture.items as PlacedItem[]).filter((i) => i.productId === TABLE)
      .concat(Array.from({ length: 6 }, (_, n) => item(`s${n}`, CHAIR, 1 + n * 0.1, 1)));
    const sixInput = inputOf({ items: six });
    const six6 = diningArchetypesWithReasons(sixInput);
    expect(six6.candidates[0]!.items.filter((i) => i.productId === CHAIR)).toHaveLength(6);
    // rug member: 3 x 2.2 m rug around the 1.8 x 0.9 table = 0.6 m margin each side
    const rugProduct: ProductDims = { productId: 'rug', width: 3, depth: 2.2, height: 0.02, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: 'hali' };
    const withRug = inputOf();
    withRug.products = new Map([...products, ['rug', rugProduct]]);
    withRug.scene.items = [...withRug.scene.items, item('rug1', 'rug', 3, 2.5)];
    withRug.requests = [...withRug.requests, { itemId: 'rug1', productId: 'rug', variantId: null, assetVersion: 1, anchor: 'FLOOR' }];
    const g = diningArchetypesWithReasons(withRug);
    const best = g.candidates[0]!, table = best.items.find((i) => i.productId === TABLE)!, rug = best.items.find((i) => i.id === 'rug1')!;
    expect(rug.position.x).toBeCloseTo(table.position.x, 6);
    expect(best.costs.rug).toBeLessThan(1);
    expect(best.metrics.rugShortfallM).toBeLessThan(0.05);
  }, 5000);
});

describe('AI-31 C4: designRules.tableClearance (h31-2, the L-shaped room)', () => {
  const L_ROOM = { ...fixture.room, floorPolygon: [[0, 0], [4.8, 0], [4.8, 2.4], [2.8, 2.4], [2.8, 4.8], [0, 4.8]], openings: [] };
  const table160: ProductDims = { productId: 'dining-table-160', width: 1.6, depth: 0.9, height: 0.76, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: 'yemek-masasi' };
  const chair: ProductDims = { productId: 'chair-s', width: 0.45, depth: 0.5, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: 'sandalye' };
  const items = [item('t', 'dining-table-160', 2.0, 2.25), item('c1', 'chair-s', 1.6, 1.49), item('c2', 'chair-s', 2.4, 1.49), item('c3', 'chair-s', 1.6, 3.01, Math.PI), item('c4', 'chair-s', 2.4, 3.01, Math.PI)];
  const input: LayoutInput = {
    room: RoomDocumentSchema.parse(L_ROOM), scene: { ...emptyScene('00000000-0000-4000-8000-000000000001'), items },
    products: new Map([['dining-table-160', table160], ['chair-s', chair]]), fixtures: new Map(),
    requests: items.map((i) => ({ itemId: i.id, productId: i.productId, variantId: null, assetVersion: 1, anchor: i.anchor })),
    relations: { zones: [], items: [] }, allowMoveManual: true,
  };
  const on = { designRules: { servingPath: false, tableClearance: true } };

  it('with the option no candidate leaves a pinched end, and the input table is charged for it', () => {
    const g = diningArchetypesWithReasons(input, on);
    expect(g.candidates.length).toBeGreaterThan(0);
    for (const c of g.candidates.slice(0, 5)) {
      expect(c.metrics.pinchedSides).toBe(0);
      expect(c.costs.clearance).toBe(0);
      expect(c.costs).toHaveProperty('flushEnd');
    }
    const best = g.candidates[0]!, table = best.items.find((i) => i.id === 't')!;
    // the old spot (east end at the inner corner) is not the answer any more: the table moved or turned
    expect(Math.hypot(table.position.x - 2.0, table.position.z - 2.25) > 0.1 || Math.abs(Math.sin(table.rotationY)) > 0.5).toBe(true);
    const now = evaluateDiningLayout(input, items, g.candidates, on)!;
    expect(now.metrics.pinchedSides).toBe(1);
    expect(now.costs.clearance).toBeCloseTo(3.2, 6);
    expect(now.score).toBeGreaterThan(best.score + 2);
  }, 30_000);

  it('cluster dedupe: no two candidates are within 0.6 m of each other, and no valid shifted pose near the best one scores lower', () => {
    const g = diningArchetypesWithReasons(input, on);
    const tableOf = (c: (typeof g.candidates)[number]) => c.items.find((i) => i.id === 't')!;
    for (let i = 0; i < g.candidates.length; i++) for (let j = i + 1; j < g.candidates.length; j++) {
      const a = g.candidates[i]!, b = g.candidates[j]!, ta = tableOf(a), tb = tableOf(b);
      const sameTurn = Math.abs(Math.sin(ta.rotationY - tb.rotationY)) < 0.1;
      const close = a.items.every((x) => { const y = b.items.find((k) => k.id === x.id); return !!y && Math.hypot(x.position.x - y.position.x, x.position.z - y.position.z) <= 0.6; });
      expect(sameTurn && close, `${i}/${j}`).toBe(false);
    }
    const best = g.candidates[0]!;
    for (const [dx, dz] of [[0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2], [0.4, 0], [-0.4, 0], [0, 0.4], [0, -0.4]]) {
      const moved = best.items.map((i) => ({ ...i, position: { ...i.position, x: i.position.x + dx, z: i.position.z + dz } }));
      const ev = evaluateDiningLayout(input, moved, g.candidates, on);
      if (ev?.valid) expect(ev.score, `${dx},${dz}`).toBeGreaterThanOrEqual(best.score - 1e-9);
    }
  }, 30_000);

  it('without the option nothing changes: no clearance key, no pinched metric, the same notes, and an explicit false option is the same', () => {
    const plain = diningArchetypesWithReasons(input);
    const off = diningArchetypesWithReasons(input, { designRules: { servingPath: false } });
    expect(JSON.stringify(off.candidates)).toBe(JSON.stringify(plain.candidates));
    expect(JSON.stringify(diningArchetypesWithReasons(input, { designRules: { servingPath: false, tableClearance: false } }).candidates)).toBe(JSON.stringify(plain.candidates));
    for (const c of plain.candidates) {
      expect(Object.keys(c.costs)).not.toContain('clearance');
      expect(Object.keys(c.costs)).not.toContain('flushEnd');
      expect(Object.keys(c.metrics)).not.toContain('pinchedSides');
    }
    const now = evaluateDiningLayout(input, items, plain.candidates)!;
    expect(Object.keys(now.costs)).not.toContain('clearance');
    expect(Object.keys(now.costs)).not.toContain('flushEnd');
    // the old `against` test exempts the end that touches the inner corner
    expect(now.notes).toContain('TABLE_AGAINST_WALL');
    expect(now.costs.symmetry).toBeCloseTo(0, 6);
  }, 30_000);
});

describe('AI-31 mixed kitchen zoning options of the dining generator', () => {
  it('without options the generator is unchanged; zoneCentres pulls the winner to the given centre, candidateAllowed filters and is counted', () => {
    const plain = diningArchetypesWithReasons(inputOf());
    expect(JSON.stringify(diningArchetypesWithReasons(inputOf(), { zoneCentres: [], candidateAllowed: () => true }))).toBe(JSON.stringify(plain));
    const far = plain.candidates.at(-1)!.items.find((i) => i.productId === TABLE)!;
    const zoned = diningArchetypesWithReasons(inputOf(), { zoneCentres: [[far.position.x, far.position.z]] });
    const best = zoned.candidates[0]!;
    expect(best.metrics.centreOffsetM).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(best.costs.centring).toBe(0);
    const none = diningArchetypesWithReasons(inputOf(), { candidateAllowed: () => false });
    expect(none.candidates).toEqual([]);
    expect(none.rejected.kitchenWorkZone).toBeGreaterThan(0);
    const input = inputOf();
    expect(evaluateDiningLayout(input, plain.candidates[0]!.items, plain.candidates, { candidateAllowed: () => false })?.valid).toBe(false);
  }, 30_000);
});

describe('Phase 3 owner decision 4: the pulled-out pose stays an alternative when a tucked proposal is rejected', () => {
  it('a hook that refuses any chair under the table top (unknown armrests): every candidate falls back to pulled-out chairs', () => {
    const input = inputOf();
    const noTuck = (items: readonly PlacedItem[]) => {
      const table = items.find((i) => i.productId === TABLE);
      return !table || items.filter((i) => i.productId === CHAIR).every((c) => !convexPolygonsOverlap(shape(input, c), shape(input, table)));
    };
    const plain = diningArchetypesWithReasons(input);
    expect(plain.candidates[0]!.notes).not.toContain('PULLED_OUT_FALLBACK');
    const g = diningArchetypesWithReasons(input, { candidateAllowed: noTuck });
    expect(g.reasons).toEqual([]);
    expect(g.candidates.length).toBeGreaterThan(0);
    for (const c of g.candidates) {
      const table = c.items.find((i) => i.productId === TABLE)!;
      const frame = tableFrameOf(table, input.products.get(TABLE)!, input.room.floorPolygon);
      for (const ch of c.items.filter((i) => i.productId === CHAIR)) {
        // The conservative pose: front edge 6 cm out (dining.chairFrontOffsetM.pulledOutTarget), not under the top.
        expect(chairAtTable(ch, input.products.get(CHAIR)!, frame, input.products.get(TABLE)!, input.room.floorPolygon).offsetM).toBeCloseTo(0.06, 6);
      }
      expect(validateScene(input.room, { ...input.scene, items: c.items }, input.products, { skipWalkway: true }).ok).toBe(true);
    }
    expect(g.candidates.some((c) => c.notes.includes('PULLED_OUT_FALLBACK'))).toBe(true);
    // The tucked rejections are still counted; the fallback never weakens the hook (no candidate breaks it).
    expect(g.rejected.kitchenWorkZone).toBeGreaterThan(0);
    for (const c of g.candidates) expect(noTuck(c.items)).toBe(true);
  }, 30_000);
});

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RoomDocumentSchema, emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { doorSwingPolygon, convexPolygonsOverlap, footprintCorners, polygonDistance } from '../geometry';
import { footprintOf } from '../validation';
import { diningArchetypesWithReasons, evaluateDiningLayout, type DiningCandidate } from './diningArchetypes';
import { servingLowerBoundCost, servingPathRule, sourceSnapSlack } from './rules/servingPath';
import { diningSet, door, inputOf, item, PRODUCTS, rectangle } from './rules/servingTestKit';
import { createRuleCaches } from './rules/types';
import type { LayoutContext, LayoutInput } from './types';

/*
 * AI-31 T3b: the dining generator with `designRules.servingPath`. The room is the T3a sweep room (3.6 x 4.2) with a kitchen door
 * centred on the short wall z = 0 (case 1) or on the long wall x = 3.6 near a corner (case 2) and a four-chair dining group to place.
 */
const fixture = JSON.parse(readFileSync(join(__dirname, '__fixtures__/dining-office.json'), 'utf8'));
const PRODUCT_DIMS = new Map(PRODUCTS);
const kitchenDoor = (wallIndex: number, offset: number) => ({ ...door('k', wallIndex, offset), swing: 'INWARD_LEFT' });
const contextOf = (point: [number, number]): LayoutContext => ({ roomType: 'DINING', openings: [{ id: 'k', leadsTo: 'room', roomType: 'KITCHEN' }], servingSources: [{ kind: 'kitchenDoor', point, openingId: 'k' }] });

function scene(opts: { door: ReturnType<typeof kitchenDoor>; source?: [number, number]; start?: [number, number] }): LayoutInput {
  const [x, z] = opts.start ?? [1.8, 2.1];
  const items = diningSet(x, z, 2, 0, 0).map((i) => ({ ...i, origin: 'MANUAL' }) as PlacedItem);
  const room = RoomDocumentSchema.parse({ ...fixture.room, floorPolygon: rectangle(3.6, 4.2), openings: [opts.door], structures: [], capturedObjects: [], zones: [], raisedAreas: [], ceilingAreas: [] });
  return {
    room, scene: { ...emptyScene('00000000-0000-4000-8000-000000000001'), items }, products: PRODUCT_DIMS, fixtures: new Map(), relations: { zones: [], items: [] }, allowMoveManual: true,
    requests: items.map((i) => ({ itemId: i.id, productId: i.productId, variantId: null, assetVersion: 1, anchor: 'FLOOR' })),
    ...(opts.source ? { context: contextOf(opts.source) } : {}),
  } as LayoutInput;
}
const CASE1 = () => scene({ door: kitchenDoor(0, 1.35), source: [1.8, 0.3] });
const CASE2 = () => scene({ door: kitchenDoor(1, 0.3), source: [3.3, 0.75] });
const NO_SOURCE = () => scene({ door: kitchenDoor(0, 1.35) });
const json = (c: DiningCandidate[]) => JSON.stringify(c);

describe('AI-31 T3b dining servingPath option', () => {
  it('absent, empty and false are byte-identical, with and without a serving source', () => {
    for (const make of [CASE1, CASE2, NO_SOURCE]) {
      const off = diningArchetypesWithReasons(make());
      expect(off.candidates.length).toBeGreaterThan(0);
      expect(json(diningArchetypesWithReasons(make(), { designRules: { servingPath: false } }).candidates)).toBe(json(off.candidates));
      expect(JSON.stringify(diningArchetypesWithReasons(make(), { designRules: { servingPath: false } }))).toBe(JSON.stringify(off));
      expect(Object.keys(off.candidates[0]!.costs)).not.toContain('servingPath');
      expect(Object.keys(off.candidates[0]!.costs)).not.toContain('servingLb');
    }
  });

  it('a room without a serving source is identical with the option on', () => {
    const off = diningArchetypesWithReasons(NO_SOURCE());
    expect(JSON.stringify(diningArchetypesWithReasons(NO_SOURCE(), { designRules: { servingPath: true } }))).toBe(JSON.stringify(off));
  });

  it('a room type the rule does not apply to is identical with the option on', () => {
    const make = () => { const i = CASE1(); return { ...i, context: { ...i.context!, roomType: 'BEDROOM' } } as LayoutInput; };
    expect(json(diningArchetypesWithReasons(make(), { designRules: { servingPath: true } }).candidates)).toBe(json(diningArchetypesWithReasons(make()).candidates));
  });

  it.each([['case 1', CASE1], ['case 2', CASE2]] as const)('%s: accepted candidates carry servingPath (not servingLb), a real cost above the lower bound, and the winner does not get worse', (_n, make) => {
    const off = diningArchetypesWithReasons(make()), on = diningArchetypesWithReasons(make(), { designRules: { servingPath: true } });
    expect(on.candidates.length).toBeGreaterThan(0);
    for (const c of on.candidates) {
      expect(c.costs).toHaveProperty('servingPath');
      expect(c.costs).not.toHaveProperty('servingLb');
      expect(c.costs.servingPath!).toBeGreaterThanOrEqual(c.metrics.servingLowerBound! - 1e-9);
      expect(c.score).toBeCloseTo(Object.values(c.costs).reduce((a, b) => a + b, 0), 8);
    }
    // The option-off winner's serving cost, measured with the rule itself.
    const input = make(), best = off.candidates[0]!;
    const cost = (items: PlacedItem[]) => { const m = servingPathRule.measure({ input, items, caches: createRuleCaches() }); return m ? servingPathRule.cost(m) : 0; };
    expect(on.candidates[0]!.costs.servingPath!).toBeLessThanOrEqual(cost(best.items) + 1e-9);
  });

  it('no candidate puts the table or a chair in the door swing, with the option on', () => {
    for (const make of [CASE1, CASE2]) {
      const input = make(), polygon = rectangle(3.6, 4.2), opening = input.room.openings[0]!;
      const arc = doorSwingPolygon(polygon, opening as never, 16)!;
      for (const c of diningArchetypesWithReasons(input, { designRules: { servingPath: true } }).candidates) {
        for (const i of c.items) expect(convexPolygonsOverlap(footprintCorners(footprintOf(i, PRODUCT_DIMS.get(i.productId)!, polygon)), arc), i.id).toBe(false);
      }
    }
  });

  it('gate parity: evaluateDiningLayout scores a candidate exactly as the generator did', () => {
    for (const make of [CASE1, CASE2]) {
      const options = { designRules: { servingPath: true } };
      const gen = diningArchetypesWithReasons(make(), options);
      for (const c of gen.candidates.slice(0, 4)) {
        const ev = evaluateDiningLayout(make(), c.items, gen.candidates, options)!;
        expect(ev.valid).toBe(true);
        expect(ev.costs.servingPath).toBeCloseTo(c.costs.servingPath!, 9);
        expect(ev.score).toBeCloseTo(c.score, 8);
        expect(ev.rank).toBe(gen.candidates.filter((o) => o.score < c.score - 1e-9).length + 1);
      }
      // Without the option the term is absent, as before.
      expect(evaluateDiningLayout(make(), gen.candidates[0]!.items, gen.candidates)!.costs).not.toHaveProperty('servingPath');
    }
  });

  it('the lower bound is 0 near the source, grows with distance and caps at 6', () => {
    const shape = (x: number, z: number) => footprintCorners({ cx: x, cz: z, width: 1.6, depth: 0.9, rotationY: 0 });
    const at = (...points: [number, number][]) => points.map((point) => ({ point }));
    expect(servingLowerBoundCost(at([1.8, 0.3]), [shape(1.8, 1.2)])).toBe(0);
    expect(servingLowerBoundCost([], [shape(1.8, 9)])).toBe(0);
    expect(servingLowerBoundCost(at([0, 0]), [shape(1.8, 3.8)])).toBeGreaterThan(0);
    expect(servingLowerBoundCost(at([0, 0]), [shape(1.8, 30)])).toBe(6);
    expect(servingLowerBoundCost(at([1.8, 1.2]), [shape(1.8, 1.2)])).toBe(0);
    // a snapped source (inside or beside a solid) loses its slack, a source in the open does not
    expect(servingLowerBoundCost([{ point: [0, 0], slack: 0.8 }], [shape(1.8, 3.8)])).toBeLessThan(servingLowerBoundCost(at([0, 0]), [shape(1.8, 3.8)]));
    expect(sourceSnapSlack([0.5, 0.5], [footprintCorners({ cx: 0.4, cz: 0.4, width: 0.7, depth: 0.7, rotationY: 0 })])).toBeGreaterThan(0);
    expect(sourceSnapSlack([3, 3], [footprintCorners({ cx: 0.4, cz: 0.4, width: 0.7, depth: 0.7, rotationY: 0 })])).toBe(0);
  });

  it('the lower bound never exceeds the real distance cost: open and ringed tables, sources in the open, on the wall line and inside a solid', () => {
    const poly = rectangle(7, 5);
    const fridge = item('fr', 'fridge', 0.4, 0.4, 0);
    let checked = 0, ringed = 0;
    for (const source of [[0.5, 0.5], [0.2, 2.5], [3.5, 0.2], [6.8, 4.8]] as [number, number][]) for (const fixed of [[], [fridge]]) {
      const context: LayoutContext = { roomType: 'DINING', openings: [], servingSources: [{ kind: 'kitchenDoor', point: source, openingId: 'k' }] };
      for (let x = 1.2; x <= 5.8; x += 0.7) for (let z = 1.2; z <= 3.8; z += 0.65) for (const theta of [0, Math.PI / 2, 0.6]) for (const [per, ends] of [[2, 0], [3, 2], [1, 1]] as const) {
        const set = diningSet(x, z, per, ends, theta), items = [...fixed, ...set], input = inputOf(items, { polygon: poly, context });
        const m = servingPathRule.measure({ input, items, caches: createRuleCaches() });
        if (!m) continue;
        const tableShape = footprintCorners(footprintOf(set[0]!, PRODUCT_DIMS.get('table')!, poly));
        const shapes = [tableShape, ...set.slice(1).map((c) => footprintCorners(footprintOf(c, PRODUCT_DIMS.get('chair')!, poly))).filter((sh) => polygonDistance(sh, tableShape) <= 0.3)];
        const solids = fixed.map((f) => footprintCorners(footprintOf(f, PRODUCT_DIMS.get(f.productId)!, poly)));
        const lb = servingLowerBoundCost([{ point: source, slack: sourceSnapSlack(source, solids) }], shapes);
        const real = m.servingReachable === 0 ? 9 : Math.min(6, Math.max(0, m.servingDistanceM - 1.5) * 2);
        checked++; if (m.servingPointsFallback) ringed++;
        expect(lb, `${source} fixed=${fixed.length} table=(${x},${z},${theta}) per=${per} ends=${ends}`).toBeLessThanOrEqual(real + 1e-9);
      }
    }
    expect(ringed).toBeGreaterThan(20);
    expect(checked).toBeGreaterThan(200);
  });
});

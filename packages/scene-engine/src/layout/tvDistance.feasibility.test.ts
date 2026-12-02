import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { tvViewingDistance } from './designStandards';
import { evaluateLayoutQuality, type QualityContext } from './functionalQuality';
import { buildRelationGraph, evaluateRelationGraph } from './graph';
import { seatingArchetypesWithReasons } from './seatingArchetypes';
import type { LayoutInput } from './types';

/*
 * Phase 3 owner decision 3 (2026-12-02): the screen-size-aware TV distance stays; the small-TV far floor (32": floor max 3.0 m) is
 * evaluated in large rooms and under both intents, and a geometrically feasible room is never declared impossible only because the
 * PREFERRED (ideal) distance cannot be reached: a preferred miss is comfort, the floor band is the only minimum.
 *
 * Fixture: 6 m wide room of depth `d`, TV unit 1.6 x 0.4 against the north wall (screen front z 0.6), sofa 2.0 x 0.9 facing north,
 * no coffee table. Sofa centre z = 0.6 + distance + 0.45.
 */
const inch = (d: number) => d * 0.0254 * 0.87;
const room = (d: number, w = 6) => RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]], ceilingHeight: 2.7,
  openings: [{ id: 'entry', type: 'DOOR', wallIndex: 3, offset: 0.2, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' }],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});
const dims = (productId: string, width: number, depth: number, height: number, categorySlug: string, anchorType: ProductDims['anchorType'] = 'FLOOR'): ProductDims =>
  ({ productId, width, depth, height, anchorType, allowedAnchors: [anchorType], categorySlug });
const productsFor = (screenInch: number) => new Map<string, ProductDims>([
  ['sofa', dims('sofa', 2.0, 0.9, 0.85, 'kanepe')], ['unit', { ...dims('unit', 1.6, 0.4, 0.5, 'tv-unitesi'), carriesItems: true }],
  ['tv', dims('tv', inch(screenInch), 0.08, 0.5, 'televizyon', 'SURFACE')],
]);
const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1, ...extra });
const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('00000000-0000-4000-8000-000000000001'), items });
const living = (distance: number): PlacedItem[] => [
  item('sofa', 'sofa', 3, 0.6 + distance + 0.45, Math.PI), item('unit', 'unit', 3, 0.4, 0),
  item('tv', 'tv', 3, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.4 } }),
];
type Intent = 'tv' | 'conversation';
/** The legacy gate report and the graph report (default graph options) of one layout. */
const judge = (distance: number, depth: number, screenInch: number, seatingIntent: Intent) => {
  const items = living(distance), products = productsFor(screenInch);
  const ctx: QualityContext = { room: room(depth), products, mode: 'full', geometric: false, seatingIntent };
  const legacy = evaluateLayoutQuality(scene(items), ctx);
  const g = buildRelationGraph({
    entities: items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor, ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}) })),
    products, baseline: scene(items), relations: [], intent: { mode: 'full', scopeIds: new Set(items.map((i) => i.id)), lockedIds: new Set(), seatingIntent },
  });
  const graph = evaluateRelationGraph(g, scene(items), ctx).report;
  const focal = (r: typeof legacy) => r.functional.violations.find((v) => v.ruleId === 'seating.focalDistance');
  return { legacy, graph, legacyFocal: focal(legacy), graphFocal: focal(graph) };
};

describe('TV distance feasibility (owner decision 3)', () => {
  it('32" bands: floor 1.5-3.0 m (clamped), preferred 1.5-2.03 m; a large room does not widen the floor, a shallow one clips only preferred', () => {
    const free = tvViewingDistance(inch(32));
    expect(free.floor).toEqual([1.5, 3.0]);
    expect(free.preferred[1]).toBeCloseTo(2.032, 3);
    expect(tvViewingDistance(inch(32), 8).floor).toEqual([1.5, 3.0]);
    expect(tvViewingDistance(inch(32), 8).clipped).toBe(false);
    const shallow = tvViewingDistance(inch(32), 1.6);
    expect(shallow.floor).toEqual([1.5, 3.0]);
    expect(shallow.preferred).toEqual([1.5, 1.6]);
  });

  it('a 32" TV in a 9 m deep room: 2.6 m is a preferred miss (comfort only, functional ok) in the gate and the graph', () => {
    const r = judge(2.6, 9, 32, 'tv');
    for (const v of [r.legacyFocal, r.graphFocal]) expect(v).toMatchObject({ severity: 'comfort' });
    expect(r.legacy.functional.ok).toBe(true);
    expect(r.graph.functional.ok).toBe(true);
  });

  it('a 32" TV beyond its 3.0 m far floor is a floor violation under the tv intent, and is not judged at all under conversation', () => {
    const tv = judge(3.4, 9, 32, 'tv');
    for (const v of [tv.legacyFocal, tv.graphFocal]) expect(v).toMatchObject({ severity: 'floor', evidence: { limit: [1.5, 3.0] } });
    const conv = judge(3.4, 9, 32, 'conversation');
    expect(conv.legacyFocal).toBeUndefined();
    expect(conv.graphFocal).toBeUndefined();
    expect(conv.legacy.functional.ok).toBe(true);
    expect(conv.graph.functional.ok).toBe(true);
  });

  it('a room too shallow for the preferred band but deep enough for the floor: not a violation at all (preferred clipped to the room)', () => {
    // 65" (preferred 2.48-4.13 m, floor 1.98-5.0 m) in a 3.4 m deep room: the room offers 3.4 - 0.4 - 0.9 = 2.1 m. Sofa against the back wall.
    const r = judge(2.1, 3.4, 65, 'tv');
    expect(r.legacyFocal).toBeUndefined();
    expect(r.graphFocal).toBeUndefined();
    expect(r.legacy.functional.ok && r.graph.functional.ok).toBe(true);
  });

  it.each([['tv'], ['conversation']] as const)('generator (%s): a 32" TV in a 9 m and in a shallow 2.9 m room still yields feasible groups', (intent) => {
    for (const depth of [9, 2.9]) {
      const products = productsFor(32), items = living(Math.min(2.2, depth - 0.6 - 0.9 - 0.05));
      const r = room(depth);
      const input: LayoutInput = {
        room: r, scene: scene(items), products, fixtures: new Map(),
        requests: items.map((i) => ({ itemId: i.id, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.anchor })),
        relations: { items: items.map((i) => ({ item: i.id, ...(i.parentItemId ? { onSurface: i.parentItemId } : {}) })) },
        allowMoveManual: true,
      };
      const gen = seatingArchetypesWithReasons(input, { intent });
      expect(gen.candidates.length, `${intent} depth ${depth}: ${JSON.stringify(gen.rejected)}`).toBeGreaterThan(0);
      expect(gen.reasons).not.toContain('NO_FEASIBLE_CANDIDATE');
      const best = gen.candidates[0]!;
      if (intent === 'tv') {
        // The cheapest group keeps the main seat inside the floor band (the preferred band is a zero-cost zone, not a hard limit).
        expect(best.metrics.tvDistanceM).toBeGreaterThanOrEqual(1.5 - 1e-6);
        expect(best.metrics.tvDistanceM).toBeLessThanOrEqual(3.0 + 1e-6);
      }
    }
  });
});

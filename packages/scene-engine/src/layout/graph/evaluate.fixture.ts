import { RoomDocumentSchema, emptyScene, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../../validation';
import { evaluateLayoutQuality, type LayoutQualityReport, type QualityContext, type QualityViolation } from '../functionalQuality';
import type { LayoutRelation } from '../relations';
import { evaluateRelationGraph } from './evaluate';
import { buildRelationGraph } from './graph';
import { LEGACY_GRAPH_OPTIONS, type GraphOptions, type RelationGraph } from './types';

/*
 * Shared fixtures of evaluate.parity.test.ts and diff.test.ts (not a test file).
 * AI-33 Phase 2 (design 5.4, 8.5 I3): with LEGACY_GRAPH_OPTIONS the graph evaluator reproduces the legacy gate (evaluateLayoutQuality)
 * violation for violation: ruleId, itemIds, severity, status, measured (1e-9) and limit, counted and ignored, plus the report metrics.
 * Fixtures: every functionalQuality.test.ts scene, the 10 living-guard.spec.ts parity layouts (engine copy of their item lists), the
 * exact-scenario-7 start scenes (GOOD_START, GOOD_START_FLOOR, BAD_START) and three bench final scenes (poses from the bench metrics,
 * rounded to 4 decimals as recorded), and the bed applicability cases agent C flagged (one edge per nightstand; non-yatak sleeping anchor).
 * The graph is built with the evaluated scene as its baseline (the unambiguous case: legacy best view at baseline = in the scene).
 * Order inside a report is not compared (the graph emits in template order, FQ in its section order); everything else is.
 */

export const PI = Math.PI, H = PI / 2;
export const room = (w = 6, d = 5, openings: unknown[] = [{ id: 'entry', type: 'DOOR', wallIndex: 3, offset: 0.2, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' }]) =>
  RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]], ceilingHeight: 2.7, openings, capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
export const dims = (productId: string, width: number, depth: number, height: number, categorySlug: string, anchorType: ProductDims['anchorType'] = 'FLOOR', extra: Partial<ProductDims> = {}): ProductDims =>
  ({ productId, width, depth, height, anchorType, allowedAnchors: [anchorType], categorySlug, ...extra });
export const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1, ...extra });
export const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('00000000-0000-4000-8000-000000000001'), items });

/** Comparable form of a violation (legacy fields only; the graph's additive fields are not part of parity). */
export const norm = (v: QualityViolation) => JSON.stringify({
  ruleId: v.ruleId, severity: v.severity, itemIds: v.itemIds, status: v.status ?? null,
  measured: Math.round(v.evidence.measured * 1e9) / 1e9, unit: v.evidence.unit,
  limit: typeof v.evidence.limit === 'number' ? Math.round(v.evidence.limit * 1e9) / 1e9 : v.evidence.limit.map((x) => Math.round(x * 1e9) / 1e9),
});
export const sorted = (vs: readonly QualityViolation[]) => vs.map(norm).sort();

export interface ParityCase {
  items: PlacedItem[];
  room?: RoomDocument;
  products: ReadonlyMap<string, ProductDims>;
  ctx?: Partial<QualityContext>;
  relations?: LayoutRelation[];
  options?: Partial<GraphOptions>;
}

/** Builds the graph for a case (baseline = ctx.baseline or the scene itself; scope = ctx.scope or every item). */
export function graphOf(c: ParityCase): RelationGraph {
  const baseline = c.ctx?.baseline ?? scene(c.items);
  const ids = c.items.map((i) => i.id);
  return buildRelationGraph({
    entities: [...new Map([...baseline.items, ...c.items].map((i) => [i.id, { id: i.id, productId: i.productId, anchor: i.anchor, ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}) }])).values()],
    products: c.products, baseline, relations: c.relations ?? [],
    intent: { mode: c.ctx?.mode ?? 'full', scopeIds: c.ctx?.scope ?? new Set(ids), lockedIds: new Set(), ...(c.ctx?.seatingIntent ? { seatingIntent: c.ctx.seatingIntent } : {}) },
    options: c.options ?? LEGACY_GRAPH_OPTIONS,
  });
}

/** Legacy and graph reports of one case. */
export function bothReports(c: ParityCase): { legacy: LayoutQualityReport; graph: LayoutQualityReport; g: RelationGraph; e: ReturnType<typeof evaluateRelationGraph> } {
  const qctx: QualityContext = { room: c.room ?? room(), products: c.products, mode: 'full', geometric: false, ...c.ctx };
  const legacy = evaluateLayoutQuality(scene(c.items), { ...qctx, ...(c.relations?.length ? { relations: c.relations } : {}) });
  const g = graphOf(c);
  const e = evaluateRelationGraph(g, scene(c.items), qctx);
  return { legacy, graph: e.report, g, e };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// functionalQuality.test.ts fixtures (copied; that file is the legacy oracle and stays untouched)
// ---------------------------------------------------------------------------------------------------------------------------------
export const FQ_PRODUCTS = new Map<string, ProductDims>([
  ['sofa', dims('sofa', 2.0, 0.9, 0.85, 'kanepe')], ['armchair', dims('armchair', 0.8, 0.8, 0.8, 'koltuk')], ['bigArmchair', dims('bigArmchair', 0.9, 0.9, 0.8, 'koltuk')],
  ['coffee', dims('coffee', 1.0, 0.6, 0.4, 'sehpa')], ['unit', { ...dims('unit', 1.6, 0.4, 0.5, 'tv-unitesi'), carriesItems: true }],
  ['tv', dims('tv', 1.2, 0.08, 0.7, 'televizyon', 'SURFACE')], ['table', dims('table', 1.6, 0.9, 0.75, 'yemek-masasi')], ['longTable', dims('longTable', 2.4, 1.0, 0.75, 'yemek-masasi')], ['chair', dims('chair', 0.45, 0.5, 0.9, 'sandalye')],
  ['shelf', dims('shelf', 0.8, 0.35, 1.8, 'kitaplik')], ['plant', dims('plant', 0.4, 0.4, 0.5, 'bitki')],
  ['bed', dims('bed', 1.72, 2.14, 1.05, 'yatak')], ['ns', dims('ns', 0.48, 0.4, 0.55, 'komodin')], ['wardrobe', dims('wardrobe', 2.2, 0.62, 2.18, 'gardirop')],
  ['bunk', dims('bunk', 1.0, 2.0, 1.6, 'ranza')],
]);
const living = (o: { sofa?: [number, number, number]; unitZ?: number; coffee?: [number, number] | null } = {}): PlacedItem[] => {
  const unitZ = o.unitZ ?? 0.4;
  return [
    item('sofa', 'sofa', ...(o.sofa ?? [3, 4.4, PI])),
    item('unit', 'unit', 3, unitZ, 0),
    item('tv', 'tv', 3, unitZ, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: unitZ } }),
    ...(o.coffee === null ? [] : [item('coffee', 'coffee', ...(o.coffee ?? [3, 3.2]))]),
  ];
};
const dining = (tz = 2.5, edit: (c: PlacedItem, i: number) => PlacedItem = (c) => c): PlacedItem[] => [
  item('table', 'table', 3, tz, 0),
  ...[-0.55, 0, 0.55].flatMap((u, i) => [item(`n${i}`, 'chair', 3 + u, tz - 0.76, 0), item(`s${i}`, 'chair', 3 + u, tz + 0.76, PI)]).map(edit),
];
const tuck = (ids: string[], under = 0.08) => (c: PlacedItem) => (ids.includes(c.id)
  ? { ...c, position: { ...c.position, z: 2.5 + Math.sign(c.position.z - 2.5) * (0.45 - under + 0.25) } } : c);
const tv = [item('unit', 'unit', 3, 0.3, 0), item('tv', 'tv', 3, 0.3, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.3 } })];
const bedRoom = room(4.2, 4.8);
const bedroom = (o: { ns?: [number, number][]; wardrobe?: [number, number] } = {}) => [
  item('bed', 'bed', 2.1, 3.71, PI), ...(o.ns ?? [[0.97, 4.58], [3.23, 4.58]]).map(([x, z], i) => item(`ns${i}`, 'ns', x, z, PI)),
  item('wardrobe', 'wardrobe', ...(o.wardrobe ?? [0.34, 2.3]), PI / 2),
];
const withTv = (width: number) => { const p = new Map(FQ_PRODUCTS); p.set('tv', dims('tv', width, 0.08, 0.7, 'televizyon', 'SURFACE')); return p; };
const inch = (d: number) => d * 0.0254 * 0.87;
const low = new Map(FQ_PRODUCTS); low.set('table', dims('table', 1.6, 0.9, 0.45, 'yemek-masasi'));
const zones = (sofaX: number) => [item('sofa', 'sofa', sofaX, 4.4, PI), ...dining(2.5).map((c) => ({ ...c, position: { ...c.position, x: c.position.x + 1.5 } }))];
const shallow = [item('sofa', 'sofa', 3, 2.85, PI), item('unit', 'unit', 3, 0.2, 0),
  item('tv', 'tv', 3, 0.2, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.2 } }), item('coffee', 'coffee', 3, 1.65)];
const four = [item('table', 'longTable', 3, 2.5, 0), ...[-0.9, -0.3, 0.3, 0.9].flatMap((u, i) => [item(`n${i}`, 'chair', 3 + u, 2.5 - 0.81, 0), item(`s${i}`, 'chair', 3 + u, 2.5 + 0.81, PI)])];
const ends = [...dining(), item('e0', 'chair', 3 - 1.11, 2.5, PI / 2), item('e1', 'chair', 3 + 1.11, 2.5, -PI / 2)];
const fq = (items: PlacedItem[], o: Omit<ParityCase, 'items' | 'products'> & { products?: ReadonlyMap<string, ProductDims> } = {}): ParityCase => ({ items, products: FQ_PRODUCTS, ...o });

const turnedChair = (c: PlacedItem) => (c.id === 'n1' ? { ...c, rotationY: PI / 2 } : c);
const room8 = room(8, 9);
const targetedBase = (coffeeZ: number) => [...living({ coffee: [3, coffeeZ] }), ...dining(7, turnedChair)];
const targeted = (before: number, after: number): ParityCase => fq(targetedBase(after), { room: room8, ctx: { mode: 'targeted', scope: new Set(['coffee']), baseline: scene(targetedBase(before)) } });

export const FQ_CASES: Record<string, ParityCase> = {
  living: fq(living()),
  sofaTurned: fq(living({ sofa: [3, 4.4, PI / 2] })),
  armchairComfort: fq([...living(), item('arm', 'armchair', 1.65, 3.2, PI / 2)]),
  unitNear: fq(living({ unitZ: 2.0 })), unitCloser: fq(living({ unitZ: 2.15 })), unitTooNear: fq(living({ unitZ: 2.45 })),
  tv32: fq(living({ unitZ: 1.15 }), { products: withTv(inch(32)) }), tv75near: fq(living({ unitZ: 2.0 }), { products: withTv(inch(75)) }), tv75: fq(living(), { products: withTv(inch(75)) }),
  shallow: fq(shallow, { room: room(6, 3.3) }), shallowInDeep: fq(shallow),
  plant: fq([...living({ coffee: null }), item('plant', 'plant', 3, 1.5)]),
  shelfBlocks: fq([...living({ coffee: null }), item('shelf', 'shelf', 3, 1.5)]),
  chairBlocks: fq([...living({ coffee: null }), item('table', 'table', 4.3, 1.5, PI / 2), item('c1', 'chair', 3.1, 1.5, PI / 2)]),
  facesAway: fq([...living(), item('arm', 'armchair', 1.65, 3.2, 0)]),
  coffeeFloor: fq(living({ coffee: [3, 3.45] })), coffeeComfort: fq(living({ coffee: [3, 3.33] })), coffeeAesthetic: fq(living({ coffee: [3.3, 3.2] })),
  armchairTvWatching: fq([...tv, item('big', 'bigArmchair', 2.5, 3.5, PI), item('arm', 'armchair', 3.6, 3.5, PI)]),
  armchairTvAway: fq([...tv, item('big', 'bigArmchair', 2.5, 3.5, PI / 2), item('arm', 'armchair', 3.6, 3.5, -PI / 2)]),
  conversation: fq(living({ sofa: [3, 4.4, PI - 0.8], coffee: null }), { ctx: { seatingIntent: 'conversation' } }),
  conversationAsTv: fq(living({ sofa: [3, 4.4, PI - 0.8], coffee: null })),
  dining33: fq(dining()),
  chairFloor: fq(dining(2.5, (c) => (c.id === 'n1' ? { ...c, rotationY: PI / 2 } : c))),
  chairComfort: fq(dining(2.5, (c) => (c.id === 'n1' ? { ...c, rotationY: 0.4 } : c))),
  tuckedComfort: fq(dining(2.5, (c) => (c.id === 's1' ? { ...c, position: { ...c.position, z: c.position.z + 0.2 } } : c))),
  tuckedFloor: fq(dining(2.5, (c) => (c.id === 's1' ? { ...c, position: { ...c.position, z: c.position.z + 0.4 } } : c))),
  tuckOk: fq(dining(2.5, tuck(['n1', 's1']))), tuck16: fq(dining(2.5, tuck(['n1'], 0.16))), tuck20: fq(dining(2.5, tuck(['n1'], 0.2))),
  tuckCorner: fq(dining(2.5, tuck(['n0']))), tuckLowTable: fq(dining(2.5, tuck(['n1'])), { products: low }),
  pull171: fq(dining(1.71)), pull171tucked: fq(dining(1.71, (c) => (c.id === 'n1' ? { ...c, position: { ...c.position, z: 1.71 - 0.62 } } : c))),
  pull12tucked: fq(dining(1.2, (c) => (c.id === 'n1' ? { ...c, position: { ...c.position, z: 1.2 - 0.62 } } : c))), pull12: fq(dining(1.2)),
  eight44: fq(four), eight3311: fq(ends),
  zonesFar: fq(zones(1.1)), zonesComfort: fq(zones(2.0)), zonesFloor: fq(zones(3.0)),
  tvOnFloor: fq([item('tv', 'tv', 3, 1)]), tvNoParent: fq([item('tv', 'tv', 3, 1, 0, { anchor: 'SURFACE' })]),
  bedroom: fq(bedroom(), { room: bedRoom }), bedSideBlocked: fq(bedroom({ wardrobe: [1.0, 2.5] }), { room: bedRoom }),
  bedDetachedNs: fq(bedroom({ ns: [[0.5, 4.58], [3.7, 4.58]] }), { room: bedRoom }),
  bedOutOfScope: fq(bedroom({ wardrobe: [1.0, 2.5] }), { room: bedRoom, ctx: { scope: new Set(['ns0']) } }),
  targetedSame: targeted(3.45, 3.43), targetedNew: targeted(3.2, 3.45), targetedWorse: targeted(3.45, 3.6),
  fullAtInput: fq(living({ sofa: [3, 4.4, PI / 2] }), { ctx: { baseline: scene(living({ sofa: [3, 4.4, PI / 2] })) } }),
  fullMoved: fq(living({ sofa: [3.1, 4.4, PI / 2] }), { ctx: { baseline: scene(living({ sofa: [3, 4.4, PI / 2] })) } }),
  several: fq([...living({ sofa: [3, 4.4, PI / 2], coffee: [3, 3.45] }), item('shelf', 'shelf', 5.5, 3.5, 0)], { room: room(8, 9) }),
  geometric: fq(living(), { ctx: { geometric: undefined } }),
  // Agent C's notes: one beside:bedside>bed edge per nightstand (FQ: one bed.nightstand per bed); clearance:bed.sides bound for every
  // sleeping anchor, FQ judges only a yatak (BEDROOM_BED): a ranza next to it changes nothing, two yatak switch the bed rules off.
  bedBothNsDetached: fq(bedroom({ ns: [[0.4, 4.58], [3.8, 4.58]] }), { room: bedRoom }),
  bedWithBunk: fq([...bedroom({ ns: [[0.5, 4.58], [3.7, 4.58]] }), item('bunk', 'bunk', 3.5, 1.2, 0)], { room: bedRoom }),
  twoBeds: fq([...bedroom({ ns: [[0.5, 4.58], [3.7, 4.58]] }), item('bed2', 'bed', 2.1, 1.1, 0)], { room: bedRoom }),
};

// ---------------------------------------------------------------------------------------------------------------------------------
// living-guard.spec.ts parity layouts (engine copy)
// ---------------------------------------------------------------------------------------------------------------------------------
const lgDims = (categorySlug: string, width: number, depth: number, height: number): ProductDims =>
  ({ width, depth, height, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug } as ProductDims);
const LG_PRODUCTS = new Map<string, ProductDims>([
  ['table', lgDims('yemek-masasi', 1.3, 0.9, 0.75)], ['chair', lgDims('sandalye', 0.5, 0.62, 0.93)], ['sofa', lgDims('kanepe', 1.987, 0.956, 0.85)],
  ['coffee', lgDims('sehpa', 1.016, 0.483, 0.46)], ['rug', lgDims('hali', 2.444, 1.531, 0.02)], ['unit', lgDims('tv-unitesi', 1.76, 0.4, 0.58)],
  ['tv', { ...lgDims('televizyon', 0.906, 0.298, 0.55), anchorType: 'SURFACE', allowedAnchors: ['WALL', 'SURFACE'] } as ProductDims],
]);
const at = (id: string, productId: string, x: number, z: number, rotationY: number, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'AI', position: { x, y: 0, z }, rotationY, ...extra });
const lgDining = [
  at('t', 'table', 3.05, 3.05, H), at('c1', 'chair', 2.23, 3.375, H), at('c2', 'chair', 2.23, 2.725, H),
  at('c3', 'chair', 3.87, 3.375, -H), at('c4', 'chair', 3.87, 2.725, -H),
];
const lgLiving = (sofa: [number, number, number], unit: [number, number, number], coffee: [number, number, number]) => [
  at('s', 'sofa', ...sofa), at('u', 'unit', ...unit), at('k', 'coffee', ...coffee),
  at('tv', 'tv', unit[0], unit[1], unit[2], { anchor: 'SURFACE', parentItemId: 'u', position: { x: unit[0], y: 0.58, z: unit[1] } }),
];
const lgInput = [...lgDining, ...lgLiving([0.4786, 4.875, H], [4.7995, 4.875, -H], [1.648, 4.875, -H])];
const lgMess = [...lgDining, ...lgLiving([1.25, 6.0214, PI], [2.7, 0.2005, 0], [1.25, 4.852, 0])];
const lgRun = [...lgDining, ...lgLiving([1.375, 4.375, 0], [4.7995, 5.25, -H], [1.375, 5.5444, PI])];
const lgSound = (coffeeX = 2.12) => [...lgDining.map((d) => ({ ...d, position: { ...d.position, z: d.position.z - 1.5 } })), ...lgLiving([1.0, 5.2, H], [4.8, 5.2, -H], [coffeeX, 5.2, -H])];
const lgRoom = room(5, 6.5, []);
const lg = (items: PlacedItem[]): ParityCase => ({ items, products: LG_PRODUCTS, room: lgRoom });
export const LG_CASES: Record<string, ParityCase> = {
  input: lg(lgInput), mess: lg(lgMess), run: lg(lgRun), sound: lg(lgSound()), coffeeNear: lg(lgSound(1.94)), coffeeFar: lg(lgSound(2.44)),
  coffeeBehind: lg([...lgSound().filter((i) => i.id !== 'k'), at('k', 'coffee', 0.25, 5.2, -H)]),
  chairInLine: lg([...lgSound(), at('c9', 'chair', 3, 5.2, 0)]), noCoffee: lg(lgSound().filter((i) => i.id !== 'k')),
  turned: lg([...lgDining, ...lgLiving([0.4786, 4.875, 0], [4.7995, 4.875, -H], [1.648, 4.875, -H])]),
};

// ---------------------------------------------------------------------------------------------------------------------------------
// exact-scenario-7 (apps/api/test/placement-bench/exact-scenario-7.ts; products from checklist-geometry.ts / the bench catalogue)
// ---------------------------------------------------------------------------------------------------------------------------------
export const E7_PRODUCTS = new Map<string, ProductDims>([
  ['sofa', dims('sofa', 1.987, 0.956, 0.847, 'kanepe')],
  ['tv', dims('tv', 0.906, 0.298, 0.554, 'televizyon', 'SURFACE')],
  ['unit', dims('unit', 1.759999990463256, 0.40005126892820003, 0.5799346872472846, 'tv-unitesi', 'FLOOR', { carriesItems: true })],
  ['table', dims('table', 1.300002217292786, 0.9000473128911449, 0.75, 'yemek-masasi')],
  ['chair', dims('chair', 0.5004116697358261, 0.619797785295887, 0.9296399354934692, 'sandalye')],
]);
export const E7_ROOM = room(5, 6.5, [
  { id: 'entry', type: 'DOOR', wallIndex: 0, offset: 0.9, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
  { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 2, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
]);
const UNIT_H = 0.5799346872472846;
const e7tv = (x: number, z: number, r: number) => item('tv', 'tv', x, z, r, { anchor: 'SURFACE', parentItemId: 'unit', position: { x, y: UNIT_H, z } });
const e7dining = (tx: number, tz: number) => [
  item('table', 'table', tx, tz, H),
  item('chair-1', 'chair', tx - 0.82, tz + 0.325, H), item('chair-2', 'chair', tx - 0.82, tz - 0.325, H),
  item('chair-3', 'chair', tx + 0.82, tz + 0.325, -H), item('chair-4', 'chair', tx + 0.82, tz - 0.325, -H),
];
const E7_GOOD = () => [...e7dining(2.5, 1.8), item('sofa', 'sofa', 0.47861434195061814, 4.875, H), item('unit', 'unit', 4.7994743655359, 4.875, -H), e7tv(4.7994743655359, 4.875, -H)];
const E7_GOOD_FLOOR = () => E7_GOOD().map((i) => (i.id === 'sofa' ? { ...i, position: { ...i.position, x: 1.92 } } : i));
const E7_BAD = () => [
  item('table', 'table', 3.0500236564455734, 3.0500011086463936, H),
  ...[[2.2301011073520574, 3.37500166296959, H], [2.2301011073520574, 2.725000554323197, H], [3.8699462055390894, 3.37500166296959, -H], [3.8699462055390894, 2.725000554323197, -H]]
    .map(([x, z, r], i) => item(`chair-${i + 1}`, 'chair', x!, z!, r!)),
  item('sofa', 'sofa', 1.25, 6.021385658049382, -PI), item('unit', 'unit', 2.7, 0.20052563446410002, 0), e7tv(2.7, 0.20052563446410002, 0),
];
/** Final scenes from the bench metrics (exact7 `final.poses`, 4 decimals) of three arms. */
const finalOf = (p: Record<string, [number, number, number]>) => Object.entries(p).map(([id, [x, z, r]]) => (id === 'tv' ? e7tv(x, z, r)
  : item(id, id.startsWith('chair') ? 'chair' : id, x, z, r)));
const E7_FINAL_GOOD_ON = finalOf({ table: [2.45, 1.45, 1.5708], 'chair-1': [1.7701, 1.775, 1.5708], 'chair-2': [1.7701, 1.125, 1.5708], 'chair-3': [3.1299, 1.775, -1.5708],
  'chair-4': [3.1299, 1.125, -1.5708], sofa: [2.0419, 4.875, 1.5708], unit: [4.77, 4.875, -1.5708], tv: [4.77, 4.875, -1.5708] });
const E7_FINAL_BAD_ON = finalOf({ table: [2.45, 4.85, 1.5708], 'chair-1': [1.7701, 5.175, 1.5708], 'chair-2': [1.7701, 4.525, 1.5708], 'chair-3': [3.1299, 5.175, -1.5708],
  'chair-4': [3.1299, 4.525, -1.5708], sofa: [2.9, 2.7081, 3.1416], unit: [3.5, 0.23, 0], tv: [3.5, 0.23, 0] });
const E7_FINAL_BAD_CLEAN_OFF = finalOf({ table: [1.25, 4.375, 0], 'chair-1': [1.55, 5.0549, -3.1416], 'chair-2': [1.55, 3.6951, 0], 'chair-3': [0.95, 5.0549, -3.1416],
  'chair-4': [0.95, 3.6951, 0], sofa: [2.1214, 1.625, 1.5708], unit: [4.7995, 1.625, -1.5708], tv: [4.7995, 1.625, -1.5708] });
const e7 = (items: PlacedItem[], o: Partial<ParityCase> = {}): ParityCase => ({ items, products: E7_PRODUCTS, room: E7_ROOM, ...o });
export const E7_CASES: Record<string, ParityCase> = {
  goodStart: e7(E7_GOOD()), goodStartFloor: e7(E7_GOOD_FLOOR()), badStart: e7(E7_BAD()),
  finalGoodOn: e7(E7_FINAL_GOOD_ON), finalBadOn: e7(E7_FINAL_BAD_ON), finalBadCleanOff: e7(E7_FINAL_BAD_CLEAN_OFF),
  // The rearrange the bench runs: mode 'place' over every item, baseline = the start scene (graph built from that baseline).
  finalBadOnPlace: e7(E7_FINAL_BAD_ON, { ctx: { mode: 'place', baseline: scene(E7_BAD()) } }),
  // LLM relations as the bench's clean scripts send them (sofa facing the unit, TV on the unit, chairs beside the table).
  goodStartRelations: e7(E7_GOOD(), { relations: [
    { item: 'sofa', facing: 'unit' }, { item: 'tv', onSurface: 'unit' }, { item: 'chair-1', beside: { itemId: 'table', side: 'left', gapM: 0.1 } },
  ] as LayoutRelation[] }),
};


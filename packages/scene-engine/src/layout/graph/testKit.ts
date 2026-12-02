/**
 * AI-33 Phase 2, agent D: kit for the 10 generalization scenes (design 8.3, scenes.test.ts). Not a test file. Reuses the conventions and
 * helpers of kit.fixture.ts (an item faces (sin r, cos r); wall 0 is north, z = 0) and adds rooms of any size, the exact-scenario-7 bench
 * products, a table lamp, and one call that judges a scene with the legacy gate AND the graph (same context, `geometric: false`).
 */
import { RoomDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../../validation';
import { validateScene } from '../../validation';
import { evaluateLayoutQuality, type LayoutQualityReport, type QualityContext, type QualityViolation } from '../functionalQuality';
import type { LayoutRelation } from '../relations';
import { buildRelationGraph } from './graph';
import { evaluateRelationGraph } from './evaluate';
import { PRODUCTS as BASE_PRODUCTS, dims, entityOf, item, scene } from './kit.fixture';
import type { GraphEvaluation, GraphIntent, GraphOptions, RelationGraph } from './types';

export { PI, dims, item, scene, entityOf, edgesOf, groupOf, roleOf } from './kit.fixture';

/** A w x d room, door on the west wall near the north corner (as functionalQuality.test.ts). */
export const room = (w = 6, d = 5): RoomDocument => RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]], ceilingHeight: 2.7,
  openings: [{ id: 'entry', type: 'DOOR', wallIndex: 3, offset: 0.2, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' }],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});

/** kit.fixture products plus the exact-scenario-7 bench products (same dims as checklist-geometry.ts / fixtures/catalogue.json) and lamps. */
export const PRODUCTS = new Map<string, ProductDims>([
  ...BASE_PRODUCTS,
  ['table130', dims('table130', 1.300002217292786, 0.9000473128911449, 0.75, 'yemek-masasi')],
  ['chair062', dims('chair062', 0.5004116697358261, 0.619797785295887, 0.9296399354934692, 'sandalye')],
  ['gSofa', dims('gSofa', 1.987, 0.956, 0.847, 'kanepe')],
  ['gTv', dims('gTv', 0.906, 0.298, 0.554, 'televizyon', 'SURFACE')],
  ['unit176', dims('unit176', 1.759999990463256, 0.40005126892820003, 0.5799346872472846, 'tv-unitesi', 'FLOOR', { carriesItems: true })],
  // A desk carries items (the table lamp of scene 6 stands on it).
  ['desk', dims('desk', 1.4, 0.7, 0.75, 'calisma-masasi', 'FLOOR', { carriesItems: true })],
  ['tableLamp', dims('tableLamp', 0.3, 0.3, 0.5, 'masa-lambasi', 'SURFACE')],
  ['tableLampFloorOk', dims('tableLampFloorOk', 0.3, 0.3, 0.5, 'masa-lambasi', 'SURFACE', { allowedAnchors: ['SURFACE', 'FLOOR'] })],
]);

export interface SceneSpec {
  items: PlacedItem[];
  room?: RoomDocument;
  relations?: LayoutRelation[];
  intent?: Partial<GraphIntent>;
  /** The scene the graph is bound on (scene-context evidence). Default: the items themselves. */
  baseline?: PlacedItem[];
}

/** Builds the graph of a scene spec (entities = the items, baseline = `baseline ?? items`). */
export function graphOf(spec: SceneSpec, options?: Partial<GraphOptions>): RelationGraph {
  const ids = spec.items.map((i) => i.id);
  return buildRelationGraph({
    entities: spec.items.map(entityOf), products: PRODUCTS, baseline: scene(spec.baseline ?? spec.items), relations: spec.relations ?? [],
    intent: { mode: 'full', scopeIds: new Set(ids), lockedIds: new Set(), ...spec.intent },
    ...(options ? { options } : {}),
  });
}

export interface Judged { legacy: LayoutQualityReport; graph: GraphEvaluation }

/**
 * Judges `items` (a candidate scene) against `graph` with the graph evaluator and with the legacy gate, in the same context. The legacy
 * gate gets the spec's relations (the graph has them already); mode/scope/baseline follow `ctx`.
 */
export function judge(graph: RelationGraph, items: PlacedItem[], spec: Pick<SceneSpec, 'room' | 'relations'>, ctx: Partial<QualityContext> = {},
  options?: Partial<GraphOptions>): Judged {
  const base: QualityContext = { room: spec.room ?? room(), products: PRODUCTS, mode: 'full', geometric: false, ...ctx };
  const { relations: _r, ...noRelations } = base;
  return {
    legacy: evaluateLayoutQuality(scene(items), { ...base, ...(spec.relations?.length ? { relations: spec.relations } : {}) }),
    graph: evaluateRelationGraph(graph, scene(items), { ...noRelations, ...(options ? { options } : {}) }),
  };
}

/** `ruleId:firstItem:severity`, sorted (status kept out: compared separately). */
export const keys = (v: readonly QualityViolation[], severity?: QualityViolation['severity']): string[] =>
  v.filter((x) => !severity || x.severity === severity).map((x) => `${x.ruleId}:${x.itemIds[0]}:${x.severity}`).sort();

/** The functional part of a report in a comparable form (ruleId, itemIds, severity, status, measured to 1e-6, limit). */
export const functionalOf = (r: LayoutQualityReport) => ({
  ok: r.functional.ok,
  violations: r.functional.violations.map(norm).sort(byKey),
  ignored: r.functional.ignored.map(norm).sort(byKey),
});
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const norm = (v: QualityViolation) => ({
  ruleId: v.ruleId, itemIds: v.itemIds, severity: v.severity, status: v.status ?? null,
  measured: r6(v.evidence.measured), limit: typeof v.evidence.limit === 'number' ? r6(v.evidence.limit) : v.evidence.limit.map(r6),
});
const byKey = (a: ReturnType<typeof norm>, b: ReturnType<typeof norm>) => {
  const ka = `${a.ruleId}|${a.itemIds.join(',')}|${a.severity}`, kb = `${b.ruleId}|${b.itemIds.join(',')}|${b.severity}`;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
};

/** No BLOCK issue in the scene (fixture precondition, design 8.3). */
export const blocks = (items: PlacedItem[], r: RoomDocument = room()): string[] =>
  validateScene(r, scene(items) as SceneDocument, PRODUCTS).issues.filter((i) => i.severity === 'BLOCK').map((i) => `${i.code}(${i.itemIds.join(',')})`);

/** Moves one item (new pose; everything else unchanged). */
export const moved = (items: PlacedItem[], id: string, x: number, z: number, rotationY?: number): PlacedItem[] =>
  items.map((i) => (i.id === id ? { ...i, position: { ...i.position, x, z }, ...(rotationY === undefined ? {} : { rotationY }) } : i));

/** Bound edges as `templateId|source|target` (sorted), for intent comparisons independent of edge ids. */
export const boundEdges = (g: RelationGraph): string[] =>
  g.edges.filter((e) => e.status === 'bound').map((e) => `${e.templateId}|${e.source}|${e.target}`).sort();

/** A compact summary of a graph: groups (kind: anchors / members:role / focal), roles, unresolved codes. */
export function summary(g: RelationGraph) {
  return {
    groups: g.groups.map((x) => `${x.kind}[${x.anchorIds.join(',')}]{${x.members.map((m) => `${m.nodeId}:${m.role}`).join(',')}}${x.focalId ? `->${x.focalId}` : ''}`),
    roles: Object.fromEntries(g.nodes.map((n) => [n.id, g.roles.filter((r) => r.nodeId === n.id).map((r) => r.role).join('+') || (n.unknown ? `unknown:${n.unknown}` : '-')])),
    unresolved: g.unresolved.map((u) => `${u.code}(${u.nodeIds.join(',')})${u.chosen ? `=${u.chosen}` : ''}`),
  };
}

/** Deterministic Fisher-Yates with a fixed LCG (no Math.random). */
export function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const out = [...xs];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}


// ---------------------------------------------------------------------------------------------------------------------------------
// The 10 scenes (design 8.3): starting poses; scenes.test.ts asserts the fixture preconditions.
// ---------------------------------------------------------------------------------------------------------------------------------
const P = Math.PI, H = Math.PI / 2;
const tvOn = (id: string, productId: string, parent: string, x: number, z: number, rotationY: number, y: number): PlacedItem =>
  item(id, productId, x, z, rotationY, { anchor: 'SURFACE', parentItemId: parent, position: { x, y, z } });

/** 1 / 5 / 9 / 10: kit living (sofa (3, 4.4) facing north, TV unit z 0.4 facing south with a TV on it), optional coffee (3, 3.2). */
export const livingRoom = (o: { sofaRot?: number; coffee?: boolean } = {}): PlacedItem[] => [
  item('sofa', 'sofa', 3, 4.4, o.sofaRot ?? P),
  item('unit', 'unit', 3, 0.4, 0),
  tvOn('tv', 'tv', 'unit', 3, 0.4, 0, 0.5),
  ...(o.coffee ? [item('coffee', 'coffee', 3, 3.2)] : []),
];

/** 2 / 3: the exact-7 dining group: 1.30 x 0.90 table at (tx, tz) turned so its long side runs along z, 2 + 2 chairs (0.50 x 0.62). */
export const diningGroup = (tx: number, tz: number, prefix = ''): PlacedItem[] => [
  item(`${prefix}table`, 'table130', tx, tz, H),
  item(`${prefix}chair-1`, 'chair062', tx - 0.82, tz + 0.325, H), item(`${prefix}chair-2`, 'chair062', tx - 0.82, tz - 0.325, H),
  item(`${prefix}chair-3`, 'chair062', tx + 0.82, tz + 0.325, -H), item(`${prefix}chair-4`, 'chair062', tx + 0.82, tz - 0.325, -H),
];

/** 3: the exact-scenario-7 room (5.0 x 6.5, door north, window south) and its three starts. */
export const exact7Room = (): RoomDocument => RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  floorPolygon: [[0, 0], [5, 0], [5, 6.5], [0, 6.5]],
  openings: [
    { id: 'entry', type: 'DOOR', wallIndex: 0, offset: 0.9, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
    { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 2, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
  ],
});
const UNIT_H = 0.5799346872472846, UNIT_X = 4.7994743655359;
export const EXACT7 = {
  good: (): PlacedItem[] => [...diningGroup(2.5, 1.8), item('sofa', 'gSofa', 0.47861434195061814, 4.875, H), item('unit', 'unit176', UNIT_X, 4.875, -H), tvOn('tv', 'gTv', 'unit', UNIT_X, 4.875, -H, UNIT_H)],
  floor: (): PlacedItem[] => [...diningGroup(2.5, 1.8), item('sofa', 'gSofa', 1.92, 4.875, H), item('unit', 'unit176', UNIT_X, 4.875, -H), tvOn('tv', 'gTv', 'unit', UNIT_X, 4.875, -H, UNIT_H)],
  bad: (): PlacedItem[] => [
    item('table', 'table130', 3.0500236564455734, 3.0500011086463936, H),
    ...([[2.2301011073520574, 3.37500166296959, H], [2.2301011073520574, 2.725000554323197, H], [3.8699462055390894, 3.37500166296959, -H], [3.8699462055390894, 2.725000554323197, -H]] as const)
      .map(([x, z, r], i) => item(`chair-${i + 1}`, 'chair062', x, z, r)),
    item('sofa', 'gSofa', 1.25, 6.021385658049382, -P), item('unit', 'unit176', 2.7, 0.20052563446410002, 0), tvOn('tv', 'gTv', 'unit', 2.7, 0.20052563446410002, 0, UNIT_H),
  ],
};

/** 4: two 1.6 x 0.9 tables in a 6 x 5 room, 4 chairs each (kit `diningAt` spots: 2 per long side). */
export const twoTables = (): PlacedItem[] => {
  const at = (prefix: string, x: number, z: number): PlacedItem[] => {
    const spots: [number, number, number][] = [[-0.4, -0.7, 0], [0.4, -0.7, 0], [-0.4, 0.7, P], [0.4, 0.7, P]];
    return [item(`${prefix}table`, 'table', x, z), ...spots.map(([dx, dz, r], i) => item(`${prefix}chair${i + 1}`, 'chair', x + dx, z + dz, r))];
  };
  return [...at('a', 1.5, 2.5), ...at('b', 4.5, 2.5)];
};

/**
 * 5: in an 8 x 5 room: living + coffee + a reading corner in the NE (berjer facing west at (7.2, 1.0), more than the 2.5 m armchair reach
 * from the sofa and the coffee table; floor lamp beside it at (7.6, 0.35)). `berjer` overrides the armchair pose (control: 0.45 m from the coffee).
 */
export const READING_ROOM = (): RoomDocument => room(8, 5);
export const tvAndReading = (o: { berjer?: [number, number, number] } = {}): PlacedItem[] => [
  ...livingRoom({ coffee: true }),
  item('berjer', 'berjer', ...(o.berjer ?? [7.2, 1.0, -H])),
  item('lamp', 'lamp', 7.6, 0.35),
];

/** 6: 4 x 4 study: desk against the north wall facing south, desk chair facing north, bookcase on the west wall, table lamp on the desk. */
export const study = (o: { lamp?: 'desk' | 'floor' | 'floorOk' } = {}): PlacedItem[] => [
  item('desk', 'desk', 2, 0.35, 0),
  item('deskChair', 'deskChair', 2, 1.0, P),
  item('shelf', 'shelf', 0.16, 0.8, H),
  ...(o.lamp === 'floor' || o.lamp === 'floorOk'
    ? [item('lamp', o.lamp === 'floor' ? 'tableLamp' : 'tableLampFloorOk', 3.6, 0.3, 0)]
    : [item('lamp', 'tableLamp', 2.5, 0.3, 0, { anchor: 'SURFACE', parentItemId: 'desk', position: { x: 2.5, y: 0.75, z: 0.3 } })]),
];

/** 7: 4.5 x 4.5 bedroom: bed head on the north wall, two nightstands 0.05 m from it (`nsGap` pushes both further out), wardrobe on the south wall, armchair + floor lamp in the SE corner. */
export const bedroom = (o: { nsGap?: number } = {}): PlacedItem[] => [
  item('bed', 'bed', 2.0, 1.07, 0),
  item('ns-l', 'ns', 2.0 - 1.15 - (o.nsGap ?? 0), 0.2, 0), item('ns-r', 'ns', 2.0 + 1.15 + (o.nsGap ?? 0), 0.2, 0),
  item('wardrobe', 'wardrobe', 2.2, 4.5 - 0.31, P),
  item('berjer', 'berjer', 3.75, 2.9, -3 * P / 4),
  item('lamp', 'lamp', 4.15, 3.95),
];

/** 8: one sofa facing east, two TV units on the east wall mirrored about the sofa axis (equal distance and view angle). */
export const twoFocals = (): PlacedItem[] => [
  item('sofa', 'sofa', 3.0, 2.5, H),
  item('unitA', 'unit', 5.8, 1.3, -H),
  item('unitB', 'unit', 5.8, 3.7, -H),
];

/** 9: living + an out-of-scope tree leaf, an unregistered tall slug (heuristic storage) and an unregistered flat slug (heuristic rug). */
export const withUnknowns = (o: { unknowns?: boolean } = {}): PlacedItem[] => [
  ...livingRoom({ coffee: true }),
  ...(o.unknowns === false ? [] : [item('kids', 'kids', 5.4, 4.4), item('tall', 'unknownTall', 5.8, 2.5, -H), item('flat', 'unknownFlat', 1.0, 1.5)]),
];

/** 10: living + two armchairs + an unrelated dining table with one chair turned away. */
export const lockedTargeted = (o: { armchair2?: [number, number, number]; turnedChair?: boolean } = {}): PlacedItem[] => [
  ...livingRoom({ coffee: true }),
  item('armchair-1', 'armchair', 1.6, 3.2, H),
  item('armchair-2', 'armchair', ...(o.armchair2 ?? [4.4, 3.2, -H])),
  item('dtable', 'table', 0.75, 1.3, H), item('dchair1', 'chair', 1.45, 1.3, o.turnedChair === false ? -H : H),
];

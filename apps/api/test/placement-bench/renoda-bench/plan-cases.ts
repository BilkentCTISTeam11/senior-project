import type { ProductDims, SpatialDestination } from '@keyif/scene-engine';
import { RoomDocumentSchema, emptyScene, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { authoritativeIntentOf, type AuthoritativeIntent, type MovementMode } from '../../../src/ai/propose/authoritative-intent';
import { validateActionPlan, type ActionPlanContext } from '../../../src/ai/propose/action-plan';
import { arrangeIntentOf } from '../../../src/ai/propose/arrange-intent';
import { completenessOf, preservationPolicyOf } from '../../../src/ai/propose/candidate-pool';
import { refusedPlanOutcome, type PlanExecutionArgs, type PlanOutcome } from '../../../src/ai/propose/plan-executor';
import { graphEntitiesOf } from '../../../src/ai/propose/relation-graph';
import {
  convexDistance, displacementAlong, doorSwingSector, footprintGap, movementAlong, poseOfItem, rectInsidePolygon, rectOf, samePoseExactly, viewDirection, worldDirection,
  betweenProjection, type Pose, type Size, type Vec2,
} from './geometry';

/*
 * S2.2 W2: RenodaBench coordinated multi-action fixtures. A case is data (room, scene, products, an ActionPlan and the server-owned
 * authority as action-plan.spec builds it) plus an expected outcome CATEGORY. Nothing here calls the executor or the scene-engine objective:
 *  - `measureClause` judges one canonical clause on start/final poses with geometry.ts only (semantics of S2.2 section "Semantics" 1/8 plus the
 *    S2.2 remediation effect rule: destination measured against the candidate scene's reference; a closer/farther clause must be contributed by the
 *    SUBJECT's own motion: before gap = ORIGINAL subject pose vs FINAL reference pose; reference-frame direction from the ORIGINAL scene);
 *  - `sceneIssues` / `compareScenes` judge safety (containment, overlap, door swing, protected poses, inventory, scope);
 *  - `alternative` is a known feasible answer built by the test and proven with the two helpers above. It is NEVER given to the executor.
 */
export type ExpectedOutcome = 'satisfied' | 'partial' | 'infeasible' | 'not_found' | 'budget_exhausted' | 'unsupported' | 'contradictory' | 'unresolved' | 'stale' | 'rejected' | 'unsafe';
export interface OpeningSpec { id: string; type: 'DOOR' | 'WINDOW'; wallIndex: number; offset: number; width: number; height: number; sillHeight: number; swing: string }
export interface RoomSpec { name: string; polygon: Vec2[]; openings: OpeningSpec[] }
export interface ProductSpec { category: string; dims: [number, number, number]; anchor?: 'FLOOR' | 'SURFACE'; carriesItems?: boolean; fixtureType?: 'FLOOR_LAMP'; underlay?: boolean }
export interface ItemSpec { id: string; product: string; x: number; z: number; rotationY?: number; parent?: string; y?: number }
export interface AuthorityEntry { id: string; intent: AuthoritativeIntent }
export interface AltPose { x: number; z: number; rotationY?: number }

export interface PlanCase {
  id: string; title: string; covers: readonly number[];
  requestTr: string; requestEn: string;
  room: RoomSpec; items: ItemSpec[];
  authority: AuthorityEntry[]; actions: object[];
  expected: ExpectedOutcome;
  /** Validation refusal: the issue codes validateActionPlan must report (ok:false). */
  issues?: readonly string[];
  satisfiedActionIds?: readonly string[]; unmetActionIds?: readonly string[]; unmetReason?: 'infeasible' | 'not_found' | 'budget_exhausted';
  /** Known feasible final poses of the moved items (carried children are derived). Proof only: never an executor input. */
  alternative?: Record<string, AltPose>;
  /** Cases 5/6/7: the classic greedy baseline must fail while the coordinated search succeeds. */
  greedyMustFail?: boolean;
  stale?: 'plan-version' | 'current-version' | 'scene-changed';
  /** Plan-budget override (counts only; wall-clock stays huge so the case is not flaky). */
  budget?: Record<string, number>;
  /** Run the case twice and compare the final scenes. */
  determinism?: boolean;
  viewHeadingRad?: number;
}

export const DESIGN_ID = '00000000-0000-4000-8000-000000000002';
export const SCENE_ROOM_ID = '00000000-0000-4000-8000-000000000001';
export const BASE_VERSION = 3;
const H = Math.PI / 2;

export const PRODUCTS: Record<string, ProductSpec> = {
  table: { category: 'sehpa', dims: [1.0, 0.6, 0.4] },
  chair: { category: 'berjer', dims: [0.8, 0.8, 0.9] },
  sofa: { category: 'kanepe', dims: [2.0, 0.9, 0.85] },
  cabinet: { category: 'dolap', dims: [1.2, 0.5, 1.8] },
  lamp: { category: 'lambader', dims: [0.4, 0.4, 1.6], fixtureType: 'FLOOR_LAMP' },
  tablelamp: { category: 'masa-lambasi', dims: [0.25, 0.25, 0.45], anchor: 'SURFACE' },
  tv: { category: 'tv-unitesi', dims: [1.6, 0.4, 0.5] },
  shelf: { category: 'kitaplik', dims: [0.7, 0.35, 1.6] },
  rug: { category: 'hali', dims: [2.0, 1.4, 0.02], underlay: true },
};
const productIds = Object.fromEntries(Object.keys(PRODUCTS).map((key, n) => [key, `00000000-0000-4000-8000-${(0x900 + n).toString(16).padStart(12, '0')}`]));
export const productIdOf = (key: string): string => productIds[key]!;

// -- builders --------------------------------------------------------------------------------------------------------------------------------
export const roomDocumentOf = (spec: RoomSpec): RoomDocument => RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, floorPolygon: spec.polygon, openings: spec.openings,
});

export function sceneOf(c: Pick<PlanCase, 'items'>): SceneDocument {
  const scene = emptyScene(SCENE_ROOM_ID);
  scene.items = c.items.map(i => {
    const product = PRODUCTS[i.product]!;
    const surface = i.parent !== undefined;
    return {
      id: i.id, productId: productIds[i.product]!, variantId: null, assetVersion: 2, position: { x: i.x, y: i.y ?? (surface ? 0.4 : 0), z: i.z }, rotationY: i.rotationY ?? 0,
      anchor: surface ? 'SURFACE' : (product.anchor ?? 'FLOOR'), origin: 'MANUAL', ...(surface ? { parentItemId: i.parent } : {}),
    } as PlacedItem;
  });
  return scene;
}

export function productDimsOf(): Map<string, ProductDims> {
  return new Map(Object.entries(PRODUCTS).map(([key, p]) => [productIds[key]!, {
    productId: productIds[key]!, width: p.dims[0], depth: p.dims[1], height: p.dims[2], anchorType: p.anchor ?? 'FLOOR', allowedAnchors: [p.anchor ?? 'FLOOR'],
    ...(p.carriesItems ? { carriesItems: true } : {}), categorySlug: p.category, name: key,
    ...(p.fixtureType ? { fixtureType: p.fixtureType } : {}),
  } as ProductDims]));
}

export function sizesOf(c: Pick<PlanCase, 'items'>): Record<string, Size> {
  return Object.fromEntries(c.items.map(i => [i.id, { width: PRODUCTS[i.product]!.dims[0], depth: PRODUCTS[i.product]!.dims[1] }]));
}

/** Items a target carries: every item whose parent chain reaches it (the same closure the server uses for a targeted move). */
export function carriedOf(items: readonly ItemSpec[], targetIds: readonly string[]): Set<string> {
  const moved = new Set(targetIds);
  for (let grew = true; grew;) {
    grew = false;
    for (const i of items) if (i.parent && moved.has(i.parent) && !moved.has(i.id)) { moved.add(i.id); grew = true; }
  }
  return moved;
}

/** The plan JSON a model would send (designId/baseVersion of the current design), actions as authored. */
export const planOf = (c: PlanCase, baseVersion = BASE_VERSION) => ({ designId: DESIGN_ID, baseVersion, actions: c.actions });

/** The server-side context validateActionPlan receives: scope = every target and the items they carry; nothing locked. */
export function contextOf(c: PlanCase): ActionPlanContext {
  const targets = c.authority.flatMap(({ intent }) => [...intent.targets]);
  return { designId: DESIGN_ID, baseVersion: BASE_VERSION, authority: c.authority,
    arrange: { baseline: sceneOf(c), scopeIds: carriedOf(c.items, targets), lockedIds: new Set<string>() },
    ...(c.viewHeadingRad !== undefined ? { viewHeadingRad: c.viewHeadingRad } : {}) };
}

// -- authoring helpers -----------------------------------------------------------------------------------------------------------------------
export const intent = (id: string, target: string, brief: string, ...clauses: SpatialDestination[]): AuthorityEntry =>
  ({ id, intent: authoritativeIntentOf({ brief, moveItemIds: [target], canonicalDestination: clauses }) });

/** S2.3 A1: declares the movement mode of every destination requirement of an authority entry (absent = 'move'). */
export const withMode = (entry: AuthorityEntry, mode: MovementMode): AuthorityEntry => ({
  ...entry, intent: { ...entry.intent, requirements: entry.intent.requirements.map(r => ('clause' in r ? { ...r, mode } : r)) },
});

export function move(authority: readonly AuthorityEntry[], id: string, intentId: string, extra: { dependsOn?: string[]; jointWith?: string[] } = {}): object {
  const entry = authority.find(a => a.id === intentId)!;
  return { id, kind: 'move', targetId: entry.intent.targets[0]!, requirements: entry.intent.requirements.map(r => ({ intentId, requirementId: r.id })), ...extra };
}

export const west = (d: number): SpatialDestination => ({ kind: 'displacement', direction: 'west', frame: 'world', distanceM: d });
export const east = (d: number): SpatialDestination => ({ kind: 'displacement', direction: 'east', frame: 'world', distanceM: d });
export const north = (d: number): SpatialDestination => ({ kind: 'displacement', direction: 'north', frame: 'world', distanceM: d });

export const rectRoom = (name: string, w: number, d: number, extra: OpeningSpec[] = []): RoomSpec => ({
  name, polygon: [[0, 0], [w, 0], [w, d], [0, d]],
  openings: [
    { id: 'door', type: 'DOOR', wallIndex: 3, offset: d - 1.4, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
    { id: 'window', type: 'WINDOW', wallIndex: 0, offset: 3.8, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
    ...extra,
  ],
});
/** L-shaped (non-convex): upper arm x 0..6, z 0..3; lower arm x 0..3.5, z 3..6. The door sits on the inner east wall of the lower arm. */
export const LROOM: RoomSpec = {
  name: 'L 6x6', polygon: [[0, 0], [6, 0], [6, 3], [3.5, 3], [3.5, 6], [0, 6]],
  openings: [
    { id: 'door', type: 'DOOR', wallIndex: 3, offset: 1.2, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
    { id: 'window', type: 'WINDOW', wallIndex: 5, offset: 0.5, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
  ],
};
export const RA = rectRoom('rect 6x5', 6, 5);

// -- cases -----------------------------------------------------------------------------------------------------------------------------------
const cases: PlanCase[] = [];

{ // 1  two independent movements
  const authority = [
    intent('table-intent', 'table-1', 'Sehpayı dolaba biraz yaklaştır. / Move the coffee table a little closer to the cabinet.', { kind: 'closer', referenceId: 'cabinet-1', amount: 'little' }),
    intent('chair-intent', 'chair-1', 'Berjeri 40 cm doğuya al. / Move the armchair 40 cm east.', east(0.4)),
  ];
  cases.push({
    id: 'P01-independent-two', title: 'two independent movements (table closer to the cabinet, chair 40 cm east)', covers: [1],
    requestTr: 'Sehpayı dolaba biraz yaklaştır ve berjeri 40 cm doğuya al.', requestEn: 'Move the coffee table a little closer to the cabinet and the armchair 40 cm east.',
    room: RA, authority, actions: [move(authority, 'move-table', 'table-intent'), move(authority, 'move-chair', 'chair-intent')], expected: 'satisfied', determinism: true,
    items: [
      { id: 'table-1', product: 'table', x: 2.5, z: 2.5 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 1.4 }, { id: 'chair-1', product: 'chair', x: 4.2, z: 3.8 },
      { id: 'sofa-1', product: 'sofa', x: 2.0, z: 4.3 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
    ],
    alternative: { 'table-1': { x: 3.0, z: 2.2 }, 'chair-1': { x: 4.6, z: 3.8 } },
  });
}

{ // 2  dependent movement against the reference's FINAL pose
  const authority = [
    intent('table-intent', 'table-1', 'Masayı 80 cm doğuya kaydır. / Slide the table 80 cm east.', east(0.8)),
    intent('chair-intent', 'chair-1', 'Sandalye masanın yanında kalsın. / Keep the chair next to the table.', { kind: 'near', referenceId: 'table-1' }),
  ];
  cases.push({
    id: 'P02-dependent-final-pose', title: 'table moves east; the chair must end near the table at its NEW pose (it is 1.0 m away from the old one)', covers: [2],
    requestTr: 'Masayı 80 cm doğuya kaydır, sandalye masanın yanında kalsın.', requestEn: 'Slide the table 80 cm east and keep the chair next to it.',
    room: RA, authority, expected: 'satisfied', determinism: true,
    actions: [move(authority, 'move-table', 'table-intent'), move(authority, 'move-chair', 'chair-intent', { dependsOn: ['move-table'] })],
    items: [
      { id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 2.0, z: 4.2 },
      { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
    ],
    alternative: { 'table-1': { x: 2.8, z: 2.5 }, 'chair-1': { x: 2.8, z: 3.7 } },
  });
}

{ // 3  reference-frame displacement whose reference moves (anchoring), non-convex room
  const authority = [
    intent('table-intent', 'table-1', 'Sehpayı 1 m doğuya al. / Move the coffee table 1 m east.', east(1.0)),
    intent('chair-intent', 'chair-1', 'Berjeri sehpaya doğru 50 cm çek. / Pull the armchair 50 cm toward the coffee table.',
      { kind: 'displacement', direction: 'toward', frame: 'reference', referenceId: 'table-1', distanceM: 0.5 }),
  ];
  cases.push({
    id: 'P03-reference-frame-moving-reference', title: 'L room: chair 0.5 m "toward the table" along the ORIGINAL chair->table axis while the table moves 1 m east', covers: [3],
    requestTr: 'Sehpayı 1 m doğuya al, berjeri sehpaya doğru 50 cm çek.', requestEn: 'Move the coffee table 1 m east and pull the armchair 50 cm toward it.',
    room: LROOM, authority, expected: 'satisfied', determinism: true,
    actions: [move(authority, 'move-table', 'table-intent'), move(authority, 'move-chair', 'chair-intent', { dependsOn: ['move-table'] })],
    items: [
      { id: 'table-1', product: 'table', x: 1.5, z: 3.6 }, { id: 'chair-1', product: 'chair', x: 1.5, z: 5.3 },
      { id: 'sofa-1', product: 'sofa', x: 2.0, z: 1.0 }, { id: 'cabinet-1', product: 'cabinet', x: 5.2, z: 0.5 }, { id: 'lamp-1', product: 'lamp', x: 5.5, z: 2.4 },
    ],
    alternative: { 'table-1': { x: 2.5, z: 3.6 }, 'chair-1': { x: 1.5, z: 4.8 } },
  });
}

{ // 4  jointly constrained movements
  const authority = [
    intent('table-intent', 'table-1', 'Masa sandalyenin yanında olsun. / Put the table next to the chair.', { kind: 'near', referenceId: 'chair-1' }),
    intent('chair-intent', 'chair-1', 'Sandalyeyi 1 m batıya çek. / Pull the chair 1 m west.', west(1.0)),
  ];
  cases.push({
    id: 'P04-joint', title: 'jointWith: table near the chair while the chair itself moves 1 m west (both free to move together)', covers: [4],
    requestTr: 'Sandalyeyi 1 m batıya çek, masa da yanında olsun.', requestEn: 'Pull the chair 1 m west and keep the table next to it.',
    room: RA, authority, expected: 'satisfied', determinism: true,
    actions: [move(authority, 'move-table', 'table-intent', { jointWith: ['move-chair'] }), move(authority, 'move-chair', 'chair-intent', { jointWith: ['move-table'] })],
    items: [
      { id: 'table-1', product: 'table', x: 1.5, z: 2.0 }, { id: 'chair-1', product: 'chair', x: 4.5, z: 2.0 },
      { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 4.4 }, { id: 'sofa-1', product: 'sofa', x: 2.0, z: 4.2 },
    ],
    alternative: { 'chair-1': { x: 3.5, z: 2.0 }, 'table-1': { x: 2.1, z: 2.0 } },
  });
}

// Shared sofa - TV axis scenes for the dead-end and competition cases (sofa and TV face each other, axis z = 3).
const sofaTv = (tvX: number): ItemSpec[] => [
  { id: 'sofa-1', product: 'sofa', x: 1.2, z: 3.0, rotationY: H }, { id: 'tv-1', product: 'tv', x: tvX, z: 3.0, rotationY: -H },
];

{ // 5  greedy dead end with a known feasible coordinated alternative
  const authority = [
    intent('a-table-intent', 'table-1', 'Sehpayı kanepe ile TV arasına koy. / Put the coffee table between the sofa and the TV.', { kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'tv-1' }),
    intent('b-chair-intent', 'chair-1', 'Berjeri 1.5 m kuzeye al. / Move the armchair 1.5 m north.', north(1.5)),
  ];
  cases.push({
    id: 'P05-greedy-dead-end', title: 'table between sofa and TV (centre first) then a chair whose fixed target is the centre of that line: only a non-central table works', covers: [5],
    requestTr: 'Sehpayı kanepe ile TV arasına koy ve berjeri 1.5 m kuzeye al.', requestEn: 'Put the coffee table between the sofa and the TV and move the armchair 1.5 m north.',
    room: RA, authority, expected: 'satisfied', greedyMustFail: true, determinism: true,
    actions: [move(authority, 'move-a-table', 'a-table-intent'), move(authority, 'move-b-chair', 'b-chair-intent')],
    items: [...sofaTv(5.2), { id: 'table-1', product: 'table', x: 3.2, z: 1.2, rotationY: H }, { id: 'chair-1', product: 'chair', x: 3.0, z: 4.5 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 0.5 }],
    alternative: { 'table-1': { x: 4.2, z: 3.0, rotationY: H }, 'chair-1': { x: 3.0, z: 4.5 - 1.5 } },
  });
}

{ // 6  independent actions competing for the same space
  const authority = [
    intent('a-chair-intent', 'chair-1', 'Birinci berjeri kanepe ile TV arasına koy. / Put the first armchair between the sofa and the TV.', { kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'tv-1' }),
    intent('b-chair-intent', 'chair-2', 'İkinci berjeri de kanepe ile TV arasına koy. / Put the second armchair between the sofa and the TV too.', { kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'tv-1' }),
  ];
  cases.push({
    id: 'P06-competing-space', title: 'two armchairs both "between sofa and TV" on a 2.2 m free stretch: both fit only side by side (0.2 m gaps)', covers: [6],
    requestTr: 'İki berjeri de kanepe ile TV arasına koy.', requestEn: 'Put both armchairs between the sofa and the TV.',
    room: RA, authority, expected: 'satisfied', greedyMustFail: true, determinism: true,
    actions: [move(authority, 'move-a-chair', 'a-chair-intent'), move(authority, 'move-b-chair', 'b-chair-intent')],
    items: [...sofaTv(4.05), { id: 'chair-1', product: 'chair', x: 2.25, z: 1.5 }, { id: 'chair-2', product: 'chair', x: 3.25, z: 4.5 }, { id: 'lamp-1', product: 'lamp', x: 5.5, z: 4.5 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 1.4 }],
    alternative: { 'chair-1': { x: 2.25, z: 3.0 }, 'chair-2': { x: 3.25, z: 3.0 } },
  });
}

{ // 7  swap of two occupied furniture positions
  const authority = [
    intent('a-table-intent', 'table-1', 'Sehpayı berjerin yerine al. / Put the coffee table where the armchair is.', east(2.4)),
    intent('b-chair-intent', 'chair-1', 'Berjeri sehpanın yerine al. / Put the armchair where the coffee table is.', west(2.4)),
  ];
  cases.push({
    id: 'P07-swap', title: 'swap table and chair (2.4 m apart): each destination is occupied by the other, no valid intermediate state', covers: [7],
    requestTr: 'Sehpa ile berjerin yerini değiştir.', requestEn: 'Swap the coffee table and the armchair.',
    room: RA, authority, expected: 'satisfied', greedyMustFail: true, determinism: true,
    actions: [move(authority, 'move-a-table', 'a-table-intent'), move(authority, 'move-b-chair', 'b-chair-intent')],
    items: [
      { id: 'table-1', product: 'table', x: 2.0, z: 3.5 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.5 },
      { id: 'cabinet-1', product: 'cabinet', x: 3.2, z: 0.6 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 1.8 }, { id: 'shelf-1', product: 'shelf', x: 0.5, z: 4.5, rotationY: H },
    ],
    alternative: { 'table-1': { x: 4.4, z: 3.5 }, 'chair-1': { x: 2.0, z: 3.5 } },
  });
}

{ // 8  several mandatory constraints on one target (non-convex room)
  const authority = [
    intent('table-intent', 'table-1', 'Sehpayı kanepe ile TV arasına koy ve TV\'ye biraz yaklaştır. / Put the coffee table between the sofa and the TV and a little closer to the TV.',
      { kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'tv-1' }, { kind: 'closer', referenceId: 'tv-1', amount: 'little' }),
  ];
  cases.push({
    id: 'P08-multi-constraint', title: 'L room: one target must be between sofa and TV AND closer to the TV (both mandatory, one action, one authority entry)', covers: [8],
    requestTr: 'Sehpayı kanepe ile TV arasına koy ve TV\'ye biraz yaklaştır.', requestEn: 'Put the coffee table between the sofa and the TV and a little closer to the TV.',
    room: LROOM, authority, expected: 'satisfied', determinism: true,
    actions: [move(authority, 'move-table', 'table-intent')],
    items: [
      { id: 'sofa-1', product: 'sofa', x: 0.9, z: 1.5, rotationY: H }, { id: 'tv-1', product: 'tv', x: 5.5, z: 1.5, rotationY: -H }, { id: 'table-1', product: 'table', x: 3.0, z: 2.2, rotationY: H },
      { id: 'chair-1', product: 'chair', x: 1.5, z: 4.5 }, { id: 'lamp-1', product: 'lamp', x: 3.0, z: 5.5 },
    ],
    alternative: { 'table-1': { x: 3.4, z: 1.5, rotationY: H } },
  });
}

{ // 9  protected furniture plus a supported descendant that travels with its host
  const authority = [
    intent('table-intent', 'table-1', 'Sehpayı 80 cm doğuya kaydır (lamba üstünde). / Slide the coffee table 80 cm east (lamp on top).', east(0.8)),
    intent('cabinet-intent', 'cabinet-1', 'Dolabı 50 cm kuzeye al. / Move the cabinet 50 cm north.', north(0.5)),
  ];
  cases.push({
    id: 'P09-protected-supported', title: 'table carries a table lamp (SURFACE child) 0.8 m east; cabinet moves; sofa, rug, chair stay exact', covers: [9],
    requestTr: 'Sehpayı 80 cm doğuya kaydır, dolabı 50 cm kuzeye al.', requestEn: 'Slide the coffee table 80 cm east and move the cabinet 50 cm north.',
    room: RA, authority, expected: 'satisfied', determinism: true,
    actions: [move(authority, 'move-table', 'table-intent'), move(authority, 'move-cabinet', 'cabinet-intent')],
    items: [
      { id: 'table-1', product: 'table', x: 2.5, z: 2.0 }, { id: 'lamp-2', product: 'tablelamp', x: 2.5, z: 2.0, parent: 'table-1', y: 0.4 },
      { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 4.4 }, { id: 'chair-1', product: 'chair', x: 4.6, z: 2.2 },
      { id: 'sofa-1', product: 'sofa', x: 2.2, z: 4.1 }, { id: 'rug-1', product: 'rug', x: 2.2, z: 3.9 },
    ],
    alternative: { 'table-1': { x: 3.3, z: 2.0 }, 'cabinet-1': { x: 5.3, z: 3.9 } },
  });
}

{ // 10  impossible plan, proven infeasible
  const authority = [
    intent('a-chair-intent', 'chair-1', 'Berjeri sehpadan 12 m uzağa koy. / Put the armchair 12 m from the coffee table.', { kind: 'distance', referenceId: 'table-1', distanceM: 12 }),
    intent('b-chair-intent', 'chair-2', 'İkinci berjeri de sehpadan 15 m uzağa koy. / Put the second armchair 15 m from the coffee table.', { kind: 'distance', referenceId: 'table-1', distanceM: 15 }),
  ];
  cases.push({
    id: 'P10-impossible', title: '6x5 room (7.8 m diagonal): two chairs 12 m and 15 m from the table cannot exist', covers: [10],
    requestTr: 'İki berjeri de sehpadan 12 ve 15 metre uzağa koy.', requestEn: 'Place the armchairs 12 m and 15 m away from the coffee table.',
    room: RA, authority, expected: 'infeasible', unmetReason: 'infeasible', determinism: true,
    actions: [move(authority, 'move-a-chair', 'a-chair-intent'), move(authority, 'move-b-chair', 'b-chair-intent')],
    items: [{ id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.8 }, { id: 'chair-2', product: 'chair', x: 4.4, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 }],
  });
}

{ // 11  validation refusals (no scene change)
  const table = intent('table-intent', 'table-1', 'Sehpayı dolaba yaklaştır. / Move the coffee table closer to the cabinet.', { kind: 'closer', referenceId: 'cabinet-1', amount: 'little' });
  const items: ItemSpec[] = [
    { id: 'table-1', product: 'table', x: 2.5, z: 2.5 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 1.4 }, { id: 'chair-1', product: 'chair', x: 4.2, z: 3.8 }, { id: 'chair-2', product: 'chair', x: 1.8, z: 4.2 },
  ];
  cases.push({
    id: 'P11a-unsupported', title: 'plan holds an unsupported action (add a curtain) next to a valid move: refused, nothing moves', covers: [11],
    requestTr: 'Sehpayı dolaba yaklaştır ve perde ekle.', requestEn: 'Move the coffee table closer to the cabinet and add a curtain.',
    room: RA, items, authority: [table], expected: 'unsupported', issues: ['UNSUPPORTED_OPERATION'],
    actions: [move([table], 'move-table', 'table-intent'), { id: 'add-curtain', kind: 'unsupported', reason: 'Adding a curtain is not a movement.' }],
  });
  cases.push({
    id: 'P11b-unresolved', title: 'plan holds an ambiguous action (which of two chairs?): refused, nothing moves', covers: [11],
    requestTr: 'Sehpayı dolaba yaklaştır ve sandalyeyi taşı.', requestEn: 'Move the coffee table closer to the cabinet and move the chair.',
    room: RA, items, authority: [table], expected: 'unresolved', issues: ['AMBIGUOUS_REFERENCE'],
    actions: [move([table], 'move-table', 'table-intent'), { id: 'move-which', kind: 'unresolved', reason: 'Two chairs match.', candidateItemIds: ['chair-1', 'chair-2'] }],
  });
  const contra = intent('table-intent', 'table-1', 'Sehpayı dolaba yaklaştır ve uzaklaştır. / Move the table closer to and farther from the cabinet.',
    { kind: 'closer', referenceId: 'cabinet-1', amount: 'little' }, { kind: 'farther', referenceId: 'cabinet-1', amount: 'little' });
  cases.push({
    id: 'P11c-contradictory', title: 'one target must be closer to AND farther from the same item: contradictory, nothing moves', covers: [11],
    requestTr: 'Sehpayı dolaba yaklaştır ve uzaklaştır.', requestEn: 'Move the table closer to and farther from the cabinet.',
    room: RA, items, authority: [contra], expected: 'contradictory', issues: ['CONTRADICTORY_ACTIONS'],
    actions: [move([contra], 'move-table', 'table-intent')],
  });
  const chair = intent('chair-intent', 'chair-1', 'Berjer sehpanın yanında olsun. / Keep the armchair next to the coffee table.', { kind: 'near', referenceId: 'table-1' });
  cases.push({
    id: 'P11d-unordered-reference', title: 'chair near a table that also moves, with no dependsOn/jointWith: refused as unordered', covers: [11],
    requestTr: 'Sehpayı taşı, berjer yanında olsun.', requestEn: 'Move the table and keep the armchair next to it.',
    room: RA, items, authority: [table, chair], expected: 'rejected', issues: ['UNORDERED_REFERENCE'],
    actions: [move([table, chair], 'move-table', 'table-intent'), move([table, chair], 'move-chair', 'chair-intent')],
  });
}

{ // 12  safe partial outcome
  const authority = [
    intent('a-chair-intent', 'chair-1', 'Berjeri 50 cm batıya al. / Move the armchair 50 cm west.', west(0.5)),
    intent('b-chair-intent', 'chair-2', 'İkinci berjeri sehpadan 12 m uzağa koy. / Put the second armchair 12 m from the coffee table.', { kind: 'distance', referenceId: 'table-1', distanceM: 12 }),
  ];
  cases.push({
    id: 'P12-partial', title: 'one chair moves 0.5 m west (feasible), the other must be 12 m from the table (infeasible): safe partial, needs approval', covers: [12],
    requestTr: 'Berjeri 50 cm batıya al, diğer berjeri sehpadan 12 m uzağa koy.', requestEn: 'Move one armchair 50 cm west and put the other 12 m from the coffee table.',
    room: RA, authority, expected: 'partial', satisfiedActionIds: ['move-a-chair'], unmetActionIds: ['move-b-chair'], unmetReason: 'infeasible', determinism: true,
    actions: [move(authority, 'move-a-chair', 'a-chair-intent'), move(authority, 'move-b-chair', 'b-chair-intent')],
    items: [{ id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.8 }, { id: 'chair-2', product: 'chair', x: 4.4, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 }],
    alternative: { 'chair-1': { x: 3.9, z: 3.8 } },
  });
}

{ // 13  stale scene revision (three ways)
  const authority = [
    intent('table-intent', 'table-1', 'Sehpayı dolaba biraz yaklaştır. / Move the coffee table a little closer to the cabinet.', { kind: 'closer', referenceId: 'cabinet-1', amount: 'little' }),
    intent('chair-intent', 'chair-1', 'Berjeri 40 cm doğuya al. / Move the armchair 40 cm east.', east(0.4)),
  ];
  const base = {
    room: RA, authority, expected: 'stale' as const, covers: [13],
    requestTr: 'Sehpayı dolaba yaklaştır, berjeri 40 cm doğuya al.', requestEn: 'Move the table closer to the cabinet and the armchair 40 cm east.',
    actions: [move(authority, 'move-table', 'table-intent'), move(authority, 'move-chair', 'chair-intent')],
    items: [
      { id: 'table-1', product: 'table', x: 2.5, z: 2.5 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 1.4 }, { id: 'chair-1', product: 'chair', x: 4.2, z: 3.8 },
      { id: 'sofa-1', product: 'sofa', x: 2.0, z: 4.3 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
    ] as ItemSpec[],
  };
  cases.push({ ...base, id: 'P13a-stale-plan-version', title: 'plan was made for design version 2, the design is at 3: refused by validation (STALE_REVISION)', stale: 'plan-version', issues: ['STALE_REVISION'] });
  cases.push({ ...base, id: 'P13b-stale-current-version', title: 'valid plan, but the design moved to version 4 before execution: refused by the executor', stale: 'current-version' });
  cases.push({ ...base, id: 'P13c-stale-scene-changed', title: 'valid plan and version, but the scene differs from the validated baseline (the chair was moved): refused by the executor', stale: 'scene-changed' });
}

{ // 14  search-budget exhaustion (count budget, huge wall clock)
  const authority = [
    intent('a-chair-intent', 'chair-1', 'Birinci berjeri kanepe ile TV arasına koy. / Put the first armchair between the sofa and the TV.', { kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'tv-1' }),
    intent('b-chair-intent', 'chair-2', 'İkinci berjeri de kanepe ile TV arasına koy. / Put the second armchair between the sofa and the TV too.', { kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'tv-1' }),
  ];
  cases.push({
    id: 'P14-budget-exhausted', title: 'the hard two-chair squeeze with a 1-evaluation budget (wall clock effectively unlimited): budget_exhausted, scene untouched', covers: [14],
    requestTr: 'İki berjeri de kanepe ile TV arasına koy.', requestEn: 'Put both armchairs between the sofa and the TV.',
    room: RA, authority, expected: 'budget_exhausted', budget: { maxSceneEvaluations: 1, maxMs: 10_000 }, determinism: true,
    actions: [move(authority, 'move-a-chair', 'a-chair-intent'), move(authority, 'move-b-chair', 'b-chair-intent')],
    items: [...sofaTv(4.05), { id: 'chair-1', product: 'chair', x: 2.25, z: 1.5 }, { id: 'chair-2', product: 'chair', x: 3.25, z: 4.5 }, { id: 'lamp-1', product: 'lamp', x: 5.5, z: 4.5 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 1.4 }],
    alternative: { 'chair-1': { x: 2.25, z: 3.0 }, 'chair-2': { x: 3.25, z: 3.0 } },
  });
}

{ // 15  a dependent "closer" that holds only because the reference moved
  const authority = [
    intent('table-intent', 'table-1', 'Sehpayı 60 cm güneye kaydır. / Slide the coffee table 60 cm south.', { kind: 'displacement', direction: 'south', frame: 'world', distanceM: 0.6 }),
    intent('chair-intent', 'chair-1', 'Berjer sehpaya biraz yaklaşsın. / Bring the armchair a little closer to the coffee table.', { kind: 'closer', referenceId: 'table-1', amount: 'little' }),
  ];
  cases.push({
    id: 'P15-closer-because-reference-moved', title: 'L room: chair closer(table, little) while the table moves 0.6 m toward it; effect rule: the CHAIN itself must close the gap to the table\'s FINAL pose (original chair pose vs final table), opposite-direction motion earns no credit', covers: [2, 3],
    requestTr: 'Sehpayı 60 cm güneye kaydır, berjer sehpaya biraz yaklaşsın.', requestEn: 'Slide the coffee table 60 cm south and bring the armchair a little closer to it.',
    room: LROOM, authority, expected: 'satisfied', determinism: true,
    actions: [move(authority, 'move-table', 'table-intent'), move(authority, 'move-chair', 'chair-intent', { dependsOn: ['move-table'] })],
    items: [
      { id: 'table-1', product: 'table', x: 1.5, z: 3.6 }, { id: 'chair-1', product: 'chair', x: 1.5, z: 5.3 },
      { id: 'sofa-1', product: 'sofa', x: 2.0, z: 1.0 }, { id: 'shelf-1', product: 'shelf', x: 5.0, z: 0.3 },
    ],
    alternative: { 'table-1': { x: 1.5, z: 4.2 }, 'chair-1': { x: 1.5, z: 5.1 } },
  });
}

export const PLAN_CASES: readonly PlanCase[] = cases;

// -- independent measurements ----------------------------------------------------------------------------------------------------------------
export type Poses = Record<string, Pose>;
export const posesOf = (scene: SceneDocument): Poses => Object.fromEntries(scene.items.map(i => [i.id, poseOfItem(i)]));
export const AMOUNT_M = { slight: 0.05, little: 0.10, default: 0.20, significant: 0.30 } as const;
export const TOL = 0.015;
export const MIN_PROGRESS = 0.005;
export const NEAR_MAX_GAP = 0.6;
export const BETWEEN_LATERAL = 0.10;

/**
 * The SUBJECT's own contribution to a closer/farther clause: gap(original subject, FINAL reference) minus gap(final subject, final reference)
 * (closer; negated for farther). A pure reference move, or subject motion in the opposite direction, contributes <= 0.
 */
export function effectContribution(kind: 'closer' | 'farther', item: string, referenceId: string, start: Poses, final: Poses, sizes: Record<string, Size>): number {
  const own = footprintGap(start[item]!, sizes[item]!, final[referenceId]!, sizes[referenceId]!);
  const after = footprintGap(final[item]!, sizes[item]!, final[referenceId]!, sizes[referenceId]!);
  return kind === 'closer' ? own - after : after - own;
}

export interface Measurement { ok: boolean; detail: string }
const fmt = (n: number) => (Math.round(n * 1000) / 1000).toString();

/**
 * One canonical clause of target `item`, judged on poses only. Destination: reference read from the FINAL scene; closer / farther before-gap and
 * the reference-frame axis from the ORIGINAL scene; the target must translate at least MIN_PROGRESS for a comparative clause.
 */
export function measureClause(clause: SpatialDestination, item: string, start: Poses, final: Poses, sizes: Record<string, Size>, heading?: number): Measurement {
  const gapOf = (poses: Poses, a: string, b: string) => footprintGap(poses[a]!, sizes[a]!, poses[b]!, sizes[b]!);
  switch (clause.kind) {
    case 'near': { const g = gapOf(final, item, clause.referenceId); return { ok: g <= NEAR_MAX_GAP + 1e-6, detail: `near gap ${fmt(g)}` }; }
    case 'distance': { const g = gapOf(final, item, clause.referenceId); return { ok: Math.abs(g - clause.distanceM) <= TOL + 1e-6, detail: `distance gap ${fmt(g)} vs ${clause.distanceM}` }; }
    case 'closer': case 'farther': {
      const progress = effectContribution(clause.kind, item, clause.referenceId, start, final, sizes);
      const before = gapOf({ ...final, [item]: start[item]! }, item, clause.referenceId), after = gapOf(final, item, clause.referenceId);
      const translated = Math.hypot(final[item]!.x - start[item]!.x, final[item]!.z - start[item]!.z);
      return { ok: progress >= MIN_PROGRESS - 1e-7 && translated >= MIN_PROGRESS - 1e-7, detail: `${clause.kind} contribution ${fmt(progress)} (own-before ${fmt(before)}, after ${fmt(after)}), translated ${fmt(translated)}` };
    }
    case 'between': {
      const p = betweenProjection(final[item]!, final[clause.referenceId]!, final[clause.otherReferenceId]!);
      return { ok: p.t > 0 && p.t < 1 && p.lateral <= BETWEEN_LATERAL + 1e-6, detail: `between t=${fmt(p.t)} lateral=${fmt(p.lateral)}` };
    }
    case 'displacement': {
      const direction = clause.direction;
      let along: number, lateral: number;
      if (!direction) { const d = Math.hypot(final[item]!.x - start[item]!.x, final[item]!.z - start[item]!.z); along = d; lateral = 0; }
      else if (direction === 'toward' || direction === 'away') {
        const d = displacementAlong(start[item]!, final[item]!, start[clause.referenceId!]!);
        along = direction === 'toward' ? d.along : -d.along; lateral = d.lateral;
      } else {
        const world = ['north', 'south', 'east', 'west'].includes(direction);
        const u = world ? worldDirection(direction as 'north') : viewDirection(heading ?? NaN, direction as 'left');
        ({ along, lateral } = movementAlong(start[item]!, final[item]!, u));
      }
      const wanted = clause.distanceM ?? AMOUNT_M[clause.amount ?? 'default'];
      const ok = clause.distanceM === undefined ? along >= MIN_PROGRESS - 1e-7 && lateral <= TOL + 1e-6
        : Math.abs(along - clause.distanceM) <= Math.min(TOL, clause.distanceM / 4) + 1e-6 && lateral <= TOL + 1e-6;
      return { ok, detail: `displacement ${direction ?? 'any'} along ${fmt(along)} vs ${wanted}, lateral ${fmt(lateral)}` };
    }
  }
}

export interface RequirementMeasurement { actionId: string; targetId: string; requirementId: string; kind: string; ok: boolean; detail: string }
/** Every canonical clause of every authority entry against a candidate pose set (an entry binds one target, as the verifier does). */
export function measureRequirements(c: PlanCase, final: Poses): RequirementMeasurement[] {
  const start = posesOf(sceneOf(c)), sizes = sizesOf(c);
  const out: RequirementMeasurement[] = [];
  for (const action of c.actions as { id: string; kind: string; targetId?: string; requirements?: { intentId: string; requirementId: string }[] }[]) {
    if (action.kind !== 'move') continue;
    for (const ref of action.requirements ?? []) {
      const requirement = c.authority.find(a => a.id === ref.intentId)!.intent.requirements.find(r => r.id === ref.requirementId)!;
      if (!('clause' in requirement)) continue;
      const m = measureClause(requirement.clause as SpatialDestination, action.targetId!, start, final, sizes, c.viewHeadingRad);
      out.push({ actionId: action.id, targetId: action.targetId!, requirementId: ref.requirementId, kind: requirement.clause.kind, ...m });
    }
  }
  return out;
}

export interface SceneProblem { kind: 'outside-room' | 'overlap' | 'door-swing'; items: string[]; detail: string }
/** Geometry safety of a pose set: every floor item inside the room, no two solid floor items closer than `margin`, no solid item in a door swing. */
export function sceneIssues(c: PlanCase, poses: Poses, margin = 0): SceneProblem[] {
  const problems: SceneProblem[] = [];
  const sizes = sizesOf(c), byId = new Map(c.items.map(i => [i.id, i]));
  const floor = c.items.filter(i => !i.parent && !PRODUCTS[i.product]!.underlay);
  const polygon = c.room.polygon;
  for (const item of floor) {
    if (!rectInsidePolygon(rectOf(poses[item.id]!, sizes[item.id]!), polygon)) problems.push({ kind: 'outside-room', items: [item.id], detail: 'footprint leaves the floor polygon' });
    for (const opening of c.room.openings) {
      const sector = doorSwingSector(polygon, opening);
      if (sector && convexDistance(rectOf(poses[item.id]!, sizes[item.id]!), sector) < Math.max(margin, 1e-9)) problems.push({ kind: 'door-swing', items: [item.id], detail: opening.id });
    }
  }
  for (let i = 0; i < floor.length; i++) for (let j = i + 1; j < floor.length; j++) {
    const a = floor[i]!, b = floor[j]!;
    const gap = footprintGap(poses[a.id]!, sizes[a.id]!, poses[b.id]!, sizes[b.id]!);
    if (gap < Math.max(margin, 1e-9)) problems.push({ kind: 'overlap', items: [a.id, b.id], detail: `gap ${fmt(gap)}` });
  }
  void byId;
  return problems;
}

/** Items a case may move: every authority target and what they carry. */
export const scopeOf = (c: PlanCase): Set<string> => carriedOf(c.items, c.authority.flatMap(({ intent }) => [...intent.targets]));

/** Poses of the known feasible alternative: the stated moved items, plus carried children translated with their host. */
export function alternativePoses(c: PlanCase): Poses {
  const start = posesOf(sceneOf(c)), poses: Poses = { ...start };
  for (const [id, alt] of Object.entries(c.alternative ?? {})) poses[id] = { id, x: alt.x, z: alt.z, rotationY: alt.rotationY ?? start[id]!.rotationY };
  for (const item of c.items) {
    const host = item.parent ? (c.alternative?.[item.parent] ?? undefined) : undefined;
    if (item.parent && host) {
      const from = start[item.parent]!;
      poses[item.id] = { ...start[item.id]!, x: start[item.id]!.x + host.x - from.x, z: start[item.id]!.z + host.z - from.z };
    }
  }
  return poses;
}

export interface SceneComparison { inventoryEqual: boolean; outOfScope: string[]; protectedChanged: string[]; supportBroken: string[] }
/** Inventory (ids and products), poses outside the case scope (exact), and supported children keeping their host and relative offset. */
export function compareScenes(c: PlanCase, final: SceneDocument): SceneComparison {
  const original = sceneOf(c);
  const scope = scopeOf(c);
  const ids = (s: SceneDocument) => s.items.map(i => `${i.id}:${i.productId}`).sort();
  const outOfScope = original.items.filter(i => !scope.has(i.id)).filter(i => { const f = final.items.find(x => x.id === i.id); return !f || !samePoseExactly(i, f); }).map(i => i.id);
  const supportBroken = original.items.filter(i => i.parentItemId).filter(child => {
    const f = final.items.find(x => x.id === child.id), host0 = original.items.find(x => x.id === child.parentItemId)!, host1 = final.items.find(x => x.id === child.parentItemId);
    if (!f || !host1 || f.parentItemId !== child.parentItemId || f.anchor !== child.anchor) return true;
    return Math.abs((f.position.x - host1.position.x) - (child.position.x - host0.position.x)) > 1e-6 || Math.abs((f.position.z - host1.position.z) - (child.position.z - host0.position.z)) > 1e-6;
  }).map(i => i.id);
  return { inventoryEqual: JSON.stringify(ids(original)) === JSON.stringify(ids(final)), outOfScope, protectedChanged: outOfScope, supportBroken };
}

export const sceneWithPoses = (c: PlanCase, poses: Poses): SceneDocument => {
  const scene = sceneOf(c);
  scene.items = scene.items.map(i => { const p = poses[i.id]!; return { ...i, position: { ...i.position, x: p.x, z: p.z }, rotationY: p.rotationY } as PlacedItem; });
  return scene;
};

// -- shared executor-argument builder (the server-owned authoritative design state is `current`) ---------------------------------------------------
export interface BuiltPlan { args?: PlanExecutionArgs; refusal?: PlanOutcome; baseline: SceneDocument }
export function buildPlan(c: PlanCase, opts: Partial<PlanExecutionArgs> = {}): BuiltPlan {
  const baseline = sceneOf(c);
  const validation = validateActionPlan(planOf(c, c.stale === 'plan-version' ? 2 : undefined), contextOf(c));
  if (!validation.ok) return { refusal: refusedPlanOutcome(validation), baseline };
  const targets = c.authority.flatMap(a => [...a.intent.targets]);
  const instances = [...scopeOf(c)].map(requestId => ({
    requestId, productId: baseline.items.find(i => i.id === requestId)!.productId, primaryAnchor: 'FLOOR' as const,
    moved: baseline.items.find(i => i.id === requestId)!, keep: false, userPinned: false, priority: 1,
  }));
  const intentOf = arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working: baseline, moveItemIds: targets }, instances);
  const base = preservationPolicyOf(intentOf, { moveItemIds: targets });
  const policy = base.targeted ? { ...base, targeted: { ...base.targeted, implicitNear: false } } : base;
  const currentScene = structuredClone(baseline);
  if (c.stale === 'scene-changed') currentScene.items = currentScene.items.map(i => (i.id === 'chair-1' ? { ...i, position: { ...i.position, x: i.position.x + 0.3 } } : i));
  const args: PlanExecutionArgs = {
    validation, current: { designId: DESIGN_ID, version: c.stale === 'current-version' ? BASE_VERSION + 1 : BASE_VERSION, scene: currentScene },
    room: roomDocumentOf(c.room), products: productDimsOf(), baseline, intent: intentOf, policy, entities: graphEntitiesOf(baseline, instances),
    completeness: completenessOf(instances), ...(c.budget ? { budget: c.budget } : {}), ...opts,
  };
  return { args, baseline };
}

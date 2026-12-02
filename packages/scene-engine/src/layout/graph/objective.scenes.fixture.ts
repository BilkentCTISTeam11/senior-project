/**
 * AI-33 Phase 3, agent B (design phase3/design.md 7.2): engine-level scenario fixtures for the objective and the selector. Not a test file.
 * Candidates are built by hand (no solver): each scenario is a baseline scene, an intended graph built ONCE with DEFAULT_GRAPH_OPTIONS (O6),
 * a PreservationPolicy, an ObjectiveContext and named complete candidates whose hard check is the real `validateScene` +
 * `layoutUnreachableOpenings`. Conventions as testKit.ts: an item faces (sin r, cos r); wall 0 is north (z = 0).
 *
 * The exact-scenario-7 poses are COPIED from apps/api/test/placement-bench/exact-scenario-7.ts (engine tests cannot import the api); the
 * flags-off GOOD_START_FLOOR final is the bench's recorded `final.poses` (floor|as-sent|flags-off and floor|clean|flags-off, identical):
 * every piece moves, chairPullout x2 and zones.separation 0.029 m.
 */
import { RoomDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { validateScene, type ProductDims } from '../../validation';
import type { LayoutRelation } from '../relations';
import { layoutUnreachableOpenings } from '../solve';
import { buildRelationGraph } from './graph';
import { entityOf, item, scene } from './kit.fixture';
import { EXACT7, PRODUCTS, READING_ROOM, bedroom, exact7Room, livingRoom, lockedTargeted, room, study, tvAndReading, twoFocals, twoTables, withUnknowns } from './testKit';
import type { CandidateInput, CompletenessSpec, GraphIntent, ObjectiveContext, PreservationPolicy, RelationGraph, SeatingIntent } from './types';

const P = Math.PI, H = Math.PI / 2;
const UNIT_H = 0.5799346872472846;

/** Scenario products: testKit's plus a small (0.7 m) and a large (1.6 m) TV for the D4 band scenario. */
export const SCENE_PRODUCTS = new Map<string, ProductDims>([
  ...PRODUCTS,
  ['tvSmall', { ...PRODUCTS.get('tv')!, productId: 'tvSmall', width: 0.7 }],
  ['tvLarge', { ...PRODUCTS.get('tv')!, productId: 'tvLarge', width: 1.6 }],
]);

export type Cand = CandidateInput<string>;

export interface Scenario {
  name: string;
  room: RoomDocument;
  baseline: PlacedItem[];
  graph: RelationGraph;
  policy: PreservationPolicy;
  ctx: ObjectiveContext;
  /** Named candidates; `payload` = the name. */
  c: Record<string, Cand>;
}

export interface CandOpts {
  baseline?: true;
  legacy?: true;
  status?: Cand['status'];
  unplaced?: Cand['unplaced'];
  origins?: string[];
}

/** One complete candidate with its real hard check. */
export function candidate(name: string, items: PlacedItem[], r: RoomDocument, o: CandOpts = {}, products = SCENE_PRODUCTS): Cand {
  const s = scene(items);
  return {
    id: '', // the selector derives the pose-hash id; tests never rely on this field
    origins: o.origins ?? [o.baseline ? 'baseline' : o.legacy ? 'legacy' : name],
    scene: s,
    status: o.status ?? 'COMPLETE',
    geometric: { validation: validateScene(r, s, products), unreachableOpeningIds: layoutUnreachableOpenings({ room: r, products }, s) },
    unplaced: o.unplaced ?? [],
    ...(o.baseline ? { isBaseline: true as const } : {}),
    ...(o.legacy ? { isLegacyWinner: true as const } : {}),
    payload: name,
  };
}

export interface PolicyOpts {
  mode?: PreservationPolicy['scopeMode'];
  scope?: Iterable<string>;
  locked?: Iterable<string>;
  targeted?: Iterable<string>;
  referenceId?: string;
  baseline?: PreservationPolicy['baseline'];
  requireChange?: boolean;
}

/** `preservationPolicyOf` as the API builds it (design 2.3): targeted => fallbackOnly + requireChange. */
export function policyOf(ids: Iterable<string>, o: PolicyOpts = {}): PreservationPolicy {
  const mode = o.mode ?? 'full';
  const requireChange = o.requireChange ?? mode === 'targeted';
  return {
    locked: new Set(o.locked ?? []),
    ...(o.targeted ? { targeted: { ids: new Set(o.targeted), ...(o.referenceId ? { referenceId: o.referenceId } : {}) } } : {}),
    preserveSatisfiedEdges: !requireChange,
    scopeMode: mode,
    scope: new Set(o.scope ?? ids),
    baseline: o.baseline ?? (mode === 'targeted' ? 'fallbackOnly' : 'candidate'),
    requireChange,
  };
}

export interface ScenarioOpts {
  room?: RoomDocument;
  /** Items of the request that are not in the baseline (place mode: new instances). */
  extra?: PlacedItem[];
  relations?: LayoutRelation[];
  policy?: PolicyOpts;
  required?: Iterable<string>;
  /** Optional ids (default: every entity not required) -> priority. */
  optional?: Record<string, number>;
  seatingIntent?: SeatingIntent;
  graphMode?: GraphIntent['mode'];
}

/** Builds the graph (DEFAULT_GRAPH_OPTIONS), policy and context of a baseline + optional new items. */
export function scenario(name: string, baseline: PlacedItem[], o: ScenarioOpts = {}): Omit<Scenario, 'c'> {
  const r = o.room ?? room();
  const entities = [...baseline, ...(o.extra ?? [])];
  const ids = entities.map((i) => i.id);
  const policy = policyOf(ids, o.policy);
  const graph = buildRelationGraph({
    entities: entities.map(entityOf), products: SCENE_PRODUCTS, baseline: scene(baseline), relations: o.relations ?? [],
    intent: {
      mode: o.graphMode ?? (policy.scopeMode === 'full' ? 'rearrange' : policy.scopeMode), scopeIds: policy.scope, lockedIds: policy.locked,
      ...(o.policy?.referenceId ? { referenceId: o.policy.referenceId } : {}), ...(o.seatingIntent ? { seatingIntent: o.seatingIntent } : {}),
    },
  });
  const required = new Set(o.required ?? []);
  const optional = new Map<string, number>(o.optional ? Object.entries(o.optional) : ids.filter((id) => !required.has(id)).map((id) => [id, 1]));
  const completeness: CompletenessSpec = { required, optional };
  const ctx: ObjectiveContext = {
    room: r, products: SCENE_PRODUCTS, baseline: scene(baseline), completeness, ...(o.seatingIntent ? { seatingIntent: o.seatingIntent } : {}),
  };
  return { name, room: r, baseline, graph, policy, ctx };
}

/** Pose helpers. */
export const moveItem = (items: PlacedItem[], id: string, dx: number, dz: number, dr = 0): PlacedItem[] =>
  items.map((i) => (i.id === id ? { ...i, position: { ...i.position, x: i.position.x + dx, z: i.position.z + dz }, rotationY: i.rotationY + dr } : i));
export const placeItem = (items: PlacedItem[], id: string, x: number, z: number, r?: number): PlacedItem[] =>
  items.map((i) => (i.id === id ? { ...i, position: { ...i.position, x, z }, rotationY: r ?? i.rotationY } : i));
export const without = (items: PlacedItem[], ...ids: string[]): PlacedItem[] => items.filter((i) => !ids.includes(i.id));

// ---------------------------------------------------------------------------------------------------------------------------------
// Exact 8-object scenario (exact-scenario-7.ts poses)
// ---------------------------------------------------------------------------------------------------------------------------------

const e7tv = (x: number, z: number, r: number) => item('tv', 'gTv', x, z, r, { anchor: 'SURFACE', parentItemId: 'unit', position: { x, y: UNIT_H, z } });
const e7final = (p: Record<string, [number, number, number]>): PlacedItem[] => Object.entries(p).map(([id, [x, z, r]]) =>
  id === 'tv' ? e7tv(x, z, r) : item(id, id.startsWith('chair') ? 'chair062' : id === 'table' ? 'table130' : id === 'sofa' ? 'gSofa' : 'unit176', x, z, r));

/** Bench finals (`final.poses`, 4 decimals). */
export const E7_FINALS = {
  /** good|*|flags-on. */
  goodOn: () => e7final({ table: [2.45, 1.45, 1.5708], 'chair-1': [1.7701, 1.775, 1.5708], 'chair-2': [1.7701, 1.125, 1.5708], 'chair-3': [3.1299, 1.775, -1.5708],
    'chair-4': [3.1299, 1.125, -1.5708], sofa: [2.0419, 4.875, 1.5708], unit: [4.77, 4.875, -1.5708], tv: [4.77, 4.875, -1.5708] }),
  /** bad|*|flags-on. */
  badOn: () => e7final({ table: [2.45, 4.85, 1.5708], 'chair-1': [1.7701, 5.175, 1.5708], 'chair-2': [1.7701, 4.525, 1.5708], 'chair-3': [3.1299, 5.175, -1.5708],
    'chair-4': [3.1299, 4.525, -1.5708], sofa: [2.9, 2.7081, 3.1416], unit: [3.5, 0.23, 0], tv: [3.5, 0.23, 0] }),
  /** floor|as-sent|flags-off == floor|clean|flags-off: the wrecked GOOD_START_FLOOR (every piece moved, max 4.672 m). */
  floorOff: () => e7final({ table: [3.875, 3.125, 1.5708], 'chair-1': [4.5549, 2.825, -1.5708], 'chair-2': [3.1951, 2.825, 1.5708], 'chair-3': [4.5549, 3.425, -1.5708],
    'chair-4': [3.875, 2.2451, 0], sofa: [2.3786, 4.05, -1.5708], unit: [0.2005, 4.05, 1.5708], tv: [0.2005, 4.05, 1.5708] }),
};

/** GOOD_START_FLOOR: baseline (input) vs the flags-off legacy winner. The bench rearrange: every item in scope, full scoring. */
export function exact7Floor(): Scenario {
  const s = scenario('exact7-floor', EXACT7.floor(), { room: exact7Room() });
  return { ...s, c: { baseline: candidate('baseline', EXACT7.floor(), s.room, { baseline: true }), floorOff: candidate('floorOff', E7_FINALS.floorOff(), s.room, { legacy: true }) } };
}

/** BAD_START: baseline (input) vs the flags-on final (legacy winner) and the flags-off-clean final shape. */
export function exact7Bad(): Scenario {
  const s = scenario('exact7-bad', EXACT7.bad(), { room: exact7Room() });
  return { ...s, c: { baseline: candidate('baseline', EXACT7.bad(), s.room, { baseline: true }), badOn: candidate('badOn', E7_FINALS.badOn(), s.room, { legacy: true }) } };
}

/** GOOD_START: baseline vs the flags-on final (which moves the group slightly). */
export function exact7Good(): Scenario {
  const s = scenario('exact7-good', EXACT7.good(), { room: exact7Room() });
  return { ...s, c: { baseline: candidate('baseline', EXACT7.good(), s.room, { baseline: true }), goodOn: candidate('goodOn', E7_FINALS.goodOn(), s.room, { legacy: true }) } };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Generalisation scenarios
// ---------------------------------------------------------------------------------------------------------------------------------

/** Two tables x 4 chairs (scenes.test scene 4). `oneBadEach`: one chair per table turned away; `twoBadOne`: two chairs of table a turned away. */
export function multipleTables(): Scenario {
  const base = twoTables();
  const s = scenario('multiple-tables', base, { room: room(6, 5) });
  const oneBadEach = moveItem(moveItem(base, 'achair1', 0, 0, P), 'bchair1', 0, 0, P);
  const twoBadOne = moveItem(moveItem(base, 'achair1', 0, 0, P), 'achair2', 0, 0, P);
  return { ...s, c: {
    baseline: candidate('baseline', base, s.room, { baseline: true }),
    oneBadEach: candidate('oneBadEach', oneBadEach, s.room), twoBadOne: candidate('twoBadOne', twoBadOne, s.room),
  } };
}

/** Two seating areas in a 9 x 5 room: sofa A faces TV A (west half), sofa B faces TV B (east half). `swapped` turns both sofas away from their own TV. */
export function multipleSeating(): Scenario {
  const tv = (id: string, unit: string, x: number) => item(id, 'tv', x, 0.4, 0, { anchor: 'SURFACE', parentItemId: unit, position: { x, y: 0.5, z: 0.4 } });
  const base = [
    item('sofaA', 'sofa', 2.2, 3.4, P), item('unitA', 'unit', 2.2, 0.4, 0), tv('tvA', 'unitA', 2.2),
    item('sofaB', 'sofa', 6.8, 3.4, P), item('unitB', 'unit', 6.8, 0.4, 0), tv('tvB', 'unitB', 6.8),
  ];
  const s = scenario('multiple-seating', base, { room: room(9, 5), seatingIntent: 'tv' });
  const turned = moveItem(moveItem(base, 'sofaA', 0, 0, -0.9), 'sofaB', 0, 0, 0.9);
  return { ...s, c: { baseline: candidate('baseline', base, s.room, { baseline: true }), turned: candidate('turned', turned, s.room) } };
}

/** TV + reading corner (scene 5). `berjerMoved`: the reading armchair swung around (reading extras weigh 0). */
export function tvReading(): Scenario {
  const base = tvAndReading();
  const s = scenario('tv-reading', base, { room: READING_ROOM() });
  return { ...s, c: {
    baseline: candidate('baseline', base, s.room, { baseline: true }),
    berjerTurned: candidate('berjerTurned', moveItem(base, 'berjer', 0, 0, P), s.room),
  } };
}

/** Study (scene 6): `chairAway` turns the desk chair away from the desk. */
export function studyScene(): Scenario {
  const base = study();
  const s = scenario('study', base, { room: room(4, 4) });
  return { ...s, c: { baseline: candidate('baseline', base, s.room, { baseline: true }), chairAway: candidate('chairAway', moveItem(base, 'deskChair', 0, 0.4, P), s.room) } };
}

/** Bedroom (scene 7): `nsFar` pushes both nightstands 0.6 m away from the bed. */
export function bedroomScene(): Scenario {
  const base = bedroom();
  const s = scenario('bedroom', base, { room: room(4.5, 4.5) });
  return { ...s, c: { baseline: candidate('baseline', base, s.room, { baseline: true }), nsFar: candidate('nsFar', bedroom({ nsGap: 0.6 }), s.room) } };
}

/** Locked (scene 10): armchair-1 locked; `lockedNudged` moves it 1 mm, `freeMove` moves only armchair-2 to a worse pose. */
export function lockedScene(): Scenario {
  const base = lockedTargeted();
  const s = scenario('locked', base, { policy: { locked: ['armchair-1'] } });
  return { ...s, c: {
    baseline: candidate('baseline', base, s.room, { baseline: true }),
    lockedNudged: candidate('lockedNudged', moveItem(base, 'armchair-1', 0.001, 0), s.room),
    freeMove: candidate('freeMove', moveItem(base, 'armchair-2', 0, 0, P), s.room),
  } };
}

/**
 * Targeted (scene 10, `turnedChair`: the unrelated dining chair faces away = a PRE-EXISTING defect). Target armchair-2, reference sofa.
 * `moved`: armchair-2 moves 0.6 m (request met); `leak`: also moves the coffee table; `unmoved`: a solved copy of the baseline.
 */
export function targetedScene(): Scenario {
  const base = lockedTargeted({ turnedChair: true });
  const s = scenario('targeted', base, { policy: { mode: 'targeted', scope: ['armchair-2'], targeted: ['armchair-2'], referenceId: 'sofa' } });
  return { ...s, c: {
    baseline: candidate('baseline', base, s.room, { baseline: true }),
    moved: candidate('moved', moveItem(base, 'armchair-2', 0, 0.6), s.room),
    leak: candidate('leak', moveItem(moveItem(base, 'armchair-2', 0, 0.6), 'coffee', 0.3, 0), s.room),
  } };
}

/** Unknown categories (scene 9): `unknownMoved` only moves the unregistered items. */
export function unknownScene(): Scenario {
  const base = withUnknowns();
  const s = scenario('unknown', base);
  return { ...s, c: {
    baseline: candidate('baseline', base, s.room, { baseline: true }),
    unknownMoved: candidate('unknownMoved', moveItem(moveItem(base, 'tall', 0, 0.5), 'flat', 0.4, 0.4), s.room),
  } };
}

/**
 * Missing required (synthetic, place mode): baseline = the living room without the coffee table; the request adds a REQUIRED coffee table
 * and an OPTIONAL armchair. `full`: both placed, coffee badly; `noCoffee`: coffee dropped (armchair placed well); `noArmchair`: optional
 * armchair dropped, coffee placed well.
 */
export function missingScene(): Scenario {
  const base = livingRoom();
  const coffee = item('coffee', 'coffee', 3, 3.2), armchair = item('armchair', 'armchair', 1.6, 3.2, H);
  const s = scenario('missing', base, {
    extra: [coffee, armchair], required: ['coffee'], optional: { armchair: 1 },
    policy: { mode: 'place', scope: ['coffee', 'armchair'] },
  });
  return { ...s, c: {
    baseline: candidate('baseline', base, s.room, { baseline: true }),
    full: candidate('full', [...base, item('coffee', 'coffee', 5.2, 1.5, H), armchair], s.room),
    noCoffee: candidate('noCoffee', [...base, armchair], s.room, { status: 'PARTIAL', unplaced: [{ itemId: 'coffee', reason: 'NO_SPACE' }] }),
    noArmchair: candidate('noArmchair', [...base, coffee], s.room, { status: 'PARTIAL', unplaced: [{ itemId: 'armchair', reason: 'NO_SPACE' }] }),
  } };
}

/** Unplaceable optional: a floor lamp that every solved candidate leaves out with WINDOW_FULL (intrinsic) => excluded everywhere. */
export function unplaceableScene(): Scenario {
  const base = livingRoom({ coffee: true });
  const lamp = item('lamp', 'lamp', 5.5, 4.5);
  const s = scenario('unplaceable', base, { extra: [lamp], optional: { lamp: 1 }, policy: { mode: 'place', scope: ['lamp'] } });
  const unplaced = [{ itemId: 'lamp', reason: 'WINDOW_FULL' }];
  return { ...s, c: {
    a: candidate('a', base, s.room, { status: 'PARTIAL', unplaced }),
    b: candidate('b', moveItem(base, 'coffee', 0.05, 0), s.room, { status: 'PARTIAL', unplaced }),
  } };
}

/** Small (0.7 m) vs large (1.6 m) TV, same arrangement: sofa 3.6 m from the screen. One scenario per TV. */
export function tvSize(size: 'tvSmall' | 'tvLarge'): Scenario {
  const base = [
    item('sofa', 'sofa', 3, 4.4, P), item('unit', 'unit', 3, 0.4, 0),
    item('tv', size, 3, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.4 } }),
  ];
  const s = scenario(`tv-size-${size}`, base, { room: room(6, 5), seatingIntent: 'tv' });
  return { ...s, c: { baseline: candidate('baseline', base, s.room, { baseline: true }), closer: candidate('closer', placeItem(base, 'sofa', 3, 3.0), s.room) } };
}

/** L-shaped (concave) room: living in the long leg; `turned` turns the sofa 40 deg. */
export function concaveScene(): Scenario {
  const r = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    floorPolygon: [[0, 0], [6, 0], [6, 3], [3.5, 3], [3.5, 5.5], [0, 5.5]],
    openings: [{ id: 'entry', type: 'DOOR', wallIndex: 0, offset: 4.5, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' }],
  });
  const base = [
    item('sofa', 'sofa', 1.75, 4.6, P), item('unit', 'unit', 1.75, 0.4, 0),
    item('tv', 'tv', 1.75, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 1.75, y: 0.5, z: 0.4 } }),
    item('coffee', 'coffee', 1.75, 3.4),
  ];
  const s = scenario('concave', base, { room: r, seatingIntent: 'tv' });
  return { ...s, c: { baseline: candidate('baseline', base, s.room, { baseline: true }), turned: candidate('turned', moveItem(base, 'sofa', 0, 0, 0.7), s.room) } };
}

/**
 * The same living layout (identical relative arrangement: TV unit on the north wall, sofa 4 m south facing it, coffee between) in a room of
 * w x d, for the normalisation test. `sofaTurn` turns the sofa (a comfort / floor breach of the same size in every room).
 */
export function livingIn(w: number, d: number, sofaTurn = 0): Scenario {
  const base = moveItem(livingRoom({ coffee: true }), 'sofa', 0, 0, sofaTurn);
  const s = scenario(`living-${w}x${d}`, base, { room: room(w, d), seatingIntent: 'tv' });
  return { ...s, c: { baseline: candidate('baseline', base, s.room, { baseline: true }) } };
}

/** FULL_ROOM-like: one sofa and two mirrored TV units, all NEW (empty baseline, no poses): the focal binds by score tie (FOCAL_TIE). */
export function twoFocalsNew(): Scenario {
  const items = twoFocals();
  const s = scenario('two-focals-new', [], { extra: items, room: room(6, 5), seatingIntent: 'tv', policy: { mode: 'full' }, graphMode: 'full' });
  return { ...s, c: { a: candidate('a', items, s.room), away: candidate('away', moveItem(items, 'sofa', 0, 0, P), s.room) } };
}

export const ALL_SCENARIOS: Record<string, () => Scenario> = {
  exact7Floor, exact7Bad, exact7Good, multipleTables, multipleSeating, tvReading, studyScene, bedroomScene, lockedScene, targetedScene,
  unknownScene, missingScene, unplaceableScene, tvSmall: () => tvSize('tvSmall'), tvLarge: () => tvSize('tvLarge'), concaveScene,
  twoFocalsNew, living: () => livingIn(6, 5, 0.6),
};

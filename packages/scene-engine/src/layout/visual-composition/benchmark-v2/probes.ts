// Hand-authored synthetic layouts with geometry labels reasoned from the geometry (not from oracle output). They check that the oracle reproduces
// labels on controlled cases, including acceptable asymmetry, labelled ties and an ambiguous-focal pair. Basis: geometry.
import { freeze } from './corpus';
import { PRODUCTS_V2, type ScenarioFacts } from './fixtures';
import type { OPose, ORoom, Status } from './oracle.testkit';

export const PROBE_ROOM: ORoom = freeze({ polygon: [[0, 0], [6, 0], [6, 5], [0, 5]], openings: [{ id: 'door', type: 'DOOR', wallIndex: 0, offset: 0.3, width: 0.9 }, { id: 'win', type: 'WINDOW', wallIndex: 2, offset: 2.2, width: 1.4 }] });
const baseFacts = (over: Partial<ScenarioFacts> = {}): ProbeFacts => ({ seatIds: ['sofa'], deskIds: [], focalPolicy: 'single', symmetryIntent: 'implied', rhythmSets: [], focals: [{ id: 'tv', kind: 'tv', primary: true, itemId: 'tv' }],
  symmetryPairs: [{ pair: ['lamp-a', 'lamp-b'], axis: { itemId: 'sofa' } }], ...over });
export type ProbeFacts = Pick<ScenarioFacts, 'seatIds' | 'deskIds' | 'focals' | 'focalPolicy' | 'symmetryIntent' | 'symmetryPairs' | 'rhythmSets'>;
const pose = (id: string, productId: string, x: number, z: number, rot = 0): OPose => ({ id, productId, x, z, rot });
const PI = Math.PI;
/** Aligned living group: tv north facing south, sofa south facing north, lamps mirrored about the sofa axis x = 3. */
const living = (over: Record<string, Partial<OPose>> = {}): OPose[] => [
  pose('tv', 'tv', 3, 0.3, 0), pose('sofa', 'sofa3', 3, 3.9, PI), pose('coffee', 'coffee', 3, 2.7, PI), pose('rug', 'rug', 3, 2.9, PI),
  pose('lamp-a', 'lamp', 1.7, 4.2, PI), pose('lamp-b', 'lamp', 4.3, 4.2, PI),
].map((p) => ({ ...p, ...(over[p.id] ?? {}) }));

export interface Probe { readonly id: string; readonly note: string; readonly poses: readonly OPose[]; readonly facts: ProbeFacts;
  /** Expected status per measure name; unlisted measures are not asserted. */ readonly expect: Readonly<Record<string, Status>> }
const shelves = (xs: number[], z: number): OPose[] => xs.map((x, i) => pose(`shelf-${i + 1}`, 'shelf', x, z, 0));

export const PROBES: readonly Probe[] = freeze<Probe[]>([
  { id: 'aligned-group', note: 'sofa, coffee and rug share the lateral centre line; lamps mirror; sofa faces tv', poses: living(), facts: baseFacts(),
    expect: { 'alignment.centreLine': 'ok', 'symmetry.mirrorPosition': 'ok', 'symmetry.mirrorRotation': 'ok', 'focal.worstSeatAngleDeg': 'ok', 'proportion.coffeeOnRug': 'ok', 'proportion.coffeeToSofa': 'ok', 'cohesion.nearestGap': 'ok', 'balance.lateralAboutFocalAxis': 'ok' } },
  { id: 'near-miss-alignment', note: 'coffee table 0.22 m off the sofa centre line is a visible near miss', poses: living({ coffee: { x: 3.22 } }), facts: baseFacts(), expect: { 'alignment.centreLine': 'issue' } },
  { id: 'borderline-alignment', note: 'a 0.11 m offset sits inside the authored tie tolerance around 0.10 m', poses: living({ coffee: { x: 3.11 } }), facts: baseFacts(), expect: { 'alignment.centreLine': 'borderline' } },
  { id: 'intentional-offset-not-a-near-miss', note: 'a 0.50 m offset reads as intentional, not as a near miss', poses: living({ coffee: { x: 3.5 }, rug: { x: 3.5 } }), facts: baseFacts(), expect: { 'alignment.centreLine': 'ok' } },
  { id: 'lamp-mirror-broken', note: 'right lamp 0.5 m away from the mirror position', poses: living({ 'lamp-b': { x: 4.8 } }), facts: baseFacts(), expect: { 'symmetry.mirrorPosition': 'issue' } },
  { id: 'lamp-rotation-broken', note: 'right lamp turned 90 degrees against the mirrored pose', poses: living({ 'lamp-b': { rot: PI / 2 } }), facts: baseFacts(), expect: { 'symmetry.mirrorRotation': 'issue' } },
  { id: 'acceptable-asymmetry', note: 'symmetry is not intended in this scene: unequal lamps are an acceptable asymmetry', poses: living({ 'lamp-b': { x: 5.2 } }), facts: baseFacts({ symmetryIntent: 'none' }), expect: { 'symmetry.mirrorPosition': 'ok' } },
  { id: 'seat-faces-away', note: 'sofa turned to face the south wall, away from the tv', poses: living({ sofa: { rot: 0 }, coffee: { rot: 0 } }), facts: baseFacts(), expect: { 'focal.worstSeatAngleDeg': 'issue' } },
  { id: 'rug-misses-coffee', note: 'coffee table centre pushed 1.5 m beyond the rug', poses: living({ coffee: { z: 1.2 } }), facts: baseFacts(), expect: { 'proportion.coffeeOnRug': 'issue' } },
  { id: 'door-blocked', note: 'a bookcase stands in the door strip', poses: [...living(), pose('bookcase', 'bookcase', 0.75, 0.9, 0)], facts: baseFacts(), expect: { 'negativeSpace.doorOpenness': 'issue' } },
  { id: 'room-cut-in-two', note: 'a run of bookcases with 0.3 m gaps splits the floor', poses: [...living({ tv: { z: 0.3 } }), ...[0.6, 1.8, 3.0, 4.2, 5.4].map((x, i) => pose(`bookcase-${i}`, 'bookcase', x, 2.5, 0))], facts: baseFacts(), expect: { 'negativeSpace.largestRegionShare': 'issue' } },
  { id: 'heavy-one-side', note: 'two bookcases and a wardrobe piled on the east side of the focal axis', poses: [...living(), pose('bookcase', 'bookcase', 5.5, 2.0, PI / 2), pose('wardrobe', 'wardrobe', 5.5, 3.6, PI / 2), pose('shelf-1', 'shelf', 5.6, 0.9, PI / 2)], facts: baseFacts(), expect: { 'balance.lateralAboutFocalAxis': 'issue' } },
  { id: 'window-focal-blocked', note: 'a tall bookcase stands against the window wall in front of the window focal', poses: [...living(), pose('bookcase', 'bookcase', 2.9, 4.8, PI)],
    facts: baseFacts({ focals: [{ id: 'tv', kind: 'tv', primary: true, itemId: 'tv' }, { id: 'window', kind: 'window', primary: false, point: [2.9, 5] }] }), expect: { 'focal.pointFocalBlocked': 'issue' } },
  { id: 'even-shelf-rhythm', note: 'three shelves at equal spacing on one line', poses: [...living(), ...shelves([1.2, 2.4, 3.6], 4.85)], facts: baseFacts({ rhythmSets: [{ itemIds: ['shelf-1', 'shelf-2', 'shelf-3'], axis: 'x' }] }), expect: { 'rhythm.spacingCv': 'ok' } },
  { id: 'uneven-shelf-rhythm', note: 'the same shelves at 0.6 m and 1.5 m spacing', poses: [...living(), ...shelves([1.0, 1.6, 3.1], 4.85)], facts: baseFacts({ rhythmSets: [{ itemIds: ['shelf-1', 'shelf-2', 'shelf-3'], axis: 'x' }] }), expect: { 'rhythm.spacingCv': 'issue' } },
  { id: 'cohesion-broken', note: 'coffee table 2.4 m from the sofa', poses: living({ coffee: { z: 1.2 }, rug: { z: 1.4 } }), facts: baseFacts(), expect: { 'cohesion.nearestGap': 'issue' } },
]);

/** Pair labels over the same room: each pair is judged by the tie band on total excess. */
export const PROBE_PAIRS = freeze([
  { id: 'aligned-vs-near-miss', a: 'aligned-group', b: 'near-miss-alignment', expected: 'a' },
  { id: 'aligned-vs-rotated-away', a: 'aligned-group', b: 'seat-faces-away', expected: 'a' },
  { id: 'aligned-vs-mirrored-twin', a: 'aligned-group', b: 'aligned-group', expected: 'tie' },
  { id: 'borderline-vs-aligned', a: 'borderline-alignment', b: 'aligned-group', expected: 'tie' },
  { id: 'asym-allowed-vs-symmetric', a: 'acceptable-asymmetry', b: 'aligned-group', expected: 'tie' },
] as const);
export const PRODUCT_COUNT = PRODUCTS_V2.length;

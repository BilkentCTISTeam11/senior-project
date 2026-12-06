import type { PlacedItem, RoomDocument, RoomOpening, SceneDocument, Vec2 } from '@keyif/scene-schema';
import type { CompositionCheck, CompositionStatus, FunctionalCheck, OracleProduct } from './oracle.testkit';

export const VISUAL_BENCHMARK_ID = 'renoda-visual-composition-s4.3-v1';

export type CompositionDimension =
  | 'alignment' | 'grouping' | 'visualWeight' | 'proportion' | 'negativeSpace'
  | 'focal' | 'symmetry' | 'rhythm' | 'appearanceMetadata';
export type LabelBasis = 'geometry' | 'synthetic-judgment';
export type PairVerdict = 'a' | 'b' | 'tie' | 'tradeoff-functional-wins' | 'preference-dependent';

export interface CompositionProbe {
  readonly id: string;
  readonly dimension: CompositionDimension;
  readonly subjectItemIds: readonly string[];
  readonly basis: LabelBasis;
  /** Required for 'geometry' probes (the oracle reproduces the label); absent for authored judgments. */
  readonly check?: CompositionCheck;
  readonly note?: string;
}
export interface FunctionalGuard { readonly id: string; readonly check: FunctionalCheck }
export interface CompositionLayout {
  readonly id: string;
  readonly scene: SceneDocument;
  readonly expected: Readonly<Record<string, CompositionStatus>>;
  readonly functional?: Readonly<Record<string, 'pass' | 'fail'>>;
}
export interface PreferenceContext {
  readonly id: string;
  readonly statement: string;
  readonly preferred: 'a' | 'b';
}
export interface CompositionPair {
  readonly id: string;
  readonly leftId: string;
  readonly rightId: string;
  readonly expected: PairVerdict;
  readonly basis: LabelBasis;
  /** For geometry ties produced by a mirror image: every geometry measure must match to 1e-6. */
  readonly mirror?: boolean;
  /** For 'tradeoff-functional-wins': the layout that passes the functional guards. */
  readonly functionalWinner?: 'a' | 'b';
  readonly preferences?: readonly PreferenceContext[];
  readonly withoutPreference?: 'tie' | 'retain-both';
}
export interface CompositionScenario {
  readonly id: string;
  readonly room: RoomDocument;
  readonly probes: readonly CompositionProbe[];
  readonly guards?: readonly FunctionalGuard[];
  readonly layouts: readonly CompositionLayout[];
  readonly pairs: readonly CompositionPair[];
  readonly rationale: string;
}
export interface InventoryLine { readonly productId: string; readonly count: number }
export interface UnseenSpec {
  readonly id: string;
  readonly room: RoomDocument;
  readonly inventory: readonly InventoryLine[];
  readonly constraints: {
    readonly mandatory: readonly string[];
    readonly protectedRects: readonly (readonly [left: number, near: number, right: number, far: number])[];
    readonly userPreference?: string;
    readonly notes: string;
  };
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

const p = (productId: string, categorySlug: string, width: number | null, depth: number | null, height: number | null,
  styleTags: string[] = [], materials: string[] = [], colours: string[] = []): OracleProduct =>
  ({ productId, categorySlug, width, depth, height, materials, styleTags, colours });
const modern = ['modern', 'minimal'];

// Dimensions in metres. Prisma Product has materials, colours and styleTags (String[]); empty arrays model missing metadata.
export const VISUAL_BENCHMARK_PRODUCTS: readonly OracleProduct[] = freeze([
  p('sofa3', 'kanepe', 2.2, 0.95, 0.85, modern, ['fabric'], ['grey']),
  p('sofa-compact', 'kanepe', 1.8, 0.9, 0.85, modern, ['fabric'], ['grey']),
  p('sofa-big', 'kanepe', 3.2, 1.1, 0.9, modern, ['fabric'], ['grey']),
  p('sofa-rustic', 'kanepe', 2.2, 0.95, 0.85, ['rustic'], ['leather'], ['brown']),
  p('sofa-plain', 'kanepe', 2.2, 0.95, 0.85),
  p('ghost-sofa', 'kanepe', null, null, null, modern, ['fabric'], ['grey']),
  p('arm', 'berjer', 0.8, 0.8, 0.85, modern, ['fabric'], ['grey']),
  p('coffee', 'sehpa', 1.1, 0.6, 0.4, modern, ['oak'], ['oak']),
  p('coffee-tiny', 'sehpa', 0.4, 0.4, 0.4, modern, ['oak'], ['oak']),
  p('coffee-industrial', 'sehpa', 1.1, 0.6, 0.4, ['industrial'], ['steel'], ['black']),
  p('coffee-bare', 'sehpa', 1.1, 0.6, 0.4, [], ['oak'], []),
  p('rug', 'hali', 2.4, 1.7, 0.02, modern, ['wool'], ['grey']),
  p('rug-tiny', 'hali', 0.8, 0.5, 0.02, modern, ['wool'], ['grey']),
  p('tv', 'tv-unitesi', 1.8, 0.45, 1.3, modern, ['oak'], ['oak']), // unit with mounted display
  p('bookcase-big', 'kitaplik', 1.9, 0.35, 2.1, modern, ['oak'], ['oak']),
  p('bookcase-small', 'kitaplik', 0.8, 0.3, 1, modern, ['oak'], ['oak']),
  p('shelf', 'kitaplik', 0.8, 0.3, 1.8, modern, ['oak'], ['oak']),
  p('lamp', 'lambader', 0.35, 0.35, 1.6, modern, ['metal'], ['black']),
  p('bed', 'yatak', 1.6, 2.1, 0.5, modern, ['fabric'], ['grey']),
  p('night', 'komodin', 0.5, 0.4, 0.55, modern, ['oak'], ['oak']),
  p('night-wide', 'komodin', 0.7, 0.45, 0.7, modern, ['oak'], ['oak']),
  p('table', 'yemek-masasi', 1.8, 0.9, 0.75, modern, ['oak'], ['oak']),
  p('chair', 'sandalye', 0.45, 0.5, 0.9, modern, ['oak'], ['oak']),
  p('desk', 'calisma-masasi', 1.4, 0.7, 0.75, modern, ['oak'], ['oak']),
  p('wchair', 'calisma-koltugu', 0.6, 0.6, 0.95, modern, ['fabric'], ['black']),
  p('wardrobe', 'dolap', 1.2, 0.55, 2, modern, ['oak'], ['oak']),
]);

const rectangle = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const door = (offset: number, wallIndex = 0): RoomOpening =>
  ({ id: 'entry', type: 'DOOR', wallIndex, offset, width: 1, sillHeight: 0, height: 2.05, swing: 'OUTWARD_LEFT' });
const win = (offset: number, wallIndex = 2): RoomOpening =>
  ({ id: 'window', type: 'WINDOW', wallIndex, offset, width: 1.2, sillHeight: 1, height: 1.05, swing: 'NONE' });

function room(floorPolygon: Vec2[], openings: RoomOpening[]): RoomDocument {
  return { schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, floorPolygon, openings,
    capturedObjects: [], raisedAreas: [], ceilingAreas: [] };
}
const box = (w: number, d: number): RoomDocument => room(rectangle(w, d), [door(w / 2 - 0.5), win(w / 2 - 0.6)]);

const HALF = Math.PI / 2;
function it(id: string, productId: string, x: number, z: number, rotationY = 0): PlacedItem {
  return { id, productId, anchor: 'FLOOR', assetVersion: 1, variantId: null,
    position: { x, y: 0, z }, rotationY, origin: 'MANUAL' };
}
function layout(id: string, items: PlacedItem[], expected: CompositionLayout['expected'],
  functional?: CompositionLayout['functional']): CompositionLayout {
  return { id, expected, ...(functional ? { functional } : {}), scene: {
    schemaVersion: 1, roomId: '00000000-0000-4000-8000-000000000043', items,
    floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
    lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
  } };
}
const probe = (id: string, dimension: CompositionDimension, check: CompositionCheck, subjectItemIds: readonly string[],
  note?: string): CompositionProbe => ({ id, dimension, subjectItemIds, basis: 'geometry', check, ...(note ? { note } : {}) });
const judged = (id: string, dimension: CompositionDimension, subjectItemIds: readonly string[], note: string): CompositionProbe =>
  ({ id, dimension, subjectItemIds, basis: 'synthetic-judgment', note });
const pair = (id: string, leftId: string, rightId: string, expected: PairVerdict, basis: LabelBasis = 'geometry',
  extra: Partial<CompositionPair> = {}): CompositionPair => ({ id, leftId, rightId, expected, basis, ...extra });

const A = 'acceptable'; const I = 'issue'; const U = 'unmeasurable'; const N = 'notApplicable';
const living = box(6, 5);
const mirrorX = (items: PlacedItem[]): PlacedItem[] => items.map((entry) =>
  it(entry.id, entry.productId, 6 - entry.position.x, entry.position.z, -entry.rotationY));

const groupIds = ['sofa', 'coffee', 'rug'];
const baseGroup = (coffeeX: number, rugX: number, coffeeRot = 0) =>
  [it('sofa', 'sofa3', 3, 3.8, Math.PI), it('coffee', 'coffee', coffeeX, 2.7, coffeeRot), it('rug', 'rug', rugX, 3.2)];

const heavy = (id: string, x: number, z: number, rot: number, productId = 'bookcase-big') => it(id, productId, x, z, rot);
const livingSet = (positions: Record<string, [number, number, number]>, bookcase = 'bookcase-big'): PlacedItem[] => [
  it('tv', 'tv', ...positions.tv!), it('sofa', 'sofa3', ...positions.sofa!),
  it('arm-a', 'arm', ...positions['arm-a']!), it('arm-b', 'arm', ...positions['arm-b']!),
  heavy('bookcase', ...positions.bookcase!, bookcase),
];
const weightProbe = (ids: string[]) => probe('weight-room', 'visualWeight', { kind: 'visualWeight', itemIds: ids, about: 'room' }, ids);
const livingIds = ['tv', 'sofa', 'arm-a', 'arm-b', 'bookcase'];

const seatingPlan = (armAX: number, armBX: number, armBZ: number, rotA: number, rotB: number): PlacedItem[] => [
  it('coffee', 'coffee', 3, 2.5), it('sofa', 'sofa3', 3, 3.6, Math.PI),
  it('arm-a', 'arm', armAX, 2.5, rotA), it('arm-b', 'arm', armBX, armBZ, rotB),
];

const lampFlank = (lampBX: number, lampBZ: number): PlacedItem[] =>
  [it('sofa', 'sofa3', 3, 3.9, Math.PI), it('lamp-a', 'lamp', 1.65, 4.1), it('lamp-b', 'lamp', lampBX, lampBZ)];

const nightPlan = (bX: number, bProduct: string, bRot: number): PlacedItem[] =>
  [it('bed', 'bed', 2, 1.05), it('night-a', 'night', 0.8, 0.25), it('night-b', bProduct, bX, 0.25, bRot)];

const divider = (...entries: [string, string, number, number, number][]): PlacedItem[] =>
  entries.map(([id, productId, x, z, rot]) => it(id, productId, x, z, rot));

const lShape: Vec2[] = [[0, 0], [6, 0], [6, 2.4], [3, 2.4], [3, 5], [0, 5]];
const lRoom = room(lShape, [door(2.5), win(1.2, 4)]);
const lSet = (positions: Record<string, [number, number, number]>): PlacedItem[] => [
  it('sofa', 'sofa3', ...positions.sofa!), it('coffee', 'coffee', ...positions.coffee!),
  it('tv', 'tv', ...positions.tv!), it('arm', 'arm', ...positions.arm!),
];

const wideRoom = box(6.5, 4.5);
const officeSet = (positions: Record<string, [number, number, number]>): PlacedItem[] =>
  Object.entries({ desk: 'desk', wchair: 'wchair', sofa: 'sofa3', coffee: 'coffee', tv: 'tv', arm: 'arm' })
    .map(([id, productId]) => it(id, productId, ...positions[id]!));
const officeIds = ['desk', 'wchair', 'sofa', 'coffee', 'tv', 'arm'];

const diningRoom = box(5, 4);
const diningSet = (chairXs: number[]): PlacedItem[] => [
  it('table', 'table', 2.5, 2),
  ...chairXs.map((x, i) => it(`chair-n${i + 1}`, 'chair', x, 1.15, Math.PI)),
  it('chair-s1', 'chair', 2.5, 2.85, 0),
];
const chairIds = ['chair-n1', 'chair-n2', 'chair-n3'];

const shelfSet = (xs: number[]): PlacedItem[] => xs.map((x, i) => it(`shelf-${i + 1}`, 'shelf', x, 0.2));
const shelfIds = ['shelf-1', 'shelf-2', 'shelf-3', 'shelf-4'];

const consoleRoom = room(rectangle(6, 5), [door(2.5), win(2.4)]);
const entryClear: FunctionalGuard = { id: 'entry-clear', check: { kind: 'clearRect', rect: [2.5, 0, 3.5, 1.4] } };

export const VISUAL_BENCHMARK_SCENARIOS: readonly CompositionScenario[] = freeze<CompositionScenario[]>([
  {
    id: 'aligned-vs-misaligned-group', room: living,
    probes: [
      probe('axis-x', 'alignment', { kind: 'alignment', itemIds: groupIds, mode: 'centre-x' }, groupIds),
      probe('orientation', 'alignment', { kind: 'alignment', itemIds: groupIds, mode: 'rotation' }, groupIds),
    ],
    layouts: [
      layout('aligned', baseGroup(3, 3), { 'axis-x': A, orientation: A }),
      layout('slightly-off-within-tolerance', baseGroup(3.03, 2.99), { 'axis-x': A, orientation: A }),
      layout('axis-offset', baseGroup(3.35, 2.75), { 'axis-x': I, orientation: A }),
      layout('rotation-skew', baseGroup(3, 3, 0.14), { 'axis-x': A, orientation: I }),
    ],
    pairs: [
      pair('aligned-vs-offset', 'aligned', 'axis-offset', 'a'),
      pair('aligned-vs-slight', 'aligned', 'slightly-off-within-tolerance', 'tie'),
      pair('offset-vs-slight', 'axis-offset', 'slightly-off-within-tolerance', 'b'),
    ],
    rationale: 'Sofa, coffee table and rug share a central axis. 0.04 m is inside the 0.08 m spread band; 0.60 m and 8 degrees are not.',
  },
  {
    id: 'balance-and-acceptable-asymmetry', room: living,
    probes: [
      weightProbe(livingIds),
      probe('symmetry-not-intended', 'symmetry', { kind: 'symmetry', centreId: 'sofa', pairs: [['arm-a', 'arm-b']], required: false }, ['arm-a', 'arm-b']),
    ],
    layouts: [
      layout('balanced', livingSet({ tv: [3, 0.3, 0], sofa: [3, 3.9, Math.PI], 'arm-a': [1.3, 2.4, HALF],
        'arm-b': [4.7, 2.4, -HALF], bookcase: [5.0, 0.3, 0] }, 'bookcase-small'), { 'weight-room': A, 'symmetry-not-intended': N }),
      layout('concentrated-west', livingSet({ tv: [1.1, 0.3, 0], sofa: [1.3, 3.9, Math.PI], 'arm-a': [0.5, 2.4, HALF],
        'arm-b': [2.4, 2.4, -HALF], bookcase: [2.9, 0.3, 0] }), { 'weight-room': I, 'symmetry-not-intended': N }),
      layout('asymmetric-but-balanced', livingSet({ tv: [4.4, 0.3, 0], sofa: [1.9, 3.6, Math.PI], 'arm-a': [3.9, 3.0, -HALF],
        'arm-b': [0.5, 1.2, HALF], bookcase: [4.0, 4.8, Math.PI] }), { 'weight-room': A, 'symmetry-not-intended': N }),
    ],
    pairs: [
      pair('balanced-vs-concentrated', 'balanced', 'concentrated-west', 'a'),
      pair('asymmetric-vs-balanced', 'asymmetric-but-balanced', 'balanced', 'tie'),
    ],
    rationale: 'Volume-weighted centroid against the room centroid. The deliberately asymmetric layout balances and must not be flagged.',
  },
  {
    id: 'bed-and-nightstands-symmetry', room: box(4, 4),
    probes: [probe('bed-mirror', 'symmetry', { kind: 'symmetry', centreId: 'bed', pairs: [['night-a', 'night-b']], required: true }, ['bed', 'night-a', 'night-b'])],
    layouts: [
      layout('mirrored', nightPlan(3.2, 'night', 0), { 'bed-mirror': A }),
      layout('one-nightstand-shifted', nightPlan(3.5, 'night', 0), { 'bed-mirror': I }),
      layout('mismatched-nightstand', nightPlan(3.2, 'night-wide', 0), { 'bed-mirror': I }),
      layout('one-nightstand-turned', nightPlan(3.2, 'night', 0.3), { 'bed-mirror': I }),
    ],
    pairs: [pair('mirrored-vs-shifted', 'mirrored', 'one-nightstand-shifted', 'a'), pair('mirrored-vs-mismatch', 'mirrored', 'mismatched-nightstand', 'a')],
    rationale: 'A bed flanked by two nightstands is a context where symmetry is appropriate: position, size and rotation must mirror.',
  },
  {
    id: 'sofa-flanked-by-lamps', room: living,
    probes: [
      probe('lamp-mirror', 'symmetry', { kind: 'symmetry', centreId: 'sofa', pairs: [['lamp-a', 'lamp-b']], required: true }, ['sofa', 'lamp-a', 'lamp-b']),
      probe('lamp-line', 'alignment', { kind: 'alignment', itemIds: ['lamp-a', 'lamp-b'], mode: 'centre-z' }, ['lamp-a', 'lamp-b']),
    ],
    layouts: [
      layout('symmetric', lampFlank(4.35, 4.1), { 'lamp-mirror': A, 'lamp-line': A }),
      layout('lamp-pushed-out', lampFlank(4.65, 4.1), { 'lamp-mirror': I, 'lamp-line': A }),
      layout('lamp-stepped-forward', lampFlank(4.35, 3.5), { 'lamp-mirror': I, 'lamp-line': I }),
    ],
    pairs: [pair('symmetric-vs-pushed', 'symmetric', 'lamp-pushed-out', 'a'), pair('pushed-vs-stepped', 'lamp-pushed-out', 'lamp-stepped-forward', 'a')],
    rationale: 'Two identical lamps flank a sofa; the mirror error is measured about the sofa centre line.',
  },
  {
    id: 'oversized-sofa-in-small-room', room: box(3.4, 3.4),
    probes: [probe('sofa-room-share', 'proportion', { kind: 'proportion', numeratorIds: ['sofa'], denominatorIds: 'room', maxRatio: 0.2 }, ['sofa'])],
    layouts: [
      layout('oversized', [it('sofa', 'sofa-big', 1.7, 2.7, Math.PI)], { 'sofa-room-share': I }),
      layout('compact', [it('sofa', 'sofa-compact', 1.7, 2.7, Math.PI)], { 'sofa-room-share': A }),
    ],
    pairs: [pair('compact-vs-oversized', 'compact', 'oversized', 'a')],
    rationale: 'The footprint share of the room (provisional ceiling 0.20): 3.5 m2 of 11.6 m2 against 1.6 m2.',
  },
  {
    id: 'undersized-rug-and-table', room: living,
    probes: [
      probe('rug-vs-seating', 'proportion', { kind: 'proportion', numeratorIds: ['rug'], denominatorIds: ['sofa', 'arm-a', 'arm-b'], minRatio: 0.6 }, ['rug', 'sofa', 'arm-a', 'arm-b']),
      probe('table-vs-sofa', 'proportion', { kind: 'proportion', numeratorIds: ['coffee'], denominatorIds: ['sofa'], minRatio: 0.25, maxRatio: 0.8 }, ['coffee', 'sofa']),
    ],
    layouts: [
      layout('proportioned', [it('sofa', 'sofa3', 3, 3.9, Math.PI), it('arm-a', 'arm', 1.3, 2.5, HALF), it('arm-b', 'arm', 4.7, 2.5, -HALF),
        it('coffee', 'coffee', 3, 2.5), it('rug', 'rug', 3, 2.9)], { 'rug-vs-seating': A, 'table-vs-sofa': A }),
      layout('tiny-rug', [it('sofa', 'sofa3', 3, 3.9, Math.PI), it('arm-a', 'arm', 1.3, 2.5, HALF), it('arm-b', 'arm', 4.7, 2.5, -HALF),
        it('coffee', 'coffee', 3, 2.5), it('rug', 'rug-tiny', 3, 2.9)], { 'rug-vs-seating': I, 'table-vs-sofa': A }),
      layout('tiny-table', [it('sofa', 'sofa3', 3, 3.9, Math.PI), it('arm-a', 'arm', 1.3, 2.5, HALF), it('arm-b', 'arm', 4.7, 2.5, -HALF),
        it('coffee', 'coffee-tiny', 3, 2.5), it('rug', 'rug', 3, 2.9)], { 'rug-vs-seating': A, 'table-vs-sofa': I }),
      layout('both-tiny', [it('sofa', 'sofa3', 3, 3.9, Math.PI), it('arm-a', 'arm', 1.3, 2.5, HALF), it('arm-b', 'arm', 4.7, 2.5, -HALF),
        it('coffee', 'coffee-tiny', 3, 2.5), it('rug', 'rug-tiny', 3, 2.9)], { 'rug-vs-seating': I, 'table-vs-sofa': I }),
    ],
    pairs: [pair('proportioned-vs-tiny-rug', 'proportioned', 'tiny-rug', 'a'), pair('tiny-rug-vs-tiny-table', 'tiny-rug', 'tiny-table', 'tie'),
      pair('both-tiny-vs-tiny-rug', 'both-tiny', 'tiny-rug', 'b')],
    rationale: 'Rug footprint against the seating footprints it should anchor, and coffee-table footprint against the sofa.',
  },
  {
    id: 'competing-focal-points', room: living,
    probes: [probe('focal-competition', 'focal', { kind: 'focal', itemIds: ['tv', 'other'] }, ['tv', 'other'])],
    layouts: [
      layout('single-focal', [it('tv', 'tv', 3, 0.3), it('other', 'bookcase-small', 3, 4.8, Math.PI), it('sofa', 'sofa3', 3, 3.3, Math.PI)], { 'focal-competition': A }),
      layout('second-tv-opposite', [it('tv', 'tv', 3, 0.3), it('other', 'tv', 3, 4.7, Math.PI), it('sofa', 'sofa3', 3, 3.3, Math.PI)], { 'focal-competition': I }),
      layout('large-bookcase-opposite', [it('tv', 'tv', 3, 0.3), it('other', 'bookcase-big', 3, 4.8, Math.PI), it('sofa', 'sofa3', 3, 3.3, Math.PI)], { 'focal-competition': I }),
      layout('large-bookcase-same-wall', [it('tv', 'tv', 3, 0.3), it('other', 'bookcase-big', 4.9, 0.3), it('sofa', 'sofa3', 3, 3.3, Math.PI)], { 'focal-competition': A }),
    ],
    pairs: [pair('single-vs-second-tv', 'single-focal', 'second-tv-opposite', 'a'), pair('single-vs-same-wall', 'single-focal', 'large-bookcase-same-wall', 'tie'),
      pair('second-tv-vs-bookcase', 'second-tv-opposite', 'large-bookcase-opposite', 'tie')],
    rationale: 'Facing-wall visual mass (width x height). Opposing fronts with a mass ratio of at least 0.5 compete; a small shelf or a same-wall neighbour does not.',
  },
  {
    id: 'seating-composition', room: living,
    probes: [
      probe('seating-coherence', 'grouping', { kind: 'grouping', seatIds: ['sofa', 'arm-a', 'arm-b'], focusId: 'coffee' }, ['sofa', 'arm-a', 'arm-b', 'coffee']),
      judged('conversation-feel', 'grouping', ['sofa', 'arm-a', 'arm-b', 'coffee'], 'Authored judgment: seats within conversational reach of each other read as one group.'),
    ],
    layouts: [
      layout('coherent', seatingPlan(1.4, 4.6, 2.5, HALF, -HALF), { 'seating-coherence': A, 'conversation-feel': A }),
      layout('scattered', seatingPlan(1.4, 5.6, 0.9, HALF, -HALF), { 'seating-coherence': I, 'conversation-feel': I }),
      layout('turned-away', seatingPlan(1.4, 4.6, 2.5, -HALF, HALF), { 'seating-coherence': I, 'conversation-feel': I }),
      layout('loose-but-linked', seatingPlan(1.0, 5.0, 2.5, HALF, -HALF), { 'seating-coherence': A, 'conversation-feel': I }),
    ],
    pairs: [pair('coherent-vs-scattered', 'coherent', 'scattered', 'a'), pair('coherent-vs-turned', 'coherent', 'turned-away', 'a'),
      pair('coherent-vs-loose', 'coherent', 'loose-but-linked', 'a', 'synthetic-judgment')],
    rationale: 'Edge gaps between seats and the table, and the angle between each seat front and the table. The loose layout is geometrically linked but judged weaker by authored judgment.',
  },
  {
    id: 'negative-space-distribution', room: living,
    probes: [probe('free-space-regions', 'negativeSpace', { kind: 'negativeSpace' }, [])],
    layouts: [
      layout('fragmented', divider(['bc-a', 'bookcase-big', 3, 1, HALF], ['bc-b', 'bookcase-big', 3, 2.9, HALF], ['bc-c', 'bookcase-small', 3, 4.55, HALF]),
        { 'free-space-regions': I }),
      layout('concentrated', [it('tv', 'tv', 5.7, 2.5, -HALF), it('sofa', 'sofa3', 4.3, 2.5, -HALF), it('coffee', 'coffee', 3.3, 2.5, HALF)],
        { 'free-space-regions': A }),
      layout('well-distributed', [it('tv', 'tv', 3, 0.3), it('sofa', 'sofa3', 3, 4.5, Math.PI), it('bc', 'bookcase-small', 0.2, 2.5, HALF)],
        { 'free-space-regions': A }),
    ],
    pairs: [pair('fragmented-vs-concentrated', 'fragmented', 'concentrated', 'b'), pair('concentrated-vs-distributed', 'concentrated', 'well-distributed', 'tie')],
    rationale: 'Usable floor (0.25 m clear of walls and furniture) is split into regions; one dominant region is acceptable whether it sits to one side or in the middle.',
  },
  {
    id: 'multipurpose-living-and-work', room: wideRoom,
    probes: [
      weightProbe(officeIds),
      probe('work-axis', 'alignment', { kind: 'alignment', itemIds: ['desk', 'wchair'], mode: 'centre-x' }, ['desk', 'wchair']),
      probe('work-orientation', 'alignment', { kind: 'alignment', itemIds: officeIds, mode: 'rotation' }, officeIds),
    ],
    layouts: [
      layout('zoned', officeSet({ desk: [5.4, 0.5, 0], wchair: [5.4, 1.25, Math.PI], sofa: [1.7, 3.7, Math.PI], coffee: [1.7, 2.6, 0], tv: [1.7, 0.3, 0], arm: [3.2, 2.6, -HALF] }),
        { 'weight-room': A, 'work-axis': A, 'work-orientation': A }),
      layout('misaligned-work-corner', officeSet({ desk: [5.4, 0.5, 0.2], wchair: [5.0, 1.25, Math.PI], sofa: [1.7, 3.7, Math.PI], coffee: [1.7, 2.6, 0], tv: [1.7, 0.3, 0], arm: [3.2, 2.6, -HALF] }),
        { 'weight-room': A, 'work-axis': I, 'work-orientation': I }),
      layout('crowded-west', officeSet({ desk: [1.0, 0.5, 0], wchair: [1.0, 1.25, Math.PI], sofa: [1.7, 3.7, Math.PI], coffee: [1.7, 2.6, 0], tv: [3.0, 0.3, 0], arm: [0.5, 2.6, HALF] }),
        { 'weight-room': I, 'work-axis': A, 'work-orientation': A }),
    ],
    pairs: [pair('zoned-vs-misaligned', 'zoned', 'misaligned-work-corner', 'a'), pair('zoned-vs-crowded', 'zoned', 'crowded-west', 'a')],
    rationale: 'A living area and a work corner share one room; both must stay aligned and the whole must stay weight-balanced.',
  },
  {
    id: 'l-shaped-room', room: lRoom,
    probes: [weightProbe(['sofa', 'coffee', 'tv', 'arm']), probe('free-space-regions', 'negativeSpace', { kind: 'negativeSpace' }, [])],
    layouts: [
      layout('spread-across-wings', lSet({ sofa: [1.5, 3.9, Math.PI], coffee: [1.5, 2.9, 0], tv: [4.0, 0.3, 0], arm: [4.8, 1.6, -HALF] }),
        { 'weight-room': A, 'free-space-regions': A }),
      layout('east-wing-only', lSet({ sofa: [4.6, 1.4, Math.PI], coffee: [4.6, 0.8, 0], tv: [3.6, 0.3, 0], arm: [5.3, 0.9, -HALF] }),
        { 'weight-room': I, 'free-space-regions': A }),
      layout('south-wing-only', lSet({ sofa: [1.5, 4.45, Math.PI], coffee: [1.5, 3.4, 0], tv: [1.5, 2.7, 0], arm: [2.5, 3.4, -HALF] }),
        { 'weight-room': I, 'free-space-regions': A }),
    ],
    pairs: [pair('spread-vs-east-only', 'spread-across-wings', 'east-wing-only', 'a'), pair('east-vs-south-only', 'east-wing-only', 'south-wing-only', 'tie')],
    rationale: 'A concave room: the weight reference is the polygon area centroid, free space is the usable floor inside the L.',
  },
  {
    id: 'appearance-metadata-coherence', room: living,
    probes: [
      probe('style-coherence', 'appearanceMetadata', { kind: 'appearance', itemIds: ['sofa', 'arm', 'coffee'], field: 'styleTags' }, ['sofa', 'arm', 'coffee']),
      probe('material-coherence', 'appearanceMetadata', { kind: 'appearance', itemIds: ['sofa', 'arm', 'coffee'], field: 'materials' }, ['sofa', 'arm', 'coffee']),
      probe('colour-coherence', 'appearanceMetadata', { kind: 'appearance', itemIds: ['sofa', 'arm', 'coffee'], field: 'colours' }, ['sofa', 'arm', 'coffee']),
    ],
    layouts: [
      layout('coherent', [it('sofa', 'sofa3', 3, 3.9, Math.PI), it('arm', 'arm', 1.4, 2.5, HALF), it('coffee', 'coffee', 3, 2.5)],
        { 'style-coherence': A, 'material-coherence': A, 'colour-coherence': A }),
      layout('mismatched', [it('sofa', 'sofa-rustic', 3, 3.9, Math.PI), it('arm', 'arm', 1.4, 2.5, HALF), it('coffee', 'coffee-industrial', 3, 2.5)],
        { 'style-coherence': I, 'material-coherence': I, 'colour-coherence': I }),
      layout('no-metadata', [it('sofa', 'sofa-plain', 3, 3.9, Math.PI), it('arm', 'arm', 1.4, 2.5, HALF), it('coffee', 'coffee', 3, 2.5)],
        { 'style-coherence': U, 'material-coherence': U, 'colour-coherence': U }),
      layout('partial-metadata', [it('sofa', 'sofa3', 3, 3.9, Math.PI), it('arm', 'arm', 1.4, 2.5, HALF), it('coffee', 'coffee-bare', 3, 2.5)],
        { 'style-coherence': U, 'material-coherence': A, 'colour-coherence': U }),
    ],
    pairs: [pair('coherent-vs-mismatched', 'coherent', 'mismatched', 'a')],
    rationale: 'Metadata coherence is the share of items carrying the most common tag (provisional floor 0.6). Absent metadata is unmeasurable, never a verdict.',
  },
  {
    id: 'missing-dimensional-metadata', room: living,
    probes: [
      weightProbe(['sofa', 'arm', 'coffee']),
      probe('axis-x', 'alignment', { kind: 'alignment', itemIds: ['sofa', 'coffee'], mode: 'centre-x' }, ['sofa', 'coffee']),
      probe('sofa-room-share', 'proportion', { kind: 'proportion', numeratorIds: ['sofa'], denominatorIds: 'room', maxRatio: 0.2 }, ['sofa']),
    ],
    layouts: [
      layout('complete', [it('sofa', 'sofa3', 3, 3, Math.PI), it('arm', 'arm', 1.4, 2, HALF), it('coffee', 'coffee', 3, 2)],
        { 'weight-room': A, 'axis-x': A, 'sofa-room-share': A }),
      layout('placeholder-dimensions', [it('sofa', 'ghost-sofa', 3, 3, Math.PI), it('arm', 'arm', 1.4, 2, HALF), it('coffee', 'coffee', 3, 2)],
        { 'weight-room': U, 'axis-x': U, 'sofa-room-share': U }),
      layout('unlisted-product', [it('sofa', 'sofa3', 3, 3, Math.PI), it('arm', 'delisted-armchair', 1.4, 2, HALF), it('coffee', 'coffee', 3, 2)],
        { 'weight-room': U, 'axis-x': A, 'sofa-room-share': A }),
    ],
    pairs: [],
    rationale: 'Null dimensions (placeholder product) and a product absent from the catalogue table make the dependent measures unmeasurable; unaffected measures still resolve.',
  },
  {
    id: 'dining-chair-rhythm', room: diningRoom,
    probes: [
      probe('chair-spacing', 'rhythm', { kind: 'rhythm', itemIds: chairIds, axis: 'x' }, chairIds),
      probe('chair-orientation', 'alignment', { kind: 'alignment', itemIds: ['chair-n1', 'chair-n2', 'chair-s1'], mode: 'rotation' }, ['chair-n1', 'chair-n2', 'chair-s1']),
    ],
    layouts: [
      layout('even', diningSet([1.9, 2.5, 3.1]), { 'chair-spacing': A, 'chair-orientation': A }),
      layout('irregular', diningSet([1.75, 2.3, 3.2]), { 'chair-spacing': I, 'chair-orientation': A }),
      layout('two-chairs', diningSet([2.2, 2.8]), { 'chair-spacing': N, 'chair-orientation': A }),
    ],
    pairs: [pair('even-vs-irregular', 'even', 'irregular', 'a')],
    rationale: 'Centre spacing coefficient of variation (provisional ceiling 0.10) along the long side; fewer than three seats has no rhythm to judge.',
  },
  {
    id: 'shelf-run-rhythm', room: living,
    probes: [probe('shelf-spacing', 'rhythm', { kind: 'rhythm', itemIds: shelfIds, axis: 'x' }, shelfIds)],
    layouts: [
      layout('even', shelfSet([1.2, 2.4, 3.6, 4.8]), { 'shelf-spacing': A }),
      layout('near-even', shelfSet([1.2, 2.45, 3.65, 4.85]), { 'shelf-spacing': A }),
      layout('irregular', shelfSet([1.0, 1.7, 3.6, 5.2]), { 'shelf-spacing': I }),
    ],
    pairs: [pair('even-vs-irregular', 'even', 'irregular', 'a'), pair('even-vs-near-even', 'even', 'near-even', 'tie')],
    rationale: 'Four shelf units along a wall; spacing variance against a 0.10 coefficient-of-variation band.',
  },
  {
    id: 'tradeoff-entry-clearance', room: consoleRoom,
    probes: [probe('console-flank', 'symmetry', { kind: 'symmetry', centreId: 'console', pairs: [['lamp-a', 'lamp-b']], required: true }, ['console', 'lamp-a', 'lamp-b'])],
    guards: [entryClear],
    layouts: [
      layout('symmetric-over-the-entry', [it('console', 'bookcase-small', 3, 0.2), it('lamp-a', 'lamp', 2.0, 0.25), it('lamp-b', 'lamp', 4.0, 0.25), it('sofa', 'sofa3', 3, 3.9, Math.PI)],
        { 'console-flank': A }, { 'entry-clear': 'fail' }),
      layout('shifted-clear-of-the-entry', [it('console', 'bookcase-small', 4.9, 0.2), it('lamp-a', 'lamp', 2.0, 0.25), it('lamp-b', 'lamp', 4.0, 0.25), it('sofa', 'sofa3', 3, 3.9, Math.PI)],
        { 'console-flank': I }, { 'entry-clear': 'pass' }),
    ],
    pairs: [pair('aesthetic-blocks-entry', 'symmetric-over-the-entry', 'shifted-clear-of-the-entry', 'tradeoff-functional-wins', 'geometry', { functionalWinner: 'b' })],
    rationale: 'The tidier symmetric group puts the console in the 1.0 x 1.4 m approach to the door. The functional guard fails it, so the less tidy layout wins.',
  },
  {
    id: 'tradeoff-knee-clearance', room: living,
    probes: [probe('table-axis', 'alignment', { kind: 'alignment', itemIds: ['sofa', 'coffee'], mode: 'centre-x' }, ['sofa', 'coffee'])],
    guards: [{ id: 'knee-gap', check: { kind: 'minGap', aId: 'sofa', bId: 'coffee', minM: 0.35 } }],
    layouts: [
      layout('flush-and-aligned', [it('sofa', 'sofa3', 3, 3.9, Math.PI), it('coffee', 'coffee', 3, 3.1)], { 'table-axis': A }, { 'knee-gap': 'fail' }),
      layout('spaced-and-offset', [it('sofa', 'sofa3', 3, 3.9, Math.PI), it('coffee', 'coffee', 3.5, 2.6)], { 'table-axis': I }, { 'knee-gap': 'pass' }),
    ],
    pairs: [pair('aligned-but-no-knee-room', 'flush-and-aligned', 'spaced-and-offset', 'tradeoff-functional-wins', 'geometry', { functionalWinner: 'b' })],
    rationale: 'The perfectly aligned coffee table leaves 0.03 m to the sofa, below the 0.35 m guard; the offset table passes the guard.',
  },
  {
    id: 'explicit-preference-changes-choice', room: living,
    probes: [weightProbe(['tv', 'sofa', 'lamp-a', 'lamp-b']), probe('orientation', 'alignment', { kind: 'alignment', itemIds: ['tv', 'sofa', 'lamp-a', 'lamp-b'], mode: 'rotation' }, ['tv', 'sofa', 'lamp-a', 'lamp-b'])],
    layouts: [
      layout('formal-symmetric', [it('tv', 'tv', 3, 0.3), it('sofa', 'sofa3', 3, 3.9, Math.PI), it('lamp-a', 'lamp', 1.65, 4.1), it('lamp-b', 'lamp', 4.35, 4.1)],
        { 'weight-room': A, orientation: A }),
      layout('casual-asymmetric', [it('tv', 'tv', 3.9, 0.3), it('sofa', 'sofa3', 2.4, 3.9, Math.PI), it('lamp-a', 'lamp', 3.85, 4.1), it('lamp-b', 'lamp', 0.4, 0.4)],
        { 'weight-room': A, orientation: A }),
    ],
    pairs: [pair('formal-vs-casual', 'formal-symmetric', 'casual-asymmetric', 'preference-dependent', 'synthetic-judgment', {
      preferences: [
        { id: 'wants-formal-symmetry', statement: 'The user asks for a formal, symmetrical living room.', preferred: 'a' },
        { id: 'wants-relaxed-asymmetry', statement: 'The user asks for a relaxed, informal, off-centre feel.', preferred: 'b' },
      ],
      withoutPreference: 'tie',
    })],
    rationale: 'Both layouts pass every geometry probe. With no stated preference they tie; an explicit preference decides.',
  },
  {
    id: 'mirrored-equal-layouts', room: living,
    probes: [
      weightProbe(['tv', 'sofa', 'arm']),
      probe('axis-x', 'alignment', { kind: 'alignment', itemIds: ['tv', 'sofa'], mode: 'centre-x' }, ['tv', 'sofa']),
      probe('free-space-regions', 'negativeSpace', { kind: 'negativeSpace' }, []),
    ],
    layouts: ((left: PlacedItem[]) => [
      layout('west-weighted', left, { 'weight-room': A, 'axis-x': A, 'free-space-regions': A }),
      layout('east-weighted', mirrorX(left), { 'weight-room': A, 'axis-x': A, 'free-space-regions': A }),
    ])([it('tv', 'tv', 2.2, 0.3), it('sofa', 'sofa3', 2.2, 3.9, Math.PI), it('arm', 'arm', 4.4, 2.4, -HALF)]),
    pairs: [pair('mirror-tie', 'west-weighted', 'east-weighted', 'tie', 'geometry', { mirror: true })],
    rationale: 'A layout and its left-right mirror are equally good: every geometry measure matches exactly.',
  },
]);

export const VISUAL_SELECTION_METHODOLOGY = freeze({
  id: 'renoda-visual-composition-selection-s4.3-v1',
  purpose: 'Matched A/B over candidate pools produced by the existing engine. A = existing objective plus selector. B = existing objective plus a bounded visual-composition adapter.',
  priorityOrder: [
    '1 physical safety and authorization',
    '2 mandatory intent and protected objects',
    '3 functional and circulation requirements',
    '4 ergonomic and aesthetic composition',
  ],
  gateRule: 'A candidate failing any of priorities 1-3 can never be selected or credited as improved because of aesthetics. Aesthetic measures compare only gate-passing candidates.',
  adapterBound: 'B may reorder or choose among candidates the existing engine already produced and already gate-passed; it may not add, move or remove items.',
  judgedBy: 'Only the frozen independent oracle (geometry-derived measures with the authored tolerances below). No model opinion, no production assessor.',
  battery: ['weight-balance-room', 'free-space-fragmentation', 'orthogonality', 'competing-focal', 'largest-item-room-share'],
  judgement: {
    bothFailGates: 'no-satisfactory-alternative',
    aPassesBFails: 'regressed',
    aFailsBPasses: 'improved (gate repair, no aesthetic credit)',
    differentUnmeasurableSets: 'unmeasurable (not counted as improved or regressed)',
    fewerIssues: 'improved',
    moreIssues: 'regressed',
    equalIssues: 'compare summed relative excess past thresholds; differences up to tieExcess are a tie',
  },
  pool: {
    noSatisfactory: 'When no candidate passes gates 1-3 the outcome is no-satisfactory-alternative; nothing is selected and the engine baseline stands.',
    unresolved: 'When the best gate-passing candidate still has composition issues, retain up to poolRetainCap valid alternatives ranked by (issues, excess) instead of forcing one.',
    ties: 'Candidates with equal issues and excess within tieExcess of the leader are all retained, up to poolRetainCap.',
  },
  tolerances: {
    label: 'Renoda provisional benchmark tolerance',
    axisSpreadM: 0.08, rotationDeg: 3, imbalanceRatio: 0.25, fragmentationShare: 0.6, clearanceM: 0.25, cellM: 0.1,
    linkGapM: 1.2, seatAngleDeg: 60, focalRatio: 0.5, focalOpposedDot: -0.5, mirrorM: 0.08, mirrorSizeM: 0.02,
    mirrorRotationDeg: 3, rhythmCv: 0.1, appearanceShare: 0.6, maxItemRoomShare: 0.2, guardBand: 0.1, tieExcess: 0.05, poolRetainCap: 3,
  },
  claims: 'Tolerances are authored for this benchmark. They cite no external standard and make no claim of expert validation.',
});

const spec = (id: string, room: RoomDocument, inventory: [string, number][], constraints: UnseenSpec['constraints']): UnseenSpec =>
  ({ id, room, inventory: inventory.map(([productId, count]) => ({ productId, count })), constraints });

export const VISUAL_UNSEEN_SPECS: readonly UnseenSpec[] = freeze<UnseenSpec[]>([
  spec('unseen-living-tv-west', room(rectangle(5.5, 4.2), [door(0.6), win(2.2, 2)]),
    [['sofa3', 1], ['arm', 2], ['coffee', 1], ['rug', 1], ['tv', 1], ['lamp', 2]],
    { mandatory: ['tv', 'sofa'], protectedRects: [[0.1, 0, 1.1, 1.4]], notes: 'Door at the north-west corner; keep its approach clear.' }),
  spec('unseen-bedroom-compact', room(rectangle(3.6, 3.9), [door(0.3, 3), win(1.2, 2)]),
    [['bed', 1], ['night', 2], ['wardrobe', 1]],
    { mandatory: ['bed'], protectedRects: [[0, 0.3, 1.0, 1.3]], userPreference: 'Symmetrical bed side furniture.', notes: 'Door swing on the west wall; one window opposite the headboard.' }),
  spec('unseen-studio-multipurpose', room(rectangle(3.8, 3.4), [door(1.4), win(1.3, 2)]),
    [['sofa-compact', 1], ['desk', 1], ['wchair', 1], ['bookcase-small', 1], ['rug-tiny', 1]],
    { mandatory: ['desk', 'sofa-compact'], protectedRects: [[1.4, 0, 2.4, 1.2]], notes: 'One room serves sleeping-sofa, work and storage.' }),
  spec('unseen-l-shaped-living-dining', room([[0, 0], [6.2, 0], [6.2, 2.6], [3.4, 2.6], [3.4, 5.2], [0, 5.2]], [door(2.5), win(1.0, 4)]),
    [['sofa3', 1], ['table', 1], ['chair', 4], ['tv', 1], ['bookcase-big', 1], ['coffee', 1]],
    { mandatory: ['table', 'sofa'], protectedRects: [[2.5, 0, 3.5, 1.2]], notes: 'Concave plan: dining in the east wing, living in the south-west wing.' }),
  spec('unseen-dining-rhythm', room(rectangle(4.6, 3.8), [door(1.6), win(1.6, 2)]),
    [['table', 1], ['chair', 6], ['shelf', 3], ['lamp', 1]],
    { mandatory: ['table'], protectedRects: [[1.6, 0, 2.6, 1.2]], notes: 'Chairs on both long sides; shelves along one wall.' }),
  spec('unseen-narrow-living', room(rectangle(2.8, 5.2), [door(0.9), win(0.8, 2)]),
    [['sofa-compact', 1], ['arm', 1], ['tv', 1], ['shelf', 2], ['coffee-tiny', 1]],
    { mandatory: ['sofa-compact', 'tv'], protectedRects: [[0.9, 0, 1.9, 1.2]], userPreference: 'Relaxed, asymmetric layout is fine.', notes: 'Corridor-like room; proportion and negative space dominate.' }),
]);

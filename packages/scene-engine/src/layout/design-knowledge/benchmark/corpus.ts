import type { PlacedItem, RoomDocument, RoomOpening, SceneDocument, Vec2 } from '@keyif/scene-schema';
import type { ProductDims } from '../../../validation';
import type { GeometryCheck, GeometryStatus } from './oracle.testkit';

export const BENCHMARK_ID = 'renoda-design-knowledge-s4.1-v1';

export interface BenchmarkProbe {
  readonly id: string;
  readonly check: GeometryCheck;
}

export interface BenchmarkVariant {
  readonly id: string;
  readonly scene: SceneDocument;
  /** Pre-registered labels keyed by probe ID. Every probe has one explicit label per candidate. */
  readonly expected: Readonly<Record<string, GeometryStatus>>;
}

export interface BenchmarkComparison {
  readonly leftId: string;
  readonly rightId: string;
  /** "better" favors the left candidate. "tradeoff" has conflicting criteria and no prescribed winner. */
  readonly expected: 'better' | 'tie' | 'tradeoff';
  readonly rationale: string;
}

export interface BenchmarkScenario {
  readonly id: string;
  readonly room: RoomDocument;
  /** The variant to use as fixed context for all candidates in this scenario. */
  readonly baselineId: string;
  readonly seatingIntent?: 'tv' | 'conversation';
  readonly probes: readonly BenchmarkProbe[];
  readonly variants: readonly BenchmarkVariant[];
  readonly comparisons: readonly BenchmarkComparison[];
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

const product = (
  productId: string, categorySlug: string, width: number, depth: number, height: number,
  attributes: Pick<ProductDims, 'anchorType' | 'carriesItems'> = { anchorType: 'FLOOR' },
): ProductDims => ({ productId, categorySlug, width, depth, height, ...attributes });

export const BENCHMARK_PRODUCTS: readonly ProductDims[] = freeze([
  product('sofa', 'kanepe', 2, 0.9, 0.85),
  product('coffee', 'sehpa', 1, 0.6, 0.4),
  product('unit', 'tv-unitesi', 1.6, 0.4, 0.5, { anchorType: 'FLOOR', carriesItems: true }),
  product('tv', 'televizyon', 1.2, 0.08, 0.7, { anchorType: 'SURFACE' }),
  product('table', 'yemek-masasi', 1.6, 0.9, 0.75),
  product('chair', 'sandalye', 0.45, 0.5, 0.9),
  product('desk', 'calisma-masasi', 1.4, 0.7, 0.75),
  product('desk-chair', 'calisma-koltugu', 0.6, 0.6, 0.95),
  product('armchair', 'berjer', 0.8, 0.8, 0.8),
  product('cabinet', 'dolap', 0.9, 0.42, 1.65),
  product('low-console', 'tv-unitesi', 0.9, 0.42, 0.45),
  product('stool', 'tabure', 0.28, 0.28, 0.44),
  product('long-console', 'tv-unitesi', 2.8, 0.3, 0.55),
]);

const P = Math.PI;
const ROOM_ID = '00000000-0000-4000-8000-000000000041';

function room(width: number, depth: number, openings: RoomOpening[] = [], outline?: Vec2[]): RoomDocument {
  return {
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7,
    floorPolygon: outline ?? [[0, 0], [width, 0], [width, depth], [0, depth]],
    openings, capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  };
}

function item(id: string, productId: string, x: number, z: number, rotationY = 0, hostId?: string): PlacedItem {
  return {
    id, productId, position: { x, y: hostId ? 0.5 : 0, z }, rotationY, anchor: hostId ? 'SURFACE' : 'FLOOR',
    origin: 'MANUAL', variantId: null, assetVersion: 1, ...(hostId ? { parentItemId: hostId } : {}),
  };
}

function move(items: PlacedItem[], id: string, x: number, z: number, rotationY?: number): PlacedItem[] {
  return items.map((entry) => entry.id === id ? {
    ...entry, position: { ...entry.position, x, z }, rotationY: rotationY ?? entry.rotationY,
  } : entry);
}

function variant(id: string, items: PlacedItem[], expected: BenchmarkVariant['expected']): BenchmarkVariant {
  return {
    id, expected,
    scene: {
      schemaVersion: 1, roomId: ROOM_ID, items, floor: { key: 'floor/oak-light' },
      defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
    },
  };
}

const heading = (id: string, sourceId: string, targetId: string, max: number): BenchmarkProbe =>
  ({ id, check: { kind: 'heading', sourceId, targetId, band: { max } } });
const gap = (id: string, sourceId: string, targetId: string, min: number, max: number): BenchmarkProbe =>
  ({ id, check: { kind: 'edge-gap', sourceId, targetId, band: { min, max } } });
const pullout = (id: string, chairId: string, depthM: number): BenchmarkProbe =>
  ({ id, check: { kind: 'chair-pullout', chairId, depthM } });
const approach = (id: string, openingId: string, widthM: number, depthM: number): BenchmarkProbe =>
  ({ id, check: { kind: 'opening-approach', openingId, widthM, depthM } });
const better = (leftId: string, rightId: string, rationale: string): BenchmarkComparison =>
  ({ leftId, rightId, expected: 'better', rationale });

const entry: RoomOpening = {
  id: 'entry', type: 'DOOR', wallIndex: 0, offset: 0.75, width: 1, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT',
};
const window: RoomOpening = {
  id: 'window', type: 'WINDOW', wallIndex: 0, offset: 2, width: 1.6, height: 1.05, sillHeight: 0.95, swing: 'NONE',
};

const living = [
  item('sofa', 'sofa', 3, 3.5, P), item('coffee', 'coffee', 3, 2.3),
  item('unit', 'unit', 3, 0.4), item('tv', 'tv', 3, 0.4, 0, 'unit'),
];
const livingWithoutCoffee = living.filter(({ id }) => id !== 'coffee');
const tvFacing = heading('tv-facing', 'sofa', 'tv', 35);
const tvDistance: BenchmarkProbe = {
  id: 'tv-distance', check: { kind: 'viewing-ratio', sourceId: 'sofa', targetId: 'tv', band: { min: 1.65, max: 3.2 } },
};
const coffeeReach = gap('coffee-reach', 'sofa', 'coffee', 0.3, 0.62);
const coffeeFront: BenchmarkProbe = {
  id: 'coffee-in-front',
  check: { kind: 'forward-offset', sourceId: 'sofa', targetId: 'coffee', band: { min: 0.5 } },
};

const dining = [
  item('table', 'table', 2.5, 2.15), item('near-chair', 'chair', 2.5, 1.42),
  item('far-chair', 'chair', 2.5, 2.88, P),
];
const work = [item('desk', 'desk', 2, 1.2), item('task-chair', 'desk-chair', 2, 1.94, P)];
const workWithCabinet = [...work, item('cabinet', 'cabinet', 3.4, 2.75, 0.2)];
const circulation = [item('stool', 'stool', 3.25, 1.8), item('cabinet', 'cabinet', 3.9, 2.8)];
const groups = [
  item('table', 'table', 2.1, 2.6), item('near-chair', 'chair', 2.1, 1.85),
  item('desk', 'desk', 5.1, 2.6), item('task-chair', 'desk-chair', 5.1, 3.36, P),
];
const concave: Vec2[] = [[0, 0], [6, 0], [6, 5], [3.7, 5], [3.7, 2.8], [2.5, 2.8], [2.5, 5], [0, 5]];

// The bands and labels below are independently authored benchmark judgments for the
// particular scenes. Distances are in metres unless expressed as screen widths.
export const BENCHMARK_SCENARIOS: readonly BenchmarkScenario[] = freeze<BenchmarkScenario[]>([
  {
    id: 'living-tv-orientation', room: room(6, 5), baselineId: 'facing', seatingIntent: 'tv', probes: [tvFacing, tvDistance],
    variants: [
      variant('facing', living, { 'tv-facing': 'pass', 'tv-distance': 'pass' }),
      variant('turned-away', move(living, 'sofa', 3, 3.5, 0), { 'tv-facing': 'fail', 'tv-distance': 'pass' }),
    ],
    comparisons: [better('facing', 'turned-away', 'The sofa faces the screen at the same viewing distance.')],
  },
  {
    id: 'living-tv-distance', room: room(6, 6.5), baselineId: 'in-band', seatingIntent: 'tv', probes: [tvDistance, tvFacing],
    variants: [
      variant('in-band', livingWithoutCoffee, { 'tv-distance': 'pass', 'tv-facing': 'pass' }),
      variant('too-far', move(livingWithoutCoffee, 'sofa', 3, 5.8), { 'tv-distance': 'fail', 'tv-facing': 'pass' }),
      variant('too-close', move(livingWithoutCoffee, 'sofa', 3, 1.7), {
        'tv-distance': 'fail', 'tv-facing': 'pass',
      }),
    ],
    comparisons: [
      better('in-band', 'too-far', 'Viewing distance falls in the authored band.'),
      better('in-band', 'too-close', 'The screen is farther from the seat and within the viewing band.'),
    ],
  },
  {
    id: 'living-coffee-reach', room: room(6, 5), baselineId: 'in-reach', seatingIntent: 'tv', probes: [coffeeReach, coffeeFront],
    variants: [
      variant('in-reach', living, { 'coffee-reach': 'pass', 'coffee-in-front': 'pass' }),
      variant('too-far', move(living, 'coffee', 3, 1.65), { 'coffee-reach': 'fail', 'coffee-in-front': 'pass' }),
      variant('too-close', move(living, 'coffee', 3, 2.62), { 'coffee-reach': 'fail', 'coffee-in-front': 'pass' }),
      variant('behind', move(living, 'coffee', 3, 4.7), { 'coffee-reach': 'pass', 'coffee-in-front': 'fail' }),
    ],
    comparisons: [
      better('in-reach', 'too-far', 'The table can be reached from the sofa.'),
      better('in-reach', 'too-close', 'The table leaves room at the front of the sofa.'),
      better('in-reach', 'behind', 'The same gap serves the front of the seat.'),
    ],
  },
  {
    id: 'dining-chair-orientation', room: room(5, 4.5), baselineId: 'facing',
    probes: [heading('dining-facing', 'near-chair', 'table', 45), gap('dining-gap', 'near-chair', 'table', 0, 0.2)],
    variants: [
      variant('facing', dining, { 'dining-facing': 'pass', 'dining-gap': 'pass' }),
      variant('reversed', move(dining, 'near-chair', 2.5, 1.42, P), { 'dining-facing': 'fail', 'dining-gap': 'pass' }),
      variant('too-far', move(dining, 'near-chair', 2.5, 0.92), { 'dining-facing': 'pass', 'dining-gap': 'fail' }),
    ],
    comparisons: [
      better('facing', 'reversed', 'The chair faces the dining table from the same pose center.'),
      better('facing', 'too-far', 'The chair sits within reach of the dining table.'),
    ],
  },
  {
    id: 'dining-pullout-small', room: room(3.5, 3.4), baselineId: 'clear', probes: [pullout('dining-pullout', 'near-chair', 0.68)],
    variants: [
      variant('clear', dining, { 'dining-pullout': 'pass' }),
      variant('wall-behind', dining.map((entry) => ({
        ...entry, position: { ...entry.position, x: entry.position.x - 0.95, z: entry.position.z - 0.64 },
      })), {
        'dining-pullout': 'fail',
      }),
    ],
    comparisons: [better('clear', 'wall-behind', 'The chair can slide back without crossing the wall.')],
  },
  {
    id: 'work-chair', room: room(4, 4), baselineId: 'ready',
    probes: [heading('work-facing', 'task-chair', 'desk', 40), gap('work-gap', 'task-chair', 'desk', 0, 0.22),
      pullout('work-pullout', 'task-chair', 0.73)],
    variants: [
      variant('ready', workWithCabinet, { 'work-facing': 'pass', 'work-gap': 'pass', 'work-pullout': 'pass' }),
      variant('distant', move(workWithCabinet, 'task-chair', 2, 2.38), { 'work-facing': 'pass', 'work-gap': 'fail', 'work-pullout': 'pass' }),
      variant('storage-behind', move(workWithCabinet, 'cabinet', 2, 2.75), {
        'work-facing': 'pass', 'work-gap': 'pass', 'work-pullout': 'fail',
      }),
    ],
    comparisons: [
      better('ready', 'distant', 'The chair is close enough for desk work.'),
      better('ready', 'storage-behind', 'The cabinet stays out of the chair pullout.'),
    ],
  },
  {
    id: 'work-chair-orientation', room: room(4, 4), baselineId: 'toward-desk',
    probes: [heading('work-facing', 'task-chair', 'desk', 40)],
    variants: [
      variant('toward-desk', work, { 'work-facing': 'pass' }),
      variant('toward-side-wall', move(work, 'task-chair', 2, 1.94, P / 2), { 'work-facing': 'fail' }),
    ],
    comparisons: [better('toward-desk', 'toward-side-wall', 'The chair faces the work surface.')],
  },
  {
    id: 'door-approach-and-swing', room: room(5, 4, [entry]), baselineId: 'clear',
    probes: [approach('door-approach', 'entry', 0.64, 1.65), { id: 'door-swing', check: { kind: 'door-swing', openingId: 'entry' } }],
    variants: [
      variant('clear', circulation, { 'door-approach': 'pass', 'door-swing': 'pass' }),
      variant('route-blocked', move(circulation, 'stool', 1.25, 1.34, P / 6), { 'door-approach': 'fail', 'door-swing': 'pass' }),
      variant('hinge-side-obstacle', move(circulation, 'stool', 0.78, 0.55), { 'door-approach': 'pass', 'door-swing': 'fail' }),
    ],
    comparisons: [
      better('clear', 'route-blocked', 'The approach beyond the swing is usable.'),
      better('clear', 'hinge-side-obstacle', 'The hinge side of the swing remains clear.'),
    ],
  },
  {
    id: 'window-approach-and-sill', room: room(5, 4, [window]), baselineId: 'clear',
    probes: [approach('window-approach', 'window', 0.7, 1.45),
      { id: 'window-sill-clearance', check: { kind: 'window-clearance', openingId: 'window', depthM: 0.56 } }],
    variants: [
      variant('clear', circulation, { 'window-approach': 'pass', 'window-sill-clearance': 'pass' }),
      variant('route-blocked', move(circulation, 'stool', 2.8, 1.16), { 'window-approach': 'fail', 'window-sill-clearance': 'pass' }),
      variant('tall-at-sill', move(circulation, 'cabinet', 3.62, 0.29), { 'window-approach': 'pass', 'window-sill-clearance': 'fail' }),
      variant('low-at-sill', [circulation[0]!, item('cabinet', 'low-console', 3.62, 0.29)], {
        'window-approach': 'pass', 'window-sill-clearance': 'pass',
      }),
    ],
    comparisons: [
      better('clear', 'route-blocked', 'The approach to the window remains usable.'),
      better('low-at-sill', 'tall-at-sill', 'At the same position, the low console fits below the sill.'),
    ],
  },
  {
    id: 'separate-dining-and-work', room: room(7, 5), baselineId: 'separate',
    probes: [
      { id: 'activity-group-gap', check: { kind: 'group-gap', firstIds: ['table', 'near-chair'], secondIds: ['desk', 'task-chair'], band: { min: 0.78 } } },
      heading('work-facing', 'task-chair', 'desk', 40),
    ],
    variants: [
      variant('separate', groups, { 'activity-group-gap': 'pass', 'work-facing': 'pass' }),
      variant('groups-crowded', move(move(groups, 'desk', 4.08, 2.6), 'task-chair', 4.08, 3.36), {
        'activity-group-gap': 'fail', 'work-facing': 'pass',
      }),
    ],
    comparisons: [better('separate', 'groups-crowded', 'The two activity groups leave a clear gap at their closest edges.')],
  },
  {
    id: 'conversation-orientation', room: room(5, 4.5), baselineId: 'face-to-face', seatingIntent: 'conversation',
    probes: [heading('conversation-facing', 'guest', 'sofa', 50)],
    variants: [
      variant('face-to-face', [item('sofa', 'sofa', 2.5, 3.4, P), item('guest', 'armchair', 2.5, 1.7)], { 'conversation-facing': 'pass' }),
      variant('guest-facing-wall', [item('sofa', 'sofa', 2.5, 3.4, P), item('guest', 'armchair', 2.5, 1.7, P)], {
        'conversation-facing': 'fail',
      }),
    ],
    comparisons: [better('face-to-face', 'guest-facing-wall', 'The guest can face the other seat.')],
  },
  {
    id: 'irregular-room-notch', room: room(6, 5, [], concave), baselineId: 'within-outline',
    probes: [{ id: 'irregular-containment', check: { kind: 'footprint-contained', itemId: 'console' } }],
    variants: [
      variant('within-outline', [item('console', 'long-console', 3.1, 2.53)], { 'irregular-containment': 'pass' }),
      variant('bridges-notch', [item('console', 'long-console', 3.1, 3.2)], { 'irregular-containment': 'fail' }),
    ],
    comparisons: [better('within-outline', 'bridges-notch', 'The full footprint lies inside the room, including the middle of the console.')],
  },
  {
    id: 'mirrored-preference-tie', room: room(6, 5), baselineId: 'left', seatingIntent: 'tv', probes: [tvFacing, tvDistance, coffeeReach],
    variants: [
      variant('left', move(living, 'coffee', 2.73, 2.3), { 'tv-facing': 'pass', 'tv-distance': 'pass', 'coffee-reach': 'pass' }),
      variant('right', move(living, 'coffee', 3.27, 2.3), { 'tv-facing': 'pass', 'tv-distance': 'pass', 'coffee-reach': 'pass' }),
    ],
    comparisons: [{ leftId: 'left', rightId: 'right', expected: 'tie', rationale: 'Mirrored offsets have equal magnitude with no left/right preference.' }],
  },
  {
    id: 'preference-conflict', room: room(6, 6.5, [{ ...entry, wallIndex: 2, offset: 2.5, swing: 'NONE' }]),
    baselineId: 'viewing-priority', seatingIntent: 'tv',
    probes: [tvDistance, approach('door-approach', 'entry', 0.72, 2.9)],
    variants: [
      variant('viewing-priority', move(living, 'sofa', 3, 3.9), { 'tv-distance': 'pass', 'door-approach': 'fail' }),
      variant('approach-priority', move(living, 'sofa', 4.5, 4.8), { 'tv-distance': 'fail', 'door-approach': 'pass' }),
    ],
    comparisons: [{ leftId: 'viewing-priority', rightId: 'approach-priority', expected: 'tradeoff',
      rationale: 'A centered view and an unobstructed authored approach cannot both be kept in these two alternatives.' }],
  },
  {
    id: 'coverage-controls', room: room(6, 5, [{ ...entry, swing: 'OUTWARD_RIGHT' }]), baselineId: 'measured',
    seatingIntent: 'tv',
    probes: [tvDistance, coffeeReach, { id: 'door-swing', check: { kind: 'door-swing', openingId: 'entry' } },
      { id: 'window-sill-clearance', check: { kind: 'window-clearance', openingId: 'window', depthM: 0.56 } }],
    variants: [
      variant('measured', living, { 'tv-distance': 'pass', 'coffee-reach': 'pass', 'door-swing': 'nonapplicable', 'window-sill-clearance': 'nonapplicable' }),
      variant('unknown-screen-width', living.map((entry) => entry.id === 'tv' ? { ...entry, productId: 'unlisted-screen' } : entry), {
        'tv-distance': 'unmeasurable', 'coffee-reach': 'pass', 'door-swing': 'nonapplicable', 'window-sill-clearance': 'nonapplicable',
      }),
      variant('no-coffee-table', living.filter(({ id }) => id !== 'coffee'), {
        'tv-distance': 'pass', 'coffee-reach': 'nonapplicable', 'door-swing': 'nonapplicable', 'window-sill-clearance': 'nonapplicable',
      }),
    ],
    comparisons: [],
  },
]);

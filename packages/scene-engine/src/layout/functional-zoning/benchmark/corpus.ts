import type { PlacedItem, RoomDocument, RoomOpening, RoomStructure, RoomZone, SceneDocument, Vec2 } from '@keyif/scene-schema';
import type { ProductDims } from '../../../validation';
import type { RouteAnchor, ZoningCheck, ZoningStatus } from './oracle.testkit';

export const ZONING_BENCHMARK_ID = 'renoda-functional-zoning-s4.2-v1';

export interface ZoningBenchmarkProbe {
  readonly id: string;
  readonly check: ZoningCheck;
}
export interface ZoningBenchmarkVariant {
  readonly id: string;
  readonly scene: SceneDocument;
  readonly expected: Readonly<Record<string, ZoningStatus>>;
}
export interface ZoningBenchmarkScenario {
  readonly id: string;
  readonly room: RoomDocument;
  readonly baselineId: string;
  readonly seatingIntent?: 'conversation';
  readonly probes: readonly ZoningBenchmarkProbe[];
  readonly variants: readonly ZoningBenchmarkVariant[];
  readonly comparisons?: readonly { readonly leftId: string; readonly rightId: string; readonly expected: 'tie' }[];
  readonly rationale: string;
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

const product = (productId: string, categorySlug: string, width: number, depth: number, height: number): ProductDims =>
  ({ productId, categorySlug, width, depth, height, anchorType: 'FLOOR' });

export const ZONING_BENCHMARK_PRODUCTS: readonly ProductDims[] = freeze([
  product('sideboard', 'konsol', 2.7, 0.38, 0.95),
  product('table', 'yemek-masasi', 1.55, 0.9, 0.75),
  product('chair', 'sandalye', 0.46, 0.5, 0.85),
  product('desk', 'calisma-masasi', 1.25, 0.64, 0.75),
  product('work-chair', 'calisma-koltugu', 0.58, 0.58, 0.95),
  product('sofa', 'kanepe', 1.9, 0.85, 0.85),
  product('armchair', 'berjer', 0.76, 0.76, 0.8),
]);

const rectangle = (left: number, near: number, right: number, far: number): Vec2[] =>
  [[left, near], [right, near], [right, far], [left, far]];
const door: RoomOpening = {
  id: 'entry', type: 'DOOR', wallIndex: 0, offset: 2.5, width: 1, sillHeight: 0, height: 2.05, swing: 'OUTWARD_LEFT',
};
const window: RoomOpening = {
  id: 'back-window', type: 'WINDOW', wallIndex: 2, offset: 2.4, width: 1.2, sillHeight: 1, height: 1.05, swing: 'NONE',
};
const zone = (id: string, roomType: RoomZone['roomType'], polygon: Vec2[]): RoomZone =>
  ({ id, name: id, roomType, polygon, source: 'USER' });

function room(options: Partial<Pick<RoomDocument, 'floorPolygon' | 'openings' | 'zones' | 'structures'>> = {}): RoomDocument {
  return {
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7,
    floorPolygon: rectangle(0, 0, 6, 5), openings: [door, window],
    capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...options,
  };
}

function item(id: string, productId: string, x: number, z: number, rotationY = 0): PlacedItem {
  return { id, productId, anchor: 'FLOOR', assetVersion: 1, variantId: null,
    position: { x, y: 0, z }, rotationY, origin: 'MANUAL' };
}

function candidate(id: string, items: PlacedItem[], expected: ZoningBenchmarkVariant['expected']): ZoningBenchmarkVariant {
  return { id, expected, scene: {
    schemaVersion: 1, roomId: '00000000-0000-4000-8000-000000000042', items,
    floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
    lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
  } };
}

const entryPoint: RouteAnchor = { kind: 'opening', id: 'entry', point: [3, 0.48] };
const windowPoint: RouteAnchor = { kind: 'opening', id: 'back-window', point: [3, 4.52] };
const approach: RouteAnchor = { kind: 'point', id: 'entry-approach', point: [3, 1.15] };
const route = (id: string, from: RouteAnchor, to: RouteAnchor, widthM: number): ZoningBenchmarkProbe =>
  ({ id, check: { kind: 'route', from, to, widthM } });

const through = route('through-068', entryPoint, windowPoint, 0.68);
const local = route('entry-clear-068', entryPoint, approach, 0.68);
const partition: RoomStructure = { id: 'divider', kind: 'WALL', shape: 'RECT', x: 3, z: 2.5, width: 5.8, depth: 0.18, rotationY: 0 };
const frontZone = zone('front-living', 'LIVING', rectangle(0.5, 0.65, 2.2, 1.9));
const backZone = zone('back-work', 'STUDY', rectangle(3.6, 3.1, 5.7, 4.6));
const frontPoint: RouteAnchor = { kind: 'activity', id: frontZone.id, point: [1.4, 1.2] };
const backPoint: RouteAnchor = { kind: 'activity', id: backZone.id, point: [4.7, 4.05] };
const activityProbes = [route('front-activity-068', entryPoint, frontPoint, 0.68), route('back-activity-068', entryPoint, backPoint, 0.68)];

const concaveFloor: Vec2[] = [[0, 0], [6, 0], [6, 5], [3.8, 5], [3.8, 2.05], [2.2, 2.05], [2.2, 5], [0, 5]];
const concaveOpenings = [{ ...door, wallIndex: 6, offset: 0.6 }, { ...window, wallIndex: 2, offset: 0.5 }];
const concaveFrom: RouteAnchor = { kind: 'opening', id: 'entry', point: [1.1, 4.55] };
const concaveTo: RouteAnchor = { kind: 'opening', id: 'back-window', point: [4.9, 4.55] };

const dining = (x: number) => [
  item('dining-table', 'table', x, 2.5), item('dining-chair-a', 'chair', x, 1.75),
  item('dining-chair-b', 'chair', x, 3.25, Math.PI),
];
const study = [item('desk', 'desk', 4.55, 3.45), item('desk-chair', 'work-chair', 4.55, 4.13, Math.PI)];
const deskZone = zone('study-area', 'STUDY', rectangle(2.7, 2, 5.7, 4.7));
const diningZone = zone('dining-area', 'DINING', rectangle(0.6, 1.15, 3.35, 3.5));
const diningPoint: RouteAnchor = { kind: 'activity', id: diningZone.id, point: [2.85, 1.55] };
const deskPoint: RouteAnchor = { kind: 'activity', id: deskZone.id, point: [3.48, 3.95] };
const activities = [route('dining-activity-068', entryPoint, diningPoint, 0.68), route('study-activity-068', entryPoint, deskPoint, 0.68)];
const overlap = (timing: 'simultaneous' | 'alternating'): ZoningBenchmarkProbe => ({
  id: 'dining-study-overlap', check: { kind: 'activity-overlap', zoneIds: [diningZone.id, deskZone.id], timing, materialOverlapM2: 0.5 },
});

const sofa = item('sofa', 'sofa', 3, 3.45, Math.PI);
const guest = item('guest', 'armchair', 3, 1.65);
const conversation: ZoningBenchmarkProbe = {
  id: 'mutual-facing', check: { kind: 'conversation', seatIds: [sofa.id, guest.id], maxAngleDeg: 48, maxDistanceM: 3.1 },
};

export const ZONING_BENCHMARK_SCENARIOS: readonly ZoningBenchmarkScenario[] = freeze<ZoningBenchmarkScenario[]>([
  {
    id: 'clear-door-blocked-interior', room: room(), baselineId: 'staggered',
    probes: [local, through],
    variants: [
      candidate('staggered', [item('west-sideboard', 'sideboard', 1.4, 1.8), item('east-sideboard', 'sideboard', 4.6, 3.2)], {
        'entry-clear-068': 'pass', 'through-068': 'pass',
      }),
      candidate('aligned-barrier', [item('west-sideboard', 'sideboard', 1.4, 2.5), item('east-sideboard', 'sideboard', 4.6, 2.5)], {
        'entry-clear-068': 'pass', 'through-068': 'fail',
      }),
    ],
    rationale: 'The doorway approach stays open. Aligned sideboards leave a 0.50 m central cut and 0.05 m at each wall.',
  },
  {
    id: 'narrow-bottleneck', room: room(), baselineId: 'half-metre-gap',
    probes: [route('through-044', entryPoint, windowPoint, 0.44), through],
    variants: [
      candidate('half-metre-gap', [item('west-sideboard', 'sideboard', 1.4, 2.5), item('east-sideboard', 'sideboard', 4.6, 2.5)], {
        'through-044': 'pass', 'through-068': 'fail',
      }),
    ],
    rationale: 'The same straight route fits a 0.44 m square and excludes a 0.68 m square at the 0.50 m cut.',
  },
  {
    id: 'concave-indirect-route', room: room({ floorPolygon: concaveFloor, openings: concaveOpenings }),
    baselineId: 'around-notch',
    probes: [route('around-notch-068', concaveFrom, concaveTo, 0.68)],
    variants: [candidate('around-notch', [], { 'around-notch-068': 'pass' })],
    rationale: 'The notch cuts direct sight between the wings. Both wings connect through the band below z=2.05.',
  },
  {
    id: 'disconnected-activity-areas', room: room({ structures: [partition], zones: [frontZone, backZone] }),
    baselineId: 'solid-partition', probes: [local, through, ...activityProbes],
    variants: [candidate('solid-partition', [], {
      'entry-clear-068': 'pass', 'through-068': 'fail', 'front-activity-068': 'pass', 'back-activity-068': 'fail',
    })],
    rationale: 'Floor-level connectivity at the partition is cut into two components for a 0.68 m traveler.',
  },
  {
    id: 'route-under-hanging-partition', room: room({ structures: [{ ...partition, drop: 0.2 }], zones: [frontZone, backZone] }),
    baselineId: 'overhead-partition', probes: [through, ...activityProbes],
    variants: [candidate('overhead-partition', [], {
      'through-068': 'pass', 'front-activity-068': 'pass', 'back-activity-068': 'pass',
    })],
    rationale: 'The same partition footprint is overhead at 2.50 m and leaves both floor routes open.',
  },
  {
    id: 'detour-and-multiple-valid-layouts', room: room(), baselineId: 'centered-dining',
    probes: [through],
    variants: [
      candidate('centered-dining', dining(3), { 'through-068': 'pass' }),
      candidate('left-dining', dining(1.55), { 'through-068': 'pass' }),
      candidate('right-dining', dining(4.45), { 'through-068': 'pass' }),
    ],
    comparisons: [{ leftId: 'left-dining', rightId: 'right-dining', expected: 'tie' }],
    rationale: 'A centered group admits side detours. Both mirrored placements leave an equivalent straight path.',
  },
  {
    id: 'multipurpose-compatible-overlap', room: room({ zones: [diningZone, deskZone] }), baselineId: 'alternating',
    probes: [...activities, overlap('alternating')],
    variants: [candidate('alternating', [...dining(1.65), ...study], {
      'dining-activity-068': 'pass', 'study-activity-068': 'pass', 'dining-study-overlap': 'pass',
    })],
    rationale: 'The 0.975 m² overlap is compatible with alternating use. Both actual activity areas have clear approach anchors.',
  },
  {
    id: 'concurrent-overlap-conflict', room: room({ zones: [diningZone, deskZone] }), baselineId: 'simultaneous',
    probes: [...activities, overlap('simultaneous')],
    variants: [candidate('simultaneous', [...dining(1.65), ...study], {
      'dining-activity-068': 'pass', 'study-activity-068': 'pass', 'dining-study-overlap': 'fail',
    })],
    rationale: 'The same 0.975 m² is reserved for two simultaneous distinct activities, even though both approach anchors are reachable.',
  },
  {
    id: 'focal-free-conversation', room: room({ openings: [] }), baselineId: 'mutual', seatingIntent: 'conversation',
    probes: [conversation],
    variants: [
      candidate('mutual', [sofa, guest], { 'mutual-facing': 'pass' }),
      candidate('guest-faces-wall', [sofa, { ...guest, rotationY: Math.PI }], { 'mutual-facing': 'fail' }),
      candidate('single-seat', [sofa], { 'mutual-facing': 'nonapplicable' }),
    ],
    rationale: 'The two seats can face one another without a screen or other focal object. A single seat lacks a conversation partner.',
  },
  {
    id: 'route-missing-evidence', room: room(), baselineId: 'known-clear',
    probes: [through, route('absent-activity', entryPoint, { kind: 'activity', id: 'absent-zone', point: [4.4, 3.4] }, 0.68)],
    variants: [
      candidate('known-clear', [], { 'through-068': 'pass', 'absent-activity': 'nonapplicable' }),
      candidate('unknown-floor-footprint', [item('unknown-obstacle', 'unlisted', 3, 2.5)], {
        'through-068': 'unmeasurable', 'absent-activity': 'nonapplicable',
      }),
      candidate('unknown-ceiling-object', [{ ...item('unknown-overhead', 'unlisted', 3, 2.5), anchor: 'CEILING',
        position: { x: 3, y: 2.6, z: 2.5 } }], { 'through-068': 'pass', 'absent-activity': 'nonapplicable' }),
    ],
    rationale: 'A missing floor footprint may cut the route. A ceiling anchor is outside this floor-footprint model.',
  },
]);

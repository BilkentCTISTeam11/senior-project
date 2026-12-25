import { RoomDocumentSchema, type CapturedObject, type DesignZone, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from '../homeDollhouse';
import type { CeilingPlanItem, CeilingPlanProduct, CeilingPlanRoom, CeilingPlanRooms } from '../planCeiling';
import { rect, space, stairConn } from '../roomStairTestKit';

/**
 * PRO-V2-11 §8: the ceiling plan's test home (test-only). Two levels joined by a stair. The layout is written straight, in metres from its
 * top-left corner; the whole home is then turned by `HOME_TURN`, and every room lies in it with a quarter turn of its own.
 */
export const HOME_TURN = 0.3;
export const CEILING_LEVELS = [
  { id: 'zemin', name: 'Zemin', sortOrder: 0, elevation: 0 },
  { id: 'kat1', name: 'Birinci kat', sortOrder: 1, elevation: 3 },
];

interface RoomDef {
  id: string;
  name: string;
  level: 'zemin' | 'kat1';
  /** Top-left corner of the room's box in the straight layout, and its quarter turns. */
  at: Vec2;
  quarter: 0 | 1 | 2 | 3;
  polygon: Vec2[];
  height: number;
  document?: Record<string, unknown>;
  zones?: DesignZone[];
  items?: CeilingPlanItem[];
  /** Ids of items that are not on the ceiling. */
  otherItems?: string[];
  edits?: { capturedId: string; hidden?: true; replacedByItemId?: string }[];
  skipped?: { unknownProduct: number; child: number };
  /** The room has no design in the set. */
  bare?: true;
}

export const L_SHAPE: Vec2[] = [[0, 0], [5, 0], [5, 2], [2.2, 2], [2.2, 4.5], [0, 4.5]];
const box = (x: number, z: number, width: number, depth: number) => ({ x, z, width, depth });
const zone = (z: Record<string, unknown>) => z as unknown as DesignZone;
const light = (id: string, category: string, x: number, z: number, o: Partial<CapturedObject> = {}): CapturedObject =>
  ({ id, category, anchor: 'CEILING', width: 0.5, depth: 0.5, height: 0.2, position: { x, y: 2.4, z }, rotationY: 0, visible: true, ...o }) as CapturedObject;
let itemNo = 0;
export const ceilingItem = (productId: string, x: number, z: number, w: number, d: number, o: Partial<CeilingPlanItem> = {}): CeilingPlanItem =>
  ({ id: `item-${++itemNo}`, productId, variantId: null, assetVersion: 1, position: { x, y: 2.4, z }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL', w, d, h: 0.1, ...o }) as CeilingPlanItem;

export const CEILING_PRODUCTS: CeilingPlanProduct[] = [
  { productId: 'p-chandelier', fixtureType: 'CHANDELIER', categorySlug: 'avize-sarkit' },
  { productId: 'p-pendant', fixtureType: 'PENDANT', categorySlug: 'avize-sarkit' },
  { productId: 'p-flush', fixtureType: 'PENDANT', categorySlug: 'plafonyer' },
  { productId: 'p-spot', fixtureType: 'SPOT', categorySlug: 'spot' },
  { productId: 'p-track', fixtureType: 'SPOT', categorySlug: 'ray-spot' },
  { productId: 'p-fan', fixtureType: 'PENDANT', categorySlug: 'tavan-vantilatoru' },
  { productId: 'p-panel', fixtureType: 'PANEL', categorySlug: 'ofis-aydinlatma' },
  { productId: 'p-linear', fixtureType: 'LINEAR', categorySlug: 'ofis-aydinlatma' },
  { productId: 'p-odd', fixtureType: 'SCONCE', categorySlug: 'duvar-aplik' },
  { productId: 'p-vent', fixtureType: 'NONE', categorySlug: 'menfez' },
  { productId: 'external:lamp', fixtureType: 'NONE', categorySlug: null },
];

const ROOMS: RoomDef[] = [
  {
    id: 'salon', name: 'Salon', level: 'zemin', at: [0, 0], quarter: 0, polygon: rect(6, 4), height: 2.8,
    document: {
      ceilingFrame: { width: 0.45, elevation: 0.2, profile: [{ run: 0, drop: 0.2 }, { run: 0.3, drop: 0.2 }, { run: 0.15, drop: 0.2, thickness: 0.05 }] },
      openings: [
        { id: 'salon-door', wallIndex: 1, type: 'DOOR', kind: 'DOOR', offset: 2.8, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
        { id: 'salon-window', wallIndex: 0, type: 'WINDOW', kind: 'WINDOW', offset: 2, width: 1.8, height: 1.3, sillHeight: 0.9, swing: 'NONE' },
      ],
      capturedObjects: [light('old-salon', 'lighting.chandelier', 3, 2)],
    },
    zones: [
      zone({ id: 'cove', kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME' } }),
      zone({ id: 'partition', kind: 'NEW_WALL', x: 4.2, z: 0.9, width: 1.2, depth: 0.1, rotationY: Math.PI / 2 }),
      zone({ id: 'beam', kind: 'NEW_WALL', x: 1.8, z: 2, width: 1.6, depth: 0.12, rotationY: Math.PI / 2, drop: 0.35 }),
      zone({ id: 'slot', kind: 'LIGHT_LINE', type: 'SLOT', host: { kind: 'CEILING', a: [1.2, 2], b: [2.4, 2] } }),
    ],
    items: [ceilingItem('p-chandelier', 3, 2, 0.8, 0.8)],
    otherItems: ['floor-lamp'],
    edits: [{ capturedId: 'old-salon', replacedByItemId: 'floor-lamp' }],
  },
  {
    id: 'mutfak', name: 'Mutfak', level: 'zemin', at: [6.1, 0], quarter: 1, polygon: rect(3.5, 3), height: 2.7,
    document: {
      ceilingAreas: [
        { id: 'chamfered', ...box(0.3, 0.3, 1.2, 1), elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.15 } },
        { id: 'high', ...box(1.9, 0.3, 1.2, 1.6), elevation: 0.1 },
        { id: 'low', ...box(2.2, 1.2, 1, 1.5), elevation: 0.25 },
      ],
      structures: [{ id: 'scanned-beam', kind: 'WALL', shape: 'RECT', x: 1, z: 2.1, width: 1.4, depth: 0.12, rotationY: 0, drop: 0.3 }],
      openings: [{ id: 'mutfak-door', wallIndex: 0, type: 'DOOR', kind: 'DOOR', offset: 0.3, width: 0.8, height: 2.05, sillHeight: 0, swing: 'NONE' }],
    },
    items: [ceilingItem('p-linear', 1, 2.6, 1.2, 0.08), ceilingItem('p-vent', 3.3, 0.2, 0.15, 0.15)],
  },
  {
    id: 'hol', name: 'Hol', level: 'zemin', at: [0, 4.1], quarter: 2, polygon: rect(4, 2.4), height: 2.6,
    document: {
      openings: [{ id: 'hol-door', wallIndex: 1, type: 'DOOR', kind: 'DOOR', offset: 0.2, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' }],
      capturedObjects: [light('old-hol', 'lighting.ceiling', 2, 1.8, { width: 0.35, depth: 0.35 })],
    },
  },
  {
    id: 'koridor', name: 'Koridor', level: 'zemin', at: [4.1, 4.1], quarter: 0, polygon: rect(4, 2), height: 2.6,
    document: {
      ceilingAreas: [{ id: 'ramp', ...box(1, 0, 3, 2), elevation: 0.3, polygon: [[1, 0], [4, 0], [4, 2], [1, 2]], split: { a: [1, 0], b: [1, 2], side: -1 }, transition: { kind: 'FULL' } }],
      capturedObjects: [light('unseen', 'lighting.spotlight', 0.5, 1, { visible: false })],
    },
    items: [ceilingItem('p-track', 2.6, 1, 1, 0.06)],
  },
  { id: 'banyo', name: 'Banyo', level: 'zemin', at: [5.1, 6.2], quarter: 2, polygon: rect(2, 1.5), height: 2.4,
    document: { ceilingAreas: [{ id: 'whole', ...box(0, 0, 2, 1.5), elevation: 0.1 }] },
    items: [ceilingItem('p-spot', 0.3, 0.25, 0.09, 0.09), ceilingItem('p-spot', 1.7, 0.25, 0.09, 0.09)],
    skipped: { unknownProduct: 0, child: 1 },
  },
  { id: 'giris', name: 'Giriş', level: 'zemin', at: [7.2, 6.2], quarter: 0, polygon: rect(2, 1.5), height: 2.6, document: { ceilingFrame: { width: 0.8, elevation: 0.2 } }, bare: true },
  {
    id: 'calisma', name: 'Çalışma', level: 'zemin', at: [0, 6.6], quarter: 0, polygon: L_SHAPE, height: 2.7,
    document: { ceilingAreas: [{ id: 'corner', ...box(3.1, 0.4, 1.2, 0.9), elevation: 0.12 }] },
    zones: [
      zone({ id: 'l-slot', kind: 'LIGHT_LINE', type: 'SLOT', host: { kind: 'CEILING', a: [1.5, 2.6], b: [1.5, 4] } }),
      zone({ id: 'l-skylight', kind: 'CEILING_OPENING', x: 1.2, z: 1.1, width: 0.9, depth: 0.6, rotationY: 0, wellDepth: 0.2, host: 'ROOF' }),
    ],
    items: [ceilingItem('p-spot', 0.6, 3.6, 0.2, 0.2)],
  },
  {
    id: 'cati', name: 'Çatı odası', level: 'kat1', at: [0, -0.7], quarter: 0, polygon: rect(5, 4), height: 2.9,
    document: { ceilingFrame: { width: 0.7, elevation: 0.3, profile: [{ run: 0, drop: 0.3 }, { run: 0.4, drop: 0.3 }, { run: 0, drop: 0.15 }, { run: 0.3, drop: 0.15 }] } },
    zones: [
      zone({ id: 'skylight', kind: 'CEILING_OPENING', x: 1.7, z: 2, width: 1.2, depth: 0.8, rotationY: 0, wellDepth: 0.2, host: 'ROOF' }),
      zone({ id: 'roof-slot', kind: 'LIGHT_LINE', type: 'SLOT', host: { kind: 'CEILING', a: [3.9, 1.2], b: [3.9, 2.8] } }),
    ],
    items: [ceilingItem('p-spot', 3.3, 1.2, 0.1, 0.1), ceilingItem('p-spot', 3.3, 2.8, 0.1, 0.1), ceilingItem('external:lamp', 2.5, 1.1, 0.4, 0.3)],
  },
  {
    id: 'ebeveyn', name: 'Ebeveyn', level: 'kat1', at: [5.1, -0.7], quarter: 3, polygon: rect(4, 3.6), height: 2.8,
    document: { ceilingFrame: { width: 0.5, elevation: 0.25, transition: { kind: 'FULL' } } },
    items: [ceilingItem('p-fan', 2, 1.8, 1.2, 1.2)],
  },
  {
    id: 'yemek', name: 'Yemek', level: 'kat1', at: [0, 3.4], quarter: 0, polygon: rect(4, 3.4), height: 2.75,
    document: { ceilingAreas: [{ id: 'ring', ...box(0.7, 0.6, 2.6, 2.2), elevation: 0.18, polygon: [[0.7, 0.6], [3.3, 0.6], [3.3, 2.8], [0.7, 2.8]], holes: [[[1.3, 1.1], [2.7, 1.1], [2.7, 2.3], [1.3, 2.3]]] }] },
    zones: [zone({ id: 'gap', kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: { kind: 'WALL', wallId: 'yemek-w0', from: 0.5, to: 3.5, edge: 'CEILING' } })],
    items: [ceilingItem('p-pendant', 2, 1.4, 0.5, 0.5)],
  },
  {
    id: 'yatak', name: 'Yatak odası', level: 'kat1', at: [5.1, 3.4], quarter: 2, polygon: rect(4, 3.5), height: 2.7,
    document: {
      ceilingAreas: [{ id: 'step', ...box(0, 2.3, 4, 1.2), elevation: 0.15, polygon: [[0, 2.3], [4, 2.3], [4, 3.5], [0, 3.5]], split: { a: [0, 2.3], b: [4, 2.3], side: 1 } }],
      raisedAreas: [{ id: 'podium', ...box(0, 0, 1.4, 3.5), elevation: 0.15, polygon: [[0, 0], [1.4, 0], [1.4, 3.5], [0, 3.5]], split: { a: [1.4, 0], b: [1.4, 3.5], side: 1 } }],
      capturedObjects: [light('hidden-by-design', 'lighting.spotlight', 3, 1)],
    },
    items: [ceilingItem('p-flush', 2.7, 0.5, 0.4, 0.4)],
    edits: [{ capturedId: 'hidden-by-design', hidden: true }],
    skipped: { unknownProduct: 2, child: 0 },
  },
];

export type CeilingRoomId = 'salon' | 'mutfak' | 'hol' | 'koridor' | 'banyo' | 'giris' | 'calisma' | 'cati' | 'ebeveyn' | 'yemek' | 'yatak';

const documentOf = (r: RoomDef): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', floorPolygon: r.polygon, ceilingHeight: r.height,
    walls: r.polygon.map((_, i) => ({ id: `${r.id}-w${i}` })), ...r.document,
  });

/** The home-frame placement of a room whose box has its top-left corner at `at` in the straight layout. */
function placementOf(r: RoomDef): { x: number; z: number; rotationY: number } {
  const w = Math.max(...r.polygon.map((p) => p[0])), d = Math.max(...r.polygon.map((p) => p[1]));
  const [ox, oz] = ([[0, 0], [0, w], [w, d], [d, 0]] as const)[r.quarter];
  return { ...turned([r.at[0] + ox, r.at[1] + oz]), rotationY: HOME_TURN + (r.quarter * Math.PI) / 2 };
}
/** A point of the straight layout in the home frame. */
export const turned = ([x, z]: Vec2): { x: number; z: number } =>
  ({ x: x * Math.cos(HOME_TURN) + z * Math.sin(HOME_TURN), z: -x * Math.sin(HOME_TURN) + z * Math.cos(HOME_TURN) });

/** The stair of Hol: 15 risers of 0.20 m along the room's long wall, up to Yemek. `direction` is in the home frame. */
const STAIR = (() => {
  const p = turned([0.2, 6]);
  return { version: 1, type: 'STRAIGHT', origin: [p.x, p.z], direction: HOME_TURN, width: 0.9, riserCount: 15, treadDepth: 0.25 };
})();

export interface CeilingHome { input: DollhouseInput; rooms: CeilingPlanRooms }

/** The test home; `only` keeps some rooms, `edit` changes a room's definition (its document, zones or level) before it is built. */
export function ceilingHome(o: { only?: readonly CeilingRoomId[]; edit?: (r: RoomDef) => RoomDef } = {}): CeilingHome {
  const defs = ROOMS.filter((r) => !o.only || o.only.includes(r.id as CeilingRoomId)).map((r) => (o.edit ? o.edit(r) : r));
  const spaces = defs.map((r): DollhouseSpace => {
    const d = documentOf(r);
    return space(r.id, r.level, { ...placementOf(r), room: {
      id: `room-${r.id}`, name: r.name, floorPolygon: d.floorPolygon, ceilingHeight: d.ceilingHeight, openings: d.openings, structures: d.structures ?? [],
      structureOpenings: d.structureOpenings ?? [], raisedAreas: d.raisedAreas, ceilingAreas: d.ceilingAreas, ...(d.ceilingFrame ? { ceilingFrame: d.ceilingFrame } : {}),
    } });
  });
  const ids = new Set(defs.map((r) => r.id));
  const connections = [
    ...(ids.has('hol') && ids.has('yemek') ? [stairConn(STAIR, { id: 'stair', spaceAId: 'hol', spaceBId: 'yemek' })] : []),
    ...(ids.has('salon') ? [{ id: 'entrance', spaceAId: 'salon', spaceBId: null, openingAId: 'salon-door', openingBId: null, stale: false }] : []),
  ];
  const rooms = defs.map((r): CeilingPlanRoom => ({
    spaceId: r.id, roomId: `room-${r.id}`, designId: r.bare ? null : `design-${r.id}`, invalid: null, document: documentOf(r),
    scene: r.bare ? null : {
      ...(r.zones ? { designZones: r.zones } : {}), ...(r.edits ? { capturedEdits: r.edits as NonNullable<CeilingPlanRoom['scene']>['capturedEdits'] } : {}),
      items: r.items ?? [], itemIds: [...(r.items ?? []).map((i) => i.id), ...(r.otherItems ?? [])],
    },
    skipped: r.skipped ?? { unknownProduct: 0, child: 0 },
  }));
  return { input: { levels: CEILING_LEVELS, spaces, connections } as DollhouseInput, rooms: { format: 'home-plan-rooms@1', rooms, products: CEILING_PRODUCTS } };
}

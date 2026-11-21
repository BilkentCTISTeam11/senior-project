/**
 * P3 acceptance gate 1 (docs/tasks/mobile/P3-gates.md): the home corpus. Test-only; not exported from the package index.
 *
 * Geometry only, no owner data beyond `evimStairHome.json` (already in the repo). Each synthetic home is described in an axis-aligned
 * "design frame" (home-frame polygons in metres) and turned into spaces the way a scan arrives: every room gets its own local frame
 * (origin at the polygon's minimum corner, an own `rotationY`), so the corpus catches frame bugs that a pose-zero kit would hide.
 *
 * Fixtures that would not be valid (a stair that does not fit, a zone that does not validate, a stair room that is not eligible)
 * throw here, so a broken fixture fails the build loudly instead of showing up as an engine finding.
 */
import pc from 'polygon-clipping';
import { rotateY, spaceToHome, type RoomOpening, type RoomStructure, type RoomZone, type StairParams, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from '../homeDollhouse';
import type { HomePlanConnection, HomePlanInput, HomePlanSpace } from '../homePlan';
import { homeStairs } from '../homeStairs';
import { classifyNesting, mergeRoomIntoZone, type MergeSide } from '../roomMerge';
import { LEVELS, stairConn } from '../roomStairTestKit';
import { validateZones } from '../zones';
import evim from './evimStairHome.json';

export interface CorpusHome {
  id: string;
  title: string;
  input: DollhouseInput;
  /** What the home is meant to contain; the gate asserts these so a builder regression cannot silently shrink a home. */
  expect: {
    rooms: number;
    placed: number;
    stairs: number;
    /** At least this many gallery voids (`spaceVoids`). */
    galleryVoids: number;
    /** At least this many nested pairs (`nestedPairs`). */
    nestedPairs: number;
    /** Spaces with zones. */
    zonedRooms: number;
    /** A pending block of the scan session (unplaced spaces with a session pose). */
    pendingBlocks: number;
  };
}

export type SpaceWithSession = DollhouseSpace & { sessionPose?: { key: string; x: number; z: number; rotationY: number } | null };

const LEVEL_NAMES = ['Zemin', 'Birinci kat', 'İkinci kat', 'Üçüncü kat'];
export const LEVELS4 = [...LEVELS, { id: 'L3', sortOrder: 3, elevation: 8.4 }].map((l, i) => ({ ...l, name: LEVEL_NAMES[i]! }));

let counter = 0;

// ───────────────────────────── builders ─────────────────────────────

export const box = (x0: number, z0: number, w: number, d: number): Vec2[] => [[x0, z0], [x0 + w, z0], [x0 + w, z0 + d], [x0, z0 + d]];

export const door = (id: string, wallIndex: number, offset: number, over: Partial<RoomOpening> = {}): RoomOpening =>
  ({ id, wallIndex, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset, swing: 'INWARD_RIGHT', ...over }) as RoomOpening;
export const windowAt = (id: string, wallIndex: number, offset: number, width = 1.2): RoomOpening =>
  ({ id, wallIndex, type: 'WINDOW', kind: 'WINDOW', width, height: 1.3, sillHeight: 0.9, offset, swing: 'NONE' }) as RoomOpening;
export const column = (id: string, x: number, z: number, size = 0.4): RoomStructure =>
  ({ id, kind: 'COLUMN', shape: 'RECT', x, z, width: size, depth: size, rotationY: 0 }) as RoomStructure;
export const zone = (id: string, name: string, polygon: Vec2[], roomType: RoomZone['roomType'] = null): RoomZone =>
  ({ id, name, roomType, polygon, source: 'USER' }) as RoomZone;

interface RoomSpec {
  id: string;
  level: string;
  /** Home-frame polygon (design frame), counter-clockwise like `box`. */
  poly: Vec2[];
  kind?: string;
  roomType?: string | null;
  name?: string;
  /** The room's own frame turn, radians (a scan frame is never axis-aligned). Default: a small deterministic turn. */
  rot?: number;
  height?: number;
  elevation?: number;
  openings?: RoomOpening[];
  structures?: RoomStructure[];
  zones?: RoomZone[];
  invalid?: boolean;
  placed?: boolean;
  hasCapturedStairs?: boolean;
  session?: { key: string; x: number; z: number; rotationY: number };
}

/** A space with its own frame: the polygon is stored in the local frame (origin = the minimum corner, then turned by `-rot`). */
export function makeSpace(spec: RoomSpec): SpaceWithSession {
  counter++;
  const rot = spec.rot ?? ((counter % 7) - 3) * 0.05; // -0.15 .. +0.15 rad, deterministic
  const xs = spec.poly.map((p) => p[0]);
  const zs = spec.poly.map((p) => p[1]);
  const origin: Vec2 = spec.poly.length > 0 ? [Math.min(...xs), Math.min(...zs)] : [0, 0];
  const toLocal = (p: readonly [number, number]): Vec2 => rotateY([p[0] - origin[0], p[1] - origin[1]], -rot) as Vec2;
  const local = spec.poly.map(toLocal);
  // Structures and zones are given in the design frame like the polygon and stored in the room frame (a square column keeps its yaw 0).
  const structures = (spec.structures ?? []).map((st) => {
    const [x, z] = toLocal([st.x, st.z]);
    return { ...st, x, z };
  });
  const zones = spec.zones?.map((zn) => ({ ...zn, polygon: zn.polygon.map(toLocal) }));
  return {
    id: spec.id,
    levelId: spec.level,
    kind: spec.kind ?? 'ROOM',
    roomType: spec.roomType === undefined ? null : spec.roomType,
    x: origin[0],
    z: origin[1],
    rotationY: rot,
    elevation: spec.elevation ?? 0,
    placed: spec.placed ?? true,
    ...(spec.session ? { sessionPose: spec.session } : {}),
    room: {
      id: `room-${spec.id}`,
      name: spec.name ?? spec.id,
      floorPolygon: local,
      ceilingHeight: spec.height ?? 2.6,
      openings: spec.openings ?? [],
      structureOpenings: [],
      structures,
      raisedAreas: [],
      ...(zones ? { zones } : {}),
      ...(spec.hasCapturedStairs ? { hasCapturedStairs: true } : {}),
      invalid: spec.invalid ?? false,
    },
  };
}

const link = (id: string, a: string, oa: string | null, b: string | null, ob: string | null): HomePlanConnection =>
  ({ id, kind: 'DOOR', spaceAId: a, spaceBId: b, openingAId: oa, openingBId: ob, stale: false }) as HomePlanConnection;

/** Home-frame points of a stair footprint must lie inside the lower room (the API refuses a stair outside it). */
function assertStairFits(input: DollhouseInput, label: string): void {
  const stairs = homeStairs(input);
  for (const s of stairs) {
    if (!s.layout || !s.params) throw new Error(`${label}: stair ${s.connectionId} has no layout (warnings ${JSON.stringify(s.warnings)})`);
    const errors = s.warnings.filter((w) => w.severity === 'error');
    if (errors.length > 0) throw new Error(`${label}: stair ${s.connectionId} has errors ${JSON.stringify(errors)}`);
    const lower = input.spaces.find((x) => x.id === s.lowerSpaceId)!;
    const level = input.levels.find((l) => l.id === lower.levelId)!;
    const ring = lower.room.floorPolygon.map((p) => {
      const h = spaceToHome(lower, level.elevation, p);
      return [h.x, h.z] as [number, number];
    });
    const outside = pc.difference([[s.layout.footprint.map((p) => [p[0], p[1]] as [number, number])]], [[ring]]);
    const a = outside.reduce((sum, poly) => sum + poly.reduce((t, r, i) => t + (i === 0 ? 1 : -1) * Math.abs(r.reduce((q, p, k) => q + p[0] * r[(k + 1) % r.length]![1] - r[(k + 1) % r.length]![0] * p[1], 0) / 2), 0), 0);
    if (a > 0.01) throw new Error(`${label}: stair ${s.connectionId} sticks ${a.toFixed(3)} m² out of its lower room`);
  }
}

function assertZonesValid(input: DollhouseInput, label: string): void {
  for (const s of input.spaces) {
    if (!s.room.zones?.length) continue;
    const r = validateZones(s.room.floorPolygon as Vec2[], s.room.zones);
    if (!r.ok) throw new Error(`${label}: zones of ${s.id} do not validate: ${r.reason}`);
  }
}

// ───────────────────────────── stair presets (parameters reused from passing tests) ─────────────────────────────

/** `STRAIGHT` of roomStairTestKit: 14 risers of 0.2 m (rise 2.8 m), 0.25 m treads, 1 m wide. Origin and direction are home frame. */
export const straightAt = (origin: Vec2, direction = 0): StairParams =>
  ({ version: 1, type: 'STRAIGHT', origin, direction, width: 1, riserCount: 14, treadDepth: 0.25 }) as StairParams;

/** `U_STAIR` of roomStairTestKit (the seed's U preset, v2), 16 risers on 2.8 m, an open well, turned balusters and a stairwell guard. */
export const uStairAt = (origin: Vec2, direction = 0): StairParams =>
  ({
    version: 2, type: 'U', origin, direction, width: 0.9, riserCount: 16, treadDepth: 0.27,
    turn: 'LEFT', flightSplit: 8, landingDepth: 0.9, flightGap: 0.1,
    landing: { kind: 'LANDING' }, well: { mode: 'OPEN' },
    railings: { inner: { kind: 'BALUSTER', height: 0.9, style: 'TURNED' }, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'TURNED' }, edgeHeight: 1.1 },
  }) as StairParams;

// ───────────────────────────── (c) 3+1 flat ─────────────────────────────

function flat31(): DollhouseInput {
  const W = 10.44;
  const rooms: SpaceWithSession[] = [
    makeSpace({ id: 'living', name: 'Salon', level: 'L0', roomType: 'LIVING', poly: box(0, 0, 5.2, 4.4), structures: [column('col', 2.4, 1.8)], openings: [door('d-liv', 2, 1.5), windowAt('w-liv', 0, 1.6, 1.8)] }),
    makeSpace({ id: 'kitchen', name: 'Mutfak', level: 'L0', roomType: 'KITCHEN', poly: box(5.32, 0, 3.0, 4.4), openings: [door('d-kit', 2, 1.0), windowAt('w-kit', 0, 1.0)] }),
    makeSpace({ id: 'bath', name: 'Banyo', level: 'L0', roomType: 'BATHROOM', poly: box(8.44, 0, 2.0, 2.2), openings: [door('d-bath', 3, 0.4), windowAt('w-bath', 0, 0.5, 0.6)] }),
    makeSpace({ id: 'wc', name: 'WC', level: 'L0', roomType: 'WC', poly: box(8.44, 2.32, 2.0, 1.9), openings: [door('d-wc', 3, 0.5)] }),
    makeSpace({ id: 'corridor', name: 'Koridor', level: 'L0', kind: 'CORRIDOR', roomType: 'HALLWAY', poly: box(0, 4.52, W, 1.4), openings: [door('d-c-liv', 0, 1.0), door('d-c-kit', 0, 6.0), door('d-c-b1', 2, 6.0), door('d-c-b2', 2, 3.2), door('d-c-b3', 2, 0.6), door('d-entry', 3, 0.2)] }),
    makeSpace({ id: 'bed1', name: 'Yatak odası 1', level: 'L0', roomType: 'BEDROOM', poly: box(0, 6.04, 4.0, 3.6), openings: [door('d-b1', 0, 1.0), windowAt('w-b1', 2, 1.0, 1.6)] }),
    makeSpace({ id: 'bed2', name: 'Yatak odası 2', level: 'L0', roomType: 'BEDROOM', poly: box(4.12, 6.04, 3.3, 3.6), openings: [door('d-b2', 0, 1.0), windowAt('w-b2', 2, 0.8, 1.4)] }),
    makeSpace({ id: 'bed3', name: 'Yatak odası 3', level: 'L0', roomType: 'BEDROOM', poly: box(7.54, 6.04, 2.9, 3.6), openings: [door('d-b3', 0, 0.5), windowAt('w-b3', 2, 0.6, 1.2)] }),
  ];
  return {
    levels: LEVELS4.slice(0, 1),
    spaces: rooms,
    connections: [
      link('c1', 'corridor', 'd-c-liv', 'living', 'd-liv'),
      link('c2', 'corridor', 'd-c-kit', 'kitchen', 'd-kit'),
      link('c3', 'corridor', 'd-c-b1', 'bed1', 'd-b1'),
      link('c4', 'corridor', 'd-c-b2', 'bed2', 'd-b2'),
      link('c5', 'corridor', 'd-c-b3', 'bed3', 'd-b3'),
      link('c-entry', 'corridor', 'd-entry', null, null),
    ],
  } as DollhouseInput;
}

// ───────────────────────────── (d) L-shaped open plan with a kitchen zone ─────────────────────────────

function openPlanL(): DollhouseInput {
  const L: Vec2[] = [[0, 0], [7, 0], [7, 3], [3.5, 3], [3.5, 6], [0, 6]];
  const rooms: SpaceWithSession[] = [
    makeSpace({
      id: 'open', name: 'Salon ve mutfak', level: 'L0', roomType: 'LIVING', poly: L, height: 2.7,
      openings: [windowAt('w1', 0, 1.0, 2.0), door('d-in', 4, 0.8), door('d-hall', 3, 0.5)],
      // A kitchen zone in the right arm (3.5 x 3 m = 10.5 m2) and a dining zone in the lower arm (3.5 x 3 m).
      zones: [zone('z-kitchen', 'Mutfak', box(3.5, 0, 3.5, 3), 'KITCHEN'), zone('z-dining', 'Yemek', box(0, 3.5, 3.5, 2.5), 'DINING')],
    }),
    makeSpace({ id: 'bedroom', name: 'Yatak odası', level: 'L0', roomType: 'BEDROOM', poly: box(7.12, 0, 3.6, 3.4), openings: [door('d-bed', 3, 0.8), windowAt('w-bed', 0, 1.2)] }),
    makeSpace({ id: 'bathroom', name: 'Banyo', level: 'L0', roomType: 'BATHROOM', poly: box(7.12, 3.52, 2.2, 2.4), openings: [door('d-bath', 3, 0.4)] }),
    makeSpace({ id: 'hall', name: 'Giriş', level: 'L0', kind: 'CORRIDOR', roomType: 'HALLWAY', poly: box(3.62, 3.12, 3.38, 1.4), openings: [door('d-h-open', 3, 0.3)] }),
  ];
  return { levels: LEVELS4.slice(0, 1), spaces: rooms, connections: [link('c-in', 'open', 'd-in', null, null), link('c-hall', 'open', 'd-hall', 'hall', 'd-h-open')] } as DollhouseInput;
}

// ───────────────────────────── (e) duplex: double-height living room and a straight stair ─────────────────────────────

function duplex(): DollhouseInput {
  // The gallery pattern of homeDollhouseVoids.test.ts, widened so the straight stair fits its hall:
  // tall living room R (6 x 4, 5.6 m ceiling) on L0; the upper room U (5 x 4) covers 40 % of it; B and the landing hall sit beside U.
  const rooms: SpaceWithSession[] = [
    makeSpace({ id: 'R', name: 'Salon', level: 'L0', roomType: 'LIVING', poly: box(0, 0, 6, 4), height: 5.6, openings: [door('d-r', 3, 1.0), windowAt('w-r', 0, 2.0, 2.4)] }),
    makeSpace({ id: 'A', name: 'Merdiven holü', level: 'L0', kind: 'STAIR_HALL', poly: box(-6.12, 0, 6, 2.2), openings: [door('d-a', 1, 0.6)] }),
    makeSpace({ id: 'K', name: 'Mutfak', level: 'L0', roomType: 'KITCHEN', poly: box(0, 4.12, 6, 3.2), openings: [door('d-k', 0, 1.0), windowAt('w-k', 2, 1.0)] }),
    makeSpace({ id: 'U', name: 'Yatak odası', level: 'L1', roomType: 'BEDROOM', poly: box(-2.6, 0, 5, 4), openings: [door('d-u', 3, 1.0), windowAt('w-u', 0, 1.0)] }),
    makeSpace({ id: 'B', name: 'Çalışma', level: 'L1', roomType: 'STUDY', poly: box(-6.72, 0, 4, 4), openings: [door('d-b', 1, 1.0), windowAt('w-b', 0, 1.0)] }),
    makeSpace({ id: 'H', name: 'Sahanlık', level: 'L1', kind: 'CORRIDOR', roomType: 'HALLWAY', poly: box(-6.12, 4.12, 6, 2.2), openings: [door('d-h', 0, 1.0)] }),
  ];
  const input = {
    levels: LEVELS4.slice(0, 2),
    spaces: rooms,
    connections: [
      link('c-r-a', 'R', 'd-r', 'A', 'd-a'),
      // Hall A is at x -6.12..-0.12, z 0..2.2: the run is 3.25 m long (origin to the last tread), 1 m wide and centred on the origin's z.
      stairConn(straightAt([-6.0, 1.1], 0), { id: 'stair-a-h', spaceAId: 'A', spaceBId: 'H' }),
    ],
  } as DollhouseInput;
  return input;
}

// ───────────────────────────── (f) villa: three levels, a balcony, a U stair ─────────────────────────────

function villa(): DollhouseInput {
  // Three stair halls stacked on top of each other, 7.0 x 3.4 m: the first U stair (L0 to L1) stands at x 0.4..3.2, the second (L1 to L2)
  // at x 3.9..6.7, so the second never starts on the opening the first one makes in the floor above it.
  const rooms: SpaceWithSession[] = [
    // L0: stair hall with the first U stair, living, kitchen, WC
    makeSpace({ id: 'hall0', name: 'Giriş holü', level: 'L0', kind: 'STAIR_HALL', poly: box(0, 0, 7.0, 3.4), openings: [door('d-h0-liv', 1, 0.6), door('d-entry', 3, 1.0)] }),
    makeSpace({ id: 'living', name: 'Salon', level: 'L0', roomType: 'LIVING', poly: box(7.12, 0, 5.2, 5.0), openings: [door('d-liv', 3, 0.6), windowAt('w-liv', 0, 1.0, 2.4), windowAt('w-liv2', 2, 1.0, 2.4)] }),
    makeSpace({ id: 'kitchen', name: 'Mutfak', level: 'L0', roomType: 'KITCHEN', poly: box(0, 3.52, 4.2, 3.6), openings: [door('d-kit', 0, 0.6), windowAt('w-kit', 2, 0.8)] }),
    makeSpace({ id: 'wc0', name: 'WC', level: 'L0', roomType: 'WC', poly: box(7.12, 5.12, 2.0, 2.0), openings: [door('d-wc0', 0, 0.5)] }),
    // L1: landing hall (top of the first stair, bottom of the second), three bedrooms, bathroom, balcony (OUTDOOR)
    makeSpace({ id: 'hall1', name: 'Sahanlık', level: 'L1', kind: 'STAIR_HALL', poly: box(0, 0, 7.0, 3.4), openings: [door('d-h1-m', 1, 0.6)] }),
    makeSpace({ id: 'master', name: 'Ebeveyn yatak odası', level: 'L1', roomType: 'BEDROOM', poly: box(7.12, 0, 4.6, 4.2), openings: [door('d-m', 3, 0.6), windowAt('w-m', 0, 1.0, 1.8), door('d-m-balc', 1, 1.2, { kind: 'SLIDING_DOOR', width: 1.8 })] }),
    makeSpace({ id: 'bed2', name: 'Yatak odası 2', level: 'L1', roomType: 'BEDROOM', poly: box(0, 3.52, 3.6, 3.6), openings: [door('d-b2', 0, 0.6), windowAt('w-b2', 2, 1.0)] }),
    makeSpace({ id: 'bed3', name: 'Yatak odası 3', level: 'L1', roomType: 'KIDS', poly: box(3.72, 3.52, 3.3, 3.0), openings: [door('d-b3', 0, 0.6), windowAt('w-b3', 2, 1.0)] }),
    makeSpace({ id: 'bath1', name: 'Banyo', level: 'L1', roomType: 'BATHROOM', poly: box(7.12, 4.32, 2.2, 3.0), openings: [door('d-bath1', 3, 0.6)] }),
    makeSpace({ id: 'balcony', name: 'Balkon', level: 'L1', kind: 'OUTDOOR', roomType: 'OUTDOOR', poly: box(11.84, 0, 1.6, 4.2), height: 2.6 }),
    // L2: attic landing (top of the second stair) and two rooms
    makeSpace({ id: 'hall2', name: 'Çatı holü', level: 'L2', kind: 'STAIR_HALL', poly: box(0, 0, 7.0, 3.4), openings: [door('d-h2-a', 1, 0.6)] }),
    makeSpace({ id: 'attic1', name: 'Çatı odası', level: 'L2', roomType: 'OFFICE', poly: box(7.12, 0, 4.4, 4.0), height: 2.4, openings: [door('d-a1', 3, 0.5), windowAt('w-a1', 0, 1.0)] }),
    makeSpace({ id: 'attic2', name: 'Depo', level: 'L2', roomType: 'LAUNDRY', poly: box(0, 3.52, 5.6, 3.0), height: 2.4, openings: [door('d-a2', 0, 0.8)] }),
  ];
  return {
    levels: LEVELS4.slice(0, 3),
    spaces: rooms,
    connections: [
      link('c-h0', 'hall0', 'd-h0-liv', 'living', 'd-liv'),
      link('c-kit', 'hall0', null, 'kitchen', null),
      link('c-entry', 'hall0', 'd-entry', null, null),
      link('c-m', 'hall1', 'd-h1-m', 'master', 'd-m'),
      stairConn(uStairAt([0.4, 1.8], 0), { id: 'stair-u1', spaceAId: 'hall0', spaceBId: 'hall1' }),
      stairConn(uStairAt([3.9, 1.8], 0), { id: 'stair-u2', spaceAId: 'hall1', spaceBId: 'hall2' }),
    ],
  } as DollhouseInput;
}

// ───────────────────────────── (g) an unplaced room and an invalid room ─────────────────────────────

function unplacedAndInvalid(): DollhouseInput {
  const base = flat31();
  const keep = ['living', 'kitchen', 'corridor', 'bed1', 'bed2'];
  const spaces: SpaceWithSession[] = base.spaces.filter((s) => keep.includes(s.id)) as SpaceWithSession[];
  const key = '11111111-2222-4333-8444-555555555555';
  spaces.push(
    // A pending block of one scan session: two unplaced rooms with a session pose (the web card "N yeni oda yerleştirilmeyi bekliyor").
    makeSpace({ id: 'pending1', name: 'Yeni oda 1', level: 'L0', roomType: 'BEDROOM', poly: box(0, 0, 3.4, 3.0), placed: false, session: { key, x: 0, z: 0, rotationY: 0 } }),
    makeSpace({ id: 'pending2', name: 'Yeni oda 2', level: 'L0', roomType: 'BATHROOM', poly: box(0, 0, 2.2, 2.4), placed: false, session: { key, x: 3.6, z: 0.4, rotationY: 0.1 } }),
    // An unplaced room with no session pose (no block) and two invalid rooms: one with a polygon, one with none.
    makeSpace({ id: 'loose', name: 'Depo', level: 'L0', poly: box(0, 0, 2, 2), placed: false }),
    makeSpace({ id: 'bad1', name: 'Bozuk 1', level: 'L0', poly: box(0, 0, 2, 2), invalid: true }),
    makeSpace({ id: 'bad2', name: 'Bozuk 2', level: 'L0', poly: [], invalid: true }),
  );
  return { levels: base.levels, spaces, connections: base.connections.filter((c) => c.spaceAId !== 'bed3' && c.spaceBId !== 'bed3' && c.spaceBId !== 'bath') } as DollhouseInput;
}

// ───────────────────────────── (h) 17 rooms on four levels ─────────────────────────────

function stress17(): DollhouseInput {
  const rooms: SpaceWithSession[] = [];
  const place = (id: string, level: string, x0: number, z0: number, w: number, d: number, over: Partial<RoomSpec> = {}) =>
    rooms.push(makeSpace({ id, level, poly: box(x0, z0, w, d), openings: [door(`${id}-d`, 3, 0.6), windowAt(`${id}-w`, 0, 0.3, 0.8)], ...over }));
  // Halls are 8.0 x 2.4 m, stacked: the stair from below arrives at x 0.3..3.5 or 4.2..7.4 and the next one starts on the other half.
  const levelRooms = (lv: string, h: Partial<RoomSpec>, right: [string, number, number, Partial<RoomSpec>][], left: [string, number, number, number, Partial<RoomSpec>][]) => {
    place(`h${lv}`, `L${lv}`, 0, 0, 8.0, 2.4, h);
    for (const [id, w, d, over] of right) place(id, `L${lv}`, 8.12, id.endsWith('d') ? 4.12 : 0, w, d, over);
    for (const [id, x0, w, d, over] of left) place(id, `L${lv}`, x0, 2.52, w, d, over);
  };
  levelRooms('0', { kind: 'STAIR_HALL' }, [['r0a', 4.6, 4.0, { roomType: 'LIVING' }], ['r0d', 3.4, 2.0, { roomType: 'WC' }]], [['r0b', 0, 3.8, 3.6, { roomType: 'KITCHEN' }]]);
  // r0c: an L-shaped dining room with a notch in its left wall (home-frame polygon, counter-clockwise).
  rooms.push(makeSpace({ id: 'r0c', level: 'L0', roomType: 'DINING', poly: [[3.92, 2.52], [5.6, 2.52], [5.6, 6.12], [3.92, 6.12], [3.92, 4.8], [4.4, 4.8], [4.4, 3.9], [3.92, 3.9]], openings: [door('r0c-d', 0, 0.4)] }));
  levelRooms('1', { kind: 'STAIR_HALL' }, [['r1a', 4.6, 4.0, { roomType: 'BEDROOM' }], ['r1d', 4.2, 2.4, { roomType: 'KIDS' }]], [['r1b', 0, 3.8, 3.6, { roomType: 'BEDROOM' }], ['r1c', 3.92, 1.68, 3.6, { roomType: 'BATHROOM' }]]);
  levelRooms('2', { kind: 'STAIR_HALL' }, [['r2a', 4.6, 4.0, { roomType: 'OFFICE' }]], [['r2b', 0, 3.8, 3.6, { roomType: 'BEDROOM' }], ['r2c', 3.92, 1.68, 3.6, { roomType: 'WC' }]]);
  levelRooms('3', { kind: 'OTHER' }, [['r3a', 4.6, 4.0, { roomType: 'LIVING', height: 2.4 }]], [['r3b', 0, 3.0, 3.6, { roomType: 'OFFICE', height: 2.4 }]]);
  return {
    levels: LEVELS4,
    spaces: rooms,
    connections: [
      stairConn(straightAt([0.3, 1.2], 0), { id: 'st01', spaceAId: 'h0', spaceBId: 'h1' }),
      stairConn(straightAt([4.2, 1.2], 0), { id: 'st12', spaceAId: 'h1', spaceBId: 'h2' }),
      stairConn(straightAt([0.3, 1.2], 0), { id: 'st23', spaceAId: 'h2', spaceBId: 'h3' }),
    ],
  } as DollhouseInput;
}

// ───────────────────────────── review 2: the homes the first eight did not have ─────────────────────────────

/** (i) A gallery void under TWO overlapping upper rooms (the double deduction of the area table). */
function voidUnderTwoUppers(): DollhouseInput {
  const rooms: SpaceWithSession[] = [
    makeSpace({ id: 'R', name: 'Salon', level: 'L0', roomType: 'LIVING', poly: box(0, 0, 6, 4), height: 5.6, openings: [door('d-r', 3, 1.0), windowAt('w-r', 0, 2.0, 2.4)] }),
    makeSpace({ id: 'S', name: 'Mutfak', level: 'L0', roomType: 'KITCHEN', poly: box(-5.12, 0, 5, 4), openings: [door('d-s', 1, 1.0)] }),
    makeSpace({ id: 'U1', name: 'Yatak odası 1', level: 'L1', roomType: 'BEDROOM', poly: box(-2, 0, 5, 4), openings: [door('d-u1', 3, 1.0)] }),
    makeSpace({ id: 'U2', name: 'Yatak odası 2', level: 'L1', roomType: 'BEDROOM', poly: box(1, 0, 4, 7), openings: [windowAt('w-u2', 1, 1.0)] }),
  ];
  return { levels: LEVELS4.slice(0, 2), spaces: rooms, connections: [link('c-r-s', 'R', 'd-r', 'S', 'd-s')] } as DollhouseInput;
}

/** (j) A stair opening AND a gallery void in the same upper room (one wide room over the stair hall and part of the tall room). */
function stairAndGallery(): DollhouseInput {
  const rooms: SpaceWithSession[] = [
    makeSpace({ id: 'R', name: 'Salon', level: 'L0', roomType: 'LIVING', poly: box(0, 0, 6, 4), height: 5.6, openings: [door('d-r', 3, 1.0)] }),
    makeSpace({ id: 'A', name: 'Merdiven holü', level: 'L0', kind: 'STAIR_HALL', poly: box(-6.12, 0, 6, 2.2), openings: [door('d-a', 1, 0.6)] }),
    makeSpace({ id: 'W', name: 'Geniş oda', level: 'L1', roomType: 'LIVING', poly: box(-7, 0, 10, 4), openings: [windowAt('w-w', 0, 1.0, 2.0), door('d-w', 2, 1.0)] }),
    makeSpace({ id: 'T', name: 'Teras odası', level: 'L1', roomType: 'OFFICE', poly: box(3.12, 0, 3, 4), openings: [door('d-t', 3, 1.0)] }),
  ];
  return {
    levels: LEVELS4.slice(0, 2),
    spaces: rooms,
    connections: [link('c-r-a', 'R', 'd-r', 'A', 'd-a'), stairConn(straightAt([-6.0, 1.1], 0), { id: 'stair-a-w', spaceAId: 'A', spaceBId: 'W' })],
  } as DollhouseInput;
}

/** (k) Unequal upper floors: two upper rooms over the tall room at different floor heights (a raised floor of 40 cm). */
function unequalUppers(): DollhouseInput {
  const rooms: SpaceWithSession[] = [
    makeSpace({ id: 'R', name: 'Salon', level: 'L0', roomType: 'LIVING', poly: box(0, 0, 6, 4), height: 5.6, openings: [door('d-r', 3, 1.0)] }),
    makeSpace({ id: 'U1', name: 'Yatak odası', level: 'L1', roomType: 'BEDROOM', poly: box(-2, 0, 5, 4), openings: [door('d-u1', 3, 1.0)] }),
    makeSpace({ id: 'U2', name: 'Çalışma (yüksek döşeme)', level: 'L1', roomType: 'STUDY', poly: box(3.12, 0, 3.5, 4), elevation: 0.4, openings: [windowAt('w-u2', 1, 1.0)] }),
  ];
  return { levels: LEVELS4.slice(0, 2), spaces: rooms, connections: [] } as DollhouseInput;
}

/** (l) A void spanning three storeys: a tall room whose ceiling (8.2 m) reaches through the next floor into the one above that. */
function threeStoreyVoid(): DollhouseInput {
  const rooms: SpaceWithSession[] = [
    makeSpace({ id: 'R', name: 'Atrium', level: 'L0', roomType: 'LIVING', poly: box(0, 0, 6, 4), height: 8.2, openings: [door('d-r', 3, 1.0), windowAt('w-r', 0, 1.5, 2.4)] }),
    makeSpace({ id: 'S', name: 'Depo', level: 'L0', roomType: 'LAUNDRY', poly: box(-3.12, 0, 3, 4), openings: [door('d-s', 1, 1.0)] }),
    makeSpace({ id: 'U1', name: 'Galeri 1', level: 'L1', roomType: 'OFFICE', poly: box(-2, 0, 5, 4), openings: [door('d-u1', 3, 1.0)] }),
    makeSpace({ id: 'U2', name: 'Galeri 2', level: 'L2', roomType: 'BEDROOM', poly: box(2, 0, 5, 4), openings: [door('d-u2', 3, 1.0)] }),
  ];
  return { levels: LEVELS4.slice(0, 3), spaces: rooms, connections: [link('c-r-s', 'R', 'd-r', 'S', 'd-s')] } as DollhouseInput;
}

/**
 * (m) Clockwise rooms: a big room and a nook nested in its corner, both stored clockwise. Openings are indexed by the counter-clockwise ring
 * (the convention of `extrudeRoom`), so the nook's window and door stand on the walls it shares with the big room.
 */
function clockwiseNest(): DollhouseInput {
  const cw = (p: Vec2[]): Vec2[] => [...p].reverse();
  const rooms: SpaceWithSession[] = [
    makeSpace({ id: 'big', name: 'Salon', level: 'L0', roomType: 'LIVING', poly: cw(box(0, 0, 8, 6)), openings: [door('d-big', 2, 4.0), windowAt('w-big', 1, 1.5, 1.6), windowAt('w-big2', 2, 1.0, 1.2)] }),
    makeSpace({ id: 'nook', name: 'Çalışma köşesi', level: 'L0', roomType: 'STUDY', poly: cw(box(0, 0.1, 3, 2.5)), openings: [windowAt('w-nook', 0, 1.0, 1.2), door('d-nook', 3, 0.8)] }),
    makeSpace({ id: 'bath', name: 'Banyo', level: 'L0', roomType: 'BATHROOM', poly: box(8.12, 0, 2.5, 3), openings: [door('d-bath', 3, 0.5)] }),
  ];
  return { levels: LEVELS4.slice(0, 1), spaces: rooms, connections: [link('c-big-bath', 'big', 'd-big', 'bath', 'd-bath')] } as DollhouseInput;
}

/** (n) The lowest level is smaller than the one above (a 4 x 4 cellar under a 12 x 10 ground floor, the plot is read from the upper one). */
function smallLowestLevel(): DollhouseInput {
  const rooms: SpaceWithSession[] = [
    makeSpace({ id: 'cellar', name: 'Kiler', level: 'L0', roomType: 'LAUNDRY', poly: box(0, 0, 4, 4), height: 2.4, openings: [door('d-c', 3, 1.0)] }),
    makeSpace({ id: 'living', name: 'Salon', level: 'L1', roomType: 'LIVING', poly: box(-4, -3, 8, 6), openings: [door('d-l', 2, 1.0), windowAt('w-l', 0, 2.0, 2.4), door('d-entry', 0, 5.0)] }),
    makeSpace({ id: 'kitchen', name: 'Mutfak', level: 'L1', roomType: 'KITCHEN', poly: box(4.12, -3, 4, 6), openings: [door('d-k', 3, 1.0), windowAt('w-k', 0, 1.0)] }),
    makeSpace({ id: 'bed', name: 'Yatak odası', level: 'L1', roomType: 'BEDROOM', poly: box(-4, 3.12, 12.12, 3.8), openings: [door('d-b', 0, 1.0), windowAt('w-b', 2, 2.0, 1.6)] }),
  ];
  return { levels: LEVELS4.slice(0, 2), spaces: rooms, connections: [link('c-l-k', 'living', null, 'kitchen', 'd-k'), link('c-entry', 'living', 'd-entry', null, null)] } as DollhouseInput;
}

// ───────────────────────────── Evim and the merged Evim ─────────────────────────────

export const EVIM_CORRIDOR = '01a1920d-d4da-7049-985c-eb1502e2907f';
export const EVIM_STAIRS = '01a1920f-01f1-720c-b3bb-57c5ca524e8a';
const evimInput = evim as unknown as HomePlanInput;

/** Evim as it is (9 rooms, 2 levels, a stair; the stair hall is scanned 96 % inside the corridor). */
export function evimAsIs(): DollhouseInput {
  return structuredClone(evimInput) as unknown as DollhouseInput;
}

/** Evim after `mergeRoomIntoZone(Corridor / Hall, Stairs)`: the Stairs room is removed, the stair connection re-pointed to the corridor. */
export function evimMerged(): DollhouseInput {
  const side = (s: HomePlanSpace): MergeSide => {
    const lvl = evimInput.levels.find((l) => l.id === s.levelId)!;
    const r = s.room;
    return {
      spaceId: s.id, roomId: r.id, name: r.name, kind: s.kind as MergeSide['kind'], roomType: s.roomType as MergeSide['roomType'],
      pose: { x: s.x, z: s.z, rotationY: s.rotationY, elevation: s.elevation }, levelElevation: lvl.elevation, hasLiveItemsDesign: false,
      document: structuredClone({
        schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: r.floorPolygon.map((p) => [p[0], p[1]] as Vec2), ceilingHeight: r.ceilingHeight!,
        openings: [...r.openings], capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures: [...r.structures], structureOpenings: [...r.structureOpenings],
      }) as unknown as MergeSide['document'],
    };
  };
  const a = side(evimInput.spaces.find((s) => s.id === EVIM_CORRIDOR)!);
  const b = side(evimInput.spaces.find((s) => s.id === EVIM_STAIRS)!);
  const r = mergeRoomIntoZone(a, b);
  if (!r.ok) throw new Error(`evimMerged: merge refused ${r.code} ${JSON.stringify(r.details)}`);
  const merged = {
    levels: evimInput.levels,
    connections: evimInput.connections.map((c) => ({ ...c, spaceAId: c.spaceAId === EVIM_STAIRS ? EVIM_CORRIDOR : c.spaceAId, spaceBId: c.spaceBId === EVIM_STAIRS ? EVIM_CORRIDOR : c.spaceBId })),
    spaces: evimInput.spaces.filter((s) => s.id !== EVIM_STAIRS).map((s) => (s.id === EVIM_CORRIDOR ? { ...s, room: { ...s.room, zones: r.document.zones } } : s)),
  };
  return structuredClone(merged) as unknown as DollhouseInput;
}

// ───────────────────────────── the corpus ─────────────────────────────

const expectOf = (e: Partial<CorpusHome['expect']>): CorpusHome['expect'] => ({ rooms: 0, placed: 0, stairs: 0, galleryVoids: 0, nestedPairs: 0, zonedRooms: 0, pendingBlocks: 0, ...e });

export function corpusHomes(): CorpusHome[] {
  counter = 0;
  const homes: CorpusHome[] = [
    { id: 'a-evim', title: 'Evim as is (9 rooms, 2 levels, stair, stair hall 96 % inside the corridor)', input: evimAsIs(), expect: expectOf({ rooms: 9, placed: 9, stairs: 1, nestedPairs: 1 }) },
    { id: 'b-evim-merged', title: 'Evim after mergeRoomIntoZone(Corridor / Hall, Stairs)', input: evimMerged(), expect: expectOf({ rooms: 8, placed: 8, stairs: 1, nestedPairs: 0, zonedRooms: 1 }) },
    { id: 'c-flat31', title: '3+1 flat with a corridor (8 rooms, a column)', input: flat31(), expect: expectOf({ rooms: 8, placed: 8 }) },
    { id: 'd-open-plan-l', title: 'L-shaped open-plan living room with kitchen and dining zones', input: openPlanL(), expect: expectOf({ rooms: 4, placed: 4, zonedRooms: 1 }) },
    { id: 'e-duplex', title: 'Duplex: double-height living room (gallery void) and a straight stair', input: duplex(), expect: expectOf({ rooms: 6, placed: 6, stairs: 1, galleryVoids: 1 }) },
    { id: 'f-villa', title: 'Villa: three levels, a balcony (OUTDOOR), a U stair and a straight stair', input: villa(), expect: expectOf({ rooms: 13, placed: 13, stairs: 2 }) },
    { id: 'g-unplaced-invalid', title: 'Flat with an unplaced block, a loose unplaced room and two invalid rooms', input: unplacedAndInvalid(), expect: expectOf({ rooms: 10, placed: 7, pendingBlocks: 1 }) },
    { id: 'h-stress17', title: '17 rooms on four levels, three stairs', input: stress17(), expect: expectOf({ rooms: 17, placed: 17, stairs: 3 }) },
    // Review 2: the homes the first eight never had (a void under two overlapping upper rooms, a stair and a gallery in one room, ...).
    { id: 'i-void-two-uppers', title: 'A gallery void under two overlapping upper rooms', input: voidUnderTwoUppers(), expect: expectOf({ rooms: 4, placed: 4, galleryVoids: 1, nestedPairs: 1 }) }, // U1 and U2 overlap by 12 m2: a pair of `nestedPairs`
    { id: 'j-stair-and-gallery', title: 'A stair opening and a gallery void in the same upper room', input: stairAndGallery(), expect: expectOf({ rooms: 4, placed: 4, stairs: 1, galleryVoids: 1 }) },
    { id: 'k-unequal-uppers', title: 'Unequal upper floors: two upper rooms over the tall room, one with a raised floor', input: unequalUppers(), expect: expectOf({ rooms: 3, placed: 3, galleryVoids: 1 }) },
    { id: 'l-three-storey-void', title: 'A void spanning three storeys', input: threeStoreyVoid(), expect: expectOf({ rooms: 4, placed: 4, galleryVoids: 2 }) },
    { id: 'm-clockwise-nest', title: 'Clockwise rooms: a nook nested in a big room, both stored clockwise', input: clockwiseNest(), expect: expectOf({ rooms: 3, placed: 3, nestedPairs: 1 }) },
    { id: 'n-small-lowest-level', title: 'The lowest level is smaller than the one above it', input: smallLowestLevel(), expect: expectOf({ rooms: 4, placed: 4 }) },
  ];
  for (const h of homes) {
    // Evim is real data with a known overlapping stair hall (the finding the gate exists for): only the synthetic homes must be clean.
    if (h.id.startsWith('a-') || h.id.startsWith('b-')) continue;
    assertStairFits(h.input, h.id);
    assertZonesValid(h.input, h.id);
  }
  return homes;
}

// ───────────────────────────── the rigid motion ─────────────────────────────

export interface RigidMotion {
  /** Radians, `rotateY` sense. */
  theta: number;
  dx: number;
  dz: number;
}
export const MOTION: RigidMotion = { theta: 0.7, dx: 13.7, dz: -8.4 };

/**
 * The same home moved and turned as one rigid body in the home frame: every space pose and every stair parameter given in the home frame
 * (`origin`, `direction`). Room-local data (polygons, openings, zones, structures) and the levels stay as they are.
 */
export function movedHome(input: DollhouseInput, m: RigidMotion = MOTION): DollhouseInput {
  const move = (p: readonly [number, number]): Vec2 => {
    const [x, z] = rotateY(p, m.theta);
    return [x + m.dx, z + m.dz];
  };
  const spaces = input.spaces.map((s) => {
    const [x, z] = move([s.x, s.z]);
    return { ...s, x, z, rotationY: s.rotationY + m.theta };
  });
  const connections = input.connections.map((c) => {
    if (c.kind !== 'STAIR' || typeof c.params !== 'object' || c.params === null) return c;
    const p = c.params as { origin: Vec2; direction: number };
    return { ...c, params: { ...p, origin: move(p.origin), direction: p.direction + m.theta } };
  });
  return { ...input, spaces: spaces as DollhouseSpace[], connections: connections as HomePlanConnection[] };
}

/** A space's polygon in the home frame (level elevation is not needed for x, z). */
export function homePolygon(s: Pick<HomePlanSpace, 'x' | 'z' | 'rotationY' | 'elevation' | 'room'>): Vec2[] {
  return s.room.floorPolygon.map((p) => {
    const h = spaceToHome(s, 0, p);
    return [h.x, h.z] as Vec2;
  });
}

export { classifyNesting };

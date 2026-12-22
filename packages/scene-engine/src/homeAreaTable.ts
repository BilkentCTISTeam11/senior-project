import pc from 'polygon-clipping';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import { homePlan, homeSpaceVoids, type HomePlanInput, type HomePlanSpace, type PlanRoom } from './homePlan';
import { homeStairs, type HomeStair } from './homeStairs';
import type { SpaceVoid } from './homeVoids';
import { homeViewAngle } from './homeView';
import { minAreaRect, pointInPolygon, polygonArea } from './polygon';
import {
  commaNumber,
  hasPlanPolygon,
  NET_AREA_LABEL,
  PLAN_EXPORT_NOTICE,
  PLAN_EXPORT_TOLERANCE_NOTE,
  planLevels,
  planRoomNumbers,
} from './planCommon';
import { raisedOutline } from './raisedAreas';

/**
 * P3-8c §4: the net area table of a home (pure). Rows per room, three groups with subtotals and a total; the figures are
 * "taramadan net alan" (`PlanRoom.netArea`), never gross areas.
 */

export const AREA_TABLE_GROUPS = [
  { key: 'INDOOR', title: 'İç mekân' },
  { key: 'OUTDOOR', title: 'Açık alan' },
  { key: 'CIRCULATION', title: 'Merdiven ve sirkülasyon' },
] as const;
/**
 * P3-2m: gardens (`roomType` GARDEN) have a group of their own, outside every total ("Bahçe"). It exists in a table only when it has a row, so a
 * home without a garden keeps its three groups; it sits after the open areas.
 */
export const GARDEN_AREA_GROUP = { key: 'GARDEN', title: 'Bahçe' } as const;
export type AreaGroupKey = (typeof AREA_TABLE_GROUPS)[number]['key'] | typeof GARDEN_AREA_GROUP.key;

/** The head of the table, in order (the 1,80 m column sits before "Not"). */
export const AREA_TABLE_COLUMNS = ['No', 'Oda', 'Tür', 'Kat', 'Net m²', 'Net h (m)', 'Kısa kenar (m)', '1,80 m altı m²', 'Not'] as const;

/** Passage height below which a space is closed off (app rule, cf. PAİY 31). */
export const LOW_HEADROOM = 1.8;
/** Value of the 1,80 m column when the room has no sloped or lowered ceiling data. */
export const BELOW_UNKNOWN = 'bilinmiyor';

/** PAİY 29 minimums (docs/agents/building-architect.md, verified 2026-11-04): narrow side (m), net area (m²). Notes only. */
export const PAIY29_MINIMUMS: Readonly<Record<string, { label: string; short?: number; area?: number }>> = {
  LIVING: { label: 'oturma odası', short: 3.0, area: 12 },
  BEDROOM: { label: 'yatak odası', short: 2.5, area: 9 },
  KIDS: { label: 'yatak odası', short: 2.5, area: 9 },
  KITCHEN: { label: 'mutfak', short: 1.5, area: 3.3 },
  BATHROOM: { label: 'banyo', short: 1.5, area: 3.0 },
  WC: { label: 'WC', short: 1.0, area: 1.2 },
  HALLWAY: { label: 'hol/koridor', short: 1.2 },
};

const TYPE_LABEL: Readonly<Record<string, string>> = {
  BATHROOM: 'Banyo', BEDROOM: 'Yatak odası', DINING: 'Yemek odası', HALLWAY: 'Koridor', KIDS: 'Çocuk odası', KITCHEN: 'Mutfak',
  ENTRANCE: 'Giriş', GARDEN: 'Bahçe', LAUNDRY: 'Çamaşır odası', LIVING: 'Salon', OFFICE: 'Ofis', OUTDOOR: 'Açık alan', RETAIL: 'Mağaza', STUDY: 'Çalışma odası', TERRACE: 'Teras', WC: 'WC',
};
export function roomKindLabel(kind: string, roomType: string | null): string {
  if (kind === 'STAIR_HALL') return 'Merdiven holü';
  // P3-2m: a terrace or garden is named by its type, not by the generic open-area label.
  if (roomType === 'GARDEN' || roomType === 'TERRACE') return TYPE_LABEL[roomType]!;
  if (kind === 'OUTDOOR') return 'Açık alan';
  if (kind === 'CORRIDOR') return 'Koridor';
  if (roomType && TYPE_LABEL[roomType]) return TYPE_LABEL[roomType]!;
  return kind === 'OTHER' ? 'Diğer' : 'Oda';
}
export function areaGroupOf(kind: string, roomType: string | null): AreaGroupKey {
  if (roomType === 'GARDEN') return 'GARDEN';
  if (kind === 'OUTDOOR' || roomType === 'OUTDOOR' || roomType === 'TERRACE') return 'OUTDOOR';
  if (kind === 'STAIR_HALL') return 'CIRCULATION';
  return 'INDOOR';
}

/**
 * P3-4: an informational sub-row of a room with zones. Not a counted row: it never reaches a subtotal, the total, the counts
 * or a note.
 */
export interface AreaZoneRow {
  /** The zone's id; the last sub-row, the remainder named by the room itself, carries the room's space id. */
  id: string;
  name: string;
  typeLabel: string;
  /** Net m², rounded to 0.01. The sub-rows partition `netArea` (the scan minus the stair and gallery voids; before the overlap deduction). */
  area: number;
}
export interface AreaTableRow {
  spaceId: string;
  /** `Z-01`; null for a room that is not placed (never numbered, never counted). */
  number: string | null;
  name: string;
  typeLabel: string;
  levelId: string;
  levelName: string;
  group: AreaGroupKey;
  placed: boolean;
  invalid: boolean;
  /** Net area as counted in the table, m² (rounded to 0.01): `netAreaScan` minus the stair void and the gallery void. */
  netArea: number;
  /** `PlanRoom.netArea` as scanned, m² (rounded to 0.01). */
  netAreaScan: number;
  /** Stair void taken off this room because the stair is counted on the level below, m² (0 when none). */
  stairVoid: number;
  /**
   * P3-6q: the part of this room's floor open to a tall room below (a double-height space), taken off like the stair void, m² (0 when
   * none). Where a stair opening lies inside it, only the rest is here: stairVoid + galleryVoid is the removed floor, counted once.
   */
  galleryVoid: number;
  /** Metres from `ceilingHeight`; null when unknown. */
  netHeight: number | null;
  /** Short side of the room's smallest bounding rectangle, metres; null without a polygon. */
  shortSide: number | null;
  /** m² below 1,80 m clear height, or null when the room has no sloped or lowered ceiling data ('bilinmiyor'). */
  below180: number | null;
  notes: string[];
  /** In the subtotals and the total (placed); see `nested`. */
  counted: boolean;
  /**
   * Lies wholly under the floors of larger counted rooms of the level (and totalling class): its floor is already part of their
   * area, so the row keeps its own area but is left out of the subtotal and the total (`countedArea` 0).
   */
  nested: boolean;
  /** m² of this room's floor already counted in a larger room of the same level and totalling class (0 when none; rounded to 0.01). */
  overlapArea: number;
  /** What the row adds to its subtotal, m²: `netArea` minus `overlapArea` for a counted row, 0 for any other (rounded to 0.01). */
  countedArea: number;
  /**
   * P3-4: the room's valid zones in array order plus, last, the remainder named by the room (when it is at least 0.005 m²).
   * Each m² is counted once, in this row; the sub-rows add up to `netArea` (a void inside a zone is taken off that zone). Absent for a room without valid zones.
   */
  zoneRows?: AreaZoneRow[];
}
export interface AreaTableGroup {
  key: AreaGroupKey;
  title: string;
  rows: AreaTableRow[];
  /** Sum of the counted rows' `countedArea`, m² (each overlap is counted once, in the larger room). */
  subtotal: number;
}
export interface AreaTable {
  columns: readonly string[];
  groups: AreaTableGroup[];
  rows: AreaTableRow[];
  /** iç mekân + merdiven ve sirkülasyon; the open areas are listed but never folded in. */
  total: number;
  placedCount: number;
  roomCount: number;
  totalLabel: string;
  notes: string[];
  notice: string;
  toleranceNote: string;
  areaLabel: string;
}
type AreaText = (key: string, values?: Record<string, string | number>) => string;

export interface AreaTableOptions {
  /** Optional UI translator. Exports and other callers keep the original Turkish wording. */
  translate?: AreaText;
  zeroLevelId?: string | null;
  /** P3-6q: `spaceVoids(...).voids` of the home, when the caller has them memoised; absent = derived here. */
  voids?: readonly SpaceVoid[];
}

const cm2 = (v: number) => Math.round(v * 100) / 100;
type Ring = [number, number][];
const ring = (r: readonly Vec2[]): Ring => r.map(([x, z]) => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000] as [number, number]);

/** m² of `room` below `LOW_HEADROOM`, by sampling a grid (<= 2 cm); null when the room carries no ceiling data to judge. */
export function areaBelowHeadroom(room: HomePlanSpace['room'], limit = LOW_HEADROOM): number | null {
  const h = room.ceilingHeight;
  if (typeof h !== 'number' || !Number.isFinite(h)) return null;
  const areas = room.ceilingAreas ?? [];
  const raised = room.raisedAreas ?? [];
  const poly = room.floorPolygon.map((p) => [p[0], p[1]] as Vec2);
  if (h < limit) return polygonArea(poly);
  if (areas.length === 0 && !room.ceilingFrame && raised.length === 0) return null;
  const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const step = Math.max(0.02, Math.sqrt(((x1 - x0) * (z1 - z0)) / 160000));
  const raisedRings = raised.map((a) => ({ ring: raisedOutline(a), elevation: a.elevation }));
  const doc = { ceilingHeight: h, ceilingAreas: [...areas], floorPolygon: poly, ceilingFrame: room.ceilingFrame };
  let hits = 0;
  for (let x = x0 + step / 2; x < x1; x += step) {
    for (let z = z0 + step / 2; z < z1; z += step) {
      if (!pointInPolygon([x, z], poly)) continue;
      let clear = ceilingElevationAt(doc, x, z);
      for (const r of raisedRings) if (pointInPolygon([x, z], r.ring)) clear -= r.elevation;
      if (clear < limit) hits++;
    }
  }
  return hits * step * step;
}

const inTotals = (g: AreaGroupKey) => g !== 'OUTDOOR' && g !== 'GARDEN';

/** Smallest remainder that gets a sub-row of its own (m²); anything less is rounding noise and stays on the last zone. */
const ZONE_REMAINDER_MIN = 0.005;

/**
 * The sub-rows of a room with zones: one per zone (area rounded to 0.01) and the remainder named by the room. The rounding
 * rest goes on the last sub-row, so they add up exactly to `target`, the room's net area (`netArea`: the scan minus the stair and
 * gallery voids). A void inside a zone is taken off that zone (`inVoid`, m², one entry per zone; the floor that exists is shown),
 * so the sub-rows add up to what the room's row says. Without a void `target` is `scan` and `inVoid` is all zero: the original rows.
 */
function zoneSubRows(spaceId: string, name: string, typeLabel: string, pr: PlanRoom, scan: number, target: number, inVoid: readonly number[], label: typeof roomKindLabel): AreaZoneRow[] | undefined {
  if (pr.zones.length === 0) return undefined;
  const floorOf = (z: PlanRoom['zones'][number], i: number) => Math.max(0, z.area - (inVoid[i] ?? 0));
  const rows: AreaZoneRow[] = pr.zones.map((z, i) => ({ id: z.id, name: z.name, typeLabel: z.roomType ? label('ROOM', z.roomType) : typeLabel, area: cm2(floorOf(z, i)) }));
  const raw = pr.netArea - (scan - target) - pr.zones.reduce((sum, z, i) => sum + floorOf(z, i), 0);
  const rest = cm2(target - rows.reduce((sum, z) => sum + z.area, 0));
  if (raw >= ZONE_REMAINDER_MIN && rest > 0) rows.push({ id: spaceId, name, typeLabel, area: rest });
  else rows[rows.length - 1]!.area = cm2(rows[rows.length - 1]!.area + rest);
  return rows;
}

/** A row says its overlap from this size on (m²); a thinner sliver along a shared wall is still counted once, without a row note. */
const OVERLAP_NOTE_MIN = 0.05;

/** Signed area of a clipping result (outer rings minus holes), m². */
function multiArea(mp: ReadonlyArray<ReadonlyArray<readonly (readonly [number, number])[]>>): number {
  let a = 0;
  for (const poly of mp) poly.forEach((r, i) => (a += (i === 0 ? 1 : -1) * polygonArea(r as unknown as Vec2[])));
  return a;
}

type Geom = ReturnType<typeof pc.union>;

/**
 * A polygon-clipping computation; when it throws (near-coincident edges of rotated rooms and mm-rounded rings can break it) the same
 * computation is retried with every input snapped to a grid of 0.1, then 1, then 10 micrometres (the pattern of `offsetRing`).
 * Rethrows the first error when every grid fails; the callers then keep the room as it was scanned.
 */
function clipWithGrids<T>(op: (snap: (g: Geom) => Geom) => T): T {
  try {
    return op((g) => g);
  } catch (first) {
    for (const q of [1e-7, 1e-6, 1e-5]) {
      try {
        return op((g) => g.map((poly) => poly.map((r) => r.map(([x, z]) => [Math.round(x / q) * q, Math.round(z / q) * q] as [number, number]))));
      } catch {
        /* next grid */
      }
    }
    throw first;
  }
}

/** The home-frame void rings that were taken off a room's row (stair openings and gallery cuts), by space id. */
type VoidRings = ReadonlyMap<string, readonly (readonly Vec2[])[]>;

/**
 * Overlaps between placed, valid rooms of one level and totalling class: an overlapping floor is counted once, in the larger room
 * (equal areas: the smaller space id is the larger one). Per room: `overlap` is its floor's area already under the rooms before it
 * (largest first), `nested` that nothing of it is left (< 0.005 m²). A failed clip leaves the room counted in full.
 *
 * Review 2 E2: the floors are those AFTER the voids (`voidRings`: what the row took off). A void lying in the overlap of two rooms
 * is then deducted once: from both floors it is gone, and only what is left of them overlaps. A room without a void is clipped as
 * it always was (the same calls on the same numbers). A room whose whole floor is void is never `nested` by itself.
 */
function roomOverlaps(input: HomePlanInput, rooms: ReadonlyMap<string, Vec2[]>, voidRings: VoidRings = new Map()): { overlap: Map<string, number>; nested: Set<string> } {
  const overlap = new Map<string, number>();
  const nested = new Set<string>();
  const classes = new Map<string, { id: string; poly: Vec2[]; area: number }[]>();
  for (const s of input.spaces) {
    if (!rooms.has(s.id) || s.room.invalid) continue;
    const key = `${s.levelId}|${inTotals(areaGroupOf(s.kind, s.roomType))}`;
    const poly = rooms.get(s.id)!;
    classes.set(key, [...(classes.get(key) ?? []), { id: s.id, poly, area: polygonArea(poly) }]);
  }
  for (const list of classes.values()) {
    list.sort((a, b) => (Math.abs(a.area - b.area) <= 1e-6 ? (a.id < b.id ? -1 : 1) : b.area - a.area));
    let covered: Geom | null = null;
    for (const { id, poly } of list) {
      const holes = voidRings.get(id) ?? [];
      try {
        const next: Geom | null = clipWithGrids((snap) => {
          const geom = snap([[ring(poly)]]);
          const floor: Geom = holes.length > 0 ? pc.difference(geom, ...holes.map((h) => snap([[ring(h)]]))) : geom;
          if (covered) {
            const own = multiArea(floor);
            const rest = multiArea(pc.difference(floor, snap(covered)));
            if (own - rest > 0) overlap.set(id, own - rest);
            else overlap.delete(id);
            if (rest < 0.005 && (holes.length === 0 || own - rest > 0)) nested.add(id);
            else nested.delete(id);
          }
          if (floor.length === 0) return covered;
          return covered ? pc.union(snap(covered), floor) : pc.union(floor);
        });
        covered = next;
      } catch {
        /* a failed clip leaves the room counted in full */
      }
    }
  }
  return { overlap, nested };
}

/**
 * m² of each upper-level room taken up by a stair opening (the stair is counted on its lower level), and the opening rings that
 * count (a stair under 0.005 m² in that room does not).
 */
function stairVoids(input: HomePlanInput, stairs: readonly HomeStair[], rooms: ReadonlyMap<string, Vec2[]>): { area: Map<string, number>; rings: Map<string, Vec2[][]> } {
  const out = new Map<string, number>();
  const rings = new Map<string, Vec2[][]>();
  const spacesOf = new Map<string, HomePlanSpace[]>();
  for (const s of input.spaces) spacesOf.set(s.levelId, [...(spacesOf.get(s.levelId) ?? []), s]);
  for (const st of stairs) {
    if (!st.upperLevelId || st.stairwell.length === 0) continue;
    for (const s of spacesOf.get(st.upperLevelId) ?? []) {
      const poly = rooms.get(s.id);
      if (!poly) continue;
      try {
        const a = clipWithGrids((snap) => {
          const hole = pc.intersection(snap([[ring(poly)]]), snap(st.stairwell.map((r) => [ring(r)] as [Ring])));
          let sum = 0;
          for (const p of hole) p.forEach((r, i) => (sum += (i === 0 ? 1 : -1) * polygonArea(r as Vec2[])));
          return sum;
        });
        if (a > 0.005) {
          out.set(s.id, (out.get(s.id) ?? 0) + a);
          rings.set(s.id, [...(rings.get(s.id) ?? []), ...st.stairwell.map((r) => r.map((p): Vec2 => [p[0], p[1]]))]);
        }
      } catch {
        /* a failed clip leaves the room as scanned */
      }
    }
  }
  return { area: out, rings };
}

/**
 * P3-6q: m² of each upper-level room's floor open to a tall room below, without what a stair opening of the same level already takes:
 * area(room ∩ (stair openings ∪ cuts)) - area(room ∩ stair openings), so a stair inside a cut is not counted twice. Also the cut
 * rings of the rooms that have a deduction.
 */
function galleryVoids(spaceVoids: readonly SpaceVoid[], stairs: readonly HomeStair[], rooms: ReadonlyMap<string, Vec2[]>): { area: Map<string, number>; rings: Map<string, Vec2[][]> } {
  const out = new Map<string, number>();
  const ringsOut = new Map<string, Vec2[][]>();
  const cuts = new Map<string, { levelId: string; rings: Vec2[][] }>();
  for (const v of spaceVoids) {
    for (const c of v.cuts) {
      const at = cuts.get(c.spaceId) ?? { levelId: v.levelId, rings: [] };
      at.rings.push(...c.rings);
      cuts.set(c.spaceId, at);
    }
  }
  for (const [spaceId, { levelId, rings }] of cuts) {
    const poly = rooms.get(spaceId);
    if (!poly) continue;
    try {
      const a = clipWithGrids((snap) => {
        const room = snap([[ring(poly)]]);
        const cutGeom = snap(rings.map((r) => [ring(r)] as [Ring]));
        const wells = snap(stairs.filter((st) => st.upperLevelId === levelId).flatMap((st) => st.stairwell.map((r) => [ring(r)] as [Ring])));
        const stair = wells.length > 0 ? multiArea(pc.intersection(room, wells)) : 0;
        const removed = multiArea(pc.intersection(room, wells.length > 0 ? pc.union(wells, cutGeom) : cutGeom));
        return removed - stair;
      });
      if (a > 0.005) {
        out.set(spaceId, a);
        ringsOut.set(spaceId, rings.map((r) => r.map((p): Vec2 => [p[0], p[1]])));
      }
    } catch {
      /* a failed clip leaves the room as scanned */
    }
  }
  return { area: out, rings: ringsOut };
}

/** m² of each zone of a room that lies in the room's voids (home frame); all zero without a void or when the clip fails. */
function zoneVoidAreas(pr: PlanRoom, holes: readonly (readonly Vec2[])[] | undefined): number[] {
  const none = pr.zones.map(() => 0);
  if (!holes || holes.length === 0 || pr.zones.length === 0) return none;
  try {
    return pr.zones.map((z) => clipWithGrids((snap) => multiArea(pc.intersection(snap([[ring(z.polygon)]]), snap(holes.map((h) => [ring(h)] as [Ring]))))));
  } catch {
    return none;
  }
}

export function homeAreaTable(input: HomePlanInput, options: AreaTableOptions = {}): AreaTable {
  const t = options.translate;
  const label = (kind: string, type: string | null) => {
    if (!t) return roomKindLabel(kind, type);
    if (kind === 'STAIR_HALL') return t('area.stairHall');
    if (type === 'GARDEN' || type === 'TERRACE') return t(`roomType.${type}`);
    if (kind === 'OUTDOOR') return t('area.OUTDOOR');
    if (kind === 'CORRIDOR') return t('roomType.HALLWAY');
    if (type && TYPE_LABEL[type]) return t(`roomType.${type}`);
    return t(kind === 'OTHER' ? 'area.other' : 'area.room');
  };
  const levels = planLevels(input, options.zeroLevelId);
  const levelOf = new Map(levels.map((l) => [l.id, l]));
  const numbers = planRoomNumbers(input, homeViewAngle(input), options.zeroLevelId);
  const homeRooms = new Map<string, Vec2[]>();
  const planRoomOf = new Map<string, ReturnType<typeof homePlan>['rooms'][number]>();
  const spaceVoids = options.voids ?? homeSpaceVoids(input);
  for (const l of input.levels) for (const r of homePlan(input, l.id, { voids: spaceVoids }).rooms) planRoomOf.set(r.spaceId, r);
  for (const s of input.spaces) {
    if (s.placed && hasPlanPolygon(s)) homeRooms.set(s.id, s.room.floorPolygon.map((p) => { const h = spaceToHome(s, 0, p); return [h.x, h.z] as Vec2; }));
  }
  const stairs = homeStairs(input);
  const stairOf = stairVoids(input, stairs, homeRooms);
  const galleryResult = galleryVoids(spaceVoids, stairs, homeRooms);
  const voids = stairOf.area;
  const galleryOf = galleryResult.area;
  const tallIds = new Set(spaceVoids.map((v) => v.spaceId));
  // The void rings each room's row took off (home frame): the overlap deduction and the zone sub-rows work on the floor that is left.
  const voidRings = new Map<string, Vec2[][]>();
  for (const m of [stairOf.rings, galleryResult.rings]) for (const [id, rs] of m) voidRings.set(id, [...(voidRings.get(id) ?? []), ...rs]);
  const { overlap, nested } = roomOverlaps(input, homeRooms, voidRings);

  const rows: AreaTableRow[] = [];
  const levelOrder = new Map(levels.map((l, i) => [l.id, i]));
  for (const s of input.spaces) {
    const pr = planRoomOf.get(s.id);
    if (!pr) continue;
    const lvl = levelOf.get(s.levelId);
    const placed = s.placed && hasPlanPolygon(s);
    const scan = cm2(pr.netArea);
    const stairVoid = placed ? cm2(Math.min(voids.get(s.id) ?? 0, scan)) : 0;
    const galleryVoid = placed ? cm2(Math.min(galleryOf.get(s.id) ?? 0, scan - stairVoid)) : 0;
    const net = cm2(scan - stairVoid - galleryVoid);
    const rect = pr.polygon.length >= 3 ? minAreaRect(pr.polygon) : null;
    const shortSide = rect ? rect.width : null;
    const notes: string[] = [];
    const typeLabel = label(s.kind, s.roomType);
    if (s.room.invalid) notes.push(t?.('area.invalid') ?? 'geçersiz oda, alan yok');
    else if (!s.placed) notes.push(t?.('area.unplaced') ?? 'yerleştirilmemiş, toplama girmez');
    const lap = placed ? cm2(Math.min(overlap.get(s.id) ?? 0, net)) : 0;
    const isNested = placed && nested.has(s.id);
    if (isNested) notes.push(t?.('area.nested') ?? 'üst üste biniyor, toplama dahil değil');
    else if (placed && lap >= OVERLAP_NOTE_MIN) notes.push(t?.('area.overlapArea', { n: lap.toFixed(2) }) ?? `üst üste biniyor: ${commaNumber(lap)} m² toplamda bir kez sayıldı`);
    else if (pr.overlaps) notes.push(t?.('area.overlap') ?? 'üst üste biniyor');
    if (stairVoid > 0) notes.push(t?.('area.stairs', { n: stairVoid.toFixed(2) }) ?? `boşluk: merdiven ${commaNumber(stairVoid)} m² (alt katta sayıldı)`);
    if (galleryVoid >= 0.005) notes.push(t?.('area.gallery', { n: galleryVoid.toFixed(2) }) ?? `boşluk: çift yükseklik ${commaNumber(galleryVoid)} m² (alt katta sayıldı)`);
    if (placed && tallIds.has(s.id)) notes.push(t?.('area.tall') ?? 'çift yükseklik');
    const min = s.kind === 'CORRIDOR' ? PAIY29_MINIMUMS.HALLWAY : s.roomType ? PAIY29_MINIMUMS[s.roomType] : undefined;
    if (min && !s.room.invalid) {
      if (min.area !== undefined && net < min.area - 0.005) notes.push(t?.('area.minimumArea', { type: typeLabel, n: min.area }) ?? `PAİY 29 ${min.label} asgarisi ${commaNumber(min.area)} m² altında`);
      if (min.short !== undefined && shortSide !== null && shortSide < min.short - 0.005) notes.push(t?.('area.minimumSide', { type: typeLabel, n: min.short }) ?? `PAİY 29 ${min.label} kısa kenar asgarisi ${commaNumber(min.short)} m altında`);
    }
    const below = placed ? areaBelowHeadroom(s.room) : null;
    const zoneRows = zoneSubRows(s.id, s.room.name, typeLabel, pr, scan, net, placed ? zoneVoidAreas(pr, voidRings.get(s.id)) : pr.zones.map(() => 0), label);
    rows.push({
      spaceId: s.id,
      number: placed ? numbers.get(s.id) ?? null : null,
      name: s.room.name,
      typeLabel,
      levelId: s.levelId,
      levelName: lvl?.name ?? '',
      group: areaGroupOf(s.kind, s.roomType),
      placed: s.placed,
      invalid: s.room.invalid,
      netArea: net,
      netAreaScan: scan,
      stairVoid,
      galleryVoid,
      netHeight: typeof s.room.ceilingHeight === 'number' && Number.isFinite(s.room.ceilingHeight) ? s.room.ceilingHeight : null,
      shortSide,
      below180: below === null ? null : cm2(below),
      notes,
      counted: placed,
      nested: isNested,
      overlapArea: lap,
      countedArea: placed && !isNested ? cm2(net - lap) : 0,
      ...(zoneRows ? { zoneRows } : {}),
    });
  }
  rows.sort((a, b) => (levelOrder.get(a.levelId) ?? 0) - (levelOrder.get(b.levelId) ?? 0)
    || (a.number === null ? 1 : 0) - (b.number === null ? 1 : 0)
    || (a.number ?? '').localeCompare(b.number ?? '') || a.name.localeCompare(b.name, 'tr') || (a.spaceId < b.spaceId ? -1 : 1));

  const hasGarden = rows.some((r) => r.group === 'GARDEN');
  const groupDefs: readonly { key: AreaGroupKey; title: string }[] = hasGarden ? [AREA_TABLE_GROUPS[0], AREA_TABLE_GROUPS[1], GARDEN_AREA_GROUP, AREA_TABLE_GROUPS[2]] : AREA_TABLE_GROUPS;
  const groups: AreaTableGroup[] = groupDefs.map((g) => {
    const gr = rows.filter((r) => r.group === g.key);
    return { key: g.key, title: t?.(`area.${g.key}`) ?? g.title, rows: gr, subtotal: cm2(gr.reduce((sum, r) => sum + r.countedArea, 0)) };
  });
  const sub = (k: AreaGroupKey) => groups.find((g) => g.key === k)!.subtotal;
  const eligible = rows.filter((r) => !r.invalid);
  const placedCount = eligible.filter((r) => r.counted).length;
  const total = cm2(sub('INDOOR') + sub('CIRCULATION'));
  // What the overlaps took off the total (the open areas are not in it).
  const deducted = cm2(rows.filter((r) => r.counted && r.group !== 'OUTDOOR' && r.group !== 'GARDEN').reduce((sum, r) => sum + r.netArea - r.countedArea, 0));
  return {
    columns: t ? AREA_TABLE_COLUMNS.map((_, i) => t(`area.columns.${i}`)) : AREA_TABLE_COLUMNS,
    groups,
    rows,
    total,
    placedCount,
    roomCount: eligible.length,
    totalLabel: t?.('area.total', { placed: placedCount, rooms: eligible.length }) ?? `Toplam (yerleştirilmiş ${placedCount}/${eligible.length} oda)`,
    notes: [
      t?.('area.outside') ?? 'Açık alan toplama dahil değildir.',
      ...(hasGarden ? [t?.('area.garden') ?? 'Bahçe toplama dahil değildir.'] : []),
      t?.('area.net') ?? 'Her alan taramadan net alandır; brüt alan verilmez.',
      ...(deducted > 0 ? [t?.('area.deduct', { n: deducted.toFixed(2) }) ?? `Üst üste binen alanlar toplamda bir kez sayılmıştır (${commaNumber(deducted)} m² düşüldü).`] : []),
    ],
    notice: t?.('area.notice') ?? PLAN_EXPORT_NOTICE,
    toleranceNote: t?.('area.tolerance') ?? PLAN_EXPORT_TOLERANCE_NOTE,
    areaLabel: t?.('area.netLabel') ?? NET_AREA_LABEL,
  };
}

/** A CSV cell: quoted when it holds `;`, `"` or a line break; text starting with `= + - @` gets a leading apostrophe. */
function cell(value: string, text: boolean): string {
  let v = value.replace(/[\r\n]+/g, ' ');
  if (text && /^[=+\-@\t]/.test(v)) v = `'${v}`;
  return /[;"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * The table as CSV for Excel in a Turkish locale: UTF-8 with a byte order mark, `;` separated, decimal comma, CRLF.
 * Group headings, subtotals, the total and the §8 wording follow the rows.
 */
export function areaTableToCsv(table: AreaTable): string {
  const lines: string[] = [];
  const line = (cells: (string | null)[], textFrom = 0) => lines.push(cells.map((c, i) => cell(c ?? '', i >= textFrom || c === null)).join(';'));
  line([...table.columns]);
  const n = table.columns.length;
  const pad = (a: (string | null)[]) => [...a, ...Array.from({ length: n - a.length }, () => '')];
  const num = (v: number | null) => (v === null ? '' : commaNumber(v, 2));
  for (const g of table.groups) {
    if (g.rows.length === 0) continue;
    line(pad([g.title]));
    for (const r of g.rows) {
      lines.push([
        cell(r.number ?? '', true), cell(r.name, true), cell(r.typeLabel, true), cell(r.levelName, true),
        num(r.netArea), num(r.netHeight), num(r.shortSide), r.below180 === null ? BELOW_UNKNOWN : num(r.below180),
        cell(r.notes.join('; '), true),
      ].join(';'));
      // P3-4: zone sub-rows, informational. The zone name is user text: guarded like a room name, then indented.
      for (const z of r.zoneRows ?? []) {
        const name = /^[=+\-@\t]/.test(z.name) ? `'${z.name}` : z.name;
        lines.push(['', `  – ${name}`, z.typeLabel, '', num(z.area), '', '', '', ''].map((c) => cell(c, true)).join(';'));
      }
    }
    line(pad([`${g.title} ara toplam`, '', '', '', num(g.subtotal)]));
  }
  line(pad([table.totalLabel, '', '', '', num(table.total)]));
  for (const t of [...table.notes, table.areaLabel === NET_AREA_LABEL ? 'Alanlar taramadan net alandır.' : '', table.toleranceNote, table.notice]) {
    if (t) line(pad([t]));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

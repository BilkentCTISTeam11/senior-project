import {
  cleanRing, clipZonesToFloor, ensureCounterClockwise, pointInPolygon, reflexCuts, resolveZones, zonesFromCut,
  type ZoneCut,
} from '@keyif/scene-engine';
import { ZoneRoomTypeSchema, type RoomType, type RoomZone, type Vec2, type ZoneRoomType } from '@keyif/scene-schema';

/**
 * P3-4 S6: zone management on the home plan (pure). The functions work in the ROOM frame, metres, on `RoomDocument.floorPolygon` and
 * `RoomDocument.zones`; the home views convert the pointer from the home frame with `homeToSpace`. Everything the user draws goes
 * through the engine's `resolveZones` (the same check the API runs) before it is offered for saving.
 */

/** The types a zone may have: the room types without TERRACE and GARDEN (the API rejects those two). */
export const ZONE_TYPES: readonly ZoneRoomType[] = ZoneRoomTypeSchema.options;
export const NAME_MAX = 40;
/** m: how close a click must be to a corner, a wall or a zone outline to snap to it. */
export const SNAP_RADIUS = 0.25;
/** A cut shorter than this is a double tap, not a line. */
const MIN_CUT = 0.3;

export type ZoneErrorKey = 'limit' | 'tooSmall' | 'tooNarrow' | 'overlap' | 'outside' | 'shape' | 'name' | 'noCut' | 'invalid';

/** Maps an engine reason (English) to the key of its Turkish text (`homes.zones.error.<key>`). */
export function zoneProblemKey(reason: string): ZoneErrorKey {
  if (/at most \d+ zones/i.test(reason)) return 'limit';
  if (/name/i.test(reason)) return 'name';
  if (/overlap/i.test(reason)) return 'overlap';
  if (/leaves the floor/i.test(reason)) return 'outside';
  if (/at least [\d.]+ m².*wide|wide/i.test(reason)) return 'tooNarrow';
  if (/at least [\d.]+ m²/i.test(reason)) return 'tooSmall';
  if (/not one piece|separated|self|intersect|vertices|simple|duplicate|collinear|degenerate/i.test(reason)) return 'shape';
  return 'invalid';
}

export type ZoneResult = { ok: true; zones: RoomZone[]; added: RoomZone[] } | { ok: false; key: ZoneErrorKey };

export interface SideLabel {
  name: string;
  roomType: ZoneRoomType | null;
}

const resolved = (floor: readonly Vec2[], all: RoomZone[], added: RoomZone[]): ZoneResult => {
  const r = resolveZones(floor, all);
  if (!r.ok) return { ok: false, key: zoneProblemKey(r.reason) };
  return { ok: true, zones: r.zones, added: r.zones.slice(r.zones.length - added.length) };
};

const label = (side: SideLabel | undefined): SideLabel | undefined => {
  const name = side?.name.trim();
  return side && name ? { name, roomType: side.roomType } : undefined;
};

/**
 * "Çizgiyle böl": the zones of one cut (`zonesFromCut`, `source` USER) appended to the existing ones. `left` is the side where
 * cross(b - a, p - a) > 0. A side without a name stays the room itself; a side whose type is the room's own type also stays the room
 * (the engine's one-zone outcome). The full set is resolved and validated; the zone ids of the existing zones are kept as they are.
 */
export function cutToZones(input: {
  floor: readonly Vec2[];
  existing: readonly RoomZone[];
  cut: ZoneCut;
  left?: SideLabel;
  right?: SideLabel;
  spaceRoomType: RoomType | null;
}): ZoneResult {
  const { floor, existing, cut } = input;
  if (Math.hypot(cut.b[0] - cut.a[0], cut.b[1] - cut.a[1]) < MIN_CUT) return { ok: false, key: 'noCut' };
  const left = label(input.left), right = label(input.right);
  if ([left, right].some((l) => l && l.name.length > NAME_MAX)) return { ok: false, key: 'name' };
  if (!left && !right) return { ok: false, key: 'name' };
  const made = zonesFromCut(floor, cut, { ...(left ? { left } : {}), ...(right ? { right } : {}) }, input.spaceRoomType, 'USER');
  if (made.length === 0) return { ok: false, key: 'noCut' };
  if (existing.some((z) => made.some((m) => m.id === z.id))) return { ok: false, key: 'overlap' };
  return resolved(floor, [...existing, ...made], made);
}

/** A fresh id for a drawn zone (the DTO takes 1-64 characters of [A-Za-z0-9_-]). */
export function newZoneId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).slice(2, 14);
  return `zp_${random}`;
}

/**
 * "Alan çiz": the clicked corners as one zone. The outline is cleaned (one simple piece, else 'shape'), made counter-clockwise and
 * clipped to the floor (`clipZonesToFloor`: the largest piece inside stays); what is left must pass the same rules as any zone,
 * together with the existing ones (no overlap, at most 8, at least 2 m² and 1.2 m wide).
 */
export function polygonToZones(input: {
  floor: readonly Vec2[];
  existing: readonly RoomZone[];
  points: readonly Vec2[];
  label: SideLabel;
  id?: string;
}): ZoneResult {
  const { floor, existing } = input;
  const name = input.label.name.trim();
  if (name.length < 1 || name.length > NAME_MAX) return { ok: false, key: 'name' };
  if (input.points.length < 3) return { ok: false, key: 'shape' };
  const ring = cleanRing(input.points);
  if (!ring || ring.length < 3) return { ok: false, key: 'shape' };
  const zone: RoomZone = { id: input.id ?? newZoneId(), name, roomType: input.label.roomType, polygon: ensureCounterClockwise(ring), source: 'USER' };
  const clipped = clipZonesToFloor(floor, [zone]);
  const piece = clipped.zones[0];
  if (!piece) return { ok: false, key: 'tooSmall' };
  if (existing.some((z) => z.id === piece.id)) return { ok: false, key: 'overlap' };
  return resolved(floor, [...existing, piece], [piece]);
}

/** Rename and/or retype: nothing else of the zone changes (id, polygon, split and source stay, `zm_` zones included). */
export function updateZone(zones: readonly RoomZone[], id: string, patch: { name?: string; roomType?: ZoneRoomType | null }, floor: readonly Vec2[]): ZoneResult {
  const next = zones.map((z) => (z.id === id ? { ...z, ...(patch.name !== undefined ? { name: patch.name.trim() } : {}), ...(patch.roomType !== undefined ? { roomType: patch.roomType } : {}) } : z));
  const target = next.find((z) => z.id === id);
  if (!target || target.name.length < 1 || target.name.length > NAME_MAX) return { ok: false, key: 'name' };
  return resolved(floor, next, []);
}

/** Deletes one zone (any source). Later `split` zones were derived minus the earlier ones: they are derived again by the full resolve. */
export function deleteZone(zones: readonly RoomZone[], id: string, floor: readonly Vec2[]): ZoneResult {
  return resolved(floor, zones.filter((z) => z.id !== id), []);
}

const stored = (z: RoomZone) => ({ id: z.id, name: z.name, roomType: z.roomType, polygon: z.polygon, ...(z.split ? { split: { a: z.split.a, b: z.split.b, side: z.split.side } } : {}), source: z.source });

/** The PATCH body: stored zone keys only (never a drawn extra), `split` left out when there is none (null is rejected). */
export function zonesBody(zones: readonly RoomZone[], baseUpdatedAt: string): { zones: RoomZone[]; baseUpdatedAt: string } {
  return {
    zones: zones.map(stored),
    baseUpdatedAt,
  };
}


/** True when the two zone lists are the same (the stored list against the one the home view showed; absent = none, key order ignored). */
export const sameZones = (a: readonly RoomZone[] | undefined, b: readonly RoomZone[] | undefined): boolean => JSON.stringify((a ?? []).map(stored)) === JSON.stringify((b ?? []).map(stored));

const near = (p: Vec2, q: Vec2) => Math.hypot(p[0] - q[0], p[1] - q[1]);
function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b[0] - a[0], dz = b[1] - a[1], len2 = dx * dx + dz * dz;
  const k = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2)) : 0;
  return [a[0] + k * dx, a[1] + k * dz];
}

export interface Snapped {
  point: Vec2;
  /** 'cut': the end of a suggested cut; 'corner': a corner of the room or a zone; 'wall': on a wall or a zone outline; 'free': not snapped. */
  kind: 'cut' | 'corner' | 'wall' | 'free';
}

/** The suggested cuts of a room (reflex corners), room frame. */
export const suggestedCuts = (floor: readonly Vec2[]): ZoneCut[] => {
  try {
    return reflexCuts(floor);
  } catch {
    return [];
  }
};

/**
 * Snaps a point (room frame) to, in this order: the ends of a suggested cut, a corner of the room or of a zone, the nearest point on a
 * wall or a zone outline, each within `radius`. A free point is accepted inside the room only (`allowOutside` for the area tool,
 * whose outline is clipped to the room afterwards); otherwise null.
 */
export function snapZonePoint(
  floor: readonly Vec2[], zones: readonly RoomZone[], cuts: readonly ZoneCut[], p: Vec2, opts: { allowOutside?: boolean; radius?: number } = {},
): Snapped | null {
  const radius = opts.radius ?? SNAP_RADIUS;
  const rings: (readonly Vec2[])[] = [floor, ...zones.map((z) => z.polygon)];
  const best = (candidates: Vec2[]): Vec2 | null => candidates.filter((c) => near(p, c) <= radius).sort((x, y) => near(p, x) - near(p, y))[0] ?? null;
  const cutEnd = best(cuts.flatMap((c) => [c.a, c.b]));
  if (cutEnd) return { point: cutEnd, kind: 'cut' };
  const corner = best(rings.flat());
  if (corner) return { point: corner, kind: 'corner' };
  const onEdges = rings.flatMap((ring) => ring.map((a, i) => closestOnSegment(p, a, ring[(i + 1) % ring.length]!)));
  const wall = best(onEdges);
  if (wall) return { point: wall, kind: 'wall' };
  if (opts.allowOutside || pointInPolygon(p, floor)) return { point: p, kind: 'free' };
  return null;
}

import pc from 'polygon-clipping';
import type { AreaSplit, RoomDocument, RoomType, RoomZone, Vec2, ZoneRoomType } from '@keyif/scene-schema';
import { deriveSplitRegion } from './ceilingSplit';
import { distanceToBoundary } from './geometry';
import { differenceMulti, multiArea, offsetMulti, offsetRing, unionMulti, type MultiPoly2 } from './offsetRing';
import { ensureCounterClockwise, minAreaRect, pointInPolygon, polygonArea, validatePolygon } from './polygon';
import { roomNetArea, structureFootprintArea } from './roomNetArea';
import { polygonIntersectionArea } from './stairOverlap';

/**
 * P3-4 S1: zones of an open-plan room (`RoomDocument.zones`), pure. A zone is a labelled sub-polygon of the one room; zones
 * need not tile the floor, the uncovered remainder belongs to the space itself. Polygons are in the room frame, metres.
 */
export const ZONE_LIMITS = {
  maxZones: 8,
  maxVertices: 32,
  /** m² */
  minArea: 2,
  /** m: the short side of the zone's minimum-area bounding rectangle. */
  minWidth: 1.2,
  /** m²: two zones may overlap by this much (1 cm²) before they conflict. */
  overlapTolerance: 1e-4,
  /** m: a zone may leave the floor by this much. */
  insideTolerance: 0.01,
} as const;

/** What a proposed cut must leave on both sides (provisional, see P3-4 §4). */
export const ZONE_THRESHOLDS = { cutMinArea: 4, cutMinWidth: 1.8 } as const;

export type ZonesResult =
  | { ok: true; zones: RoomZone[] }
  | { ok: false; code: 'ZONES_INVALID'; reason: string; index: number };

/** A straight cut across a room: the line through `a` and `b`, cut along its interior run only (`deriveSplitRegion`). */
export interface ZoneCut {
  a: Vec2;
  b: Vec2;
}
export interface ZoneLabel {
  name: string;
  roomType: ZoneRoomType | null;
}
export interface ZoneAreaRow {
  id: string;
  name: string;
  roomType: RoomType | null;
  /** Net m²: the zone polygon minus the structure footprints standing in it. */
  area: number;
}

/**
 * Tolerances. Rounding polygons to mm moves a vertex by up to 0.7 mm, which leaves slivers along edges that are not on the
 * grid (a rotated room): a piece or an overlap thinner than `SLIVER_BAND` (2 mm) is rounding noise, whatever its length.
 * A point within 1 mm of an edge is on it.
 */
const SLIVER_BAND = 0.002;
const OUTSIDE_AREA = 1e-6;
const BOUNDARY = 1e-3;
const SIZE_EPS = 1e-6;

const roundMm = (v: number) => Math.round(v * 1000) / 1000;
const roundRing = (ring: readonly Vec2[]): Vec2[] => ring.map(([x, z]) => [roundMm(x), roundMm(z)] as Vec2);
/** Rounds to mm, merges corners closer than a sliver band and drops spikes. Null when the result is not one simple piece. */
export function cleanRing(ring: readonly Vec2[]): Vec2[] | null {
  const pts: Vec2[] = [];
  for (const p of roundRing(ring)) {
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= SLIVER_BAND) pts.push(p);
  }
  while (pts.length > 1 && Math.hypot(pts[0]![0] - pts[pts.length - 1]![0], pts[0]![1] - pts[pts.length - 1]![1]) < SLIVER_BAND) pts.pop();
  try {
    const cleaned = unionMulti([[[pts]]]);
    return cleaned.length === 1 && cleaned[0]!.length === 1 ? cleaned[0]![0]! : null;
  } catch {
    return null;
  }
}
/** `mp` without the parts thinner than a sliver (a morphological opening): pieces and spikes made by the rounding vanish. */
export const opened = (mp: MultiPoly2): MultiPoly2 => offsetMulti(offsetMulti(mp, -SLIVER_BAND / 2), SLIVER_BAND / 2);
/** Area shared by two polygons beyond rounding slivers: the overlap of the two polygons shrunk by half the band each. */
export function zoneOverlapArea(a: readonly Vec2[], b: readonly Vec2[]): number {
  const raw = polygonIntersectionArea(a, b);
  if (raw <= ZONE_LIMITS.overlapTolerance) return raw;
  try {
    const sa = offsetRing(a, -SLIVER_BAND / 2);
    const sb = offsetRing(b, -SLIVER_BAND / 2);
    return sa.length === 0 || sb.length === 0 ? 0 : multiArea(pc.intersection(sa, sb));
  } catch {
    return raw;
  }
}
const within = (p: Vec2, polygon: readonly Vec2[]) => pointInPolygon(p, polygon) || distanceToBoundary(p, polygon) <= BOUNDARY;

/** The part of `polygon` outside the floor grown by the inside tolerance has no area. Falls back to the vertices if clipping fails. */
function insideFloor(floor: readonly Vec2[], polygon: readonly Vec2[]): boolean {
  try {
    return multiArea(differenceMulti([[polygon.map((p) => [p[0], p[1]] as Vec2)]], offsetRing(floor, ZONE_LIMITS.insideTolerance))) <= OUTSIDE_AREA;
  } catch {
    return polygon.every((p) => within(p, floor));
  }
}

/** The first rule a (rounded, counter-clockwise) zone polygon breaks on its own, or null. */
function polygonProblem(floor: readonly Vec2[], polygon: readonly Vec2[]): string | null {
  if (polygon.length < 3 || polygon.length > ZONE_LIMITS.maxVertices) return `A zone needs 3 to ${ZONE_LIMITS.maxVertices} vertices.`;
  const issue = validatePolygon(polygon)[0];
  if (issue) return issue.message;
  if (!insideFloor(floor, polygon)) return 'The zone leaves the floor.';
  if (polygonArea(polygon) < ZONE_LIMITS.minArea - SIZE_EPS) return `A zone must be at least ${ZONE_LIMITS.minArea} m².`;
  if (minAreaRect(polygon).width < ZONE_LIMITS.minWidth - SIZE_EPS) return `A zone must be at least ${ZONE_LIMITS.minWidth} m wide.`;
  return null;
}

/**
 * Checks the zones of one room and returns them normalised: names trimmed, polygons rounded to mm and counter-clockwise.
 * Rules: at most 8 zones, unique ids, name 1..40, each polygon simple with 3..32 vertices, inside the floor (1 cm), at
 * least 2 m² and 1.2 m wide, no two overlapping by more than 1 cm². `index` is the zone that broke the rule.
 */
export function validateZones(floorPolygon: readonly Vec2[], zones: readonly RoomZone[]): ZonesResult {
  const fail = (index: number, reason: string): ZonesResult => ({ ok: false, code: 'ZONES_INVALID', reason, index });
  if (zones.length > ZONE_LIMITS.maxZones) return fail(ZONE_LIMITS.maxZones, `At most ${ZONE_LIMITS.maxZones} zones.`);
  const out: RoomZone[] = [];
  const ids = new Set<string>();
  for (const [index, zone] of zones.entries()) {
    const name = zone.name.trim();
    if (name.length < 1 || name.length > 40) return fail(index, 'A zone name needs 1 to 40 characters.');
    if (ids.has(zone.id)) return fail(index, 'Zone ids must be unique.');
    ids.add(zone.id);
    const polygon = ensureCounterClockwise(roundRing(zone.polygon));
    const problem = polygonProblem(floorPolygon, polygon);
    if (problem) return fail(index, problem);
    if (out.some((other) => zoneOverlapArea(other.polygon, polygon) > ZONE_LIMITS.overlapTolerance)) return fail(index, 'Zones overlap.');
    out.push({ ...zone, name, polygon });
  }
  return { ok: true, zones: out };
}

/**
 * The polygon of a `split` zone: the region `deriveSplitRegion` gives on the floor, minus the (mm-rounded) zones before it.
 * It must be one simple piece without holes (rounding slivers are ignored) and comes back rounded to mm.
 */
function derivePolygon(floor: readonly Vec2[], split: AreaSplit, before: readonly RoomZone[]): { polygon: Vec2[] } | { reason: string } {
  const region = deriveSplitRegion(floor, split);
  if (!region.ok) return { reason: region.reason };
  try {
    const pieces = opened(differenceMulti([[region.polygon]], ...before.map((z) => [[roundRing(z.polygon)]])));
    const ring = pieces.length === 1 && pieces[0]!.length === 1 ? cleanRing(pieces[0]![0]!) : null;
    return ring ? { polygon: ring } : { reason: 'The zone is not one piece without holes.' };
  } catch {
    return { reason: 'The zone could not be separated from the zones before it.' };
  }
}

/**
 * The zones with their final polygons: a zone with a `split` gets the region of its line on the floor minus the zones
 * before it in the array (client polygons of split zones are not trusted); free polygons are kept. The result is validated.
 */
export function resolveZones(floorPolygon: readonly Vec2[], zones: readonly RoomZone[]): ZonesResult {
  const resolved: RoomZone[] = [];
  for (const [index, zone] of zones.entries()) {
    if (!zone.split) {
      resolved.push(zone);
      continue;
    }
    const derived = derivePolygon(floorPolygon, zone.split, resolved);
    if (!('polygon' in derived)) return { ok: false, code: 'ZONES_INVALID', reason: derived.reason, index };
    resolved.push({ ...zone, polygon: derived.polygon });
  }
  return validateZones(floorPolygon, resolved);
}

/** The id of the first zone (array order) that contains the point, boundary included (1 mm); null for the remainder or outside the floor. */
export function zoneAt(floorPolygon: readonly Vec2[], zones: readonly RoomZone[], point: Vec2): string | null {
  if (!within(point, floorPolygon)) return null;
  return zones.find((z) => within(point, z.polygon))?.id ?? null;
}

/** pc.intersection on open rings; the pieces of `polygon` inside `floor`. Falls back to `polygon` itself when clipping fails. */
function insideFloorPieces(floor: readonly Vec2[], polygon: readonly Vec2[]): MultiPoly2 {
  try {
    return pc.intersection([floor as Vec2[]], [polygon as Vec2[]]).map((piece) => piece.map((r) => r.slice(0, -1) as Vec2[]));
  } catch {
    return [[polygon as Vec2[]]];
  }
}

/**
 * P3-8c net areas of the zones and the remainder, m². A zone's area is where `zoneAt` answers that zone: its polygon inside
 * the floor and outside the zones before it, minus the structure footprints standing there (`roomNetArea`'s deduction). So
 * the rows are disjoint parts of the floor and `remainder = net - sum of zones` is the rest (never negative).
 */
export function zoneAreas(room: Pick<RoomDocument, 'floorPolygon' | 'structures' | 'zones'>): { zones: ZoneAreaRow[]; remainder: number; net: number } {
  const net = roomNetArea(room.floorPolygon, room.structures, polygonArea(room.floorPolygon));
  const taken: MultiPoly2[] = [];
  const zones = (room.zones ?? []).map((z) => {
    let region = insideFloorPieces(room.floorPolygon, z.polygon);
    try {
      region = differenceMulti(region, ...taken);
    } catch {
      /* keep the overlap rather than lose the zone */
    }
    taken.push([[z.polygon as Vec2[]]]);
    return { id: z.id, name: z.name, roomType: z.roomType, area: Math.max(0, multiArea(region) - structureFootprintArea(region, room.structures)) };
  });
  return { zones, remainder: Math.max(0, net - zones.reduce((s, z) => s + z.area, 0)), net };
}

/** Moves the zones, their outlines and their cut lines by (dx, dz) into another room frame, unrounded like `shiftIntoNewFrame`. */
export function shiftZones(zones: readonly RoomZone[], dx: number, dz: number): RoomZone[] {
  const move = ([x, z]: Vec2): Vec2 => [x + dx, z + dz];
  return zones.map((zone) => ({
    ...zone,
    polygon: zone.polygon.map(move),
    ...(zone.split ? { split: { ...zone.split, a: move(zone.split.a), b: move(zone.split.b) } } : {}),
  }));
}

/** The largest piece of `polygon` inside `floor` (rounded to mm), or null when nothing is left. */
function largestPieceInside(floor: readonly Vec2[], polygon: readonly Vec2[]): Vec2[] | null {
  try {
    const pieces = opened(insideFloorPieces(roundRing(floor), roundRing(polygon))).map((p) => p[0]!);
    pieces.sort((p, q) => polygonArea(q) - polygonArea(p));
    return pieces[0] ? cleanRing(pieces[0]) : null;
  } catch {
    return null;
  }
}

/**
 * A zone set after its floor polygon changed: `split` zones are derived again (minus the zones kept before them), free
 * polygons are intersected with the floor (the largest piece stays), and a zone that then breaks a validation rule is dropped.
 */
export function clipZonesToFloor(floorPolygon: readonly Vec2[], zones: readonly RoomZone[]): { zones: RoomZone[]; dropped: number } {
  let kept: RoomZone[] = [];
  for (const zone of zones) {
    let polygon: Vec2[] | null;
    if (zone.split) {
      const derived = derivePolygon(floorPolygon, zone.split, kept);
      polygon = 'polygon' in derived ? derived.polygon : null;
    } else {
      polygon = largestPieceInside(floorPolygon, zone.polygon);
    }
    const next = polygon ? validateZones(floorPolygon, [...kept, { ...zone, polygon }]) : null;
    if (next?.ok) kept = next.zones;
  }
  return { zones: kept, dropped: zones.length - kept.length };
}

const mmKey = (v: number) => Math.round(v * 1000);

/**
 * Zones from one cut. `left` is the side where cross(b - a, p - a) > 0 (`split.side` 1), `right` the other (-1). A side
 * without a label gets no zone. When a side's `roomType` equals the space's own, that side is the remainder and only the
 * other side becomes a zone (`left` wins when both match). Ids come from the cut and the side, no randomness. `source`
 * says where the labels come from (default 'SECTION'). Polygons are the derived regions, not yet clipped against other
 * zones: run `resolveZones`/`validateZones` on the full set. Returns [] when the cut does not split the floor.
 */
export function zonesFromCut(
  floorPolygon: readonly Vec2[],
  cut: ZoneCut,
  labels: { left?: ZoneLabel; right?: ZoneLabel },
  spaceRoomType: RoomType | null,
  source: RoomZone['source'] = 'SECTION',
): RoomZone[] {
  const ownFunction = (l?: ZoneLabel) => l !== undefined && spaceRoomType !== null && l.roomType === spaceRoomType;
  const remainderSide = ownFunction(labels.left) ? 'left' : ownFunction(labels.right) ? 'right' : null;
  const out: RoomZone[] = [];
  for (const [side, key, tag] of [[1, 'left', 'L'], [-1, 'right', 'R']] as const) {
    const label = labels[key];
    if (!label || key === remainderSide) continue;
    const split: AreaSplit = { a: cut.a, b: cut.b, side };
    const region = deriveSplitRegion(floorPolygon, split);
    if (!region.ok) return [];
    out.push({
      id: `zc_${[...cut.a, ...cut.b].map(mmKey).join('_')}_${tag}`,
      name: label.name,
      roomType: label.roomType,
      polygon: region.polygon,
      split,
      source,
    });
  }
  return out;
}

/** The first point where the ray `origin + t·dir` (t > 0) meets the ring, skipping the two edges at ring vertex `at`. */
function rayHit(ring: readonly Vec2[], at: number, dir: Vec2): Vec2 | null {
  const n = ring.length;
  const o = ring[at]!;
  let best = Infinity;
  for (let j = 0; j < n; j++) {
    if (j === at || j === (at + n - 1) % n) continue;
    const p = ring[j]!;
    const q = ring[(j + 1) % n]!;
    const ex = q[0] - p[0];
    const ez = q[1] - p[1];
    const denom = dir[0] * ez - dir[1] * ex;
    if (Math.abs(denom) < 1e-12 * Math.hypot(dir[0], dir[1]) * Math.hypot(ex, ez)) continue;
    const t = ((p[0] - o[0]) * ez - (p[1] - o[1]) * ex) / denom;
    const u = ((p[0] - o[0]) * dir[1] - (p[1] - o[1]) * dir[0]) / denom;
    if (t > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9 && t < best) best = t;
  }
  return best === Infinity ? null : [o[0] + dir[0] * best, o[1] + dir[1] * best];
}

/** Both parts of the cut are at least `cutMinArea` m² and `cutMinWidth` m wide. */
function cutBigEnough(floor: readonly Vec2[], cut: ZoneCut): boolean {
  return ([1, -1] as const).every((side) => {
    const part = deriveSplitRegion(floor, { ...cut, side });
    return part.ok && polygonArea(part.polygon) >= ZONE_THRESHOLDS.cutMinArea && minAreaRect(part.polygon).width >= ZONE_THRESHOLDS.cutMinWidth - SIZE_EPS;
  });
}

const sameSegment = (c: ZoneCut, d: ZoneCut) => {
  const eq = (p: Vec2, q: Vec2) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6;
  return (eq(c.a, d.a) && eq(c.b, d.b)) || (eq(c.a, d.b) && eq(c.b, d.a));
};

/**
 * Candidate cuts for an L-shaped room: at each reflex vertex both of its edges are extended into the room up to the
 * opposite boundary. A cut stays only when both parts are at least `ZONE_THRESHOLDS.cutMinArea` and `cutMinWidth` wide.
 * `a` is the reflex vertex. Order: by vertex index, the extension of the incoming edge before that of the outgoing one.
 */
export function reflexCuts(floorPolygon: readonly Vec2[]): ZoneCut[] {
  const ring = ensureCounterClockwise(floorPolygon);
  const n = ring.length;
  const cuts: ZoneCut[] = [];
  for (let i = 0; i < n; i++) {
    const p = ring[(i + n - 1) % n]!;
    const v = ring[i]!;
    const q = ring[(i + 1) % n]!;
    const into: Vec2 = [v[0] - p[0], v[1] - p[1]];
    const out: Vec2 = [q[0] - v[0], q[1] - v[1]];
    const turn = into[0] * out[1] - into[1] * out[0];
    if (turn >= -1e-9 * Math.hypot(...into) * Math.hypot(...out)) continue; // convex or straight
    for (const dir of [into, [-out[0], -out[1]] as Vec2]) {
      const b = rayHit(ring, i, dir);
      const cut = b && { a: v, b };
      if (cut && !cuts.some((c) => sameSegment(c, cut)) && cutBigEnough(ring, cut)) cuts.push(cut);
    }
  }
  return cuts;
}

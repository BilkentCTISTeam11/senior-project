/**
 * LV-8 ADR-1 stage 1b: the design layer's pure engine. `resolveDesign` merges a design's `designZones` into a room's
 * facts (ADR §3.1-§3.3, used by `effectiveRoom`); `designLayerIssues` names what the layer cannot do (limits and dropped
 * zones, severity by baseline); `shiftDesignZones` is the frame shift of §6.1; `changedDesignZoneFamilies` is the
 * feature-flag change test (like `changedSkirting`).
 *
 * Rules that hold for every function here: nothing is mutated; a design only ever APPENDS to the room's lists (facts keep their
 * index and id); a zone that cannot apply is dropped from the effective room with a named code and stays in storage.
 */
import {
  DESIGN_ID_PREFIX,
  DESIGN_LIMITS,
  designZoneFamilies,
  designZoneFinish,
  designZoneVertexTotal,
  designZonesBytes,
  isDesignZoneOfKind,
  type CeilingArea,
  type CeilingFrame,
  type CeilingOpening,
  type DesignZone,
  type MaterialRef,
  type RaisedArea,
  type RoomDocument,
  type RoomStructure,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { CEILING_MAX, RAISED_MAX, RAISED_MIN_AREA } from './areaLimits';
import { cachedTriangles, normalizeHoleWinding, overlapPieces, regionTriangles } from './areaRegion';
import { distanceToBoundary } from './geometry';
import { HEADROOM_EPSILON, MIN_HEADROOM } from './headroom';
import { ensureCounterClockwise, pointInPolygon, polygonArea, validatePolygon, wallsOf } from './polygon';
import { areaOutline, raisedRegion } from './raisedAreas';
import { structureCorners } from './structures';

// ───────────────────────────── result types ─────────────────────────────

/** Why a zone (or the layer) cannot apply. WARN when stale, BLOCK when new or changed (see `designLayerIssues`). */
export type DesignIssueCode =
  | 'DESIGN_ZONE_ID_DUPLICATE'
  | 'DESIGN_ZONES_OVER_CAP'
  | 'DESIGN_VERTEX_LIMIT'
  | 'DESIGN_ZONES_TOO_LARGE'
  | 'DESIGN_ZONE_GEOMETRY'
  | 'DESIGN_ZONE_OUTSIDE_ROOM'
  | 'DESIGN_ZONE_OVERLAPS_FACT'
  | 'DESIGN_ZONE_OVERLAPS_ZONE'
  | 'DESIGN_ZONE_ORPHAN'
  | 'DESIGN_FRAME_CONFLICT'
  | 'WALL_ZONE_BLOCKS_OPENING'
  | 'JOINERY_OVER_OPENING'
  | 'DESIGN_CEILING_CONCEPT_CONFLICT'
  | 'DESIGN_ZONE_PRODUCT_UNSUPPORTED';

export interface DesignZoneIssue {
  code: DesignIssueCode;
  /** The zone it concerns; empty for a whole-layer limit. */
  zoneId: string;
  details?: Record<string, string | number>;
}

export interface ResolvedFloorFinish {
  zoneId: string;
  /** Counter-clockwise outline and clockwise holes (normalised). */
  polygon: Vec2[];
  holes: Vec2[][];
  /** Absolute height of the zone's top above the base floor (0 = a finish only). */
  elevation: number;
  finish: MaterialRef;
}
export interface ResolvedCeilingFinish {
  zoneId: string;
  areaIds: string[];
  finish: MaterialRef;
}
export interface ResolvedWallZone {
  zoneId: string;
  wallId: string;
  wallIndex: number;
  from: number;
  to: number;
  /** Metres, clamped to the ceiling height; default full height. */
  top: number;
  finish?: MaterialRef;
  protrusion?: number;
  niche?: number;
}
export interface ResolvedJoinery {
  zoneId: string;
  wallId: string;
  wallIndex: number;
  type: string;
  /** Counter-clockwise footprint in the room frame. */
  footprint: Vec2[];
  baseY: number;
  topY: number;
  finish?: MaterialRef;
}
export interface ResolvedStructureFinish {
  structureId: string;
  material: MaterialRef;
}

/** What the layer contributes beyond the merged room lists; read through `designOf` only. */
export interface ResolvedDesign {
  /** Floor finishes in paint order (later paints over earlier). */
  floorFinishes: readonly ResolvedFloorFinish[];
  ceilingFinishes: readonly ResolvedCeilingFinish[];
  wallZones: readonly ResolvedWallZone[];
  joinery: readonly ResolvedJoinery[];
  /** Schema-level pass-through in stage 1b (8g feeds the hole feed later). */
  ceilingOpenings: readonly CeilingOpening[];
  /** The effective finish of every synthetic structure a design added (`NEW_WALL`). */
  structureFinishes: readonly ResolvedStructureFinish[];
  /** Dropped zones and why. */
  conflicts: readonly DesignZoneIssue[];
}

export const EMPTY_DESIGN: ResolvedDesign = Object.freeze({
  floorFinishes: Object.freeze([]) as readonly ResolvedFloorFinish[],
  ceilingFinishes: Object.freeze([]) as readonly ResolvedCeilingFinish[],
  wallZones: Object.freeze([]) as readonly ResolvedWallZone[],
  joinery: Object.freeze([]) as readonly ResolvedJoinery[],
  ceilingOpenings: Object.freeze([]) as readonly CeilingOpening[],
  structureFinishes: Object.freeze([]) as readonly ResolvedStructureFinish[],
  conflicts: Object.freeze([]) as readonly DesignZoneIssue[],
});

// ───────────────────────────── geometry helpers ─────────────────────────────

/** ADR §3.3: "wholly inside the outline within 1 mm". */
const OUTSIDE_TOLERANCE = 0.001;
/** A wall zone may run to the wall's end within a millimetre. */
const SPAN_TOLERANCE = 0.001;
/** Overlap of a span / box with a scanned opening counts above this length or height (m). */
const OPENING_TOLERANCE = 0.001;

function properCross(a: Vec2, b: Vec2, p: Vec2, q: Vec2): boolean {
  const o = (u: Vec2, v: Vec2, w: Vec2) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  const d1 = o(p, q, a), d2 = o(p, q, b), d3 = o(a, b, p), d4 = o(a, b, q);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

const insideWithin = (p: Vec2, room: readonly Vec2[]): boolean => pointInPolygon(p, room) || distanceToBoundary(p, room) <= OUTSIDE_TOLERANCE;

/**
 * Whether a ring lies wholly inside the room outline, a millimetre of slack allowed (no boolean ops exist, so: every vertex
 * inside or within 1 mm, and no ring edge properly crossing a room edge). An edge that starts or ends on the outline is only
 * checked at its midpoint, so a zone flush against a wall is not refused for rounding.
 */
export function ringInsideRoom(ring: readonly Vec2[], room: readonly Vec2[]): boolean {
  for (const p of ring) if (!insideWithin(p, room)) return false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    if (distanceToBoundary(a, room) <= OUTSIDE_TOLERANCE || distanceToBoundary(b, room) <= OUTSIDE_TOLERANCE) {
      if (!insideWithin([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], room)) return false;
      continue;
    }
    for (let j = 0; j < room.length; j++) if (properCross(a, b, room[j]!, room[(j + 1) % room.length]!)) return false;
  }
  return true;
}

/** A usable ring: three or more distinct vertices, simple, at least 0.01 m². */
const validRing = (ring: readonly Vec2[]): boolean => ring.length >= 3 && validatePolygon(ring).length === 0;

const boxOf = (ring: readonly Vec2[]) => {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
};

const overlapArea = (a: readonly Vec2[][], b: readonly Vec2[][]): number => overlapPieces(a, b).reduce((sum, piece) => sum + polygonArea(piece), 0);

/** `groupId` is display-only and `GROUP_ID_PATTERN` allows 40 characters; a zone id may have 64. */
const groupIdOf = (zoneId: string): string => zoneId.slice(0, 40);

const m = (n: number): number => Math.round(n * 1e6) / 1e6;

// ───────────────────────────── resolve ─────────────────────────────

/**
 * Merges `zones` into `room` (ADR §3.1). Returns a NEW room object (the lists a design does not touch are reused by identity) and
 * the layer data readers need. Never mutates its inputs. With no zones, use `effectiveRoom` (it returns the room itself).
 */
export function resolveDesign(room: RoomDocument, zones: readonly DesignZone[]): { room: RoomDocument; design: ResolvedDesign } {
  const polygon = room.floorPolygon;
  const walls = wallsOf(polygon);
  const wallIndexOf = (wallId: string): number => room.walls?.findIndex((w) => w.id === wallId) ?? -1;
  const conflicts: DesignZoneIssue[] = [];
  const drop = (code: DesignIssueCode, zoneId: string, details?: Record<string, string | number>): void => {
    conflicts.push({ code, zoneId, ...(details ? { details } : {}) });
  };

  const addedRaised: RaisedArea[] = [];
  const raisedRegions: { id: string; tris: Vec2[][] }[] = [];
  const addedCeiling: CeilingArea[] = [];
  const addedStructures: RoomStructure[] = [];
  let frame: CeilingFrame | undefined;
  const floorFinishes: ResolvedFloorFinish[] = [];
  const ceilingFinishes: ResolvedCeilingFinish[] = [];
  const wallZones: ResolvedWallZone[] = [];
  const joinery: ResolvedJoinery[] = [];
  const ceilingOpenings: CeilingOpening[] = [];
  const structureFinishes: ResolvedStructureFinish[] = [];
  const seen = new Set<string>();

  const openingsOn = (wallIndex: number) => room.openings.filter((o) => o.wallIndex === wallIndex);
  const alongOverlaps = (from: number, to: number, o: { offset: number; width: number }): boolean =>
    Math.min(to, o.offset + o.width) - Math.max(from, o.offset) > OPENING_TOLERANCE;

  for (const zone of zones) {
    if (seen.has(zone.id)) {
      drop('DESIGN_ZONE_ID_DUPLICATE', zone.id);
      continue;
    }
    seen.add(zone.id);

    if (isDesignZoneOfKind(zone, 'FLOOR_ZONE')) {
      const outline = ensureCounterClockwise(zone.polygon);
      const holes = normalizeHoleWinding(zone.holes);
      if (!validRing(outline) || holes.some((h) => !validRing(h) || h.some((p) => !pointInPolygon(p, outline)))) {
        drop('DESIGN_ZONE_GEOMETRY', zone.id);
        continue;
      }
      if (!ringInsideRoom(outline, polygon)) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
        continue;
      }
      if (zone.elevation !== undefined) {
        // The room's own rise rules (`validateRaisedAreas`): 0.02-1.00 m, 1.80 m headroom left under the ceiling.
        if (zone.elevation < 0.02 || room.ceilingHeight - zone.elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
          drop('DESIGN_ZONE_GEOMETRY', zone.id, { elevation: zone.elevation, ceilingHeight: room.ceilingHeight });
          continue;
        }
        const tris = regionTriangles({ outline, holes });
        // ADR §3.2 rule 3: facts win. A designed rise overlapping a scanned podium by 0.05 m² or more is refused.
        const fact = room.raisedAreas.find((a) => overlapArea(tris, cachedTriangles(a, () => raisedRegion(a))) >= RAISED_MIN_AREA);
        if (fact) {
          drop('DESIGN_ZONE_OVERLAPS_FACT', zone.id, { areaId: fact.id });
          continue;
        }
        // Not in the ADR: two designed rises at different heights over the same floor are not a level model; the earlier wins.
        const other = raisedRegions.find((r) => overlapArea(tris, r.tris) >= RAISED_MIN_AREA);
        if (other) {
          drop('DESIGN_ZONE_OVERLAPS_ZONE', zone.id, { otherZoneId: other.id });
          continue;
        }
        if (room.raisedAreas.length + addedRaised.length >= RAISED_MAX) {
          drop('DESIGN_ZONES_OVER_CAP', zone.id, { list: 'raisedAreas', limit: RAISED_MAX });
          continue;
        }
        const box = boxOf(outline);
        addedRaised.push({
          id: `${DESIGN_ID_PREFIX}${zone.id}`,
          x: m(box.minX),
          z: m(box.minZ),
          width: m(box.maxX - box.minX),
          depth: m(box.maxZ - box.minZ),
          elevation: zone.elevation,
          polygon: outline,
          ...(holes.length ? { holes } : {}),
          groupId: groupIdOf(zone.id),
        });
        raisedRegions.push({ id: zone.id, tris });
      }
      if (zone.finish) floorFinishes.push({ zoneId: zone.id, polygon: outline, holes, elevation: zone.elevation ?? 0, finish: zone.finish });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'CEILING_PRESET')) {
      const rings = zone.areas.map((a) => areaOutline(a));
      if (rings.some((r) => !ringInsideRoom(r, polygon))) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
        continue;
      }
      if (room.ceilingAreas.length + addedCeiling.length + zone.areas.length > CEILING_MAX) {
        drop('DESIGN_ZONES_OVER_CAP', zone.id, { list: 'ceilingAreas', limit: CEILING_MAX });
        continue;
      }
      // §3.1: the frame applies only if the room has none; the preset's areas still apply when it conflicts.
      if (zone.frame) {
        if (room.ceilingFrame || frame) drop('DESIGN_FRAME_CONFLICT', zone.id);
        else frame = zone.frame;
      }
      const ids: string[] = [];
      zone.areas.forEach((area, n) => {
        const id = `${DESIGN_ID_PREFIX}${zone.id}:${n}`;
        ids.push(id);
        addedCeiling.push({ ...area, id, groupId: groupIdOf(zone.id) });
      });
      if (zone.finish) ceilingFinishes.push({ zoneId: zone.id, areaIds: ids, finish: zone.finish });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'WALL_ZONE')) {
      const wallIndex = wallIndexOf(zone.wallId);
      const wall = walls[wallIndex];
      if (!wall) {
        drop('DESIGN_ZONE_ORPHAN', zone.id, { wallId: zone.wallId });
        continue;
      }
      if (zone.to > wall.length + SPAN_TOLERANCE) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id, { wallId: zone.wallId });
        continue;
      }
      const top = Math.min(zone.top ?? room.ceilingHeight, room.ceilingHeight);
      if (zone.protrusion !== undefined) {
        // §3.3: a lining over a scanned door or window is dropped, never a hole in the facts.
        const blocked = openingsOn(wallIndex).find((o) => alongOverlaps(zone.from, zone.to, o) && Math.min(top, o.sillHeight + o.height) - Math.max(0, o.sillHeight) > OPENING_TOLERANCE);
        if (blocked) {
          drop('WALL_ZONE_BLOCKS_OPENING', zone.id, { openingId: blocked.id });
          continue;
        }
        // A lining that stops short of the ceiling cannot be a floor-to-ceiling structure: it renders (stage 3) but is not a structure.
        if (top >= room.ceilingHeight - OPENING_TOLERANCE) {
          const length = zone.to - zone.from;
          const along = (zone.from + zone.to) / 2;
          addedStructures.push({
            id: `${DESIGN_ID_PREFIX}${zone.id}`,
            kind: 'WALL',
            shape: 'RECT',
            x: m(wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * (zone.protrusion / 2)),
            z: m(wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * (zone.protrusion / 2)),
            width: length,
            depth: zone.protrusion,
            rotationY: Math.atan2(-wall.dir[1], wall.dir[0]),
          });
        }
      }
      wallZones.push({
        zoneId: zone.id,
        wallId: zone.wallId,
        wallIndex,
        from: zone.from,
        to: zone.to,
        top,
        ...(zone.finish ? { finish: zone.finish } : {}),
        ...(zone.protrusion !== undefined ? { protrusion: zone.protrusion } : {}),
        ...(zone.niche !== undefined ? { niche: zone.niche } : {}),
      });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'NEW_WALL')) {
      const structure: RoomStructure = {
        id: `${DESIGN_ID_PREFIX}${zone.id}`,
        kind: 'WALL',
        shape: 'RECT',
        x: zone.x,
        z: zone.z,
        width: zone.width,
        depth: zone.depth,
        rotationY: zone.rotationY,
        ...(zone.drop !== undefined ? { drop: zone.drop } : {}),
      };
      if (!ringInsideRoom(structureCorners(structure), polygon)) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
        continue;
      }
      addedStructures.push(structure);
      if (zone.finish) structureFinishes.push({ structureId: structure.id, material: zone.finish });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'JOINERY')) {
      const wallIndex = wallIndexOf(zone.wallId);
      const wall = walls[wallIndex];
      if (!wall) {
        drop('DESIGN_ZONE_ORPHAN', zone.id, { wallId: zone.wallId });
        continue;
      }
      if (zone.to > wall.length + SPAN_TOLERANCE) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id, { wallId: zone.wallId });
        continue;
      }
      if (zone.baseY + zone.height > room.ceilingHeight + 1e-6) {
        drop('DESIGN_ZONE_GEOMETRY', zone.id, { ceilingHeight: room.ceilingHeight });
        continue;
      }
      const at = (s: number, d: number): Vec2 => [m(wall.start[0] + wall.dir[0] * s + wall.inwardNormal[0] * d), m(wall.start[1] + wall.dir[1] * s + wall.inwardNormal[1] * d)];
      const footprint = [at(zone.from, 0), at(zone.to, 0), at(zone.to, zone.depth), at(zone.from, zone.depth)];
      if (!ringInsideRoom(footprint, polygon)) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
        continue;
      }
      const over = openingsOn(wallIndex).find(
        (o) => alongOverlaps(zone.from, zone.to, o) && Math.min(zone.baseY + zone.height, o.sillHeight + o.height) - Math.max(zone.baseY, o.sillHeight) > OPENING_TOLERANCE,
      );
      if (over) {
        drop('JOINERY_OVER_OPENING', zone.id, { openingId: over.id });
        continue;
      }
      joinery.push({
        zoneId: zone.id,
        wallId: zone.wallId,
        wallIndex,
        type: zone.type,
        footprint,
        baseY: zone.baseY,
        topY: zone.baseY + zone.height,
        ...(zone.finish ? { finish: zone.finish } : {}),
      });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'CEILING_OPENING')) {
      // 8g: schema only. It feeds the hole feed later; nothing in the room changes in stage 1b.
      ceilingOpenings.push(zone);
    }
    // An unknown kind (ADR §5.5) is kept in storage and ignored here.
  }

  // A finish-only zone lying on a designed rise from another zone is drawn at that rise's height.
  const lifted = floorFinishes.map((f) => {
    if (f.elevation !== 0) return f;
    const [t] = regionTriangles({ outline: f.polygon, holes: f.holes });
    if (!t) return f;
    const p: Vec2 = [(t[0]![0] + t[1]![0] + t[2]![0]) / 3, (t[0]![1] + t[1]![1] + t[2]![1]) / 3];
    const rise = addedRaised.find((a) => pointInPolygon(p, a.polygon!));
    return rise ? { ...f, elevation: rise.elevation } : f;
  });
  const merged: RoomDocument = {
    ...room,
    ...(addedRaised.length ? { raisedAreas: [...room.raisedAreas, ...addedRaised] } : {}),
    ...(addedCeiling.length ? { ceilingAreas: [...room.ceilingAreas, ...addedCeiling] } : {}),
    ...(addedStructures.length ? { structures: [...(room.structures ?? []), ...addedStructures] } : {}),
    ...(frame ? { ceilingFrame: frame } : {}),
  };
  return { room: merged, design: { floorFinishes: lifted, ceilingFinishes, wallZones, joinery, ceilingOpenings, structureFinishes, conflicts } };
}

// ───────────────────────────── issues ─────────────────────────────

export interface DesignLayerIssue {
  code: DesignIssueCode;
  /** BLOCK for new or changed content, WARNING for a layer already stored (ADR §3.3 "a rule narrowed since the save only warns"). */
  severity: 'BLOCK' | 'WARNING';
  zoneIds: string[];
  message: string;
  details?: Record<string, string | number>;
}

const MESSAGES: Record<DesignIssueCode, string> = {
  DESIGN_ZONE_ID_DUPLICATE: 'Two design zones share one id.',
  DESIGN_ZONES_OVER_CAP: 'The design holds more zones than allowed.',
  DESIGN_VERTEX_LIMIT: 'The design zones have too many corners in total.',
  DESIGN_ZONES_TOO_LARGE: 'The design zones are too large to save.',
  DESIGN_ZONE_GEOMETRY: 'A design zone has an invalid shape.',
  DESIGN_ZONE_OUTSIDE_ROOM: 'A design zone lies outside the room.',
  DESIGN_ZONE_OVERLAPS_FACT: 'A design cannot change a scanned raised floor.',
  DESIGN_ZONE_OVERLAPS_ZONE: 'Two designed raised floors overlap.',
  DESIGN_ZONE_ORPHAN: 'A design zone belongs to a wall that no longer exists.',
  DESIGN_FRAME_CONFLICT: 'The room already has a ceiling frame; the design frame is ignored.',
  WALL_ZONE_BLOCKS_OPENING: 'A wall lining would cover a door or window.',
  JOINERY_OVER_OPENING: 'Built-in joinery would cover a door or window.',
  DESIGN_CEILING_CONCEPT_CONFLICT: 'Ceiling presets are not available yet.',
  DESIGN_ZONE_PRODUCT_UNSUPPORTED: 'A design zone cannot use a catalogue product yet; choose a colour or a material.',
};

/**
 * Everything wrong with a scene's layer (`resolved` is its `resolveDesign` result under the room): whole-layer limits (`DESIGN_LIMITS`: per-kind counts, total vertices, byte
 * budget, merged caps), the zones `resolveDesign` had to drop, and (Q4 open, ADR §3.2 rule 5) every `CEILING_PRESET`.
 *
 * Severity follows the stored layer (`previous`): a zone that is new or changed since is a BLOCK; a zone identical to the stored one
 * (the room changed under it) or a limit the stored layer already exceeded is a WARNING, so a later room edit never makes a
 * layered design unsaveable. Without `previous` everything is new.
 */
export function designLayerIssues(
  zones: readonly DesignZone[] | undefined,
  resolved: ResolvedDesign,
  previous?: readonly DesignZone[],
): DesignLayerIssue[] {
  if (!zones?.length) return [];
  const before = new Map((previous ?? []).map((z) => [z.id, JSON.stringify(z)] as const));
  const now = new Map(zones.map((z) => [z.id, JSON.stringify(z)] as const));
  const changed = (zoneId: string): boolean => before.get(zoneId) !== now.get(zoneId);
  const out: DesignLayerIssue[] = [];
  const push = (code: DesignIssueCode, severity: 'BLOCK' | 'WARNING', zoneIds: string[], details?: Record<string, string | number>): void => {
    out.push({ code, severity, zoneIds, message: MESSAGES[code], ...(details ? { details } : {}) });
  };
  // Limits: BLOCK only when this layer is over a limit by more than the stored one was.
  const count = (list: readonly DesignZone[] | undefined, kind: string) => (list ?? []).filter((z) => z.kind === kind).length;
  const limit = (code: DesignIssueCode, measure: number, cap: number, prevMeasure: number, details: Record<string, string | number>): void => {
    if (measure > cap) push(code, measure > Math.max(cap, prevMeasure) ? 'BLOCK' : 'WARNING', [], { ...details, count: measure, limit: cap });
  };
  limit('DESIGN_ZONES_OVER_CAP', zones.length, DESIGN_LIMITS.zones, previous?.length ?? 0, { list: 'zones' });
  for (const [kind, key, cap] of [
    ['FLOOR_ZONE', 'floorZones', DESIGN_LIMITS.floorZones],
    ['CEILING_PRESET', 'ceilingPresets', DESIGN_LIMITS.ceilingPresets],
    ['WALL_ZONE', 'wallZones', DESIGN_LIMITS.wallZones],
    ['NEW_WALL', 'newWalls', DESIGN_LIMITS.newWalls],
    ['JOINERY', 'joinery', DESIGN_LIMITS.joinery],
    ['CEILING_OPENING', 'ceilingOpenings', DESIGN_LIMITS.ceilingOpenings],
  ] as const)
    limit('DESIGN_ZONES_OVER_CAP', count(zones, kind), cap, count(previous, kind), { list: key });
  limit('DESIGN_VERTEX_LIMIT', designZoneVertexTotal(zones), DESIGN_LIMITS.vertices, designZoneVertexTotal(previous), {});
  limit('DESIGN_ZONES_TOO_LARGE', designZonesBytes(zones), DESIGN_LIMITS.bytes, designZonesBytes(previous), {});

  for (const conflict of resolved.conflicts) {
    // A frame conflict, an over-cap drop or an orphan caused by a later room edit is stale when the zone itself is unchanged.
    push(conflict.code, previous === undefined || changed(conflict.zoneId) ? 'BLOCK' : 'WARNING', [conflict.zoneId], conflict.details);
  }
  // Zone finish pricing comes with 8e: until then a zone finish may be a key or a free colour, never a product (it would render but never be priced).
  for (const zone of zones)
    if (designZoneFinish(zone)?.productId !== undefined)
      push('DESIGN_ZONE_PRODUCT_UNSUPPORTED', previous === undefined || changed(zone.id) ? 'BLOCK' : 'WARNING', [zone.id]);
  // Q4 (ceilingSystem plus a preset) is undecided, so a preset ships nowhere yet: any new or changed preset is a BLOCK.
  for (const zone of zones)
    if (isDesignZoneOfKind(zone, 'CEILING_PRESET'))
      push('DESIGN_CEILING_CONCEPT_CONFLICT', previous === undefined || changed(zone.id) ? 'BLOCK' : 'WARNING', [zone.id], { reason: 'Q4_OPEN' });
  return out;
}

// ───────────────────────────── change test (feature flags) ─────────────────────────────

/**
 * The feature-flag change test of the three layer families (like `changedSkirting`): true for a family when `after` holds a zone of
 * it that is new or whose content differs from the zone of the same id in `before`. Removal-only edits never count. A pure reorder
 * is NOT a change (per-id comparison, order ignored): it can only repaint stored content, never add any.
 */
export function changedDesignZoneFamilies(
  before: Partial<Pick<SceneDocument, 'designZones'>>,
  after: Partial<Pick<SceneDocument, 'designZones'>>,
): { zones: boolean; walls: boolean; openings: boolean } {
  const was = new Map((before.designZones ?? []).map((z) => [z.id, JSON.stringify(z)] as const));
  const changed = (after.designZones ?? []).filter((z) => was.get(z.id) !== JSON.stringify(z));
  // The order of designed rises is NOT cosmetic: of two overlapping rises the earlier wins, so reordering flips which one applies.
  const rises = (list: Partial<Pick<SceneDocument, 'designZones'>>) =>
    (list.designZones ?? []).filter((z) => isDesignZoneOfKind(z, 'FLOOR_ZONE') && z.elevation !== undefined).map((z) => z.id);
  const was2 = rises(before), now2 = rises(after);
  const common = now2.filter((id) => was2.includes(id));
  const reordered = common.length > 1 && common.join() !== was2.filter((id) => common.includes(id)).join();
  return designZoneFamilies({ designZones: reordered ? [...changed, ...(after.designZones ?? []).filter((z) => common.includes(z.id))] : changed });
}

/** Ids of the `CEILING_PRESET` zones that are new or changed since `before` (the save refuses them while Q4 is open). */
export function changedCeilingPresets(before: Partial<Pick<SceneDocument, 'designZones'>>, after: Partial<Pick<SceneDocument, 'designZones'>>): string[] {
  const was = new Map((before.designZones ?? []).map((z) => [z.id, JSON.stringify(z)] as const));
  return (after.designZones ?? []).filter((z) => isDesignZoneOfKind(z, 'CEILING_PRESET') && was.get(z.id) !== JSON.stringify(z)).map((z) => z.id);
}

// ───────────────────────────── re-anchoring (§6.1) ─────────────────────────────

type Shiftable = { x: number; z: number; polygon?: readonly Vec2[] | undefined; holes?: readonly (readonly Vec2[])[] | undefined; split?: { a: Vec2; b: Vec2 } | undefined; bandSplit?: { first: { a: Vec2; b: Vec2 }; second: { a: Vec2; b: Vec2 } } | undefined; preset?: { params: Record<string, unknown> } | undefined };

const isVec2 = (v: unknown): v is Vec2 => Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number';

/** The same move as the API's `shiftArea` (unrounded): rectangle, polygon, holes, split lines, band lines and the preset anchor. */
function shiftShape<T extends Shiftable>(area: T, dx: number, dz: number): T {
  const move = ([x, z]: Vec2): Vec2 => [x + dx, z + dz];
  const moveLine = <L extends { a: Vec2; b: Vec2 }>(line: L): L => ({ ...line, a: move(line.a), b: move(line.b) });
  const anchor = area.preset?.params.anchor;
  return {
    ...area,
    x: area.x + dx,
    z: area.z + dz,
    ...(area.polygon ? { polygon: area.polygon.map(move) } : {}),
    ...(area.holes ? { holes: area.holes.map((hole) => hole.map(move)) } : {}),
    ...(area.split ? { split: moveLine(area.split) } : {}),
    ...(area.bandSplit ? { bandSplit: { first: moveLine(area.bandSplit.first), second: moveLine(area.bandSplit.second) } } : {}),
    ...(area.preset && isVec2(anchor) ? { preset: { ...area.preset, params: { ...area.preset.params, anchor: move(anchor) } } } : {}),
  };
}

/**
 * ADR §6.1: the layer moved with a room frame shift of (dx, dz) (the room PATCH re-anchors the polygon's minimum corner). Floor zones,
 * ceiling-preset areas (and the preset anchors), new walls and ceiling openings are in the room frame and move; wall zones and joinery
 * hold a wall id plus metres along the wall and need no shift; an unknown kind is returned untouched. Pure; the same array when the
 * shift is zero.
 *
 * NOT WIRED in stage 1b: the room PATCH shifts the room's own lists (raised and ceiling areas) but does not shift scene items, so
 * wiring zones alone would leave them diverging from items (and rooms without a layer must stay byte-identical). Stage 2 wires it
 * (`reconcileDesigns`) together with the items decision of RoomPlan.
 */
export function shiftDesignZones(zones: readonly DesignZone[], dx: number, dz: number): readonly DesignZone[] {
  if (dx === 0 && dz === 0) return zones;
  const move = ([x, z]: Vec2): Vec2 => [x + dx, z + dz];
  return zones.map((zone): DesignZone => {
    if (isDesignZoneOfKind(zone, 'FLOOR_ZONE'))
      return { ...zone, polygon: zone.polygon.map(move), ...(zone.holes ? { holes: zone.holes.map((h) => h.map(move)) } : {}) };
    if (isDesignZoneOfKind(zone, 'CEILING_PRESET')) {
      const anchor = zone.preset.params.anchor;
      return {
        ...zone,
        areas: zone.areas.map((a) => shiftShape(a, dx, dz)),
        ...(isVec2(anchor) ? { preset: { ...zone.preset, params: { ...zone.preset.params, anchor: move(anchor) } } } : {}),
      };
    }
    if (isDesignZoneOfKind(zone, 'NEW_WALL')) return { ...zone, x: zone.x + dx, z: zone.z + dz };
    if (isDesignZoneOfKind(zone, 'CEILING_OPENING')) return { ...zone, x: zone.x + dx, z: zone.z + dz };
    return zone;
  });
}

/** The kinds whose coordinates live in the room frame and therefore move with a frame shift (`shiftDesignZones`). */
export const FRAME_SHIFT_KINDS: ReadonlySet<string> = new Set(['FLOOR_ZONE', 'CEILING_PRESET', 'NEW_WALL', 'CEILING_OPENING']);

/** Kinds of the frame-shifting zones in a RAW stored `designZones` value (no parse: a room PATCH must not depend on the scene schema). */
export function frameShiftZoneKinds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((z) => (z && typeof z === 'object' && typeof (z as { kind?: unknown }).kind === 'string' && FRAME_SHIFT_KINDS.has((z as { kind: string }).kind) ? [(z as { kind: string }).kind] : []));
}

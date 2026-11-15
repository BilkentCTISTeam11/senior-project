/**
 * CV2-04g (S2) — the pure hole feed of one ceiling plane: the plane outline (CCW in (x, z)) plus one circle polygon (CW) per
 * recessed guest, after a clearance check. No triangulation here (the web adapter hands the polygons to three's
 * `ShapeUtils`/earcut) and no three import, so scene-engine stays renderer-free.
 */
import type { RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { frameBands, frameOpenOf, frameProfileGeometry } from './frameProfile';
import { distancePointToSegment } from './geometry';
import { designOf, type DesignRoom } from './effectiveRoom';
import { itemDims } from './itemDims';
import { ensureCounterClockwise, pointInPolygon, signedArea } from './polygon';
import { areaOutline } from './raisedAreas';
import { ceilingAreaRegion, hasCeilingHoles } from './ceilingRings';
import { isCeilingRecessGuest } from './recessPlacement';
import { ceilingRecessCutouts, ceilingRecessModelOf, type CeilingPlaneKey } from './recessCeiling';
import type { ProductDims } from './validation';

/**
 * Segments of one hole circle. 32 by default; the 64-hole benchmark (CV2-04g §5.1) falls back to 16 if the adapter misses 20 ms
 * (one place, so the fallback is a one-line change).
 */
export const RECESS_HOLE_SEGMENTS = 32;

/** A hole must stay at least this far from an edge and from another hole, metres (touching counts as failing). */
export const RECESS_HOLE_CLEARANCE = 1e-6;

export interface CeilingHolePlane {
  /** The plane's outer outline, any winding (returned CCW). */
  outline: readonly Vec2[];
  /** Fixed openings of the plane that holes may not touch (the frame band's open centre), any winding (returned CW). */
  innerHoles?: readonly (readonly Vec2[])[];
}

export interface CeilingHoleCircle {
  guestId: string;
  cx: number;
  cz: number;
  /** Hole radius `r` (ring radius minus the flange lip), metres. */
  radius: number;
}

export type CeilingHoleDropReason = 'invalid' | 'outside' | 'edge' | 'overlap';

export interface CeilingHolePolygons {
  /** The outline, CCW. */
  outline: Vec2[];
  /** The plane's fixed openings, CW. */
  innerHoles: Vec2[][];
  /**
   * One polygon (CW, `segments` vertices on the circle) per accepted guest, ascending guest id. LV-8g: a skylight is a hole of the `flat` plane
   * too (`openingId` set, `guestId` empty), after the guests, in zone order; recess-only entries carry no `openingId` key at all.
   */
  holes: { guestId: string; polygon: Vec2[]; openingId?: string }[];
  /** Guests that failed the clearance check and are drawn uncut, with the reason. */
  dropped: { guestId: string; reason: CeilingHoleDropReason }[];
}

/** CW polygon of `segments` vertices on the circle (x, z), starting at angle 0. */
export function holeCirclePolygon(
  cx: number,
  cz: number,
  radius: number,
  segments: number = RECESS_HOLE_SEGMENTS,
): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < segments; i++) {
    // Decreasing angle gives clockwise winding in (x, z) (signed area negative).
    const a = -(i / segments) * Math.PI * 2;
    out.push([cx + Math.cos(a) * radius, cz + Math.sin(a) * radius]);
  }
  return out;
}

const minEdgeDistance = (c: Vec2, polygon: readonly Vec2[]): number => {
  let d = Infinity;
  for (let i = 0; i < polygon.length; i++)
    d = Math.min(d, distancePointToSegment(c, polygon[i]!, polygon[(i + 1) % polygon.length]!));
  return d;
};

const ensureClockwise = (polygon: readonly Vec2[]): Vec2[] =>
  signedArea(polygon) > 0 ? [...polygon].reverse() : [...polygon];

/**
 * The outline and hole polygons of one plane. A guest is dropped (and reported) when its circle is not finite, lies outside
 * the outline or inside an inner opening, touches an edge, or touches another accepted hole. Ties between two touching holes
 * are decided by ascending guest id (the lower id keeps its hole), so the result never depends on input order.
 */
export function ceilingHolePolygons(
  plane: CeilingHolePlane,
  circles: readonly CeilingHoleCircle[],
  segments: number = RECESS_HOLE_SEGMENTS,
): CeilingHolePolygons {
  const outline = ensureCounterClockwise(plane.outline);
  const innerHoles = (plane.innerHoles ?? []).map(ensureClockwise);
  const holes: CeilingHolePolygons['holes'] = [];
  const dropped: CeilingHolePolygons['dropped'] = [];
  const accepted: CeilingHoleCircle[] = [];
  const sorted = [...circles].sort((a, b) =>
    a.guestId < b.guestId ? -1 : a.guestId > b.guestId ? 1 : 0,
  );
  for (const circle of sorted) {
    const { guestId, cx, cz, radius } = circle;
    const drop = (reason: CeilingHoleDropReason) => dropped.push({ guestId, reason });
    if (!Number.isFinite(cx) || !Number.isFinite(cz) || !(Number.isFinite(radius) && radius > 0))
      drop('invalid');
    else if (
      !pointInPolygon([cx, cz], outline) ||
      innerHoles.some((h) => pointInPolygon([cx, cz], h))
    )
      drop('outside');
    else if (
      minEdgeDistance([cx, cz], outline) < radius + RECESS_HOLE_CLEARANCE ||
      innerHoles.some((h) => minEdgeDistance([cx, cz], h) < radius + RECESS_HOLE_CLEARANCE)
    )
      drop('edge');
    else if (
      accepted.some(
        (o) => Math.hypot(o.cx - cx, o.cz - cz) < o.radius + radius + RECESS_HOLE_CLEARANCE,
      )
    )
      drop('overlap');
    else {
      accepted.push(circle);
      holes.push({ guestId, polygon: holeCirclePolygon(cx, cz, radius, segments) });
    }
  }
  return { outline, innerHoles, holes, dropped };
}

type HoleRoom = Pick<
  RoomDocument,
  'ceilingHeight' | 'ceilingAreas' | 'floorPolygon' | 'ceilingFrame'
>;

/** One plane that carries holes: where it is drawn (`planeY`) and what to cut. */
export interface CeilingHolePlane2D extends CeilingHolePolygons {
  planeKey: CeilingPlaneKey;
  planeY: number;
}

/**
 * LV-8g (spec §4.2.1): the skylights of a room as polygon holes (CW) of the `flat` plane, in zone order. Independent of the recess early
 * return of `ceilingHolePlanes`. Reads `designOf`, so it needs the effective room; a raw room (or a room without openings) gives `[]`.
 */
export function ceilingOpeningHoles(room: HoleRoom): { openingId: string; polygon: Vec2[] }[] {
  return designOf(room as DesignRoom).ceilingOpenings.map((o) => ({ openingId: o.id, polygon: ensureClockwise(o.polygon) }));
}

/**
 * The holes of every ceiling plane of a room, for the renderer (CV2-04g §5.1). Only guests whose own geometry is supported
 * ({@link ceilingRecessCutouts}) and that are not in `exclude` cut a hole: the caller passes the dragged guest (holes are
 * frozen during a drag) and every guest with a BLOCK of its own (an invalid circle is drawn uncut, its issue shows). The hole
 * belongs to the plane at its centre; the flat plane above a drop is never cut. Planes without a hole are absent from the
 * result; a guest dropped by the clearance check is reported in that plane's `dropped`.
 *
 * LV-8g: the room's skylights (`ceilingOpeningHoles`) are holes of the `flat` plane too, merged with the guests' circles through the same
 * path. A guest whose circle touches a skylight is dropped (it is a validation BLOCK anyway), so the cut never depends on input order.
 * A room without a skylight returns exactly what it returned before.
 */
export function ceilingHolePlanes(
  room: HoleRoom,
  scene: Pick<SceneDocument, 'items'>,
  dimsById: ReadonlyMap<string, ProductDims>,
  options: { exclude?: ReadonlySet<string>; segments?: number } = {},
): Map<CeilingPlaneKey, CeilingHolePlane2D> {
  const out = new Map<CeilingPlaneKey, CeilingHolePlane2D>();
  const skylights = ceilingOpeningHoles(room);
  const openingEntries = skylights.map((h) => ({ guestId: '', polygon: h.polygon, openingId: h.openingId }));
  // The common case (no recessed ceiling guest, no skylight) costs one filter and builds no model.
  const hasGuests = scene.items.some((i) => i.anchor === 'CEILING' && isCeilingRecessGuest(itemDims(i, dimsById)));
  if (!hasGuests && !skylights.length) return out;
  if (hasGuests) {
    const model = ceilingRecessModelOf(room);
    const exclude = options.exclude;
    for (const [planeKey, { cutouts }] of ceilingRecessCutouts(room, scene, dimsById, model)) {
      const circles = cutouts
        .filter((c) => !exclude?.has(c.guestId))
        .map((c) => ({ guestId: c.guestId, cx: c.cx, cz: c.cz, radius: c.holeRadius }));
      if (!circles.length) continue;
      let plane: CeilingHolePlane;
      if (planeKey === 'flat') plane = { outline: room.floorPolygon, ...(skylights.length ? { innerHoles: skylights.map((h) => h.polygon) } : {}) };
      else if (planeKey === 'frame') {
        const open = room.ceilingFrame ? frameOpenOf(room.floorPolygon, room.ceilingFrame) : null;
        plane = { outline: room.floorPolygon, innerHoles: open ? [open] : [] };
      } else if (planeKey.startsWith('frame:')) {
        // LV-8d: band k of a frame profile: ring k - 1 outside, ring k as the fixed opening (the next band and the open centre).
        const geo = room.ceilingFrame ? frameProfileGeometry(room.floorPolygon, room.ceilingFrame) : null;
        const band = geo?.ok ? frameBands(geo).find((b) => b.k === Number(planeKey.slice('frame:'.length))) : undefined;
        if (!band) continue;
        plane = { outline: band.outer, innerHoles: [band.inner] };
      } else {
        const area = room.ceilingAreas[Number(planeKey.slice('area:'.length))];
        if (!area) continue;
        // LV-8a: the true outline (a band or free polygon), not its bounding rectangle. LV-8b: a ring's holes are inner openings.
        plane = { outline: areaOutline(area), innerHoles: hasCeilingHoles(area) ? ceilingAreaRegion(area).holes : [] };
      }
      const polygons = ceilingHolePolygons(plane, circles, options.segments);
      if (planeKey === 'flat' && skylights.length) {
        // The skylights went in as fixed inner openings so a touching guest is dropped; they are reported as holes (`openingId`), not as innerHoles.
        out.set(planeKey, { ...polygons, innerHoles: [], holes: [...polygons.holes, ...openingEntries], planeKey, planeY: cutouts[0]!.planeY });
      } else if (polygons.holes.length || polygons.dropped.length)
        out.set(planeKey, { ...polygons, planeKey, planeY: cutouts[0]!.planeY });
    }
  }
  if (skylights.length && !out.has('flat'))
    out.set('flat', { outline: ensureCounterClockwise(room.floorPolygon), innerHoles: [], holes: openingEntries, dropped: [], planeKey: 'flat', planeY: room.ceilingHeight });
  return out;
}

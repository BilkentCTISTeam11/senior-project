/**
 * CV2-04g (S1) — the room ceiling as a virtual recess host. Pure and gate-free: while `RECESS_ENABLED` is off the API/web
 * hand the engine `resolvedRecessDepth = 0`, so no item is a ceiling recess guest and nothing here is reached.
 *
 * The ceiling is not a placed item. It is described by the room: one flat plane at `ceilingHeight`, each dropped
 * `ceilingAreas` rectangle, and the `ceilingFrame` band. {@link ceilingRecessHostAt} resolves the plane under a point with
 * exactly the precedence of `ceilingElevationAt` (the lowest of the areas containing the point, boundaries inclusive, and the
 * frame band; else flat), and lists the boundary segments of that plane's region (the room walls plus every area/frame edge
 * piece that borders a different plane). A recessed circle is valid only when it lies in one plane with a margin to all of
 * them. No new IssueCode: the BLOCKs are `ANCHOR_SURFACE` with the 09a2 `details.reason` vocabulary.
 */
import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { areaSlabThickness } from './ceilingAreas';
import { ceilingAreaRings, pointUnderCeilingArea } from './ceilingRings';
import { ceilingFaces, faceContains, faceHeightAt } from './ceilingSurface';
import { frameBands, frameMaxDrop, frameOpenOf, frameProfileGeometry, hasFrameEffect, hasFrameProfile, type FrameBand } from './frameProfile';
import { effectiveLayers, railLayerStandoff, railMount } from './curtainRails';
import { CEILING_EDGE_THICKNESS } from './extrude';
import { distancePointToSegment, footprintCorners, placedItemRotationY } from './geometry';
import { itemDims } from './itemDims';
import { ensureCounterClockwise, pointInPolygon, wallsOf } from './polygon';
import {
  RECESS_CEILING_MAX_HOLES,
  RECESS_CIRCLE_LIP,
  RECESS_CIRCLE_MIN_CUTOUT,
  RECESS_CLEARANCE,
  RECESS_MARGIN,
  RECESS_NUMERIC_EPSILON,
  RECESS_OVERLAP_EPSILON,
  isCeilingRecessGuest,
  isRecessGuest,
} from './recessPlacement';
import type { PlacedEntry, PlacementIssue, ProductDims } from './validation';

type CeilingRoom = Pick<
  RoomDocument,
  'ceilingHeight' | 'ceilingAreas' | 'floorPolygon' | 'ceilingFrame'
>;
type Segment = readonly [Vec2, Vec2];

/**
 * Plane key: `flat`, `frame`, or `area:<index in room.ceilingAreas>`. LV-8d: a frame with a profile has one plane per band,
 * `frame:<k>` (k = the band's entry index, see `frameProfile.ts`); the legacy key `frame` stays for a frame without a profile and
 * for a profile that cannot be used (the flat fallback band).
 */
export type CeilingPlaneKey = string;

export interface CeilingRecessHost {
  planeKey: CeilingPlaneKey;
  /** Height of the plane above the floor, metres (equals `ceilingElevationAt` at the query point). */
  planeY: number;
  /** Room walls plus the area/frame edge pieces bordering a different plane, for this plane. */
  regionSegments: readonly Segment[];
}

/** Sampling offset used to ask which plane lies on each side of an edge piece, metres. */
const SIDE_EPSILON = 1e-5;

/** The ceiling of one room as planes and boundary segments; build once with {@link ceilingRecessModelOf}. */
export interface CeilingRecessModel {
  room: CeilingRoom;
  polygon: Vec2[];
  open: Vec2[] | null;
  /** LV-8d: the bands of a frame with a usable profile (`frame:k` planes); `null` for every other room. */
  bands: FrameBand[] | null;
  planeY: Map<CeilingPlaneKey, number>;
  segments: Map<CeilingPlaneKey, Segment[]>;
  /** LV-8d-3: the planes that are thin slabs (a valid area `thickness`, a cove lip band): a recessed spot is refused there. */
  slabPlanes: ReadonlySet<CeilingPlaneKey>;
}

/** The edges of an area's outline: its free outline or step region (LV-5c) when it has one, else its rectangle. */
function areaEdges(area: CeilingRoom['ceilingAreas'][number]): Segment[] {
  // LV-8b: a ring's hole edges are plane boundaries too (a recess must keep its margin from them).
  return ceilingAreaRings(area).flatMap((c) => c.map((p, i) => [p, c[(i + 1) % c.length]!] as const));
}

/**
 * Same rule as `ceilingElevationAt` for a room without ceiling transitions (merge with LV-5e-m1b): the LOWEST of the areas
 * containing the point and the frame band wins, the first of equals (areas before the frame). With a polygon the outline alone
 * decides, else the rectangle, boundaries inclusive. A sloped ceiling face (a `transition`) has no single plane and is not modelled
 * here: `ceilingRecessGeometry` refuses a spot on or beside one.
 */
function planeKeyAt(room: CeilingRoom, open: Vec2[] | null, x: number, z: number, bands: FrameBand[] | null = null): CeilingPlaneKey {
  let best: { key: CeilingPlaneKey; y: number } | null = null;
  for (let k = 0; k < room.ceilingAreas.length; k++) {
    const area = room.ceilingAreas[k]!;
    const under = pointUnderCeilingArea(area, x, z);
    const y = room.ceilingHeight - area.elevation;
    if (under && (!best || y < best.y)) best = { key: `area:${k}`, y };
  }
  // LV-8d: a degenerate stored profile (no run or no drop) is no frame at all: no `frame` plane, the main ceiling stays whole.
  if (room.ceilingFrame && hasFrameEffect(room.ceilingFrame) && (!open || !pointInPolygon([x, z], open))) {
    if (bands?.length) {
      // LV-8d: the band whose ring pair holds the point (a boundary belongs to the inner band, like the open centre); a point
      // outside every band (outside the room) takes the outermost band, as the legacy frame does outside its open centre.
      const band = bands.find((b) => pointInPolygon([x, z], b.outer) && !pointInPolygon([x, z], b.inner)) ?? bands[0]!;
      const face = ceilingFaces(room).find((f) => f.ring === band.k && faceContains(f, x, z));
      const y = face ? faceHeightAt(face, x, z) : room.ceilingHeight - Math.max(band.dropOuter, band.dropInner);
      if (!best || y < best.y) best = { key: `frame:${band.k}`, y };
    } else {
      const y = room.ceilingHeight - frameMaxDrop(room.ceilingFrame);
      if (!best || y < best.y) best = { key: 'frame', y };
    }
  }
  return best?.key ?? 'flat';
}

/** Parameters t in (0, 1) along `s` where another segment crosses it or one of that segment's ends lies on it. */
function breakpoints(s: Segment, others: readonly Segment[]): number[] {
  const [a, b] = s;
  const rx = b[0] - a[0];
  const rz = b[1] - a[1];
  const len2 = rx * rx + rz * rz;
  const out = new Set<number>([0, 1]);
  for (const [c, d] of others) {
    const sx = d[0] - c[0];
    const sz = d[1] - c[1];
    const denom = rx * sz - rz * sx;
    if (Math.abs(denom) > 1e-12) {
      const qx = c[0] - a[0];
      const qz = c[1] - a[1];
      const t = (qx * sz - qz * sx) / denom;
      const u = (qx * rz - qz * rx) / denom;
      if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) out.add(t);
    }
    // Collinear overlap: the other segment's ends cut this one.
    for (const p of [c, d]) {
      if (len2 === 0) continue;
      const t = ((p[0] - a[0]) * rx + (p[1] - a[1]) * rz) / len2;
      if (t > 0 && t < 1 && distancePointToSegment(p, a, b) < 1e-9) out.add(t);
    }
  }
  return [...out].sort((p, q) => p - q);
}

function buildModel(room: CeilingRoom): CeilingRecessModel {
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const open = room.ceilingFrame && hasFrameEffect(room.ceilingFrame) ? frameOpenOf(room.floorPolygon, room.ceilingFrame) : null;
  // LV-8d: a usable profile has one plane per band; everything else keeps the single `frame` plane.
  const profile = room.ceilingFrame && hasFrameProfile(room.ceilingFrame) ? frameProfileGeometry(room.floorPolygon, room.ceilingFrame) : null;
  const bands = profile?.ok ? frameBands(profile) : null;
  const planeY = new Map<CeilingPlaneKey, number>([['flat', room.ceilingHeight]]);
  room.ceilingAreas.forEach((area, k) =>
    planeY.set(`area:${k}`, room.ceilingHeight - area.elevation),
  );
  if (bands) {
    // A sloped band has no single plane; its entry is the lowest end (a spot on it is refused before the depth test).
    for (const b of bands) planeY.set(`frame:${b.k}`, room.ceilingHeight - Math.max(b.dropOuter, b.dropInner));
  } else if (room.ceilingFrame && hasFrameEffect(room.ceilingFrame)) planeY.set('frame', room.ceilingHeight - frameMaxDrop(room.ceilingFrame));

  const walls: Segment[] = wallsOf(polygon).map((w) => [w.start, w.end] as const);
  const candidates: Segment[] = [...room.ceilingAreas.flatMap(areaEdges)];
  if (bands) {
    // LV-8d: every band's inner ring is a plane boundary (the first band's outer ring is the wall).
    for (const b of bands)
      for (let i = 0; i < b.inner.length; i++) candidates.push([b.inner[i]!, b.inner[(i + 1) % b.inner.length]!]);
  } else if (open)
    for (let i = 0; i < open.length; i++) candidates.push([open[i]!, open[(i + 1) % open.length]!]);

  const segments = new Map<CeilingPlaneKey, Segment[]>(
    [...planeY.keys()].map((key) => [key, [...walls]]),
  );
  for (const s of candidates) {
    const [a, b] = s;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const nx = -(b[1] - a[1]) / len;
    const nz = (b[0] - a[0]) / len;
    const ts = breakpoints(s, [...candidates, ...walls]);
    for (let i = 0; i + 1 < ts.length; i++) {
      const p: Vec2 = [a[0] + (b[0] - a[0]) * ts[i]!, a[1] + (b[1] - a[1]) * ts[i]!];
      const q: Vec2 = [a[0] + (b[0] - a[0]) * ts[i + 1]!, a[1] + (b[1] - a[1]) * ts[i + 1]!];
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-9) continue;
      const mx = (p[0] + q[0]) / 2;
      const mz = (p[1] + q[1]) / 2;
      const left: Vec2 = [mx + nx * SIDE_EPSILON, mz + nz * SIDE_EPSILON];
      const right: Vec2 = [mx - nx * SIDE_EPSILON, mz - nz * SIDE_EPSILON];
      // A piece outside the room (an area reaching past the polygon) is ignored: the walls stay the boundary there.
      if (!pointInPolygon(left, polygon) || !pointInPolygon(right, polygon)) continue;
      const kl = planeKeyAt(room, open, left[0], left[1], bands);
      const kr = planeKeyAt(room, open, right[0], right[1], bands);
      if (kl === kr) continue;
      segments.get(kl)!.push([p, q]);
      segments.get(kr)!.push([p, q]);
    }
  }
  const slabPlanes = new Set<CeilingPlaneKey>();
  room.ceilingAreas.forEach((area, k) => {
    if (areaSlabThickness(area) !== undefined) slabPlanes.add(`area:${k}`);
  });
  for (const b of bands ?? []) if (b.thickness !== undefined) slabPlanes.add(`frame:${b.k}`);
  return { room, polygon, open, bands, planeY, segments, slabPlanes };
}

/** The ceiling model of one room, built once per validation and passed to the queries below. */
export function ceilingRecessModelOf(room: CeilingRoom): CeilingRecessModel {
  return buildModel(room);
}

/**
 * The ceiling plane under (x, z) and the boundary segments of its region (§2 of CV2-04g). Same precedence as
 * `ceilingElevationAt`; never throws, whatever the (crafted) areas.
 */
export function ceilingRecessHostAt(
  room: CeilingRoom,
  x: number,
  z: number,
  model: CeilingRecessModel = buildModel(room),
): CeilingRecessHost {
  const planeKey = planeKeyAt(room, model.open, x, z, model.bands);
  return {
    planeKey,
    planeY: model.planeY.get(planeKey)!,
    regionSegments: model.segments.get(planeKey)!,
  };
}

/** Outer ring radius of a ceiling guest: half the smaller footprint side, metres. */
export const ceilingRingRadius = (dims: Pick<ProductDims, 'width' | 'depth'>): number =>
  Math.min(dims.width, dims.depth) / 2;

/** Hole radius: the ring radius minus the flange lip, metres. */
export const ceilingHoleRadius = (dims: Pick<ProductDims, 'width' | 'depth'>): number =>
  ceilingRingRadius(dims) - RECESS_CIRCLE_LIP;

/** Usable depth under a plane: the drop below the room ceiling plus the 0.10 void allowance, minus the 2 cm clearance. */
export const ceilingRecessAvailable = (
  room: Pick<RoomDocument, 'ceilingHeight'>,
  planeY: number,
): number => room.ceilingHeight - planeY + CEILING_EDGE_THICKNESS - RECESS_CLEARANCE;

/**
 * CV2-04g (S2b): the depth a recessed guest may have on a FLAT ceiling (no drop), metres: the 0.10 void allowance minus the 2 cm
 * clearance. A product deeper than this fits only under a dropped ceiling (Family B, "asma tavan gerektirir").
 */
export const RECESS_FLAT_CEILING_ALLOWANCE = CEILING_EDGE_THICKNESS - RECESS_CLEARANCE;

/** Centimetres to one decimal, for the clearance copy and the issue `details` (`8.5` not `8.500000001`). */
const cmOf = (metres: number): number => Math.round(metres * 1000) / 10;

/** CV2-04g (S2b): the numbers behind a `recess-clearance` failure, in cm. */
export type CeilingClearanceDetails = { depthCm: number; availableCm: number };

export type CeilingRecessReason =
  'recess-depth' | 'recess-clearance' | 'recess-margin' | 'cutout-size' | 'recess-slab';

export type CeilingRecessGeometry =
  | {
      supported: true;
      planeKey: CeilingPlaneKey;
      planeY: number;
      /** Pinned y of the model: `planeY - height + depth`. */
      baseY: number;
      cx: number;
      cz: number;
      /** Ring radius R. */
      radius: number;
      /** Hole radius r. */
      holeRadius: number;
    }
  | {
      supported: false;
      reason: CeilingRecessReason;
      planeKey?: CeilingPlaneKey;
      /** Only for `recess-clearance`: what the product needs and what the plane under it offers. */
      details?: CeilingClearanceDetails;
    };

/**
 * Pure geometric core for one ceiling guest, independent of the rest of the scene: depth admission, hole size, usable depth
 * at the centre and the 3 cm margin from the ring to every boundary of its plane's region (room walls, area edges, the
 * frame's open edge) and to every inclined face of a ceiling transition (LV-5e), which takes no recessed spot.
 */
export function ceilingRecessGeometry(
  room: CeilingRoom,
  guest: Pick<PlacedItem, 'position'>,
  dims: ProductDims,
  model: CeilingRecessModel = buildModel(room),
): CeilingRecessGeometry {
  const depth = dims.resolvedRecessDepth ?? 0;
  const { x: cx, z: cz } = guest.position;
  if (
    !(Number.isFinite(depth) && depth > 0 && depth < dims.height) ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cz)
  )
    return { supported: false, reason: 'recess-depth' };
  const radius = ceilingRingRadius(dims);
  const holeRadius = ceilingHoleRadius(dims);
  // S2b: the cut-out floor (the diameter must reach RECESS_CIRCLE_MIN_CUTOUT) subsumes the old `holeRadius > 0` test.
  if (!(holeRadius * 2 >= RECESS_CIRCLE_MIN_CUTOUT - RECESS_NUMERIC_EPSILON))
    return { supported: false, reason: 'cutout-size' };
  const host = ceilingRecessHostAt(room, cx, cz, model);
  const fail = (reason: CeilingRecessReason): CeilingRecessGeometry => ({
    supported: false,
    reason,
    planeKey: host.planeKey,
  });
  const limit = radius + RECESS_MARGIN - RECESS_NUMERIC_EPSILON;
  // LV-8d-3: a thin slab has no second hole plane at its top face (v1): a spot on a slab area or on a cove lip is refused. Spots go on
  // the solid ledge.
  if (model.slabPlanes.has(host.planeKey)) return fail('recess-slab');
  // LV-5e: an inclined ceiling face (a `transition`) has no single plane to cut a round hole in. A ring on one, or within
  // the margin of one, is refused before the depth test, whose plane height would be wrong there.
  for (const face of ceilingFaces(room)) {
    if (face.kind !== 'SLOPE') continue;
    if (pointInPolygon([cx, cz], face.outline)) return fail('recess-margin');
    for (let i = 0; i < face.outline.length; i++)
      if (
        distancePointToSegment(
          [cx, cz],
          face.outline[i]!,
          face.outline[(i + 1) % face.outline.length]!,
        ) < limit
      )
        return fail('recess-margin');
  }
  const available = ceilingRecessAvailable(room, host.planeY);
  if (!(depth <= available + RECESS_NUMERIC_EPSILON))
    return {
      supported: false,
      reason: 'recess-clearance',
      planeKey: host.planeKey,
      details: { depthCm: cmOf(depth), availableCm: cmOf(Math.max(0, available)) },
    };
  for (const [a, b] of host.regionSegments)
    if (distancePointToSegment([cx, cz], a, b) < limit) return fail('recess-margin');
  return {
    supported: true,
    planeKey: host.planeKey,
    planeY: host.planeY,
    baseY: Math.max(0, host.planeY - dims.height + depth),
    cx,
    cz,
    radius,
    holeRadius,
  };
}

/** One hole of a ceiling plane (S2 feeds the renderer from this; S1 only defines it). */
export interface CeilingRecessCutout {
  guestId: string;
  planeKey: CeilingPlaneKey;
  planeY: number;
  cx: number;
  cz: number;
  holeRadius: number;
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Saved-scene hole feed per plane: the guests whose own geometry is supported, at most {@link RECESS_CEILING_MAX_HOLES} per
 * plane (ascending guest id, whatever the item order); `overflow` is true exactly when more guests than the cap sit on a
 * plane (the `cutout-limit` condition). A guest with an own BLOCK of any other kind is the renderer's concern (S2).
 */
export function ceilingRecessCutouts(
  room: CeilingRoom,
  scene: Pick<SceneDocument, 'items'>,
  dimsById: ReadonlyMap<string, ProductDims>,
  model: CeilingRecessModel = buildModel(room),
): Map<CeilingPlaneKey, { cutouts: CeilingRecessCutout[]; overflow: boolean }> {
  const out = new Map<CeilingPlaneKey, { cutouts: CeilingRecessCutout[]; overflow: boolean }>();
  const guests = scene.items
    .filter(
      (item) =>
        item.anchor === 'CEILING' &&
        item.parentItemId === undefined &&
        isCeilingRecessGuest(itemDims(item, dimsById)),
    )
    .sort(byId);
  const count = new Map<CeilingPlaneKey, number>();
  for (const item of guests) {
    const dims = itemDims(item, dimsById)!;
    const geometry = ceilingRecessGeometry(room, item, dims, model);
    if (geometry.planeKey !== undefined)
      count.set(geometry.planeKey, (count.get(geometry.planeKey) ?? 0) + 1);
    if (!geometry.supported) continue;
    const entry = out.get(geometry.planeKey) ?? { cutouts: [], overflow: false };
    if (entry.cutouts.length < RECESS_CEILING_MAX_HOLES)
      entry.cutouts.push({
        guestId: item.id,
        planeKey: geometry.planeKey,
        planeY: geometry.planeY,
        cx: geometry.cx,
        cz: geometry.cz,
        holeRadius: geometry.holeRadius,
      });
    out.set(geometry.planeKey, entry);
  }
  for (const [key, n] of count)
    if (n > RECESS_CEILING_MAX_HOLES)
      out.set(key, { cutouts: out.get(key)?.cutouts ?? [], overflow: true });
  return out;
}

/** Item ids of the scene's recessed ceiling guests, for the `recess-ceiling-v1` scene capability (§4.1). */
export function recessedCeilingItemIds(
  scene: Pick<SceneDocument, 'items'>,
  dimsById: ReadonlyMap<string, ProductDims>,
): Set<string> {
  const ids = new Set<string>();
  for (const item of scene.items)
    if (
      item.anchor === 'CEILING' &&
      item.parentItemId === undefined &&
      isCeilingRecessGuest(itemDims(item, dimsById))
    )
      ids.add(item.id);
  return ids;
}

/** Whether a ring circle overlaps a convex polygon with positive area (touching is allowed). */
function circleOverlapsPolygon(
  cx: number,
  cz: number,
  radius: number,
  polygon: readonly Vec2[],
): boolean {
  if (polygon.length < 3) return false;
  const c: Vec2 = [cx, cz];
  let distance = Infinity;
  for (let i = 0; i < polygon.length; i++)
    distance = Math.min(
      distance,
      distancePointToSegment(c, polygon[i]!, polygon[(i + 1) % polygon.length]!),
    );
  const inside = pointInPolygon(c, polygon);
  return inside || distance < radius - RECESS_OVERLAP_EPSILON;
}

/**
 * A ceiling-mounted curtain rail's tracks as segments: one per layer (CV2-21 R2; a rail without `layers` is the single track), each
 * running `railLayerStandoff(rail, k)` in front of its wall, so the recess-overlap and clearance rules see the front tracks too.
 */
export function ceilingRailSegments(
  room: CeilingRoom,
  scene: Pick<SceneDocument, 'curtainRails'>,
): { id: string; layer: number; segment: Segment }[] {
  const walls = wallsOf(room.floorPolygon);
  const out: { id: string; layer: number; segment: Segment }[] = [];
  for (const rail of scene.curtainRails ?? []) {
    if (railMount(rail) !== 'CEILING') continue;
    const wall = walls[rail.wallIndex];
    if (!wall) continue;
    effectiveLayers(rail).forEach((_layer, k) => {
      const standoff = railLayerStandoff(rail, k);
      const at = (a: number): Vec2 => [
        wall.start[0] + wall.dir[0] * a + wall.inwardNormal[0] * standoff,
        wall.start[1] + wall.dir[1] * a + wall.inwardNormal[1] * standoff,
      ];
      out.push({ id: rail.id, layer: k, segment: [at(rail.offset), at(rail.offset + rail.length)] });
    });
  }
  return out;
}

/**
 * The ceiling-recess rules of one scene: for every CEILING recess guest, `recess-depth` / `cutout-size` /
 * `recess-clearance` / `recess-margin` from {@link ceilingRecessGeometry}, `recess-overlap` against every other CEILING
 * item (guest rings as circles, all other items by their footprint polygon, ceiling curtain rails by their rod segment, same
 * plane, touching allowed), and `cutout-limit` when a plane holds more than {@link RECESS_CEILING_MAX_HOLES} guests.
 * A scene without a ceiling recess guest gets no issue and no cost beyond the filter.
 */
export function ceilingRecessIssues(
  room: CeilingRoom,
  scene: Pick<SceneDocument, 'curtainRails'>,
  placed: readonly PlacedEntry[],
): PlacementIssue[] {
  const guests = placed.filter(
    (p) =>
      p.anchor === 'CEILING' && p.item.parentItemId === undefined && isCeilingRecessGuest(p.dims),
  );
  if (!guests.length) return [];
  const model = buildModel(room);
  const issues: PlacementIssue[] = [];
  const block = (itemIds: string[], reason: string, extra: Record<string, string | number> = {}) =>
    issues.push({
      code: 'ANCHOR_SURFACE',
      severity: 'BLOCK',
      itemIds,
      message: 'This recessed ceiling item cannot be placed here.',
      details: { reason, host: 'ceiling', ...extra },
    });

  const planeOf = (x: number, z: number) => planeKeyAt(model.room, model.open, x, z, model.bands);
  const geometries = new Map(
    guests.map((g) => [g.item, ceilingRecessGeometry(room, g.item, g.dims, model)] as const),
  );
  for (const g of guests) {
    const geometry = geometries.get(g.item)!;
    if (!geometry.supported) block([g.id], geometry.reason, geometry.details);
  }

  const guestSet = new Set(guests.map((g) => g.item));
  const rails = ceilingRailSegments(room, scene);
  const seenPairs = new Set<string>();
  for (const g of guests) {
    if (!Number.isFinite(g.item.position.x) || !Number.isFinite(g.item.position.z)) continue;
    const radius = ceilingRingRadius(g.dims);
    const plane = planeOf(g.item.position.x, g.item.position.z);
    const { x: cx, z: cz } = g.item.position;
    for (const other of placed) {
      if (other.item === g.item || other.anchor !== 'CEILING' || other.id === g.id) continue;
      if (!Number.isFinite(other.item.position.x) || !Number.isFinite(other.item.position.z))
        continue;
      if (planeOf(other.item.position.x, other.item.position.z) !== plane) continue;
      let overlap: boolean;
      if (guestSet.has(other.item)) {
        const pair = [g.id, other.id].sort().join('|');
        if (seenPairs.has(pair)) continue;
        seenPairs.add(pair);
        const d = Math.hypot(other.item.position.x - cx, other.item.position.z - cz);
        overlap = d < radius + ceilingRingRadius(other.dims) - RECESS_OVERLAP_EPSILON;
      } else overlap = circleOverlapsPolygon(cx, cz, radius, other.corners);
      if (overlap) block([g.id, other.id].sort(), 'recess-overlap');
    }
    // CV2-21: a layered rail has several tracks; the guest is reported once per rail, not once per track.
    const hitRails = new Set<string>();
    for (const { id, segment } of rails) {
      if (hitRails.has(id)) continue;
      const [a, b] = segment;
      if (distancePointToSegment([cx, cz], a, b) >= radius - RECESS_OVERLAP_EPSILON) continue;
      // Same plane: the plane at the rod's nearest point to the circle centre.
      const abx = b[0] - a[0];
      const abz = b[1] - a[1];
      const len2 = abx * abx + abz * abz;
      const t =
        len2 === 0 ? 0 : Math.max(0, Math.min(1, ((cx - a[0]) * abx + (cz - a[1]) * abz) / len2));
      if (planeOf(a[0] + abx * t, a[1] + abz * t) !== plane) continue;
      hitRails.add(id);
      block([g.id], 'recess-overlap', { railId: id });
    }
  }

  const perPlane = new Map<CeilingPlaneKey, string[]>();
  for (const g of guests) {
    const geometry = geometries.get(g.item)!;
    const key = geometry.planeKey ?? planeOf(g.item.position.x, g.item.position.z);
    perPlane.set(key, [...(perPlane.get(key) ?? []), g.id]);
  }
  for (const ids of perPlane.values())
    if (ids.length > RECESS_CEILING_MAX_HOLES) block([...new Set(ids)].sort(), 'cutout-limit');
  return issues;
}

/**
 * CV2-04g: a CEILING item whose product resolves a positive recess depth but is not a circular SPOT (a RECTANGLE flange on
 * a ceiling anchor, or a CIRCLE one that is no ceiling fixture) is a `recess-shape` BLOCK; the shared mapper cannot know the anchor.
 */
export function ceilingRecessShapeMismatch(entry: Pick<PlacedEntry, 'anchor' | 'dims'>): boolean {
  return (
    entry.anchor === 'CEILING' && isRecessGuest(entry.dims) && !isCeilingRecessGuest(entry.dims)
  );
}

/**
 * CV2-04g (F1): the narrow ceiling check of ONE recessed guest for a pointer move: its own geometry (depth, clearance, margin),
 * overlap with every other CEILING item (guest rings as circles, others by footprint, ceiling rails by rod segment, same plane)
 * and the hole cap of its plane. Same rules and reasons as {@link ceilingRecessIssues} but no full validation, no other guest's
 * geometry and no scene walk beyond the CEILING items. Returns the first `details.reason`, or null.
 */
export function ceilingRecessGuestRefusal(
  room: CeilingRoom,
  scene: Pick<SceneDocument, 'items' | 'curtainRails'>,
  dimsById: ReadonlyMap<string, ProductDims>,
  guestId: string,
): string | null {
  return ceilingRecessGuestRefusalDetail(room, scene, dimsById, guestId)?.reason ?? null;
}

/** {@link ceilingRecessGuestRefusal} with the clearance numbers (S2b) so the notice can say "X cm gerekiyor, burada Y cm". */
export function ceilingRecessGuestRefusalDetail(
  room: CeilingRoom,
  scene: Pick<SceneDocument, 'items' | 'curtainRails'>,
  dimsById: ReadonlyMap<string, ProductDims>,
  guestId: string,
): { reason: string; details?: CeilingClearanceDetails } | null {
  const reason = ceilingRecessGuestRefusalCore(room, scene, dimsById, guestId);
  if (reason === null) return null;
  if (reason !== 'recess-clearance') return { reason };
  const guest = scene.items.find((i) => i.id === guestId)!;
  const g = ceilingRecessGeometry(room, guest, itemDims(guest, dimsById)!);
  return g.supported ? { reason } : { reason, ...(g.details ? { details: g.details } : {}) };
}

function ceilingRecessGuestRefusalCore(
  room: CeilingRoom,
  scene: Pick<SceneDocument, 'items' | 'curtainRails'>,
  dimsById: ReadonlyMap<string, ProductDims>,
  guestId: string,
): string | null {
  const guest = scene.items.find((i) => i.id === guestId);
  if (!guest || guest.anchor !== 'CEILING' || guest.parentItemId !== undefined) return null;
  const dims = itemDims(guest, dimsById);
  if (!isCeilingRecessGuest(dims)) return null;
  const model = buildModel(room);
  const geometry = ceilingRecessGeometry(room, guest, dims, model);
  if (!geometry.supported) return geometry.reason;
  const radius = ceilingRingRadius(dims);
  const { x: cx, z: cz } = guest.position;
  const plane = geometry.planeKey;
  const planeOf = (x: number, z: number) => planeKeyAt(model.room, model.open, x, z, model.bands);
  let onPlane = 1;
  for (const other of scene.items) {
    if (other.id === guestId || other.anchor !== 'CEILING') continue;
    const { x, z } = other.position;
    if (!Number.isFinite(x) || !Number.isFinite(z) || planeOf(x, z) !== plane) continue;
    const otherDims = itemDims(other, dimsById);
    if (!otherDims) continue;
    if (other.parentItemId === undefined && isCeilingRecessGuest(otherDims)) {
      onPlane++;
      if (Math.hypot(x - cx, z - cz) < radius + ceilingRingRadius(otherDims) - RECESS_OVERLAP_EPSILON)
        return 'recess-overlap';
      continue;
    }
    const corners = footprintCorners({
      cx: x,
      cz: z,
      width: otherDims.width,
      depth: otherDims.depth,
      rotationY: placedItemRotationY(other, room.floorPolygon),
    });
    if (circleOverlapsPolygon(cx, cz, radius, corners)) return 'recess-overlap';
  }
  for (const { segment } of ceilingRailSegments(room, scene)) {
    const [a, b] = segment;
    if (distancePointToSegment([cx, cz], a, b) >= radius - RECESS_OVERLAP_EPSILON) continue;
    const abx = b[0] - a[0];
    const abz = b[1] - a[1];
    const len2 = abx * abx + abz * abz;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((cx - a[0]) * abx + (cz - a[1]) * abz) / len2));
    if (planeOf(a[0] + abx * t, a[1] + abz * t) === plane) return 'recess-overlap';
  }
  return onPlane > RECESS_CEILING_MAX_HOLES ? 'cutout-limit' : null;
}

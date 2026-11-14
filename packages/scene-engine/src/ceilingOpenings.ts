/**
 * LV-8g (skylight, spec §4): the pure rules of `CEILING_OPENING` that need no room resolution state. `resolveDesign` (designZones.ts) drops
 * an opening that cannot apply (host, shape, outside, area, clearance, overlap); the rules that need other data live here and are called by
 * `validateScene`: items (`CEILING_OPENING_ITEM`, `CEILING_OPENING_OVERLAPS_CUT`), the API's top-storey and stair facts (`CEILING_OPENING_*`
 * through `designLayerIssues`' `env`), and the reserved catalogue binding (`CEILING_OPENING_PRODUCT_SIZE`).
 *
 * Conventions: `x, z` is the CENTRE of the rectangle (like `NEW_WALL` and every footprint), room frame, `rotationY` turns it about the centre.
 * No three import; nothing here mutates.
 */
import { CEILING_OPENING_LIMITS, type CeilingOpening, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { ceilingFrameOpenPolygon } from './ceilingAreas';
import { ceilingFaces } from './ceilingSurface';
import { convexPolygonsOverlap, distancePointToSegment, footprintCorners, polygonsOverlapArea } from './geometry';
import { ensureCounterClockwise, polygonArea } from './polygon';
import { areaOutline } from './raisedAreas';
import type { PlacementIssue } from './validation';

/** An opening that survived `resolveDesign`, with its plan outline (counter-clockwise, room frame). */
export type ResolvedCeilingOpening = CeilingOpening & { polygon: Vec2[] };

/** What the API knows and the engine cannot: whether the room's ceiling is open to the sky, and the stairwell cuts of its home. */
export type CeilingExposure = 'TOP' | 'COVERED' | 'UNKNOWN';
export interface CeilingOpeningEnv {
  /** Absent = not evaluated (the editor's local validation); the server always passes it when the layer holds an opening. */
  exposure?: CeilingExposure;
  /** `roomStairView(...).ceilingRings`: the openings of stairs whose lower space is this room (room frame). Any ring excludes a skylight (spec §4.2.2). */
  stairRings?: readonly (readonly Vec2[])[];
}

/** The rectangle as a counter-clockwise ring in (x, z). */
export function ceilingOpeningCorners(o: Pick<CeilingOpening, 'x' | 'z' | 'width' | 'depth' | 'rotationY'>): Vec2[] {
  return ensureCounterClockwise(footprintCorners({ cx: o.x, cz: o.z, width: o.width, depth: o.depth, rotationY: o.rotationY }));
}

/** Smallest distance between the boundaries of two polygons that do NOT cross (the caller has excluded overlap); 0 when they touch. */
export function boundaryDistance(a: readonly Vec2[], b: readonly Vec2[]): number {
  let d = Infinity;
  for (const [p, q] of [[a, b], [b, a]] as const)
    for (const v of p) for (let i = 0; i < q.length; i++) d = Math.min(d, distancePointToSegment(v, q[i]!, q[(i + 1) % q.length]!));
  return d;
}

/** Overlap area below this (m2) is rounding, not a clash. */
const OVERLAP_EPS = 1e-6;
/** Boundaries this close (m) touch. */
const TOUCH_EPS = 1e-3;

/** Whether two simple polygons overlap or touch (a shared edge or corner counts). */
export function polygonsMeet(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  return polygonsOverlapArea(a, b) > OVERLAP_EPS || boundaryDistance(a, b) <= TOUCH_EPS;
}

type PlaneRoom = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas'> & Partial<Pick<RoomDocument, 'ceilingFrame'>>;

/**
 * Spec §4.1 "flat main plane only": true when the opening touches any ceiling area (its whole outline: a ring counts as an area, holes
 * included), lies partly outside the frame's open centre (or the frame leaves no open centre), or meets a beam/duct face. Sloped faces only
 * exist inside an area's or the frame's footprint, so they are covered by the first two tests; `ceilingSurface.ts` is read, not changed.
 */
export function openingMeetsNonFlatCeiling(room: PlaneRoom, corners: readonly Vec2[]): boolean {
  for (const area of room.ceilingAreas) if (polygonsMeet(corners, areaOutline(area))) return true;
  if (room.ceilingFrame) {
    const open = ceilingFrameOpenPolygon(room.floorPolygon, room.ceilingFrame);
    if (!open) return true;
    // Wholly inside the open centre (its boundary counts as the band: touching it is not flat ceiling any more).
    const inside = polygonsOverlapArea(corners, open) >= polygonArea(corners) - OVERLAP_EPS;
    if (!inside || boundaryDistance(corners, open) <= TOUCH_EPS) return true;
  }
  for (const face of ceilingFaces(room as Parameters<typeof ceilingFaces>[0]))
    if (face.source === 'MEMBER' && polygonsMeet(corners, face.outline)) return true;
  return false;
}

// ───────────────────────────── rules that need other data ─────────────────────────────

type Issue = PlacementIssue;

/** A placed item as the opening rules see it. `kept` = the stored scene holds this item unchanged (same product, anchor, place, rotation). */
export interface OpeningItemView {
  id: string;
  /** The item's footprint (convex), room frame. */
  corners: readonly Vec2[];
  anchor: string;
  /** A recessed ceiling spot (`isCeilingRecessGuest`). */
  spot: boolean;
  kept: boolean;
}

/**
 * Spec §4.1 clearance and §4.2.1: a ceiling-anchored item overlapping the opening polygon grown by 5 cm, or a recessed spot within 0.50 m,
 * is `CEILING_OPENING_ITEM`; a recessed spot whose own hole would overlap the cut is `CEILING_OPENING_OVERLAPS_CUT` (names both). BLOCK for
 * a new or moved item or a new or changed opening, WARNING when both are as stored (`openingUnchanged(zoneId)`).
 */
export function ceilingOpeningItemIssues(
  openings: readonly ResolvedCeilingOpening[],
  items: readonly OpeningItemView[],
  openingUnchanged: (zoneId: string) => boolean,
): Issue[] {
  const out: Issue[] = [];
  for (const o of openings) {
    for (const item of items) {
      if (item.anchor !== 'CEILING') continue;
      const overlaps = convexPolygonsOverlap(item.corners, o.polygon);
      const gap = overlaps ? 0 : boundaryDistance(item.corners, o.polygon);
      const margin = item.spot ? CEILING_OPENING_LIMITS.spotMargin : CEILING_OPENING_LIMITS.itemMargin;
      if (gap > margin) continue;
      const severity = item.kept && openingUnchanged(o.id) ? 'WARNING' : 'BLOCK';
      if (item.spot && overlaps)
        out.push({ code: 'CEILING_OPENING_OVERLAPS_CUT', severity, itemIds: [item.id], message: 'A recessed spot overlaps a ceiling opening.', details: { zoneId: o.id } });
      else
        out.push({
          code: 'CEILING_OPENING_ITEM',
          severity,
          itemIds: [item.id],
          message: item.spot ? 'A recessed spot is too close to a ceiling opening.' : 'A ceiling item is in the way of a ceiling opening.',
          details: { zoneId: o.id, gapCm: Math.round(gap * 100), minCm: Math.round(margin * 100) },
        });
    }
  }
  return out;
}

/**
 * 8g-3 hook, unwired until Katalog publishes a roof-mount opening product: a product whose clear size is not within `productTolerance`
 * (2 cm) of the opening in either orientation. `clearWidth` is matched to `width` and `clearHeight` to `depth`.
 */
export function ceilingOpeningProductFit(opening: Pick<CeilingOpening, 'width' | 'depth'>, product: { clearWidth: number; clearHeight: number }): boolean {
  const t = CEILING_OPENING_LIMITS.productTolerance + 1e-9;
  const fits = (w: number, d: number) => Math.abs(product.clearWidth - w) <= t && Math.abs(product.clearHeight - d) <= t;
  return fits(opening.width, opening.depth) || fits(opening.depth, opening.width);
}

/** `CEILING_OPENING_PRODUCT_SIZE` for every opening whose bound product has a known clear size that does not fit. Products without a known size are skipped. */
export function ceilingOpeningProductIssues(
  openings: readonly ResolvedCeilingOpening[],
  sizes: ReadonlyMap<string, { clearWidth: number; clearHeight: number }>,
): { zoneId: string; productId: string }[] {
  const out: { zoneId: string; productId: string }[] = [];
  for (const o of openings) {
    // (Not an item-size lookup: the size of a bound opening product, keyed by its id, is what 8g-3 hands in.)
    const bound = o.productId;
    const size = bound ? sizes.get(bound) : undefined;
    if (bound && size && !ceilingOpeningProductFit(o, size)) out.push({ zoneId: o.id, productId: bound });
  }
  return out;
}

/** A well description for the renderer (spec §4.1 headroom/roof assumption): the shaft rises from the ceiling plane to the glass. */
export interface CeilingOpeningWell {
  /** Ring at the ceiling plane (counter-clockwise). */
  bottom: Vec2[];
  /** Ring at the glass: the bottom ring grown by `splay` on every side (equal to `bottom` for a vertical shaft). */
  top: Vec2[];
  bottomY: number;
  /** Glass height above the floor: ceiling height + slab thickness (`slabThickness`) + `wellDepth`. */
  glassY: number;
}
export function ceilingOpeningWell(room: Pick<RoomDocument, 'ceilingHeight'>, o: ResolvedCeilingOpening, slabThickness: number): CeilingOpeningWell {
  const splay = o.splay ?? 0;
  const top = splay > 0 ? ceilingOpeningCorners({ ...o, width: o.width + 2 * splay, depth: o.depth + 2 * splay }) : o.polygon;
  return { bottom: o.polygon, top, bottomY: room.ceilingHeight, glassY: room.ceilingHeight + slabThickness + o.wellDepth };
}

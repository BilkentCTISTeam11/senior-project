/**
 * CV2-09a2 — depth-1 recess engine. Pure and gate-free: while `RECESS_ENABLED` is off the API/web
 * hand the engine `resolvedRecessDepth = 0` (CV2-09a1) so nothing here is ever reached.
 *
 * A recessed guest is a SURFACE guest with a positive, server-resolved depth on one parentless
 * FLOOR/WALL root. The scene format is unchanged (SURFACE + parentItemId + world pose): the base
 * height `baseY = topY - depth` and the rectangular cutout descriptor are derived, never stored.
 *
 * Graph rule: every relation is resolved through the exported `surfaceHostOf` over an index of the very
 * same `scene.items` array, so a missing/duplicate/unknown-product guest or parent, a nested parent and
 * a cloned-reference caller all break the relation (never first/last wins). Depth is exactly one, so no
 * traversal exists to loop; there is no transitive carry here.
 */
import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { convexPolygonsOverlap, footprintCorners, placedItemRotationY, type Footprint } from './geometry';
import { ensureCounterClockwise } from './polygon';
import { surfaceHostOf, surfaceItemIndex } from './surfaceBindings';
import { surfaceSupport, type SurfaceSupport } from './surfaceSupport';
import type { ProductDims } from './validation';
import { itemDims, itemRootGeometry } from './itemDims';

/** Edge margin: every rotated guest corner stays this far inside all four host-local edges (no overhang), metres. */
export const RECESS_MARGIN = 0.03;
/** The below-top depth may use at most `height - RECESS_CLEARANCE` of the support height, metres. */
export const RECESS_CLEARANCE = 0.02;
/** The cutout is the guest's footprint inset by this much on both local axes, metres. */
export const RECESS_INSET = 0.015;
/** Vertical slack of the cutout band around `[baseY, topY]`, metres. */
export const RECESS_BAND = 0.001;
/** At most this many positive-depth guests per root (D4); fixed-size shader arrays depend on it. */
export const RECESS_MAX_CUTOUTS = 4;
/** SAT epsilon for the recessed pair test; deliberately not `convexPolygonsOverlap`'s 1e-4 default. */
export const RECESS_OVERLAP_EPSILON = 1e-7;
/** Round-off slack for exact thresholds (3 cm margin, 2 cm clearance), metres. */
export const RECESS_NUMERIC_EPSILON = 1e-7;
/** CV2-04g: the flange covers the cut by this much, so the hole radius is the ring radius minus it, metres. */
export const RECESS_CIRCLE_LIP = 0.008;
/**
 * CV2-04g (S2b): the smallest cut-out (hole diameter = ring diameter minus two lips) a circular ceiling guest may open, metres.
 * A smaller one is `cutout-size` (no GU10/MR16 housing fits it); the old rule only refused a non-positive radius.
 */
export const RECESS_CIRCLE_MIN_CUTOUT = 0.05;
/** CV2-04g: at most this many recessed ceiling guests per ceiling plane (geometry holes, no shader array). */
export const RECESS_CEILING_MAX_HOLES = 64;
/** CV2-04g: fixture types that may be recessed into the ceiling; later parts extend it, each with its own review. */
export const RECESS_CEILING_FIXTURES: ReadonlySet<string> = new Set(['SPOT']);
/** Category slugs that never host a recess when WALL-anchored (CV3-01b: the template leaf `mutfak-modulu` too). */
export const RECESS_WALL_NON_HOSTS: ReadonlySet<string> = new Set(['mutfak-dolabi', 'lavabo-dolabi', 'mutfak-modulu']);

/**
 * The complete new `details.reason` vocabulary of this slice (ANCHOR_SURFACE BLOCKs; no new IssueCode).
 * `recess-depth`/`recess-shape` come from the CV2-09a1 resolver; the rest are produced here.
 */
export const RECESS_ISSUE_REASONS = [
  'recess-depth',
  'recess-shape',
  'recess-margin',
  'recess-clearance',
  'recess-host-disabled',
  'recess-wall-host',
  'recess-overlap',
  // LV-8d-3: a thin slab (cloud area, cove lip) takes no recessed spot
  'recess-slab',
  'cutout-size',
  'cutout-limit',
] as const;
export type RecessIssueReason = (typeof RECESS_ISSUE_REASONS)[number];

/**
 * Rectangular cutout in host-world space. `hx`/`hz` are half extents along the guest's local axes
 * (already inset by {@link RECESS_INSET}); `[yMin, yMax]` is the vertical band the host surface is
 * discarded in. Pure data: nothing mutates the host mesh or map, nothing is persisted.
 */
export interface RecessCutout {
  guestId: string;
  cx: number;
  cz: number;
  hx: number;
  hz: number;
  rotationY: number;
  yMin: number;
  yMax: number;
}

/** Per-query override of a root's geometry: its strict-current model, never merged into the shared dims map. */
export type RecessRootGeometry = Pick<ProductDims, 'width' | 'depth' | 'height' | 'heightMap'>;
export type RecessRootGeometryMap = ReadonlyMap<string, RecessRootGeometry>;

/** Support reasons of `surfaceSupport` except `footprint`, which a recessed guest reports as `recess-margin`. */
type RecessSupportFailure = Exclude<Extract<SurfaceSupport, { supported: false }>['reason'], 'footprint'>;
type RecessGraphFailure =
  | 'unknown-product'
  | 'unknown-host'
  | 'missing-host'
  | 'ambiguous-host'
  | 'self-host'
  | 'invalid-host'
  | 'not-recessed';
export type RecessFailureReason = RecessIssueReason | RecessSupportFailure | RecessGraphFailure;

export type RecessGeometryResult =
  | { supported: true; topY: number; baseY: number; cutout: RecessCutout }
  | { supported: false; reason: RecessIssueReason | RecessSupportFailure };

export type RecessPlacementResult =
  | { supported: true; topY: number; baseY: number; cutout: RecessCutout }
  | { supported: false; reason: RecessFailureReason };

/** A product that resolves to a positive depth: server-derived eligibility AND a finite positive depth. */
export function isRecessGuest(dims: ProductDims | undefined): dims is ProductDims & { resolvedRecessDepth: number } {
  const depth = dims?.resolvedRecessDepth;
  return dims?.recessEligible === true && typeof depth === 'number' && Number.isFinite(depth) && depth > 0;
}

/**
 * CV2-04g: a product that sinks into the room ceiling: a recess guest with an authored CIRCLE flange and a fixture type in
 * {@link RECESS_CEILING_FIXTURES}. The item's anchor (CEILING, no parent) is checked by the caller.
 */
export function isCeilingRecessGuest<D extends Pick<ProductDims, 'recessEligible' | 'resolvedRecessDepth' | 'recessShape' | 'fixtureType'>>(
  dims: D | undefined,
): dims is D & { resolvedRecessDepth: number } {
  return dims?.recessEligible === true &&
    typeof dims.resolvedRecessDepth === 'number' && Number.isFinite(dims.resolvedRecessDepth) && dims.resolvedRecessDepth > 0 && dims.recessShape === 'CIRCLE' && RECESS_CEILING_FIXTURES.has(dims.fixtureType ?? '');
}

/** A WALL kitchen/vanity unit is never a recess host. */
export function isRecessWallHost(host: Pick<PlacedItem, 'anchor'>, hostDims: Pick<ProductDims, 'categorySlug'>): boolean {
  return host.anchor === 'WALL' && RECESS_WALL_NON_HOSTS.has(hostDims.categorySlug ?? '');
}

function footprint(item: PlacedItem, dims: ProductDims, polygon: readonly Vec2[]): Footprint {
  return {
    cx: item.position.x,
    cz: item.position.z,
    width: dims.width,
    depth: dims.depth,
    rotationY: placedItemRotationY(item, polygon),
  };
}

/** A root's dims with its strict-current geometry (when the caller supplies one) for the recess path only. */
export function withRootGeometry(dims: ProductDims, overrides: RecessRootGeometryMap | undefined): ProductDims {
  const override = overrides?.get(dims.productId);
  return override ? { ...dims, ...override } : dims;
}

/** Cutout descriptor for a guest standing with its rim at `topY`; `null` when the inset extent is not positive. */
export function recessCutoutOf(guest: PlacedItem, guestDims: ProductDims, topY: number, rotationY: number): RecessCutout | null {
  const depth = guestDims.resolvedRecessDepth ?? 0;
  const hx = guestDims.width / 2 - RECESS_INSET;
  const hz = guestDims.depth / 2 - RECESS_INSET;
  const cutout: RecessCutout = {
    guestId: guest.id,
    cx: guest.position.x,
    cz: guest.position.z,
    hx,
    hz,
    rotationY,
    yMin: topY - depth - RECESS_BAND,
    yMax: topY + RECESS_BAND,
  };
  const finite = Object.values(cutout).every((value) => typeof value !== 'number' || Number.isFinite(value));
  return finite && hx > 0 && hz > 0 ? cutout : null;
}

/**
 * Shared point test for the shader uniforms and CPU picking: inside or on the boundary of the rotated
 * rectangle and inside the vertical band. Inclusive everywhere; the boundary behaviour is defined here once.
 */
export function recessMaskContainsPoint(cutout: RecessCutout, point: { x: number; y: number; z: number }): boolean {
  if (point.y < cutout.yMin || point.y > cutout.yMax) return false;
  const c = Math.cos(cutout.rotationY);
  const s = Math.sin(cutout.rotationY);
  const dx = point.x - cutout.cx;
  const dz = point.z - cutout.cz;
  // Inverse of the footprint convention: world = centre + (x*cos + z*sin, -x*sin + z*cos).
  return Math.abs(dx * c - dz * s) <= cutout.hx && Math.abs(dx * s + dz * c) <= cutout.hz;
}

/**
 * Pure geometric core for one guest on one root, independent of the rest of the scene: original root
 * map/bounds top support first (no virtual holes), 3 cm margin on all four root edges, 2 cm clearance,
 * then the derived base height and cutout. The caller checks the stored `y` against `baseY`.
 * `hostDims` must already carry the root's strict-current geometry (see {@link withRootGeometry}).
 */
export function recessGeometry(
  host: PlacedItem,
  hostDims: ProductDims,
  guest: PlacedItem,
  guestDims: ProductDims,
  polygon: readonly Vec2[],
): RecessGeometryResult {
  const depth = guestDims.resolvedRecessDepth ?? 0;
  if (!(Number.isFinite(depth) && depth > 0 && depth < guestDims.height)) return { supported: false, reason: 'recess-depth' };
  const hostFp = footprint(host, hostDims, polygon);
  const guestFp = footprint(guest, guestDims, polygon);
  const support = surfaceSupport(hostFp, host.position.y, hostDims.height, hostDims.heightMap, guestFp);
  // Beyond the ordinary 2 cm overhang the guest is not on this unit (or spans two): a margin failure.
  if (!support.supported) return { supported: false, reason: support.reason === 'footprint' ? 'recess-margin' : support.reason };

  const c = Math.cos(hostFp.rotationY);
  const s = Math.sin(hostFp.rotationY);
  const limitX = hostFp.width / 2 - RECESS_MARGIN + RECESS_NUMERIC_EPSILON;
  const limitZ = hostFp.depth / 2 - RECESS_MARGIN + RECESS_NUMERIC_EPSILON;
  const insideMargin = footprintCorners(guestFp).every(([x, z]) => {
    const dx = x - hostFp.cx;
    const dz = z - hostFp.cz;
    return Math.abs(dx * c - dz * s) <= limitX && Math.abs(dx * s + dz * c) <= limitZ;
  });
  if (!insideMargin) return { supported: false, reason: 'recess-margin' };

  const topY = support.topY;
  if (!(depth <= topY - host.position.y - RECESS_CLEARANCE + RECESS_NUMERIC_EPSILON))
    return { supported: false, reason: 'recess-clearance' };
  const cutout = recessCutoutOf(guest, guestDims, topY, guestFp.rotationY);
  if (!cutout) return { supported: false, reason: 'cutout-size' };
  return { supported: true, topY, baseY: recessGuestBase(topY, depth), cutout };
}

/** Base-height policy of a recessed guest (CV2-09a2): `depth` below the top. Every other guest uses `guestBaseY` (`surfacePlacement.ts`). */
export function recessGuestBase(topY: number, depth: number): number {
  return topY - depth;
}

/** Whether two full recessed footprints intersect with positive area (edge contact is allowed). */
export function recessFootprintsOverlap(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  return convexPolygonsOverlap(a, b, RECESS_OVERLAP_EPSILON);
}

interface RecessGroup {
  host: PlacedItem;
  /** Positive-depth children of this host, ascending by id (independent of `scene.items` order). */
  children: PlacedItem[];
}

const byId = (a: PlacedItem, b: PlacedItem) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Positive-depth guests per root. A relation exists only through `surfaceHostOf` on an index of this very
 * `scene.items`, with both products known; ambiguous, unknown, nested or cloned references are absent.
 */
function recessGroups(scene: Pick<SceneDocument, 'items'>, products: ReadonlyMap<string, ProductDims>): Map<string, RecessGroup> {
  const index = surfaceItemIndex(scene);
  const groups = new Map<string, RecessGroup>();
  for (const item of scene.items) {
    const dims = itemDims(item, products);
    // CV2-04g: a CIRCLE guest is a ceiling spot; on a surface it is a `recess-shape` BLOCK, never a rectangular cutout.
    if (!isRecessGuest(dims) || dims.recessShape === 'CIRCLE') continue;
    const host = surfaceHostOf(item, index);
    if (!host || !products.has(host.productId)) continue;
    const group = groups.get(host.id) ?? { host, children: [] };
    group.children.push(item);
    groups.set(host.id, group);
  }
  for (const group of groups.values()) group.children.sort(byId);
  return groups;
}

/**
 * Saved-scene cutout feed (S-03). `cutouts` holds at most {@link RECESS_MAX_CUTOUTS}: the first four
 * positive-depth children by ascending guest id, whatever the order of `scene.items`; `overflow` is true
 * exactly when the cap is exceeded (the `cutout-limit` condition and `itemIds`). Callers draw `cutouts`
 * as-is: no renderer-side sorting or slicing.
 *
 * Children are those bound through the strict host relation, regardless of whether validation also
 * blocks them for another reason, so the hole follows the model the user sees. The band uses the root's
 * support; if the support query fails the child's stored base is used (`topY = y + depth`); a child whose
 * inset extent is not positive yields no cutout.
 *
 * Deviation from the spec text `(scene, dimsById)`: `polygon` (the room's floor polygon) is required so a
 * WALL root's rotation and support match validation.
 */
export function recessCutoutsByHost(
  scene: Pick<SceneDocument, 'items'>,
  dimsById: ReadonlyMap<string, ProductDims>,
  polygon: readonly Vec2[],
  rootGeometry?: RecessRootGeometryMap,
): Map<string, { cutouts: RecessCutout[]; overflow: boolean }> {
  const poly = ensureCounterClockwise(polygon);
  const result = new Map<string, { cutouts: RecessCutout[]; overflow: boolean }>();
  for (const [hostId, { host, children }] of recessGroups(scene, dimsById)) {
    const hostDims = itemRootGeometry(host, itemDims(host, dimsById)!, rootGeometry);
    const cutouts: RecessCutout[] = [];
    for (const child of children.slice(0, RECESS_MAX_CUTOUTS)) {
      const dims = itemDims(child, dimsById)!;
      const geometry = recessGeometry(host, hostDims, child, dims, poly);
      const cutout = geometry.supported
        ? geometry.cutout
        : recessCutoutOf(child, dims, child.position.y + (dims.resolvedRecessDepth ?? 0), child.rotationY);
      if (cutout) cutouts.push(cutout);
    }
    result.set(hostId, { cutouts, overflow: children.length > RECESS_MAX_CUTOUTS });
  }
  return result;
}

/** Host ids that exceed the cap, with the host and all their positive-depth children (ascending id) for the issue. */
export function recessOverflowOf(
  scene: Pick<SceneDocument, 'items'>,
  dimsById: ReadonlyMap<string, ProductDims>,
): { hostId: string; itemIds: string[] }[] {
  const overflow: { hostId: string; itemIds: string[] }[] = [];
  for (const [hostId, { children }] of recessGroups(scene, dimsById))
    if (children.length > RECESS_MAX_CUTOUTS) overflow.push({ hostId, itemIds: [hostId, ...children.map((c) => c.id)] });
  return overflow;
}

/**
 * Candidate query for new / move / reparent / replacement operations, asked on the PROPOSED scene
 * before commit; raw support alone never authorises an item. `candidateHost` is canonicalised by its
 * unique id in `scene.items` (the scene's copy, not the passed object, decides the root's pose), so a
 * clone cannot smuggle a different pose in; `guest` is the proposed guest pose and need not be in the
 * scene (any scene item with its id is ignored, so moving within one host never changes the count).
 * `rootGeometry` is the explicit strict-current override for the root.
 *
 * Failure `reason` is one of the CV2-09a2 vocabulary, an existing support/graph reason, or
 * `not-recessed` (the guest is ordinary: use the ordinary surface path).
 */
export function recessPlacement(
  scene: Pick<SceneDocument, 'items'>,
  products: ReadonlyMap<string, ProductDims>,
  guest: PlacedItem,
  candidateHost: Pick<PlacedItem, 'id'>,
  polygon: readonly Vec2[],
  rootGeometry?: RecessRootGeometryMap,
): RecessPlacementResult {
  const fail = (reason: RecessFailureReason): RecessPlacementResult => ({ supported: false, reason });
  const guestDims = itemDims(guest, products);
  if (!guestDims) return fail('unknown-product');
  if (guest.anchor !== 'SURFACE') return fail('not-recessed');
  if (!isRecessGuest(guestDims)) return fail(guestDims.recessPlacementReason ?? 'not-recessed');
  // CV2-04g: a CIRCLE flange only recesses into the ceiling.
  if (guestDims.recessShape === 'CIRCLE') return fail('recess-shape');

  const matches = scene.items.filter((item) => item.id === candidateHost.id);
  if (matches.length === 0) return fail('missing-host');
  if (matches.length > 1) return fail('ambiguous-host');
  const host = matches[0]!;
  if (host.id === guest.id) return fail('self-host');
  if (guest.parentItemId !== host.id) return fail('invalid-host');
  if (host.parentItemId !== undefined || (host.anchor !== 'FLOOR' && host.anchor !== 'WALL')) return fail('invalid-host');
  const rawHostDims = itemDims(host, products);
  if (!rawHostDims) return fail('unknown-host');
  if (isRecessWallHost(host, rawHostDims)) return fail('recess-wall-host');
  if (rawHostDims.acceptsRecessed !== true) return fail('recess-host-disabled');

  const poly = ensureCounterClockwise(polygon);
  const geometry = recessGeometry(host, itemRootGeometry(host, rawHostDims, rootGeometry), guest, guestDims, poly);
  if (!geometry.supported) return geometry;

  const others = (recessGroups(scene, products).get(host.id)?.children ?? []).filter((child) => child.id !== guest.id);
  if (others.length + 1 > RECESS_MAX_CUTOUTS) return fail('cutout-limit');
  const mine = footprintCorners(footprint(guest, guestDims, poly));
  for (const other of others) {
    const otherCorners = footprintCorners(footprint(other, itemDims(other, products)!, poly));
    if (recessFootprintsOverlap(mine, otherCorners)) return fail('recess-overlap');
  }
  return geometry;
}

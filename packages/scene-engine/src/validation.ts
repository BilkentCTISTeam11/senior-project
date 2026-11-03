/**
 * FR-DSN-26 — deterministic placement validation. Pure and side-effect free so the
 * editor runs it on every drag and the server re-runs it on save with identical results.
 * Also validates AI proposals (FR-AIX-04) — same rules, same engine.
 */
import {
  effectiveAnchor,
  toCaptureKey,
  type CapturedObject,
  type AnchorType,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { type PreviousAnchors } from './anchors';
import { surfaceHostOf, surfaceItemIndex, type PreviousSurfaceBindings } from './surfaceBindings';
import { surfaceSupport, SURFACE_BASE_TOLERANCE, SURFACE_NUMERIC_EPSILON } from './surfaceSupport';
import {
  isRecessGuest,
  isRecessWallHost,
  recessFootprintsOverlap,
  recessGeometry,
  withRootGeometry,
  RECESS_MAX_CUTOUTS,
  type RecessRootGeometryMap,
} from './recessPlacement';
import type { RecessPlacementReason } from './recessMetadata';
import {
  clearanceToWalls,
  convexPolygonsOverlap,
  distancePointToSegment,
  doorSwingPolygon,
  footprintCorners,
  footprintInsidePolygon,
  openingCollisionVolumes,
  openingFrameFootprint,
  swingArc,
  polygonDistance,
  placedItemRotationY,
  OPENING_FRAME_DEPTH,
  WINDOW_SILL_INWARD_REACH,
  type Footprint,
} from './geometry';
import { effectiveCapturedObjects } from './capturedEdits';
import { ensureCounterClockwise, pointInPolygon, wallsOf, type WallSegment } from './polygon';
import { floorElevationAt, footprintTouchesBothLevels } from './raisedAreas';
import { structureCorners } from './structures';
import { interiorWallFaces } from './structureOpenings';
import { walkwayClearance } from './walkway';
import { CEILING_EDGE_THICKNESS } from './extrude';
import { CURTAIN_RAIL_STANDOFF, railAt } from './curtainRails';
import { footprintOverlapsOpening, type HeightMap } from './openingCollision';
import { HEADROOM_BOTTOM, isHangingItem, localCeilingOver, tallerThanRoom } from './ceilingFit';

export const CAPTURED_OBSTACLE_MAX_BOTTOM = 1.0;
export const CAPTURED_FLOOR_TOUCH = 0.15;

/** Elevated boxes do not block walking; floor-touching fixtures do, regardless of anchor. */
export function isCapturedFloorObstacle(object: CapturedObject): boolean {
  const key = toCaptureKey(object.category, undefined, object.rawCategory);
  if (key === 'textiles.rug' || key.startsWith('textiles.rug.')
    || (effectiveAnchor(object) === 'FLOOR' && object.height <= 0.03)) return false;
  return object.visible && object.position.y < CAPTURED_OBSTACLE_MAX_BOTTOM
    && (object.position.y <= CAPTURED_FLOOR_TOUCH || effectiveAnchor(object) === 'FLOOR');
}

/** What the engine needs to know about a product; comes from the catalog, never from the client scene. */
export interface ProductDims {
  productId: string;
  width: number;
  depth: number;
  height: number;
  anchorType: AnchorType;
  allowedAnchors?: AnchorType[];
  /** Category support capability; guest validation is introduced in CV2-08a2. */
  carriesItems?: boolean;
  /** Catalog category slug (e.g. "hali", "sandalye"); drives the overlap exceptions below. */
  categorySlug?: string;
  /**
   * Task 61 review (C2): the catalogue `fixtureType` (CHANDELIER, PENDANT, SPOT, LED_STRIP, PANEL, LINEAR, …). Tells a
   * rod-hung ceiling item from a flush fixture for the headroom warnings; server and web set it from the product row
   * through `productDimsOf`. Missing means a rod-hung item (the pre-61 default of `isHeightAdjustable`).
   */
  fixtureType?: string;
  heightMap?: HeightMap | null;
  /**
   * CV2-09a2 recess inputs, all server-derived from catalogue data (CV2-09a1) and never client authority.
   * Missing means ordinary: false / 0 / null. Built for server and web by the shared `productDimsOf`.
   */
  acceptsRecessed?: boolean;
  /** Effective depth (m) of a positive-depth SURFACE guest; always 0 while `RECESS_ENABLED` is off. */
  resolvedRecessDepth?: number;
  recessShape?: string | null;
  recessPlacementReason?: RecessPlacementReason | null;
  recessEligible?: boolean;
  recessAssetId?: string | null;
  recessAssetVersion?: number | null;
}

/**
 * How an item behaves in overlap checks:
 * - rug: flat, anything may stand on it, never blocks a door or a walkway;
 * - table: has an open underside, chairs may tuck under it;
 * - chair: may sit partly under a table;
 * - solid: everything else.
 */
export type ProductKind = 'rug' | 'table' | 'chair' | 'solid';

const RUG_CATEGORIES = new Set(['hali', 'kilim', 'paspas']);
const TABLE_CATEGORIES = new Set(['yemek-masasi', 'sehpa', 'masa', 'calisma-masasi', 'yan-sehpa']);
const CHAIR_CATEGORIES = new Set(['sandalye', 'tabure', 'bar-taburesi']);
/** A curtain only makes sense over a window (task 18); flagged as a WARNING, never blocked — a
 *  purely decorative curtain elsewhere is a legitimate choice. */
export const CURTAIN_CATEGORIES = new Set(['perde']);
const CURTAIN_NOT_ON_RAIL_MESSAGE =
  'A curtain can only hang from a ceiling korniş or a wall rail. Add one over the window first.';
const CURTAIN_LEGACY_MESSAGE =
  'This curtain was saved before curtains had to hang from a korniş or a rail. Move it onto a ceiling korniş or a wall rail, or delete it.';
/** Floor items this thin are treated as rugs even without a category. */
const RUG_MAX_HEIGHT = 0.03;
/** Metres: a wall item wider than its wall by more than this is `WALL_TOO_SHORT`. */
export const WALL_LENGTH_EPSILON = 1e-6;
/**
 * Metres: how far a wall item's back face may sit inside its own wall line and still count as flush for the
 * room-boundary check (millimetre rounding of stored positions, float noise on slanted walls). Deeper sinks are
 * judged as they are (WALL_PENETRATION keeps its own, wider `wallTolerance`).
 */
export const WALL_FLUSH_EPSILON = 0.002;

export function productKind(dims: ProductDims, anchor: AnchorType = dims.anchorType): ProductKind {
  const slug = dims.categorySlug ?? '';
  if (anchor === 'FLOOR' && (RUG_CATEGORIES.has(slug) || dims.height <= RUG_MAX_HEIGHT))
    return 'rug';
  if (TABLE_CATEGORIES.has(slug)) return 'table';
  if (CHAIR_CATEGORIES.has(slug)) return 'chair';
  return 'solid';
}

export type Severity = 'BLOCK' | 'WARNING';

export type IssueCode =
  | 'ROOM_BOUNDARY'
  | 'VERTICAL_BOUNDARY'
  | 'STEP_STRADDLE'
  | 'ANCHOR_SURFACE'
  | 'ANCHOR_NO_LONGER_ALLOWED'
  | 'SURFACE_HOST_NO_LONGER_ALLOWED'
  | 'DOOR_SWING'
  | 'DOOR_CLEARANCE'
  | 'WALKWAY_CLEARANCE'
  | 'ITEM_OVERLAP'
  | 'CAPTURED_OVERLAP'
  | 'STRUCTURE_COLLISION'
  | 'WALL_PENETRATION'
  | 'OPENING_FRAME_COLLISION'
  | 'CURTAIN_NOT_ON_WINDOW'
  | 'WALL_ITEM_DETACHED'
  | 'WALL_TOO_SHORT'
  | 'CURTAIN_NOT_ON_RAIL'
  | 'TOO_TALL_FOR_ROOM'
  | 'CEILING_ITEM_LOW'
  | 'CEILING_ITEM_CLASH'
  | 'OPENING_ABOVE_CEILING'
  | 'UNKNOWN_PRODUCT';

export interface PlacementIssue {
  code: IssueCode;
  severity: Severity;
  /** Placed item id(s) involved. */
  itemIds: string[];
  message: string;
  /** Extra facts for localised messages (counts, widths, sub-kind). */
  details?: Record<string, string | number>;
}

export interface ItemClearance {
  itemId: string;
  /** Distance to each wall, index = wall index. */
  walls: number[];
  nearestWall: { wallIndex: number; distance: number } | null;
  /** Distance to every other item / captured object on the floor. */
  neighbours: { id: string; kind: 'item' | 'captured'; distance: number }[];
}

export interface ValidationResult {
  ok: boolean; // no BLOCKs
  issues: PlacementIssue[];
  clearances: ItemClearance[];
}

export interface ValidationOptions {
  previousAnchors?: PreviousAnchors;
  previousSurfaceBindings?: PreviousSurfaceBindings;
  /** FR-DSN-26 walkway width; SRS placeholder 0.60 m (OI-30). */
  walkwayWidth?: number;
  /** Tolerance for wall-anchored items sinking into the wall (metres). */
  wallTolerance?: number;
  /** Skip the walkway search (expensive) — e.g. while dragging; run it on drop/save. */
  skipWalkway?: boolean;
  /**
   * CV2-09a2: strict-current geometry of recess roots, keyed by productId, used only in the recess
   * path (never merged into the shared dims). The server's dims are already strict-current.
   */
  recessRootGeometry?: RecessRootGeometryMap;
}

const DEFAULTS: Required<
  Omit<ValidationOptions, 'previousAnchors' | 'previousSurfaceBindings' | 'recessRootGeometry'>
> = {
  walkwayWidth: 0.6,
  wallTolerance: 0.05,
  skipWalkway: false,
};

/** How close (beyond the frame's own depth) an item must be to an opening's wall to even be
 *  tested against its frame footprint — a cheap pre-filter, not the collision test itself. Wide
 *  enough to catch a corner item that is anchored to the *next* wall but physically spills over. */
const OPENING_PROXIMITY_MARGIN = 0.15;

export function footprintOf(
  item: SceneDocument['items'][number],
  dims: ProductDims,
  polygon: readonly Vec2[],
): Footprint {
  return {
    cx: item.position.x,
    cz: item.position.z,
    width: dims.width,
    depth: dims.depth,
    rotationY: placedItemRotationY(item, polygon),
  };
}

export function validateScene(
  room: RoomDocument,
  scene: SceneDocument,
  products: ReadonlyMap<string, ProductDims>,
  options: ValidationOptions = {},
): ValidationResult {
  const opt = { ...DEFAULTS, ...options };
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const walls = wallsOf(polygon);
  const issues: PlacementIssue[] = [];
  const clearances: ItemClearance[] = [];

  const surfaceIndex = surfaceItemIndex(scene);
  const surfaceHosts = new Map<string, string>();

  // Resolve footprints once.
  const placed: {
    id: string;
    dims: ProductDims;
    fp: Footprint;
    corners: Vec2[];
    anchor: AnchorType;
    item: SceneDocument['items'][number];
  }[] = [];
  for (const item of scene.items) {
    const dims = products.get(item.productId);
    if (!dims) {
      issues.push({
        code: 'UNKNOWN_PRODUCT',
        severity: 'BLOCK',
        itemIds: [item.id],
        message: 'This product is no longer available.',
      });
      continue;
    }
    const fp = footprintOf(item, dims, polygon);
    placed.push({
      id: item.id,
      dims,
      fp,
      corners: footprintCorners(fp),
      anchor: item.anchor,
      item,
    });
  }

  const captured = effectiveCapturedObjects(room, scene)
    .filter(isCapturedFloorObstacle)
    .map((c) => ({
      id: c.id,
      corners: footprintCorners({
        cx: c.position.x,
        cz: c.position.z,
        width: c.width,
        depth: c.depth,
        rotationY: c.rotationY,
      }),
    }));

  // Columns and interior walls (task 40) are solid from floor to ceiling.
  const structures = (room.structures ?? []).map((s) => ({ id: s.id, corners: structureCorners(s) }));

  const doorArcs = room.openings
    .filter((o) => o.type === 'DOOR')
    .map((o) => ({ id: o.id, poly: doorSwingPolygon(polygon, o) }))
    .filter((d): d is { id: string; poly: Vec2[] } => d.poly !== null);
  // The strip just inside every door (any swing direction): keep it free so the door stays usable.
  const doorFronts = room.openings
    .filter((o) => o.type === 'DOOR')
    .map((o) => ({ id: o.id, poly: doorFrontPolygon(polygon, o, opt.walkwayWidth) }))
    .filter((d): d is { id: string; poly: Vec2[] } => d.poly !== null);

  // Every door/window frame's world-space footprint, for OPENING_FRAME_COLLISION below — any
  // anchor type (floor, wall, surface or ceiling) can physically collide with the frame's 6 cm
  // protrusion into the room, not just wall-mounted items.
  interface OpeningFrame {
    wall: WallSegment;
    volumes: ReturnType<typeof openingCollisionVolumes>;
    type: RoomDocument['openings'][number]['type'];
    offset: number;
    width: number;
  }
  const openingFrames = room.openings
    .map((o): OpeningFrame | null => {
      const wall = walls[o.wallIndex];
      return wall
        ? { wall, volumes: openingCollisionVolumes(wall, o), type: o.type, offset: o.offset, width: o.width }
        : null;
    })
    .filter((f): f is OpeningFrame => f !== null);
  // Task 50-E: a door/window in an interior wall has a frame on both faces, and a door keeps the
  // walkway-wide strip in front of it clear on both sides.
  const structureFaces = new Map(
    (room.structures ?? [])
      .filter((s) => s.kind === 'WALL')
      .map((s, k) => [s.id, interiorWallFaces(s, k)] as const),
  );
  for (const o of room.structureOpenings ?? []) {
    const faces = structureFaces.get(o.structureId);
    if (!faces) continue;
    for (const face of faces) {
      openingFrames.push({ wall: face, volumes: openingCollisionVolumes(face, o), type: o.type, offset: o.offset, width: o.width });
      if (o.type === 'DOOR')
        doorFronts.push({ id: o.id, poly: openingFrameFootprint(face, o, opt.walkwayWidth).corners });
    }
    // 55-C: its leaf sweeps the face it opens toward (INWARD: the first face, OUTWARD: the other).
    if (o.type === 'DOOR' && o.swing !== 'NONE') {
      const face = o.swing.startsWith('INWARD') ? faces[0] : faces[1];
      doorArcs.push({ id: o.id, poly: swingArc(face, o, face.inwardNormal) });
    }
  }

  // Task 61 (B1): items taller than the room allows anywhere (`tallerThanRoom`) that rest at their lowest
  // legal y (their local floor; 0 for wall and ceiling items). Moving them cannot help, so poking through
  // the ceiling is a TOO_TALL_FOR_ROOM WARNING for them; a SURFACE guest inherits it from its host.
  const tooTall = new Set(
    placed
      .filter((p) => {
        if (p.anchor === 'SURFACE' || !tallerThanRoom(room, p.dims.height)) return false;
        const floor = p.anchor === 'FLOOR' ? floorElevationAt(room, p.fp.cx, p.fp.cz) : 0;
        return Math.abs(p.item.position.y - floor) <= 1e-3;
      })
      .map((p) => p.id),
  );
  /** Items with a vertical issue: the headroom warnings below do not pile onto them. */
  const verticalIssueIds = new Set<string>();

  const recessed: { id: string; hostId: string; corners: Vec2[] }[] = [];
  const seenItemIds = new Set<string>();
  for (const p of placed) {
    // Anchor surface (FR-DSN-04, CV2-07a): the stored anchor must be one of the product's effective
    // anchors; SURFACE also needs a host. An item saved earlier with the same product and anchor
    // keeps loading and saving when its category rule was narrowed since (C1): a WARNING only.
    const allowed = p.dims.allowedAnchors ?? [p.dims.anchorType];
    const previous = opt.previousAnchors?.get(p.id);
    const admitted = allowed.includes(p.anchor);
    const firstOccurrence = !seenItemIds.has(p.id);
    seenItemIds.add(p.id);
    const unchanged =
      firstOccurrence && previous?.productId === p.item.productId && previous.anchor === p.anchor;
    if (!admitted && !unchanged) {
      issues.push({
        code: 'ANCHOR_SURFACE',
        severity: 'BLOCK',
        itemIds: [p.id],
        message: `This item must be placed on a ${allowed.map(label).join(' or a ')}.`,
      });
    } else if (!admitted) {
      issues.push({
        code: 'ANCHOR_NO_LONGER_ALLOWED',
        severity: 'WARNING',
        itemIds: [p.id],
        message: `This item's ${label(p.anchor)} placement is no longer offered for its category.`,
      });
    }
    if (p.anchor === 'SURFACE') {
      const rawHost = surfaceHostOf(p.item, surfaceIndex);
      const host = rawHost ? placed.find((h) => h.item === rawHost) : undefined;
      const block = (reason: string) => issues.push({
        code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: host ? [p.id, host.id] : [p.id],
        message: 'This item needs a valid supporting surface.', details: { reason },
      });
      if (!host) {
        const reason = surfaceIndex.get(p.id) === null ? 'ambiguous-guest'
          : !p.item.parentItemId ? 'missing-host'
          : p.item.parentItemId === p.id ? 'self-host'
          : surfaceIndex.get(p.item.parentItemId) === null ? 'ambiguous-host'
          : !surfaceIndex.has(p.item.parentItemId) ? 'missing-host'
          : rawHost ? 'unknown-host' : 'invalid-host';
        block(reason);
      } else {
        surfaceHosts.set(p.id, host.id);
        const saved = opt.previousSurfaceBindings?.get(p.id);
        const sameBinding = saved?.productId === p.item.productId &&
          saved.parentItemId === host.id && saved.hostProductId === host.item.productId;
        if (isRecessGuest(p.dims)) {
          // CV2-09a2: a positive-depth guest needs a root that accepts recess (carriesItems is
          // independent), a wall kitchen/vanity unit never does, and the stored y is the derived base.
          recessed.push({ id: p.id, hostId: host.id, corners: p.corners });
          if (isRecessWallHost(host.item, host.dims)) block('recess-wall-host');
          else if (host.dims.acceptsRecessed !== true) {
            if (sameBinding) issues.push({
              code: 'SURFACE_HOST_NO_LONGER_ALLOWED', severity: 'WARNING', itemIds: [p.id, host.id],
              message: 'The saved supporting surface no longer accepts recessed items.',
              details: { kind: 'recess' },
            });
            else block('recess-host-disabled');
          }
          const geometry = recessGeometry(
            host.item, withRootGeometry(host.dims, opt.recessRootGeometry), p.item, p.dims, polygon,
          );
          if (!geometry.supported) block(geometry.reason);
          else if (!Number.isFinite(p.item.position.y) ||
            Math.abs(p.item.position.y - geometry.baseY) > SURFACE_BASE_TOLERANCE + SURFACE_NUMERIC_EPSILON)
            block('base-height');
        } else {
          // A request that cannot be honoured (invalid depth/shape/no current asset) never degrades silently.
          if (p.dims.recessPlacementReason) block(p.dims.recessPlacementReason);
          if (host.dims.carriesItems !== true) {
            if (sameBinding) issues.push({
              code: 'SURFACE_HOST_NO_LONGER_ALLOWED', severity: 'WARNING', itemIds: [p.id, host.id],
              message: 'The saved supporting surface no longer accepts new items.',
            });
            else block('host-disabled');
          }
          const support = surfaceSupport(host.fp, host.item.position.y, host.dims.height, host.dims.heightMap, p.fp);
          if (!support.supported) block(support.reason);
          else if (!Number.isFinite(p.item.position.y) ||
            Math.abs(p.item.position.y - support.topY) > SURFACE_BASE_TOLERANCE + SURFACE_NUMERIC_EPSILON)
            block('base-height');
        }
      }
    }

    // A wall item wider than its wall (CV2-12b) is kept centred on it and only warned about: its ends
    // then reach past the wall, so the boundary check softens for exactly that item.
    const itemWall = p.anchor === 'WALL' && p.item.wallIndex !== undefined ? walls[p.item.wallIndex] : undefined;
    const wallTooShort = itemWall !== undefined && p.dims.width > itemWall.length + WALL_LENGTH_EPSILON;

    // Room boundary. A wall item whose back face is at most WALL_FLUSH_EPSILON inside its OWN wall line (the
    // editor's millimetre rounding of a stored position, float noise on a slanted wall) is tested pulled flush onto
    // that wall, so it is not "outside the room". A deeper sink is tested as it stands; its ends past the wall's ends
    // or into a neighbouring wall are always caught.
    let boundaryCorners = p.corners;
    if (itemWall) {
      const sink = p.dims.depth / 2 - signedDistanceToWall(p.fp.cx, p.fp.cz, itemWall.start, itemWall.inwardNormal);
      if (sink > 0 && sink <= WALL_FLUSH_EPSILON) {
        boundaryCorners = footprintCorners({
          ...p.fp,
          cx: p.fp.cx + itemWall.inwardNormal[0] * sink,
          cz: p.fp.cz + itemWall.inwardNormal[1] * sink,
        });
      }
    }
    if (!footprintInsidePolygon(boundaryCorners, polygon)) {
      issues.push({
        code: 'ROOM_BOUNDARY',
        severity: wallTooShort ? 'WARNING' : 'BLOCK',
        itemIds: [p.id],
        message: 'Part of this item is outside the room.',
      });
    }

    // Floor/surface items cannot penetrate their local floor, and no item may stick through the
    // local ceiling — flat everywhere except under a dropped ceiling area (task 15).
    const localFloor =
      p.anchor === 'FLOOR' || p.anchor === 'SURFACE' ? floorElevationAt(room, p.fp.cx, p.fp.cz) : 0;
    // The lowest ceiling sampled anywhere over the footprint, not just its centre — a footprint that
    // straddles a dropped-ceiling area or the ceiling frame's lowered border can have its centre in
    // the full-height region while a corner sits under the lower one; the minimum keeps that corner
    // from silently poking through.
    const localCeiling = localCeilingOver(room, p.item, p.dims);
    // 54-B: a recessed ceiling spot sits partly inside the ceiling slab, at most its thickness.
    const recess =
      p.anchor === 'CEILING'
        ? Math.min(
            CEILING_EDGE_THICKNESS,
            Math.max(0, scene.lighting.fixtures?.find((f) => f.itemId === p.id)?.recess ?? 0),
          )
        : 0;
    const belowFloor = p.item.position.y < localFloor - 1e-6;
    if (belowFloor || Math.max(p.item.position.y, localFloor) + p.dims.height > localCeiling + recess + 1e-6) {
      verticalIssueIds.add(p.id);
      // Task 61 (D2/B1): a room edit made this item impossible to fit anywhere: a WARNING, so the design
      // still saves. Fixable cases (a dropped area or frame, a raised area, below the floor) stay BLOCK.
      const host = p.anchor === 'SURFACE' ? surfaceHosts.get(p.id) : undefined;
      if (!belowFloor && (p.anchor === 'SURFACE' ? host !== undefined && tooTall.has(host) : tooTall.has(p.id))) {
        issues.push({
          code: 'TOO_TALL_FOR_ROOM',
          severity: 'WARNING',
          itemIds: [p.id],
          message: 'This item is taller than the room.',
          details: { heightCm: Math.round(p.dims.height * 100), ceilingCm: Math.round(room.ceilingHeight * 100) },
        });
      } else {
        issues.push({
          code: 'VERTICAL_BOUNDARY',
          severity: 'BLOCK',
          itemIds: [p.id],
          message: 'Part of this item is below the floor or above the ceiling.',
        });
      }
    }
    if (
      p.anchor === 'FLOOR' &&
      footprintTouchesBothLevels(room, p.fp)
    ) {
      issues.push({
        code: 'STEP_STRADDLE',
        severity: 'BLOCK',
        itemIds: [p.id],
        message: 'This item spans both floor levels.',
      });
    }

    // Wall penetration: floor items must not sink into walls beyond the tolerance; wall items may touch.
    if (p.anchor === 'FLOOR' || p.anchor === 'SURFACE') {
      const wallDist = clearanceToWalls(p.corners, polygon);
      // A corner outside is already a boundary block; a corner inside but closer than −tolerance cannot happen,
      // so penetration reduces to "footprint crosses a wall": covered by footprintInsidePolygon. Nothing extra here.
      void wallDist;
    } else if (p.anchor === 'WALL') {
      const wall = p.item.wallIndex !== undefined ? walls[p.item.wallIndex] : undefined;
      if (!wall) {
        issues.push({
          code: 'WALL_PENETRATION',
          severity: 'BLOCK',
          itemIds: [p.id],
          message: 'Choose a wall for this item.',
        });
      } else {
        // The item's back face must sit on the wall line: centre depth/2 from the wall, within tolerance, and not through it.
        const d = signedDistanceToWall(p.fp.cx, p.fp.cz, wall.start, wall.inwardNormal);
        const expected = p.dims.depth / 2;
        if (d < expected - opt.wallTolerance) {
          issues.push({
            code: 'WALL_PENETRATION',
            severity: 'BLOCK',
            itemIds: [p.id],
            message: 'This item goes through the wall.',
          });
        } else if (
          d > expected + opt.wallTolerance &&
          // 57-D: a curtain on a korniş or rail hangs centred on its rod, the rail standoff out.
          !(
            CURTAIN_CATEGORIES.has(p.dims.categorySlug ?? '') &&
            d <= CURTAIN_RAIL_STANDOFF + opt.wallTolerance &&
            railAt(scene.curtainRails, p.item.wallIndex, projectAlongWall(p.fp.cx, p.fp.cz, wall))
          )
        ) {
          // CV2-12b: the back face floats off the wall (e.g. the room grew); WARNING only, the editor re-attaches it.
          issues.push({
            code: 'WALL_ITEM_DETACHED',
            severity: 'WARNING',
            itemIds: [p.id],
            message: 'This wall item is not on its wall.',
            details: { gap: Math.round((d - expected) * 100) / 100 },
          });
        }
        if (wallTooShort) {
          issues.push({
            code: 'WALL_TOO_SHORT',
            severity: 'WARNING',
            itemIds: [p.id],
            message: 'This item is wider than its wall.',
            details: { width: Math.round(p.dims.width * 100) / 100, length: Math.round(wall.length * 100) / 100 },
          });
        }

        // Curtain placement (task 18, WARNING only): the item's along-wall span must overlap a
        // WINDOW opening on the same wall — a decorative curtain elsewhere is still allowed.
        if (CURTAIN_CATEGORIES.has(p.dims.categorySlug ?? '')) {
          const along = projectAlongWall(p.fp.cx, p.fp.cz, wall);
          const half = p.dims.width / 2;
          const onAWindow = room.openings.some(
            (o) =>
              o.type === 'WINDOW' &&
              o.wallIndex === p.item.wallIndex &&
              along + half > o.offset &&
              o.offset + o.width > along - half,
          );
          if (!onAWindow) {
            issues.push({
              code: 'CURTAIN_NOT_ON_WINDOW',
              severity: 'WARNING',
              itemIds: [p.id],
              message: 'This curtain is not on a wall with a window.',
            });
          }
          // 54-C / 57-D: a curtain hangs only from a ceiling korniş or a wall rail on its wall.
          if (!railAt(scene.curtainRails, p.item.wallIndex, along)) {
            issues.push({
              code: 'CURTAIN_NOT_ON_RAIL',
              severity: 'BLOCK',
              itemIds: [p.id],
              message: CURTAIN_NOT_ON_RAIL_MESSAGE,
            });
          }
        }
      }
    }

    // 57-D: a curtain attaches to nothing but a korniş or a rail, so one standing on the floor, a
    // surface or the ceiling is blocked the same way. 57-D review: a curtain saved like this before 57-D (same id, product and anchor in the stored design) keeps
    // the design saveable: a WARNING asking to move it onto a korniş or rail or delete it (as C1's
    // ANCHOR_NO_LONGER_ALLOWED); a new or changed one is blocked.
    if (p.anchor !== 'WALL' && CURTAIN_CATEGORIES.has(p.dims.categorySlug ?? '')) {
      issues.push({
        code: 'CURTAIN_NOT_ON_RAIL',
        severity: unchanged ? 'WARNING' : 'BLOCK',
        itemIds: [p.id],
        message: unchanged ? CURTAIN_LEGACY_MESSAGE : CURTAIN_NOT_ON_RAIL_MESSAGE,
        ...(unchanged ? { details: { reason: 'legacy-anchor' } } : {}),
      });
    }

    // Opening frame collision (BLOCK) — any anchor type: a door/window frame protrudes
    // OPENING_FRAME_DEPTH into the room, and nothing may occupy that space, floor-standing
    // furniture included. The proximity filter skips items nowhere near the wall before paying
    // for the (still cheap) polygon overlap test. Exception: a curtain (task 18) is meant to hang
    // in front of a window, so it is exempt from that window's own frame — it still collides with
    // any door frame like everything else.
    const isCurtain = CURTAIN_CATEGORIES.has(p.dims.categorySlug ?? '');
    const curtainWall =
      isCurtain && p.anchor === 'WALL' && p.item.wallIndex !== undefined
        ? walls[p.item.wallIndex]
        : undefined;
    const curtainAlong = curtainWall ? projectAlongWall(p.fp.cx, p.fp.cz, curtainWall) : undefined;
    const curtainHalf = p.dims.width / 2;
    for (const oframe of openingFrames) {
      // Only the specific window this curtain is actually hanging over (same wall, along-wall span
      // overlapping that window's own offset/width) is exempt — a curtain must still collide
      // normally with every other opening, including a second window on the same wall or a
      // different window elsewhere in the room that it happens to geometrically overlap.
      if (
        isCurtain &&
        curtainAlong !== undefined &&
        oframe.type === 'WINDOW' &&
        oframe.wall.index === p.item.wallIndex &&
        curtainAlong + curtainHalf > oframe.offset &&
        oframe.offset + oframe.width > curtainAlong - curtainHalf
      ) {
        continue;
      }
      const distToWall = Math.min(
        ...p.corners.map((c) => distancePointToSegment(c, oframe.wall.start, oframe.wall.end)),
      );
      if (distToWall > Math.max(OPENING_FRAME_DEPTH, WINDOW_SILL_INWARD_REACH) + OPENING_PROXIMITY_MARGIN) continue;
      if (!oframe.volumes.some((volume) => footprintOverlapsOpening(
        p.fp, p.item.position.y, p.dims.height, p.dims.heightMap, volume,
      ))) continue;
      issues.push({
        code: 'OPENING_FRAME_COLLISION',
        severity: 'BLOCK',
        itemIds: [p.id],
        message: 'This item collides with a door or window frame.',
      });
      break;
    }

    // Column / interior wall (BLOCK, task 40): they reach from the floor to the ceiling, so nothing —
    // floor, wall, surface or ceiling item — can share their footprint. A rug is flat like the
    // other overlap rules treat it, and a flush fit (edge contact) is not an overlap.
    if (productKind(p.dims, p.anchor) !== 'rug') {
      const hit = structures.find((s) => convexPolygonsOverlap(p.corners, s.corners));
      if (hit) {
        issues.push({
          code: 'STRUCTURE_COLLISION',
          severity: 'BLOCK',
          itemIds: [p.id],
          message: 'This item goes into a column or wall.',
        });
      }
    }

    // Door swing (BLOCK) — solid floor items only; a rug under the arc and wall/ceiling items above it are fine.
    if (p.anchor === 'FLOOR' && productKind(p.dims, p.anchor) !== 'rug') {
      let inArc = false;
      for (const arc of doorArcs) {
        if (convexPolygonsOverlap(p.corners, arc.poly)) {
          issues.push({
            code: 'DOOR_SWING',
            severity: 'BLOCK',
            itemIds: [p.id],
            message: 'This item blocks a door from opening.',
          });
          inArc = true;
          break;
        }
      }
      // Door front (WARNING): the walkway-wide strip inside the doorway, also for outward-opening doors.
      if (!inArc) {
        for (const front of doorFronts) {
          if (convexPolygonsOverlap(p.corners, front.poly)) {
            issues.push({
              code: 'DOOR_CLEARANCE',
              severity: 'WARNING',
              itemIds: [p.id],
              message: `This item is closer than ${opt.walkwayWidth.toFixed(2)} m to a door.`,
              details: { width: opt.walkwayWidth },
            });
            break;
          }
        }
      }
    }
  }

  // More than four positive-depth guests on one root: one host-level BLOCK marking the host and all of
  // them (ascending id, whatever the item order); the saved scene never demotes a single sink by id.
  const recessedHosts = new Map<string, string[]>();
  const overflowHosts = new Set<string>();
  for (const r of recessed) recessedHosts.set(r.hostId, [...(recessedHosts.get(r.hostId) ?? []), r.id]);
  for (const [hostId, ids] of recessedHosts)
    if (ids.length > RECESS_MAX_CUTOUTS) {
      overflowHosts.add(hostId);
      issues.push({
        code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: [hostId, ...[...ids].sort()],
        message: 'This supporting surface has more recessed items than it can show.',
        details: { reason: 'cutout-limit' },
      });
    }
  const recessedById = new Map(recessed.map((r) => [r.id, r]));

  // One unordered warning per same-host guest pair. No exemption from any hard check above. Two recessed
  // footprints that intersect are one BLOCK instead (never also this warning); an ordinary guest over a
  // recessed guest keeps this single warning.
  const guests = placed.filter((p) => p.anchor === 'SURFACE' && surfaceHosts.has(p.id));
  for (let i = 0; i < guests.length; i++) for (let j = i + 1; j < guests.length; j++) {
    const a = guests[i]!, b = guests[j]!;
    if (surfaceHosts.get(a.id) !== surfaceHosts.get(b.id)) continue;
    const ra = recessedById.get(a.id), rb = recessedById.get(b.id);
    if (ra && rb) {
      // An over-cap host is already one BLOCK for all its openings; pairwise BLOCKs would only multiply
      // the output (quadratic) without adding information.
      if (!overflowHosts.has(ra.hostId) && recessFootprintsOverlap(ra.corners, rb.corners))
        issues.push({ code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: [a.id, b.id].sort(),
          message: 'Two recessed items overlap.', details: { reason: 'recess-overlap' } });
    } else if (convexPolygonsOverlap(a.corners, b.corners))
      issues.push({ code: 'ITEM_OVERLAP', severity: 'WARNING', itemIds: [a.id, b.id],
        message: 'Two items on the same supporting surface overlap.', details: { kind: 'surface-guests' } });
  }

  // Pairwise overlaps (WARNING) — floor-anchored items only (a chandelier above a table is not an overlap).
  const floorItems = placed.filter((p) => p.anchor === 'FLOOR');
  for (let i = 0; i < floorItems.length; i++) {
    for (let j = i + 1; j < floorItems.length; j++) {
      const a = floorItems[i]!,
        b = floorItems[j]!;
      const ka = productKind(a.dims, a.anchor);
      const kb = productKind(b.dims, b.anchor);
      // Rugs lie under everything.
      if (ka === 'rug' || kb === 'rug') continue;
      if (!convexPolygonsOverlap(a.corners, b.corners)) continue;
      // A chair may tuck under a table as long as its centre (the seat) stays outside the table top.
      if ((ka === 'table' && kb === 'chair') || (ka === 'chair' && kb === 'table')) {
        const chair = ka === 'chair' ? a : b;
        const table = ka === 'table' ? a : b;
        if (!pointInPolygon([chair.fp.cx, chair.fp.cz], table.corners)) continue;
        issues.push({
          code: 'ITEM_OVERLAP',
          severity: 'WARNING',
          itemIds: [chair.id, table.id],
          message: 'The chair is pushed too far under the table.',
          details: { kind: 'chair-under-table' },
        });
        continue;
      }
      issues.push({
        code: 'ITEM_OVERLAP',
        severity: 'WARNING',
        itemIds: [a.id, b.id],
        message: 'Two items overlap.',
      });
    }
    if (productKind(floorItems[i]!.dims, floorItems[i]!.anchor) === 'rug') continue;
    for (const c of captured) {
      if (convexPolygonsOverlap(floorItems[i]!.corners, c.corners)) {
        issues.push({
          code: 'CAPTURED_OVERLAP',
          severity: 'WARNING',
          itemIds: [floorItems[i]!.id],
          message: 'This item overlaps furniture you already own.',
        });
      }
    }
  }

  // Task 61 (owner Q2): a hanging item over walkable floor keeps HEADROOM_BOTTOM of headroom; over a
  // table or other furniture a low pendant is normal (WARNING only). One that reaches into a floor item
  // below it is a CEILING_ITEM_CLASH (WARNING). Items already in a vertical issue are left to that one.
  // Review C2: only rod-hung items (`isHangingItem`, from the product's `fixtureType`): a flush spot, panel,
  // LED strip or linear light has no drop to shorten, so under a ceiling frame or over a podium it gets no
  // permanent warning.
  for (const p of placed) {
    if (p.anchor !== 'CEILING' || verticalIssueIds.has(p.id)) continue;
    if (!isHangingItem(p.item, { fixtureType: p.dims.fixtureType ?? 'NONE', categorySlug: p.dims.categorySlug })) continue;
    const under = floorItems.filter(
      (f) => productKind(f.dims, f.anchor) !== 'rug' && convexPolygonsOverlap(p.corners, f.corners),
    );
    const bottom = p.item.position.y - floorElevationAt(room, p.fp.cx, p.fp.cz);
    if (under.length === 0 && bottom < HEADROOM_BOTTOM - 1e-6) {
      issues.push({
        code: 'CEILING_ITEM_LOW',
        severity: 'WARNING',
        itemIds: [p.id],
        message: `This ceiling item hangs lower than ${HEADROOM_BOTTOM.toFixed(2)} m above the floor.`,
        details: { bottomCm: Math.round(bottom * 100), minCm: Math.round(HEADROOM_BOTTOM * 100) },
      });
    }
    for (const f of under) {
      if (f.item.position.y + f.dims.height <= p.item.position.y + 1e-6) continue;
      issues.push({
        code: 'CEILING_ITEM_CLASH',
        severity: 'WARNING',
        itemIds: [p.id, f.id],
        message: 'This ceiling item reaches into the item below it.',
      });
    }
  }

  // Task 61 (owner Q1, S3/N2): room-wall doors and windows whose head is above the room's ceiling height —
  // the same rule as `isOpeningResizeSafe` (not the local ceiling, so a ceiling frame does not flag every
  // door). One aggregated room-level WARNING; the renderer clips them at the ceiling.
  const highOpenings = room.openings.filter((o) => o.sillHeight + o.height > room.ceilingHeight + 1e-6);
  if (highOpenings.length > 0) {
    issues.push({
      code: 'OPENING_ABOVE_CEILING',
      severity: 'WARNING',
      itemIds: [],
      message: `${highOpenings.length === 1 ? 'A door or window is' : `${highOpenings.length} doors or windows are`} taller than the ceiling.`,
      details: {
        count: highOpenings.length,
        headCm: Math.round(Math.max(...highOpenings.map((o) => o.sillHeight + o.height)) * 100),
        ceilingCm: Math.round(room.ceilingHeight * 100),
      },
    });
  }

  // Clearances (FR-DSN-19) for every placed item, incl. distance to captured objects.
  for (const p of placed) {
    const wallsD = clearanceToWalls(p.corners, polygon);
    let nearest: ItemClearance['nearestWall'] = null;
    wallsD.forEach((d, wi) => {
      if (!nearest || d < nearest.distance) nearest = { wallIndex: wi, distance: d };
    });
    const neighbours: ItemClearance['neighbours'] = [];
    for (const o of placed)
      if (o.id !== p.id && o.anchor === 'FLOOR' && p.anchor === 'FLOOR')
        neighbours.push({
          id: o.id,
          kind: 'item',
          distance: polygonDistance(p.corners, o.corners),
        });
    for (const c of captured)
      if (p.anchor === 'FLOOR')
        neighbours.push({
          id: c.id,
          kind: 'captured',
          distance: polygonDistance(p.corners, c.corners),
        });
    neighbours.sort((a, b) => a.distance - b.distance);
    clearances.push({ itemId: p.id, walls: wallsD, nearestWall: nearest, neighbours });
  }

  // The step is traversable, so raised areas are not walkway obstacles in this 2D search.
  // Walkway (WARNING): a continuous path ≥ walkwayWidth from the entrance door to every other opening.
  if (!opt.skipWalkway) {
    const obstacles = [
      ...floorItems.filter((p) => productKind(p.dims, p.anchor) !== 'rug').map((p) => p.corners),
      ...captured.map((c) => c.corners),
      ...structures.map((s) => s.corners),
    ];
    const blocked = walkwayClearance(polygon, room.openings, obstacles, opt.walkwayWidth);
    if (blocked.length > 0) {
      issues.push({
        code: 'WALKWAY_CLEARANCE',
        severity: 'WARNING',
        itemIds: [],
        message: `The path from the entrance to ${blocked.length === 1 ? 'an opening' : `${blocked.length} openings`} is narrower than ${opt.walkwayWidth.toFixed(2)} m.`,
        details: { count: blocked.length, width: opt.walkwayWidth },
      });
    }
  }

  return { ok: !issues.some((i) => i.severity === 'BLOCK'), issues, clearances };
}

/** Rectangle just inside a doorway: door width along the wall × `depth` into the room. */
function doorFrontPolygon(
  polygon: readonly Vec2[],
  opening: { wallIndex: number; offset: number; width: number },
  depth: number,
): Vec2[] | null {
  const wall = wallsOf(polygon)[opening.wallIndex];
  if (!wall) return null;
  const a: Vec2 = [
    wall.start[0] + wall.dir[0] * opening.offset,
    wall.start[1] + wall.dir[1] * opening.offset,
  ];
  const b: Vec2 = [a[0] + wall.dir[0] * opening.width, a[1] + wall.dir[1] * opening.width];
  const n = wall.inwardNormal;
  return [
    a,
    b,
    [b[0] + n[0] * depth, b[1] + n[1] * depth],
    [a[0] + n[0] * depth, a[1] + n[1] * depth],
  ];
}

function signedDistanceToWall(x: number, z: number, start: Vec2, inward: Vec2): number {
  return (x - start[0]) * inward[0] + (z - start[1]) * inward[1];
}

/** Distance along the wall (from its start, towards its end) of a point's projection — the same
 *  coordinate space as an opening's `offset`/`width`. */
function projectAlongWall(x: number, z: number, wall: WallSegment): number {
  return (x - wall.start[0]) * wall.dir[0] + (z - wall.start[1]) * wall.dir[1];
}

function label(anchor: AnchorType): string {
  return { FLOOR: 'floor', WALL: 'wall', CEILING: 'ceiling', SURFACE: 'surface' }[anchor];
}

/**
 * FR-DSN-26 — deterministic placement validation. Pure and side-effect free so the
 * editor runs it on every drag and the server re-runs it on save with identical results.
 * Also validates AI proposals (FR-AIX-04) — same rules, same engine.
 */
import {
  effectiveAnchor,
  getCaptureKeyDef,
  toCaptureKey,
  type CapturedObject,
  type AnchorType,
  type DesignZone,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { type PreviousAnchors } from './anchors';
import { effectiveFit, roomOpenings, type OpeningFitSpec } from './openingProducts';
import { POCKET_MIN_WALL_DEPTH, slideFaceOf, slideModeOfSpec, slideNeedsRun, slideSideOf, slideStackSpace, SURFACE_RAIL_TOP } from './slidingDoors';
import { WALL_THICKNESS } from './extrude';
import { surfaceHostOf, surfaceItemIndex, type PreviousSurfaceBindings } from './surfaceBindings';
import { wallFloorIssues, wallOverlapIssues, type OverlapGuard } from './wallItemChecks';
import { BEDDING_STACK_ALLOWANCE, beddingLayerOf, beddingLayersDiffer, hostCarriesGuest, softSeatFraction, softSeatRange, softSeatSupport } from './softHost';
import { surfaceSupport, SURFACE_BASE_TOLERANCE, SURFACE_NUMERIC_EPSILON } from './surfaceSupport';
import { TABLE_LEG_SIZE, type ChairCategory, type LocalRect, type TableZonesByChair } from './tableObstacles';
import {
  isCeilingRecessGuest,
  isRecessGuest,
  isRecessWallHost,
  recessFootprintsOverlap,
  recessGeometry,
  RECESS_MAX_CUTOUTS,
  type RecessRootGeometryMap,
} from './recessPlacement';
import type { RecessPlacementReason } from './recessMetadata';
import { ceilingRecessIssues, ceilingRecessShapeMismatch } from './recessCeiling';
import { CURTAIN_CATEGORIES, effectiveCeilingRecess } from './mountRules';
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
  effectiveDoorClearanceOnWall,
  pocketRunZones,
  polygonDistance,
  placedItemRotationY,
  OPENING_FRAME_DEPTH,
  WINDOW_SILL_INWARD_REACH,
  type Footprint,
} from './geometry';
import { effectiveCapturedObjects } from './capturedEdits';
import { designLayerIssues, type DesignIssueCode, type DesignObstacle } from './designZones';
import { designOf, effectiveRoom, type DesignRoom } from './effectiveRoom';
import { obstacleHit, WALKWAY_OBSTACLE_MAX_BASE_Y } from './designObstacles';
import { ceilingOpeningItemIssues, ceilingOpeningProductIssues, type CeilingOpeningEnv } from './ceilingOpenings';
import { capturedPairOverlaps } from './capturedPairs';
import { convexIntersectionArea } from './layout/cohesion';
import { ensureCounterClockwise, pointInPolygon, wallsOf, type WallSegment } from './polygon';
import { floorElevationAt, footprintTouchesBothLevels } from './raisedAreas';
import { isHangingWall, structureBottom, structureCorners } from './structures';
import { interiorWallFaces } from './structureOpenings';
import { walkwayClearance } from './walkway';
import { layerOfCurtain, openingOfRail, openingTakesCurtainRail, railAt, railLayerStandoff } from './curtainRails';
import { skirtingIssues } from './skirting/issues';
import { curtainLayerIssues, type CurtainLayerRole } from './curtainLayers';
import { footprintOverlapsOpening, type HeightMap } from './openingCollision';
import { HEADROOM_BOTTOM, isHangingItem, tallerThanRoom, verticalFit } from './ceilingFit';
import { itemDims, itemRootGeometry } from './itemDims';
import { externalItemIssues } from './externalItems';
import { paramSpecIssues, type ItemParamsBaseline } from './paramValidation';
import type { ParamDims } from './paramQuant';
import { customFurnitureIssues, issueKey, templateIssues, type CustomFurnitureBaseline } from './customFurniture';
import type { TemplateCatalog } from './templateCatalog';
import { compositionReport, structuralCompositionIssues, type ModularBaseline, type ModularCatalog } from './compositions';
import { deriveRuns } from './runs/layout';
import { RUN_GEOMETRIC_CODES, runIssues } from './runs/issues';
import { runParts, type RunPartsResult } from './runs/parts';
import { storageFrontIssues } from './storage/front';
import { shelfCellKey, shelfSupport, type ShelfHost } from './storage/cells';
import { storageShelfHost } from './storage/shelfHost';
import { itemWallSegment } from './runs/walls';
import type { RunsLayout } from './runs/types';
import { DRAPE_OFFSET_TOLERANCE, DRAPE_ROTATION_TOLERANCE, drapeOf, isDrapedLayerZero, supportDimsOf, type DrapeMeta, type FoldMeta } from './drape';
import { beddingSpotLocal } from './bedding';
import { itemSurfaceSupport, restPlaneY } from './surfacePlacement';

export const CAPTURED_OBSTACLE_MAX_BOTTOM = 1.0;
export const CAPTURED_FLOOR_TOUCH = 0.15;
/** Prod-A9: nearest neighbours kept per item in `clearances` (editor UI draws at most 2). */
export const MAX_CLEARANCE_NEIGHBOURS = 4;
/** Issue B: max ITEM_OVERLAP issues emitted per validateScene call (response size cap). */
export const MAX_ITEM_OVERLAP_ISSUES = 50;
/** Issue B: max AABB-overlapping pair checks per validateScene call (covers 400*399/2 = 79,800 exactly while guarding huge direct inputs). */
export const MAX_OVERLAP_PAIR_CHECKS = 100_000;

type Box2 = { x0: number; x1: number; z0: number; z1: number };
function polyAabb(corners: readonly Vec2[]): Box2 {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of corners) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return { x0, x1, z0, z1 };
}
function aabbMeet(a: Box2, b: Box2): boolean {
  return a.x0 <= b.x1 && b.x0 <= a.x1 && a.z0 <= b.z1 && b.z0 <= a.z1;
}
function aabbDistance(a: Box2, b: Box2): number {
  const dx = a.x1 < b.x0 ? b.x0 - a.x1 : b.x1 < a.x0 ? a.x0 - b.x1 : 0;
  const dz = a.z1 < b.z0 ? b.z0 - a.z1 : b.z1 < a.z0 ? a.z0 - b.z1 : 0;
  return Math.hypot(dx, dz);
}

/** Issue B: tracks emitted ITEM_OVERLAP issues and pair checks across all overlap passes. */
function createOverlapTracker(maxIssues = MAX_ITEM_OVERLAP_ISSUES, maxChecks = MAX_OVERLAP_PAIR_CHECKS) {
  let emitted = 0;
  let total = 0;
  let checks = 0;
  let truncated = false;
  const guard: OverlapGuard = {
    canCheck() {
      if (checks >= maxChecks) {
        truncated = true;
        return false;
      }
      checks++;
      return true;
    },
    recordMatch() {
      total++;
      if (emitted < maxIssues) {
        emitted++;
        return true;
      }
      truncated = true;
      return false;
    },
  };
  return {
    guard,
    summary(): OverlapSummary | undefined {
      return truncated ? { shown: emitted, total, truncated: true } : undefined;
    },
  };
}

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
  /**
   * Task 63: guest category slugs this (FLOOR) host accepts although `carriesItems` is false (cushions on a sofa or bed),
   * and the seat height as a fraction of the model height they rest at. Server-derived like the other capabilities.
   */
  softHostGuests?: readonly string[];
  softHostSeatFraction?: number | null;
  /** Task 63: the product name, only so issue details can name the items (`ITEM_OVERLAP`). */
  name?: string;
  /** CV2-21 §3.5: the catalogue's curtain type of a `perde` product (null/absent = untyped: the layer role falls back to the name). */
  curtainType?: CurtainLayerRole | null;
  /** Catalog category slug (e.g. "hali", "sandalye"); drives the overlap exceptions below. */
  categorySlug?: string;
  /**
   * Task 61 review (C2): the catalogue `fixtureType` (CHANDELIER, PENDANT, SPOT, LED_STRIP, PANEL, LINEAR, …). Tells a
   * rod-hung ceiling item from a flush fixture for the headroom warnings; server and web set it from the product row
   * through `productDimsOf`. Missing means a rod-hung item (the pre-61 default of `isHeightAdjustable`).
   */
  fixtureType?: string;
  /** CV3-01b §6.4: the category id a template slot accepts a guest by (ids are stable, slugs are not). */
  categoryId?: string;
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
  /**
   * 66-E E0: draped bedding metadata (`drape.ts`). Set by `productDimsOf` only with `drapeEnabled === true` from the strict-current
   * validated asset of a drape leaf whose metadata describes its bounds; absent means a flat product. `fold` is the folded model's bounds.
   */
  drape?: DrapeMeta;
  fold?: FoldMeta;
  /** CV2-16e0b: stretch axes, kit and spec facts of a product with a `paramSpec` (see `ParamDims`). */
  paramAxes?: ParamDims['paramAxes'];
  kit?: ParamDims['kit'];
  paramMeta?: ParamDims['paramMeta'];
  /**
   * CV2-16d0c: set when the product has a door/window spec (`ProductOpeningSpec`): its type and operation, the sliding track and stack
   * side, and the outer size the opening is fitted to. Present means the product belongs in an opening, not in the room as an item
   * (`OPENING_PRODUCT_AS_ITEM`).
   */
  openingSpec?: OpeningFitSpec & {
    slideDepth?: number | null;
    width: number;
    height: number;
    /**
     * CV2-16g1b-1a-i: the product is still offered (`productDimsOf` sets it from the server's `placeable` / the editor product's
     * `available`). `false` = delisted: the editor then draws the procedural swinging leaf, so validation keeps the arc too.
     * Absent = available (hand-built dims, the AI pipeline).
     */
    available?: boolean;
  };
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

/**
 * AI-07 E6c: how far from its wall a WALL item's centre belongs. A curtain hanging from a rail on its wall (`railAt` at
 * `along`) is centred on the rod: `CURTAIN_RAIL_STANDOFF` off the wall for the legacy line, and CV2-21 `railLayerStandoff` of the slot
 * the curtain's rail gives it (`layerOfCurtain`; an unassigned curtain hangs at layer 0). Every other wall item has its back
 * face on the wall (`depth / 2`). Shared by the wall re-attachment (`wallReproject.ts`) and the AI layout solver; a caller must hand
 * it the scene (and the item) so a front-layer curtain is never pulled back to the legacy line.
 */
export function wallCentreDistance(
  dims: Pick<ProductDims, 'depth' | 'categorySlug'>,
  scene: Pick<SceneDocument, 'curtainRails'>,
  item: Pick<PlacedItem, 'id' | 'wallIndex'>,
  along: number,
): number {
  if (!CURTAIN_CATEGORIES.has(dims.categorySlug ?? '')) return dims.depth / 2;
  const rail = railAt(scene.curtainRails, item.wallIndex, along);
  return rail === null ? dims.depth / 2 : railLayerStandoff(rail, layerOfCurtain(scene, rail.id, item.id) ?? 0);
}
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

/**
 * CV2-16e0a (spec 2.3, 6.1): `params` is exclusive with `config`; `host` is exclusive with `runId`, `slot`, `compositionId`
 * and `parentItemId`. A BLOCK, one issue per offending item, naming the clashing fields.
 */
export function itemParamIssues(scene: Pick<SceneDocument, 'items'>): PlacementIssue[] {
  const issues: PlacementIssue[] = [];
  for (const item of scene.items) {
    const clashes: string[] = [];
    if (item.params !== undefined && item.config !== undefined) clashes.push('params+config');
    if (item.host !== undefined)
      for (const key of ['runId', 'slot', 'compositionId', 'parentItemId'] as const)
        if (item[key] !== undefined) clashes.push(`host+${key}`);
    if (clashes.length)
      issues.push({
        code: 'PARAM_EXCLUSIVE',
        severity: 'BLOCK',
        itemIds: [item.id],
        message: 'A resized item cannot be a configured module, and a hosted item cannot belong to a run, slot, composition or surface.',
        details: { clashes: clashes.join(',') },
      });
  }
  return issues;
}

/** Fallback without the table's model (server, proxy box, not loaded yet): a square leg at each corner of the footprint. */
function tableLegZones(corners: readonly (readonly [number, number])[]): [number, number][][] {
  if (corners.length !== 4) return [];
  return corners.map((c, i) => {
    const next = corners[(i + 1) % 4]!, prev = corners[(i + 3) % 4]!;
    const unit = (to: readonly [number, number]): [number, number] => {
      const dx = to[0] - c[0], dz = to[1] - c[1], len = Math.hypot(dx, dz) || 1;
      return [(dx / len) * TABLE_LEG_SIZE, (dz / len) * TABLE_LEG_SIZE];
    };
    const u = unit(next), v = unit(prev);
    return [[c[0], c[1]], [c[0] + u[0], c[1] + u[1]], [c[0] + u[0] + v[0], c[1] + u[1] + v[1]], [c[0] + v[0], c[1] + v[1]]];
  });
}

/** A table's item-local obstacle rectangles on the floor, turned and moved with the table (as `footprintCorners`). */
function placedZones(zones: readonly LocalRect[], table: Footprint): [number, number][][] {
  const c = Math.cos(table.rotationY),
    s = Math.sin(table.rotationY);
  return zones.map((r) =>
    ([[r.minX, r.minZ], [r.maxX, r.minZ], [r.maxX, r.maxZ], [r.minX, r.maxZ]] as const).map(
      ([x, z]): [number, number] => [table.cx + x * c + z * s, table.cz - x * s + z * c],
    ),
  );
}

export function productKind(dims: ProductDims, anchor: AnchorType = dims.anchorType): ProductKind {
  const slug = dims.categorySlug ?? '';
  if (anchor === 'FLOOR' && (RUG_CATEGORIES.has(slug) || dims.height <= RUG_MAX_HEIGHT))
    return 'rug';
  if (TABLE_CATEGORIES.has(slug)) return 'table';
  if (CHAIR_CATEGORIES.has(slug)) return 'chair';
  return 'solid';
}

/**
 * The overlap rule of two floor items: null when they may share the floor like this (no contact, a rug, a chair tucked under a
 * table with its seat clear), otherwise what `ITEM_OVERLAP` says about the pair. `validateScene` and the set layout both use it.
 */
export function floorPairConflict(
  a: PlacedEntry,
  b: PlacedEntry,
  kindA: ProductKind,
  kindB: ProductKind,
  tableObstacles?: ValidationOptions['tableObstacles'],
): Pick<PlacementIssue, 'itemIds' | 'message' | 'details'> | null {
  if (kindA === 'rug' || kindB === 'rug' || !convexPolygonsOverlap(a.corners, b.corners)) return null;
  // A chair may tuck under a table as long as its centre (the seat) stays outside the table top.
  if ((kindA === 'table' && kindB === 'chair') || (kindA === 'chair' && kindB === 'table')) {
    const chair = kindA === 'chair' ? a : b;
    const table = kindA === 'table' ? a : b;
    const seatUnder = pointInPolygon([chair.fp.cx, chair.fp.cz], table.corners);
    // A tucked chair that still hits a leg or the base is just as wrong (z8tj1hyzyf): the seat clears the top, they do not.
    const zones = tableObstacles?.get(table.id)?.[chair.dims.categorySlug as ChairCategory];
    const hitsLeg =
      !seatUnder &&
      (zones?.length ? placedZones(zones, table.fp) : tableLegZones(table.corners)).some((zone) =>
        convexPolygonsOverlap(chair.corners, zone),
      );
    if (!seatUnder && !hitsLeg) return null;
    return {
      itemIds: [chair.id, table.id],
      message: seatUnder ? 'The chair is pushed too far under the table.' : 'The chair hits a leg or the base of the table.',
      details: { kind: seatUnder ? 'chair-under-table' : 'chair-table-leg' },
    };
  }
  return { itemIds: [a.id, b.id], message: 'Two items overlap.' };
}

export type Severity = 'BLOCK' | 'WARNING';

export type IssueCode =
  // LV-8 ADR-1 stage 1b: the design layer (`designLayerIssues`; WARNING when the stored layer already had it, BLOCK when new or changed).
  | DesignIssueCode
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
  // M9-1d C3: two captured boxes overlap each other (no placed item involved). Advisory only.
  | 'CAPTURED_PAIR_OVERLAP'
  | 'STRUCTURE_COLLISION'
  // LV-8f §3.4: an item runs into a design joinery box or a partial lining (`designOf(room).obstacles`); a kitchen-run member gets the run code instead
  | 'JOINERY_ITEM_OVERLAP'
  | 'JOINERY_RUN_OVERLAP'
  | 'WALL_PENETRATION'
  | 'OPENING_FRAME_COLLISION'
  | 'CURTAIN_NOT_ON_WINDOW'
  | 'WALL_ITEM_DETACHED'
  | 'WALL_TOO_SHORT'
  | 'CURTAIN_NOT_ON_RAIL'
  // CV2-21 layered curtain rails (curtainLayers.ts `curtainLayerIssues`)
  | 'CURTAIN_LAYER_DUPLICATE'
  | 'CURTAIN_LAYER_STALE'
  | 'CURTAIN_LAYER_UNASSIGNED'
  | 'CURTAIN_LAYER_TIGHT'
  // CV2-16d0c opening products (openingProductIssues)
  | 'OPENING_PRODUCT_MISFIT'
  | 'OPENING_PRODUCT_TYPE_MISMATCH'
  | 'OPENING_PRODUCT_AS_ITEM'
  | 'DOOR_SLIDE_CLEARANCE'
  // CV2-16g1b-1a-ii sliding door rules (openingProductIssues)
  | 'OPENING_SLIDE_NO_SPACE'
  | 'OPENING_POCKET_WALL_THIN'
  | 'DOOR_POCKET_RUN_ITEM'
  | 'TOO_TALL_FOR_ROOM'
  | 'CEILING_ITEM_LOW'
  | 'CEILING_ITEM_CLASH'
  | 'OPENING_ABOVE_CEILING'
  | 'UNKNOWN_PRODUCT'
  // CV3-01a custom furniture (customFurniture.ts)
  | 'RUN_UNKNOWN'
  | 'RUN_ITEM_UNCONFIGURED'
  | 'SLOT_HOST_INVALID'
  | 'CORNER_NOT_RECIPROCAL'
  | 'RUN_DUPLICATE_ID'
  | 'RUN_ITEM_LIMIT'
  | 'SLOT_DUPLICATE'
  | 'SLOT_LIMIT'
  | 'ITEM_DUPLICATE_ID'
  // CV3-01b template rules (customFurniture.ts `templateIssues`)
  | 'CONFIG_REQUIRED'
  | 'CONFIG_TEMPLATE_UNKNOWN'
  | 'CONFIG_LINE_UNAVAILABLE'
  | 'CONFIG_REVISION_STALE'
  | 'CONFIG_INVALID'
  | 'CONFIG_REVISION_RETIRED'
  | 'RUN_MODULE_NOT_TEMPLATE'
  | 'SLOT_KEY_UNKNOWN'
  | 'SLOT_GUEST_NOT_ACCEPTED'
  // CV3-03 run engine, structural (runs/structural.ts)
  | 'RUN_ITEM_UNPLACED'
  | 'RUN_OFFSET_ORPHAN'
  | 'RUN_KIND_MISMATCH'
  | 'RUN_LINE_MIXED'
  | 'RUN_MODULE_OVERLAP'
  | 'RUN_PLINTH_MISMATCH'
  | 'CORNER_INVALID'
  | 'CORNER_MODULE_MISPLACED'
  | 'CORNER_CONFLICT'
  | 'SLOT_GUEST_IN_RUN'
  // CV3-03 run engine, geometric and warnings (runs/issues.ts)
  | 'RUN_DETACHED'
  | 'RUN_OVERFLOW'
  | 'RUN_SPAN_OVERLAP'
  | 'RUN_OPENING_CONFLICT'
  | 'WALL_UNIT_OVER_WINDOW'
  | 'RUN_STACK_CONFLICT'
  | 'CORNER_MISMATCH'
  | 'CORNER_COLLISION'
  | 'BLIND_CORNER_CLEARANCE'
  | 'RUN_GAP'
  | 'CORNER_GAP'
  | 'CORNER_DEAD'
  // CV3-04 run parts: structural (runs/structural.ts) and warnings (runs/parts.ts)
  | 'RUN_PART_INVALID'
  | 'WORKTOP_CUTOUT_UNCUT'
  | 'WORKTOP_CORNER_OPEN'
  // CV3-09 storage run fronts (storage/front.ts)
  | 'STORAGE_FRONT_BLOCKED'
  // MOD-1a modular compositions (compositions.ts)
  | 'COMPOSITION_UNKNOWN'
  | 'COMPOSITION_DUPLICATE_ID'
  | 'COMPOSITION_MEMBER_MISMATCH'
  | 'COMPOSITION_MEMBER_INVALID'
  | 'COMPOSITION_INVALID'
  | 'COMPOSITION_SYSTEM_UNKNOWN'
  | 'COMPOSITION_SYSTEM_UNAVAILABLE'
  | 'COMPOSITION_REVISION_STALE'
  | 'COMPOSITION_REVISION_RETIRED'
  | 'COMPOSITION_FINISH_MISMATCH'
  | 'COMPOSITION_MEMBER_MISSING'
  | 'COMPOSITION_LAYOUT_MISMATCH'
  | 'COMPOSITION_SELF_OVERLAP'
  | 'COMPOSITION_OPEN_END'
  | 'COMPOSITION_UNEVEN_FLOOR'
  // CV2-16e0a item params and host (itemParamIssues)
  | 'PARAM_EXCLUSIVE'
  // PRO-V1-8 off-platform items (externalItemIssues)
  | 'EXTERNAL_ITEM_INVALID'
  // CV2-16e0b catalogue-dependent param rules (paramSpecIssues)
  | 'PARAM_NOT_ALLOWED'
  | 'PARAM_OUT_OF_RANGE'
  | 'PARAM_OFF_STEP'
  | 'HOST_KIND_NOT_ALLOWED'
  // CV2-25a1 skirting-v1 WARNINGs (skirting/issues.ts)
  | 'BASEBOARD_WALL_UNRESOLVED'
  | 'BASEBOARD_PROFILE_UNKNOWN';

export interface PlacementIssue {
  code: IssueCode;
  severity: Severity;
  /** Placed item id(s) involved. */
  itemIds: string[];
  message: string;
  /** Extra facts for localised messages (counts, widths, sub-kind). */
  details?: Record<string, string | number>;
}

/**
 * Task 61 (S3/N2): the room-wall doors and windows whose head is above `room.ceilingHeight` (the room ceiling, not a
 * local ceiling frame). The validator's aggregated OPENING_ABOVE_CEILING WARNING lists exactly these; task 59's issues
 * panel shows one entry per opening from this predicate rather than a copy of the rule.
 */
export function roomOpeningsAboveCeiling<O extends { sillHeight: number; height: number }>(
  room: { openings: readonly O[]; ceilingHeight: number },
): O[] {
  return room.openings.filter((o) => o.sillHeight + o.height > room.ceilingHeight + 1e-6);
}

export interface ItemClearance {
  itemId: string;
  /** Distance to each wall, index = wall index. */
  walls: number[];
  nearestWall: { wallIndex: number; distance: number } | null;
  /** Distance to every other item / captured object on the floor. */
  neighbours: { id: string; kind: 'item' | 'captured'; distance: number }[];
}

export interface OverlapSummary {
  /** Number of ITEM_OVERLAP issues included in `issues`. */
  shown: number;
  /** Number of overlapping pairs detected before hitting the check guard. */
  total: number;
  /** True when additional overlaps were omitted or pair checks hit the CPU guard. */
  truncated: true;
}

export interface ValidationResult {
  ok: boolean; // no BLOCKs
  issues: PlacementIssue[];
  clearances: ItemClearance[];
  /** Issue B: present only when ITEM_OVERLAP output or pair checks were truncated. */
  overlapSummary?: OverlapSummary;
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
   * By table item id: where its model's lower structure stands, per kind of seat (`createTableZoneRaster`). A table
   * without an entry, or with no zone for the seat, falls back to a square leg at each corner.
   */
  tableObstacles?: ReadonlyMap<string, TableZonesByChair>;
  /**
   * CV2-09a2: strict-current geometry of recess roots, keyed by productId, used only in the recess
   * path (never merged into the shared dims). The server's dims are already strict-current.
   */
  recessRootGeometry?: RecessRootGeometryMap;
  /**
   * CV3-04a review mn4: a precomputed `runParts` result of this very scene (derived poses, the same templates and dims);
   * its issues are used as they are. Without it `validateScene` computes it.
   */
  runParts?: RunPartsResult;
  /** CV3-01a: the stored scene's custom-furniture issues (`customFurnitureBaselineOf`); those stay WARNINGs. */
  previousCustomFurniture?: CustomFurnitureBaseline;
  /**
   * CV3-01b §6.1: the template catalogue for the template rules (`templateIssues`). Defaults to the one the baseline
   * was built with; with neither, those rules are not run (the server always passes one).
   */
  templates?: TemplateCatalog;
  /**
   * MOD-1a §3.2: the modular catalogue for the catalogue-dependent `COMPOSITION_*` rules. Defaults to the one the
   * baseline was built with; with neither, only the catalogue-free composition rules run. Server callers must always
   * pass one (an empty Map when no system is loaded): a composition then gets `COMPOSITION_SYSTEM_UNKNOWN`, never a
   * silent pass.
   */
  modular?: ModularCatalog;
  /** MOD-1a: the stored scene's composition baseline (`modularBaselineOf`). */
  previousModular?: ModularBaseline;
  /**
   * MOD-1a: the product ids the reader may see, for `COMPOSITION_MEMBER_MISSING` (the server passes them); absent =
   * that code is not evaluated. The dims map is not used for it.
   */
  visibleProductIds?: ReadonlySet<string>;
  /**
   * CV2-16e0b: the stored scene's params/host (`itemParamsBaselineOf`); a value kept as stored is a WARNING, a new or
   * changed one a BLOCK. Absent = every value counts as new.
   */
  previousItemParams?: ItemParamsBaseline;
  /**
   * CV2-16d0c: the stored scene's door/window products by opening id (`previousOpeningProductsOf`), the baseline of
   * `DOOR_SLIDE_CLEARANCE`: a sliding product that is new or changed on its opening may BLOCK, an unchanged one only warns.
   * Absent means no baseline, so it only warns.
   */
  previousOpeningProducts?: ReadonlyMap<string, string>;
  /**
   * LV-8 ADR-1: the stored scene's `designZones`, the baseline of the layer's issues: a zone identical to the stored one only warns
   * (a room edit changed under it), a new or changed zone blocks. Absent = every zone counts as new.
   */
  previousDesignZones?: readonly DesignZone[];
  /**
   * LV-8g: what only the API knows about a skylight's room (top storey, stairwell cuts); absent = not evaluated (the editor's local validation).
   * Passed only when the layer holds a CEILING_OPENING.
   */
  ceilingOpeningEnv?: CeilingOpeningEnv;
  /**
   * LV-8g: the stored scene's items, so a ceiling item next to a skylight that is kept exactly as stored (and whose opening is unchanged) only
   * warns while a new or moved one blocks. Absent = every item counts as new.
   */
  previousItems?: readonly PlacedItem[];
  /**
   * LV-8g-3 hook (nothing passes it yet): the clear size of the catalogue products bound to skylights, for `CEILING_OPENING_PRODUCT_SIZE`.
   */
  openingProductSizes?: ReadonlyMap<string, { clearWidth: number; clearHeight: number }>;
}

const DEFAULTS: Required<
  Omit<
    ValidationOptions,
    'previousAnchors' | 'previousSurfaceBindings' | 'recessRootGeometry' | 'previousCustomFurniture' | 'templates' | 'runParts' | 'modular' | 'previousModular' | 'visibleProductIds' | 'previousItemParams' | 'previousOpeningProducts' | 'previousDesignZones' | 'ceilingOpeningEnv' | 'previousItems' | 'openingProductSizes' | 'tableObstacles'
  >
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

/**
 * 66-E E2: the footprint a SURFACE guest with a drape occupies on its host: the support footprint (`width - 2 side`, `depth - foot`
 * from `supportDimsOf`), its centre shifted `-foot/2` along the item's own +Z (the `footprintCorners` convention). In every other
 * case (no drape, a folded guest, a non-SURFACE item) it equals `footprintOf`, which stays the outer bbox at the item position.
 */
export function supportFootprintOf(
  item: SceneDocument['items'][number],
  dims: ProductDims,
  polygon: readonly Vec2[],
): Footprint {
  const fp = footprintOf(item, dims, polygon);
  const drape = item.anchor === 'SURFACE' && item.fold !== true ? drapeOf(dims) : null;
  if (!drape) return fp;
  const { width, depth } = supportDimsOf(dims);
  const shift = -drape.foot / 2;
  return { ...fp, width, depth, cx: fp.cx + shift * Math.sin(fp.rotationY), cz: fp.cz + shift * Math.cos(fp.rotationY) };
}

/** An angle (rad) wrapped to (-pi, pi]. */
function wrapAngle(a: number): number {
  const t = a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
  return t;
}

/** One resolved item of the per-item checks. */
export interface PlacedEntry {
  id: string;
  dims: ProductDims;
  fp: Footprint;
  corners: Vec2[];
  anchor: AnchorType;
  item: SceneDocument['items'][number];
}

interface OpeningFrame {
  wall: WallSegment;
  volumes: ReturnType<typeof openingCollisionVolumes>;
  type: RoomDocument['openings'][number]['type'];
  offset: number;
  width: number;
}

/** What the per-item checks need from the room and the scene (`itemIssues`), built once per scene. */
export interface ItemCheckContext {
  room: RoomDocument;
  scene: SceneDocument;
  polygon: Vec2[];
  walls: WallSegment[];
  /** `bottom` is a hanging wall's underside (P3-2g-i), 0 for the rest. */
  structures: { id: string; corners: Vec2[]; bottom: number; hanging: boolean }[];
  doorArcs: { id: string; poly: Vec2[] }[];
  doorFronts: { id: string; poly: Vec2[] }[];
  openingFrames: OpeningFrame[];
  wallTolerance: number;
  walkwayWidth: number;
  /** CV3-03 §9.2: the wall a WALL item hangs on (run members: their run frame's wall, room wall or face). */
  wallOf: (item: SceneDocument['items'][number]) => WallSegment | undefined;
  /** LV-8f §3.4: the design's joinery boxes and partial linings (empty without a layer). */
  obstacles?: readonly DesignObstacle[];
  /** LV-8f: placed item id -> run id for the kitchen-run members (they get `JOINERY_RUN_OVERLAP`, once, not the item code). */
  runMemberOf?: ReadonlyMap<string, string>;
}

/**
 * CV2-16g1b-0, CV2-16g1b-1a-ii: the door openings (outer wall and interior wall) whose fitted product slides, with that product's opening
 * spec. Such a door has no swing: `effectiveFit` reads INWARD_LEFT/RIGHT on a SLIDING pick as "stacks left/right", so the quarter arc of
 * `doorSwingPolygon` would block floor items for nothing; its own area is the sliding clearance (`effectiveDoorClearanceOnWall`, on the
 * face the leaf hangs on: the room wall, or an interior wall's face 0, or its face 1 for a SURFACE door with an OUTWARD swing, `slideFaceOf`), judged by `DOOR_SLIDE_CLEARANCE`. That clearance exists only where it is built, so the arc stays for
 * - a sliding product with no `slideDepth` (the zone is empty) and
 * - a delisted product (`openingSpec.available === false`): the editor draws the procedural swinging leaf for it (`resolveOpeningProduct`),
 *   so the arc stays in validation too (CV2-16g1b-1a-i; absent `available` = available).
 * A product of the wrong opening type is ignored, as `openingProductIssues` ignores it. Like the editor's `find`, the first finish of an opening wins
 * (the schema does not forbid two).
 */
export function slidingDoorSpecs(
  room: RoomDocument,
  scene: Pick<SceneDocument, 'openings'>,
  products: ReadonlyMap<string, ProductDims>,
): Map<string, NonNullable<ProductDims['openingSpec']>> {
  const out = new Map<string, NonNullable<ProductDims['openingSpec']>>();
  if (!scene.openings?.length) return out;
  const byId = new Map(roomOpenings(room).map((o) => [o.id, o]));
  const seen = new Set<string>();
  for (const finish of scene.openings) {
    if (seen.has(finish.openingId)) continue;
    seen.add(finish.openingId);
    const spec = finish.productId ? products.get(finish.productId)?.openingSpec : undefined;
    const opening = byId.get(finish.openingId);
    if (
      spec?.operation === 'SLIDING' &&
      // CV2-16g1b-1a-i: a delisted product is not drawn by the editor (the procedural swinging leaf is), so its arc stays here too.
      spec.available !== false &&
      spec.openingType === 'DOOR' &&
      (spec.slideDepth ?? 0) > 0 &&
      opening?.type === 'DOOR' &&
      // CV2-16g1b-1a-ii review A: on an interior wall only a product WITH a slide mode has the new clearance (face 0; face 1 for an OUTWARD SURFACE door, 1c); a NULL-mode sliding door
      // there keeps its legacy quarter arc (face 0 for INWARD, face 1 for OUTWARD), as before.
      ('wallIndex' in opening || slideModeOfSpec(spec) !== null)
    )
      out.set(finish.openingId, spec);
  }
  return out;
}

/** The ids of `slidingDoorSpecs`. */
export function slidingDoorIds(
  room: RoomDocument,
  scene: Pick<SceneDocument, 'openings'>,
  products: ReadonlyMap<string, ProductDims>,
): Set<string> {
  return new Set(slidingDoorSpecs(room, scene, products).keys());
}

function itemCheckContext(
  room: RoomDocument,
  scene: SceneDocument,
  polygon: Vec2[],
  opt: { walkwayWidth: number; wallTolerance: number },
  layout?: RunsLayout,
  products: ReadonlyMap<string, ProductDims> = new Map(),
): ItemCheckContext {
  const walls = wallsOf(polygon);
  const sliding = slidingDoorIds(room, scene, products);
  // Columns and interior walls (task 40) are solid from floor to ceiling.
  // A hanging wall (P3-2g-i) stops short of the floor: `bottom` is its underside, 0 for the rest.
  const structures = (room.structures ?? []).map((s) => ({
    id: s.id,
    corners: structureCorners(s),
    bottom: structureBottom(s, room.ceilingHeight),
    hanging: isHangingWall(s),
  }));

  const doorArcs = room.openings
    .filter((o) => o.type === 'DOOR' && !sliding.has(o.id))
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
    // CV2-16g1b-1a-ii: a sliding product has no arc; `openingProductIssues` judges its clearance on the face it hangs on (face 0, or face 1 for an OUTWARD SURFACE door: `slideFaceOf`).
    if (o.type === 'DOOR' && o.swing !== 'NONE' && !sliding.has(o.id)) {
      const face = o.swing.startsWith('INWARD') ? faces[0] : faces[1];
      doorArcs.push({ id: o.id, poly: swingArc(face, o, face.inwardNormal) });
    }
  }

  return {
    room, scene, polygon, walls, structures, doorArcs, doorFronts, openingFrames,
    wallTolerance: opt.wallTolerance, walkwayWidth: opt.walkwayWidth,
    wallOf: (item) => itemWallSegment(item, room, layout, walls) ?? undefined,
    ...(designOf(room as DesignRoom).obstacles.length ? { obstacles: designOf(room as DesignRoom).obstacles } : {}),
    ...(layout ? { runMemberOf: layout.memberOf } : {}),
  };
}

/**
 * Task 61 (B1): an item taller than the room allows anywhere (`tallerThanRoom`) resting at its lowest legal y (its local
 * floor; 0 for wall and ceiling items). Moving it cannot help, so poking through the ceiling gets the TOO_TALL_FOR_ROOM
 * copy. A SURFACE guest inherits it from its host, which only `validateScene` knows (merge with CV3: the geometric
 * baseline calls `itemIssues` without it, so a guest there reports VERTICAL_BOUNDARY).
 */
function selfTooTall(p: PlacedEntry, room: RoomDocument): boolean {
  if (p.anchor === 'SURFACE' || !tallerThanRoom(room, p.dims.height)) return false;
  const floor = p.anchor === 'FLOOR' ? floorElevationAt(room, p.fp.cx, p.fp.cz) : 0;
  return Math.abs(p.item.position.y - floor) <= 1e-3;
}

/**
 * CV3-03 §6.3: the per-item room checks of one item (boundary, vertical, step, wall, curtain, opening frame, structure,
 * door swing and door front), factored out of `validateScene` so the geometric baseline runs them for its scope items.
 */
export function itemIssues(p: PlacedEntry, ctx: ItemCheckContext, tooTall: boolean = selfTooTall(p, ctx.room)): PlacementIssue[] {
  const { room, scene, polygon } = ctx;
  const issues: PlacementIssue[] = [];
  // A wall item wider than its wall (CV2-12b) is kept centred on it and only warned about: its ends
  // then reach past the wall, so the boundary check softens for exactly that item.
  const itemWall = p.anchor === 'WALL' ? ctx.wallOf(p.item) : undefined;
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
  // local ceiling — flat everywhere except under a dropped ceiling area (task 15). Task 61-H: the one shared
  // predicate (`verticalFit`): the lowest ceiling sampled over the whole footprint (a corner under a dropped area or
  // the ceiling frame counts) plus a recessed spot's slab recess (54-B).
  const fit = verticalFit(room, scene, p.item, p.dims, effectiveCeilingRecess(scene, { ...p.item, id: p.id }, p.dims, room));
  if (fit.belowFloor || fit.overflow > 1e-6) {
    // Task 61-H: every above-ceiling case is a BLOCK. `tooTall` only picks the message copy: an item taller than the
    // room anywhere gets TOO_TALL_FOR_ROOM ("remove it, choose a lower one or raise the ceiling").
    if (!fit.belowFloor && tooTall) {
      issues.push({
        code: 'TOO_TALL_FOR_ROOM',
        severity: 'BLOCK',
        itemIds: [p.id],
        message: 'This item is taller than the room.',
        details: { heightCm: Math.round(p.dims.height * 100), ceilingCm: Math.round(room.ceilingHeight * 100) },
      });
    } else {
      issues.push({
        code: 'VERTICAL_BOUNDARY',
        severity: 'BLOCK',
        itemIds: [p.id],
        message: fit.belowFloor ? 'Part of this item is below the floor.' : 'Part of this item is above the ceiling.',
        details: { reason: fit.belowFloor ? 'below-floor' : 'above-ceiling' },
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
    const wall = ctx.wallOf(p.item);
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
      // AI-07 E6c: a curtain hanging from a rail on its wall is centred on the rod, CURTAIN_RAIL_STANDOFF off the wall
      // (`curtainOnRail`), not with its back on the wall. Penetration still uses the back face.
      const expected = wallCentreDistance(p.dims, scene, p.item, projectAlongWall(p.fp.cx, p.fp.cz, wall));
      if (d - p.dims.depth / 2 < -ctx.wallTolerance) {
        issues.push({
          code: 'WALL_PENETRATION',
          severity: 'BLOCK',
          itemIds: [p.id],
          message: 'This item goes through the wall.',
        });
      } else if (Math.abs(d - expected) > ctx.wallTolerance) {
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
      // WINDOW or (CV2-16g1b-3) an outer-wall DOOR that can carry a rail (`openingTakesCurtainRail`) on the same wall — a decorative
      // curtain elsewhere is still allowed.
      if (CURTAIN_CATEGORIES.has(p.dims.categorySlug ?? '')) {
        const along = projectAlongWall(p.fp.cx, p.fp.cz, wall);
        const half = p.dims.width / 2;
        const curtainRail = railAt(scene.curtainRails, p.item.wallIndex, along);
        const onAWindow = room.openings.some(
          (o) =>
            openingTakesCurtainRail(o) &&
            o.wallIndex === p.item.wallIndex &&
            along + half > o.offset &&
            o.offset + o.width > along - half &&
            // A door counts only for a curtain on a rail over that door (a window's rail beside it keeps the window rule).
            (o.type === 'WINDOW' || (curtainRail !== null && openingOfRail(curtainRail, room.openings)?.id === o.id)),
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

  // Opening frame collision (BLOCK) — any anchor type: a door/window frame protrudes
  // OPENING_FRAME_DEPTH into the room, and nothing may occupy that space, floor-standing
  // furniture included. The proximity filter skips items nowhere near the wall before paying
  // for the (still cheap) polygon overlap test. Exception: a curtain (task 18) is meant to hang
  // in front of a window, so it is exempt from that window's own frame — it still collides with
  // any door frame like everything else.
  const isCurtain = CURTAIN_CATEGORIES.has(p.dims.categorySlug ?? '');
  const curtainWall = isCurtain && p.anchor === 'WALL' ? ctx.wallOf(p.item) : undefined;
  const curtainAlong = curtainWall ? projectAlongWall(p.fp.cx, p.fp.cz, curtainWall) : undefined;
  const curtainHalf = p.dims.width / 2;
  for (const oframe of ctx.openingFrames) {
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
    // P3-2g-i R10: an item passes under a hanging wall when its top (absolute) is not above the underside.
    const itemTop = p.item.position.y + p.dims.height;
    const hit = ctx.structures.find(
      (s) => !(s.hanging && itemTop <= s.bottom + 1e-6) && convexPolygonsOverlap(p.corners, s.corners),
    );
    if (hit) {
      issues.push({
        code: 'STRUCTURE_COLLISION',
        severity: 'BLOCK',
        itemIds: [p.id],
        message: 'This item goes into a column or wall.',
      });
    }
  }

  // LV-8f §3.4: a design joinery box (or a lining that stops short of the ceiling) is solid over its own height range only, so a lamp hung above a
  // TV unit is fine. Same shape as STRUCTURE_COLLISION (always BLOCK, no baseline); rugs are exempt like there. A kitchen-run member is
  // reported by the run code, once.
  if (ctx.obstacles?.length && productKind(p.dims, p.anchor) !== 'rug') {
    const hit = obstacleHit(ctx.obstacles, [p.corners], p.item.position.y, p.item.position.y + p.dims.height);
    if (hit) {
      const runId = ctx.runMemberOf?.get(p.id);
      issues.push(
        runId !== undefined
          ? { code: 'JOINERY_RUN_OVERLAP', severity: 'BLOCK', itemIds: [p.id], message: 'This kitchen run runs into built-in joinery.', details: { runId, zoneId: hit.zoneId } }
          : { code: 'JOINERY_ITEM_OVERLAP', severity: 'BLOCK', itemIds: [p.id], message: 'This item goes into built-in joinery.', details: { zoneId: hit.zoneId } },
      );
    }
  }

  // Door swing (BLOCK) — solid floor items only; a rug under the arc and wall/ceiling items above it are fine.
  if (p.anchor === 'FLOOR' && productKind(p.dims, p.anchor) !== 'rug') {
    let inArc = false;
    for (const arc of ctx.doorArcs) {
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
      for (const front of ctx.doorFronts) {
        if (convexPolygonsOverlap(p.corners, front.poly)) {
          issues.push({
            code: 'DOOR_CLEARANCE',
            severity: 'WARNING',
            itemIds: [p.id],
            message: `This item is closer than ${ctx.walkwayWidth.toFixed(2)} m to a door.`,
            details: { width: ctx.walkwayWidth },
          });
          break;
        }
      }
    }
  }
  return issues;
}

/** CV3-03 §6.3: the per-item codes a run member or its guest can get from a room edit; softened by the baseline. */
export const RUN_SOFTENED_ITEM_CODES: ReadonlySet<IssueCode> = new Set<IssueCode>([
  'ROOM_BOUNDARY', 'VERTICAL_BOUNDARY', 'TOO_TALL_FOR_ROOM', 'STEP_STRADDLE', 'OPENING_FRAME_COLLISION', 'DOOR_SWING', 'STRUCTURE_COLLISION',
  'WALL_PENETRATION',
]);

/** §6.3 step 2: members of runs that exist, their slot guests, and SURFACE guests whose root is one of them. */
export function runScopeOf(scene: Pick<SceneDocument, 'items'>, layout: Pick<RunsLayout, 'runs'>): Set<string> {
  const scope = new Set<string>();
  for (const item of scene.items) if (item.runId !== undefined && !item.slot && layout.runs.has(item.runId)) scope.add(item.id);
  if (!scope.size) return scope;
  for (let grew = true; grew; ) {
    grew = false;
    for (const item of scene.items) {
      if (scope.has(item.id)) continue;
      const host = item.slot?.hostItemId ?? (item.anchor === 'SURFACE' ? item.parentItemId : undefined);
      if (host !== undefined && scope.has(host)) {
        scope.add(item.id);
        grew = true;
      }
    }
  }
  return scope;
}

function placedEntryOf(
  item: SceneDocument['items'][number],
  products: ReadonlyMap<string, ProductDims>,
  polygon: readonly Vec2[],
): PlacedEntry | null {
  const dims = itemDims(item, products);
  if (!dims) return null;
  // 66-E E2: a draped SURFACE guest is judged on its support footprint (boundary, frames, structures, overlap, clearance).
  const fp = supportFootprintOf(item, dims, polygon);
  return { id: item.id, dims, fp, corners: footprintCorners(fp), anchor: item.anchor, item };
}

/**
 * CV3-03 §6.3 (B1 + M1): the geometric baseline of the stored scene under the **current** room: the issue keys of every
 * run G code and of the softened per-item codes of the scope items, after deriving the stored scene's run poses. Put it
 * in `CustomFurnitureBaseline.geometry`; a room or structure edit that only produces these on unchanged run content is
 * then a WARNING. Cost: the per-item checks of the scope items only (no floor-pair or walkway pass).
 */
export function runGeometryBaselineOf(
  room: RoomDocument,
  stored: SceneDocument,
  products: ReadonlyMap<string, ProductDims>,
  templates: TemplateCatalog | null | undefined,
  options: Pick<ValidationOptions, 'walkwayWidth' | 'wallTolerance'> = {},
): Set<string> {
  const keys = new Set<string>();
  if (!stored.kitchenRuns?.length) return keys;
  const { scene, layout } = deriveRuns(room, stored, products, templates);
  const signatures = runGeometrySignatures(stored);
  for (const issue of runIssues(layout)) if (RUN_GEOMETRIC_CODES.has(issue.code)) keys.add(geometryKey(issue, signatures));
  const scope = runScopeOf(scene, layout);
  const polygon = ensureCounterClockwise(room.floorPolygon);
  // Review m6: the caller's tolerances, so the baseline and the live check judge alike.
  const ctx = itemCheckContext(room, scene, polygon, { ...DEFAULTS, ...options }, layout, products);
  const surfaceIndex = surfaceItemIndex(scene);
  for (const item of scene.items) {
    if (!scope.has(item.id)) continue;
    const p = placedEntryOf(item, products, polygon);
    if (!p) continue;
    // 61-H (merge review): a SURFACE guest inherits its host's too-tall copy, as in `validateScene`, so the baseline key
    // and the live key name the same code.
    let tooTall = selfTooTall(p, room);
    if (p.anchor === 'SURFACE') {
      const rawHost = surfaceHostOf(p.item, surfaceIndex);
      const host = rawHost ? placedEntryOf(rawHost, products, polygon) : null;
      tooTall = host !== null && selfTooTall(host, room);
    }
    for (const issue of itemIssues(p, ctx, tooTall)) if (RUN_SOFTENED_ITEM_CODES.has(issue.code)) keys.add(geometryKey(issue, signatures));
  }
  return keys;
}

/**
 * MOD-9b: the per-item room checks (`itemIssues`: boundary, opening frame, structure, door swing, …) of the named items
 * only, with the context `validateScene` builds for this scene (no runs, no floor-pair or walkway pass). The storage
 * orient-to-wall search (`orientedStorageSpot`) uses it to skip a wall stretch where a member would hit an opening frame
 * or a door swing, so it judges exactly as validation does. Items without dims are skipped.
 */
export function itemRoomIssues(
  room: RoomDocument,
  scene: SceneDocument,
  products: ReadonlyMap<string, ProductDims>,
  itemIds: Iterable<string>,
  options: Pick<ValidationOptions, 'walkwayWidth' | 'wallTolerance'> = {},
): PlacementIssue[] {
  return itemRoomChecker(room, scene, products, options)(scene, itemIds);
}

/**
 * MOD-9b: {@link itemRoomIssues} for many candidate poses of the same items: the room context (walls, door arcs, opening
 * frames, structures) is built once from `scene`, and each call checks the named items of the scene it is given (the same
 * scene with those items moved). The room must not change between calls.
 */
export function itemRoomChecker(
  room: RoomDocument,
  scene: SceneDocument,
  products: ReadonlyMap<string, ProductDims>,
  options: Pick<ValidationOptions, 'walkwayWidth' | 'wallTolerance'> = {},
): (scene: SceneDocument, itemIds: Iterable<string>) => PlacementIssue[] {
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const base = itemCheckContext(room, scene, polygon, { ...DEFAULTS, ...options }, undefined, products);
  return (current, itemIds) => {
    const ids = new Set(itemIds);
    const ctx = { ...base, scene: current };
    const issues: PlacementIssue[] = [];
    for (const item of current.items) {
      if (!ids.has(item.id)) continue;
      const p = placedEntryOf(item, products, polygon);
      if (p) issues.push(...itemIssues(p, ctx));
    }
    return issues;
  };
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Review M3: the geometric signature of everything a run issue can name, from the scene as submitted (before poses are
 * derived): a member's product, run offset, size and run frame; a guest's pose relative to its host; a run's frame and
 * member extent. A changed
 * member or guest changes its signature, so its issue no longer matches the baseline and blocks, while finish and
 * option changes, and room edits, leave it unchanged.
 */
export function runGeometrySignatures(scene: Pick<SceneDocument, 'items' | 'kitchenRuns'>): Map<string, string> {
  const out = new Map<string, string>();
  const runs = new Map<string, NonNullable<SceneDocument['kitchenRuns']>[number]>();
  for (const run of scene.kitchenRuns ?? []) if (!runs.has(run.id)) runs.set(run.id, run);
  const frameOf = (runId: string) => {
    const run = runs.get(runId);
    return run ? JSON.stringify([run.kind, run.wall, run.fixedEnd, r4(run.inset)]) : '';
  };
  const byId = new Map<string, SceneDocument['items'][number]>();
  for (const item of scene.items) if (!byId.has(item.id)) byId.set(item.id, item);
  // Re-review r1: an issue that names no module (a span overlap) is keyed by the runs' frames **and** their far end, so
  // members that push a run further into a softened overlap change the key. 03b review m1: only the far end (the
  // layout's extent is always [0, far]), so deleting a module at the fixed end keeps the key.
  const far = new Map<string, number>();
  for (const item of byId.values())
    if (item.runId !== undefined && item.runOffset !== undefined && item.config && item.slot === undefined)
      far.set(item.runId, Math.max(far.get(item.runId) ?? -Infinity, item.runOffset + item.config.width));
  for (const runId of runs.keys()) {
    const end = far.get(runId);
    out.set(`run:${runId}`, JSON.stringify([frameOf(runId), end === undefined ? null : r4(end)]));
  }
  for (const item of byId.values()) {
    if (item.runId !== undefined) {
      const c = item.config;
      // Re-review r2: the product too (a swap can change the line, hence the wall-unit top), not the finishes.
      out.set(item.id, JSON.stringify([item.runId, item.productId, frameOf(item.runId), item.runOffset === undefined ? null : r4(item.runOffset), c ? [r4(c.width), r4(c.depth), r4(c.height)] : null]));
      continue;
    }
    const hostId = item.slot?.hostItemId ?? (item.anchor === 'SURFACE' ? item.parentItemId : undefined);
    const host = hostId === undefined ? undefined : byId.get(hostId);
    if (!host) continue;
    const dx = item.position.x - host.position.x, dz = item.position.z - host.position.z;
    const c = Math.cos(host.rotationY), sn = Math.sin(host.rotationY);
    out.set(item.id, JSON.stringify([hostId, r4(dx * c - dz * sn), r4(item.position.y - host.position.y), r4(dx * sn + dz * c), r4(item.rotationY - host.rotationY), item.config ? [r4(item.config.width), r4(item.config.depth)] : null]));
  }
  return out;
}

/** The baseline key of a run issue: its `issueKey` plus the signatures of the items (or, without items, the runs) it names. */
function geometryKey(issue: PlacementIssue, signatures: ReadonlyMap<string, string>): string {
  const named = issue.itemIds.length
    ? [...issue.itemIds].sort().map((id) => signatures.get(id) ?? '')
    : [issue.details?.runId, issue.details?.otherRunId].filter((id) => id !== undefined).map((id) => signatures.get(`run:${id}`) ?? '');
  return `${issueKey(issue)}#${named.join('#')}`;
}

/** What makes a stored item "the same" for the skylight rule: product, anchor, place (to the millimetre) and rotation. */
const placeKey = (i: Pick<PlacedItem, 'productId' | 'anchor' | 'position' | 'rotationY'>): string =>
  JSON.stringify([i.productId, i.anchor, Math.round(i.position.x * 1e3), Math.round(i.position.y * 1e3), Math.round(i.position.z * 1e3), Math.round(i.rotationY * 1e4)]);

export function validateScene(
  roomInput: RoomDocument,
  input: SceneDocument,
  products: ReadonlyMap<string, ProductDims>,
  options: ValidationOptions = {},
  /** Optional evidence from the same raster used by the validator. Skipped with the walkway check. */
  observeWalkway?: (unreachableOpeningIds: readonly string[]) => void,
): ValidationResult {
  // LV-8 ADR-1 §3.4: the first line, so server, web and AI cannot forget the layer. Idempotent (a room that is already effective for
  // this scene is returned as it is), and the very same object, byte-identical outputs, when the scene has no layer.
  const room = effectiveRoom(roomInput, input);
  const opt = { ...DEFAULTS, ...options };
  const templates = opt.templates ?? opt.previousCustomFurniture?.templates;
  const modular = opt.modular ?? opt.previousModular?.catalog;
  // CV3-03 §6.3 step 1: derive the run poses first (the server stores exactly these) and lay the runs out once.
  // 03d review m1/m4: the stored members' poses are the memory (face-swap vote, detached poses), as on the server.
  const { scene, layout } = deriveRuns(room, input, products, templates, input, opt.previousCustomFurniture?.runPoses);
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const issues: PlacementIssue[] = designLayerIssues(input.designZones, designOf(room), opt.previousDesignZones, opt.ceilingOpeningEnv).map((issue) => ({
    code: issue.code,
    severity: issue.severity,
    itemIds: [],
    message: issue.message,
    details: { ...(issue.zoneIds.length ? { zoneId: issue.zoneIds.join(',') } : {}), ...issue.details },
  }));
  const clearances: ItemClearance[] = [];

  const surfaceIndex = surfaceItemIndex(scene);
  const surfaceHosts = new Map<string, string>();

  // MOD-1a §3.2: the composition rules, and the groups laid out cleanly on this validation (their members are exempt
  // from ITEM_OVERLAP against each other; COMPOSITION_SELF_OVERLAP covers them). Without a catalogue: structural only.
  const compositions = modular
    ? compositionReport(scene, modular, opt.previousModular, {
        room,
        ...(opt.visibleProductIds ? { visibleProductIds: opt.visibleProductIds } : {}),
      })
    : { issues: structuralCompositionIssues(scene), cleanLayouts: new Set<string>() };

  // Resolve footprints once.
  const placed: PlacedEntry[] = [];
  for (const item of scene.items) {
    const entry = placedEntryOf(item, products, polygon);
    if (!entry) {
      issues.push({
        code: 'UNKNOWN_PRODUCT',
        severity: 'BLOCK',
        itemIds: [item.id],
        message: 'This product is no longer available.',
      });
      continue;
    }
    placed.push(entry);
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

  const ctx = itemCheckContext(room, scene, polygon, opt, layout, products);
  const { structures } = ctx;

  // M9-5: a matcher product that replaced a scanned box starts out where that box was. Overlaps the scan itself already had
  // (the box against the boxes next to it, the box against the box another matcher product replaced) are the scan's, not the
  // user's: they are not reported again unless the product overlaps more than its box did. A product that grows into a wall,
  // a door, or a neighbour beyond its box stays reported.
  const scanFootprints = matchScanFootprints(room, scene);
  /** True when `current` overlaps `other` no more than the scan footprint `scan` did against `scanOther` (and did at all). */
  const noWorseThanScan = (scan: Vec2[] | undefined, scanOther: Vec2[], current: Vec2[], currentOther: Vec2[]) => {
    if (!scan) return false;
    const before = convexIntersectionArea(scan, scanOther);
    return before > 0 && convexIntersectionArea(current, currentOther) <= before + INHERITED_OVERLAP_SLACK_M2;
  };


  // Task 61 (B1): items taller than the room that rest at their lowest legal y (`selfTooTall`); 61-H: a BLOCK like every
  // above-ceiling case, this set only picks the message; a SURFACE guest inherits it from its host.
  const tooTall = new Set(placed.filter((p) => selfTooTall(p, room)).map((p) => p.id));
  /** Items with a vertical issue: the headroom warnings below do not pile onto them. */
  const verticalIssueIds = new Set<string>();

  // CV3-09s: the shelf host of each storage host, built once (its derived pose, the editor's layout).
  const shelfHosts = new Map<string, ShelfHost | null>();
  const shelfHostFor = (host: PlacedEntry): ShelfHost | null => {
    if (!shelfHosts.has(host.id)) shelfHosts.set(host.id, storageShelfHost(host.item, templates, polygon));
    return shelfHosts.get(host.id)!;
  };
  const recessed: { id: string; hostId: string; corners: Vec2[] }[] = [];
  // 66-E D1: the ids of the hosts that hold a draped or folded layer-0 cover (computed once, only when a throw or pillow asks).
  let coverHosts: Set<string> | undefined;
  const drapedCoverHosts = (): Set<string> => {
    if (!coverHosts) {
      coverHosts = new Set();
      for (const q of placed) {
        if (!isDrapedLayerZero(q.item, q.dims)) continue;
        const h = surfaceHostOf(q.item, surfaceIndex);
        const hostEntry = h ? placed.find((e) => e.item === h) : undefined;
        if (hostEntry) coverHosts.add(hostEntry.id);
      }
    }
    return coverHosts;
  };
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
        if (p.item.shelf) {
          // CV3-09s §3.4: a shelf guest stands on a cell of a storage module, judged by `shelfSupport` against the host's layout
          // (its derived pose). Without a template catalogue the cells are unknown: no shelf judgement (as the other template rules).
          if (templates) {
            const shelfHost = shelfHostFor(host);
            if (!shelfHost) block('shelf-invalid');
            else {
              if (!hostCarriesGuest(host.dims, p.dims)) {
                if (sameBinding) issues.push({
                  code: 'SURFACE_HOST_NO_LONGER_ALLOWED', severity: 'WARNING', itemIds: [p.id, host.id],
                  message: 'The saved supporting surface no longer accepts new items.',
                });
                else block('host-disabled');
              }
              const y = p.item.position.y;
              const support = shelfSupport(shelfHost, p.item.shelf, p.fp, p.dims.height, {
                recessed: isRecessGuest(p.dims), ...(Number.isFinite(y) ? { baseY: y } : {}),
              });
              if (!support.supported) block(support.reason);
              else if (!Number.isFinite(y)) block('base-height');
            }
          }
        } else if (isRecessGuest(p.dims) && p.dims.recessShape === 'CIRCLE') {
          // CV2-04g: a CIRCLE flange only recesses into the ceiling; on a surface it is a loud shape BLOCK, never a cutout.
          block('recess-shape');
        } else if (isRecessGuest(p.dims)) {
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
            host.item, itemRootGeometry(host.item, host.dims, opt.recessRootGeometry), p.item, p.dims, polygon,
          );
          if (!geometry.supported) block(geometry.reason);
          else if (!Number.isFinite(p.item.position.y) ||
            Math.abs(p.item.position.y - geometry.baseY) > SURFACE_BASE_TOLERANCE + SURFACE_NUMERIC_EPSILON)
            block('base-height');
        } else {
          // A request that cannot be honoured (invalid depth/shape/no current asset) never degrades silently.
          if (p.dims.recessPlacementReason) block(p.dims.recessPlacementReason);
          // Task 63: a soft host (sofa, bed) accepts only its listed guest categories, at the seat plane.
          // 66-D: a bedding guest is never carried through `carriesItems`; only the soft-host list admits it.
          const carries = hostCarriesGuest(host.dims, p.dims);
          const seatFraction = carries ? null : softSeatFraction(host.dims, host.anchor, p.dims);
          // 66-E E4: the draped or folded layer-0 guest (a drape in its dims, or `fold` on a product with fold metadata). Everything
          // below that is specific to it is gated by this, so a flat product keeps today's results byte for byte.
          const layer = beddingLayerOf(p.dims.categorySlug);
          const foldInvalid = p.item.fold === true && (!p.dims.fold || (layer ?? 0) > 0);
          const drapeGuest = !foldInvalid && isDrapedLayerZero(p.item, p.dims);
          // A saved guest keeps loading and saving while a drape or fold rule is violated (a WARNING, never unsavable).
          const drapeReason = (reason: string) => {
            if (sameBinding) issues.push({
              code: 'ANCHOR_SURFACE', severity: 'WARNING', itemIds: [p.id, host.id],
              message: 'This item needs a valid supporting surface.', details: { reason },
            });
            else block(reason);
          };
          // An unchanged stored fold stays saveable (flag off drops `dims.fold`): a WARNING under the saved binding, a BLOCK otherwise.
          if (foldInvalid) drapeReason('fold-invalid');
          if (drapeGuest && (carries || (seatFraction !== null && softSeatFraction(host.dims, host.anchor, p.dims, { down: 0 }) === null))) {
            block('drape-host');
          } else {
            if (!carries && seatFraction === null) {
              if (sameBinding) issues.push({
                code: 'SURFACE_HOST_NO_LONGER_ALLOWED', severity: 'WARNING', itemIds: [p.id, host.id],
                message: 'The saved supporting surface no longer accepts new items.',
              });
              else block('host-disabled');
            }
            // A saved cushion whose host stopped being soft (rule rolled back, fraction edited) keeps its warning, not a BLOCK:
            // its y is judged against the seat range, not the host top.
            const support = seatFraction !== null
              ? (drapeGuest
                ? itemSurfaceSupport(host.item, host.dims, p.item, p.dims, polygon)
                : softSeatSupport(host.fp, host.item.position.y, host.dims.height, seatFraction, p.fp))
              : surfaceSupport(host.fp, host.item.position.y, host.dims.height, host.dims.heightMap, p.fp);
            const y = p.item.position.y, tol = SURFACE_BASE_TOLERANCE + SURFACE_NUMERIC_EPSILON;
            // 66-E D1: a throw or pillow on a host that holds a draped or folded layer-0 cover may rest up to its top, past the seat range.
            const stackAllowance = layer !== null && layer > 0 && drapedCoverHosts().has(host.id) ? BEDDING_STACK_ALLOWANCE : 0;
            const inSeatRange = (r: { min: number; max: number }) => y >= r.min - tol && y <= r.max + stackAllowance + tol;
            // §5a.5: a drape or fold guest shares its host's rotation. Judged first: the support of a turned guest is meaningless.
            if (drapeGuest && Math.abs(wrapAngle(p.fp.rotationY - host.fp.rotationY)) > DRAPE_ROTATION_TOLERANCE) drapeReason('drape-rotation');
            else if (!support.supported) {
              if (drapeGuest && support.reason === 'fold-required') drapeReason(support.reason);
              else block(support.reason);
            }
            else if (!Number.isFinite(y)) block('base-height');
            else if (drapeGuest) {
              // §5a.4: the rest plane (not the origin) lies on the seat plane; a saved design never turns unsavable over it.
              // A saved draped guest keeps the wide softSeatRange as its fallback (never the old top-only test): a warning only while the
              // rest plane still lies inside it; a rest plane outside (y of metres, or y = seat on a low bed) is a BLOCK even when saved.
              const rest = restPlaneY(p.item, p.dims);
              if (Math.abs(rest - support.topY) > tol) {
                const range = softSeatRange(host.item.position.y, host.dims.height);
                if (sameBinding && rest >= range.min - tol && rest <= range.max + tol) drapeReason('base-height');
                else block('base-height');
              }
              const spot = beddingSpotLocal(host.dims, p.dims);
              if (spot) {
                const c = Math.cos(host.fp.rotationY), s = Math.sin(host.fp.rotationY);
                const sx = host.item.position.x + spot.x * c + spot.z * s, sz = host.item.position.z - spot.x * s + spot.z * c;
                if (Math.hypot(p.item.position.x - sx, p.item.position.z - sz) > DRAPE_OFFSET_TOLERANCE) drapeReason('drape-offset');
              }
            } else if (support.source === 'seat-fraction') {
              // Any y in [bottom + 5% h, bottom + 95% h] is a seat; the fraction is the preferred spot, never required.
              if (!inSeatRange(support.range!)) block('base-height');
            } else if (Math.abs(y - support.topY) > tol &&
              !(sameBinding && !carries && inSeatRange(softSeatRange(host.item.position.y, host.dims.height))))
              block('base-height');
          }
        }
      }
    }

    // CV3-09s §3.4: `shelf` belongs to a SURFACE guest only, never with a `host`, a `slot` or a `runId`.
    if (p.item.shelf && (p.anchor !== 'SURFACE' || p.item.host !== undefined || p.item.slot !== undefined || p.item.runId !== undefined))
      issues.push({
        code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: [p.id],
        message: 'This item needs a valid supporting surface.', details: { reason: 'shelf-invalid' },
      });
    // CV2-04g: a ceiling item whose product resolves a recess depth must be a circular SPOT (the rest is in `ceilingRecessIssues`).
    if (ceilingRecessShapeMismatch(p))
      issues.push({
        code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: [p.id],
        message: 'This item cannot be recessed into the ceiling.', details: { reason: 'recess-shape', host: 'ceiling' },
      });
    const host = p.anchor === 'SURFACE' ? surfaceHosts.get(p.id) : undefined;
    const own = itemIssues(p, ctx, p.anchor === 'SURFACE' ? host !== undefined && tooTall.has(host) : tooTall.has(p.id));
    if (own.some((i) => i.code === 'VERTICAL_BOUNDARY' || i.code === 'TOO_TALL_FOR_ROOM')) verticalIssueIds.add(p.id);
    issues.push(...own);

    // CV2-16d0c: a door/window product belongs in an opening (its hole, frame and price come from there), never in the room as an
    // item. A new reference is blocked; one the stored design already holds (same item id, product and anchor) only warns.
    if (p.dims.openingSpec)
      issues.push({
        code: 'OPENING_PRODUCT_AS_ITEM',
        severity: unchanged ? 'WARNING' : 'BLOCK',
        itemIds: [p.id],
        message: 'A door or window product is fitted into an opening, not placed in the room as an item.',
      });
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
  }

  // CV2-04g: the room ceiling as a virtual recess host (margins, depth, overlaps, hole cap); no cost without a ceiling guest.
  issues.push(...ceilingRecessIssues(room, scene, placed));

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

  // Issue B: shared overlap cap & CPU guard; wall-vs-wall BLOCKs run first so WARNINGs never suppress a BLOCK.
  const overlapTracker = createOverlapTracker();
  const wallItems = placed.filter((p) => p.anchor === 'WALL');

  // CV3-03 §6.3 step 6: pairs exempt from ITEM_OVERLAP — members of one resolved run with derived poses (m5), the
  // corner-end members of a resolved corner, and a slot guest with its host. Detached and unplaced members keep it.
  const derivedRun = new Map<string, string>();
  for (const run of layout.runs.values()) for (const m of run.members) if (m.derived) derivedRun.set(m.item.id, run.run.id);
  const cornerPairs = new Set(
    layout.corners.flatMap((c) => (c.checked ? [`${c.ownerItemId}|${c.joinerItemId}`, `${c.joinerItemId}|${c.ownerItemId}`] : [])),
  );
  const overlapExempt = (a: PlacedEntry, b: PlacedEntry) =>
    (a.item.compositionId !== undefined &&
      a.item.compositionId === b.item.compositionId &&
      compositions.cleanLayouts.has(a.item.compositionId)) ||
    (derivedRun.has(a.id) && derivedRun.get(a.id) === derivedRun.get(b.id)) ||
    cornerPairs.has(`${a.id}|${b.id}`) ||
    a.item.slot?.hostItemId === b.id ||
    b.item.slot?.hostItemId === a.id;

  // Task 63 B: wall-vs-wall overlap is a BLOCK (evaluated before WARNING passes so warnings cannot starve BLOCKs,
  // then appended at its original position before wallFloorIssues to preserve issue ordering).
  const wallOverlapList = wallOverlapIssues(wallItems, overlapExempt, overlapTracker.guard);

  // One unordered warning per same-host guest pair. No exemption from any hard check above. Two recessed
  // footprints that intersect are one BLOCK instead (never also this warning); an ordinary guest over a
  // recessed guest keeps this single warning.
  const guests = placed.filter((p) => p.anchor === 'SURFACE' && surfaceHosts.has(p.id));
  const guestBoxes = guests.map((g) => polyAabb(g.corners));
  guestLoop: for (let i = 0; i < guests.length; i++) for (let j = i + 1; j < guests.length; j++) {
    const a = guests[i]!, b = guests[j]!;
    if (surfaceHosts.get(a.id) !== surfaceHosts.get(b.id)) continue;
    // CV3-09s §3.4: guests on different levels of one host (the top, or two shelf cells) never overlap.
    if (levelKey(a.item) !== levelKey(b.item)) continue;
    const ra = recessedById.get(a.id), rb = recessedById.get(b.id);
    if (ra && rb) {
      // An over-cap host is already one BLOCK for all its openings; pairwise BLOCKs would only multiply
      // the output (quadratic) without adding information.
      if (!overflowHosts.has(ra.hostId) && recessFootprintsOverlap(ra.corners, rb.corners))
        issues.push({ code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: [a.id, b.id].sort(),
          message: 'Two recessed items overlap.', details: { reason: 'recess-overlap' } });
    } else if (aabbMeet(guestBoxes[i]!, guestBoxes[j]!)) {
      if (!overlapTracker.guard.canCheck()) break guestLoop;
      if (convexPolygonsOverlap(a.corners, b.corners) && !beddingLayersDiffer(a.dims, b.dims)) {
        if (overlapTracker.guard.recordMatch())
          issues.push({ code: 'ITEM_OVERLAP', severity: 'WARNING', itemIds: [a.id, b.id],
            message: 'Two items on the same supporting surface overlap.', details: { kind: 'surface-guests' } });
      }
    }
  }

  // Pairwise overlaps (WARNING) — floor-anchored items only (a chandelier above a table is not an overlap).
  // Sweep-and-prune on X so spaced-out rooms are O(n log n + k) and only AABB-overlapping pairs consume the check budget.
  const floorItems = placed.filter((p) => p.anchor === 'FLOOR');
  const floorSweep = floorItems
    .map((entry, idx) => ({ entry, idx, box: polyAabb(entry.corners), kind: productKind(entry.dims, entry.anchor) }))
    .filter((e) => e.kind !== 'rug')
    .sort((u, v) => u.box.x0 - v.box.x0 || u.idx - v.idx);
  const floorOverlapList: { i: number; j: number; issue: PlacementIssue }[] = [];
  floorOverlapLoop: for (let i = 0; i < floorSweep.length; i++) {
    const si = floorSweep[i]!;
    for (let j = i + 1; j < floorSweep.length; j++) {
      const sj = floorSweep[j]!;
      if (sj.box.x0 > si.box.x1) break;
      if (sj.box.z0 > si.box.z1 || si.box.z0 > sj.box.z1) continue;
      if (!overlapTracker.guard.canCheck()) break floorOverlapLoop;
      const [eA, eB] = si.idx < sj.idx ? [si, sj] : [sj, si];
      const a = eA.entry, b = eB.entry;
      if (overlapExempt(a, b)) continue;
      if (!convexPolygonsOverlap(a.corners, b.corners)) continue;
      const scanB = scanFootprints.get(b.id);
      if (scanB && noWorseThanScan(scanFootprints.get(a.id), scanB, a.corners, b.corners)) continue;
      const conflict = floorPairConflict(a, b, eA.kind, eB.kind, opt.tableObstacles);
      if (!conflict || !overlapTracker.guard.recordMatch()) continue;
      floorOverlapList.push({ i: eA.idx, j: eB.idx, issue: { code: 'ITEM_OVERLAP', severity: 'WARNING', ...conflict } });
    }
  }
  floorOverlapList.sort((a, b) => a.i - b.i || a.j - b.j);
  let floorOverlapCursor = 0;
  for (let i = 0; i < floorItems.length; i++) {
    while (floorOverlapCursor < floorOverlapList.length && floorOverlapList[floorOverlapCursor]!.i === i) {
      issues.push(floorOverlapList[floorOverlapCursor]!.issue);
      floorOverlapCursor++;
    }
    if (productKind(floorItems[i]!.dims, floorItems[i]!.anchor) === 'rug') continue;
    for (const c of captured) {
      if (convexPolygonsOverlap(floorItems[i]!.corners, c.corners)) {
        if (noWorseThanScan(scanFootprints.get(floorItems[i]!.id), c.corners, floorItems[i]!.corners, c.corners)) continue;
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

  // LV-8g (spec §4.1): items near a skylight and the reserved product-size hook. Nothing runs, and no issue is added, without a skylight.
  const skylights = designOf(room).ceilingOpenings;
  if (skylights.length > 0) {
    const stored = new Map((opt.previousItems ?? []).map((i) => [i.id, placeKey(i)] as const));
    const storedOpenings = new Map((opt.previousDesignZones ?? []).map((z) => [z.id, JSON.stringify(z)] as const));
    const zoneJson = new Map((input.designZones ?? []).map((z) => [z.id, JSON.stringify(z)] as const));
    issues.push(
      ...ceilingOpeningItemIssues(
        skylights,
        placed.map((p) => ({ id: p.id, corners: p.corners, anchor: p.anchor, spot: isCeilingRecessGuest(p.dims), kept: stored.get(p.id) === placeKey(p.item) })),
        (zoneId) => opt.previousDesignZones !== undefined && storedOpenings.get(zoneId) === zoneJson.get(zoneId),
      ),
    );
    if (opt.openingProductSizes)
      for (const bad of ceilingOpeningProductIssues(skylights, opt.openingProductSizes))
        issues.push({
          code: 'CEILING_OPENING_PRODUCT_SIZE',
          severity: opt.previousDesignZones !== undefined && storedOpenings.get(bad.zoneId) === zoneJson.get(bad.zoneId) ? 'WARNING' : 'BLOCK',
          itemIds: [],
          message: 'The skylight product does not fit the opening size.',
          details: { zoneId: bad.zoneId, productId: bad.productId },
        });
  }

  // Task 61 (owner Q1, S3/N2): room-wall doors and windows whose head is above the room's ceiling height —
  // the same rule as `isOpeningResizeSafe` (not the local ceiling, so a ceiling frame does not flag every
  // door). One aggregated room-level WARNING; the renderer clips them at the ceiling.
  const highOpenings = roomOpeningsAboveCeiling(room);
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
  // Prod-A9: keep only the MAX_CLEARANCE_NEIGHBOURS nearest neighbours per floor item (AABB lower-bound skips far pairs).
  const floorBoxes = floorItems.map((f) => polyAabb(f.corners));
  const capturedBoxes = captured.map((c) => polyAabb(c.corners));
  const floorIndexById = new Map(floorItems.map((f, idx) => [f.id, idx]));
  for (const p of placed) {
    const wallsD = clearanceToWalls(p.corners, polygon);
    let nearest: ItemClearance['nearestWall'] = null;
    wallsD.forEach((d, wi) => {
      if (!nearest || d < nearest.distance) nearest = { wallIndex: wi, distance: d };
    });
    const neighbours: ItemClearance['neighbours'] = [];
    if (p.anchor === 'FLOOR') {
      const pIdx = floorIndexById.get(p.id);
      const pBox = pIdx !== undefined ? floorBoxes[pIdx]! : polyAabb(p.corners);
      const insertNeighbour = (entry: ItemClearance['neighbours'][number]) => {
        if (neighbours.length < MAX_CLEARANCE_NEIGHBOURS) {
          neighbours.push(entry);
          neighbours.sort((a, b) => a.distance - b.distance);
        } else if (entry.distance < neighbours[neighbours.length - 1]!.distance) {
          neighbours[neighbours.length - 1] = entry;
          neighbours.sort((a, b) => a.distance - b.distance);
        }
      };
      for (let oi = 0; oi < floorItems.length; oi++) {
        const o = floorItems[oi]!;
        if (o.id === p.id) continue;
        if (neighbours.length >= MAX_CLEARANCE_NEIGHBOURS && aabbDistance(pBox, floorBoxes[oi]!) >= neighbours[neighbours.length - 1]!.distance) continue;
        insertNeighbour({ id: o.id, kind: 'item', distance: polygonDistance(p.corners, o.corners) });
      }
      for (let ci = 0; ci < captured.length; ci++) {
        const c = captured[ci]!;
        if (neighbours.length >= MAX_CLEARANCE_NEIGHBOURS && aabbDistance(pBox, capturedBoxes[ci]!) >= neighbours[neighbours.length - 1]!.distance) continue;
        insertNeighbour({ id: c.id, kind: 'captured', distance: polygonDistance(p.corners, c.corners) });
      }
    }
    clearances.push({ itemId: p.id, walls: wallsD, nearestWall: nearest, neighbours });
  }

  // The step is traversable, so raised areas are not walkway obstacles in this 2D search.
  // Walkway (WARNING): a continuous path ≥ walkwayWidth from the entrance door to every other opening.
  if (!opt.skipWalkway) {
    const obstacles = [
      ...floorItems.filter((p) => productKind(p.dims, p.anchor) !== 'rug').map((p) => p.corners),
      ...captured.map((c) => c.corners),
      // A hanging wall leaves the passage below it open (P3-2g-i).
      ...structures.filter((s) => !s.hanging).map((s) => s.corners),
      // LV-8f §3.4: a design box or partial lining a person cannot pass (it starts lower than `WALKWAY_OBSTACLE_MAX_BASE_Y`, E); the room polygon is never narrowed.
      ...(ctx.obstacles ?? []).filter((o) => o.baseY < WALKWAY_OBSTACLE_MAX_BASE_Y).map((o) => [...o.footprint]),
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
    observeWalkway?.(blocked);
  }

  // Task 63 B + C: append pre-computed wall-vs-wall BLOCKs at their original slot, then wall-vs-floor WARNINGs.
  issues.push(...wallOverlapList);
  issues.push(...wallFloorIssues(wallItems, floorItems, (e) => productKind(e.dims, e.anchor) === 'rug',
    // Two run members are judged by the run engine (RUN_STACK_CONFLICT and friends), not twice.
    (a, b) => overlapExempt(a, b) || (layout.memberOf.has(a.id) && layout.memberOf.has(b.id)),
    overlapTracker.guard));

  issues.push(...itemParamIssues(scene), ...externalItemIssues(scene));
  // CV2-21: layered curtain rails (nothing to check, and no cost, without `layers`).
  if (scene.curtainRails?.some((rail) => rail.layers))
    issues.push(
      ...curtainLayerIssues(
        room,
        scene,
        new Map(placed.map((p) => [p.id, { id: p.id, dims: p.dims, item: p.item }] as const)),
        (slug) => CURTAIN_CATEGORIES.has(slug ?? ''),
      ),
    );
  // CV2-25a1: skirting-v1 WARNINGs (nothing to check, and no cost, without the new baseboard fields).
  issues.push(...skirtingIssues(room, scene));
  issues.push(...paramSpecIssues(scene, products, opt.previousItemParams));
  issues.push(...customFurnitureIssues(scene, opt.previousCustomFurniture, templates));
  // §6.3 step 7: the geometric (G) and warning (W) run issues come after the structural ones.
  issues.push(...runIssues(layout, scene, products, room));
  // CV3-09 §4.8: a storage door or drawer that cannot open (static geometry; never the editor's open state).
  if (layout.runs.size) issues.push(...storageFrontIssues(room, scene, layout, templates, products));
  // CV3-04 §6: the run-part warnings, from the same `runParts` call the renderer uses. Review mn4: a caller that already
  // holds the result for this scene (the editor's `runPartsFor` selector, 04c) passes it instead of computing it again.
  if (layout.runs.size) issues.push(...(opt.runParts ?? runParts(room, scene, layout, templates, products)).issues);
  if (templates) issues.push(...templateIssues(scene, templates, products, opt.previousCustomFurniture));
  issues.push(...compositions.issues);

  // §6.3 steps 3–4: a G issue, or a softened per-item issue of a scope item, whose key the stored scene's geometric
  // baseline holds is a WARNING (free items keep today's behaviour: the baseline only holds scope keys).
  const geometry = opt.previousCustomFurniture?.geometry;
  if (layout.runs.size) {
    const scope = runScopeOf(scene, layout);
    const signatures = runGeometrySignatures(input);
    for (let k = 0; k < issues.length; k++) {
      const issue = issues[k]!;
      if (issue.severity !== 'BLOCK') continue;
      const softenable =
        RUN_GEOMETRIC_CODES.has(issue.code) ||
        (RUN_SOFTENED_ITEM_CODES.has(issue.code) && issue.itemIds.length > 0 && issue.itemIds.every((id) => scope.has(id)));
      if (softenable && geometry?.has(geometryKey(issue, signatures))) issues[k] = { ...issue, severity: 'WARNING' };
    }
  }

  // M9-1d C3: captured box against captured box, on the effective boxes (moves applied, hidden and replaced dropped).
  // Advisory: scan truth must stay saveable, so this is never a BLOCK. It names no placed item (`itemIds` is empty).
  {
    const effective = effectiveCapturedObjects(room, scene);
    for (const pair of capturedPairOverlaps(effective)) {
      const small = effective[pair.small]!;
      const other = effective[pair.other]!;
      const [first, second] = [small, other].sort((a, b) => a.id.localeCompare(b.id));
      const defOf = (o: typeof small) => getCaptureKeyDef(toCaptureKey(o.category, undefined, o.rawCategory));
      issues.push({
        code: 'CAPTURED_PAIR_OVERLAP',
        severity: 'WARNING',
        itemIds: [],
        message: pair.duplicate
          ? 'Two captured boxes sit in the same place; one may be a duplicate.'
          : 'Two captured boxes overlap; one of them may be wrong.',
        details: {
          key: `${first!.id}:${second!.id}`,
          a: small.id,
          b: other.id,
          sharePct: Math.round(pair.share * 100),
          nameEnA: defOf(small)?.nameEn ?? small.category,
          nameEnB: defOf(other)?.nameEn ?? other.category,
          nameTrA: defOf(small)?.nameTr ?? small.category,
          nameTrB: defOf(other)?.nameTr ?? other.category,
          ...(pair.duplicate ? { duplicate: 1 } : {}),
        },
      });
    }
  }
  issues.push(...openingProductIssues(room, scene, polygon, products, placed, opt.previousOpeningProducts));

  const overlapSummary = overlapTracker.summary();
  return {
    ok: !issues.some((i) => i.severity === 'BLOCK'),
    issues,
    clearances,
    ...(overlapSummary ? { overlapSummary } : {}),
  };
}

/** CV2-16d0c: the stored scene's door/window products by opening id, for `ValidationOptions.previousOpeningProducts`. */
/** Tolerance (m2, 50 cm2) for "no more overlap than the scan had": a product a few millimetres bigger than its box is still the scan's overlap. */
const INHERITED_OVERLAP_SLACK_M2 = 0.005;

/**
 * M9-5: for every matcher item (origin MATCH) that replaces a scanned box, the footprint of that box (with the user's move applied, as the
 * matcher places at the effective pose). Items the user placed themselves are not here: their overlaps are always theirs.
 */
function matchScanFootprints(room: Pick<RoomDocument, 'capturedObjects'>, scene: Pick<SceneDocument, 'items' | 'capturedEdits'>): Map<string, Vec2[]> {
  const out = new Map<string, Vec2[]>();
  if (!scene.capturedEdits?.length) return out;
  const matchIds = new Set(scene.items.filter((i) => i.origin === 'MATCH').map((i) => i.id));
  if (matchIds.size === 0) return out;
  const objects = new Map(room.capturedObjects.map((o) => [o.id, o]));
  for (const edit of scene.capturedEdits) {
    const object = edit.replacedByItemId && matchIds.has(edit.replacedByItemId) ? objects.get(edit.capturedId) : undefined;
    if (!object) continue;
    out.set(
      edit.replacedByItemId!,
      footprintCorners({
        cx: object.position.x + (edit.move?.dx ?? 0),
        cz: object.position.z + (edit.move?.dz ?? 0),
        width: object.width,
        depth: object.depth,
        rotationY: object.rotationY + (edit.move?.dRotationY ?? 0),
      }),
    );
  }
  return out;
}

export function previousOpeningProductsOf(scene: Pick<SceneDocument, 'openings'>): Map<string, string> {
  return new Map((scene.openings ?? []).flatMap((f) => (f.productId ? [[f.openingId, f.productId] as [string, string]] : [])));
}

/** A sliding door's clearance counts for wall items up to the door's head and floor items taller than this (a rug or mat is fine). */
const SLIDE_CLEARANCE_MIN_HEIGHT = 0.3;

/**
 * CV2-16g1b-1a-ii: the wall an opening is cut in, for the sliding rules: its face(s) (an outer wall; an interior wall's two faces, face 0
 * first), the wall's length and depth (m: an outer wall `WALL_THICKNESS`, an interior wall its `depth`), and the other openings on that wall.
 */
function openingHostOf(
  room: RoomDocument,
  polygon: readonly Vec2[],
  opening: RoomDocument['openings'][number] | NonNullable<RoomDocument['structureOpenings']>[number],
): { faces: WallSegment[]; length: number; depth: number; siblings: { offset: number; width: number }[] } | null {
  if ('wallIndex' in opening) {
    const wall = wallsOf(polygon)[opening.wallIndex];
    if (!wall) return null;
    return {
      faces: [wall],
      length: wall.length,
      depth: WALL_THICKNESS,
      siblings: room.openings.filter((o) => o.id !== opening.id && o.wallIndex === opening.wallIndex),
    };
  }
  const host = (room.structures ?? []).find((s) => s.kind === 'WALL' && s.id === opening.structureId);
  if (!host) return null;
  return {
    faces: interiorWallFaces(host),
    length: host.width,
    depth: host.depth,
    siblings: (room.structureOpenings ?? []).filter((o) => o.id !== opening.id && o.structureId === opening.structureId),
  };
}

/**
 * CV2-16d0c (spec §2.4): what the door/window products fitted into this scene's openings say about the scene.
 * - `OPENING_PRODUCT_TYPE_MISMATCH` (WARNING): the product's type is not the opening's (the type was edited, or stale data); the product is
 *   ignored for render and cost as before.
 * - `OPENING_PRODUCT_MISFIT` (WARNING): the opening no longer matches the product (`effectiveFit` says RESIZE); it still renders at scale 1.
 * - `DOOR_SLIDE_CLEARANCE`: a wall item or tall floor item inside a sliding door's track volume (outer walls and, from CV2-16g1b-1a-ii,
 *   interior walls, on face 0; CV2-16g1b-1c: face 1 for a SURFACE door with an OUTWARD swing). BLOCK when the sliding product is new or changed on its opening (`previousOpeningProducts`), WARNING
 *   when the stored design already had it (or there is no baseline).
 * - CV2-16g1b-1a-ii, same BLOCK/WARNING rule: `OPENING_SLIDE_NO_SPACE` (a barn or pocket leaf has no free wall beside the hole: a sibling
 *   opening or the wall end), `OPENING_POCKET_WALL_THIN` (a pocket door in a wall thinner than `POCKET_MIN_WALL_DEPTH`; carries it). Always
 *   a WARNING: `DOOR_POCKET_RUN_ITEM` (a wall item over the wall a pocket leaf slides into).
 * A finish whose opening or product is unknown is left to the cost sheet ("unpriced").
 */
function openingProductIssues(
  room: RoomDocument,
  scene: SceneDocument,
  polygon: readonly Vec2[],
  products: ReadonlyMap<string, ProductDims>,
  placed: readonly PlacedEntry[],
  previous?: ReadonlyMap<string, string>,
): PlacementIssue[] {
  const issues: PlacementIssue[] = [];
  if (!scene.openings?.length) return issues;
  const byId = new Map(roomOpenings(room).map((o) => [o.id, o]));
  for (const finish of scene.openings) {
    const opening = byId.get(finish.openingId);
    const spec = finish.productId ? products.get(finish.productId)?.openingSpec : undefined;
    if (!opening || !spec || (opening.type !== 'DOOR' && opening.type !== 'WINDOW')) continue;
    if (spec.openingType !== opening.type) {
      issues.push({
        code: 'OPENING_PRODUCT_TYPE_MISMATCH',
        severity: 'WARNING',
        itemIds: [],
        message: 'The product fitted into this door or window is not made for this type of opening.',
        details: { openingId: opening.id },
      });
      continue;
    }
    if (effectiveFit(spec, spec, opening).state === 'RESIZE')
      issues.push({
        code: 'OPENING_PRODUCT_MISFIT',
        severity: 'WARNING',
        itemIds: [],
        message: 'This door or window no longer matches the size of the product fitted into it.',
        details: { openingId: opening.id },
      });
    if (spec.operation !== 'SLIDING' || opening.type !== 'DOOR') continue;
    // A NULL-mode sliding door on an interior wall has no sliding rules (as before; its legacy arc stays).
    if (!('wallIndex' in opening) && slideModeOfSpec(spec) === null) continue;
    // CV2-16g1b-1a-i: a delisted product is drawn as the procedural swinging leaf (and `slidingDoorIds` keeps its arc), so it has no slide zone.
    if (spec.available === false) continue;
    const host = openingHostOf(room, polygon, opening);
    if (!host) continue;
    const changed = previous === undefined ? false : previous.get(opening.id) !== finish.productId;
    const severity = changed ? 'BLOCK' : 'WARNING';
    const mode = slideModeOfSpec(spec);
    // CV2-16g1b-1a-ii: a barn or pocket leaf stacks into the wall beside the hole; a sibling opening or the wall end may leave no room.
    if (
      slideNeedsRun(mode) &&
      !slideStackSpace(slideSideOf(opening.swing, spec.stackHint), opening, spec.width, host.length, host.siblings)
    )
      issues.push({
        code: 'OPENING_SLIDE_NO_SPACE',
        severity,
        itemIds: [],
        message: 'There is not enough free wall beside this sliding door for its leaf to slide into.',
        details: { openingId: opening.id },
      });
    // A pocket leaf runs inside the wall: it needs the cassette's depth (the editor offers to thicken an interior wall).
    if (mode === 'POCKET' && host.depth < POCKET_MIN_WALL_DEPTH - 1e-9)
      issues.push({
        code: 'OPENING_POCKET_WALL_THIN',
        severity,
        itemIds: [],
        message: 'This wall is too thin for a pocket door.',
        details: { openingId: opening.id, depth: host.depth, minDepth: POCKET_MIN_WALL_DEPTH },
      });
    // CV2-16g1b-1c: a SURFACE door on an interior wall hangs on face 1 for OUTWARD_*; its strip stands on that face (along-wall numbers are
    // the same on both faces: LEFT/RIGHT stays "seen from face 0").
    const face = slideFaceOf(opening.swing, mode, host.faces.length > 1);
    const zones = effectiveDoorClearanceOnWall(host.faces[face]!, opening, spec);
    const wallItemClearAbove =
      opening.sillHeight + (mode === 'SURFACE' ? Math.max(opening.height, spec.height + SURFACE_RAIL_TOP) : opening.height);
    const runs = host.faces.flatMap((hostFace) => pocketRunZones(hostFace, opening, spec));
    for (const p of placed) {
      const wallItem = p.anchor === 'WALL';
      const floorItem = p.anchor === 'FLOOR' && productKind(p.dims, p.anchor) !== 'rug' && p.dims.height > SLIDE_CLEARANCE_MIN_HEIGHT;
      if (!wallItem && !floorItem) continue;
      // A wall item's `position.y` is its base: it is clear when that base is at or above the top of what moves. A SURFACE leaf and its rail
      // stand above the hole head, up to the rail top (CV2-16g1b-1a-ii review B).
      if (wallItem && p.item.position.y >= wallItemClearAbove) continue;
      if (zones.some((zone) => convexPolygonsOverlap(p.corners, zone)))
        issues.push({
          code: 'DOOR_SLIDE_CLEARANCE',
          severity,
          itemIds: [p.id],
          message: 'This item is in the way of a sliding door.',
          details: { openingId: opening.id },
        });
      // The pocket's cassette wall cannot take fixings: a wall item over its run only warns, new or not (spec section 9.8).
      if (wallItem && runs.some((zone) => convexPolygonsOverlap(p.corners, zone)))
        issues.push({
          code: 'DOOR_POCKET_RUN_ITEM',
          severity: 'WARNING',
          itemIds: [p.id],
          message: 'This item hangs on the wall a pocket door slides into; the wall cannot take fixings there.',
          details: { openingId: opening.id },
        });
    }
  }
  return issues;
}

/**
 * CV2-16d0c: only the door/window product rules (`OPENING_PRODUCT_*`, `DOOR_SLIDE_CLEARANCE`) of a scene, without the rest of
 * `validateScene`. The atomic pick uses it to refuse a sliding door that would block an item.
 */
export function openingProductRuleIssues(
  room: RoomDocument,
  scene: SceneDocument,
  products: ReadonlyMap<string, ProductDims>,
  previous?: ReadonlyMap<string, string>,
): PlacementIssue[] {
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const placed = scene.items.flatMap((item) => {
    const entry = placedEntryOf(item, products, polygon);
    return entry ? [entry] : [];
  });
  return openingProductIssues(room, scene, polygon, products, placed, previous);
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

/** CV3-09s §3.4: the level a SURFACE guest stands on: `top`, or its shelf cell key (`b2z1:0`). */
function levelKey(item: Pick<PlacedItem, 'shelf'>): string {
  return item.shelf ? shelfCellKey(item.shelf) : 'top';
}

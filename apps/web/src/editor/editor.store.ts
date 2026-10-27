import { surfaceCameraTarget } from './surfaceCamera';
import { create } from 'zustand';
import {
  type AnchorType,
  type ExteriorLight,
  type FixtureLight,
  type OpeningFinish,
  type OpeningType,
  type PlacedItem,
  type RoomDocument,
  type RoomOpening,
  type RoomStructure,
  type SceneDocument,
} from '@keyif/scene-schema';
import {
  carryGuests,
  clampSurfaceGuest,
  itemSurfaceSupport,
  surfaceGuestBase,
  surfaceSpot,
  surfaceRayHit,
  surfaceContainsPoint,
  surfaceHostOf,
  surfaceItemIndex,
  SURFACE_BASE_TOLERANCE,
  type SurfaceSpot,
  alongWall,
  backFaceMidpoint,
  BASEBOARD_THICKNESS_MAX,
  BASEBOARD_THICKNESS_MIN,
  ceilingElevationAt,
  clampFootprintToPolygon,
  DEFAULT_BASEBOARD_THICKNESS,
  defaultWallMountHeight,
  findFreeOffsetOnWall,
  floorElevationAt,
  footprintCorners,
  geometricSize,
  isHeightAdjustable,
  nearestMountWall,
  pinFixedItems,
  pinnedHeight,
  placedItemRotationY,
  type PreviousAnchors,
  previousAnchorsOf,
  previousSurfaceBindingsOf,
  type PreviousSurfaceBindings,
  type ProductDims,
  productDimsOf,
  type RecessRootGeometry,
  recessRootGeometryOf,
  resolveExterior,
  snapFootprintToWalls,
  structureFaces,
  validateScene,
  type ValidationOptions,
  type ValidationResult,
  wallMountPoint,
  wallsOf,
} from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { DEFAULT_DOOR_SIZE, DEFAULT_WINDOW_SIZE } from './openings';
import {
  type MeasurementKind,
  type MeasurementPrefs,
  NO_MEASUREMENTS,
  parseMeasurementPrefs,
} from './measure';
import { clampZoom, PLAN_ZOOM, type ZoomAtLimit, zoomLimitsOf } from './three/zoom';

/** What the viewport is asked to do: re-frame, focus the selection, or one zoom step. */
export type CameraRequestKind = 'reset' | 'focus' | 'zoomIn' | 'zoomOut';

export type CameraMode =
  'ORBIT' | 'TOP_DOWN' | 'TOP_3D' | 'DOLLHOUSE' | 'ELEVATION' | 'FLOOR_PLAN' | 'WALKTHROUGH';
export type Sheet =
  | null
  | 'catalog'
  | 'room'
  | 'floor'
  | 'wall'
  | 'ceiling'
  | 'openings'
  | 'structures'
  | 'lighting'
  | 'variant'
  | 'cost';

const UNDO_DEPTH = 30; // FR-DSN-10
/** Metres. Applied the first time a baseboard is turned on; the height slider then owns it. */
export const DEFAULT_BASEBOARD_HEIGHT = 0.1;
export const BASEBOARD_HEIGHT_MIN = 0.04;
export const BASEBOARD_HEIGHT_MAX = 0.2;

export type PlacementResult<T = undefined> = { ok: true; value: T } | { ok: false; reason: string };
export interface SurfacePick {
  guest: PlacedItem;
  spots: SurfaceSpot[];
  hostIds: ReadonlySet<string>;
  index: number;
  preview: PlacedItem | null;
  reason: string | null;
  hint: string | null;
}

interface EditorState {
  surfacePick: SurfacePick | null;
  surfaceDragSpots: SurfaceSpot[];
  placementNotice: string | null;
  deleteTarget: string | null;
  clearPlacementNotice: () => void;
  startSurfacePick: (guest: PlacedItem) => boolean;
  cancelSurfacePick: () => void;
  cycleSurfaceHost: (delta: number) => void;
  previewSurface: (
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
    options?: { hover?: boolean },
  ) => void;
  placeSurface: () => boolean;
  moveSurfaceGuest: (
    id: string,
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
    grabOffset?: { x: number; z: number },
  ) => void;
  requestRemoveItem: (id: string) => void;
  cancelRemoveItem: () => void;
  confirmRemoveItem: () => void;
  designId: string | null;
  roomId: string | null;
  name: string;
  version: number;
  room: RoomDocument | null;
  scene: SceneDocument | null;
  products: Record<string, EditorProduct>;
  /** Stored (productId, anchor) per item of the design as loaded or last saved (CV2-07a C1). */
  validationBaseline: PreviousAnchors;
  surfaceValidationBaseline: PreviousSurfaceBindings;
  selectedId: string | null;
  /** Product the pointer is currently over (editable 3D modes only); drives the hover outline and
   * spacing badge, and the "move" cursor. */
  hoveredItemId: string | null;
  /** Non-item interactive handle the pointer is over, for its own idle cursor. */
  hoveredHandle: 'height' | 'sun' | null;
  /** OrbitControls is actively being dragged (mouse down + moving), not merely enabled. */
  orbiting: boolean;
  cameraMode: CameraMode;
  elevationWall: number;
  /** Camera mode restored when the first-person walkthrough ends. */
  walkthroughReturn: CameraMode;
  sheet: Sheet;
  catalogBranch: string | null;
  /** Explicit catalog opens reset navigation even when the requested branch is unchanged. */
  catalogSession: number;
  /** Wall picker target; shared with the 3D wall click handler. */
  wallTarget: number | 'all';
  wallPick: boolean;
  hoveredWall: number | null;
  /** Set alongside `sheet: 'catalog'` by `startReplace`: the catalog panel opens in replace mode
   * for this item instead of adding a new one. Cleared whenever `openSheet` is called directly. */
  replaceItemId: string | null;
  /** A newly added, not-yet-saved opening: present in `room.openings` (so it renders and is
   * draggable), but only PATCHed to the room once the user confirms its position. */
  draftOpeningId: string | null;
  /**
   * Task 40: the columns / interior walls as currently typed in the structures panel, drawn live in
   * place of `room.structures` until saved (null = draw the saved ones). Rendering only — validation
   * and collision keep using the saved room.
   */
  structureDrafts: RoomStructure[] | null;
  /** The structure whose card is being edited (highlighted in 3D); a click on one in 3D picks it. */
  activeStructureId: string | null;
  /** Center of the selection toolbar in viewport pixels; null uses the bottom-center default. */
  toolbarPosition: { x: number; y: number } | null;
  dirty: boolean;
  dragging: boolean;
  /** Scene before a pointer drag, committed to undo history once on release. */
  dragStartScene: SceneDocument | null;
  validation: ValidationResult | null;
  lastSavedAt: number | null;
  lastChangeAt: number | null;
  past: SceneDocument[];
  future: SceneDocument[];
  /** Incremented to ask the viewport to re-frame the camera (reset view / focus). */
  cameraRequest: { kind: CameraRequestKind; nonce: number } | null;
  /** Set by the active view (3D camera or 2D plan) so the zoom buttons can disable at the limit. */
  zoomAtLimit: ZoomAtLimit;
  /** Zoom of the 2D floor plan (an SVG, so it lives here rather than on a camera); 1 = whole room. */
  planZoom: number;
  /** Which cm overlays are on: room walls, product dimensions, spacing (per viewer, remembered in localStorage). */
  measurements: MeasurementPrefs;

  load: (args: {
    designId: string;
    roomId: string;
    name: string;
    version: number;
    room: RoomDocument;
    scene: SceneDocument;
    products: EditorProduct[];
  }) => void;
  addProducts: (products: EditorProduct[]) => void;
  select: (id: string | null) => void;
  setHoveredItem: (id: string | null) => void;
  setHoveredHandle: (handle: 'height' | 'sun' | null) => void;
  setOrbiting: (orbiting: boolean) => void;
  setCameraMode: (mode: CameraMode) => void;
  setElevationWall: (wall: number) => void;
  enterWalkthrough: () => void;
  exitWalkthrough: () => void;
  openSheet: (sheet: Sheet) => void;
  openCatalog: (branch?: string) => void;
  setWallTarget: (target: number | 'all') => void;
  startWallPick: () => void;
  cancelWallPick: () => void;
  finishWallPick: (index: number) => void;
  setHoveredWall: (index: number | null) => void;
  /** Opens the catalog panel in replace mode for this item (see `replaceItemId`). */
  startReplace: (itemId: string) => void;
  setToolbarPosition: (position: { x: number; y: number }) => void;
  requestCamera: (kind: CameraRequestKind) => void;
  setZoomAtLimit: (limit: ZoomAtLimit) => void;
  toggleMeasurement: (kind: MeasurementKind) => void;
  setDragging: (dragging: boolean) => void;

  /** Every mutation goes through commit(): pushes undo history, marks dirty, re-validates. */
  commit: (
    mutate: (scene: SceneDocument) => SceneDocument,
    options?: { transient?: boolean },
  ) => void;
  addItem: (product: EditorProduct, position?: { x: number; z: number }) => PlacementResult<string>;
  /** Adds every member of a bundle product (task 19) at once, each at `basePosition + its own
   *  fixed offset`, as ordinary independent `PlacedItem`s in a single undo step. Returns the new
   *  items' ids in the bundle's own member order. */
  addBundle: (
    bundleProduct: EditorProduct,
    position?: { x: number; z: number },
  ) => PlacementResult<string[]>;
  /** Swaps a placed item's product in place: same id (light/parent links intact), position
   * re-levelled for the new dimensions. A product that does not allow the item's current anchor is
   * ignored (CV2-07b D8). */
  replaceItem: (itemId: string, product: EditorProduct) => PlacementResult;
  /**
   * CV2-07b: moves a mountable item between the floor and a wall in one undo step — onto the nearest
   * wall long enough for it, or off its wall onto the floor in front of it. Returns false (and
   * changes nothing) when the switch is not possible: same anchor, an anchor the product does not
   * allow, a nested host, no supported surface/wall, or a drag in progress.
   */
  setItemAnchor: (
    itemId: string,
    anchor: Extract<AnchorType, 'FLOOR' | 'WALL' | 'SURFACE'>,
  ) => boolean;
  moveItem: (
    id: string,
    position: { x: number; y: number; z: number },
    wallIndex?: number,
    options?: { snap?: boolean },
  ) => void;
  setItemHeight: (id: string, y: number) => void;
  rotateItem: (id: string, deltaRadians: number) => void;
  setRotation: (id: string, radians: number) => void;
  removeItem: (id: string) => void;
  setVariant: (id: string, variantId: string | null) => void;
  setFloor: (key: string) => void;
  setWall: (key: string, wallIndex?: number) => void;
  setCeiling: (key: string) => void;
  /** `null` turns the baseboard off; a key turns it on (or changes its colour), keeping its
   * existing dimensions if it was already on, else using the defaults. */
  setBaseboardMaterial: (key: string | null) => void;
  setBaseboardHeight: (height: number, options?: { transient?: boolean }) => void;
  setBaseboardThickness: (thickness: number, options?: { transient?: boolean }) => void;
  /** Door / window shape or colour for one opening (merged into the scene's `openings`). */
  setOpeningFinish: (openingId: string, patch: Omit<OpeningFinish, 'openingId'>) => void;
  setExteriorLight: (
    patch: Omit<Partial<ExteriorLight>, 'colorTemp'> & {
      /** `null` clears back to the mode's implicit default (daylight white). */
      colorTemp?: number | null;
    },
    options?: { transient?: boolean },
  ) => void;
  resetExteriorLight: () => void;
  setFixture: (itemId: string | null) => void;
  setFixtureLight: (
    itemId: string,
    patch: Omit<
      Partial<Pick<FixtureLight, 'on' | 'intensity' | 'colorTemp' | 'angle'>>,
      'colorTemp' | 'angle'
    > & {
      colorTemp?: number | null;
      /** SPOT only; `null` clears the override back to the profile default. */
      angle?: number | null;
    },
    options?: { transient?: boolean },
  ) => void;
  undo: () => void;
  redo: () => void;
  /** `savedScene` is the scene the server stored; it becomes the validation baseline. */
  markSaved: (version: number, savedScene?: SceneDocument) => void;
  setName: (name: string) => void;
  /** Room geometry changed outside the scene (dimensions panel): re-validate, no undo entry. */
  setRoom: (room: RoomDocument) => void;
  /** Adds a not-yet-saved door/window to `room.openings` at a free spot on that wall, and marks it
   * the draft so it renders as draggable. Returns its id, or null if nothing fits on that wall. */
  addOpeningDraft: (
    wallIndex: number,
    type: Extract<OpeningType, 'DOOR' | 'WINDOW'>,
  ) => string | null;
  /** Repositions the current draft opening along its wall (clamped to the wall's own length; the
   * caller — the drag handler — is responsible for keeping it clear of other openings). */
  moveOpeningDraft: (offset: number) => void;
  /** Changes a draft's dimensions locally; the room PATCH happens only on confirmation. */
  resizeOpeningDraft: (size: Pick<RoomOpening, 'width' | 'height' | 'sillHeight'>) => void;
  /** Discards the draft opening (removes it from `room.openings` again). */
  cancelOpeningDraft: () => void;
  /** Replaces the draft with the server room and re-keys its scene finish to the server id. */
  confirmOpeningDraft: (room: RoomDocument) => void;
  /** Drops the draft flag without changing the room (used by older local flows). */
  clearDraftOpening: () => void;
  setStructureDrafts: (structures: RoomStructure[] | null) => void;
  setActiveStructure: (id: string | null) => void;
}

/** Move (or discard) a draft finish in both the current scene and its undo history. */
function moveOpeningFinishId(scene: SceneDocument, from: string, to: string | null): SceneDocument {
  const finishes = scene.openings ?? [];
  const draftFinish = finishes.find((finish) => finish.openingId === from);
  if (!draftFinish) return scene;
  return {
    ...scene,
    openings: [
      ...finishes.filter((finish) => finish.openingId !== from && finish.openingId !== to),
      ...(to ? [{ ...draftFinish, openingId: to }] : []),
    ],
  };
}

const MEASUREMENTS_KEY = 'keyif.editor.measurements';

// A per-viewer convenience: storage can be missing or throw (private mode), the toggles still work.
function readMeasurementsPref(): MeasurementPrefs {
  try {
    return parseMeasurementPrefs(localStorage.getItem(MEASUREMENTS_KEY));
  } catch {
    return { ...NO_MEASUREMENTS };
  }
}

function writeMeasurementsPref(prefs: MeasurementPrefs): void {
  try {
    localStorage.setItem(MEASUREMENTS_KEY, JSON.stringify(prefs));
  } catch {
    /* not remembered this time */
  }
}

/** Plan zoom plus the matching zoom-button limits. */
function planZoomState(planZoom: number) {
  return { planZoom, zoomAtLimit: zoomLimitsOf(planZoom, PLAN_ZOOM) };
}

/** Shared `productDimsOf` mapper (the server builds its dims with the same function), CV2-09a2. */
export function dimsOf(products: Record<string, EditorProduct>): Map<string, ProductDims> {
  const m = new Map<string, ProductDims>();
  for (const p of Object.values(products)) m.set(p.id, productDimsOf(p));
  return m;
}

/** Strict-current root geometry for the recess queries, per query and never merged into `dimsOf`. */
export function recessRootGeometryMapOf(products: Record<string, EditorProduct>): Map<string, RecessRootGeometry> {
  const m = new Map<string, RecessRootGeometry>();
  for (const p of Object.values(products)) m.set(p.id, recessRootGeometryOf(p));
  return m;
}

/**
 * The one editor entry to the shared validator. The baseline is the scene as loaded or last saved
 * (C1): an item kept with the same product and anchor after its category rule was narrowed is then
 * only a WARNING, exactly as on the server.
 */
export function validateEditorScene(
  room: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  baseline: PreviousAnchors,
  surfaceBaseline: PreviousSurfaceBindings,
  options: ValidationOptions = {},
): ValidationResult {
  return validateScene(room, scene, dimsOf(products), {
    recessRootGeometry: recessRootGeometryMapOf(products),
    ...options,
    previousAnchors: baseline,
    previousSurfaceBindings: surfaceBaseline,
  });
}

/**
 * The lowest local ceiling over an item's footprint — its centre and four corners, as the
 * validator's VERTICAL_BOUNDARY check samples it (CV2-07b D4/C7) — so a default or clamped height
 * never pokes through a dropped-ceiling edge the centre alone would miss.
 */
function lowestCeilingOver(
  room: RoomDocument,
  x: number,
  z: number,
  size: { width: number; depth: number },
  rotationY: number,
): number {
  return Math.min(
    ceilingElevationAt(room, x, z),
    ...footprintCorners({ cx: x, cz: z, width: size.width, depth: size.depth, rotationY }).map(
      ([px, pz]) => ceilingElevationAt(room, px, pz),
    ),
  );
}

/** Metres: how far an item taken off its wall is first stepped into the room (D6). */
const WALL_RELEASE_STEP = 0.02;

/**
 * Where a floor item comes to rest at `position` (CV2-07b D6, shared with `moveItem`):
 * snapped to a nearby wall when asked (floor items only), kept inside the room, then set on the
 * local floor — raised areas included, so never a plain `y = 0`.
 */
function settleOnFloor(
  room: RoomDocument,
  item: Pick<PlacedItem, 'anchor' | 'rotationY' | 'wallIndex'>,
  product: EditorProduct,
  position: { x: number; y: number; z: number },
  snap: boolean,
): { x: number; y: number; z: number } {
  const size = geometricSize(product);
  const rotationY = placedItemRotationY(item, room.floorPolygon);
  let { x, z } = position;
  if (snap && item.anchor === 'FLOOR') {
    const snapped = snapFootprintToWalls(
      { cx: x, cz: z, width: size.width, depth: size.depth, rotationY },
      room.floorPolygon,
      undefined,
      { openings: room.openings, y: position.y, height: size.height, heightMap: product.asset?.heightMap },
      // Columns and interior walls attract furniture like the room's own walls (task 40).
      structureFaces(room.structures ?? []),
    );
    x = snapped.cx;
    z = snapped.cz;
  }
  // Never let a floor item leave the room.
  const clamped = clampFootprintToPolygon(
    { cx: x, cz: z, width: size.width, depth: size.depth, rotationY },
    room.floorPolygon,
  );
  return { x: clamped.cx, y: floorElevationAt(room, clamped.cx, clamped.cz), z: clamped.cz };
}

/**
 * A floor item put on the wall nearest its back (D3): centred on its foot point on that wall, kept
 * inside the wall's ends, back face flush, facing the room (D5), at its category's mounting height
 * under the lowest ceiling over its footprint (D4). Null when no wall is long enough for it.
 */
function mountOnWall(room: RoomDocument, item: PlacedItem, product: EditorProduct): PlacedItem | null {
  const size = geometricSize(product);
  const { x: cx, z: cz } = item.position;
  const wall = nearestMountWall(
    wallsOf(room.floorPolygon),
    [cx, cz],
    backFaceMidpoint(cx, cz, item.rotationY, size.depth),
    size.width,
  );
  if (!wall) return null;
  const { x, z } = wallMountPoint(wall, alongWall(wall, cx, cz), size);
  const rotationY = normalizeAngle(Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]));
  const y =
    pinnedHeight(room, { position: { x, y: 0, z }, anchor: 'WALL' }, product) ??
    defaultWallMountHeight(
      product.categorySlug,
      size.height,
      lowestCeilingOver(room, x, z, size, rotationY),
    );
  const { parentItemId: _parent, ...rest } = item;
  return { ...rest, anchor: 'WALL', wallIndex: wall.index, rotationY, position: { x, y, z } };
}

/**
 * A wall item taken down onto the floor in front of its wall: still facing the way it faced on the
 * wall (D5), stepped clear of it, then settled like a dropped floor item (D6). An item whose wall
 * no longer exists keeps its stored angle and position.
 */
function standOnFloor(room: RoomDocument, item: PlacedItem, product: EditorProduct): PlacedItem {
  const wall =
    item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];
  const { wallIndex: _wallIndex, parentItemId: _parent, ...rest } = item;
  const rotationY = wall
    ? normalizeAngle(placedItemRotationY(item, room.floorPolygon))
    : item.rotationY;
  const host = item.parentItemId
    ? useEditorStore.getState().scene?.items.find((i) => i.id === item.parentItemId)
    : null;
  const hostProduct = host && useEditorStore.getState().products[host.productId];
  const angle = host ? placedItemRotationY(host, room.floorPolygon) : rotationY;
  const step = hostProduct
    ? (geometricSize(hostProduct).depth + geometricSize(product).depth) / 2 + WALL_RELEASE_STEP
    : WALL_RELEASE_STEP;
  const x = host
    ? host.position.x + Math.sin(angle) * step
    : item.position.x + (wall ? wall.inwardNormal[0] * WALL_RELEASE_STEP : 0);
  const z = host
    ? host.position.z + Math.cos(angle) * step
    : item.position.z + (wall ? wall.inwardNormal[1] * WALL_RELEASE_STEP : 0);
  const floorItem: PlacedItem = { ...rest, anchor: 'FLOOR', rotationY };
  const position = settleOnFloor(
    room,
    floorItem,
    product,
    { x, y: floorElevationAt(room, x, z), z },
    true,
  );
  return { ...floorItem, position };
}

/** The anchors a product may be placed on (CV2-07a); older payloads only carry its default. */
export const allowedAnchorsOf = (product: Pick<EditorProduct, 'anchorType' | 'allowedAnchors'>) =>
  product.allowedAnchors ?? [product.anchorType];

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Capability/graph eligibility is shared by picker, drag, bundles and replacement. */
function hostEligible(host: PlacedItem, product: EditorProduct | undefined, guest: PlacedItem) {
  return (
    host.id !== guest.id &&
    host.parentItemId === undefined &&
    (host.anchor === 'FLOOR' || host.anchor === 'WALL') &&
    product?.carriesItems === true
  );
}
function supportGuest(
  room: RoomDocument,
  items: readonly PlacedItem[],
  products: Record<string, EditorProduct>,
  guest: PlacedItem,
  clamp = false,
): PlacedItem | null {
  if (items.filter((i) => i.id === guest.id).length > 1) return null;
  const proposedItems = items.some((i) => i.id === guest.id)
    ? items.map((i) => (i.id === guest.id ? guest : i))
    : [...items, guest];
  const host = surfaceHostOf(guest, surfaceItemIndex({ items: proposedItems }));
  const dims = dimsOf(products),
    hd = host && dims.get(host.productId),
    gd = dims.get(guest.productId);
  if (!host || !hd || !gd) return null;
  const proposed = clamp ? clampSurfaceGuest(host, hd, guest, gd, room.floorPolygon) : guest;
  const result = itemSurfaceSupport(host, hd, proposed, gd, room.floorPolygon);
  return result.supported
    ? { ...proposed, position: { ...proposed.position, y: surfaceGuestBase(result.topY) } }
    : null;
}
function candidates(
  room: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  guest: PlacedItem,
  preserveRotation = false,
): SurfaceSpot[] {
  const dims = dimsOf(products),
    gd = dims.get(guest.productId);
  if (!gd) return [];
  const index = surfaceItemIndex(scene);
  return scene.items.flatMap((host) => {
    if (index.get(host.id) !== host) return [];
    const hd = dims.get(host.productId);
    if (!hd || !hostEligible(host, products[host.productId], guest)) return [];
    const spot = surfaceSpot(
      host,
      hd,
      guest,
      gd,
      room.floorPolygon,
      preserveRotation ? guest.rotationY : undefined,
    );
    return spot ? [spot] : [];
  });
}
function sameSurfacePlacement(a: PlacedItem, b: PlacedItem) {
  return (
    a.parentItemId === b.parentItemId &&
    a.rotationY === b.rotationY &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    a.position.z === b.position.z
  );
}
function spotGuest(guest: PlacedItem, spot: SurfaceSpot): PlacedItem {
  const { wallIndex: _wall, ...rest } = guest;
  return {
    ...rest,
    anchor: 'SURFACE',
    parentItemId: spot.hostId,
    position: spot.position,
    rotationY: spot.rotationY,
  };
}

export const useEditorStore = create<EditorState>()((set, get) => ({
  surfacePick: null,
  surfaceDragSpots: [],
  placementNotice: null,
  deleteTarget: null,
  clearPlacementNotice: () => set({ placementNotice: null }),
  startSurfacePick: (guest) => {
    const { room, scene, products, cameraMode, dragging } = get();
    const cameraTarget = surfaceCameraTarget();
    if (!room || !scene || dragging || cameraMode === 'WALKTHROUGH') return false;
    const distance = (spot: SurfaceSpot) => {
      const host = scene.items.find((i) => i.id === spot.hostId)!;
      return Math.hypot(host.position.x - cameraTarget.x, host.position.z - cameraTarget.z);
    };
    const spots = candidates(room, scene, products, guest).sort(
      (a, b) => distance(a) - distance(b) || a.hostId.localeCompare(b.hostId),
    );
    if (!spots.length) {
      set({ placementNotice: 'editor.surface.noHost' });
      return false;
    }
    set({
      surfacePick: { guest, spots, hostIds: new Set(spots.map((spot) => spot.hostId)), index: 0, preview: spotGuest(guest, spots[0]!), reason: null, hint: null },
      placementNotice: null,
      wallPick: false,
      hoveredWall: null,
      hoveredItemId: null,
      hoveredHandle: null,
      sheet: null,
      cameraMode: cameraMode === 'FLOOR_PLAN' ? 'ORBIT' : cameraMode,
    });
    return true;
  },
  cancelSurfacePick: () => set({ surfacePick: null }),
  cycleSurfaceHost: (delta) => {
    const pick = get().surfacePick;
    if (!pick) return;
    const index = (pick.index + delta + pick.spots.length) % pick.spots.length;
    set({
      surfacePick: {
        ...pick,
        index,
        preview: spotGuest(pick.guest, pick.spots[index]!),
        reason: null,
        hint: null,
      },
    });
  },
  previewSurface: (origin, direction, options) => {
    const { surfacePick: pick, room, scene, products } = get();
    if (!pick || !room || !scene) return;
    const dims = dimsOf(products);
    const hit = surfaceRayHit(origin, direction, pick.spots, scene.items, dims, room.floorPolygon);
    if (!hit) {
      if (options?.hover) {
        if (pick.hint !== 'editor.surface.hoverHost') set({ surfacePick: { ...pick, hint: 'editor.surface.hoverHost' } });
        return;
      }
      if (pick.preview || pick.reason !== 'editor.surface.tapHost' || pick.hint !== null) set({ surfacePick: { ...pick, preview: null, reason: 'editor.surface.tapHost', hint: null } });
      return;
    }
    const guest = spotGuest(pick.guest, {
      hostId: hit.host.id,
      position: hit.position,
      rotationY: placedItemRotationY(hit.host, room.floorPolygon),
    });
    const result = itemSurfaceSupport(
      hit.host,
      dims.get(hit.host.productId)!,
      guest,
      dims.get(guest.productId)!,
      room.floorPolygon,
    );
    const preview = { ...guest, position: { ...guest.position, y: result.supported ? surfaceGuestBase(result.topY) : guest.position.y } };
    const reason = result.supported ? null : 'editor.surface.' + result.reason;
    if (pick.preview && sameSurfacePlacement(pick.preview, preview) && pick.reason === reason && pick.hint === null) return;
    set({ surfacePick: { ...pick, index: pick.spots.findIndex((spot) => spot.hostId === hit.host.id), preview, reason, hint: null } });
  },
  placeSurface: () => {
    const pick = get().surfacePick;
    if (!pick?.preview || pick.reason) {
      if (pick?.reason) set({ placementNotice: pick.reason });
      return false;
    }
    const guest = pick.preview;
    const supported =
      get().room &&
      get().scene &&
      supportGuest(get().room!, get().scene!.items, get().products, guest);
    if (!supported) return false;
    get().commit((s) => ({
      ...s,
      items: s.items.some((i) => i.id === guest.id)
        ? s.items.map((i) => (i.id === guest.id ? supported : i))
        : [...s.items, supported],
    }));
    set({ surfacePick: null, selectedId: guest.id, placementNotice: null });
    return true;
  },
  moveSurfaceGuest: (id, origin, direction, grabOffset = { x: 0, z: 0 }) => {
    const { room, scene, products } = get();
    const guest = scene?.items.find((i) => i.id === id);
    if (!room || !scene || !guest || guest.anchor !== 'SURFACE') return;
    const spots = get().surfaceDragSpots;
    const hit = surfaceRayHit(
      origin,
      direction,
      spots,
      scene.items,
      dimsOf(products),
      room.floorPolygon,
    );
    if (!hit) return;
    const proposed = { ...guest, parentItemId: hit.host.id, position: { ...hit.position, x: hit.position.x + grabOffset.x, z: hit.position.z + grabOffset.z } };
    const supported = supportGuest(
      room,
      scene.items,
      products,
      proposed,
      hit.host.id === guest.parentItemId,
    );
    if (!supported || sameSurfacePlacement(guest, supported)) return;
    get().commit((s) => ({ ...s, items: s.items.map((i) => (i.id === id ? supported : i)) }), {
      transient: get().dragging,
    });
  },
  requestRemoveItem: (id) => {
    if (get().surfacePick) return;
    if (get().scene?.items.some((i) => i.parentItemId === id)) set({ deleteTarget: id });
    else get().removeItem(id);
  },
  cancelRemoveItem: () => set({ deleteTarget: null }),
  confirmRemoveItem: () => {
    const id = get().deleteTarget;
    if (id) get().removeItem(id);
    set({ deleteTarget: null });
  },
  designId: null,
  roomId: null,
  name: '',
  version: 0,
  room: null,
  scene: null,
  products: {},
  validationBaseline: new Map(),
  surfaceValidationBaseline: new Map(),
  selectedId: null,
  hoveredItemId: null,
  hoveredHandle: null,
  orbiting: false,
  cameraMode: 'ORBIT',
  elevationWall: 0,
  walkthroughReturn: 'ORBIT',
  sheet: null,
  catalogBranch: null,
  catalogSession: 0,
  wallTarget: 'all',
  wallPick: false,
  hoveredWall: null,
  replaceItemId: null,
  toolbarPosition: null,
  dirty: false,
  dragging: false,
  dragStartScene: null,
  validation: null,
  lastSavedAt: null,
  lastChangeAt: null,
  past: [],
  future: [],
  cameraRequest: null,
  zoomAtLimit: { in: false, out: false },
  planZoom: 1,
  measurements: readMeasurementsPref(),
  draftOpeningId: null,
  structureDrafts: null,
  activeStructureId: null,

  load: ({ designId, roomId, name, version, room, scene: saved, products }) => {
    const map = Object.fromEntries(products.map((p) => [p.id, p]));
    // Designs saved before task 43 may hold a spot or curtain pulled down from the ceiling.
    const pinned = pinFixedItems(room, saved, map);
    const snappedItems = pinned.items.map((item) => {
      if (item.anchor !== 'SURFACE') return item;
      const snapped = supportGuest(room, pinned.items, map, item);
      return snapped && Math.abs(snapped.position.y - item.position.y) > SURFACE_BASE_TOLERANCE
        ? snapped
        : item;
    });
    const scene = snappedItems.some((item, index) => item !== pinned.items[index])
      ? { ...pinned, items: snappedItems }
      : pinned;
    const validationBaseline = previousAnchorsOf(saved);
    const surfaceValidationBaseline = previousSurfaceBindingsOf(saved);
    set({
      surfacePick: null,
      placementNotice: null,
      deleteTarget: null,
      designId,
      roomId,
      name,
      version,
      room,
      scene,
      products: map,
      selectedId: null,
      wallTarget: 'all',
      wallPick: false,
      hoveredWall: null,
      hoveredItemId: null,
      hoveredHandle: null,
      orbiting: false,
      structureDrafts: null,
      activeStructureId: null,
      elevationWall: 0,
      dragging: false,
      dragStartScene: null,
      dirty: false,
      past: [],
      future: [],
      validationBaseline,
      surfaceValidationBaseline,
      validation: validateEditorScene(room, scene, map, validationBaseline, surfaceValidationBaseline),
      lastSavedAt: Date.now(),
      lastChangeAt: null,
      draftOpeningId: null,
      replaceItemId: null,
      catalogBranch: null,
    });
  },
  addProducts: (products) =>
    set((s) => ({
      products: {
        ...s.products,
        ...Object.fromEntries(products.map((p) => [p.id, p])),
      },
    })),
  select: (id) => set({ selectedId: id, placementNotice: null }),
  setHoveredItem: (id) => set({ hoveredItemId: id }),
  setHoveredHandle: (handle) => set({ hoveredHandle: handle }),
  setOrbiting: (orbiting) => set({ orbiting }),
  // FR-DSN-17: selection and scene untouched. Entering the plan starts at its default zoom.
  setCameraMode: (mode) =>
    set(
      mode === 'FLOOR_PLAN'
        ? { cameraMode: mode, surfacePick: null, ...planZoomState(1) }
        : { cameraMode: mode, surfacePick: null },
    ),
  setElevationWall: (wall) => set({ elevationWall: wall }),
  // FR-DSN-17: entering / leaving the tour never touches the scene or the selection.
  enterWalkthrough: () =>
    set((s) =>
      s.cameraMode === 'WALKTHROUGH'
        ? s
        : { walkthroughReturn: s.cameraMode, cameraMode: 'WALKTHROUGH', surfacePick: null },
    ),
  exitWalkthrough: () =>
    set((s) =>
      s.cameraMode === 'WALKTHROUGH'
        ? {
            cameraMode: s.walkthroughReturn,
            ...(s.walkthroughReturn === 'FLOOR_PLAN' ? planZoomState(s.planZoom) : {}),
          }
        : s,
    ),
  openSheet: (sheet) =>
    set((s) => ({ placementNotice: null, sheet, ...(sheet !== null ? { surfacePick: null } : {}), catalogBranch: null, catalogSession: s.catalogSession + (sheet === 'catalog' ? 1 : 0), wallPick: false, hoveredWall: null, replaceItemId: null, ...(sheet === 'wall' ? { wallTarget: 'all' } : {}) })),
  openCatalog: (branch) => set((s) => ({ placementNotice: null, surfacePick: null, sheet: 'catalog', catalogBranch: branch ?? null, catalogSession: s.catalogSession + 1, replaceItemId: null, wallPick: false, hoveredWall: null })),
  setWallTarget: (wallTarget) => set({ wallTarget }),
  startWallPick: () => set((s) => ({
    sheet: null,
    wallPick: true,
    placementNotice: null,
    surfacePick: null,
    hoveredWall: null,
    hoveredItemId: null,
    hoveredHandle: null,
    selectedId: null,
    cameraMode: s.cameraMode === 'FLOOR_PLAN' ? 'ORBIT' : s.cameraMode,
  })),
  cancelWallPick: () => set({ placementNotice: null, sheet: 'wall', wallPick: false, hoveredWall: null }),
  finishWallPick: (wallTarget) => set({ placementNotice: null, sheet: 'wall', wallPick: false, hoveredWall: null, wallTarget }),
  setHoveredWall: (hoveredWall) => set({ hoveredWall }),
  startReplace: (itemId) => set((s) => ({ placementNotice: null, surfacePick: null, sheet: 'catalog', catalogBranch: null, catalogSession: s.catalogSession + 1, replaceItemId: itemId })),
  setToolbarPosition: (toolbarPosition) => set({ toolbarPosition }),
  requestCamera: (kind) =>
    set((s) => {
      const cameraRequest = { kind, nonce: (s.cameraRequest?.nonce ?? 0) + 1 };
      if (s.cameraMode !== 'FLOOR_PLAN') return { cameraRequest }; // the 3D camera handles it
      if (kind === 'zoomIn')
        return { cameraRequest, ...planZoomState(clampZoom(s.planZoom, 'in', PLAN_ZOOM)) };
      if (kind === 'zoomOut')
        return { cameraRequest, ...planZoomState(clampZoom(s.planZoom, 'out', PLAN_ZOOM)) };
      if (kind === 'reset') return { cameraRequest, ...planZoomState(1) };
      return { cameraRequest };
    }),
  toggleMeasurement: (kind) => {
    const next = { ...get().measurements, [kind]: !get().measurements[kind] };
    writeMeasurementsPref(next);
    set({ measurements: next });
  },
  setZoomAtLimit: (limit) =>
    set((s) =>
      s.zoomAtLimit.in === limit.in && s.zoomAtLimit.out === limit.out ? s : { zoomAtLimit: limit },
    ),
  setDragging: (dragging) => {
    const { scene, dragStartScene, past, room, products } = get();
    if (dragging) {
      if (!get().dragging) {
        const guest = scene?.items.find((i) => i.id === get().selectedId);
        set({
          dragging: true,
          dragStartScene: scene,
          surfaceDragSpots:
            room && scene && guest?.anchor === 'SURFACE'
              ? candidates(room, scene, products, guest, true)
              : [],
        });
      }
      return;
    }
    const changed = Boolean(dragStartScene && scene && dragStartScene !== scene);
    set({
      dragging: false,
      dragStartScene: null,
      surfaceDragSpots: [],
      ...(changed ? { past: [...past.slice(-(UNDO_DEPTH - 1)), dragStartScene!], future: [] } : {}),
      // Full validation (including walkway) runs on the settled scene.
      validation:
        room && scene
          ? validateEditorScene(room, scene, products, get().validationBaseline, get().surfaceValidationBaseline)
          : get().validation,
    });
  },

  commit: (mutate, options) => {
    const { scene, room, products, past, dragging } = get();
    if (!scene || !room) return;
    const next = mutate(scene);
    if (next === scene) return;
    const transient = options?.transient ?? false;
    const deferTouchValidation =
      dragging &&
      typeof window !== 'undefined' &&
      window.matchMedia?.('(hover: none), (pointer: coarse)').matches;
    set({
      scene: next,
      placementNotice: null,
      dirty: true,
      lastChangeAt: Date.now(),
      // Transient updates (mid-drag) do not create undo entries; the drop does.
      past: transient ? past : [...past.slice(-(UNDO_DEPTH - 1)), scene],
      future: transient ? get().future : [],
      // Touch drag updates only need the new position. Validate once on release in setDragging(false).
      validation: deferTouchValidation
        ? get().validation
        : validateEditorScene(room, next, products, get().validationBaseline, get().surfaceValidationBaseline, {
            skipWalkway: dragging || transient,
          }),
    });
  },

  addItem: (product, position) => {
    const { room, scene, products } = get();
    const id = newId();
    if (!room || !scene) return { ok: false, reason: 'editor.surface.noHost' };
    // Only products with a 3D model may be placed; the catalog panel already filters, this is the backstop.
    if (!product.asset?.glbUrl) return { ok: false, reason: 'editor.no3dModel' };
    if (!products[product.id]) get().addProducts([product]);
    if (product.anchorType === 'SURFACE') {
      const picking = get().startSurfacePick({
        id,
        productId: product.id,
        assetVersion: product.asset.version,
        variantId: null,
        anchor: 'SURFACE',
        rotationY: 0,
        position: { x: 0, y: 0, z: 0 },
        origin: 'MANUAL',
      });
      return picking ? { ok: true, value: id } : { ok: false, reason: 'editor.surface.noHost' };
    }
    const size = geometricSize(product);
    const anchor = product.anchorType;
    let cx: number;
    let cz: number;
    let wallIndex: number | undefined;
    if (anchor === 'WALL' && !position) {
      // A wall item can only ever go on a wall — never floating mid-room like a floor item.
      // Default to wall 0's centre, nudged along the wall so repeated adds do not stack exactly.
      wallIndex = 0;
      const wall = wallsOf(room.floorPolygon)[wallIndex]!;
      const along = wall.length / 2 + (scene.items.length % 3) * 0.3;
      cx = wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * (size.depth / 2);
      cz = wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * (size.depth / 2);
    } else {
      // Default drop point for floor/ceiling items (or an explicit position): room centre, nudged
      // so repeated adds do not stack exactly.
      const xs = room.floorPolygon.map((p) => p[0]);
      const zs = room.floorPolygon.map((p) => p[1]);
      cx = position?.x ?? (Math.min(...xs) + Math.max(...xs)) / 2 + (scene.items.length % 3) * 0.3;
      cz = position?.z ?? (Math.min(...zs) + Math.max(...zs)) / 2 + (scene.items.length % 2) * 0.3;
      if (anchor === 'WALL') wallIndex = 0;
    }
    // The local ceiling (task 15's dropped-ceiling areas/whole-room frame, "asma tavan") is read at
    // the item's real position — right on its wall for a WALL item, now that cx/cz sit there instead
    // of the room's centre — so a curtain or sconce under a lowered border hangs from that lower
    // ceiling by default instead of assuming the room's full height.
    const ceiling = ceilingElevationAt(room, cx, cz);
    const maxY = Math.max(0, ceiling - size.height);
    const y =
      anchor === 'CEILING'
        ? maxY
        : anchor === 'WALL'
          ? isHeightAdjustable({ ...product, anchor })
            ? // The category's mounting height (CV2-07b D9): a TV at eye level, a mirror higher —
              // under the lowest ceiling over its footprint on that wall (C7).
              defaultWallMountHeight(
                product.categorySlug,
                size.height,
                lowestCeilingOver(
                  room,
                  cx,
                  cz,
                  size,
                  placedItemRotationY({ anchor, rotationY: 0, wallIndex }, room.floorPolygon),
                ),
              )
            : maxY
          : floorElevationAt(room, cx, cz);
    const item: PlacedItem = {
      id,
      productId: product.id,
      variantId: null,
      assetVersion: product.asset?.version ?? 1,
      position: { x: cx, y, z: cz },
      rotationY: 0,
      anchor,
      origin: 'MANUAL',
      ...(wallIndex !== undefined ? { wallIndex } : {}),
    };
    get().commit((s) => ({ ...s, items: [...s.items, item] }));
    set({ selectedId: id });
    return { ok: true, value: id };
  },

  addBundle: (bundleProduct, position) => {
    const { room, scene, products } = get();
    if (!room || !scene || !bundleProduct.bundleMembers?.length)
      return { ok: false, reason: 'editor.surface.bundleRefused' };
    // All-or-nothing, the same backstop `addItem` applies to a lone product: the catalog panel
    // already filters this, but a bundle can't be placed with one of its pieces missing a model.
    if (bundleProduct.bundleMembers.some((m) => !m.product.asset?.glbUrl))
      return { ok: false, reason: 'editor.surface.bundleRefused' };
    const newProducts = bundleProduct.bundleMembers
      .map((m) => m.product)
      .filter((p) => !products[p.id]);
    if (newProducts.length) get().addProducts(newProducts);
    // One base drop point for the whole group (room centre, nudged so repeated adds do not stack
    // exactly) — every member's fixed vendor-defined offset is added to it, same convention as a
    // lone addItem's floor/ceiling default.
    const xs = room.floorPolygon.map((p) => p[0]);
    const zs = room.floorPolygon.map((p) => p[1]);
    const baseX =
      position?.x ?? (Math.min(...xs) + Math.max(...xs)) / 2 + (scene.items.length % 3) * 0.3;
    const baseZ =
      position?.z ?? (Math.min(...zs) + Math.max(...zs)) / 2 + (scene.items.length % 2) * 0.3;
    const items: PlacedItem[] = bundleProduct.bundleMembers.map((member) => {
      const product = member.product;
      const size = geometricSize(product);
      const anchor = product.anchorType;
      let mx: number;
      let mz: number;
      let wallIndex: number | undefined;
      if (anchor === 'WALL') {
        // A WALL member can't use the group's free-floating floor drop point — it has to sit on
        // an actual wall, the same as a lone addItem's WALL default. offsetX shifts it along that
        // wall from the wall's own centre; offsetZ is meaningless here (depth from the wall is
        // fixed by the product itself) and is ignored, matching addItem's own WALL branch.
        wallIndex = 0;
        const wall = wallsOf(room.floorPolygon)[wallIndex]!;
        const along = wall.length / 2 + member.offsetX;
        mx = wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * (size.depth / 2);
        mz = wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * (size.depth / 2);
      } else {
        mx = baseX + member.offsetX;
        mz = baseZ + member.offsetZ;
      }
      const maxY = Math.max(0, ceilingElevationAt(room, mx, mz) - size.height);
      // A WALL member keeps the fixed 1.4 m base: the vendor authored its offsetY against it (D9).
      const naturalY =
        anchor === 'CEILING'
          ? maxY
          : anchor === 'WALL'
            ? isHeightAdjustable({ ...product, anchor })
              ? Math.min(1.4, maxY)
              : maxY
            : anchor === 'SURFACE' ? 0 : floorElevationAt(room, mx, mz);
      return {
        id: newId(),
        productId: product.id,
        variantId: null,
        assetVersion: product.asset?.version ?? 1,
        position: { x: mx, y: anchor === 'SURFACE' ? 0 : naturalY + member.offsetY, z: mz },
        rotationY: member.rotationDelta,
        anchor,
        origin: 'MANUAL',
        ...(wallIndex !== undefined ? { wallIndex } : {}),
      };
    });
    for (let index = 0; index < items.length; index++) {
      const guest = items[index]!;
      if (guest.anchor !== 'SURFACE') continue;
      let placed: PlacedItem | null = null;
      for (const host of items) {
        if (!hostEligible(host, get().products[host.productId], guest)) continue;
        if (
          !surfaceContainsPoint(
            host,
            dimsOf(get().products).get(host.productId)!,
            guest.position,
            room.floorPolygon,
          )
        )
          continue;
        const angle = placedItemRotationY(host, room.floorPolygon);
        const proposed = { ...guest, parentItemId: host.id, rotationY: angle };
        // The authored offset point must be inside this host; footprint support is the stronger guard.
        placed = supportGuest(room, items, get().products, proposed);
        if (placed) break;
      }
      if (!placed) return { ok: false, reason: 'editor.surface.bundleRefused' };
      items[index] = placed;
    }
    // One commit for every member: a single undo step removes (or redoing restores) the whole
    // group at once, even though each item is independently movable/replaceable from then on.
    get().commit((s) => ({ ...s, items: [...s.items, ...items] }));
    set({ selectedId: items[0]?.id ?? null });
    return { ok: true, value: items.map((i) => i.id) };
  },
  replaceItem: (itemId, product) => {
    const { room, scene, products } = get();
    if (!room || !scene) return { ok: false, reason: 'editor.surface.replaceRefused' };
    const item = scene.items.find((i) => i.id === itemId);
    if (!item) return { ok: false, reason: 'editor.surface.replaceRefused' };
    // The swap keeps the item where it is, so the new product must allow that placement (D8).
    if (!allowedAnchorsOf(product).includes(item.anchor))
      return { ok: false, reason: 'editor.replaceAnchorRefused' };
    if (!products[product.id]) get().addProducts([product]);
    const size = geometricSize(product);
    // A wall item stays on its wall: back face flush for the new depth, inside the wall's ends for
    // the new width.
    let { x, z } = item.position;
    const wall =
      item.anchor === 'WALL' && item.wallIndex !== undefined
        ? wallsOf(room.floorPolygon)[item.wallIndex]
        : undefined;
    if (wall) ({ x, z } = wallMountPoint(wall, alongWall(wall, x, z), size));
    // Fixed-height items (spots, curtains) keep the ceiling line `pinFixedItems` holds them to;
    // anything else stays under the lowest ceiling over its new footprint (C7).
    const pinned = pinnedHeight(room, { position: { x, y: 0, z }, anchor: item.anchor }, product);
    const maxY = Math.max(
      0,
      lowestCeilingOver(room, x, z, size, placedItemRotationY(item, room.floorPolygon)) -
        size.height,
    );
    const y =
      pinned ??
      (item.anchor === 'CEILING'
        ? maxY
        : item.anchor === 'WALL'
          ? Math.min(item.position.y, maxY)
          : item.anchor === 'SURFACE' ? item.position.y : floorElevationAt(room, x, z));
    let next: PlacedItem = {
      ...item,
      productId: product.id,
      assetVersion: product.asset?.version ?? 1,
      variantId: null,
      position: { x, y, z },
    };
    const updatedProducts = { ...get().products, [product.id]: product };
    if (item.anchor === 'SURFACE') {
      const supported = supportGuest(room, scene.items, updatedProducts, next);
      if (!supported) return { ok: false, reason: 'editor.surface.replaceRefused' };
      next = supported;
    }
    let items = carryGuests(
      scene,
      { ...scene, items: scene.items.map((i) => (i.id === itemId ? next : i)) },
      room,
    ).items;
    for (const guest of items.filter((i) => i.parentItemId === itemId)) {
      const supported = product.carriesItems && supportGuest(room, items, updatedProducts, guest);
      if (!supported) return { ok: false, reason: 'editor.surface.replaceRefused' };
      items = items.map((i) => (i.id === guest.id ? supported : i));
    }
    const isFixture = product.fixtureType !== 'NONE';
    get().commit((s) => ({
      ...s,
      items,
      lighting: {
        ...s.lighting,
        ...(!isFixture && s.lighting.fixtureItemId === itemId ? { fixtureItemId: null } : {}),
        ...(!isFixture && s.lighting.fixtures
          ? { fixtures: s.lighting.fixtures.filter((fixture) => fixture.itemId !== itemId) }
          : {}),
      },
    }));
    return { ok: true, value: undefined };
  },
  moveItem: (id, position, wallIndex, options) =>
    get().commit(
      (s) => {
        const item = s.items.find((i) => i.id === id);
        const room = get().room;
        const product = item && get().products[item.productId];
        if (item?.anchor === 'SURFACE') {
          if (!room) return s;
          const supported = supportGuest(
            room,
            s.items,
            get().products,
            { ...item, position },
            true,
          );
          return supported && !sameSurfacePlacement(item, supported)
            ? { ...s, items: s.items.map((i) => (i.id === id ? supported : i)) }
            : s;
        }
        if (item && room && item.anchor === 'FLOOR') {
          position = product
            ? settleOnFloor(room, item, product, position, options?.snap ?? false)
            : { ...position, y: floorElevationAt(room, position.x, position.z) };
        }
        // A fixed-height item follows the local ceiling as it moves (e.g. under a dropped border).
        const pinned =
          item && room && product
            ? pinnedHeight(room, { position, anchor: item.anchor }, product)
            : null;
        if (pinned !== null) position = { ...position, y: pinned };
        // Never let a ceiling item leave the room either (floor/surface items were kept inside by
        // settleOnFloor) — wall items are already confined to their wall's own length in
        // Draggable, and to a wall's plane by construction.
        if (item && room && product && item.anchor === 'CEILING') {
          const size = geometricSize(product);
          const clamped = clampFootprintToPolygon(
            {
              cx: position.x,
              cz: position.z,
              width: size.width,
              depth: size.depth,
              rotationY: placedItemRotationY(item, room.floorPolygon),
            },
            room.floorPolygon,
          );
          position = { ...position, x: clamped.cx, z: clamped.cz };
        }
        if (
          !item ||
          (item.position.x === position.x &&
            item.position.y === position.y &&
            item.position.z === position.z &&
            (wallIndex === undefined || item.wallIndex === wallIndex))
        )
          return s;
        return {
          ...s,
          items: room
            ? carryGuests(
                s,
                {
                  ...s,
                  items: s.items.map((i) =>
                    i.id === id
                      ? { ...item, position, ...(wallIndex !== undefined ? { wallIndex } : {}) }
                      : i,
                  ),
                },
                room,
              ).items
            : s.items,
        };
      },
      { transient: get().dragging },
    ),
  setItemAnchor: (itemId, anchor) => {
    const { room, scene, products, dragging } = get();
    if (!room || !scene || dragging) return false;
    const item = scene.items.find((i) => i.id === itemId);
    const product = item && products[item.productId];
    if (!item || !product || item.anchor === anchor) return false;
    if (item.anchor !== 'FLOOR' && item.anchor !== 'WALL' && item.anchor !== 'SURFACE')
      return false;
    if (!allowedAnchorsOf(product).includes(anchor)) return false;
    if (anchor === 'SURFACE') {
      if (scene.items.some((i) => i.parentItemId === itemId)) {
        set({ placementNotice: 'editor.surface.nested' });
        return false;
      }
      return get().startSurfacePick(item);
    }
    const next =
      anchor === 'WALL' ? mountOnWall(room, item, product) : standOnFloor(room, item, product);
    if (!next) return false;
    get().commit((s) => ({
      ...s,
      items: carryGuests(s, { ...s, items: s.items.map((i) => (i.id === itemId ? next : i)) }, room)
        .items,
    }));
    return true;
  },
  setItemHeight: (id, y) => {
    const { room, products } = get();
    const item = get().scene?.items.find((i) => i.id === id);
    const product = item && products[item.productId];
    if (!room || !item || !product || (item.anchor !== 'WALL' && item.anchor !== 'CEILING')) return;
    // A spot or curtain has no height of its own; it stays at the ceiling (task 43).
    if (!isHeightAdjustable({ ...product, anchor: item.anchor })) return;
    const size = geometricSize(product);
    const maxY = Math.max(
      0,
      ceilingElevationAt(room, item.position.x, item.position.z) - size.height,
    );
    const height = Math.min(maxY, Math.round(Math.max(0, Math.min(maxY, y)) * 1000) / 1000);
    if (!Number.isFinite(height) || Math.abs(item.position.y - height) < 1e-6) return;
    get().moveItem(id, { ...item.position, y: height }, item.wallIndex);
  },
  // WALL items face their wall; rotationY is ignored and must not create undo entries.
  rotateItem: (id, delta) => {
    const item = get().scene?.items.find((i) => i.id === id);
    if (item) get().setRotation(id, item.rotationY + delta);
  },
  setRotation: (id, radians) => {
    const { room, scene, products, surfacePick } = get();
    const item = scene?.items.find((i) => i.id === id);
    if (!item || !room || item.anchor === 'WALL' || surfacePick || !Number.isFinite(radians))
      return;
    let next = { ...item, rotationY: normalizeAngle(radians) };
    if (next.rotationY === item.rotationY) return;
    if (item.anchor === 'SURFACE') {
      const supported = supportGuest(room, scene!.items, products, next);
      if (!supported) {
        set({ placementNotice: 'editor.surface.rotationRefused' });
        return;
      }
      next = supported;
    }
    get().commit((s) => ({
      ...s,
      items: carryGuests(s, { ...s, items: s.items.map((i) => (i.id === id ? next : i)) }, room)
        .items,
    }));
  },
  removeItem: (id) => {
    get().commit((s) => {
      const removed = new Set(
        s.items.filter((i) => i.id === id || i.parentItemId === id).map((i) => i.id),
      );
      removed.add(id);
      return {
        ...s,
        items: s.items.filter((i) => !removed.has(i.id)),
        lighting: {
          ...s.lighting,
          ...(s.lighting.fixtureItemId && removed.has(s.lighting.fixtureItemId)
            ? { fixtureItemId: null }
            : {}),
          ...(s.lighting.fixtures
            ? { fixtures: s.lighting.fixtures.filter((fixture) => !removed.has(fixture.itemId)) }
            : {}),
        },
      };
    });
    if (get().selectedId === id) set({ selectedId: null });
    if (get().hoveredItemId === id) set({ hoveredItemId: null });
  },
  setVariant: (id, variantId) =>
    get().commit((s) => ({
      ...s,
      items: s.items.map((i) => (i.id === id ? { ...i, variantId } : i)),
    })),
  setFloor: (key) => get().commit((s) => ({ ...s, floor: { key } })),
  setWall: (key, wallIndex) =>
    get().commit((s) =>
      wallIndex === undefined
        ? { ...s, defaultWall: { key }, walls: [] }
        : {
            ...s,
            walls: [
              ...s.walls.filter((w) => w.wallIndex !== wallIndex),
              { wallIndex, material: { key } },
            ],
          },
    ),
  setCeiling: (key) => get().commit((s) => ({ ...s, ceiling: { key } })),
  setBaseboardMaterial: (key) =>
    get().commit((s) => {
      if (key === null) {
        if (!s.baseboard) return s;
        const { baseboard: _removed, ...rest } = s;
        return rest;
      }
      if (s.baseboard?.key === key) return s;
      return {
        ...s,
        baseboard: s.baseboard
          ? { ...s.baseboard, key }
          : { key, height: DEFAULT_BASEBOARD_HEIGHT, thickness: DEFAULT_BASEBOARD_THICKNESS },
      };
    }),
  setBaseboardHeight: (height, options) => {
    const mutate = (scene: SceneDocument): SceneDocument => {
      if (!scene.baseboard) return scene;
      const clamped = Math.max(BASEBOARD_HEIGHT_MIN, Math.min(BASEBOARD_HEIGHT_MAX, height));
      if (!Number.isFinite(clamped) || Math.abs(scene.baseboard.height - clamped) < 1e-6)
        return scene;
      return { ...scene, baseboard: { ...scene.baseboard, height: clamped } };
    };
    const transient = options?.transient ?? false;
    if (transient) {
      if (!get().dragging) get().setDragging(true);
      const current = get().scene;
      if (!current) return;
      const next = mutate(current);
      if (next !== current) set({ scene: next, dirty: true, lastChangeAt: Date.now() });
      return;
    }
    if (get().dragging) {
      const current = get().scene;
      if (current) {
        const next = mutate(current);
        if (next !== current) set({ scene: next, dirty: true, lastChangeAt: Date.now() });
      }
      get().setDragging(false);
      return;
    }
    get().commit(mutate);
  },
  setBaseboardThickness: (thickness, options) => {
    const mutate = (scene: SceneDocument): SceneDocument => {
      if (!scene.baseboard) return scene;
      const clamped = Math.max(BASEBOARD_THICKNESS_MIN, Math.min(BASEBOARD_THICKNESS_MAX, thickness));
      if (
        !Number.isFinite(clamped) ||
        Math.abs((scene.baseboard.thickness ?? DEFAULT_BASEBOARD_THICKNESS) - clamped) < 1e-6
      )
        return scene;
      return { ...scene, baseboard: { ...scene.baseboard, thickness: clamped } };
    };
    const transient = options?.transient ?? false;
    if (transient) {
      if (!get().dragging) get().setDragging(true);
      const current = get().scene;
      if (!current) return;
      const next = mutate(current);
      if (next !== current) set({ scene: next, dirty: true, lastChangeAt: Date.now() });
      return;
    }
    if (get().dragging) {
      const current = get().scene;
      if (current) {
        const next = mutate(current);
        if (next !== current) set({ scene: next, dirty: true, lastChangeAt: Date.now() });
      }
      get().setDragging(false);
      return;
    }
    get().commit(mutate);
  },
  setOpeningFinish: (openingId, patch) =>
    get().commit((s) => {
      const existing = s.openings ?? []; // pre-field scenes arrive without it
      const current = existing.find((o) => o.openingId === openingId);
      return {
        ...s,
        openings: [
          ...existing.filter((o) => o.openingId !== openingId),
          { ...current, openingId, ...patch },
        ],
      };
    }),
  setExteriorLight: (patch, options) => {
    const mutate = (scene: SceneDocument): SceneDocument => {
      const current = scene.lighting.exterior;
      const legacy = resolveExterior(scene.lighting);
      const base = current ?? {
        azimuth: legacy.azimuth,
        elevation: legacy.elevation,
        intensity: legacy.intensity,
        mode: legacy.mode,
      };
      const next: ExteriorLight = {
        azimuth:
          patch.azimuth === undefined || !Number.isFinite(patch.azimuth)
            ? base.azimuth
            : Math.max(0, Math.min(360, patch.azimuth)),
        elevation:
          patch.elevation === undefined || !Number.isFinite(patch.elevation)
            ? base.elevation
            : Math.max(5, Math.min(90, patch.elevation)),
        intensity:
          patch.intensity === undefined || !Number.isFinite(patch.intensity)
            ? base.intensity
            : Math.max(0, Math.min(3, patch.intensity)),
        ...(current?.colorTemp === undefined ? {} : { colorTemp: current.colorTemp }),
        ...(current?.mode === undefined ? {} : { mode: current.mode }),
      };
      if (patch.colorTemp === null) delete next.colorTemp;
      else if (patch.colorTemp !== undefined && Number.isFinite(patch.colorTemp))
        next.colorTemp = Math.round(Math.max(2000, Math.min(6500, patch.colorTemp)));
      if (patch.mode !== undefined) next.mode = patch.mode;
      const unchanged =
        next.azimuth === base.azimuth &&
        next.elevation === base.elevation &&
        next.intensity === base.intensity &&
        next.colorTemp === base.colorTemp &&
        (next.mode ?? 'SUN') === (base.mode ?? 'SUN');
      // Omitted exterior settings already mean this implicit default. Leave them omitted so an
      // untouched legacy document does not become dirty simply by opening the editor.
      if (unchanged && !current) return scene;
      if (
        current &&
        current.azimuth === next.azimuth &&
        current.elevation === next.elevation &&
        current.intensity === next.intensity &&
        current.colorTemp === next.colorTemp &&
        current.mode === next.mode
      )
        return scene;
      return { ...scene, lighting: { ...scene.lighting, exterior: next } };
    };
    const transient = options?.transient ?? false;
    if (transient) {
      if (!get().dragging) get().setDragging(true);
      const current = get().scene;
      if (!current) return;
      const next = mutate(current);
      if (next !== current) set({ scene: next, dirty: true, lastChangeAt: Date.now() });
      return;
    }
    if (get().dragging) {
      const current = get().scene;
      if (current) {
        const next = mutate(current);
        if (next !== current) set({ scene: next, dirty: true, lastChangeAt: Date.now() });
      }
      get().setDragging(false);
      return;
    }
    get().commit(mutate);
  },
  resetExteriorLight: () =>
    get().commit((scene) => {
      if (!scene.lighting.exterior) return scene;
      const { exterior: _exterior, ...lighting } = scene.lighting;
      return { ...scene, lighting };
    }),
  setFixture: (itemId) =>
    get().commit((s) => ({
      ...s,
      lighting: { ...s.lighting, fixtureItemId: itemId },
    })),
  setFixtureLight: (itemId, patch, options) => {
    const isFixture = () => {
      const state = get();
      const item = state.scene?.items.find((candidate) => candidate.id === itemId);
      return Boolean(item && state.products[item.productId]?.fixtureType !== 'NONE');
    };
    if (!isFixture()) return;
    const mutate = (scene: SceneDocument): SceneDocument => {
      const fixtures = scene.lighting.fixtures ?? [];
      const current = fixtures.find((fixture) => fixture.itemId === itemId);
      const next: FixtureLight = { itemId, on: true, intensity: 1, ...current };
      if (patch.on !== undefined) next.on = patch.on;
      if (patch.intensity !== undefined && Number.isFinite(patch.intensity))
        next.intensity = Math.max(0, Math.min(3, patch.intensity));
      if (patch.colorTemp === null) delete next.colorTemp;
      else if (patch.colorTemp !== undefined && Number.isFinite(patch.colorTemp))
        next.colorTemp = Math.round(Math.max(2000, Math.min(6500, patch.colorTemp)));
      if (patch.angle === null) delete next.angle;
      else if (patch.angle !== undefined && Number.isFinite(patch.angle))
        next.angle = Math.max(10, Math.min(90, patch.angle));
      // A slider that is released, then blurred, reports the same value twice: the second is no edit.
      const unchanged = current
        ? current.on === next.on &&
          current.intensity === next.intensity &&
          current.colorTemp === next.colorTemp &&
          current.angle === next.angle
        : next.on &&
          next.intensity === 1 &&
          next.colorTemp === undefined &&
          next.angle === undefined;
      if (unchanged) return scene;
      return {
        ...scene,
        lighting: {
          ...scene.lighting,
          fixtures: [...fixtures.filter((fixture) => fixture.itemId !== itemId), next],
        },
      };
    };
    const transient = options?.transient ?? false;
    if (transient) {
      if (!get().dragging) get().setDragging(true);
      const current = get().scene;
      if (!current) return;
      const next = mutate(current);
      set({ scene: next, dirty: true, lastChangeAt: Date.now() });
      return;
    }
    if (get().dragging) {
      const current = get().scene;
      if (current) {
        const next = mutate(current);
        if (next !== current) set({ scene: next, dirty: true, lastChangeAt: Date.now() });
      }
      get().setDragging(false);
      return;
    }
    get().commit(mutate);
  },
  undo: () => {
    const { past, scene, room, products } = get();
    const prev = past[past.length - 1];
    if (!prev || !scene || !room) return;
    set({
      scene: prev,
      surfacePick: null,
      past: past.slice(0, -1),
      future: [scene, ...get().future].slice(0, UNDO_DEPTH),
      dirty: true,
      validation: validateEditorScene(room, prev, products, get().validationBaseline, get().surfaceValidationBaseline),
    });
  },
  redo: () => {
    const { future, scene, room, products } = get();
    const next = future[0];
    if (!next || !scene || !room) return;
    set({
      scene: next,
      surfacePick: null,
      future: future.slice(1),
      past: [...get().past, scene].slice(-UNDO_DEPTH),
      dirty: true,
      validation: validateEditorScene(room, next, products, get().validationBaseline, get().surfaceValidationBaseline),
    });
  },
  markSaved: (version, savedScene) =>
    set((s) => {
      // The server compares the next save with what it stored now, so the editor does too.
      const validationBaseline = previousAnchorsOf(savedScene ?? s.scene ?? { items: [] });
      const surfaceValidationBaseline = savedScene ? previousSurfaceBindingsOf(savedScene) : s.surfaceValidationBaseline;
      return {
        version,
        dirty: false,
        lastSavedAt: Date.now(),
        validationBaseline,
        surfaceValidationBaseline,
        validation:
          s.room && s.scene
            ? validateEditorScene(s.room, s.scene, s.products, validationBaseline, surfaceValidationBaseline)
            : s.validation,
      };
    }),
  setName: (name) => set({ name, dirty: true }),
  setRoom: (room) =>
    set((s) => {
      // Floor items follow the floor; spots and curtains follow the ceiling (task 43).
      const relevel = (original: SceneDocument): SceneDocument => {
        const pinned = pinFixedItems(room, original, s.products);
        const next = {
          ...pinned,
          items: pinned.items.map((item) =>
            item.anchor === 'FLOOR'
              ? {
                  ...item,
                  position: {
                    ...item.position,
                    y: floorElevationAt(room, item.position.x, item.position.z),
                  },
                }
              : item,
          ),
        };
        return carryGuests(original, next, room);
      };
      const scene = s.scene ? relevel(s.scene) : null;
      return {
        room,
        scene,
        // Shrinking the polygon can remove the wall the elevation view was aimed at.
        elevationWall: Math.min(s.elevationWall, Math.max(0, room.floorPolygon.length - 1)),
        past: s.past.map(relevel),
        future: s.future.map(relevel),
        dirty: true,
        lastChangeAt: Date.now(),
        validation: scene
          ? validateEditorScene(room, scene, s.products, s.validationBaseline, s.surfaceValidationBaseline)
          : s.validation,
      };
    }),
  addOpeningDraft: (wallIndex, type) => {
    const room = get().room;
    if (!room) return null;
    const wall = wallsOf(room.floorPolygon)[wallIndex];
    if (!wall || wall.length < 0.3) return null;
    const size = type === 'DOOR' ? DEFAULT_DOOR_SIZE : DEFAULT_WINDOW_SIZE;
    const width = Math.min(size.width, Math.max(0.3, wall.length - 0.1));
    const onSameWall = room.openings.filter((o) => o.wallIndex === wallIndex);
    const offset = findFreeOffsetOnWall(onSameWall, wall.length, width);
    if (offset === null) return null;
    const opening: RoomOpening = {
      id: newId(),
      wallIndex,
      type,
      width,
      height: size.height,
      sillHeight: size.sillHeight,
      offset,
      swing: 'NONE',
    };
    set({ room: { ...room, openings: [...room.openings, opening] }, draftOpeningId: opening.id });
    return opening.id;
  },
  moveOpeningDraft: (offset) => {
    const room = get().room;
    const draftId = get().draftOpeningId;
    if (!room || !draftId) return;
    set({
      room: {
        ...room,
        openings: room.openings.map((o) => (o.id === draftId ? { ...o, offset } : o)),
      },
    });
  },
  resizeOpeningDraft: (size) => {
    const room = get().room;
    const draftId = get().draftOpeningId;
    if (!room || !draftId) return;
    set({
      room: {
        ...room,
        openings: room.openings.map((o) => (o.id === draftId ? { ...o, ...size } : o)),
      },
    });
  },
  cancelOpeningDraft: () => {
    const room = get().room;
    const draftId = get().draftOpeningId;
    if (!room || !draftId) {
      set({ draftOpeningId: null });
      return;
    }
    set((s) => {
      const scene = s.scene ? moveOpeningFinishId(s.scene, draftId, null) : null;
      const withoutDraft = { ...room, openings: room.openings.filter((o) => o.id !== draftId) };
      return {
        room: withoutDraft,
        draftOpeningId: null,
        scene,
        past: s.past.map((entry) => moveOpeningFinishId(entry, draftId, null)),
        future: s.future.map((entry) => moveOpeningFinishId(entry, draftId, null)),
        ...(scene !== s.scene ? { dirty: true, lastChangeAt: Date.now() } : {}),
        validation: scene
          ? validateEditorScene(withoutDraft, scene, s.products, s.validationBaseline, s.surfaceValidationBaseline)
          : s.validation,
      };
    });
  },
  confirmOpeningDraft: (confirmedRoom) => {
    const { room, draftOpeningId } = get();
    if (!room || !draftOpeningId) return;
    const draft = room.openings.find((o) => o.id === draftOpeningId);
    if (!draft) return;
    const existingIds = new Set(room.openings.filter((o) => o.id !== draftOpeningId).map((o) => o.id));
    const newOpenings = confirmedRoom.openings.filter((o) => !existingIds.has(o.id));
    const confirmed = newOpenings.find((o) =>
      o.wallIndex === draft.wallIndex && o.type === draft.type &&
      Math.abs(o.offset - draft.offset) < 1e-6 && Math.abs(o.width - draft.width) < 1e-6,
    ) ?? (newOpenings.length === 1 ? newOpenings[0] : null);
    if (!confirmed) return;
    get().setRoom(confirmedRoom);
    set((s) => {
      const scene = s.scene ? moveOpeningFinishId(s.scene, draftOpeningId, confirmed.id) : null;
      return {
        scene,
        past: s.past.map((entry) => moveOpeningFinishId(entry, draftOpeningId, confirmed.id)),
        future: s.future.map((entry) => moveOpeningFinishId(entry, draftOpeningId, confirmed.id)),
        draftOpeningId: null,
        validation: scene
          ? validateEditorScene(confirmedRoom, scene, s.products, s.validationBaseline, s.surfaceValidationBaseline)
          : s.validation,
      };
    });
  },
  clearDraftOpening: () => set({ draftOpeningId: null }),
  setStructureDrafts: (structureDrafts) => set({ structureDrafts }),
  setActiveStructure: (activeStructureId) => set({ activeStructureId }),
}));

function normalizeAngle(a: number): number {
  const twoPi = Math.PI * 2;
  return ((a % twoPi) + twoPi) % twoPi;
}

export const selectSelectedItem = (s: EditorState) =>
  s.scene?.items.find((i) => i.id === s.selectedId) ?? null;

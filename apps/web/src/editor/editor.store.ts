import { create } from 'zustand';
import {
  type MaterialRef,
  type ExteriorLight,
  type FixtureLight,
  type OpeningFinish,
  type OpeningType,
  type PlacedItem,
  type RoomDocument,
  type RoomOpening,
  type RoomStructure,
  type SceneDocument,
  type StructureOpening,
} from '@keyif/scene-schema';
import {
  BASEBOARD_THICKNESS_MAX,
  BASEBOARD_THICKNESS_MIN,
  ceilingElevationAt,
  clampFootprintToPolygon,
  findFreeOffsetOnWall,
  floorElevationAt,
  geometricSize,
  DEFAULT_BASEBOARD_THICKNESS,
  interiorWallJunctions,
  offsetAtPoint,
  curtainOnRail,
  nearestRail,
  railForWindow,
  structureOpeningsOf,
  placedItemRotationY,
  resolveExterior,
  snapFootprintToWalls,
  structureFaces,
  wallsOf,
  type CostSummary,
  type ProductDims,
  type ValidationResult,
  validateScene,
} from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { isCurtain, isHeightAdjustable, maxRecess, pinFixedItems, pinnedHeight, recessOf } from './heightRules';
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
export type WallTarget = number | 'all' | `structure:${string}`;
/** The structure id a wall-sheet target names, or null for a room wall / all walls. */
export const structureTargetId = (target: WallTarget): string | null =>
  typeof target === 'string' && target.startsWith('structure:') ? target.slice('structure:'.length) : null;

/** See `EditorState.wallPickPurpose`. */
export type WallPickPurpose =
  | { kind: 'material' }
  | { kind: 'opening'; type: Extract<OpeningType, 'DOOR' | 'WINDOW'> };

export type Sheet =
  | null
  | 'catalog'
  | 'decor'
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

interface EditorState {
  readOnly: boolean;
  publicCost: CostSummary | null;
  designId: string | null;
  roomId: string | null;
  name: string;
  version: number;
  room: RoomDocument | null;
  scene: SceneDocument | null;
  products: Record<string, EditorProduct>;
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
  /** Wall picker target; shared with the 3D wall click handler. */
  /** A room wall's index, every wall, or (53-C) a column/interior wall as `structure:<id>`. */
  wallTarget: WallTarget;
  wallPick: boolean;
  /**
   * What a click on a wall does while `wallPick` is on: pick the wall-material target (the wall
   * sheet's "Duvar seç"), or start a new door/window draft at the clicked point (task 50-B).
   */
  wallPickPurpose: WallPickPurpose;
  /**
   * Why the last door/window pick did not add one: no room on that wall (shown in the openings
   * tab), or a column was clicked (shown in the pick prompt, which stays open).
   */
  openingPickFailed: false | 'noRoom' | 'column';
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
  /**
   * 53-A: a column/interior wall dropped after a drag in the 3D view, waiting to be PATCHed (by
   * `useStructureMovePersister`, outside the canvas). Its new layout is drawn through
   * `structureDrafts` meanwhile.
   */
  structureMove: { id: string; structures: RoomStructure[] } | null;
  /** Why the last dragged structure could not be saved; shown briefly over the editor. */
  structureMoveError: string | null;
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
    readOnly?: boolean;
    publicCost?: CostSummary;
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
  setWallTarget: (target: WallTarget) => void;
  startWallPick: (purpose?: WallPickPurpose) => void;
  cancelWallPick: () => void;
  /** `along`: metres from the wall's start to the clicked point, used to place a new opening. */
  finishWallPick: (index: number, along?: number) => void;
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
  addItem: (product: EditorProduct, position?: { x: number; z: number }) => string;
  /** Adds every member of a bundle product (task 19) at once, each at `basePosition + its own
   *  fixed offset`, as ordinary independent `PlacedItem`s in a single undo step. Returns the new
   *  items' ids in the bundle's own member order. */
  addBundle: (bundleProduct: EditorProduct, position?: { x: number; z: number }) => string[];
  /** Swaps a placed item's product in place: same id (light/parent links intact), position
   * re-levelled for the new dimensions. Only same-anchorType products are meant to be passed in. */
  replaceItem: (itemId: string, product: EditorProduct) => void;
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
  setFloor: (material: string | MaterialRef) => void;
  setWall: (material: string | MaterialRef, wallIndex?: number) => void;
  /**
   * 51-B: paints a column or interior wall (a library key or a surface product), or with null
   * returns it to the room's default wall material. One undo step.
   */
  setStructureMaterial: (structureId: string, material: string | MaterialRef | null) => void;
  /**
   * 54-C: curtain rails. Adding one over a window (by its opening id), changing its length or
   * removing it is one undo step; curtains under a new or longer rail are hung on it.
   */
  addCurtainRail: (openingId: string) => void;
  setCurtainRailLength: (railId: string, length: number) => void;
  removeCurtainRail: (railId: string) => void;
  setCeiling: (material: string | MaterialRef) => void;
  /** `null` turns the baseboard off; a key turns it on (or changes its colour), keeping its
   * existing dimensions if it was already on, else using the defaults. */
  setBaseboardMaterial: (key: string | null) => void;
  setBaseboardHeight: (height: number, options?: { transient?: boolean }) => void;
  setBaseboardThickness: (thickness: number, options?: { transient?: boolean }) => void;
  /** Door / window shape or colour for one opening (merged into the scene's `openings`). */
  setOpeningFinish: (openingId: string, patch: Omit<OpeningFinish, 'openingId'>) => void;
  /**
   * Task 50-A: fits a door/window product into an opening ("Ürünle değiştir"), or with null takes
   * it out again so the procedural style and colour show. One undo step either way.
   */
  setOpeningProduct: (openingId: string, product: { productId: string; variantId?: string } | null) => void;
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
      Partial<Pick<FixtureLight, 'on' | 'intensity' | 'colorTemp' | 'angle' | 'recess'>>,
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
  markSaved: (version: number) => void;
  setName: (name: string) => void;
  /** Room geometry changed outside the scene (dimensions panel): re-validate, no undo entry. */
  setRoom: (room: RoomDocument) => void;
  /** Adds a not-yet-saved door/window to `room.openings` at a free spot on that wall, and marks it
   * the draft so it renders as draggable. Returns its id, or null if nothing fits on that wall. */
  addOpeningDraft: (
    wallIndex: number,
    type: Extract<OpeningType, 'DOOR' | 'WINDOW'>,
    /** Centre the new opening here (metres along the wall) when it fits; else a free spot. */
    along?: number,
  ) => string | null;
  /**
   * Task 50-E: as `addOpeningDraft`, in an interior wall: the draft goes into
   * `room.structureOpenings`, clear of its other openings and of any junction with another wall
   * or a column. Returns its id, or null when nothing fits.
   */
  addStructureOpeningDraft: (
    structureId: string,
    type: Extract<OpeningType, 'DOOR' | 'WINDOW'>,
    along?: number,
  ) => string | null;
  /** A click on a column or interior wall while picking a wall for a new door/window. */
  finishStructurePick: (structureId: string, along?: number) => void;
  /** Repositions the current draft opening along its wall (clamped to the wall's own length; the
   * caller — the drag handler — is responsible for keeping it clear of other openings). */
  moveOpeningDraft: (offset: number) => void;
  /** Changes a draft's dimensions locally; the room PATCH happens only on confirmation. */
  resizeOpeningDraft: (size: Pick<RoomOpening, 'width' | 'height' | 'sillHeight'>) => void;
  /** 55-A: sets the draft door's swing locally (saved with the draft on confirmation). */
  setOpeningDraftSwing: (swing: RoomOpening['swing']) => void;
  /** 55-B: which doors are shown open in 3D — view state only, never saved or undone. */
  openDoors: Record<string, true>;
  toggleDoorOpen: (openingId: string) => void;
  /** Discards the draft opening (removes it from `room.openings` again). */
  cancelOpeningDraft: () => void;
  /** Replaces the draft with the server room and re-keys its scene finish to the server id. */
  confirmOpeningDraft: (room: RoomDocument) => void;
  /** Drops the draft flag without changing the room (used by older local flows). */
  clearDraftOpening: () => void;
  setStructureDrafts: (structures: RoomStructure[] | null) => void;
  requestStructureMove: (id: string, structures: RoomStructure[]) => void;
  finishStructureMove: (error?: string | null) => void;
  setActiveStructure: (id: string | null) => void;
}

/** Move (or discard) a draft finish in both the current scene and its undo history. */
/**
 * 54-C: hangs every curtain that sits along a rail's span on that rail: in front of the window,
 * its top at the rod. A curtain off every rail is left where it is (validation blocks it).
 */
function hangCurtains(
  scene: SceneDocument,
  room: RoomDocument,
  products: Record<string, EditorProduct>,
): SceneDocument {
  const walls = wallsOf(room.floorPolygon);
  let changed = false;
  const items = scene.items.map((item) => {
    const product = products[item.productId];
    const wall = item.wallIndex === undefined ? undefined : walls[item.wallIndex];
    if (!product || !wall || !isCurtain(product)) return item;
    const along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
    const rail = (scene.curtainRails ?? []).find(
      (r) => r.wallIndex === item.wallIndex && along >= r.offset - 0.3 && along <= r.offset + r.length + 0.3,
    );
    if (!rail) return item;
    const hung = curtainOnRail(rail, wall, along, geometricSize(product).height);
    if (
      Math.abs(hung.x - item.position.x) < 1e-6 &&
      Math.abs(hung.y - item.position.y) < 1e-6 &&
      Math.abs(hung.z - item.position.z) < 1e-6
    )
      return item;
    changed = true;
    return { ...item, position: { x: hung.x, y: hung.y, z: hung.z } };
  });
  return changed ? { ...scene, items } : scene;
}

/** The room with one opening, outer wall or interior wall (50-E), changed. */
function patchOpening(
  room: RoomDocument,
  id: string,
  patch: Partial<Pick<RoomOpening, 'offset' | 'width' | 'height' | 'sillHeight' | 'swing'>>,
): RoomDocument {
  return {
    ...room,
    openings: room.openings.map((o) => (o.id === id ? { ...o, ...patch } : o)),
    ...(room.structureOpenings
      ? { structureOpenings: room.structureOpenings.map((o) => (o.id === id ? { ...o, ...patch } : o)) }
      : {}),
  };
}

function withoutOpening(room: RoomDocument, id: string): RoomDocument {
  return {
    ...room,
    openings: room.openings.filter((o) => o.id !== id),
    ...(room.structureOpenings
      ? { structureOpenings: room.structureOpenings.filter((o) => o.id !== id) }
      : {}),
  };
}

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

function dimsOf(products: Record<string, EditorProduct>): Map<string, ProductDims> {
  const m = new Map<string, ProductDims>();
  for (const p of Object.values(products))
    m.set(p.id, {
      productId: p.id,
      ...geometricSize(p),
      anchorType: p.anchorType,
      categorySlug: p.categorySlug,
      heightMap: p.asset?.heightMap,
    });
  return m;
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** All new actions default to editing-only; only this explicit viewer allowlist bypasses the guard. */
export const VIEWER_ACTIONS = new Set(['load', 'openSheet', 'setCameraMode', 'setElevationWall', 'enterWalkthrough', 'exitWalkthrough', 'requestCamera', 'setZoomAtLimit', 'toggleMeasurement', 'setOrbiting']);

function guardEditing(action: (...args: never[]) => unknown, readOnly: () => boolean, fallback: unknown) {
  return (...args: never[]) => readOnly() ? fallback : action(...args);
}

export const useEditorStore = create<EditorState>()((set, get) => {
const state: EditorState = {
  readOnly: false,
  publicCost: null,
  designId: null,
  roomId: null,
  name: '',
  version: 0,
  room: null,
  scene: null,
  products: {},
  selectedId: null,
  hoveredItemId: null,
  hoveredHandle: null,
  orbiting: false,
  cameraMode: 'ORBIT',
  elevationWall: 0,
  walkthroughReturn: 'ORBIT',
  sheet: null,
  wallTarget: 'all',
  wallPick: false,
  wallPickPurpose: { kind: 'material' },
  openingPickFailed: false,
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
  structureMove: null,
  structureMoveError: null,
  activeStructureId: null,

  load: ({ designId, roomId, name, version, room, scene: saved, products, readOnly = false, publicCost }) => {
    const map = Object.fromEntries(products.map((p) => [p.id, p]));
    // Designs saved before task 43 may hold a spot or curtain pulled down from the ceiling.
    const scene = pinFixedItems(room, saved, map);
    set({
      readOnly,
      publicCost: readOnly ? publicCost ?? null : null,
      ...(readOnly ? { sheet: null, cameraMode: 'ORBIT' as const, ...planZoomState(1) } : {}),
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
      wallPickPurpose: { kind: 'material' },
      openingPickFailed: false,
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
      validation: validateScene(room, scene, dimsOf(map)),
      lastSavedAt: Date.now(),
      lastChangeAt: null,
      draftOpeningId: null,
      replaceItemId: null,
    });
  },
  addProducts: (products) =>
    set((s) => ({
      products: {
        ...s.products,
        ...Object.fromEntries(products.map((p) => [p.id, p])),
      },
    })),
  select: (id) => set({ selectedId: id }),
  setHoveredItem: (id) => set({ hoveredItemId: id }),
  setHoveredHandle: (handle) => set({ hoveredHandle: handle }),
  setOrbiting: (orbiting) => set({ orbiting }),
  // FR-DSN-17: selection and scene untouched. Entering the plan starts at its default zoom.
  setCameraMode: (mode) =>
    set(mode === 'FLOOR_PLAN' ? { cameraMode: mode, ...planZoomState(1) } : { cameraMode: mode }),
  setElevationWall: (wall) => set({ elevationWall: wall }),
  // FR-DSN-17: entering / leaving the tour never touches the scene or the selection.
  enterWalkthrough: () =>
    set((s) =>
      s.cameraMode === 'WALKTHROUGH'
        ? s
        : { walkthroughReturn: s.cameraMode, cameraMode: 'WALKTHROUGH' },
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
    set({ sheet: get().readOnly && sheet !== 'cost' ? null : sheet, wallPick: false, hoveredWall: null, replaceItemId: null, ...(sheet === 'wall' ? { wallTarget: 'all' } : {}) }),
  setWallTarget: (wallTarget) => set({ wallTarget }),
  startWallPick: (purpose = { kind: 'material' }) => set((s) => ({
    sheet: null,
    wallPick: true,
    wallPickPurpose: purpose,
    openingPickFailed: false,
    hoveredWall: null,
    hoveredItemId: null,
    hoveredHandle: null,
    selectedId: null,
    cameraMode: s.cameraMode === 'FLOOR_PLAN' ? 'ORBIT' : s.cameraMode,
  })),
  cancelWallPick: () =>
    set((s) => ({
      sheet: s.wallPickPurpose.kind === 'opening' ? 'openings' : 'wall',
      wallPick: false,
      hoveredWall: null,
    })),
  finishStructurePick: (structureId, along) => {
    const { wallPickPurpose: purpose, room } = get();
    // 53-C: picking the wall to paint also takes a column or interior wall.
    if (purpose.kind === 'material') {
      set({ sheet: 'wall', wallPick: false, hoveredWall: null, wallTarget: `structure:${structureId}` });
      return;
    }
    // A column has no far side to open into: say so and stay in pick mode for another click.
    if (room?.structures?.find((s) => s.id === structureId)?.kind !== 'WALL') {
      set({ openingPickFailed: 'column' });
      return;
    }
    set({ wallPick: false, hoveredWall: null });
    const id = get().addStructureOpeningDraft(structureId, purpose.type, along);
    set({ sheet: 'openings', openingPickFailed: id === null ? 'noRoom' : false });
  },
  finishWallPick: (index, along) => {
    const purpose = get().wallPickPurpose;
    if (purpose.kind === 'material') {
      set({ sheet: 'wall', wallPick: false, hoveredWall: null, wallTarget: index });
      return;
    }
    set({ wallPick: false, hoveredWall: null });
    const id = get().addOpeningDraft(index, purpose.type, along);
    set({ sheet: 'openings', openingPickFailed: id === null ? 'noRoom' : false });
  },
  setHoveredWall: (hoveredWall) => set({ hoveredWall }),
  startReplace: (itemId) => set({ sheet: 'catalog', replaceItemId: itemId }),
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
      if (!get().dragging) set({ dragging: true, dragStartScene: scene });
      return;
    }
    const changed = Boolean(dragStartScene && scene && dragStartScene !== scene);
    set({
      dragging: false,
      dragStartScene: null,
      ...(changed ? { past: [...past.slice(-(UNDO_DEPTH - 1)), dragStartScene!], future: [] } : {}),
      // Full validation (including walkway) runs on the settled scene.
      validation: room && scene ? validateScene(room, scene, dimsOf(products)) : get().validation,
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
      dirty: true,
      lastChangeAt: Date.now(),
      // Transient updates (mid-drag) do not create undo entries; the drop does.
      past: transient ? past : [...past.slice(-(UNDO_DEPTH - 1)), scene],
      future: transient ? get().future : [],
      // Touch drag updates only need the new position. Validate once on release in setDragging(false).
      validation: deferTouchValidation
        ? get().validation
        : validateScene(room, next, dimsOf(products), { skipWalkway: dragging || transient }),
    });
  },

  addItem: (product, position) => {
    const { room, scene, products } = get();
    const id = newId();
    if (!room || !scene) return id;
    // Only products with a 3D model may be placed; the catalog panel already filters, this is the backstop.
    if (!product.asset?.glbUrl) return id;
    if (!products[product.id]) get().addProducts([product]);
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
    const maxY = Math.max(0, ceilingElevationAt(room, cx, cz) - size.height);
    const y =
      anchor === 'CEILING'
        ? maxY
        : anchor === 'WALL'
          ? (isHeightAdjustable(product) ? Math.min(1.4, maxY) : maxY)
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
    return id;
  },

  addBundle: (bundleProduct, position) => {
    const { room, scene, products } = get();
    if (!room || !scene || !bundleProduct.bundleMembers?.length) return [];
    // All-or-nothing, the same backstop `addItem` applies to a lone product: the catalog panel
    // already filters this, but a bundle can't be placed with one of its pieces missing a model.
    if (bundleProduct.bundleMembers.some((m) => !m.product.asset?.glbUrl)) return [];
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
      const naturalY =
        anchor === 'CEILING'
          ? maxY
          : anchor === 'WALL'
            ? (isHeightAdjustable(product) ? Math.min(1.4, maxY) : maxY)
            : floorElevationAt(room, mx, mz);
      return {
        id: newId(),
        productId: product.id,
        variantId: null,
        assetVersion: product.asset?.version ?? 1,
        position: { x: mx, y: naturalY + member.offsetY, z: mz },
        rotationY: member.rotationDelta,
        anchor,
        origin: 'MANUAL',
        ...(wallIndex !== undefined ? { wallIndex } : {}),
      };
    });
    // One commit for every member: a single undo step removes (or redoing restores) the whole
    // group at once, even though each item is independently movable/replaceable from then on.
    get().commit((s) => ({ ...s, items: [...s.items, ...items] }));
    set({ selectedId: items[0]?.id ?? null });
    return items.map((i) => i.id);
  },
  replaceItem: (itemId, product) => {
    const { room, scene, products } = get();
    if (!room || !scene) return;
    const item = scene.items.find((i) => i.id === itemId);
    if (!item) return;
    if (!products[product.id]) get().addProducts([product]);
    const size = geometricSize(product);
    const maxY = Math.max(
      0,
      ceilingElevationAt(room, item.position.x, item.position.z) - size.height,
    );
    const y =
      item.anchor === 'CEILING'
        ? maxY
        : item.anchor === 'WALL'
          ? (isHeightAdjustable(product) ? Math.min(item.position.y, maxY) : maxY)
          : floorElevationAt(room, item.position.x, item.position.z);
    const isFixture = product.fixtureType !== 'NONE';
    get().commit((s) => ({
      ...s,
      items: s.items.map((i) =>
        i.id === itemId
          ? {
              ...i,
              productId: product.id,
              assetVersion: product.asset?.version ?? 1,
              variantId: null,
              position: { ...i.position, y },
            }
          : i,
      ),
      lighting: {
        ...s.lighting,
        ...(!isFixture && s.lighting.fixtureItemId === itemId ? { fixtureItemId: null } : {}),
        ...(!isFixture && s.lighting.fixtures
          ? { fixtures: s.lighting.fixtures.filter((fixture) => fixture.itemId !== itemId) }
          : {}),
      },
    }));
  },
  moveItem: (id, position, wallIndex, options) =>
    get().commit(
      (s) => {
        const item = s.items.find((i) => i.id === id);
        const room = get().room;
        const product = item && get().products[item.productId];
        if (item && room && product && item.anchor === 'FLOOR' && options?.snap) {
          const size = geometricSize(product);
          const snapped = snapFootprintToWalls(
            {
              cx: position.x,
              cz: position.z,
              width: size.width,
              depth: size.depth,
              rotationY: placedItemRotationY(item, room.floorPolygon),
            },
            room.floorPolygon,
            undefined,
            { openings: room.openings, y: position.y, height: size.height, heightMap: product.asset?.heightMap },
            // Columns and interior walls attract furniture like the room's own walls (task 40).
            structureFaces(room.structures ?? []),
          );
          position = { ...position, x: snapped.cx, z: snapped.cz };
        }
        // Never let a floor/surface/ceiling item leave the room — wall items are already
        // confined to their wall's own length in Draggable, and to a wall's plane by construction.
        if (item && room && product && item.anchor !== 'WALL') {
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
        if (item && room && (item.anchor === 'FLOOR' || item.anchor === 'SURFACE')) {
          position = { ...position, y: floorElevationAt(room, position.x, position.z) };
        }
        // A fixed-height item follows the local ceiling as it moves (e.g. under a dropped border).
        // 54-C: a curtain dragged along a wall snaps onto that wall's nearest curtain rail, in front
        // of the window frame and sill, its top at the rod (`curtainOnRail`).
        const onWall = wallIndex ?? item?.wallIndex;
        const curtainWall = room && onWall !== undefined ? wallsOf(room.floorPolygon)[onWall] : undefined;
        if (item && product && curtainWall && isCurtain(product)) {
          const along =
            (position.x - curtainWall.start[0]) * curtainWall.dir[0] +
            (position.z - curtainWall.start[1]) * curtainWall.dir[1];
          const rail = nearestRail(s.curtainRails, onWall, along);
          if (rail) {
            const hung = curtainOnRail(rail, curtainWall, along, geometricSize(product).height);
            position = { x: hung.x, y: hung.y, z: hung.z };
          }
        }
        const pinned =
          item && room && product
            ? pinnedHeight(
                room,
                { position, wallIndex: onWall },
                product,
                recessOf(s, item.id, product),
                s.curtainRails,
              )
            : null;
        if (pinned !== null) position = { ...position, y: pinned };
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
          items: s.items.map((i) =>
            i.id === id ? { ...i, position, ...(wallIndex !== undefined ? { wallIndex } : {}) } : i,
          ),
        };
      },
      { transient: get().dragging },
    ),
  setItemHeight: (id, y) => {
    const { room, products } = get();
    const item = get().scene?.items.find((i) => i.id === id);
    const product = item && products[item.productId];
    if (!room || !item || !product || (item.anchor !== 'WALL' && item.anchor !== 'CEILING')) return;
    // A spot or curtain has no height of its own; it stays at the ceiling (task 43).
    if (!isHeightAdjustable(product)) return;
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
    if (get().scene?.items.find((i) => i.id === id)?.anchor === 'WALL') return;
    get().commit((s) => ({
      ...s,
      items: s.items.map((i) =>
        i.id === id ? { ...i, rotationY: normalizeAngle(i.rotationY + delta) } : i,
      ),
    }));
  },
  setRotation: (id, radians) => {
    if (get().scene?.items.find((i) => i.id === id)?.anchor === 'WALL') return;
    get().commit((s) => ({
      ...s,
      items: s.items.map((i) => (i.id === id ? { ...i, rotationY: normalizeAngle(radians) } : i)),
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
  setFloor: (material) => get().commit((s) => ({ ...s, floor: typeof material === 'string' ? { key: material } : { ...material } })),
  setWall: (material, wallIndex) =>
    get().commit((s) =>
      wallIndex === undefined
        ? { ...s, defaultWall: typeof material === 'string' ? { key: material } : { ...material }, walls: [] }
        : {
            ...s,
            walls: [
              ...s.walls.filter((w) => w.wallIndex !== wallIndex),
              { wallIndex, material: typeof material === 'string' ? { key: material } : { ...material } },
            ],
          },
    ),
  setStructureMaterial: (structureId, material) =>
    get().commit((s) => {
      const others = (s.structureFinishes ?? []).filter((f) => f.structureId !== structureId);
      const next = material === null
        ? others
        : [...others, { structureId, material: typeof material === 'string' ? { key: material } : { ...material } }];
      // Dropped when empty, so a scene that never painted a structure stays byte for byte the same.
      if (next.length > 0) return { ...s, structureFinishes: next };
      const { structureFinishes: _removed, ...rest } = s;
      return rest;
    }),
  addCurtainRail: (openingId) => {
    const { room, products } = get();
    const opening = room?.openings.find((o) => o.id === openingId && o.type === 'WINDOW');
    const wall = room && opening ? wallsOf(room.floorPolygon)[opening.wallIndex] : undefined;
    if (!room || !opening || !wall) return;
    const rail = railForWindow(opening, wall, room.ceilingHeight, newId());
    get().commit((s) => hangCurtains({ ...s, curtainRails: [...(s.curtainRails ?? []), rail] }, room, products));
  },
  setCurtainRailLength: (railId, length) => {
    const { room, products } = get();
    if (!room || !Number.isFinite(length)) return;
    get().commit((s) => {
      const rails = s.curtainRails ?? [];
      const rail = rails.find((r) => r.id === railId);
      const wall = rail ? wallsOf(room.floorPolygon)[rail.wallIndex] : undefined;
      if (!rail || !wall) return s;
      // Kept on its wall: it grows or shrinks about its centre, within the wall's ends.
      const centre = rail.offset + rail.length / 2;
      const mm = (m: number) => Math.round(m * 1000) / 1000;
      const next = mm(Math.max(0.3, Math.min(wall.length, length)));
      const offset = mm(Math.max(0, Math.min(wall.length - next, centre - next / 2)));
      if (Math.abs(next - rail.length) < 1e-6 && Math.abs(offset - rail.offset) < 1e-6) return s;
      return hangCurtains(
        { ...s, curtainRails: rails.map((r) => (r.id === railId ? { ...r, offset, length: next } : r)) },
        room,
        products,
      );
    });
  },
  removeCurtainRail: (railId) =>
    get().commit((s) => {
      const rails = (s.curtainRails ?? []).filter((r) => r.id !== railId);
      if (rails.length > 0) return { ...s, curtainRails: rails };
      const { curtainRails: _removed, ...rest } = s;
      return rest;
    }),
  setCeiling: (material) => get().commit((s) => ({ ...s, ceiling: typeof material === 'string' ? { key: material } : { ...material } })),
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
  setOpeningProduct: (openingId, product) =>
    get().commit((s) => {
      const existing = s.openings ?? [];
      const { productId: _p, variantId: _v, ...rest } =
        existing.find((o) => o.openingId === openingId) ?? { openingId };
      const next: OpeningFinish = {
        ...rest,
        openingId,
        ...(product
          ? { productId: product.productId, ...(product.variantId ? { variantId: product.variantId } : {}) }
          : {}),
      };
      const others = existing.filter((o) => o.openingId !== openingId);
      // A finish left with nothing but its id is dropped, so taking a product out restores the
      // scene byte for byte when no style or colour was ever set.
      return { ...s, openings: Object.keys(next).length > 1 ? [...others, next] : others };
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
      // 54-B: a spot's depth into the ceiling slab; 0 clears it (flush, as before).
      const state = get();
      const item = scene.items.find((candidate) => candidate.id === itemId);
      const product = item ? state.products[item.productId] : undefined;
      if (patch.recess !== undefined && product && Number.isFinite(patch.recess)) {
        const recess = Math.round(Math.max(0, Math.min(maxRecess(product), patch.recess)) * 1000) / 1000;
        if (recess > 0) next.recess = recess;
        else delete next.recess;
      }
      // A slider that is released, then blurred, reports the same value twice: the second is no edit.
      const unchanged = current
        ? current.on === next.on &&
          current.intensity === next.intensity &&
          current.colorTemp === next.colorTemp &&
          current.angle === next.angle &&
          current.recess === next.recess
        : next.on &&
          next.intensity === 1 &&
          next.colorTemp === undefined &&
          next.angle === undefined &&
          next.recess === undefined;
      if (unchanged) return scene;
      const lighting = {
        ...scene.lighting,
        fixtures: [...fixtures.filter((fixture) => fixture.itemId !== itemId), next],
      };
      // The spot's own height follows its recess in the same step (one undo entry).
      const y =
        item && product && state.room && (current?.recess ?? 0) !== (next.recess ?? 0)
          ? pinnedHeight(state.room, item, product, next.recess ?? 0)
          : null;
      return {
        ...scene,
        lighting,
        ...(y === null
          ? {}
          : { items: scene.items.map((i) => (i.id === itemId ? { ...i, position: { ...i.position, y } } : i)) }),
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
      past: past.slice(0, -1),
      future: [scene, ...get().future].slice(0, UNDO_DEPTH),
      dirty: true,
      validation: validateScene(room, prev, dimsOf(products)),
    });
  },
  redo: () => {
    const { future, scene, room, products } = get();
    const next = future[0];
    if (!next || !scene || !room) return;
    set({
      scene: next,
      future: future.slice(1),
      past: [...get().past, scene].slice(-UNDO_DEPTH),
      dirty: true,
      validation: validateScene(room, next, dimsOf(products)),
    });
  },
  markSaved: (version) => set({ version, dirty: false, lastSavedAt: Date.now() }),
  setName: (name) => set({ name, dirty: true }),
  setRoom: (room) =>
    set((s) => {
      // Floor items follow the floor; spots and curtains follow the ceiling (task 43).
      const relevel = (original: SceneDocument): SceneDocument => {
        const scene = pinFixedItems(room, original, s.products);
        return {
          ...scene,
          items: scene.items.map((item) =>
            item.anchor === 'FLOOR' || item.anchor === 'SURFACE'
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
        validation: scene ? validateScene(room, scene, dimsOf(s.products)) : s.validation,
      };
    }),
  addOpeningDraft: (wallIndex, type, along) => {
    const room = get().room;
    if (!room) return null;
    const wall = wallsOf(room.floorPolygon)[wallIndex];
    if (!wall || wall.length < 0.3) return null;
    const size = type === 'DOOR' ? DEFAULT_DOOR_SIZE : DEFAULT_WINDOW_SIZE;
    const width = Math.min(size.width, Math.max(0.3, wall.length - 0.1));
    const onSameWall = room.openings.filter((o) => o.wallIndex === wallIndex);
    const offset =
      (along === undefined ? null : offsetAtPoint(onSameWall, wall.length, width, along)) ??
      findFreeOffsetOnWall(onSameWall, wall.length, width);
    if (offset === null) return null;
    const opening: RoomOpening = {
      id: newId(),
      wallIndex,
      type,
      width,
      height: size.height,
      sillHeight: size.sillHeight,
      offset,
      // 55-A: a new door opens inward from its left jamb, like the room configurator's, so its
      // swing is drawn and checked from the start.
      swing: type === 'DOOR' ? 'INWARD_LEFT' : 'NONE',
    };
    set({ room: { ...room, openings: [...room.openings, opening] }, draftOpeningId: opening.id });
    return opening.id;
  },
  addStructureOpeningDraft: (structureId, type, along) => {
    const room = get().room;
    const wall = room?.structures?.find((s) => s.id === structureId && s.kind === 'WALL');
    if (!room || !wall || wall.width < 0.3) return null;
    const size = type === 'DOOR' ? DEFAULT_DOOR_SIZE : DEFAULT_WINDOW_SIZE;
    const width = Math.min(size.width, Math.max(0.3, wall.width - 0.1));
    // Junctions with other walls and columns are as off-limits as the wall's other openings.
    const taken = [
      ...structureOpeningsOf(room, structureId),
      ...interiorWallJunctions(wall, room.structures ?? []).map((j) => ({ offset: j.from, width: j.to - j.from })),
    ];
    const offset =
      (along === undefined ? null : offsetAtPoint(taken, wall.width, width, along)) ??
      findFreeOffsetOnWall(taken, wall.width, width);
    if (offset === null) return null;
    const opening: StructureOpening = {
      id: newId(),
      structureId,
      type,
      width,
      height: size.height,
      sillHeight: size.sillHeight,
      offset,
      // 55-A: a new door opens inward from its left jamb, like the room configurator's, so its
      // swing is drawn and checked from the start.
      swing: type === 'DOOR' ? 'INWARD_LEFT' : 'NONE',
    };
    set({
      room: { ...room, structureOpenings: [...(room.structureOpenings ?? []), opening] },
      draftOpeningId: opening.id,
    });
    return opening.id;
  },
  moveOpeningDraft: (offset) => {
    const room = get().room;
    const draftId = get().draftOpeningId;
    if (!room || !draftId) return;
    set({ room: patchOpening(room, draftId, { offset }) });
  },
  setOpeningDraftSwing: (swing) => {
    const room = get().room;
    const draftId = get().draftOpeningId;
    if (!room || !draftId) return;
    set({ room: patchOpening(room, draftId, { swing }) });
  },
  openDoors: {},
  toggleDoorOpen: (openingId) =>
    set((s) => {
      const next = { ...s.openDoors };
      if (next[openingId]) delete next[openingId];
      else next[openingId] = true;
      return { openDoors: next };
    }),
  resizeOpeningDraft: (size) => {
    const room = get().room;
    const draftId = get().draftOpeningId;
    if (!room || !draftId) return;
    set({ room: patchOpening(room, draftId, size) });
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
      const withoutDraft = withoutOpening(room, draftId);
      return {
        room: withoutDraft,
        draftOpeningId: null,
        scene,
        past: s.past.map((entry) => moveOpeningFinishId(entry, draftId, null)),
        future: s.future.map((entry) => moveOpeningFinishId(entry, draftId, null)),
        ...(scene !== s.scene ? { dirty: true, lastChangeAt: Date.now() } : {}),
        validation: scene ? validateScene(withoutDraft, scene, dimsOf(s.products)) : s.validation,
      };
    });
  },
  confirmOpeningDraft: (confirmedRoom) => {
    const { room, draftOpeningId } = get();
    if (!room || !draftOpeningId) return;
    const all = (r: RoomDocument): (RoomOpening | StructureOpening)[] => [
      ...r.openings,
      ...(r.structureOpenings ?? []),
    ];
    const draft = all(room).find((o) => o.id === draftOpeningId);
    if (!draft) return;
    const existingIds = new Set(all(room).filter((o) => o.id !== draftOpeningId).map((o) => o.id));
    const newOpenings = all(confirmedRoom).filter((o) => !existingIds.has(o.id));
    const host = (o: RoomOpening | StructureOpening) => ('structureId' in o ? o.structureId : o.wallIndex);
    const confirmed = newOpenings.find((o) =>
      host(o) === host(draft) && o.type === draft.type &&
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
        validation: scene ? validateScene(confirmedRoom, scene, dimsOf(s.products)) : s.validation,
      };
    });
  },
  clearDraftOpening: () => set({ draftOpeningId: null }),
  setStructureDrafts: (structureDrafts) => set({ structureDrafts }),
  requestStructureMove: (id, structures) =>
    set({ structureMove: { id, structures }, structureDrafts: structures, structureMoveError: null }),
  finishStructureMove: (error = null) =>
    set({ structureMove: null, structureDrafts: null, structureMoveError: error }),
  setActiveStructure: (activeStructureId) => set({ activeStructureId }),
};
  for (const [name, action] of Object.entries(state)) {
    if (typeof action !== 'function' || VIEWER_ACTIONS.has(name)) continue;
    Object.assign(state, { [name]: guardEditing(action, () => get().readOnly, name === 'addBundle' ? [] : name === 'addItem' ? '' : name === 'addOpeningDraft' ? null : undefined) });
  }
  return state;
});

function normalizeAngle(a: number): number {
  const twoPi = Math.PI * 2;
  return ((a % twoPi) + twoPi) % twoPi;
}

export const selectSelectedItem = (s: EditorState) =>
  s.scene?.items.find((i) => i.id === s.selectedId) ?? null;

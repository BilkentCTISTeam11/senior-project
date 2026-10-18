import { capturedYawToGlbFront } from '@keyif/scene-engine';
import { create } from 'zustand';
import {
  type ExteriorLight,
  effectiveAnchor,
  isColorHex,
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
  capturedEditFor,
  effectiveCapturedObjects,
  BASEBOARD_THICKNESS_MAX,
  BASEBOARD_THICKNESS_MIN,
  ceilingElevationAt,
  clampFootprintToPolygon,
  findFreeOffsetOnWall,
  floorElevationAt,
  geometricSize,
  DEFAULT_BASEBOARD_THICKNESS,
  placedItemRotationY,
  resolveExterior,
  snapFootprintToWalls,
  structureFaces,
  wallsOf,
  type ProductDims,
  type ValidationResult,
  validateScene,
} from '@keyif/scene-engine';
import { buildPlacedItem } from './buildPlacedItem';
import { capturedPermissions, clampCapturedMove, withCapturedEdit } from './capturedEdits';
import { type EditorProduct } from './editor.api';
import { isHeightAdjustable, pinFixedItems, pinnedHeight } from './heightRules';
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
  designId: string | null;
  roomId: string | null;
  name: string;
  version: number;
  room: RoomDocument | null;
  scene: SceneDocument | null;
  products: Record<string, EditorProduct>;
  selectedId: string | null;
  selectedCapturedId: string | null;
  capturedNotice: 'hidden' | null;
  hoveredCapturedId: string | null;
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
  wallTarget: number | 'all';
  wallPick: boolean;
  hoveredWall: number | null;
  /** Set alongside `sheet: 'catalog'` by `startReplace`: the catalog panel opens in replace mode
   * for this item instead of adding a new one. Cleared whenever `openSheet` is called directly. */
  replaceTarget: { kind: 'item' | 'captured'; id: string } | null;
  /** A newly added, not-yet-saved opening: present in `room.openings` (so it renders and is
   * draggable), but only PATCHed to the room once the user confirms its position. */
  draftOpeningId: string | null;
  /**
   * Task 40: the columns / interior walls as currently typed in the structures panel, drawn live in
   * place of `room.structures` until saved (null = draw the saved ones). Rendering only — validation
   * and collision keep using the saved room.
   */
  structureDrafts: RoomStructure[] | null;
  /** Door/window highlighted from its card or an editor deep link. */
  activeOpeningId: string | null;
  /** The structure whose card is being edited (highlighted in 3D); a click on one in 3D picks it. */
  activeStructureId: string | null;
  /** Center of the selection toolbar in viewport pixels; null uses the bottom-center default. */
  toolbarPosition: { x: number; y: number } | null;
  dirty: boolean;
  dragging: boolean;
  /** Item/scan drag owner; unrelated touch releases must not end its gesture. */
  dragPointerId: number | null;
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
  selectCaptured: (id: string | null) => void;
  hideCaptured: (id: string, hidden: boolean) => void;
  colorCaptured: (id: string, colorHex?: string) => void;
  rotateCaptured: (id: string, delta: number) => void;
  setCapturedRotation: (id: string, radians: number) => void;
  nudgeCaptured: (id: string, dx: number, dz: number) => void;
  moveCapturedTo: (id: string, x: number, z: number) => void;
  resetCaptured: (id: string) => void;
  startReplaceCaptured: (id: string) => void;
  replaceCaptured: (id: string, product: EditorProduct, limit?: number | null) => string | null;
  setHoveredCaptured: (id: string | null) => void;
  setHoveredItem: (id: string | null) => void;
  setHoveredHandle: (handle: 'height' | 'sun' | null) => void;
  setOrbiting: (orbiting: boolean) => void;
  setCameraMode: (mode: CameraMode) => void;
  setElevationWall: (wall: number) => void;
  enterWalkthrough: () => void;
  exitWalkthrough: () => void;
  openSheet: (sheet: Sheet) => void;
  setWallTarget: (target: number | 'all') => void;
  startWallPick: () => void;
  cancelWallPick: () => void;
  finishWallPick: (index: number) => void;
  setHoveredWall: (index: number | null) => void;
  /** Opens the catalog panel in replace mode for this item (see `replaceTarget`). */
  startReplace: (itemId: string) => void;
  setToolbarPosition: (position: { x: number; y: number }) => void;
  requestCamera: (kind: CameraRequestKind) => void;
  setZoomAtLimit: (limit: ZoomAtLimit) => void;
  toggleMeasurement: (kind: MeasurementKind) => void;
  setDragging: (dragging: boolean, pointerId?: number) => void;
  cancelDrag: () => void;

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
  markSaved: (version: number) => void;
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
  setActiveOpening: (id: string | null) => void;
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

export const useEditorStore = create<EditorState>()((set, get) => ({
  designId: null,
  roomId: null,
  name: '',
  version: 0,
  room: null,
  scene: null,
  products: {},
  selectedId: null,
  selectedCapturedId: null,
  capturedNotice: null,
  hoveredCapturedId: null,
  hoveredItemId: null,
  hoveredHandle: null,
  orbiting: false,
  cameraMode: 'ORBIT',
  elevationWall: 0,
  walkthroughReturn: 'ORBIT',
  sheet: null,
  wallTarget: 'all',
  wallPick: false,
  hoveredWall: null,
  replaceTarget: null,
  toolbarPosition: null,
  dirty: false,
  dragging: false,
  dragPointerId: null,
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
  activeOpeningId: null,
  activeStructureId: null,

  load: ({ designId, roomId, name, version, room, scene: saved, products }) => {
    const map = Object.fromEntries(products.map((p) => [p.id, p]));
    // Designs saved before task 43 may hold a spot or curtain pulled down from the ceiling.
    const scene = pinFixedItems(room, saved, map);
    set({
      designId,
      roomId,
      name,
      version,
      room,
      scene,
      products: map,
      selectedId: null,
      selectedCapturedId: null,
      capturedNotice: null,
      hoveredCapturedId: null,
      wallTarget: 'all',
      wallPick: false,
      hoveredWall: null,
      hoveredItemId: null,
      hoveredHandle: null,
      orbiting: false,
      structureDrafts: null,
      activeOpeningId: null,
      activeStructureId: null,
      elevationWall: 0,
      dragging: false,
      dragPointerId: null,
      dragStartScene: null,
      dirty: false,
      past: [],
      future: [],
      validation: validateScene(room, scene, dimsOf(map)),
      lastSavedAt: Date.now(),
      lastChangeAt: null,
      draftOpeningId: null,
      replaceTarget: null,
    });
  },
  addProducts: (products) =>
    set((s) => ({
      products: {
        ...s.products,
        ...Object.fromEntries(products.map((p) => [p.id, p])),
      },
    })),
  select: (id) => set({ selectedId: id, selectedCapturedId: null, capturedNotice: null }),
  selectCaptured: (id) => {
    const { room, scene } = get();
    if (
      id &&
      (!room ||
        !scene ||
        !effectiveCapturedObjects(room, scene).some((o) => o.id === id && o.visible))
    )
      return;
    set({ selectedCapturedId: id, selectedId: null, capturedNotice: null });
  },
  hideCaptured: (id, hidden) => {
    if (!get().room?.capturedObjects.some((o) => o.id === id)) return;
    const before = get().scene;
    get().commit((scene) => withCapturedEdit(scene, id, { hidden: hidden || undefined }));
    if (get().scene !== before) {
      if (hidden) set({ selectedCapturedId: null, hoveredCapturedId: null, capturedNotice: 'hidden' });
      else set({ capturedNotice: null });
    }
  },
  colorCaptured: (id, colorHex) => {
    if (
      !get().room?.capturedObjects.some((o) => o.id === id) ||
      (colorHex !== undefined && !isColorHex(colorHex))
    )
      return;
    get().commit((scene) => withCapturedEdit(scene, id, { colorHex }));
  },
  rotateCaptured: (id, delta) => {
    const { room, scene } = get();
    const object = room && scene && effectiveCapturedObjects(room, scene).find((o) => o.id === id);
    if (object) get().setCapturedRotation(id, object.rotationY + delta);
  },
  setCapturedRotation: (id, radians) => {
    const room = get().room;
    const object = room?.capturedObjects.find((o) => o.id === id);
    if (!room || !object || !capturedPermissions(object).move || !Number.isFinite(radians)) return;
    get().commit((scene) => {
      const move = capturedEditFor(scene, id)?.move ?? { dx: 0, dz: 0, dRotationY: 0 };
      return withCapturedEdit(scene, id, {
        move: clampCapturedMove(room, object, {
          ...move,
          dRotationY: normalizeAngle(radians - object.rotationY),
        }),
      });
    });
  },
  nudgeCaptured: (id, dx, dz) => {
    const room = get().room;
    const object = room?.capturedObjects.find((o) => o.id === id);
    if (
      !room ||
      !object ||
      !capturedPermissions(object).move ||
      !Number.isFinite(dx) ||
      !Number.isFinite(dz)
    )
      return;
    get().commit((scene) => {
      const move = capturedEditFor(scene, id)?.move ?? { dx: 0, dz: 0, dRotationY: 0 };
      return withCapturedEdit(scene, id, {
        move: clampCapturedMove(room, object, {
          ...move,
          dx: move.dx + dx,
          dz: move.dz + dz,
        }),
      });
    });
  },
  moveCapturedTo: (id, x, z) => {
    const { room, dragging } = get();
    const object = room?.capturedObjects.find((o) => o.id === id);
    if (
      !room ||
      !object ||
      !capturedPermissions(object).move ||
      !Number.isFinite(x) ||
      !Number.isFinite(z)
    )
      return;
    get().commit(
      (scene) => {
        const move = capturedEditFor(scene, id)?.move ?? { dx: 0, dz: 0, dRotationY: 0 };
        return withCapturedEdit(scene, id, {
          move: clampCapturedMove(room, object, {
            ...move,
            dx: x - object.position.x,
            dz: z - object.position.z,
          }),
        });
      },
      { transient: dragging },
    );
  },
  resetCaptured: (id) => get().commit((scene) => withCapturedEdit(scene, id, null)),
  startReplaceCaptured: (id) => {
    const { room, scene } = get();
    const object =
      room && scene && effectiveCapturedObjects(room, scene).find((o) => o.id === id && o.visible);
    if (object && capturedPermissions(object).replace)
      set({ sheet: 'catalog', replaceTarget: { kind: 'captured', id } });
  },
  replaceCaptured: (id, product, limit = null) => {
    const { room, scene } = get();
    const object =
      room && scene && effectiveCapturedObjects(room, scene).find((o) => o.id === id && o.visible);
    if (
      !room ||
      !scene ||
      !object ||
      !capturedPermissions(object).replace ||
      !product.asset?.glbUrl ||
      product.isBundle ||
      product.anchorType !== effectiveAnchor(object) ||
      (limit !== null && scene.items.length >= limit)
    )
      return null;
    const item = { id: newId(), ...buildPlacedItem(room, scene, product, { ...object, rotationY: capturedYawToGlbFront(object.rotationY) }) };
    get().addProducts([product]);
    get().commit((current) =>
      withCapturedEdit({ ...current, items: [...current.items, item] }, id, {
        replacedByItemId: item.id,
      }),
    );
    set({ selectedId: item.id, selectedCapturedId: null, capturedNotice: null, hoveredCapturedId: null });
    return item.id;
  },
  setHoveredCaptured: (id) => set({ hoveredCapturedId: id }),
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
    set({
      sheet,
      wallPick: false,
      hoveredWall: null,
      replaceTarget: null,
      ...(sheet !== 'openings' ? { activeOpeningId: null } : {}),
      ...(sheet !== 'structures' ? { activeStructureId: null } : {}),
      ...(sheet === 'wall' ? { wallTarget: 'all' } : {}),
    }),
  setWallTarget: (wallTarget) => set({ wallTarget }),
  startWallPick: () =>
    set((s) => ({
      sheet: null,
      wallPick: true,
      hoveredWall: null,
      hoveredItemId: null,
      hoveredHandle: null,
      selectedId: null,
      selectedCapturedId: null,
      cameraMode: s.cameraMode === 'FLOOR_PLAN' ? 'ORBIT' : s.cameraMode,
    })),
  cancelWallPick: () => set({ sheet: 'wall', wallPick: false, hoveredWall: null }),
  finishWallPick: (wallTarget) =>
    set({ sheet: 'wall', wallPick: false, hoveredWall: null, wallTarget }),
  setHoveredWall: (hoveredWall) => set({ hoveredWall }),
  startReplace: (itemId) => set({ sheet: 'catalog', replaceTarget: { kind: 'item', id: itemId } }),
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
  setDragging: (dragging, pointerId) => {
    const { scene, dragStartScene, past, room, products } = get();
    if (dragging) {
      if (!get().dragging)
        set({ dragging: true, dragStartScene: scene, dragPointerId: pointerId ?? null });
      return;
    }
    if (pointerId !== undefined && get().dragPointerId !== null && pointerId !== get().dragPointerId)
      return;
    // Captured edits are keyed by id: their array order can change as an edit is updated.
    const content = (document: SceneDocument) =>
      JSON.stringify({
        ...document,
        capturedEdits: document.capturedEdits?.length
          ? document.capturedEdits.slice().sort((a, b) => a.capturedId.localeCompare(b.capturedId))
          : undefined,
      });
    const changed = Boolean(
      dragStartScene && scene && dragStartScene !== scene && content(dragStartScene) !== content(scene),
    );
    set({
      dragging: false,
      dragPointerId: null,
      dragStartScene: null,
      ...(changed ? { past: [...past.slice(-(UNDO_DEPTH - 1)), dragStartScene!], future: [] } : {}),
      // Full validation (including walkway) runs on the settled scene.
      validation: room && scene ? validateScene(room, scene, dimsOf(products)) : get().validation,
    });
  },

  cancelDrag: () => {
    const { dragging, dragPointerId, dragStartScene, scene, room, products } = get();
    if (!dragging || dragPointerId === null || !dragStartScene) return;
    const changed = scene !== dragStartScene;
    set({
      scene: dragStartScene,
      dragging: false,
      dragPointerId: null,
      dragStartScene: null,
      ...(changed ? { dirty: true, lastChangeAt: Date.now() } : {}),
      validation: room ? validateScene(room, dragStartScene, dimsOf(products)) : get().validation,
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
    const item: PlacedItem = {
      id,
      ...buildPlacedItem(room, scene, product, position ? { position, rotationY: 0 } : undefined),
    };
    get().commit((s) => ({ ...s, items: [...s.items, item] }));
    set({ selectedId: id, selectedCapturedId: null, capturedNotice: null });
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
            ? isHeightAdjustable(product)
              ? Math.min(1.4, maxY)
              : maxY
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
    set({ selectedId: items[0]?.id ?? null, selectedCapturedId: null });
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
          ? isHeightAdjustable(product)
            ? Math.min(item.position.y, maxY)
            : maxY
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
            {
              openings: room.openings,
              y: position.y,
              height: size.height,
              heightMap: product.asset?.heightMap,
            },
            // Columns and interior walls attract furniture like the room's own walls (task 40).
            structureFaces(room.structures ?? []),
          );
          position = { ...position, x: snapped.cx, z: snapped.cz };
        }
        if (item && room && (item.anchor === 'FLOOR' || item.anchor === 'SURFACE')) {
          position = { ...position, y: floorElevationAt(room, position.x, position.z) };
        }
        // A fixed-height item follows the local ceiling as it moves (e.g. under a dropped border).
        const pinned = item && room && product ? pinnedHeight(room, { position }, product) : null;
        if (pinned !== null) position = { ...position, y: pinned };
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
      let next = s;
      for (const edit of s.capturedEdits ?? []) {
        if (edit.replacedByItemId && removed.has(edit.replacedByItemId))
          next = withCapturedEdit(next, edit.capturedId, { replacedByItemId: undefined });
      }
      return {
        ...next,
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
      const clamped = Math.max(
        BASEBOARD_THICKNESS_MIN,
        Math.min(BASEBOARD_THICKNESS_MAX, thickness),
      );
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
      capturedNotice: null,
      selectedId: prev.items.some((item) => item.id === get().selectedId) ? get().selectedId : null,
      selectedCapturedId: effectiveCapturedObjects(room, prev).some(
        (o) => o.id === get().selectedCapturedId && o.visible,
      )
        ? get().selectedCapturedId
        : null,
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
      capturedNotice: null,
      selectedId: next.items.some((item) => item.id === get().selectedId) ? get().selectedId : null,
      selectedCapturedId: effectiveCapturedObjects(room, next).some(
        (o) => o.id === get().selectedCapturedId && o.visible,
      )
        ? get().selectedCapturedId
        : null,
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
        activeOpeningId: room.openings.some((opening) => opening.id === s.activeOpeningId) ? s.activeOpeningId : null,
        activeStructureId: room.structures?.some((structure) => structure.id === s.activeStructureId) ? s.activeStructureId : null,
        selectedCapturedId:
          scene && effectiveCapturedObjects(room, scene).some(
            (object) => object.id === s.selectedCapturedId && object.visible,
          ) ? s.selectedCapturedId : null,
        // Shrinking the polygon can remove the wall the elevation view was aimed at.
        elevationWall: Math.min(s.elevationWall, Math.max(0, room.floorPolygon.length - 1)),
        past: s.past.map(relevel),
        future: s.future.map(relevel),
        dirty: true,
        lastChangeAt: Date.now(),
        validation: scene ? validateScene(room, scene, dimsOf(s.products)) : s.validation,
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
        validation: scene ? validateScene(withoutDraft, scene, dimsOf(s.products)) : s.validation,
      };
    });
  },
  confirmOpeningDraft: (confirmedRoom) => {
    const { room, draftOpeningId } = get();
    if (!room || !draftOpeningId) return;
    const draft = room.openings.find((o) => o.id === draftOpeningId);
    if (!draft) return;
    const existingIds = new Set(
      room.openings.filter((o) => o.id !== draftOpeningId).map((o) => o.id),
    );
    const newOpenings = confirmedRoom.openings.filter((o) => !existingIds.has(o.id));
    const confirmed =
      newOpenings.find(
        (o) =>
          o.wallIndex === draft.wallIndex &&
          o.type === draft.type &&
          Math.abs(o.offset - draft.offset) < 1e-6 &&
          Math.abs(o.width - draft.width) < 1e-6,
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
  setActiveOpening: (activeOpeningId) => set({ activeOpeningId }),
  setActiveStructure: (activeStructureId) => set({ activeStructureId }),
}));

function normalizeAngle(a: number): number {
  const twoPi = Math.PI * 2;
  return ((a % twoPi) + twoPi) % twoPi;
}

export const selectSelectedItem = (s: EditorState) =>
  s.scene?.items.find((i) => i.id === s.selectedId) ?? null;

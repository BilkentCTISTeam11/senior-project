import { type LightStair, beddingFitMode, beddingLayerOf, beddingSpot, beddingStateOf, drapeOf, foldedFits, DRAPE_SURFACE_REASONS, capturedYawToGlbFront, type CeilingExposure } from '@keyif/scene-engine';
import { layeredGuestBase, reseatBeddingLayers } from './beddingLayers';
import { asPicked, BEDDING_NO_SIZE, chosenProductOf, clearFamilyMembers, beddingOnTopSpot, isDerivedBeddingGuest, isFamilyCached, pickBeddingMember, snapDerivedGuest } from './beddingFit';
import { beddingDrapeDeclared } from './beddingDrapeGate';
import { replaceExclusiveSlots, type SlotReplacement } from './beddingSlots';
import { surfaceCameraTarget } from './surfaceCamera';
import { create } from 'zustand';
import { useAiPanelStore } from './ai-panel/ai-panel.store';
import { useRenderUi } from './render/renderUi.store';
import {
  type AnchorType,
  type Composition,
  type ComposeDraft,
  MODULAR_LIMITS,
  type ModularSystemRevPayload,
  type CurtainRailMount,
  type MaterialRef,
  type CurtainRail,
  type CurtainRailLayer,
  type ExteriorLight,
  effectiveAnchor,
  isColorHex,
  type FixtureLight,
  type OpeningFinish,
  type OpeningType,
  type PlacedItem,
  type PlacedItemShelf,
  type RoomDocument,
  type RoomOpening,
  type RoomStructure,
  type Vec2,
  type SceneDocument,
  type StructureOpening,
  SAVED_CAMERA_NAME_MAX,
  SAVED_CAMERAS_MAX,
  type SavedCamera,
  type SavedCameraMode,
  SavedCameraSchema,
} from '@keyif/scene-schema';
import { isSavedCameraMode, readSavedCameraSource, savedCameraPose, sameCameraName, withCurrentCameras } from './savedCameraSource';
import {
  capturedEditFor,
  effectiveCapturedObjects,
  isCustomFurnitureItem,
  carryGuests,
  clampSurfaceGuest,
  itemSurfaceSupport,
  surfaceSpot,
  surfaceRayHit,
  surfaceContainsPoint,
  surfaceHostOf,
  surfaceItemIndex,
  type SurfaceSpot,
  alongWall,
  backFaceMidpoint,
  BASEBOARD_THICKNESS_MAX,
  blockedWallSpans,
  BUILTIN_FLOOR_KEY,
  BUILTIN_WALL_KEY,
  NEW_ROOM_SURFACE_PRODUCT_IDS,
  BASEBOARD_THICKNESS_MIN,
  ceilingElevationAt,
  clampFootprintClear,
  clampFootprintToPolygon,
  convexPolygonsOverlap,
  DEFAULT_BASEBOARD_THICKNESS,
  defaultWallMountHeight,
  findFreeOffsetOnWall,
  floorElevationAt,
  FLOOR_PLACEMENT,
  footprintCorners,
  geometricSize,
  isExternalItem,
  isHeightAdjustable,
  levelOfFootprint,
  designOf,
  resolveFloorPlacement,
  type FloorPlacement,
  nearestMountWall,
  pinFixedItems,
  reconcileOpeningBindings,
  keepHangingDrops,
  liftUnderCeiling,
  resupportGuests,
  reseatShelfGuests,
  footprintOf,
  isStorageHost,
  seatShelfGuest,
  shelfCellKey,
  shelfCellOffered,
  shelfSpot,
  shelfSupport,
  storageShelfHost,
  surfaceSpotIndex,
  type ShelfCellWorld,
  settleFloorItems,
  dropOf,
  dropRange,
  itemYForDrop,
  isHangingItem,
  snapDrop,
  tallerThanRoom,
  pinnedHeight,
  interiorWallJunctions,
  offsetAtPoint,
  curtainOnRail,
  isCurtain,
  layerOfCurtain,
  autoOrderLayer,
  curtainLayerRole,
  openingOfRail,
  railMount,
  pickCurtainFamilyMember,
  shrinkCurtainLayers,
  splitLegacyStack,
  swapCurtainLayerSlots,
  windowRailSpan,
  type RailCurtain,
  slotOccupantRole,
  pruneCurtainLayers,
  maxRecess,
  nearestRail,
  CURTAIN_CATEGORIES,
  normaliseCurtainRails,
  railAt,
  openingTakesCurtainRail,
  railForOpening,
  railHeight,
  railOverOpening,
  railsOverlap,
  recessOf,
  remapWallSpans,
  type WallSpanRemap,
  effectiveCeilingRecess,
  isCeilingRecessGuest,
  ceilingRecessGuestRefusalDetail,
  ceilingHoleRadius,
  RECESS_FLAT_CEILING_ALLOWANCE,
  structureOpeningsOf,
  placedItemRotationY,
  type PlacementIssue,
  type PreviousAnchors,
  previousAnchorsOf,
  previousSurfaceBindingsOf,
  type PreviousSurfaceBindings,
  type ProductDims,
  productDimsOf,
  productKind,
  structureCorners,
  hostAcceptsGuest,
  ensureCounterClockwise,
  isRecessGuest,
  RECESS_MARGIN,
  RECESS_MAX_CUTOUTS,
  recessFootprintsOverlap,
  recessGeometry,
  recessPlacement,
  type RecessRootGeometry,
  recessRootGeometryOf,
  itemDims,
  itemRootGeometry,
  effectiveProduct,
  customFurnitureBaselineOf,
  type TemplateCatalog,
  resolveExterior,
  snapFootprintToWalls,
  structureFaces,
  type CostSummary,
  validateScene,
  type ValidationOptions,
  type ValidationResult,
  wallMountPoint,
  wallMountRefusal,
  mountModes,
  wallsOf,
  type WallSegment,
  reprojectWallItems,
  repairDetachedWallItems,
  countedPlacements,
  defaultSpotStamps,
  lightSpecOf,
  allowedLightProfileIds,
  resolveLightProfileType,
  defaultSpotItemId,
  capturedLightId,
  isDefaultSpot,
  applyCompositionLayout,
  chainOrder,
  compositionBounds,
  layoutComposition,
  diffForReconfigure,
  reanchorComposition,
  findCompositionSpot,
  orientedStorageSpot,
  itemRoomChecker,
  STORAGE_SKIP_CODES,
  isFreeMember,
  modularBaselineOf,
  moveComposition,
  normaliseAngle,
  removeModule,
  rederiveCompositionY,
  rotateComposition,
  setModuleFinish,
  swapFinish,
  type CompositionDraft,
  type ModularBaseline,
  type ModularCatalog,
  type ModularCatalogEntry,
  effectiveRoom,
} from '@keyif/scene-engine';
import { type AiMergeContext, type AiProposal, type AiSelection } from './ai/ai.types';
import { mergeAiProposal, AiMergeError, newBlockIssues } from './ai/mergeProposal';
import { planMatchApply, planMatchRevert, type MatchApplyPlan, type MatchPick, type MatchRevertPlan } from './match/matchPlan';
import type { MatchDesignDecisions, MatchProposal } from './match/matchTypes';
import { joineryPlacementInput } from './designWalls/placementObstacles';
import { buildPlacedItem, type PlacementPose } from './buildPlacedItem';
import { tableObstaclesFor } from './tableZones';
import { issueNoticeKey } from './issueFreshness';
import { createKitchenSlice, type KitchenSlice } from './kitchen.store';
import { createStorageSlice, type StorageSlice } from './storage.store';
import { lowestCeilingForWallMount, lowestCeilingOverFootprint, lowestCeilingOverItem } from './lowestCeilingOverItem';
import { clampAlongClear, clearAlong, wallHasRoomFor } from './wallSpans';
import { placeDecision, placedPieces } from './placementLimit';
import { type PendingPlacement, type PendingPlaceResult, PENDING_KEY, keyPlaced, markKeyPlaced, newPendingId, pendingKeyId } from './pendingPlacements';
import { carrierGuestOrigin, getCarrierLookup, notifyKeyPlaced, planCarrierGuest, reparentedGuestOrigin, type CarrierRef } from './match/carrierPlacement';
import { isHostItem, showsGuestList, siblingDims } from './guests';
import {
  changesRunContent,
  removalPlan,
  deriveRunPoses,
  editorFurnitureBaseline,
  runCarriedGuests,
  isRunLocked,
  runLockNotice,
  RUN_LOCKED,
  runContentNotice,
  runPartsFor,
  withGeometry,
  type EditorFurnitureBaseline,
} from './runs';
import { capturedPermissions, clampCapturedMove, withCapturedEdit } from './capturedEdits';
import { type EditorProduct } from './editor.api';
import { differsFromSaved, type SavedContent } from './savedContent';
import { withSpotStamp } from './spotStamp';
import { editorProductIds } from './surfaceProducts';
import { isPickerMember } from '../catalog/family';
import { CEILING_RECESS_NOTICE, recessNoticeKey } from './recessNotices';
import { DEFAULT_DOOR_SIZE, DEFAULT_WINDOW_SIZE, resolveOpeningProduct } from './openings';
import {
  type MeasurementKind,
  type MeasurementPrefs,
  NO_MEASUREMENTS,
  parseMeasurementPrefs,
} from './measure';
import { clampZoom, PLAN_ZOOM, type ZoomAtLimit, zoomLimitsOf } from './three/zoom';
import {
  pruneShell,
  sameShell,
  selectionPatch as baseSelectionPatch,
  sheetPickSelection,
  type SelectionFields,
  type ShellSelection,
  shellTargets,
} from './shellSelection';
import {
  CONFIGURE_GROUP,
  claimsGroup,
  compositionOfItem,
  finishForPick,
  groupAccess,
  isSyncError,
  moveFreeMember,
  reclampGroups,
  relayoutGroup,
  type RelayoutResult,
  syncMemberProducts,
  withComposition,
  type GroupAccess,
} from './modularEditing';
import { nextSheetSnap, type SheetSnap } from './sheets/sheetSnap';

export type { ShellSelection } from './shellSelection';

/** What the viewport is asked to do: re-frame, focus the selection, or one zoom step. */
export type CameraRequestKind = 'reset' | 'focus' | 'zoomIn' | 'zoomOut';

export type CameraMode =
  'ORBIT' | 'TOP_DOWN' | 'TOP_3D' | 'DOLLHOUSE' | 'ELEVATION' | 'FLOOR_PLAN' | 'WALKTHROUGH';
/** 60-F: `'ceiling'` is the wall sheet's "Tavan" chip (the ceiling sheet was folded into "Duvar ve tavan"). */
export type WallTarget = number | 'all' | 'ceiling' | `structure:${string}`;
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
  | 'room'
  | 'floor'
  | 'wall'
  | 'openings'
  | 'structures'
  | 'lighting'
  | 'variant'
  | 'cost'
  /** CV3-05a §6.1: the Mutfak tool (non-modal); with `storageTool` set (CV3-09h) the same shell runs the storage tool. */
  | 'kitchen'
  /** CV3-09 §7.1 (09h): the "Özel tasarım" hub, a sheet of cards that opens the kitchen or a storage tool. */
  | 'customDesign'
  /** CV3-10-3: the wall panel tool (Lambri, Duvar paneli), opened from the hub's wall cards. */
  | 'wallTool'
  /** Task 59: the issues panel (status button, a pill tap, a manual save refused with PLACEMENT_BLOCKED). */
  | 'issues'
  /** Task 66-A: "Üzerindekiler", the products on the selected product (the host is the selection). */
  | 'guests'
  /** M9-4 P1c: "Taranan eşyalar", the review of the scan-to-editor matcher's proposal. */
  | 'match'
  /** v1-7a: "Lens ayarları" (focal length, camera height, vertical correction), opened from the Kamera menu. */
  | 'cameraLens'
  /** PRO-V1-8: name, size, price, supplier and link of the selected off-platform product (the owner's editor only). */
  | 'externalInfo'
  | 'ai';

const UNDO_DEPTH = 30; // FR-DSN-10
/** Metres. Applied the first time a baseboard is turned on; the height slider then owns it. */
export const DEFAULT_BASEBOARD_HEIGHT = 0.1;
export const BASEBOARD_HEIGHT_MIN = 0.04;
export const BASEBOARD_HEIGHT_MAX = 0.2;

export type AiPhase = 'idle' | 'pending' | 'review';

/** CV2-04g (S2b): values a notice key interpolates (`{{need}}`, `{{have}}`, `{{size}}`). */
export type NoticeParams = Record<string, string | number>;
export type PlacementResult<T = undefined> = { ok: true; value: T } | { ok: false; reason: string; params?: NoticeParams };

/** CV2-12c-2: `addItem`'s result, or `pending` when the user is first asked where and how (nothing is in the scene yet). */
export type PlacementRequestResult = (PlacementResult<string> & { pending?: undefined }) | { ok: true; pending: true };

/** CV2-12c-2: one option of the "where and how" chooser; `reason` (a translation key) says why it has no target now. */
export interface PlacementOption {
  mode: AnchorType;
  reason: string | null;
}

/** CV2-12c-2: the product waiting for a mode (`placementChoice`) or for a wall (`placementPick`). */
export interface PlacementIntent {
  product: EditorProduct;
  fallbackMembers?: readonly EditorProduct[];
}

/**
 * MOD-3b: the configurator sheet the store opens (`openModularSheet`). `draft` is a decoded `?compose=` draft (prefilled,
 * never placed); `reconfigure` names the stored group the sheet edits. MOD-8: `initialFinish` preselects a colour for a new
 * draft, with the configurator page's `?finish=` rule (a `draft` wins; an unknown or unbuildable finish falls back).
 */
export type ModularSheetRequest =
  | { mode: 'new'; systemSlug?: string; draft?: ComposeDraft; initialFinish?: string }
  | { mode: 'reconfigure'; compositionId: string };

/**
 * R3 (INS-00): the one camera pose waiting for a consumer. It is the pose saved while the configurator holds the only
 * WebGL canvas (a rig mount restores it instantly), and the pose inspect mode leaves behind (the camera-mode effect of
 * the rig flies to it instead of a reset frame).
 */
export interface PendingCameraPose {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
  /** v1-7a: vertical correction (see `CameraPose`). */
  verticalShift?: number;
}

/**
 * S1-01 §4: a saved camera waiting for the 3D rig. The rig consumes it once it runs in `mode` (and, for ELEVATION, on
 * `elevationWall`), so a request made from the plan or the walkthrough (no rig mounted) is picked up when the rig mounts.
 */
export interface CameraRestoreRequest {
  pose: PendingCameraPose;
  mode: SavedCameraMode;
  /** The wall of an ELEVATION camera, else null. */
  elevationWall: number | null;
  /** S1-04: land without a flight (the render view restores a saved camera and renders from it at once). Absent = a flight. */
  instant?: true;
  nonce: number;
}

let cameraRestoreNonce = 0;

/**
 * INS-00 inspect mode (view only; never persisted, never dirty, never in the undo stack). `itemId` is the selected item,
 * for a modular composition the tapped member (`compositionId` then names the group). `returnPose` is written by the rig
 * when it enters (INS-3), `null` until then. `switched` is set once the inspect-owned switch to ORBIT has landed.
 */
export interface InspectState {
  itemId: string;
  kind: 'item' | 'composition';
  compositionId: string | null;
  returnPose: PendingCameraPose | null;
  returnMode: CameraMode;
  switched: boolean;
  /** 66-A: the host this inspect was re-targeted from (a guest list row pick); null otherwise. */
  retargetedFrom: string | null;
}

/** A group operation's outcome. `guests` is set when the refusal is `CONFIRM_GUESTS`: how many other items would go. */
export type ModularResult<T = undefined> = { ok: true; value: T } | { ok: false; reason: string; guests?: number };

/** What a new group is placed from: the system and revision it pins, the products it needs (when not loaded yet) and a start spot. */
export interface ModularPlacement {
  systemId: string;
  rev: number;
  /** Merged into the editor catalogue first (an ACTIVE system from the public read). */
  entry?: ModularCatalogEntry;
  /** The mapped products, when the store does not hold them yet. */
  products?: readonly EditorProduct[];
  /** Where the search for a free spot starts; the room centre by default. */
  start?: { x: number; z: number };
}
export interface SurfacePick {
  guest: PlacedItem;
  spots: SurfaceCandidate[];
  hostIds: ReadonlySet<string>;
  index: number;
  preview: PlacedItem | null;
  reason: string | null;
  hint: string | null;
  /** CV3-09s §3.7: hosts with fitting shelf cells that only a closed front hides now ("Kapağı açın"). */
  closedHosts?: ReadonlySet<string>;
}

export interface EditorState extends KitchenSlice, StorageSlice {
  readOnly: boolean;
  publicCost: CostSummary | null;
  surfacePick: SurfacePick | null;
  surfaceDragSpots: SurfaceCandidate[];
  /**
   * M9-1f part 2: the generic "Yerleştirilecekler" tray: products picked elsewhere (capture review, later home capture and the B1
   * carriers) that still need a spot in this design. Persisted per design by `usePendingPlacements`, never part of the scene.
   */
  pendingPlacements: PendingPlacement[];
  /** The tray chip whose host pick is open: the chip goes only when that guest is actually placed. */
  pendingPick: { guestId: string; entryId: string } | null;
  /** Products of the last hand-off that could not even enter the tray (no model, plan limit, unavailable); a dismissible count. */
  pendingSkipped: number;
  /**
   * Adds chips (one quota check per item is the caller's). A keyed entry (M9-1f B1) has the deterministic id `pend-<key>`: one already in the
   * tray, or whose key was placed before (`placedKeys` of this design), is not added again. Returns the chips actually added.
   */
  addPendingPlacements: (entries: { productId: string; source: PendingPlacement['source']; key?: string }[]) => PendingPlacement[];
  removePendingPlacement: (id: string) => void;
  setPendingSkipped: (count: number) => void;
  /** Tap on a chip: places the product the way the catalogue does (a SURFACE product opens the host pick, the chip then goes on placing). */
  placePendingPlacement: (id: string) => PendingPlaceResult;
  /**
   * LV-8h §10 (store state only; the edge line / flash / red outline render is a follow-up, see `placementHintOf`): what the last
   * floor move of the current drag did at a raised edge. Transient, never saved; cleared on release or cancel.
   */
  placementHint: PlacementHint | null;
  placementNotice: string | null;
  /** CV2-04g (S2b): the values of the current notice (valid only while `key` is the shown notice). */
  placementNoticeParams: { key: string; values: NoticeParams } | null;
  /** Bumped whenever a family swap raises a notice, so a repeat of the same notice restarts its display timer. */
  placementNoticeSeq: number;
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
  /** CV3-09s §3.7: the view opened or closed a storage front: the open pick lists the cells offered now (keeps its spot if it still is). */
  refreshSurfacePick: () => void;
  moveSurfaceGuest: (
    id: string,
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
    grabOffset?: { x: number; z: number },
    /** Metres the grabbed point sits above the guest's grab plane (a TV grabbed on its screen); the ray is followed there. */
    grabLift?: number,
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
  /** LV-8 ADR-1: the saved scene's `designZones`, the baseline of the layer's issues (a stored zone only warns, as on the server). */
  designZonesBaseline: SceneDocument['designZones'];
  /** CV3-01a: the loaded or last saved scene's custom-furniture issues, which stay WARNINGs (as on the server). */
  customFurnitureBaseline: EditorFurnitureBaseline;
  /** CV3-01b §6.1: the template catalogue of the loaded design (from the §5 reads); the baseline carries it too. */
  templates: TemplateCatalog;
  /** CV3-01a Part E `features.customFurniture`: the cost panel lists configured modules only while it is on. */
  customFurnitureEnabled: boolean;
  /** CV2-21c: the layer the open catalog sheet is picking a curtain for; valid only while `session` is the current `catalogSession`. */
  layerTarget: { railId: string; layer: number; session: number } | null;
  /** CV2-21 `features.curtainLayers` (CURTAIN_LAYERS_ENABLED): the layer controls show and write only while it is on (21c); stored layers always render and validate. */
  curtainLayersEnabled: boolean;
  /** CV2-25 `features.skirting` (SKIRTING_ENABLED): the skirting preset controls show and write only while it is on (25d); stored skirting always renders. */
  skirtingEnabled: boolean;
  /** LV-8 ADR-1 `features.materialColor` (MATERIAL_COLOR_ENABLED): the free-colour field of the finish pickers shows only while it is on; a stored colour always renders. */
  materialColorEnabled: boolean;
  /** LV-8e-3 `features.designZones` (DESIGN_ZONES_ENABLED): the zone editor ("Bölgeler") shows only while it is on (and `VITE_DESIGN_ZONES_EDIT`); stored zones always render. */
  designZonesEnabled: boolean;
  /** LV-8f-2 `features.designWalls` (DESIGN_WALLS_ENABLED): the wall editor ("Duvar") shows only while it is on (and `VITE_DESIGN_WALLS_EDIT`); stored wall zones always render. */
  designWallsEnabled: boolean;
  /** LV-8g-2 `features.designOpenings` (DESIGN_OPENINGS_ENABLED): the skylight editor shows only while it is on (and `VITE_DESIGN_OPENINGS_EDIT`); a stored skylight always renders. */
  designOpeningsEnabled: boolean;
  /** LV-8f-4 `features.designWallOpenings` (DESIGN_WALL_OPENINGS_ENABLED): M9 may add a designed window / balcony door (`designWallOpeningsAvailable`); stored ones always render. */
  designWallOpeningsEnabled: boolean;
  /** LV-8k `features.wallThickness` (WALL_THICKNESS_ENABLED): the "Duvar kalınlığı" field shows only while it is on (and `VITE_WALL_THICKNESS`); a stored thickness always renders. */
  wallThicknessEnabled: boolean;
  /** CV3-09 `features.customStorage` (CUSTOM_STORAGE_ENABLED): the storage tools (09h) show only while it is on; the server stays the authority. */
  customStorageEnabled: boolean;
  /** CV3-10 `features.wallTreatments` (WALL_TREATMENTS_ENABLED): the hub's wall cards open the wall tool only while it is on (with `designWallsEnabled`); stored treatments always render. */
  wallTreatmentsEnabled: boolean;
  /** CV3-11 `features.lightLines` (LIGHT_LINES_ENABLED): the built-in lighting extras UI shows only while it is on; stored ones always render. */
  lightLinesEnabled: boolean;
  /** CV3-11 §4.7: the stairs the room shows (home frame), written by `useEditorHomeStairs`; the step lights hang on them. Not design data. */
  lightStairs: readonly LightStair[];
  /** S1-01 `features.savedCameras` (SAVED_CAMERAS_ENABLED): "Bu görünümü kaydet" and rename show only while it is on; stored cameras still restore and delete. */
  savedCamerasEnabled: boolean;
  /** PRO-V1-7b `features.projectRenders` (PROJECT_RENDERS_ENABLED): the Render view offers the batch into the client project only while it is on. */
  projectRendersEnabled: boolean;
  /** PRO-V1-8: the project whose off-platform products may be placed here; null without one, while the feature is off and in a read-only view. */
  externalProject: { id: string; name: string } | null;
  /** PRO-V1-8: the owner's off-platform products could not be read, so placed ones have no name and price for now. */
  externalFailed: boolean;
  /** S1-01: a saved camera the 3D rig has yet to fly to (see `CameraRestoreRequest`). */
  cameraRestore: CameraRestoreRequest | null;
  /** LV-8g-2: the API's hint whether the room's ceiling is open to the sky (recomputed per design GET); null = an older API. Greys the tool out and gates the sky card; the server stays the authority. */
  ceilingExposure: CeilingExposure | null;
  /**
   * MOD-3b §3.1: the design-scoped modular catalogue (null = not loaded: the groups are then read-only), the product ids the
   * reader may see (what a save validates against) and the baseline of the loaded or last saved scene. `validateEditorScene`
   * passes all three to `validateScene`, so the editor and the server compute the same `COMPOSITION_*` issues.
   */
  modularCatalog: ModularCatalog | null;
  modularVisibleProductIds: ReadonlySet<string> | undefined;
  modularBaseline: ModularBaseline | null;
  /** `features.modular`: while off the configurator, Yeniden yapılandır and finish picks are refused; Dağıt and Kanepeyi sil stay. */
  modularEnabled: boolean;
  /** The group the selected member belongs to (`selectedId` stays on the tapped member). Cleared when the group is gone. */
  selectedCompositionId: string | null;
  /** The open configurator sheet. While set, editor shortcuts are suspended and the viewport unmounts (EditorShell). */
  modularSheet: ModularSheetRequest | null;
  /** R3: the camera pose waiting for a consumer: the configurator's saved pose, or the pose inspect mode returns to. */
  pendingCameraPose: PendingCameraPose | null;
  /** INS-00: the product inspect mode, or null. See `InspectState`, `enterInspect`, `exitInspect` and the reconciler. */
  inspect: InspectState | null;
  selectedId: string | null;
  selectedCapturedId: string | null;
  /**
   * Task 58-C: the selected door/window, room wall, floor or column/interior wall (canvas selection). At most one of
   * `selectedId`, `selectedCapturedId` and this is set (`selectionPatch`). It stays set while a sheet is open.
   */
  selectedShell: ShellSelection | null;
  /** The shell element under the mouse (never set by touch, while orbiting/dragging or in a pick mode). */
  hoveredShell: ShellSelection | null;
  /** An opening removal asked for from the shell toolbar or the Delete key; the page PATCHes the room (as the card does). */
  openingRemoveRequest: string | null;
  /** The door/window whose removal waits for the confirmation dialog (toolbar "Sil" or the Delete key). */
  openingDeleteTarget: string | null;
  /** A selection event for the live region that the selection itself no longer shows ("Seçim bırakıldı", "Kapı 1 silindi"). */
  shellNotice: { key: string; name?: string; seq: number } | null;
  /** Why the last shell toolbar room change (remove, swing) could not be saved; shown briefly. */
  shellActionError: string | null;
  /** "Ürünle değiştir" from the shell toolbar: the opening whose product picker opens with the openings sheet. */
  openingPickerFor: string | null;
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
  /**
   * Task 60-A: the phone bottom sheet's height. Meaningful on phones only (desktop ignores it); every action that writes
   * `sheet` sets it through `nextSheetSnap` (S1).
   */
  sheetSnap: SheetSnap;
  catalogBranch: string | null;
  /** Explicit catalog opens reset navigation even when the requested branch is unchanged. */
  catalogSession: number;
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
  openingPickFailed: false | 'noRoom' | 'column' | 'hanging';
  hoveredWall: number | null;
  /** Set alongside `sheet: 'catalog'` by `startReplace`: the catalog panel opens in replace mode
   * for this item instead of adding a new one. Cleared whenever `openSheet` is called directly. */
  replaceTarget: { kind: 'item' | 'captured'; id: string } | null;
  /**
   * Task 66-A: set when the catalogue was opened from the "Üzerindekiler" list (replace a row, or "Üstüne ekle"): closing that
   * catalogue by any route (a finished replace or add, the X, Escape) selects the host and reopens the list. Honoured only
   * while the catalogue still shows that replacement or add, and cleared by every other sheet or catalogue opening.
   */
  guestListReturn: { hostId: string } | null;
  /** Task 66-A: the host an "Üstüne ekle" catalogue adds to (catalogue add mode with a host filter), else null. */
  addOnTopHostId: string | null;
  /** Task 66-A: the guest the list marks as just added (cleared when the list closes). */
  guestMarkId: string | null;
  /** Task 66-A: selects `hostId` and opens its "Üzerindekiler" list. */
  openGuestList: (hostId: string) => void;
  /** Task 66-A: replaces one row's product through the catalogue; the list reopens on the same host afterwards. */
  startGuestReplace: (guestId: string) => void;
  /** Task 66-A: opens the catalogue filtered to what `hostId` accepts; the pick goes through `addOnTop`. */
  startAddOnTop: (hostId: string) => void;
  /** Task 66-A: places `product` on `hostId` at the first free spot; refused (nothing added) without room, quota or acceptance. */
  addOnTop: (hostId: string, product: EditorProduct) => PlacementResult<string>;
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
  /** GENEL-15: what the last load or save held; `null` when the server rewrote the design and its content is not known here. */
  savedContent: SavedContent | null;
  dragging: boolean;
  /** CV2-04g: while a recessed ceiling spot is dragged, the candidate position and whether its ceiling rules refuse it (preview ring colour). */
  ceilingDragProbe: { x: number; z: number; refused: boolean } | null;
  /** Item/scan drag owner; unrelated touch releases must not end its gesture. */
  dragPointerId: number | null;
  /** Scene before a pointer drag, committed to undo history once on release. */
  dragStartScene: SceneDocument | null;
  validation: ValidationResult | null;
  /**
   * Task 59: bumped by `load`. The issue notices treat the next validation as a quiet baseline (an opened design
   * pops no pill; the status button still counts its issues).
   */
  loadSeq: number;
  /**
   * Task 59: bumped by `markSaved` and `setRoom`, whose revalidation (new save baseline, room relevel) is a new notice
   * baseline: issues it adds pop no pill.
   */
  issueBaselineSeq: number;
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
  /** S1-02: presentation (clean shot) mode: every piece of editor chrome is hidden. View state only (never dirty, never in undo). */
  presenting: boolean;
  /** S1-02 (P4): what the presentation keeps on screen; session memory, both on by default. */
  presentationOptions: PresentationOptions;
  /**
   * AI-06: `pending` while a proposal request runs, `review` while its result is under review. Both lock editing
   * (see `AI_LOCK_EXEMPT`); only `ai.store` and the AI panel write these, through `setAiPhase`/`setAiPreview`.
   */
  aiPhase: AiPhase;
  /** The merged scene the review shows in place of `scene` (Viewport, FloorPlanView); never saved, never undone. */
  aiPreview: SceneDocument | null;
  aiPreviewValidation: ValidationResult | null;
  setAiPhase: (phase: AiPhase) => void;
  setAiPreview: (scene: SceneDocument | null, validation: ValidationResult | null) => void;
  /** Applies the selected part of a proposal as ONE commit (one undo step); every new or moved item is `origin: 'AI'`. */
  applyAiProposal: (
    proposal: AiProposal,
    selection: AiSelection,
    context?: AiMergeContext,
  ) => PlacementResult<{ itemIds: string[]; finishCount: number }>;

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
    /** CV3-01b: built by `fetchTemplateCatalog` (editor) or from the share response; empty without template products. */
    templates?: TemplateCatalog;
    customFurnitureEnabled?: boolean;
    curtainLayersEnabled?: boolean;
    /** CV2-25: `features.skirting`. */
    skirtingEnabled?: boolean;
    /** LV-8 ADR-1: `features.materialColor`. */
    materialColorEnabled?: boolean;
    /** LV-8e-3: `features.designZones`. */
    designZonesEnabled?: boolean;
    /** LV-8f-2: `features.designWalls`. */
    designWallsEnabled?: boolean;
    /** LV-8g-2: `features.designOpenings` and the design's `ceilingExposure`. */
    designOpeningsEnabled?: boolean;
    /** LV-8f-4: `features.designWallOpenings`. */
    designWallOpeningsEnabled?: boolean;
    /** LV-8k: `features.wallThickness`. */
    wallThicknessEnabled?: boolean;
    /** CV3-09: `features.customStorage`. */
    customStorageEnabled?: boolean;
    /** CV3-10: `features.wallTreatments`. */
    wallTreatmentsEnabled?: boolean;
    /** CV3-11: `features.lightLines`. */
    lightLinesEnabled?: boolean;
    /** S1-01: `features.savedCameras`. */
    savedCamerasEnabled?: boolean;
    /** PRO-V1-7b: `features.projectRenders`. */
    projectRendersEnabled?: boolean;
    ceilingExposure?: CeilingExposure | null;
    /** MOD-3b §3.1: `fetchModularCatalogueForScene` (null = unavailable) and `features.modular`. */
    modularCatalog?: ModularCatalog | null;
    modularVisibleProductIds?: ReadonlySet<string>;
    modularEnabled?: boolean;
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
  /**
   * M9-4 P1c: places the picked catalogue products over their scanned objects in ONE commit (`planMatchApply`: every item origin `MATCH`, floor
   * height from `resolveFloorPlacement`, a pick that cannot be placed is skipped with its reason). `removeItemIds` are the matcher items a swap
   * replaces (removed in the same commit). The products must already be in the store (`addProducts`). Null: nothing could change (read-only, no room).
   */
  applyMatchPicks: (picks: readonly MatchPick[], options?: { allowEdited?: boolean; removeItemIds?: readonly string[] }) => MatchApplyPlan | null;
  /** M9-4 P1c: what `applyMatchPicks` would do on the current scene (nothing is committed). */
  previewMatchPicks: (picks: readonly MatchPick[], options?: { allowEdited?: boolean }) => MatchApplyPlan | null;
  /** M9-4 P1c: turns matcher items into the user's own (MANUAL) placements in one commit: what the editor does when the server refuses their origin, so the save can go through the normal quota check. */
  demoteMatchItems: (ids: readonly string[]) => void;
  /** M9-4 P1c: removes matcher items (`planMatchRevert`) in ONE commit; the boxes come back. */
  revertMatch: (context: { proposal: MatchProposal | null; decisions: MatchDesignDecisions | undefined }, only?: readonly string[]) => MatchRevertPlan | null;
  /** M9-4 P1c: hides several scanned boxes in ONE commit (a "Hangisi?" answer, "Hiçbiri"). */
  hideCapturedMany: (ids: readonly string[]) => void;
  /** M9-4 P1c: the replace catalogue of a scanned object, opened on a category branch (a "Hangisi?" answer). */
  openCatalogForCaptured: (id: string, branch: string | null) => void;
  setHoveredCaptured: (id: string | null) => void;
  setHoveredItem: (id: string | null) => void;
  setHoveredHandle: (handle: 'height' | 'sun' | null) => void;
  setOrbiting: (orbiting: boolean) => void;
  setCameraMode: (mode: CameraMode) => void;
  setElevationWall: (wall: number) => void;
  enterWalkthrough: () => void;
  exitWalkthrough: () => void;
  /**
   * Opens a panel. B3: the wall target, active opening card and active structure card are derived from the shell
   * selection (`target` selects that shell element first), so the wall sheet opens on the selected wall.
   */
  openSheet: (sheet: Sheet, options?: { target?: ShellSelection }) => void;
  /** 60-A: the phone sheet settled at a new height (drag, handle keys, a search field taking focus). */
  setSheetSnap: (snap: SheetSnap) => void;
  /**
   * 60-B: after a pointer pick in `expected` (a finish, a baseboard colour, a door/window product) a phone sheet drops to
   * small so the change is visible. A no-op on md+ widths, and when another panel (or none) is open by now (N1).
   * Callers pass only pointer picks, told apart by `click.detail > 0` (S6): Enter/Space report 0, so keyboard users
   * keep their place. The heuristic is imperfect: a VoiceOver/TalkBack double-tap reports 1 and does collapse; the
   * Sheet then moves focus to its handle and returns it to the picked control when the sheet opens again.
   */
  collapseSheetAfterPick: (expected: Sheet) => void;
  /**
   * Task 58-C: selects a door/window, wall, floor or structure (clearing an item or scan selection) and points an open
   * wall / openings / structures sheet at it. `null` clears the shell selection only.
   */
  selectShell: (selection: ShellSelection | null) => void;
  setHoveredShell: (selection: ShellSelection | null) => void;
  requestRemoveOpening: (id: string) => void;
  finishRemoveOpening: (error?: string | null) => void;
  /** 58-C: asks to confirm removing a door/window (the same confirmation pattern as removing an item). */
  askRemoveOpening: (id: string) => void;
  cancelRemoveOpening: () => void;
  confirmRemoveOpening: () => void;
  announceShell: (key: string, name?: string) => void;
  openCatalog: (branch?: string) => void;
  setWallTarget: (target: WallTarget) => void;
  startWallPick: (purpose?: WallPickPurpose) => void;
  cancelWallPick: () => void;
  /** `along`: metres from the wall's start to the clicked point, used to place a new opening. */
  finishWallPick: (index: number, along?: number) => void;
  setHoveredWall: (index: number | null) => void;
  /** Opens the catalog panel in replace mode for this item (see `replaceTarget`). */
  startReplace: (itemId: string) => void;
  setToolbarPosition: (position: { x: number; y: number }) => void;
  requestCamera: (kind: CameraRequestKind) => void;
  setZoomAtLimit: (limit: ZoomAtLimit) => void;
  toggleMeasurement: (kind: MeasurementKind) => void;
  /** S1-02: enters presentation mode; false (nothing changes) when `presentationBlockReason` refuses. */
  enterPresentation: () => boolean;
  exitPresentation: () => void;
  setPresentationOption: (key: keyof PresentationOptions, value: boolean) => void;
  setDragging: (dragging: boolean, pointerId?: number) => void;
  cancelDrag: () => void;

  /** Every mutation goes through commit(): pushes undo history, marks dirty, re-validates. */
  commit: (
    mutate: (scene: SceneDocument) => SceneDocument,
    /** `noSlotReplace` (66-E E6b): the caller validated exactly this scene (AI apply), so no exclusive bedding slot is replaced behind its back. */
    options?: { transient?: boolean; noSlotReplace?: boolean },
  ) => void;
  /**
   * `options.fallbackMembers` (CV2-04g S2b): the other members of the product's family (loaded by the caller). A recessed
   * ceiling spot that does not fit at the drop point falls back to the largest smaller member that does.
   */
  addItem: (
    product: EditorProduct,
    position?: { x: number; z: number },
    /** `anchor` and `wallIndex` are the user's choice from the chooser (CV2-12c-2); without them the product's own anchor. */
    options?: { fallbackMembers?: readonly EditorProduct[]; anchor?: AnchorType; wallIndex?: number },
  ) => PlacementResult<string>;
  /**
   * CV2-12c-2: the layer above `addItem` the catalogue and the `?place=` link use. With one possible mode it places as
   * `addItem` does; with several it opens the chooser and answers `pending`. The caller has already checked the plan limit.
   */
  requestPlacement: (product: EditorProduct, options?: { fallbackMembers?: readonly EditorProduct[] }) => PlacementRequestResult;
  /** PRO-V1-8: places an off-platform product (`externalEditorProduct`) as a box of its size. It has no 3D model, which `addItem` refuses. */
  addExternalItem: (product: EditorProduct) => PlacementResult<string>;
  /** PRO-V1-8: takes out the off-platform items a save refused (their product is gone from the project) and says so; false when none is left. */
  dropRefusedExternal: (ids: readonly string[]) => boolean;
  placementChoice: (PlacementIntent & { options: PlacementOption[] }) | null;
  /**
   * A wall is being picked; `active` is the eligible wall the arrows or the pointer are on (a room wall index). `locked`
   * after an arrow selection: from then on the pointer no longer moves `active`.
   */
  placementPick: (PlacementIntent & { active: number; reason: string | null; locked: boolean }) | null;
  choosePlacementMode: (mode: AnchorType) => void;
  cyclePlacementWall: (delta: number) => void;
  /** Pointer over a wall: an eligible one becomes active, another shows why it cannot take the item. */
  hoverPlacementWall: (wallIndex: number) => void;
  /** The pointer left a wall: its reason goes with it. */
  leavePlacementWall: () => void;
  /** Places on `wallIndex` (default: the active wall), at `point` or in its middle. */
  placeOnPickedWall: (wallIndex?: number, point?: { x: number; z: number }) => void;
  cancelPlacement: () => void;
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
   * 66-E E6a: switches a layer-0 draped-bedding guest (a product with drape and fold metadata) between draped and folded in ONE undo
   * step: `fold` is set or cleared, the spot of the new state is derived again and the guest and the upper layers are re-seated. A
   * refusal (`editor.surface.fold-fit`, `fold-required`, `fold-invalid`) changes nothing; a guest without fold metadata, or already in
   * the target state, is a no-op (ok). A forced fold is NOT remembered across a bed replace or a reload: the state is re-resolved there.
   */
  setBeddingFold: (guestId: string, folded: boolean) => PlacementResult;
  /**
   * Task 58-A: copies a placed item (product, variant, pose, mount, its `lighting.fixtures` entry) to the nearest free
   * spot (`findDuplicatePlacement`) in ONE undo step and selects the copy. Guests, captured links and the shared
   * `fixtureItemId` are not copied. The plan limit is `placementLimit`; while it is unknown the copy is quietly refused
   * (`LIMIT_UNKNOWN`, no notice). Refusals raise the matching notice: `QUOTA` (editor.placementLimit), `NO_SPACE`
   * (editor.duplicateNoSpace), `NO_3D`.
   */
  duplicateItem: (id: string) => PlacementResult<string>;
  /**
   * The signed-in user's placements-per-design limit, set by EditorPage: a number, null (unlimited) or undefined
   * (not loaded yet).
   */
  placementLimit: number | null | undefined;
  /**
   * Task 61-H: saves the open design now (EditorPage's save, the same as Ctrl+S); resolves to an error text, or null when
   * it saved. The room form awaits it before a room PATCH, so the server checks every design of the room from its
   * stored copy. Undefined outside EditorPage (tests, read-only views). `noNavigate`: a refused quota is a plain failure, no trip to /plans.
   */
  flushDesignSave: ((options?: { noNavigate?: boolean }) => Promise<string | null>) | undefined;
  /** Task 61-H review 5: a room save (design flush + room PATCH) is running; design autosave waits for it. */
  roomSavePending: boolean;
  /** CV2-19 C: a counter, > 0 while a default-door sequence of a new room runs; autosave waits (a save would race the door POSTs' `baseVersion`). */
  autosaveHold: number;
  /**
   * CV2-05v-3b: switches a placed item to a sibling of its product family (colour, material or size option), keeping its
   * id and pose, in ONE undo step. `current` is the freshly fetched present product (defaults to the cached one). The mount
   * decision is `familySwapPlan`; a swap whose new size collides or leaves the room still applies, with a notice and a
   * one-tap undo (no automatic nudge). Resolves to a translation key on refusal, with nothing changed.
   */
  swapFamilyMember: (itemId: string, product: EditorProduct, current?: EditorProduct) => PlacementResult;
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
  /**
   * Task 61-D: sets a hanging (CEILING, rod-hung) item's drop below the lowest local ceiling over it, in metres:
   * clamped to `dropRange` (bottom never under HANG_MIN_BOTTOM), 1 cm steps, flush within 3 cm. Goes through
   * `moveItem`, so a drag is one undo entry (`setDragging`) and a toolbar commit is one entry. No-op for any other item.
   */
  setItemDrop: (id: string, drop: number) => void;
  rotateItem: (id: string, deltaRadians: number) => void;
  setRotation: (id: string, radians: number) => void;
  removeItem: (id: string) => void;
  /**
   * Several items as ONE undo step (the chat remove card): the same plan as `removeItem` per id (guests on or in a removed item go too, a
   * run left empty goes with its corner entry). Refused, with nothing changed, for a missing id or a member of a modular group (that
   * one leaves through its own dialog). `removed` counts every item that left, guests included.
   */
  removeItems: (ids: readonly string[]) => { ok: true; removed: number } | { ok: false; reason: string };
  setVariant: (id: string, variantId: string | null) => void;
  setFloor: (material: string | MaterialRef) => void;
  setWall: (material: string | MaterialRef, wallIndex?: number) => void;
  /**
   * 51-B: paints a column or interior wall (a library key or a surface product), or with null
   * returns it to the room's default wall material. One undo step.
   */
  setStructureMaterial: (structureId: string, material: string | MaterialRef | null) => void;
  /**
   * 54-C / 57-D: curtain rails. A window has at most one: a ceiling korniş (`CEILING`) or a wall
   * rail (`WALL`, height adjustable). Adding one over a window (by its opening id; refused, false,
   * when the window already has one), changing its length, mount or height, or removing it is one
   * undo step each; the curtains on it are re-hung on its rod. Removing a rail removes the curtains
   * on it in the same step.
   */
  addCurtainRail: (openingId: string, mount?: CurtainRailMount) => boolean;
  setCurtainRailLength: (railId: string, length: number) => void;
  setCurtainRailMount: (railId: string, mount: CurtainRailMount) => void;
  setCurtainRailHeight: (railId: string, height: number) => void;
  removeCurtainRail: (railId: string) => void;
  /**
   * CV2-21c: the layered-rail actions. All of them need `curtainLayersEnabled` (the controls are hidden without it); each is one undo step.
   * `setCurtainRailLayerCount` grows (an empty layer appended; a ceiling korniş refuses a new track over a recessed spot), shrinks
   * (occupied upper layers compact into free lower ones; curtains that still do not fit are deleted only with `confirmed`, else
   * `reason: 'CONFIRM'` with `params.count`), or turns a legacy rail into a layered one (an overlapping stack is split, O5).
   */
  setCurtainRailLayerCount: (railId: string, count: number, options?: { confirmed?: boolean }) => PlacementResult;
  /** Hangs `product` (or the SIZE-family member that fits the layer span best, from `options.familyMembers`) on the free layer `layer`. */
  addCurtainToLayer: (railId: string, layer: number, product: EditorProduct, options?: { familyMembers?: readonly EditorProduct[] }) => PlacementResult<string>;
  swapCurtainLayers: (railId: string, a: number, b: number) => PlacementResult;
  /**
   * CV2-21d: opens (1) or closes (0, removes the key) the curtain on layer `layer` of a layered rail: its panels gather toward their stack sides and the
   * window lets more light through. Needs a curtain in the slot; one undo step; flag on only.
   */
  setCurtainLayerOpen: (railId: string, layer: number, open: number) => PlacementResult;
  /** Moves a slotted curtain one layer towards the room (`forward`) or the window (`backward`), swapping with what is there. */
  moveCurtainLayer: (itemId: string, direction: 'forward' | 'backward') => PlacementResult;
  /** "Katmanlara ayır": splits the overlapping stack of a legacy rail into layers (side-by-side curtains stay unassigned). */
  splitCurtainStack: (railId: string) => PlacementResult;
  /** Opens the perde picker scoped to one layer of a rail (`layerTarget`). */
  openCurtainLayerPicker: (railId: string, layer: number) => void;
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
  /**
   * CV2-19 C: the same change outside history (no undo step, no dirty): applied to the scene AND to every undo/redo entry, so an undo of an
   * earlier step keeps the product the (room-level, server-side) default door fit already made.
   */
  setOpeningProductQuiet: (openingId: string, product: { productId: string; variantId?: string } | null) => void;
  /**
   * AI-07 E6f: after an approved opening resize (the room PATCH already went through `setRoom`), fits the suggested product and
   * widens the curtain rails over the old opening span in ONE commit, so one undo takes both back (the room change stays, as
   * in task 50-A). Locked like every editing action while a proposal is pending or in review.
   */
  fitOpeningProduct: (openingId: string, product: { productId: string }, railPatch?: OpeningRailPatch) => void;
  setExteriorLight: (
    patch: Omit<Partial<ExteriorLight>, 'colorTemp'> & {
      /** `null` clears back to the mode's implicit default (daylight white). */
      colorTemp?: number | null;
    },
    options?: { transient?: boolean },
  ) => void;
  resetExteriorLight: () => void;
  setFixtureLight: (
    itemId: string,
    patch: Omit<
      Partial<Pick<FixtureLight, 'on' | 'intensity' | 'colorTemp' | 'angle' | 'beam' | 'optic' | 'recess'>>,
      'colorTemp' | 'angle' | 'beam' | 'optic'
    > & {
      colorTemp?: number | null;
      /** SPOT only; `null` clears the override back to the profile default. */
      angle?: number | null;
      /** CV2-20, SPOT only: the FULL beam angle (10..150); `null` clears it. Writing it removes the legacy half-angle `angle`. */
      beam?: number | null;
      /** CV2-20, SPOT only: the accessory optic; `null` or `'CLEAR'` clears it (a stored CLEAR is never written). */
      optic?: FixtureLight['optic'] | 'CLEAR' | null;
      /** S7-02 (Işık-2): light profile id (validated against the product's allowed profiles); `null` clears back to product default / custom IES. */
      profileId?: string | null;
    },
    options?: { transient?: boolean },
  ) => void;
  /** CV2-14d: switches every fixture on or off in ONE history step (a no-op, and no step, when none changes). */
  setAllFixturesOn: (on: boolean) => void;
  /**
   * CV2-16c2 §2.4: places the default ceiling spots of a new room in ONE commit (one undo step): CEILING items flush under the local
   * ceiling, lamp entries at 3000 K, `lighting.defaultSpotIds` and `defaultSpotsOn: true`. Returns how many were placed.
   */
  addDefaultSpots: (product: EditorProduct, points: readonly (readonly [number, number])[]) => number;
  /**
   * CV2-19 C: the new-room defaults in ONE commit (one undo step): the default wall and floor catalogue products (keeping the scene's
   * built-in keys as the MaterialRef fallback) and, when `spots` is given, the default ceiling spots. A ref that already carries a
   * product is kept. Door products go through the server path (`useApplyOpeningProduct`), never through here.
   */
  applyNewRoomDefaults: (input: {
    wall?: EditorProduct | null;
    floor?: EditorProduct | null;
    spots?: { product: EditorProduct; points: readonly (readonly [number, number])[] } | null;
  }) => { wall: boolean; floor: boolean; spots: number };
  /**
   * CV2-19 C: the autosave fallback. Puts the built-in keys back for every wall/floor ref that still names a new-room default product
   * (the server refused it) AND whose target the refusal names (`target`), outside history, keeping the scene dirty so the retry saves it.
   * False when nothing of that target was stale.
   */
  restoreBuiltinSurfaces: (target: 'FLOOR' | 'WALL') => boolean;
  /** CV2-16c2: the "Varsayılan spotlar" switch; off keeps the spots placed and priced, without light or glow. One commit. */
  setDefaultSpotsOn: (on: boolean) => void;
  /** M9-1c2-c: the design-wide switch of lights from captured objects (`lighting.capturedLightsOn`; on removes the key). One commit. */
  setCapturedLightsOn: (on: boolean) => void;
  /**
   * CV3-10-4 (spec §4.2): the "Gizli LED" switch of every built-in strip (wall panels, recesses, storage `interior.led`): off writes
   * `lighting.builtInLedOn: false`, on removes the key (absent = on). Prices do not change. One commit.
   */
  setBuiltInLedOn: (on: boolean) => void;
  /** M9-1c2-c: one captured light's own on/off, in the fixture override map under `cap:<objectId>`. One commit. */
  setCapturedLightOn: (objectId: string, on: boolean) => void;
  /** CV2-16c2: "Varsayılan spotları kaldır": removes every default spot in one commit. */
  removeDefaultSpots: () => void;
  undo: () => void;
  redo: () => void;
  /**
   * `savedScene` is the scene the server stored; it becomes the validation baseline. `sent` is what the request carried:
   * an edit made while the save was in flight leaves the editor dirty (B7), instead of being marked saved unsaved.
   */
  /**
   * Task 68: `forDesignId` is the design the save was started for; when the store holds another design by now (the route
   * switched and `load()` ran) the result belongs to the old design and nothing changes. Omitted: always applied.
   */
  markSaved: (version: number, savedScene?: SceneDocument, sent?: { scene: SceneDocument; name: string }, forDesignId?: string) => void;
  /**
   * CV2-16d0b: the room PATCH rewrote this design on the server (rails and curtains followed a moved window). The editor keeps its own
   * scene (already reconciled by `setRoom`, with any edit made meanwhile) and takes only the new version, so the next autosave does
   * not conflict. History is untouched. GENEL-15: only the next version is taken. A jump means another device saved in between; its
   * work would be overwritten by the next save, so the version stays and that save is a conflict.
   */
  adoptDesignVersion: (version: number) => void;
  /**
   * PRO-V1-8: the off-platform products of the open design after a later read. A changed size or kind is validated at once (the save
   * would be refused for it), and a new issue is announced: the designer caused it on the project page. A drag validates when it ends.
   */
  takeExternalProducts: (products: EditorProduct[]) => void;
  /**
   * Revalidates once table models have arrived (`TableZoneLoader`). What it finds was not caused by the user, so the
   * notices take it as their baseline (no pill, no announcement). Does nothing while dragging.
   */
  refreshTableZones: () => void;
  setName: (name: string) => void;
  /**
   * Room geometry changed outside the scene (dimensions panel): re-validate, no undo entry. Only the rectangle resize
   * passes `wallSpanRemap` (P3-2f §5.5 point 4): the open design's curtain rails then follow it and their curtains are
   * re-hung; without it the rails are left alone.
   */
  setRoom: (room: RoomDocument, options?: { wallSpanRemap?: WallSpanRemap }) => void;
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
  setActiveOpening: (id: string | null) => void;
  requestStructureMove: (id: string, structures: RoomStructure[]) => void;
  finishStructureMove: (error?: string | null) => void;
  setActiveStructure: (id: string | null) => void;

  // ───────────── MOD-3b: modular groups (compositions) ─────────────
  /** The one guard (MOD-3 §3.2): the group an item is a member of, or null. */
  compositionOf: (itemId: string) => Composition | null;
  /** What the editor may do with the group of `itemId` (read-only fallback, layout, configure); null for a loose item. */
  groupAccessOf: (itemId: string) => GroupAccess | null;
  /**
   * Replaces the catalogue after a save (or a fresh read) and rebuilds the baseline from the saved scene. Systems already
   * held and not in `catalog` stay (a new group's ACTIVE system); `visibleProductIds` replaces the set.
   */
  setModularCatalogue: (catalogue: { catalog: ModularCatalog | null; visibleProductIds?: ReadonlySet<string> }) => void;
  setModularEnabled: (enabled: boolean) => void;
  /**
   * Opens the configurator sheet: first ends a drag, surface pick, wall pick, structure move and walkthrough, clears hover,
   * the toolbar position and the other sheet. `new` + `draft` is a `?compose=` handoff: the sheet is prefilled and nothing is
   * placed. Refused (false) for a read-only editor, with the flag off, or `reconfigure` of a group that cannot be configured.
   */
  openModularSheet: (request: ModularSheetRequest) => boolean;
  closeModularSheet: () => void;
  setPendingCameraPose: (pose: PendingCameraPose | null) => void;
  /**
   * S1-01 §4: saves the live 3D pose as a named camera of this design (outside undo, spec D2). Refused while the flag is off, in
   * the plan / 2D top / walkthrough views, during inspect or a camera flight, read-only or during an AI phase, for an empty or taken
   * name, and past `SAVED_CAMERAS_MAX`. The value is the new camera's id.
   */
  saveCamera: (name: string) => PlacementResult<string>;
  /** S1-01: renames a saved camera (outside undo); same name rules as `saveCamera`. Refused while the flag is off (the server would refuse the changed entry). */
  renameCamera: (id: string, name: string) => PlacementResult;
  /** S1-01: removes a saved camera (outside undo); allowed with the flag off (the server passes a removal). */
  deleteCamera: (id: string) => PlacementResult;
  /** S1-01: flies to a saved camera, switching to its view (and wall) first. A viewer action: read-only and AI phases may restore.
   * S1-04: `instant` lands on the pose without a flight (the render view). */
  restoreCamera: (id: string, options?: { instant?: boolean }) => PlacementResult;
  /** S1-01: the rig consumed the restore request `nonce` (a newer request is kept). */
  clearCameraRestore: (nonce: number) => void;
  /** PRO-V1-7b: puts back the view a batch of renders started from, without a flight. A view that has no `pose` (the plan, the walkthrough, 2D top) is only switched to. */
  restoreView: (view: { mode: CameraMode; elevationWall: number; pose: PendingCameraPose | null }) => void;
  /**
   * INS-00 §3.1: starts inspecting the selected item (or its composition). Refused (false) for a viewer or during an AI
   * phase (the editing guard), while already inspecting (exit first), for TOP_DOWN, FLOOR_PLAN and WALKTHROUGH, for an
   * unselected or missing item, and in any state the reconciler would clear at once. Switches the camera mode to ORBIT in
   * the same write, remembering the mode it left; the store never holds another mode while `inspect` is set.
   */
  enterInspect: (itemId: string) => boolean;
  /** Ends inspect (the × pill, Esc, back). A no-op during an AI phase: the reconciler clears then (R4). */
  exitInspect: () => void;
  /** The rig records the live pose it left, on enter (INS-3). */
  setInspectReturnPose: (pose: PendingCameraPose | null) => void;
  /** The rig reports that the inspect-owned switch to ORBIT has landed (INS-3). */
  markInspectSwitched: () => void;
  /**
   * "Odaya yerleştir": mints ids, pins the system revision, finds a free spot, clamps, lays out and commits once. Any local
   * catalogue BLOCK refuses before the quota check; the group counts as one placement; at most 4 groups and 8 modules.
   */
  addComposition: (draft: CompositionDraft, system: ModularPlacement) => ModularResult<string>;
  /** Yeniden yapılandır: applies the draft with `diffForReconfigure` in one commit (surviving modules keep ids and guests). */
  applyReconfigure: (compositionId: string, draft: CompositionDraft, options?: { confirmGuests?: boolean; products?: readonly EditorProduct[] }) => ModularResult<{ removedGuests: number }>;
  /** What `applyReconfigure` would remove beyond the group's own members, for the confirmation. */
  previewReconfigure: (compositionId: string, draft: CompositionDraft) => ModularResult<{ removedGuests: number }>;
  /** A member's own finish (`setModuleFinish`), or `null` to follow the group finish. One commit. */
  setMemberFinish: (itemId: string, finishKey: string | null, products?: readonly EditorProduct[]) => ModularResult;
  /** The group finish (`swapFinish`). One commit. */
  setGroupFinish: (compositionId: string, finishKey: string, products?: readonly EditorProduct[]) => ModularResult;
  /** Dağıt: the members become loose items (D6). Refused with the limit notice when they would exceed the plan limit. */
  ungroupComposition: (compositionId: string) => ModularResult;
  /** Kanepeyi sil: every member (and the guests on them) goes. */
  removeComposition: (compositionId: string) => ModularResult;
  /** Modülü çıkar: `removeModule` re-chains the neighbours. Refused for the last module. */
  removeModuleFromComposition: (itemId: string) => ModularResult;
  /** Non-drag alternatives of the viewport drag; they act on `compositionId` or the selected group. */
  rotateCompositionBy: (degrees: number, compositionId?: string) => ModularResult;
  nudgeComposition: (dx: number, dz: number, compositionId?: string) => ModularResult;
}

/** Move (or discard) a draft finish in both the current scene and its undo history. */
/**
 * 54-C / 57-D: hangs every curtain that sits along a rail's span (`railAt`, the same exact span
 * validation uses) on that rail: in front of the window, its top at the rail's effective rod
 * height (`railHeight`). With `before`, a curtain that hung on a rail there follows that rail by
 * id even if the rail got shorter under it. A curtain off every rail is left where it is
 * (validation blocks it).
 */
/** The rail a curtain at `along` metres on its wall hangs from, if any (the span plus a 0.3 m margin). */
export function railCarrying(
  rails: readonly CurtainRail[] | undefined,
  wallIndex: number | undefined,
  along: number,
): CurtainRail | undefined {
  return (rails ?? []).find(
    (r) => r.wallIndex === wallIndex && along >= r.offset - 0.3 && along <= r.offset + r.length + 0.3,
  );
}

export function hangCurtains(
  scene: SceneDocument,
  room: RoomDocument,
  products: Record<string, EditorProduct>,
  before?: SceneDocument,
): SceneDocument {
  const walls = wallsOf(room.floorPolygon);
  let changed = false;
  const items = scene.items.map((item) => {
    const product = effectiveProduct(item, products[item.productId]);
    const wall = item.wallIndex === undefined ? undefined : walls[item.wallIndex];
    if (!product || !wall || !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) return item;
    const along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
    const previous = before ? railAt(before.curtainRails, item.wallIndex, along) : null;
    const rail =
      railAt(scene.curtainRails, item.wallIndex, along) ??
      (previous ? (scene.curtainRails ?? []).find((r) => r.id === previous.id) : undefined);
    if (!rail) return item;
    const size = geometricSize(product);
    // CV2-21: a curtain on a layered rail hangs on its slot's line (unassigned = layer 0, the legacy line).
    const hung = curtainOnRail(rail, wall, along, size.height, railHeight(rail, room), size.width, layerOfCurtain(scene, rail.id, item.id) ?? 0);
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

/**
 * P3-2f §5.5 point 4: carries the curtain rails over a rectangle resize with the same rule as the openings, so a rail
 * stays over its window, then re-hangs the curtains on them. A rail that no longer fits is clamped onto its wall; one
 * longer than its wall is left for validation. Returns the same scene when no rail moves.
 */
function remapCurtainRails(
  scene: SceneDocument,
  room: RoomDocument,
  remap: WallSpanRemap,
  products: Record<string, EditorProduct>,
  /** Rails that are left alone (they follow their window by `reconcileOpeningBindings`). */
  skip: (rail: CurtainRail) => boolean = () => false,
): SceneDocument {
  const rails = scene.curtainRails;
  if (!rails?.length) return scene;
  const walls = wallsOf(room.floorPolygon);
  let changed = false;
  const remapped = remapWallSpans(remap.from, remap.to, rails);
  const next = remapped.map((moved, i) => {
    const rail = skip(rails[i]!) ? rails[i]! : moved;
    const wall = walls[rail.wallIndex];
    const fitted =
      wall && rail.length <= wall.length + 1e-6 && (rail.offset < 0 || rail.offset + rail.length > wall.length)
        ? { ...rail, offset: Math.max(0, Math.min(rail.offset, wall.length - rail.length)) }
        : rail;
    if (fitted !== rails[i]) changed = true;
    return fitted;
  });
  return changed ? hangCurtains({ ...scene, curtainRails: next }, room, products) : scene;
}

/** The scene with a door/window product fitted into (or, with null, taken out of) an opening's finish (task 50-A). */
function withOpeningProduct(
  s: SceneDocument,
  openingId: string,
  product: { productId: string; variantId?: string } | null,
): SceneDocument {
  const existing = s.openings ?? [];
  const { productId: _p, variantId: _v, ...rest } = existing.find((o) => o.openingId === openingId) ?? { openingId };
  const next: OpeningFinish = {
    ...rest,
    openingId,
    ...(product ? { productId: product.productId, ...(product.variantId ? { variantId: product.variantId } : {}) } : {}),
  };
  const others = existing.filter((o) => o.openingId !== openingId);
  // A finish left with nothing but its id is dropped, so taking a product out restores the
  // scene byte for byte when no style or colour was ever set.
  return { ...s, openings: Object.keys(next).length > 1 ? [...others, next] : others };
}

/** AI-07 E6f: the opening's span on its wall before the resize; rails that covered it follow the new opening. */
export interface OpeningRailPatch {
  oldSpan: { offset: number; width: number };
}

/**
 * AI-07 E6f: the scene after an approved opening resize: the product fitted, and every rail on the opening's wall whose span
 * covered the old opening (any rail, also one the user made; review M5e) widened to at least `railForOpening` of the resized
 * opening, never shrunk (a window rail's height never goes down; a door rail's height stays, as its default is the ceiling cap).
 * CV2-16g1b-3: the opening is a window or an outer-wall door. Curtains on a widened rail re-hang (`hangCurtains`). `room` is the resized room.
 */
export function fitOpeningScene(
  scene: SceneDocument,
  room: RoomDocument,
  openingId: string,
  product: { productId: string },
  products: Record<string, EditorProduct>,
  railPatch?: OpeningRailPatch,
): SceneDocument {
  const fitted = withOpeningProduct(scene, openingId, product);
  // CV2-16g1b-1a-i: a SURFACE barn takes no rail; the fitted scene already names the product just picked.
  const opening = room.openings.find(
    (o) => o.id === openingId && openingTakesCurtainRail(o, resolveOpeningProduct(fitted, o, products)?.product.opening),
  );
  const wall = opening ? wallsOf(room.floorPolygon)[opening.wallIndex] : undefined;
  if (!railPatch || !opening || !wall || !fitted.curtainRails?.length) return fitted;
  const { offset, width } = railPatch.oldSpan;
  let widened = false;
  const curtainRails = fitted.curtainRails.map((rail) => {
    const covers = rail.wallIndex === opening.wallIndex && rail.offset <= offset + 1e-6 && rail.offset + rail.length >= offset + width - 1e-6;
    if (!covers) return rail;
    const fresh = railForOpening(opening, wall, room, rail.id);
    const start = Math.min(rail.offset, fresh.offset);
    const end = Math.max(rail.offset + rail.length, fresh.offset + fresh.length);
    const height = opening.type === 'DOOR' ? rail.height : Math.max(rail.height, fresh.height);
    if (Math.abs(start - rail.offset) < 1e-6 && Math.abs(end - start - rail.length) < 1e-6 && Math.abs(height - rail.height) < 1e-6) return rail;
    widened = true;
    return { ...rail, offset: start, length: end - start, height };
  });
  return widened ? hangCurtains({ ...fitted, curtainRails }, room, products) : fitted;
}

/** 57-D: the ids of the curtains hanging on a rail (`railAt` along their wall). */
export function curtainsOnRail(
  scene: Pick<SceneDocument, 'items' | 'curtainRails'>,
  room: Pick<RoomDocument, 'floorPolygon'>,
  products: Record<string, EditorProduct>,
  railId: string,
): string[] {
  const walls = wallsOf(room.floorPolygon);
  return scene.items
    .filter((item) => {
      const product = effectiveProduct(item, products[item.productId]);
      const wall = item.wallIndex === undefined ? undefined : walls[item.wallIndex];
      if (!product || !wall || !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) return false;
      const along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
      return railAt(scene.curtainRails, item.wallIndex, along)?.id === railId;
    })
    .map((item) => item.id);
}

/** The id of the rail `item` hangs from, when it is a curtain on one. */
function railIdOfCurtain(
  scene: Pick<SceneDocument, 'curtainRails'>,
  room: Pick<RoomDocument, 'floorPolygon'>,
  products: Record<string, EditorProduct>,
  item: PlacedItem,
): string | null {
  const product = effectiveProduct(item, products[item.productId]);
  const wall = item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];
  if (!product || !wall || !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) return null;
  return railAt(scene.curtainRails, item.wallIndex, alongWall(wall, item.position.x, item.position.z))?.id ?? null;
}

/** The height of a placed item as it hangs (its configured or family size), 0 when its product is unknown. */
function hungHeight(item: PlacedItem, products: Record<string, EditorProduct>): number {
  const product = effectiveProduct(item, products[item.productId]);
  return product ? geometricSize(product).height : 0;
}

/** The height of the tallest curtain on a rail, 0 with none. */
function tallestCurtainOn(scene: SceneDocument, room: RoomDocument, products: Record<string, EditorProduct>, railId: string): number {
  return scene.items.reduce(
    (tallest, item) => (railIdOfCurtain(scene, room, products, item) === railId ? Math.max(tallest, hungHeight(item, products)) : tallest),
    0,
  );
}

/**
 * A WALL rail lower than a curtain `height` tall is raised to it, so the rod does not cut through the fabric, and its curtains are
 * re-hung. It goes no higher than `railHeight` allows under the local ceiling and is never lowered; a ceiling korniş is left alone.
 * The same scene object when the rail does not move.
 */
export function raiseWallRail(
  scene: SceneDocument,
  room: RoomDocument,
  products: Record<string, EditorProduct>,
  railId: string,
  height: number,
): SceneDocument {
  const rail = scene.curtainRails?.find((r) => r.id === railId);
  if (!rail || railMount(rail) !== 'WALL') return scene;
  const rod = railHeight(rail, room);
  if (height <= rod + 1e-6) return scene;
  // Whole centimetres, as the height field shows them; `railHeight` then applies the ceiling.
  const raised = railHeight({ ...rail, height: Math.ceil(height * 100 - 1e-6) / 100 }, room);
  if (raised <= rod + 1e-6) return scene;
  return hangCurtains(
    { ...scene, curtainRails: scene.curtainRails!.map((r) => (r.id === railId ? { ...r, height: raised } : r)) },
    room,
    products,
  );
}

/** `raiseWallRail` for the rail the curtain `itemId` hangs from, to that curtain's height. */
function raiseRailForCurtain(scene: SceneDocument, room: RoomDocument, products: Record<string, EditorProduct>, itemId: string): SceneDocument {
  const item = scene.items.find((i) => i.id === itemId);
  const railId = item ? railIdOfCurtain(scene, room, products, item) : null;
  return item && railId ? raiseWallRail(scene, room, products, railId, hungHeight(item, products)) : scene;
}

/** A move's landing: each curtain that ends on another rail than it started on raises that rail (`raiseRailForCurtain`). */
function raiseRailsForMovedCurtains(
  before: SceneDocument,
  after: SceneDocument,
  room: RoomDocument,
  products: Record<string, EditorProduct>,
): SceneDocument {
  if (!after.curtainRails?.length || before.items === after.items) return after;
  const started = new Map(before.items.map((i) => [i.id, i]));
  return after.items.reduce((next, item) => {
    const was = started.get(item.id);
    if (!was || was === item) return next;
    const railId = railIdOfCurtain(after, room, products, item);
    if (!railId || railId === railIdOfCurtain(before, room, products, was)) return next;
    return raiseRailForCurtain(next, room, products, item.id);
  }, after);
}

/** CV2-21 N4: shown when a curtain cannot take a layer of a layered rail (all taken, or the flag is off). */
export const CURTAIN_LAYERS_FULL = 'editor.curtainRail.layers.full';

/**
 * CV2-21: the layer a curtain takes on `rail`. A rail without `layers` has no layers to choose (null layer: the legacy line, nothing
 * written). On a layered rail a curtain already in a slot keeps it; any other curtain needs a free layer, which writing a slot makes
 * a flag change: flag off is refused; flag on takes the auto-order free layer (`autoOrderLayer`), none free is refused too.
 * `itemId` is the curtain's id when it already exists (a replace, a re-mount, a drag).
 */
function curtainLayerChoice(
  scene: SceneDocument,
  rail: CurtainRail,
  product: Pick<EditorProduct, 'name' | 'slug'>,
  products: Record<string, EditorProduct>,
  layersEnabled: boolean,
  itemId?: string,
): { railId: string; layer: number | null } | { refused: true } {
  if (!rail.layers) return { railId: rail.id, layer: null };
  const kept = itemId === undefined ? null : layerOfCurtain(scene, rail.id, itemId);
  if (kept !== null) return { railId: rail.id, layer: kept };
  if (!layersEnabled) return { refused: true };
  const free = autoOrderLayer(rail, curtainLayerRole(product), slotOccupantRole(scene, dimsOf(products)));
  return free === null ? { refused: true } : { railId: rail.id, layer: free };
}

/**
 * CV2-21: `itemId` names one slot of `railId` (`layer`), and no other: every slot that names it elsewhere is cleared, so a curtain that
 * leaves a rail never leaves a stale slot behind (`railId` null clears it everywhere). The same scene object when nothing changes.
 */
function slotCurtain(scene: SceneDocument, itemId: string, railId: string | null, layer: number | null): SceneDocument {
  if (!scene.curtainRails?.some((r) => r.layers)) return scene;
  let changed = false;
  const curtainRails = scene.curtainRails.map((rail) => {
    if (!rail.layers) return rail;
    const want = rail.id === railId ? layer : null;
    const at = rail.layers.findIndex((l) => l.itemId === itemId);
    if (at === want || (at < 0 && want === null)) return rail;
    changed = true;
    const layers = rail.layers.map((l, k) => {
      if (k === at) {
        // The open fraction leaves with the curtain (F1): a curtain added to a slot later starts closed.
        const { itemId: _gone, open: _open, ...rest } = l;
        return rest;
      }
      return l;
    }).map((l, k) => {
      if (k !== want) return l;
      const { open: _stale, ...rest } = l as CurtainRailLayer;
      return { ...rest, itemId };
    });
    return { ...rail, layers };
  });
  return changed ? { ...scene, curtainRails } : scene;
}

type CurtainHung = { x: number; y: number; z: number; wallIndex: number; rotationY: number; railId: string; layer: number | null };

/** CV2-21c: the notice keys of the layer actions. */
export const CURTAIN_LAYERS_DISABLED = 'editor.curtainRail.layers.disabled';
export const CURTAIN_LAYERS_RECESS_BLOCKED = 'editor.curtainRail.layers.recessBlocked';
/** The same refusal worded for the WALL to CEILING switch (the tracks of a 2-3 layer rail, not one new layer). */
export const CURTAIN_LAYERS_RECESS_BLOCKED_MOUNT = 'editor.curtainRail.layers.recessBlockedMount';

/** CV2-21c: the curtains hanging on `rail` as the legacy split reads them (centre along the wall, width, role, name). */
export function railCurtainsOf(
  scene: SceneDocument,
  room: RoomDocument,
  products: Record<string, EditorProduct>,
  rail: CurtainRail,
): RailCurtain[] {
  const walls = wallsOf(room.floorPolygon);
  const out: RailCurtain[] = [];
  for (const item of scene.items) {
    const product = effectiveProduct(item, products[item.productId]);
    const wall = item.wallIndex === undefined ? undefined : walls[item.wallIndex];
    if (!product || !wall || !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) continue;
    const along = alongWall(wall, item.position.x, item.position.z);
    if (railAt(scene.curtainRails, item.wallIndex, along)?.id !== rail.id) continue;
    out.push({ id: item.id, along, width: geometricSize(product).width, role: curtainLayerRole(product), name: product.name });
  }
  return out;
}

/**
 * CV2-21c (R2): whether the ceiling tracks of `railId` in `after` cross a recessed ceiling spot that `before` did not already conflict
 * with: the editor's validator runs on both and the rail's `recess-overlap` BLOCKs are compared.
 */
function layerTracksHitRecess(get: () => EditorState, before: SceneDocument, after: SceneDocument, railId: string): boolean {
  const { room, products, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline } = get();
  if (!room) return false;
  const count = (scene: SceneDocument) =>
    validateEditorScene(room, scene, products, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline, { skipWalkway: true })
      .issues.filter((i) => i.severity === 'BLOCK' && i.details?.railId === railId).length;
  return count(after) > count(before);
}

/**
 * 57-D: where a new curtain hangs: on the rail nearest the drop point, or without one on the first
 * rail that has no curtain yet (else the first rail), centred on it. Null when the room has no rail.
 * 57-D review: `slot` spreads several curtains of one bundle along the same rail (slot `index` of
 * `count` is centred in its own equal share of the rail) so they do not stack; every curtain stays
 * fully on its rail (`curtainOnRail` with its width).
 * CV2-21 (N4): on a layered rail the curtain takes its layer (`curtainLayerChoice`); `{ refused }` when it cannot (flag off, or no free
 * layer). `options.noLayers` (a bundle) refuses a layered rail outright until 21c lays bundles out in layers.
 */
function curtainPlacement(
  room: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  product: EditorProduct,
  position?: { x: number; z: number },
  slot?: { index: number; count: number },
  options: { layersEnabled?: boolean; itemId?: string; noLayers?: boolean } = {},
): CurtainHung | { refused: true } | null {
  const walls = wallsOf(room.floorPolygon);
  const rails = (scene.curtainRails ?? []).filter((r) => walls[r.wallIndex]);
  if (rails.length === 0) return null;
  const mid = (r: (typeof rails)[number]) => {
    const wall = walls[r.wallIndex]!;
    const a = r.offset + r.length / 2;
    return [wall.start[0] + wall.dir[0] * a, wall.start[1] + wall.dir[1] * a] as const;
  };
  const rail = position
    ? rails.reduce((best, r) => {
        const [bx, bz] = mid(best);
        const [rx, rz] = mid(r);
        return Math.hypot(rx - position.x, rz - position.z) < Math.hypot(bx - position.x, bz - position.z) ? r : best;
      })
    : (rails.find((r) => curtainsOnRail(scene, room, products, r.id).length === 0) ?? rails[0]!);
  const choice = options.noLayers && rail.layers ? { refused: true as const } : curtainLayerChoice(scene, rail, product, products, options.layersEnabled === true, options.itemId);
  if ('refused' in choice) return { refused: true };
  const wall = walls[rail.wallIndex]!;
  const along =
    slot && slot.count > 1 && !rail.layers
      ? rail.offset + (rail.length * (slot.index + 0.5)) / slot.count
      : position
        ? alongWall(wall, position.x, position.z)
        : rail.offset + rail.length / 2;
  const size = geometricSize(product);
  const hung = curtainOnRail(rail, wall, along, size.height, railHeight(rail, room), size.width, choice.layer ?? 0);
  const rotationY = normalizeAngle(Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]));
  return { x: hung.x, y: hung.y, z: hung.z, wallIndex: rail.wallIndex, rotationY, railId: rail.id, layer: choice.layer };
}

/** 57-D: whether a curtain item hangs on a rail right now. */
function curtainsOnRailOf(
  scene: Pick<SceneDocument, 'curtainRails'>,
  room: RoomDocument,
  item: PlacedItem,
  product: EditorProduct,
): boolean {
  const wall = item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];
  if (!wall || !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) return false;
  return !!railAt(scene.curtainRails, item.wallIndex, alongWall(wall, item.position.x, item.position.z));
}

/** 57-D: a curtain-category product (it may only ever hang from a korniş or a rail). */
function isCurtainProduct(product: Pick<EditorProduct, 'categorySlug'>): boolean {
  return CURTAIN_CATEGORIES.has(product.categorySlug ?? '');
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

// S1-03b: the CV2-16a light-quality preference (`keyif.editor.lightQuality`) is gone with the live area lights; an old stored value
// is simply never read.

/** Plan zoom plus the matching zoom-button limits. */
function planZoomState(planZoom: number) {
  return { planZoom, zoomAtLimit: zoomLimitsOf(planZoom, PLAN_ZOOM) };
}

const dimsCache = new WeakMap<object, Map<string, ProductDims>>();
/**
 * Shared `productDimsOf` mapper (the server builds its dims with the same function), CV2-09a2. Built once
 * per `products` identity: callers read it, never write it (the drag path asks several times per frame).
 */
export function dimsOf(products: Record<string, EditorProduct>): Map<string, ProductDims> {
  const cached = dimsCache.get(products);
  if (cached) return cached;
  const m = new Map<string, ProductDims>();
  for (const p of Object.values(products)) m.set(p.id, productDimsOf({ ...p, drapeEnabled: beddingDrapeDeclared() }));
  dimsCache.set(products, m);
  return m;
}

const rootGeometryCache = new WeakMap<object, Map<string, RecessRootGeometry>>();
/** Strict-current root geometry for the recess queries, per query and never merged into `dimsOf`. Memoised per `products` identity (09a2 review F5). */
export function recessRootGeometryMapOf(products: Record<string, EditorProduct>): Map<string, RecessRootGeometry> {
  const cached = rootGeometryCache.get(products);
  if (cached) return cached;
  const m = new Map<string, RecessRootGeometry>();
  for (const p of Object.values(products)) m.set(p.id, recessRootGeometryOf(p));
  rootGeometryCache.set(products, m);
  return m;
}

/** How a saved scene is shown under its room (task 43 / 57-D / 61 / CV3-03 §8.2 / CV2-12b): the steps `load` runs, not an edit. */
function adaptSavedScene(
  room: RoomDocument,
  saved: SceneDocument,
  map: Record<string, EditorProduct>,
  templates: TemplateCatalog,
): SceneDocument {
  // Designs saved before task 43 may hold a spot or curtain pulled down from the ceiling.
  // CV2-12b: the previous room is unknown here, so only wall items that are detached from their wall (or have no
  // wall) are put back flush; this is not an edit (not dirty, not undoable) and the baseline stays the saved scene.
  const attached = repairDetachedWallItems(room, saved, dimsOf(map));
  // 57-D: curtains back on their rail's rod line (the repair above may have pulled one flush).
  // Task 61 (S5, owner Q4): a chandelier or wall item saved under a higher ceiling (another design of this room)
  // goes flush with the ceiling when it pokes through; not dirty, not undoable, baselines from the saved scene.
  // CV3-03 §8.2: run poses are derived (and their guests carried) as the server stores them; not an edit either.
  // Merge with CV3: `liftUnderCeiling`, `settleFloorItems` and `resupportGuests` skip run members and their slot
  // guests, so the run poses derived here stand (the server's `ceilingOverflows` derives runs the same way).
  const derived = deriveRunPoses(room, pinFixedItems(room, attached, map, dimsOf(map)), dimsOf(map), templates);
  const pinned = hangCurtains(liftUnderCeiling(room, derived, map), room, map);
  // 61-H: the guest re-support is the shared engine step, so the server's room-save check (`adaptForLoad`) models
  // exactly this load.
  // 61-H review 3: floor items settle on their local floor first (a raised area may have been removed while this
  // design was closed), as `relevelForRoom` and the server's `adaptForLoad` do.
  const scene = resupportGuests(room, settleFloorItems(room, pinned), dimsOf(map), recessRootGeometryMapOf(map));
  return scene;
}

/** CV3-09s: `reseated` with every item of `carried` it dropped put back where `carried` had it (order kept). */
function keepRemoved(carried: SceneDocument, reseated: SceneDocument): SceneDocument {
  if (reseated.items.length === carried.items.length) return reseated;
  const byId = new Map(reseated.items.map((item) => [item.id, item]));
  return { ...reseated, items: carried.items.map((item) => byId.get(item.id) ?? item) };
}

/**
 * Task 61 (B4): how a scene follows a room edit, shared by `setRoom` (scene and every undo/redo entry) and the room
 * form's impact preview (`roomChangeImpact`). Order: re-attach wall items (CV2-12b) -> keep hanging drops (D1/D4, only
 * where the local ceiling changed) -> pin fixed items and normalise rails (57-D) -> hang curtains on their rods -> floor
 * relevel -> carry guests (a room edit cannot be refused, so a recess guest that no longer fits keeps its carried pose).
 * `oldRoom` null (nothing loaded yet) skips the steps that need the previous room. Pure.
 */
export function relevelForRoom(
  oldRoom: RoomDocument | null,
  newRoom: RoomDocument,
  original: SceneDocument,
  products: Record<string, EditorProduct>,
  runs?: { templates: TemplateCatalog; runPoses?: EditorFurnitureBaseline['runPoses'] },
  /** MOD-3b: the catalogue the groups are re-clamped with; default: the open design's. */
  modular: ModularCatalog | null = useEditorStore.getState().modularCatalog,
  /** P3-2f §5.5 point 4: a vertex-preserving rectangle resize; the rails that follow no window then follow the wall spans. */
  wallSpanRemap?: WallSpanRemap,
): SceneDocument {
  const reprojected = oldRoom ? reprojectWallItems(oldRoom, newRoom, original, dimsOf(products)) : original;
  // CV2-16d0b: rails and curtains follow their window, finishes of removed openings go; before the rods are re-hung below.
  const bound = reconcileOpeningBindings(oldRoom, newRoom, reprojected, dimsOf(products)).scene;
  // A rail over a window already followed it above (that rule also resizes it); moving it by the wall-span rule as well would
  // shift it twice, so only the rails that follow no window are remapped here. Which rails follow a window is decided on the
  // rails as they were BEFORE the reconcile (after it they sit over the moved window, not the old one), and skipped by id.
  const followsWindow = new Set(
    oldRoom ? (reprojected.curtainRails ?? []).filter((rail) => openingOfRail(rail, oldRoom.openings)).map((rail) => rail.id) : [],
  );
  const attached = wallSpanRemap ? remapCurtainRails(bound, newRoom, wallSpanRemap, products, (rail) => followsWindow.has(rail.id)) : bound;
  const kept = oldRoom ? keepHangingDrops(oldRoom, newRoom, attached, products) : attached;
  const pinned = hangCurtains(pinFixedItems(newRoom, kept, products, dimsOf(products)), newRoom, products);
  // The floor relevel is the shared engine step (61-H review 3), also used by `load` and the server's room-save check.
  // CV3-03 §8.3–8.4: it skips run members and their slot guests; their poses are derived for the new room here, carried
  // from the pre-edit poses (M2), before the other guests are carried.
  const settled = settleFloorItems(newRoom, pinned);
  const next = deriveRunPoses(newRoom, settled, dimsOf(products), runs?.templates ?? new Map(), original, runs?.runPoses);
  // MOD-3b §3.2: a group the new room no longer holds is re-clamped once as a whole (its members' x/z come only from
  // `applyCompositionLayout`); the floor relevel above already settled each member's `y`.
  // MOD-7 7a-5: the previous floor tells a wall moved flush to a group (re-clamped 5 mm off) from an unrelated edit.
  const carried = carryAndRelevel(newRoom, products, original, next, false).scene!;
  // CV3-09s §3.5: a storage run the room edit moved puts its guests back on a level that still holds them (a room edit cannot be
  // refused, so no notice: validation reports what is left). A guest the re-seat would remove (no floor spot in the room) is kept as
  // carried instead: a room edit never deletes silently, the BLOCK shows it (provisional, owner Q2).
  const reseated = runs ? keepRemoved(carried, reseatShelfGuests(original, carried, { room: newRoom, products: dimsOf(products), templates: runs.templates }).scene) : carried;
  return reclampGroups(reseated, newRoom, modular, oldRoom?.floorPolygon);
}

/**
 * The one editor entry to the shared validator. The baseline is the scene as loaded or last saved
 * (C1): an item kept with the same product and anchor after its category rule was narrowed is then
 * only a WARNING, exactly as on the server.
 */
/** The custom-furniture baseline of an empty saved scene (no runs, no templates): nothing is grandfathered. */
export const emptyFurnitureBaseline = (): EditorFurnitureBaseline =>
  customFurnitureBaselineOf({ items: [] }, new Map()) as EditorFurnitureBaseline;
const EMPTY_TEMPLATES: TemplateCatalog = new Map();

/**
 * CV3-04 §8.2: the run parts of the current scene through the one memoised selector, with exactly the inputs
 * `validateEditorScene` gives it (the baseline's catalogue and run memory, the products' dims), so the layer, `inRun`,
 * the W issues and the CostSheet all read one computation.
 */
/**
 * LV-8 ADR-1 §3.4: the open room as designed (facts plus the design's layer). The store keeps only the RAW room (facts: the room editors and
 * every save of the room read it); this selector is what design-evaluating readers take. `effectiveRoom` is memoised on (room, `scene.designZones`)
 * identity and returns the room itself when the scene has no layer.
 */
export const selectEffectiveRoom = (s: Pick<EditorState, 'room' | 'scene'>): RoomDocument | null => (s.room ? effectiveRoom(s.room, s.scene ?? undefined) : null);

export const selectRunParts = (s: Pick<EditorState, 'room' | 'scene' | 'products' | 'customFurnitureBaseline'>) =>
  runPartsFor(s.room, s.scene, s.customFurnitureBaseline.templates ?? EMPTY_TEMPLATES, dimsOf(s.products), s.customFurnitureBaseline.runPoses);

/** The modular inputs of a validation (MOD-3 §3.1). */
export interface ModularContext {
  catalog: ModularCatalog | null;
  baseline: ModularBaseline | null;
  visibleProductIds: ReadonlySet<string> | undefined;
}

const modularContextOf = (s: Pick<EditorState, 'modularCatalog' | 'modularBaseline' | 'modularVisibleProductIds'>): ModularContext => ({
  catalog: s.modularCatalog,
  baseline: s.modularBaseline,
  visibleProductIds: s.modularVisibleProductIds,
});

/**
 * The baseline of the saved scene (MOD-3 §3.1), mirroring `customFurnitureBaseline`: with the catalogue of this load or save
 * (`modularBaselineOf` gets `null` without one, which runs no catalogue rules) and the same room and visible products
 * `validateScene` will get.
 */
function modularBaselineFor(
  saved: SceneDocument,
  room: RoomDocument,
  catalog: ModularCatalog | null,
  visibleProductIds: ReadonlySet<string> | undefined,
): ModularBaseline {
  return modularBaselineOf(saved, catalog, { room, ...(visibleProductIds ? { visibleProductIds } : {}) });
}

/** The match plan of `picks` over `base` for the editor's room, products and plan limit; validation is judged against the editor's baselines. */
function matchPlanFor(state: EditorState, base: SceneDocument, picks: readonly MatchPick[], options: { allowEdited?: boolean }): MatchApplyPlan {
  const { room, products } = state;
  const verdicts = new WeakMap<SceneDocument, ValidationResult>();
  const check = (candidate: SceneDocument) => {
    let v = verdicts.get(candidate);
    if (!v) {
      v = validateEditorScene(room!, candidate, products, state.validationBaseline, state.surfaceValidationBaseline, state.customFurnitureBaseline, { skipWalkway: true });
      verdicts.set(candidate, v);
    }
    return v;
  };
  return planMatchApply(
    { room: room!, scene: base, products, newId, allowEdited: options.allowEdited === true, blocksNew: (before, after) => newBlockIssues(check(before), check(after)).length > 0 },
    picks,
  );
}

export function validateEditorScene(
  room: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  baseline: PreviousAnchors,
  surfaceBaseline: PreviousSurfaceBindings,
  customBaseline: EditorFurnitureBaseline,
  options: ValidationOptions & { modularContext?: ModularContext } = {},
): ValidationResult {
  const dims = dimsOf(products);
  const templates = customBaseline.templates ?? EMPTY_TEMPLATES;
  // MOD-3b §3.1: the modular catalogue, baseline and visible products of the open design (an explicit `modularContext` wins:
  // `load` and `markSaved` validate before their state is set), so the editor computes the same COMPOSITION_* issues as the server.
  const { modularContext, ...validationOptions } = options;
  const modular = modularContext ?? modularContextOf(useEditorStore.getState());
  const zonesBaseline = options.previousDesignZones ?? useEditorStore.getState().designZonesBaseline;
  return validateScene(room, scene, dims, {
    recessRootGeometry: recessRootGeometryMapOf(products),
    // The loaded table models' legs and bases, for the tucked-chair check.
    tableObstacles: tableObstaclesFor(scene, products, dims),
    ...(zonesBaseline ? { previousDesignZones: zonesBaseline } : {}),
    ...(modular.catalog
      ? {
          modular: modular.catalog,
          ...(modular.baseline ? { previousModular: modular.baseline } : {}),
          ...(modular.visibleProductIds ? { visibleProductIds: modular.visibleProductIds } : {}),
        }
      : {}),
    ...validationOptions,
    previousAnchors: baseline,
    previousSurfaceBindings: surfaceBaseline,
    // CV3-03 §8.8: the server's S baseline plus the geometric one (the saved scene under the current room, memoised).
    previousCustomFurniture: withGeometry(customBaseline, room, dims),
    // CV3-01b-2 review C3: the editor always runs the template rules (an empty catalogue when the design has none).
    templates,
    // CV3-04 §6/§8.2: the run W issues from the same memoised `runPartsFor` the layer draws (computed once per change).
    ...(scene.kitchenRuns?.length ? { runParts: runPartsFor(room, scene, templates, dims, customBaseline.runPoses).result } : {}),
  });
}

/** The lowest local ceiling over an item's footprint (LV-5e: per-face minimum, see lowestCeilingOverItem.ts). */
function lowestCeilingOver(
  room: RoomDocument,
  x: number,
  z: number,
  size: { width: number; depth: number },
  rotationY: number,
): number {
  return lowestCeilingOverFootprint(room, x, z, size, rotationY);
}

/** Metres: how far an item taken off its wall is first stepped into the room (D6). */
const WALL_RELEASE_STEP = 0.02;

/**
 * Task 64: the outlines a floor or ceiling footprint must stay clear of: every column and interior wall, built ONCE per call path
 * (a pointer move). Rugs are exempt exactly as `STRUCTURE_COLLISION` exempts them (kind read from the item's effective dims, which is
 * what `itemDims` gives validation), so they get none and only the room clamp.
 */
function structureObstacles(room: RoomDocument, anchor: PlacedItem['anchor'], product: EditorProduct): Vec2[][] {
  if (!room.structures?.length || productKind(productDimsOf(product), anchor) === 'rug') return [];
  return room.structures.map((s) => structureCorners(s));
}

type FootprintBox = { cx: number; cz: number; width: number; depth: number; rotationY: number };

/** The nearest centre inside the room and clear of `obstacles` (`clampFootprintClear`); `from` keeps the item on the side it came from. */
function clampClearOfStructures(
  room: RoomDocument,
  obstacles: readonly (readonly Vec2[])[],
  footprint: FootprintBox,
  from?: { x: number; z: number },
): { cx: number; cz: number } {
  return clampFootprintClear(footprint, room.floorPolygon, { obstacles, ...(from ? { from: { cx: from.x, cz: from.z } } : {}) });
}

/** Whether the footprint overlaps one of `obstacles` the way `STRUCTURE_COLLISION` counts it. */
function overlapsObstacles(obstacles: readonly (readonly Vec2[])[], footprint: FootprintBox): boolean {
  if (obstacles.length === 0) return false;
  const corners = footprintCorners(footprint);
  return obstacles.some((o) => convexPolygonsOverlap(corners, o));
}

/** A call that leaves the item where it is (a height edit, a drop without a move) and finds it overlapping a structure: an older design (B5). */
function staysOnLegacyOverlap(
  obstacles: readonly (readonly Vec2[])[],
  footprint: FootprintBox,
  from: { x: number; z: number } | undefined,
  target: { x: number; z: number },
): boolean {
  if (!from || Math.hypot(from.x - target.x, from.z - target.z) > 1e-9) return false;
  return overlapsObstacles(obstacles, { ...footprint, cx: from.x, cz: from.z });
}

/** LV-8h §10: what a drag move did at a raised edge. `edge` is the engine's area-ring edge (`areaId`, `ring`, `index`). */
export interface PlacementHint {
  kind: 'magnet' | 'stepped' | 'blocked' | 'joinery';
  edge?: NonNullable<FloorPlacement['edge']>;
  /** Bumped on every new hint so a repeat restarts a flash. */
  seq: number;
}

/**
 * The hint for a floor placement result, or null when nothing happened at an edge (`ON_LEVEL`, `FLAT`, no result).
 * FOLLOW-UP (not in this step): the render of the hint (3 px accent line on the edge in the plan and 3D next to the riser meshes,
 * 200 ms flash on `stepped`, red outline on `blocked`, `editor.placement.*` strings) needs new drawing code and is left out; the
 * red state stays the validator's existing STEP_STRADDLE.
 */
export function placementHintOf(placement: FloorPlacement | undefined, seq: number): PlacementHint | null {
  if (!placement) return null;
  const kind =
    placement.reason === 'SNAPPED_TO_EDGE'
      ? 'magnet'
      : placement.reason === 'STEPPED_UP' || placement.reason === 'STEPPED_DOWN'
        ? 'stepped'
        : placement.reason === 'BLOCKED_STRADDLE'
          ? 'blocked'
          : // LV-8f: the position ran into a design joinery box or partial lining (the item stayed where it was).
            placement.reason === 'BLOCKED_JOINERY'
            ? 'joinery'
            : null;
  return kind ? { kind, ...(placement.edge ? { edge: placement.edge } : {}), seq: seq + 1 } : null;
}

/** LV-8h step 3 (bundle members): the y of the level a floor footprint fits; never moves it. */
function floorYForMember(roomFacts: RoomDocument, footprint: FootprintBox, product: EditorProduct, anchor: PlacedItem['anchor'], scene: SceneDocument): number {
  const room = effectiveRoom(roomFacts, scene);
  return resolveFloorPlacement({
    room,
    footprint,
    ...(productKind(productDimsOf(product), anchor) === 'rug' ? { ignoreStructures: true } : {}),
  }).y;
}

/**
 * Where a floor item comes to rest at `position` (CV2-07b D6, shared with `moveItem`):
 * snapped to a nearby wall when asked (floor items only), kept inside the room and out of columns and interior walls (task 64),
 * then set on the local floor — raised areas included, so never a plain `y = 0`. `from` (a move, a duplicate) keeps the item on
 * the side of a structure it came from; wall-to-floor and new items pass none.
 */
function settleOnFloor(
  roomFacts: RoomDocument,
  item: Pick<PlacedItem, 'anchor' | 'rotationY' | 'wallIndex' | 'compositionId'>,
  product: EditorProduct,
  position: { x: number; y: number; z: number },
  snap: boolean,
  from: { x: number; z: number } | undefined,
  out: { placement?: FloorPlacement; levelOnly?: boolean } | undefined,
  /** The scene being edited (its layer makes the designed rises levels); never read from the store. */
  scene: SceneDocument | undefined,
): { x: number; y: number; z: number } {
  // LV-8 ADR-1 §3.4: a floor item rests on the room as designed (designed rises are levels); the same object without a layer.
  const room = effectiveRoom(roomFacts, scene);
  // MOD-1a §3.3: a modular group member is placed by its group's layout, never snapped or clamped on its own (that
  // would pull it out of the layout); MOD-3's group operations replace this. It still rests on the local floor.
  if (item.compositionId !== undefined) return { x: position.x, y: floorElevationAt(room, position.x, position.z), z: position.z };
  const size = geometricSize(product);
  const rotationY = placedItemRotationY(item, room.floorPolygon);
  let { x, z } = position;
  const obstacles = structureObstacles(room, item.anchor, product);
  if (staysOnLegacyOverlap(obstacles, { cx: x, cz: z, width: size.width, depth: size.depth, rotationY }, from, position)) {
    return { x: position.x, y: floorElevationAt(room, position.x, position.z), z: position.z };
  }
  // LV-8h step 3: a room without raised areas takes exactly the code path it always had (byte-identical).
  const raised = (room.raisedAreas?.length ?? 0) > 0;
  if (snap && item.anchor === 'FLOOR') {
    const snapped = snapFootprintToWalls(
      { cx: x, cz: z, width: size.width, depth: size.depth, rotationY },
      room.floorPolygon,
      undefined,
      {
        openings: room.openings,
        // The opening-height test reads the floor the item will stand on, not the stale input y (spec §4 step 2). Only with
        // raised areas: a flat room keeps the input y it always used.
        y: raised ? levelOfFootprint(room, { cx: x, cz: z, width: size.width, depth: size.depth, rotationY }).y : position.y,
        height: size.height,
        heightMap: product.asset?.heightMap,
      },
      // Columns and interior walls attract furniture like the room's own walls (task 40).
      structureFaces(room.structures ?? []),
    );
    x = snapped.cx;
    z = snapped.cz;
  }
  // Never let a floor item leave the room or rest inside a column or interior wall.
  const clamped = clampClearOfStructures(room, obstacles, { cx: x, cz: z, width: size.width, depth: size.depth, rotationY }, from);
  // LV-8f: a room with design joinery runs the placement rules too (a box blocks a floor item), raised or not.
  const joinery = joineryPlacementInput(room, size.height);
  if ((!raised && !joinery.obstacles) || item.anchor !== 'FLOOR') return { x: clamped.cx, y: floorElevationAt(room, clamped.cx, clamped.cz), z: clamped.cz };
  // LV-8h §4 step 4: the level rule goes last, because it is the only one that can refuse. `previous` is the level the item
  // stands on now (the drag's level without any extra state), `from` its position before this move.
  const placement = resolveFloorPlacement({
    room,
    footprint: { cx: clamped.cx, cz: clamped.cz, width: size.width, depth: size.depth, rotationY },
    // `levelOnly` (a duplicate): the offset copy is a NEW item, so no slide: with `from` it would get an infinite budget and
    // could slide back toward the original's level; level choice only (budget 0).
    ...(from && !out?.levelOnly
      ? {
          from: [from.x, from.z] as [number, number],
          previous: { levelId: levelOfFootprint(room, { cx: from.x, cz: from.z, width: size.width, depth: size.depth, rotationY }).levelId },
        }
      : {}),
    attract: snap && !out?.levelOnly,
    ...(productKind(productDimsOf(product), item.anchor) === 'rug' ? { ignoreStructures: true } : {}),
    ...joinery,
  });
  if (out) out.placement = placement;
  // LV-8f: a move INTO a design joinery box (or partial lining) holds the item where it was (the box blocks it, like a column does); an item with
  // no previous position (a new one) keeps the asked-for position and the validator marks it (JOINERY_ITEM_OVERLAP).
  // A fast drag can jump over a box between two pointer events: the segment from -> target is swept in <= 10 cm steps (at most 60), so a box is never
  // tunnelled through. Only with joinery and a previous position; rugs ignore obstacles as above.
  const tunnelled = (): boolean => {
    if (!from || !joinery.obstacles || placement.reason === 'BLOCKED_JOINERY') return false;
    const dx = clamped.cx - from.x;
    const dz = clamped.cz - from.z;
    const steps = Math.min(60, Math.ceil(Math.hypot(dx, dz) / 0.1));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const probe = resolveFloorPlacement({
        room,
        footprint: { cx: from.x + dx * t, cz: from.z + dz * t, width: size.width, depth: size.depth, rotationY },
        ...(productKind(productDimsOf(product), item.anchor) === 'rug' ? { ignoreStructures: true } : {}),
        ...joinery,
      });
      if (probe.reason === 'BLOCKED_JOINERY') return true;
    }
    return false;
  };
  if (from && (placement.reason === 'BLOCKED_JOINERY' || tunnelled())) {
    if (out && placement.reason !== 'BLOCKED_JOINERY') out.placement = { ...placement, reason: 'BLOCKED_JOINERY' };
    return { x: from.x, y: floorElevationAt(room, from.x, from.z), z: from.z };
  }
  // BLOCKED_*: the position stays the step-3 one (the result returns it unchanged) and only the held level's y is used.
  return { x: placement.position[0], y: placement.y, z: placement.position[1] };
}

/**
 * The wall a new WALL product goes on (CV2-12a, never mid-air, never a wall shorter than the item): with a drop point the
 * nearest wall that holds it, else (or when that point is outside every usable wall) the first wall long enough. Null when
 * no wall is long enough, which the callers report as `editor.mount.noWall`.
 */
function wallForNewItem(
  room: RoomDocument,
  size: { width: number; depth: number },
  point?: { x: number; z: number },
): WallSegment | null {
  const walls = wallsOf(room.floorPolygon);
  const usable = (wall: WallSegment) => wallHasRoomFor(wall, room.structures, size);
  const fits = (wall: WallSegment) => wall.length >= size.width - 1e-6 && usable(wall);
  return (
    (point ? nearestMountWall(walls, [point.x, point.z], [point.x, point.z], size.width, usable) : null) ??
    walls.find(fits) ??
    null
  );
}

/** The not-yet-placed guest of a new item that goes on top of a host. */
function newSurfaceGuest(id: string, product: EditorProduct): PlacedItem {
  return {
    id,
    productId: product.id,
    assetVersion: product.asset?.version ?? 1,
    variantId: null,
    anchor: 'SURFACE',
    rotationY: 0,
    position: { x: 0, y: 0, z: 0 },
    origin: 'MANUAL',
  };
}

/** CV2-12c-2: the room walls a new WALL item of `size` can hang on: long enough and with a free stretch for it. */
export function eligibleMountWalls(room: RoomDocument, size: { width: number; depth: number }): number[] {
  return wallsOf(room.floorPolygon)
    .filter((wall) => wall.length >= size.width - 1e-6 && wallHasRoomFor(wall, room.structures, size))
    .map((wall) => wall.index);
}

/**
 * P3 review S4: a matcher (MATCH) surface guest that leaves its host (becomes a wall or floor root, a curtain) has no scanned replacement of its own,
 * so the server would refuse the origin on the first save: it becomes the user's own (MANUAL) placement. Anything else keeps its origin.
 */
function lostHostOrigin(item: PlacedItem): { origin?: 'MANUAL' } {
  return item.origin === 'MATCH' && item.parentItemId !== undefined ? { origin: 'MANUAL' } : {};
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
    (candidate) => wallHasRoomFor(candidate, room.structures, size),
  );
  if (!wall) return null;
  // Task 64: a new wall position is moved out of the stretches a column or interior wall blocks (no `from`: nearest allowed).
  const { x, z } = wallMountPoint(wall, clearAlong(wall, room.structures, size, alongWall(wall, cx, cz)), size);
  const rotationY = normalizeAngle(Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]));
  const y =
    pinnedHeight(room, { position: { x, y: 0, z }, anchor: 'WALL' }, product) ??
    defaultWallMountHeight(
      product.categorySlug,
      size.height,
      lowestCeilingOver(room, x, z, size, rotationY),
    );
  const { parentItemId: _parent, ...rest } = item;
  return { ...rest, ...lostHostOrigin(item), anchor: 'WALL', wallIndex: wall.index, rotationY, position: { x, y, z } };
}

/**
 * A wall item taken down onto the floor in front of its wall: still facing the way it faced on the
 * wall (D5), stepped clear of it, then settled like a dropped floor item (D6). An item whose wall
 * no longer exists keeps its stored angle and position.
 */
function standOnFloor(room: RoomDocument, item: PlacedItem, product: EditorProduct, scene: SceneDocument): PlacedItem {
  const wall =
    item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];
  const { wallIndex: _wallIndex, parentItemId: _parent, ...rest } = item;
  const rotationY = wall
    ? normalizeAngle(placedItemRotationY(item, room.floorPolygon))
    : item.rotationY;
  const host = item.parentItemId
    ? useEditorStore.getState().scene?.items.find((i) => i.id === item.parentItemId)
    : null;
  const hostProduct = host && effectiveProduct(host, useEditorStore.getState().products[host.productId]);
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
  const floorItem: PlacedItem = { ...rest, ...lostHostOrigin(item), anchor: 'FLOOR', rotationY };
  const position = settleOnFloor(
    room,
    floorItem,
    product,
    { x, y: floorElevationAt(effectiveRoom(room, scene), x, z), z },
    true,
    undefined,
    undefined,
    scene,
  );
  return { ...floorItem, position };
}

/**
 * CV3-01a-2 (review C-F3): a configured module, a run module or a slotted appliance (`isCustomFurnitureItem`, the engine's
 * predicate since MOD-1a). Its config describes its own product, so a replace, family swap or remount would carry it onto
 * another product; refused until 03 defines how a configured item is swapped.
 */
const CUSTOM_SWAP_REFUSED = 'editor.customFurniture.swapRefused';

/** The anchors a product may be placed on (CV2-07a); older payloads only carry its default. */
export const allowedAnchorsOf = (product: Pick<EditorProduct, 'anchorType' | 'allowedAnchors'>) =>
  product.allowedAnchors ?? [product.anchorType];

/**
 * Why a scanned object cannot be replaced by this product, as a translation key, or null when it can. The product only has to
 * allow the scanned anchor (CV2-07a, like `replaceItem`); a wall replacement follows the same wall-mount rules as `addItem`.
 */
export function capturedReplaceRefusal(
  state: { room: RoomDocument; scene: SceneDocument },
  id: string,
  product: EditorProduct,
  limit: number | null = null,
): string | null {
  const { room, scene } = state;
  const object = effectiveCapturedObjects(room, scene).find((o) => o.id === id && o.visible);
  if (!object || !capturedPermissions(object).replace) return 'common.error';
  if (!product.asset?.glbUrl) return 'editor.no3dModel';
  if (product.isBundle) return 'editor.surface.bundleRefused';
  const anchor = effectiveAnchor(object);
  if (!allowedAnchorsOf(product).includes(anchor)) return 'editor.replaceAnchorRefused';
  if (limit !== null && countedPlacements(scene, room) >= limit) return 'editor.placementLimit';
  if (anchor === 'WALL') {
    const refusal = wallMountRefusal(
      product,
      product.categorySlug,
      geometricSize(product),
      // LV-5e: the footprint after the remount is unknown here, so the wall rule reads the centre.
      ceilingElevationAt(room, object.position.x, object.position.z),
      { walls: wallsOf(room.floorPolygon) },
    );
    if (!refusal.ok) return `editor.mount.${refusal.reason}`;
  }
  return null;
}

/** CV2-05v-3b: how a placed item reaches a family sibling. Pure: the picker shows it for each option, the store applies it. */
export type FamilySwapPlan =
  | { kind: 'inPlace' }
  | { kind: 'remount'; target: 'WALL' | 'FLOOR' }
  | { kind: 'refused'; reason: string };

/**
 * Owner Q9 (2026-10-29): siblings whose mount differs are variants. The item keeps its anchor whenever the sibling allows
 * it; otherwise a FLOOR to WALL or WALL to FLOOR re-mount; anything involving a SURFACE or a CEILING needs the interactive
 * pick of `setItemAnchor` and is refused (the sibling stays reachable from the catalogue).
 */
export function familySwapPlan(
  item: Pick<PlacedItem, 'anchor'>,
  candidate: Pick<EditorProduct, 'anchorType' | 'allowedAnchors'>,
): FamilySwapPlan {
  const allowed = allowedAnchorsOf(candidate);
  if (allowed.includes(item.anchor)) return { kind: 'inPlace' };
  const target = candidate.anchorType;
  if (!allowed.includes(target)) return { kind: 'refused', reason: 'editor.replaceAnchorRefused' };
  const floorOrWall = (anchor: string) => anchor === 'FLOOR' || anchor === 'WALL';
  if (floorOrWall(item.anchor) && floorOrWall(target))
    return { kind: 'remount', target: target as 'WALL' | 'FLOOR' };
  return { kind: 'refused', reason: 'editor.family.mountSwapUnsupported' };
}

/**
 * Why `product` cannot replace the placed item's product right now, as a translation key, or null. Judged on FRESH data
 * (the picker's flags may be stale) and before any mutation. `replaceItem` itself has no CV2-12a wall guard (spec F4), so
 * it is applied here for a wall item and for a re-mount onto a wall.
 */
export function familySwapRefusal(
  state: { room: RoomDocument; scene: SceneDocument },
  itemId: string,
  product: EditorProduct,
  current: EditorProduct | undefined,
): string | null {
  const { room, scene } = state;
  const item = scene.items.find((i) => i.id === itemId);
  if (!item || !current) return 'editor.family.swapFailed';
  if (isCustomFurnitureItem(item)) return CUSTOM_SWAP_REFUSED;
  // `current` must still be the product the item holds NOW: it was fetched before an await, and the item may have been
  // replaced or undone meanwhile (a sibling of its former product could belong to another family).
  if (current.id !== item.productId) return 'editor.family.swapFailed';
  if (product.id === item.productId || !current.familyId || current.familyId !== product.familyId)
    return 'editor.family.notSibling';
  // An allow-list: a future MOUNT member (CV2-12g) is reached through `setItemAnchor`, never through this swap.
  if (!isPickerMember(product.familyAxis)) return 'editor.family.notSibling';
  if (!product.available) return 'editor.family.unavailable';
  if (!product.currentValidatedAsset) return 'editor.no3dModel';
  if (product.isBundle) return 'editor.surface.bundleRefused';
  const plan = familySwapPlan(item, product);
  if (plan.kind === 'refused') return plan.reason;
  const onWall = plan.kind === 'remount' ? plan.target === 'WALL' : item.anchor === 'WALL';
  if (onWall) {
    const wallSize = geometricSize(product);
    const refusal = wallMountRefusal(
      product,
      product.categorySlug,
      wallSize,
      // CV2-23 C0d: the sibling's size is known, so the wall rule reads the footprint where it would hang (same as the family picker).
      lowestCeilingForWallMount(room, item, wallSize),
      { walls: wallsOf(room.floorPolygon) },
    );
    if (!refusal.ok) return `editor.mount.${refusal.reason}`;
  }
  return null;
}

/**
 * The FLOOR to WALL (or WALL to FLOOR) leg of a family swap (`familySwapPlan` kind `remount`): the item takes the sibling's
 * product, `variantId: null` and the sibling's anchor with the existing `mountOnWall` / `standOnFloor` placement, hosted
 * guests are carried or the whole swap is refused, and ONE commit makes one undo step. The CV2-12a wall guard has already
 * run in `familySwapRefusal`. `replaceItem` and `setItemAnchor` are untouched.
 */
function remountForSwap(item: PlacedItem, product: EditorProduct, target: 'WALL' | 'FLOOR'): PlacementResult {
  const store = useEditorStore.getState();
  const { room, scene, products } = store;
  if (!room || !scene) return { ok: false, reason: 'editor.family.swapFailed' };
  if (claimsGroup(item)) return failGroup(CONFIGURE_GROUP);
  const swapped: PlacedItem = {
    ...item,
    productId: product.id,
    assetVersion: product.asset?.version ?? 1,
    variantId: null,
    // M9-4 P1c: another product is the user's own placement (a matcher item keeps MATCH only among its candidates, via the review sheet).
    ...(item.origin === 'MATCH' ? { origin: 'MANUAL' as const } : {}),
  };
  // 57-D review: a curtain only ever remounts onto a korniş or a rail (the nearest one), on its rod.
  if (CURTAIN_CATEGORIES.has(product.categorySlug ?? '')) {
    if (target !== 'WALL') return { ok: false, reason: 'editor.curtainRail.only' };
    const hung = curtainPlacement(room, scene, { ...products, [product.id]: product }, product, item.position, undefined, {
      layersEnabled: store.curtainLayersEnabled,
      itemId: item.id,
    });
    if (!hung) return { ok: false, reason: 'editor.curtainRail.needRail' };
    if ('refused' in hung) return { ok: false, reason: CURTAIN_LAYERS_FULL };
    const { parentItemId: _parent, ...rest } = swapped;
    const curtain: PlacedItem = {
      ...rest,
      anchor: 'WALL',
      wallIndex: hung.wallIndex,
      rotationY: hung.rotationY,
      position: { x: hung.x, y: hung.y, z: hung.z },
    };
    store.commit((s) =>
      raiseRailForCurtain(
        slotCurtain({ ...s, items: s.items.map((i) => (i.id === item.id ? curtain : i)) }, item.id, hung.railId, hung.layer),
        room,
        { ...products, [product.id]: product },
        item.id,
      ),
    );
    return { ok: true, value: undefined };
  }
  const next = target === 'WALL' ? mountOnWall(room, swapped, product) : standOnFloor(room, swapped, product, scene);
  if (!next) return { ok: false, reason: 'editor.mount.noWall' };
  const carried = carryAndRelevel(
    room,
    { ...products, [product.id]: product },
    scene,
    { ...scene, items: scene.items.map((i) => (i.id === item.id ? next : i)) },
    true,
  );
  if (!carried.scene) return { ok: false, reason: carried.failure ?? 'editor.recess.reasons.support' };
  const items = item.parentItemId ? reseatGuestHosts(carried.scene.items, new Set([item.parentItemId])) : carried.scene.items; // 66-D: upper bedding layers settle
  // Same host rules as `replaceItem` (siblings share their category, so the capabilities normally match; a data error must
  // still refuse the whole swap rather than leave a guest on a host that cannot carry it): each guest needs the capability
  // that fits it, `carriesItems` for an ordinary one and `acceptsRecessed` for a recessed one.
  const dimsAfter = dimsOf({ ...products, [product.id]: product });
  for (const guest of items.filter((i) => i.parentItemId === item.id)) {
    const recessedGuest = isRecessGuest(itemDims(guest, dimsAfter));
    const capable = hostAcceptsGuest(dimsAfter.get(product.id), next.anchor, itemDims(guest, dimsAfter));
    if (!capable)
      return {
        ok: false,
        reason: (recessedGuest ? recessNoticeKey('recess-host-disabled') : null) ?? 'editor.surface.replaceRefused',
      };
  }
  const isFixture = product.fixtureType !== 'NONE';
  store.addProducts([product]);
  store.commit((s) => ({
    ...s,
    items,
    // As `replaceItem`: a sibling that is not a light fixture no longer drives the room's fixture lighting.
    lighting: {
      ...s.lighting,
      ...(!isFixture && s.lighting.fixtureItemId === item.id ? { fixtureItemId: null } : {}),
      ...(!isFixture && s.lighting.fixtures
        ? { fixtures: s.lighting.fixtures.filter((fixture) => fixture.itemId !== item.id) }
        : {}),
      ...pruneDefaultSpotIds(s.lighting, new Set([item.id])),
    },
  }));
  return { ok: true, value: undefined };
}

/**
 * 60-A (S1): the `sheet` + `sheetSnap` patch every store action that opens or switches a panel uses, so the phone sheet's
 * height follows one rule (`nextSheetSnap`). `newSession` marks an explicit catalogue open.
 */
function sheetPatch(
  s: Pick<EditorState, 'sheet' | 'sheetSnap'>,
  sheet: Sheet,
  newSession = false,
): Pick<EditorState, 'sheet' | 'sheetSnap'> {
  return { sheet, sheetSnap: nextSheetSnap({ prevSheet: s.sheet, prevSnap: s.sheetSnap, nextSheet: sheet, newSession }) };
}

/** md and up in Tailwind terms (the sheet floats beside the viewport there instead of covering it). */
const isWideViewport = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)').matches === true;

/**
 * Task 66-A: where closing the catalogue goes back to, or null. The marker counts only while the catalogue still shows
 * the replacement or add it was set for (a replaced guest that still sits on the host, or an add on that host).
 */
function guestListReturnOf(
  s: Pick<EditorState, 'guestListReturn' | 'replaceTarget' | 'addOnTopHostId' | 'scene' | 'readOnly' | 'selectedId'>,
): { hostId: string } | null {
  const marker = s.guestListReturn;
  if (!marker || s.readOnly || !s.scene || !s.scene.items.some((i) => i.id === marker.hostId)) return null;
  const target = s.replaceTarget;
  // Tapping another item while the catalogue is open drops the return: closing it must not pull the selection back.
  if (s.selectedId !== marker.hostId && s.selectedId !== target?.id) return null;
  const live =
    target === null
      ? s.addOnTopHostId === marker.hostId
      : target.kind === 'item' && s.scene.items.some((i) => i.id === target.id && i.parentItemId === marker.hostId);
  return live ? marker : null;
}

/** The signature of an issue for the before/after comparison of a swap. */
const issueKey = (issue: { code: string; itemIds: string[] }) =>
  `${issue.code}|${[...issue.itemIds].sort().join(',')}`;

/** Issues of `severity` that involve `itemId` and were not there before. */
export function newIssuesFor(
  before: ValidationResult,
  after: ValidationResult | null,
  itemId: string,
  severity: 'BLOCK' | 'WARNING',
): number {
  return newIssuesWhere(before, after, itemId, (issue) => issue.severity === severity);
}

export function newIssuesWhere(
  before: ValidationResult,
  after: ValidationResult | null,
  itemId: string,
  matches: (issue: PlacementIssue) => boolean,
): number {
  const known = new Set(before.issues.map(issueKey));
  return (after?.issues ?? []).filter(
    (issue) => matches(issue) && issue.itemIds.includes(itemId) && !known.has(issueKey(issue)),
  ).length;
}

/**
 * CV2-16c2: the default-spot keys of a lighting block with the given items taken out of `defaultSpotIds` (both keys set to
 * `undefined` once no listed id is left, so a removed or replaced spot is never exempt or switched by the default-spots switch
 * again). Spread over the lighting block; returns nothing to change when no listed id is removed.
 */
function pruneDefaultSpotIds(
  lighting: SceneDocument['lighting'],
  removed: ReadonlySet<string>,
): Partial<SceneDocument['lighting']> {
  if (!lighting.defaultSpotIds?.some((id) => removed.has(id))) return {};
  const defaultSpotIds = lighting.defaultSpotIds.filter((id) => !removed.has(id));
  return defaultSpotIds.length ? { defaultSpotIds } : { defaultSpotIds: undefined, defaultSpotsOn: undefined };
}

/** The notice of a refused group operation (a drag raises it once, at the drop, like the other refused drags). */
function notifyGroup(key: string): void {
  if (useEditorStore.getState().dragging) {
    refusedDragNotice = key;
    return;
  }
  useEditorStore.setState((s) => ({ placementNotice: key, placementNoticeSeq: s.placementNoticeSeq + 1 }));
}

/**
 * MOD-3 §3.2: the member guard every mutator consults. Null for a loose item; otherwise the item, its group record (null when
 * the item claims a group that has no record or does not list it) and what the editor may do with it.
 */
function groupOfItem(itemId: string): { item: PlacedItem; comp: Composition | null; access: GroupAccess | null } | null {
  const s = useEditorStore.getState();
  const item = s.scene?.items.find((i) => i.id === itemId);
  if (!s.scene || !item || !claimsGroup(item)) return null;
  const comp = compositionOfItem(s.scene, itemId);
  return { item, comp, access: comp ? groupAccess(s.scene, s.modularCatalog, comp, { enabled: s.modularEnabled }) : null };
}

/** Why a group cannot be configured (finishes, Yeniden yapılandır, Modülü çıkar), as a notice key. */
export function configureRefusal(access: GroupAccess, enabled: boolean): string | null {
  if (access.readOnly) return 'editor.modular.readOnlyGroup';
  if (!enabled) return 'editor.modular.disabled';
  if (access.entry?.status !== 'ACTIVE') return 'editor.modular.unavailable';
  return null;
}

const failGroup = (reason: string, notice: string | null = reason): { ok: false; reason: string } => {
  if (notice) notifyGroup(notice);
  return { ok: false, reason };
};

/**
 * One group transform (move, turn, nudge) as ONE commit: `propose` builds the new group record, `relayoutGroup` clamps it into
 * the room and lets `applyCompositionLayout` write the members and the guests on them. `transient` is a mid-drag step
 * (`setDragging(false)` makes the undo entry). A transform that changes nothing commits nothing. `avoid` (task 64, move and nudge
 * only; a turn never gets it) stops the group at columns and interior walls. `snap` (default `true`, MOD-FIX-01 C) is the wall
 * snap of the clamp: move, nudge and drag keep it; a turn passes `false` (see {@link rotateGroup}).
 */
function transformGroup(
  target: { itemId: string } | { compositionId: string },
  propose: (comp: Composition, rev: ModularSystemRevPayload) => Composition,
  options: { transient?: boolean; avoid?: boolean; snap?: boolean } = {},
): ModularResult {
  const store = useEditorStore.getState();
  const { scene, room } = store;
  if (!scene || !room) return { ok: false, reason: 'NOT_FOUND' };
  const comp =
    'itemId' in target ? compositionOfItem(scene, target.itemId) : (scene.compositions ?? []).find((c) => c.id === target.compositionId) ?? null;
  if (!comp) return failGroup(CONFIGURE_GROUP);
  const access = groupAccess(scene, store.modularCatalog, comp, { enabled: store.modularEnabled });
  if (!access.canLayout || !access.rev) return failGroup('READ_ONLY', 'editor.modular.readOnlyGroup');
  const rev = access.rev;
  const proposed = propose(comp, rev);
  let failure: 'layout' | 'outside' | null = null;
  store.commit(
    (s) => {
      const result = relayoutGroup(s, room, rev, comp, proposed, {
        ...(options.avoid ? { avoidStructures: 'slide' as const } : {}),
        snap: options.snap ?? true,
      });
      if (!result.ok) {
        failure = result.reason;
        return s;
      }
      return result.changed ? result.scene : s;
    },
    { transient: options.transient ?? store.dragging },
  );
  if (failure) return failGroup(failure, failure === 'outside' ? 'editor.modular.outside' : 'editor.modular.layoutFailed');
  return { ok: true, value: undefined };
}

/**
 * MOD-7 7b-3 (MOD-7 §3.4): the drag of a free member (ottoman) moves only its pose, so its centre follows the pointer at
 * `world` (`moveFreeMember`: kept inside the room, at most `FREE_MAX_DISTANCE` from the sofa, a step beyond projected onto
 * the farthest passing point); the joined members stay and the guests on the ottoman ride with it (`applyCompositionLayout`).
 * Mid-drag steps are transient (`setDragging(false)` makes the one undo entry, `cancelDrag` restores the start); a refused
 * step leaves the ottoman where it last was and names the reason at the drop unless a later step passes. Like any commit it ends a rotation series (MOD-FIX-01 D). An overlap with a seat is allowed
 * and shows as the existing `COMPOSITION_SELF_OVERLAP` BLOCK, which the save refuses as for every BLOCK.
 */
function movePose(itemId: string, world: { x: number; z: number }): ModularResult {
  const store = useEditorStore.getState();
  const { scene, room } = store;
  if (!scene || !room) return { ok: false, reason: 'NOT_FOUND' };
  const comp = compositionOfItem(scene, itemId);
  if (!comp) return failGroup(CONFIGURE_GROUP);
  const access = groupAccess(scene, store.modularCatalog, comp, { enabled: store.modularEnabled });
  if (!access.canLayout || !access.rev) return failGroup('READ_ONLY', 'editor.modular.readOnlyGroup');
  const rev = access.rev;
  const moved = moveFreeMember(comp, rev, room, itemId, world);
  if (!moved.ok)
    return failGroup(
      moved.reason,
      moved.reason === 'too-far'
        ? 'configurator.reasons.too-far'
        : moved.reason === 'outside'
          ? 'editor.modular.outside'
          : 'editor.modular.layoutFailed',
    );
  // The notice at the drop reflects where the drag ends: a passing step forgets an earlier refused one.
  if (store.dragging) {
    refusedDragNotice = null;
    refusedDragParams = null;
  }
  const before = comp.modules.find((m) => m.itemId === itemId)?.pose;
  const after = moved.comp.modules.find((m) => m.itemId === itemId)?.pose;
  if (before && after && before.x === after.x && before.z === after.z && before.rotationY === after.rotationY)
    return { ok: true, value: undefined };
  store.commit((s) => applyCompositionLayout(withComposition(s, moved.comp), comp.id, rev, room), {
    transient: store.dragging,
  });
  return { ok: true, value: undefined };
}

/**
 * MOD-FIX-01 D: the start of the current run of rotations of one group, so turning back undoes the inward clamp a turn near a
 * wall needed. Module-level and NOT reactive (nothing renders from it). It is valid only while the scene is the very object the
 * last successful rotation committed: any other scene (another commit, undo, a load, `cancelDrag`) ends the series; redo back to
 * that exact scene resumes it, which is correct because it derives from the same base. `markSaved` and `setDragging` keep the
 * scene. A commit refused as RUN_LOCKED leaves the scene and the group unchanged, so storing the base against it is harmless.
 */
let rotationBase: { compositionId: string; base: Composition; scene: SceneDocument } | null = null;

/** Test helper: forget the rotation series (fixtures call it so one test's rotations never leak into the next). */
export function resetRotationBase(): void {
  rotationBase = null;
}

/**
 * MOD-FIX-01 C/D: the one group rotation behind `rotateCompositionBy` (GroupToolbar ±15°) and `setRotation`'s group branch
 * (`rotateItem`, R key, numeric input, rotation drag). The target angle is the group's current `rotationY` + `turn`; within a
 * series (see `rotationBase`) the group is rotated from the series' base to that angle, otherwise from where it is now. The clamp
 * never wall-snaps (`snap: false`), so a turn only moves the group as far as needed to stay inside the room, and turning back
 * returns it exactly. The base is stored only after a successful commit (read after it: `commit` replaces the scene); a refused
 * turn leaves it as it was. Mid-drag steps (`transient`) take part like any other: each is a rotation from the same base, so
 * dragging into a wall and back restores the group; `setDragging(false)` keeps the scene, so the series continues after the
 * drop, and `cancelDrag` restores the start scene, which ends it.
 */
function rotateGroup(target: { itemId: string } | { compositionId: string }, turn: number, options: { transient?: boolean } = {}): ModularResult {
  // A holder, not a `let`: TypeScript does not see the assignment inside the callback and would narrow it to `null`.
  const used: { series: { compositionId: string; base: Composition } | null } = { series: null };
  const result = transformGroup(
    target,
    (comp, rev) => {
      const series = rotationBase;
      const base =
        series && series.compositionId === comp.id && series.scene === useEditorStore.getState().scene ? series.base : comp;
      used.series = { compositionId: comp.id, base };
      return rotateComposition(base, rev, normaliseAngle(comp.rotationY + turn - base.rotationY));
    },
    { ...options, snap: false },
  );
  const scene = useEditorStore.getState().scene;
  if (result.ok && used.series && scene) rotationBase = { ...used.series, scene };
  return result;
}

/** `scene` without the items in `removed` (and their lighting entries, fixture link and captured replacements). */
export function withoutItems(scene: SceneDocument, removed: ReadonlySet<string>): SceneDocument {
  let next = scene;
  for (const edit of scene.capturedEdits ?? []) {
    if (edit.replacedByItemId && removed.has(edit.replacedByItemId))
      next = withCapturedEdit(next, edit.capturedId, { replacedByItemId: undefined });
  }
  return {
    ...next,
    items: scene.items.filter((i) => !removed.has(i.id)),
    lighting: {
      ...scene.lighting,
      ...(scene.lighting.fixtureItemId && removed.has(scene.lighting.fixtureItemId) ? { fixtureItemId: null } : {}),
      ...(scene.lighting.fixtures
        ? { fixtures: scene.lighting.fixtures.filter((fixture) => !removed.has(fixture.itemId)) }
        : {}),
      ...pruneDefaultSpotIds(scene.lighting, removed),
    },
  };
}

/** `scene` with the group record and the `compositionId` of its members gone (the members stay as loose items). */
function withoutComposition(scene: SceneDocument, compositionId: string): SceneDocument {
  const compositions = (scene.compositions ?? []).filter((c) => c.id !== compositionId);
  const items = scene.items.map((item) => {
    if (item.compositionId !== compositionId) return item;
    const { compositionId: _gone, ...rest } = item;
    return rest;
  });
  const { compositions: _all, ...rest } = scene;
  return compositions.length ? { ...rest, items, compositions } : { ...rest, items };
}

/** Everything that goes with `ids` (their guests, transitively), without the broken-group repair of `removalPlan`'s scene. */
function removedWithGuests(scene: SceneDocument, ids: readonly string[]): Set<string> {
  const removed = new Set<string>();
  for (const id of ids) for (const gone of removalPlan(scene, id).removed) removed.add(gone);
  return removed;
}

/** New ids for a draft's composition and modules (the configurator mints throwaway ones), keeping the joins. */
function remintedDraft(draft: CompositionDraft): CompositionDraft {
  const ids = new Map(draft.modules.map((m) => [m.itemId, newId()] as const));
  const id = (itemId: string) => ids.get(itemId) ?? itemId;
  return {
    ...draft,
    id: newId(),
    anchorItemId: id(draft.anchorItemId),
    modules: draft.modules.map((m) => ({
      ...m,
      itemId: id(m.itemId),
      ...(m.attach ? { attach: { ...m.attach, toItemId: id(m.attach.toItemId) } } : {}),
    })),
  };
}

/** The product ids of a group that the store (plus `extra`) must hold with a 3D model. */
const assetVersionFrom =
  (products: Record<string, EditorProduct>, extra: readonly EditorProduct[] = []) =>
  (productId: string): number | null => {
    const product = extra.find((p) => p.id === productId) ?? products[productId];
    return product?.asset?.glbUrl ? product.asset.version : null;
  };

/**
 * The BLOCKs a would-be scene adds for ONE group (`COMPOSITION_*` only): the local catalogue rules the server enforces before
 * it looks at the quota (MOD-1a security note), so a group refused here is never counted.
 */
function groupBlocks(
  room: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  compositionId: string,
  state: Pick<EditorState, 'validationBaseline' | 'surfaceValidationBaseline' | 'customFurnitureBaseline' | 'modularCatalog' | 'modularBaseline' | 'modularVisibleProductIds'>,
  catalog: ModularCatalog,
): PlacementIssue[] {
  const result = validateEditorScene(room, scene, products, state.validationBaseline, state.surfaceValidationBaseline, state.customFurnitureBaseline, {
    skipWalkway: true,
    modularContext: { catalog, baseline: state.modularBaseline, visibleProductIds: visibleWithMembers(state.modularVisibleProductIds, scene, compositionId) },
  });
  return result.issues.filter(
    (issue) => issue.severity === 'BLOCK' && issue.code.startsWith('COMPOSITION_') && issue.details?.compositionId === compositionId,
  );
}

/**
 * `visible` plus the product ids of `compositionId`'s members in `scene`: products a public ACTIVE read just brought in are
 * visible by definition, so the group's own `COMPOSITION_MEMBER_MISSING` check must not fail on them. Undefined stays undefined.
 */
function visibleWithMembers(visible: ReadonlySet<string> | undefined, scene: SceneDocument, compositionId: string): ReadonlySet<string> | undefined {
  const comp = scene.compositions?.find((c) => c.id === compositionId);
  if (!visible || !comp) return visible;
  const members = new Set(comp.modules.map((m) => m.itemId));
  return new Set([...visible, ...scene.items.filter((i) => members.has(i.id)).map((i) => i.productId)]);
}

/** Records the members' products of a group as visible in the store (before the commit that validates them). */
function extendVisible(scene: SceneDocument, compositionId: string): void {
  const store = useEditorStore.getState();
  const next = visibleWithMembers(store.modularVisibleProductIds, scene, compositionId);
  if (next !== store.modularVisibleProductIds) useEditorStore.setState({ modularVisibleProductIds: next });
}

/** A finish change as ONE commit: the new record, and every member's product, variant and asset version from the mapping. */
function commitFinish(
  compositionId: string,
  next: Composition,
  entry: ModularCatalogEntry,
  extra: readonly EditorProduct[] | undefined,
): ModularResult {
  const store = useEditorStore.getState();
  const { scene } = store;
  if (!scene) return { ok: false, reason: 'NOT_FOUND' };
  const synced = syncMemberProducts(withComposition(scene, { ...next, id: compositionId }), next, entry, assetVersionFrom(store.products, extra));
  if (isSyncError(synced)) return failGroup(synced.error === 'unmapped' ? 'editor.modular.finishUnavailable' : 'editor.modular.productsMissing');
  if (JSON.stringify(synced) === JSON.stringify(scene)) return { ok: false, reason: 'unchanged' };
  if (extra?.length) store.addProducts([...extra]);
  extendVisible(synced, compositionId);
  store.commit(() => synced);
  return { ok: true, value: undefined };
}

type ReconfigurePlan =
  | { ok: true; scene: SceneDocument; comp: Composition; removed: ReadonlySet<string>; guests: ReadonlySet<string> }
  | { ok: false; reason: string };

/**
 * Yeniden yapılandır (MOD-3 §3.4) without committing: `diffForReconfigure` keeps the surviving modules' ids, finishes and
 * guests, the anchor keeps its transform (or, when the anchor module goes, the first surviving module takes over at its
 * current pose), removed modules take their guests with them (`guests`, for the confirmation), and any local catalogue BLOCK
 * refuses the whole apply.
 */
function planReconfigure(compositionId: string, draft: CompositionDraft, extra?: readonly EditorProduct[]): ReconfigurePlan {
  const store = useEditorStore.getState();
  const { room, scene } = store;
  const old = scene?.compositions?.find((c) => c.id === compositionId);
  if (!room || !scene || !old) return { ok: false, reason: CONFIGURE_GROUP };
  const access = groupAccess(scene, store.modularCatalog, old, { enabled: store.modularEnabled });
  const refusal = configureRefusal(access, store.modularEnabled);
  const entry = access.entry;
  const rev = entry?.revisions.get(entry.currentRev);
  if (refusal || !entry || !rev) return { ok: false, reason: refusal ?? 'editor.modular.unavailable' };
  if (draft.modules.length > Math.min(MODULAR_LIMITS.maxModules, rev.rules.maxModules)) return { ok: false, reason: 'editor.modular.limitModules' };
  const diff = diffForReconfigure(old, { ...remintedDraft(draft), systemId: old.systemId, systemRev: entry.currentRev });
  const kept = new Set(diff.kept);
  const pose = (itemId: string) => scene.items.find((i) => i.id === itemId);
  // The anchor keeps its transform; if its module goes, the first surviving module becomes the anchor where it stands.
  const anchorId = kept.has(old.anchorItemId) ? old.anchorItemId : chainOrder(diff.comp).find((m) => kept.has(m.itemId))?.itemId;
  const anchorItem = anchorId ? pose(anchorId) : undefined;
  // MOD-7 7b: the draft's free members are posed in the draft anchor's frame; a different kept anchor re-bases them.
  const reanchored = anchorId ? reanchorComposition(diff.comp, rev, anchorId) : null;
  if (reanchored && !reanchored.ok) return { ok: false, reason: 'editor.modular.layoutFailed' };
  const comp: Composition = {
    ...(reanchored?.comp ?? diff.comp),
    ...(anchorId && anchorItem
      ? {
          anchorItemId: anchorId,
          position: anchorId === old.anchorItemId ? old.position : { x: anchorItem.position.x, z: anchorItem.position.z },
          rotationY: anchorId === old.anchorItemId ? old.rotationY : anchorItem.rotationY,
        }
      : { position: old.position, rotationY: old.rotationY }),
  };
  const removed = removedWithGuests(scene, diff.removed);
  const guests = new Set([...removed].filter((id) => !diff.removed.includes(id)));
  const products = { ...store.products, ...Object.fromEntries((extra ?? []).map((p) => [p.id, p])) };
  const synced = syncMemberProducts(withComposition(withoutItems(scene, removed), comp), comp, entry, assetVersionFrom(products));
  if (isSyncError(synced)) return { ok: false, reason: synced.error === 'unmapped' ? 'editor.modular.finishUnavailable' : 'editor.modular.productsMissing' };
  // MOD-3 §3.4: the anchor keeps its transform. No wall snap or clamp here (that is for an explicit move or drop, `setRoom` and a
  // new group); a group that no longer fits keeps its place and the validator shows the issue.
  const recorded = withComposition(synced, comp);
  const laid = applyCompositionLayout(recorded, comp.id, rev, room);
  if (!layoutComposition(comp, rev).ok) return { ok: false, reason: 'editor.modular.layoutFailed' };
  const placed = { ok: true as const, scene: laid, comp };
  // Before anything is committed, as on the server: a catalogue BLOCK refuses the apply.
  const catalog: ModularCatalog = store.modularCatalog ?? new Map();
  if (groupBlocks(room, placed.scene, products, comp.id, store, catalog).length) return { ok: false, reason: 'editor.modular.blocked' };
  return { ok: true, scene: placed.scene, comp: placed.comp, removed, guests };
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Metres between an item and its duplicate (task 58-A). */
const DUPLICATE_GAP = 0.1;

/** `scene` with `copy` added and the source item's `lighting.fixtures` entry copied to it (never `fixtureItemId`). */
function withDuplicate(scene: SceneDocument, sourceId: string, copy: PlacedItem): SceneDocument {
  const fixture = scene.lighting.fixtures?.find((f) => f.itemId === sourceId);
  return {
    ...scene,
    items: [...scene.items, copy],
    ...(fixture
      ? { lighting: { ...scene.lighting, fixtures: [...scene.lighting.fixtures!, { ...fixture, itemId: copy.id }] } }
      : {}),
  };
}

/**
 * Task 58-A: where a copy of `item` goes — the nearest candidate that adds no BLOCK of its own (existing unrelated
 * BLOCKs do not count), preferring one that overlaps nothing and never one inside the original. Candidates are normalised the way `moveItem` normalises a drag:
 * - FLOOR/CEILING: one and two steps of (width + 0.1 m) along the item's own ±x, (depth + 0.1 m) along ±z, then the
 *   diagonals; settled on the floor / clamped into the room.
 * - WALL: along the same wall, either side (`wallMountPoint`); a curtain only along its rail (`curtainOnRail`).
 * No candidate may overlap the original's footprint (a full rail or a cramped room has no spot).
 * - SURFACE: on the same host (`supportGuest`), else none.
 * Returns the copy (id `options.copyId`, origin MANUAL, no captured links) or null when no spot is free.
 */
export function findDuplicatePlacement(
  room: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  item: PlacedItem,
  options: {
    copyId?: string;
    previousAnchors?: PreviousAnchors;
    previousSurfaceBindings?: PreviousSurfaceBindings;
    customFurnitureBaseline?: EditorFurnitureBaseline;
    /** CV2-21 (N4): `features.curtainLayers`. Needed to copy a curtain of a layered rail (the copy takes the next free layer). */
    curtainLayersEnabled?: boolean;
    /** Out: for a curtain of a layered rail, the slot the copy takes (`railId`, `layer`), or `refused` (flag off, or no free layer). */
    layerOut?: { railId?: string; layer?: number; refused?: boolean };
  } = {},
): PlacedItem | null {
  const product = effectiveProduct(item, products[item.productId]);
  if (!product) return null;
  const copyId = options.copyId ?? `${item.id}-copy`;
  const base: PlacedItem = { ...item, id: copyId, origin: 'MANUAL' };
  const size = geometricSize(product);
  const subject = { ...product, anchor: item.anchor };
  const validate = (next: SceneDocument) =>
    validateEditorScene(
      room,
      next,
      products,
      options.previousAnchors ?? new Map(),
      options.previousSurfaceBindings ?? new Map(),
      options.customFurnitureBaseline ?? emptyFurnitureBaseline(),
      { skipWalkway: true },
    );
  const before = validate(scene);
  const walls = wallsOf(room.floorPolygon);
  const wall = item.wallIndex !== undefined ? walls[item.wallIndex] : undefined;
  const alongOf = (w: WallSegment, x: number, z: number) =>
    (x - w.start[0]) * w.dir[0] + (z - w.start[1]) * w.dir[1];

  const proposals: PlacedItem[] = [];
  let layeredCopy: { railId: string; layer: number } | null = null;
  // Task 63: a wall overlap is a BLOCK (never a fallback), so a wall copy searches wider before giving up.
  const steps = [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6];
  if (item.anchor === 'SURFACE') {
    const angle = item.rotationY;
    for (const [dx, dz] of planarOffsets(size)) {
      const x = item.position.x + Math.cos(angle) * dx + Math.sin(angle) * dz;
      const z = item.position.z - Math.sin(angle) * dx + Math.cos(angle) * dz;
      const supported = supportGuest(room, scene.items, products, { ...base, position: { ...item.position, x, z } }, true);
      if (supported) proposals.push(supported);
    }
  } else if (item.anchor === 'WALL' && wall) {
    const along = alongOf(wall, item.position.x, item.position.z);
    const rail = isCurtain(subject) ? (railAt(scene.curtainRails, wall.index, along) ?? nearestRail(scene.curtainRails, wall.index, along)) : null;
    // CV2-21 (N4): a copy on a layered rail goes to the next free layer at the same place along it (never beside it); none free, or the
    // flag off, is refused. A rail without layers keeps the along-the-rail offsets.
    if (rail?.layers) {
      const choice = curtainLayerChoice(scene, rail, product, products, options.curtainLayersEnabled === true);
      if ('refused' in choice) {
        if (options.layerOut) options.layerOut.refused = true;
        return null;
      }
      const hung = curtainOnRail(rail, wall, along, size.height, railHeight(rail, room), size.width, choice.layer ?? 0);
      if (options.layerOut) Object.assign(options.layerOut, { railId: choice.railId, layer: choice.layer ?? 0 });
      layeredCopy = { railId: choice.railId, layer: choice.layer ?? 0 };
      proposals.push({ ...base, position: { x: hung.x, y: hung.y, z: hung.z } });
    }
    for (const k of rail?.layers ? [] : steps) {
      const target = along + k * (size.width + DUPLICATE_GAP);
      let position: PlacedItem['position'];
      if (rail) {
        const hung = curtainOnRail(rail, wall, target, size.height);
        position = { x: hung.x, y: hung.y, z: hung.z };
      } else {
        const { x, z } = wallMountPoint(wall, target, size);
        position = { x, y: item.position.y, z };
      }
      proposals.push({ ...base, position });
    }
  } else {
    const angle = placedItemRotationY(item, room.floorPolygon);
    for (const [dx, dz] of planarOffsets(size)) {
      const x = item.position.x + Math.cos(angle) * dx + Math.sin(angle) * dz;
      const z = item.position.z - Math.sin(angle) * dx + Math.cos(angle) * dz;
      let position: PlacedItem['position'];
      if (item.anchor === 'FLOOR') {
        position = settleOnFloor(room, item, product, { x, y: item.position.y, z }, false, item.position, { levelOnly: true }, scene);
      } else {
        const clamped = clampFootprintToPolygon(
          { cx: x, cz: z, width: size.width, depth: size.depth, rotationY: angle },
          room.floorPolygon,
        );
        position = { x: clamped.cx, y: item.position.y, z: clamped.cz };
      }
      proposals.push({ ...base, position });
    }
  }

  // A spot over the original is no spot at all (a full curtain rail, a clamp against a wall or the room edge), whatever
  // the validator says: it only reports overlaps between floor items. Copies keep the original's rotation, so the test
  // is per local axis.
  const planarAngle = item.anchor === 'SURFACE' ? item.rotationY : placedItemRotationY(item, room.floorPolygon);
  const overOriginal = (p: PlacedItem['position']): boolean => {
    const eps = 1e-6;
    if (item.anchor === 'WALL' && wall)
      return Math.abs(alongOf(wall, p.x, p.z) - alongOf(wall, item.position.x, item.position.z)) < size.width - eps;
    const wx = p.x - item.position.x;
    const wz = p.z - item.position.z;
    const dx = Math.cos(planarAngle) * wx - Math.sin(planarAngle) * wz;
    const dz = Math.sin(planarAngle) * wx + Math.cos(planarAngle) * wz;
    return Math.abs(dx) < size.width - eps && Math.abs(dz) < size.depth - eps;
  };

  const seen = new Set<string>([positionKey(item.position)]);
  // A copy must add no BLOCK of its own. Overlaps are only warnings in the validator, so the first free candidate
  // (no new overlap at all) wins; else the first one that at least clears the original item.
  const known = new Set(before.issues.map(issueKey));
  const withCopy = (c: PlacedItem) => {
    const next = withDuplicate(scene, item.id, c);
    return layeredCopy ? slotCurtain(next, c.id, layeredCopy.railId, layeredCopy.layer) : next;
  };
  let fallback: PlacedItem | null = null;
  for (const proposal of proposals) {
    let candidate = proposal;
    if (candidate.anchor !== 'SURFACE') {
      const pinned = pinnedY(
        room,
        scene,
        { ...item, position: candidate.position, anchor: candidate.anchor, wallIndex: candidate.wallIndex },
        products,
        product,
        scene.curtainRails,
      );
      if (pinned !== null) candidate = { ...candidate, position: { ...candidate.position, y: pinned } };
    }
    const key = positionKey(candidate.position);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!layeredCopy && overOriginal(candidate.position)) continue;
    const after = validate(withCopy(candidate));
    // Task 61 (S4): a copy that would be too tall for the room is refused like a new BLOCK (61-H: TOO_TALL is a BLOCK).
    if (newIssuesFor(before, after, copyId, 'BLOCK') > 0) continue;
    const overlaps = after.issues.filter(
      (issue) => OVERLAP_CODES.has(issue.code) && issue.itemIds.includes(copyId) && !known.has(issueKey(issue)),
    );
    if (overlaps.length === 0) return candidate;
    if (overlaps.some((issue) => issue.details?.kind === 'wall')) continue;
    fallback ??= candidate; // `overOriginal` already ruled out the original
  }
  return fallback;
}

/** Validator warnings that mean a duplicate would sit inside something else. */
const OVERLAP_CODES = new Set(['ITEM_OVERLAP', 'CAPTURED_OVERLAP']);

/** Local (x, z) offsets for a duplicate, nearest first: ±x, ±z, the diagonals, then the same two steps out. */
function planarOffsets(size: { width: number; depth: number }): [number, number][] {
  const sx = size.width + DUPLICATE_GAP;
  const sz = size.depth + DUPLICATE_GAP;
  const ring = (k: number): [number, number][] => [
    [k * sx, 0],
    [-k * sx, 0],
    [0, k * sz],
    [0, -k * sz],
    [k * sx, k * sz],
    [-k * sx, k * sz],
    [k * sx, -k * sz],
    [-k * sx, -k * sz],
  ];
  return [...ring(1), ...ring(2)];
}

/** Millimetre key for de-duplicating candidate positions. */
const positionKey = (p: { x: number; y: number; z: number }) =>
  `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)},${Math.round(p.z * 1000)}`;

/**
 * Capability/graph eligibility is shared by picker, drag, bundles and replacement. A recessed guest
 * (positive server-resolved depth) needs a root that accepts recess; an ordinary guest needs `carriesItems`.
 * The two are independent (CV2-09a2): with the gate off no guest is recessed and nothing changes.
 */
function hostEligible(
  host: PlacedItem,
  hostDims: ProductDims | undefined,
  guest: PlacedItem,
  guestDims?: ProductDims,
) {
  return (
    host.id !== guest.id &&
    host.parentItemId === undefined &&
    (host.anchor === 'FLOOR' || host.anchor === 'WALL') &&
    // Task 63: the one shared rule (carriesItems, the recess capability, or a soft host such as a sofa for a cushion).
    hostAcceptsGuest(hostDims, host.anchor, guestDims)
  );
}

/** A candidate spot; `topY` (recessed guests only) is the physical host top, the plane pointer rays use. */
export interface SurfaceCandidate extends SurfaceSpot {
  topY?: number;
  /** 66-D: the member of the guest's size family picked for this host (absent: the chosen product itself). */
  productId?: string;
  assetVersion?: number;
  /** 66-E: whether the picked member is shown folded (set with `productId`; absent for any other candidate). */
  fold?: boolean;
  /** CV3-09s §3.7: a shelf spot's place among the hostable cells of its bay, bottom first ("Raf 3"; `cell.bay` is the bölüm). */
  level?: number;
}

/**
 * CV3-09s §3.7: does the view expose a cell that stands behind a closed front now (its door group open, its bay the one the sliding
 * panels expose, clear glass)? The view state lives outside this store (`storageView.store`, view only): `storageShelfExposure.ts`
 * sets the answer here and calls `refreshSurfacePick` when it changes. Unset: nothing behind a closed front is exposed.
 */
export type ShelfExposure = (hostId: string, cell: ShelfCellWorld) => boolean;
let shelfExposure: ShelfExposure = () => false;
export function setShelfExposure(exposure: ShelfExposure | null): void {
  shelfExposure = exposure ?? (() => false);
}

/**
 * CV3-09s §3.7: the shelf spots of a storage host for `guest`: one per hostable cell where it fits (`shelfSpot`, avoiding the
 * siblings on that cell) and that the policy offers under the current view (`shelfCellOffered`). `closed` tells that a fitting
 * cell was held back only by a closed front. A recessed guest never goes on a shelf.
 */
function shelfCandidates(
  room: RoomDocument,
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  host: PlacedItem,
  guest: PlacedItem,
  guestDims: ProductDims,
  rotationY?: number,
): { spots: SurfaceCandidate[]; closed: boolean } {
  const templates = useEditorStore.getState().templates;
  if (isRecessGuest(guestDims) || !isStorageHost(host, templates)) return { spots: [], closed: false };
  const shelfHost = storageShelfHost(host, templates, room.floorPolygon);
  if (!shelfHost?.cells.length) return { spots: [], closed: false };
  const dims = dimsOf(products);
  const siblings = scene.items.filter((i) => i.id !== guest.id && i.anchor === 'SURFACE' && i.parentItemId === host.id && i.shelf);
  const levels = new Map<number, number>();
  const spots: SurfaceCandidate[] = [];
  let closed = false;
  for (const cell of shelfHost.cells) {
    const level = (levels.get(cell.bay) ?? 0) + 1;
    levels.set(cell.bay, level);
    const shelf: PlacedItemShelf = { zone: cell.zone, cell: cell.cell };
    const key = shelfCellKey(shelf);
    const avoid = siblings.flatMap((i) => {
      const d = shelfCellKey(i.shelf!) === key ? itemDims(i, dims) : undefined;
      return d ? [footprintCorners(footprintOf(i, d, room.floorPolygon))] : [];
    });
    const spot = shelfSpot(host.id, { interior: shelfHost.interior, cells: [cell] }, shelf, guest, guestDims, room.floorPolygon, { rotationY, avoid });
    if (!spot) continue;
    if (!shelfCellOffered(cell, cell.closedFront && shelfExposure(host.id, cell))) {
      closed = true;
      continue;
    }
    spots.push({ hostId: spot.hostId, shelf: spot.shelf, position: spot.position, rotationY: spot.rotationY, cell, level });
  }
  return { spots, closed };
}

const planesCache = new WeakMap<readonly SurfaceCandidate[], readonly SurfaceSpot[]>();
/**
 * The spots as ray planes. `surfaceRayHit` intersects each spot at `position.y`; for a recessed guest that is
 * its derived base, which must never be the plane (C20), so those spots are lifted to their physical top.
 * Ordinary spots are returned as they are. Cached per candidate list: no per-frame allocation.
 */
export function rayPlanesOf(spots: readonly SurfaceCandidate[]): readonly SurfaceSpot[] {
  if (!spots.some((spot) => spot.topY !== undefined)) return spots;
  const cached = planesCache.get(spots);
  if (cached) return cached;
  const planes = spots.map((spot) =>
    spot.topY === undefined ? spot : { ...spot, position: { ...spot.position, y: spot.topY } },
  );
  planesCache.set(spots, planes);
  return planes;
}

/** Height of the plane a pointer grabs a surface guest on: the physical top for a recessed guest, else its own y (C20). */
export function surfaceGrabPlaneY(
  item: Pick<PlacedItem, 'anchor' | 'productId' | 'position'>,
  products: Record<string, EditorProduct>,
): number {
  if (item.anchor !== 'SURFACE') return item.position.y;
  const dims = itemDims(item, dimsOf(products));
  return isRecessGuest(dims) ? item.position.y + dims.resolvedRecessDepth : item.position.y;
}

type Supported = { ok: true; item: PlacedItem } | { ok: false; reason: string | null };

/** 66-D: re-seats the upper bedding layers on `hostIds` against the current room and products (same array when nothing moves). */
function reseatGuestHosts(items: PlacedItem[], hostIds: ReadonlySet<string>): PlacedItem[] {
  const { room, products } = useEditorStore.getState();
  if (!room || hostIds.size === 0) return items;
  return reseatBeddingLayers(items, dimsOf(products), room.floorPolygon, hostIds) as PlacedItem[];
}

/**
 * Support/level one SURFACE guest against `items`. A recessed guest goes through `recessPlacement` (margin,
 * clearance, derived base, pair and four-opening rules, strict-current root geometry); the ordinary path is the
 * CV2-08 one, untouched. `reason` is a copy key for a recess refusal and null when there is nothing recess-specific
 * to say. A positive request the engine cannot honour (`recessPlacementReason`) is never placed as an ordinary item.
 */
function supportGuestDetailed(
  room: RoomDocument,
  items: readonly PlacedItem[],
  products: Record<string, EditorProduct>,
  guestIn: PlacedItem,
  clamp = false,
): Supported {
  const refused: Supported = { ok: false, reason: null };
  if (items.filter((i) => i.id === guestIn.id).length > 1) return refused;
  const proposedItems = items.some((i) => i.id === guestIn.id)
    ? items.map((i) => (i.id === guestIn.id ? guestIn : i))
    : [...items, guestIn];
  const host = surfaceHostOf(guestIn, surfaceItemIndex({ items: proposedItems }));
  const dims = dimsOf(products),
    hd = host && itemDims(host, dims),
    gd = itemDims(guestIn, dims);
  if (!host || !hd || !gd) return refused;
  if (guestIn.shelf) return supportShelfGuest(room, host, guestIn, gd, clamp);
  // 66-E E3: a draped or folded duvet or bedspread has one position (its spot, the host's rotation): a drag, a rotation or a drop snaps to it.
  const guest = snapDerivedGuest(host, hd, guestIn, gd, room.floorPolygon);
  if (isRecessGuest(gd)) {
    const rootGeometry = recessRootGeometryMapOf(products);
    const proposed = clamp
      ? clampSurfaceGuest(host, itemRootGeometry(host, hd, rootGeometry), guest, gd, room.floorPolygon)
      : guest;
    const placement = recessPlacement(
      { items: proposedItems.map((i) => (i === guest ? proposed : i)) },
      dims,
      proposed,
      host,
      room.floorPolygon,
      rootGeometry,
    );
    return placement.supported
      ? { ok: true, item: { ...proposed, position: { ...proposed.position, y: placement.baseY } } }
      : { ok: false, reason: recessNoticeKey(placement.reason) };
  }
  if (gd.recessPlacementReason) return { ok: false, reason: recessNoticeKey(gd.recessPlacementReason) };
  const proposed = clamp ? clampSurfaceGuest(host, hd, guest, gd, room.floorPolygon) : guest;
  const result = itemSurfaceSupport(host, hd, proposed, gd, room.floorPolygon);
  // 66-D: an upper bedding layer rests on the lower layers under it (the seat plane for every other guest).
  return result.supported
    ? { ok: true, item: { ...proposed, position: { ...proposed.position, y: layeredGuestBase(result, proposed, gd, proposedItems, host.id, dims, room.floorPolygon) } } }
    : DRAPE_SURFACE_REASONS.has(result.reason)
      ? { ok: false, reason: 'editor.surface.' + result.reason } // 66-E: the draped-bedding reasons say why
      : refused;
}
/**
 * CV3-09s §3.3: a guest addressed to a shelf cell of a storage host, judged as validation judges it (`shelfSupport`, the derived
 * pose of the host). With `clamp` a tapped or dragged point is first pulled inside the cell (`seatShelfGuest`). The reason is the
 * `editor.surface.<shelf reason>` copy key.
 */
function supportShelfGuest(room: RoomDocument, host: PlacedItem, guest: PlacedItem, guestDims: ProductDims, clamp: boolean): Supported {
  const shelfHost = storageShelfHost(host, useEditorStore.getState().templates, room.floorPolygon);
  if (!shelfHost || !guest.shelf) return { ok: false, reason: 'editor.surface.shelf-zone' };
  const cell = shelfHost.cells.find((c) => c.zone === guest.shelf!.zone && c.cell === guest.shelf!.cell);
  let proposed = guest;
  if (clamp && cell && !isRecessGuest(guestDims)) {
    const seat = seatShelfGuest(cell, footprintOf(guest, guestDims, room.floorPolygon), guestDims.height);
    if (seat) proposed = { ...guest, position: { ...guest.position, x: seat.x, z: seat.z } };
  }
  const support = shelfSupport(shelfHost, guest.shelf, footprintOf(proposed, guestDims, room.floorPolygon), guestDims.height, {
    recessed: isRecessGuest(guestDims),
  });
  return support.supported
    ? { ok: true, item: { ...proposed, position: { ...proposed.position, y: support.baseY } } }
    : { ok: false, reason: `editor.surface.${support.reason}` };
}
function supportGuest(
  room: RoomDocument,
  items: readonly PlacedItem[],
  products: Record<string, EditorProduct>,
  guest: PlacedItem,
  clamp = false,
): PlacedItem | null {
  const result = supportGuestDetailed(room, items, products, guest, clamp);
  return result.ok ? result.item : null;
}

/** Clearance kept between a probe and the sibling it is placed next to: touching openings would read as one hole. */
const SPOT_GAP = 0.015;
/** Fallback grid pitch (5 cm) and its per-axis cap. */
const SPOT_PITCH = 0.05;
const SPOT_GRID_MIN = 16;
const SPOT_GRID_MAX = 48;

/**
 * Deterministic, bounded spot for a recessed guest on one root (CV2-09b1, amends the 16x16 row-major rule). Probes are
 * host-local, tried in this order, and the first placeable one wins:
 *  1. the guest's own current pose when it already stands on this root (a valid sink is never locked in place);
 *  2. the root centre;
 *  3. positions flush beside each sibling (at most 3, ascending id: 8 probes each, 24 at most), then on the sibling's
 *     row/column and on the centre line;
 *  4. the 4 corners and 4 edge midpoints flush with the 3 cm margin;
 *  5. a fallback grid of about 5 cm (16..48 cells per axis) ordered by distance from the centre, then row, column.
 * Sibling footprints are computed once; a probe must clear them and pass the cheap `recessGeometry` before the full
 * `recessPlacement` (graph, cap, pair rules) confirms it, so the cost stays far below probes x items. The result does
 * not depend on `scene.items` order. Null when nothing fits.
 */
export function recessSpot(
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  host: PlacedItem,
  guest: PlacedItem,
  polygon: RoomDocument['floorPolygon'],
  rotationY = placedItemRotationY(host, polygon),
): SurfaceCandidate | null {
  const dims = dimsOf(products);
  const guestDims = itemDims(guest, dims),
    rawHostDims = itemDims(host, dims);
  if (!guestDims || !rawHostDims || !isRecessGuest(guestDims)) return null;
  const rootGeometry = recessRootGeometryMapOf(products);
  const hostDims = itemRootGeometry(host, rawHostDims, rootGeometry);
  const ccw = ensureCounterClockwise(polygon);
  const theta = placedItemRotationY(host, polygon);
  const c = Math.cos(theta),
    s = Math.sin(theta);
  const toWorld = (lx: number, lz: number) => ({
    x: host.position.x + lx * c + lz * s,
    z: host.position.z - lx * s + lz * c,
  });
  /** Half extents of a footprint along the host-local axes. */
  const halfIn = (width: number, depth: number, rotation: number) => {
    const d = rotation - theta;
    const cd = Math.abs(Math.cos(d)),
      sd = Math.abs(Math.sin(d));
    return { hx: (cd * width) / 2 + (sd * depth) / 2, hz: (sd * width) / 2 + (cd * depth) / 2 };
  };

  // Positive-depth siblings on this root, ascending id (independent of scene order), with their footprints once.
  const siblings = scene.items
    .filter(
      (item) =>
        item.id !== guest.id &&
        item.anchor === 'SURFACE' &&
        item.parentItemId === host.id &&
        isRecessGuest(itemDims(item, dims)),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (siblings.length >= RECESS_MAX_CUTOUTS) return null;
  const sibling = siblings.map((item) => {
    const d = itemDims(item, dims)!;
    const rotation = placedItemRotationY(item, polygon);
    const dx = item.position.x - host.position.x,
      dz = item.position.z - host.position.z;
    return {
      lx: dx * c - dz * s,
      lz: dx * s + dz * c,
      ...halfIn(d.width, d.depth, rotation),
      corners: footprintCorners({ cx: item.position.x, cz: item.position.z, width: d.width, depth: d.depth, rotationY: rotation }),
    };
  });

  const guestHalf = halfIn(guestDims.width, guestDims.depth, rotationY);
  const limitX = hostDims.width / 2 - RECESS_MARGIN - guestHalf.hx;
  const limitZ = hostDims.depth / 2 - RECESS_MARGIN - guestHalf.hz;
  const clampTo = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

  /** One probe: world pose -> cheap overlap/geometry filters -> the authoritative query. */
  const check = (x: number, z: number, rotation: number): SurfaceCandidate | null => {
    const probe: PlacedItem = { ...guest, anchor: 'SURFACE', parentItemId: host.id, rotationY: rotation, position: { x, y: 0, z } };
    const corners = footprintCorners({ cx: x, cz: z, width: guestDims.width, depth: guestDims.depth, rotationY: rotation });
    if (sibling.some((other) => recessFootprintsOverlap(corners, other.corners))) return null;
    if (!recessGeometry(host, hostDims, probe, guestDims, ccw).supported) return null;
    const placement = recessPlacement(scene, dims, probe, host, polygon, rootGeometry);
    return placement.supported
      ? { hostId: host.id, position: { x, y: placement.baseY, z }, rotationY: rotation, topY: placement.topY }
      : null;
  };
  const local = (lx: number, lz: number) => {
    const world = toWorld(lx, lz);
    return check(world.x, world.z, rotationY);
  };

  // 1. The current pose, when the guest already stands on this root.
  if (guest.anchor === 'SURFACE' && guest.parentItemId === host.id) {
    const own = check(guest.position.x, guest.position.z, guest.rotationY);
    if (own) return own;
  }
  if (limitX < 0 || limitZ < 0) return null; // the guest cannot fit inside the margin at this rotation at all
  // 2. Centre.
  const centre = local(0, 0);
  if (centre) return centre;
  // 3. Flush beside each sibling.
  for (const other of sibling) {
    const gx = other.hx + guestHalf.hx + SPOT_GAP,
      gz = other.hz + guestHalf.hz + SPOT_GAP;
    const probes: [number, number][] = [
      [other.lx + gx, other.lz], [other.lx - gx, other.lz], [other.lx, other.lz + gz], [other.lx, other.lz - gz],
      [other.lx + gx, 0], [other.lx - gx, 0], [0, other.lz + gz], [0, other.lz - gz],
    ];
    for (const [lx, lz] of probes) {
      const spot = local(clampTo(lx, limitX), clampTo(lz, limitZ));
      if (spot) return spot;
    }
  }
  // 4. Flush with the margin: 4 corners, then 4 edge midpoints.
  const edge: [number, number][] = [
    [-limitX, -limitZ], [limitX, -limitZ], [-limitX, limitZ], [limitX, limitZ],
    [-limitX, 0], [limitX, 0], [0, -limitZ], [0, limitZ],
  ];
  for (const [lx, lz] of edge) {
    const spot = local(lx, lz);
    if (spot) return spot;
  }
  // 5. Fallback grid, nearest the centre first.
  const nx = Math.min(SPOT_GRID_MAX, Math.max(SPOT_GRID_MIN, Math.ceil(hostDims.width / SPOT_PITCH)));
  const nz = Math.min(SPOT_GRID_MAX, Math.max(SPOT_GRID_MIN, Math.ceil(hostDims.depth / SPOT_PITCH)));
  const grid: { lx: number; lz: number; distance: number; row: number; col: number }[] = [];
  for (let row = 0; row < nz; row++)
    for (let col = 0; col < nx; col++) {
      const lx = ((col + 0.5) / nx - 0.5) * hostDims.width;
      const lz = ((row + 0.5) / nz - 0.5) * hostDims.depth;
      if (Math.abs(lx) <= limitX && Math.abs(lz) <= limitZ) grid.push({ lx, lz, distance: Math.hypot(lx, lz), row, col });
    }
  grid.sort((a, b) => a.distance - b.distance || a.row - b.row || a.col - b.col);
  for (const cell of grid) {
    const spot = local(cell.lx, cell.lz);
    if (spot) return spot;
  }
  return null;
}

function candidates(
  room: RoomDocument,
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  guest: PlacedItem,
  preserveRotation = false,
  /** 66-D: pick the member of the guest's size family that fits each host (a new placement; a drag of a placed guest does not re-pick). */
  pickMember = false,
  /** CV3-09s §3.7: collects the hosts whose fitting shelf cells are all behind closed fronts now. */
  closedHosts?: Set<string>,
): SurfaceCandidate[] {
  const dims = dimsOf(products),
    gd = itemDims(guest, dims);
  if (!gd) return [];
  const index = surfaceItemIndex(scene);
  const chosen = pickMember && !preserveRotation && beddingFitMode(gd.categorySlug) ? chosenProductOf(guest, products) : undefined;
  return scene.items.flatMap((host) => {
    if (index.get(host.id) !== host) return [];
    const hd = itemDims(host, dims);
    if (!hd || !hostEligible(host, hd, guest, gd)) return [];
    // 66-D: the member that fits this host (an uncached family keeps the chosen one: the support rule decides).
    let member = guest;
    let memberDims: ProductDims | undefined = gd;
    if (chosen) {
      const picked = pickBeddingMember(hd, chosen, products);
      if (!picked.ok) return [];
      member = asPicked(guest, picked);
      memberDims = itemDims(member, dims);
      if (!memberDims) return [];
    }
    // 66-D: the category spot, free of the siblings it may not overlap (as "Üstüne ekle"), and lifted onto the lower layers.
    const siblings = chosen ? siblingDims(scene, host.id, guest.id, dims) : null;
    const bedSpot = chosen
      ? siblings
        ? beddingOnTopSpot(host, hd, member, memberDims!, siblings, room.floorPolygon)
        : beddingSpot(host, hd, member, memberDims!, room.floorPolygon)
      : null;
    const spot = isRecessGuest(gd)
      ? recessSpot(scene, products, host, guest, room.floorPolygon, preserveRotation ? guest.rotationY : undefined)
      : ((bedSpot ? { hostId: host.id, ...bedSpot } : null) ??
        surfaceSpot(
          host,
          hd,
          member,
          memberDims!,
          room.floorPolygon,
          preserveRotation ? guest.rotationY : undefined,
        ));
    const top = spot ? [member === guest ? spot : { ...spot, productId: member.productId, assetVersion: member.assetVersion, fold: member.fold === true }] : [];
    // CV3-09s §3.7: a storage host offers its shelf cells after its top (a size-family guest keeps to tops).
    if (chosen) return top;
    const shelves = shelfCandidates(room, scene, products, host, guest, gd, preserveRotation ? guest.rotationY : undefined);
    if (shelves.closed && !shelves.spots.length) closedHosts?.add(host.id);
    return [...top, ...shelves.spots];
  });
}

/**
 * CV2-04g §4: the one pin of a ceiling/wall item. A recessed ceiling guest (CIRCLE, SPOT, resolved depth) is pinned at its
 * product depth (`effectiveCeilingRecess`, the same read validation and `pinFixedItems` use) and ignores the per-item 54-B
 * value; every other item keeps the 54-B read (`legacyRecess` overrides it, e.g. 0 for a replacement).
 */
function pinnedY(
  room: RoomDocument,
  scene: SceneDocument,
  item: Pick<PlacedItem, 'id' | 'productId' | 'anchor' | 'position'> & Partial<Pick<PlacedItem, 'config' | 'wallIndex'>>,
  products: Record<string, EditorProduct>,
  product: EditorProduct,
  rails?: SceneDocument['curtainRails'],
  legacyRecess?: number,
): number | null {
  const dims = itemDims(item, dimsOf(products));
  const recess = isCeilingRecessGuest(dims)
    ? effectiveCeilingRecess(scene, item, dims!, room)
    : (legacyRecess ?? recessOf(scene, item.id, { ...product, anchor: item.anchor }));
  const facts = dims
    ? { recessEligible: dims.recessEligible, resolvedRecessDepth: dims.resolvedRecessDepth, recessShape: dims.recessShape }
    : {};
  return pinnedHeight(room, item, { ...product, ...facts }, recess, rails);
}

/**
 * CV2-04g §9.1: a recessed ceiling spot (current VALIDATED asset shape CIRCLE) that resolves no depth must never be placed as
 * an ordinary flush spot. The API hides such products while `RECESS_ENABLED` is off, so this is the backstop for a stale
 * catalogue entry: the notice is `editor.recess.reasons.flagOff` (or the reason the resolver gave). Null for every other product.
 */
export function ceilingRecessProductRefusal(product: EditorProduct | undefined): string | null {
  if (!product || product.currentValidatedAsset?.recessShape !== 'CIRCLE') return null;
  if ((product.resolvedRecessDepth ?? 0) > 0) return null;
  return product.recessPlacementReason
    ? (CEILING_RECESS_NOTICE[product.recessPlacementReason] ?? 'editor.recess.ceiling.depth')
    : 'editor.recess.reasons.flagOff';
}


/** CV2-04g (S2b): one ceiling-rule refusal: the notice key, the engine reason and (clearance) the numbers the copy shows. */
interface CeilingRefusal {
  notice: string;
  reason: string;
  params?: NoticeParams;
}

/** `recess-clearance` details (`depthCm`, `availableCm`) as the `{{need}}`/`{{have}}` values of the clearance copy. */
function clearanceParams(details: Record<string, unknown> | undefined): { params?: NoticeParams } {
  return typeof details?.depthCm === 'number' && typeof details?.availableCm === 'number'
    ? { params: { need: details.depthCm, have: details.availableCm } }
    : {};
}

/** The notice patch of a refusal: key, values (so the copy interpolates) and a bumped sequence. */
function refusalNotice(refusal: { notice: string; params?: NoticeParams }, seq: number) {
  return {
    placementNotice: refusal.notice,
    placementNoticeParams: refusal.params ? { key: refusal.notice, values: refusal.params } : null,
    placementNoticeSeq: seq + 1,
  };
}

/**
 * CV2-04g §4: runs the ceiling rules on the candidate scene before commit. Returns the notice key of the first recess BLOCK
 * that names `itemId` (margin, overlap, clearance, cap, shape), or null. Nothing is committed here.
 */
function ceilingRecessRefusal(
  room: RoomDocument,
  candidate: SceneDocument,
  products: Record<string, EditorProduct>,
  itemId: string,
  state: Pick<EditorState, 'validationBaseline' | 'surfaceValidationBaseline' | 'customFurnitureBaseline'>,
): CeilingRefusal | null {
  const result = validateEditorScene(
    room,
    candidate,
    products,
    state.validationBaseline,
    state.surfaceValidationBaseline,
    state.customFurnitureBaseline,
    { skipWalkway: true },
  );
  for (const issue of result.issues) {
    if (issue.severity !== 'BLOCK' || issue.code !== 'ANCHOR_SURFACE' || !issue.itemIds.includes(itemId)) continue;
    const reason = issue.details?.reason;
    if (typeof reason === 'string' && CEILING_RECESS_NOTICE[reason])
      return { notice: CEILING_RECESS_NOTICE[reason]!, reason, ...clearanceParams(issue.details) };
  }
  return null;
}

/** CV2-04g (S2b): every product of a family needs a dropped ceiling (even the smallest is deeper than a flat ceiling allows). */
function everyMemberNeedsDrop(products: readonly EditorProduct[]): boolean {
  return products.every((p) => (p.resolvedRecessDepth ?? 0) > RECESS_FLAT_CEILING_ALLOWANCE + 1e-7);
}

/**
 * CV2-04g (S2b): the placement fallback. `item` (carrying `product`) was refused with `recess-clearance` at its point; the
 * largest SMALLER member of the same family (by footprint width) whose pinned item passes the same ceiling rules there is
 * the replacement. Null when no member fits. Pure: nothing is committed here.
 */
function ceilingFallbackItem(
  room: RoomDocument,
  scene: SceneDocument,
  state: Pick<EditorState, 'products' | 'validationBaseline' | 'surfaceValidationBaseline' | 'customFurnitureBaseline'>,
  item: PlacedItem,
  product: EditorProduct,
  members: readonly EditorProduct[],
): { item: PlacedItem; product: EditorProduct; sizeMm: number } | null {
  // The ring diameter (the smaller footprint side) orders the members; a recessed spot has no configured size.
  const width = (p: EditorProduct) => Math.min(p.width, p.depth);
  const smaller = members
    .filter((m) => m.id !== product.id && m.asset?.glbUrl && width(m) < width(product) - 1e-9)
    .sort((a, b) => width(b) - width(a));
  for (const member of smaller) {
    const products = { ...state.products, [member.id]: member };
    let candidate: PlacedItem = { ...item, productId: member.id, assetVersion: member.asset?.version ?? 1, ...(item.origin === 'MATCH' ? { origin: 'MANUAL' as const } : {}) };
    const dims = itemDims(candidate, dimsOf(products));
    if (!dims || !isCeilingRecessGuest(dims)) continue;
    const pinned = pinnedY(room, scene, candidate, products, member);
    if (pinned !== null) candidate = { ...candidate, position: { ...candidate.position, y: pinned } };
    if (ceilingRecessRefusal(room, { ...scene, items: [...scene.items, candidate] }, products, item.id, state)) continue;
    return { item: candidate, product: member, sizeMm: Math.round(ceilingHoleRadius(dims) * 2000) };
  }
  return null;
}

/**
 * The notice for a recessed guest with nowhere to go: "add a worktop" when no root accepts recess at all, "no free spot"
 * when roots exist but are full or too small (never tell the user to add a worktop that is already there).
 */
export function recessNoHostKey(
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  guest: PlacedItem,
): 'editor.recess.noHost' | 'editor.recess.noSpot' {
  const dims = dimsOf(products);
  const guestDims = itemDims(guest, dims);
  const index = surfaceItemIndex(scene);
  return scene.items.some((host) => index.get(host.id) === host && hostEligible(host, itemDims(host, dims), guest, guestDims))
    ? 'editor.recess.noSpot'
    : 'editor.recess.noHost';
}

/**
 * 66-D: `editor.bedding.noSize` when `guest` is a bedding product whose size family is cached, some host accepts it, and no
 * member fits any of them (a refused drop says why instead of "no host"); null otherwise.
 */
function beddingNoSizeKey(
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  guest: PlacedItem,
): typeof BEDDING_NO_SIZE | null {
  const dims = dimsOf(products);
  const guestDims = itemDims(guest, dims);
  const chosen = guestDims && beddingFitMode(guestDims.categorySlug) ? chosenProductOf(guest, products) : undefined;
  if (!chosen || !isFamilyCached(chosen.familyId, products)) return null;
  const index = surfaceItemIndex(scene);
  return scene.items.some((host) => index.get(host.id) === host && hostEligible(host, itemDims(host, dims), guest, guestDims))
    ? BEDDING_NO_SIZE
    : null;
}

/**
 * Whether the mount switch may offer SURFACE: a recessed product only while some root has a placeable spot
 * (CV2-09b1); every other product is unchanged (the existing no-host notice appears on use).
 */
export function surfaceRepickAvailable(
  state: { room: RoomDocument; scene: Pick<SceneDocument, 'items'>; products: Record<string, EditorProduct> },
  item: PlacedItem,
): boolean {
  if (!isRecessGuest(itemDims(item, dimsOf(state.products)))) return true;
  return candidates(state.room, state.scene, state.products, item).length > 0;
}

/**
 * `carryGuests` plus the recess relevel (CV2-09b1): a recessed guest whose root moved is re-based with the shared
 * recess query so it stays at its derived base. With `refuse`, any recess guest that no longer fits fails the whole
 * operation (`scene: null`: nothing is committed, `failure` is the copy key); without it (room edits, which cannot be
 * refused) the carried pose stays and validation reports it. Ordinary guests keep the plain rigid carry.
 */
function carryAndRelevel(
  room: RoomDocument,
  products: Record<string, EditorProduct>,
  before: SceneDocument,
  after: SceneDocument,
  refuse: boolean,
): { scene: SceneDocument | null; failure: string | null } {
  // CV3-03 rev 2.1 I6: guests of run members were already carried by `applyRunPoses`; carrying them again would move
  // them twice, so they keep the pose `after` gives them.
  const runCarried = runCarriedGuests(after);
  const rigid = carryGuests(before, after, room);
  const afterById = new Map(after.items.map((i) => [i.id, i] as const));
  const carried = runCarried.size
    ? { ...rigid, items: rigid.items.map((i) => (runCarried.has(i.id) ? afterById.get(i.id) ?? i : i)) }
    : rigid;
  const dims = dimsOf(products);
  const previous = new Map(before.items.map((item) => [item.id, item]));
  let items = carried.items;
  let failure: string | null = null;
  for (const guest of carried.items) {
    if (guest.anchor !== 'SURFACE' || !guest.parentItemId || runCarried.has(guest.id) || !isRecessGuest(itemDims(guest, dims))) continue;
    const host = items.find((i) => i.id === guest.parentItemId);
    if (!host || previous.get(host.id) === host) continue; // the root did not change
    const result = supportGuestDetailed(room, items, products, guest);
    if (result.ok) items = items.map((i) => (i.id === guest.id ? result.item : i));
    else if (refuse) return { scene: null, failure: result.reason };
    else failure = result.reason;
  }
  return { scene: items === carried.items ? carried : { ...carried, items }, failure };
}

function sameSurfacePlacement(a: PlacedItem, b: PlacedItem) {
  return (
    a.productId === b.productId &&
    a.parentItemId === b.parentItemId &&
    (a.shelf ? shelfCellKey(a.shelf) : '') === (b.shelf ? shelfCellKey(b.shelf) : '') &&
    a.rotationY === b.rotationY &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    a.position.z === b.position.z
  );
}
function spotGuest(guest: PlacedItem, spot: Pick<SurfaceCandidate, 'hostId' | 'position' | 'rotationY' | 'shelf' | 'productId' | 'assetVersion' | 'fold'>): PlacedItem {
  // CV3-09s: the spot's shelf cell, or none (the top).
  const { wallIndex: _wall, shelf: _shelf, fold: _fold, ...rest } = guest;
  // 66-E: the picked state (`fold`) follows the spot; a candidate without one keeps the guest's own.
  const fold = spot.fold !== undefined ? spot.fold : guest.fold === true;
  return {
    ...rest,
    ...(fold ? { fold: true } : {}),
    // 66-D: the member of the size family picked for this host.
    ...(spot.productId !== undefined && spot.productId !== guest.productId
      ? { productId: spot.productId, assetVersion: spot.assetVersion ?? guest.assetVersion, variantId: null }
      : {}),
    anchor: 'SURFACE',
    parentItemId: spot.hostId,
    position: spot.position,
    rotationY: spot.rotationY,
    ...(spot.shelf ? { shelf: spot.shelf } : {}),
  };
}

/** The spots a host pick of `guest` would offer, nearest the camera first, or why there are none. Reads only. */
function surfaceTargets(
  guest: PlacedItem,
  products: Record<string, EditorProduct>,
): { ok: true; spots: SurfaceCandidate[]; closedHosts: Set<string> } | { ok: false; notice: string | null } {
  const { room, scene, cameraMode, dragging } = useEditorStore.getState();
  const cameraTarget = surfaceCameraTarget();
  if (!room || !scene || dragging || cameraMode === 'WALKTHROUGH') return { ok: false, notice: null };
  const guestDims = itemDims(guest, dimsOf(products));
  if (guestDims?.recessPlacementReason)
    return { ok: false, notice: recessNoticeKey(guestDims.recessPlacementReason) ?? 'editor.recess.reasons.depth' };
  const distance = (spot: SurfaceSpot) => {
    const host = scene.items.find((i) => i.id === spot.hostId)!;
    return Math.hypot(host.position.x - cameraTarget.x, host.position.z - cameraTarget.z);
  };
  const closedHosts = new Set<string>();
  // A host's spots keep their order (top, then its cells bottom first): the sort is stable.
  const spots = candidates(room, scene, products, guest, false, true, closedHosts).sort(
    (a, b) => distance(a) - distance(b) || a.hostId.localeCompare(b.hostId),
  );
  if (!spots.length)
    return {
      ok: false,
      // CV3-09s §3.7: it would fit a shelf that a closed door hides ("Kapağı açın").
      notice: closedHosts.size
        ? 'editor.surface.openDoors'
        : isRecessGuest(guestDims) ? recessNoHostKey(scene, products, guest) : beddingNoSizeKey(scene, products, guest) ?? 'editor.surface.noHost',
    };
  return { ok: true, spots, closedHosts };
}

/**
 * Enter the deferred host pick for `guest` (add, repick, mount switch). A recessed guest lists only roots with a
 * valid placeable spot (`recessSpot`, which already applies the cap/pair/margin rules); a positive request the engine
 * cannot honour is refused with its reason and never placed as an ordinary item. The notice is returned so the caller
 * can surface it; nothing else changes on a refusal.
 */
function pickSurface(guest: PlacedItem): { ok: true } | { ok: false; notice: string | null } {
  const found = surfaceTargets(guest, useEditorStore.getState().products);
  if (!found.ok) return found;
  const { spots, closedHosts } = found;
  const { cameraMode } = useEditorStore.getState();
  useEditorStore.setState({
    surfacePick: {
      guest,
      spots,
      hostIds: new Set(spots.map((spot) => spot.hostId)),
      index: 0,
      preview: spotGuest(guest, spots[0]!),
      reason: null,
      hint: null,
      ...(closedHosts.size ? { closedHosts } : {}),
    },
    placementNotice: null,
    wallPick: false,
    hoveredWall: null,
    hoveredItemId: null,
    hoveredHandle: null,
    sheet: null,
    cameraMode: cameraMode === 'FLOOR_PLAN' ? 'ORBIT' : cameraMode,
  });
  return { ok: true };
}

/**
 * M9-1f B1: tray chips that already showed a carrier note ("replace the carrier first" / "cannot carry"). A warned chip still re-runs the
 * carrier plan on its next tap (the replacement may have landed since): it places when the plan is ok, else it opens the host pick without a
 * second note, so a refused carrier is never a dead end. Not persisted (a reload starts the chip fresh).
 */
const carrierWarned = new Set<string>();

/** A tray chip is done: it leaves the tray and a keyed one records its key (a rebuild never re-adds it) and tells the decision hook. */
function finishPendingChip(entryId: string): void {
  const state = useEditorStore.getState();
  const entry = state.pendingPlacements.find((e) => e.id === entryId);
  carrierWarned.delete(entryId);
  useEditorStore.setState((s) => ({
    pendingPlacements: s.pendingPlacements.filter((e) => e.id !== entryId),
    pendingPick: s.pendingPick?.entryId === entryId ? null : s.pendingPick,
  }));
  if (entry?.key) recordPlacedKey(state.designId, entry.key);
}
function recordPlacedKey(designId: string | null, key: string): void {
  if (designId) markKeyPlaced(designId, key);
  notifyKeyPlaced(key);
}

/**
 * The carrier path of `placePendingPlacement` (M9-1f B1): the guard set of the paths it bypasses (`addItem`, `pickSurface`), then the pure plan
 * (`planCarrierGuest`), then ONE commit (origin MATCH when `carrierGuestOrigin` says so, else MANUAL). Undefined: not applicable here, the caller takes the host pick. A refusal is a
 * chip note, shown once: a chip that was warned before (`warned`) returns undefined for a refused plan (no second note), so the host pick opens.
 */
function placeOnCarrier(entry: PendingPlacement, product: EditorProduct, carrier: CarrierRef, warned: boolean): PendingPlaceResult | undefined {
  const store = useEditorStore.getState();
  const { room, scene } = store;
  if (!room || !scene) return undefined;
  if (store.dragging || store.cameraMode === 'WALKTHROUGH') return { ok: false, reason: 'missing' };
  // A recessed ceiling spot with no resolved depth is never placed as an ordinary spot (the notice is the same as `addItem`'s).
  const flagOff = ceilingRecessProductRefusal(product);
  if (flagOff) {
    useEditorStore.setState({ placementNotice: flagOff, placementNoticeSeq: store.placementNoticeSeq + 1 });
    return { ok: false, reason: flagOff };
  }
  // The authoritative batch geometry of the guest, as `addItem` re-hydrates it.
  if (!store.products[product.id] || (product.resolvedRecessDepth ?? 0) > 0 || product.recessPlacementReason) store.addProducts([product]);
  const products = useEditorStore.getState().products;
  const plan = planCarrierGuest(
    { room, scene, guestProduct: product, carrier, guestId: newId() },
    { dims: dimsOf(products), hostEligible, support: (items, guest) => supportGuestDetailed(room, items, products, guest, true) },
  );
  if (!plan.ok) {
    if (plan.kind === 'noCarrier' || warned) return undefined;
    carrierWarned.add(entry.id);
    const params = { carrierId: carrier.carrierId };
    return plan.kind === 'cannotCarry'
      ? { ok: false, reason: plan.reason ?? 'editor.pending.carrierCannotCarry', params }
      : { ok: false, reason: 'editor.pending.carrierNotReplaced', params };
  }
  if (plan.guest.parentItemId && isRunLocked(scene, plan.guest.parentItemId)) return { ok: false, reason: RUN_LOCKED };
  // An open host pick (or its tray link) is cancelled first: this placement replaces it.
  if (store.surfacePick || store.pendingPick) store.cancelSurfacePick();
  const before = useEditorStore.getState().scene;
  const seqBefore = useEditorStore.getState().placementNoticeSeq;
  // Owner decision 2026-11-15: a candidate of THIS surface entry on the MATCH host that replaced the carrier is a matcher placement (the server
  // earns it from the run); anything else is the user's own (MANUAL, counted).
  const guest: PlacedItem = { ...plan.guest, origin: carrierGuestOrigin(scene, carrier, product.id) };
  useEditorStore.getState().commit((s) => ({ ...s, items: [...s.items, guest] }));
  // A refused commit keeps its own notice (a run lock) and the chip.
  if (useEditorStore.getState().scene === before) return { ok: false, reason: RUN_LOCKED };
  // 66-E: the commit's own notice ("shown folded", a replaced top) stays.
  useEditorStore.setState({ ...selectionPatch({ item: guest.id }), ...(useEditorStore.getState().placementNoticeSeq === seqBefore ? { placementNotice: null } : {}) });
  finishPendingChip(entry.id);
  return { ok: true, state: 'placed' };
}

/** Reason a root drag frame was refused (a carried recessed guest no longer fits), shown once when the drag ends. */
let refusedDragNotice: string | null = null;
/** CV2-04g (S2b): the values of `refusedDragNotice` (clearance numbers), shown with it at the drop. */
let refusedDragParams: NoticeParams | null = null;

/**
 * The pure core of `replaceItem` (also used by the AI review to trial-swap a proposed product): the scene with the item's
 * product swapped in place, or the reason it is refused. Nothing in the store changes.
 */
/**
 * 66-D: `guest` (a bedding guest of `host`, possibly swapped to another size) at the category spot of its bed, clear of the siblings
 * in `items` it may not overlap; `guest` itself when the host does not list its category. With `force` false a guest that keeps
 * its footprint (a colour swap of a replaced guest) stays where it is. The y is the seat plane: `supportGuestDetailed` lifts an
 * upper layer afterwards.
 */
function respotBeddingGuest(
  room: RoomDocument,
  host: PlacedItem,
  guest: PlacedItem,
  before: PlacedItem,
  products: Record<string, EditorProduct>,
  items: PlacedItem[],
  force = false,
): PlacedItem {
  const dims = dimsOf(products);
  const hostDims = itemDims(host, dims), guestDims = itemDims(guest, dims), previous = itemDims(before, dims);
  if (!hostDims || !guestDims) return guest;
  const sameFootprint = previous !== undefined && previous.width === guestDims.width && previous.depth === guestDims.depth;
  if (!force && sameFootprint) return guest;
  const siblings = siblingDims({ items }, host.id, guest.id, dims);
  const spot = siblings
    ? beddingOnTopSpot(host, hostDims, guest, guestDims, siblings, room.floorPolygon)
    : beddingSpot(host, hostDims, guest, guestDims, room.floorPolygon);
  return spot ? { ...guest, position: spot.position, rotationY: spot.rotationY } : guest;
}

/**
 * 66-E E6a: the pure core of `setBeddingFold`: the scene with `guestId` shown folded or draped, or the reason it cannot be.
 * `value === scene` (the same object) is the no-op: no fold metadata, not a layer-0 guest on a surface, or already in that state.
 */
export function computeBeddingFold(
  roomFacts: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  guestId: string,
  folded: boolean,
): PlacementResult<SceneDocument> {
  const noop: PlacementResult<SceneDocument> = { ok: true, value: scene };
  const guest = scene.items.find((i) => i.id === guestId);
  if (!guest || guest.anchor !== 'SURFACE' || !guest.parentItemId) return noop;
  const room = effectiveRoom(roomFacts, scene);
  const dims = dimsOf(products);
  // The guest's own (unfolded) dims carry the drape and the fold metadata whichever state it is in now.
  const plain = itemDims({ ...guest, fold: undefined }, dims);
  if (!plain || !plain.fold) return noop;
  if (guest.fold === true === folded) return noop;
  const host = scene.items.find((i) => i.id === guest.parentItemId);
  const hostDims = host && itemDims(host, dims);
  if (!host || !hostDims) return noop;
  if (drapeOf(plain) === null || beddingLayerOf(plain.categorySlug) !== 0) return { ok: false, reason: 'editor.surface.fold-invalid' };
  if (folded ? !foldedFits(hostDims, plain) : beddingStateOf(hostDims, plain) !== 'draped') {
    // Draping is refused with `fold-required` when the folded model fits (the cover is too short for this bed), else nothing fits.
    return { ok: false, reason: !folded && foldedFits(hostDims, plain) ? 'editor.surface.fold-required' : 'editor.surface.fold-fit' };
  }
  const { fold: _fold, ...rest } = guest;
  const next: PlacedItem = folded ? { ...rest, fold: true } : rest;
  const nextDims = itemDims(next, dims);
  const spot = nextDims && beddingSpot(host, hostDims, next, nextDims, room.floorPolygon);
  if (!spot) return { ok: false, reason: 'editor.surface.fold-fit' };
  const supported = supportGuestDetailed(room, scene.items, products, { ...next, position: spot.position, rotationY: spot.rotationY });
  if (!supported.ok) return { ok: false, reason: supported.reason ?? 'editor.surface.fold-fit' };
  const items = scene.items.map((i) => (i.id === guestId ? supported.item : i));
  return { ok: true, value: { ...scene, items: [...reseatBeddingLayers(items, dims, room.floorPolygon, new Set([host.id]))] } };
}

/** Notices that describe the scene as it was before an undo/redo: the family-swap ones and the bedding replaced/folded ones. */
function clearedByHistory(notice: string | null): boolean {
  return !!notice && (notice.startsWith('editor.family.') || notice === 'editor.bedding.topReplaced' || notice === 'editor.bedding.sheetReplaced' || notice === 'editor.bedding.folded');
}

/** Whether `after` holds a folded guest that was not folded (or not there) in `before`. */
function newlyFolded(before: SceneDocument, after: SceneDocument): boolean {
  const was = new Set(before.items.filter((i) => i.fold === true).map((i) => i.id));
  return after.items.some((i) => i.fold === true && !was.has(i.id));
}

/** Set by `setBeddingFold` and `duplicateItem` around their commit: a state the user chose (or copied) is not announced as "set automatically". */
let explicitFold = false;

/** `computeReplacement`'s answer: the scene, and (66-D) the size-family members the swapped bedding guests now use, for the product cache. */
export type ReplacementResult = { ok: true; value: SceneDocument; products?: EditorProduct[] } | Extract<PlacementResult<SceneDocument>, { ok: false }>;

export function computeReplacement(
  roomFacts: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  itemId: string,
  product: EditorProduct,
  /** CV2-04g §4: the baselines the ceiling rules validate against; without them (a proposal merge) that one check is skipped. */
  baselines?: Pick<EditorState, 'validationBaseline' | 'surfaceValidationBaseline' | 'customFurnitureBaseline'>,
): ReplacementResult {
  // LV-8 ADR-1 §3.4: placement reads the room as designed (designed rises are levels; the same object when the scene has no layer).
  const room = effectiveRoom(roomFacts, scene);
  const item = scene.items.find((i) => i.id === itemId);
  // 66-D: the size-family members that replace a bedding guest (the guest itself, or the guests of a replaced bed).
  const swappedMembers = new Map<string, EditorProduct>();
  if (!item) return { ok: false, reason: 'editor.surface.replaceRefused' };
  if (isRunLocked(scene, itemId)) return { ok: false, reason: RUN_LOCKED };
  if (isCustomFurnitureItem(item)) return { ok: false, reason: CUSTOM_SWAP_REFUSED };
  // MOD-3b: a group member is never swapped on its own (the AI review trial-swaps through here as well).
  if (claimsGroup(item)) return { ok: false, reason: CONFIGURE_GROUP };
  // The swap keeps the item where it is, so the new product must allow that placement (D8).
  if (!allowedAnchorsOf(product).includes(item.anchor))
    return { ok: false, reason: 'editor.replaceAnchorRefused' };
  const replaceFlagOff = ceilingRecessProductRefusal(product);
  if (replaceFlagOff) return { ok: false, reason: replaceFlagOff };
  const size = geometricSize(product);
  // Task 61 (S4): no new too-tall item; one that already was too tall may be swapped for another (not new).
  const current = effectiveProduct(item, products[item.productId]);
  if (
    item.anchor !== 'SURFACE' &&
    tallerThanRoom(room, size.height) &&
    !(current && tallerThanRoom(room, geometricSize(current).height))
  )
    return { ok: false, reason: 'editor.tooTallForRoom' };
  // A wall item stays on its wall: back face flush for the new depth, inside the wall's ends for
  // the new width.
  let { x, z } = item.position;
  const walls = wallsOf(room.floorPolygon);
  let wall =
    item.anchor === 'WALL' && item.wallIndex !== undefined ? walls[item.wallIndex] : undefined;
  // A wall item whose wall is unknown (no stored index, or an index the room no longer has) is re-attached to the wall
  // nearest its back, like the floor -> wall switch does; keeping its old x/z would leave the new depth through the wall.
  if (item.anchor === 'WALL' && !wall) {
    wall =
      nearestMountWall(walls, [x, z], backFaceMidpoint(x, z, item.rotationY, size.depth), size.width) ?? undefined;
    if (!wall) return { ok: false, reason: 'editor.mount.noWall' };
  }
  if (wall) ({ x, z } = wallMountPoint(wall, alongWall(wall, x, z), size));
  // 57-D: a curtain only ever replaces into a place on a korniş or a rail, and hangs on its rod
  // (centred at the rail standoff, its top at the rod, the whole curtain on the rail).
  if (isCurtainProduct(product)) {
    if (item.anchor !== 'WALL') return { ok: false, reason: 'editor.curtainRail.only' };
    const rail = wall ? railAt(scene.curtainRails, wall.index, alongWall(wall, x, z)) : null;
    if (!wall || !rail) return { ok: false, reason: 'editor.curtainRail.needRail' };
    // CV2-21: the replacement keeps the item id, so it keeps its slot and hangs on that layer's line.
    const hung = curtainOnRail(rail, wall, alongWall(wall, x, z), size.height, railHeight(rail, room), size.width, layerOfCurtain(scene, rail.id, item.id) ?? 0);
    ({ x, z } = hung);
  }
  // Fixed-height items (spots, curtains) keep the ceiling line `pinFixedItems` holds them to (a
  // curtain on its rail's rod); anything else stays under the lowest ceiling over its new footprint (C7).
  const pinned = pinnedY(
    room,
    scene,
    { ...item, productId: product.id, position: { x, y: 0, z }, ...(wall ? { wallIndex: wall.index } : {}) },
    { ...products, [product.id]: product },
    product,
    scene.curtainRails,
    0,
  );
  // LV-5e-m2: measured with the wall the item is (re)attached to, so a wall item takes that wall's rotation, not a stale or missing one.
  const maxY = Math.max(
    0,
    lowestCeilingOverItem(room, { ...item, wallIndex: wall?.index ?? item.wallIndex, position: { x, z } }, size) - size.height,
  );
  // LV-8h step 3 (row 5): a FLOOR replacement stands on the level its NEW footprint fits (the old pose's level is the hold level
  // of a straddler); the automatic slide is the small one (`MAGNET_RANGE`), no attraction. A flat room: `floorElevationAt` as before.
  const floorY = (): number => {
    const joinery = joineryPlacementInput(room, size.height);
    if (item.anchor !== 'FLOOR' || (!room.raisedAreas?.length && !joinery.obstacles)) return floorElevationAt(room, x, z);
    const footprint = { cx: x, cz: z, width: size.width, depth: size.depth, rotationY: placedItemRotationY(item, room.floorPolygon) };
    const placement = resolveFloorPlacement({
      room,
      footprint,
      previous: { levelId: levelOfFootprint(room, { ...footprint, cx: item.position.x, cz: item.position.z }).levelId },
      slideBudget: FLOOR_PLACEMENT.MAGNET_RANGE,
      ...(productKind(productDimsOf(product), item.anchor) === 'rug' ? { ignoreStructures: true } : {}),
      ...joinery,
    });
    [x, z] = placement.position;
    return placement.y;
  };
  const y =
    pinned ??
    (item.anchor === 'CEILING'
      ? maxY
      : item.anchor === 'WALL'
        ? Math.min(item.position.y, maxY)
        : item.anchor === 'SURFACE' ? item.position.y : floorY());
  // PRO-V1-8: the size block belongs to an off-platform product, not to what takes its place.
  const { external: _external, ...kept } = item;
  let next: PlacedItem = {
    ...kept,
    productId: product.id,
    assetVersion: product.asset?.version ?? 1,
    variantId: null,
    position: { x, y, z },
    // A wall item faces into the room from its wall (the stored angle can be stale or missing).
    ...(item.anchor === 'WALL' && wall
      ? { wallIndex: wall.index, rotationY: normalizeAngle(Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1])) }
      : {}),
  };
  const updatedProducts = { ...products, [product.id]: product };
  // The whole replacement is proposed first and refused as a whole: a recess refusal carries its own reason,
  // and nothing is committed (scene, products and history stay as they were).
  if (item.anchor === 'SURFACE') {
    // Task 66-A: the host decides what it may carry (a vase on a sofa would commit and then raise a BLOCK), the same rule
    // the host-replace loop below applies to its guests.
    const hostItem = item.parentItemId ? scene.items.find((i) => i.id === item.parentItemId) : undefined;
    // A swap within the guest's own category (a colour or size sibling) is never refused for what the host accepts: a
    // legacy guest whose host no longer allows its category stays swappable (the geometry check below still applies).
    const sameCategory = current?.categorySlug !== undefined && current.categorySlug === product.categorySlug;
    if (hostItem && !sameCategory) {
      const replacementDims = dimsOf(updatedProducts);
      const guestDims = itemDims(next, replacementDims);
      const hostDims = itemDims(hostItem, replacementDims);
      if (!hostAcceptsGuest(hostDims, hostItem.anchor, guestDims))
        return {
          ok: false,
          reason: (isRecessGuest(guestDims) ? recessNoticeKey('recess-host-disabled') : null) ?? 'editor.surface.replaceRefused',
        };
    }
    // 66-D: a bedding guest swaps to the member of its size family that fits the bed (an explicit size swap inside one family,
    // "Model seçenekleri", keeps the member the user chose) and takes the category spot of its new size.
    if (hostItem && beddingFitMode(product.categorySlug)) {
      const hostDims = itemDims(hostItem, dimsOf(updatedProducts));
      const sameFamily = Boolean(product.familyId) && product.familyId === current?.familyId;
      if (hostDims) {
        // 66-E: inside one family the member is kept and only its state (draped or folded) is resolved.
        const picked = pickBeddingMember(hostDims, product, updatedProducts, { only: sameFamily });
        if (!picked.ok) return { ok: false, reason: picked.reason };
        next = asPicked(next, picked);
        if (picked.product.id !== product.id) swappedMembers.set(picked.product.id, picked.product);
      }
      next = respotBeddingGuest(room, hostItem, next, item, updatedProducts, scene.items);
    }
    const supported = supportGuestDetailed(room, scene.items, updatedProducts, next);
    if (!supported.ok) return { ok: false, reason: supported.reason ?? 'editor.surface.replaceRefused' };
    next = supported.item;
  }
  let items = carryGuests(
    scene,
    { ...scene, items: scene.items.map((i) => (i.id === itemId ? next : i)) },
    room,
  ).items;
  const dimsAfter = dimsOf(updatedProducts);
  // 66-D: lowest bedding layer first, so a pillow's lift sees the duvet (and throw) already seated on the new bed.
  const layerOfGuest = (guest: PlacedItem) => beddingLayerOf(itemDims(guest, dimsAfter)?.categorySlug) ?? -1;
  for (const guest of items.filter((i) => i.parentItemId === itemId).sort((a, b) => layerOfGuest(a) - layerOfGuest(b))) {
    // Each guest needs the capability that fits it: carriesItems for an ordinary one, acceptsRecessed for a recessed one.
    const recessedGuest = isRecessGuest(itemDims(guest, dimsAfter));
    const capable = hostAcceptsGuest(dimsAfter.get(product.id), next.anchor, itemDims(guest, dimsAfter));
    // 66-D: a bedding guest swaps to the member of its size family that fits the new bed in the same commit (an uncached family
    // keeps the guest's member, and the support rule below refuses it as before when it no longer fits).
    let moved = guest;
    const hostDims = itemDims(next, dimsAfter);
    const memberOf = capable && hostDims && beddingFitMode(itemDims(guest, dimsAfter)?.categorySlug) ? chosenProductOf(guest, updatedProducts) : undefined;
    if (memberOf && hostDims) {
      const picked = pickBeddingMember(hostDims, memberOf, updatedProducts);
      if (!picked.ok) return { ok: false, reason: picked.reason };
      moved = asPicked(guest, picked);
      if (picked.product.id !== memberOf.id) swappedMembers.set(picked.product.id, picked.product);
      // Always at the category spot of the new bed: the foot-edge and head-zone contract is relative to its bbox.
      moved = respotBeddingGuest(room, next, moved, guest, updatedProducts, items, true);
    }
    let supported = capable
      ? supportGuestDetailed(room, items, updatedProducts, moved)
      : ({ ok: false, reason: recessedGuest ? recessNoticeKey('recess-host-disabled') : null } as const);
    // A kept member whose carried pose no longer fits (a bed of another length) is tried at its category spot before refusing.
    if (!supported.ok && memberOf && hostDims && moved === guest) {
      const respot = respotBeddingGuest(room, next, guest, guest, updatedProducts, items, true);
      if (respot !== guest) supported = supportGuestDetailed(room, items, updatedProducts, respot);
    }
    if (!supported.ok) return { ok: false, reason: supported.reason ?? 'editor.surface.replaceRefused' };
    items = items.map((i) => (i.id === guest.id ? supported.item : i));
  }
  // 66-D: a replaced bedding guest may change what the upper layers rest on.
  if (item.anchor === 'SURFACE' && item.parentItemId) items = [...reseatBeddingLayers(items, dimsAfter, room.floorPolygon, new Set([item.parentItemId]))];
  // CV2-04g §4: the ceiling rules run on the replacement before anything is committed.
  if (baselines && next.anchor === 'CEILING' && isCeilingRecessGuest(itemDims(next, dimsAfter))) {
    const refusal = ceilingRecessRefusal(room, { ...scene, items }, updatedProducts, itemId, baselines);
    // S2b: a size/family swap that does not fit is refused as a whole with the numbers ("X cm gerekiyor, burada Y cm").
    if (refusal) return { ok: false, reason: refusal.notice, ...(refusal.params ? { params: refusal.params } : {}) };
  }
  const isFixture = product.fixtureType !== 'NONE';
  return {
    ok: true,
    ...(swappedMembers.size ? { products: [...swappedMembers.values()] } : {}),
    value: {
      ...scene,
      items,
      lighting: {
        ...scene.lighting,
        ...(!isFixture && scene.lighting.fixtureItemId === itemId ? { fixtureItemId: null } : {}),
        ...(!isFixture && scene.lighting.fixtures
          ? { fixtures: scene.lighting.fixtures.filter((fixture) => fixture.itemId !== itemId) }
          : {}),
        // CV2-16c2: a replaced default spot is an ordinary item from now on.
        ...pruneDefaultSpotIds(scene.lighting, new Set([itemId])),
      },
    },
  };
}

/** All new actions default to editing-only; only this explicit viewer allowlist bypasses the guard. */
export const VIEWER_ACTIONS = new Set(['compositionOf', 'groupAccessOf', 'closeModularSheet', 'load', 'openSheet', 'setSheetSnap', 'setCameraMode', 'setElevationWall', 'enterWalkthrough', 'exitWalkthrough', 'requestCamera', 'setZoomAtLimit', 'toggleMeasurement', 'setOrbiting',
  // S1-01: restoring a saved camera is a view change (the writes saveCamera / renameCamera / deleteCamera stay guarded).
  'restoreCamera', 'clearCameraRestore', 'restoreView',
  // S1-02: presentation mode is view state; a viewer may present (the AI check is inside `enterPresentation`).
  'enterPresentation', 'exitPresentation', 'setPresentationOption',
  // PRO-V1-8: names, sizes and photos of what is already placed, not an edit.
  'takeExternalProducts',
  // A revalidation, not an edit: a read-only view learns the table models too.
  'refreshTableZones']);

/** MOD-3b: the group actions that resolve to a `ModularResult` (a read-only editor answers `READ_ONLY`, never `undefined`). */
const MODULAR_RESULT_ACTIONS = new Set([
  'addComposition', 'applyReconfigure', 'previewReconfigure', 'setMemberFinish', 'setGroupFinish', 'ungroupComposition',
  'removeComposition', 'removeModuleFromComposition', 'rotateCompositionBy', 'nudgeComposition',
]);

/** AI-06: the actions of the AI flow itself; they stay callable while a proposal is pending or under review. */
export const AI_ACTIONS = new Set(['setAiPhase', 'setAiPreview', 'applyAiProposal']);
/** CV2-16c2: the placed default ceiling spots for `points` (empty when the product has no model). */
function defaultSpotItems(
  room: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  product: EditorProduct,
  points: readonly (readonly [number, number])[],
): PlacedItem[] {
  if (points.length === 0 || !product.asset?.glbUrl) return [];
  const prefix = newId();
  return points.map(([x, z], index) => {
    const position = { x, y: 0, z };
    return {
      id: defaultSpotItemId(prefix, index),
      productId: product.id,
      variantId: null,
      assetVersion: product.asset?.version ?? 1,
      position: {
        x,
        y: pinnedY(room, scene, { id: 'default-spot', productId: product.id, position, anchor: 'CEILING' }, { ...products, [product.id]: product }, product, undefined, 0) ?? 0,
        z,
      },
      rotationY: 0,
      anchor: 'CEILING',
      origin: 'MANUAL',
    } satisfies PlacedItem;
  });
}

/** The scene with the default spots, their lighting entries and the design-wide switch added. */
function withDefaultSpots(s: SceneDocument, items: PlacedItem[], room: RoomDocument): SceneDocument {
  // CV2-20: the entries come from `defaultSpotStamps`, the same function the layout's merge simulation reads.
  const stamps = defaultSpotStamps(
    room,
    items.map((item) => [item.position.x, item.position.z] as const),
    { productId: items[0]?.productId ?? '' },
  );
  return {
    ...s,
    items: [...s.items, ...items],
    lighting: {
      ...s.lighting,
      fixtures: [
        ...(s.lighting.fixtures ?? []),
        ...items.map((item, index) => ({ itemId: item.id, ...stamps[index]! })),
      ],
      defaultSpotIds: [...(s.lighting.defaultSpotIds ?? []), ...items.map((item) => item.id)],
      defaultSpotsOn: true,
    },
  };
}

/**
 * Actions that still work while `aiPhase !== 'idle'`: `commit` (every user-facing mutation is itself locked, and
 * `applyAiProposal` needs it), `markSaved` (a save in flight keeps the editor version current), `addProducts` (the
 * review's product batch), `setHoveredItem` and `setName` (the name is not part of the scene a proposal was made for).
 */
export const AI_LOCK_EXEMPT = new Set(['markSaved', 'addProducts', 'setHoveredItem', 'setName', 'commit', 'runEditingEnabled', 'setPendingCameraPose',
  // INS-00: the rig's own bookkeeping of the view-only inspect mode; it must land during an AI phase too (like the pending pose).
  'setInspectReturnPose', 'markInspectSwitched',
  // PRO-V1-8: so does an answer with off-platform products.
  'takeExternalProducts',
  // A table model arrives whenever it arrives.
  'refreshTableZones',
]);

/** CV3-05a: what a run action answers in a read-only editor (a refusal, never `undefined`). */
const RUN_ACTIONS_READ_ONLY = { ok: false, refusal: { key: RUN_LOCKED } } as const;
function readOnlyFallback(name: string): unknown {
  if (name === 'addBundle') return [];
  if (name === 'addItem') return '';
  if (name === 'requestPlacement') return { ok: false, reason: 'editor.ai.blocked' };
  if (name === 'addOpeningDraft' || name === 'moveRunDrag') return null;
  if (name === 'duplicateItem' || MODULAR_RESULT_ACTIONS.has(name)) return { ok: false, reason: 'READ_ONLY' };
  if (name === 'openModularSheet' || name === 'enterInspect') return false;
  if (name === 'applyAiProposal') return { ok: false, reason: 'editor.ai.blocked' };
  if (name === 'loadKitchenCatalog' || name === 'loadLineCatalog') return Promise.resolve(false);
  if (name === 'runEditingEnabled') return false;
  if (name === 'saveCamera' || name === 'renameCamera' || name === 'deleteCamera') return { ok: false, reason: 'editor.cameras.locked' };
  if (name === 'previewKitchen' || name === 'previewStorage') return { refused: 'unavailable' };
  if (name === 'cancelRunDrag') return undefined;
  if (RUN_ACTION_NAMES.has(name)) return RUN_ACTIONS_READ_ONLY;
  return undefined;
}
const RUN_ACTION_NAMES = new Set([
  'commitRun', 'createKitchen', 'insertModule', 'moveModule', 'swapModule', 'resizeModule', 'setModuleConfig', 'changeModuleTemplate',
  'removeModule', 'setLook', 'setRunParts', 'setCorner', 'fillRun', 'addEndPanels', 'addWallRun', 'reattachRun', 'removeRun',
  'startRunDrag', 'endRunDrag', 'flushRunSteps',
  // CV3-09h: the storage tool's writes on the same channel.
  'createStorage', 'setStorageRun',
  // CV3-09m (09m2): "Tümü" interior edits.
  'setRunInterior',
]);

/** S1-01: why `name` cannot name a camera among `cameras` (`selfId` is the one being renamed), or null. */
function cameraNameError(cameras: readonly SavedCamera[], name: string, selfId: string | null): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'editor.cameras.nameEmpty';
  if (trimmed.length > SAVED_CAMERA_NAME_MAX) return 'editor.cameras.nameTooLong';
  if (cameras.some((c) => c.id !== selfId && sameCameraName(c.name, trimmed))) return 'editor.cameras.nameTaken';
  return null;
}

/**
 * S1-01 D2: the raw write of `scene.cameras`: dirty (so autosave stores it) but no undo snapshot. An emptied list drops the key, so a
 * design without cameras keeps the document it had (and needs no `saved-cameras-v1`).
 */
function writeCameras(set: (patch: Partial<EditorState>) => void, scene: SceneDocument, cameras: SavedCamera[]): void {
  let next: SceneDocument;
  if (cameras.length) next = { ...scene, cameras };
  else {
    const { cameras: _dropped, ...rest } = scene;
    next = rest;
  }
  set({ scene: next, dirty: true, lastChangeAt: Date.now() });
}

function guardEditing(action: (...args: never[]) => unknown, readOnly: () => boolean, fallback: unknown) {
  return (...args: never[]) => readOnly() ? fallback : action(...args);
}

/** S1-02 (P4): what presentation mode keeps on screen. */
export interface PresentationOptions {
  /** The selection outline ("Seçim çerçevesi"). */
  outline: boolean;
  /** The selected item's W/D/H label ("Ölçü etiketi"), whatever the measurements preference is. */
  sizeLabel: boolean;
}

/** S1-02: the 3D views presentation mode is offered in (not the plan, not the walkthrough). */
export const isPresentationView = (mode: CameraMode): boolean => mode !== 'FLOOR_PLAN' && mode !== 'WALKTHROUGH';

/**
 * S1-02 §4: why presentation mode cannot start now (an i18n key under `editor.presentation`), or null. One function for
 * `enterPresentation` and the Kamera menu's disabled reason. `renderOpen` is the LV-8i render view (`useRenderUi`).
 */
export function presentationBlockReason(
  s: Pick<EditorState, 'cameraMode' | 'aiPhase' | 'modularSheet' | 'modularEnabled' | 'readOnly' | 'kitchenDraft' | 'storageDraft'>,
  renderOpen: boolean,
): string | null {
  if (!isPresentationView(s.cameraMode)) return 'editor.presentation.unavailableView';
  // An AI preview must not be framed without its banner.
  if (s.aiPhase !== 'idle') return 'editor.presentation.aiLocked';
  // The configurator sheet unmounts the Viewport (EditorShell's `modularOpen`).
  if (!s.readOnly && s.modularEnabled && s.modularSheet !== null) return 'editor.presentation.modularOpen';
  if (renderOpen) return 'editor.presentation.renderOpen';
  // Owner 2026-12-08 (option A): entering closes the kitchen sheet, which would drop an unfinished kitchen or storage draft.
  if (s.kitchenDraft !== null || s.storageDraft !== null) return 'editor.presentation.draftOpen';
  return null;
}

/**
 * S1-02 (P3): what entering presentation mode closes, in one `set`: the patch `openSheet(null)` applies (kitchen / storage
 * drafts and pickers, the wall pick, the replace / add targets) but never its return to the guest list, plus the surface pick,
 * both delete confirmations, the placement notice and the hover. The selection is kept.
 */
function presentationClosePatch(s: EditorState): Partial<EditorState> {
  return {
    ...sheetPatch(s, null),
    storageDraft: null,
    storageSelection: null,
    storageTool: null,
    kitchenDraft: null,
    kitchenModule: null,
    kitchenPicker: null,
    kitchenModulePicker: false,
    kitchenModuleReplaceId: null,
    kitchenModuleTab: null,
    kitchenInsert: null,
    catalogBranch: null,
    wallPick: false,
    hoveredWall: null,
    replaceTarget: null,
    guestListReturn: null,
    addOnTopHostId: null,
    guestMarkId: null,
    activeOpeningId: null,
    activeStructureId: null,
    surfacePick: null,
    pendingPick: null,
    deleteTarget: null,
    openingDeleteTarget: null,
    placementNotice: null,
    placementNoticeParams: null,
    hoveredItemId: null,
    hoveredShell: null,
    hoveredCapturedId: null,
    hoveredHandle: null,
  };
}

/**
 * INS-00 §3.4: why the inspect state must end, or null while it holds. One pure function for the reconciler and for
 * `enterInspect` (which refuses whatever would be cleared at once, judged in the ORBIT it switches to).
 */
export function inspectExitReason(
  s: Pick<EditorState, 'scene' | 'selectedId' | 'selectedCompositionId' | 'cameraMode' | 'modularSheet' | 'sheet' | 'replaceTarget' | 'aiPhase' | 'wallPick' | 'surfacePick' | 'placementPick'>,
  inspect: InspectState,
): string | null {
  if (!s.scene?.items.some((item) => item.id === inspect.itemId)) return 'item-missing';
  // The item joined, left or changed group (ungroup, a group removed): the target no longer is what was framed.
  if ((compositionOfItem(s.scene, inspect.itemId)?.id ?? null) !== inspect.compositionId) return 'composition-changed';
  if (s.selectedId !== inspect.itemId) return 'selection';
  if (inspect.compositionId !== null && s.selectedCompositionId !== inspect.compositionId) return 'selection';
  if (s.cameraMode === 'WALKTHROUGH') return 'walkthrough';
  if (s.modularSheet) return 'modular-sheet';
  const sheetAllowed =
    s.sheet === null ||
    s.sheet === 'variant' ||
    // 66-A (#106): the guest list sheet; the host is `selectedId`.
    s.sheet === 'guests' ||
    // A replace of the inspected item, or of one of its guests from a guest list row (`startGuestReplace`): host inspect stays.
    (s.sheet === 'catalog' &&
      s.replaceTarget?.kind === 'item' &&
      (s.replaceTarget.id === inspect.itemId || isInspectGuest(s, inspect, s.replaceTarget.id)));
  if (!sheetAllowed) return 'sheet';
  if (s.aiPhase !== 'idle') return 'ai-phase';
  if (s.wallPick || s.surfacePick || s.placementPick) return 'pick';
  // The store holds ORBIT from `enterInspect` on (the same write), so any other mode is the user's (R4): it ends inspect.
  // `switched` is not part of this: it only tells the rig the flight has landed.
  if (s.cameraMode !== 'ORBIT') return 'camera-mode';
  return null;
}

/**
 * 66-A (the guest list, #106: sheet `guests`, the host is `selectedId`): `itemId` is a guest of the
 * inspected host: it hangs from or stands on it (`parentItemId`), which is what the list shows. A replace from a list row
 * (`startGuestReplace`) targets such a guest and keeps the host inspect; after a re-target the host is `retargetedFrom`,
 * so a sibling's replace keeps it too.
 */
function isInspectGuest(
  s: { scene: SceneDocument | null },
  inspect: Pick<InspectState, 'itemId' | 'retargetedFrom'>,
  itemId: string,
): boolean {
  const parent = s.scene?.items.find((item) => item.id === itemId)?.parentItemId;
  return parent !== undefined && (parent === inspect.itemId || parent === inspect.retargetedFrom);
}

/**
 * 66-A: a guest list row pick (`select(guestId)` then `openSheet(null)`) re-targets inspect to the guest instead of ending
 * it: same `returnPose`, `returnMode` and `switched`, new `itemId`/kind/group, and `retargetedFrom` remembering the host.
 * The rig re-enters from the live pose when `inspect.itemId` changes (INS-3). The way back is the guest list's own return
 * (`guestListReturn`, consumed by `openSheet(null)`, which re-selects the host): selecting `retargetedFrom` again returns
 * inspect to the host, it does not end it. Only on a `selection` change, and only for the direct guests of the inspected
 * item (`parentItemId === inspect.itemId`). Null (the caller then clears as usual) for anything else, for an id new in the
 * scene (a duplicate exits, A3), or when the new state would be cleared anyway.
 */
function inspectRetarget(
  s: Parameters<typeof inspectExitReason>[0],
  previous: Pick<EditorState, 'scene'>,
  inspect: InspectState,
): InspectState | null {
  const id = s.selectedId;
  if (!id || id === inspect.itemId) return null;
  if (!previous.scene?.items.some((item) => item.id === id)) return null;
  const parent = s.scene?.items.find((item) => item.id === id)?.parentItemId;
  const toGuest = parent === inspect.itemId;
  const backToHost = inspect.retargetedFrom !== null && id === inspect.retargetedFrom;
  if (!toGuest && !backToHost) return null;
  const composition = compositionOfItem(s.scene, id);
  const next: InspectState = {
    ...inspect,
    itemId: id,
    kind: composition ? 'composition' : 'item',
    compositionId: composition?.id ?? null,
    retargetedFrom: toGuest ? (inspect.retargetedFrom ?? inspect.itemId) : null,
  };
  return inspectExitReason(s, next) === null ? next : null;
}

/**
 * The state change that ends inspect: it clears `inspect` and puts the camera mode back, but only while the mode still is
 * the inspect-owned ORBIT (a mode the user chose since wins). The pose it returns to waits in `pendingCameraPose` for the
 * rig (R3): when the mode is restored, or when `handOffPose` is set for the configurator's return (§3.4a). The rig's own
 * fly-back for a same-mode exit is INS-3. Pure; applied with a raw `set` by the reconciler (R4).
 */
function inspectClearPatch(
  s: Pick<EditorState, 'cameraMode'>,
  inspect: InspectState,
  handOffPose = false,
): Pick<EditorState, 'inspect'> & Partial<Pick<EditorState, 'cameraMode' | 'pendingCameraPose'>> {
  const restoreMode = s.cameraMode === 'ORBIT' && inspect.returnMode !== 'ORBIT';
  return {
    inspect: null,
    ...(restoreMode ? { cameraMode: inspect.returnMode } : {}),
    ...(inspect.returnPose && (restoreMode || handOffPose) ? { pendingCameraPose: inspect.returnPose } : {}),
  };
}

/**
 * INS-00 §3.4 / R4: the single reconciler. A store subscriber that clears `inspect` with a raw `setState`, not through
 * `exitInspect` (that one is wrapped by the editing guard and does nothing during an AI phase, which is exactly when the
 * exit must happen). Exported so the tests can subscribe it before or after another subscriber.
 */
export function installInspectReconciler(
  store: Pick<typeof useEditorStore, 'subscribe' | 'setState' | 'getState'>,
): () => void {
  // The scene as of the last time the target was consistent. A retarget needs "was this id already in the scene?", and the
  // notification's `previous` is not reliable for that: a nested write by another subscriber (the guest list closing)
  // hands this one the intermediate state, which already holds a duplicate's copy.
  let baseline: SceneDocument | null = null;
  return store.subscribe((_notified, previous) => {
    // The latest state, not the one this notification carries: a nested write by another subscriber may have moved on.
    const state = store.getState();
    const inspect = state.inspect;
    if (!inspect) {
      baseline = null;
      return;
    }
    baseline ??= previous.scene;
    const reason = inspectExitReason(state, inspect);
    if (reason === null) {
      baseline = state.scene;
      return;
    }
    const retarget = reason === 'selection' ? inspectRetarget(state, { scene: baseline }, inspect) : null;
    if (retarget) {
      baseline = state.scene;
      store.setState({ inspect: retarget });
    } else store.setState(inspectClearPatch(state, inspect));
  });
}

export const useEditorStore = create<EditorState>()((set, get) => {
const state: EditorState = {
  // CV3-05a §5 (05a1b): the kitchen run-action channel (`commitRun` and the run actions).
  ...createKitchenSlice(set, get, {
    validate: (s, room, scene) =>
      validateEditorScene(room, scene, s.products, s.validationBaseline, s.surfaceValidationBaseline, s.customFurnitureBaseline),
    dimsOf,
    newId,
    undoDepth: UNDO_DEPTH,
  }),
  // CV3-09h: the storage tool's own state (preset, draft); its scene writes are the kitchen channel's.
  ...createStorageSlice(set, get),
  readOnly: false,
  publicCost: null,
  surfacePick: null,
  surfaceDragSpots: [],
  pendingPlacements: [],
  pendingPick: null,
  pendingSkipped: 0,
  addPendingPlacements: (entries) => {
    const { pendingPlacements: current, designId } = get();
    const taken = new Set(current.map((e) => e.id));
    const added: PendingPlacement[] = [];
    for (const entry of entries) {
      const key = entry.key !== undefined && PENDING_KEY.test(entry.key) ? entry.key : undefined;
      const id = key ? pendingKeyId(key) : newPendingId();
      if (taken.has(id) || (key && designId && keyPlaced(designId, key))) continue;
      taken.add(id);
      added.push({ id, productId: entry.productId, source: entry.source, ...(key ? { key } : {}) });
    }
    if (added.length) set((s) => ({ pendingPlacements: [...s.pendingPlacements, ...added] }));
    return added;
  },
  removePendingPlacement: (id) => {
    carrierWarned.delete(id);
    set((s) => ({
      pendingPlacements: s.pendingPlacements.filter((entry) => entry.id !== id),
      pendingPick: s.pendingPick?.entryId === id ? null : s.pendingPick,
    }));
  },
  setPendingSkipped: (count) => set({ pendingSkipped: count }),
  placePendingPlacement: (id) => {
    const { pendingPlacements, products, room, scene, readOnly, placementLimit } = get();
    const entry = pendingPlacements.find((e) => e.id === id);
    if (!entry) return { ok: false, reason: 'missing' };
    const product = products[entry.productId];
    // The backstops of `addItem` and the catalogue: a product without a model, a bundle (placed through `addBundle`, never here) or an
    // unknown product is never placed from the tray, and a read-only design takes nothing.
    if (!room || !scene || readOnly || !product || product.bundleMembers?.length) return { ok: false, reason: 'missing' };
    if (product.available === false) return { ok: false, reason: 'editor.pending.unavailable' };
    // M9-1f B1: a keyed chip whose lane item rested on a scanned carrier goes onto that carrier's replacement (one commit). Owner decision
    // 2026-11-15: when the guest is a candidate of that surface entry and its host is the MATCH item that replaced the carrier it is a MATCH placement,
    // which uses no plan quota (the 64 cap and the no-3D rule still apply); every other placement is MANUAL and counted.
    // A chip without a usable carrier (no proposal, item or carrier, a product that is not a plain SURFACE guest) takes today's path below: the
    // host pick (MANUAL). A chip that was warned before re-runs the plan (the replacement may exist now) and falls to the host pick without a second note.
    let carrierPending = false;
    const carrier = entry.key ? getCarrierLookup()(entry.key) : undefined;
    const onCarrier = !!carrier && carrier !== 'pending' && product.anchorType === 'SURFACE' && !isRecessGuest(productDimsOf(product)) && !product.recessPlacementReason;
    const matchGuest = onCarrier && carrierGuestOrigin(scene, carrier, product.id) === 'MATCH';
    // The plan limit is not known yet: wait rather than place past a limit that may apply (like duplicate, a quiet refusal).
    const refusal = (): PendingPlaceResult | undefined => {
      if (placementLimit === undefined) return { ok: false, reason: 'missing' };
      const decision = placeDecision(product, countedPlacements(scene, room), placementLimit);
      return decision === 'no3d' ? { ok: false, reason: 'editor.no3dModel' } : decision === 'quota' ? { ok: false, reason: 'editor.placementLimit' } : undefined;
    };
    if (matchGuest) {
      if (placeDecision(product, 0, null) === 'no3d') return { ok: false, reason: 'editor.no3dModel' };
    } else {
      const refused = refusal();
      if (refused) return refused;
    }
    if (carrier === 'pending') carrierPending = true;
    else if (onCarrier) {
      const outcome = placeOnCarrier(entry, product, carrier, carrierWarned.has(id));
      if (outcome) return outcome;
      // The carrier path did not apply (no usable box data): the host pick below is a MANUAL placement, so the plan quota applies after all.
      if (matchGuest) {
        const refused = refusal();
        if (refused) return refused;
      }
    }
    const result = get().addItem(product);
    if (!result.ok) {
      // The chip says what is missing; the generic host notice would only repeat it.
      if (result.reason === 'editor.surface.noHost') set({ placementNotice: null });
      return { ok: false, reason: result.reason };
    }
    if (get().surfacePick?.guest.id === result.value) {
      set({ pendingPick: { guestId: result.value, entryId: id } });
      // The tray is hidden while the pick is open, so a "waiting for the position" reason goes through the notice line.
      if (carrierPending) set({ placementNotice: 'editor.pending.carrierPending', placementNoticeSeq: get().placementNoticeSeq + 1 });
      return { ok: true, state: 'picking' };
    }
    finishPendingChip(id);
    return { ok: true, state: 'placed' };
  },
  placementHint: null,
  placementNotice: null,
  placementNoticeParams: null,
  placementNoticeSeq: 0,
  deleteTarget: null,
  clearPlacementNotice: () => set({ placementNotice: null, placementNoticeParams: null }),
  startSurfacePick: (guest) => {
    const result = pickSurface(guest);
    if (!result.ok && result.notice) set({ placementNotice: result.notice });
    return result.ok;
  },
  cancelSurfacePick: () => set({ surfacePick: null, pendingPick: null }),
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
    // A recessed guest's spots are lifted to the physical host top: the base height is never the ray plane.
    const hit = surfaceRayHit(origin, direction, rayPlanesOf(pick.spots), scene.items, dims, room.floorPolygon, { body: true });
    if (!hit) {
      if (options?.hover) {
        if (pick.hint !== 'editor.surface.hoverHost') set({ surfacePick: { ...pick, hint: 'editor.surface.hoverHost' } });
        return;
      }
      if (pick.preview || pick.reason !== 'editor.surface.tapHost' || pick.hint !== null) set({ surfacePick: { ...pick, preview: null, reason: 'editor.surface.tapHost', hint: null } });
      return;
    }
    // CV3-09s §3.7: a shelf cell under the pointer (its front, or the host's front near it): the tapped point pulled inside the cell.
    if (hit.shelf) {
      const index = surfaceSpotIndex(pick.spots, hit.host.id, hit.shelf);
      const spot = pick.spots[index];
      const guest = spotGuest(pick.guest, {
        hostId: hit.host.id,
        position: hit.position,
        rotationY: spot?.rotationY ?? placedItemRotationY(hit.host, room.floorPolygon),
        shelf: hit.shelf,
        productId: spot?.productId,
        assetVersion: spot?.assetVersion,
      });
      const result = supportGuestDetailed(room, scene.items, products, guest, true);
      const preview = result.ok ? result.item : guest;
      const reason = result.ok ? null : (result.reason ?? 'editor.surface.shelf-footprint');
      if (pick.preview && sameSurfacePlacement(pick.preview, preview) && pick.reason === reason && pick.hint === null) return;
      set({ surfacePick: { ...pick, index: index < 0 ? pick.index : index, preview, reason, hint: null } });
      return;
    }
    // 66-D: the member of the guest's size family that fits the host under the pointer (the tapped point is kept).
    let base = pick.guest;
    const hitDims = itemDims(hit.host, dims);
    const chosen = hitDims && beddingFitMode(itemDims(pick.guest, dims)?.categorySlug) ? chosenProductOf(pick.guest, products) : undefined;
    if (chosen && hitDims) {
      const picked = pickBeddingMember(hitDims, chosen, products);
      if (!picked.ok) {
        const index = pick.spots.findIndex((spot) => spot.hostId === hit.host.id);
        if (pick.preview !== null || pick.reason !== picked.reason || pick.hint !== null) set({ surfacePick: { ...pick, index, preview: null, reason: picked.reason, hint: null } });
        return;
      }
      base = asPicked(pick.guest, picked);
    }
    const spotted = spotGuest(base, {
      hostId: hit.host.id,
      position: hit.position,
      rotationY: placedItemRotationY(hit.host, room.floorPolygon),
    });
    const guestDims = itemDims(spotted, dims)!;
    // 66-E E3: a draped or folded duvet or bedspread previews at its spot, whatever the tapped point.
    const guest = hitDims ? snapDerivedGuest(hit.host, hitDims, spotted, guestDims, room.floorPolygon) : spotted;
    if (isRecessGuest(guestDims)) {
      // Recessed guest: the shared query decides (margin, clearance, pairs, cap) and gives the derived base.
      const placement = recessPlacement(
        scene,
        dims,
        guest,
        hit.host,
        room.floorPolygon,
        recessRootGeometryMapOf(products),
      );
      const preview = { ...guest, position: { ...guest.position, y: placement.supported ? placement.baseY : guest.position.y } };
      const reason = placement.supported ? null : (recessNoticeKey(placement.reason) ?? 'editor.recess.reasons.support');
      if (pick.preview && sameSurfacePlacement(pick.preview, preview) && pick.reason === reason && pick.hint === null) return;
      set({ surfacePick: { ...pick, index: surfaceSpotIndex(pick.spots, hit.host.id), preview, reason, hint: null } });
      return;
    }
    // A tap near the edge of a top (or on the body, which previews at the spot) is pulled inside the support range, so
    // the same tap never says "does not fit" when the product fits a little further in (CV2-12c).
    const hostDims = itemDims(hit.host, dims)!;
    const inside = clampSurfaceGuest(hit.host, hostDims, guest, guestDims, room.floorPolygon);
    const result = itemSurfaceSupport(hit.host, hostDims, inside, guestDims, room.floorPolygon);
    const preview = { ...inside, position: { ...inside.position, y: result.supported ? layeredGuestBase(result, inside, guestDims, scene.items, hit.host.id, dims, room.floorPolygon) : inside.position.y } };
    const reason = result.supported ? null : 'editor.surface.' + result.reason;
    // CV3-09s §3.7: a tap on the front of a host whose fitting shelves are behind closed doors goes to its top and says so.
    const hint = hit.body && pick.closedHosts?.has(hit.host.id) ? 'editor.surface.openDoors' : null;
    if (pick.preview && sameSurfacePlacement(pick.preview, preview) && pick.reason === reason && pick.hint === hint) return;
    set({ surfacePick: { ...pick, index: surfaceSpotIndex(pick.spots, hit.host.id), preview, reason, hint } });
  },
  refreshSurfacePick: () => {
    const { surfacePick: pick, room, scene, products } = get();
    if (!pick || !room || !scene) return;
    const current = pick.spots[pick.index];
    const closedHosts = new Set<string>();
    const fresh = candidates(room, scene, products, pick.guest, false, true, closedHosts);
    // Same spots in the pick's order first (its camera-distance sort), new ones after; a pick never loses its last spot.
    const key = (spot: SurfaceCandidate) => `${spot.hostId}|${spot.shelf ? shelfCellKey(spot.shelf) : ''}`;
    const order = new Map(pick.spots.map((spot, i) => [key(spot), i] as const));
    const spots = fresh.map((spot, i) => ({ spot, rank: order.get(key(spot)) ?? pick.spots.length + i })).sort((a, b) => a.rank - b.rank).map((e) => e.spot);
    if (!spots.length) return;
    const kept = current ? spots.findIndex((spot) => key(spot) === key(current)) : -1;
    const index = kept >= 0 ? kept : 0;
    set({
      surfacePick: {
        ...pick,
        spots,
        hostIds: new Set(spots.map((spot) => spot.hostId)),
        index,
        preview: kept >= 0 ? pick.preview : spotGuest(pick.guest, spots[0]!),
        reason: kept >= 0 ? pick.reason : null,
        hint: kept >= 0 ? pick.hint : null,
        closedHosts: closedHosts.size ? closedHosts : undefined,
      },
    });
  },
  placeSurface: () => {
    const pick = get().surfacePick;
    if (!pick?.preview || pick.reason) {
      if (pick?.reason) set({ placementNotice: pick.reason });
      return false;
    }
    const guest = pick.preview;
    const { room, scene } = get();
    const result = room && scene ? supportGuestDetailed(room, scene.items, get().products, guest) : null;
    if (!result?.ok) {
      // A recess refusal says why (margin, overlap, four openings); an ordinary one stays silent as before.
      if (result?.reason) set({ placementNotice: result.reason });
      return false;
    }
    const supported = result.item;
    const before = get().scene;
    const seqBefore = get().placementNoticeSeq;
    get().commit((s) => ({
      ...s,
      items: reseatGuestHosts(
        s.items.some((i) => i.id === guest.id)
          ? s.items.map((i) => (i.id === guest.id ? supported : i))
          : [...s.items, supported],
        new Set(supported.parentItemId ? [supported.parentItemId] : []),
      ),
    }));
    // Review m3: a refused commit (a run lock) keeps its notice and the pick.
    if (get().scene === before) return false;
    // M9-1f part 2: a tray chip goes when its guest is placed, not when its pick opens.
    const link = get().pendingPick;
    const linkedChip = link?.guestId === guest.id ? get().pendingPlacements.find((e) => e.id === link.entryId) : undefined;
    set((s) => ({
      surfacePick: null,
      ...selectionPatch({ item: guest.id }),
      // 66-E: the commit's own notice ("shown folded", a replaced top) stays; a stale refusal reason of the pick goes.
      ...(s.placementNoticeSeq === seqBefore ? { placementNotice: null } : {}),
      ...(link?.guestId === guest.id
        ? { pendingPlacements: s.pendingPlacements.filter((e) => e.id !== link.entryId), pendingPick: null }
        : {}),
    }));
    // M9-1f B1: a keyed chip placed by the host pick records its key too.
    if (linkedChip) {
      carrierWarned.delete(linkedChip.id);
      if (linkedChip.key) recordPlacedKey(get().designId, linkedChip.key);
    }
    return true;
  },
  moveSurfaceGuest: (id, origin, direction, grabOffset = { x: 0, z: 0 }, grabLift = 0) => {
    const { room, scene, products } = get();
    const guest = scene?.items.find((i) => i.id === id);
    if (!room || !scene || !guest || guest.anchor !== 'SURFACE') return;
    const spots = rayPlanesOf(get().surfaceDragSpots);
    // The pointer ray lifted to the grabbed point's height, and shifted by the grab offset: it meets each host-top
    // plane where the guest's CENTRE would be when the grabbed point follows the pointer, so the host-top containment
    // test is made for the guest itself, not for the ray's crossing of the top plane (which for a point grabbed high
    // on a tall guest lies far behind it). Host choice therefore follows the guest's centre.
    const lifted = { x: origin.x, y: origin.y - grabLift, z: origin.z };
    const hitAt = (from: typeof origin) =>
      surfaceRayHit(from, direction, spots, scene.items, dimsOf(products), room.floorPolygon);
    let hit = hitAt({ x: lifted.x + grabOffset.x, y: lifted.y, z: lifted.z + grabOffset.z });
    if (!hit) {
      // A fast or off-centre drag past the edge: the centre is off every host, but while the grabbed point is still
      // over the guest's current host, the guest is clamped there, flush to the edge, instead of stopping short.
      const under = hitAt(lifted);
      if (under && under.host.id === guest.parentItemId)
        hit = { ...under, position: { ...under.position, x: under.position.x + grabOffset.x, z: under.position.z + grabOffset.z } };
    }
    if (!hit) return;
    // CV3-09s §3.7: the level under the pointer (a shelf cell's front, else the top) is the guest's level; inside a cell the move is
    // clamped to it, and the pointer over another cell's front moves it there.
    const { shelf: _level, ...unshelved } = guest;
    const proposed: PlacedItem = { ...unshelved, parentItemId: hit.host.id, position: hit.position, ...(hit.shelf ? { shelf: hit.shelf } : {}) };
    const supported = supportGuest(
      room,
      scene.items,
      products,
      proposed,
      hit.host.id === guest.parentItemId || !!hit.shelf,
    );
    if (!supported || sameSurfacePlacement(guest, supported)) return;
    // P3 review S4: a matcher guest dragged onto another host keeps MATCH only on a MATCH host whose carrier lists its product (as the server judges it).
    const placed: PlacedItem = hit.host.id !== guest.parentItemId && guest.origin === 'MATCH' ? { ...supported, origin: reparentedGuestOrigin(scene, guest, hit.host.id) } : supported;
    // 66-D: the upper bedding layers on the old and the new host follow a lower layer that moved.
    get().commit((s) => ({
      ...s,
      items: reseatGuestHosts(
        s.items.map((i) => (i.id === id ? placed : i)),
        new Set([guest.parentItemId, placed.parentItemId].filter((hostId): hostId is string => Boolean(hostId))),
      ),
    }), {
      transient: get().dragging,
    });
  },
  requestRemoveItem: (id) => {
    if (get().surfacePick) return;
    const scene = get().scene;
    // MOD-3 §3.2: a member always asks first: "Modülü çıkar" or "Kanepeyi sil" (the dialog chooses).
    if (groupOfItem(id)?.comp) {
      set({ deleteTarget: id });
      return;
    }
    // Review m5: confirm whenever more than the item goes (guests on it or built into it, or an emptied run).
    const plan = scene ? removalPlan(scene, id) : null;
    if (plan && (plan.removed.size > 1 || plan.runsRemoved.length)) set({ deleteTarget: id });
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
  designZonesBaseline: undefined,
  placementLimit: undefined,
  flushDesignSave: undefined,
  roomSavePending: false,
  autosaveHold: 0,
  customFurnitureBaseline: emptyFurnitureBaseline(),
  templates: new Map(),
  customFurnitureEnabled: false,
  curtainLayersEnabled: false,
  skirtingEnabled: false,
  materialColorEnabled: false,
  designZonesEnabled: false,
  designWallsEnabled: false,
  designOpeningsEnabled: false,
  designWallOpeningsEnabled: false,
  wallThicknessEnabled: false,
  customStorageEnabled: false,
  wallTreatmentsEnabled: false,
  lightLinesEnabled: false,
  lightStairs: [],
  savedCamerasEnabled: false,
  projectRendersEnabled: false,
  externalProject: null,
  externalFailed: false,
  cameraRestore: null,
  ceilingExposure: null,
  layerTarget: null,
  modularCatalog: null,
  modularVisibleProductIds: undefined,
  modularBaseline: null,
  modularEnabled: false,
  selectedCompositionId: null,
  modularSheet: null,
  pendingCameraPose: null,
  inspect: null,
  selectedId: null,
  selectedCapturedId: null,
  selectedShell: null,
  hoveredShell: null,
  openingRemoveRequest: null,
  openingDeleteTarget: null,
  shellNotice: null,
  shellActionError: null,
  openingPickerFor: null,
  capturedNotice: null,
  hoveredCapturedId: null,
  hoveredItemId: null,
  hoveredHandle: null,
  orbiting: false,
  cameraMode: 'ORBIT',
  elevationWall: 0,
  walkthroughReturn: 'ORBIT',
  sheet: null,
  sheetSnap: 'half',
  catalogBranch: null,
  catalogSession: 0,
  wallTarget: 'all',
  wallPick: false,
  wallPickPurpose: { kind: 'material' },
  openingPickFailed: false,
  hoveredWall: null,
  replaceTarget: null,
  guestListReturn: null,
  addOnTopHostId: null,
  guestMarkId: null,
  toolbarPosition: null,
  dirty: false,
  savedContent: null,
  dragging: false,
  ceilingDragProbe: null,
  dragPointerId: null,
  dragStartScene: null,
  validation: null,
  loadSeq: 0,
  issueBaselineSeq: 0,
  lastSavedAt: null,
  lastChangeAt: null,
  past: [],
  future: [],
  cameraRequest: null,
  zoomAtLimit: { in: false, out: false },
  planZoom: 1,
  measurements: readMeasurementsPref(),
  presenting: false,
  presentationOptions: { outline: true, sizeLabel: true },
  aiPhase: 'idle',
  aiPreview: null,
  aiPreviewValidation: null,
  setAiPhase: (aiPhase) =>
    set(
      aiPhase === 'pending'
        ? {
            aiPhase,
            aiPreview: null,
            aiPreviewValidation: null,
            presenting: false,
            // Nothing the proposal was computed from may change, and nothing may keep a toolbar or a draft on screen.
            selectedId: null,
            selectedCapturedId: null,
            surfacePick: null,
            replaceTarget: null,
            deleteTarget: null,
            structureDrafts: null,
            placementNotice: null,
            wallPick: false,
          }
        : aiPhase === 'idle'
          ? { aiPhase, aiPreview: null, aiPreviewValidation: null, selectedId: null }
          : { aiPhase, presenting: false },
    ),
  setAiPreview: (aiPreview, aiPreviewValidation) => set({ aiPreview, aiPreviewValidation }),
  applyAiProposal: (proposal, selection, context) => {
    const { room, scene, products, designId, readOnly, aiPhase } = get();
    if (readOnly || !room || !scene) return { ok: false, reason: 'editor.ai.blocked' };
    if (proposal.designId !== designId || aiPhase === 'pending') return { ok: false, reason: 'editor.ai.blocked' };
    let merged: SceneDocument;
    try {
      merged = mergeAiProposal({ current: scene, proposal, selection, room, products, curtainLayersEnabled: get().curtainLayersEnabled, ...context });
    } catch (error) {
      return {
        ok: false,
        reason:
          error instanceof AiMergeError && error.code === 'PRODUCT_MISSING'
            ? 'editor.ai.productsMissing'
            : 'editor.ai.swapFailed',
      };
    }
    if (merged === scene) return { ok: false, reason: 'editor.ai.nothingSelected' };
    if (editorProductIds(merged, room).some((id) => !products[id]))
      return { ok: false, reason: 'editor.ai.productsMissing' };
    const validation = validateEditorScene(
      room,
      merged,
      products,
      get().validationBaseline,
      get().surfaceValidationBaseline,
      get().customFurnitureBaseline,
    );
    if (newBlockIssues(get().validation, validation).length > 0)
      return { ok: false, reason: 'editor.ai.blocked' };
    set({ aiPhase: 'idle', aiPreview: null, aiPreviewValidation: null, selectedId: null });
    // ONE commit: one `past` entry, so one undo() restores the previous scene exactly.
    // `noSlotReplace`: the validated scene is the committed scene (the user's existing duvet or sheet is never removed behind the validation).
    get().commit(() => merged, { noSlotReplace: true });
    // New and moved items are the AI items that are not the very same object as before. AI-20b (architect review 6): an existing
    // item changed by an approved suggestion is not an applied item (suggestions are counted on their own).
    const previous = new Map(scene.items.map((item) => [item.id, item]));
    const suggested = new Set(
      (proposal.existingSuggestions ?? []).filter((s) => selection.acceptedSuggestions?.has(s.id)).map((s) => s.itemId),
    );
    const itemIds = merged.items
      .filter((item) => item.origin === 'AI' && previous.get(item.id) !== item && !suggested.has(item.id))
      .map((item) => item.id);
    return { ok: true, value: { itemIds, finishCount: countFinishChanges(scene, merged) } };
  },
  draftOpeningId: null,
  structureDrafts: null,
  activeOpeningId: null,
  structureMove: null,
  structureMoveError: null,
  activeStructureId: null,

  load: ({
    designId,
    roomId,
    name,
    version,
    room,
    scene: saved,
    products,
    readOnly = false,
    publicCost,
    templates = new Map(),
    customFurnitureEnabled = false,
    curtainLayersEnabled = false,
    skirtingEnabled = false,
    materialColorEnabled = false,
    designZonesEnabled = false,
    designWallsEnabled = false,
    designOpeningsEnabled = false,
    designWallOpeningsEnabled = false,
    wallThicknessEnabled = false,
    customStorageEnabled = false,
    wallTreatmentsEnabled = false,
    lightLinesEnabled = false,
    savedCamerasEnabled = false,
    projectRendersEnabled = false,
    ceilingExposure = null,
    modularCatalog = null,
    modularVisibleProductIds,
    modularEnabled = false,
  }) => {
    clearFamilyMembers(); // 66-D: the size-family cache belongs to one loaded design's products
    const map = Object.fromEntries(products.map((p) => [p.id, p]));
    // MOD-3b §3.2: a composition member only gets its `y` re-derived from the room's floor (guests carried); x, z and
    // rotation never change here, so an unchanged design stays clean and its layout codes keep their severity.
    const scene = adaptSavedScene(room, rederiveCompositionY(saved, room), map, templates);
    const validationBaseline = previousAnchorsOf(saved);
    const surfaceValidationBaseline = previousSurfaceBindingsOf(saved);
    const customFurnitureBaseline = editorFurnitureBaseline(saved, templates);
    const modularBaseline = modularBaselineFor(saved, room, modularCatalog, modularVisibleProductIds);
    carrierWarned.clear();
    set({
      surfacePick: null,
      placementChoice: null,
      placementPick: null,
      // The tray itself is the persisted per-design record, hydrated by `usePendingPlacements` after a load (a reload of the same
      // design keeps it); only the open pick and the skipped count are session state of one load.
      pendingPick: null,
      pendingSkipped: 0,
      placementNotice: null,
      placementHint: null,
      deleteTarget: null,
      readOnly,
      publicCost: readOnly ? publicCost ?? null : null,
      // S1-02: a load (and so a design switch) leaves presentation mode.
      presenting: false,
      ...(readOnly ? { sheet: null, cameraMode: 'ORBIT' as const, ...planZoomState(1) } : {}),
      // Task 68 (G4): a sheet of the previous design does not stay open on another one (first load and a reload of the same design unchanged).
      ...(get().designId !== null && get().designId !== designId ? { sheet: null } : {}),
      designId,
      roomId,
      name,
      version,
      room,
      scene,
      products: map,
      templates,
      customFurnitureEnabled,
      curtainLayersEnabled,
      skirtingEnabled,
      materialColorEnabled,
      designZonesEnabled,
      designWallsEnabled,
      designOpeningsEnabled,
      designWallOpeningsEnabled,
      wallThicknessEnabled,
      customStorageEnabled,
      wallTreatmentsEnabled,
      lightLinesEnabled,
      lightStairs: [],
      savedCamerasEnabled,
      projectRendersEnabled,
      externalProject: null,
      externalFailed: false,
      cameraRestore: null,
      ceilingExposure,
      modularCatalog,
      modularVisibleProductIds,
      modularBaseline,
      modularEnabled,
      modularSheet: null,
      pendingCameraPose: null,
      inspect: null,
      ...selectionPatch(null),
      hoveredShell: null,
      openingRemoveRequest: null,
      openingDeleteTarget: null,
      shellNotice: null,
      shellActionError: null,
      openingPickerFor: null,
      capturedNotice: null,
      hoveredCapturedId: null,
      wallTarget: 'all',
      wallPick: false,
      wallPickPurpose: { kind: 'material' },
      openingPickFailed: false,
      hoveredWall: null,
      hoveredItemId: null,
      hoveredHandle: null,
      orbiting: false,
      structureDrafts: null,
      activeOpeningId: null,
      activeStructureId: null,
      elevationWall: 0,
      dragging: false,
      ceilingDragProbe: null,
      dragPointerId: null,
      dragStartScene: null,
      runDrag: null,
      runSteps: null,
      runNotice: null,
      runAnnouncement: null,
      kitchenFocus: null,
      kitchenDraft: null,
      kitchenModule: null,
      kitchenPicker: null,
      kitchenModulePicker: false,
      kitchenModuleReplaceId: null,
      kitchenModuleTab: null,
      kitchenInsert: null,
      // The palette is merged into `templates`, which this load replaces: it is read again on the next Mutfak entry.
      kitchenCatalog: { status: 'idle', lineId: get().kitchenCatalog.lineId },
      storageCatalog: { status: 'idle', lineId: get().storageCatalog.lineId, seedKeys: get().storageCatalog.seedKeys },
      storageDraft: null,
      storageSelection: null,
      storageTool: null,
      dirty: false,
      savedContent: { scene, name },
      past: [],
      future: [],
      validationBaseline,
      surfaceValidationBaseline,
      customFurnitureBaseline,
      designZonesBaseline: saved.designZones,
      validation: validateEditorScene(room, scene, map, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline, {
        previousDesignZones: saved.designZones ?? [],
        modularContext: { catalog: modularCatalog, baseline: modularBaseline, visibleProductIds: modularVisibleProductIds },
      }),
      loadSeq: get().loadSeq + 1,
      lastSavedAt: Date.now(),
      lastChangeAt: null,
      draftOpeningId: null,
      replaceTarget: null,
      guestListReturn: null,
      addOnTopHostId: null,
      guestMarkId: null,
      catalogBranch: null,
      aiPhase: 'idle',
      aiPreview: null,
      aiPreviewValidation: null,
    });
  },
  addProducts: (products) =>
    set((s) => ({
      products: {
        ...s.products,
        ...Object.fromEntries(products.map((p) => [p.id, p])),
      },
    })),
  select: (id) => set({ ...selectionPatch({ item: id }), capturedNotice: null, placementNotice: null }),
  selectCaptured: (id) => {
    const { room, scene } = get();
    if (
      id &&
      (!room ||
        !scene ||
        !effectiveCapturedObjects(room, scene).some((o) => o.id === id && o.visible))
    )
      return;
    set({ ...selectionPatch({ captured: id }), capturedNotice: null });
  },
  hideCaptured: (id, hidden) => {
    if (!get().room?.capturedObjects.some((o) => o.id === id)) return;
    const before = get().scene;
    get().commit((scene) => withCapturedEdit(scene, id, { hidden: hidden || undefined }));
    if (get().scene !== before) {
      if (hidden)
        set((s) => ({
          // Only the hidden scan lets go of its selection; another selection stays.
          ...(s.selectedCapturedId === id ? selectionPatch(null) : {}),
          hoveredCapturedId: null,
          capturedNotice: 'hidden',
        }));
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
      set((s) => ({ placementNotice: null, surfacePick: null, ...sheetPatch(s, 'catalog', true), catalogBranch: null, catalogSession: s.catalogSession + 1, replaceTarget: { kind: 'captured', id }, guestListReturn: null, addOnTopHostId: null }));
  },
  replaceCaptured: (id, product, limit = null) => {
    const { room, scene } = get();
    if (!room || !scene || capturedReplaceRefusal({ room, scene }, id, product, limit) !== null)
      return null;
    const object = effectiveCapturedObjects(room, scene).find((o) => o.id === id)!;
    const anchor = effectiveAnchor(object);
    // The new item takes the anchor of the place where the scan stood (a product may default to another allowed anchor).
    const item = {
      id: newId(),
      ...buildPlacedItem(room, scene, { ...product, anchorType: anchor }, {
        ...object,
        rotationY: capturedYawToGlbFront(object.rotationY),
      }),
    };
    get().addProducts([product]);
    get().commit((current) =>
      withCapturedEdit({ ...current, items: [...current.items, item] }, id, {
        replacedByItemId: item.id,
      }),
    );
    set({ ...selectionPatch({ item: item.id }), capturedNotice: null, hoveredCapturedId: null });
    return item.id;
  },
  previewMatchPicks: (picks, options = {}) => {
    const { room, scene, readOnly } = get();
    if (readOnly || !room || !scene) return null;
    return matchPlanFor(get(), scene, picks, options);
  },
  applyMatchPicks: (picks, options = {}) => {
    const { room, scene, readOnly } = get();
    if (readOnly || !room || !scene) return null;
    let plan: MatchApplyPlan | null = null;
    get().commit((current) => {
      const base = options.removeItemIds?.length ? withoutItems(current, new Set(options.removeItemIds)) : current;
      plan = matchPlanFor(get(), base, picks, options);
      // A swap that could not place everything changes nothing (the old item stays); so does a pick list that placed nothing.
      if (plan.placed.length === 0 || (base !== current && plan.skipped.length > 0)) {
        plan = { ...plan, scene: current, placed: [] };
        return current;
      }
      return plan.scene;
    });
    return plan;
  },
  revertMatch: (context, only) => {
    const { room, scene, readOnly } = get();
    if (readOnly || !room || !scene) return null;
    let plan: MatchRevertPlan | null = null;
    get().commit((current) => {
      plan = planMatchRevert({ scene: current, proposal: context.proposal, decisions: context.decisions, remove: withoutItems }, only);
      return plan.scene;
    });
    return plan;
  },
  demoteMatchItems: (ids) => {
    const wanted = new Set(ids);
    get().commit((scene) => {
      if (!scene.items.some((i) => wanted.has(i.id) && i.origin === 'MATCH')) return scene;
      return { ...scene, items: scene.items.map((i) => (wanted.has(i.id) && i.origin === 'MATCH' ? { ...i, origin: 'MANUAL' as const } : i)) };
    });
    // Told, not silent: these items now count toward the plan like any other placement.
    set((s) => ({ placementNotice: s.scene?.items.some((i) => wanted.has(i.id) && i.origin === 'MANUAL') ? 'editor.match.demoted' : s.placementNotice, placementNoticeSeq: s.placementNoticeSeq + 1 }));
  },
  hideCapturedMany: (ids) => {
    const room = get().room;
    const known = ids.filter((id) => room?.capturedObjects.some((o) => o.id === id));
    if (known.length === 0) return;
    get().commit((scene) => known.reduce((next, id) => withCapturedEdit(next, id, { hidden: true }), scene));
    set((s) => ({ ...(s.selectedCapturedId && known.includes(s.selectedCapturedId) ? selectionPatch(null) : {}), hoveredCapturedId: null }));
  },
  openCatalogForCaptured: (id, branch) => {
    const { room, scene } = get();
    const object = room && scene && effectiveCapturedObjects(room, scene).find((o) => o.id === id && o.visible);
    if (object && capturedPermissions(object).replace)
      set((s) => ({ placementNotice: null, surfacePick: null, ...sheetPatch(s, 'catalog', true), catalogBranch: branch, catalogSession: s.catalogSession + 1, replaceTarget: { kind: 'captured', id }, guestListReturn: null, addOnTopHostId: null }));
  },
  setHoveredCaptured: (id) => set({ hoveredCapturedId: id }),
  setHoveredItem: (id) => set({ hoveredItemId: id }),
  setHoveredHandle: (handle) => set({ hoveredHandle: handle }),
  // S4: turning the camera drops the shell hover, and none is set again until it stops.
  setOrbiting: (orbiting) => set(orbiting ? { orbiting, hoveredShell: null } : { orbiting }),
  // FR-DSN-17: selection and scene untouched. Entering the plan starts at its default zoom.
  // S9: the shell selection belongs to the 3D views; the plan and the tour drop it (items stay selected).
  // S1-01: a view the user picks wins over a saved camera the rig has not flown to yet.
  setCameraMode: (mode) =>
    set(
      mode === 'FLOOR_PLAN'
        ? { cameraMode: mode, surfacePick: null, ...planZoomState(1), selectedShell: null, hoveredShell: null, cameraRestore: null, presenting: false }
        : { cameraMode: mode, surfacePick: null, cameraRestore: null },
    ),
  setElevationWall: (wall) => set({ elevationWall: wall }),
  // FR-DSN-17: entering / leaving the tour never touches the scene or the selection.
  enterWalkthrough: () =>
    set((s) =>
      s.cameraMode === 'WALKTHROUGH'
        ? s
        : {
            walkthroughReturn: s.cameraMode,
            cameraMode: 'WALKTHROUGH',
            presenting: false,
            surfacePick: null,
            selectedShell: null,
            hoveredShell: null,
          },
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
  openSheet: (requested, options) => {
    if (requested === 'ai' && !get().readOnly) useAiPanelStore.getState().show('proposal');
    set((s) => {
      // Task 66-A: closing a catalogue that was opened from the "Üzerindekiler" list (a finished replace or add, the X,
      // Escape) goes back to that list on the same host instead of to nothing.
      // (Not while an AI proposal is pending or under review: only the AI panel and the cost summary may open then.)
      const back = requested === null && s.sheet === 'catalog' && s.aiPhase === 'idle' ? guestListReturnOf(s) : null;
      const sheet: Sheet = back ? 'guests' : requested;
      // While a proposal is pending or under review only the AI panel and the cost summary may open.
      if (s.aiPhase !== 'idle' && requested !== null && requested !== 'ai' && requested !== 'cost') return s;
      // 61-G: opening the floor sheet selects the floor, as a canvas click on it would.
      const target = !s.readOnly && options?.target
        ? options.target
        : sheet === 'floor'
          ? sheetPickSelection(s, { kind: 'floor' })
          : null;
      const shell = target ?? s.selectedShell;
      return {
        placementNotice: null,
        // CV3-05a2 review m11: the Mutfak draft lives while its sheet is the open one (a walkthrough keeps it).
        ...(sheet !== 'kitchen' ? { storageDraft: null, storageSelection: null, storageTool: null, kitchenDraft: null, kitchenModule: null, kitchenPicker: null, kitchenModulePicker: false, kitchenModuleReplaceId: null, kitchenModuleTab: null, kitchenInsert: null } : {}),
        ...sheetPatch(s, s.readOnly && sheet !== 'cost' ? null : sheet, sheet === 'catalog'),
        ...(sheet !== null ? { surfacePick: null } : {}),
        catalogBranch: null,
        catalogSession: s.catalogSession + (sheet === 'catalog' ? 1 : 0),
        wallPick: false,
        hoveredWall: null,
        replaceTarget: null,
        guestListReturn: null,
        addOnTopHostId: null,
        ...(back ? selectionPatch({ item: back.hostId }) : {}),
        ...(sheet !== 'guests' ? { guestMarkId: null } : {}),
        ...(target ? selectionPatch({ shell: target }) : {}),
        ...(sheet !== 'openings' ? { activeOpeningId: null } : {}),
        ...(sheet !== 'structures' ? { activeStructureId: null } : {}),
        // B3: the wall sheet opens on the selected wall or structure, else on every wall.
        ...(sheet === 'wall' ? { wallTarget: 'all' as const } : {}),
        ...shellTargets(sheet, shell),
      };
    });
  },
  selectShell: (selection) =>
    set((s) => ({
      ...(selection ? selectionPatch({ shell: selection }) : { selectedShell: null }),
      ...(selection ? { capturedNotice: null, placementNotice: null } : {}),
      // B3: with the wall, openings or structures sheet open, the canvas pick also moves that sheet's target.
      ...(selection ? shellTargets(s.sheet, selection) : {}),
    })),
  setHoveredShell: (hoveredShell) =>
    set((s) => (sameShell(s.hoveredShell, hoveredShell) ? s : { hoveredShell })),
  requestRemoveOpening: (id) => set({ openingRemoveRequest: id, shellActionError: null }),
  finishRemoveOpening: (error = null) => set({ openingRemoveRequest: null, shellActionError: error }),
  askRemoveOpening: (id) =>
    set((s) =>
      s.openingRemoveRequest || s.draftOpeningId === id || !s.room ||
      ![...s.room.openings, ...(s.room.structureOpenings ?? [])].some((o) => o.id === id)
        ? s
        : { openingDeleteTarget: id },
    ),
  cancelRemoveOpening: () => set({ openingDeleteTarget: null }),
  confirmRemoveOpening: () => {
    const id = get().openingDeleteTarget;
    set({ openingDeleteTarget: null });
    if (id) get().requestRemoveOpening(id);
  },
  announceShell: (key, name) => set((s) => ({ shellNotice: { key, name, seq: (s.shellNotice?.seq ?? 0) + 1 } })),
  setSheetSnap: (sheetSnap) => set((s) => (s.sheetSnap === sheetSnap ? s : { sheetSnap })),
  collapseSheetAfterPick: (expected) => {
    if (!isWideViewport() && expected !== null && get().sheet === expected) set({ sheetSnap: 'small' });
  },
  openCatalog: (branch) => set((s) => ({ placementNotice: null, surfacePick: null, ...sheetPatch(s, 'catalog', true), catalogBranch: branch ?? null, catalogSession: s.catalogSession + 1, replaceTarget: null, guestListReturn: null, addOnTopHostId: null, wallPick: false, hoveredWall: null })),
  // B3: "Tüm duvarlar" lets go of a selected wall. 61-G (owner, reverses 58): a wall, Tavan or structure chip always
  // selects that element in 3D, like a canvas click (clearing an item selection). 60-F B1: the ceiling branch comes
  // before the numeric wall index.
  setWallTarget: (wallTarget) =>
    set((s) => {
      if (wallTarget === 'all') {
        const shell = s.selectedShell;
        const follows = shell?.kind === 'wall' || shell?.kind === 'structure' || shell?.kind === 'ceiling';
        return follows ? { wallTarget, selectedShell: null } : { wallTarget };
      }
      const structureId = structureTargetId(wallTarget);
      const selection = sheetPickSelection(
        s,
        wallTarget === 'ceiling'
          ? { kind: 'ceiling' }
          : structureId !== null
            ? { kind: 'structure', id: structureId }
            : { kind: 'wall', index: wallTarget as number },
      );
      return selection ? { wallTarget, ...selectionPatch({ shell: selection }) } : { wallTarget };
    }),
  startWallPick: (purpose = { kind: 'material' }) => set((s) => ({
    sheet: null,
    wallPick: true,
    placementNotice: null,
    surfacePick: null,
    wallPickPurpose: purpose,
    openingPickFailed: false,
    hoveredWall: null,
    hoveredItemId: null,
    hoveredHandle: null,
    hoveredShell: null,
    ...selectionPatch(null),
    cameraMode: s.cameraMode === 'FLOOR_PLAN' ? 'ORBIT' : s.cameraMode,
  })),
  cancelWallPick: () =>
    set((s) => ({
      placementNotice: null,
      ...sheetPatch(s, s.wallPickPurpose.kind === 'opening' ? 'openings' : 'wall'),
      wallPick: false,
      hoveredWall: null,
    })),
  finishStructurePick: (structureId, along) => {
    const { wallPickPurpose: purpose, room } = get();
    // 53-C: picking the wall to paint also takes a column or interior wall.
    if (purpose.kind === 'material') {
      set((s) => ({ placementNotice: null, ...sheetPatch(s, 'wall'), wallPick: false, hoveredWall: null, wallTarget: `structure:${structureId}` }));
      return;
    }
    // A column has no far side to open into: say so and stay in pick mode for another click.
    if (room?.structures?.find((s) => s.id === structureId)?.kind !== 'WALL') {
      set({ openingPickFailed: 'column' });
      return;
    }
    // P3-2g-i: a hanging wall takes no openings; say so and stay in pick mode, never a silent no-op.
    if (room?.structures?.find((s) => s.id === structureId)?.drop !== undefined) {
      set({ openingPickFailed: 'hanging' });
      return;
    }
    set({ wallPick: false, hoveredWall: null });
    const id = get().addStructureOpeningDraft(structureId, purpose.type, along);
    set((s) => ({ ...sheetPatch(s, 'openings'), openingPickFailed: id === null ? 'noRoom' : false }));
  },
  finishWallPick: (index, along) => {
    const purpose = get().wallPickPurpose;
    if (purpose.kind === 'material') {
      // 60-F review: like the wall chips, a picked wall moves a wall/ceiling/structure shell selection along.
      set((s) => {
        const shell = s.selectedShell?.kind;
        const follows = shell === 'wall' || shell === 'structure' || shell === 'ceiling';
        return {
          placementNotice: null,
          ...sheetPatch(s, 'wall'),
          wallPick: false,
          hoveredWall: null,
          wallTarget: index,
          ...(follows ? { selectedShell: { kind: 'wall' as const, index } } : {}),
        };
      });
      return;
    }
    set({ wallPick: false, hoveredWall: null });
    const id = get().addOpeningDraft(index, purpose.type, along);
    set((s) => ({ ...sheetPatch(s, 'openings'), openingPickFailed: id === null ? 'noRoom' : false }));
  },
  setHoveredWall: (hoveredWall) => set({ hoveredWall }),
  startReplace: (itemId) => {
    // MOD-3 §3.2: a module is never replaced one by one; its finish is picked, or the group is reconfigured.
    if (groupOfItem(itemId)) {
      notifyGroup(CONFIGURE_GROUP);
      return;
    }
    set((s) => ({ placementNotice: null, surfacePick: null, ...sheetPatch(s, 'catalog', true), catalogBranch: null, catalogSession: s.catalogSession + 1, replaceTarget: { kind: 'item', id: itemId }, guestListReturn: null, addOnTopHostId: null }));
  },
  openGuestList: (hostId) =>
    set((s) =>
      s.scene?.items.some((i) => i.id === hostId)
        ? {
            placementNotice: null,
            surfacePick: null,
            ...sheetPatch(s, 'guests'),
            replaceTarget: null,
            catalogBranch: null,
            wallPick: false,
            hoveredWall: null,
            hoveredItemId: null,
            guestListReturn: null,
            addOnTopHostId: null,
            guestMarkId: null,
            ...selectionPatch({ item: hostId }),
          }
        : s,
    ),
  startGuestReplace: (guestId) => {
    const hostId = get().scene?.items.find((i) => i.id === guestId)?.parentItemId;
    if (!hostId) return;
    get().startReplace(guestId);
    if (get().sheet === 'catalog' && get().replaceTarget?.id === guestId) set({ guestListReturn: { hostId } });
  },
  startAddOnTop: (hostId) => {
    if (!get().scene?.items.some((i) => i.id === hostId)) return;
    set((s) => ({
      placementNotice: null,
      surfacePick: null,
      ...sheetPatch(s, 'catalog', true),
      catalogBranch: null,
      catalogSession: s.catalogSession + 1,
      replaceTarget: null,
      wallPick: false,
      hoveredWall: null,
      hoveredItemId: null,
      addOnTopHostId: hostId,
      guestListReturn: { hostId },
      ...selectionPatch({ item: hostId }),
    }));
  },
  addOnTop: (hostId, product) => {
    const { room, scene, products, placementLimit: limit } = get();
    const host = scene?.items.find((i) => i.id === hostId);
    if (!room || !scene || !host) return { ok: false, reason: 'editor.guests.notFound' };
    if (!isHostItem(host) || isRunLocked(scene, hostId)) return { ok: false, reason: 'editor.surface.noHost' };
    // The plan has not loaded yet: refuse quietly rather than guess (as a duplicate does).
    if (limit === undefined) return { ok: false, reason: 'editor.guests.limitUnknown' };
    const decision = placeDecision(product, countedPlacements(scene, room), limit);
    if (decision === 'no3d') return { ok: false, reason: 'editor.no3dModel' };
    if (decision === 'quota') return { ok: false, reason: 'editor.placementLimit' };
    if (product.isBundle) return { ok: false, reason: 'editor.surface.bundleRefused' };
    if (!allowedAnchorsOf(product).includes('SURFACE')) return { ok: false, reason: 'editor.guests.notAccepted' };
    const flagOff = ceilingRecessProductRefusal(product);
    if (flagOff) return { ok: false, reason: flagOff };
    if (product.recessPlacementReason)
      return { ok: false, reason: recessNoticeKey(product.recessPlacementReason) ?? 'editor.recess.reasons.depth' };
    // The cache changes only once the add is accepted; every check below reads this local map (authoritative after hydration).
    const updatedProducts = { ...products, [product.id]: product };
    const dims = dimsOf(updatedProducts);
    const chosen: PlacedItem = {
      id: newId(),
      productId: product.id,
      variantId: null,
      assetVersion: product.asset?.version ?? 1,
      anchor: 'SURFACE',
      parentItemId: hostId,
      rotationY: 0,
      position: { x: 0, y: 0, z: 0 },
      origin: 'MANUAL',
    };
    const hostDims = itemDims(host, dims);
    const chosenDims = itemDims(chosen, dims);
    if (!hostDims || !chosenDims || !hostAcceptsGuest(hostDims, host.anchor, chosenDims)) {
      return {
        ok: false,
        reason: (isRecessGuest(chosenDims) ? recessNoticeKey('recess-host-disabled') : null) ?? 'editor.guests.notAccepted',
      };
    }
    // 66-D: a bedding product goes on as the member of its size family that fits this host (uncached family: the chosen one).
    const picked = pickBeddingMember(hostDims, product, updatedProducts);
    if (!picked.ok) return { ok: false, reason: picked.reason };
    const placedProduct = picked.product;
    const guest = asPicked(chosen, picked);
    const guestDims = guest === chosen ? chosenDims : itemDims(guest, dims);
    if (!guestDims) return { ok: false, reason: 'editor.guests.notAccepted' };
    const recessed = isRecessGuest(guestDims);
    // A sibling whose product is not in the cache has unknown dims: refuse rather than place over it.
    const siblings = recessed ? [] : siblingDims(scene, hostId, guest.id, dims);
    const spot = recessed
      ? recessSpot(scene, updatedProducts, host, guest, room.floorPolygon)
      : siblings
        ? beddingOnTopSpot(host, hostDims, guest, guestDims, siblings, room.floorPolygon)
        : null;
    if (!spot) return { ok: false, reason: recessed ? 'editor.recess.noSpot' : 'editor.guests.noSpot' };
    const supported = supportGuestDetailed(room, scene.items, updatedProducts, {
      ...guest,
      position: spot.position,
      rotationY: spot.rotationY,
    });
    if (!supported.ok) return { ok: false, reason: supported.reason ?? (recessed ? 'editor.recess.noSpot' : 'editor.guests.noSpot') };
    if (!products[placedProduct.id] || (placedProduct.resolvedRecessDepth ?? 0) > 0 || placedProduct.recessPlacementReason) get().addProducts([placedProduct]);
    const before = get().scene;
    get().commit((s) => ({ ...s, items: reseatGuestHosts([...s.items, supported.item], new Set([hostId])) }));
    // A refused commit (a run lock) adds nothing.
    if (get().scene === before) return { ok: false, reason: get().placementNotice ?? 'editor.guests.noSpot' };
    set({ guestMarkId: guest.id, hoveredItemId: null });
    return { ok: true, value: guest.id };
  },
  setBeddingFold: (guestId, folded) => {
    const { room, scene, products } = get();
    if (!room || !scene) return { ok: false, reason: 'editor.surface.replaceRefused' };
    const result = computeBeddingFold(room, scene, products, guestId, folded);
    if (!result.ok) {
      set({ placementNotice: result.reason, placementNoticeSeq: get().placementNoticeSeq + 1 });
      return result;
    }
    if (result.value === scene) return { ok: true, value: undefined };
    explicitFold = true;
    try {
      get().commit(() => result.value);
    } finally {
      explicitFold = false;
    }
    // A refused commit (a run lock) changes nothing.
    return get().scene === scene ? { ok: false, reason: get().placementNotice ?? 'editor.surface.replaceRefused' } : { ok: true, value: undefined };
  },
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
  enterPresentation: () => {
    const s = get();
    if (s.presenting) return true;
    if (presentationBlockReason(s, useRenderUi.getState().open) !== null) return false;
    // P3: every sheet, panel, picker and pending pick closes (the close patch of `openSheet(null)`, without its return to the
    // guest list); the selection stays. Nothing here touches the scene, `dirty` or the undo history.
    set((state) => ({
      presenting: true,
      ...presentationClosePatch(state),
    }));
    return true;
  },
  exitPresentation: () =>
    // A notice raised meanwhile never ran its timer (its component is not mounted): it does not come back on exit.
    set((s) => (s.presenting ? { presenting: false, placementNotice: null, placementNoticeParams: null } : s)),
  setPresentationOption: (key, value) =>
    set((s) => (s.presentationOptions[key] === value ? s : { presentationOptions: { ...s.presentationOptions, [key]: value } })),
  setZoomAtLimit: (limit) =>
    set((s) =>
      s.zoomAtLimit.in === limit.in && s.zoomAtLimit.out === limit.out ? s : { zoomAtLimit: limit },
    ),
  setDragging: (dragging, pointerId) => {
    // CV3-05a §5.3: a run member's drop is `endRunDrag` (checked, last valid position), never this unchecked one.
    if (!dragging && get().runDrag) {
      get().endRunDrag(pointerId);
      return;
    }
    // 05a1b review mn4: a pending stepper chain is committed before any drag starts.
    if (dragging && !get().dragging && get().runSteps) get().flushRunSteps();
    const { scene: current, dragStartScene, past, room, products } = get();
    let scene = current;
    if (dragging) {
      if (!get().dragging) {
        refusedDragNotice = null;
        refusedDragParams = null;
        const guest = scene?.items.find((i) => i.id === get().selectedId);
        set({
          dragging: true,
          placementHint: null,
          hoveredShell: null,
          dragStartScene: scene,
          dragPointerId: pointerId ?? null,
          surfaceDragSpots:
            room && scene && guest?.anchor === 'SURFACE'
              ? candidates(room, scene, products, guest, true)
              : [],
        });
      }
      return;
    }
    if (pointerId !== undefined && get().dragPointerId !== null && pointerId !== get().dragPointerId)
      return;
    // A curtain dropped on a low wall rail raises it in the drag's own undo step.
    if (room && scene && dragStartScene) scene = raiseRailsForMovedCurtains(dragStartScene, scene, room, products);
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
    const notice = refusedDragNotice;
    const noticeParams = refusedDragParams;
    refusedDragNotice = null;
    refusedDragParams = null;
    set({
      ...(scene !== current ? { scene, dirty: true, lastChangeAt: Date.now() } : {}),
      ...(notice
        ? { placementNotice: notice, placementNoticeParams: noticeParams ? { key: notice, values: noticeParams } : null }
        : {}),
      dragging: false,
      ceilingDragProbe: null,
      dragPointerId: null,
      dragStartScene: null,
      surfaceDragSpots: [],
      placementHint: null,
      ...(changed ? { past: [...past.slice(-(UNDO_DEPTH - 1)), dragStartScene!], future: [] } : {}),
      // GENEL-15: a drag that ends where it began changed nothing.
      ...(!changed && dragStartScene && scene !== dragStartScene ? { dirty: differsFromSaved(get().savedContent, scene, get().name) } : {}),
      // Full validation (including walkway) runs on the settled scene.
      validation:
        room && scene
          ? validateEditorScene(room, scene, products, get().validationBaseline, get().surfaceValidationBaseline, get().customFurnitureBaseline)
          : get().validation,
    });
  },

  cancelDrag: () => {
    if (get().runDrag) {
      get().cancelRunDrag();
      return;
    }
    const { dragging, dragPointerId, dragStartScene, scene, room, products } = get();
    if (!dragging || dragPointerId === null || !dragStartScene) return;
    const changed = scene !== dragStartScene;
    // S1-01 D2: a camera saved while the drag ran stays.
    const restored = withCurrentCameras(dragStartScene, scene);
    set({
      scene: restored,
      dragging: false,
      ceilingDragProbe: null,
      placementHint: null,
      dragPointerId: null,
      dragStartScene: null,
      ...(changed ? { dirty: differsFromSaved(get().savedContent, restored, get().name), lastChangeAt: Date.now() } : {}),
      validation: room
        ? validateEditorScene(room, restored, products, get().validationBaseline, get().surfaceValidationBaseline, get().customFurnitureBaseline)
        : get().validation,
    });
  },

  commit: (mutate, options) => {
    // m6: a pending chain of run stepper presses is its own undo step, committed before any other edit.
    if (!options?.transient && get().runSteps) get().flushRunSteps();
    const { scene, room, products, past, dragging, templates } = get();
    if (!scene || !room) return;
    const mutatedRaw = mutate(scene);
    if (mutatedRaw === scene) return;
    // 66-E E6b: a new or swapped duvet, bedspread or sheet replaces the one in its slot in this same commit (one undo entry).
    // Flag off: nothing is built or evaluated (the gate is checked before the arguments exist).
    const slotReplacement: SlotReplacement | null =
      options?.transient || options?.noSlotReplace || !beddingDrapeDeclared()
        ? null
        : replaceExclusiveSlots(scene.items, mutatedRaw.items, dimsOf(products), products, effectiveRoom(room, mutatedRaw).floorPolygon);
    // The replaced guests leave like a delete: lighting entries and fixture link go with them (selection and hover are cleared below).
    const mutated = slotReplacement ? { ...withoutItems(mutatedRaw, slotReplacement.removedIds), items: slotReplacement.items } : mutatedRaw;
    // CV3-03 §8.5 (m9): until 05a run content changes only by deletion; any other mutation of it is refused.
    if (changesRunContent(scene, mutated)) {
      set({ placementNotice: runContentNotice(scene, mutated, get().runEditingEnabled()), placementNoticeSeq: get().placementNoticeSeq + 1 });
      return;
    }
    // …and the last step re-derives run poses, so a missed lock cannot desync the editor from the server (§7).
    // 03d review m1/m4: the saved members are the memory (face-swap vote, detached poses), as on the server.
    const derived = deriveRunPoses(room, mutated, dimsOf(products), templates, mutated, get().customFurnitureBaseline.runPoses);
    // CV2-21 O1: slots naming a missing or non-curtain item are cleared in the same step (removal-only, never flag gated), so a delete
    // clears its slot and `CURTAIN_LAYER_STALE` only shows on content the editor has not touched.
    const next = pruneCurtainLayers(derived, dimsOf(products), (item, categorySlug) => isCurtain({ anchor: item.anchor, categorySlug }));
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
        : validateEditorScene(room, next, products, get().validationBaseline, get().surfaceValidationBaseline, get().customFurnitureBaseline, {
            skipWalkway: dragging || transient,
          }),
    });
    if (slotReplacement) {
      // Like removeItem: neither the selection nor the hover nor the guest mark may point at a replaced (deleted) guest.
      const { selectedId, hoveredItemId, guestMarkId } = get();
      if (selectedId && slotReplacement.removedIds.has(selectedId)) set(selectionPatch(null, next));
      if (hoveredItemId && slotReplacement.removedIds.has(hoveredItemId)) set({ hoveredItemId: null });
      if (guestMarkId && slotReplacement.removedIds.has(guestMarkId)) set({ guestMarkId: null });
    }
    if (slotReplacement?.notice)
      set({
        placementNotice: slotReplacement.notice.key,
        placementNoticeParams: { key: slotReplacement.notice.key, values: { name: slotReplacement.notice.names.join(', ') } },
        placementNoticeSeq: get().placementNoticeSeq + 1,
      });
    // 66-E E6a: a draped-bedding guest that came out folded without the user asking (add on top, drop, replace, bed replace) is announced.
    // A replacement notice is not overwritten by "folded".
    if (!transient && !explicitFold && !slotReplacement?.notice && newlyFolded(scene, next)) set({ placementNotice: 'editor.bedding.folded', placementNoticeSeq: get().placementNoticeSeq + 1 });
  },

  addItem: (product, position, options) => {
    const { room: roomFacts, scene, products } = get();
    const id = newId();
    if (!roomFacts || !scene) return { ok: false, reason: 'editor.surface.noHost' };
    // LV-8 ADR-1 §3.4: placement reads the room as designed (designed rises are levels; the same object when the scene has no layer).
    const room = effectiveRoom(roomFacts, scene);
    // Only products with a 3D model may be placed; the catalog panel already filters, this is the backstop.
    if (!product.asset?.glbUrl) return { ok: false, reason: 'editor.no3dModel' };
    // A recess request is placed from the authoritative batch geometry just hydrated, never from an older entry.
    if (!products[product.id] || (product.resolvedRecessDepth ?? 0) > 0 || product.recessPlacementReason)
      get().addProducts([product]);
    // CV2-04g §9.1: a recessed ceiling spot with no resolved depth (the flag is off) is never placed as an ordinary spot.
    const flagOff = ceilingRecessProductRefusal(product);
    if (flagOff) {
      set({ placementNotice: flagOff, placementNoticeSeq: get().placementNoticeSeq + 1 });
      return { ok: false, reason: flagOff };
    }
    if ((options?.anchor ?? product.anchorType) === 'SURFACE') {
      const picked = pickSurface(newSurfaceGuest(id, product));
      if (picked.ok) return { ok: true, value: id };
      if (picked.notice) set({ placementNotice: picked.notice });
      return { ok: false, reason: picked.notice ?? 'editor.surface.noHost' };
    }
    const size = geometricSize(product);
    const anchor = options?.anchor ?? product.anchorType;
    // Task 61 (S4): a product taller than the room fits nowhere in it; refused like any new BLOCK used to be.
    if (tallerThanRoom(room, size.height)) {
      set({ placementNotice: 'editor.tooTallForRoom', placementNoticeSeq: get().placementNoticeSeq + 1 });
      return { ok: false, reason: 'editor.tooTallForRoom' };
    }
    // 57-D: a curtain goes on a korniş or a rail and nowhere else.
    if (isCurtainProduct(product)) {
      const hung = anchor === 'WALL' ? curtainPlacement(room, scene, get().products, product, position, undefined, { layersEnabled: get().curtainLayersEnabled, itemId: id }) : null;
      if (!hung || 'refused' in hung) {
        const reason = hung ? CURTAIN_LAYERS_FULL : anchor === 'WALL' ? 'editor.curtainRail.needRail' : 'editor.curtainRail.only';
        set({ placementNotice: reason, placementNoticeSeq: get().placementNoticeSeq + 1 });
        return { ok: false, reason };
      }
      const curtain: PlacedItem = {
        id,
        productId: product.id,
        variantId: null,
        assetVersion: product.asset?.version ?? 1,
        position: { x: hung.x, y: hung.y, z: hung.z },
        rotationY: hung.rotationY,
        anchor: 'WALL',
        origin: 'MANUAL',
        wallIndex: hung.wallIndex,
      };
      get().commit((s) =>
        raiseRailForCurtain(slotCurtain({ ...s, items: [...s.items, curtain] }, id, hung.railId, hung.layer), room, get().products, id),
      );
      set({ selectedId: id, selectedCapturedId: null, selectedCompositionId: null, capturedNotice: null });
      return { ok: true, value: id };
    }
    let cx: number;
    let cz: number;
    let wallIndex: number | undefined;
    if (anchor === 'WALL') {
      // A wall item can only ever go on a wall — never floating mid-room like a floor item, and never on a
      // wall too short for it (CV2-12a). Without a drop point: the first wall long enough, at its centre, nudged
      // along the wall so repeated adds do not stack exactly. With one: the nearest wall long enough.
      const refusal = wallMountRefusal(product, product.categorySlug, size, room.ceilingHeight, {
        walls: wallsOf(room.floorPolygon),
      });
      const chosen = options?.wallIndex;
      const wall = !refusal.ok
        ? null
        : chosen === undefined
          ? wallForNewItem(room, size, position)
          : eligibleMountWalls(room, size).includes(chosen)
            ? wallsOf(room.floorPolygon)[chosen]!
            : null;
      if (!wall) {
        const reason = !refusal.ok ? `editor.mount.${refusal.reason}` : 'editor.mount.noWall';
        set({ placementNotice: reason });
        return { ok: false, reason };
      }
      wallIndex = wall.index;
      const along = position
        ? alongWall(wall, position.x, position.z)
        : wall.length / 2 + (scene.items.length % 3) * 0.3;
      // Task 64: moved out of the stretches a column or interior wall blocks (no `from`: nearest allowed), with or without a drop point.
      ({ x: cx, z: cz } = wallMountPoint(wall, clearAlong(wall, room.structures, size, along), size));
    } else {
      // Default drop point for floor/ceiling items (or an explicit position): room centre, nudged
      // so repeated adds do not stack exactly.
      const xs = room.floorPolygon.map((p) => p[0]);
      const zs = room.floorPolygon.map((p) => p[1]);
      cx = position?.x ?? (Math.min(...xs) + Math.max(...xs)) / 2 + (scene.items.length % 3) * 0.3;
      cz = position?.z ?? (Math.min(...zs) + Math.max(...zs)) / 2 + (scene.items.length % 2) * 0.3;
      // Task 64 (B4): a new item dropped on a column or interior wall lands beside it (no `from`: the nearest free position).
      // Only a drop that overlaps one is moved, so a drop elsewhere keeps exactly the position it always had.
      const dropped = { cx, cz, width: size.width, depth: size.depth, rotationY: 0 };
      const obstacles = structureObstacles(room, anchor, product);
      if (overlapsObstacles(obstacles, dropped)) {
        const beside = clampClearOfStructures(room, obstacles, dropped);
        cx = beside.cx;
        cz = beside.cz;
      }
    }
    // The local ceiling (task 15's dropped-ceiling areas/whole-room frame, "asma tavan") is read at
    // the item's real position — right on its wall for a WALL item, now that cx/cz sit there instead
    // of the room's centre — so a curtain or sconce under a lowered border hangs from that lower
    // ceiling by default instead of assuming the room's full height.
    const ceiling = lowestCeilingOverItem(room, { anchor, rotationY: 0, wallIndex, position: { x: cx, z: cz } }, size);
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
          : anchor === 'FLOOR' && (room.raisedAreas?.length || designOf(room).obstacles.length > 0)
            ? // LV-8h step 3 (row 6): a new FLOOR item stands on the level it fits and may slide the small automatic distance
              // to do so (attracted to a riser within the magnet range). A flat room: `floorElevationAt` as before.
              (() => {
                const placed = resolveFloorPlacement({
                  room,
                  footprint: { cx, cz, width: size.width, depth: size.depth, rotationY: 0 },
                  attract: true,
                  slideBudget: FLOOR_PLACEMENT.MAGNET_RANGE,
                  ...(productKind(productDimsOf(product), anchor) === 'rug' ? { ignoreStructures: true } : {}),
                  ...joineryPlacementInput(room, size.height),
                });
                [cx, cz] = placed.position;
                return placed.y;
              })()
            : floorElevationAt(room, cx, cz);
    let item: PlacedItem = {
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
    // CV2-04g §4: a recessed ceiling guest is pinned at its product depth and runs the ceiling rules on the candidate before commit.
    let fallbackNotice: { notice: string; params: NoticeParams } | null = null;
    if (anchor === 'CEILING' && isCeilingRecessGuest(itemDims(item, dimsOf(get().products)))) {
      const pinned = pinnedY(room, scene, item, get().products, product);
      if (pinned !== null) item = { ...item, position: { ...item.position, y: pinned } };
      const refusal = ceilingRecessRefusal(room, { ...scene, items: [...scene.items, item] }, get().products, id, get());
      if (refusal) {
        // S2b: a member that does not fit at this point falls back to the largest SMALLER member of its family that does
        // (announced with `fallbackSize`); with none, the dedicated drop-only copy when even the smallest needs a drop.
        const members = options?.fallbackMembers ?? [];
        const fitted = refusal.reason === 'recess-clearance' ? ceilingFallbackItem(room, scene, get(), item, product, members) : null;
        if (fitted) {
          item = fitted.item;
          fallbackNotice = {
            notice: 'editor.recess.fallbackSize',
            params: { size: fitted.sizeMm },
          };
          get().addProducts([fitted.product]);
        } else {
          const final: CeilingRefusal =
            refusal.reason === 'recess-clearance' && members.length > 0 && everyMemberNeedsDrop([product, ...members])
              ? { notice: 'editor.recess.ceiling.dropOnly', reason: refusal.reason }
              : refusal;
          set(refusalNotice(final, get().placementNoticeSeq));
          return { ok: false, reason: final.notice, ...(final.params ? { params: final.params } : {}) };
        }
      }
    }
    // CV2-20 (14.7): the placement snapshot (a beam only, and only when the product's own beam is not the legacy look).
    const placedProduct = get().products[item.productId] ?? product;
    get().commit((s) => withSpotStamp({ ...s, items: [...s.items, item] }, id, placedProduct).scene);
    set({
      ...selectionPatch({ item: id }),
      capturedNotice: null,
      ...(fallbackNotice ? refusalNotice(fallbackNotice, get().placementNoticeSeq) : {}),
    });
    return { ok: true, value: id };
  },

  addExternalItem: (product) => {
    const { room: roomFacts, scene, placementLimit: limit } = get();
    const row = product.external?.row;
    if (!roomFacts || !scene || !row) return { ok: false, reason: 'common.error' };
    const refuse = (reason: string): PlacementResult<string> => {
      set({ placementNotice: reason, placementNoticeSeq: get().placementNoticeSeq + 1 });
      return { ok: false, reason };
    };
    const room = effectiveRoom(roomFacts, scene);
    const size = geometricSize(product);
    if (limit != null && countedPlacements(scene, roomFacts) >= limit) return refuse('editor.placementLimit');
    if (tallerThanRoom(room, size.height)) return refuse('editor.tooTallForRoom');
    // A wall product goes on a wall it fits, in the middle and nudged along like `addItem`; `buildPlacedItem` alone takes the first wall.
    const wall = product.anchorType === 'WALL' ? wallForNewItem(room, size) : null;
    if (product.anchorType === 'WALL' && !wall) return refuse('editor.mount.noWall');
    let pose: PlacementPose | undefined;
    if (wall) {
      const along = Math.min(wall.length - size.width / 2, wall.length / 2 + (scene.items.length % 3) * 0.3);
      pose = {
        position: { x: wall.start[0] + wall.dir[0] * along, z: wall.start[1] + wall.dir[1] * along },
        rotationY: Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]),
      };
    }
    get().addProducts([product]);
    const id = newId();
    const item: PlacedItem = {
      ...buildPlacedItem(roomFacts, scene, product, pose),
      id,
      external: { kind: row.kind, width: row.width, depth: row.depth, height: row.height },
    };
    get().commit((s) => ({ ...s, items: [...s.items, item] }));
    set({ ...selectionPatch({ item: id }), capturedNotice: null });
    return { ok: true, value: id };
  },
  dropRefusedExternal: (ids) => {
    const gone = new Set(get().scene?.items.filter((i) => ids.includes(i.id) && isExternalItem(i)).map((i) => i.id));
    if (gone.size === 0) return false;
    get().removeItems([...gone]);
    set((s) => ({ placementNotice: 'editor.external.removed', placementNoticeSeq: s.placementNoticeSeq + 1 }));
    return true;
  },

  placementChoice: null,
  placementPick: null,
  requestPlacement: (product, options) => {
    const { room, scene, products } = get();
    const place = (anchor?: AnchorType) => {
      const extra = anchor && anchor !== product.anchorType ? { ...options, anchor } : options;
      return extra ? get().addItem(product, undefined, extra) : get().addItem(product);
    };
    // Everything `addItem` refuses or places its own way (no model, curtain, recess) is never asked about.
    if (
      !room || !scene || !product.asset?.glbUrl || product.isBundle || isCurtainProduct(product) ||
      product.recessPlacementReason || (product.resolvedRecessDepth ?? 0) > 0 || ceilingRecessProductRefusal(product)
    )
      return place();
    const size = geometricSize(product);
    // CV2-12a: a wall the guard refuses for the item's size or stand is never offered.
    const refusal = wallMountRefusal(product, product.categorySlug, size, effectiveRoom(room, scene).ceilingHeight);
    const modes = mountModes(product, product.categorySlug).filter((mode) => mode !== 'WALL' || refusal.ok);
    // A product that can only go on top asks nothing, unless nothing can hold it: the chooser then says so (and offers to add a host).
    if (modes.length < 2 && modes[0] !== 'SURFACE') return place(modes[0]);
    if (!products[product.id]) get().addProducts([product]);
    let noHost = false;
    const optionsOf = modes.map((mode): PlacementOption => {
      if (mode === 'WALL')
        return { mode, reason: eligibleMountWalls(effectiveRoom(room, scene), size).length ? null : 'editor.mount.noWall' };
      if (mode !== 'SURFACE') return { mode, reason: null };
      const found = surfaceTargets(newSurfaceGuest(newId(), product), { ...get().products, [product.id]: product });
      noHost = !found.ok && found.notice !== null;
      return { mode, reason: found.ok ? null : (found.notice ?? 'editor.surface.noHost') };
    });
    if (modes.length < 2 && !noHost) return place(modes[0]);
    set((s) => ({
      ...sheetPatch(s, null),
      ...selectionPatch(null),
      surfacePick: null,
      wallPick: false,
      hoveredWall: null,
      hoveredItemId: null,
      placementNotice: null,
      placementPick: null,
      placementChoice: { product, fallbackMembers: options?.fallbackMembers, options: optionsOf },
    }));
    return { ok: true, pending: true };
  },
  choosePlacementMode: (mode) => {
    const { placementChoice: choice, room, scene, placementLimit, cameraMode } = get();
    const option = choice?.options.find((o) => o.mode === mode);
    if (!choice || !option || option.reason || !room || !scene) return;
    // The plan limit is spent here, when the item is committed: judged again for the scene as it is now. Not loaded yet:
    // refused quietly rather than guessed, as a duplicate is.
    if (placementLimit === undefined) return;
    if (placeDecision(choice.product, countedPlacements(scene, room), placementLimit) === 'quota') {
      set({ placementChoice: null, placementNotice: 'editor.placementLimit', placementNoticeSeq: get().placementNoticeSeq + 1 });
      return;
    }
    if (mode === 'WALL') {
      // The walls are picked in 3D.
      if (cameraMode === 'FLOOR_PLAN' || cameraMode === 'TOP_DOWN') get().setCameraMode('ORBIT');
      const walls = eligibleMountWalls(effectiveRoom(room, scene), geometricSize(choice.product));
      set({
        placementChoice: null,
        placementPick: { product: choice.product, fallbackMembers: choice.fallbackMembers, active: walls[0] ?? 0, reason: null, locked: false },
      });
      return;
    }
    set({ placementChoice: null });
    get().addItem(choice.product, undefined, { fallbackMembers: choice.fallbackMembers, anchor: mode });
  },
  cyclePlacementWall: (delta) => {
    const { placementPick: pick, room, scene } = get();
    if (!pick || !room || !scene) return;
    const walls = eligibleMountWalls(effectiveRoom(room, scene), geometricSize(pick.product));
    if (!walls.length) return;
    const at = walls.indexOf(pick.active);
    const next = at < 0 ? 0 : (at + delta + walls.length) % walls.length;
    set({ placementPick: { ...pick, active: walls[next]!, reason: null, locked: true } });
  },
  hoverPlacementWall: (wallIndex) => {
    const { placementPick: pick, room, scene } = get();
    if (!pick || !room || !scene) return;
    const eligible = eligibleMountWalls(effectiveRoom(room, scene), geometricSize(pick.product)).includes(wallIndex);
    const active = eligible && !pick.locked ? wallIndex : pick.active;
    const reason = eligible ? null : 'editor.place.wallIneligible';
    if (active !== pick.active || reason !== pick.reason) set({ placementPick: { ...pick, active, reason } });
  },
  leavePlacementWall: () => {
    const { placementPick: pick } = get();
    if (pick?.reason) set({ placementPick: { ...pick, reason: null } });
  },
  placeOnPickedWall: (wallIndex, point) => {
    const { placementPick: pick, room, scene, placementLimit } = get();
    if (!pick || !room || !scene) return;
    const index = wallIndex ?? pick.active;
    if (!eligibleMountWalls(effectiveRoom(room, scene), geometricSize(pick.product)).includes(index)) {
      get().hoverPlacementWall(index);
      return;
    }
    // Judged again at the commit (see `choosePlacementMode`).
    if (placementLimit === undefined) return;
    if (placeDecision(pick.product, countedPlacements(scene, room), placementLimit) === 'quota') {
      set({ placementPick: null, placementNotice: 'editor.placementLimit', placementNoticeSeq: get().placementNoticeSeq + 1 });
      return;
    }
    set({ placementPick: null });
    get().addItem(pick.product, point, { fallbackMembers: pick.fallbackMembers, anchor: 'WALL', wallIndex: index });
  },
  cancelPlacement: () => set({ placementChoice: null, placementPick: null }),

  addBundle: (bundleProduct, position) => {
    const { room: roomFacts, scene, products } = get();
    if (!roomFacts || !scene || !bundleProduct.bundleMembers?.length)
      return { ok: false, reason: 'editor.surface.bundleRefused' };
    // LV-8 ADR-1 §3.4: placement reads the room as designed (designed rises are levels; the same object when the scene has no layer).
    const room = effectiveRoom(roomFacts, scene);
    // All-or-nothing, the same backstop `addItem` applies to a lone product: the catalog panel
    // already filters this, but a bundle can't be placed with one of its pieces missing a model.
    if (bundleProduct.bundleMembers.some((m) => !m.product.asset?.glbUrl))
      return { ok: false, reason: 'editor.surface.bundleRefused' };
    // OC-42: every piece counts, by the rule a save counts them; all of them must fit the plan before any is placed.
    const limit = get().placementLimit;
    if (limit != null && countedPlacements(scene, roomFacts) + placedPieces(bundleProduct) > limit)
      return { ok: false, reason: 'editor.placementLimit' };
    // CV2-04g §9.1: a recessed ceiling spot that resolves no depth is never placed as an ordinary one, in a bundle either.
    const bundleFlagOff = bundleProduct.bundleMembers.map((m) => ceilingRecessProductRefusal(m.product)).find((r) => r);
    if (bundleFlagOff) {
      set({ placementNotice: bundleFlagOff, placementNoticeSeq: get().placementNoticeSeq + 1 });
      return { ok: false, reason: bundleFlagOff };
    }
    // Task 61 (S4): all or nothing, a member taller than the room refuses the whole bundle.
    if (
      bundleProduct.bundleMembers.some(
        (m) => m.product.anchorType !== 'SURFACE' && tallerThanRoom(room, geometricSize(m.product).height),
      )
    ) {
      set({ placementNotice: 'editor.tooTallForRoom', placementNoticeSeq: get().placementNoticeSeq + 1 });
      return { ok: false, reason: 'editor.tooTallForRoom' };
    }
    // Members missing from the cache, and recess members re-hydrated from this authoritative batch (like `addItem`).
    // The queries below use a local map; the product cache changes only once the whole bundle is accepted.
    const newProducts = bundleProduct.bundleMembers
      .map((m) => m.product)
      .filter((p) => !products[p.id] || (p.resolvedRecessDepth ?? 0) > 0 || p.recessPlacementReason);
    const bundleProducts = newProducts.length
      ? { ...products, ...Object.fromEntries(newProducts.map((p) => [p.id, p])) }
      : products;
    // One base drop point for the whole group (room centre, nudged so repeated adds do not stack
    // exactly) — every member's fixed vendor-defined offset is added to it, same convention as a
    // lone addItem's floor/ceiling default.
    const xs = room.floorPolygon.map((p) => p[0]);
    const zs = room.floorPolygon.map((p) => p[1]);
    const baseX =
      position?.x ?? (Math.min(...xs) + Math.max(...xs)) / 2 + (scene.items.length % 3) * 0.3;
    const baseZ =
      position?.z ?? (Math.min(...zs) + Math.max(...zs)) / 2 + (scene.items.length % 2) * 0.3;
    let noWall = false;
    let noRail = false;
    // CV2-21 (N4): a bundle's curtains never go onto a layered rail until 21c lays them out in layers.
    let layersFull = false;
    // 57-D review: several curtain members share one rail, each in its own share of it.
    const curtainMembers = bundleProduct.bundleMembers.filter((m) => isCurtainProduct(m.product));
    const items: PlacedItem[] = bundleProduct.bundleMembers.map((member) => {
      const product = member.product;
      const size = geometricSize(product);
      const anchor = product.anchorType;
      let mx: number;
      let mz: number;
      let wallIndex: number | undefined;
      // 57-D: a curtain member hangs on a korniş or a rail, or the whole bundle is refused.
      if (isCurtainProduct(product)) {
        const slot = { index: curtainMembers.indexOf(member), count: curtainMembers.length };
        const hung = anchor === 'WALL' ? curtainPlacement(room, scene, bundleProducts, product, undefined, slot, { noLayers: true }) : null;
        if (!hung || 'refused' in hung) {
          if (hung) layersFull = true;
          else noRail = true;
          return {} as PlacedItem;
        }
        return {
          id: newId(),
          productId: product.id,
          variantId: null,
          assetVersion: product.asset?.version ?? 1,
          position: { x: hung.x, y: hung.y, z: hung.z },
          rotationY: hung.rotationY,
          anchor: 'WALL' as const,
          origin: 'MANUAL' as const,
          wallIndex: hung.wallIndex,
        };
      }
      if (anchor === 'WALL') {
        // A WALL member can't use the group's free-floating floor drop point — it has to sit on
        // an actual wall, the same as a lone addItem's WALL default. offsetX shifts it along that
        // wall from the wall's own centre; offsetZ is meaningless here (depth from the wall is
        // fixed by the product itself) and is ignored, matching addItem's own WALL branch.
        const wall = wallForNewItem(room, size);
        if (!wall) {
          noWall = true;
          return {} as PlacedItem; // the whole bundle is refused below
        }
        wallIndex = wall.index;
        ({ x: mx, z: mz } = wallMountPoint(wall, wall.length / 2 + member.offsetX, size));
      } else {
        mx = baseX + member.offsetX;
        mz = baseZ + member.offsetZ;
      }
      const maxY = Math.max(
        0,
        lowestCeilingOverItem(room, { anchor, rotationY: member.rotationDelta, wallIndex, position: { x: mx, z: mz } }, size) - size.height,
      );
      // A WALL member keeps the fixed 1.4 m base: the vendor authored its offsetY against it (D9).
      const naturalY =
        anchor === 'CEILING'
          ? maxY
          : anchor === 'WALL'
            ? isHeightAdjustable({ ...product, anchor })
              ? Math.min(1.4, maxY)
              : maxY
            : anchor === 'SURFACE'
              ? 0
              : room.raisedAreas?.length && anchor === 'FLOOR'
                ? // LV-8h step 3 (row 7): the level the member's footprint fits (no attraction, no slide: a blocked member keeps
                  // its place at the held level and shows the validator's red state; bundles are not sets).
                  floorYForMember(room, { cx: mx, cz: mz, width: size.width, depth: size.depth, rotationY: member.rotationDelta }, product, anchor, scene)
                : floorElevationAt(room, mx, mz);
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
    // CV2-12a: a WALL member needs a wall long enough, the same width-checked path as `addItem`; all or nothing.
    if (noWall) return { ok: false, reason: 'editor.mount.noWall' };
    if (layersFull) return { ok: false, reason: CURTAIN_LAYERS_FULL };
    if (noRail) return { ok: false, reason: 'editor.curtainRail.needRail' };
    for (let index = 0; index < items.length; index++) {
      const guest = items[index]!;
      if (guest.anchor !== 'SURFACE') continue;
      let placed: PlacedItem | null = null;
      const guestDims = itemDims(guest, dimsOf(bundleProducts));
      const recessed = isRecessGuest(guestDims);
      // A recessed member infers its root from the authored XZ offset alone and every fellow root is tried, so the
      // result never depends on member order; zero or several fitting roots refuse the whole bundle (CV2-09b1).
      const fitting: PlacedItem[] = [];
      // The authored offset point must be inside a host; footprint support is the stronger guard.
      const hosts = items.filter((host) => {
        const hostDims = itemDims(host, dimsOf(bundleProducts))!;
        return (
          hostEligible(host, hostDims, guest, guestDims) &&
          surfaceContainsPoint(
            host,
            recessed ? itemRootGeometry(host, hostDims, recessRootGeometryMapOf(bundleProducts)) : hostDims,
            guest.position,
            room.floorPolygon,
          )
        );
      });
      const on = (host: PlacedItem, rotationY: number, clamp = false) =>
        supportGuest(room, items, bundleProducts, { ...guest, parentItemId: host.id, rotationY }, clamp);
      if (recessed) {
        for (const host of hosts) {
          const supported = on(host, placedItemRotationY(host, room.floorPolygon));
          if (supported) fitting.push(supported);
        }
      } else {
        // OC-42: an authored turn (a cushion along a corner module's side) is kept where it fits; 0 follows the host. A wall host really
        // stands at its wall's angle, so the turn is carried over from the host's authored angle. For each angle the exact point is tried
        // first, then the piece is pulled onto the seat it slightly overhangs.
        const hostAngle = (host: PlacedItem) => placedItemRotationY(host, room.floorPolygon);
        const angles = [
          ...(guest.rotationY !== 0 ? [(host: PlacedItem) => guest.rotationY + (hostAngle(host) - host.rotationY)] : []),
          hostAngle,
        ];
        for (const angleOf of angles)
          for (const clamp of [false, true])
            for (const host of hosts) placed ??= on(host, angleOf(host), clamp);
      }
      if (recessed && fitting.length === 1) placed = fitting[0]!;
      if (!placed) return { ok: false, reason: 'editor.surface.bundleRefused' };
      items[index] = placed;
    }
    // One commit for every member: a single undo step removes (or redoing restores) the whole
    // group at once, even though each item is independently movable/replaceable from then on.
    if (newProducts.length) get().addProducts(newProducts);
    const before = get().scene;
    get().commit((s) =>
      items.reduce(
        (next, item) =>
          raiseRailForCurtain(
            withSpotStamp(next, item.id, bundleProducts[item.productId] ?? { id: item.productId, fixtureType: 'NONE' }).scene,
            room,
            bundleProducts,
            item.id,
          ),
        { ...s, items: [...s.items, ...items] },
      ),
    );
    // Review m3: nothing was added when the commit was refused.
    if (get().scene === before) return { ok: false, reason: get().placementNotice ?? 'editor.surface.bundleRefused' };
    set(selectionPatch({ item: items[0]?.id ?? null }));
    return { ok: true, value: items.map((i) => i.id) };
  },
  replaceItem: (itemId, product) => {
    const { room, scene, products } = get();
    if (!room || !scene) return { ok: false, reason: 'editor.surface.replaceRefused' };
    const locked = runLockNotice(scene, itemId, get().runEditingEnabled());
    if (locked) return { ok: false, reason: locked };
    const target = scene.items.find((i) => i.id === itemId);
    if (target && claimsGroup(target)) return failGroup(CONFIGURE_GROUP);
    const result = computeReplacement(room, scene, products, itemId, product, get());
    if (!result.ok) return result;
    // The product cache changes only now that the replacement is accepted (a refusal leaves it untouched).
    if (!products[product.id] || (product.resolvedRecessDepth ?? 0) > 0 || product.recessPlacementReason)
      get().addProducts([product]);
    // 66-D: the size-family members the swapped bedding guests use (already in the cache after a prefetch).
    const missing = (result.products ?? []).filter((member) => !products[member.id]);
    if (missing.length) get().addProducts(missing);
    // CV2-20 (14.7): the previous beam / optic stay while the new product takes them, otherwise they are dropped with a notice.
    const stamped = withSpotStamp(
      result.value,
      itemId,
      products[product.id] ?? product,
      scene.lighting.fixtures?.find((fixture) => fixture.itemId === itemId),
      target ? { id: target.productId } : undefined,
    );
    // M9-4 P1c: a matcher item the user swaps for another product through the ordinary replace is the user's own placement now: origin MANUAL, so
    // it uses the plan quota (a swap among the matcher's candidates goes through `applyMatchPicks` and keeps MATCH).
    const own = target?.origin === 'MATCH' ? { ...stamped.scene, items: stamped.scene.items.map((i) => (i.id === itemId ? { ...i, origin: 'MANUAL' as const } : i)) } : stamped.scene;
    get().commit(() => raiseRailForCurtain(own, room, { ...get().products, [product.id]: product }, itemId));
    if (stamped.dropped) set({ placementNotice: 'editor.opticNotAccepted', placementNoticeSeq: get().placementNoticeSeq + 1 });
    return { ok: true, value: undefined };
  },
  swapFamilyMember: (itemId, product, freshCurrent) => {
    const { room, scene, products } = get();
    if (!room || !scene) return { ok: false, reason: 'editor.family.swapFailed' };
    const item = scene.items.find((i) => i.id === itemId);
    const locked = runLockNotice(scene, itemId, get().runEditingEnabled());
    if (locked) return { ok: false, reason: locked };
    // MOD-3 §3.2: a module takes only the products its system maps (its finishes); that pick is `setModuleFinish`.
    const group = groupOfItem(itemId);
    if (group?.comp && group.access?.entry && group.access.rev) {
      const finish = finishForPick(group.access.entry, group.access.rev, group.comp.modules.find((m) => m.itemId === itemId)!.moduleKey, {
        productId: product.id,
        variantId: null,
      });
      if (finish === null) return failGroup(CONFIGURE_GROUP);
      const picked = get().setMemberFinish(itemId, finish, [product]);
      return picked.ok ? { ok: true, value: undefined } : picked;
    }
    if (group) return failGroup(CONFIGURE_GROUP);
    const current = freshCurrent ?? (item ? products[item.productId] : undefined);
    const refusal = familySwapRefusal({ room, scene }, itemId, product, current);
    if (refusal || !item) return { ok: false, reason: refusal ?? 'editor.family.swapFailed' };
    const plan = familySwapPlan(item, product);
    if (plan.kind === 'refused') return { ok: false, reason: plan.reason };
    const before = validateEditorScene(room, scene, products, get().validationBaseline, get().surfaceValidationBaseline, get().customFurnitureBaseline);
    const result: PlacementResult =
      plan.kind === 'remount' ? remountForSwap(item, product, plan.target) : get().replaceItem(itemId, product);
    if (!result.ok) return result;
    // Same-size swaps are silent; a new collision or boundary BLOCK, or a new WARNING, is announced and one tap undoes it.
    const after = get().validation;
    const notice =
      newIssuesFor(before, after, itemId, 'BLOCK') > 0
        ? 'editor.family.sizeBlocked'
        : newIssuesFor(before, after, itemId, 'WARNING') > 0
          ? 'editor.family.sizeChanged'
          : item.variantId !== null
            ? 'editor.family.variantReset'
            : null;
    // The variant sheet that started the swap closes with it on a phone (kept from before 60-A, when the phone sheet
    // covered the viewport; §7 Q1 keeps the close) and whenever a notice is raised (its undo must be visible). On md+ widths a silent swap keeps the sheet open so several options can be tried.
    // It is closed here and not through `openSheet(null)`, which would clear the notice.
    // CV2-20: when the swap also dropped a beam/optic the new product lacks, that notice stays; only a BLOCKING size notice replaces it
    // (the collision is the more urgent news, and both carry the same one-tap undo).
    const opticDropped = get().placementNotice === 'editor.opticNotAccepted';
    const shown = notice === 'editor.family.sizeBlocked' ? notice : opticDropped ? 'editor.opticNotAccepted' : notice;
    const closeSheet = get().sheet === 'variant' && (shown !== null || !isWideViewport());
    set({
      ...(closeSheet ? { sheet: null } : {}),
      ...(shown ? { placementNotice: shown, placementNoticeSeq: get().placementNoticeSeq + 1 } : {}),
    });
    return result;
  },
  duplicateItem: (id) => {
    const { room, scene, products, placementLimit: limit } = get();
    const item = scene?.items.find((i) => i.id === id);
    const product = item && products[item.productId];
    if (!room || !scene || !item || !product) return { ok: false, reason: 'NOT_FOUND' };
    const refuse = (reason: string, notice: string): PlacementResult<string> => {
      set({ placementNotice: notice, placementNoticeSeq: get().placementNoticeSeq + 1 });
      return { ok: false, reason };
    };
    // Merge with CV3: a run member or slot guest belongs to its run; a copy would be a second member at the same offset.
    const lockedCopy = runLockNotice(scene, id, get().runEditingEnabled());
    if (lockedCopy) return refuse('RUN_LOCKED', lockedCopy);
    // MOD-3 §3.2: a module is not copied (a whole group copy is deferred): "Grubu yapılandır".
    if (claimsGroup(item)) return refuse('GROUP_MEMBER', CONFIGURE_GROUP);
    // Merge review: a configured free-standing module is not copied either (its copy would need the custom-furniture
    // feature and a current revision); refused like a product swap.
    if (isCustomFurnitureItem(item)) return refuse(CUSTOM_SWAP_REFUSED, CUSTOM_SWAP_REFUSED);
    // The plan has not loaded yet: refuse quietly rather than guess (the toolbar/shortcut works once it has).
    if (limit === undefined) return { ok: false, reason: 'LIMIT_UNKNOWN' };
    const copyFlagOff = ceilingRecessProductRefusal(product);
    if (copyFlagOff) return refuse(copyFlagOff, copyFlagOff);
    const decision = placeDecision(product, countedPlacements(scene, room), limit);
    if (decision === 'no3d' && !isExternalItem(item)) return refuse('NO_3D', 'editor.no3dModel');
    if (decision === 'quota' || (limit !== null && countedPlacements(scene, room) >= limit)) return refuse('QUOTA', 'editor.placementLimit');
    const copyId = newId();
    const layerOut: { railId?: string; layer?: number; refused?: boolean } = {};
    const copy = findDuplicatePlacement(room, scene, products, item, {
      copyId,
      previousAnchors: get().validationBaseline,
      previousSurfaceBindings: get().surfaceValidationBaseline,
      customFurnitureBaseline: get().customFurnitureBaseline,
      curtainLayersEnabled: get().curtainLayersEnabled,
      layerOut,
    });
    if (!copy) return layerOut.refused ? refuse('LAYERS_FULL', CURTAIN_LAYERS_FULL) : refuse('NO_SPACE', 'editor.duplicateNoSpace');
    // A copy of a folded guest carries `fold: true` with a new id: that is the user's own state, not an automatic fold to announce.
    explicitFold = true;
    try {
      get().commit((s) => (layerOut.railId ? slotCurtain(withDuplicate(s, item.id, copy), copyId, layerOut.railId, layerOut.layer ?? 0) : withDuplicate(s, item.id, copy)));
    } finally {
      explicitFold = false;
    }
    set({ ...selectionPatch({ item: copyId }), capturedNotice: null, hoveredItemId: null });
    return { ok: true, value: copyId };
  },
  moveItem: (id, position, wallIndex, options) => {
    const locked = runLockNotice(get().scene, id, get().runEditingEnabled());
    if (locked) {
      set({ placementNotice: locked, placementNoticeSeq: get().placementNoticeSeq + 1 });
      return;
    }
    // MOD-3 §3.2: a member moves with its group. The drag writes transient group moves and commits once on the drop
    // (`setDragging`); a drop that moves nothing changes nothing.
    const member = get().scene?.items.find((i) => i.id === id);
    if (claimsGroup(member)) {
      const comp = compositionOfItem(get().scene, id);
      if (!member || !comp) {
        notifyGroup(CONFIGURE_GROUP);
        return;
      }
      // MOD-7 7b-3: a free member (ottoman) moves on its own, by its pose; a joined member moves the whole group. `snap` is
      // ignored for both (no wall snap of a member; the ottoman only stops at the walls).
      if (comp.modules.some((m) => m.itemId === id && isFreeMember(m))) {
        movePose(id, { x: position.x, z: position.z });
        return;
      }
      const dx = position.x - member.position.x;
      const dz = position.z - member.position.z;
      transformGroup({ itemId: id }, (comp, rev) => moveComposition(comp, rev, { dx, dz }), { transient: get().dragging, avoid: true });
      return;
    }
    // 57-D review: raised after the commit (which clears the notice), or at the drop mid-drag.
    let curtainNotice: string | null = null;
    let curtainSlot: { railId: string; layer: number | null } | null = null;
    const floorOut: { placement?: FloorPlacement } = {};
    get().commit(
      (s) => {
        const item = s.items.find((i) => i.id === id);
        const room = get().room;
        const product = item && effectiveProduct(item, get().products[item.productId]);
        if (item?.anchor === 'SURFACE') {
          if (!room) return s;
          const supported = supportGuest(
            room,
            s.items,
            get().products,
            { ...item, position },
            true,
          );
          // 66-D: the upper bedding layers follow a lower layer that a nudge moved.
          return supported && !sameSurfacePlacement(item, supported)
            ? { ...s, items: reseatGuestHosts(s.items.map((i) => (i.id === id ? supported : i)), new Set(item.parentItemId ? [item.parentItemId] : [])) }
            : s;
        }
        if (item && room && item.anchor === 'FLOOR') {
          position = product
            ? settleOnFloor(room, item, product, position, options?.snap ?? false, item.position, floorOut, s)
            : { ...position, y: floorElevationAt(effectiveRoom(room, s), position.x, position.z) };
        }
        // Never let a ceiling item leave the room either (floor/surface items were kept inside by
        // settleOnFloor) — wall items are already confined to their wall's own length in
        // Draggable, and to a wall's plane by construction.
        if (item && room && product && item.anchor === 'CEILING') {
          const size = geometricSize(product);
          const footprint = {
            cx: position.x,
            cz: position.z,
            width: size.width,
            depth: size.depth,
            rotationY: placedItemRotationY(item, room.floorPolygon),
          };
          // Task 64: a ceiling item stops at a column or interior wall too (they reach the ceiling); an older overlap stays put.
          const obstacles = structureObstacles(room, item.anchor, product);
          if (!staysOnLegacyOverlap(obstacles, footprint, item.position, position)) {
            const clamped = clampClearOfStructures(room, obstacles, footprint, item.position);
            position = { ...position, x: clamped.cx, z: clamped.cz };
          }
        }
        // A fixed-height item follows the local ceiling as it moves (e.g. under a dropped border).
        // 54-C: a curtain dragged along a wall snaps onto that wall's nearest curtain rail, in front
        // of the window frame and sill, its top at the rod (`curtainOnRail`).
        const onWall = wallIndex ?? item?.wallIndex;
        const curtainWall = room && onWall !== undefined ? wallsOf(room.floorPolygon)[onWall] : undefined;
        // Task 64 part B: a wall item slides along its wall but stops at a column or interior wall that touches it (they reach
        // the floor to the ceiling). It stays on the side it came from; the other side only when the pointer's target is free.
        // `from` is ignored when the wall changed (the item did not come along this wall). An older overlap stays put.
        if (room && item && product && item.anchor === 'WALL' && curtainWall && room.structures?.length) {
          const size = geometricSize(product);
          const spans = blockedWallSpans(curtainWall, room.structures, size.depth, size.width);
          if (spans.length) {
            const sameWall = item.wallIndex === onWall;
            const fromAlong = sameWall ? alongWall(curtainWall, item.position.x, item.position.z) : undefined;
            const along = alongWall(curtainWall, position.x, position.z);
            const min = Math.min(size.width / 2, curtainWall.length / 2);
            const max = Math.max(curtainWall.length - size.width / 2, curtainWall.length / 2);
            // An unchanged along position (a height edit, a drop without a move) stays exactly as it is: flush at a face, or an
            // older overlap (B5). Only a changed position is clamped.
            const unchanged = fromAlong !== undefined && Math.abs(along - fromAlong) < 1e-9;
            const clear = unchanged ? null : clampAlongClear(along, spans, min, max, fromAlong);
            if (clear !== null && Math.abs(clear - along) > 1e-9) {
              const mount = wallMountPoint(curtainWall, clear, size);
              position = { ...position, x: mount.x, z: mount.z };
            }
          }
        }
        if (room && item && product && curtainWall && onWall !== undefined && isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) {
          const along =
            (position.x - curtainWall.start[0]) * curtainWall.dir[0] +
            (position.z - curtainWall.start[1]) * curtainWall.dir[1];
          const rail = nearestRail(s.curtainRails, onWall, along);
          // CV2-21 (N4): a slotted curtain dragged along its rail stays in its slot, on its layer's line. Dragged onto another layered
          // rail it takes a free layer there (auto order; the flag must be on) and its old slot is cleared; with none free, or the
          // flag off, it snaps back and the "full" notice shows.
          const choice = rail ? curtainLayerChoice(s, rail, product, get().products, get().curtainLayersEnabled, id) : null;
          if (choice && 'refused' in choice) {
            if (get().dragging) refusedDragNotice = CURTAIN_LAYERS_FULL;
            else curtainNotice = CURTAIN_LAYERS_FULL;
            return s;
          }
          if (rail && choice) {
            const size = geometricSize(product);
            const hung = curtainOnRail(rail, curtainWall, along, size.height, railHeight(rail, room), size.width, choice.layer ?? 0);
            position = { x: hung.x, y: hung.y, z: hung.z };
            curtainSlot = { railId: choice.railId, layer: choice.layer };
          } else {
            // 57-D: a curtain on a rail never leaves it for a wall without one; one that is on no
            // rail (a legacy design) may move, but the user is told it needs a korniş or a rail.
            if (get().dragging) refusedDragNotice = 'editor.curtainRail.needRail';
            else curtainNotice = 'editor.curtainRail.needRail';
            if (onWall !== item.wallIndex && curtainsOnRailOf(s, room, item, product)) return s;
          }
        }
        // Task 61 (S2): a chandelier keeps its drop as it crosses a dropped-ceiling edge. Mid-drag the drop is read
        // from the item as the drag started, so repeated crossings never accumulate; moves never shorten it (no D4).
        if (
          item && room && product && isHangingItem(item, product) &&
          (position.x !== item.position.x || position.z !== item.position.z)
        ) {
          const start = get().dragging ? get().dragStartScene?.items.find((i) => i.id === id) : undefined;
          const size = geometricSize(product);
          position = { ...position, y: itemYForDrop(room, { ...item, position }, size, dropOf(room, start ?? item, size)) };
        }
        const pinned =
          item && room && product
            ? pinnedY(room, s, { ...item, position, wallIndex: onWall }, get().products, product, s.curtainRails)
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
        if (!room) return { ...s, items: s.items };
        // CV2-04g §4/F1: a recessed ceiling guest never moves to a place its ceiling rules refuse. Only the narrow per-guest rules
        // run here (no full validation, so nothing extra on a touch drag either); the full validation stays at the drop. Mid-drag
        // the spot just stops, the reason is shown once at the drop and the preview ring turns red meanwhile.
        if (item.anchor === 'CEILING' && isCeilingRecessGuest(itemDims(item, dimsOf(get().products)))) {
          const detail = ceilingRecessGuestRefusalDetail(
            room,
            { ...s, items: s.items.map((i) => (i.id === id ? { ...item, position } : i)) },
            dimsOf(get().products),
            id,
          );
          const refusal: { notice: string; params?: NoticeParams } | null = detail
            ? {
                notice: CEILING_RECESS_NOTICE[detail.reason] ?? 'editor.recess.ceiling.depth',
                ...clearanceParams(detail.details),
              }
            : null;
          if (get().dragging) set({ ceilingDragProbe: { x: position.x, z: position.z, refused: refusal !== null } });
          if (refusal) {
            if (get().dragging) {
              refusedDragNotice = refusal.notice;
              refusedDragParams = refusal.params ?? null;
            } else set(refusalNotice(refusal, get().placementNoticeSeq));
            return s;
          }
        }
        // Direct recessed guests are re-based with the shared query; one that no longer fits refuses the whole move.
        const moved = carryAndRelevel(
          room,
          get().products,
          s,
          {
            ...s,
            items: s.items.map((i) =>
              i.id === id
                ? { ...item, position, ...(wallIndex !== undefined ? { wallIndex } : {}) }
                : i,
            ),
          },
          true,
        );
        if (!moved.scene) {
          // Mid-drag the root just stops; the reason is shown once at the drop (`setDragging(false)`).
          if (moved.failure) {
            if (get().dragging) refusedDragNotice = moved.failure;
            else set({ placementNotice: moved.failure });
          }
          return s;
        }
        const next = { ...s, items: moved.scene.items };
        const slotted = curtainSlot ? slotCurtain(next, id, curtainSlot.railId, curtainSlot.layer) : next;
        // A drag raises a low rail once it lands (`setDragging(false)`), never while it passes over one.
        return get().dragging ? slotted : raiseRailsForMovedCurtains(s, slotted, room, get().products);
      },
      { transient: get().dragging },
    );
    if (curtainNotice) set({ placementNotice: curtainNotice, placementNoticeSeq: get().placementNoticeSeq + 1 });
    // LV-8h §10: the hint of this drag move (only while dragging; a flat room never produces one).
    if (get().dragging) {
      const hint = placementHintOf(floorOut.placement, get().placementHint?.seq ?? 0);
      // LV-8f: a held move into joinery repeats on every pointer move: set the hint only when it STARTS (or ends), so the store and its readers
      // are not written per move.
      const held = hint?.kind === 'joinery' && get().placementHint?.kind === 'joinery';
      if (!held && (hint || get().placementHint)) set({ placementHint: hint });
    }
  },
  setItemAnchor: (itemId, anchor) => {
    const { room, scene, products, dragging } = get();
    if (!room || !scene || dragging) return false;
    const locked = runLockNotice(scene, itemId, get().runEditingEnabled());
    if (locked) {
      set({ placementNotice: locked, placementNoticeSeq: get().placementNoticeSeq + 1 });
      return false;
    }
    const item = scene.items.find((i) => i.id === itemId);
    const product = item && effectiveProduct(item, products[item.productId]);
    if (!item || !product || item.anchor === anchor) return false;
    if (claimsGroup(item)) {
      notifyGroup(CONFIGURE_GROUP);
      return false;
    }
    if (isCustomFurnitureItem(item)) {
      set({ placementNotice: CUSTOM_SWAP_REFUSED });
      return false;
    }
    // 57-D: a curtain stays on its korniş or rail. 57-D review: a legacy curtain off the wall (saved
    // before 57-D, on the floor, a surface or the ceiling) may go back onto the wall, hung on the nearest korniş or rail.
    if (isCurtainProduct(product)) {
      const hung = anchor === 'WALL' ? curtainPlacement(room, scene, products, product, item.position, undefined, { layersEnabled: get().curtainLayersEnabled, itemId }) : null;
      if (!hung || 'refused' in hung) {
        const reason = hung ? CURTAIN_LAYERS_FULL : anchor === 'WALL' ? 'editor.curtainRail.needRail' : 'editor.curtainRail.only';
        set({ placementNotice: reason, placementNoticeSeq: get().placementNoticeSeq + 1 });
        return false;
      }
      if (scene.items.some((i) => i.parentItemId === itemId)) {
        set({ placementNotice: 'editor.surface.nested', placementNoticeSeq: get().placementNoticeSeq + 1 });
        return false;
      }
      const { parentItemId: _parent, ...rest } = item;
      const curtain: PlacedItem = {
        ...rest,
        ...lostHostOrigin(item),
        anchor: 'WALL',
        wallIndex: hung.wallIndex,
        rotationY: hung.rotationY,
        position: { x: hung.x, y: hung.y, z: hung.z },
      };
      get().commit((s) =>
        raiseRailForCurtain(
          slotCurtain({ ...s, items: s.items.map((i) => (i.id === itemId ? curtain : i)) }, itemId, hung.railId, hung.layer),
          room,
          products,
          itemId,
        ),
      );
      return true;
    }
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
    if (anchor === 'WALL') {
      // CV2-12a wall guard: a wall the category rule grants is refused for a bed-sized, tall or stand-bound product.
      const wallSize = geometricSize(product);
      const refusal = wallMountRefusal(
        product,
        product.categorySlug,
        wallSize,
        // CV2-23 C0d: the footprint where `mountOnWall` would put it (the same rule as the mount switch, so UI and store agree).
        lowestCeilingForWallMount(room, item, wallSize),
      );
      if (!refusal.ok) {
        set({ placementNotice: `editor.mount.${refusal.reason}` });
        return false;
      }
    }
    const next =
      anchor === 'WALL' ? mountOnWall(room, item, product) : standOnFloor(room, item, product, scene);
    if (!next) {
      if (anchor === 'WALL') set({ placementNotice: 'editor.mount.noWall' });
      return false;
    }
    // Carried direct guests are validated in the proposed scene (a wall kitchen/vanity unit never keeps a recessed
    // child): an invalid recess root is refused whole instead of dropping its guests.
    const moved = carryAndRelevel(
      room,
      products,
      scene,
      { ...scene, items: scene.items.map((i) => (i.id === itemId ? next : i)) },
      true,
    );
    if (!moved.scene) {
      set({ placementNotice: moved.failure ?? 'editor.recess.reasons.support' });
      return false;
    }
    // 66-D: a lower bedding layer that leaves its bed lets the upper layers settle in the same commit.
    const carriedItems = item.parentItemId ? reseatGuestHosts(moved.scene.items, new Set([item.parentItemId])) : moved.scene.items;
    get().commit((s) => ({ ...s, items: carriedItems }));
    return true;
  },
  setItemHeight: (id, y) => {
    const { room, products } = get();
    const item = get().scene?.items.find((i) => i.id === id);
    if (claimsGroup(item)) {
      notifyGroup(CONFIGURE_GROUP);
      return;
    }
    const product = item && effectiveProduct(item, products[item.productId]);
    if (!room || !item || !product || (item.anchor !== 'WALL' && item.anchor !== 'CEILING')) return;
    // A spot or curtain has no height of its own; it stays at the ceiling (task 43).
    if (!isHeightAdjustable({ ...product, anchor: item.anchor })) return;
    const size = geometricSize(product);
    const maxY = Math.max(
      0,
      lowestCeilingOverItem(room, item, size) - size.height,
    );
    const height = Math.min(maxY, Math.round(Math.max(0, Math.min(maxY, y)) * 1000) / 1000);
    if (!Number.isFinite(height) || Math.abs(item.position.y - height) < 1e-6) return;
    get().moveItem(id, { ...item.position, y: height }, item.wallIndex);
  },
  setItemDrop: (id, drop) => {
    const { room, products } = get();
    const item = get().scene?.items.find((i) => i.id === id);
    if (claimsGroup(item)) {
      notifyGroup(CONFIGURE_GROUP);
      return;
    }
    const product = item && effectiveProduct(item, products[item.productId]);
    if (!room || !item || !product || !isHangingItem(item, product)) return;
    const size = geometricSize(product);
    const y = itemYForDrop(room, item, size, snapDrop(drop, dropRange(room, item, size).max));
    if (!Number.isFinite(y) || Math.abs(item.position.y - y) < 1e-6) return;
    get().moveItem(id, { ...item.position, y }, item.wallIndex);
  },
  // WALL items face their wall; rotationY is ignored and must not create undo entries.
  rotateItem: (id, delta) => {
    const item = get().scene?.items.find((i) => i.id === id);
    if (item) get().setRotation(id, item.rotationY + delta);
  },
  setRotation: (id, radians) => {
    const { room, scene, products, surfacePick } = get();
    const locked = runLockNotice(scene, id, get().runEditingEnabled());
    if (locked) {
      set({ placementNotice: locked, placementNoticeSeq: get().placementNoticeSeq + 1 });
      return;
    }
    const item = scene?.items.find((i) => i.id === id);
    // MOD-3 §3.2: a member turns with its group, about the group's centre (`rotateComposition`).
    if (item && claimsGroup(item)) {
      if (!Number.isFinite(radians) || surfacePick) return;
      const turn = normaliseAngle(radians - item.rotationY);
      if (!compositionOfItem(scene, id)) notifyGroup(CONFIGURE_GROUP);
      else if (Math.abs(turn) > 1e-9) rotateGroup({ itemId: id }, turn, { transient: get().dragging });
      return;
    }
    if (!item || !room || item.anchor === 'WALL' || surfacePick || !Number.isFinite(radians))
      return;
    let next = { ...item, rotationY: normalizeAngle(radians) };
    if (next.rotationY === item.rotationY) return;
    // Task 61 review (N3): a chandelier keeps its drop when a turn moves a footprint corner under a dropped-ceiling
    // edge (same `itemYForDrop` step as `moveItem`; mid-drag from the item as the drag started, so nothing accumulates).
    const hangingProduct = effectiveProduct(item, products[item.productId]);
    if (hangingProduct && isHangingItem(item, hangingProduct)) {
      const start = get().dragging ? get().dragStartScene?.items.find((i) => i.id === id) : undefined;
      const size = geometricSize(hangingProduct);
      next = { ...next, position: { ...next.position, y: itemYForDrop(room, next, size, dropOf(room, start ?? item, size)) } };
    }
    if (item.anchor === 'SURFACE') {
      // 66-E E3: a draped or folded duvet or bedspread shares its host's rotation; a turn is refused (the position is derived).
      const ownDims = itemDims(item, dimsOf(products));
      if (ownDims && isDerivedBeddingGuest(item, ownDims)) {
        set({ placementNotice: 'editor.surface.drape-rotation' });
        return;
      }
      const supported = supportGuestDetailed(room, scene!.items, products, next);
      if (!supported.ok) {
        set({ placementNotice: supported.reason ?? 'editor.surface.rotationRefused' });
        return;
      }
      next = supported.item;
    }
    const rotated = carryAndRelevel(
      room,
      products,
      scene!,
      { ...scene!, items: scene!.items.map((i) => (i.id === id ? next : i)) },
      true,
    );
    if (!rotated.scene) {
      set({ placementNotice: rotated.failure ?? 'editor.surface.rotationRefused' });
      return;
    }
    // 66-D: a turned lower bedding layer changes what the upper layers rest on.
    const rotatedItems = item.anchor === 'SURFACE' && item.parentItemId ? reseatGuestHosts(rotated.scene.items, new Set([item.parentItemId])) : rotated.scene.items;
    get().commit((s) => ({ ...s, items: rotatedItems }));
  },
  removeItem: (id) => {
    const current = get().scene;
    if (!current) return;
    // MOD-3 §3.2: a member leaves its group as "Modülü çıkar" (re-chained, refused for the last module); the whole group goes
    // only through `removeComposition` ("Kanepeyi sil"), never as a side effect of removing one item.
    if (groupOfItem(id)?.comp) {
      get().removeModuleFromComposition(id);
      return;
    }
    // CV3-05a1b review mn8: with run editing on, a member's delete (toolbar, Delete key) is the run action.
    const target = current.items.find((i) => i.id === id);
    if (target && target.runId !== undefined && target.slot === undefined && get().runEditingEnabled()) {
      get().removeModule(id);
      return;
    }
    const result = get().removeItems([id]);
    void result;
  },
  removeItems: (ids) => {
    const current = get().scene;
    if (!current || !ids.length) return { ok: false, reason: 'assistant.design.itemMissing' };
    if (ids.some((id) => !current.items.some((item) => item.id === id))) return { ok: false, reason: 'assistant.design.itemMissing' };
    if (ids.some((id) => groupOfItem(id)?.comp)) return { ok: false, reason: 'assistant.design.removeModular' };
    // CV3-03 §8.5 (m10) and review m4: guests on or in a removed item go too (transitively), and a run left empty goes
    // with the partner's corner entry. Each id is planned on the scene the previous ones left, so the result is the union.
    const removed = new Set<string>();
    let pruned = current;
    for (const id of ids) {
      if (removed.has(id)) continue;
      const plan = removalPlan(pruned, id);
      for (const goneId of plan.removed) removed.add(goneId);
      pruned = plan.scene;
    }
    // 66-D: the upper bedding layers on a host whose lower layer is deleted settle in the same commit.
    const hosts = new Set(current.items.filter((i) => removed.has(i.id) && i.parentItemId && !removed.has(i.parentItemId)).map((i) => i.parentItemId!));
    get().commit((s) => {
      const next = withoutItems(s.kitchenRuns ? { ...s, kitchenRuns: pruned.kitchenRuns } : s, removed);
      const items = reseatGuestHosts(next.items, hosts);
      return items === next.items ? next : { ...next, items: [...items] };
    });
    // The root and every removed guest: neither the selection nor the hover may point at a deleted child.
    const { selectedId, hoveredItemId } = get();
    if (selectedId && removed.has(selectedId)) set(selectionPatch(null));
    if (hoveredItemId && removed.has(hoveredItemId)) set({ hoveredItemId: null });
    return { ok: true, removed: removed.size };
  },
  setVariant: (id, variantId) => {
    // Review M1: a variant is part of a CV3 item's identity, so with custom furniture off the server would refuse the
    // save (FEATURE_DISABLED) forever; refuse it here with a clear notice instead.
    const item = get().scene?.items.find((i) => i.id === id);
    // MOD-3 §3.2: a member's variants are its mapped finishes; a pick is `setModuleFinish` for that member.
    const group = item && groupOfItem(id);
    if (group) {
      const module = group.comp?.modules.find((m) => m.itemId === id);
      const finish =
        module && group.access?.entry && group.access.rev
          ? finishForPick(group.access.entry, group.access.rev, module.moduleKey, { productId: item.productId, variantId })
          : null;
      if (finish === null) notifyGroup(CONFIGURE_GROUP);
      else get().setMemberFinish(id, finish);
      return;
    }
    if (item && isCustomFurnitureItem(item) && !get().customFurnitureEnabled && item.variantId !== variantId) {
      set({ placementNotice: 'editor.customFurniture.disabled', placementNoticeSeq: get().placementNoticeSeq + 1 });
      return;
    }
    get().commit((s) => ({
      ...s,
      items: s.items.map((i) => (i.id === id ? { ...i, variantId } : i)),
    }));
  },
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
  addCurtainRail: (openingId, mount = 'WALL') => {
    const { room, scene, products } = get();
    // CV2-16g1b-3: a window or an outer-wall door (interior-wall openings are not in `room.openings`).
    // CV2-16g1b-1a-i: and not one whose fitted product is a SURFACE barn.
    const opening = room?.openings.find(
      (o) => o.id === openingId && openingTakesCurtainRail(o, scene ? resolveOpeningProduct(scene, o, products)?.product.opening : null),
    );
    const wall = room && opening ? wallsOf(room.floorPolygon)[opening.wallIndex] : undefined;
    if (!room || !scene || !opening || !wall) return false;
    // 57-D: one rail per opening.
    if (railOverOpening(scene.curtainRails, opening, room.openings)) return false;
    // 57-D review: its overhang is trimmed short of a neighbouring window's rail; refused if it
    // would still overlap one.
    const rail = railForOpening(opening, wall, room, newId(), mount, scene.curtainRails ?? []);
    if ((scene.curtainRails ?? []).some((r) => railsOverlap(r, rail))) return false;
    // CV2-16g1b-3: a door's rail, trimmed short of a neighbouring window's, must still be over the door (its centre on it).
    if (opening.type === 'DOOR' && !railOverOpening([rail], opening, room.openings)) return false;
    get().commit((s) => hangCurtains({ ...s, curtainRails: [...(s.curtainRails ?? []), rail] }, room, products));
    return true;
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
      // A shorter span can change the local ceiling (or the window) under it: re-normalise.
      return hangCurtains(
        normaliseCurtainRails(room, {
          ...s,
          curtainRails: rails.map((r) => (r.id === railId ? { ...r, offset, length: next } : r)),
        }),
        room,
        products,
        s,
      );
    });
  },
  setCurtainRailMount: (railId, mount) => {
    const { room, products } = get();
    if (!room) return;
    get().commit((s) => {
      const rails = s.curtainRails ?? [];
      const rail = rails.find((r) => r.id === railId);
      if (!rail || (rail.mount ?? 'WALL') === mount) return s;
      // CV2-21c (P1): a 2-3 layer rail switched to a korniş must not put a track over a recessed spot.
      if (mount === 'CEILING' && (rail.layers?.length ?? 1) >= 2) {
        const probe = hangCurtains({ ...s, curtainRails: rails.map((r) => (r.id === railId ? { ...r, mount } : r)) }, room, products, s);
        if (layerTracksHitRecess(get, s, probe, railId)) {
          set({ placementNotice: CURTAIN_LAYERS_RECESS_BLOCKED_MOUNT, placementNoticeSeq: get().placementNoticeSeq + 1 });
          return s;
        }
      }
      // A rail made from a korniş starts where the korniş was (clamped under the ceiling); a korniş
      // takes the ceiling rule.
      const switched = { ...rail, mount };
      const hungScene = hangCurtains(
        { ...s, curtainRails: rails.map((r) => (r.id === railId ? { ...switched, height: railHeight(switched, room) } : r)) },
        room,
        products,
        s,
      );
      return raiseWallRail(hungScene, room, products, railId, tallestCurtainOn(hungScene, room, products, railId));
    });
  },
  setCurtainRailHeight: (railId, height) => {
    const { room, products } = get();
    if (!room || !Number.isFinite(height)) return;
    get().commit((s) => {
      const rails = s.curtainRails ?? [];
      const rail = rails.find((r) => r.id === railId);
      // A korniş's height is the ceiling's; only a wall rail is set by hand.
      if (!rail || (rail.mount ?? 'WALL') !== 'WALL') return s;
      // 57-D review: whole centimetres first, then the clamp (`railHeight`), whose result is stored
      // as is, so normalisation never rewrites it and the cm field shows exactly what is stored.
      // Never below the tallest curtain on it (up to the ceiling clamp), so the rod does not cut through the fabric.
      const lowest = Math.ceil(tallestCurtainOn(s, room, products, railId) * 100 - 1e-6) / 100;
      const next = railHeight({ ...rail, height: Math.max(0.01, lowest, Math.round(height * 100) / 100) }, room);
      if (Math.abs(next - rail.height) < 1e-6) return s;
      return hangCurtains(
        { ...s, curtainRails: rails.map((r) => (r.id === railId ? { ...r, height: next } : r)) },
        room,
        products,
        s,
      );
    });
  },
  setCurtainRailLayerCount: (railId, count, options = {}) => {
    const { room, scene, products } = get();
    const refuse = (reason: string): PlacementResult => {
      set({ placementNotice: reason, placementNoticeSeq: get().placementNoticeSeq + 1 });
      return { ok: false, reason };
    };
    if (!room || !scene) return { ok: false, reason: 'NOT_FOUND' };
    if (!get().curtainLayersEnabled) return { ok: false, reason: CURTAIN_LAYERS_DISABLED };
    const rail = scene.curtainRails?.find((r) => r.id === railId);
    if (!rail) return { ok: false, reason: 'NOT_FOUND' };
    const target = Math.max(1, Math.min(3, Math.round(count)));
    let layers: CurtainRailLayer[];
    let removed: string[] = [];
    if (!rail.layers) {
      // A legacy rail turns layered: an overlapping stack is split (O5); a lone curtain takes its auto-order layer; side-by-side ones stay.
      const on = railCurtainsOf(scene, room, products, rail);
      const split = on.length >= 2 ? splitLegacyStack(rail, on) : null;
      layers = Array.from({ length: Math.max(target, split?.layers.length ?? 1) }, (_, k) => split?.layers[k] ?? {});
      if (!split && on.length === 1) {
        const free = autoOrderLayer({ layers }, on[0]!.role, () => null) ?? 0;
        layers[free] = { itemId: on[0]!.id };
      }
    } else if (target > rail.layers.length) {
      layers = [...rail.layers, ...Array.from({ length: target - rail.layers.length }, () => ({}))];
    } else if (target < rail.layers.length) {
      ({ layers, removed } = shrinkCurtainLayers(rail.layers, target));
      if (removed.length > 0 && !options.confirmed) return { ok: false, reason: 'CONFIRM', params: { count: removed.length } };
    } else return { ok: true, value: undefined };
    const gone = new Set(removed);
    const next: SceneDocument = normaliseCurtainRails(room, {
      ...scene,
      items: gone.size ? scene.items.filter((i) => !gone.has(i.id)) : scene.items,
      curtainRails: (scene.curtainRails ?? []).map((r) => (r.id === railId ? { ...r, layers } : r)),
    });
    // A new ceiling track must not cross a recessed spot (R2).
    if (railMount(rail) === 'CEILING' && layers.length > (rail.layers?.length ?? 1) && layerTracksHitRecess(get, scene, next, railId))
      return refuse(CURTAIN_LAYERS_RECESS_BLOCKED);
    const before = scene.curtainRails!.find((r) => r.id === railId)!.height;
    const hung = hangCurtains(next, room, products, scene);
    get().commit(() => hung);
    if (get().selectedId !== null && gone.has(get().selectedId!)) set({ selectedId: null });
    // O2: one profile, one height: a front track under a lower ceiling lowers the whole korniş (and the back curtain with it).
    const lowered = Math.round((before - hung.curtainRails!.find((r) => r.id === railId)!.height) * 100);
    if (lowered > 0)
      set({
        placementNotice: 'editor.curtainRail.layers.rodLowered',
        placementNoticeParams: { key: 'editor.curtainRail.layers.rodLowered', values: { cm: lowered } },
        placementNoticeSeq: get().placementNoticeSeq + 1,
      });
    return { ok: true, value: undefined };
  },
  addCurtainToLayer: (railId, layer, product, options) => {
    const { room, scene } = get();
    if (!room || !scene) return { ok: false, reason: 'NOT_FOUND' };
    if (!get().curtainLayersEnabled) return { ok: false, reason: CURTAIN_LAYERS_DISABLED };
    const rail = scene.curtainRails?.find((r) => r.id === railId);
    const wall = rail ? wallsOf(room.floorPolygon)[rail.wallIndex] : undefined;
    if (!rail?.layers || !wall || layer < 0 || layer >= rail.layers.length) return { ok: false, reason: 'NOT_FOUND' };
    if (!isCurtainProduct(product)) return { ok: false, reason: 'editor.curtainRail.only' };
    const occupant = slotOccupantRole(scene, dimsOf(get().products));
    const slot = rail.layers[layer]!;
    if (slot.itemId !== undefined && occupant(slot.itemId) !== null) return { ok: false, reason: CURTAIN_LAYERS_FULL };
    // The layer's span: the window's own span on the rail, or the whole rail when it belongs to no window.
    const owner = openingOfRail(rail, room.openings);
    const span = owner ? windowRailSpan(rail, owner) : { start: rail.offset, end: rail.offset + rail.length };
    const member = pickCurtainFamilyMember([product, ...(options?.familyMembers ?? []).filter((m) => m.id !== product.id && (m.familyAxis ?? 'SIZE') === 'SIZE')].map((p) => ({ width: geometricSize(p).width, p })), span.end - span.start)?.p ?? product;
    if (!member.asset?.glbUrl) return { ok: false, reason: 'editor.no3dModel' };
    get().addProducts([member]);
    const size = geometricSize(member);
    const id = newId();
    const hung = curtainOnRail(rail, wall, (span.start + span.end) / 2, size.height, railHeight(rail, room), size.width, layer);
    const curtain: PlacedItem = {
      id, productId: member.id, variantId: null, assetVersion: member.asset.version ?? 1,
      position: { x: hung.x, y: hung.y, z: hung.z }, rotationY: normalizeAngle(Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1])),
      anchor: 'WALL', origin: 'MANUAL', wallIndex: rail.wallIndex,
    };
    get().commit((s) => raiseRailForCurtain(slotCurtain({ ...s, items: [...s.items, curtain] }, id, railId, layer), room, get().products, id));
    set({ selectedId: id, selectedCapturedId: null, selectedCompositionId: null, capturedNotice: null });
    return { ok: true, value: id };
  },
  swapCurtainLayers: (railId, a, b) => {
    const { room, scene, products } = get();
    if (!room || !scene) return { ok: false, reason: 'NOT_FOUND' };
    if (!get().curtainLayersEnabled) return { ok: false, reason: CURTAIN_LAYERS_DISABLED };
    const rail = scene.curtainRails?.find((r) => r.id === railId);
    if (!rail?.layers || !rail.layers[a] || !rail.layers[b]) return { ok: false, reason: 'NOT_FOUND' };
    if (a === b) return { ok: true, value: undefined };
    const swapped: SceneDocument = {
      ...scene,
      curtainRails: (scene.curtainRails ?? []).map((r) => (r.id === railId ? { ...r, layers: swapCurtainLayerSlots(rail.layers!, a, b) } : r)),
    };
    const hung = hangCurtains(swapped, room, products, scene);
    get().commit(() => hung);
    return { ok: true, value: undefined };
  },
  setCurtainLayerOpen: (railId, layer, open) => {
    const { scene } = get();
    if (!scene) return { ok: false, reason: 'NOT_FOUND' };
    if (!get().curtainLayersEnabled) return { ok: false, reason: CURTAIN_LAYERS_DISABLED };
    const rail = scene.curtainRails?.find((r) => r.id === railId);
    const slot = rail?.layers?.[layer];
    if (!rail?.layers || !slot || slot.itemId === undefined || slotOccupantRole(scene, dimsOf(get().products))(slot.itemId) === null)
      return { ok: false, reason: 'NOT_FOUND' };
    const next = Math.round(Math.min(1, Math.max(0, open)) * 1000) / 1000;
    if ((slot.open ?? 0) === next) return { ok: true, value: undefined };
    get().commit((s) => ({
      ...s,
      curtainRails: (s.curtainRails ?? []).map((r) =>
        r.id !== railId || !r.layers
          ? r
          : {
              ...r,
              layers: r.layers.map((l, k) => {
                if (k !== layer) return l;
                const { open: _old, ...rest } = l;
                return next > 0 ? { ...rest, open: next } : rest;
              }),
            },
      ),
    }));
    return { ok: true, value: undefined };
  },
  moveCurtainLayer: (itemId, direction) => {
    const { scene } = get();
    const rail = scene?.curtainRails?.find((r) => r.layers?.some((l) => l.itemId === itemId));
    const at = rail?.layers?.findIndex((l) => l.itemId === itemId) ?? -1;
    const to = at + (direction === 'forward' ? 1 : -1);
    if (!rail?.layers || at < 0 || to < 0 || to >= rail.layers.length) return { ok: false, reason: 'NOT_FOUND' };
    return get().swapCurtainLayers(rail.id, at, to);
  },
  splitCurtainStack: (railId) => {
    const { room, scene, products } = get();
    if (!room || !scene) return { ok: false, reason: 'NOT_FOUND' };
    if (!get().curtainLayersEnabled) return { ok: false, reason: CURTAIN_LAYERS_DISABLED };
    const rail = scene.curtainRails?.find((r) => r.id === railId);
    const split = rail && !rail.layers ? splitLegacyStack(rail, railCurtainsOf(scene, room, products, rail)) : null;
    if (!rail || !split) return { ok: false, reason: 'NOT_FOUND' };
    const next: SceneDocument = {
      ...scene,
      curtainRails: (scene.curtainRails ?? []).map((r) => (r.id === railId ? { ...r, layers: split.layers } : r)),
    };
    const hung = hangCurtains(next, room, products, scene);
    get().commit(() => hung);
    return { ok: true, value: undefined };
  },
  openCurtainLayerPicker: (railId, layer) => {
    // The layer controls only exist with the flag on; a stray call does nothing (the picker would otherwise offer a write the flag forbids).
    if (!get().curtainLayersEnabled) return;
    set((s) => ({
      placementNotice: null,
      surfacePick: null,
      ...sheetPatch(s, 'catalog', true),
      catalogBranch: 'perde',
      catalogSession: s.catalogSession + 1,
      replaceTarget: null,
      wallPick: false,
      hoveredWall: null,
      layerTarget: { railId, layer, session: s.catalogSession + 1 },
    }));
  },
  removeCurtainRail: (railId) => {
    const { room, products, selectedId } = get();
    if (!room) return;
    let removedSelected = false;
    get().commit((s) => {
      if (!(s.curtainRails ?? []).some((r) => r.id === railId)) return s;
      // 57-D: the curtains on it go with it, in the same undo step.
      const hanging = new Set(curtainsOnRail(s, room, products, railId));
      removedSelected = selectedId !== null && hanging.has(selectedId);
      const items = hanging.size ? s.items.filter((i) => !hanging.has(i.id)) : s.items;
      const rails = (s.curtainRails ?? []).filter((r) => r.id !== railId);
      if (rails.length > 0) return { ...s, items, curtainRails: rails };
      const { curtainRails: _removed, ...rest } = s;
      return { ...rest, items };
    });
    if (removedSelected) set({ selectedId: null, selectedCompositionId: null });
  },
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
  setOpeningProduct: (openingId, product) => get().commit((s) => withOpeningProduct(s, openingId, product)),
  setOpeningProductQuiet: (openingId, product) =>
    set((s) => {
      const apply = (scene: SceneDocument) => withOpeningProduct(scene, openingId, product);
      return { scene: s.scene ? apply(s.scene) : s.scene, past: s.past.map(apply), future: s.future.map(apply) };
    }),
  fitOpeningProduct: (openingId, product, railPatch) => {
    const { room, products } = get();
    if (!room) return;
    get().commit((s) => fitOpeningScene(s, room, openingId, product, products, railPatch));
  },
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
      // CV2-20: the full beam wins over the legacy half-angle, so writing it removes `angle` (14.7). A beam the product would ignore
      // (spec 6.5: not one of its beam options) is not written and the legacy `angle` stays, so the stored look keeps rendering.
      if (patch.beam === null) delete next.beam;
      else if (patch.beam !== undefined && Number.isFinite(patch.beam)) {
        const beam = Math.max(10, Math.min(150, patch.beam));
        const beamSpec = lightSpecOf(scene.items.find((candidate) => candidate.id === itemId)?.productId ?? '');
        // The beam the toolbar and chips already SHOW for a legacy spot (twice its half-angle) is not an edit: nothing is written.
        const shownLegacy = current?.beam === undefined && beam === Math.min(150, 2 * (current?.angle ?? 50));
        if (!shownLegacy && (beamSpec === undefined || beamSpec.beamOptions.includes(beam))) {
          next.beam = beam;
          delete next.angle;
        }
      }
      if (patch.optic === null || patch.optic === 'CLEAR') delete next.optic;
      else if (patch.optic !== undefined) next.optic = patch.optic;
      // 54-B: a spot's depth into the ceiling slab; 0 clears it (flush, as before).
      const state = get();
      const item = scene.items.find((candidate) => candidate.id === itemId);
      const product = item ? effectiveProduct(item, state.products[item.productId]) : undefined;
      // S7-02 (Işık-2): profileId validated against the product's allowed profiles; writing clears stale beam/optic/angle.
      if (patch.profileId === null) {
        delete next.profileId;
        delete next.beam;
        delete next.optic;
        delete next.angle;
      } else if (patch.profileId !== undefined && product) {
        const lightType = resolveLightProfileType({
          fixtureType: product.fixtureType,
          categorySlug: product.categorySlug,
          recessShape: product.asset?.recessShape,
          productId: product.id,
          explicitLightType: product.lightSpec?.lightType,
        });
        if (allowedLightProfileIds(lightType).includes(patch.profileId)) {
          next.profileId = patch.profileId;
          delete next.beam;
          delete next.optic;
          delete next.angle;
        }
      }
      // CV2-04g: a recessed ceiling guest takes its depth from the product; the per-item value is ignored (and not stored).
      const productGuest = item && isCeilingRecessGuest(itemDims(item, dimsOf(state.products)));
      if (!productGuest && patch.recess !== undefined && item && product && Number.isFinite(patch.recess)) {
        const recess = Math.round(Math.max(0, Math.min(maxRecess({ ...product, anchor: item.anchor }), patch.recess)) * 1000) / 1000;
        if (recess > 0) next.recess = recess;
        else delete next.recess;
      }
      // A slider that is released, then blurred, reports the same value twice: the second is no edit.
      const unchanged = current
        ? current.on === next.on &&
          current.intensity === next.intensity &&
          current.colorTemp === next.colorTemp &&
          current.angle === next.angle &&
          current.beam === next.beam &&
          current.optic === next.optic &&
          current.recess === next.recess &&
          current.profileId === next.profileId
        : next.on &&
          next.intensity === 1 &&
          next.colorTemp === undefined &&
          next.angle === undefined &&
          next.beam === undefined &&
          next.optic === undefined &&
          next.recess === undefined &&
          next.profileId === undefined;
      if (unchanged) return scene;
      const lighting = {
        ...scene.lighting,
        fixtures: [...fixtures.filter((fixture) => fixture.itemId !== itemId), next],
      };
      // The spot's own height follows its recess in the same step (one undo entry).
      const y =
        !productGuest && item && product && state.room && (current?.recess ?? 0) !== (next.recess ?? 0)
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
  setAllFixturesOn: (on) =>
    get().commit((scene) => {
      const { products } = get();
      const ids = scene.items
        .filter((item) => {
          const fixtureType = products[item.productId]?.fixtureType;
          // CV2-16c2: default spots held off by the default-spots switch are that switch's, not "all lamps".
          if (scene.lighting.defaultSpotsOn === false && isDefaultSpot(scene, item)) return false;
          return fixtureType !== undefined && fixtureType !== 'NONE';
        })
        .map((item) => item.id);
      const fixtures = scene.lighting.fixtures ?? [];
      const isOn = (id: string) => fixtures.find((fixture) => fixture.itemId === id)?.on ?? true;
      const changing = ids.filter((id) => isOn(id) !== on);
      if (changing.length === 0) return scene;
      const touched = new Set(changing);
      const next = [
        ...fixtures.filter((fixture) => !touched.has(fixture.itemId)),
        ...changing.map((id) => {
          const current = fixtures.find((fixture) => fixture.itemId === id);
          return { itemId: id, intensity: 1, ...current, on };
        }),
      ];
      return { ...scene, lighting: { ...scene.lighting, fixtures: next } };
    }),
  addDefaultSpots: (product, points) => {
    const { room, scene } = get();
    if (!room || !scene) return 0;
    const items = defaultSpotItems(room, scene, get().products, product, points);
    if (items.length === 0) return 0;
    get().addProducts([product]);
    get().commit((s) => withDefaultSpots(s, items, room));
    return items.length;
  },
  applyNewRoomDefaults: ({ wall, floor, spots }) => {
    const { room, scene } = get();
    if (!room || !scene) return { wall: false, floor: false, spots: 0 };
    // CV2-19 C: only the untouched built-ins are replaced: a ref with a product, another key or per-wall overrides is left alone.
    const wallRef: MaterialRef | null =
      wall && scene.walls.length === 0 && !scene.defaultWall.productId && scene.defaultWall.colorHex === undefined && scene.defaultWall.key === BUILTIN_WALL_KEY
        ? { key: BUILTIN_WALL_KEY, productId: wall.id }
        : null;
    const floorRef: MaterialRef | null =
      floor && !scene.floor.productId && scene.floor.colorHex === undefined && scene.floor.key === BUILTIN_FLOOR_KEY ? { key: BUILTIN_FLOOR_KEY, productId: floor.id } : null;
    const items = spots ? defaultSpotItems(room, scene, get().products, spots.product, spots.points) : [];
    if (!wallRef && !floorRef && items.length === 0) return { wall: false, floor: false, spots: 0 };
    get().addProducts([...(wallRef && wall ? [wall] : []), ...(floorRef && floor ? [floor] : []), ...(items.length > 0 && spots ? [spots.product] : [])]);
    // ONE commit, so one undo step reverts the wall, the floor and the spots together.
    get().commit((s) => {
      let next = s;
      if (wallRef) next = { ...next, defaultWall: wallRef, walls: [] };
      if (floorRef) next = { ...next, floor: floorRef };
      return items.length > 0 ? withDefaultSpots(next, items, room) : next;
    });
    return { wall: !!wallRef, floor: !!floorRef, spots: items.length };
  },
  restoreBuiltinSurfaces: (target) => {
    const { scene } = get();
    if (!scene) return false;
    const stale = (ref: MaterialRef | undefined) => !!ref?.productId && NEW_ROOM_SURFACE_PRODUCT_IDS.includes(ref.productId);
    const floor = target === 'FLOOR' && stale(scene.floor);
    const wall = target === 'WALL' && (stale(scene.defaultWall) || scene.walls.some((w) => stale(w.material)));
    if (!floor && !wall) return false;
    const next: SceneDocument = {
      ...scene,
      floor: floor ? { key: BUILTIN_FLOOR_KEY } : scene.floor,
      defaultWall: wall && stale(scene.defaultWall) ? { key: BUILTIN_WALL_KEY } : scene.defaultWall,
      walls: wall ? scene.walls.map((w) => (stale(w.material) ? { ...w, material: { key: BUILTIN_WALL_KEY } } : w)) : scene.walls,
    };
    // Outside history: the stale refs are repaired in place and the scene stays dirty for the retry (a repair is not an edit to undo).
    set({ scene: next, dirty: true, lastChangeAt: Date.now() });
    return true;
  },
  setDefaultSpotsOn: (on) =>
    get().commit((s) => {
      const spots = new Set(s.items.filter((item) => isDefaultSpot(s, item)).map((item) => item.id));
      if (spots.size === 0) return s;
      // Switching on also clears a default spot's own "off", so "on" means every default spot shines (one commit).
      const ownOff = on && (s.lighting.fixtures ?? []).some((f) => spots.has(f.itemId) && f.on === false);
      if ((s.lighting.defaultSpotsOn ?? true) === on && !ownOff) return s;
      return {
        ...s,
        lighting: {
          ...s.lighting,
          defaultSpotsOn: on,
          ...(ownOff
            ? { fixtures: s.lighting.fixtures!.map((f) => (spots.has(f.itemId) && f.on === false ? { ...f, on: true } : f)) }
            : {}),
        },
      };
    }),
  setBuiltInLedOn: (on) =>
    get().commit((s) => {
      if ((s.lighting.builtInLedOn ?? true) === on) return s;
      const { builtInLedOn: _flag, ...lighting } = s.lighting;
      return { ...s, lighting: on ? lighting : { ...lighting, builtInLedOn: false } };
    }),
  setCapturedLightsOn: (on) =>
    get().commit((s) => {
      if ((s.lighting.capturedLightsOn ?? true) === on) return s;
      const { capturedLightsOn: _flag, ...lighting } = s.lighting;
      return { ...s, lighting: on ? lighting : { ...lighting, capturedLightsOn: false } };
    }),
  setCapturedLightOn: (objectId, on) =>
    get().commit((s) => {
      const id = capturedLightId(objectId);
      const fixtures = s.lighting.fixtures ?? [];
      const current = fixtures.find((f) => f.itemId === id);
      if ((current?.on ?? true) === on) return s;
      const next = { itemId: id, intensity: 1, ...current, on };
      return { ...s, lighting: { ...s.lighting, fixtures: [...fixtures.filter((f) => f.itemId !== id), next] } };
    }),
  removeDefaultSpots: () => {
    const scene = get().scene;
    if (!scene) return;
    const ids = scene.items.filter((item) => isDefaultSpot(scene, item)).map((item) => item.id);
    if (!ids.length) return;
    const removed = new Set(ids);
    get().commit((s) => ({
      ...s,
      items: s.items.filter((item) => !removed.has(item.id)),
      lighting: {
        ...s.lighting,
        ...(s.lighting.fixtureItemId && removed.has(s.lighting.fixtureItemId) ? { fixtureItemId: null } : {}),
        ...(s.lighting.fixtures ? { fixtures: s.lighting.fixtures.filter((f) => !removed.has(f.itemId)) } : {}),
        ...pruneDefaultSpotIds(s.lighting, removed),
      },
    }));
    const { selectedId, hoveredItemId } = get();
    if (selectedId && removed.has(selectedId)) set({ selectedId: null, selectedCompositionId: null });
    if (hoveredItemId && removed.has(hoveredItemId)) set({ hoveredItemId: null });
  },
  undo: () => {
    // 05a1b review mn3/n2: never during a run drag (the drop would turn the undo into a new step).
    if (get().runDrag) return;
    // m6: a pending chain of stepper presses is one step of its own; it is committed first (mn2: a failure stops here).
    if (!get().flushRunSteps().ok) return;
    const { past, scene, room, products } = get();
    const snapshot = past[past.length - 1];
    if (!snapshot || !scene || !room) return;
    // S1-01 D2: saved cameras are not part of the history; undoing a sofa move keeps the camera saved after it.
    const prev = withCurrentCameras(snapshot, scene);
    set({
      scene: prev,
      capturedNotice: null,
      ...(clearedByHistory(get().placementNotice) ? { placementNotice: null } : {}),
      ...keptSelection(get(), room, prev),
      surfacePick: null,
      placementChoice: null,
      placementPick: null,
      past: past.slice(0, -1),
      future: [scene, ...get().future].slice(0, UNDO_DEPTH),
      dirty: differsFromSaved(get().savedContent, prev, get().name),
      lastChangeAt: Date.now(),
      validation: validateEditorScene(room, prev, products, get().validationBaseline, get().surfaceValidationBaseline, get().customFurnitureBaseline),
    });
  },
  redo: () => {
    if (get().runDrag) return;
    if (!get().flushRunSteps().ok) return;
    const { future, scene, room, products } = get();
    const snapshot = future[0];
    if (!snapshot || !scene || !room) return;
    const next = withCurrentCameras(snapshot, scene); // S1-01 D2
    set({
      scene: next,
      capturedNotice: null,
      ...(clearedByHistory(get().placementNotice) ? { placementNotice: null } : {}),
      ...keptSelection(get(), room, next),
      surfacePick: null,
      placementChoice: null,
      placementPick: null,
      future: future.slice(1),
      past: [...get().past, scene].slice(-UNDO_DEPTH),
      dirty: differsFromSaved(get().savedContent, next, get().name),
      lastChangeAt: Date.now(),
      validation: validateEditorScene(room, next, products, get().validationBaseline, get().surfaceValidationBaseline, get().customFurnitureBaseline),
    });
  },
  markSaved: (version, savedScene, sent, forDesignId) =>
    set((s) => {
      if (forDesignId !== undefined && s.designId !== forDesignId) return s;
      // The server compares the next save with what it stored now, so the editor does too.
      const validationBaseline = previousAnchorsOf(savedScene ?? s.scene ?? { items: [] });
      const surfaceValidationBaseline = savedScene ? previousSurfaceBindingsOf(savedScene) : s.surfaceValidationBaseline;
      const customFurnitureBaseline = savedScene ? editorFurnitureBaseline(savedScene, s.templates) : s.customFurnitureBaseline;
      // MOD-3b §3.1: refreshed with the others, so a group saved now is "unchanged" for the next save.
      const modularBaseline =
        savedScene && s.room ? modularBaselineFor(savedScene, s.room, s.modularCatalog, s.modularVisibleProductIds) : s.modularBaseline;
      return {
        version,
        // Anything changed since the request left (a move, a replace, the name) is not on the server yet.
        dirty: sent ? s.scene !== sent.scene || s.name !== sent.name : false,
        savedContent: sent ?? (s.scene ? { scene: s.scene, name: s.name } : null),
        lastSavedAt: Date.now(),
        validationBaseline,
        surfaceValidationBaseline,
        customFurnitureBaseline,
        modularBaseline,
        designZonesBaseline: savedScene ? savedScene.designZones : s.designZonesBaseline,
        validation:
          s.room && s.scene
            ? validateEditorScene(s.room, s.scene, s.products, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline, {
                previousDesignZones: (savedScene ? savedScene.designZones : s.designZonesBaseline) ?? [],
                modularContext: { catalog: s.modularCatalog, baseline: modularBaseline, visibleProductIds: s.modularVisibleProductIds },
              })
            : s.validation,
        issueBaselineSeq: s.issueBaselineSeq + 1,
      };
    }),
  adoptDesignVersion: (version) =>
    set((s) => (version === s.version + 1 ? { version, savedContent: null, dirty: true, lastChangeAt: Date.now() } : s)),
  takeExternalProducts: (products) => {
    const { products: known, scene, addProducts } = get();
    // A product that is only in the undo history is checked when an undo brings it back.
    const placed = new Set(scene?.items.map((i) => i.productId));
    const resized = products.some((p) => {
      const old = placed.has(p.id) && known[p.id];
      return old && (old.width !== p.width || old.depth !== p.depth || old.height !== p.height || old.categorySlug !== p.categorySlug || old.anchorType !== p.anchorType);
    });
    addProducts(products);
    if (!resized) return;
    set((s) =>
      s.room && s.scene && !s.dragging
        ? { validation: validateEditorScene(s.room, s.scene, s.products, s.validationBaseline, s.surfaceValidationBaseline, s.customFurnitureBaseline) }
        : {},
    );
  },
  refreshTableZones: () =>
    set((s) => {
      if (!s.room || !s.scene || s.dragging) return {};
      const validation = validateEditorScene(s.room, s.scene, s.products, s.validationBaseline, s.surfaceValidationBaseline, s.customFurnitureBaseline);
      const keys = (result: ValidationResult | null) => (result?.issues ?? []).map(issueNoticeKey).sort().join('\n');
      return keys(validation) === keys(s.validation) ? {} : { validation, issueBaselineSeq: s.issueBaselineSeq + 1 };
    }),
  // The idle autosave restarts on every edit, the name and undo/redo included (FR-DSN-11).
  setName: (name) => set({ name, dirty: true, lastChangeAt: Date.now() }),
  setRoom: (room, options) =>
    set((s) => {
      // Floor items follow the floor; spots and curtains follow the ceiling (task 43); wall items their wall
      // (CV2-12b); chandeliers keep their drop (task 61). One shared pipeline: `relevelForRoom` (CV3-03 §8.3–8.4: it
      // derives the run poses for the new room, carried from the pre-edit poses). Task 61 (S1): the room is not in
      // history, so the undo/redo entries are relevelled with the same rule.
      const relevel = (original: SceneDocument): SceneDocument =>
        relevelForRoom(s.room, room, original, s.products, { templates: s.templates, runPoses: s.customFurnitureBaseline.runPoses }, s.modularCatalog, options?.wallSpanRemap);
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
        // S9: a removed opening or a wall index past the new polygon is no longer selected or hovered.
        selectedShell: pruneShell(room, s.selectedShell),
        hoveredShell: pruneShell(room, s.hoveredShell),
        // Shrinking the polygon can remove the wall the elevation view was aimed at.
        elevationWall: Math.min(s.elevationWall, Math.max(0, room.floorPolygon.length - 1)),
        past: s.past.map(relevel),
        future: s.future.map(relevel),
        dirty: true,
        lastChangeAt: Date.now(),
        validation: scene
          ? validateEditorScene(room, scene, s.products, s.validationBaseline, s.surfaceValidationBaseline, s.customFurnitureBaseline)
          : s.validation,
        issueBaselineSeq: s.issueBaselineSeq + 1,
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
    if (!room || !wall || wall.width < 0.3 || wall.drop !== undefined) return null; // P3-2g-i: a hanging wall takes no openings
    const size = type === 'DOOR' ? DEFAULT_DOOR_SIZE : DEFAULT_WINDOW_SIZE;
    const width = Math.min(size.width, Math.max(0.3, wall.width - 0.1));
    // Junctions with other walls and columns are as off-limits as the wall's other openings.
    const taken = [
      ...structureOpeningsOf(room, structureId),
      // P3-2g-i R7: a hanging wall blocks a full wall's opening only when the opening reaches its underside.
      ...interiorWallJunctions(wall, room.structures ?? [], {
        top: size.sillHeight + size.height,
        ceilingHeight: room.ceilingHeight,
      }).map((j) => ({ offset: j.from, width: j.to - j.from })),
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
        selectedShell: pruneShell(withoutDraft, s.selectedShell),
        scene,
        past: s.past.map((entry) => moveOpeningFinishId(entry, draftId, null)),
        future: s.future.map((entry) => moveOpeningFinishId(entry, draftId, null)),
        ...(scene !== s.scene ? { dirty: true, lastChangeAt: Date.now() } : {}),
        validation: scene
          ? validateEditorScene(withoutDraft, scene, s.products, s.validationBaseline, s.surfaceValidationBaseline, s.customFurnitureBaseline)
          : s.validation,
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
    // CV2-16d0b: the finish is re-keyed first. `setRoom` reconciles the scene with the new room and drops any finish whose
    // opening id is not in it, which would otherwise be the draft's old id.
    set((s) => ({
      scene: s.scene ? moveOpeningFinishId(s.scene, draftOpeningId, confirmed.id) : null,
      past: s.past.map((entry) => moveOpeningFinishId(entry, draftOpeningId, confirmed.id)),
      future: s.future.map((entry) => moveOpeningFinishId(entry, draftOpeningId, confirmed.id)),
    }));
    get().setRoom(confirmedRoom);
    set((s) => ({
      draftOpeningId: null,
      validation: s.scene
        ? validateEditorScene(confirmedRoom, s.scene, s.products, s.validationBaseline, s.surfaceValidationBaseline, s.customFurnitureBaseline)
        : s.validation,
    }));
  },
  clearDraftOpening: () => set({ draftOpeningId: null }),
  setStructureDrafts: (structureDrafts) => set({ structureDrafts }),
  // 61-G (owner, reverses 58): a picked card always selects its door/window in 3D, like a canvas click. B3: letting go
  // of the card inside the open sheet lets go of the selection; the sheet's own unmount, after it closed, keeps it.
  setActiveOpening: (activeOpeningId) =>
    set((s) => {
      if (activeOpeningId) {
        const selection = sheetPickSelection(s, { kind: 'opening', id: activeOpeningId });
        if (selection && activeOpeningId === s.activeOpeningId && sameShell(s.selectedShell, selection)) return s;
        return selection ? { activeOpeningId, ...selectionPatch({ shell: selection }) } : { activeOpeningId };
      }
      if (s.selectedShell?.kind !== 'opening') return { activeOpeningId };
      return s.sheet === 'openings' ? { activeOpeningId, selectedShell: null } : { activeOpeningId };
    }),
  requestStructureMove: (id, structures) =>
    set({ structureMove: { id, structures }, structureDrafts: structures, structureMoveError: null }),
  finishStructureMove: (error = null) =>
    set({ structureMove: null, structureDrafts: null, structureMoveError: error }),
  // 61-G: as `setActiveOpening`, a picked structure card always selects its column / interior wall in 3D (a new,
  // unsaved draft is not in the room yet and selects nothing).
  setActiveStructure: (activeStructureId) =>
    set((s) => {
      if (activeStructureId) {
        const selection = sheetPickSelection(s, { kind: 'structure', id: activeStructureId });
        if (selection && activeStructureId === s.activeStructureId && sameShell(s.selectedShell, selection)) return s;
        return selection ? { activeStructureId, ...selectionPatch({ shell: selection }) } : { activeStructureId };
      }
      if (s.selectedShell?.kind !== 'structure') return { activeStructureId };
      return s.sheet === 'structures' ? { activeStructureId, selectedShell: null } : { activeStructureId };
    }),
  // ───────────── MOD-3b: modular groups (compositions) ─────────────
  compositionOf: (itemId) => compositionOfItem(get().scene, itemId),
  groupAccessOf: (itemId) => groupOfItem(itemId)?.access ?? null,
  setModularCatalogue: ({ catalog, visibleProductIds }) =>
    set((s) => {
      const merged = catalog ? new Map([...(s.modularCatalog ?? []), ...catalog]) : s.modularCatalog;
      const visible = visibleProductIds ?? s.modularVisibleProductIds;
      if (!s.room) return { modularCatalog: merged, modularVisibleProductIds: visible };
      const modularBaseline = modularBaselineFor(s.customFurnitureBaseline.saved ?? { ...(s.scene ?? { items: [] }), items: [], compositions: [] } as SceneDocument, s.room, merged, visible);
      return {
        modularCatalog: merged,
        modularVisibleProductIds: visible,
        modularBaseline,
        validation: s.scene
          ? validateEditorScene(s.room, s.scene, s.products, s.validationBaseline, s.surfaceValidationBaseline, s.customFurnitureBaseline, {
              modularContext: { catalog: merged, baseline: modularBaseline, visibleProductIds: visible },
            })
          : s.validation,
      };
    }),
  setModularEnabled: (modularEnabled) => set({ modularEnabled }),
  openModularSheet: (request) => {
    const s = get();
    if (s.readOnly || !s.scene) return false;
    if (!s.modularEnabled) {
      notifyGroup('editor.modular.disabled');
      return false;
    }
    if (request.mode === 'reconfigure') {
      const comp = (s.scene.compositions ?? []).find((c) => c.id === request.compositionId);
      const refusal = comp ? configureRefusal(groupAccess(s.scene, s.modularCatalog, comp, { enabled: s.modularEnabled }), s.modularEnabled) : CONFIGURE_GROUP;
      if (refusal) {
        notifyGroup(refusal);
        return false;
      }
    }
    // The configurator canvas is the only WebGL context while the sheet is open: end every gesture the viewport owns first.
    if (s.dragging) {
      get().cancelDrag();
      if (get().dragging) set({ dragging: false, dragPointerId: null, dragStartScene: null, ceilingDragProbe: null, surfaceDragSpots: [] });
    }
    if (s.surfacePick) get().cancelSurfacePick();
    if (s.wallPick) get().cancelWallPick();
    if (s.draftOpeningId) get().cancelOpeningDraft();
    if (s.structureMove) get().finishStructureMove();
    if (s.cameraMode === 'WALKTHROUGH') get().exitWalkthrough();
    // INS-00 §3.4a (R3 option b): the configurator hands back the pose from before inspect, and the camera mode comes back,
    // in the same `set` as the sheet, so the rig's modular subscriber (it skips when `previous.inspect` was set) and the
    // reconciler see a state with no inspect whatever order they run in.
    const inspectExit = s.inspect ? inspectClearPatch(s, s.inspect, true) : {};
    set({
      ...inspectExit,
      openingRemoveRequest: null,
      openingDeleteTarget: null,
      activeOpeningId: null,
      activeStructureId: null,
      modularSheet: request,
      sheet: null,
      replaceTarget: null,
      deleteTarget: null,
      hoveredItemId: null,
      hoveredShell: null,
      hoveredCapturedId: null,
      hoveredWall: null,
      hoveredHandle: null,
      toolbarPosition: null,
      orbiting: false,
      placementNotice: null,
      placementHint: null,
    });
    return true;
  },
  // A saved camera pose waits for the 3D rig to mount again; with none to consume it (the plan view) it is dropped.
  closeModularSheet: () =>
    set((s) => ({ modularSheet: null, ...(s.cameraMode === 'FLOOR_PLAN' || s.cameraMode === 'WALKTHROUGH' ? { pendingCameraPose: null } : {}) })),
  setPendingCameraPose: (pendingCameraPose) => set({ pendingCameraPose }),

  // ───────────── S1-01: saved cameras (outside undo, spec D2) ─────────────
  saveCamera: (name) => {
    const s = get();
    if (!s.scene) return { ok: false, reason: 'editor.cameras.missing' };
    if (!s.savedCamerasEnabled) return { ok: false, reason: 'editor.cameras.disabled' };
    if (!isSavedCameraMode(s.cameraMode)) return { ok: false, reason: 'editor.cameras.unavailableView' };
    if (s.inspect) return { ok: false, reason: 'editor.cameras.unavailableInspect' };
    const cameras = s.scene.cameras ?? [];
    const nameError = cameraNameError(cameras, name, null);
    if (nameError) return { ok: false, reason: nameError };
    if (cameras.length >= SAVED_CAMERAS_MAX) return { ok: false, reason: 'editor.cameras.limit', params: { max: SAVED_CAMERAS_MAX } };
    const live = readSavedCameraSource();
    // No rig, or the camera is still moving (a flight, a mode transition): the pose would not be the one on screen.
    if (!live || live.mode !== s.cameraMode) return { ok: false, reason: 'editor.cameras.busy' };
    const parsed = SavedCameraSchema.safeParse({
      id: newId(),
      name: name.trim(),
      mode: live.mode,
      position: live.position,
      // v1-7a: a corrected camera is stored exactly level, as the reading rule (`savedCameraPose`) expects it.
      target: live.verticalShift === undefined ? live.target : [live.target[0], live.position[1], live.target[2]],
      fov: live.fov,
      ...(live.verticalShift !== undefined ? { verticalShift: live.verticalShift } : {}),
      ...(live.mode === 'ELEVATION' && live.elevationWall !== undefined ? { elevationWall: live.elevationWall } : {}),
      ...(live.aspect !== undefined && live.aspect > 0 && live.aspect <= 10 ? { aspect: live.aspect } : {}),
    });
    if (!parsed.success) return { ok: false, reason: 'editor.cameras.invalid' };
    writeCameras(set, s.scene, [...cameras, parsed.data]);
    return { ok: true, value: parsed.data.id };
  },
  renameCamera: (id, name) => {
    const s = get();
    const cameras = s.scene?.cameras ?? [];
    const camera = cameras.find((c) => c.id === id);
    if (!s.scene || !camera) return { ok: false, reason: 'editor.cameras.missing' };
    if (!s.savedCamerasEnabled) return { ok: false, reason: 'editor.cameras.disabled' };
    const nameError = cameraNameError(cameras, name, id);
    if (nameError) return { ok: false, reason: nameError };
    const trimmed = name.trim();
    if (trimmed !== camera.name) writeCameras(set, s.scene, cameras.map((c) => (c.id === id ? { ...c, name: trimmed } : c)));
    return { ok: true, value: undefined };
  },
  deleteCamera: (id) => {
    const s = get();
    const cameras = s.scene?.cameras ?? [];
    if (!s.scene || !cameras.some((c) => c.id === id)) return { ok: false, reason: 'editor.cameras.missing' };
    writeCameras(set, s.scene, cameras.filter((c) => c.id !== id));
    return { ok: true, value: undefined };
  },
  restoreCamera: (id, options) => {
    const s = get();
    const camera = s.scene?.cameras?.find((c) => c.id === id);
    if (!camera || !s.room) return { ok: false, reason: 'editor.cameras.missing' };
    const wall = camera.mode === 'ELEVATION' ? (camera.elevationWall ?? 0) : null;
    if (wall !== null && wall >= s.room.floorPolygon.length) return { ok: false, reason: 'editor.cameras.wallMissing' };
    const pose: PendingCameraPose = savedCameraPose(camera);
    // One write: inspect ends (its return pose is dropped, a later mode switch must not fly there), the view (and wall) switch, and
    // the request the rig flies. Not `exitInspect`: that one is guarded and does nothing during an AI phase.
    set({
      ...(s.inspect ? { inspect: null } : {}),
      cameraMode: camera.mode,
      surfacePick: null,
      ...(wall !== null ? { elevationWall: wall } : {}),
      pendingCameraPose: null,
      cameraRestore: { pose, mode: camera.mode, elevationWall: wall, ...(options?.instant ? { instant: true as const } : {}), nonce: ++cameraRestoreNonce },
    });
    return { ok: true, value: undefined };
  },
  clearCameraRestore: (nonce) => set((s) => (s.cameraRestore?.nonce === nonce ? { cameraRestore: null } : s)),
  restoreView: ({ mode, elevationWall, pose }) =>
    set((s) => ({
      ...(s.inspect ? { inspect: null } : {}),
      cameraMode: mode,
      elevationWall,
      surfacePick: null,
      pendingCameraPose: null,
      cameraRestore: pose && isSavedCameraMode(mode)
        ? { pose: savedCameraPose({ mode, ...pose }), mode, elevationWall: mode === 'ELEVATION' ? elevationWall : null, instant: true as const, nonce: ++cameraRestoreNonce }
        : null,
      ...(mode === 'FLOOR_PLAN' ? planZoomState(s.planZoom) : {}),
    })),

  // ───────────── INS-00: product inspect mode ─────────────
  enterInspect: (itemId) => {
    const s = get();
    if (s.inspect) return false;
    const item = s.scene?.items.find((i) => i.id === itemId);
    if (!item || s.cameraMode === 'TOP_DOWN' || s.cameraMode === 'FLOOR_PLAN' || s.cameraMode === 'WALKTHROUGH') return false;
    const composition = compositionOfItem(s.scene, itemId);
    const next: InspectState = {
      itemId,
      kind: composition ? 'composition' : 'item',
      compositionId: composition?.id ?? null,
      returnPose: null,
      retargetedFrom: null,
      returnMode: s.cameraMode,
      // The rig's flight signal, nothing else: true once the inspect-owned switch to ORBIT has landed (at once from ORBIT).
      switched: s.cameraMode === 'ORBIT',
    };
    // Judged as the state the write below makes (ORBIT), so the switch itself is not read as a user's mode change.
    if (inspectExitReason({ ...s, cameraMode: 'ORBIT' }, next) !== null) return false;
    set({ inspect: next, cameraMode: 'ORBIT' });
    return true;
  },
  exitInspect: () => {
    const s = get();
    if (s.inspect) set(inspectClearPatch(s, s.inspect));
  },
  setInspectReturnPose: (returnPose) =>
    set((s) => (s.inspect ? { inspect: { ...s.inspect, returnPose } } : s)),
  markInspectSwitched: () =>
    set((s) => (s.inspect && !s.inspect.switched ? { inspect: { ...s.inspect, switched: true } } : s)),

  addComposition: (draft, system) => {
    const store = get();
    const { room, scene } = store;
    if (!room || !scene) return { ok: false, reason: 'NOT_FOUND' };
    if (!store.modularEnabled) return failGroup('editor.modular.disabled');
    // The ACTIVE system a new group needs may come from the public read (it is not in the design's stored catalogue).
    const catalog: ModularCatalog = system.entry
      ? new Map([...(store.modularCatalog ?? []), [system.systemId, system.entry]])
      : (store.modularCatalog ?? new Map());
    const entry = catalog.get(system.systemId);
    const rev = entry?.revisions.get(system.rev);
    if (!entry || !rev || entry.status !== 'ACTIVE' || entry.currentRev !== system.rev) return failGroup('editor.modular.unavailable');
    if ((scene.compositions?.length ?? 0) >= MODULAR_LIMITS.compositions) return failGroup('editor.modular.limitGroups');
    if (draft.modules.length > Math.min(MODULAR_LIMITS.maxModules, rev.rules.maxModules)) return failGroup('editor.modular.limitModules');
    const comp: Composition = { ...remintedDraft(draft), systemId: system.systemId, systemRev: system.rev };
    const bounds = compositionBounds(comp, rev);
    if (!bounds) return failGroup('editor.modular.layoutFailed');
    const products = { ...store.products, ...Object.fromEntries((system.products ?? []).map((p) => [p.id, p])) };
    // The members as items (poses are written by the layout below), then the free spot of the whole group.
    const synced = syncMemberProducts({ ...scene, items: scene.items }, comp, entry, assetVersionFrom(products));
    if (isSyncError(synced)) return failGroup(synced.error === 'unmapped' ? 'editor.modular.finishUnavailable' : 'editor.modular.productsMissing');
    const start = system.start ?? {
      x: (Math.min(...room.floorPolygon.map((p) => p[0])) + Math.max(...room.floorPolygon.map((p) => p[0]))) / 2,
      z: (Math.min(...room.floorPolygon.map((p) => p[1])) + Math.max(...room.floorPolygon.map((p) => p[1]))) / 2,
    };
    const dims = dimsOf(products);
    // MOD-9b (spec MOD-9 §8.3): a new STORAGE group stands with its back to the nearest wall that has room (clear of opening
    // frames and door swings); when no wall works, and for every sofa, today's free-spot placement unchanged. New groups only:
    // drop, move, nudge, rotate and remove-module never re-orient.
    const relayout = (target: Composition) =>
      relayoutGroup({ ...synced, compositions: [...(scene.compositions ?? []), target] }, room, rev, comp, target, { avoidStructures: 'nearest' });
    const oriented: { placed?: RelayoutResult } = {};
    if (entry.kind === 'STORAGE') {
      // MOD-9b review: each spot is judged again AFTER the clamp, whose wall snap may slide the group (up to 12 cm, into a
      // corner) into an opening frame or a door swing; such a spot is refused and the search goes on.
      const check = itemRoomChecker(room, synced, dims);
      const memberIds = comp.modules.map((m) => m.itemId);
      orientedStorageSpot(synced, room, comp, rev, dims, start, {
        accept: (spot) => {
          const attempt = relayout({ ...comp, position: spot.position, rotationY: spot.rotationY });
          if (!attempt.ok || check(attempt.scene, memberIds).some((i) => STORAGE_SKIP_CODES.has(i.code))) return false;
          oriented.placed = attempt;
          return true;
        },
      });
    }
    let placed = oriented.placed;
    if (!placed) {
      const spot = findCompositionSpot(scene, room, comp, rev, dims, start);
      if (!spot.ok) return failGroup('NO_SPACE', 'editor.duplicateNoSpace');
      placed = relayout({ ...comp, position: spot.position });
    }
    if (!placed.ok) return failGroup(placed.reason, placed.reason === 'outside' ? 'editor.modular.outside' : 'editor.modular.layoutFailed');
    // Any local catalogue BLOCK refuses BEFORE the quota check (the server does the same, MOD-1a security note).
    if (groupBlocks(room, placed.scene, products, comp.id, store, catalog).length) return failGroup('BLOCKED', 'editor.modular.blocked');
    const limit = store.placementLimit;
    if (limit === undefined) return { ok: false, reason: 'LIMIT_UNKNOWN' };
    // D2: the group counts as ONE placement (`countedPlacements` of the would-be scene).
    if (limit !== null && countedPlacements(placed.scene, room) > limit) return failGroup('QUOTA', 'editor.placementLimit');
    const before = store.scene;
    if (system.products?.length) get().addProducts([...system.products]);
    if (system.entry) set({ modularCatalog: catalog });
    extendVisible(placed.scene, comp.id);
    get().commit(() => placed.scene);
    if (get().scene === before) return { ok: false, reason: get().placementNotice ?? 'editor.modular.layoutFailed' };
    set({ ...selectionPatch({ item: comp.anchorItemId }, get().scene), capturedNotice: null, hoveredItemId: null });
    return { ok: true, value: comp.id };
  },

  previewReconfigure: (compositionId, draft) => {
    const plan = planReconfigure(compositionId, draft);
    return plan.ok ? { ok: true, value: { removedGuests: plan.guests.size } } : plan;
  },
  applyReconfigure: (compositionId, draft, options = {}) => {
    const plan = planReconfigure(compositionId, draft, options.products);
    if (!plan.ok) return failGroup(plan.reason);
    if (plan.guests.size && !options.confirmGuests) return { ok: false, reason: 'CONFIRM_GUESTS', guests: plan.guests.size };
    const before = get().scene;
    if (options.products?.length) get().addProducts([...options.products]);
    extendVisible(plan.scene, compositionId);
    get().commit(() => plan.scene);
    if (get().scene === before) return { ok: false, reason: get().placementNotice ?? 'editor.modular.layoutFailed' };
    const { selectedId, hoveredItemId } = get();
    // The group stays selected (on its anchor when the selected module went); the group id follows the new scene.
    const keep = selectedId && !plan.removed.has(selectedId) ? selectedId : plan.comp.anchorItemId;
    set({
      ...selectionPatch({ item: keep }, get().scene),
      ...(hoveredItemId && plan.removed.has(hoveredItemId) ? { hoveredItemId: null } : {}),
    });
    return { ok: true, value: { removedGuests: plan.guests.size } };
  },

  setMemberFinish: (itemId, finishKey, products) => {
    const group = groupOfItem(itemId);
    if (!group?.comp || !group.access) return failGroup(CONFIGURE_GROUP);
    const refusal = configureRefusal(group.access, get().modularEnabled);
    if (refusal || !group.access.entry) return failGroup(refusal ?? CONFIGURE_GROUP);
    const edited = setModuleFinish(group.comp, itemId, finishKey, group.access.entry.mapping);
    if (!edited.ok) return failGroup(edited.reason, 'editor.modular.finishUnavailable');
    return commitFinish(group.comp.id, edited.comp, group.access.entry, products);
  },
  setGroupFinish: (compositionId, finishKey, products) => {
    const { scene } = get();
    const comp = scene?.compositions?.find((c) => c.id === compositionId);
    if (!scene || !comp) return failGroup(CONFIGURE_GROUP);
    const access = groupAccess(scene, get().modularCatalog, comp, { enabled: get().modularEnabled });
    const refusal = configureRefusal(access, get().modularEnabled);
    if (refusal || !access.entry) return failGroup(refusal ?? CONFIGURE_GROUP);
    const swapped = swapFinish(comp, finishKey, access.entry.mapping);
    if (!swapped.ok) return failGroup(swapped.reason, 'editor.modular.finishUnavailable');
    return commitFinish(comp.id, swapped.comp, access.entry, products);
  },

  ungroupComposition: (compositionId) => {
    const { room, scene, placementLimit: limit } = get();
    const comp = scene?.compositions?.find((c) => c.id === compositionId);
    // A record-less group (members claiming a `compositionId` no record lists) can still be dispersed: that strips the claim.
    if (!room || !scene || (!comp && !scene.items.some((i) => i.compositionId === compositionId))) return { ok: false, reason: 'NOT_FOUND' };
    // D6: the members become loose items and count one by one; the plan limit is checked first (LIMIT_UNKNOWN refuses quietly).
    const after = withoutComposition(scene, compositionId);
    if (limit === undefined) return { ok: false, reason: 'LIMIT_UNKNOWN' };
    if (limit !== null && countedPlacements(after, room) > limit) return failGroup('QUOTA', 'editor.placementLimit');
    get().commit((s) => withoutComposition(s, compositionId));
    // The selected member stays selected as a loose item; its group is gone.
    if (get().selectedCompositionId === compositionId) set({ selectedCompositionId: null });
    return { ok: true, value: undefined };
  },
  removeComposition: (compositionId) => {
    const { scene } = get();
    const comp = scene?.compositions?.find((c) => c.id === compositionId);
    if (!scene || !comp) return { ok: false, reason: 'NOT_FOUND' };
    const removed = removedWithGuests(scene, comp.modules.map((m) => m.itemId));
    get().commit((s) => {
      const next = withoutItems(s, removed);
      const compositions = (s.compositions ?? []).filter((c) => c.id !== compositionId);
      const { compositions: _all, ...rest } = next;
      return compositions.length ? { ...rest, compositions } : rest;
    });
    const { selectedId, hoveredItemId } = get();
    if (selectedId && removed.has(selectedId)) set(selectionPatch(null));
    if (hoveredItemId && removed.has(hoveredItemId)) set({ hoveredItemId: null });
    return { ok: true, value: undefined };
  },
  removeModuleFromComposition: (itemId) => {
    const { room, scene } = get();
    const group = groupOfItem(itemId);
    if (!room || !scene || !group?.comp || !group.access) return failGroup(CONFIGURE_GROUP);
    // Removing a module changes the group's identity: it needs the flag and an ACTIVE system, like any other change.
    const refusal = configureRefusal(group.access, get().modularEnabled);
    if (refusal || !group.access.rev) return failGroup(refusal ?? CONFIGURE_GROUP);
    const rev = group.access.rev;
    const edited = removeModule(group.comp, rev, itemId);
    if (!edited.ok)
      return failGroup(
        edited.reason,
        edited.reason === 'last-module'
          ? // MOD-7 7b-3: the last seat cannot go while an ottoman remains (the configurator's wording).
            group.comp.modules.some(isFreeMember)
            ? 'configurator.reasons.last-module-free'
            : 'editor.modular.lastModule'
          : edited.reason === 'rechain' ? 'editor.modular.rechain' : 'editor.modular.layoutFailed',
      );
    const removed = removedWithGuests(scene, [itemId]);
    let failure: 'layout' | 'outside' | null = null;
    const before = scene;
    get().commit((s) => {
      // MOD-FIX-01 C: the survivors stay where they are (MOD-00 §4), so no wall snap; the clamp only keeps them inside.
      const result = relayoutGroup(withComposition(withoutItems(s, removed), edited.comp), room, rev, group.comp!, edited.comp, {
        snap: false,
      });
      if (!result.ok) {
        failure = result.reason;
        return s;
      }
      return result.scene;
    });
    if (failure) return failGroup(failure, failure === 'outside' ? 'editor.modular.outside' : 'editor.modular.layoutFailed');
    if (get().scene === before) return { ok: false, reason: get().placementNotice ?? 'editor.modular.layoutFailed' };
    const { selectedId, hoveredItemId } = get();
    // The group stays selected on its anchor when the removed module was the selected one.
    if (selectedId && removed.has(selectedId)) set(selectionPatch({ item: edited.comp.anchorItemId }, get().scene));
    if (hoveredItemId && removed.has(hoveredItemId)) set({ hoveredItemId: null });
    return { ok: true, value: undefined };
  },

  rotateCompositionBy: (degrees, compositionId) => {
    const id = compositionId ?? get().selectedCompositionId;
    if (id === null || !Number.isFinite(degrees)) return { ok: false, reason: 'NOT_FOUND' };
    const radians = (degrees * Math.PI) / 180;
    return rotateGroup({ compositionId: id }, radians);
  },
  nudgeComposition: (dx, dz, compositionId) => {
    const id = compositionId ?? get().selectedCompositionId;
    if (id === null || !Number.isFinite(dx) || !Number.isFinite(dz)) return { ok: false, reason: 'NOT_FOUND' };
    return transformGroup({ compositionId: id }, (comp, rev) => moveComposition(comp, rev, { dx, dz }), { avoid: true });
  },
};
  for (const [name, action] of Object.entries(state)) {
    if (typeof action !== 'function' || VIEWER_ACTIONS.has(name)) continue;
    Object.assign(state, {
      [name]: guardEditing(action, () => get().readOnly || (!AI_ACTIONS.has(name) && !AI_LOCK_EXEMPT.has(name) && get().aiPhase !== 'idle'), readOnlyFallback(name)),
    });
  }
  return state;
});

// Task 66-A: the "Üzerindekiler" list follows the selection (it is the host). When the selection stops being a host that
// has guests or can carry (a canvas tap, undo, a delete, a load) the list closes; `sheet === 'guests'` stays truthful.
useEditorStore.subscribe((s) => {
  // The return marker lives only while the catalogue it was set for is open on the host or the replaced guest.
  if (s.guestListReturn && (s.sheet !== 'catalog' || guestListReturnOf(s) === null))
    useEditorStore.setState({ guestListReturn: null });
  if (s.sheet !== 'guests') return;
  const host = s.scene?.items.find((i) => i.id === s.selectedId);
  if (s.scene && showsGuestList(s.scene, host, host && s.products[host.productId])) return;
  useEditorStore.setState({ sheet: null, guestMarkId: null });
});

// CV2-12c-2: an open chooser or wall pick ends when anything else takes the editor (a sheet, another pick, a mode, a design).
useEditorStore.subscribe((s, previous) => {
  if (!s.placementChoice && !s.placementPick) return;
  const takenOver =
    s.designId !== previous.designId ||
    (s.sheet !== null && s.sheet !== previous.sheet) ||
    s.wallPick || s.surfacePick || s.modularSheet || s.presenting || s.readOnly ||
    s.cameraMode === 'WALKTHROUGH' || s.aiPhase !== 'idle' ||
    // Walls are picked in 3D only (the chooser itself may be open over a plan view).
    (s.placementPick !== null && (s.cameraMode === 'FLOOR_PLAN' || s.cameraMode === 'TOP_DOWN'));
  if (takenOver) useEditorStore.setState({ placementChoice: null, placementPick: null });
});

/**
 * B3 + MOD-3b: the one way the canvas selection changes (`baseSelectionPatch`), plus the group of a selected member
 * (`selectedCompositionId`). `scene` is the scene the selection refers to (default: the store's current one); the group id is
 * null for anything but an item that is a listed member of a group, so it is cleared whenever the group is gone.
 */
function selectionPatch(
  selection: Parameters<typeof baseSelectionPatch>[0],
  scene?: SceneDocument | null,
): SelectionFields & { selectedCompositionId: string | null } {
  const item = selection && 'item' in selection ? selection.item : null;
  const target = scene === undefined ? useEditorStore.getState().scene : scene;
  return { ...baseSelectionPatch(selection), selectedCompositionId: item ? (compositionOfItem(target, item)?.id ?? null) : null };
}

/** How many finish fields (surfaces, openings, baseboard, light mode) differ between two scenes; for the "applied" line. */
function countFinishChanges(before: SceneDocument, after: SceneDocument): number {
  const differs = (a: unknown, b: unknown) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
  let count = 0;
  if (differs(before.floor, after.floor)) count++;
  if (differs(before.ceiling, after.ceiling)) count++;
  if (differs(before.defaultWall, after.defaultWall)) count++;
  const wallIndexes = new Set([...before.walls, ...after.walls].map((w) => w.wallIndex));
  for (const index of wallIndexes)
    if (differs(before.walls.find((w) => w.wallIndex === index), after.walls.find((w) => w.wallIndex === index))) count++;
  const openingIds = new Set([...before.openings, ...after.openings].map((o) => o.openingId));
  for (const id of openingIds)
    if (differs(before.openings.find((o) => o.openingId === id), after.openings.find((o) => o.openingId === id))) count++;
  if (differs(before.baseboard, after.baseboard)) count++;
  if (before.lighting.preset !== after.lighting.preset) count++;
  return count;
}

/** B3: after undo/redo the selection stays on what still exists in that scene, else it is cleared. */
function keptSelection(
  s: Pick<EditorState, 'selectedId' | 'selectedCapturedId' | 'selectedShell'>,
  room: RoomDocument,
  scene: SceneDocument,
) {
  if (s.selectedId)
    return selectionPatch(scene.items.some((item) => item.id === s.selectedId) ? { item: s.selectedId } : null, scene);
  if (s.selectedCapturedId)
    return selectionPatch(
      effectiveCapturedObjects(room, scene).some((o) => o.id === s.selectedCapturedId && o.visible)
        ? { captured: s.selectedCapturedId }
        : null,
      scene,
    );
  return selectionPatch(s.selectedShell ? { shell: s.selectedShell } : null, scene);
}

function normalizeAngle(a: number): number {
  const twoPi = Math.PI * 2;
  return ((a % twoPi) + twoPi) % twoPi;
}

/** CV3-05a §5.1 (M6): a save is skipped in a read-only editor, without a scene, and while a drag is in progress. */
export const saveSkipped = (s: Pick<EditorState, 'readOnly' | 'scene' | 'designId' | 'dragging'>): boolean =>
  s.readOnly || !s.scene || !s.designId || s.dragging;

export const selectSelectedItem = (s: EditorState) =>
  s.scene?.items.find((i) => i.id === s.selectedId) ?? null;

installInspectReconciler(useEditorStore);

import type { CaptureRoomBody } from '@keyif/api-client';
import type { Classification } from '@keyif/scene-engine';
import type { AnchorType, Vec2, Vec3 } from '@keyif/scene-schema';
import type { FloorCandidates } from './floorCandidates';

/** RoomPlan matrix: 16 column-major values, translation in indices 12–14. */
export type CaptureTransform = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
export interface CaptureElement {
  colorHex?: string;
  identifier: string;
  parentIdentifier?: string;
  transform: CaptureTransform;
  dimensions: Vec3;
}
export interface CaptureResultV1 {
  version: 1;
  walls: CaptureElement[];
  doors: (CaptureElement & { isOpen?: boolean })[];
  windows: CaptureElement[];
  openings: CaptureElement[];
  objects: (CaptureElement & { category: string })[];
  floors: { transform: CaptureTransform; polygonCorners: Vec3[] }[];
}
export type Confidence = 'low' | 'medium' | 'high';
export type CaptureEdge = 'top' | 'right' | 'bottom' | 'left';
export type CaptureSectionLabel =
  'livingRoom' | 'bedroom' | 'bathroom' | 'kitchen' | 'diningRoom' | 'unidentified';
export interface CaptureCurve {
  /** Centre in the surface's local plane, in metres. */
  centerX: number;
  centerY: number;
  /** Radius in metres. */
  radius: number;
  /** Angles in radians. */
  startAngle: number;
  endAngle: number;
}
export type CaptureAttributes = {
  chairType?: 'dining' | 'stool' | 'swivel' | 'unidentified';
  chairLegType?: 'four' | 'star' | 'unidentified';
  chairArmType?: 'existing' | 'missing';
  chairBackType?: 'existing' | 'missing';
  sofaType?: 'rectangular' | 'lShaped' | 'lShapedExtension' | 'singleSeat' | 'unidentified';
  tableType?: 'coffee' | 'dining' | 'unidentified';
  tableShapeType?: 'rectangular' | 'circularElliptic' | 'lShaped' | 'unidentified';
  storageType?: 'cabinet' | 'shelf';
};
export type CaptureInstruction =
  'moveCloseToWall' | 'moveAwayFromWall' | 'slowDown' | 'turnOnLight' | 'lowTexture';
export interface CaptureSession {
  durationSeconds: number;
  instructions: Partial<Record<CaptureInstruction, { transitions: number; seconds: number }>>;
}
export interface CaptureSurfaceV2 extends CaptureElement {
  confidence: Confidence;
  story: number;
  completedEdges: CaptureEdge[];
  polygonCorners?: Vec3[];
  curve?: CaptureCurve;
}
export interface CaptureMark {
  colorHex?: string;
  key: string;
  anchor: AnchorType;
  surface: 'wall' | 'floor' | 'ceiling';
  position: [number, number, number];
  surfaceId?: string;
  method: 'capturedRoom' | 'arRaycast' | 'detector';
  reseated: boolean;
  arDeltaCm?: number;
  /** Absent in M8-19 payloads, which are manual. */
  origin?: 'manual' | 'detected';
  /** Detected only: the fused cluster's upright size in metres (width, height; depth for flat keys). */
  size?: [number, number];
  score?: number;
  n?: number;
  /** Detected only: the mean horizontal viewing direction (x, z) in world space. */
  view?: [number, number];
  /** Detected only: the on-device cluster's stable id (a UUID); the saved object's `sourceId` is `det:<clusterId>`. */
  clusterId?: string;
  /** Detected only (M9-1d A1c): `low` when the point lies inside (`roomPlan`) or within 0.15 m of (`roomPlanEdge`) a live RoomPlan box. */
  tier?: 'low';
  overlap?: 'roomPlan' | 'roomPlanEdge';
}
export interface ManualMarkMeta {
  manual?: true;
  method?: CaptureMark['method'];
  reseated?: boolean;
}
/** One straight boundary piece of a floor region against a lower level (LV-2 §4.1). Processed RoomPlan frame, metres. */
export interface CaptureFloorEdge {
  a: Vec2;
  b: Vec2;
  rms: number;
  observed: number;
  riser: number;
  toElevation: number;
  /** LV-2 Rev 6/8: how each end ended. Absent on older blocks. */
  endKinds?: [CaptureFloorEndKind, CaptureFloorEndKind];
  /** LV-2 Rev 8: the main edge was refit to a room axis. */
  snapped?: boolean;
  /** LV-2 Rev 8: per end, ordered as `endKinds`: the face an `obstacle` end stops on (`[a, b]`, processed frame), else null. Absent: no obstacle ends. */
  obstacleFaces?: ([Vec2, Vec2] | null)[];
  /** LV-2 Rev 8: per end, ordered as `endKinds`: what the obstacle is, else null. */
  obstacleTypes?: (CaptureObstacleType | null)[];
}
export type CaptureObstacleType = 'wall' | 'stairs' | 'column';
export type CaptureFloorEndKind = 'observed' | 'wall' | 'obstacle' | 'stopped';
export interface CaptureFloorRegion {
  /** Above the base (negative: below), m. */
  elevation: number;
  mad: number;
  polygon: Vec2[];
  holes: Vec2[][];
  area: number;
  samples: number;
  coverage: number;
  edges: CaptureFloorEdge[];
  wallContact: number;
  objectOverlap: number;
  floorBeneath: number;
  reachable: boolean;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}
/** LV-2 §4.1: the measured floor levels of a scan. Elevations are relative to the base (`baseOffset` from RoomPlan's floor). */
export interface CaptureFloorLevels {
  /** Extractor family and revision, e.g. `lv2-1`; an unknown family is ignored. */
  analysis: string;
  baseOffset: number;
  noiseMad: number;
  coverage: number;
  unplaced: boolean;
  levels: { elevation: number; mad: number; area: number }[];
  regions: CaptureFloorRegion[];
  ramps: { polygon: Vec2[]; low: number; high: number }[];
  belowResolution: number;
  unknown: Vec2[][];
  boxChecks: { centre: Vec2; height: number; observed: number; elevation: number | null; spread: number | null }[];
}
/** LV-2 §4: the optional `architecture` block of a v2 result. Memory/raw scan only; never uploaded. */
export interface CaptureArchitecture {
  /** An unknown version: the whole block is ignored by the normalizer. */
  version: 1;
  frame: 'processed';
  sampling: { cell: number; stride: number; frames: number; seconds: number; reducedRateSeconds: number; segments: number; cellCapHit: boolean };
  alignment: {
    applied: 'live' | 'processed' | 'none';
    wallPeak: number;
    wallMad: number;
    matchedFraction: number;
    degenerate: boolean;
    floorY: number;
    floorYSession: number;
    liveToProcessedDy: number;
    floorDelta: number | null;
  };
  floor?: CaptureFloorLevels;
  /** LV-5a / LV-5b / LV-5d: not read here. */
  ceiling?: unknown;
  /** LV-6: not read here. */
  stairs?: unknown;
}
export interface CaptureResultV2 {
  version: 2;
  story: number;
  sections: { label: CaptureSectionLabel; center: Vec3; story: number }[];
  walls: CaptureSurfaceV2[];
  doors: (CaptureSurfaceV2 & { isOpen?: boolean })[];
  windows: CaptureSurfaceV2[];
  openings: CaptureSurfaceV2[];
  objects: (CaptureElement & {
    category: string;
    confidence: Confidence;
    story: number;
    attributes?: CaptureAttributes;
  })[];
  floors: {
    transform: CaptureTransform;
    polygonCorners: Vec3[];
    confidence: Confidence;
    story: number;
  }[];
  session: CaptureSession;
  marks?: CaptureMark[];
  surfaceColors?: { floor?: string; ceiling?: string };
  /** M9-1f: raw "Masa/raf üstü" rows from the detector's surface lane (keys, counts, sizes and a room-local x/z per item; never a world or session coordinate). Validated by `normalizeSurfaceSuggestions`. */
  surfaceSuggestions?: unknown;
  /** LV-2: measured architecture (floor levels first). Optional; scans without it normalize exactly as before. */
  architecture?: CaptureArchitecture;
  /** Native DEBUG builds only; ignored by normalization. */
  probe?: CaptureProbe;
}
export type CaptureResult = CaptureResultV1 | CaptureResultV2;
export interface CapturedObjectMeta extends ManualMarkMeta {
  /** A DETECTOR box from the on-device detector (memory only). */
  detected?: true;
  /** Still a suggestion: left out of save, structure, level and counts until the user adds it. */
  suggested?: true;
  /** Detector items only: `low` (kept, listed apart once Part C2 lands) for an overlap with a RoomPlan box (M9-1d A1c). */
  tier?: 'high' | 'low';
  overlap?: 'roomPlan' | 'roomPlanEdge';
  classification?: Classification;
  sourceId?: string;
  confidence?: Confidence;
  attributes?: CaptureAttributes;
  story?: number;
  /** LV-3 §4: kept only when a floor re-base is possible (the base lies below RoomPlan's floor). The unclamped height the clamps started from. */
  rebase?: { rawY: number; y: number };
}
/**
 * The ARKit world -> room transform `normalizeCapture` applied: rotate x/z by `-rotation`, subtract (`minX`, `minZ`),
 * y minus `floorY`; every object's `rotationY` got `+ rotation`. GEN photo metadata carries it so the Mac maps camera
 * poses into room coordinates.
 */
export interface CaptureFrame {
  rotation: number;
  minX: number;
  minZ: number;
  floorY: number;
}
/**
 * One item of a surface-lane row: a cluster id (a UUID), its best score, observations and upright size in metres, and, when depth gave a
 * point, `at`: its x/z in the review plan's room-local frame (metres, whole centimetres; no height, never a session or absolute coordinate).
 * Memory and the raw scan only; never on the server.
 */
export interface SurfaceSuggestionItem {
  id: string;
  score: number;
  observations: number;
  size: [number, number];
  at?: [number, number];
}
/** One "Masa/raf üstü" row: a class with a count (exact, or approximate when depth was missing) and its items. Memory only. */
export interface SurfaceSuggestion {
  cls: string;
  key: string;
  count: number;
  approx: boolean;
  score: number;
  items: SurfaceSuggestionItem[];
}
export interface CaptureMeta {
  objects: CapturedObjectMeta[];
  /** `edgeTrimmed`: metres cut off its edge where it grazed another scanned type (local diagnostic, never uploaded). */
  openings: (ManualMarkMeta & { confidence?: Confidence; sourceIndices?: number[]; edgeTrimmed?: number; rebase?: { rawBase: number; rawHeight: number } })[];
  /** Scan indices aligned with local structure openings; never uploaded. */
  structureOpeningSources?: number[][];
  /** P3-2 §4.2: local = rotateY(p, rotation) − (minX, minZ); floorY is the raw floor height. Memory only. */
  frame?: CaptureFrame;
  /** M9-1f: the surface lane's rows, memory only (no room-document, API or schema field). Kept by every meta rebuild in the store. */
  surfaceSuggestions?: SurfaceSuggestion[];
  /** LV-3: the measured floor candidates; present only when the scan carries a usable `architecture.floor`. Memory only. */
  floor?: FloorCandidates;
}
export type CaptureRoomInput = Omit<CaptureRoomBody, 'name' | 'consent' | 'floorPolygon' | 'detectionSummary'> & {
  floorPolygon: Vec2[];
};

export type CaptureErrorCode =
  | 'NO_FLOOR'
  | 'TOO_COMPLEX'
  | 'INVALID_POLYGON'
  | 'INVALID_SCAN'
  | 'NO_WALLS'
  | 'UNSUPPORTED_VERSION';
export class CaptureNormalizationError extends Error {
  constructor(public readonly code: CaptureErrorCode) {
    super(code);
    this.name = 'CaptureNormalizationError';
  }
}
/**
 * P3-2f7d: why `normalizeCapture` did not import a RoomPlan opening. P3-2g-g: `OPEN_PLAN`, an opening on a mostly-open
 * line between two areas, which is not kept as a wall.
 */
export const DROP_REASONS = ['TOO_SMALL', 'TOO_LARGE', 'INVALID_SIZE', 'NO_WALL', 'OFF_WALL', 'COVERED', 'LIMIT', 'INTERIOR_WALL', 'OPEN_PLAN'] as const;
export type DropReason = (typeof DROP_REASONS)[number];
/**
 * P3-2g §4.8: why an opening on an interior (non-outline) RoomPlan wall could not be kept on that wall as an interior
 * wall (`INTERIOR_WALL` drops only; no UI). `API`: the server refused the interior walls and the room was saved without
 * them (§6.4).
 */
export const HOST_ISSUES = ['OUTSIDE', 'BLOCKS_OPENING', 'DOOR_SWING', 'SIZE', 'JUNCTION', 'FIT', 'OVERLAP', 'CURVED', 'HEIGHT', 'API'] as const;
export type HostIssue = (typeof HOST_ISSUES)[number];
export const DROPPED_OPENING_TYPES = ['DOOR', 'WINDOW', 'OPENING'] as const;
/** A RoomPlan opening that was not imported; `width` is null when RoomPlan's value is not finite. */
export interface DroppedOpening {
  type: (typeof DROPPED_OPENING_TYPES)[number]; width: number | null; reason: DropReason;
  /**
   * P3-2f7d diagnostics for NO_WALL / OFF_WALL (no UI): the opening centre's distance to the nearest floor edge (m, to
   * the cm), its angle to that edge (degrees, 0–90, rounded; absent without a direction), and whether its parent wall
   * lies on the floor polygon (null when RoomPlan gave no parent wall).
   */
  edgeDistance?: number; angle?: number; onBoundary?: boolean | null;
  /** P3-2g §4.8: for `INTERIOR_WALL`, which interior-wall rule failed. */
  hostIssue?: HostIssue;
}
/** The most items an `OPENINGS_DROPPED` warning (and a ledger room) keeps; the count stays the full number. */
export const MAX_DROPPED_ITEMS = 20;
export type CaptureWarning =
  | { code: 'MULTIPLE_FLOORS'; params: { count: number } }
  | { code: 'UNEVEN_FLOOR'; params: { differenceCm: number } }
  | { code: 'CEILING_CLAMPED'; params: { min: number; max: number } }
  | { code: 'AREA_CHANGED'; params: { percent: number } }
  | { code: 'OPENINGS_DROPPED'; params: { count: number; items?: DroppedOpening[] } }
  | { code: 'OPENINGS_MERGED'; params: { count: number } }
  /** P3-2g §4.8: openings kept on interior walls (scanned partitions saved as structures). */
  | { code: 'INTERIOR_OPENINGS'; params: { count: number } }
  /** P3-2g-g A5: interior walls kept (with or without openings). */
  | { code: 'INTERIOR_WALLS_FOUND'; params: { count: number } }
  /** P3-2g-g R7: plain interior walls left out at save because a door or window was moved into them. */
  | { code: 'INTERIOR_WALLS_REMOVED'; params: { count: number } }
  | { code: 'SILLS_CLAMPED'; params: { count: number } }
  | { code: 'MARKS_DROPPED'; params: { count: number } }
  | { code: 'DETECTED_DROPPED'; params: { count: number } }
  | { code: 'OBJECTS_DROPPED'; params: { count: number } };

/** Development-only setup; native Release ignores this option. */
export type CaptureProbeSetup =
  | 'off' | 'default' | 'customSession' | 'customSessionRerun' | 'customSessionMesh'
  /** LV-1 calibration capture, sampling stride 2, 3 or 4 (docs/tasks/mobile/LV-1-calibration-capture.md). */
  | 'level2' | 'level3' | 'level4';
export interface CaptureProbeConfiguration {
  seconds: number;
  available: boolean;
  worldTracking: boolean;
  frameSemantics: number;
  planeDetection: number;
  sceneReconstruction: number;
  videoWidth: number;
  videoHeight: number;
  videoFps: number;
}
export interface CaptureProbeSecond {
  second: number;
  durationSeconds: number;
  rateHz: number;
  /** 0 nominal, 1 fair, 2 serious, 3 critical. */
  thermal: number;
  sampled: number;
  dropped: number;
  nilFrames: number;
  duplicates: number;
  sceneDepth: number;
  smoothedSceneDepth: number;
  tracking: Record<'normal' | 'unavailable' | 'initializing' | 'excessiveMotion' |
    'insufficientFeatures' | 'relocalizing' | 'unknown', number>;
  slowSamples: number;
  maxProcessingMs: number;
  maxFrameGapMs: number;
  /** LV-0b live anchor counts (last 1 Hz read in this second); never vertex data. Absent in LV-0a-era files. */
  meshAnchors?: number;
  meshFaces?: number;
  planeAnchors?: number;
  planeFloor?: number;
  planeCeiling?: number;
  planeOther?: number;
  anchorReadMs?: number;
}
/** LV-0b: p50/p95/max of a duration in milliseconds. */
export interface CaptureProbeDurationStats { p50: number; p95: number; max: number }
/** LV-0b depth usefulness (channel B): 1-D world-Y histograms of high-confidence sceneDepth points; no depth values. */
export interface CaptureProbeDepth {
  available: boolean;
  framesUsed: number;
  pointsUsed: number;
  /** Frames skipped because the depth or confidence pixel format was not Float32 / OneComponent8. */
  skippedFormat: number;
  /** Median angle (degrees) of up-facing normals to +Y, 0.5 degree resolution. */
  normalAngleP50Deg: number;
  copyMs: CaptureProbeDurationStats;
  processMs: CaptureProbeDurationStats;
  /** 2 cm bins (centre Y, metres) with count >= 200, sorted, at most 60. */
  upHeights: { y: number; count: number }[];
  downHeights: { y: number; count: number }[];
  /** Per processed floor: heaviest up bin within +-10 cm of its Y, minus the floor Y (cm). */
  floorDeltaCm: number[];
  /** Up bins relative to the lowest processed floor (cm). */
  upLevelsCm: { cm: number; count: number }[];
  /** Down bins relative to the highest substantial down bin, the main ceiling (cm); a ceiling step reads negative. */
  downLevelsCm: { cm: number; count: number }[];
}
/** LV-0b final ARMeshAnchor snapshot (channel A): counts and 1-D area-weighted world-Y histograms only. */
export interface CaptureProbeMesh {
  available: boolean;
  /** True when a mesh anchor reduction took more than 2 s; the totals then cover the finished anchors only. */
  timedOut: boolean;
  anchors: number;
  faces: number;
  vertices: number;
  bytes: number;
  copyMs: number;
  processMs: number;
  footprintBeforeMb: number;
  footprintPeakMb: number;
  footprintAfterMb: number;
  classificationAvailable: boolean;
  /** Face count per ARMeshClassification raw value 0-7 (eight zeros without classification). */
  classes: number[];
  upFaces: number;
  downFaces: number;
  verticalFaces: number;
  /** 2 cm bins (centre Y, metres) with area >= 0.05 m2, sorted, at most 60. */
  upHeights: { y: number; areaM2: number }[];
  downHeights: { y: number; areaM2: number }[];
  floorDeltaCm: number[];
  upLevelsCm: { cm: number; areaM2: number }[];
}
/** LV-1 summary as JS receives it (numbers and booleans only; nested shape documented in the LV-1 spec §3.4). */
export interface CaptureProbeLevel {
  version: number;
  available: boolean;
  stride?: number;
  interrupted?: boolean;
  /** LV-1c: kept cells with a mixed up or down side (two heights in one cell); 0 when the grid was dropped. */
  mixedCells?: number;
  /** LV-1c: cells with at least five slope-class samples (down-facing, 15-75 degrees of tilt). */
  slopeCells?: number;
  /** LV-1c: the per-cell sparse sections (mixed heights, slope) were emptied to fit the 4 MB cap; `mixedCells` is then 0. */
  gridSectionsDropped?: boolean;
  registration?: Record<string, unknown>;
  coverage?: Record<string, unknown>;
  [key: string]: unknown;
}
export interface CaptureProbe {
  /** DEBUG world-space floor evidence only; never part of review geometry or payload. */
  floors?: { y: number; area: number }[];
  /** 1 default, 2 injected session, 3 injected session + rerun, 4 injected session + mesh rerun. */
  setup: number;
  durationSeconds: number;
  configurations: CaptureProbeConfiguration[];
  rerun: {
    /**
     * 0 not requested, 1 ran, 2 missing configuration (old files only), 3 wrong configuration type, 4 mesh unsupported,
     * 5 configuration never readable (15 s), 6 scan ended before the re-run.
     */
    status: number;
    sceneDepthSupported: boolean;
    smoothedSceneDepthSupported: boolean;
    /** Seconds from probe start to the re-run decision. */
    delaySeconds?: number;
    /** Raw `sceneReconstruction` values before and as applied (union with RoomPlan's own bits). */
    sceneReconstructionBefore?: number;
    sceneReconstructionApplied?: number;
  };
  /** LV-0b; absent in LV-0a-era files. */
  depth?: CaptureProbeDepth;
  mesh?: CaptureProbeMesh;
  /**
   * LV-1, `level*` setups only: registration, histograms, cost and coverage numbers. The per-cell `grid` is kept only in
   * the raw scan on the phone and is stripped natively before the result reaches JS, so it never appears here.
   */
  level?: CaptureProbeLevel;
  seconds: CaptureProbeSecond[];
  pixelBuffer: { available: boolean; format: number; width: number; height: number };
  walls: {
    liveCount: number;
    processedCount: number;
    matchedByIdentifier: number;
    unmatchedLive: number;
    unmatchedProcessed: number;
    pairs: { byIdentifier: boolean; centroidCm: number; yawDegrees: number }[];
    medianCentroidCm: number;
    maxCentroidCm: number;
    medianYawDegrees: number;
    maxYawDegrees: number;
    fit: {
      available: boolean;
      yawDegrees: number;
      translationXCm: number;
      translationYCm: number;
      translationZCm: number;
      rmsCm: number;
    };
  };
  outcome: {
    started: boolean;
    processingSucceeded: boolean;
    instructionTransitions: number;
    deviceTooHot: boolean;
    errors: { seconds: number; code: number; roomPlanCode: number }[];
  };
}

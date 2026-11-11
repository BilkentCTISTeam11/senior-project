import type { CaptureRoomBody } from '@keyif/api-client';
import type { Classification } from '@keyif/scene-engine';
import type { AnchorType, Vec2, Vec3 } from '@keyif/scene-schema';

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
  openings: (ManualMarkMeta & { confidence?: Confidence })[];
  frame?: CaptureFrame;
  /** M9-1f: the surface lane's rows, memory only (no room-document, API or schema field). Kept by every meta rebuild in the store. */
  surfaceSuggestions?: SurfaceSuggestion[];
}
export type CaptureRoomInput = Omit<CaptureRoomBody, 'name' | 'consent' | 'floorPolygon'> & {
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
export type CaptureWarning =
  | { code: 'MULTIPLE_FLOORS'; params: { count: number } }
  | { code: 'UNEVEN_FLOOR'; params: { differenceCm: number } }
  | { code: 'CEILING_CLAMPED'; params: { min: number; max: number } }
  | { code: 'AREA_CHANGED'; params: { percent: number } }
  | { code: 'OPENINGS_DROPPED'; params: { count: number } }
  | { code: 'SILLS_CLAMPED'; params: { count: number } }
  | { code: 'MARKS_DROPPED'; params: { count: number } }
  | { code: 'DETECTED_DROPPED'; params: { count: number } }
  | { code: 'OBJECTS_DROPPED'; params: { count: number } };

/** Development-only setup; native Release ignores this option. */
export type CaptureProbeSetup = 'off' | 'default' | 'customSession' | 'customSessionRerun';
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
}
export interface CaptureProbe {
  /** DEBUG world-space floor evidence only; never part of review geometry or payload. */
  floors?: { y: number; area: number }[];
  /** 1 default, 2 injected session, 3 injected session + rerun. */
  setup: number;
  durationSeconds: number;
  configurations: CaptureProbeConfiguration[];
  rerun: {
    /** 0 not requested, 1 ran, 2 missing configuration, 3 wrong configuration type. */
    status: number;
    sceneDepthSupported: boolean;
    smoothedSceneDepthSupported: boolean;
  };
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

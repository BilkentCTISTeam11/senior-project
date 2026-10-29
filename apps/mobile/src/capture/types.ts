import type { CaptureRoomBody } from '@keyif/api-client';
import type { Vec2, Vec3 } from '@keyif/scene-schema';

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
export interface CaptureAttributes {
  chairType?: 'dining' | 'stool' | 'swivel' | 'unidentified';
  chairLegType?: 'four' | 'star' | 'unidentified';
  chairArmType?: 'existing' | 'missing';
  chairBackType?: 'existing' | 'missing';
  sofaType?: 'rectangular' | 'lShaped' | 'lShapedExtension' | 'singleSeat' | 'unidentified';
  tableType?: 'coffee' | 'dining' | 'unidentified';
  tableShapeType?: 'rectangular' | 'circularElliptic' | 'lShaped' | 'unidentified';
  storageType?: 'cabinet' | 'shelf';
}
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
}
export type CaptureResult = CaptureResultV1 | CaptureResultV2;
export interface CapturedObjectMeta {
  sourceId: string;
  confidence?: Confidence;
  attributes?: CaptureAttributes;
  story?: number;
}
export interface CaptureMeta {
  objects: CapturedObjectMeta[];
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
  | { code: 'OBJECTS_DROPPED'; params: { count: number } };

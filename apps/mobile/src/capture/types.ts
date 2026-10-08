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
export interface CaptureResult {
  version: 1;
  walls: CaptureElement[];
  doors: (CaptureElement & { isOpen?: boolean })[];
  windows: CaptureElement[];
  openings: CaptureElement[];
  objects: (CaptureElement & { category: string })[];
  floors: { transform: CaptureTransform; polygonCorners: Vec3[] }[];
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

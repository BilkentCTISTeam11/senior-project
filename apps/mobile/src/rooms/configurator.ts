import { ensureCounterClockwise, openingsOverlap, validateStructures, wallsOf } from '@keyif/scene-engine';
import type { CapabilityClass, RoomDocument, RoomOpening, RoomStructure, Vec2 } from '@keyif/scene-schema';
import type { CaptureRoomInput } from '../capture/types';

export const MAX_OPENINGS = 20;
export const SWINGS = ['INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'] as const;

/** Both decimal separators are accepted; grouping, units and partial numbers are rejected. */
export function parseLength(text: string, _locale: string): number {
  const value = text.trim();
  return /^\d+(?:[.,]\d*)?$/.test(value) ? Number(value.replace(',', '.')) : NaN;
}
export function formatLength(value: number, locale: string): string {
  return Number.isFinite(value) ? value.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
}
export const snapPoint = ([x, z]: Vec2): Vec2 => [Math.round(x * 10) / 10, Math.round(z * 10) / 10];
export function isClosePoint(points: Vec2[], point: Vec2): boolean {
  return points.length >= 3 && Math.hypot(point[0] - points[0]![0], point[1] - points[0]![1]) <= 0.3 + 1e-9;
}
export function addCorner(points: Vec2[], point: Vec2): { points: Vec2[]; closed: boolean } {
  const snapped = snapPoint(point);
  if (isClosePoint(points, snapped)) return { points: ensureCounterClockwise(points), closed: true };
  if (!snapped.every(Number.isFinite) || points.some(([x, z]) => x === snapped[0] && z === snapped[1])) return { points, closed: false };
  return { points: [...points, snapped], closed: false };
}
export function applyWallLength(points: Vec2[], edge: number, length: number): Vec2[] {
  const wall = wallsOf(points)[edge];
  if (!wall || wall.length === 0 || !Number.isFinite(length) || length < 0.1 || length > 30) return points;
  const next = points.map((point) => [...point] as Vec2);
  next[(edge + 1) % next.length] = [wall.start[0] + wall.dir[0] * length, wall.start[1] + wall.dir[1] * length];
  return next;
}
export const rectangle = (width: number, depth: number): Vec2[] => [[0, 0], [width, 0], [width, depth], [0, depth]];
export function defaultOpening(polygon: Vec2[], wallIndex: number, type: 'DOOR' | 'WINDOW', id: string): RoomOpening | null {
  const wall = wallsOf(polygon)[wallIndex];
  if (!wall) return null;
  const width = Math.min(type === 'DOOR' ? 0.9 : 1.2, Math.max(0, wall.length - 0.1));
  return { id, wallIndex, type, width, height: type === 'DOOR' ? 2.1 : 1.2, sillHeight: type === 'DOOR' ? 0 : 0.9,
    offset: Math.max(0, (wall.length - width) / 2), swing: type === 'DOOR' ? 'INWARD_LEFT' : 'NONE' };
}
/** Same fit/width checks as web save, plus the API's editable height and sill limits. */
export function validateOpenings(polygon: Vec2[], openings: RoomOpening[]): string[] {
  if (openings.length > MAX_OPENINGS) return openings.map((o) => o.id);
  const walls = wallsOf(polygon);
  return openings.filter((o) => {
    const wall = walls[o.wallIndex];
    return !wall || !Number.isInteger(o.wallIndex) || ![o.width, o.height, o.offset, o.sillHeight].every(Number.isFinite)
      || o.width < 0.3 || o.width > 6 || o.height < 0.3 || o.height > 6 || o.sillHeight < 0 || o.sillHeight > 3
      || o.offset < 0 || o.offset + o.width > wall.length + 1e-6
      || (o.type === 'DOOR' ? !SWINGS.includes(o.swing as typeof SWINGS[number]) : o.swing !== 'NONE');
  }).map((o) => o.id);
}

/** Match the API's millimetre-rounded polygon and shifted coordinates, not a rounded scalar length. */
export function capturedWalls(polygon: Vec2[]) {
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const points = polygon.map(([x, z]): Vec2 => [round(x), round(z)]);
  const minX = Math.min(...points.map(([x]) => x)), minZ = Math.min(...points.map(([, z]) => z));
  return wallsOf(points.map(([x, z]): Vec2 => [round(x - minX), round(z - minZ)]));
}

export interface CapturedOpeningIssue {
  index: number;
  /** `STRUCTURE` (P3-2g §6.2): a structure, such as a scanned interior wall, covers the opening or its door arc. */
  reason: 'WALL' | 'RANGE' | 'FIT' | 'SWING' | 'COUNT' | 'OVERLAP' | 'HEIGHT' | 'STRUCTURE';
  blocking: boolean;
}

/**
 * Capture accepts unknown door swing and passages; ceiling exceedance only warns. An overlap blocks (P3-2f0): the
 * API rejects it with `OPENING_OVERLAP`, using the same shared tolerance.
 */
export function validateCapturedOpenings(
  polygon: Vec2[], openings: CaptureRoomInput['openings'], ceilingHeight = Infinity,
): CapturedOpeningIssue[] {
  const walls = capturedWalls(polygon);
  const issues: CapturedOpeningIssue[] = [];
  const add = (index: number, reason: CapturedOpeningIssue['reason'], blocking = true) => {
    if (!issues.some((issue) => issue.index === index && issue.reason === reason)) issues.push({ index, reason, blocking });
  };
  openings.forEach((opening, index) => {
    const sill = opening.sillHeight ?? 0, swing = opening.swing ?? 'NONE';
    const wall = walls[opening.wallIndex];
    if (openings.length > MAX_OPENINGS) add(index, 'COUNT');
    if (!wall || !Number.isInteger(opening.wallIndex) || wall.length <= 0) add(index, 'WALL');
    if (![opening.width, opening.height, opening.offset, sill].every(Number.isFinite)
      || opening.width < 0.3 || opening.width > 6 || opening.height < 0.3 || opening.height > 6
      || sill < 0 || sill > 3 || opening.offset < 0 || !['DOOR', 'WINDOW', 'OPENING'].includes(opening.type)
      || (opening.type === 'OPENING' && sill !== 0)) add(index, 'RANGE');
    if (wall && opening.offset + opening.width > wall.length + 1e-6) add(index, 'FIT');
    if (opening.type === 'DOOR'
      ? swing !== 'NONE' && !SWINGS.includes(swing as typeof SWINGS[number])
      : swing !== 'NONE') add(index, 'SWING');
    if (Number.isFinite(sill + opening.height) && sill + opening.height > ceilingHeight) add(index, 'HEIGHT', false);
    openings.slice(0, index).forEach((other, otherIndex) => {
      if (opening.wallIndex !== other.wallIndex || !wall) return;
      if (openingsOverlap(opening, other)) { add(index, 'OVERLAP'); add(otherIndex, 'OVERLAP'); }
    });
  });
  return issues;
}
/**
 * P3-2g §6.2/§6.3: the outer openings a structure blocks (`STRUCTURE_BLOCKS_OPENING`, `STRUCTURE_DOOR_SWING`), each a
 * blocking `STRUCTURE` issue. Checked one opening at a time, so the issue names the opening that was moved into the
 * wall; the API would refuse the room (`STRUCTURE_INVALID`).
 */
export function validateOpeningsAgainstStructures(
  polygon: Vec2[], openings: CaptureRoomInput['openings'], structures: readonly RoomStructure[], ceilingHeight: number,
): CapturedOpeningIssue[] {
  if (!structures.length) return [];
  return openings.flatMap((opening, index): CapturedOpeningIssue[] => validateStructures({
    floorPolygon: polygon, ceilingHeight, raisedAreas: [], ceilingAreas: [],
    openings: [{ ...opening, id: 'check', sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE' }],
    structures: [...structures],
  }).some((issue) => issue.code === 'STRUCTURE_BLOCKS_OPENING' || issue.code === 'STRUCTURE_DOOR_SWING')
    ? [{ index, reason: 'STRUCTURE', blocking: true }] : []);
}
/** Accept untrusted API details as well as scene-engine issues. */
export function invalidEdges(issues: unknown): number[] {
  const edges = new Set<number>();
  if (Array.isArray(issues)) for (const issue of issues) {
    if (!issue || typeof issue !== 'object') continue;
    for (const key of ['edgeIndex', 'edgeA', 'edgeB']) {
      const edge = (issue as Record<string, unknown>)[key];
      if (typeof edge === 'number' && Number.isInteger(edge) && edge >= 0) edges.add(edge);
    }
  }
  return [...edges];
}
export function serverInvalidEdges(error: unknown): number[] {
  return error && typeof error === 'object' && 'code' in error && error.code === 'POLYGON_INVALID' && 'details' in error
    ? invalidEdges(error.details) : [];
}
export function roomDocument(floorPolygon: Vec2[], ceilingHeight: number, openings: RoomOpening[], originClass: CapabilityClass = 'C', mode: 'quick' | 'freeform' = 'quick'): RoomDocument {
  return { schemaVersion: 1, source: mode === 'quick' ? 'CONFIGURATOR_RECT' : 'CONFIGURATOR_POLYGON', originClass,
    floorPolygon, ceilingHeight, openings, capturedObjects: [], raisedAreas: [], ceilingAreas: [] };
}
export function shortWalls(polygon: Vec2[]): number[] {
  return wallsOf(polygon).filter((wall) => wall.length < 1).map((wall) => wall.index);
}
export function openingInput({ id: _id, ...input }: RoomOpening): Omit<RoomOpening, 'id'> { return input; }

/** Nearest wall within the canvas's 44pt hit target. */
export function wallAtPoint(polygon: Vec2[], point: Vec2, tolerance: number): number | undefined {
  return wallHitAtPoint(polygon, point, tolerance)?.index;
}

/**
 * The nearest wall within `tolerance` and the tap projected onto it: `along` is the distance from the wall's start,
 * clamped to [0, length] (P3-2f §5.3, the add flow centres a new opening there).
 */
export function wallHitAtPoint(polygon: Vec2[], point: Vec2, tolerance: number, preferWall?: number): { index: number; along: number } | undefined {
  let result: { index: number; along: number } | undefined;
  let preferred: { index: number; along: number } | undefined;
  let nearest = tolerance;
  for (const wall of wallsOf(polygon)) {
    if (!wall.length) continue;
    const along = Math.max(0, Math.min(wall.length, (point[0] - wall.start[0]) * wall.dir[0] + (point[1] - wall.start[1]) * wall.dir[1]));
    const distance = Math.hypot(point[0] - wall.start[0] - along * wall.dir[0], point[1] - wall.start[1] - along * wall.dir[1]);
    // P3-2f7e: a preferred wall within the tolerance wins over a nearer neighbour (a tap at a shared corner).
    if (wall.index === preferWall && distance <= tolerance) preferred = { index: wall.index, along };
    if (distance <= nearest) { nearest = distance; result = { index: wall.index, along }; }
  }
  return preferred ?? result;
}

import { floorElevationAt, validateRaisedAreas, wallsOf } from '@keyif/scene-engine';
import { toCaptureKey, type RaisedArea } from '@keyif/scene-schema';
import { axisAlignedFootprint } from './footprints';
import { hintThresholds } from './hintThresholds';
import type { CaptureMeta, CaptureRoomInput } from './types';

/** Distances are metres in the normalized room frame. Never uploaded. */
export interface LevelState {
  enabled: boolean;
  wallIndex: number;
  along: number;
  length: number;
  depth: number;
  elevation: number;
  sourceIndex?: number;
}
export type LevelReason = 'wall' | 'rotation' | 'outside' | 'size' | 'height' | 'headroom';
export function levelWalls(input: CaptureRoomInput) {
  return wallsOf(input.floorPolygon.map(([x, z]) => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000]));
}
export function isLevelWall(wall: ReturnType<typeof levelWalls>[number]) {
  return wall.length > 0 && (Math.abs(wall.dir[0]) < 1e-8 || Math.abs(wall.dir[1]) < 1e-8);
}
export function isLevelObject(object: CaptureRoomInput['capturedObjects'][number]) {
  return ['structure.stairs', 'structure.step'].includes(toCaptureKey(object.category, undefined, object.rawCategory));
}
const cm = (value: number) => Math.round(value * 100) / 100;
const topElevation = (object: CaptureRoomInput['capturedObjects'][number]) => Math.max(0.02, Math.min(1, cm(object.position.y + object.height)));
const up = (value: number) => (Math.ceil(value * 100 - 1e-8) / 100) || 0;
const down = (value: number) => (Math.floor(value * 100 + 1e-8) / 100) || 0;

/** One wall/along → min-corner conversion for all four wall directions. Round the
 * near corner up and far corner down, so rounding cannot expand into a concavity. */
export function levelArea(input: CaptureRoomInput, level: LevelState): RaisedArea | null {
  if (![level.along, level.length, level.depth, level.elevation].every(Number.isFinite)) return null;
  const wall = levelWalls(input)[level.wallIndex];
  if (!wall || !isLevelWall(wall)) return null;
  const x = wall.start[0] + wall.dir[0] * level.along;
  const z = wall.start[1] + wall.dir[1] * level.along;
  const ex = x + wall.dir[0] * level.length;
  const ez = z + wall.dir[1] * level.length;
  const minX = Math.min(x, ex, x + wall.inwardNormal[0] * level.depth, ex + wall.inwardNormal[0] * level.depth);
  const minZ = Math.min(z, ez, z + wall.inwardNormal[1] * level.depth, ez + wall.inwardNormal[1] * level.depth);
  const maxX = Math.max(x, ex, x + wall.inwardNormal[0] * level.depth, ex + wall.inwardNormal[0] * level.depth);
  const maxZ = Math.max(z, ez, z + wall.inwardNormal[1] * level.depth, ez + wall.inwardNormal[1] * level.depth);
  return { id: 'r-0', x: up(minX), z: up(minZ), width: cm(down(maxX) - up(minX)), depth: cm(down(maxZ) - up(minZ)), elevation: cm(level.elevation) };
}

/** Largest low step/stairs only. Survey gaps may snap to the nearest wall;
 * no second floor, guessed higher side or free-standing platform. */
export function deriveLevelCandidate(input: CaptureRoomInput, meta: CaptureMeta | null) {
  const steps = input.capturedObjects.map((object, index) => ({ object, index }))
    .filter(({ object, index }) => object.visible && !meta?.objects[index]?.suggested && isLevelObject(object) && object.height < hintThresholds.stairsLevelChangeMaxHeight
      && object.position.y + object.height > hintThresholds.stairsBelowFloorMaxTop)
    .sort((a, b) => b.object.width * b.object.depth - a.object.width * a.object.depth || a.index - b.index);
  const step = steps[0];
  if (!step) return null;
  const walls = levelWalls(input).filter(isLevelWall);
  const longest = [...walls].sort((a, b) => b.length - a.length)[0];
  if (!longest) return null;
  const manual: LevelState = { enabled: false, wallIndex: longest.index, along: 0, length: down(Math.min(2, longest.length)), depth: 1, elevation: Math.max(...steps.map(({ object }) => topElevation(object))) };
  const footprint = axisAlignedFootprint(step.object);
  if (!footprint) return { level: manual, source: 'manual' as const, reason: 'rotation' as const };
  const corners = [[footprint.x, footprint.z], [footprint.x + footprint.width, footprint.z],
    [footprint.x, footprint.z + footprint.depth], [footprint.x + footprint.width, footprint.z + footprint.depth]];
  const attachments = walls.map((wall) => {
    const distances = corners.map(([x, z]) => (x! - wall.start[0]) * wall.inwardNormal[0] + (z! - wall.start[1]) * wall.inwardNormal[1]);
    const offsets = corners.map(([x, z]) => (x! - wall.start[0]) * wall.dir[0] + (z! - wall.start[1]) * wall.dir[1]);
    return { wall, near: Math.min(...distances), far: Math.max(...distances),
      start: Math.max(0, Math.min(...offsets)), end: Math.min(wall.length, Math.max(...offsets)) };
  }).filter(({ near, far, start, end }) => near >= -0.10 - 1e-8 && near <= 0.15 + 1e-8 && far > 0 && end > start + 1e-8)
    .sort((a, b) => Math.abs(a.near) - Math.abs(b.near) || a.wall.index - b.wall.index);
  const attachment = attachments[0];
  if (attachment) {
    const { wall, near, far, start, end } = attachment;
    if (far - near < 0.5 - 1e-8) return { level: manual, source: 'manual' as const };
    // Clamp along the segment; snap the near edge while retaining the far edge.
    return { level: { enabled: true, wallIndex: wall.index, along: up(start),
      length: cm(down(end) - up(start)), depth: down(far), elevation: topElevation(step.object), sourceIndex: step.index }, source: 'footprint' as const };
  }
  const outside = validateRaisedAreas({ floorPolygon: levelWalls(input).map((wall) => wall.start), ceilingHeight: input.ceilingHeight,
    raisedAreas: [{ id: 'r-0', ...footprint, elevation: topElevation(step.object) }] }).some((issue) => issue.code === 'RAISED_AREA_OUTSIDE');
  return { level: manual, source: 'manual' as const, reason: outside ? 'outside' as const : 'wall' as const };
}

/** Shared by memoized review and save. Raised floor takes priority: bulkheads are
 * validated afterwards against this area and fall back to objects on conflict. */
export function deriveLevel(input: CaptureRoomInput, meta: CaptureMeta | null, state: LevelState | null) {
  const proposal = deriveLevelCandidate(input, meta);
  // Only normalize-time proposals can default ON. A later retype needs opt-in.
  const level = state ?? (proposal ? { ...proposal.level, enabled: false } : null);
  const area = level ? levelArea(input, level) : null;
  let reason: LevelReason | undefined;
  if (level) {
    if (![level.along, level.length, level.depth, level.elevation].every(Number.isFinite)) reason = 'size';
    else if (!area) reason = 'wall';
    else if (area.width <= 0 || area.depth <= 0 || level.length <= 0 || level.depth <= 0) reason = 'size';
    else if (level.along < 0 || level.along + level.length > levelWalls(input)[level.wallIndex]!.length + 1e-8) reason = 'outside';
    else {
      const issues = validateRaisedAreas({ floorPolygon: levelWalls(input).map((wall) => wall.start), ceilingHeight: input.ceilingHeight, raisedAreas: [area] });
      if (issues.length) reason = issues[0]!.code === 'RAISED_AREA_OUTSIDE' ? 'outside' : issues[0]!.code === 'RAISED_HEADROOM' ? 'headroom' : 'height';
    }
  }
  const savedArea = level?.enabled && !reason ? area ?? undefined : undefined;
  const source = level?.sourceIndex === undefined ? undefined : input.capturedObjects[level.sourceIndex];
  const sourceCovered = savedArea && source && isLevelObject(source)
    && floorElevationAt({ raisedAreas: [savedArea] }, source.position.x, source.position.z) > 0;
  return { level, area, savedArea, reason, proposalReason: proposal?.reason, convertedIds: sourceCovered ? [level!.sourceIndex!] : [] };
}

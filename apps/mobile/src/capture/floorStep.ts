import { deriveSplitRegion, pointInPolygon, validateRaisedAreas } from '@keyif/scene-engine';
import type { RaisedArea, Vec2 } from '@keyif/scene-schema';
import { isTreadOf, type FloorCandidate } from './floorCandidates';
import { buildStepPolygon, polygonBounds, roundRoom, segmentDistance, validatedPolygonArea } from './polygonStep';
import { isLevelObject } from './levels';
import type { LevelState } from './levels';
import type { CaptureMeta, CaptureRoomInput } from './types';

/**
 * LV-3 part 2: the person's answer to the measured floor step. No state (null) means "not answered": nothing is added.
 * `added` carries the corrections the card can make to a split candidate (a wall-attached rectangle is corrected through
 * `LevelState`), and `before` the room as it was before the floor re-base, so **Geri al** restores it exactly.
 */
export interface FloorStepState {
  status: 'added' | 'removed';
  /** Corrected height (m); absent: the measured one. */
  elevation?: number;
  /** The raised side was switched (split candidates). */
  flipped?: boolean;
  /** Only when the confirmation re-based the floor. */
  before?: { input: CaptureRoomInput; level: LevelState | null };
  /** The re-based room right after the confirmation: Geri al restores `before` only while these are still the very same values (nothing was edited since). */
  after?: { ceilingHeight: number; capturedObjects: CaptureRoomInput['capturedObjects']; openings: CaptureRoomInput['openings']; structureOpenings: CaptureRoomInput['structureOpenings']; level: LevelState | null };
}

export type FloorStepReason = 'outside' | 'size' | 'height' | 'headroom' | 'obstacle';

/** The candidate the card works on: the first drawable one (part 1 marks it `proposed`). */
export const floorStepCandidate = (meta: CaptureMeta | null | undefined): FloorCandidate | undefined => meta?.floor?.proposal;

/** `origin` of an area sent from a confirmed scan candidate (LV-3s). `scanElevation` keeps the reading even when the person corrected the height. */
export function floorStepOrigin(meta: CaptureMeta, candidate: FloorCandidate): NonNullable<RaisedArea['origin']> {
  return { source: 'SCAN', confidence: candidate.confidence, scanElevation: candidate.elevation, analysis: meta.floor!.analysis } as NonNullable<RaisedArea['origin']>;
}

const bounds = (polygon: readonly Vec2[]) => {
  const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
  const x = Math.min(...xs), z = Math.min(...zs);
  return { x, z, width: Math.max(...xs) - x, depth: Math.max(...zs) - z };
};

/** The split step as the room editor draws it: `area` carries the derived polygon (review and plan only), `saved` is what is sent (the server derives the polygon again). */
export function splitStepArea(input: CaptureRoomInput, candidate: FloorCandidate, step: FloorStepState | null) {
  if (candidate.shape !== 'split' || !candidate.split) return null;
  const side = (step?.flipped ? -candidate.split.side : candidate.split.side) as 1 | -1;
  const split = { ...candidate.split, side };
  const derived = deriveSplitRegion(input.floorPolygon, split);
  if (!derived.ok) return { reason: 'outside' as FloorStepReason };
  const polygon = derived.polygon.map(([x, z]) => [Math.round(x * 1e6) / 1e6, Math.round(z * 1e6) / 1e6] as Vec2);
  const elevation = Math.round((step?.elevation ?? candidate.elevation) * 100) / 100;
  const saved: RaisedArea = { id: 'r-0', ...bounds(polygon), elevation, split };
  const area: RaisedArea = { ...saved, polygon };
  let reason: FloorStepReason | undefined;
  if (!(elevation >= 0.02 - 1e-9 && elevation <= 1.0 + 1e-9)) reason = 'height';
  else {
    const issues = validateRaisedAreas({ floorPolygon: input.floorPolygon, ceilingHeight: input.ceilingHeight, raisedAreas: [area] });
    if (issues.length) reason = issues[0]!.code === 'RAISED_AREA_OUTSIDE' ? 'outside' : issues[0]!.code === 'RAISED_HEADROOM' ? 'headroom' : 'height';
  }
  return { area, saved, reason };
}

/** The free-polygon step (Rev 3): the candidate's ring, or the other side rebuilt from the same line and obstacle ends (refused over an obstacle footprint). */
export function polygonStepArea(input: CaptureRoomInput, candidate: FloorCandidate, step: FloorStepState | null) {
  if (candidate.shape !== 'polygon' || !candidate.build || !candidate.raised?.polygon) return null;
  const roomMm = roundRoom(input.floorPolygon);
  const elevation = Math.round((step?.elevation ?? candidate.elevation) * 100) / 100;
  let ring: Vec2[] = candidate.raised.polygon;
  if (step?.flipped) {
    let other: Vec2[] | null = null;
    try { other = buildStepPolygon(roomMm, candidate.build, true); } catch { other = null; }
    if (!other) return { reason: 'outside' as FloorStepReason };
    const inside = (p: Vec2) => pointInPolygon(p, other) && !other.some((q, i) => segmentDistance(p, q, other[(i + 1) % other.length]!) < 1e-6);
    const holds = input.capturedObjects.some((object) => object.visible && isLevelObject(object) && !isTreadOf(object, candidate) && inside([object.position.x, object.position.z]))
      || (candidate.build.faces ?? []).some(([a, b]) => inside([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]));
    if (holds) return { reason: 'obstacle' as FloorStepReason };
    ring = other;
  }
  const checked = (() => { try { return validatedPolygonArea(roomMm, input.ceilingHeight, ring, elevation); } catch { return null; } })();
  if (!checked) return { reason: 'outside' as FloorStepReason };
  const saved: RaisedArea = { id: 'r-0', ...polygonBounds(checked.polygon), elevation, polygon: checked.polygon };
  const reason: FloorStepReason | undefined = checked.issue === 'headroom' ? 'headroom' : checked.issue === 'height' ? 'height' : checked.issue ? 'outside' : undefined;
  return { area: saved, saved, reason };
}

/** The step the person confirmed, whichever line shape it has. */
export const lineStepArea = (input: CaptureRoomInput, candidate: FloorCandidate, step: FloorStepState | null) =>
  candidate.shape === 'polygon' ? polygonStepArea(input, candidate, step) : splitStepArea(input, candidate, step);

/** Geri al is always possible without a re-base (it only turns the step off); with one only while nothing changed since Doğru. */
export function floorStepUndoable(state: { input: CaptureRoomInput | null; level: LevelState | null; floorStep: FloorStepState | null }): boolean {
  const { floorStep, input, level } = state;
  if (floorStep?.status !== 'added') return false;
  if (!floorStep.before) return true;
  const after = floorStep.after;
  return !!input && !!after && input.ceilingHeight === after.ceilingHeight && input.capturedObjects === after.capturedObjects
    && input.openings === after.openings && input.structureOpenings === after.structureOpenings && level === after.level;
}

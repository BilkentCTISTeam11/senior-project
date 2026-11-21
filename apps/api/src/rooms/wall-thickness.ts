import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { WALL_THICKNESS_DEFAULT, type RoomDocument, type RoomWall } from '@keyif/scene-schema';
import { WALL_THICKNESS_RANGE, isDefaultThickness, wallShellOf, wallThicknessOf, wallThicknessesOf } from '@keyif/scene-engine';

/**
 * LV-8k: the room PATCH key `wallThickness` (spec section 9): one typed thickness per wall id. Pure of the database; the service calls
 * `planWallThickness` once and applies the plan to the reconciled walls of the document it builds.
 */
export interface WallThicknessEntry {
  wallId: string;
  /** Metres; `null` clears the wall's value (the default 0.10 again). */
  thickness: number | null;
}

export type WallThicknessReason = 'WITH_POLYGON' | 'NO_WALL_IDS' | 'DUPLICATE_ID' | 'UNKNOWN_WALL' | 'RANGE' | 'SHAPE';

const invalid = (reason: WallThicknessReason, message: string, wallId?: string) =>
  new BadRequestException({ code: 'WALL_THICKNESS_INVALID', message, details: { reason, ...(wallId ? { wallId } : {}) } });

/** Whole centimetres (the editor's resolution). */
const cm = (metres: number): number => Math.round(metres * 100) / 100;

/** wall id -> the value to store (`null` = absent: cleared, or the default 0.10). */
export type WallThicknessPlan = ReadonlyMap<string, number | null>;

/**
 * Validates the entries against the STORED room and returns the plan; throws 400 `WALL_THICKNESS_INVALID` with a `reason`, or 422
 * `FEATURE_DISABLED` when the flag is off and an entry sets a new or changed value (clearing and round trips are always allowed).
 * There is no design-zone gate: lowering a thickness under a stored niche always succeeds (the niche is then drawn at the new cap and
 * reported as a warning).
 */
export function planWallThickness(
  current: Pick<RoomDocument, 'floorPolygon' | 'walls'>,
  entries: readonly WallThicknessEntry[],
  options: { withPolygon: boolean; enabled: boolean },
): WallThicknessPlan | null {
  if (options.withPolygon) throw invalid('WITH_POLYGON', 'A wall thickness cannot be sent together with floorPolygon.');
  if (entries.length === 0) return null;
  const walls = current.walls;
  if (!walls || walls.length !== current.floorPolygon.length) throw invalid('NO_WALL_IDS', 'This room has no wall ids yet.');
  const indexOf = new Map(walls.map((wall, index) => [wall.id, index] as const));
  const plan = new Map<string, number | null>();
  for (const entry of entries) {
    if (plan.has(entry.wallId)) throw invalid('DUPLICATE_ID', 'A wall id is listed twice.', entry.wallId);
    if (!indexOf.has(entry.wallId)) throw invalid('UNKNOWN_WALL', 'This room has no wall with that id.', entry.wallId);
    if (entry.thickness === null) {
      plan.set(entry.wallId, null);
      continue;
    }
    const value = cm(entry.thickness);
    if (!Number.isFinite(value) || value < WALL_THICKNESS_RANGE.min - 1e-9 || value > WALL_THICKNESS_RANGE.max + 1e-9)
      throw invalid('RANGE', `A wall is ${WALL_THICKNESS_RANGE.min * 100} to ${WALL_THICKNESS_RANGE.max * 100} cm thick.`, entry.wallId);
    // The default is stored as absent.
    plan.set(entry.wallId, isDefaultThickness(value) ? null : value);
  }
  const after = applyWallThickness(walls, plan);
  const sets = [...plan].filter(([id, value]) => value !== null && cm(wallThicknessOf(current, indexOf.get(id)!)) !== value);
  if (sets.length > 0) {
    // The new bodies must make one simple outline, else the room editor could not draw them.
    const thicknesses = wallThicknessesOf({ floorPolygon: current.floorPolygon, walls: after });
    if (!thicknesses.every(isDefaultThickness) && wallShellOf(current.floorPolygon, thicknesses) === null)
      throw invalid('SHAPE', 'These wall thicknesses do not fit this room outline.', sets[0]![0]);
    if (!options.enabled)
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Wall thickness is not available yet.',
        details: { feature: 'wall-thickness', flag: 'WALL_THICKNESS_ENABLED' },
      });
  }
  return plan;
}

/** The walls with the plan applied: a cleared or default value deletes the key (never `thickness: undefined`). */
export function applyWallThickness(walls: readonly RoomWall[], plan: WallThicknessPlan): RoomWall[] {
  return walls.map((wall) => {
    if (!plan.has(wall.id)) return wall;
    const { thickness: _previous, ...rest } = wall;
    const next = plan.get(wall.id);
    return next === null || next === undefined || next === WALL_THICKNESS_DEFAULT ? rest : { ...rest, thickness: next };
  });
}

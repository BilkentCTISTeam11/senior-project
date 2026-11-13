/**
 * CV2-25a1: `resolveSkirtingWalls`, the single resolver of per-wall skirting overrides (CV2-25 §3.1). Pure. The renderer,
 * `validateScene` and the take-off all read it, so they agree on which override belongs to which wall.
 *
 * A wall matches an override iff `wallIndex` is in range and the wall's start vertex is within `SKIRTING_AT_TOLERANCE` of
 * `at` (the room's counter-clockwise polygon, as `wallsOf`). If the index does not match but exactly one other wall starts
 * within the tolerance, the override follows that wall (exact point identity, never a guess). Anything else is an orphan:
 * it keeps the room default on every wall, is reported, stays in the document and is never reassigned. When two overrides
 * claim the same wall, the first in array order wins and the later one is an orphan.
 */
import type { Baseboard, BaseboardStyle, BaseboardWallOverride, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { ensureCounterClockwise } from '../polygon';

/** Metres: how close a wall's start must be to an override's `at`. */
export const SKIRTING_AT_TOLERANCE = 1e-3;

export type SkirtingOrphanReason = 'no-match' | 'ambiguous' | 'claimed';

export interface ResolvedSkirtingWall {
  wallIndex: number;
  /** False only for an override with `enabled: false`. */
  enabled: boolean;
  /** The complete effective style: the override's snapshot, else the room default. */
  style: BaseboardStyle;
  /** Index into `baseboard.wallOverrides` of the override that applies, or null for the room default. */
  overrideIndex: number | null;
}

export interface OrphanSkirtingOverride {
  overrideIndex: number;
  override: BaseboardWallOverride;
  reason: SkirtingOrphanReason;
}

export interface ResolvedSkirting {
  /** One entry per wall of the room's counter-clockwise polygon; empty when the scene has no baseboard. */
  walls: ResolvedSkirtingWall[];
  orphans: OrphanSkirtingOverride[];
}

/** The room default as a complete style snapshot (only the fields that are present). */
export function defaultSkirtingStyle(board: Baseboard): BaseboardStyle {
  return {
    key: board.key,
    height: board.height,
    ...(board.thickness !== undefined ? { thickness: board.thickness } : {}),
    ...(board.productId !== undefined ? { productId: board.productId } : {}),
    ...(board.variantId !== undefined ? { variantId: board.variantId } : {}),
    ...(board.matchFloor !== undefined ? { matchFloor: board.matchFloor } : {}),
    ...(board.profile !== undefined ? { profile: board.profile } : {}),
  };
}

const near = (a: Vec2, b: Vec2): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= SKIRTING_AT_TOLERANCE;

export function resolveSkirtingWalls(room: Pick<RoomDocument, 'floorPolygon'>, scene: Pick<SceneDocument, 'baseboard'>): ResolvedSkirting {
  const board = scene.baseboard;
  if (!board) return { walls: [], orphans: [] };
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const base = defaultSkirtingStyle(board);
  const walls: ResolvedSkirtingWall[] = polygon.map((_, wallIndex) => ({ wallIndex, enabled: true, style: base, overrideIndex: null }));
  const orphans: OrphanSkirtingOverride[] = [];
  const claimed = new Set<number>();

  (board.wallOverrides ?? []).forEach((override, overrideIndex) => {
    const orphan = (reason: SkirtingOrphanReason) => orphans.push({ overrideIndex, override, reason });
    const byIndex = override.wallIndex < polygon.length && near(polygon[override.wallIndex]!, override.at);
    let target = override.wallIndex;
    if (!byIndex) {
      const others = polygon.flatMap((start, i) => (near(start, override.at) ? [i] : []));
      if (others.length === 0) return orphan('no-match');
      if (others.length > 1) return orphan('ambiguous');
      target = others[0]!;
    }
    if (claimed.has(target)) return orphan('claimed');
    claimed.add(target);
    walls[target] = { wallIndex: target, enabled: override.enabled, style: override.style ?? base, overrideIndex };
  });
  return { walls, orphans };
}

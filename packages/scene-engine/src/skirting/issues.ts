/**
 * CV2-25a1: the skirting WARNINGs of `validateScene` (CV2-25 §3.2). Scans are as-built, so none of them ever blocks a save.
 * `BASEBOARD_PRODUCT_NOT_SURFACE` needs the surface catalogue and lands with the product materials (25b2).
 */
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { PlacementIssue } from '../validation';
import { isKnownSkirtingProfile } from './profiles';
import { resolveSkirtingWalls } from './resolve';

export function skirtingIssues(room: Pick<RoomDocument, 'floorPolygon'>, scene: Pick<SceneDocument, 'baseboard'>): PlacementIssue[] {
  const board = scene.baseboard;
  if (!board || (board.profile === undefined && board.wallOverrides === undefined)) return [];
  const issues: PlacementIssue[] = [];
  if (board.profile !== undefined && !isKnownSkirtingProfile(board.profile))
    issues.push({
      code: 'BASEBOARD_PROFILE_UNKNOWN',
      severity: 'WARNING',
      itemIds: [],
      message: 'The skirting profile is not known to this version of the app; it is drawn flat.',
      details: { profile: board.profile },
    });
  for (const orphan of resolveSkirtingWalls(room, scene).orphans)
    issues.push({
      code: 'BASEBOARD_WALL_UNRESOLVED',
      severity: 'WARNING',
      itemIds: [],
      message: 'A per-wall skirting setting no longer matches any wall; that wall uses the room default.',
      details: { wallIndex: orphan.override.wallIndex },
    });
  (board.wallOverrides ?? []).forEach((override) => {
    const profile = override.style?.profile;
    if (profile !== undefined && !isKnownSkirtingProfile(profile))
      issues.push({
        code: 'BASEBOARD_PROFILE_UNKNOWN',
        severity: 'WARNING',
        itemIds: [],
        message: 'The skirting profile is not known to this version of the app; it is drawn flat.',
        details: { profile, wallIndex: override.wallIndex },
      });
  });
  return issues;
}

import type { CapturedObject, RoomDocument, RoomOpening, SceneDocument } from '@keyif/scene-schema';
import { detectedOpeningRuns, detectedPlacementHints, type DetectedHint, type DetectedOpeningRun } from './detectedPlacement';
import { wallsOf } from './polygon';

/**
 * M9-7b S1b (owner Q6 (a)): the unedited detector boxes drawn at the pose the matcher's hints give them. DISPLAY ONLY: the stored room and the design are never touched, every
 * returned object keeps the id of a real captured object (selection, hiding, replacing and the review rows act on those ids), and an object the user touched in any way
 * (a move, a colour, a hide, a replacement) is returned as it was.
 *
 * - the curtain boxes bound to one window or door are drawn as ONE box (the run: its leader, the widest, at the opening's centre with the run width); the other boxes of the
 *   run are not drawn;
 * - a FLOOR box on a raised level stands on that level (its saved y is a structural 0);
 * - a WALL box that pokes past a wall end is pulled back inside (the apply clamps the product the same way);
 * - the second box of one floor or ceiling item (R5) is returned in `duplicates`: the editor draws it as an outline only.
 *
 * Pure and deterministic. `hints` may be passed when the caller already has them for this room (the hints depend on the room only).
 */
export interface DetectedDisplay {
  objects: CapturedObject[];
  /** Ids of the objects drawn as an outline (R5 twins). */
  duplicates: ReadonlySet<string>;
}

/** The hints of a room as the matcher computes them: an interior door narrower than 1.2 m is never a curtain's opening (review B1). */
const NARROW_DOOR_M = 1.2;
const rejectNarrowDoor = (opening: RoomOpening) => opening.type === 'DOOR' && opening.width < NARROW_DOOR_M;
export const detectedHintsForDisplay = (room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'capturedObjects' | 'openings' | 'raisedAreas'>): Map<string, DetectedHint> =>
  detectedPlacementHints(room, { rejectOpening: rejectNarrowDoor });

const EMPTY: ReadonlySet<string> = new Set();

export function detectedDisplayObjects(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'capturedObjects' | 'openings' | 'raisedAreas'>,
  scene: Pick<SceneDocument, 'capturedEdits'> | undefined | null,
  effective: readonly CapturedObject[],
  hints: ReadonlyMap<string, DetectedHint> = detectedHintsForDisplay(room),
): DetectedDisplay {
  if (hints.size === 0) return { objects: [...effective], duplicates: EMPTY };
  const touched = new Set((scene?.capturedEdits ?? []).map((edit) => edit.capturedId));
  const shown = new Set(effective.map((o) => o.id));
  const eligible = (id: string) => hints.has(id) && !touched.has(id) && shown.has(id);
  const walls = wallsOf(room.floorPolygon);

  // Curtain runs: only boxes that are untouched, shown and OK (a LOW box joins no run, as in the matcher).
  const usable = new Set([...hints.keys()].filter((id) => eligible(id) && hints.get(id)!.hintQuality === 'OK'));
  const runs = detectedOpeningRuns(room, hints, { exclude: new Set([...hints.keys()].filter((id) => !usable.has(id))) });
  const runOf = new Map<string, DetectedOpeningRun>();
  const hiddenInRun = new Set<string>();
  for (const run of runs) {
    runOf.set(run.leaderId, run);
    for (const id of run.memberIds) if (id !== run.leaderId) hiddenInRun.add(id);
  }

  const duplicates = new Set<string>();
  const objects: CapturedObject[] = [];
  for (const object of effective) {
    if (hiddenInRun.has(object.id)) continue;
    const hint = hints.get(object.id);
    if (!hint || !eligible(object.id)) { objects.push(object); continue; }
    if (hint.duplicateOf) duplicates.add(object.id);
    const run = runOf.get(object.id);
    if (run) {
      objects.push({ ...object, width: run.width, height: run.h, position: { ...object.position, x: run.x, z: run.z }, rotationY: run.rotationY + 0 });
      continue;
    }
    if (hint.level && object.anchor !== 'WALL' && object.anchor !== 'CEILING') {
      objects.push({ ...object, position: { ...object.position, y: hint.level.y } });
      continue;
    }
    if (hint.along) {
      const wall = walls.find((w) => w.index === hint.along!.wallIndex);
      if (wall && !hint.reasons.includes('PAST_WALL_END')) {
        const raw = (object.position.x - wall.start[0]) * wall.dir[0] + (object.position.z - wall.start[1]) * wall.dir[1];
        if (Math.abs(raw - hint.along.clamped) > 1e-6) {
          const inward = object.depth / 2;
          objects.push({
            ...object,
            position: { ...object.position, x: wall.start[0] + wall.dir[0] * hint.along.clamped + wall.inwardNormal[0] * inward, z: wall.start[1] + wall.dir[1] * hint.along.clamped + wall.inwardNormal[1] * inward },
          });
          continue;
        }
      }
    }
    objects.push(object);
  }
  return { objects, duplicates };
}

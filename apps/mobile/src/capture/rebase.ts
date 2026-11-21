import { ROOM_CEILING_MAX, ROOM_CEILING_MIN, type StairEvidence } from '@keyif/scene-schema';
import { markSize } from './markDefaults';
import type { CaptureMeta, CaptureRoomInput } from './types';

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const SAME = 1e-9;
const same = (a: number, b: number) => Math.abs(a - b) <= SAME;

/** The normalizer's outer-opening rule (E22g), as a function of the observed bottom, so it can be redone for a lower floor. */
function openingFit(rawBase: number, rawHeight: number, ceilingHeight: number, shift: number) {
  const observed = rawBase + shift;
  const base = observed < -0.01 || Math.abs(observed) <= 0.01 ? 0 : observed;
  const top = Math.min(ceilingHeight, observed + rawHeight);
  return { sillHeight: base, height: Math.min(rawHeight, top - base) };
}

/**
 * LV-3 §4: the room as if RoomPlan's floor had been `delta` metres lower (`delta` > 0; the room's floor moves down by it).
 * Pure; it takes the CURRENT input, so review edits are carried, and the caller keeps the pre-rebase input for **Geri al**.
 * It redoes the normalizer's clamps (ceiling height, mark heights, opening sills) from the unclamped values the normalizer
 * recorded in `meta` when a re-base was possible; an item the person edited is shifted by `delta` instead. Everything is
 * height above the floor: RoomPlan objects and marks, outer-wall openings and the openings of interior walls, the ceiling
 * height. Plan coordinates never move. Items the normalizer dropped for the old floor stay dropped.
 */
/** The ceiling height of the room with its floor `delta` lower: the unclamped median (when the ceiling is unedited) plus `delta`, clamped. Shared by `rebaseInput` and the headroom checks. */
export function rebasedCeiling(current: number, basis: { ceilingMedian: number; ceilingHeight: number } | number | undefined, delta: number): number {
  const recorded = typeof basis === 'object' ? basis : undefined;
  const median = typeof basis === 'number' ? basis : recorded?.ceilingMedian;
  const unedited = median !== undefined && (recorded ? same(current, recorded.ceilingHeight) : true);
  return clamp((unedited ? median : current) + delta, ROOM_CEILING_MIN, ROOM_CEILING_MAX);
}

export function rebaseInput(input: CaptureRoomInput, meta: CaptureMeta, delta: number): CaptureRoomInput {
  if (!(delta > 0) || !Number.isFinite(delta)) return input;
  const basis = meta.floor?.rebaseBasis;
  const ceilingHeight = rebasedCeiling(input.ceilingHeight, basis, delta);
  const scanCeiling = basis?.ceilingHeight ?? input.ceilingHeight;

  const capturedObjects = input.capturedObjects.map((object, index) => {
    if (object.source === 'ROOMPLAN') {
      return { ...object, position: { ...object.position, y: object.position.y + delta } };
    }
    const anchor = object.anchor;
    if (anchor === 'FLOOR') return object;
    // A mark whose size follows the ceiling (wall, column) and was not resized keeps following it.
    const follows = object.source === 'MANUAL' && anchor !== undefined
      && same(object.height, markSize(object.category, anchor, input.ceilingHeight).height);
    const height = follows ? markSize(object.category, anchor!, ceilingHeight).height : object.height;
    if (anchor === 'CEILING') return { ...object, height, position: { ...object.position, y: ceilingHeight - height } };
    const recorded = meta.objects[index]?.rebase;
    const rawY = recorded && same(recorded.y, object.position.y) ? recorded.rawY : object.position.y;
    return { ...object, height, position: { ...object.position, y: clamp(rawY + delta, 0, ceilingHeight - height) } };
  });

  const aligned = meta.openings.length === input.openings.length;
  const openings = input.openings.map((opening, index) => {
    const recorded = aligned ? meta.openings[index]?.rebase : undefined;
    const sill = opening.sillHeight ?? 0;
    if (recorded && basis) {
      const scanned = openingFit(recorded.rawBase, recorded.rawHeight, scanCeiling, 0);
      if (same(sill, scanned.sillHeight) && same(opening.height, scanned.height)) {
        const redone = openingFit(recorded.rawBase, recorded.rawHeight, ceilingHeight, delta);
        if (redone.height >= 0.3 - 1e-9) return { ...opening, sillHeight: redone.sillHeight, height: redone.height };
      }
    }
    // A glass door the person marked: floor to 2.1 m (or the ceiling).
    if (aligned && meta.openings[index]?.manual && !recorded) {
      return same(opening.height, Math.min(2.1, input.ceilingHeight)) ? { ...opening, height: Math.min(2.1, ceilingHeight) } : opening;
    }
    const shifted = sill + delta;
    return { ...opening, sillHeight: shifted, height: Math.min(opening.height, ceilingHeight - shifted) };
  });

  const structureOpenings = input.structureOpenings?.map((opening) => {
    const shifted = (opening.sillHeight ?? 0) + delta;
    return { ...opening, sillHeight: shifted, height: Math.min(opening.height, ceilingHeight - shifted) };
  });

  return { ...input, ceilingHeight, openings, capturedObjects, ...(structureOpenings ? { structureOpenings } : {}) };
}

/** LV-6 stair evidence follows the floor: patch elevations are heights above the room's floor; `roi`, `hull`, `centre` do not move. */
export function rebaseStairEvidence(evidence: StairEvidence, delta: number): StairEvidence {
  if (!(delta > 0) || !Number.isFinite(delta)) return evidence;
  return {
    ...evidence,
    patches: evidence.patches.map((patch) => ({ ...patch, elevation: patch.elevation + delta })),
    ...(evidence.floorY !== undefined ? { floorY: evidence.floorY - delta } : {}),
  };
}

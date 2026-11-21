import { buildEnvelope, buildRoofs, type EnvelopeThickness, type WingRefusal } from '@keyif/scene-engine';
import type { ExteriorDoorAnswer, HomeExterior } from '@keyif/scene-schema';
import { envelopeOptionsFor, roofOnly } from './exteriorEnvelope';
import type { HomeDetail } from './homes.api';

/**
 * P3-9: what the engine says about a home and a draft `HomeExterior`, for the "Dış görünüm" card: the doors it asks about (answered and not),
 * the answers that no longer apply, whether the chosen roof was refused (and why), and the wall thickness in use. One envelope build; the
 * card memoises this per (home, height above ground, door answers, roof).
 */

/** Why a pitched roof fell back to flat: the engine's `wingRefusal`, or `OTHER` (a plain refusal or a failure with no more detail). */
export type RoofRefusal = WingRefusal | 'OTHER';

/** A scanned door that opens to the outside of the closed outline with nothing scanned behind it. `width` is the scan's door width (m). */
export interface DoorRow {
  openingId: string;
  spaceId: string;
  width: number;
  /** The user's answer; null = not answered yet (drawn as plain wall until then). */
  answer: ExteriorDoorAnswer | null;
}

export interface ExteriorFacts {
  thickness: EnvelopeThickness;
  /** Every askable door, answered or not, in the order of the home's rooms and each room's openings (stable while answering). */
  doors: DoorRow[];
  /** Keys of `HomeExterior.doors` that no longer apply (the engine's `staleDoorAnswers`): not rows, and pruned on save. */
  stale: string[];
  /** Set when a chosen pitched roof could not be built over this plan and a flat roof is shown instead. */
  refusal: RoofRefusal | null;
}

/** Null when the engine fails: the card then offers no door rows or refusal text, only the controls. Never throws. */
export function analyseExterior(home: HomeDetail, exterior: HomeExterior | null): ExteriorFacts | null {
  try {
    const env = buildEnvelope(home, envelopeOptionsFor(home, exterior));
    const roofs = buildRoofs(env, roofOnly(exterior));
    const answers = exterior?.doors ?? {};
    const askable = new Set([...env.undecidedDoors.map((d) => d.openingId), ...Object.keys(answers).filter((k) => !env.staleDoorAnswers.includes(k))]);
    const doors: (DoorRow & { order: [number, number] })[] = [];
    home.spaces.forEach((space, si) => {
      space.room.openings.forEach((op, oi) => {
        if (!askable.has(op.id)) return;
        askable.delete(op.id);
        doors.push({ openingId: op.id, spaceId: space.id, width: op.width, answer: answers[op.id] ?? null, order: [si, oi] });
      });
    });
    doors.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1]);
    const refused = roofs.find((r) => r.fallback);
    return {
      thickness: env.thickness,
      doors: doors.map(({ order: _order, ...row }) => row),
      stale: [...env.staleDoorAnswers],
      refusal: refused ? refused.wingRefusal ?? 'OTHER' : null,
    };
  } catch (error) {
    if (typeof console !== 'undefined') console.warn('[envelope] the exterior card has no engine facts', error);
    return null;
  }
}

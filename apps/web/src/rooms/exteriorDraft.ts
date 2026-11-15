import { HomeExteriorSchema, type ExteriorDoorAnswer, type ExteriorRoofType, type HomeExterior } from '@keyif/scene-schema';

/**
 * P3-9: the pure editing of a `HomeExterior` draft for the "Dış görünüm" card. Every helper returns a NEW object, never mutates its input and
 * writes only the field it is about, so everything the card does not edit (plot, finishes, ridge, scope ...) travels through a save untouched
 * (the API replaces the whole object, it never merges). A `null` draft is "nothing chosen" (the engine's derived defaults).
 */

export const ROOF_TYPES: readonly ExteriorRoofType[] = ['GABLE', 'HIP', 'SHED', 'FLAT'];
/** The schema's own ranges (`ExteriorRoofSchema`, `ExteriorGroundSchema`): what the inputs accept. */
export const PITCH_RANGE = [5, 50] as const;
export const OVERHANG_RANGE = [0, 1] as const;
export const FLOOR_RANGE = [0, 60] as const;

const base = (ex: HomeExterior | null): HomeExterior => ex ?? { v: 1 };
type Roof = NonNullable<HomeExterior['roof']>;
/** The roof that is in effect when nothing is chosen: the engine's default is a gable (owner answer, 2026-11-15). */
const roofOf = (ex: HomeExterior | null): Roof => ex?.roof ?? { type: 'GABLE', scope: 'TOP' };

/** Sets the roof type, keeping the other roof fields; a flat roof has no pitch, eave, ridge or fall (they do not apply). */
export function setRoofType(ex: HomeExterior | null, type: ExteriorRoofType): HomeExterior {
  const roof: Roof = { ...roofOf(ex), type };
  if (type === 'FLAT') {
    delete roof.pitchDeg;
    delete roof.overhang;
    delete roof.ridge;
    delete roof.fall;
  }
  return { ...base(ex), roof };
}

/** Sets (a number) or removes (`undefined`: the engine default applies again) the roof pitch (degrees) or eave overhang (metres). */
export function setRoofNumber(ex: HomeExterior | null, field: 'pitchDeg' | 'overhang', value: number | undefined): HomeExterior {
  const roof: Roof = { ...roofOf(ex) };
  if (value === undefined) delete roof[field];
  else roof[field] = value;
  return { ...base(ex), roof };
}

/** Metres from the ground to the lowest floor; 0 or empty is the default and leaves no key. */
export function setFloorAboveGround(ex: HomeExterior | null, value: number | undefined): HomeExterior {
  const { ground: _old, ...rest } = base(ex);
  return value === undefined || value === 0 ? rest : { ...rest, ground: { ...ex?.ground, floorAboveGround: value } };
}

/** The user's answer for one scanned door (`RoomOpening.id`). */
export function setDoorAnswer(ex: HomeExterior | null, openingId: string, answer: ExteriorDoorAnswer): HomeExterior {
  return { ...base(ex), doors: { ...ex?.doors, [openingId]: answer } };
}

/** Removes answers that no longer apply (the engine's `staleDoorAnswers`); the same object when there is nothing to remove. */
export function pruneDoors(ex: HomeExterior, stale: readonly string[]): HomeExterior {
  if (!ex.doors || !stale.some((k) => Object.prototype.hasOwnProperty.call(ex.doors, k))) return ex;
  const doors = Object.fromEntries(Object.entries(ex.doors).filter(([k]) => !stale.includes(k)));
  const { doors: _old, ...rest } = ex;
  return Object.keys(doors).length > 0 ? { ...rest, doors } : rest;
}

/** The object as the API would store it: the schema's defaults filled in (`roof.scope`); an object the schema refuses is returned as it is. */
export function normalizeExterior(ex: HomeExterior): HomeExterior {
  const parsed = HomeExteriorSchema.safeParse(ex);
  return parsed.success ? parsed.data : ex;
}

const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v;

/** Same meaning: equal after the schema defaults are filled in (so a stored object and a draft that only lacks `scope` are the same). */
export function sameExterior(a: HomeExterior | null | undefined, b: HomeExterior | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return JSON.stringify(canon(normalizeExterior(a))) === JSON.stringify(canon(normalizeExterior(b)));
}

/** A typed number: comma or point; empty = `null` (no value); anything else (negative, exponent, text) = `'invalid'`. */
export function parseDecimal(text: string): number | null | 'invalid' {
  const s = text.trim().replace(',', '.');
  if (s === '') return null;
  return /^(\d+(\.\d+)?|\.\d+)$/.test(s) ? Number(s) : 'invalid';
}

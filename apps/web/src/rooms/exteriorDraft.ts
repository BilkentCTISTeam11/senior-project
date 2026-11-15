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

// ───────── a draft over a saved value that moved (W3) ─────────

/** The fields an edit can touch independently: every top-level key except `v`, and each door answer on its own. */
function fieldMap(ex: HomeExterior | null): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (!ex) return out;
  for (const [key, value] of Object.entries(normalizeExterior(ex))) {
    if (key === 'v' || value === undefined) continue;
    if (key === 'doors' && value && typeof value === 'object') for (const [id, answer] of Object.entries(value as Record<string, unknown>)) out.set(`doors/${id}`, answer);
    else out.set(key, value);
  }
  return out;
}
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
/** The fields whose value differs between two objects (changed, added or removed). */
function changedFields(from: Map<string, unknown>, to: Map<string, unknown>): Set<string> {
  const out = new Set<string>();
  for (const key of new Set([...from.keys(), ...to.keys()])) if (!from.has(key) !== !to.has(key) || (from.has(key) && !sameValue(from.get(key), to.get(key)))) out.add(key);
  return out;
}

export type ExteriorRebase =
  /** The saved settings are what the draft was started on: the draft as it is. */
  | { kind: 'same'; value: HomeExterior | null }
  /** The saved settings moved in other fields only: the draft's own edits laid over the new saved settings. */
  | { kind: 'rebased'; value: HomeExterior | null }
  /** The saved settings moved in a field the draft also changed (to something else): nothing is merged, the draft stays as the user made it. */
  | { kind: 'conflict'; value: HomeExterior | null };

/**
 * A draft was started on `base` (the saved settings then); `current` is what is saved now. The API replaces the whole object, so sending the draft
 * as it is would drop what somebody else saved meanwhile. Own edits = the fields where the draft differs from `base`; other changes = the fields
 * where `current` does. No overlap (or both made the same change): the own edits are applied onto `current`. An overlap is a conflict.
 */
export function rebaseExterior(base: HomeExterior | null, draft: HomeExterior | null, current: HomeExterior | null): ExteriorRebase {
  if (sameExterior(base, current)) return { kind: 'same', value: draft };
  const baseFields = fieldMap(base), draftFields = fieldMap(draft), currentFields = fieldMap(current);
  const own = changedFields(baseFields, draftFields);
  const theirs = changedFields(baseFields, currentFields);
  for (const key of own) {
    if (!theirs.has(key)) continue;
    if (draftFields.has(key) !== currentFields.has(key) || (draftFields.has(key) && !sameValue(draftFields.get(key), currentFields.get(key)))) return { kind: 'conflict', value: draft };
  }
  const merged = new Map(currentFields);
  for (const key of own) {
    if (draftFields.has(key)) merged.set(key, draftFields.get(key));
    else merged.delete(key);
  }
  const out: Record<string, unknown> = { v: 1 };
  const doors: Record<string, unknown> = {};
  for (const [key, value] of merged) {
    if (key.startsWith('doors/')) doors[key.slice(6)] = value;
    else out[key] = value;
  }
  if (Object.keys(doors).length > 0) out.doors = doors;
  const value = Object.keys(out).length === 1 && draft === null ? null : (out as HomeExterior);
  return { kind: 'rebased', value: sameExterior(value, current) ? current : value }; // the other device already made the same edits: nothing left to save
}

/**
 * The draft's own edits (where it differs from `base`) laid over `current`, the user winning a field both changed: what a draft becomes once the
 * user has been told that the saved settings moved (409) and the home was reloaded. Everything the other device saved in other fields is kept.
 */
export function layerOwnEdits(base: HomeExterior | null, draft: HomeExterior | null, current: HomeExterior | null): HomeExterior | null {
  const r = rebaseExterior(base, draft, current);
  if (r.kind !== 'conflict') return r.value;
  const baseFields = fieldMap(base), draftFields = fieldMap(draft);
  const merged = fieldMap(current);
  for (const key of changedFields(baseFields, draftFields)) {
    if (draftFields.has(key)) merged.set(key, draftFields.get(key));
    else merged.delete(key);
  }
  const out: Record<string, unknown> = { v: 1 };
  const doors: Record<string, unknown> = {};
  for (const [key, value] of merged) {
    if (key.startsWith('doors/')) doors[key.slice(6)] = value;
    else out[key] = value;
  }
  if (Object.keys(doors).length > 0) out.doors = doors;
  return out as HomeExterior;
}

/** A typed number: comma or point; empty = `null` (no value); anything else (negative, exponent, text) = `'invalid'`. */
export function parseDecimal(text: string): number | null | 'invalid' {
  const s = text.trim().replace(',', '.');
  if (s === '') return null;
  return /^(\d+(\.\d+)?|\.\d+)$/.test(s) ? Number(s) : 'invalid';
}

import { BuildingExteriorSchema, type BuildingExterior, type ExteriorDoorAnswer, type ExteriorRoofType } from '@keyif/scene-schema';

/**
 * P3-8e S5: the pure editing of a `BuildingExterior` draft for the building's "Dış görünüm" card. Same idea as `rooms/exteriorDraft.ts` (every helper returns
 * a NEW object and writes only its own field, so what the card does not edit travels through a save untouched: the API replaces, it never merges), but
 * its own file because the building differs: the roof defaults to HIP with scope WINGS (the first edit must keep that scope), the object has a wall thickness,
 * an entrance point and a bulk door answer, and equality is the BUILDING schema's. `null` = nothing chosen (derived defaults).
 */

export const ROOF_TYPES: readonly ExteriorRoofType[] = ['GABLE', 'HIP', 'SHED', 'FLAT'];
/** The schema's own ranges: what the inputs accept. */
export const PITCH_RANGE = [5, 50] as const;
export const WALL_RANGE = [0.05, 1] as const;
export const FLOOR_RANGE = [0, 60] as const;
/** The building's default roof (owner answer 2026-11-16): a hip roof; shown as chosen while no roof is stored. */
export const DEFAULT_ROOF_TYPE: ExteriorRoofType = 'HIP';

type Roof = NonNullable<BuildingExterior['roof']>;
const base = (ex: BuildingExterior | null): BuildingExterior => ex ?? { v: 1, doorsDefault: 'ASK' };
const roofOf = (ex: BuildingExterior | null): Roof => ex?.roof ?? { type: DEFAULT_ROOF_TYPE, scope: 'WINGS' };
const mm = (n: number) => Math.round(n * 1000) / 1000;

export function setRoofType(ex: BuildingExterior | null, type: ExteriorRoofType): BuildingExterior {
  const roof: Roof = { ...roofOf(ex), type };
  if (type === 'FLAT') {
    delete roof.pitchDeg;
    delete roof.overhang;
    delete roof.ridge;
    delete roof.fall;
  }
  return { ...base(ex), roof };
}

export function setPitch(ex: BuildingExterior | null, value: number | undefined): BuildingExterior {
  const roof: Roof = { ...roofOf(ex) };
  if (value === undefined) delete roof.pitchDeg;
  else roof.pitchDeg = value;
  return { ...base(ex), roof };
}

/** Metres, one wall thickness for the whole building; `undefined` = the engine's 0.30 estimate again. */
export function setWallThickness(ex: BuildingExterior | null, value: number | undefined): BuildingExterior {
  const { wallThickness: _old, ...rest } = base(ex);
  return value === undefined ? rest : { ...rest, wallThickness: value };
}

/** Metres from the ground to the lowest floor; 0 or empty is the default and leaves no key. */
export function setFloorAboveGround(ex: BuildingExterior | null, value: number | undefined): BuildingExterior {
  const { ground: _old, ...rest } = base(ex);
  return value === undefined || value === 0 ? rest : { ...rest, ground: { ...ex?.ground, floorAboveGround: value } };
}

/** The user's answer for one scanned door (`RoomOpening.id`); it wins over the bulk answer. */
export function setDoorAnswer(ex: BuildingExterior | null, openingId: string, answer: ExteriorDoorAnswer): BuildingExterior {
  return { ...base(ex), doors: { ...ex?.doors, [openingId]: answer } };
}

/** "Hepsini balkon korkuluğu yap": every door still undecided becomes a balcony guard (explicit answers stay); `ASK` goes back to asking each door. */
export function setDoorsDefault(ex: BuildingExterior | null, value: 'BALCONY' | 'ASK'): BuildingExterior {
  return { ...base(ex), doorsDefault: value };
}

/** The entrance the user marked, a building-frame point rounded to a millimetre; `null` removes it. */
export function setEntrance(ex: BuildingExterior | null, point: { x: number; z: number } | null): BuildingExterior {
  const { entrance: _old, ...rest } = base(ex);
  return point ? { ...rest, entrance: { x: mm(point.x), z: mm(point.z) } } : rest;
}

/** Removes answers that no longer apply (the engine's `staleDoorAnswers`); the same object when there is nothing to remove. */
export function pruneDoors(ex: BuildingExterior, stale: readonly string[]): BuildingExterior {
  if (!ex.doors || !stale.some((k) => Object.prototype.hasOwnProperty.call(ex.doors, k))) return ex;
  const doors = Object.fromEntries(Object.entries(ex.doors).filter(([k]) => !stale.includes(k)));
  const { doors: _old, ...rest } = ex;
  return Object.keys(doors).length > 0 ? { ...rest, doors } : rest;
}

/** The object as the API would store it: the schema's defaults filled in (`roof.scope`, `doorsDefault`); an object the schema refuses is returned as it is. */
export function normalizeExterior(ex: BuildingExterior): BuildingExterior {
  const parsed = BuildingExteriorSchema.safeParse(ex);
  return parsed.success ? parsed.data : ex;
}

const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v;

/** An object that says nothing (only the version and the default `ASK`) is the same as no object. */
const isEmpty = (ex: BuildingExterior | null | undefined): boolean => {
  if (!ex) return true;
  const { v: _v, doorsDefault, ...rest } = normalizeExterior(ex);
  return doorsDefault === 'ASK' && Object.values(rest).every((x) => x === undefined);
};

/** Same meaning: equal after the schema defaults are filled in; `null` and an empty object are the same. */
export function sameExterior(a: BuildingExterior | null | undefined, b: BuildingExterior | null | undefined): boolean {
  if (isEmpty(a) || isEmpty(b)) return isEmpty(a) && isEmpty(b);
  return JSON.stringify(canon(normalizeExterior(a!))) === JSON.stringify(canon(normalizeExterior(b!)));
}

/** A typed number: comma or point; empty = `null` (no value); anything else (negative, exponent, text) = `'invalid'`. */
export function parseDecimal(text: string): number | null | 'invalid' {
  const s = text.trim().replace(',', '.');
  if (s === '') return null;
  return /^(\d+(\.\d+)?|\.\d+)$/.test(s) ? Number(s) : 'invalid';
}

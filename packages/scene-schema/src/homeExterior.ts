import { z } from 'zod';
import { MaterialRefSchema } from './index';

/**
 * P3-9 S1: the one small object that holds the exterior settings of a home (docs/tasks/mobile/P3-9-exterior-envelope.md §2.2).
 * Everything else about the envelope (outlines, facade segments, openings, balconies, roofs, meshes, the surroundings layout) is
 * derived from the scan plus this object and is never stored, so a rescan or a room move cannot leave stale ids.
 *
 * A null / absent `HomeExterior` means derived defaults (the engine's `resolveRoofSettings`), never an error. This is display
 * data only: nothing here edits a wall, and nothing here is a location (KVKK / CON-12: no address, coordinates or map data;
 * the `seed` is random and is never derived from a place).
 *
 * The schema is strict (unknown keys are rejected) and versioned (`v`) so a later slice can add `capture` as v2.
 * `MaterialRefSchema` is read lazily: it lives in `index.ts`, which re-exports this file.
 */

/**
 * Largest serialised `HomeExterior`, bytes. The spec said "< 2 kB"; S1b raises it to 3 kB because the per-door answers (up to
 * `HOME_EXTERIOR_DOORS_MAX` entries of about 58 bytes each for a uuid, up to 90 for a 64-character id; `RoomOpening.id` has no length rule) come on top of a roof, three finishes, a plot
 * and a handful of per-level finishes (about 2.5 kB in a realistic worst case); it stays a small column, never a document.
 */
export const HOME_EXTERIOR_MAX_BYTES = 3072;
export const HOME_EXTERIOR_BY_LEVEL_MAX = 40;
/** At most this many per-door answers (a home with more doors that open to an unscanned side is not expected). */
export const HOME_EXTERIOR_DOORS_MAX = 16;

export const ExteriorRoofTypeSchema = z.enum(['FLAT', 'GABLE', 'HIP', 'SHED']);
export type ExteriorRoofType = z.infer<typeof ExteriorRoofTypeSchema>;

/** A `#rrggbb` colour (same rule as `ColorHexSchema`, kept local so this file does not read `index.ts` at load time). */
const hex = z.string().length(7).regex(/^#[0-9a-f]{6}$/);
const material = z.lazy(() => MaterialRefSchema);
const num = (min: number, max: number) => z.number().finite().min(min).max(max);

export const ExteriorRoofSchema = z.strictObject({
  type: ExteriorRoofTypeSchema,
  /** Degrees; default 30 (SHED 12). */
  pitchDeg: num(5, 50).optional(),
  /** Eave overhang beyond the outer wall face, metres; default 0.5 (FLAT 0). */
  overhang: num(0, 1).optional(),
  /** GABLE ridge axis of the oriented rectangle of the roof patch; default LONG. */
  ridge: z.enum(['LONG', 'SHORT']).optional(),
  /** SHED: the direction the water runs off, plan azimuth in degrees (0 = -z, 90 = +x, clockwise); default across the shorter side. */
  fall: num(0, 360).optional(),
  /** FLAT: parapet height, metres; default 0.50 (1.10 when `accessible`). */
  parapet: num(0.15, 1.4).optional(),
  accessible: z.boolean().optional(),
  /** TOP: only the highest level's roof patches carry the roof, the others are flat terraces; ALL: every patch. */
  scope: z.enum(['TOP', 'ALL']).default('TOP'),
});
export type ExteriorRoof = z.infer<typeof ExteriorRoofSchema>;

export const ExteriorFacadeSchema = z.strictObject({
  wall: material.optional(),
  plinth: material.optional(),
  roofing: material.optional(),
  frames: hex.optional(),
  /** A finish per home level id; never keyed by derived segment ids. */
  byLevel: z.record(z.string().min(1).max(64), material).optional(),
});
export type ExteriorFacade = z.infer<typeof ExteriorFacadeSchema>;

export const ExteriorGroundSchema = z.strictObject({
  /** Metres from the ground to the lowest floor of the home, typed by the user; 0 (default) = today's ground plate. */
  floorAboveGround: num(0, 60).optional(),
});
export type ExteriorGround = z.infer<typeof ExteriorGroundSchema>;

export const ExteriorPlotSchema = z.strictObject({
  style: z.enum(['SUBURB', 'VILLAGE', 'CITY', 'NONE']),
  /** Random, stable per home; never derived from an address or a time. */
  seed: z.number().int().min(0).max(2 ** 31 - 1),
  width: num(12, 120).optional(),
  depth: num(12, 120).optional(),
});
export type ExteriorPlot = z.infer<typeof ExteriorPlotSchema>;

/**
 * What the user says about a scanned door that opens to the outside of the closed outline with nothing scanned behind it:
 * `BALCONY` (a balcony that was not scanned: the engine draws a guard across the door and the hint "Balkonu tara"),
 * `UNSCANNED_ROOM` (a room that was never scanned: plain wall), `EXTERIOR_DOOR` (a real door to the outside: an aperture, eligible as
 * the entrance). No answer yet = the door is drawn as plain wall and the engine reports it as undecided.
 */
export const ExteriorDoorAnswerSchema = z.enum(['BALCONY', 'UNSCANNED_ROOM', 'EXTERIOR_DOOR']);
export type ExteriorDoorAnswer = z.infer<typeof ExteriorDoorAnswerSchema>;

export const HomeExteriorSchema = z
  .strictObject({
    v: z.literal(1),
    roof: ExteriorRoofSchema.optional(),
    facade: ExteriorFacadeSchema.optional(),
    ground: ExteriorGroundSchema.optional(),
    plot: ExteriorPlotSchema.optional(),
    /** The answer per scanned opening id (`RoomOpening.id`); an answer for an opening that no longer needs one is ignored by the engine (stale). No location. */
    doors: z.record(z.string().min(1).max(64), ExteriorDoorAnswerSchema).optional(),
  })
  .superRefine((value, ctx) => {
    const byLevel = value.facade?.byLevel;
    if (byLevel && Object.keys(byLevel).length > HOME_EXTERIOR_BY_LEVEL_MAX)
      ctx.addIssue({ code: 'custom', path: ['facade', 'byLevel'], message: 'EXTERIOR_BY_LEVEL_TOO_MANY' });
    if (value.doors && Object.keys(value.doors).length > HOME_EXTERIOR_DOORS_MAX) ctx.addIssue({ code: 'custom', path: ['doors'], message: 'EXTERIOR_DOORS_TOO_MANY' });
    if (JSON.stringify(value).length > HOME_EXTERIOR_MAX_BYTES) ctx.addIssue({ code: 'custom', message: 'EXTERIOR_TOO_LARGE' });
  });
export type HomeExterior = z.infer<typeof HomeExteriorSchema>;

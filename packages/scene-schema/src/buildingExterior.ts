import { z } from 'zod';
import { ExteriorDoorAnswerSchema, ExteriorFacadeSchema, ExteriorGroundSchema, ExteriorPlotSchema, ExteriorRoofSchema, HOME_EXTERIOR_BY_LEVEL_MAX } from './homeExterior';

/**
 * P3-8e S3 (docs/tasks/mobile/P3-8e-building-exterior.md section 4.1 + Rev 2 + owner answers 2026-11-16): the one small object that holds the exterior
 * settings of a BUILDING (`buildings.exterior`). Everything else about the building envelope is derived from the placed units' scans plus this object
 * and is never stored. A null / absent object means derived defaults, never an error.
 *
 * Differences to `HomeExteriorSchema`: the roof defaults to HIP with scope WINGS (a stepped block gets one roof per wing; TOP / ALL stay possible), one
 * wall thickness for the whole building, door answers are per building (more doors than a home), a bulk door answer, and the entrance the user marked as a
 * point in the BUILDING frame (never a derived segment id; null = not marked: no road and no entrance are drawn). Display data only: no address, no
 * coordinates, no map data; the plot `seed` is random.
 */

/** Largest serialised `BuildingExterior`, bytes (a block has more door answers than a home: home 3072 B / 16 doors). */
export const BUILDING_EXTERIOR_MAX_BYTES = 8192;
/** At most this many per-door answers. */
export const BUILDING_EXTERIOR_DOORS_MAX = 64;

export const BuildingRoofScopeSchema = z.enum(['TOP', 'ALL', 'WINGS']);
export type BuildingRoofScope = z.infer<typeof BuildingRoofScopeSchema>;

/** The home roof with the building's defaults: HIP (kırma) and WINGS. Every other field is the home field (pitch, eave overhang, ridge, shed fall, parapet). */
export const BuildingRoofSchema = ExteriorRoofSchema.extend({
  type: ExteriorRoofSchema.shape.type.default('HIP'),
  scope: BuildingRoofScopeSchema.default('WINGS'),
});
export type BuildingRoof = z.infer<typeof BuildingRoofSchema>;

const coord = z.number().finite().min(-1e5).max(1e5);
/** A point in the building frame, metres (the API rounds it to a millimetre). */
export const BuildingEntranceSchema = z.strictObject({ x: coord, z: coord });
export type BuildingEntrance = z.infer<typeof BuildingEntranceSchema>;

export const BuildingExteriorSchema = z
  .strictObject({
    v: z.literal(1),
    /** One value for the whole building, metres (the engine's 0.30 estimate when absent). */
    wallThickness: z.number().finite().min(0.05).max(1).optional(),
    roof: BuildingRoofSchema.optional(),
    /** `byLevel` is keyed by BUILDING level id. */
    facade: ExteriorFacadeSchema.optional(),
    ground: ExteriorGroundSchema.optional(),
    plot: ExteriorPlotSchema.optional(),
    /** Where the user marked the building entrance (building frame); null / absent = not marked yet: nothing is drawn for it. */
    entrance: BuildingEntranceSchema.nullable().optional(),
    /** The answer per scanned opening id (`RoomOpening.id`); building wide, wins over a unit's own `homes.exterior.doors`. */
    doors: z.record(z.string().min(1).max(64), ExteriorDoorAnswerSchema).optional(),
    /** The bulk answer for doors still undecided ("make all balcony guards"); ASK = each door is asked. */
    doorsDefault: z.enum(['BALCONY', 'ASK']).default('ASK'),
  })
  .superRefine((value, ctx) => {
    const byLevel = value.facade?.byLevel;
    if (byLevel && Object.keys(byLevel).length > HOME_EXTERIOR_BY_LEVEL_MAX)
      ctx.addIssue({ code: 'custom', path: ['facade', 'byLevel'], message: 'EXTERIOR_BY_LEVEL_TOO_MANY' });
    if (value.doors && Object.keys(value.doors).length > BUILDING_EXTERIOR_DOORS_MAX) ctx.addIssue({ code: 'custom', path: ['doors'], message: 'EXTERIOR_DOORS_TOO_MANY' });
    if (JSON.stringify(value).length > BUILDING_EXTERIOR_MAX_BYTES) ctx.addIssue({ code: 'custom', message: 'EXTERIOR_TOO_LARGE' });
  });
export type BuildingExterior = z.infer<typeof BuildingExteriorSchema>;

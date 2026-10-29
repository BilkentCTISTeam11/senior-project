import { z } from 'zod';
import { providerSchema } from '../provider-schema';

/**
 * The model-facing room plan (AI-05). Sentinels instead of nullables: the provider rejects more than 16 union-typed
 * parameters per schema (AI-04, "Structured-output schema rules"), so this schema has 0 union-typed parameters and 0
 * optional properties. Meaning of "not given":
 *   strings '' | numbers 0 (sillHeight and edge: -1) | enums 'NONE' / 'DEFAULT'
 * Enum members are listed in sorted order so the compiled grammar stays cacheable.
 */
export const COMPASS = ['NONE', 'E', 'N', 'S', 'W'] as const;
export const PLACEMENT = ['CENTRED', 'DEFAULT', 'FROM_END', 'FROM_START', 'NEAR_END', 'NEAR_START', 'ROOM_CENTRE'] as const;
export const MAX_PLAN_VERTICES = 40;
export const MAX_PLAN_OPENINGS = 20;
export const MAX_PLAN_STRUCTURES = 20;
export const MAX_PLAN_NOTES = 5;

const Compass = z.enum(COMPASS);
const Placement = z.enum(PLACEMENT);

/** RECT rooms use `compass`; POLYGON rooms use `edge` (index in `vertices`). `'NONE'` and `-1` mean "not used". */
const WallRef = { compass: Compass, edge: z.number().int() };

export const RoomPlanSchema = z.object({
  name: z.string().max(80),
  shapeKind: z.enum(['POLYGON', 'RECT']),
  width: z.number(),
  depth: z.number(),
  vertices: z.array(z.object({ x: z.number(), z: z.number() }).strict()).max(MAX_PLAN_VERTICES),
  ceilingHeight: z.number(),
  openings: z.array(z.object({
    type: z.enum(['DOOR', 'OPENING', 'WINDOW']),
    ...WallRef,
    width: z.number(),
    height: z.number(),
    sillHeight: z.number(),
    placement: Placement,
    distance: z.number(),
  }).strict()).max(MAX_PLAN_OPENINGS),
  structures: z.array(z.object({
    kind: z.enum(['COLUMN', 'WALL']),
    shape: z.enum(['RECT', 'ROUND']),
    ...WallRef,
    placement: Placement,
    distance: z.number(),
    size: z.number(),
    inset: z.number(),
    length: z.number(),
    thickness: z.number(),
  }).strict()).max(MAX_PLAN_STRUCTURES),
  notes: z.array(z.string().max(160)).max(MAX_PLAN_NOTES),
}).strict();

export type RoomPlan = z.infer<typeof RoomPlanSchema>;
export type PlanOpening = RoomPlan['openings'][number];
export type PlanStructure = RoomPlan['structures'][number];

/** The one provider schema of the room feature, through the shared converter (fails the build above 16 union params). */
export const roomPlanProvider = providerSchema(RoomPlanSchema);

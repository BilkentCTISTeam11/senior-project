import { z } from 'zod';
import { providerSchema } from '../provider-schema';

/**
 * The model-facing room plan (AI-05). Sentinels instead of nullables: the provider rejects more than 16 union-typed
 * parameters per schema (AI-04, "Structured-output schema rules"), so this schema has 0 union-typed parameters and 0
 * optional properties. Meaning of "not given":
 *   strings '' | numbers 0 (sillHeight and edge: -1) | enums 'NONE' / 'DEFAULT' (opening `size` too)
 * Enum members are listed in sorted order so the compiled grammar stays cacheable.
 */
export const COMPASS = ['NONE', 'E', 'N', 'S', 'W'] as const;
export const PLACEMENT = ['CENTRED', 'DEFAULT', 'FROM_END', 'FROM_START', 'NEAR_END', 'NEAR_START', 'ROOM_CENTRE'] as const;
/** E6g size hint of an opening ("geniş" = WIDE, "dar" = NARROW); only windows without a given width read it. */
export const OPENING_SIZE_HINT = ['DEFAULT', 'NARROW', 'WIDE'] as const;
export const OPENING_SWING = ['DEFAULT', 'INWARD_LEFT', 'INWARD_RIGHT', 'NONE', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'] as const;
export const MAX_PLAN_VERTICES = 40;
export const MAX_PLAN_OPENINGS = 20;
export const MAX_PLAN_STRUCTURES = 20;
export const MAX_PLAN_NOTES = 8;

const Compass = z.enum(COMPASS);
const Placement = z.enum(PLACEMENT);

/** RECT rooms use `compass`; POLYGON rooms use `edge` (index in `vertices`). `'NONE'` and `-1` mean "not used". */
const WallRef = { compass: Compass, edge: z.number().int() };

/**
 * The room plan in two strengths over one shape. `strict` carries the length and array bounds (`maxLength` reaches the
 * provider schema; `.max` on arrays is stripped by the converter) and is what the provider schema and the prompt examples
 * are checked against. The service parses the model's answer with the loose one: an over-long name, note or list is not a
 * shape failure (that would be an un-retried `AI_INVALID_OUTPUT`), the normaliser truncates, caps or reports it as a coded
 * error that the one retry can fix.
 */
const buildRoomPlan = (strict: boolean) => {
  const str = (max: number) => (strict ? z.string().max(max) : z.string());
  const list = <T extends z.ZodTypeAny>(item: T, max: number) => (strict ? z.array(item).max(max) : z.array(item));
  return z.object({
    name: str(80),
    shapeKind: z.enum(['POLYGON', 'RECT']),
    width: z.number(),
    depth: z.number(),
    vertices: list(z.object({ x: z.number(), z: z.number() }).strict(), MAX_PLAN_VERTICES),
    ceilingHeight: z.number(),
    openings: list(z.object({
      type: z.enum(['DOOR', 'OPENING', 'WINDOW']),
      ...WallRef,
      width: z.number(),
      height: z.number(),
      size: z.enum(OPENING_SIZE_HINT),
      swing: z.enum(OPENING_SWING),
      sillHeight: z.number(),
      placement: Placement,
      distance: z.number(),
    }).strict(), MAX_PLAN_OPENINGS),
    structures: list(z.object({
      kind: z.enum(['COLUMN', 'WALL']),
      shape: z.enum(['RECT', 'ROUND']),
      ...WallRef,
      placement: Placement,
      distance: z.number(),
      size: z.number(),
      inset: z.number(),
      length: z.number(),
      thickness: z.number(),
    }).strict(), MAX_PLAN_STRUCTURES),
    notes: list(str(160), MAX_PLAN_NOTES),
  }).strict();
};

/** Provider-facing schema source (bounds included); also what the prompt examples must satisfy. */
export const RoomPlanSchema = buildRoomPlan(true);
/** What the service parses the model's JSON with: same shape, no length or array bounds (the normaliser enforces them). */
export const RoomPlanParseSchema = buildRoomPlan(false);

export type RoomPlan = z.infer<typeof RoomPlanSchema>;
export type PlanOpening = RoomPlan['openings'][number];
export type PlanStructure = RoomPlan['structures'][number];

/** The one provider schema of the room feature, through the shared converter (fails the build above 16 union params). */
export const roomPlanProvider = providerSchema(RoomPlanSchema);

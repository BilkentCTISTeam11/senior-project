import { z } from 'zod';

/**
 * PRO-V2-12 (docs/tasks/pro/PRO-V2-12-electrical-plan.md; capability `electrical-points-v1`, flag ELECTRICAL_PLAN_ENABLED): sockets, switches
 * and data points of one design, and which switch belongs to which lights.
 *
 * The schema checks the shape only. How many entries a design may hold, its bytes and ids that stand twice are checked when it is saved
 * (`electricalSaveIssue` in the engine), so a stored design stays readable. References are plain strings: one that leads nowhere is no
 * error, and one with an unknown prefix is kept.
 */

// eslint-disable-next-line no-control-regex -- U+0000 is exactly what the database refuses
const UNSTORABLE = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
/** Text of `length` characters at most, without what the database cannot store in JSON: NUL and half a surrogate pair. */
const text = (length: number) => z.string().min(1).max(length).refine((value) => !UNSTORABLE.test(value), 'must not contain NUL or half a surrogate pair');

/**
 * The wall a point stands on (the shape of `KitchenRunWallRefSchema`), read with `resolveWall` against the effective room: a room wall, or one side of an interior wall. A lining is
 * not a wall: a point on it names the room wall behind it.
 */
export const ElectricalWallRefSchema = z.union([
  z.object({ wallId: text(64) }).strict(),
  z.object({ structureId: text(64), side: z.enum(['A', 'B']) }).strict(),
]);
export type ElectricalWallRef = z.infer<typeof ElectricalWallRefSchema>;

const PointIdSchema = text(16);
/** `item:<id>` a placed product, `dz:<id>` a design zone, `cap:<id>` a scanned light, `pt:<id>` a point of the kind WALL_LIGHT. */
export const LightRefSchema = text(72);

export const ElectricalPointSchema = z.object({
  id: PointIdSchema,
  /** One of `ELECTRICAL_KINDS` in the engine; a kind of a newer version is kept. */
  kind: text(32),
  on: ElectricalWallRefSchema,
  /** Metres from the start of the wall segment (`resolveWall(room, on).segment`, also for side B) to the middle of the plate. */
  along: z.number().finite().min(0).max(1000),
  /** Metres from the main finished floor of the room to the middle of the plate. */
  height: z.number().finite().min(0).max(20),
  /** Already in the wall. */
  existing: z.literal(true).optional(),
});
export type ElectricalPoint = z.infer<typeof ElectricalPointSchema>;

/** Lights that are switched together, and the switches that do it. */
export const ElectricalControlSchema = z.object({
  id: PointIdSchema,
  switches: z.array(PointIdSchema),
  /** The switch is in another room. */
  outside: z.literal(true).optional(),
  lights: z.array(LightRefSchema),
});
export type ElectricalControl = z.infer<typeof ElectricalControlSchema>;

export const ElectricalSchema = z.object({
  points: z.array(ElectricalPointSchema),
  controls: z.array(ElectricalControlSchema),
  /** Products of an unknown kind that the user said are no lights. */
  notLights: z.array(LightRefSchema).optional(),
});
export type Electrical = z.infer<typeof ElectricalSchema>;

/** What one design may hold when it is saved; `lights` counts the references of all controls and of `notLights`. */
export const ELECTRICAL_LIMITS = { points: 48, controls: 24, lights: 64, bytes: 13 * 1024 } as const;

/** Nothing in any list: such a field is not stored, so the design needs no capability. */
export const isEmptyElectrical = (electrical: Electrical): boolean =>
  electrical.points.length === 0 && electrical.controls.length === 0 && !electrical.notLights?.length;

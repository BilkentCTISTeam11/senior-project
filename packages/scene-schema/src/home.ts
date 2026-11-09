import { z } from 'zod';

/**
 * P3-0 home model (docs/tasks/mobile/P3-0-home-model.md §6). A home is a graph of spaces placed in one home frame.
 * The home frame uses the RoomDocument convention (metres, Y-up, points as [x, z], CON-07). A space maps its room's
 * local frame into the home frame:
 *
 *   home = R_y(rotationY) · local + (x, levelElevation + elevation, z)
 *
 * R_y is a right-handed rotation about +Y (the Three.js `rotation.y` convention):
 *   x' =  x·cos θ + z·sin θ
 *   z' = −x·sin θ + z·cos θ
 */

/** Largest |x| / |z| of a space origin in the home frame, metres. */
export const HOME_MAX_OFFSET = 10_000;
/** Largest |elevation| of a level or of a space relative to its level, metres. */
export const HOME_MAX_ELEVATION = 500;

export const SpaceKindSchema = z.enum(['ROOM', 'CORRIDOR', 'STAIR_HALL', 'OUTDOOR', 'OTHER']);
export type SpaceKind = z.infer<typeof SpaceKindSchema>;

export const ConnectionKindSchema = z.enum(['DOOR', 'OPENING', 'STAIR', 'RAMP', 'LIFT']);
export type ConnectionKind = z.infer<typeof ConnectionKindSchema>;

export const HomeSpaceTransformSchema = z.object({
  x: z.number().finite().min(-HOME_MAX_OFFSET).max(HOME_MAX_OFFSET),
  z: z.number().finite().min(-HOME_MAX_OFFSET).max(HOME_MAX_OFFSET),
  rotationY: z.number().finite(),
  elevation: z.number().finite().min(-HOME_MAX_ELEVATION).max(HOME_MAX_ELEVATION),
});
export type HomeSpaceTransform = z.infer<typeof HomeSpaceTransformSchema>;

/** Largest serialised connection `params`, bytes (enforced by the API; the schema keeps a 40-step stair below it). */
export const CONNECTION_PARAMS_MAX_BYTES = 4096;

const finiteIn = (min: number, max: number) => z.number().finite().min(min).max(max);

/**
 * One riser of an uneven stair, the going of the tread after it, and an optional flat after that tread (P3-6 §5 R1).
 * The last riser lands on the upper floor, so the last entry has no tread: its `going` is optional and ignored (every
 * earlier entry needs one; checked in `StairParamsSchema`).
 */
export const StairStepSchema = z.strictObject({
  rise: finiteIn(0.05, 0.4),
  going: finiteIn(0.15, 0.6).optional(),
  flatAfter: finiteIn(0, 10).optional(),
});
export type StairStep = z.infer<typeof StairStepSchema>;

/** P3-6e: what turns a quarter of a L/U stair: a flat landing (default) or pie-shaped winders (rev 2 R1). */
export const StairLandingSchema = z.strictObject({
  kind: z.enum(['LANDING', 'WINDERS']),
  /** Winders per quarter turn (default 3). */
  winderCount: z.number().int().min(2).max(4).optional(),
  /** L winders: pivot offset from the inner corner along both flights, m (default 0.15). */
  innerRadius: finiteIn(0.1, 0.4).optional(),
});
export type StairLanding = z.infer<typeof StairLandingSchema>;

/** P3-6e: the well between the two flights of a U stair (rev 2 R7); `column` / `infill` go with their mode only. */
export const StairWellSchema = z.strictObject({
  mode: z.enum(['OPEN', 'COLUMN', 'INFILL']),
  column: z.strictObject({ shape: z.enum(['SQUARE', 'ROUND']), size: finiteIn(0.1, 0.4) }).optional(),
  infill: z
    .strictObject({
      kind: z.enum(['LOW_WALL', 'FULL']),
      /** LOW_WALL: height above the nosing line, 0.3–1.2 m (required for LOW_WALL, ignored for FULL). */
      height: finiteIn(0.3, 1.2).optional(),
      handrailOnTop: z.boolean().optional(),
    })
    .optional(),
});
export type StairWell = z.infer<typeof StairWellSchema>;

/** One side's railing along the flights; `height` is the flight height (0.90–1.30 m, default 0.90). */
export const StairRailingSchema = z.strictObject({
  kind: z.enum(['NONE', 'BALUSTER', 'GLASS', 'BAR']),
  height: finiteIn(0.9, 1.3).optional(),
  spacing: finiteIn(0.08, 0.15).optional(),
});
export type StairRailing = z.infer<typeof StairRailingSchema>;

export const StairRailingsSchema = z.strictObject({
  inner: StairRailingSchema.optional(),
  outer: StairRailingSchema.optional(),
  /** Landing, well and stairwell-guard height, 1.10–1.30 m (default 1.10). */
  edgeHeight: finiteIn(1.1, 1.3).optional(),
  wallHandrail: z.enum(['NONE', 'LEFT', 'RIGHT', 'BOTH']).optional(),
  newel: z
    .strictObject({ at: z.enum(['NONE', 'START', 'TURNS', 'START_TURNS']), finial: z.enum(['FLAT', 'BALL']).optional() })
    .optional(),
  /** Balustrade along the upper stairwell opening (default true). */
  stairwellGuard: z.boolean().optional(),
});
export type StairRailings = z.infer<typeof StairRailingsSchema>;

/**
 * Parametric stair of a STAIR connection (docs/tasks/mobile/P3-6-stairs.md §5 rev 2). Home frame, metres. `origin` is the
 * centre of the first riser's face on the lower floor; `bottomLanding` extends backwards from it; the walking direction
 * is rotateY([1, 0], direction). The rise is never stored: it is the floor-height difference of the two spaces.
 * `steps`, when present (STRAIGHT only), overrides `riserCount`, `treadDepth` and `flightSplit`.
 */
export const StairParamsSchema = z
  .strictObject({
    version: z.union([z.literal(1), z.literal(2)]),
    type: z.enum(['STRAIGHT', 'L', 'U']),
    origin: z.tuple([finiteIn(-HOME_MAX_OFFSET, HOME_MAX_OFFSET), finiteIn(-HOME_MAX_OFFSET, HOME_MAX_OFFSET)]),
    direction: z.number().finite(),
    width: finiteIn(0.5, 3),
    riserCount: z.number().int().min(2).max(40),
    treadDepth: finiteIn(0.15, 0.5),
    turn: z.enum(['LEFT', 'RIGHT']).optional(),
    flightSplit: z.number().int().min(1).max(39).optional(),
    landingDepth: finiteIn(0.5, 3).optional(),
    flightGap: finiteIn(0, 0.5).optional(),
    bottomLanding: finiteIn(0, 5).optional(),
    topLanding: finiteIn(0, 5).optional(),
    nosing: finiteIn(0, 0.05).optional(),
    openRisers: z.boolean().optional(),
    wallSide: z.enum(['LEFT', 'RIGHT', 'BOTH', 'NONE']).optional(),
    steps: z.array(StairStepSchema).min(1).max(40).optional(),
    // version 2 (P3-6e); a v1 stair has none of these and reads as their defaults (`normalizeStairParams`)
    landing: StairLandingSchema.optional(),
    well: StairWellSchema.optional(),
    railings: StairRailingsSchema.optional(),
  })
  .superRefine((p, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    if (p.version === 1) {
      for (const k of ['landing', 'well', 'railings'] as const) if (p[k] !== undefined) issue([k], `${k} needs version 2`);
    }
    if (p.landing?.kind === 'WINDERS') {
      if (p.type === 'STRAIGHT') issue(['landing', 'kind'], 'winders are only supported for L and U stairs');
      else if (p.type === 'U' && (p.flightGap ?? 0) < 0.2 - 1e-9) issue(['flightGap'], 'U winders need flightGap of at least 0.20');
    }
    if (p.well !== undefined) {
      const w = p.well;
      if (p.type !== 'U' || (p.flightGap ?? 0) <= 0) issue(['well', 'mode'], 'a well needs a U stair with flightGap > 0');
      if (w.mode === 'COLUMN') {
        if (w.column === undefined) issue(['well', 'column'], 'mode COLUMN needs column');
        else if (p.flightGap !== undefined && w.column.size >= p.flightGap) issue(['well', 'column', 'size'], 'column size must be smaller than flightGap');
      } else if (w.column !== undefined) issue(['well', 'column'], 'column needs mode COLUMN');
      if (w.mode === 'INFILL') {
        if (w.infill === undefined) issue(['well', 'infill'], 'mode INFILL needs infill');
        else if (w.infill.kind === 'LOW_WALL' && w.infill.height === undefined) issue(['well', 'infill', 'height'], 'LOW_WALL needs height');
      } else if (w.infill !== undefined) issue(['well', 'infill'], 'infill needs mode INFILL');
    }
    if (p.steps !== undefined && p.type !== 'STRAIGHT')
      ctx.addIssue({ code: 'custom', path: ['steps'], message: 'steps are only supported for STRAIGHT stairs' });
    p.steps?.forEach((step, i) => {
      if (i < p.steps!.length - 1 && step.going === undefined)
        ctx.addIssue({ code: 'custom', path: ['steps', i, 'going'], message: 'going is required except on the last step' });
    });
    if (p.type === 'STRAIGHT') return;
    if (p.turn === undefined) ctx.addIssue({ code: 'custom', path: ['turn'], message: `${p.type} stairs need turn` });
    if (p.flightSplit === undefined || p.flightSplit < 1 || p.flightSplit > p.riserCount - 1)
      ctx.addIssue({ code: 'custom', path: ['flightSplit'], message: `${p.type} stairs need flightSplit from 1 to riserCount − 1` });
  });
export type StairParams = z.infer<typeof StairParamsSchema>;

export const STAIR_RAILING_DEFAULT: Required<StairRailing> = { kind: 'NONE', height: 0.9, spacing: 0.12 };

/** `StairParams` with every P3-6e field present (defaults filled in). */
export type NormalizedStairParams = Omit<StairParams, 'version' | 'landing' | 'well' | 'railings'> & {
  version: 2;
  landing: Required<StairLanding>;
  well: StairWell;
  railings: {
    inner: Required<StairRailing>;
    outer: Required<StairRailing>;
    edgeHeight: number;
    wallHandrail: 'NONE' | 'LEFT' | 'RIGHT' | 'BOTH';
    newel: { at: 'NONE' | 'START' | 'TURNS' | 'START_TURNS'; finial: 'FLAT' | 'BALL' };
    stairwellGuard: boolean;
  };
};

/** Pure: reads a v1 or v2 stair as v2 with defaults for every field it does not set (the input is not modified). */
export function normalizeStairParams(p: StairParams): NormalizedStairParams {
  const r = p.railings;
  const side = (s: StairRailing | undefined): Required<StairRailing> => ({ ...STAIR_RAILING_DEFAULT, ...stripUndefined(s) });
  return {
    ...p,
    version: 2,
    landing: { kind: 'LANDING', winderCount: 3, innerRadius: 0.15, ...stripUndefined(p.landing) },
    well: p.well ?? { mode: 'OPEN' },
    railings: {
      inner: side(r?.inner),
      outer: side(r?.outer),
      edgeHeight: r?.edgeHeight ?? 1.1,
      wallHandrail: r?.wallHandrail ?? 'NONE',
      newel: { at: 'NONE', finial: 'FLAT', ...stripUndefined(r?.newel) },
      stairwellGuard: r?.stairwellGuard ?? true,
    },
  };
}
function stripUndefined<T extends object>(o: T | undefined): Partial<T> {
  return o === undefined ? {} : (Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>);
}

const NoConnectionParamsSchema = z.strictObject({});

/** Kind-specific connection parameters: STAIR takes `StairParams`, every other kind accepts none (`{}`). */
export function connectionParamsSchemaFor(kind: ConnectionKind) {
  return kind === 'STAIR' ? StairParamsSchema : NoConnectionParamsSchema;
}

export const HomeSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  levelCount: z.number().int().nonnegative(),
  spaceCount: z.number().int().nonnegative(),
  primaryRoomId: z.string().nullable(),
  updatedAt: z.string(),
});
export type HomeSummary = z.infer<typeof HomeSummarySchema>;

/** A point in the home frame: horizontal [x, z] plus its floor height y. */
export interface HomePoint {
  x: number;
  y: number;
  z: number;
}

type Transform = Pick<HomeSpaceTransform, 'x' | 'z' | 'rotationY' | 'elevation'>;

/** Rotates a horizontal [x, z] vector by `theta` about +Y. */
export function rotateY([x, z]: readonly [number, number], theta: number): [number, number] {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [x * c + z * s, -x * s + z * c];
}

/** Room-local [x, z] (on the room's floor) → home frame. */
export function spaceToHome(space: Transform, levelElevation: number, local: readonly [number, number]): HomePoint {
  const [rx, rz] = rotateY(local, space.rotationY);
  return { x: rx + space.x, y: levelElevation + space.elevation, z: rz + space.z };
}

/** Home-frame [x, z] → room-local [x, z]; the inverse of `spaceToHome` on the horizontal plane. */
export function homeToSpace(space: Transform, home: readonly [number, number]): [number, number] {
  return rotateY([home[0] - space.x, home[1] - space.z], -space.rotationY);
}

/**
 * Origin compensation (P3-0 §5.3, B4). A room edit re-anchors the polygon so its minimum corner sits at the local
 * origin. When that origin moves from `oldMin` to `newMin` (both in the previous local frame's units, i.e. the raw
 * minimum of the edited polygon before re-anchoring is `newMin` and the stored one was `oldMin`), the space moves by
 * R_y(rotationY)·(newMin − oldMin) so the room stays still in the home frame.
 */
export function compensateOriginShift<T extends Pick<Transform, 'x' | 'z' | 'rotationY'>>(
  space: T,
  oldMin: readonly [number, number],
  newMin: readonly [number, number],
): T {
  const [dx, dz] = rotateY([newMin[0] - oldMin[0], newMin[1] - oldMin[1]], space.rotationY);
  return { ...space, x: space.x + dx, z: space.z + dz };
}

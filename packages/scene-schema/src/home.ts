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
  /** BALUSTER only: SQUARE (default) or TURNED (lathe profile with a bulb and a neck). Ignored by the other kinds. */
  style: z.enum(['SQUARE', 'TURNED']).optional(),
});
export type StairRailing = z.infer<typeof StairRailingSchema>;

/** P3-6h: the stairwell guard (the balustrade along the upper opening), independent of the flight sides. */
export const StairGuardSchema = z.strictObject({
  style: z.enum(['SQUARE', 'TURNED']).optional(),
});
export type StairGuard = z.infer<typeof StairGuardSchema>;

/** P3-6h: width (diameter) of the neck of a TURNED baluster, m; the clear gap of a TURNED baluster railing is spacing - this. */
export const STAIR_TURNED_NECK_WIDTH = 0.02;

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
  /** P3-6h: style of the stairwell guard's balusters; absent = SQUARE. */
  guard: StairGuardSchema.optional(),
});
export type StairRailings = z.infer<typeof StairRailingsSchema>;

/** P3-6f: the radial stair types (spiral = central pole, helical = open well). They need params `version` 3. */
export const RADIAL_STAIR_TYPES = ['SPIRAL', 'HELICAL'] as const;
export function isRadialStairType(type: string): type is (typeof RADIAL_STAIR_TYPES)[number] {
  return type === 'SPIRAL' || type === 'HELICAL';
}

/**
 * P3-6f: radial geometry. For SPIRAL, `innerRadius` is the pole radius (0.04-0.15 m); for HELICAL it is the open well
 * radius (0.15-1.0 m). `totalAngle` (degrees) runs from the first riser to the arrival edge; `rotation` is the walking
 * sense seen in plan (x right, z down).
 */
export const StairRadialSchema = z.strictObject({
  outerRadius: finiteIn(0.6, 1.5),
  innerRadius: finiteIn(0.04, 1),
  totalAngle: finiteIn(90, 450),
  rotation: z.enum(['CW', 'CCW']),
});
export type StairRadial = z.infer<typeof StairRadialSchema>;

/** Smallest clear walkway (outer - inner radius) of a radial stair, m. */
export const RADIAL_MIN_WALKWAY = 0.45;

/**
 * P3-6f R2/R9: the values a radial stair derives from its geometry. The walking line is at mid-width when the walkway is
 * at most 1.0 m, otherwise 0.40 m from the inner edge (SPIRAL: from the pole surface). `width` and `treadDepth` of a
 * radial stair are stored for the schema's sake but are inert: they must equal `width` and `treadDepth` here (1 mm).
 */
export function radialDerived(radial: StairRadial, riserCount: number): { walkway: number; walkR: number; going: number; width: number; treadDepth: number } {
  const walkway = radial.outerRadius - radial.innerRadius;
  const walkR = radial.innerRadius + (walkway <= 1 + 1e-9 ? walkway / 2 : 0.4);
  const going = (walkR * ((radial.totalAngle * Math.PI) / 180)) / Math.max(1, riserCount);
  return { walkway, walkR, going, width: Math.min(3, Math.max(0.5, walkway)), treadDepth: Math.min(0.5, Math.max(0.15, going)) };
}

/**
 * Parametric stair of a STAIR connection (docs/tasks/mobile/P3-6-stairs.md §5 rev 2). Home frame, metres. `origin` is the
 * centre of the first riser's face on the lower floor; `bottomLanding` extends backwards from it; the walking direction
 * is rotateY([1, 0], direction). The rise is never stored: it is the floor-height difference of the two spaces.
 * `steps`, when present (STRAIGHT only), overrides `riserCount`, `treadDepth` and `flightSplit`.
 * P3-6f: SPIRAL and HELICAL need `version` 3 and `radial` (and only they may have either). They reuse `origin` as the
 * centre and `direction` (radians) as the start angle; `width` and `treadDepth` are derived and inert (`radialDerived`);
 * `turn`, `flightSplit`, `landingDepth`, `flightGap`, `bottomLanding`, `topLanding`, `nosing`, `openRisers`, `steps`,
 * `landing` and `well` are not allowed. `railings` and `wallSide` stay.
 */
export const StairParamsSchema = z
  .strictObject({
    version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    type: z.enum(['STRAIGHT', 'L', 'U', 'SPIRAL', 'HELICAL']),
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
    // version 3 (P3-6f): radial types only
    radial: StairRadialSchema.optional(),
  })
  .superRefine((p, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    if (isRadialStairType(p.type)) {
      if (p.version !== 3) issue(['version'], `${p.type} stairs need version 3`);
      const r = p.radial;
      if (r === undefined) issue(['radial'], `${p.type} stairs need radial`);
      else {
        const [lo, hi] = p.type === 'SPIRAL' ? [0.04, 0.15] : [0.15, 1];
        if (r.innerRadius < lo - 1e-9 || r.innerRadius > hi + 1e-9)
          issue(['radial', 'innerRadius'], `${p.type} innerRadius must be ${lo}-${hi}`);
        if (r.outerRadius - r.innerRadius < RADIAL_MIN_WALKWAY - 1e-9)
          issue(['radial', 'outerRadius'], `outerRadius must exceed innerRadius by at least ${RADIAL_MIN_WALKWAY}`);
        else {
          const d = radialDerived(r, p.riserCount);
          if (Math.abs(p.width - d.width) > 0.001) issue(['width'], `width of a ${p.type} stair is derived: ${d.width.toFixed(3)} (outer - inner radius)`);
          if (Math.abs(p.treadDepth - d.treadDepth) > 0.001)
            issue(['treadDepth'], `treadDepth of a ${p.type} stair is derived: ${d.treadDepth.toFixed(3)} (walking-line going)`);
        }
      }
      for (const k of ['turn', 'flightSplit', 'landing', 'well', 'steps', 'landingDepth', 'flightGap', 'bottomLanding', 'topLanding', 'nosing', 'openRisers'] as const)
        if (p[k] !== undefined) issue([k], `${k} is not allowed for ${p.type} stairs`);
      return;
    }
    if (p.radial !== undefined) issue(['radial'], 'radial needs a SPIRAL or HELICAL stair');
    if (p.version === 3) issue(['version'], 'version 3 is only for SPIRAL and HELICAL stairs');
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

export const STAIR_RAILING_DEFAULT: Required<StairRailing> = { kind: 'NONE', height: 0.9, spacing: 0.12, style: 'SQUARE' };

/** `StairParams` with every P3-6e field present (defaults filled in); version 2, or 3 for the radial types. */
export type NormalizedStairParams = Omit<StairParams, 'version' | 'landing' | 'well' | 'railings'> & {
  version: 2 | 3;
  landing: Required<StairLanding>;
  well: StairWell;
  railings: {
    inner: Required<StairRailing>;
    outer: Required<StairRailing>;
    edgeHeight: number;
    wallHandrail: 'NONE' | 'LEFT' | 'RIGHT' | 'BOTH';
    newel: { at: 'NONE' | 'START' | 'TURNS' | 'START_TURNS'; finial: 'FLAT' | 'BALL' };
    stairwellGuard: boolean;
    guard: { style: 'SQUARE' | 'TURNED' };
  };
};

/**
 * Pure: reads a v1, v2 or v3 stair as v2 (v3 for radial types) with defaults for every field it does not set (the input
 * is not modified). READ-ONLY VIEW: the result is only ever read by the editor and the engine; it must never be sent to
 * the API or re-validated (it carries defaults the stored params do not). For v3 (radial) `landing` and `well` are NOT
 * filled in (they do not exist for radial stairs), although the type says they are: radial code must not read them.
 */
export function normalizeStairParams(p: StairParams): NormalizedStairParams {
  const r = p.railings;
  const side = (s: StairRailing | undefined): Required<StairRailing> => ({ ...STAIR_RAILING_DEFAULT, ...stripUndefined(s) });
  const radial = p.version === 3;
  return {
    ...p,
    version: radial ? 3 : 2,
    ...(radial ? {} : { landing: { kind: 'LANDING', winderCount: 2, innerRadius: 0.15, ...stripUndefined(p.landing) }, well: p.well ?? { mode: 'OPEN' } }),
    railings: {
      inner: side(r?.inner),
      outer: side(r?.outer),
      edgeHeight: r?.edgeHeight ?? 1.1,
      wallHandrail: r?.wallHandrail ?? 'NONE',
      newel: { at: 'NONE', finial: 'FLAT', ...stripUndefined(r?.newel) },
      stairwellGuard: r?.stairwellGuard ?? true,
      guard: { style: r?.guard?.style ?? 'SQUARE' },
    },
  } as NormalizedStairParams;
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

/**
 * CV2-16e0b (spec 2.2, 3.1, 7): the shared catalogue-side contract of a stretchable product: its `product_param_specs` row
 * (`ProductParamSpec`) and the worker-derived stretch-kit measurements (`ParamKit`). The API, the importer (16e0f) and the
 * engine (`itemDims`, `validateScene`) all import it from here so the rules cannot drift apart.
 */
import { z } from 'zod';

/**
 * CV2-16e0a: schema-level hard ceilings (metres) for a stored `params` value, so a scene can never carry absurd sizes.
 * The per-product range (`product_param_specs`) is the real rule. Defined here (not in index.ts) to keep this file free of cycles.
 */
export const PARAM_MAX_M = { width: 12, depth: 4, height: 4 } as const;

/** Hard ceiling of repeated slices for any product (spec 2.2); a product's own `maxSlices` is at most this. */
export const PARAM_MAX_SLICES_CEILING = 128;
/** The default per-product slice cap. */
export const PARAM_DEFAULT_MAX_SLICES = 64;
/** `(max - min)` must be a multiple of `step` within this tolerance (spec 2.2). */
export const PARAM_STEP_TOLERANCE = 1e-6;

export const PARAM_AXIS_NAMES = ['width', 'depth', 'height'] as const;
export const ParamAxisNameSchema = z.enum(PARAM_AXIS_NAMES);
export type ParamAxisName = z.infer<typeof ParamAxisNameSchema>;

export const PARAM_MODES = ['SCALE', 'REPEAT'] as const;
export const PARAM_PRICE_UNITS = ['PIECE', 'METRE', 'M2', 'SLICE'] as const;
export const ParamPriceUnitSchema = z.enum(PARAM_PRICE_UNITS);
export type ParamPriceUnit = z.infer<typeof ParamPriceUnitSchema>;

/** The host kinds a spec may allow (the `PlacedItemHost` kinds; `ITEM` is not accepted in 16e0). */
export const PARAM_HOST_KINDS = ['RAIL', 'OPENING', 'WALL'] as const;
export const ParamHostKindSchema = z.enum(PARAM_HOST_KINDS);
export type ParamHostKind = z.infer<typeof ParamHostKindSchema>;

/** One stretch axis: `0 < min <= default <= max`, `step > 0`, `(max - min)` a multiple of `step`, `default` on the grid. */
export const ParamAxisSpecSchema = z
  .object({
    axis: ParamAxisNameSchema,
    min: z.number().finite().positive(),
    max: z.number().finite().positive(),
    step: z.number().finite().positive(),
    default: z.number().finite().positive(),
    mode: z.enum(PARAM_MODES),
  })
  .strict()
  .superRefine((a, ctx) => {
    const ceiling = PARAM_MAX_M[a.axis];
    if (a.min > a.default) ctx.addIssue({ code: 'custom', path: ['default'], message: 'default must be >= min' });
    if (a.default > a.max) ctx.addIssue({ code: 'custom', path: ['default'], message: 'default must be <= max' });
    if (a.max > ceiling) ctx.addIssue({ code: 'custom', path: ['max'], message: `max must be <= ${ceiling} for ${a.axis}` });
    const onGrid = (v: number) => {
      const n = (v - a.min) / a.step;
      return Math.abs(n - Math.round(n)) * a.step <= PARAM_STEP_TOLERANCE;
    };
    if (a.max >= a.min && !onGrid(a.max)) ctx.addIssue({ code: 'custom', path: ['max'], message: '(max - min) must be a multiple of step' });
    if (a.default >= a.min && !onGrid(a.default)) ctx.addIssue({ code: 'custom', path: ['default'], message: '(default - min) must be a multiple of step' });
  });
export type ParamAxisSpec = z.infer<typeof ParamAxisSpecSchema>;

export const PARAM_KIT_NODES = ['CapStart', 'Middle', 'CapEnd'] as const;

/**
 * Worker-derived measurements of the stretch kit (spec 3.1, 7); never hand-typed. Lengths in metres along the long (+X) axis.
 * `nodes` lists the top-level node names found; `Middle` is required, the caps are optional (length 0 when absent).
 */
export const ParamKitSchema = z
  .object({
    capStartLen: z.number().finite().min(0).max(PARAM_MAX_M.width),
    sliceLen: z.number().finite().positive().max(PARAM_MAX_M.width),
    capEndLen: z.number().finite().min(0).max(PARAM_MAX_M.width),
    nodes: z.array(z.enum(PARAM_KIT_NODES)).min(1).max(3),
    triangles: z
      .object({
        capStart: z.number().int().min(0),
        middle: z.number().int().min(0),
        capEnd: z.number().int().min(0),
      })
      .strict(),
    /** SCALE needs a Middle with a uniform cross-section (spec 3.2). */
    uniformCrossSection: z.boolean(),
  })
  .strict()
  .refine((k) => k.nodes.includes('Middle'), { message: 'kit must contain a Middle node', path: ['nodes'] })
  .refine((k) => new Set(k.nodes).size === k.nodes.length, { message: 'duplicate kit node', path: ['nodes'] });
export type ParamKit = z.infer<typeof ParamKitSchema>;

/** Money in TRY: decimal(12,2) in the database. */
const MoneySchema = z
  .number()
  .finite()
  .min(0)
  .max(9_999_999_999)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, { message: 'at most 2 decimals' });

/** The fields a vendor or admin writes (no `kit`, no `revision`: those are derived). */
const ParamSpecWriteShape = {
  axes: z.array(ParamAxisSpecSchema).length(1),
  openEnabled: z.boolean().default(false),
  priceUnit: ParamPriceUnitSchema.default('PIECE'),
  basePrice: MoneySchema.default(0),
  minBillable: z.number().finite().min(0).max(1000).default(0),
  maxSlices: z.number().int().min(1).max(PARAM_MAX_SLICES_CEILING).default(PARAM_DEFAULT_MAX_SLICES),
  hostKinds: z.array(ParamHostKindSchema).max(PARAM_HOST_KINDS.length).default([]),
};

/** REPEAT: the minimum length needs more slices than `maxSlices` allows (such a spec could never place a valid size). */
export function repeatMinExceedsSlices(axis: ParamAxisSpec, kit: ParamKit | null | undefined, maxSlices: number): boolean {
  if (axis.mode !== 'REPEAT' || !kit) return false;
  const caps = kit.capStartLen + kit.capEndLen;
  return Math.ceil((axis.min - caps) / kit.sliceLen - 1e-6) > maxSlices;
}

/** Cross-field rules shared by the write and the stored shapes. */
function specRules(
  s: { axes: ParamAxisSpec[]; priceUnit: ParamPriceUnit; hostKinds: ParamHostKind[]; maxSlices: number },
  ctx: z.RefinementCtx,
): void {
  if (new Set(s.hostKinds).size !== s.hostKinds.length)
    ctx.addIssue({ code: 'custom', path: ['hostKinds'], message: 'duplicate host kind' });
  const axis = s.axes[0];
  if (!axis) return;
  // M2 needs two axes, a future extension (spec 4.1, 9a); 16e0 has exactly one.
  if (s.priceUnit === 'M2') ctx.addIssue({ code: 'custom', path: ['priceUnit'], message: 'M2 needs two stretch axes (not supported yet)' });
  // SLICE counts REPEAT slices.
  if (s.priceUnit === 'SLICE' && axis.mode !== 'REPEAT')
    ctx.addIssue({ code: 'custom', path: ['priceUnit'], message: 'SLICE pricing needs a REPEAT axis' });
  // METRE is the length along the stretch axis: it only makes sense for the long (width) axis in 16e0.
  if (s.priceUnit === 'METRE' && axis.axis !== 'width')
    ctx.addIssue({ code: 'custom', path: ['priceUnit'], message: 'METRE pricing needs the width axis' });
}

/** What a vendor/admin may send (create and update). */
export const ProductParamSpecWriteSchema = z.object(ParamSpecWriteShape).strict().superRefine(specRules);
export type ProductParamSpecWrite = z.infer<typeof ProductParamSpecWriteSchema>;

/** The stored row as the catalogue API exposes it (`paramSpec`). */
export const ProductParamSpecSchema = z
  .object({
    ...ParamSpecWriteShape,
    kit: ParamKitSchema.nullable(),
    revision: z.number().int().min(1),
  })
  .strict()
  .superRefine((s, ctx) => {
    specRules(s, ctx);
    if (s.axes[0] && repeatMinExceedsSlices(s.axes[0], s.kit, s.maxSlices))
      ctx.addIssue({ code: 'custom', path: ['maxSlices'], message: 'maxSlices is below the slices the minimum length needs' });
  });
export type ProductParamSpec = z.infer<typeof ProductParamSpecSchema>;

/** The slice of a spec the engine reads (`ProductDims.paramSpec`); `axes` and `kit` travel as `paramAxes` and `kit`. */
export interface ParamSpecMeta {
  openEnabled: boolean;
  hostKinds: ParamHostKind[];
  maxSlices: number;
  revision: number;
}

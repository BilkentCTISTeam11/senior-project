/**
 * CV2-16b1a §3: the surface rules shared by the API (vendor/admin edits, moderation) and the worker importer (`--kind surface`).
 * Moved verbatim from `apps/api/src/catalog/surface-spec.ts` and `surface-readiness.ts`; the API re-exports these very objects
 * (an identity test asserts `===`), so there is one rule set and one zod instance (zod 4.6.1 everywhere).
 *
 * Exported through the `@keyif/catalog-manifest/surface-spec` subpath. Pure: no Nest, no Prisma, no I/O.
 */
import { z } from 'zod';

export const surfaceSpecSchema = z
  .object({
    targets: z
      .array(z.enum(['FLOOR', 'WALL', 'CEILING']))
      .min(1)
      .max(3)
      // surface_spec_targets_valid refuses duplicates in the database; answer 400 with the field instead of a 500.
      .refine((targets) => new Set(targets).size === targets.length, {
        message: 'Targets must be unique.',
      }),
    priceUnit: z.enum(['M2', 'LITRE']),
    repeatWidth: z.number().finite().min(0.05).max(5),
    repeatHeight: z.number().finite().min(0.05).max(5),
    colorMapUrl: z.string().nullable().optional(),
    normalMapUrl: z.string().nullable().optional(),
    roughnessMapUrl: z.string().nullable().optional(),
    paintHex: z
      .string()
      .regex(/^#[\da-f]{6}$/i)
      .nullable()
      .optional(),
    paintCode: z.string().max(40).nullable().optional(),
    coverageM2PerLitre: z.number().finite().min(1).max(30).nullable().optional(),
    coats: z.number().int().min(1).max(3).default(2),
    // CV2-18: vendor waste override (percent; null = category default) and m² per box/roll (2 decimals so packs x size is exact).
    wastePct: z.number().finite().min(0).max(30).nullable().optional(),
    packM2: z
      .number()
      .finite()
      .min(0.1)
      .max(50)
      .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, {
        message: 'Pack size has at most 2 decimals.',
      })
      .nullable()
      .optional(),
  })
  .superRefine((s, ctx) => {
    if (s.priceUnit === 'LITRE') {
      if (!s.paintHex)
        ctx.addIssue({ code: 'custom', path: ['paintHex'], message: 'Paint colour is required.' });
      if (!s.coverageM2PerLitre)
        ctx.addIssue({
          code: 'custom',
          path: ['coverageM2PerLitre'],
          message: 'Coverage is required.',
        });
      for (const key of ['colorMapUrl', 'normalMapUrl', 'roughnessMapUrl'] as const)
        if (s[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'Paint cannot have textures.' });
      for (const key of ['wastePct', 'packM2'] as const)
        if (s[key] != null)
          ctx.addIssue({ code: 'custom', path: [key], message: 'Paint has no waste or pack size.' });
    }
  });
export type SurfaceSpecInput = z.input<typeof surfaceSpecSchema>;

/** The first problem of a surface spec (null = fine). `active`: an M2 finish also needs its colour map to be published. */
export function surfaceSpecProblem(
  spec: unknown,
  active = false,
): { field: string; message: string } | null {
  const result = surfaceSpecSchema.safeParse(spec);
  if (!result.success)
    return {
      field: String(result.error.issues[0]?.path[0] ?? 'surface'),
      message: result.error.issues[0]?.message ?? 'Invalid surface spec.',
    };
  if (active && result.data.priceUnit === 'M2' && !result.data.colorMapUrl)
    return { field: 'colorMapUrl', message: 'Upload a colour map before publishing.' };
  return null;
}

/**
 * CV2-03r publication readiness of a SURFACE product (owner answer 2: a surface sits under `yuzey-malzemeleri` when it
 * is published). One pure function judges three things; the category verdict is computed by the caller from one SQL
 * snapshot (`SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS`), so this function itself touches nothing:
 *  - `spec`     the surface spec rules (ranges, paint shape, an M2 finish needs its colour map to be active);
 *  - `price`    a published finish has a price above zero (a draft may keep the placeholder 0);
 *  - `category` an ACTIVE leaf below an ACTIVE `yuzey-malzemeleri` chain.
 */
export const SURFACE_ROOT_SLUG = 'yuzey-malzemeleri';

export type SurfaceFailure =
  | { code: 'SURFACE_SPEC_INVALID'; field: string; message: string }
  | { code: 'SURFACE_PRICE_INVALID'; field: 'price'; message: string }
  | { code: 'SURFACE_CATEGORY_INVALID'; field: 'categoryId'; message: string };

export interface SurfaceReadinessInput {
  spec: unknown;
  price: unknown;
  categoryEligible: boolean;
  /** The finish is (or is being made) publicly visible. */
  active: boolean;
}

export function surfaceReadiness(input: SurfaceReadinessInput): {
  ok: boolean;
  failures: SurfaceFailure[];
} {
  const failures: SurfaceFailure[] = [];
  const spec = surfaceSpecProblem(input.spec, input.active);
  if (spec) failures.push({ code: 'SURFACE_SPEC_INVALID', ...spec });
  const price = Number(input.price);
  if (!Number.isFinite(price) || price <= 0)
    failures.push({
      code: 'SURFACE_PRICE_INVALID',
      field: 'price',
      message: 'A published surface needs a price above zero.',
    });
  if (!input.categoryEligible)
    failures.push({
      code: 'SURFACE_CATEGORY_INVALID',
      field: 'categoryId',
      message: 'A surface is published under a leaf category of Yüzey Malzemeleri.',
    });
  return { ok: failures.length === 0, failures };
}

/**
 * SQL text of "is the category an ACTIVE leaf whose whole ancestor chain is ACTIVE and contains the surface root strictly
 * above it?", as the four strings around its THREE slots: category id, category id, root slug. The API binds them with
 * `Prisma.sql(PARTS, id, id, SURFACE_ROOT_SLUG)`; the worker joins them with `$1, $1, $2`. The root slug is a bound parameter
 * in both users, never spliced into the text.
 */
export const SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS: readonly [string, string, string, string] =
  Object.freeze([
    `(
    EXISTS (SELECT 1 FROM categories leaf WHERE leaf.id = `,
    ` AND leaf.status = 'ACTIVE'
              AND NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = leaf.id))
    AND (
      WITH RECURSIVE up AS (
        SELECT id, parent_id, slug, status, 0 AS lvl FROM categories WHERE id = `,
    `
        UNION ALL
        SELECT c.id, c.parent_id, c.slug, c.status, up.lvl + 1 FROM categories c JOIN up ON c.id = up.parent_id
      )
      SELECT COALESCE(bool_and(up.status = 'ACTIVE'), false) AND COALESCE(bool_or(up.slug = `,
    ` AND up.lvl > 0), false)
        FROM up
    )
  )`,
  ]) as unknown as readonly [string, string, string, string];

/** The worker's form: `$1` = category id (twice), `$2` = `SURFACE_ROOT_SLUG`. */
export const surfaceCategoryEligiblePgSql = (): string =>
  SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS[0] +
  '$1' +
  SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS[1] +
  '$1' +
  SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS[2] +
  '$2' +
  SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS[3];

import { Prisma, type PrismaClient } from '../generated/prisma/client';
import { BadRequestException } from '@nestjs/common';
import { surfaceSpecProblem } from './surface-spec';

/**
 * CV2-03r publication readiness of a SURFACE product (owner answer 2: a surface sits under `yuzey-malzemeleri` when it
 * is published). One pure function judges three things; the category verdict is computed by the caller from one SQL
 * snapshot (`surfaceCategoryEligible`), so this function itself touches nothing:
 *  - `spec`     main's surface spec rules (ranges, paint shape, an M2 finish needs its colour map to be active);
 *  - `price`    a published finish has a price above zero (a draft may keep the placeholder 0);
 *  - `category` an ACTIVE leaf below an ACTIVE `yuzey-malzemeleri` chain.
 * It is used when a surface is activated and whenever an ACTIVE surface is edited, so an ACTIVE surface can never be
 * edited into an unpublishable state, and by the moderation checks of the admin products list (same category rule).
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

export function surfaceReadiness(input: SurfaceReadinessInput): { ok: boolean; failures: SurfaceFailure[] } {
  const failures: SurfaceFailure[] = [];
  const spec = surfaceSpecProblem(input.spec, input.active);
  if (spec) failures.push({ code: 'SURFACE_SPEC_INVALID', ...spec });
  const price = Number(input.price);
  if (!Number.isFinite(price) || price <= 0)
    failures.push({ code: 'SURFACE_PRICE_INVALID', field: 'price', message: 'A published surface needs a price above zero.' });
  if (!input.categoryEligible)
    failures.push({
      code: 'SURFACE_CATEGORY_INVALID',
      field: 'categoryId',
      message: 'A surface is published under a leaf category of Yüzey Malzemeleri.',
    });
  return { ok: failures.length === 0, failures };
}

/** Throws the first failure as a 400 (spec, then price, then category - the order the vendor fixes them in). */
export function assertSurfaceReady(input: SurfaceReadinessInput): void {
  const { failures } = surfaceReadiness(input);
  if (failures[0]) throw new BadRequestException(failures[0]);
}

/**
 * SQL fragment: is the category `categoryId` (any SQL expression) an ACTIVE leaf whose whole ancestor chain is ACTIVE and
 * contains the surface root strictly above it? One statement, so one snapshot; no category lock is taken (the verdict can
 * only go stale between two statements, exactly like any other category edit racing a product edit).
 */
export function surfaceCategoryEligibleSql(categoryId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(
    EXISTS (SELECT 1 FROM categories leaf WHERE leaf.id = ${categoryId} AND leaf.status = 'ACTIVE'
              AND NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = leaf.id))
    AND (
      WITH RECURSIVE up AS (
        SELECT id, parent_id, slug, status, 0 AS lvl FROM categories WHERE id = ${categoryId}
        UNION ALL
        SELECT c.id, c.parent_id, c.slug, c.status, up.lvl + 1 FROM categories c JOIN up ON c.id = up.parent_id
      )
      SELECT COALESCE(bool_and(up.status = 'ACTIVE'), false) AND COALESCE(bool_or(up.slug = ${SURFACE_ROOT_SLUG} AND up.lvl > 0), false)
        FROM up
    )
  )`;
}

export async function surfaceCategoryEligible(
  db: Pick<PrismaClient, '$queryRaw'>,
  categoryId: string,
): Promise<boolean> {
  const rows = await db.$queryRaw<{ ok: boolean }[]>(Prisma.sql`SELECT ${surfaceCategoryEligibleSql(Prisma.sql`${categoryId}`)} AS ok`);
  return rows[0]?.ok === true;
}

import { Prisma, type PrismaClient } from '../generated/prisma/client';
import { BadRequestException } from '@nestjs/common';
import {
  SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS,
  SURFACE_ROOT_SLUG,
  surfaceReadiness,
  type SurfaceReadinessInput,
} from '@keyif/catalog-manifest/surface-spec';

/**
 * CV2-03r publication readiness of a SURFACE product. The pure rules (`surfaceReadiness`, `SURFACE_ROOT_SLUG`, the category SQL)
 * live in `@keyif/catalog-manifest/surface-spec` since CV2-16b1a (shared with the importer); this module re-exports the very
 * same objects and keeps the Nest/Prisma parts.
 */
export {
  SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS,
  SURFACE_ROOT_SLUG,
  surfaceReadiness,
} from '@keyif/catalog-manifest/surface-spec';
export type { SurfaceFailure, SurfaceReadinessInput } from '@keyif/catalog-manifest/surface-spec';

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
  return Prisma.sql(SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS, categoryId, categoryId, SURFACE_ROOT_SLUG);
}

export async function surfaceCategoryEligible(
  db: Pick<PrismaClient, '$queryRaw'>,
  categoryId: string,
): Promise<boolean> {
  const rows = await db.$queryRaw<{ ok: boolean }[]>(Prisma.sql`SELECT ${surfaceCategoryEligibleSql(Prisma.sql`${categoryId}`)} AS ok`);
  return rows[0]?.ok === true;
}

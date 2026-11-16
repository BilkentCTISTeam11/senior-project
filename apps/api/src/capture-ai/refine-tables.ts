import type { PrismaService } from '../prisma/prisma.service';

/**
 * OC-11 slice 2a: whether this database has the refinement layer's tables at their newest shape (the column of migration
 * 20261116170000_capture_refine_worker_lease). Until then no statement of this API names them (the runner, the judge's wait,
 * the gate's waiting queue, the admin's view), so this build may start before its migration, or with the flags off against a
 * database without it, and the order of build and migration does not matter. A catalog read, never the tables themselves;
 * cached once true (a rollback first deploys an older build). The worker has the same probe (`apps/worker/src/db.ts`).
 */
let present = false;
export async function refineTablesPresent(prisma: Pick<PrismaService, '$queryRaw'>): Promise<boolean> {
  if (present) return true;
  const [row] = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('capture_refine_runs') AND attname = 'worker_lease_until' AND NOT attisdropped)
      AND to_regclass('capture_refine_steps') IS NOT NULL AS ok`;
  present = row?.ok === true;
  return present;
}

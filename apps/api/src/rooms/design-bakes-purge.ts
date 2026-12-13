import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';

/**
 * S9 audit (should-fix S2, KVKK): removing the S7-03 bake objects (`bakes/<designId>/<bakeId>/*.webp`, public). Plain functions,
 * not a provider, so the account deletion (UsersModule) can use them without importing RoomsModule (which imports UsersModule).
 *
 * Listing-driven, not row-driven: an upload that crashed before its commit, a failed best-effort cleanup or an eviction whose
 * delete failed leaves objects without a `design_bakes` row, and only listing the design's prefix finds them (the same approach
 * as capture/generated-models-purge.ts on this bucket).
 */

const PAGE = 200;

export type BakesPurgeStorage = Pick<StorageService, 'listKeys' | 'deleteStrict'>;
export type BakesPurgePrisma = Pick<PrismaService, 'design' | 'designBake'>;

export interface BakesPurgeResult {
  purge: 'done' | 'pending';
  /** Objects deleted. */
  objects: number;
  /** `design_bakes` rows deleted. */
  bakes: number;
  /** Designs left for the next run: their prefix could not be listed or an object could not be deleted (rows are kept). */
  failed: number;
}

const empty = (): BakesPurgeResult => ({ purge: 'done', objects: 0, bakes: 0, failed: 0 });

/**
 * For each design: list `bakes/<designId>/`, delete every object (`deleteStrict`: a missing object is not a failure), and only
 * when all of them went, delete the design's `design_bakes` rows. A failure keeps the rows and makes the result `pending`.
 * Idempotent; never throws for a storage failure (a database failure does throw).
 */
export async function purgeBakesOfDesigns(prisma: BakesPurgePrisma, storage: BakesPurgeStorage, designIds: readonly string[]): Promise<BakesPurgeResult> {
  const result = empty();
  for (const designId of new Set(designIds)) {
    let keys: string[];
    try {
      keys = await storage.listKeys(`bakes/${designId}/`);
    } catch {
      result.failed++;
      continue;
    }
    let ok = true;
    for (const key of keys) {
      try {
        await storage.deleteStrict(key);
        result.objects++;
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      result.failed++;
      continue;
    }
    result.bakes += (await prisma.designBake.deleteMany({ where: { designId } })).count;
  }
  result.purge = result.failed > 0 ? 'pending' : 'done';
  return result;
}

/** Every design of the account, live or soft-deleted (the rows stay until the hard delete), in pages. */
export async function purgeAccountBakes(prisma: BakesPurgePrisma, storage: BakesPurgeStorage, userId: string): Promise<BakesPurgeResult> {
  const total = empty();
  let cursor: string | undefined;
  for (;;) {
    const designs = await prisma.design.findMany({
      where: { userId, ...(cursor ? { id: { gt: cursor } } : {}) },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: PAGE,
    });
    if (designs.length === 0) break;
    cursor = designs[designs.length - 1]!.id;
    const page = await purgeBakesOfDesigns(prisma, storage, designs.map((d) => d.id));
    total.objects += page.objects;
    total.bakes += page.bakes;
    total.failed += page.failed;
    if (designs.length < PAGE) break;
  }
  total.purge = total.failed > 0 ? 'pending' : 'done';
  return total;
}

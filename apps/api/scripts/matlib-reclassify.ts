/**
 * OC-36: gives the stored, unreviewed rows of a library release the class and visibility of `classifyStored` (the source's own
 * category path instead of one word of its tags). Test stack only; a dry run unless `--yes`. Reviewed rows are never touched;
 * a duplicate stays hidden; nothing is deleted.
 *   DATABASE_URL=... pnpm --filter @keyif/api exec tsx scripts/matlib-reclassify.ts [--library-version v2] [--yes]
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { classifyStored } from './lib/matlib/classify';
import { assertTestDatabase } from './lib/matlib/test-stack-guard';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf('--library-version');
  const libraryVersion = at >= 0 ? args[at + 1]! : 'v2';
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  const counts: Record<string, number> = {};
  try {
    const rows = await prisma.libraryMaterial.findMany({ where: { libraryVersion, level: 'INGESTED', aiPickable: false } });
    for (const row of rows) {
      const next = classifyStored(row.source, (row.features as { sourceCategory?: string | null }).sourceCategory ?? null, row.nameEn);
      if (!next) { counts.unchanged = (counts.unchanged ?? 0) + 1; continue; }
      const duplicate = row.hiddenReason === 'duplicate';
      const visible = next.visible && !duplicate;
      const hiddenReason = duplicate ? 'duplicate' : next.hiddenReason;
      const change = `${row.visible ? 'visible' : 'hidden'} ${row.class} -> ${visible ? 'visible' : 'hidden'} ${next.class}`;
      counts[change] = (counts[change] ?? 0) + 1;
      if (!args.includes('--yes')) continue;
      await prisma.libraryMaterial.update({
        where: { id: row.id },
        data: { class: next.class, family: next.family, visible, hiddenReason, tags: [...new Set([next.class, next.family, ...row.tags.filter((tag) => tag !== row.class && tag !== row.family)])], ...(next.familyTr ? { nameTr: `${next.familyTr} (${row.nameEn.trim()})` } : {}) },
      });
    }
  } finally { await prisma.$disconnect(); }
  console.log(JSON.stringify(Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1])), null, 1), args.includes('--yes') ? 'written' : 'dry run');
}
main().catch((error: unknown) => { console.error((error as Error).message); process.exit(2); });

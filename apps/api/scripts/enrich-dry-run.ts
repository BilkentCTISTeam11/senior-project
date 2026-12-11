import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { AiClient } from '../src/ai/ai.client';
import { MemoryBudgetStore } from '../src/ai/ai-budget-memory-store';
import { AiBudgetReservations } from '../src/ai/ai-budget-reservations';
import { AiLeaseService, type AiLeaseStore } from '../src/ai/ai-lease.service';
import { AiUsageService } from '../src/ai/ai-usage.service';
import { EnrichService } from '../src/ai/enrich/enrich.service';
import { PUBLIC_PRODUCT_INPUT } from '../src/catalog/public-where';
import { withCatalogRuntime } from './lib/catalog-runtime';
import { dryRunOptions, DryRunError, stratifiedSample } from './lib/enrich-dry-run';
import { runEnrichProducts, enrichRunErrorMessage } from './lib/enrich-run';
import { imageLoader } from './lib/enrich-image';
import { json, renderEnrichReview, renderEnrichSummary, type DryRunMetadata, type DryRunRecord } from './lib/enrich-render';
const throwingStore: AiLeaseStore = {
  async acquire() { throw new DryRunError('Enrichment must not acquire a lease'); },
  async renew() { throw new DryRunError('Enrichment must not renew a lease'); },
  async release() { throw new DryRunError('Enrichment must not release a lease'); },
  async close() {},
};
async function main(): Promise<void> {
  const options = dryRunOptions(process.argv.slice(2));
  const directory = resolve(__dirname, '../../../out/enrich', options.runId);
  if (existsSync(directory)) throw new DryRunError('Run directory already exists; choose a new --run-id');
  // Pin enrichment to the owner's local ledger DB, regardless of SEARCH_BENCH_DB.
  await withCatalogRuntime(async ({ config, prisma }) => {
    const usage = new AiUsageService(prisma);
    const client = new AiClient(config, usage, new AiLeaseService(config, throwingStore),
      // One offline process: in-memory reserves are enough (the ledger rows still carry the real spend).
      new AiBudgetReservations(new MemoryBudgetStore()));
    const categories = await prisma.category.findMany({ select: { id: true, parentId: true, slug: true } });
    const parentIds = new Set(categories.flatMap((c) => c.parentId ? [c.parentId] : []));
    const leafSlugs = categories.filter((c) => !parentIds.has(c.id)).map((c) => c.slug).sort();
    const loadImage = imageLoader(config.s3.publicUrl);
    const candidates = await prisma.product.findMany({ where: PUBLIC_PRODUCT_INPUT, select: {
      id: true, name: true, description: true, width: true, depth: true, height: true,
      colours: true, materials: true, styleTags: true, category: { select: { id: true, name: true, slug: true } },
      vendor: { select: { companyName: true } }, images: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], take: 1, select: { id: true, url: true } },
    } });
    const sample = stratifiedSample(candidates, categories, options.seed, options.sample);
    if (!sample.length) throw new DryRunError('No public products to sample');
    const metadata: DryRunMetadata = { runId: options.runId, seed: options.seed, withImage: options.withImage, model: config.aiEnrich.model, capMicroUsd: options.capMicroUsd };
    const invocation = randomUUID();
    mkdirSync(directory, { recursive: true });
    const products = sample.map(({ images, vendor: _vendor, ...base }) => ({ ...base, mainImage: images[0] ?? null }));
    const checkpoint = (records: DryRunRecord[]) => {
      const temporary = resolve(directory, 'results.json.tmp');
      try {
        writeFileSync(temporary, json({ metadata, sampleIds: sample.map((p) => p.id), records }) + '\n');
        renameSync(temporary, resolve(directory, 'results.json'));
      } finally { rmSync(temporary, { force: true }); }
    };
    const records = await runEnrichProducts(products, metadata, {
      readCosts: (operationIds) => prisma.aiCall.findMany({ where: { operationId: { in: operationIds } }, select: { costMicroUsd: true } }),
      operationUsage: (operationId) => usage.operationUsage(operationId), loadImage,
      generate: (product, operationId, image) => new EnrichService(client, config, leafSlugs, image ? async () => image : undefined).enrichOne(product, { withImage: options.withImage, operationId }),
      operationId: (index) => `enrich-${invocation}-${index}`, checkpoint,
    });
    writeFileSync(resolve(directory, 'review.html'), renderEnrichReview(metadata, records));
    writeFileSync(resolve(directory, 'summary.md'), renderEnrichSummary(metadata, records));
    process.stdout.write(`${records.filter((r) => !r.skipped).length}/${sample.length} products attempted; ${records.filter((r) => r.skipped).length} skipped; ${directory}\n`);
    if (records.some((r) => r.error)) process.exitCode = 1;
  }, { label: 'enrich dry run', database: process.env.ENRICH_DB ?? 'keyif_ai_chat' });
}
main().catch((error: unknown) => {
  // Provider/Prisma messages can contain credentials or inputs. Only own errors/codes are safe to print.
  console.error(enrichRunErrorMessage(error));
  process.exitCode = 1;
});

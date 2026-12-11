import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { AiClient } from '../src/ai/ai.client';
import { MemoryBudgetStore } from '../src/ai/ai-budget-memory-store';
import { AiBudgetReservations } from '../src/ai/ai-budget-reservations';
import { AiLeaseService, type AiLeaseStore } from '../src/ai/ai-lease.service';
import { AiUsageService } from '../src/ai/ai-usage.service';
import { EnrichService } from '../src/ai/enrich/enrich.service';
import { ENRICH_PROMPT_VERSION } from '../src/ai/enrich/enrich.prompt';
import { inputHash } from '../src/ai/enrich/input-hash';
import { PUBLIC_PRODUCT_INPUT } from '../src/catalog/public-where';
import { withCatalogRuntime } from './lib/catalog-runtime';
import { DryRunError } from './lib/enrich-dry-run';
import { assertResumeProvenance, generateOptions, journalKey, mergeJsonl, planResume, recordsSpendMicro, selectCandidates } from './lib/enrich-generate';
import { runEnrichProducts, enrichRunErrorMessage } from './lib/enrich-run';
import { imageLoader } from './lib/enrich-image';
import { json, renderEnrichSummary, type DryRunMetadata, type DryRunRecord } from './lib/enrich-render';
const line = (r: DryRunRecord) => JSON.stringify(r, (_k, v) => typeof v === 'bigint' ? v.toString() : v) + '\n';
const throwingStore: AiLeaseStore = {
  async acquire() { throw new DryRunError('Enrichment must not acquire a lease'); },
  async renew() { throw new DryRunError('Enrichment must not renew a lease'); },
  async release() { throw new DryRunError('Enrichment must not release a lease'); },
  async close() {},
};
async function main(): Promise<void> {
  const options = generateOptions(process.argv.slice(2));
  const directory = resolve(__dirname, '../../../out/enrich', options.runId);
  const resultsPath = resolve(directory, 'results.json');
  const journalPath = resolve(directory, 'results.jsonl');
  let previous: DryRunRecord[] = [];
  let previousMeta: Partial<DryRunMetadata> | undefined;
  if (existsSync(directory)) {
    if (!options.resume) throw new DryRunError('Run directory already exists; choose a new --run-id or pass --resume');
    if (!existsSync(resultsPath)) throw new DryRunError('--resume needs an existing results.json');
    try {
      const file = JSON.parse(readFileSync(resultsPath, 'utf8')) as { metadata?: Partial<DryRunMetadata>; records: DryRunRecord[] };
      previousMeta = file.metadata;
      previous = existsSync(journalPath) ? mergeJsonl(readFileSync(journalPath, 'utf8').split('\n')) : file.records;
    } catch { throw new DryRunError('Existing results are unreadable'); }
    if (!Array.isArray(previous)) throw new DryRunError('Existing results are unreadable');
  } else if (options.resume) throw new DryRunError('--resume needs an existing run directory');
  await withCatalogRuntime(async ({ config, prisma }) => {
    const usage = new AiUsageService(prisma);
    const client = new AiClient(config, usage, new AiLeaseService(config, throwingStore), new AiBudgetReservations(new MemoryBudgetStore()));
    const categories = await prisma.category.findMany({ select: { id: true, parentId: true, slug: true } });
    const parentIds = new Set(categories.flatMap((c) => c.parentId ? [c.parentId] : []));
    const leafSlugs = categories.filter((c) => !parentIds.has(c.id)).map((c) => c.slug).sort();
    const loadImage = imageLoader(config.s3.publicUrl);
    const rows = await prisma.product.findMany({ where: PUBLIC_PRODUCT_INPUT, orderBy: { id: 'asc' }, select: {
      id: true, name: true, description: true, width: true, depth: true, height: true,
      colours: true, materials: true, styleTags: true, category: { select: { id: true, name: true, slug: true } },
      images: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], take: 1, select: { id: true, url: true } },
    } });
    const { candidates, excluded } = selectCandidates(rows, options.limit);
    const products = candidates.map(({ images, ...base }) => ({ ...base, mainImage: images[0] ?? null }));
    const metadata: DryRunMetadata = { runId: options.runId, seed: '0', withImage: options.withImage, model: config.aiEnrich.model, capMicroUsd: options.capMicroUsd, promptVersion: ENRICH_PROMPT_VERSION };
    if (options.resume) assertResumeProvenance(previousMeta, { promptVersion: ENRICH_PROMPT_VERSION, model: metadata.model, withImage: options.withImage });
    const plan = planResume(products, previous, inputHash);
    const carriedSpend = recordsSpendMicro(previous);
    process.stdout.write(`${rows.length} public products; ${excluded} excluded (all tag fields already filled); ${products.length} candidates; ${plan.reused.length} reused from previous results; ${plan.toRun.length} to run.\n`);
    if (options.planOnly) {
      process.stdout.write(`PLAN ONLY (no provider call): earlier spend ${(Number(carriedSpend) / 1_000_000).toFixed(6)} USD of total cap ${(Number(options.totalCapMicroUsd) / 1_000_000).toFixed(2)} USD; previous records ${previous.length}; no files written.\n`);
      return;
    }
    mkdirSync(directory, { recursive: true });
    // Append-only journal: one fsynced line per state change; results.json is rebuilt from memory every 100 final records.
    const seed = !existsSync(journalPath) || readFileSync(journalPath, 'utf8') === '';
    const jd = openSync(journalPath, 'a');
    if (seed) for (const r of previous) writeSync(jd, line(r)); // convert an older results.json-only run
    fsyncSync(jd);
    const logged = new Map<DryRunRecord, string>(); let sinceRebuild = 0;
    const rebuild = (newRecords: DryRunRecord[]) => {
      const temporary = resolve(directory, 'results.json.tmp');
      const fd = openSync(temporary, 'w');
      try {
        writeSync(fd, json({ metadata, sampleIds: products.map((p) => p.id), records: [...plan.carried, ...newRecords] }) + '\n');
        fsyncSync(fd); closeSync(fd);
        renameSync(temporary, resultsPath);
      } finally { rmSync(temporary, { force: true }); }
    };
    const write = (newRecords: DryRunRecord[]) => {
      let finals = 0;
      for (const r of newRecords) {
        const key = journalKey(r);
        if (logged.get(r) === key) continue;
        logged.set(r, key); writeSync(jd, line(r)); if (key === 'final') finals++;
      }
      if (finals) fsyncSync(jd);
      sinceRebuild += finals;
      if (sinceRebuild >= 100 || !logged.size) { rebuild(newRecords); sinceRebuild = 0; }
    };
    const invocation = randomUUID();
    const records = await runEnrichProducts(plan.toRun, metadata, {
      readCosts: (operationIds) => prisma.aiCall.findMany({ where: { operationId: { in: operationIds } }, select: { costMicroUsd: true } }),
      operationUsage: (operationId) => usage.operationUsage(operationId), loadImage,
      generate: (product, operationId, image) => new EnrichService(client, config, leafSlugs, image ? async () => image : undefined).enrichOne(product, { withImage: options.withImage, operationId }),
      operationId: (index) => `enrich-${invocation}-${index}`, checkpoint: write,
      totalCap: { carriedMicro: carriedSpend, totalMicro: options.totalCapMicroUsd },
    });
    rebuild(records); closeSync(jd);
    const all = [...plan.carried, ...records];
    writeFileSync(resolve(directory, 'summary.md'), renderEnrichSummary(metadata, all));
    const fresh = records.filter((r) => !r.skipped), failed = records.filter((r) => r.error);
    const usd = (list: DryRunRecord[]) => list.reduce((s, r) => s + Number(r.ledger.costMicroUsd), 0) / 1_000_000;
    process.stdout.write(`attempted ${fresh.length}; skipped ${records.filter((r) => r.skipped).length}; failed ${failed.length}; not reached ${plan.toRun.length - records.length}; new spend ${usd(records).toFixed(6)} USD; total in file ${usd(all).toFixed(6)} USD${metadata.stopped ? `; stopped: ${metadata.stopped}` : ''}; ${directory}\n`);
    if (failed.length || metadata.stopped) process.exitCode = 1;
  }, { label: 'enrich generate', database: process.env.ENRICH_DB ?? 'keyif_ai_chat' });
}
main().catch((error: unknown) => {
  console.error(enrichRunErrorMessage(error));
  process.exitCode = 1;
});

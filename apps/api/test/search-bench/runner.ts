import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createArms, SEARCH_ARM_IDS } from './arms';
import { assertRunId } from './db-guard';
import { measure, readJudgments, summarize, type BenchProduct, type BenchQuery, type RunResult } from './metrics';
import { renderRateSheet, renderReport, type RunMetadata } from './render';
import { withSearchRuntime } from './wiring';
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!, value = args[i + 1];
    if (!['--run-id', '--arms'].includes(key) || !value || options.has(key)) throw new Error('Usage: --run-id <id> [--arms fts,fts-rewrite]');
    options.set(key, value);
  }
  const runId = options.get('--run-id') ?? ''; assertRunId(runId);
  const selected = (options.get('--arms') ?? 'fts,fts-rewrite').split(',');
  if (new Set(selected).size !== selected.length) throw new Error('Duplicate arms');
  for (const id of selected) if (!SEARCH_ARM_IDS.some((known) => known === id)) throw new Error(`Unknown arm: ${id}`);
  const queriesBytes = readFileSync(resolve(__dirname, 'queries.json'));
  const judgmentsBytes = readFileSync(resolve(__dirname, 'judgments.json'));
  const queries: BenchQuery[] = JSON.parse(queriesBytes.toString('utf8'));
  if (!Array.isArray(queries) || !queries.length || new Set(queries.map((q) => q.id)).size !== queries.length || queries.some((q) => !q.id || q.id === '_meta' || !q.class || !q.text || !q.input || q.input.forOpening)) throw new Error('Invalid queries (opening queries are out of scope)');
  const judgments = readJudgments(JSON.parse(judgmentsBytes.toString('utf8')));
  const gitDirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trim().length > 0;
  const queriesSha256 = createHash('sha256').update(queriesBytes).digest('hex');
  const judgmentsSha256 = createHash('sha256').update(judgmentsBytes).digest('hex');
  await withSearchRuntime(async ({ tools, prisma, config, dbName }) => {
    const available = createArms(tools);
    const arms = selected.map((id) => { const arm = available.find((a) => a.id === id); if (!arm) throw new Error(`Unknown arm: ${id}`); return arm; });
    const results: RunResult[] = [];
    // Exactly one warm-up, outside all latency samples. Preserve any warm-up error in outputs.
    const warmupPair = arms.flatMap((arm) => queries.filter((q) => arm.id !== 'fts-rewrite' || q.rewrite).map((q) => ({ arm, q })))[0];
    if (!warmupPair) throw new Error('No runnable query/arm pair');
    const warmup = await warmupPair.arm.search(warmupPair.q);
    for (const q of queries) for (const arm of arms) {
      if (arm.id === 'fts-rewrite' && !q.rewrite) { results.push({ queryId: q.id, arm: arm.id, ids: [], total: 0, widened: [], latencyMs: 0, skipped: true }); continue; }
      const start = performance.now();
      const result = await arm.search(q);
      results.push({ ...result, queryId: q.id, arm: arm.id, latencyMs: performance.now() - start });
    }
    const ids = [...new Set(results.flatMap((r) => r.ids))];
    // One hydration per distinct id, no detail/view-counter paths.
    const hydrated = await prisma.product.findMany({ where: { id: { in: ids } }, select: {
      id: true, name: true, category: { select: { id: true, slug: true, name: true } }, price: true, currency: true,
      width: true, depth: true, height: true, colours: true, styleTags: true,
      familyMember: { select: { familyId: true } }, images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } },
    } });
    const products: BenchProduct[] = hydrated.map(({ familyMember, images, price, ...p }) => ({ ...p, price: Number(price), familyId: familyMember?.familyId ?? null, thumbnail: images[0]?.url ?? null }));
    const byId = new Map(products.map((p) => [p.id, p]));
    for (const r of results) if (r.ids.some((id) => !byId.has(id))) r.error = 'HYDRATION_MISSING_PRODUCT';
    const categories = await prisma.category.findMany({ select: { id: true, parentId: true, slug: true } });
    const fingerprint = await prisma.product.aggregate({ _count: { id: true }, _max: { updatedAt: true } });
    const metadata: RunMetadata = { runId, gitDirty, queriesSha256, judgmentsSha256, gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), dbName,
      catalogueFingerprint: { productCount: fingerprint._count.id, maxUpdatedAt: fingerprint._max.updatedAt?.toISOString() ?? null },
      RECESS_ENABLED: config.get('RECESS_ENABLED'), MODULAR_ENABLED: config.get('MODULAR_ENABLED'), arms: selected, timestamp: new Date().toISOString() };
    const rows = results.filter((r) => !r.skipped).map((r) => measure(queries.find((q) => q.id === r.queryId)!, r, r.ids.flatMap((id) => byId.has(id) ? [byId.get(id)!] : []), judgments, categories));
    const overall = Object.fromEntries(selected.map((arm) => [arm, summarize(rows.filter((r) => r.arm === arm))]));
    const perClass = Object.fromEntries(selected.map((arm) => [arm, Object.fromEntries([...new Set(queries.map((q) => q.class))].map((group) => [group, summarize(rows.filter((r) => r.arm === arm && r.class === group))]))]));
    const directory = resolve(__dirname, '../../../../out/search-bench', runId);
    mkdirSync(directory, { recursive: true });
    const write = (name: string, data: unknown) => writeFileSync(resolve(directory, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
    write('results.json', { metadata, queries, results, warmup, products, categories });
    write('metrics.json', { metadata, overall, perClass, perQuery: rows });
    write('report.md', renderReport(metadata, rows, results, queries, products) + (warmup.error ? `\nWarm-up error: ${warmup.error}\n` : ''));
    write('rate.html', renderRateSheet(metadata, queries, results, products, judgments));
    process.stdout.write(JSON.stringify({ directory, overall }, null, 2) + '\n');
    if (warmup.error || rows.some((r) => r.error)) process.exitCode = 1;
  });
}
main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Search bench failed'); process.exitCode = 1; });

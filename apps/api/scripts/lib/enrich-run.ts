import { performance } from 'node:perf_hooks';
import { AiError } from '../../src/ai/ai.errors';
import type { AiImageBlock, AiOperationUsage } from '../../src/ai/ai.types';
import type { EnrichProduct, EnrichService } from '../../src/ai/enrich/enrich.service';
import { inputHash } from '../../src/ai/enrich/input-hash';
import { assertRunCap, DryRunError, enrichWorstCase } from './enrich-dry-run';
import type { DryRunMetadata, DryRunRecord } from './enrich-render';
export interface EnrichRunDependencies {
  readCosts(operationIds: string[]): Promise<{ costMicroUsd: bigint | null }[]>;
  operationUsage(operationId: string): Promise<AiOperationUsage>;
  loadImage(image: NonNullable<EnrichProduct['mainImage']>): Promise<AiImageBlock>;
  generate(product: EnrichProduct, operationId: string, image?: AiImageBlock): ReturnType<EnrichService['enrichOne']>;
  operationId(index: number): string;
  checkpoint(records: DryRunRecord[]): void;
  /** Optional overall ceiling: spend of earlier invocations (carriedMicro) plus this one must stay within totalMicro. */
  totalCap?: { carriedMicro: bigint; totalMicro: bigint };
}
const emptyLedger = (): AiOperationUsage => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 });
/** Sequential loop shared with unit tests. Image preparation is free and precedes admission; every generate is admitted from fresh ledger costs. */
export async function runEnrichProducts(products: EnrichProduct[], metadata: DryRunMetadata, deps: EnrichRunDependencies): Promise<DryRunRecord[]> {
  const records: DryRunRecord[] = [], operationIds: string[] = [];
  const worstCase = enrichWorstCase(metadata.model);
  deps.checkpoint(records);
  for (const [index, product] of products.entries()) {
    const operationId = deps.operationId(index);
    const started = performance.now();
    const record: DryRunRecord = { input: product, inputHash: inputHash(product), operationId, latencyMs: 0, ledger: emptyLedger() };
    let image: AiImageBlock | undefined;
    if (metadata.withImage) {
      if (!product.mainImage) { record.skipped = true; record.skipReason = 'IMAGE_MISSING'; }
      else {
        try { image = await deps.loadImage(product.mainImage); }
        catch { record.skipped = true; record.skipReason = 'IMAGE_FETCH_FAILED'; }
      }
      if (record.skipped) {
        record.latencyMs = performance.now() - started;
        records.push(record); deps.checkpoint(records); continue;
      }
    }
    let prior: { costMicroUsd: bigint | null }[];
    try { prior = await deps.readCosts([...operationIds]); }
    catch { metadata.stopped = 'Ledger unavailable; refusing further calls'; break; }
    if (prior.some((row) => row.costMicroUsd === null)) { metadata.stopped = 'Unknown ledger cost; refusing further calls'; break; }
    const spent = prior.reduce((sum, row) => sum + row.costMicroUsd!, 0n);
    try { assertRunCap(spent, worstCase, metadata.capMicroUsd); }
    catch { metadata.stopped = 'Per-run cap reached before next call'; break; }
    if (deps.totalCap && deps.totalCap.carriedMicro + spent + worstCase > deps.totalCap.totalMicro) { metadata.stopped = 'Total cap reached before next call'; break; }
    operationIds.push(operationId);
    record.pending = true;
    records.push(record); deps.checkpoint(records);
    try { record.result = await deps.generate(product, operationId, image); }
    catch (error) { record.error = error instanceof AiError ? error.code : 'ENRICHMENT_FAILED'; }
    record.latencyMs = performance.now() - started;
    // Preserve the response before another DB read, then checkpoint completed accounting too.
    deps.checkpoint(records);
    try { record.ledger = await deps.operationUsage(operationId); }
    catch { record.error = 'AI_ACCOUNTING_FAILED'; metadata.stopped = 'Ledger unavailable; refusing further calls'; }
    delete record.pending;
    if (record.ledger.rows.some((row) => row.costMicroUsd === null) || (record.error && record.ledger.calls === 0) || record.error === 'AI_ACCOUNTING_FAILED') {
      metadata.stopped ??= 'Failed call without accounted ledger cost; refusing further calls';
    }
    deps.checkpoint(records);
    if (metadata.stopped) break;
  }
  deps.checkpoint(records);
  return records;
}

/** Only our fixed guard reasons and safe application codes may reach the console. */
export function enrichRunErrorMessage(error: unknown): string {
  if (error instanceof DryRunError) return error.message;
  if (error instanceof AiError) return error.code;
  if (error instanceof Error && /^enrich (?:dry run|generate|apply) database refused \((?:MISSING|UNPARSEABLE|PROTOCOL|OVERRIDE|HOST|NAME|CURRENT_DATABASE)\)$/.test(error.message)) return error.message;
  return 'Enrichment dry run failed; no further calls made';
}

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { assertRunCap, dryRunOptions, enrichWorstCase, stratifiedSample } from '../../../scripts/lib/enrich-dry-run';
import { renderEnrichReview, renderEnrichSummary, type DryRunMetadata, type DryRunRecord } from '../../../scripts/lib/enrich-render';
import { runEnrichProducts, enrichRunErrorMessage, type EnrichRunDependencies } from '../../../scripts/lib/enrich-run';
import { EnrichService } from './enrich.service';
import type { AiRequest, AiResult } from '../ai.types';
import { parseSearchDatabaseUrl } from '../../../test/search-bench/db-guard';
const metadata: DryRunMetadata = { runId: 'enrich-test', seed: '17', withImage: false, model: 'claude-haiku-5-5', capMicroUsd: 250_000n };
const record: DryRunRecord = {
  input: { id: 'p1', name: '<script>alert("name")</script>', description: '</pre><script>alert(1)</script>', category: { id: 'c', name: '<b>Chair</b>', slug: 'chair' }, width: 1, depth: 1, height: 1, colours: [], materials: [], styleTags: [], mainImage: { id: 'i', url: 'https://images.example/a?x=" onload="alert(1)' } },
  inputHash: 'hash', operationId: 'enrich-op', latencyMs: 10,
  result: { callId: 'call', model: metadata.model, durationMs: 10, data: { output: { colours: ['bej'], materials: ['meşe'], styleTags: ['modern'], nameTr: '<script>bad</script>', categorySuspect: null, confidence: 'high' }, dropped: { colours: 1, materials: 0, styleTags: 0, categorySuspect: 0, total: 1 }, offeredValues: 4 } },
  ledger: { rows: [{ feature: 'catalog-enrich', outcome: 'truncated', inputTokens: 100, outputTokens: 768, cacheReadTokens: 20, cacheWriteTokens: 80, costMicroUsd: 500n, durationMs: 10 }], calls: 1, inputTokens: 100, outputTokens: 768, cacheReadTokens: 20, cacheWriteTokens: 80, costMicroUsd: 500n, durationMs: 10 },
};
describe('enrichment dry-run admission and sampling', () => {
  it('refuses the next call when spent plus shared worst-case pricing exceeds the cap', () => {
    const worst = enrichWorstCase(metadata.model);
    expect(worst).toBeGreaterThan(0n);
    expect(() => assertRunCap(250_000n - worst, worst, 250_000n)).not.toThrow();
    expect(() => assertRunCap(250_001n - worst, worst, 250_000n)).toThrow('Per-run cap');
  });
  it('enforces sample and per-invocation spending bounds before runtime setup', () => {
    expect(dryRunOptions(['--run-id', 'text-run', '--seed', '17'])).toMatchObject({ sample: 50, withImage: false, capMicroUsd: 250_000n });
    expect(dryRunOptions(['--run-id', 'image-run', '--seed', '17', '--with-image']).withImage).toBe(true);
    for (const args of [['--sample', '51'], ['--sample', '0'], ['--cap-usd', '0.26'], ['--cap-usd', 'NaN'], ['--seed', 'bad'], ['--run-id', '../escape']]) expect(() => dryRunOptions(['--run-id', 'x', '--seed', '17', ...args])).toThrow();
  });
  it('samples reproducibly across categories and includes ABO and Stüdyo on text and image runs', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: `p${i}`, category: { id: `leaf${i % 10}` }, vendor: { companyName: i < 95 ? 'Renoda Açık Katalog' : 'Renoda Stüdyo' } }));
    const categories = Array.from({ length: 10 }, (_, i) => ({ id: `leaf${i}`, parentId: null }));
    const first = stratifiedSample(rows, categories, '17', 50);
    expect(first.map((p) => p.id)).toEqual(stratifiedSample([...rows].reverse(), categories, '17', 50).map((p) => p.id));
    const ranks = first.map((p) => createHash('md5').update(p.id + '17').digest('hex'));
    expect(ranks).toEqual([...ranks].sort());
    expect(first).toHaveLength(50); expect(new Set(first.map((p) => p.id)).size).toBe(50);
    expect(new Set(first.map((p) => p.vendor.companyName)).size).toBe(2);
    expect(new Set(first.map((p) => p.category.id)).size).toBe(10);
    expect(first.map((p) => p.id)).not.toEqual(stratifiedSample(rows, categories, '18', 50).map((p) => p.id));
  });
  it('parameterizes guard labels without weakening database pins or leaking credentials', () => {
    expect(() => parseSearchDatabaseUrl('postgresql://user:secret@remote/keyif_ai_chat', 'keyif_ai_chat', 'enrich dry run')).toThrow('enrich dry run database refused (HOST)');
    expect(() => parseSearchDatabaseUrl('postgresql://user:secret@localhost/keyif_ai_other', 'keyif_ai_chat', 'enrich dry run')).toThrow('NAME');
  });
});
describe('enrichment review artifacts', () => {
  it('escapes original and proposed values including script tags and image attribute characters', () => {
    const html = renderEnrichReview(metadata, [record]);
    expect(html).toContain('&lt;script&gt;alert(&quot;name&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;script&gt;bad&lt;/script&gt;');
    expect(html).not.toContain('<script>alert'); expect(html).not.toContain('<script>bad');
    expect(html).toContain('x=&quot; onload=&quot;alert(1)');
    expect(html).toContain("connect-src 'none'"); expect(html).toContain('Export ratings');
  });
  it('does not project missing accounting as a free enrichment run', () => {
    const unknown = { ...record, ledger: { ...record.ledger, calls: 0, rows: [] } };
    expect(renderEnrichSummary(metadata, [unknown])).toContain('unavailable (no attempted products or incomplete accounting)');
  });
  it('reports failed/truncated usage, drops, cache hits and cold/batch projections', () => {
    const summary = renderEnrichSummary(metadata, [record]);
    expect(summary).toContain('Truncation count: 1'); expect(summary).toContain('1/4');
    expect(summary).toContain('0.000500'); expect(summary).toContain('0.1000');
    expect(summary).toContain('4,518'); expect(summary).toContain('50% discount');
    expect(summary).toContain('no Batch API calls made');
  });
});

describe('enrichment main loop', () => {
  const raw = { colours: ['bej'], materials: ['meşe'], styleTags: ['modern'], nameTr: 'Berjer', categorySuspect: null, confidence: 'high' };
  function fixture(withImage = false) {
    const events: string[] = [], checkpoints: string[] = [];
    const generate = vi.fn(async (_request: AiRequest<unknown>) => { events.push('generate'); });
    const ai = { async generate<T>(request: AiRequest<T>): Promise<AiResult<T>> {
      await generate(request);
      return { data: request.parse(raw), callId: 'call', model: metadata.model, durationMs: 1 };
    } };
    const loadImage = vi.fn(async () => ({ type: 'image' as const, mediaType: 'image/png' as const, data: 'iVBORw0KGgoAAAANSUhEUg==' }));
    const deps: EnrichRunDependencies = {
      readCosts: vi.fn(async () => { events.push('readCosts'); return []; }),
      operationUsage: vi.fn(async () => { events.push('operationUsage'); return record.ledger; }),
      loadImage,
      generate: (product, operationId, image) => new EnrichService(ai, { aiEnrich: { model: metadata.model } }, ['chair'], image ? async () => image : undefined).enrichOne(product, { withImage, operationId }),
      operationId: (index) => `op-${index}`,
      checkpoint: (records) => { checkpoints.push(JSON.stringify(records, (_k, value) => typeof value === 'bigint' ? String(value) : value)); },
    };
    return { events, checkpoints, generate, deps, loadImage };
  }
  it('prints fixed DB-guard reasons while suppressing arbitrary credential-bearing errors', () => {
    try { parseSearchDatabaseUrl('postgresql://user:test-secret@remote/keyif_ai_chat', 'keyif_ai_chat', 'enrich dry run'); }
    catch (error) {
      expect(enrichRunErrorMessage(error)).toBe('enrich dry run database refused (HOST)');
      expect(enrichRunErrorMessage(error)).not.toContain('test-secret');
    }
    expect(enrichRunErrorMessage(new Error('provider key=test-secret'))).not.toContain('test-secret');
    expect(enrichRunErrorMessage(new Error('enrich dry run database refused (HOST) key=test-secret'))).not.toContain('test-secret');
  });
  it('reads spend and checks the cap before generate, including before the next product', async () => {
    const f = fixture();
    const worst = enrichWorstCase(metadata.model);
    let reads = 0;
    f.deps.readCosts = vi.fn(async () => { f.events.push('readCosts'); return reads++ ? [{ costMicroUsd: 500n }] : []; });
    const meta = { ...metadata, capMicroUsd: worst + 499n };
    const records = await runEnrichProducts([record.input, { ...record.input, id: 'p2' }], meta, f.deps);
    expect(f.generate).toHaveBeenCalledTimes(1);
    expect(f.events).toEqual(['readCosts', 'generate', 'operationUsage', 'readCosts']);
    expect(records).toHaveLength(1); expect(meta.stopped).toContain('cap reached');
    const blocked = fixture();
    await runEnrichProducts([record.input], { ...metadata, capMicroUsd: worst - 1n }, blocked.deps);
    expect(blocked.generate).not.toHaveBeenCalled(); expect(blocked.events).toEqual(['readCosts']);
  });
  it('records missing/failing images as skipped without ledger calls and continues to generate for later products', async () => {
    const f = fixture(true);
    f.loadImage.mockRejectedValueOnce(new Error('fetch failed'));
    const products = [{ ...record.input, id: 'no-image', mainImage: null }, { ...record.input, id: 'bad-image' }, { ...record.input, id: 'good-image' }];
    const meta = { ...metadata, withImage: true };
    const records = await runEnrichProducts(products, meta, f.deps);
    expect(records.map((r) => r.skipReason)).toEqual(['IMAGE_MISSING', 'IMAGE_FETCH_FAILED', undefined]);
    expect(records.slice(0, 2).every((r) => r.skipped && !r.error && !r.pending && r.ledger.calls === 0)).toBe(true);
    // Only the loop loads each image; the service consumes the prepared block.
    expect(f.generate).toHaveBeenCalledTimes(1); expect(f.deps.readCosts).toHaveBeenCalledTimes(1);
    expect(f.deps.operationUsage).toHaveBeenCalledTimes(1); expect(meta.stopped).toBeUndefined();
    expect(JSON.parse(f.checkpoints.at(-1)!)).toHaveLength(3);
  });
  it('checkpoints a paid response before reading its ledger, and retains it when the next ledger read fails', async () => {
    const f = fixture(); let reads = 0;
    f.deps.readCosts = vi.fn(async () => { if (reads++) throw new Error('db unavailable'); return []; });
    f.deps.operationUsage = vi.fn(async () => {
      expect(JSON.parse(f.checkpoints.at(-1)!)[0].result.callId).toBe('call');
      return record.ledger;
    });
    const meta = { ...metadata };
    await runEnrichProducts([record.input, { ...record.input, id: 'p2' }], meta, f.deps);
    const saved = JSON.parse(f.checkpoints.at(-1)!);
    expect(saved[0].result.callId).toBe('call'); expect(saved[0].pending).toBeUndefined();
    expect(meta.stopped).toContain('Ledger unavailable'); expect(f.generate).toHaveBeenCalledTimes(1);
  });
});

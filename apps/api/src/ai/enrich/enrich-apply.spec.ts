import { describe, expect, it } from 'vitest';
import { assertProvenance, applyOptions, contentHash, decideFill, decideRevert, parseAppliedLine, type ApplyRecord } from '../../../scripts/lib/enrich-apply';
import { assertResumeProvenance, generateOptions, isSuccessful, journalKey, mergeJsonl, planResume, recordsSpendMicro, selectCandidates } from '../../../scripts/lib/enrich-generate';
import { enrichRunErrorMessage } from '../../../scripts/lib/enrich-run';
import type { DryRunMetadata, DryRunRecord } from '../../../scripts/lib/enrich-render';

const base = { name: 'Sofa', description: 'd', category: { id: 'c1', name: 'Kanepe', slug: 'kanepe' }, width: 1, depth: 2, height: 3 };
const none = { colours: [] as string[], materials: [] as string[], styleTags: [] as string[] };
const rec = (id: string, over: Partial<ApplyRecord> = {}, out = { colours: ['gri'], materials: ['kumaş'], styleTags: ['modern'], confidence: 'medium' as 'low' | 'medium' | 'high' }): ApplyRecord =>
  ({ input: { id, ...base, ...none, mainImage: null }, result: { data: { output: out } }, ...over });
const cur = (over: Partial<typeof none> = {}) => ({ ...base, ...none, ...over });

describe('generate options', () => {
  it('requires run id and a cap in (0,10]', () => {
    expect(generateOptions(['--run-id', 'full-1', '--cap-usd', '10', '--total-cap-usd', '50'])).toMatchObject({ withImage: true, limit: null, resume: false, capMicroUsd: 10_000_000n });
    for (const args of [['--cap-usd', '1'], ['--run-id', 'x'], ['--run-id', 'x', '--cap-usd', '0'], ['--run-id', 'x', '--cap-usd', '10.01'], ['--run-id', '../x', '--cap-usd', '1', '--total-cap-usd', '2'], ['--run-id', 'x', '--cap-usd', '1', '--total-cap-usd', '2', '--limit', '0'], ['--run-id', 'x', '--cap-usd', '1'], ['--run-id', 'x', '--cap-usd', '1', '--total-cap-usd', '51'], ['--run-id', 'x', '--cap-usd', '1', '--total-cap-usd', '2', '--with-image', '--no-image']]) expect(() => generateOptions(args)).toThrow();
  });
  it('parses image, limit and resume switches', () => {
    expect(generateOptions(['--run-id', 'x', '--cap-usd', '1', '--total-cap-usd', '2', '--no-image', '--limit', '25', '--resume', '--plan-only'])).toMatchObject({ withImage: false, limit: 25, resume: true, planOnly: true, totalCapMicroUsd: 2_000_000n });
  });
});
describe('candidate selection and resume', () => {
  it('keeps only products with an empty tag field, ordered by id, and counts the excluded', () => {
    const rows = [{ id: 'b', ...none }, { id: 'a', colours: ['x'], materials: ['y'], styleTags: ['z'] }, { id: 'c', ...none, colours: ['x'] }];
    const { candidates, excluded } = selectCandidates(rows, null);
    expect(candidates.map((r) => r.id)).toEqual(['b', 'c']); expect(excluded).toBe(1);
    expect(selectCandidates(rows, 1).candidates.map((r) => r.id)).toEqual(['b']);
  });
  const prior = (id: string, hash: string, ok = true): DryRunRecord => ({ input: { id } as never, inputHash: hash, operationId: 'o', latencyMs: 1, ledger: {} as never, ...(ok ? { result: {} as never } : { error: 'X' }) });
  it('skips successful same-hash results, reruns failed or changed ones, carries the rest', () => {
    const products = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    const previous = [prior('a', 'h'), prior('b', 'old'), prior('c', 'h', false), prior('gone', 'h')];
    const plan = planResume(products, previous, () => 'h');
    expect(plan.toRun.map((p) => p.id)).toEqual(['b', 'c', 'd']);
    expect(plan.reused.map((r) => r.input.id)).toEqual(['a']);
    expect(plan.carried.map((r) => r.input.id)).toEqual(['a', 'gone']);
    expect(isSuccessful(prior('a', 'h'))).toBe(true); expect(isSuccessful(prior('a', 'h', false))).toBe(false);
  });
});
describe('apply options', () => {
  it('defaults to dry and needs --results', () => {
    expect(applyOptions(['--results', 'r.json'])).toMatchObject({ mode: 'dry', minConfidence: 'medium' });
    expect(applyOptions(['--results', 'r.json', '--write', '--min-confidence', 'high'])).toMatchObject({ mode: 'write', minConfidence: 'high' });
    expect(applyOptions(['--revert', 'a.jsonl']).mode).toBe('revert');
    for (const args of [[], ['--write'], ['--results', 'r', '--dry', '--write'], ['--results', 'r', '--revert', 'a'], ['--revert', 'a', '--write'], ['--results', 'r', '--min-confidence', 'max'], ['--results']]) expect(() => applyOptions(args)).toThrow();
  });
});
describe('fill-only decision', () => {
  it('fills only empty fields with non-empty proposals', () => {
    const d = decideFill(rec('p'), cur({ colours: ['beyaz'] }), 'medium');
    expect(d).toMatchObject({ action: 'fill', fields: { materials: ['kumaş'], styleTags: ['modern'] } });
    expect((d as { fields: object }).fields).not.toHaveProperty('colours');
  });
  it('never fills when nothing is empty or the proposal is empty', () => {
    expect(decideFill(rec('p'), cur({ colours: ['a'], materials: ['b'], styleTags: ['c'] }), 'low')).toEqual({ action: 'skip', reason: 'NOTHING_TO_FILL' });
    expect(decideFill(rec('p', {}, { colours: [], materials: [], styleTags: [], confidence: 'high' }), cur(), 'low')).toEqual({ action: 'skip', reason: 'NOTHING_TO_FILL' });
  });
  it('applies the confidence threshold', () => {
    const low = rec('p', {}, { colours: ['gri'], materials: [], styleTags: [], confidence: 'low' as never });
    expect(decideFill(low, cur(), 'medium')).toEqual({ action: 'skip', reason: 'LOW_CONFIDENCE' });
    expect(decideFill(low, cur(), 'low').action).toBe('fill');
    expect(decideFill(rec('p'), cur(), 'high')).toEqual({ action: 'skip', reason: 'LOW_CONFIDENCE' });
  });
  it('skips failed records and missing products', () => {
    expect(decideFill({ ...rec('p'), result: undefined, error: 'X' }, cur(), 'low')).toEqual({ action: 'skip', reason: 'NO_RESULT' });
    expect(decideFill(rec('p'), null, 'low')).toEqual({ action: 'skip', reason: 'MISSING_OR_NOT_PUBLIC' });
  });
  it('treats changed name/description/category/dimensions as stale but ignores tag differences', () => {
    expect(decideFill(rec('p'), { ...cur(), name: 'Renamed' }, 'low')).toEqual({ action: 'skip', reason: 'STALE_INPUT' });
    expect(decideFill(rec('p'), { ...cur(), category: { id: 'c2' } }, 'low')).toEqual({ action: 'skip', reason: 'STALE_INPUT' });
    expect(decideFill(rec('p'), { ...cur(), width: 9 }, 'low')).toEqual({ action: 'skip', reason: 'STALE_INPUT' });
    expect(contentHash({ ...base })).toBe(contentHash({ ...base, description: base.description }));
    expect(decideFill(rec('p'), cur({ colours: ['x'] }), 'low').action).toBe('fill');
  });
});
describe('revert decision', () => {
  const line = parseAppliedLine(JSON.stringify({ id: 'p', before: { colours: [], materials: ['a'], styleTags: [] }, after: { colours: ['gri'], materials: ['a'], styleTags: ['modern'] }, wrote: ['colours', 'styleTags'] }));
  it('restores only fields still equal to the applied value', () => {
    expect(decideRevert(line, { colours: ['gri'], materials: ['a'], styleTags: ['modern'] })).toEqual({ restore: { colours: [], styleTags: [] }, conflicts: [] });
    expect(decideRevert(line, { colours: ['gri', 'x'], materials: ['a'], styleTags: ['modern'] })).toEqual({ restore: { styleTags: [] }, conflicts: ['colours'] });
    expect(decideRevert(line, null)).toEqual({ restore: {}, conflicts: [] });
  });
  it('rejects malformed applied lines', () => { expect(() => parseAppliedLine('{"id":"p"}')).toThrow(); });
});
describe('review fixes', () => {
  it('revert never touches a field apply did not write, even if it looks changed', () => {
    const l = parseAppliedLine(JSON.stringify({ id: 'p', before: { colours: [], materials: [], styleTags: [] }, after: { colours: ['gri'], materials: ['vendor'], styleTags: [] }, wrote: ['colours'] }));
    expect(decideRevert(l, { colours: ['gri'], materials: ['vendor'], styleTags: [] })).toEqual({ restore: { colours: [] }, conflicts: [] });
    expect(() => parseAppliedLine(JSON.stringify({ id: 'p', before: none, after: none }))).toThrow();
  });
  it('refuses results from another prompt version and drops out-of-vocabulary values', () => {
    expect(() => assertProvenance({}, 'v3')).toThrow(); expect(() => assertProvenance({ promptVersion: 'v1' }, 'v3')).toThrow(); expect(() => assertProvenance(undefined, 'v3')).toThrow();
    expect(() => assertProvenance({ promptVersion: 'v3' }, 'v3')).not.toThrow();
    const d = decideFill(rec('p', {}, { colours: ['gri', 'not-a-colour'], materials: ['not-a-material'], styleTags: ['modern', 'zzz'], confidence: 'high' }), cur(), 'low');
    expect(d).toMatchObject({ action: 'fill', fields: { colours: ['gri'], styleTags: ['modern'] } });
    expect((d as { fields: object }).fields).not.toHaveProperty('materials');
  });
  it('resume requires the same prompt, model and image mode', () => {
    const cur2 = { promptVersion: 'v3', model: 'm', withImage: true };
    expect(() => assertResumeProvenance(cur2, cur2)).not.toThrow();
    for (const prev of [undefined, { model: 'm', withImage: true }, { ...cur2, promptVersion: 'v2' }, { ...cur2, model: 'x' }, { ...cur2, withImage: false }]) expect(() => assertResumeProvenance(prev, cur2)).toThrow();
  });
  const led = (c: string) => ({ costMicroUsd: c }) as never;
  it('sums earlier spend including pending records and survives odd values', () => {
    const r = (c: string | undefined): DryRunRecord => ({ input: { id: 'x' } as never, inputHash: 'h', operationId: 'o', latencyMs: 0, ledger: c === undefined ? (undefined as never) : led(c), pending: true });
    expect(recordsSpendMicro([r('600'), r('400'), r(undefined), r('junk')])).toBe(1000n);
  });
  it('journal: last line per product wins, first position kept; pending then final are both logged', () => {
    const l = (id: string, tag: string) => JSON.stringify({ input: { id }, tag });
    expect(mergeJsonl([l('a', '1'), l('b', '1'), l('a', '2'), ''] ).map((r) => (r as never as { tag: string }).tag)).toEqual(['2', '1']);
    expect(journalKey({ pending: true } as never)).toBe('pending'); expect(journalKey({} as never)).toBe('final');
  });
  it('the total cap stops runEnrichProducts before the next call', async () => {
    const { runEnrichProducts } = await import('../../../scripts/lib/enrich-run');
    const { enrichWorstCase } = await import('../../../scripts/lib/enrich-dry-run');
    const meta = { runId: 'r', seed: '0', withImage: false, model: 'claude-haiku-5-5', capMicroUsd: 10_000_000n } as DryRunMetadata;
    const worst = enrichWorstCase(meta.model); let calls = 0;
    const deps = (carried: bigint) => ({ readCosts: async () => [], operationUsage: async () => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 }), loadImage: async () => { throw new Error('x'); }, generate: async () => { calls++; throw new Error('x'); }, operationId: (i: number) => `o${i}`, checkpoint: () => {}, totalCap: { carriedMicro: carried, totalMicro: 1_000_000n } }) as never;
    const p = [{ id: 'a', ...base, ...none, mainImage: null }] as never;
    await runEnrichProducts(p, { ...meta }, deps(1_000_000n - worst + 1n)); expect(calls).toBe(0);
    await runEnrichProducts(p, { ...meta }, deps(1_000_000n - worst)); expect(calls).toBe(1);
  });
});
describe('safe error printing', () => {
  it('covers the generate and apply guard labels without leaking', () => {
    expect(enrichRunErrorMessage(new Error('enrich generate database refused (HOST)'))).toBe('enrich generate database refused (HOST)');
    expect(enrichRunErrorMessage(new Error('enrich apply database refused (NAME)'))).toBe('enrich apply database refused (NAME)');
    expect(enrichRunErrorMessage(new Error('enrich apply database refused (NAME) pw=secret'))).not.toContain('secret');
  });
});

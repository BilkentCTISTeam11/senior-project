import { describe, expect, it } from 'vitest';
import { applyOptions, contentHash, decideFill, decideRevert, parseAppliedLine, type ApplyRecord } from '../../../scripts/lib/enrich-apply';
import { generateOptions, isSuccessful, planResume, selectCandidates } from '../../../scripts/lib/enrich-generate';
import { enrichRunErrorMessage } from '../../../scripts/lib/enrich-run';
import type { DryRunRecord } from '../../../scripts/lib/enrich-render';

const base = { name: 'Sofa', description: 'd', category: { id: 'c1', name: 'Kanepe', slug: 'kanepe' }, width: 1, depth: 2, height: 3 };
const none = { colours: [] as string[], materials: [] as string[], styleTags: [] as string[] };
const rec = (id: string, over: Partial<ApplyRecord> = {}, out = { colours: ['gri'], materials: ['kumaş'], styleTags: ['modern'], confidence: 'medium' as 'low' | 'medium' | 'high' }): ApplyRecord =>
  ({ input: { id, ...base, ...none, mainImage: null }, result: { data: { output: out } }, ...over });
const cur = (over: Partial<typeof none> = {}) => ({ ...base, ...none, ...over });

describe('generate options', () => {
  it('requires run id and a cap in (0,10]', () => {
    expect(generateOptions(['--run-id', 'full-1', '--cap-usd', '10'])).toMatchObject({ withImage: true, limit: null, resume: false, capMicroUsd: 10_000_000n });
    for (const args of [['--cap-usd', '1'], ['--run-id', 'x'], ['--run-id', 'x', '--cap-usd', '0'], ['--run-id', 'x', '--cap-usd', '10.01'], ['--run-id', '../x', '--cap-usd', '1'], ['--run-id', 'x', '--cap-usd', '1', '--limit', '0'], ['--run-id', 'x', '--cap-usd', '1', '--with-image', '--no-image']]) expect(() => generateOptions(args)).toThrow();
  });
  it('parses image, limit and resume switches', () => {
    expect(generateOptions(['--run-id', 'x', '--cap-usd', '1', '--no-image', '--limit', '25', '--resume'])).toMatchObject({ withImage: false, limit: 25, resume: true });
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
  const line = parseAppliedLine(JSON.stringify({ id: 'p', before: { colours: [], materials: ['a'], styleTags: [] }, after: { colours: ['gri'], materials: ['a'], styleTags: ['modern'] } }));
  it('restores only fields still equal to the applied value', () => {
    expect(decideRevert(line, { colours: ['gri'], materials: ['a'], styleTags: ['modern'] })).toEqual({ restore: { colours: [], styleTags: [] }, conflicts: [] });
    expect(decideRevert(line, { colours: ['gri', 'x'], materials: ['a'], styleTags: ['modern'] })).toEqual({ restore: { styleTags: [] }, conflicts: ['colours'] });
    expect(decideRevert(line, null)).toEqual({ restore: {}, conflicts: [] });
  });
  it('rejects malformed applied lines', () => { expect(() => parseAppliedLine('{"id":"p"}')).toThrow(); });
});
describe('safe error printing', () => {
  it('covers the generate and apply guard labels without leaking', () => {
    expect(enrichRunErrorMessage(new Error('enrich generate database refused (HOST)'))).toBe('enrich generate database refused (HOST)');
    expect(enrichRunErrorMessage(new Error('enrich apply database refused (NAME)'))).toBe('enrich apply database refused (NAME)');
    expect(enrichRunErrorMessage(new Error('enrich apply database refused (NAME) pw=secret'))).not.toContain('secret');
  });
});

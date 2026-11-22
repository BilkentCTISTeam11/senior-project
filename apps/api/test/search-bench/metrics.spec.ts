import { describe, expect, it } from 'vitest';
import { assertCurrentDatabase, assertRunId, parseSearchDatabaseUrl } from './db-guard';
import { createArms, parseContent } from './arms';
import { dedupeFamilies, measure, summarize, type BenchProduct, type BenchQuery, type RunResult } from './metrics';
const categories = [{ id: 'root', slug: 'seating', parentId: null }, { id: 'child', slug: 'chair', parentId: 'root' }, { id: 'other', slug: 'table', parentId: null }];
const product = (id: string, overrides: Partial<BenchProduct> = {}): BenchProduct => ({ id, familyId: null, name: id, category: { id: 'child', slug: 'chair', name: 'Chair' }, price: 100, currency: 'TRY', width: 1, depth: 1, height: 1, colours: [], styleTags: [], thumbnail: null, ...overrides });
const q: BenchQuery = { id: 'q1', class: 'category', text: 'chair', input: { category: 'seating', limit: 10 } };
const result = (products: BenchProduct[], overrides: Partial<RunResult> = {}): RunResult => ({ queryId: q.id, arm: 'fts', ids: products.map((p) => p.id), total: 0, widened: [], latencyMs: 10, ...overrides });
const score = (products: BenchProduct[], grades = {}, query = q, overrides = {}) => measure(query, result(products, overrides), products, { q1: grades }, categories);
describe('search metrics', () => {
  it('computes p@5 and hand-calculated graded nDCG from all judged families', () => {
    const products = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => product(id));
    const row = score(products, { 'p:a': 1, 'p:b': 2, 'p:c': 0, 'p:d': 0, 'p:e': 1, 'p:f': 0, 'p:unreturned': 2 });
    expect(row.pAt5).toBe(3 / 5);
    const actual = 1 + 3 / Math.log2(3) + 1 / Math.log2(6);
    const ideal = 3 + 3 / Math.log2(3) + 1 / Math.log2(4) + 1 / Math.log2(5);
    expect(row.ndcgAt10).toBeCloseTo(actual / ideal, 12);
  });
  it('reports unjudged separately and never counts them as wrong precision', () => {
    const row = score([product('a'), product('b')], { 'p:b': 2 });
    expect(row.pAt5).toBe(1); expect(row.unjudgedAt5).toBe(1); expect(row.unjudgedAt10).toBe(1);
    expect(score([product('a')]).pAt5).toBeNull(); expect(score([product('a')]).ndcgAt10).toBeNull();
  });
  it('keeps unjudged and empty unjudged quality means null with n=0', () => {
    const rows = [score([product('a')]), score([])];
    for (const row of rows) { expect(row.pAt5).toBeNull(); expect(row.ndcgAt10).toBeNull(); }
    const empty = summarize(rows);
    expect(empty.pAt5).toBeNull(); expect(empty.pAt5N).toBe(0);
    expect(empty.ndcgAt10).toBeNull(); expect(empty.ndcgAt10N).toBe(0);
    const mixed = summarize([...rows, score([product('a')], { 'p:a': 2 })]);
    expect(mixed.pAt5).toBe(1); expect(mixed.pAt5N).toBe(1);
    expect(mixed.ndcgAt10).toBe(1); expect(mixed.ndcgAt10N).toBe(1);
  });
  it('excludes expectEmpty queries from quality means while retaining zero results', () => {
    const normal = score([product('a')], { 'p:a': 2 });
    const unexpectedHit = score([product('a')], { 'p:a': 0, 'p:b': 2 }, { ...q, expectEmpty: true });
    const expectedEmpty = score([], {}, { ...q, expectEmpty: true });
    const summary = summarize([normal, unexpectedHit, expectedEmpty]);
    expect(summary.pAt5).toBe(1); expect(summary.pAt5N).toBe(1);
    expect(summary.ndcgAt10).toBe(1); expect(summary.ndcgAt10N).toBe(1);
    expect(summary.queries).toBe(3); expect(summary.zeroResult).toBe(1); expect(summary.zeroResultCorrect).toBe(2);
    const onlyExpected = summarize([unexpectedHit, expectedEmpty]);
    expect(onlyExpected.pAt5).toBeNull(); expect(onlyExpected.pAt5N).toBe(0);
    expect(onlyExpected.ndcgAt10).toBeNull(); expect(onlyExpected.ndcgAt10N).toBe(0);
  });
  it('keeps nDCG null for zero ideal DCG while judged wrong precision remains zero', () => {
    const allWrong = score([product('a')], { 'p:a': 0 });
    expect(allWrong.pAt5).toBe(0); expect(allWrong.ndcgAt10).toBeNull();
    const summary = summarize([allWrong]);
    expect(summary.pAt5N).toBe(1); expect(summary.ndcgAt10N).toBe(0); expect(summary.ndcgAt10).toBeNull();
    expect(score([], { 'p:a': 0 }).ndcgAt10).toBeNull();
    expect(score([], { 'p:a': 2 }).ndcgAt10).toBe(0);
  });
  it('dedupes families at their first rank and supports standalone keys', () => {
    const products = [product('a', { familyId: 'family' }), product('b', { familyId: 'family' }), product('c')];
    expect(dedupeFamilies(products).map((p) => p.id)).toEqual(['a', 'c']);
    const row = score(products, { family: 2, 'p:c': 0 });
    expect(row.pAt5).toBe(0.5); expect(row.unjudgedAt10).toBe(0);
  });
  it('uses centimetres with 0.01cm epsilon for every dimension', () => {
    const query = { ...q, input: { maxWidthCm: 100, maxDepthCm: 100, maxHeightCm: 100 } };
    expect(score([product('a', { width: 1.0001, depth: 1.0001, height: 1.0001 })], {}, query).filterViolations).toEqual([]);
    expect(score([product('a', { width: 1.00011, depth: 1.00011, height: 1.00011 })], {}, query).filterViolations.map((v) => v.filter)).toEqual(['maxWidthCm', 'maxDepthCm', 'maxHeightCm']);
  });
  it('checks category subtrees including comma-separated roots; drift only on widening', () => {
    const outside = product('a', { category: { id: 'other', slug: 'table', name: 'Table' } });
    expect(score([product('a')]).filterViolations).toEqual([]);
    expect(score([outside]).filterViolations).toHaveLength(1);
    expect(score([outside]).categoryDrift).toBeNull();
    const widened = score([outside, product('b')], {}, q, { widened: ['category_as_words'] });
    expect(widened.filterViolations).toEqual([]); expect(widened.categoryDrift).toBe(0.5);
    expect(score([outside], {}, { ...q, input: { category: 'seating,table' } }).filterViolations).toEqual([]);
  });
  it('checks raw prices regardless of currency and still checks filters after widening', () => {
    expect(score([product('a', { currency: 'USD', price: 101 })], {}, { ...q, input: { priceMax: 100 } }, { widened: ['words'] }).filterViolations).toEqual([{ productId: 'a', filter: 'priceMax' }]);
    expect(score([product('b', { price: 99 })], {}, { ...q, input: { priceMin: 100 } }).filterViolations).toHaveLength(1);
  });
  it('uses returned length, not total, for zeroResult and checks expectEmpty', () => {
    expect(score([product('a')]).zeroResult).toBe(false);
    expect(score([], {}, q, { total: 10 }).zeroResult).toBe(true);
    expect(score([]).zeroResultCorrect).toBe(false);
    expect(score([], {}, { ...q, expectEmpty: true }).zeroResultCorrect).toBe(true);
    expect(score([product('a')], {}, { ...q, expectEmpty: true }).zeroResultCorrect).toBe(false);
  });
  it('excludes errors from quality aggregates and calculates latency percentiles', () => {
    const valid = score([product('a')], { 'p:a': 2 });
    const error = score([], {}, q, { error: 'INVALID_TOOL_INPUT', latencyMs: 100 });
    expect(error.zeroResult).toBeNull(); expect(error.zeroResultCorrect).toBeNull();
    const s = summarize([valid, error]);
    expect(s.pAt5).toBe(1); expect(s.zeroResult).toBe(0); expect(s.errors).toBe(1);
    expect(s.latencyP50Ms).toBe(10); expect(s.latencyP95Ms).toBe(100);
  });
});
describe('database guard', () => {
  it('accepts only pinned local URLs and validates connected name', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) expect(parseSearchDatabaseUrl(`postgresql://u:p@${host}/keyif_ai_chat`, undefined).name).toBe('keyif_ai_chat');
    expect(() => parseSearchDatabaseUrl('postgresql://u:p@localhost/another', undefined)).toThrow('NAME');
    expect(() => parseSearchDatabaseUrl('postgresql://u:p@remote/keyif_ai_chat', undefined)).toThrow('HOST');
    for (const key of ['host', 'hostaddr', 'dbname', 'options', 'service', 'HOST']) expect(() => parseSearchDatabaseUrl(`postgresql://localhost/keyif_ai_chat?${key}=x`, undefined)).toThrow('OVERRIDE');
    expect(parseSearchDatabaseUrl('postgres://localhost/keyif_ai_custom', 'keyif_ai_custom').name).toBe('keyif_ai_custom');
    expect(() => parseSearchDatabaseUrl('postgres://localhost/keyif_ai_chat', 'other')).toThrow('NAME');
    expect(() => assertCurrentDatabase('keyif_ai_other', 'keyif_ai_chat')).toThrow('CURRENT_DATABASE');
    expect(() => assertRunId('../escape')).toThrow(); expect(() => assertRunId('..')).toThrow();
  });
});
describe('arm adapter', () => {
  it('parses literal and actual newlines', () => {
    expect(parseContent('<UNTRUSTED_DATA>\\n{"total":4}\\n</UNTRUSTED_DATA>').total).toBe(4);
    expect(parseContent('<UNTRUSTED_DATA>\n{"total":4}\n</UNTRUSTED_DATA>').total).toBe(4);
  });
  it('preserves errors and rewrite input without accepting typo keys silently', async () => {
    const seen: unknown[] = [];
    const arms = createArms({ execute: async (_name, input) => { seen.push(input); return { is_error: true, content: '<UNTRUSTED_DATA>\\n{"error":"INVALID_TOOL_INPUT"}\\n</UNTRUSTED_DATA>' }; } });
    expect((await arms[0]!.search(q)).error).toBe('INVALID_TOOL_INPUT');
    await arms[1]!.search({ ...q, rewrite: 'accent chair' });
    expect(seen[1]).toEqual({ ...q.input, query: 'accent chair' });
  });
});

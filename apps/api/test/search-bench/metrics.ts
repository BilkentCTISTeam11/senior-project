/** Pure benchmark model and metrics: no application or database imports. */
export interface SearchInput {
  query?: string; category?: string; priceMin?: number; priceMax?: number;
  colours?: string[]; styles?: string[]; maxWidthCm?: number; maxDepthCm?: number; maxHeightCm?: number;
  forOpening?: { designId: string; openingId: string; kind: 'DOOR' | 'WINDOW' | ''; widthCm: number; heightCm: number };
  limit?: number;
}
export interface BenchQuery { id: string; class: string; text: string; input: SearchInput; rewrite?: string; notes?: string; expectEmpty?: boolean }
export interface BenchProduct {
  id: string; familyId: string | null; name: string; category: { id: string; slug: string; name: string };
  price: number; currency: string; width: number; depth: number; height: number;
  colours: string[]; styleTags: string[]; thumbnail: string | null;
}
export interface Category { id: string; parentId: string | null; slug: string }
export interface ArmResult { ids: string[]; total: number; widened: string[]; error?: string }
export interface RunResult extends ArmResult { queryId: string; arm: string; latencyMs: number; skipped?: boolean }
export type Grade = 0 | 1 | 2;
export type Judgments = Record<string, Record<string, Grade>>;
export interface Fingerprint { productCount: number; maxUpdatedAt: string | null }
export function readJudgments(value: unknown): Judgments {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid judgments');
  const source = Object.fromEntries(Object.entries(value).filter(([key]) => key !== '_meta')); 
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Invalid judgments');
  for (const [query, grades] of Object.entries(source)) {
    if (['__proto__', 'constructor', 'prototype'].includes(query) || Object.keys(grades ?? {}).some((key) => ['__proto__', 'constructor', 'prototype'].includes(key))) throw new Error('Invalid judgment key');
    if (!grades || typeof grades !== 'object' || Array.isArray(grades) || Object.values(grades).some((g) => typeof g !== 'number' || ![0, 1, 2].includes(g))) throw new Error('Invalid judgment grade');
  }
  return source as Judgments;
}
export const familyKey = (p: BenchProduct): string => p.familyId ?? `p:${p.id}`;
export function dedupeFamilies(products: BenchProduct[]): BenchProduct[] {
  const seen = new Set<string>();
  return products.filter((p) => { const key = familyKey(p); if (seen.has(key)) return false; seen.add(key); return true; });
}
export function inSubtree(categoryId: string, requested: string, categories: Category[]): boolean {
  const roots = new Set(requested.split(',').map((s) => s.trim()));
  const byId = new Map(categories.map((c) => [c.id, c]));
  const seen = new Set<string>();
  let current = byId.get(categoryId);
  while (current && !seen.has(current.id)) {
    if (roots.has(current.slug)) return true;
    seen.add(current.id); current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return false;
}
export interface QueryMetrics {
  queryId: string; class: string; arm: string; expectEmpty?: boolean; pAt5: number | null; ndcgAt10: number | null;
  unjudgedAt5: number; unjudgedAt10: number; zeroResult: boolean | null; zeroResultCorrect: boolean | null;
  filterViolations: { productId: string; filter: string }[]; categoryDrift: number | null; latencyMs: number; error?: string;
}
const dcg = (grades: number[]) => grades.reduce((sum, grade, i) => sum + (2 ** grade - 1) / Math.log2(i + 2), 0);
export function measure(q: BenchQuery, result: RunResult, products: BenchProduct[], judgments: Judgments, categories: Category[]): QueryMetrics {
  if (result.error) return { queryId: q.id, class: q.class, arm: result.arm, expectEmpty: !!q.expectEmpty, pAt5: null, ndcgAt10: null, unjudgedAt5: 0, unjudgedAt10: 0, zeroResult: null, zeroResultCorrect: null, filterViolations: [], categoryDrift: null, latencyMs: result.latencyMs, error: result.error };
  const ranked = dedupeFamilies(products);
  const grades = judgments[q.id] ?? {};
  const top5 = ranked.slice(0, 5), top10 = ranked.slice(0, 10);
  const judged5 = top5.filter((p) => grades[familyKey(p)] !== undefined);
  const ideal = dcg(Object.values(grades).sort((a, b) => b - a).slice(0, 10));
  const filterViolations: QueryMetrics['filterViolations'] = [];
  for (const p of products) {
    if (q.input.priceMin !== undefined && p.price < q.input.priceMin) filterViolations.push({ productId: p.id, filter: 'priceMin' });
    if (q.input.priceMax !== undefined && p.price > q.input.priceMax) filterViolations.push({ productId: p.id, filter: 'priceMax' });
    for (const [dimension, filter] of [['width', 'maxWidthCm'], ['depth', 'maxDepthCm'], ['height', 'maxHeightCm']] as const) {
      const max = q.input[filter];
      if (max !== undefined && p[dimension] * 100 - max > 0.01 + 1e-9) filterViolations.push({ productId: p.id, filter });
    }
    if (q.input.category && !result.widened.length && !inSubtree(p.category.id, q.input.category, categories)) filterViolations.push({ productId: p.id, filter: 'category' });
  }
  const hasJudged10 = top10.some((p) => grades[familyKey(p)] !== undefined);
  return { queryId: q.id, class: q.class, arm: result.arm, expectEmpty: !!q.expectEmpty,
    pAt5: judged5.length ? judged5.filter((p) => grades[familyKey(p)]! >= 1).length / judged5.length : null,
    ndcgAt10: ideal > 0 && (hasJudged10 || !ranked.length) ? dcg(top10.map((p) => grades[familyKey(p)] ?? 0)) / ideal : null,
    unjudgedAt5: top5.length - judged5.length, unjudgedAt10: top10.filter((p) => grades[familyKey(p)] === undefined).length,
    zeroResult: result.ids.length === 0, zeroResultCorrect: (result.ids.length === 0) === !!q.expectEmpty,
    filterViolations, categoryDrift: q.input.category && result.widened.length ? (ranked.length ? ranked.filter((p) => !inSubtree(p.category.id, q.input.category!, categories)).length / ranked.length : 0) : null,
    latencyMs: result.latencyMs, ...(result.error ? { error: result.error } : {}) };
}
const mean = (values: (number | null)[]) => { const known = values.filter((v): v is number => v !== null); return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null; };
export function percentile(values: number[], fraction: number): number | null {
  const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]! : null;
}
export function summarize(rows: QueryMetrics[]) {
  const valid = rows.filter((r) => !r.error);
  const quality = valid.filter((r) => !r.expectEmpty);
  return { queries: rows.length, errors: rows.length - valid.length, pAt5: mean(quality.map((r) => r.pAt5)), pAt5N: quality.filter((r) => r.pAt5 !== null).length,
    ndcgAt10: mean(quality.map((r) => r.ndcgAt10)), ndcgAt10N: quality.filter((r) => r.ndcgAt10 !== null).length,
    unjudgedAt5: valid.reduce((s, r) => s + r.unjudgedAt5, 0), unjudgedAt10: valid.reduce((s, r) => s + r.unjudgedAt10, 0),
    zeroResult: valid.filter((r) => r.zeroResult).length, zeroResultCorrect: valid.filter((r) => r.zeroResultCorrect).length,
    filterViolations: valid.reduce((s, r) => s + r.filterViolations.length, 0), categoryDrift: mean(valid.map((r) => r.categoryDrift)), categoryDriftN: valid.filter((r) => r.categoryDrift !== null).length,
    latencyP50Ms: percentile(rows.map((r) => r.latencyMs), 0.5), latencyP95Ms: percentile(rows.map((r) => r.latencyMs), 0.95) };
}

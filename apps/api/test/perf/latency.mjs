#!/usr/bin/env node
/* global process, console, fetch, performance */
/**
 * CV2-05v-2b latency measurement against a RUNNING api on a scratch database (about 7,700 products).
 *   node latency.mjs <base-url> [iterations=40] [out.json]
 * Sequential requests (after a warm-up round), wall-clock per request in ms. Budget (spec C1): list p95 < 150 ms, category tree p95 < 100 ms.
 */
import { writeFileSync } from 'node:fs';

const [base, iter = '40', out] = process.argv.slice(2);
const n = Number(iter);
const lists = [
  '/products', '/products?page=2', '/products?page=100', '/products?sort=newest', '/products?sort=price_asc', '/products?sort=price_desc',
  '/products?q=koltuk', '/products?q=gri%20sehpa&sort=newest', '/products?category=koltuk', '/products?category=oturma-grubu',
  '/products?colour=gri', '/products?has3d=true', '/products?vendor=mera-form&sort=price_asc', '/products?category=oturma-grubu&colour=gri&has3d=true',
];
const tree = ['/categories'];
// Other collapsed surfaces (reported, not budgeted): home, vendor page (48 newest families + distinct count), product detail (other-from-vendor), map.
const surfaces = ['/home', '/vendors/mera-form', '/products/syn-100', '/products/syn-4001', '/map/locations'];
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)];
const time = async (path) => {
  const t0 = performance.now();
  const res = await fetch(`${base}/api/v1${path}`);
  await res.arrayBuffer();
  if (res.status !== 200) throw new Error(`${path} -> ${res.status}`);
  return performance.now() - t0;
};
const measure = async (paths) => {
  const perPath = {};
  for (const p of paths) await time(p); // warm-up
  for (let i = 0; i < n; i++) for (const p of paths) (perPath[p] ??= []).push(await time(p));
  const all = Object.values(perPath).flat();
  return {
    pooled: { requests: all.length, p50: +pct(all, 50).toFixed(1), p95: +pct(all, 95).toFixed(1), max: +Math.max(...all).toFixed(1) },
    perPath: Object.fromEntries(Object.entries(perPath).map(([p, xs]) => [p, { p50: +pct(xs, 50).toFixed(1), p95: +pct(xs, 95).toFixed(1) }])),
  };
};
const result = { iterations: n, list: await measure(lists), categoryTree: await measure(tree), surfaces: await measure(surfaces) };
result.budget = { listP95Ms: 150, treeP95Ms: 100, listOk: result.list.pooled.p95 < 150, treeOk: result.categoryTree.pooled.p95 < 100 };
const text = JSON.stringify(result, null, 1);
if (out) writeFileSync(out, text + '\n');
console.log(text);

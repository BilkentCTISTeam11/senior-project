/**
 * S4.5 Phase B timing bench: runs `generateLayoutAlternatives` on three representative rooms of the S4.4 benchmark corpus (smallest, median
 * and largest by item count) with the server `free` preset. First call per room = "cold" (the first room also pays process JIT), the next
 * three = "warm" (median reported). Offline, no database, no model call.
 *   pnpm exec tsx scripts/layout-alternatives-bench.ts [/tmp/renoda-s4-5/artifact/pipeline-timing-s45.json]  (runs under the s4.5 policy: generation + reference + s4.5 verification of every candidate; the s4.4 numbers are in pipeline-timing.json)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { generateLayoutAlternatives, type ProductDims } from '@keyif/scene-engine';
import { BENCHMARK_V2_POOL_SEEDS, BENCHMARK_V2_PRODUCTS } from '../../../packages/scene-engine/src/layout/visual-composition/benchmark-v2/corpus';
import { LAYOUT_PRESETS } from '../src/ai/layout-alternatives/layout-alternatives.presets';

const out = process.argv[2] ?? '/tmp/renoda-s4-5/artifact/pipeline-timing-s45.json';
const products: ReadonlyMap<string, ProductDims> = new Map(BENCHMARK_V2_PRODUCTS.map((p): [string, ProductDims] =>
  [p.productId, { productId: p.productId, categorySlug: p.categorySlug, width: p.width, depth: p.depth, height: p.height, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] }]));
const bySize = [...BENCHMARK_V2_POOL_SEEDS].sort((a, b) => a.scene.items.length - b.scene.items.length || (a.id < b.id ? -1 : 1));
const picks = [bySize[0]!, bySize[Math.floor(bySize.length / 2)]!, bySize[bySize.length - 1]!];
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

const rooms = picks.map((spec) => {
  const { constraints } = LAYOUT_PRESETS.free({ baseVersion: 1, scene: spec.scene, products });
  const run = () => generateLayoutAlternatives({ room: spec.room, roomId: spec.scene.roomId, products, baseline: spec.scene, constraints, catalogueTagsAvailable: false, budget: { deadlineMs: 15_000 }, verifyOptions: { policy: 's4.5' } });
  const runs = [run(), run(), run(), run()];
  const summary = (r: ReturnType<typeof run>) => ({ status: r.status, alternatives: r.alternatives.length, kinds: r.alternatives.map((a) => a.suggestion.kind), poolSize: r.diagnostics.poolSize,
    v2: r.diagnostics.v2, rejected: r.rejected, timings: r.timings });
  const warm = runs.slice(1);
  const stages = ['seedMs', 'generateMs', 'bandMs', 'v2Ms', 'selectMs', 'suggestMs', 'referenceMs', 'totalMs'] as const;
  return {
    poolId: spec.id, items: spec.scene.items.length, cold: summary(runs[0]!),
    warm: { runs: warm.length, medianMs: Object.fromEntries(stages.map((s) => [s, median(warm.map((r) => r.timings[s]))])),
      verifyEachMs: warm.map((r) => r.timings.verifyEachMs), totalMsAll: warm.map((r) => r.timings.totalMs) },
  };
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), node: process.version, note: 'cold = first call per room (first room also pays process JIT); warm = median of the next 3 calls', rooms }, null, 2));
console.log(JSON.stringify(rooms.map((r) => ({ pool: r.poolId, items: r.items, coldMs: r.cold.timings.totalMs, warmMs: r.warm.medianMs.totalMs, alt: r.cold.alternatives, status: r.cold.status })), null, 1));

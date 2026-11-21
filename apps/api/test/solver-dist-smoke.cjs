/**
 * Smoke check of the compiled layout solver pool: run it after `pnpm --filter @keyif/api build`.
 *   node apps/api/test/solver-dist-smoke.cjs
 * Starts a PooledLayoutRunner from `dist` (so the real `dist/ai/propose/solver-worker.js` is spawned, exactly as in production),
 * solves one living-room fixture on the pool and in-process, and fails unless the two results are deeply and strictly equal.
 * No database, no network. Exits 0 by itself after `onModuleDestroy`, which also proves the workers do not keep the process alive.
 */
/* global setTimeout */
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { emptyScene, RoomDocumentSchema } = require('@keyif/scene-schema');
const { solveLayout } = require('@keyif/scene-engine');

const dist = resolve(__dirname, '../dist/ai/propose');
for (const file of ['solver-worker.js', 'solver-pool.js', 'solver-runner.js']) assert.ok(existsSync(join(dist, file)), `missing dist/ai/propose/${file}; run the build first`);
const { PooledLayoutRunner, solverWorkerSpec } = require(join(dist, 'solver-runner.js'));

const spec = solverWorkerSpec(dist);
assert.equal(spec.workerFile, join(dist, 'solver-worker.js'), 'the worker must resolve to the compiled file in dist');

const room = RoomDocumentSchema.parse(JSON.parse(readFileSync(resolve(__dirname, '../../../seed/rooms/living-room.json'), 'utf8')));
const input = {
  room, scene: emptyScene('00000000-0000-4000-8000-000000000001'),
  products: new Map([['sofa', { productId: 'sofa', width: 2, depth: 0.9, height: 0.8, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] }]]),
  fixtures: new Map(),
  requests: [{ itemId: 's1', productId: 'sofa', variantId: null, assetVersion: 1, anchor: 'FLOOR' }],
  relations: { zones: [], items: [{ item: 's1', against: { wallIndex: 1 } }] },
};

(async () => {
  const runner = new PooledLayoutRunner({ workers: 2, timeoutMs: 15_000 });
  runner.onModuleInit();
  const expected = solveLayout(input);
  assert.equal(expected.status, 'COMPLETE');
  assert.equal(expected.placed.length, 1);
  const started = Date.now();
  const results = await Promise.all([1, 2, 3, 4].map(() => runner.run(input))); // two workers, so two of these queue
  for (const result of results) assert.deepStrictEqual(result, expected);
  console.log(`dist smoke ok: ${results.length} solves on ${runner.workers} workers in ${Date.now() - started} ms, status ${expected.status}, results strictly equal to the in-process solve`);
  await runner.onModuleDestroy();
  await assert.rejects(() => runner.run(input), { code: 'AI_UNAVAILABLE' });
  setTimeout(() => { console.error('process did not exit: a worker is still holding it'); process.exit(1); }, 5_000).unref();
})().catch((error) => { console.error(error); process.exit(1); });

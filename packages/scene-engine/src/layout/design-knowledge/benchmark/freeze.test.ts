import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { BENCHMARK_ID, BENCHMARK_PRODUCTS, BENCHMARK_SCENARIOS } from './corpus';
import { evaluateGeometry } from './oracle.testkit';

const sha256 = (contents: string | Buffer) => createHash('sha256').update(contents).digest('hex');
const products = new Map(BENCHMARK_PRODUCTS.map((product) => [product.productId, product]));

describe(BENCHMARK_ID, () => {
  it('pins the corpus data, including labels, thresholds and preferences, and the independent oracle source', () => {
    const corpus = JSON.stringify({ id: BENCHMARK_ID, products: BENCHMARK_PRODUCTS, scenarios: BENCHMARK_SCENARIOS });
    expect(sha256(corpus)).toBe('524251ca1cbca564151b7d8d7e34a8130ea2f10a23bdd092079b6d336f40a6ef');
    expect(sha256(readFileSync(new URL('./oracle.testkit.ts', import.meta.url))))
      .toBe('1e6a9c4fc5678d94df0e43ff98c0743dc6045771f36cefd980780232d7957597');
    expect(Object.isFrozen(BENCHMARK_SCENARIOS)).toBe(true);
    expect(Object.isFrozen(BENCHMARK_PRODUCTS[0])).toBe(true);
    expect(Object.isFrozen(BENCHMARK_SCENARIOS[0]?.variants[0]?.scene.items[0]?.position)).toBe(true);
    expect(Object.isFrozen(BENCHMARK_SCENARIOS[0]?.variants[0]?.expected)).toBe(true);
  });

  it.each(BENCHMARK_SCENARIOS)('$id matches the authored geometry and preference labels', (scenario) => {
    const { room, probes, variants, comparisons } = scenario;
    expect(RoomDocumentSchema.parse(room)).toEqual(room);
    expect(new Set(probes.map(({ id }) => id)).size).toBe(probes.length);
    expect(new Set(variants.map(({ id }) => id)).size).toBe(variants.length);
    expect(variants.some(({ id }) => id === scenario.baselineId)).toBe(true);

    for (const { id, scene, expected } of variants) {
      expect(SceneDocumentSchema.parse(scene)).toEqual(scene);
      expect(Object.keys(expected).sort()).toEqual(probes.map((probe) => probe.id).sort());
      for (const probe of probes) {
        const result = evaluateGeometry({ room, scene, products }, probe.check);
        expect(result.status, `${id}/${probe.id}`).toBe(expected[probe.id]);
      }
    }

    for (const { leftId, rightId, expected } of comparisons) {
      const left = variants.find(({ id }) => id === leftId)!;
      const right = variants.find(({ id }) => id === rightId)!;
      const both = probes.map(({ id }) => [left.expected[id], right.expected[id]]);
      const leftWins = both.some(([a, b]) => a === 'pass' && b === 'fail');
      const rightWins = both.some(([a, b]) => a === 'fail' && b === 'pass');
      if (expected === 'tie') expect(both.every(([a, b]) => a === b)).toBe(true);
      else expect([leftWins, rightWins]).toEqual([true, expected === 'tradeoff']);
    }
  });

  it('reports angles, gaps and viewing ratios independently of the label bands', () => {
    const { room, variants: [variant] } = BENCHMARK_SCENARIOS[0]!;
    const input = { room, scene: variant!.scene, products };
    expect(evaluateGeometry(input, { kind: 'heading', sourceId: 'sofa', targetId: 'tv', band: {} }).value)
      .toBeCloseTo(0);
    expect(evaluateGeometry(input, { kind: 'edge-gap', sourceId: 'sofa', targetId: 'coffee', band: {} }).value)
      .toBeCloseTo(0.45);
    expect(evaluateGeometry(input, { kind: 'viewing-ratio', sourceId: 'sofa', targetId: 'tv', band: {} }).value)
      .toBeCloseTo(3.1 / 1.2);
  });
});

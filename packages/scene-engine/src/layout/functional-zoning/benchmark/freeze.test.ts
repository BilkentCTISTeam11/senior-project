import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { ZONING_BENCHMARK_ID as id, ZONING_BENCHMARK_PRODUCTS as products, ZONING_BENCHMARK_SCENARIOS as scenarios } from './corpus';
import { evaluateZoningGeometry, type ZoningCheck } from './oracle.testkit';

const catalogue = new Map(products.map((entry) => [entry.productId, entry]));
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

function read(scenarioId: string, variantId: string, probeId: string, override?: (check: ZoningCheck) => ZoningCheck) {
  const { room, variants, probes } = scenarios.find((scenario) => scenario.id === scenarioId)!;
  const { scene } = variants.find((variant) => variant.id === variantId)!;
  const { check } = probes.find((probe) => probe.id === probeId)!;
  return evaluateZoningGeometry({ room, scene, products: catalogue }, override ? override(check) : check);
}

describe(id, () => {
  it('pins the authored inputs and labels and the independent oracle source', () => {
    expect(sha(JSON.stringify({ id, products, scenarios })))
      .toBe('e9f9c07a1a94023fa31aa9465ddf499d4d98520ab3b5ad39c5c82281de4f8052');
    expect(sha(readFileSync(new URL('./oracle.testkit.ts', import.meta.url))))
      .toBe('9e68f1be44a20d14bdf6db4f620fc5d6f989cfbdee68111f21166466e4a5874d');
    expect(Object.isFrozen(scenarios)).toBe(true);
    expect(Object.isFrozen(scenarios[0]?.variants[0]?.expected)).toBe(true);
    expect(Object.isFrozen(scenarios[0]?.room.floorPolygon[0])).toBe(true);
    expect(Object.isFrozen(products[0])).toBe(true);
  });

  it.each(scenarios)('$id matches the authored labels in production-shaped documents', (scenario) => {
    const { room, variants, probes, baselineId } = scenario;
    expect(RoomDocumentSchema.parse(room)).toEqual(room);
    expect(new Set(probes.map((probe) => probe.id)).size).toBe(probes.length);
    expect(new Set(variants.map((variant) => variant.id)).size).toBe(variants.length);
    expect(variants.some((variant) => variant.id === baselineId)).toBe(true);
    for (const { id, scene, expected } of variants) {
      expect(SceneDocumentSchema.parse(scene)).toEqual(scene);
      expect(Object.keys(expected).sort()).toEqual(probes.map((probe) => probe.id).sort());
      for (const { id: probeId, check } of probes) {
        const result = evaluateZoningGeometry({ room, scene, products: catalogue }, check);
        expect(result.status, `${id}/${probeId}`).toBe(expected[probeId]);
        if (check.kind === 'route') expect(result.testedWidthM).toBe(check.widthM);
      }
    }
    for (const tie of scenario.comparisons ?? []) {
      const left = variants.find((variant) => variant.id === tie.leftId);
      const right = variants.find((variant) => variant.id === tie.rightId);
      expect(left).toBeDefined();
      expect(right?.expected).toEqual(left?.expected);
    }
  });

  it('distinguishes a detour, a direct route, and a disconnected route', () => {
    expect(read('concave-indirect-route', 'around-notch', 'around-notch-068')).toMatchObject({ status: 'pass', direct: false });
    expect(read('detour-and-multiple-valid-layouts', 'centered-dining', 'through-068')).toMatchObject({ status: 'pass', direct: false });
    expect(read('detour-and-multiple-valid-layouts', 'left-dining', 'through-068')).toMatchObject({ status: 'pass', direct: true });
    expect(read('detour-and-multiple-valid-layouts', 'right-dining', 'through-068')).toMatchObject({ status: 'pass', direct: true });
    expect(read('disconnected-activity-areas', 'solid-partition', 'through-068')).toMatchObject({ status: 'fail', direct: false });
    expect(read('route-under-hanging-partition', 'overhead-partition', 'through-068')).toMatchObject({ status: 'pass', direct: true });
  });

  it('resolves the exact half-metre choke and measures the overlapping area', () => {
    const atWidth = (widthM: number) => read('narrow-bottleneck', 'half-metre-gap', 'through-044',
      (check) => check.kind === 'route' ? { ...check, widthM } : check);
    expect(atWidth(0.5)).toMatchObject({ status: 'pass', direct: true });
    expect(atWidth(0.501)).toMatchObject({ status: 'fail', direct: false });
    expect(read('multipurpose-compatible-overlap', 'alternating', 'dining-study-overlap').value).toBeCloseTo(0.975);
    expect(read('concurrent-overlap-conflict', 'simultaneous', 'dining-study-overlap').value).toBeCloseTo(0.975);
  });
});

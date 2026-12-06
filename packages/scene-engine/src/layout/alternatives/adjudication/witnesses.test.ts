// S4.5 adjudication: unit tests of the analytic witnesses on hand-built cases with known answers (no engine, no oracle, no pools).
import { describe, expect, it } from 'vitest';
import { runSynthetic } from './adjudicate';
import { syntheticCases } from './synthetic';
import {
  aggregateVerdicts, carriedBasis, clipConvex, corners, penetrationDepth, PROTOCOL, shapeDistance,
} from './witnesses';

describe('primitives with analytic answers', () => {
  it('computes distances, clipping and penetration exactly', () => {
    const a = corners({ x: 0, z: 0, rot: 0, width: 2, depth: 2 }), b = corners({ x: 3, z: 0, rot: 0, width: 2, depth: 2 });
    expect(shapeDistance(a, true, b, true)).toBeCloseTo(1, 12);                       // 1 m gap
    const touching = corners({ x: 2, z: 0, rot: 0, width: 2, depth: 2 });
    expect(shapeDistance(a, true, touching, true)).toBe(0);
    expect(penetrationDepth(a, touching)).toBeCloseTo(0, 12);
    const over = corners({ x: 1.5, z: 0, rot: 0, width: 2, depth: 2 });
    expect(penetrationDepth(a, over)).toBeCloseTo(0.5, 12);
    expect(clipConvex(a, over).length).toBeGreaterThan(2);
    const diamond = corners({ x: 0, z: 0, rot: Math.PI / 4, width: 1, depth: 1 });
    expect(shapeDistance(diamond, true, [[3, -1], [3, 1]], false)).toBeCloseTo(3 - Math.SQRT1_2, 12);
  });
  it('orients footprints with the scene convention (front = +v)', () => {
    const c = corners({ x: 0, z: 0, rot: Math.PI / 2, width: 2, depth: 1 });          // rotated 90: width runs along z
    const zs = c.map((p) => Math.abs(p[1]));
    expect(Math.max(...zs)).toBeCloseTo(1, 12);
  });
  it('orders verdicts: fail > contradictory > uncertain > pass', () => {
    expect(aggregateVerdicts(['pass', 'uncertain', 'fail'])).toBe('fail');
    expect(aggregateVerdicts(['pass', 'uncertain', 'contradictory'])).toBe('contradictory');
    expect(aggregateVerdicts(['not_applicable'])).toBe('not_applicable');
  });
  it('treats a floor-standing table inside a rug as not carried; support needs a resting base and a non-floor anchor', () => {
    const rug = { id: 'rug', productId: 'hali', slug: 'hali', x: 0, z: 0, rot: 0, width: 2.2, depth: 1.6, height: 0.02, y: 0, anchor: 'FLOOR' };
    const table = { id: 't', productId: 'sehpa', slug: 'sehpa', x: 0, z: 0, rot: 0, width: 1, depth: 0.5, height: 0.4, y: 0, anchor: 'FLOOR' };
    expect(carriedBasis(rug, table, false)).toMatchObject({ basis: 'not_established', contained: true });
    expect(carriedBasis(rug, { ...table, y: 0.02, anchor: 'SURFACE' }, false).basis).toBe('geometric_support');
    expect(carriedBasis(rug, table, true).basis).toBe('trusted_declaration');
  });
});

describe('synthetic cases: every witness returns its analytic answer', () => {
  const cases = syntheticCases();
  it('has at least 3 cases for each of the questions (a) to (e)', () => {
    for (const q of ['a', 'b', 'c', 'd', 'e'] as const) expect(cases.filter((c) => c.question === q).length).toBeGreaterThanOrEqual(3);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });
  for (const c of cases) it(`${c.id}: ${c.description}`, () => {
    expect(runSynthetic(c)).toMatchObject(c.expected);
  }, 120_000);
  it('keeps the protocol constants the freeze pins', () => {
    expect(PROTOCOL.epsM).toBe(0.001);
    expect(PROTOCOL.flatCoveringMaxHeightM).toBe(0.02);
  });
});

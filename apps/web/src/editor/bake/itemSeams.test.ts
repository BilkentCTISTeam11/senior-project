import { describe, expect, it } from 'vitest';
import { SphereGeometry } from 'three';
import { encodeLightmap, type EncodedLightmap, type RasterizeMeshInput } from './atlasRasterizer';
import { planItemSeams, stitchItemSeams } from './itemSeams';
import { projectReceiver } from './receiverUv';

const size = 24;

function cut(): RasterizeMeshInput {
  return {
    // Two oppositely wound copies of edge (0,0,0)-(1,0,0). Each chart has a two-texel gutter.
    worldPositions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, -1, 0]),
    worldNormals: new Float32Array(Array.from({ length: 6 }, () => [0, 0, 1]).flat()),
    uv1: new Float32Array([4, 8, 10, 8, 4, 4, 20, 16, 14, 16, 14, 20].map((v) => v / size)),
    albedoRgb: [1, 1, 1],
    indices: null,
  };
}

function map(side: number, sample: (x: number, y: number) => number) {
  const irr = new Float32Array(3 * side * side);
  for (let i = 0; i < side * side; i++) {
    const level = sample(i % side, Math.floor(i / side));
    irr.set([level, level * 0.7, level * 0.4], 3 * i);
  }
  return encodeLightmap({ width: side, height: side, irr }, 1);
}

/** Read the red channel after sRGB decode at the same half-pixel offset as WebGL. */
function read({ width, srgbRgba }: EncodedLightmap, x: number, y: number): number {
  const left = Math.floor(x - 0.5);
  const top = Math.floor(y - 0.5);
  const channel = (i: number) => {
    const s = srgbRgba[i * 4]! / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const dx = x - 0.5 - left;
  const dy = y - 0.5 - top;
  const row = (i: number) => (1 - dx) * channel(i) + dx * channel(i + 1);
  const at = top * width + left;
  return (1 - dy) * row(at) + dy * row(at + width);
}

describe('LV-10 · smooth lightmap seams', () => {
  it('reduces a mismatch on both sides of a cut in linear display space without washing out the gradient', () => {
    const plan = planItemSeams([cut()], size, size);
    const valid = Uint8Array.from({ length: size * size }, (_, i) => +(Math.floor(i / size) !== 7));
    expect(plan.pairs.length).toBeGreaterThan(3);
    for (const level of [1, 30]) {
      const image = map(size, (x) => (x < 12 ? 0.35 + x / 20 : 1 + (x - 10) / 20) * level);
      const before = image.srgbRgba.slice();
      const error = () => Math.abs(read(image, 7.26, 8) - read(image, 17.26, 16));
      const initial = error();
      stitchItemSeams(plan, image, valid);
      expect(error()).toBeLessThan(initial * 0.15);
      expect(read(image, 9, 8)).toBeGreaterThan(read(image, 5, 8));
      const touched = new Set(plan.pixels);
      expect(image.srgbRgba.every((v, i) => i % 4 !== 3 && touched.has(i >> 2) || v === before[i])).toBe(true);
    }
  });

  it.each([0, 1, 200])('preserves a uniform field at level %s, including the padding', (level) => {
    const image = map(size, () => level);
    const before = image.srgbRgba.slice();
    stitchItemSeams(planItemSeams([cut()], size, size), image, new Uint8Array(size * size));
    expect(image.srgbRgba).toEqual(before);
  });

  it('excludes hard normals, point contacts, a third incident face, identical UVs and separate objects', () => {
    const hard = cut();
    hard.worldNormals.set([0, 1, 0], 9);
    const point = cut();
    point.worldPositions[9] = 2;
    const triple = cut();
    triple.uv1 = new Float32Array([...triple.uv1, ...triple.uv1.slice(0, 6)]);
    for (const key of ['worldPositions', 'worldNormals'] as const) {
      triple[key] = new Float32Array([...triple[key], ...triple[key].slice(0, 9)]);
    }
    const continuous = cut();
    continuous.uv1.set([10 / size, 8 / size, 4 / size, 8 / size], 6);
    const singles = [0, 1].map((i) => {
      const m = cut();
      return { ...m, uv1: m.uv1.slice(6 * i, 6 * i + 6), worldPositions: m.worldPositions.slice(9 * i, 9 * i + 9) };
    });
    expect(planItemSeams([hard, point, triple, continuous, ...singles], size, size).pairs).toEqual([]);
  });

  it('does not solve overlapping box projections or imported UVs', () => {
    const geo = new SphereGeometry(1, 20, 14).toNonIndexed();
    const chart = { key: 'item:a:mesh:0', u0: 0, u1: 1, v0: 0, v1: 1, pw: 20, ph: 20 };
    expect(projectReceiver(geo, { ...chart, uv: 'charts' })?.stitchable).toBe(false);
    geo.setAttribute('uv1', geo.getAttribute('uv'));
    expect(projectReceiver(geo, { ...chart, uv: 'mesh' })?.stitchable).toBe(false);
    geo.dispose();
  });

  it.each([30, 50, 80])('reduces discontinuities between vertices on a %s px rounded receiver', (side) => {
    const geo = new SphereGeometry(1, 20, 14).toNonIndexed();
    const result = projectReceiver(geo, { key: 'round', uv: 'charts', u0: 0, v0: 0, u1: 1, v1: 1, pw: side, ph: side })!;
    expect(result.stitchable).toBe(true);
    const p = new Float32Array(geo.getAttribute('position').array);
    const uv = result.uv1;
    const mesh = { ...cut(), worldPositions: p, worldNormals: new Float32Array(geo.getAttribute('normal').array), uv1: uv };
    const plan = planItemSeams([mesh], side, side);
    const image = map(side, (x, y) => 0.3 + 5 * x / side + 3 * y / side);
    // Test at an asymmetric position not used in the solve, independently pairing by geometric position.
    const errors = () => {
      const samples = new Map<string, number>();
      const differences: number[] = [];
      for (let a = 0; a < p.length / 3; a++) {
        const b = a % 3 === 2 ? a - 2 : a + 1;
        const v = (i: number) => [0, 1, 2].map((k) => Math.round(p[i * 3 + k]! * 1e5)).join(',');
        const t = v(a) < v(b) ? 0.371 : 0.629;
        const key = [v(a), v(b)].sort().join('|');
        const xy = (k: number) => side * (uv[2 * a + k]! * t + uv[2 * b + k]! * (1 - t));
        const value = read(image, xy(0), xy(1));
        const prior = samples.get(key);
        if (prior === undefined) samples.set(key, value);
        else differences.push(Math.abs(prior - value));
      }
      return differences.sort((a, b) => b - a).slice(0, 200);
    };
    const before = errors();
    stitchItemSeams(plan, image, new Uint8Array(side * side).fill(1));
    const after = errors();
    expect(after[10]!).toBeLessThan(before[10]! * 0.35);
    expect(after[100]!).toBeLessThan(before[100]! * 0.35);
    geo.dispose();
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cabinetGlb } from '../../src/fit/__fixtures__/cabinet-glb';

/** The GLB's JSON chunk (parsed) and BIN chunk (raw bytes). */
function chunks(glb: Buffer): { json: unknown; bin: Buffer } {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8')) as unknown;
  const binStart = 20 + jsonLength;
  const binLength = glb.readUInt32LE(binStart);
  return { json, bin: glb.subarray(binStart + 8, binStart + 8 + binLength) };
}

/**
 * Deep equality where numbers may differ in the last bits only. Math.pow (sRGB to linear colour) can differ by one ulp
 * between Node versions (22 in CI, newer locally), which changes the last printed digit of a baseColorFactor.
 */
function sameJson(a: unknown, b: unknown, path = '$'): string | null {
  if (typeof a === 'number' && typeof b === 'number') {
    return a === b || Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b)) ? null : `${path}: ${a} != ${b}`;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} != ${b.length}`;
    for (let i = 0; i < a.length; i += 1) {
      const diff = sameJson(a[i], b[i], `${path}[${i}]`);
      if (diff) return diff;
    }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.join() !== keysB.join()) return `${path}: keys ${keysA.join()} != ${keysB.join()}`;
    for (const key of keysA) {
      const diff = sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`);
      if (diff) return diff;
    }
    return null;
  }
  return a === b ? null : `${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`;
}

describe('OC-12 preview: the phone\'s GLB fixture is the route\'s real output', () => {
  it('fitToGlb of the synthetic cabinet equals apps/mobile/src/__tests__/__fixtures__/skeleton-cabinet.glb (rerun experiments/fixtures/write-cabinet-glb.ts when it changes)', () => {
    const fixture = readFileSync(new URL('../../../../apps/mobile/src/__tests__/__fixtures__/skeleton-cabinet.glb', import.meta.url));
    const glb = cabinetGlb();
    expect(glb.subarray(0, 4).toString('latin1')).toBe('glTF');
    const actual = chunks(glb);
    const expected = chunks(fixture);
    // Geometry and every other binary byte must match exactly; the JSON only up to the last bits of a number.
    expect(Buffer.compare(actual.bin, expected.bin)).toBe(0);
    expect(sameJson(actual.json, expected.json)).toBeNull();
  });
});

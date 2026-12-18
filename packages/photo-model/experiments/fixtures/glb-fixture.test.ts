import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cabinetGlb } from '../../src/fit/__fixtures__/cabinet-glb';

describe('OC-12 preview: the phone\'s GLB fixture is the route\'s real output', () => {
  it('fitToGlb of the synthetic cabinet equals apps/mobile/src/__tests__/__fixtures__/skeleton-cabinet.glb (rerun experiments/fixtures/write-cabinet-glb.ts when it changes)', () => {
    const fixture = readFileSync(new URL('../../../../apps/mobile/src/__tests__/__fixtures__/skeleton-cabinet.glb', import.meta.url));
    const glb = cabinetGlb();
    expect(glb.subarray(0, 4).toString('latin1')).toBe('glTF');
    expect(Buffer.compare(glb, fixture)).toBe(0);
  });
});

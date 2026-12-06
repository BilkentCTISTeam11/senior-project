import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCENARIOS_V2 } from '../benchmark-v2/corpus';
import { mapFocalDeclarations, mapSymmetryDeclarations } from './mappings2';

const SRC_SHA = '33022a5cdf16e3c51539d59f8cc14e01c38ff79230d263ab0a999044314d3004';
const OUT_SHA = '5dc2d80c05b3dfa945f9f151d1b06cae564099c18c245bbb3e8c6aa6bded18de';
const sha = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex');
describe('S4.4 round-3 additive mappings (focals, symmetry pairs)', () => {
  it('pins the mapping source and outputs', () => {
    const src = sha(readFileSync(new URL('./mappings2.ts', import.meta.url).pathname));
    const out = sha(JSON.stringify(SCENARIOS_V2.map((s) => ({ id: s.id, focals: mapFocalDeclarations(s), symmetry: mapSymmetryDeclarations(s) }))));
    console.log(`S4.4 MAPPINGS2 src=${src} outputs=${out}`);
    expect(src).toBe(SRC_SHA);
    expect(out).toBe(OUT_SHA);
  });
  it('copies every marked focal and symmetry pair', () => {
    expect(SCENARIOS_V2.reduce((n, s) => n + mapFocalDeclarations(s).length, 0)).toBe(SCENARIOS_V2.reduce((n, s) => n + s.focals.length, 0));
    expect(SCENARIOS_V2.reduce((n, s) => n + mapSymmetryDeclarations(s).length, 0)).toBe(SCENARIOS_V2.reduce((n, s) => n + s.symmetryPairs.length, 0));
  });
});

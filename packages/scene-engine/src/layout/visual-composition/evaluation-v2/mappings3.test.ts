import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateConstraints } from '../../alternatives';
import { BENCHMARK_V2_CONSTRAINTS, BENCHMARK_V2_POOL_SEEDS } from '../benchmark-v2/corpus';
import { mapConstraintsWithCarried } from './mappings3';

const SRC_SHA = '63e2db52f0ad606248cb145b0525d13adf3894259a16702829db3d8e727220f8';
const OUT_SHA = '30c80ab37b49ec41cd7abf774e39ff5c945fa63d4321f1b33c16891209c9472d';
const sha = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex');
describe('S4.4 carried-pairs mapping amendment', () => {
  it('pins source and outputs; every mapped constraint set is valid', () => {
    const seedOf = new Map(BENCHMARK_V2_POOL_SEEDS.map((s) => [s.id, s]));
    const mapped = BENCHMARK_V2_CONSTRAINTS.map((fx) => mapConstraintsWithCarried(seedOf.get(fx.poolId)!, fx));
    for (const c of mapped) expect(validateConstraints(c).ok).toBe(true);
    const src = sha(readFileSync(new URL('./mappings3.ts', import.meta.url).pathname)), out = sha(JSON.stringify(mapped));
    console.log(`S4.4 MAPPINGS3 src=${src} outputs=${out} withCarried=${mapped.filter((c) => c.carried?.length).length}`);
    expect(src).toBe(SRC_SHA);
    expect(out).toBe(OUT_SHA);
  });
});

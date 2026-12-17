import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cloudExtents, parseAutoSizes, parseCaptures, runSizesReplay } from './sizes-replay';

// OC-12 §22.9: the server's sizes on recorded captures, read BY PATH (never copied, never committed). Skipped unless
//   OC12_SIZES_CAPTURES="t4=/path/<captureId>:t5=/path/<captureId>"
//   OC12_SIZES_AUTO="t4=0.466,0.506,1.012:t5=0.465,0.498,1.005"   (optional: the phone's auto box per capture, metres)
// It prints the table and writes sizes.json under the git-ignored <repo>/oc12-experiments-out/sizes/. It asserts that the
// run completes, never that a size passes the owner's tape (that is the report's verdict).
const CAPTURES = process.env.OC12_SIZES_CAPTURES ?? '';

describe('OC-12 §22.9 sizes replay: helpers', () => {
  it('parses name=path and name=w,d,h lists; extents trim on both ends and keep the floor at 0', () => {
    expect(parseCaptures('a=/x/y:/z')).toEqual([{ name: 'a', path: '/x/y' }, { name: 'c1', path: '/z' }]);
    expect(parseAutoSizes('a=0.4,0.5,1')).toEqual(new Map([['a', { width: 0.4, depth: 0.5, height: 1 }]]));
    expect(() => parseAutoSizes('a=0.4,0.5')).toThrow();
    const points = Array.from({ length: 101 }, (_, i) => ({ x: i / 100, y: i / 100, z: -i / 200 }));
    expect(cloudExtents(points)).toEqual({ width: 1, depth: 0.5, height: 1 });
    const trimmed = cloudExtents(points, 0.02)!;
    expect(trimmed.width).toBeCloseTo(0.96);
    expect(trimmed.height).toBeCloseTo(0.98);
  });
});

describe.skipIf(!CAPTURES)('OC-12 §22.9 sizes replay on recorded captures (OC12_SIZES_CAPTURES)', () => {
  it('runs the route\'s skeleton entry on each capture, as recorded, with the auto box and without a declared size', () => {
    const out = resolve(__dirname, '../../../../oc12-experiments-out/sizes');
    mkdirSync(out, { recursive: true });
    const { runs, table } = runSizesReplay(CAPTURES, parseAutoSizes(process.env.OC12_SIZES_AUTO ?? ''), out);
    console.log(table);
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) expect(['done', 'failed']).toContain(run.stage);
  }, 120_000);
});

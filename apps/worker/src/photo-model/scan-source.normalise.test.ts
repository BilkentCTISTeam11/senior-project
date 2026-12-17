import { describe, expect, it, vi } from 'vitest';
import type * as glbModule from '../glb.js';

vi.mock('../glb.js', async (original) => ({ ...await original<typeof glbModule>(), normalizeGlb: vi.fn(async () => { throw new Error('normalise broke'); }) }));

import { buildParametricBox } from '../glb.js';
import { NO_CONVERTERS, readScanSource } from './scan-source.js';

describe('OC-10a part 3a: an error of ours while normalising', () => {
  it('is thrown, not reported as an unreadable scan: the file parsed', async () => {
    const glb = await buildParametricBox({ width: 0.5, depth: 0.5, height: 0.5 });
    await expect(readScanSource(glb, 'GLB', NO_CONVERTERS)).rejects.toThrow('normalise broke');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as conversion from './convert.js';

const { usdz } = vi.hoisted(() => ({ usdz: vi.fn<(raw: Buffer) => Promise<Buffer>>() }));
vi.mock('./convert.js', async (original) => ({ ...await original<typeof conversion>(), usdzToGlb: usdz }));

import { BlenderInfrastructureError, ConversionError } from './convert.js';
import { buildParametricBox } from './glb.js';
import { measureRawScan } from './photo-model-scan.js';

const declared = { width: 0.4, depth: 0.9, height: 1.1 };

describe('OC-10a part 3a: a raw scan measured with the pipeline\'s converters', () => {
  beforeEach(() => usdz.mockReset());

  it('measures a USDZ through the pipeline\'s USDZ converter', async () => {
    usdz.mockResolvedValue(await buildParametricBox({ width: 0.9, depth: 0.4, height: 1.1 }));
    const out = await measureRawScan(Buffer.from('usdz'), 'USDZ', declared, { sliceHeights: [0.1, 0.2] });
    if (!out.ok) throw new Error(out.message);
    expect(usdz).toHaveBeenCalledTimes(1);
    expect(out.measure.size.verdict).toBe('MATCH');
    expect(out.measure.footprint).toMatchObject({ long: 900, short: 400 });
    expect(out.measure.slices.map((slice) => slice.y)).toEqual([100, 200]);
  });

  it('measures a raw GLB without any converter', async () => {
    const out = await measureRawScan(await buildParametricBox({ width: 0.9, depth: 0.4, height: 2.2 }), 'GLB', declared);
    if (!out.ok) throw new Error(out.message);
    expect(usdz).not.toHaveBeenCalled();
    expect(out.measure.size).toMatchObject({ verdict: 'MISMATCH', worstDimension: 'height', worst: 2 });
    expect(out.measure.slices).toHaveLength(11);
  });

  it('names the pipeline\'s own errors: Blender switched off, a file that does not convert', async () => {
    usdz.mockRejectedValueOnce(new ConversionError('USDZ uploads need the 3D converter', 'USDZ_SOURCE_UNAVAILABLE'));
    expect(await measureRawScan(Buffer.from('x'), 'USDZ', declared)).toMatchObject({ ok: false, code: 'BLENDER_UNAVAILABLE' });
    usdz.mockRejectedValueOnce(new ConversionError('USDZ could not be converted to GLB: no stage', 'USDZ_SOURCE_CONVERSION'));
    expect(await measureRawScan(Buffer.from('x'), 'USDZ', declared)).toMatchObject({ ok: false, code: 'SCAN_UNREADABLE' });
    // The pipeline's real glTF reader on a file that is not glTF.
    expect(await measureRawScan(Buffer.from('not json'), 'GLTF', declared)).toMatchObject({ ok: false, code: 'SCAN_UNREADABLE' });
  });

  it('throws the pipeline\'s plumbing errors so the job is retried, never as an unreadable scan', async () => {
    const down = new BlenderInfrastructureError('runner socket closed');
    usdz.mockRejectedValueOnce(down);
    await expect(measureRawScan(Buffer.from('x'), 'USDZ', declared)).rejects.toBe(down);
    const timeout = Object.assign(new ConversionError('USDZ could not be converted to GLB: Command failed', 'USDZ_SOURCE_CONVERSION'), { plumbing: 'TIMEOUT' as const });
    usdz.mockRejectedValueOnce(timeout);
    await expect(measureRawScan(Buffer.from('x'), 'USDZ', declared)).rejects.toBe(timeout);
    usdz.mockRejectedValueOnce(new Error('disk full'));
    await expect(measureRawScan(Buffer.from('x'), 'USDZ', declared)).rejects.toThrow('disk full');
  });

  it('refuses a declared size that is not a size instead of measuring against it', async () => {
    const glb = await buildParametricBox({ width: 0.9, depth: 0.4, height: 1.1 });
    await expect(measureRawScan(glb, 'GLB', { width: 0.4, depth: Number.NaN, height: 1.1 })).rejects.toThrow('declared');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as conversion from './convert.js';

const { usdz } = vi.hoisted(() => ({ usdz: vi.fn<(raw: Buffer) => Promise<Buffer>>() }));
vi.mock('./convert.js', async (original) => ({ ...await original<typeof conversion>(), usdzToGlb: usdz }));

vi.mock('./model-child.js', () => import('../test/support/in-process-model.js'));

import * as child from './model-child.js';
import { GlbRefusedError } from './glb-limits.js';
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

  it('part 3c, review minor 1: the job\'s signal reaches the converter, and a stop is thrown on, never read as an unreadable scan', async () => {
    const stop = new AbortController();
    usdz.mockResolvedValueOnce(await buildParametricBox({ width: 0.9, depth: 0.4, height: 1.1 }));
    expect((await measureRawScan(Buffer.from('usdz'), 'USDZ', declared, { signal: stop.signal })).ok).toBe(true);
    expect(usdz.mock.calls[0]).toEqual([Buffer.from('usdz'), stop.signal]);
    // Stopped while the conversion waits in Blender's line: the converter rejects with a conversion error marked as stopped.
    const reason = new Error('row deadline');
    usdz.mockImplementationOnce(async () => {
      stop.abort(reason);
      throw Object.assign(new ConversionError('USDZ could not be converted to GLB: aborted', 'USDZ_SOURCE_CONVERSION'), { plumbing: 'ABORTED' as const });
    });
    await expect(measureRawScan(Buffer.from('usdz'), 'USDZ', declared, { signal: stop.signal })).rejects.toMatchObject({ plumbing: 'ABORTED' });
    // Already stopped: the converter is not asked at all, and even a refusal that looks like the file's is thrown on.
    usdz.mockClear();
    await expect(measureRawScan(Buffer.from('usdz'), 'USDZ', declared, { signal: stop.signal })).rejects.toBe(reason);
    expect(usdz).not.toHaveBeenCalled();
    const late = new AbortController();
    usdz.mockImplementationOnce(async () => { late.abort(reason); throw new ConversionError('USDZ could not be converted to GLB: no stage', 'USDZ_SOURCE_CONVERSION'); });
    await expect(measureRawScan(Buffer.from('usdz'), 'USDZ', declared, { signal: late.signal })).rejects.toBeInstanceOf(ConversionError);
  });

  it('GENEL-27: reads the file in the model process, with the job\'s signal; a refusal there is an unreadable scan, a fault there is thrown', async () => {
    const glb = await buildParametricBox({ width: 0.9, depth: 0.4, height: 1.1 });
    const run = vi.spyOn(child, 'inModelChild');
    const { signal } = new AbortController();
    usdz.mockResolvedValue(glb);
    await measureRawScan(Buffer.from('usdz'), 'USDZ', declared, { signal });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ kind: 'scan', raw: glb, format: 'GLB' }), { signal });
    run.mockRejectedValueOnce(new GlbRefusedError('GLB_TOO_COMPLEX', 'The model is too large to process.'));
    expect(await measureRawScan(glb, 'GLB', declared)).toMatchObject({ ok: false, code: 'SCAN_UNREADABLE' });
    const fault = new Error('the model process did not start');
    run.mockRejectedValueOnce(fault);
    await expect(measureRawScan(glb, 'GLB', declared)).rejects.toBe(fault);
    run.mockRestore();
  });

  it('refuses a declared size that is not a size instead of measuring against it', async () => {
    const glb = await buildParametricBox({ width: 0.9, depth: 0.4, height: 1.1 });
    await expect(measureRawScan(glb, 'GLB', { width: 0.4, depth: Number.NaN, height: 1.1 })).rejects.toThrow('declared');
  });
});

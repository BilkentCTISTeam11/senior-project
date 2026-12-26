import { describe, expect, it, vi } from 'vitest';
import { GlbRefusedError } from '../glb-limits.js';
import * as glb from '../glb.js';
import { boundsOf, measureScan } from './scan-measure.js';
import { formatOfFileName, NO_CONVERTERS, readScanSource, scanFailureOf, type ScanConverters } from './scan-source.js';

const { buildParametricBox } = glb;

/** An error shaped as `convert.ts`'s `ConversionError` (this folder may not import it; `photo-model-scan.test.ts` uses the real one). */
class ConversionError extends Error {
  constructor(message: string, readonly code: string, readonly userFacing = true) {
    super(message);
    this.name = 'ConversionError';
  }
}

const never = async (): Promise<Buffer> => {
  throw new Error('this converter must not be called');
};
const converters = (over: Partial<ScanConverters>): ScanConverters => ({ GLTF: never, OBJ: never, FBX: never, USDZ: never, ...over });

describe('OC-10a part 3a: a scan read from the asset\'s raw file', () => {
  it('reads a raw GLB as the pipeline does: on the floor, centred, as triangles', async () => {
    const raw = await buildParametricBox({ width: 0.9, depth: 0.4, height: 1.1 });
    const scan = await readScanSource(raw, 'GLB', converters({}));
    if (!scan.ok) throw new Error(scan.message);
    const { min, max } = boundsOf(scan.triangles);
    expect(min[1]).toBeCloseTo(0, 5);
    expect((min[0] + max[0]) / 2).toBeCloseTo(0, 5);
    expect(max[1] - min[1]).toBeCloseTo(1.1, 4);
    const { measure } = measureScan(scan.triangles, { width: 0.4, depth: 0.9, height: 1.1 }, { sliceHeights: [] });
    expect(measure.size.verdict).toBe('MATCH');
    expect(measure.footprint).toMatchObject({ long: 900, short: 400 });
  });

  it('converts another format with the pipeline\'s converter for it, and only that one', async () => {
    const glb = await buildParametricBox({ width: 0.5, depth: 0.5, height: 0.5 });
    const seen: Buffer[] = [];
    const scan = await readScanSource(Buffer.from('usdz bytes'), 'USDZ', converters({ USDZ: async (raw) => { seen.push(raw); return glb; } }));
    expect(scan.ok).toBe(true);
    expect(seen.map((raw) => raw.toString())).toEqual(['usdz bytes']);
  });

  it('goes on unmeasured only when Blender is switched off, and calls a file the converter refused unreadable', async () => {
    const failing = (error: Error) => converters({ USDZ: async () => { throw error; }, FBX: async () => { throw error; } });
    const off = await readScanSource(Buffer.from('x'), 'USDZ', failing(new ConversionError('USDZ uploads need the 3D converter', 'USDZ_SOURCE_UNAVAILABLE')));
    expect(off).toMatchObject({ ok: false, code: 'BLENDER_UNAVAILABLE' });
    expect(await readScanSource(Buffer.from('x'), 'FBX', failing(new ConversionError('no FBX here', 'FBX_UNAVAILABLE')))).toMatchObject({ ok: false, code: 'BLENDER_UNAVAILABLE' });
    expect(await readScanSource(Buffer.from('x'), 'USDZ', failing(new ConversionError('Blender is unavailable', 'BLENDER_UNAVAILABLE', false)))).toMatchObject({ ok: false, code: 'BLENDER_UNAVAILABLE' });
    const bad = await readScanSource(Buffer.from('x'), 'USDZ', failing(new ConversionError('USDZ could not be converted to GLB: no stage', 'USDZ_SOURCE_CONVERSION')));
    expect(bad).toMatchObject({ ok: false, code: 'SCAN_UNREADABLE', message: 'USDZ could not be converted to GLB: no stage' });
    expect(scanFailureOf('text')).toBeNull();
    expect(scanFailureOf(new Error('plain'))).toBeNull();
    await expect(readScanSource(Buffer.from('x'), 'OBJ', NO_CONVERTERS)).rejects.toThrow('no converter');
  });

  it('throws what a second try may cure, so the job is tried again: a runner that is down, a timeout, a full disk, a bug', async () => {
    const failing = (error: Error) => converters({ USDZ: async () => { throw error; } });
    const down = Object.assign(new Error('runner socket closed'), { name: 'BlenderInfrastructureError' });
    await expect(readScanSource(Buffer.from('x'), 'USDZ', failing(down))).rejects.toBe(down);
    for (const plumbing of ['TIMEOUT', 'SPAWN', 'IO', 'ABORTED']) {
      const error = Object.assign(new ConversionError('USDZ could not be converted to GLB: Command failed', 'USDZ_SOURCE_CONVERSION'), { plumbing });
      expect(scanFailureOf(error)).toBeNull();
      await expect(readScanSource(Buffer.from('x'), 'USDZ', failing(error))).rejects.toBe(error);
    }
    await expect(readScanSource(Buffer.from('x'), 'USDZ', failing(new TypeError('a bug')))).rejects.toThrow('a bug');
  });

  it('calls a GLB that does not parse, or holds no triangle, unreadable', async () => {
    expect(await readScanSource(Buffer.from('not a glb at all'), 'GLB', converters({}))).toMatchObject({ ok: false, code: 'SCAN_UNREADABLE' });
    expect(await readScanSource(Buffer.alloc(0), 'GLB', converters({}))).toMatchObject({ ok: false, code: 'SCAN_UNREADABLE' });
  });

  it('calls a scan the worker refuses for its size unreadable, whichever step finds it: a second try cures nothing (GENEL-27)', async () => {
    const refused = new GlbRefusedError('GLB_TOO_COMPLEX', 'The model is too large to process.');
    const unreadable = { ok: false, code: 'SCAN_UNREADABLE' };
    expect(await readScanSource(Buffer.from('x'), 'GLTF', converters({ GLTF: () => Promise.reject(refused) }))).toMatchObject(unreadable);
    const normalize = vi.spyOn(glb, 'normalizeGlb').mockRejectedValueOnce(refused);
    expect(await readScanSource(await buildParametricBox({ width: 1, depth: 1, height: 1 }), 'GLB', converters({}))).toMatchObject(unreadable);
    normalize.mockRestore();
  });

  it('reads the format from a file name', () => {
    expect(formatOfFileName('/a/b/scan.usdz')).toBe('USDZ');
    expect(formatOfFileName('model.GLB')).toBe('GLB');
    expect(formatOfFileName('model.gltf')).toBe('GLTF');
    expect(formatOfFileName('model.ply')).toBeNull();
    expect(formatOfFileName('model')).toBeNull();
  });
});

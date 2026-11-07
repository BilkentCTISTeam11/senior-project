import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'local', WORKER_TMP_DIR: '/tmp', BLENDER_DOCKER_IMAGE: 'keyif-blender:test', ASSET_MAX_TRIANGLES: 50_000, ASSET_MAX_TEXTURE_PX: 2048 } }));
import { config } from './config.js';
import { usdzToGlb } from './convert.js';
let script: string;
const glbOutput = Buffer.alloc(20); glbOutput.write('glTF', 0, 'ascii'); glbOutput.writeUInt32LE(2, 4); glbOutput.writeUInt32LE(20, 8);
beforeEach(() => {
  vi.clearAllMocks(); config.BLENDER_MODE = 'local'; config.WORKER_TMP_DIR = tmpdir();
  vi.mocked(execFile).mockImplementation(((command: string, args: string[], _options: object, callback: (error: Error | null, output?: object) => void) => {
    if (command === 'docker' && args[0] === 'rm') { callback(null, {}); return; }
    const mount = command === 'docker' ? args[args.indexOf('-v') + 1]!.split(':/work')[0]! : undefined;
    const local = (path: string) => mount ? join(mount, basename(path)) : path;
    void (async () => {
      script = await readFile(local(args[args.indexOf('--python') + 1]!), 'utf8');
      expect(await readFile(local(args[args.indexOf('--') + 1]!))).toEqual(Buffer.from('usdz'));
      await writeFile(local(args[args.indexOf('--') + 2]!), glbOutput);
      callback(null, { stdout: 'KEYIF_USDZ_SOURCE {"metersPerUnit":0.01,"upAxis":"Y"}\n', stderr: '' });
    })().catch((error: Error) => callback(error));
  }) as never);
});
describe('USDZ source conversion', () => {
  it('passes triangle/texture budgets to local Blender and logs stage units', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      expect(await usdzToGlb(Buffer.from('usdz'))).toEqual(glbOutput);
      expect(execFile).toHaveBeenCalledWith('blender', [
        '--background', '--python-exit-code', '1', '--python', expect.stringMatching(/\/convert.py$/), '--',
        expect.stringMatching(/\/model.usdz$/), expect.stringMatching(/\/model.glb$/), '50000', '2048',
      ], { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }, expect.any(Function));
      expect(script).toContain('UsdGeom.GetStageMetersPerUnit(stage)');
      expect(script).toContain('UsdGeom.GetStageUpAxis(stage)');
      expect(script).toContain('options = dict(filepath=src, scale=mpu)');
      expect(script).toContain("if 'apply_unit_conversion_scale' in bpy.ops.wm.usd_import.get_rna_type().properties:");
      expect(script).toContain("options['apply_unit_conversion_scale'] = False");
      expect(script).toContain('modifier.ratio = 0.98 * max_triangles / count');
      expect(script).toContain('ratio = max_texture_px / max(width, height)');
      expect(script.indexOf('img.pack()')).toBeGreaterThan(script.indexOf('img.scale('));
      expect(script).toContain("export_format='GLB', export_apply=True, export_yup=True, export_image_format='JPEG'");
      expect(info).toHaveBeenCalledWith('KEYIF_USDZ_SOURCE {"metersPerUnit":0.01,"upAxis":"Y"}');
    } finally { info.mockRestore(); }
  });
  it('passes the same budgets into the production container with networking disabled', async () => {
    config.BLENDER_MODE = 'docker';
    await usdzToGlb(Buffer.from('usdz'));
    expect(execFile).toHaveBeenCalledWith('docker', [
      'run', '--rm', '--name', expect.stringMatching(/^keyif-blender-/), '--network', 'none', '-v', expect.stringMatching(/:\/work$/),
      'keyif-blender:test', 'blender', '--background', '--python-exit-code', '1', '--python', '/work/convert.py', '--',
      '/work/model.usdz', '/work/model.glb', '50000', '2048',
    ], { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 }, expect.any(Function));
  });
  it('rejects unavailable source conversion with a user-facing error', async () => {
    config.BLENDER_MODE = 'off';
    await expect(usdzToGlb(Buffer.from('usdz'))).rejects.toMatchObject({
      code: 'USDZ_SOURCE_UNAVAILABLE', userFacing: true,
      message: 'USDZ uploads need the 3D converter, which is not available here. Upload a GLB instead.',
    });
    expect(execFile).not.toHaveBeenCalled();
  });
  it('rejects Blender failures with USDZ_SOURCE_CONVERSION', async () => {
    vi.mocked(execFile).mockImplementation(((_command: string, _args: string[], _options: object, callback: (error: Error) => void) => callback(new Error('invalid USD'))) as never);
    await expect(usdzToGlb(Buffer.from('usdz'))).rejects.toMatchObject({ code: 'USDZ_SOURCE_CONVERSION', userFacing: true });
  });
});

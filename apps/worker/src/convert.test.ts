import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'local', WORKER_TMP_DIR: '/tmp', BLENDER_DOCKER_IMAGE: 'keyif-blender:test' } }));
import { config } from './config.js';
import { ConversionError, fullGlbObjectKey, glbToUsdz, mobileGlbObjectKey, usdzObjectKey } from './convert.js';

let python: string;
beforeEach(() => {
  vi.clearAllMocks();
  config.BLENDER_MODE = 'local';
  config.WORKER_TMP_DIR = tmpdir();
  vi.mocked(execFile).mockImplementation(((command: string, args: string[], _options: object, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    if (command === 'docker' && args[0] === 'rm') { callback(null, '', ''); return; }
    const mount = command === 'docker' ? args[args.indexOf('-v') + 1]!.split(':/work')[0]! : undefined;
    const local = (path: string) => mount ? join(mount, basename(path)) : path;
    void (async () => {
      python = await readFile(local(args[args.indexOf('--python') + 1]!), 'utf8');
      expect(await readFile(local(args[args.indexOf('--') + 1]!))).toEqual(Buffer.from('glb'));
      await writeFile(local(args[args.indexOf('--') + 2]!), Buffer.from([80,75,3,4]));
      callback(null, '', '');
    })().catch((error: Error) => callback(error, '', ''));
  }) as never);
});

describe('GLB to USDZ Blender invocation', () => {
  it('runs local Blender in an empty scene, preserving metres and Y-up', async () => {
    expect(await glbToUsdz(Buffer.from('glb'))).toEqual(Buffer.from([80,75,3,4]));
    expect(execFile).toHaveBeenCalledWith('blender', [
      '--background', '--python-exit-code', '1', '--python', expect.stringMatching(/\/convert.py$/), '--',
      expect.stringMatching(/\/model.glb$/), expect.stringMatching(/\/model.usdz$/),
    ], { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }, expect.any(Function));
    expect(python).toContain('bpy.ops.wm.read_factory_settings(use_empty=True)');
    expect(python).toContain('bpy.ops.import_scene.gltf(filepath=src)');
    expect(python).toContain("image.file_format = 'PNG'");
    expect(python).toContain("image.file_format not in {'PNG', 'JPEG'}");
    expect(python).toContain('image.save()');
    expect(python).toContain('bpy.context.scene.unit_settings.scale_length = 1.0');
    expect(python).toContain("convert_orientation=True, export_global_forward_selection='NEGATIVE_Z', export_global_up_selection='Y'");
    expect(python).toContain("if 'meters_per_unit' in bpy.ops.wm.usd_export.get_rna_type().properties:");
    expect(python).toContain("options['meters_per_unit'] = 1.0");
    expect(python).toContain('bpy.ops.wm.usd_export(**options)');
  });
  it('runs the production image without networking and with the same /work mount as FBX', async () => {
    config.BLENDER_MODE = 'docker';
    await glbToUsdz(Buffer.from('glb'));
    expect(execFile).toHaveBeenCalledWith('docker', [
      'run', '--rm', '--name', expect.stringMatching(/^keyif-blender-/), '--network', 'none', '-v', expect.stringMatching(/:\/work$/),
      'keyif-blender:test', 'blender', '--background', '--python-exit-code', '1', '--python', '/work/convert.py', '--', '/work/model.glb', '/work/model.usdz',
    ], { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 }, expect.any(Function));
    expect(python).toContain("options['meters_per_unit'] = 1.0");
  });
  it('returns typed unavailability without starting Blender when off', async () => {
    config.BLENDER_MODE = 'off';
    await expect(glbToUsdz(Buffer.from('glb'))).rejects.toMatchObject({ code: 'USDZ_UNAVAILABLE', userFacing: false });
    expect(execFile).not.toHaveBeenCalled();
  });
  it('wraps conversion failures in a typed error', async () => {
    vi.mocked(execFile).mockImplementation(((_command: string, _args: string[], _options: object, callback: (error: Error) => void) => callback(new Error('Blender failed'))) as never);
    await expect(glbToUsdz(Buffer.from('glb'))).rejects.toBeInstanceOf(ConversionError);
    await expect(glbToUsdz(Buffer.from('glb'))).rejects.toMatchObject({ code: 'USDZ_CONVERSION' });
  });
});

it('versions USDZ keys with the first twelve SHA256 hex characters', () => {
  expect(usdzObjectKey('asset', 'product', Buffer.from('abc'))).toBe('products/product/assets/asset.ba7816bf8f01.usdz');
  expect(usdzObjectKey('asset', 'product', Buffer.from('changed'))).not.toBe(usdzObjectKey('asset', 'product', Buffer.from('abc')));
});

it('versions full GLB keys by content, separately from mobile derivatives', () => {
  const buffer = Buffer.from('abc');
  const key = fullGlbObjectKey('asset', 'product', buffer);
  expect(key).toBe('products/product/assets/asset.ba7816bf8f01.glb');
  expect(fullGlbObjectKey('asset', 'product', Buffer.from('abc'))).toBe(key);
  expect(fullGlbObjectKey('asset', 'product', Buffer.from('changed'))).not.toBe(key);
  expect(mobileGlbObjectKey('asset', 'product', buffer)).not.toBe(key);
});

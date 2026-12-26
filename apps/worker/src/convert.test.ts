import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'local', WORKER_TMP_DIR: '/tmp', BLENDER_DOCKER_IMAGE: 'keyif-blender:test' } }));
import { config } from './config.js';
import { ConversionError, fullGlbObjectKey, glbToUsdz, mobileGlbObjectKey, plumbingFailure, usdzObjectKey } from './convert.js';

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

describe('OC-10a part 3a: a Blender run that failed for no fault of the file', () => {
  const failWith = (error: object) =>
    vi.mocked(execFile).mockImplementation(((command: string, args: string[], _options: object, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
      if (command === 'docker' && args[0] === 'rm') { callback(null, '', ''); return; }
      callback(Object.assign(new Error('Command failed: blender'), error), '', '');
    }) as never);
  const failure = async () => glbToUsdz(Buffer.from('glb')).then(() => { throw new Error('did not fail'); }, (error: unknown) => error as ConversionError);

  it('keeps the code and message the pipeline rejects with, and marks the failure as plumbing', async () => {
    failWith({ killed: true, signal: 'SIGTERM', code: null });
    const timeout = await failure();
    expect(timeout).toBeInstanceOf(ConversionError);
    expect(timeout).toMatchObject({ code: 'USDZ_CONVERSION', userFacing: true, plumbing: 'TIMEOUT', message: 'The GLB file could not be converted to USDZ.', detail: 'Command failed: blender' });
    failWith({ code: 'ENOENT' });
    expect((await failure()).plumbing).toBe('SPAWN');
    failWith({ code: 'ENOSPC' });
    expect((await failure()).plumbing).toBe('IO');
    failWith({ name: 'AbortError', code: 'ABORT_ERR' });
    expect((await failure()).plumbing).toBe('ABORTED');
  });

  it('GENEL-27: the message never holds the command or a path; they are the detail for the log', async () => {
    failWith({ code: 1, message: 'Command failed: blender --background --python /srv/tmp/glb-x/convert.py\nTraceback' });
    const refused = await failure();
    expect(refused.message).toBe('The GLB file could not be converted to USDZ.');
    expect(refused.detail).toBe('Command failed: blender --background --python /srv/tmp/glb-x/convert.py\nTraceback');
  });

  it('leaves a run that Blender itself ended with an error as the file\'s', async () => {
    failWith({ code: 1, killed: false, signal: null });
    const refused = await failure();
    expect(refused).toMatchObject({ code: 'USDZ_CONVERSION' });
    expect(refused.plumbing).toBeUndefined();
    expect(plumbingFailure(new Error('Malformed GLB output'))).toBeUndefined();
    expect(plumbingFailure(null)).toBeUndefined();
    expect(plumbingFailure('text')).toBeUndefined();
  });

  it('review minor 8: a Blender that died by a signal of its own is not a time limit; only a run we ended is', async () => {
    // A crash: the child was not killed by us (`killed` false) and ended by SIGSEGV. Blender's verdict on the file.
    failWith({ killed: false, signal: 'SIGSEGV', code: null });
    const crashed = await failure();
    expect(crashed).toMatchObject({ code: 'USDZ_CONVERSION' });
    expect(crashed.plumbing).toBeUndefined();
    expect(plumbingFailure({ killed: false, signal: 'SIGSEGV', code: null })).toBeUndefined();
    expect(plumbingFailure({ killed: false, signal: 'SIGABRT', code: null })).toBeUndefined();
    expect(plumbingFailure({ killed: false, signal: 'SIGKILL', code: null })).toBeUndefined();
    // A child killed for flooding its output buffer was killed by us, but not for its time.
    expect(plumbingFailure({ killed: true, signal: 'SIGTERM', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })).toBeUndefined();
    // Our own time limit, in every mode: execFile's kill, the runner link's `killed`, an AbortSignal.timeout.
    expect(plumbingFailure({ killed: true, signal: 'SIGTERM', code: null })).toBe('TIMEOUT');
    expect(plumbingFailure({ killed: true })).toBe('TIMEOUT');
    expect(plumbingFailure({ name: 'TimeoutError' })).toBe('TIMEOUT');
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

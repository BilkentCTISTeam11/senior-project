import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { blenderDeviceOf, blenderGpuHelperSource, blenderGpuPrelude, blenderGpuSettingsFromEnv, logBlenderDevice, parseBlenderGpuDevices, runWithBlenderGpu, withBlenderDevice, withBlenderGpu } from './gpu.js';

const script = "import bpy\nscene = bpy.context.scene\nscene.cycles.device = 'CPU'\n";
const auto = { mode: 'auto', devices: ['OPTIX', 'CUDA'], minFreeMb: 2048 } as const;

describe('Blender GPU prelude', () => {
  it('leaves the script untouched when BLENDER_GPU=off', () => {
    expect(withBlenderGpu(script, { ...auto, mode: 'off' })).toBe(script);
  });

  it('puts the shared helper and the device choice in front of the script in auto mode', () => {
    const out = withBlenderGpu(script, auto);
    expect(out.endsWith(script)).toBe(true);
    expect(out).toMatch(/^# KEYIF Blender GPU prelude/);
    expect(out).toContain(JSON.stringify(blenderGpuHelperSource()));
    expect(out).toContain("module.enable_gpu(mode='auto', devices=('OPTIX', 'CUDA',), min_free_mb=2048)");
    expect(out).toContain('del _keyif_blender_gpu');
  });

  it('honours the device order and threshold', () => {
    expect(blenderGpuPrelude({ devices: ['CUDA'], minFreeMb: 0 })).toContain("devices=('CUDA',), min_free_mb=0");
  });

  it('rejects anything but OPTIX/CUDA and bad thresholds', () => {
    expect(() => blenderGpuPrelude({ devices: [], minFreeMb: 1 })).toThrow();
    expect(() => blenderGpuPrelude({ devices: ['CUDA'], minFreeMb: -1 })).toThrow();
    expect(() => blenderGpuPrelude({ devices: ['CUDA'], minFreeMb: 1.5 })).toThrow();
    expect(parseBlenderGpuDevices(' optix, CUDA ,cuda')).toEqual(['OPTIX', 'CUDA']);
    expect(() => parseBlenderGpuDevices('HIP')).toThrow(/OPTIX and\/or CUDA/);
    expect(() => parseBlenderGpuDevices("CUDA');import os#")).toThrow();
    expect(() => parseBlenderGpuDevices('')).toThrow();
  });
});

describe('BLENDER_GPU from the environment (photo-model CLI)', () => {
  it('defaults to off (no GPU unless BLENDER_GPU=auto), OPTIX then CUDA, 2048 MB', () => {
    expect(blenderGpuSettingsFromEnv({})).toEqual({ ...auto, mode: 'off' });
    expect(blenderGpuSettingsFromEnv({ BLENDER_GPU: 'auto' })).toEqual(auto);
  });
  it('reads the three variables', () => {
    expect(blenderGpuSettingsFromEnv({ BLENDER_GPU: 'auto', BLENDER_GPU_DEVICES: 'cuda', BLENDER_GPU_MIN_FREE_MB: '1600' })).toEqual({ mode: 'auto', devices: ['CUDA'], minFreeMb: 1600 });
  });
  it('turns the GPU off for off and for anything malformed', () => {
    for (const env of [{ BLENDER_GPU: 'off' }, { BLENDER_GPU: 'yes' }, { BLENDER_GPU_DEVICES: 'HIP' }, { BLENDER_GPU_MIN_FREE_MB: '-1' }, { BLENDER_GPU_MIN_FREE_MB: 'x' }]) {
      expect(blenderGpuSettingsFromEnv(env).mode).toBe('off');
    }
  });
});

describe('runWithBlenderGpu', () => {
  it('runs once with the prelude when it works', async () => {
    const run = vi.fn(async (s: string) => s);
    await expect(runWithBlenderGpu(script, auto, run, 'test')).resolves.toMatch(/^# KEYIF Blender GPU prelude/);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('repeats a failed GPU run once on the CPU, without the prelude', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failed = withBlenderDevice(new Error('System is out of GPU memory'), ['KEYIF_BLENDER_DEVICE {"device": "OPTIX", "freeMb": 1900, "reason": null}']);
    const run = vi.fn<(s: string) => Promise<string>>().mockRejectedValueOnce(failed).mockResolvedValueOnce('ok');
    await expect(runWithBlenderGpu(script, auto, run, 'test')).resolves.toBe('ok');
    expect(run.mock.calls[1]![0]).toBe(script);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('retrying on the CPU'));
    warn.mockRestore();
  });
  it('does not retry a CPU run, a run without a device line, or a timeout', async () => {
    for (const error of [withBlenderDevice(new Error('exit 1'), ['KEYIF_BLENDER_DEVICE {"device": "CPU", "reason": "low-vram"}']), new Error('exit 1'),
      Object.assign(new Error('killed'), { killed: true, blenderDevice: 'CUDA' })]) {
      const run = vi.fn(async () => { throw error; });
      await expect(runWithBlenderGpu(script, auto, run, 'test')).rejects.toBe(error);
      expect(run).toHaveBeenCalledTimes(1);
    }
  });
  it('does not retry with the GPU off or after an abort', async () => {
    const run = vi.fn(async () => { throw Object.assign(new Error('boom'), { blenderDevice: 'OPTIX' }); });
    await expect(runWithBlenderGpu(script, { ...auto, mode: 'off' }, run, 'test')).rejects.toThrow('boom');
    const controller = new AbortController();
    controller.abort();
    await expect(runWithBlenderGpu(script, auto, run, 'test', controller.signal)).rejects.toThrow('boom');
    expect(run).toHaveBeenCalledTimes(2);
  });
});

it('reads the device of the last KEYIF_BLENDER_DEVICE line', () => {
  expect(blenderDeviceOf(['x', 'KEYIF_BLENDER_DEVICE {"device": "OPTIX"}', 'KEYIF_BLENDER_DEVICE {"device": "CPU"}'])).toBe('CPU');
  expect(blenderDeviceOf(['KEYIF_BLENDER_DEVICE not-json'])).toBeUndefined();
});

it('refuses a script whose __future__ import must stay first', () => {
  expect(() => withBlenderGpu('from __future__ import annotations\nimport bpy\n', auto)).toThrow(/__future__/);
});

it('logs only the KEYIF_BLENDER_DEVICE lines', () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  logBlenderDevice(['Blender 5.2', 'KEYIF_BLENDER_DEVICE {"device": "OPTIX"}', 'KEYIF_OTHER x'], 'blender');
  expect(info.mock.calls).toEqual([['blender: KEYIF_BLENDER_DEVICE {"device": "OPTIX"}']]);
  info.mockRestore();
});

// The helper's own unit tests (fake `_cycles`) and the prelude above, executed by Python as Blender would run it.
function findPython(): string | undefined {
  for (const candidate of process.env.KEYIF_PYTHON ? [process.env.KEYIF_PYTHON] : ['python3', 'python']) {
    try {
      const out = execFileSync(candidate, ['-I', '-c', 'import sys; print(sys.version_info >= (3, 9))'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
      if (out.trim() === 'True') return candidate;
    } catch { /* not on PATH */ }
  }
  return undefined;
}
const python = process.platform === 'win32' ? undefined : findPython();
if (!python) console.warn('SKIPPED: keyif_blender_gpu_test.py needs Python 3.9 or later on PATH (or KEYIF_PYTHON).');
const dir = mkdtempSync(join(tmpdir(), 'keyif-gpu-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it.skipIf(!python)('the Python helper and the generated prelude pass their tests', () => {
  const prelude = join(dir, 'prelude.py');
  writeFileSync(prelude, blenderGpuPrelude(auto));
  const test = fileURLToPath(new URL('./keyif_blender_gpu_test.py', import.meta.url));
  const run = spawnSync(python!, ['-I', '-B', test, prelude], { encoding: 'utf8', timeout: 60_000 });
  if (run.status !== 0) console.error(run.stderr.slice(-8000));
  expect(run.stderr).toMatch(/\nOK/);
  expect(run.stderr).not.toMatch(/skipped/);
  expect(run.status).toBe(0);
}, 90_000);

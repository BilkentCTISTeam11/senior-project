import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ blenderWorkspace: vi.fn() }));
vi.mock('../config.js', () => ({ config: { BLENDER_GPU: 'auto', BLENDER_GPU_DEVICES: 'OPTIX,CUDA', BLENDER_GPU_MIN_FREE_MB: 2048 } }));
vi.mock('../convert.js', () => ({ blenderWorkspace: mocks.blenderWorkspace }));
import { blenderGpuSettings, renderScan } from './render.js';
import { VIEWS } from './contracts.js';

const bounds = { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], width: 1, depth: 1, height: 1 };
const images = Object.fromEntries(VIEWS.map((v) => [`${v}.png`, Buffer.from(v)]));

describe('repair previews with BLENDER_GPU', () => {
  beforeEach(() => {
    mocks.blenderWorkspace.mockReset();
  });

  it('reads the GPU settings from the config', () => {
    expect(blenderGpuSettings()).toEqual({ mode: 'auto', devices: ['OPTIX', 'CUDA'], minFreeMb: 2048 });
  });

  it('sends the GPU prelude in front of the render script', async () => {
    mocks.blenderWorkspace.mockResolvedValueOnce(images);
    await renderScan(Buffer.from('glb'), bounds);
    expect(mocks.blenderWorkspace).toHaveBeenCalledTimes(1);
    expect(mocks.blenderWorkspace.mock.calls[0]![2]).toMatch(/^# KEYIF Blender GPU prelude/);
  });

  it('repeats a render that failed on the GPU once on the CPU, without the prelude', async () => {
    mocks.blenderWorkspace.mockRejectedValueOnce(Object.assign(new Error('Blender exited with 1'), { blenderDevice: 'OPTIX' })).mockResolvedValueOnce(images);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await renderScan(Buffer.from('glb'), bounds);
    expect(out.front).toEqual(Buffer.from('front'));
    expect(mocks.blenderWorkspace).toHaveBeenCalledTimes(2);
    expect(mocks.blenderWorkspace.mock.calls[1]![2]).not.toContain('KEYIF Blender GPU prelude');
    warn.mockRestore();
  });

  it('does not retry a run that was on the CPU, had no device line or timed out', async () => {
    for (const error of [Object.assign(new Error('Blender exited with 1'), { blenderDevice: 'CPU' }), new Error('runner gone'),
      Object.assign(new Error('Command failed: blender timed out after 180 s'), { blenderDevice: 'OPTIX' })]) {
      mocks.blenderWorkspace.mockReset().mockRejectedValueOnce(error);
      await expect(renderScan(Buffer.from('glb'), bounds)).rejects.toBe(error);
      expect(mocks.blenderWorkspace).toHaveBeenCalledTimes(1);
    }
  });

  it('does not retry with the GPU off', async () => {
    mocks.blenderWorkspace.mockImplementation(async () => { throw Object.assign(new Error('boom'), { blenderDevice: 'OPTIX' }); });
    const error = await renderScan(Buffer.from('glb'), bounds, undefined, { mode: 'off', devices: ['CUDA'], minFreeMb: 0 }).then(() => null, (e: Error) => e);
    expect(error?.message).toBe('boom');
    expect(mocks.blenderWorkspace).toHaveBeenCalledTimes(1);
  });

  it('does not retry after an abort', async () => {
    mocks.blenderWorkspace.mockImplementation(async () => { throw Object.assign(new Error('aborted'), { blenderDevice: 'OPTIX' }); });
    const controller = new AbortController();
    controller.abort();
    const error = await renderScan(Buffer.from('glb'), bounds, controller.signal).then(() => null, (e: Error) => e);
    expect(error?.message).toBe('aborted');
    expect(mocks.blenderWorkspace).toHaveBeenCalledTimes(1);
  });
});

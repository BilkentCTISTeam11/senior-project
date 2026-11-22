import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ runBlenderLocal: vi.fn() }));
vi.mock('../blender/runner.js', () => ({ runBlenderLocal: mocks.runBlenderLocal }));
import { renderMasks, renderViews, VIEW_NAMES } from './render.js';

const size = { width: 0.44, depth: 0.47, height: 0.5 };
const views = Object.fromEntries(VIEW_NAMES.map((v) => [`${v}.png`, Buffer.from(v)]));
const gpu = { mode: 'auto', devices: ['OPTIX', 'CUDA'], minFreeMb: 2048 } as const;
const options = { tmpRoot: '/tmp/x', sizePx: 64, samples: 4 };

describe('OC-01 photo-model renders with BLENDER_GPU', () => {
  beforeEach(() => mocks.runBlenderLocal.mockReset());

  it('sends the GPU prelude in front of render.py, which no longer forces the CPU', async () => {
    mocks.runBlenderLocal.mockResolvedValueOnce(views);
    await renderViews(Buffer.from('glb'), size, { ...options, gpu });
    const script = mocks.runBlenderLocal.mock.calls[0]![0].script as string;
    expect(script).toMatch(/^# KEYIF Blender GPU prelude/);
    expect(script.slice(script.indexOf('"""OC-01 photo-model renders'))).not.toContain("scene.cycles.device = 'CPU'");
  });

  it('repeats a failed GPU render once on the CPU', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.runBlenderLocal.mockRejectedValueOnce(Object.assign(new Error('System is out of GPU memory'), { blenderDevice: 'CUDA' })).mockResolvedValueOnce({ mask_0_front: Buffer.from('m') });
    await renderMasks(Buffer.from('glb'), size, { tmpRoot: '/tmp/x', sizePx: 64, yaws: [0], gpu });
    expect(mocks.runBlenderLocal).toHaveBeenCalledTimes(2);
    expect(mocks.runBlenderLocal.mock.calls[1]![0].script).not.toContain('KEYIF Blender GPU prelude');
    warn.mockRestore();
  });

  it('runs render.py as it is with BLENDER_GPU=off', async () => {
    vi.stubEnv('BLENDER_GPU', 'off');
    mocks.runBlenderLocal.mockResolvedValueOnce(views);
    await renderViews(Buffer.from('glb'), size, options);
    expect(mocks.runBlenderLocal.mock.calls[0]![0].script).toMatch(/^"""OC-01 photo-model renders/);
    vi.unstubAllEnvs();
  });
});

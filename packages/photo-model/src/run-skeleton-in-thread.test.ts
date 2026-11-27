import { describe, expect, it } from 'vitest';
import { syntheticCapture, type SceneBox } from './fit/__fixtures__/synthetic-capture.js';
import { skeletonResultOf } from './fit/skeleton.js';
import { runSkeletonInThread, SkeletonRunError, skeletonRunner } from './run-skeleton-in-thread.js';

const CABINET: SceneBox = { centre: { x: 0, y: 0.45, z: -2 }, size: { w: 0.8, h: 0.9, d: 0.4 }, yaw: 0 };
const capture = syntheticCapture({
  boxes: [CABINET], target: CABINET.centre, declared: { width: 0.8, depth: 0.4, height: 0.9 },
  eyes: [{ x: 0, y: 1.3, z: -0.6 }, { x: -1.4, y: 1.3, z: -2 }, { x: 0, y: 1.3, z: -3.4 }, { x: 0, y: 2.4, z: -1.5 }],
});

describe('OC-12 S7 review finding 1: the skeleton run off the event loop', () => {
  it('answers in its own thread exactly what the core answers in process', async () => {
    const inProcess = skeletonResultOf(capture.manifest, (name) => capture.files.get(name)).result;
    await expect(runSkeletonInThread(capture.manifest, capture.files)).resolves.toEqual({ result: inProcess, glb: null });
  }, 30_000);

  it('§21.10 sends frame diagnostics alongside the public result from the real worker', async () => {
    const manifest = { ...capture.manifest, captureMode: 'turn' as const };
    const run = await runSkeletonInThread(manifest, capture.files);
    expect(run.result).not.toHaveProperty('fusionFrames');
    expect(run.fusionFrames?.[0]).toMatchObject({ position: 0, status: 'reference' });
    expect(run.fusionFrames?.[1]).toMatchObject({
      position: 1, status: 'aligned', candidate: 'identity', consistent: expect.any(Number), violations: expect.any(Number), tested: expect.any(Number),
    });
  }, 30_000);

  it('the event loop keeps turning while the thread runs', async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 5);
    await runSkeletonInThread(capture.manifest, capture.files);
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(3);
  }, 30_000);

  it('a wrong file length comes back as DEPTH_INVALID, a too-large depth map as DEPTH_TOO_LARGE', async () => {
    const files = new Map(capture.files);
    files.set('000.depth', new Uint8Array(10));
    await expect(runSkeletonInThread(capture.manifest, files)).rejects.toEqual(expect.objectContaining({ code: 'DEPTH_INVALID' }));
    const frame = capture.manifest.frames[0]!;
    const big = { ...capture.manifest, frames: [{ ...frame, depth: { ...frame.depth!, width: 512, height: 512 } }] };
    await expect(runSkeletonInThread(big, capture.files)).rejects.toEqual(expect.objectContaining({ code: 'DEPTH_TOO_LARGE' }));
  }, 30_000);

  it('preview: with withGlb a done, matching fit comes back with its model as GLB bytes; a failed run has none', async () => {
    const { result, glb } = await runSkeletonInThread(capture.manifest, capture.files, {}, true);
    expect(result.stage).toBe('done');
    expect(glb).not.toBeNull();
    expect(Buffer.from(glb!.subarray(0, 4)).toString('latin1')).toBe('glTF');
    const failed = await runSkeletonInThread({ ...capture.manifest, frames: [] }, capture.files, {}, true);
    expect(failed).toMatchObject({ result: { stage: 'failed' }, glb: null });
  }, 30_000);

  it('a run over its time limit is ended (TIMEOUT)', async () => {
    await expect(runSkeletonInThread(capture.manifest, capture.files, { timeoutMs: 1 })).rejects.toEqual(new SkeletonRunError('TIMEOUT', 'The skeleton run did not finish within 1 ms'));
  }, 30_000);

  it('the runner takes one run at a time and refuses the next with BUSY; it is free again afterwards', async () => {
    const runner = skeletonRunner();
    const first = runner.run(capture.manifest, capture.files);
    expect(runner.running).toBe(true);
    await expect(runner.run(capture.manifest, capture.files)).rejects.toEqual(expect.objectContaining({ code: 'BUSY' }));
    await first;
    expect(runner.running).toBe(false);
    await expect(runner.run(capture.manifest, capture.files)).resolves.toMatchObject({ result: { stage: 'done' } });
  }, 30_000);
});

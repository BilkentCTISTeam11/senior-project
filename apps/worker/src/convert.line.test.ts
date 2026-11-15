/**
 * OC-10a part 3c ("one Blender at a time"): `blenderLineIdle` lets a caller wait for the line before it starts its
 * own clock.
 */
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'local', WORKER_TMP_DIR: '/tmp', BLENDER_DOCKER_IMAGE: 'unused' } }));
import { config } from './config.js';
import { BLENDER_LINE_WAIT_MS, blenderLineIdle, blenderWorkspace } from './convert.js';

let finish: ((error: Error | null) => void) | undefined;
beforeEach(() => {
  config.WORKER_TMP_DIR = tmpdir();
  finish = undefined;
  vi.mocked(execFile).mockImplementation(((_command: string, args: string[], _options: object, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    finish = (error) => {
      if (error) { callback(error, '', ''); return; }
      void writeFile(args[args.indexOf('--') + 2]!, '{}').then(() => callback(null, '', ''));
    };
  }) as never);
});
const settled = async (promise: Promise<unknown>) => {
  let done = false;
  void promise.then(() => { done = true; });
  await new Promise(resolve => setTimeout(resolve, 30));
  return done;
};

describe('blenderLineIdle', () => {
  it('resolves at once when nothing is in the line', async () => {
    await expect(blenderLineIdle()).resolves.toBeUndefined();
  });

  it('waits for the job that is in the line, and resolves when it ends', async () => {
    const job = blenderWorkspace(Buffer.from('glb'), 'glb', 'x', ['analysis.json']);
    const idle = blenderLineIdle();
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(await settled(idle)).toBe(false);
    finish!(null);
    await job;
    await expect(idle).resolves.toBeUndefined();
  });

  it('never rejects when the job in front fails', async () => {
    const job = blenderWorkspace(Buffer.from('glb'), 'glb', 'x', ['analysis.json']);
    const idle = blenderLineIdle();
    await vi.waitFor(() => expect(finish).toBeDefined());
    finish!(new Error('Command failed: blender exited with code 1'));
    await expect(job).rejects.toThrow('Command failed');
    await expect(idle).resolves.toBeUndefined();
  });

  it('gives up waiting after its bound and lets the caller go on', async () => {
    const job = blenderWorkspace(Buffer.from('glb'), 'glb', 'x', ['analysis.json']);
    await vi.waitFor(() => expect(finish).toBeDefined());
    await expect(blenderLineIdle(20)).resolves.toBeUndefined();
    finish!(null);
    await job;
  });

  it('review minor 2: a caller that is stopped does not go on waiting for the line', async () => {
    const job = blenderWorkspace(Buffer.from('glb'), 'glb', 'x', ['analysis.json']);
    await vi.waitFor(() => expect(finish).toBeDefined());
    const stop = new AbortController();
    const idle = blenderLineIdle(60_000, stop.signal);
    expect(await settled(idle)).toBe(false);
    stop.abort(new Error('stopped'));
    // It resolves (the caller looks at its own signal next); it never rejects.
    await expect(idle).resolves.toBeUndefined();
    await expect(blenderLineIdle(60_000, stop.signal)).resolves.toBeUndefined();
    finish!(null);
    await job;
  });

  it('is bounded by one render at its limit plus the runner link\'s margin', () => {
    expect(BLENDER_LINE_WAIT_MS).toBeGreaterThanOrEqual((480 + 120) * 1000);
  });
});

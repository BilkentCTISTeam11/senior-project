import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { runWithBlenderGpu } from './gpu.js';
import { runBlenderLocal } from './runner.js';

const dir = mkdtempSync(join(tmpdir(), 'keyif-runner-gpu-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in for Blender: prints the device line the prelude would print, then fails like a Cycles out-of-memory. */
function stub(device: string): string {
  const path = join(dir, `blender-${device}`);
  writeFileSync(path, `#!/bin/sh\necho 'KEYIF_BLENDER_DEVICE {"device": "${device}", "freeMb": 1900, "reason": null}'\necho 'System is out of GPU memory' >&2\nexit 1\n`);
  chmodSync(path, 0o755);
  return path;
}

const run = (binary: string) => (script: string) =>
  runBlenderLocal({ tmpRoot: dir, script, inputs: { 'model.glb': Buffer.from('x') }, outputs: ['out.png'], timeoutMs: 10_000, binary });

it.skipIf(process.platform === 'win32')('a real failed local run carries its device, so only a GPU failure is retried', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const gpu = { mode: 'auto', devices: ['OPTIX'], minFreeMb: 2048 } as const;
  const onGpu = await run(stub('OPTIX'))('import bpy\n').then(() => null, (e: unknown) => e);
  expect((onGpu as { blenderDevice?: string }).blenderDevice).toBe('OPTIX');
  // GPU failure: one CPU retry (which this stub also fails, as OPTIX).
  const calls: string[] = [];
  await expect(runWithBlenderGpu('import bpy\n', gpu, (s) => { calls.push(s); return run(stub('OPTIX'))(s); }, 'test')).rejects.toThrow();
  expect(calls).toHaveLength(2);
  // CPU failure: no retry.
  calls.length = 0;
  await expect(runWithBlenderGpu('import bpy\n', gpu, (s) => { calls.push(s); return run(stub('CPU'))(s); }, 'test')).rejects.toThrow();
  expect(calls).toHaveLength(1);
  warn.mockRestore();
});

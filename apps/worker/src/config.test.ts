/** OC-02: BLENDER_RUNNER_TOKEN is required exactly where the runner runs, and a refusal never shows the value. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const base = { DATABASE_URL: 'postgresql://x:x@localhost:5432/x', S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', ASSET_PUBLIC_URL: 'http://localhost:9000/b' };
async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const [key, value] of Object.entries({ ...base, ...env })) vi.stubEnv(key, value);
  return (await import('./config.js')).config;
}
afterEach(() => { vi.unstubAllEnvs(); });

describe('PHOTO_MODEL_WORKER_CONCURRENCY', () => {
  it('is 1 when not set, apart from WORKER_CONCURRENCY', async () => {
    const config = await load({ WORKER_CONCURRENCY: '3' });
    expect(config.PHOTO_MODEL_WORKER_CONCURRENCY).toBe(1);
    expect(config.WORKER_CONCURRENCY).toBe(3);
  });
  it('takes 2', async () => {
    expect((await load({ PHOTO_MODEL_WORKER_CONCURRENCY: '2' })).PHOTO_MODEL_WORKER_CONCURRENCY).toBe(2);
  });
  it.each(['0', '3', '1.5', 'many'])('refuses %s', async (value) => {
    const error = await load({ PHOTO_MODEL_WORKER_CONCURRENCY: value }).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toMatch(/PHOTO_MODEL_WORKER_CONCURRENCY/);
  });
});

describe('BLENDER_RUNNER_TOKEN', () => {
  const token = 'a'.repeat(32);
  it('is accepted in runner mode from 32 characters on', async () => {
    expect((await load({ BLENDER_MODE: 'runner', BLENDER_RUNNER_TOKEN: token })).BLENDER_RUNNER_TOKEN).toBe(token);
  });
  it.each([['missing', ''], ['too short', 'short-secret-value-0123456789'], ['too long', 'b'.repeat(257)]])('is refused in runner mode when %s, without showing the value', async (_what, value) => {
    const error = await load({ BLENDER_MODE: 'runner', BLENDER_RUNNER_TOKEN: value }).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toMatch(/BLENDER_RUNNER_TOKEN: must be set to 32 to 256 characters when BLENDER_MODE is runner/);
    if (value) expect(error?.message).not.toContain(value);
  });
  it.each(['off', 'local', 'docker'])('is not needed with BLENDER_MODE=%s', async mode => {
    expect((await load({ BLENDER_MODE: mode, BLENDER_RUNNER_TOKEN: '' })).BLENDER_MODE).toBe(mode);
  });
});

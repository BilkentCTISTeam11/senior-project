/** OC-02: BLENDER_RUNNER_TOKEN is required exactly where the runner runs, and a refusal never shows the value. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const base = { DATABASE_URL: 'postgresql://x:x@localhost:5432/x', S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', ASSET_PUBLIC_URL: 'http://localhost:9000/b' };
async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const [key, value] of Object.entries({ KEYIF_NO_DOTENV: '1', ...base, ...env })) vi.stubEnv(key, value);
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

describe('PHOTO_MODEL_DETAILED_TOP_LIGHT (OC-27 §5.0b)', () => {
  it('is off when not set', async () => {
    expect((await load({})).PHOTO_MODEL_DETAILED_TOP_LIGHT).toBe('off');
  });
  it.each(['off', 'on'])('takes %s', async (value) => {
    expect((await load({ PHOTO_MODEL_DETAILED_TOP_LIGHT: value })).PHOTO_MODEL_DETAILED_TOP_LIGHT).toBe(value);
  });
  it.each(['1', 'true', 'ON', '40'])('refuses %s', async (value) => {
    const error = await load({ PHOTO_MODEL_DETAILED_TOP_LIGHT: value }).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toMatch(/PHOTO_MODEL_DETAILED_TOP_LIGHT/);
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

describe('SCULPT_MODE (OC-17: where model-written code runs)', () => {
  const local = { SCULPT_MODE: 'local', SCULPT_LOCAL_ALLOW: '1', FORMA_BIN: '/opt/forma/forma', SCULPT_PYTHON_IMAGE: `python@sha256:${'a'.repeat(64)}`, SCULPT_FORMA_IMAGE: `busybox@sha256:${'b'.repeat(64)}` };
  it('is off when not set, and nothing else is needed', async () => {
    expect(await load({})).toMatchObject({ SCULPT_MODE: 'off', PHOTO_MODEL_SCULPT_CONCURRENCY: 1, SCULPT_DOCKER_BIN: '/usr/bin/docker',
      FORMA_SHA256: 'e6d845b1abe43d9f451cdbc8d310b336783b13895e4e7dd2a5cb284b6d88067b' });
  });
  it('local is accepted outside production with the binary and both images by digest', async () => {
    expect((await load({ ...local, NODE_ENV: 'development' })).SCULPT_MODE).toBe('local');
    expect((await load({ ...local, NODE_ENV: 'test' })).SCULPT_MODE).toBe('local');
  });
  it('local needs its explicit yes as well as the mode', async () => {
    for (const allow of [undefined, '0', 'false']) {
      const env: Record<string, string> = { ...local };
      if (allow === undefined) delete env.SCULPT_LOCAL_ALLOW; else env.SCULPT_LOCAL_ALLOW = allow;
      const error = await load(env).then(() => null, (e: unknown) => e as Error);
      expect(error?.message).toMatch(/SCULPT_LOCAL_ALLOW: must be 1 when SCULPT_MODE is local/);
    }
  });
  it('the yes does not open production', async () => {
    const error = await load({ ...local, SCULPT_LOCAL_ALLOW: 'true', NODE_ENV: 'production' }).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toMatch(/SCULPT_MODE: local is refused with NODE_ENV=production/);
  });
  it('FORMA_SHA256 cannot move the pin: only the pinned value is accepted', async () => {
    const { FORMA_BINARY_SHA256 } = await import('./photo-model/sculpt-local.js');
    expect((await load({ ...local, FORMA_SHA256: FORMA_BINARY_SHA256 })).FORMA_SHA256).toBe(FORMA_BINARY_SHA256);
    const error = await load({ ...local, FORMA_SHA256: 'a'.repeat(64) }).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toContain('FORMA_SHA256');
  });
  it('local is REFUSED in production: the worker does not start', async () => {
    const error = await load({ ...local, NODE_ENV: 'production' }).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toMatch(/SCULPT_MODE: local is refused with NODE_ENV=production/);
  });
  it.each([['FORMA_BIN', ''], ['SCULPT_PYTHON_IMAGE', ''], ['SCULPT_FORMA_IMAGE', ''], ['SCULPT_PYTHON_IMAGE', 'python:3.12-slim'], ['SCULPT_FORMA_IMAGE', 'busybox:latest'],
    ['SCULPT_FORMA_IMAGE', 'busybox@sha256:abc'], ['FORMA_BIN', 'forma'], ['FORMA_SHA256', 'e6d8'], ['SCULPT_DOCKER_BIN', 'docker']])('local is refused with %s=%s', async (name, value) => {
    const env: Record<string, string> = { ...local, [name]: value };
    if (value === '') delete env[name];
    const error = await load(env).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toContain(name);
  });
  it('runner needs its token (32 to 256 characters) and is allowed in production; the value is never shown', async () => {
    expect((await load({ SCULPT_MODE: 'runner', NODE_ENV: 'production', SCULPT_RUNNER_TOKEN: 't'.repeat(32) })).SCULPT_MODE).toBe('runner');
    const error = await load({ SCULPT_MODE: 'runner', SCULPT_RUNNER_TOKEN: 'short-secret-value' }).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toMatch(/SCULPT_RUNNER_TOKEN: must be set to 32 to 256 characters when SCULPT_MODE is runner/);
    expect(error?.message).not.toContain('short-secret-value');
  });
  it.each(['0', '3', 'many'])('PHOTO_MODEL_SCULPT_CONCURRENCY refuses %s', async (value) => {
    const error = await load({ PHOTO_MODEL_SCULPT_CONCURRENCY: value }).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toMatch(/PHOTO_MODEL_SCULPT_CONCURRENCY/);
  });
});

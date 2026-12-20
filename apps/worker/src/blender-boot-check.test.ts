import { describe, expect, it, vi } from 'vitest';
import { blenderBootCheck, blenderVersionOf, logBlenderBootCheck, startBlenderBootCheck, type BlenderBootCheckDeps } from './blender-boot-check.js';

const VERSION_OUT = 'Blender 5.2.2 LTS\n\tbuild date: 2026-09-15\n\tbuild hash: d13f752e3b9c\n';
const enoent = () => Object.assign(new Error('spawn blender ENOENT'), { code: 'ENOENT' });
const deps = (over: Partial<BlenderBootCheckDeps>): BlenderBootCheckDeps => ({ mode: 'local', dockerImage: 'renoda/blender:abc', exec: vi.fn(), ...over });

describe('OC-27 0.4: the Blender boot check', () => {
  it('reads the version line', () => {
    expect(blenderVersionOf(VERSION_OUT)).toBe('Blender 5.2.2 LTS');
    expect(blenderVersionOf('Read prefs: ...\nBlender 4.2.1\n')).toBe('Blender 4.2.1');
    expect(blenderVersionOf('nothing here')).toBeNull();
  });

  it('off: no command, logged as skipped', async () => {
    const exec = vi.fn();
    expect(await blenderBootCheck(deps({ mode: 'off', exec }))).toEqual({ status: 'off', mode: 'off' });
    expect(exec).not.toHaveBeenCalled();
  });

  it('local: blender --version from PATH with a time limit; a missing binary, a timeout or no version fail', async () => {
    const exec = vi.fn().mockResolvedValue({ stdout: VERSION_OUT });
    expect(await blenderBootCheck(deps({ exec }))).toEqual({ status: 'passed', mode: 'local', version: 'Blender 5.2.2 LTS' });
    expect(exec).toHaveBeenCalledWith('blender', ['--version'], { timeout: 20_000 });
    expect(await blenderBootCheck(deps({ exec: vi.fn().mockRejectedValue(enoent()) }))).toEqual({ status: 'failed', mode: 'local', reason: 'blender --version: not found on PATH' });
    expect(await blenderBootCheck(deps({ exec: vi.fn().mockRejectedValue(Object.assign(new Error('Command failed'), { killed: true })) })))
      .toEqual({ status: 'failed', mode: 'local', reason: 'blender --version: timed out' });
    expect(await blenderBootCheck(deps({ exec: vi.fn().mockResolvedValue({ stdout: 'garbage' }) }))).toMatchObject({ status: 'failed', reason: 'blender --version printed no version' });
  });

  it('docker: the image is inspected, then blender --version runs in a named container of it; a missing image fails without a run', async () => {
    const exec = vi.fn().mockResolvedValueOnce({ stdout: 'sha256:1234\n' }).mockResolvedValueOnce({ stdout: VERSION_OUT });
    expect(await blenderBootCheck(deps({ mode: 'docker', exec }))).toEqual({ status: 'passed', mode: 'docker', version: 'Blender 5.2.2 LTS', detail: 'renoda/blender:abc' });
    expect(exec.mock.calls[0]).toEqual(['docker', ['image', 'inspect', '--format', '{{.Id}}', 'renoda/blender:abc'], { timeout: 20_000 }]);
    const [file, args, options] = exec.mock.calls[1]!;
    expect(file).toBe('docker');
    expect(args).toEqual(['run', '--rm', '--name', expect.stringMatching(/^keyif-blender-boot-/), '--network', 'none', 'renoda/blender:abc', 'blender', '--version']);
    expect(options).toEqual({ timeout: 60_000 });

    const missing = vi.fn().mockRejectedValue(new Error('Command failed: docker image inspect\nError: No such image: renoda/blender:abc'));
    expect(await blenderBootCheck(deps({ mode: 'docker', exec: missing }))).toEqual({ status: 'failed', mode: 'docker', reason: 'image renoda/blender:abc is not available: Command failed: docker image inspect' });
    expect(missing).toHaveBeenCalledTimes(1);
  });

  it('docker: a failed or timed-out run removes its container', async () => {
    const exec = vi.fn().mockResolvedValueOnce({ stdout: 'sha256:1234' }).mockRejectedValueOnce(Object.assign(new Error('x'), { killed: true })).mockResolvedValueOnce({ stdout: '' });
    expect(await blenderBootCheck(deps({ mode: 'docker', exec }))).toEqual({ status: 'failed', mode: 'docker', reason: 'blender --version in renoda/blender:abc: timed out' });
    const name = exec.mock.calls[1]![1][3];
    expect(exec.mock.calls[2]).toEqual(['docker', ['rm', '-f', name], { timeout: 5_000 }]);
  });

  it('runner: no job is sent; passes once a runner is connected, fails when none connects within the wait or the socket is not bound', async () => {
    const exec = vi.fn();
    const host = { connected: false };
    setTimeout(() => { host.connected = true; }, 15);
    expect(await blenderBootCheck(deps({ mode: 'runner', exec, runnerHost: async () => host, runnerWaitMs: 1_000, runnerPollMs: 5 })))
      .toMatchObject({ status: 'passed', mode: 'runner', version: null });
    expect(exec).not.toHaveBeenCalled();
    expect(await blenderBootCheck(deps({ mode: 'runner', runnerHost: async () => ({ connected: false }), runnerWaitMs: 20, runnerPollMs: 5 })))
      .toEqual({ status: 'failed', mode: 'runner', reason: 'no runner connected within 0 s; Blender jobs wait for it' });
    expect(await blenderBootCheck(deps({ mode: 'runner', runnerHost: () => Promise.reject(new Error('Blender socket directory /run/keyif-blender is missing')) })))
      .toEqual({ status: 'failed', mode: 'runner', reason: 'socket not bound: Blender socket directory /run/keyif-blender is missing' });
  });

  it('logs one line per result with the mode and the reason', () => {
    const log = { info: vi.fn(), error: vi.fn() };
    logBlenderBootCheck({ status: 'passed', mode: 'local', version: 'Blender 5.2.2 LTS' }, log);
    logBlenderBootCheck({ status: 'failed', mode: 'docker', reason: 'image x is not available' }, log);
    logBlenderBootCheck({ status: 'off', mode: 'off' }, log);
    expect(log.info).toHaveBeenNthCalledWith(1, { mode: 'local', version: 'Blender 5.2.2 LTS' }, 'blender boot check passed');
    expect(log.error).toHaveBeenCalledWith({ mode: 'docker', reason: 'image x is not available' }, 'blender boot check failed; render jobs answer BLENDER_UNAVAILABLE');
    expect(log.info).toHaveBeenNthCalledWith(2, { mode: 'off' }, expect.stringMatching(/^blender boot check skipped/));
  });

  it('startBlenderBootCheck never rejects, whatever the check does', async () => {
    const log = { info: vi.fn(), error: vi.fn() };
    await expect(startBlenderBootCheck(deps({ mode: 'runner', runnerHost: () => { throw new Error('sync throw'); } }), log)).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledWith({ mode: 'runner', reason: 'socket not bound: sync throw' }, 'blender boot check failed; render jobs answer BLENDER_UNAVAILABLE');
  });

  it('a logger that throws does not escape as an unhandled rejection', async () => {
    const throwing = { info: vi.fn(() => { throw new Error('log sink down'); }), error: vi.fn(() => { throw new Error('log sink down'); }) };
    await expect(startBlenderBootCheck(deps({ mode: 'off' }), throwing)).resolves.toBeUndefined();
    await expect(startBlenderBootCheck(deps({ exec: vi.fn().mockRejectedValue(enoent()) }), throwing)).resolves.toBeUndefined();
    expect(throwing.info).toHaveBeenCalledTimes(1);
    expect(throwing.error).toHaveBeenCalledTimes(1);
  });
});

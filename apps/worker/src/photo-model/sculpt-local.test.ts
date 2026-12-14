/**
 * OC-17 part B1: what does not need docker. The isolation flags are pinned here word for word (a change is a deliberate one,
 * with the security review); the provider's refusals. The sandbox itself: `test/sculpt-local.docker-check.ts`.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalSculptRunner, SCULPT_IMAGE_REF, sandboxFlags } from './sculpt-local.js';
import { sculptRunnerProvider, type SculptSettings } from './sculpt.js';
import { SCULPT_LIMITS, SculptUnavailableError } from './sculpt-types.js';

describe('the isolation of a step', () => {
  it('is spec §8\'s list, with the limits of the kind', () => {
    expect(sandboxFlags(SCULPT_LIMITS.python).join(' ')).toBe('--pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 32 '
      + '--memory 536870912 --memory-swap 536870912 --cpus 1 --ulimit nofile=64 --ulimit core=0 --ulimit cpu=20 --ulimit fsize=1048576 --user 65534:65534 '
      + '--tmpfs /w:rw,size=96m,mode=1777,noexec,nosuid,nodev --ipc none --log-driver none --no-healthcheck --workdir /w --hostname sculpt --label keyif.sculpt=1');
    expect(sandboxFlags(SCULPT_LIMITS.eval).join(' ')).toContain('--memory 1610612736 --memory-swap 1610612736 --cpus 1 --ulimit nofile=64 --ulimit core=0 --ulimit cpu=45 --ulimit fsize=67108864');
    expect(sandboxFlags(SCULPT_LIMITS.render).join(' ')).toContain('--ulimit cpu=20 --ulimit fsize=16777216');
    // Nothing mounts a host directory, passes a variable or a device, or adds a capability.
    for (const kind of ['python', 'eval', 'render'] as const) {
      expect(sandboxFlags(SCULPT_LIMITS[kind]).filter((flag) => /^(-v|--volume|--mount|-e|--env|--env-file|--privileged|--cap-add|--device|--pid|--network=host)$/.test(flag))).toEqual([]);
    }
  });

  it('takes images by digest only', () => {
    expect(SCULPT_IMAGE_REF.test(`python@sha256:${'a'.repeat(64)}`)).toBe(true);
    for (const ref of ['python:3.12-slim', 'busybox', `busybox@sha256:${'a'.repeat(63)}`, `busybox:latest@sha256:${'a'.repeat(64)} --privileged`, `-v/:/host@sha256:${'a'.repeat(64)}`]) {
      expect(SCULPT_IMAGE_REF.test(ref)).toBe(false);
    }
  });

  it('a runner that was not prepared runs nothing', async () => {
    const runner = new LocalSculptRunner({ dockerBin: '/nonexistent/docker', pythonImage: 'p', formaImage: 'f', formaBin: '/nonexistent/forma', workDir: '/nonexistent' });
    await expect(runner.verify()).rejects.toBeInstanceOf(SculptUnavailableError);
    await expect(runner.prepare()).rejects.toBeInstanceOf(SculptUnavailableError);
    await expect(runner.run({ kind: 'eval', script: 'a = box(1,1,1)' }, new AbortController().signal)).rejects.toBeInstanceOf(SculptUnavailableError);
  });
});

describe('the provider', () => {
  const log = { info: vi.fn(), error: vi.fn() };
  const settings: SculptSettings = { NODE_ENV: 'development', SCULPT_MODE: 'local', SCULPT_LOCAL_ALLOW: true, SCULPT_DOCKER_BIN: '/nonexistent/docker', SCULPT_PYTHON_IMAGE: `python@sha256:${'a'.repeat(64)}`,
    SCULPT_FORMA_IMAGE: `busybox@sha256:${'b'.repeat(64)}`, FORMA_BIN: '/nonexistent/forma', WORKER_TMP_DIR: '/nonexistent' };
  it.each([['local in production', { NODE_ENV: 'production' }], ['local without its explicit yes', { SCULPT_LOCAL_ALLOW: false }], ['off', { SCULPT_MODE: 'off' as const }], ['runner without its socket and token', { SCULPT_MODE: 'runner' as const }], ['runner with a socket that is not there', { SCULPT_MODE: 'runner' as const, SCULPT_SOCKET_PATH: '/nonexistent/sculpt.sock', SCULPT_RUNNER_TOKEN: 'x'.repeat(32) }],
    ['off in production', { SCULPT_MODE: 'off' as const, NODE_ENV: 'production' }],
    ['local without its binary', { FORMA_BIN: undefined }], ['local with a binary that is not there', {}]])('%s: every job is told the sandbox is unavailable, and nothing throws at boot', async (_what, change) => {
    const provider = sculptRunnerProvider({ ...settings, ...change }, log);
    await expect(provider()).rejects.toBeInstanceOf(SculptUnavailableError);
    await expect(provider()).rejects.toBeInstanceOf(SculptUnavailableError);
  });
  it('a job waits for the check only as long as its own stop allows', async () => {
    const stop = new AbortController();
    const reason = new Error('the row deadline');
    stop.abort(reason);
    await expect(sculptRunnerProvider(settings, log)(stop.signal)).rejects.toBe(reason);
  });
  it('says why without a path or a value', async () => {
    const error = await sculptRunnerProvider(settings, log)().catch((e: unknown) => e as Error);
    expect(error.message).toBe('the forma binary is missing or not a regular file');
  });
});

/**
 * A stand-in for the docker CLI (a shell script that logs its calls): what the adapter does around a step, without a daemon.
 * `create` takes 400 ms, `start` prints a line after 300 ms, `inspect` says the container exited with 0.
 */
describe('around a step (a scripted docker CLI)', () => {
  let dir: string;
  let calls: string;
  let runner: LocalSculptRunner;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sculpt-fake-docker-'));
    calls = join(dir, 'calls');
    const bin = join(dir, 'docker');
    writeFileSync(bin, `#!/bin/sh\necho "$1 $(date +%s%N)" >> ${calls}\ncase "$1" in\n  create) sleep 0.4; echo id ;;\n  start) cat > /dev/null; sleep 0.3; echo 'a = box(1,1,1)' ;;\n  inspect) echo 'exited 0 false' ;;\nesac\nexit 0\n`, { mode: 0o755 });
    runner = new LocalSculptRunner({ dockerBin: bin, pythonImage: `python@sha256:${'a'.repeat(64)}`, formaImage: `busybox@sha256:${'b'.repeat(64)}`, formaBin: '/nonexistent/forma', workDir: dir });
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const log = (): [string, number][] => readFileSync(calls, 'utf8').trim().split('\n').map((line) => [line.split(' ')[0]!, Number(line.split(' ')[1]) / 1e6]);

  it('a stop while the container is being created starts nothing and removes it', async () => {
    const stop = new AbortController();
    const reason = new Error('stop');
    setTimeout(() => stop.abort(reason), 100);
    await expect(runner.run({ kind: 'python', code: 'print(1)' }, stop.signal)).rejects.toBe(reason);
    expect(log().map(([verb]) => verb)).toEqual(['create', 'container']);
  });

  it('a signal that is already stopped runs no docker at all', async () => {
    const stop = new AbortController();
    stop.abort(new Error('stop'));
    await expect(runner.run({ kind: 'python', code: 'print(1)' }, stop.signal)).rejects.toThrow('stop');
    expect(existsSync(calls)).toBe(false);
  });

  it('two jobs at once: one container at a time, and the second step\'s clock (onStart) begins when the first is gone', async () => {
    const started: number[] = [];
    const never = new AbortController().signal;
    const both = await Promise.all([0, 1].map((index) => runner.run({ kind: 'python', code: 'print(1)' }, never, () => { started[index] = Date.now(); })));
    expect(both.map((result) => [result.exit, result.stdout.toString().trim()])).toEqual([[0, 'a = box(1,1,1)'], [0, 'a = box(1,1,1)']]);
    // create, start, inspect, rm of the first, then the same of the second: nothing interleaves.
    expect(log().map(([verb]) => verb)).toEqual(['create', 'start', 'inspect', 'container', 'create', 'start', 'inspect', 'container']);
    expect(started[1]! - started[0]!).toBeGreaterThanOrEqual(650);
    const [, , , firstRemoved, secondCreate] = log();
    expect(secondCreate![1]).toBeGreaterThanOrEqual(firstRemoved![1]);
  });

  it('a second job that stops while it waits for the first leaves the line without running docker', async () => {
    const never = new AbortController().signal;
    const stop = new AbortController();
    const first = runner.run({ kind: 'python', code: 'print(1)' }, never);
    const onStart = vi.fn();
    const second = runner.run({ kind: 'python', code: 'print(1)' }, stop.signal, onStart);
    setTimeout(() => stop.abort(new Error('budget')), 100);
    await expect(second).rejects.toThrow('budget');
    expect(onStart).not.toHaveBeenCalled();
    expect((await first).exit).toBe(0);
    expect(log().map(([verb]) => verb)).toEqual(['create', 'start', 'inspect', 'container']);
  });
});

/**
 * OC-27 step 0.4: the Blender boot check, at worker start and per BLENDER_MODE, like the sculpt boot check. It only logs:
 * it never stops the process, never delays the queues, and never changes what a job does (a Blender that is not there
 * makes a render job fail as BLENDER_UNAVAILABLE, `photo-model-render.ts`).
 *  - local:  `blender --version` (the binary the jobs run, from PATH).
 *  - docker: `docker image inspect <BLENDER_DOCKER_IMAGE>`, then `blender --version` in a named container of it (removed
 *            after a time limit, as `convert.ts` does).
 *  - runner: no probe job is sent (the one runner takes one job at a time; a probe could collide with a real one). The
 *            check is that the socket was bound and a runner connected within the wait; the version is not checked.
 *  - off:    logged as off.
 * Nothing secret is logged (no token, no environment).
 */
import { randomUUID } from 'node:crypto';

export type BlenderMode = 'runner' | 'docker' | 'local' | 'off';

export type BlenderBootCheckResult =
  | { status: 'passed'; mode: BlenderMode; version: string | null; detail?: string }
  | { status: 'failed'; mode: BlenderMode; reason: string }
  | { status: 'off'; mode: 'off' };

export interface BlenderBootCheckDeps {
  mode: BlenderMode;
  dockerImage: string;
  /** `execFile` (promisified): resolves with stdout, rejects on a failed or timed-out command. */
  exec: (file: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string }>;
  /** Runner mode: the bound host (`startBlenderRunner`), or a rejection when the socket could not be bound. */
  runnerHost?: () => Promise<{ readonly connected: boolean }>;
  /** Runner mode: how long to wait for the runner's first connection. */
  runnerWaitMs?: number;
  /** Runner mode: the poll interval while waiting (unref'd timers). */
  runnerPollMs?: number;
}

export const BLENDER_BOOT_VERSION_TIMEOUT_MS = 20_000;
export const BLENDER_BOOT_DOCKER_TIMEOUT_MS = 60_000;
export const BLENDER_BOOT_RUNNER_WAIT_MS = 120_000;

/** The first line naming Blender and its version (`Blender 5.2.2 LTS`), or null. */
export function blenderVersionOf(stdout: string): string | null {
  const line = stdout.split('\n').map((entry) => entry.trim()).find((entry) => /^Blender \d/.test(entry));
  return line ? line.slice(0, 80) : null;
}

/** A command failure in one line, without the command's own output (which could be long). */
function reasonOf(error: unknown): string {
  const err = error as { code?: unknown; killed?: boolean; signal?: unknown; message?: string };
  if (err?.code === 'ENOENT') return 'not found on PATH';
  if (err?.killed) return 'timed out';
  return String(err?.message ?? error).split('\n')[0]!.slice(0, 200);
}

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

export async function blenderBootCheck(deps: BlenderBootCheckDeps): Promise<BlenderBootCheckResult> {
  const { mode } = deps;
  switch (mode) {
    case 'off':
      return { status: 'off', mode };
    case 'local': {
      try {
        const { stdout } = await deps.exec('blender', ['--version'], { timeout: BLENDER_BOOT_VERSION_TIMEOUT_MS });
        const version = blenderVersionOf(stdout);
        return version ? { status: 'passed', mode, version } : { status: 'failed', mode, reason: 'blender --version printed no version' };
      } catch (error) {
        return { status: 'failed', mode, reason: `blender --version: ${reasonOf(error)}` };
      }
    }
    case 'docker': {
      try {
        await deps.exec('docker', ['image', 'inspect', '--format', '{{.Id}}', deps.dockerImage], { timeout: BLENDER_BOOT_VERSION_TIMEOUT_MS });
      } catch (error) {
        return { status: 'failed', mode, reason: `image ${deps.dockerImage} is not available: ${reasonOf(error)}` };
      }
      const name = `keyif-blender-boot-${randomUUID()}`;
      try {
        const { stdout } = await deps.exec('docker', ['run', '--rm', '--name', name, '--network', 'none', deps.dockerImage, 'blender', '--version'], { timeout: BLENDER_BOOT_DOCKER_TIMEOUT_MS });
        const version = blenderVersionOf(stdout);
        return version ? { status: 'passed', mode, version, detail: deps.dockerImage } : { status: 'failed', mode, reason: `blender --version in ${deps.dockerImage} printed no version` };
      } catch (error) {
        // Killing the docker client does not stop the container.
        await deps.exec('docker', ['rm', '-f', name], { timeout: 5_000 }).catch(() => {});
        return { status: 'failed', mode, reason: `blender --version in ${deps.dockerImage}: ${reasonOf(error)}` };
      }
    }
    case 'runner': {
      if (!deps.runnerHost) return { status: 'failed', mode, reason: 'no runner host' };
      let host: { readonly connected: boolean };
      try {
        host = await deps.runnerHost();
      } catch (error) {
        return { status: 'failed', mode, reason: `socket not bound: ${reasonOf(error)}` };
      }
      const waitMs = deps.runnerWaitMs ?? BLENDER_BOOT_RUNNER_WAIT_MS;
      const pollMs = deps.runnerPollMs ?? 1_000;
      for (let waited = 0; !host.connected && waited < waitMs; waited += pollMs) await sleep(pollMs);
      return host.connected
        ? { status: 'passed', mode, version: null, detail: 'runner connected; version not checked (no probe job is sent to the runner)' }
        : { status: 'failed', mode, reason: `no runner connected within ${Math.round(waitMs / 1000)} s; Blender jobs wait for it` };
    }
  }
}

export interface BootLog {
  info: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

/** One line per result: `blender boot check passed`, `... failed` or `... skipped` (mode off). */
export function logBlenderBootCheck(result: BlenderBootCheckResult, log: BootLog): void {
  if (result.status === 'passed') log.info({ mode: result.mode, version: result.version, ...(result.detail ? { detail: result.detail } : {}) }, 'blender boot check passed');
  else if (result.status === 'failed') log.error({ mode: result.mode, reason: result.reason }, 'blender boot check failed; render jobs answer BLENDER_UNAVAILABLE');
  else log.info({ mode: 'off' }, 'blender boot check skipped: BLENDER_MODE is off; render jobs answer BLENDER_UNAVAILABLE');
}

/** Runs the check in the background and logs its line; never throws, never awaited by the caller. */
export function startBlenderBootCheck(deps: BlenderBootCheckDeps, log: BootLog): Promise<void> {
  return blenderBootCheck(deps).then((result) => logBlenderBootCheck(result, log),
    (error: unknown) => log.error({ mode: deps.mode, reason: reasonOf(error) }, 'blender boot check failed; render jobs answer BLENDER_UNAVAILABLE'))
    // A logger that throws (in either handler) must not become an unhandled rejection: the check only ever logs.
    .catch(() => {});
}

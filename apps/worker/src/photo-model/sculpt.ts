/**
 * OC-17 part B1 (spec §8): which `SculptRunner` this worker has, by `SCULPT_MODE`.
 *
 *  - `off` (the default): no sculpt queue is consumed at all (`main.ts`); nothing here runs.
 *  - `local`: the docker-wrapped adapter (`sculpt-local.ts`), test stack only. The configuration refuses it with
 *    `NODE_ENV=production`, and so does this file, once more, for a caller that built its own configuration.
 *  - `runner`: the `sculpt` sidecar (part B2, `sculpt-runner-adapter.ts`), the only mode production runs (an allow-list:
 *    with `NODE_ENV=production` anything but `runner` answers `SCULPT_UNAVAILABLE`). A sidecar that is not there, does not
 *    answer the token or reports another forma is `SCULPT_UNAVAILABLE` too: production never falls back to running
 *    model-written code anywhere else.
 *
 * The boot check never stops the process (FAST and every other queue must run whatever the sandbox does): a failed check
 * makes the build jobs answer `SCULPT_UNAVAILABLE`, and it is tried again after a minute.
 */
import { resolve } from 'node:path';
import { FORMA_BINARY_SHA256, LocalSculptRunner } from './sculpt-local.js';
import { SidecarSculptRunner } from './sculpt-runner-adapter.js';
import { SculptUnavailableError, type SculptMode, type SculptRunner } from './sculpt-types.js';

export interface SculptSettings {
  NODE_ENV: string;
  SCULPT_MODE: SculptMode;
  /** The explicit yes to running model-written code in this host's docker (`SCULPT_LOCAL_ALLOW=1`). */
  SCULPT_LOCAL_ALLOW: boolean;
  SCULPT_DOCKER_BIN: string;
  SCULPT_PYTHON_IMAGE?: string | undefined;
  SCULPT_FORMA_IMAGE?: string | undefined;
  FORMA_BIN?: string | undefined;
  WORKER_TMP_DIR: string;
  SCULPT_SOCKET_PATH?: string | undefined;
  SCULPT_RUNNER_TOKEN?: string | undefined;
}
interface BootLog {
  info(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}

const RECHECK_MS = 60_000;

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolvePromise, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    work.then((value) => { signal.removeEventListener('abort', onAbort); resolvePromise(value); },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error); });
  });
}

interface PreparedRunner extends SculptRunner {
  prepare(signal?: AbortSignal): Promise<void>;
  verify(): Promise<void>;
}

/** The job's `runner()`: the prepared sandbox with its binary checked again, or a `SculptUnavailableError`. */
export function sculptRunnerProvider(settings: SculptSettings, log: BootLog): (signal?: AbortSignal) => Promise<SculptRunner> {
  const refuse = (why: string) => () => Promise.reject(new SculptUnavailableError(why));
  // An allow-list, not a deny-list: production runs model-written code in the sidecar and nowhere else.
  if (settings.NODE_ENV === 'production' && settings.SCULPT_MODE !== 'runner') {
    return refuse(settings.SCULPT_MODE === 'local' ? 'SCULPT_MODE=local is refused in production' : 'SCULPT_MODE is off');
  }
  if (settings.SCULPT_MODE === 'runner') {
    const { SCULPT_SOCKET_PATH: socketPath, SCULPT_RUNNER_TOKEN: token } = settings;
    if (!socketPath || !token) return refuse('the sculpt sidecar is not configured');
    return prepared(() => new SidecarSculptRunner({ socketPath, token }), 'runner', log);
  }
  if (settings.SCULPT_MODE !== 'local') return refuse('SCULPT_MODE is off');
  // Local needs its explicit yes as well.
  if (settings.SCULPT_LOCAL_ALLOW !== true) return refuse('SCULPT_MODE=local needs SCULPT_LOCAL_ALLOW=1');
  const { SCULPT_PYTHON_IMAGE: pythonImage, SCULPT_FORMA_IMAGE: formaImage, FORMA_BIN: formaBin } = settings;
  if (!pythonImage || !formaImage || !formaBin) return refuse('the local sandbox is not configured');
  return prepared(() => new LocalSculptRunner({ dockerBin: settings.SCULPT_DOCKER_BIN, pythonImage, formaImage, formaBin, workDir: resolve(settings.WORKER_TMP_DIR) }), 'local', log);
}

/** One boot check at a time, tried again a minute after it failed; every job verifies the prepared runner before it is used. */
function prepared(make: () => PreparedRunner, mode: 'local' | 'runner', log: BootLog): (signal?: AbortSignal) => Promise<SculptRunner> {
  let ready: Promise<PreparedRunner> | undefined;
  let failedAt = 0;
  const prepare = (): Promise<PreparedRunner> => {
    const runner = make();
    return runner.prepare().then(() => {
      log.info({ mode, formaSha256: FORMA_BINARY_SHA256 }, 'sculpt sandbox ready');
      return runner;
    }, (error: unknown) => {
      failedAt = Date.now();
      log.error({ mode, err: error instanceof SculptUnavailableError ? error.message : 'unexpected failure' }, 'sculpt sandbox unavailable; build jobs answer SCULPT_UNAVAILABLE');
      throw error instanceof SculptUnavailableError ? error : new SculptUnavailableError('the sandbox check failed');
    });
  };
  return async (signal) => {
    if (!ready || (failedAt > 0 && Date.now() - failedAt >= RECHECK_MS)) {
      failedAt = 0;
      ready = prepare();
      ready.catch(() => { /* reported above; every caller gets the rejection */ });
    }
    // A job waits for the first check only as long as its own clock allows; the check itself goes on for the next job.
    const runner = await (signal ? abortable(ready, signal) : ready);
    await runner.verify();
    return runner;
  };
}

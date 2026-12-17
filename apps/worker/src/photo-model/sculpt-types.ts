/**
 * OC-17 part S0 (spec §8): the one interface the worker's build job runs forma and the agent's Python through. Two
 * adapters implement it (parts B1 and B2): `local` (docker-wrapped, test stack only) and `runner` (the `sculpt` sidecar,
 * mandatory in production). This file holds the types and the limits both adapters apply; no process is started here.
 *
 * The agent's Python is arbitrary model-written code and forma's input is shaped by vendor photos, so neither ever runs
 * under the worker's own uid, with its environment or with a network.
 */
import type { PhotoModelPreviewView, PhotoModelSculptKill } from '@keyif/jobs/photo-model';

/** The three things a build job asks for, in its order: the program (a Python build only), the eval, each preview. */
export type SculptJob =
  | { kind: 'python'; code: string }
  | { kind: 'eval'; script: string }
  | { kind: 'render'; script: string; view: PhotoModelPreviewView };
export type SculptJobKind = SculptJob['kind'];

export interface SculptResult {
  /**
   * The process's exit code (forma: 0 ok, 1 script or I/O error, 2 bad usage, 3 strict manifold check failed); null when
   * it ended by a signal, which is every case with `killed` set.
   */
  exit: number | null;
  /** python: the forma script it printed. eval: forma's JSON observation. render: nothing of use. */
  stdout: Buffer;
  /** The end of stderr (capped at `SCULPT_STDERR_MAX_BYTES`), for the report's message. */
  stderrTail: string;
  /** Why the sandbox ended the process itself, or null when it exited on its own. */
  killed: null | PhotoModelSculptKill;
  /** eval: `out.glb`. render: the view's PNG. Each checked as a regular file with its magic bytes and size cap. */
  files: { glb?: Buffer; png?: Buffer };
}

export interface SculptRunner {
  /**
   * Runs one job to its end. Rejects only when the sandbox itself is unavailable (the job's `SCULPT_UNAVAILABLE`); a
   * failing, killed or oversized process is a result. `onStart` (part B1) is called once, when the step has the sandbox to
   * itself and is about to start: a caller's clock for the step begins there, so time spent waiting for another job's
   * step is never blamed on this one's script.
   */
  run(job: SculptJob, signal: AbortSignal, onStart?: () => void): Promise<SculptResult>;
}

/** The modes of the worker's `SCULPT_MODE`. `local` is refused with `NODE_ENV=production`. */
export const SCULPT_MODES = ['off', 'local', 'runner'] as const;
export type SculptMode = (typeof SCULPT_MODES)[number];

export interface SculptLimits {
  /** Wall time, then the process group is killed. A job gives a step `min(this, what is left of its budget)`. */
  wallMs: number;
  cpuSeconds: number;
  addressSpaceBytes: number;
  fileSizeBytes: number;
  stdoutBytes: number;
}

const KIB = 1024;
const MIB = 1024 * KIB;
const GIB = 1024 * MIB;

/** Spec §8's table: the same in both adapters. */
export const SCULPT_LIMITS: Readonly<Record<SculptJobKind, SculptLimits>> = {
  python: { wallMs: 20_000, cpuSeconds: 20, addressSpaceBytes: 512 * MIB, fileSizeBytes: 1 * MIB, stdoutBytes: 256 * KIB },
  eval: { wallMs: 45_000, cpuSeconds: 45, addressSpaceBytes: 1.5 * GIB, fileSizeBytes: 64 * MIB, stdoutBytes: 1 * MIB },
  render: { wallMs: 20_000, cpuSeconds: 20, addressSpaceBytes: 1.5 * GIB, fileSizeBytes: 16 * MIB, stdoutBytes: 64 * KIB },
};

/** What a job may send as a step's input (the runner protocol's `S` frame). */
export const SCULPT_INPUT_MAX_BYTES = 256 * KIB;
export const SCULPT_STDERR_MAX_BYTES = 64 * KIB;
/** The union's re-eval inside the job's budget (it is an `eval` job with a shorter wall). */
export const SCULPT_UNION_WALL_MS = 30_000;
/** The side of a preview in pixels (`forma render --size`). */
export const SCULPT_PREVIEW_SIZE = 768;

/**
 * OC-17 part B1: the sandbox itself cannot do the work (no docker, a forma binary that is not the pinned one, a sidecar
 * that is not there). The only thing a `SculptRunner` rejects with besides the caller's own stop, and the only thing
 * the build job writes as a failure code (`SCULPT_UNAVAILABLE`). Never caused by what the sandboxed process does: its
 * exit code, its output and its death are a `SculptResult`. The message names no path, no secret and no model text.
 */
export class SculptUnavailableError extends Error {
  constructor(message: string) { super(message); this.name = 'SculptUnavailableError'; }
}

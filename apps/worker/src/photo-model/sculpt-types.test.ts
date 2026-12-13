import { describe, expect, it } from 'vitest';
import {
  PHOTO_MODEL_PREVIEW_VIEWS, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, PHOTO_MODEL_SCULPT_JOB_BUDGET_MS, PHOTO_MODEL_SCULPT_KILLS, photoModelPreviewFile,
} from '@keyif/jobs/photo-model';
import {
  SCULPT_INPUT_MAX_BYTES, SCULPT_LIMITS, SCULPT_MODES, SCULPT_PREVIEW_SIZE, SCULPT_STDERR_MAX_BYTES, SCULPT_UNION_WALL_MS, type SculptJob, type SculptResult, type SculptRunner,
} from './sculpt-types.js';

describe('the sculpt runner\'s contract (OC-17 part S0, spec §8)', () => {
  it('holds the limits of §8\'s table for the three kinds', () => {
    expect(Object.keys(SCULPT_LIMITS).sort()).toEqual(['eval', 'python', 'render']);
    expect(SCULPT_LIMITS.python).toEqual({ wallMs: 20_000, cpuSeconds: 20, addressSpaceBytes: 512 * 1024 * 1024, fileSizeBytes: 1024 * 1024, stdoutBytes: 256 * 1024 });
    expect(SCULPT_LIMITS.eval).toEqual({ wallMs: 45_000, cpuSeconds: 45, addressSpaceBytes: 1536 * 1024 * 1024, fileSizeBytes: 64 * 1024 * 1024, stdoutBytes: 1024 * 1024 });
    expect(SCULPT_LIMITS.render).toEqual({ wallMs: 20_000, cpuSeconds: 20, addressSpaceBytes: 1536 * 1024 * 1024, fileSizeBytes: 16 * 1024 * 1024, stdoutBytes: 64 * 1024 });
    for (const limits of Object.values(SCULPT_LIMITS)) for (const value of Object.values(limits)) expect(Number.isInteger(value) && value > 0).toBe(true);
    expect(SCULPT_STDERR_MAX_BYTES).toBe(64 * 1024);
    expect(SCULPT_PREVIEW_SIZE).toBe(768);
    expect(SCULPT_MODES).toEqual(['off', 'local', 'runner']);
  });

  it('fits a whole job into its one budget: python, eval, the union and three previews', () => {
    const worst = SCULPT_LIMITS.python.wallMs + SCULPT_LIMITS.eval.wallMs + SCULPT_UNION_WALL_MS + PHOTO_MODEL_PREVIEW_VIEWS.length * SCULPT_LIMITS.render.wallMs;
    expect(worst).toBe(155_000);
    // Five seconds over: the steps share the budget (each gets what is left), so a late preview is the one left out.
    expect(worst - PHOTO_MODEL_SCULPT_JOB_BUDGET_MS).toBeLessThanOrEqual(SCULPT_LIMITS.render.wallMs);
  });

  it('agrees with the shared contracts on sizes', () => {
    // A Python program's output is a forma script: both are one input frame at most.
    expect(SCULPT_LIMITS.python.stdoutBytes).toBe(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['script.forma']);
    expect(SCULPT_INPUT_MAX_BYTES).toBe(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['script.forma']);
    expect(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['source.py']).toBeLessThanOrEqual(SCULPT_INPUT_MAX_BYTES);
    expect(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['out.glb']).toBeLessThanOrEqual(SCULPT_LIMITS.eval.fileSizeBytes);
    for (const view of PHOTO_MODEL_PREVIEW_VIEWS) expect(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES[photoModelPreviewFile(view)]).toBeLessThanOrEqual(SCULPT_LIMITS.render.fileSizeBytes);
  });

  it('a runner takes the three kinds and answers with one shape', async () => {
    const seen: SculptJob[] = [];
    const runner: SculptRunner = {
      run: async (job, signal): Promise<SculptResult> => {
        seen.push(job);
        return { exit: signal.aborted ? 1 : 0, stdout: Buffer.from(job.kind), stderrTail: '', killed: null, files: job.kind === 'eval' ? { glb: Buffer.from('glTF') } : job.kind === 'render' ? { png: Buffer.alloc(8) } : {} };
      },
    };
    const signal = new AbortController().signal;
    const jobs: SculptJob[] = [{ kind: 'python', code: 'print(1)' }, { kind: 'eval', script: 'box(1,1,1)' }, ...PHOTO_MODEL_PREVIEW_VIEWS.map((view): SculptJob => ({ kind: 'render', script: 'box(1,1,1)', view }))];
    const results = await Promise.all(jobs.map((job) => runner.run(job, signal)));
    expect(seen.map((job) => job.kind)).toEqual(['python', 'eval', 'render', 'render', 'render']);
    expect(results.map((result) => Object.keys(result.files))).toEqual([[], ['glb'], ['png'], ['png'], ['png']]);
    // The kills a result may name are the report's.
    // A process that was killed has no exit code.
    const killed: SculptResult = { exit: null, stdout: Buffer.alloc(0), stderrTail: '', killed: 'TIMEOUT', files: {} };
    expect(killed.exit).toBeNull();
    const kills: readonly NonNullable<SculptResult['killed']>[] = PHOTO_MODEL_SCULPT_KILLS;
    expect(kills).toEqual(['TIMEOUT', 'OUTPUT_TOO_LARGE', 'RLIMIT']);
  });
});

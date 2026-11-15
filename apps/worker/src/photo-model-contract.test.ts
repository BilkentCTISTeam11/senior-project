/**
 * OC-10a part 3c: what the worker shares with the API without importing it. The API's run store holds the guards of
 * the two result writes (`recordScanResult`, `recordRenderResult`) and of `workerMayWrite`; the worker runs its own
 * copies of those statements. This file reads the API's sources and compares, so the two cannot drift apart unseen:
 * a change on either side fails here until the other follows.
 */
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'off' } }));
import * as jobs from '@keyif/jobs/photo-model';
import { VIEW_NAMES } from '@keyif/photo-model';
import { EXPIRE_WORKER_DEADLINE_SQL, RECORD_RENDER_RESULT_SQL, RECORD_SCAN_RESULT_SQL, RENDER_TARGET_SQL, SCAN_TARGET_SQL, WORKER_MAY_WRITE_SQL } from './photo-model-jobs.js';
import { PHOTO_MODEL_RENDER } from './photo-model-render.js';

const api = (file: string) => new URL(`../../api/src/photo-model/${file}`, import.meta.url);
const runStore = await readFile(api('run-store.ts'), 'utf8');
const runState = await readFile(api('run-state.ts'), 'utf8');

/** A statement with its values taken out (`${…}` on the API's side, `$n` on the worker's) and its spacing flattened. */
const shape = (sql: string): string => sql.replace(/\$\{[^}]*\}/g, '?').replace(/\$\d+/g, '?').replace(/\s+/g, ' ').trim();

/** The last SQL statement of a method of the API's run store. */
function apiStatement(method: string): string {
  const start = runStore.indexOf(`  async ${method}(`);
  expect(start, `${method} not found in run-store.ts`).toBeGreaterThan(-1);
  const body = runStore.slice(start, runStore.indexOf('\n  }\n', start));
  const statements = [...body.matchAll(/\$(?:executeRaw|queryRaw)(?:<[^`]*>)?`([^`]*)`/g)];
  expect(statements.length, `${method} holds no statement`).toBeGreaterThan(0);
  return shape(statements.at(-1)![1]!);
}
const where = (sql: string): string => sql.slice(sql.indexOf('WHERE'));

describe('the worker\'s row writes are the API\'s statements', () => {
  it('scan result: recordScanResult', () => {
    expect(shape(RECORD_SCAN_RESULT_SQL)).toBe(apiStatement('recordScanResult'));
    expect(where(shape(RECORD_SCAN_RESULT_SQL))).toBe(
      "WHERE id = ? AND status = 'WAITING_WORKER' AND step = 'SCAN_MEASURE' AND worker_tries = ?::int AND worker_result_at IS NULL");
  });

  it('render result: recordRenderResult', () => {
    expect(shape(RECORD_RENDER_RESULT_SQL)).toBe(apiStatement('recordRenderResult'));
    const sql = shape(RECORD_RENDER_RESULT_SQL);
    // The guards, spelled out once more so that a change of both sides at once is still a deliberate one.
    expect(sql).toContain("v.status = 'RENDERING' AND v.round_id = r.round_id");
    expect(sql).toContain("r.status = 'WAITING_WORKER' AND r.step = 'RENDER' AND r.worker_tries = ?::int AND r.worker_result_at IS NULL");
    expect(sql).toContain("WHERE v.id = ? AND v.run_id = run.id AND v.status = 'RENDERING' AND ?::text <> 'RENDERING'");
  });

  it('the check before an upload: workerMayWrite', () => {
    expect(shape(WORKER_MAY_WRITE_SQL)).toBe(apiStatement('workerMayWrite'));
  });

  it('giving a try back: expireWorkerDeadline, under the guard of the check before an upload, and only ever earlier', () => {
    expect(shape(EXPIRE_WORKER_DEADLINE_SQL)).toBe(apiStatement('expireWorkerDeadline'));
    const sql = shape(EXPIRE_WORKER_DEADLINE_SQL);
    expect(sql.startsWith("UPDATE photo_model_runs SET worker_deadline_at = date_trunc('milliseconds', now()) WHERE")).toBe(true);
    // The same run, step, try and "no result" as every other write of a job, so it cannot reach another try or step.
    expect(where(sql)).toBe(`${where(shape(WORKER_MAY_WRITE_SQL))} AND worker_deadline_at > now()`);
    expect(EXPIRE_WORKER_DEADLINE_SQL.match(/\$\d+/g)).toEqual(['$1', '$2', '$3']);
    // It sets one column: no result, no code, no status.
    expect(sql.slice(0, sql.indexOf('WHERE'))).not.toMatch(/worker_result_at|worker_failure_code|status|worker_tries/);
  });

  it('binds each value where the API binds it', () => {
    // The order of the worker's parameters, read off the statement: failure, version, run, n, try | status, version failure, key, renders, validation.
    const numbered = RECORD_RENDER_RESULT_SQL.match(/\$\d+/g)!.map((p) => Number(p.slice(1)));
    expect(numbered).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 2, 6]);
    expect(RECORD_SCAN_RESULT_SQL.match(/\$\d+/g)).toEqual(['$1', '$2', '$3', '$4']);
    expect(WORKER_MAY_WRITE_SQL.match(/\$\d+/g)).toEqual(['$1', '$2', '$3']);
  });

  it('writes nothing else: the worker\'s other statements only read, and none deletes', async () => {
    for (const sql of [SCAN_TARGET_SQL, RENDER_TARGET_SQL, WORKER_MAY_WRITE_SQL]) expect(sql).not.toMatch(/\b(UPDATE|INSERT|DELETE)\b/i);
    for (const file of ['photo-model-jobs.ts', 'photo-model-wiring.ts']) {
      const source = await readFile(new URL(`./${file}`, import.meta.url), 'utf8');
      expect(source).not.toMatch(/DeleteObject|deleteObject|DELETE FROM|\.delete\(/);
      // OC-05: no evidence bucket, key or credential is named by the jobs.
      expect(source).not.toMatch(/EVIDENCE_|capture_evidence|evidenceBucket/);
    }
    expect(await readFile(new URL('./storage.ts', import.meta.url), 'utf8')).not.toMatch(/DeleteObject/);
  });
});

describe('the shared lists', () => {
  const list = (source: string, name: string): string[] => {
    const match = new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const`).exec(source);
    expect(match, `${name} not found`).not.toBeNull();
    return [...match![1]!.matchAll(/'([A-Z_]+)'/g)].map((found) => found[1]!);
  };

  it('failure codes, the codes that end a version, the tries', () => {
    expect([...jobs.PHOTO_MODEL_WORKER_FAILURE_CODES]).toEqual(list(runState, 'PHOTO_MODEL_WORKER_FAILURE_CODES'));
    expect([...jobs.PHOTO_MODEL_VERSION_FAILURE_CODES]).toEqual(list(runState, 'PHOTO_MODEL_VERSION_FAILURE_CODES'));
    expect(runState).toContain(`export const PHOTO_MODEL_WORKER_MAX_TRIES = ${jobs.PHOTO_MODEL_WORKER_MAX_TRIES};`);
  });

  it('the six views, in the order the renderer writes them', () => {
    expect([...jobs.PHOTO_MODEL_VIEWS]).toEqual([...VIEW_NAMES]);
  });

  it('the render deadline covers one try: Blender\'s limit and the runner link\'s margin', () => {
    expect(jobs.PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render).toBeGreaterThanOrEqual(PHOTO_MODEL_RENDER.timeoutSeconds + 120);
  });

  /** A whole-number constant of the API's run store, as its source states it (`30 * 60`, `1500`). */
  const seconds = (name: string): number => {
    const match = new RegExp(`export const ${name} = ([0-9* ]+);`).exec(runStore);
    expect(match, `${name} not found in run-store.ts`).not.toBeNull();
    return match![1]!.split('*').reduce((product, factor) => product * Number(factor.trim()), 1);
  };

  it('the purge waits longer than a render job may still upload: grace > render deadline, and no smaller grace is taken', () => {
    const deadline = jobs.PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render;
    // The API's own copy of the deadline is the worker's number.
    expect(seconds('PHOTO_MODEL_RENDER_DEADLINE_SECONDS')).toBe(deadline);
    // The default grace: the deadline (at which the job stops itself), the seven uploads that may be under way, and room.
    expect(seconds('PHOTO_MODEL_PURGE_GRACE_SECONDS')).toBeGreaterThanOrEqual(deadline + 120);
    // And `claimPurge` refuses a caller's grace below the deadline.
    const start = runStore.indexOf('  async claimPurge(');
    const body = runStore.slice(start, runStore.indexOf('\n  }\n', start));
    expect(body).toContain('graceSeconds < PHOTO_MODEL_RENDER_DEADLINE_SECONDS');
    expect(body.indexOf('graceSeconds < PHOTO_MODEL_RENDER_DEADLINE_SECONDS')).toBeLessThan(body.indexOf('$queryRaw'));
  });

  it('a wait\'s nonce: what the API returns from waitForWorker and enqueueAgain is what the scan job\'s payload and id take', () => {
    // Made of the wait's own deadline, in the statement that starts the wait.
    expect(runStore).toContain('const WAIT_MS = Prisma.sql`(EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS wait_ms`;');
    expect(runStore).toContain('export const waitNonce = (waitMs: bigint | number | string): string => BigInt(waitMs).toString(36);');
    expect(apiStatement('waitForWorker').endsWith('RETURNING ?')).toBe(true);
    expect(apiStatement('enqueueAgain').endsWith('RETURNING worker_tries, ?')).toBe(true);
    // The same expression, here: a deadline of today and one far in the future both fit the payload's pattern.
    for (const ms of [1_794_000_000_000n, 9_999_999_999_999n, 1n]) {
      const wait = ms.toString(36);
      expect(jobs.PHOTO_MODEL_WAIT_NONCE.test(wait), wait).toBe(true);
      const job = { type: 'photo-model-scan' as const, runId: '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01', wait, tries: 1 };
      expect(jobs.photoModelJobSchema.safeParse(job).success).toBe(true);
      expect(jobs.photoModelJobId(job)).toBe(`pm-scan-${job.runId}-${wait}-1`);
      expect(jobs.photoModelJobId(job)).not.toContain(':');
    }
    // Two waits of one run, a second apart, are two job ids at the same try.
    const id = (ms: bigint) => jobs.photoModelJobId({ type: 'photo-model-scan', runId: '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01', wait: ms.toString(36), tries: 1 });
    expect(id(1_794_000_000_000n)).not.toBe(id(1_794_000_001_000n));
  });
});

describe('the key scheme is the API\'s (storage-keys.ts)', () => {
  it('gives the same answer for every key and render list', async () => {
    // The API's file is pure (no import); it is loaded as it stands.
    const theirs = await import(/* @vite-ignore */ api('storage-keys.ts').href) as typeof jobs;
    const RUN = '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01';
    const SHA = 'c'.repeat(64);
    expect([...jobs.PHOTO_MODEL_VIEWS]).toEqual([...theirs.PHOTO_MODEL_VIEWS]);
    expect(jobs.PHOTO_MODEL_GLB_MAX_BYTES).toBe(theirs.PHOTO_MODEL_GLB_MAX_BYTES);
    expect(jobs.PHOTO_MODEL_RENDER_MAX_BYTES).toBe(theirs.PHOTO_MODEL_RENDER_MAX_BYTES);
    expect(jobs.PHOTO_MODEL_RUN_ID.source).toBe(theirs.PHOTO_MODEL_RUN_ID.source);
    expect(jobs.photoModelRunPrefix(RUN)).toBe(theirs.photoModelRunPrefix(RUN));
    expect(jobs.photoModelBuildKey(RUN, 12)).toBe(theirs.photoModelBuildKey(RUN, 12));
    expect(jobs.photoModelGlbKey(RUN, 12, SHA)).toBe(theirs.photoModelGlbKey(RUN, 12, SHA));
    const keys: unknown[] = [
      jobs.photoModelBuildKey(RUN, 1), jobs.photoModelGlbKey(RUN, 9999, SHA), ...jobs.PHOTO_MODEL_VIEWS.map((view) => jobs.photoModelRenderKey(RUN, 2, SHA, view)),
      `review/photo-model/${RUN}/0/build.glb`, `review/photo-model/${RUN}/10000/build.glb`, `review/photo-model/${RUN}/1/${SHA}-bottom.png`,
      `review/photo-model/${RUN.toUpperCase()}/1/build.glb`, `review/photo-model/${RUN}/1/model-${SHA}.glb/x`, `review/scan-repair/a/before/${SHA}-front.png`,
      `evidence/${RUN}/00.jpg`, '', null, 4, `review/photo-model/${RUN}/1/${'x'.repeat(200)}`,
    ];
    for (const key of keys) expect(jobs.parsePhotoModelKey(key), String(key)).toEqual(theirs.parsePhotoModelKey(key));
    for (const view of jobs.PHOTO_MODEL_VIEWS) expect(jobs.photoModelRenderKey(RUN, 2, SHA, view)).toBe(theirs.photoModelRenderKey(RUN, 2, SHA, view));
    const good = jobs.PHOTO_MODEL_VIEWS.map((view) => ({ view, key: jobs.photoModelRenderKey(RUN, 2, SHA, view), bytes: 500_000 }));
    const lists: unknown[] = [good, good.slice(1), [...good].reverse(), good.map((r) => ({ ...r, bytes: 0 })), good.map((r) => ({ ...r, bytes: 1_572_865 })),
      good.map((r) => ({ ...r, key: r.key.replace('/2/', '/3/') })), null, 'x'];
    for (const value of lists) expect(jobs.parseRenders(value, { runId: RUN, n: 2 })).toEqual(theirs.parseRenders(value, { runId: RUN, n: 2 }));
    for (const key of keys) expect(jobs.isGlbKeyOf(key, { runId: RUN, n: 9999 })).toBe(theirs.isGlbKeyOf(key, { runId: RUN, n: 9999 }));
  });
});

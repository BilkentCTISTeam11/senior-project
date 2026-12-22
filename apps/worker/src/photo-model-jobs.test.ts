/**
 * OC-10a part 3c: the two photo-model jobs against fakes for the database client, storage and Blender. The fake
 * database applies the guards of the statements it is given (the statements themselves are compared with the API's in
 * `photo-model-contract.test.ts`); storage is a map that has no delete.
 */
import { PHOTO_MODEL_F4_LIGHT, PHOTO_MODEL_LIGHT_CANDIDATES, photoModelLightOf } from './photo-model-render.js';
import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'off', WORKER_TMP_DIR: '/nonexistent-never-used', ASSET_MAX_TRIANGLES: 50_000, ASSET_MAX_TEXTURE_PX: 2048 } }));
import { PHOTO_MODEL_VIEWS, photoModelBuildKey, type PhotoModelView } from '@keyif/jobs/photo-model';
// The four steps between reading a build and rendering it, wrapped so that a test can make one of them throw.
vi.mock('./glb.js', async (original) => {
  const real = await original<typeof GlbModule>();
  return { ...real, normalizeGlb: vi.fn(real.normalizeGlb), writeGlb: vi.fn(real.writeGlb), inspectGlb: vi.fn(real.inspectGlb), validateGlb: vi.fn(real.validateGlb) };
});
import { BlenderInfrastructureError, ConversionError } from './convert.js';
import * as glb from './glb.js';
import type * as GlbModule from './glb.js';
import { buildParametricBox } from './glb.js';
import {
  EXPIRE_WORKER_DEADLINE_SQL, handlePhotoModelJob, hasScoreKey, isScanRawKey, RECORD_RENDER_RESULT_SQL, RECORD_SCAN_RESULT_SQL, RENDER_TARGET_SQL, SCAN_TARGET_SQL,
  WORKER_MAY_WRITE_SQL, type PhotoModelJobDeps,
} from './photo-model-jobs.js';
import { measureRawScan } from './photo-model-scan.js';

const RUN = '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01';
const VERSION = '7a4d1c22-93b5-4a59-8f0e-5b1d6e7c8f02';
const ASSET = 'asset-scan';
const PRODUCT = 'product-1';
const WAIT = 'mh2k7x1a';
/** A raw upload's key as the API's upload route makes it (`storage.newKey`). */
const RAW_KEY = `products/${PRODUCT}/raw/mh2k7x1a-0123456789ab.glb`;
const BUILD_KEY = photoModelBuildKey(RUN, 1);
const declared = { width: 0.5, depth: 0.6, height: 0.9 };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const log = { info: vi.fn(), warn: vi.fn() };
const budget = { maxTriangles: 50_000, maxFileBytes: 5 * 1024 * 1024, maxTexturePx: 2048 };
const png = (view: string) => Buffer.from(`png of ${view}`);
const sixViews = () => Object.fromEntries(PHOTO_MODEL_VIEWS.map((view) => [view, png(view)])) as Record<PhotoModelView, Buffer>;

let goodBuild: Buffer;
let wrongSizeBuild: Buffer;
beforeAll(async () => {
  goodBuild = await buildParametricBox(declared);
  wrongSizeBuild = await buildParametricBox({ width: 0.5, depth: 0.6, height: 2.4 });
});

/** One run with one version, a product and a scan asset; the fakes around them; and what was done to them. */
function world(step: 'SCAN_MEASURE' | 'RENDER' = 'RENDER') {
  const run = { id: RUN, status: 'WAITING_WORKER', step: step as string, worker_tries: 1, worker_result_at: null as string | null, worker_failure_code: null as string | null,
    scan_measure: null as unknown, deadline_at: Date.now() + 600_000, round_id: 'round-1' as string | null, work: null as Record<string, unknown> | null,
    failure_code: null as string | null,
    /** As the database gives it: the time left NOW, so it shrinks while a job works and is negative after the deadline. */
    get deadline_ms(): number { return this.deadline_at - Date.now(); },
    set deadline_ms(left: number) { this.deadline_at = Date.now() + left; } };
  const version = { id: VERSION, run_id: RUN, n: 1, status: 'RENDERING', round_id: 'round-1', engine: 'FAST' as string, failure_code: null as string | null, glb_key: null as string | null,
    renders: null as unknown, validation: null as unknown };
  const product: { kind: string; width: number | null; depth: number | null; height: number | null; deleted?: boolean } | null = { kind: 'OBJECT', ...declared };
  const asset: Record<string, unknown> | null = { asset_id: ASSET, tier: 'TIER3_VENDOR_SCAN', source_format: 'GLB', raw_object_key: RAW_KEY, repair_source_asset_id: null };
  const state = { run, version, product: product as typeof product | null, asset: asset as typeof asset | null };
  const statements: string[] = [];
  const assetObjects = new Map<string, Buffer>([[RAW_KEY, goodBuild]]);
  const reviewObjects = new Map<string, Buffer>([[BUILD_KEY, goodBuild]]);
  const reads: string[] = [];
  const puts: string[] = [];
  const hooks = { beforePut: undefined as undefined | ((key: string, index: number) => void | Promise<void>), dbFault: undefined as undefined | ((text: string) => Error | undefined) };

  const waiting = (wanted: string, tries: unknown) => state.run.status === 'WAITING_WORKER' && state.run.step === wanted && state.run.worker_tries === Number(tries) && state.run.worker_result_at === null;
  const db: PhotoModelJobDeps['db'] = {
    async query(text, values = []) {
      statements.push(text);
      const fault = hooks.dbFault?.(text);
      if (fault) throw fault;
      const { deleted, ...size } = state.product ?? { kind: null, width: null, depth: null, height: null, deleted: undefined };
      const target = { status: state.run.status, step: state.run.step, worker_tries: state.run.worker_tries, done: state.run.worker_result_at !== null,
        deadline_ms: state.run.deadline_ms, ...size };
      if (text === EXPIRE_WORKER_DEADLINE_SQL) {
        const [runId, wanted, tries] = values;
        if (runId !== state.run.id || !waiting(String(wanted), tries) || state.run.deadline_at <= Date.now()) return { rows: [], rowCount: 0 };
        state.run.deadline_at = Date.now();
        return { rows: [], rowCount: 1 };
      }
      if (text === SCAN_TARGET_SQL) {
        if (values[0] !== state.run.id) return { rows: [] };
        return { rows: [{ run_id: state.run.id, product_id: state.product ? PRODUCT : null, product_deleted: state.product ? deleted === true : null, ...target,
          slice_heights: state.run.work?.scanSliceHeights ?? null,
          ...(state.asset ?? { asset_id: null, tier: null, source_format: null, raw_object_key: null, repair_source_asset_id: null }) }] };
      }
      if (text === RENDER_TARGET_SQL) {
        if (values[0] !== state.version.id) return { rows: [] };
        return { rows: [{ version_id: state.version.id, run_id: state.version.run_id, n: state.version.n, version_status: state.version.status,
          current_round: state.run.round_id === null ? null : state.version.round_id === state.run.round_id, engine: state.version.engine, ...target }] };
      }
      if (text === WORKER_MAY_WRITE_SQL) {
        const [runId, wanted, tries] = values;
        return { rows: runId === state.run.id && waiting(String(wanted), tries) ? [{ id: state.run.id }] : [] };
      }
      if (text === RECORD_SCAN_RESULT_SQL) {
        const [measure, failure, runId, tries] = values;
        if (runId !== state.run.id || !waiting('SCAN_MEASURE', tries)) return { rows: [], rowCount: 0 };
        state.run.scan_measure = measure === null ? null : JSON.parse(String(measure));
        state.run.worker_failure_code = failure as string | null;
        state.run.worker_result_at = 'now';
        return { rows: [], rowCount: 1 };
      }
      if (text === RECORD_RENDER_RESULT_SQL) {
        const [failure, versionId, runId, n, tries, status, versionFailure, glbKey, renders, validation] = values;
        const guard = versionId === state.version.id && runId === state.version.run_id && n === state.version.n && state.version.status === 'RENDERING'
          && state.version.round_id === state.run.round_id && waiting('RENDER', tries);
        if (!guard) return { rows: [{ written: 0, ended: 0 }] };
        state.run.worker_result_at = 'now';
        state.run.worker_failure_code = failure as string | null;
        if (status === 'RENDERING') return { rows: [{ written: 1, ended: 0 }] };
        Object.assign(state.version, { status, failure_code: versionFailure, glb_key: glbKey, renders: renders === null ? null : JSON.parse(String(renders)),
          validation: validation === null ? null : JSON.parse(String(validation)) });
        return { rows: [{ written: 1, ended: 1 }] };
      }
      throw new Error(`the worker ran a statement the fake does not know: ${text.slice(0, 60)}`);
    },
  };
  const deps: PhotoModelJobDeps = {
    db,
    getScanRaw: vi.fn(async (key: string) => { reads.push(`asset:${key}`); return assetObjects.get(key) ?? 'MISSING'; }),
    getBuild: vi.fn(async (key: string) => { reads.push(`review:${key}`); return reviewObjects.get(key) ?? 'MISSING'; }),
    putObject: vi.fn(async (key: string, body: Buffer) => {
      await hooks.beforePut?.(key, puts.length);
      puts.push(key);
      reviewObjects.set(key, body);
    }),
    measure: vi.fn(measureRawScan),
    render: vi.fn(async () => sixViews()),
    budget,
  };
  const scan = (tries = 1, signal?: AbortSignal) => handlePhotoModelJob({ type: 'photo-model-scan', runId: RUN, wait: WAIT, tries }, log, deps, signal);
  const render = (tries = 1, signal?: AbortSignal) => handlePhotoModelJob({ type: 'photo-model-render', versionId: VERSION, tries }, log, deps, signal);
  /** What the runner does when a deadline passes with a try left (`enqueueAgain`): the next try, with a new deadline. */
  const enqueueAgain = () => { state.run.worker_tries += 1; state.run.worker_result_at = null; state.run.worker_failure_code = null; state.run.deadline_at = Date.now() + 600_000; };
  const cancel = () => { state.run.status = 'CANCELLED'; state.run.failure_code = 'CANCELLED_BY_VENDOR'; };
  /** Result writes only: giving a try back is counted on its own. */
  const rowWrites = () => statements.filter((text) => text === RECORD_SCAN_RESULT_SQL || text === RECORD_RENDER_RESULT_SQL).length;
  const givenBack = () => statements.filter((text) => text === EXPIRE_WORKER_DEADLINE_SQL).length;
  /** What the runner's claim asks: has the wait's deadline passed? */
  const deadlinePassed = () => state.run.deadline_at <= Date.now();
  return { state, deps, statements, reads, puts, reviewObjects, assetObjects, hooks, scan, render, enqueueAgain, cancel, rowWrites, givenBack, deadlinePassed };
}
const gate = () => { let open!: () => void; const wait = new Promise<void>((resolve) => { open = resolve; }); return { wait, open }; };

describe('photo-model-render', () => {
  it('normalises, validates, renders, uploads under content-addressed names and writes the version once', async () => {
    const w = world();
    const result = await w.render();
    expect(result).toMatchObject({ status: 'WRITTEN' });
    expect(result.failureCode).toBeUndefined();
    // The one object it read: the version's own build. Nothing from the asset bucket, nothing else from the review bucket.
    expect(w.reads).toEqual([`review:${BUILD_KEY}`]);
    const glbKey = w.state.version.glb_key!;
    const stored = w.reviewObjects.get(glbKey)!;
    expect(glbKey).toBe(`review/photo-model/${RUN}/1/model-${sha(stored)}.glb`);
    expect(w.state.version).toMatchObject({ status: 'READY', failure_code: null });
    expect(w.state.version.renders).toEqual(PHOTO_MODEL_VIEWS.map((view) => ({ view, key: `review/photo-model/${RUN}/1/${sha(png(view))}-${view}.png`, bytes: png(view).length })));
    expect(w.state.version.validation).toMatchObject({ schemaVersion: 1, issues: [], sha256: sha(stored), fileSize: stored.length, declared });
    expect(w.state.run).toMatchObject({ worker_failure_code: null, worker_result_at: 'now' });
    expect(w.puts).toHaveLength(7);
    // Asked again before every single upload.
    expect(w.statements.filter((text) => text === WORKER_MAY_WRITE_SQL)).toHaveLength(7);
    // Blender was given the normalised bytes, the declared size, and a signal.
    expect(w.deps.render).toHaveBeenCalledWith(stored, declared, expect.any(AbortSignal), 'FAST', undefined);
  });

  it('OC-30: the finish of the version reaches the choice of the light; none is chosen yet, so f4 renders as every other', async () => {
    expect(RENDER_TARGET_SQL).toContain("v.build_report->'finish'->>'version' AS finish_version");
    // Null, or a light render.py knows: the owner's choice needs no other edit.
    expect([null, ...PHOTO_MODEL_LIGHT_CANDIDATES.flatMap((name) => [name, `${name}+room`])]).toContain(PHOTO_MODEL_F4_LIGHT);
    expect([['DETAILED', 'f4'], ['DETAILED', 'f3'], ['DETAILED', null], ['DETAILED', 'f5'], ['FAST', 'f4']].map(([engine, finish]) => photoModelLightOf(engine, finish, null))).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect([['DETAILED', 'f4'], ['DETAILED', 'f3'], ['DETAILED', 'f2'], ['DETAILED', 'f1'], ['DETAILED', undefined], ['FAST', 'f4']].map(([engine, finish]) => photoModelLightOf(engine, finish, 'balanced')))
      .toEqual(['balanced', undefined, undefined, undefined, undefined, undefined]);
  });

  it('OC-22: a DETAILED version is rendered in its own look; any other engine in the FAST one', async () => {
    const detailed = world();
    detailed.state.version.engine = 'DETAILED';
    expect(await detailed.render()).toMatchObject({ status: 'WRITTEN' });
    expect(detailed.deps.render).toHaveBeenCalledWith(expect.any(Buffer), declared, expect.any(AbortSignal), 'DETAILED', undefined);
    const other = world();
    other.state.version.engine = 'SOMETHING';
    await other.render();
    expect(other.deps.render).toHaveBeenCalledWith(expect.any(Buffer), declared, expect.any(AbortSignal), 'FAST', undefined);
  });

  it('a second delivery after the first has written does nothing', async () => {
    const w = world();
    await w.render();
    const again = await w.render();
    expect(again).toMatchObject({ status: 'STALE', reason: 'RUN_NOT_WAITING' });
    expect(w.reads).toHaveLength(1);
    expect(w.puts).toHaveLength(7);
    expect(w.rowWrites()).toBe(1);
    expect(w.deps.render).toHaveBeenCalledTimes(1);
  });

  it('two deliveries at once: one write wins, the other is refused, and the winner\'s files stay', async () => {
    const w = world();
    const hold = gate();
    vi.mocked(w.deps.render).mockImplementation(async () => { await hold.wait; return sixViews(); });
    const both = [w.render(), w.render()];
    await vi.waitFor(() => expect(w.deps.render).toHaveBeenCalledTimes(2));
    hold.open();
    const statuses = (await Promise.all(both)).map((result) => result.status).sort();
    // The loser finds the run answered either at its next check before an upload or at its own write.
    expect(statuses[1]).toBe('WRITTEN');
    expect(['REFUSED', 'STALE']).toContain(statuses[0]);
    expect(w.state.version.status).toBe('READY');
    // Same content, same names: seven objects beside the build, every one the row points at still there.
    expect([...w.reviewObjects.keys()].filter((key) => key !== BUILD_KEY)).toHaveLength(7);
    expect(w.reviewObjects.has(w.state.version.glb_key!)).toBe(true);
    for (const stored of w.state.version.renders as { key: string }[]) expect(w.reviewObjects.has(stored.key)).toBe(true);
  });

  it('a late result after the deadline, when the runner has sent the job again: nothing is uploaded or written', async () => {
    const w = world();
    vi.mocked(w.deps.render).mockImplementation(async () => { w.enqueueAgain(); return sixViews(); });
    expect(await w.render(1)).toMatchObject({ status: 'STALE', reason: 'RUN_NOT_WAITING_BEFORE_UPLOAD' });
    expect(w.puts).toEqual([]);
    expect(w.rowWrites()).toBe(0);
    expect(w.state.run).toMatchObject({ worker_tries: 2, worker_result_at: null });
    expect(w.state.version.status).toBe('RENDERING');
    // The second try is the one that counts.
    vi.mocked(w.deps.render).mockImplementation(async () => sixViews());
    expect(await w.render(2)).toMatchObject({ status: 'WRITTEN' });
    expect(w.state.version.status).toBe('READY');
  });

  it('a late result whose uploads were already done: the write is refused and nothing is deleted', async () => {
    const w = world();
    w.hooks.beforePut = (_key, index) => { if (index === 6) w.enqueueAgain(); };
    expect(await w.render(1)).toMatchObject({ status: 'REFUSED' });
    expect(w.puts).toHaveLength(7);
    expect([...w.reviewObjects.keys()]).toHaveLength(8);
    expect(w.state.version).toMatchObject({ status: 'RENDERING', glb_key: null });
    expect(w.state.run.worker_result_at).toBeNull();
  });

  it('the row deadline comes while Blender works: no verdict, the try stays open', async () => {
    const w = world();
    w.state.run.deadline_ms = 30;
    let seen: AbortSignal | undefined;
    vi.mocked(w.deps.render).mockImplementation((_glb, _size, signal) => { seen = signal; return new Promise(() => {}); });
    expect(await w.render()).toMatchObject({ status: 'NO_RESULT', reason: 'DEADLINE' });
    expect(seen?.aborted).toBe(true);
    expect(w.rowWrites()).toBe(0);
    expect(w.puts).toEqual([]);
    expect(w.state.run).toMatchObject({ worker_failure_code: null, worker_result_at: null });
  });

  it('a deadline that has already passed when the job starts: nothing is read', async () => {
    const w = world();
    w.state.run.deadline_ms = -5;
    expect(await w.render()).toMatchObject({ status: 'NO_RESULT', reason: 'DEADLINE_PASSED' });
    expect(w.reads).toEqual([]);
    expect(w.deps.render).not.toHaveBeenCalled();
  });

  it('the time left is the row\'s, read when the job starts: a job that starts late has only what is left', async () => {
    const w = world();
    w.state.run.deadline_ms = 120;
    const first = w.state.run.deadline_ms;
    await new Promise((resolve) => setTimeout(resolve, 60));
    // The fake's clock runs, as the database's does.
    expect(w.state.run.deadline_ms).toBeLessThan(first - 40);
    let seen: AbortSignal | undefined;
    const started = Date.now();
    vi.mocked(w.deps.render).mockImplementation((_glb, _size, signal) => { seen = signal; return new Promise(() => {}); });
    expect(await w.render()).toMatchObject({ status: 'NO_RESULT', reason: 'DEADLINE' });
    // Stopped by what was left (about 60 ms), not by the 120 ms the wait began with.
    expect(Date.now() - started).toBeLessThan(110);
    expect(seen?.aborted).toBe(true);
    expect(w.deadlinePassed()).toBe(true);
  });

  it('a try that is given back late moves nothing: the runner has sent the job again and the new try keeps its deadline', async () => {
    const w = world();
    vi.mocked(w.deps.render).mockImplementation(async () => { w.enqueueAgain(); throw new BlenderInfrastructureError('runner socket closed'); });
    expect(await w.render(1)).toMatchObject({ status: 'NO_RESULT', reason: 'BLENDER_PLUMBING' });
    expect(w.givenBack()).toBe(1);
    expect(w.state.run.worker_tries).toBe(2);
    expect(w.deadlinePassed()).toBe(false);
    // Nor does it touch a cancelled run.
    const cancelled = world();
    vi.mocked(cancelled.deps.render).mockImplementation(async () => { cancelled.cancel(); throw Object.assign(new Error('timed out'), { killed: true }); });
    const before = cancelled.state.run.deadline_at;
    expect(await cancelled.render(1)).toMatchObject({ status: 'NO_RESULT', reason: 'BLENDER_TIME_LIMIT' });
    expect(cancelled.state.run.deadline_at).toBe(before);
  });

  it('cancelled before the upload: nothing is stored, nothing is written', async () => {
    const w = world();
    vi.mocked(w.deps.render).mockImplementation(async () => { w.cancel(); return sixViews(); });
    expect(await w.render()).toMatchObject({ status: 'STALE', reason: 'RUN_NOT_WAITING_BEFORE_UPLOAD' });
    expect(w.puts).toEqual([]);
    expect(w.rowWrites()).toBe(0);
  });

  it('cancelled in the middle of the uploads: it stops, and what is stored stays for the purge', async () => {
    const w = world();
    w.hooks.beforePut = (_key, index) => { if (index === 1) w.cancel(); };
    expect(await w.render()).toMatchObject({ status: 'STALE' });
    expect(w.puts).toHaveLength(2);
    expect(w.rowWrites()).toBe(0);
    expect([...w.reviewObjects.keys()]).toHaveLength(3);
  });

  it('cancelled between the last upload and the row write: the write is refused and nothing is deleted', async () => {
    const w = world();
    w.hooks.beforePut = (_key, index) => { if (index === 6) w.cancel(); };
    expect(await w.render()).toMatchObject({ status: 'REFUSED' });
    expect(w.puts).toHaveLength(7);
    expect([...w.reviewObjects.keys()]).toHaveLength(8);
    expect(w.state.run).toMatchObject({ status: 'CANCELLED', worker_result_at: null, worker_failure_code: null });
    expect(w.state.version.status).toBe('RENDERING');
  });

  it('stopped while it waits behind another Blender job: Blender never starts on it and nothing is written', async () => {
    const w = world();
    // One Blender at a time, as `convert.ts` keeps it: a job looks at its signal when its turn comes.
    let tail: Promise<unknown> = Promise.resolve();
    let started = 0;
    const line = (signal: AbortSignal, work: () => Promise<void>) => {
      const run = tail.catch(() => {}).then(async () => { signal.throwIfAborted(); started += 1; await work(); return sixViews(); });
      tail = run;
      return run;
    };
    const front = gate();
    const inFront = line(new AbortController().signal, () => front.wait);
    vi.mocked(w.deps.render).mockImplementation((_glb, _size, signal) => line(signal, async () => {}));
    const stop = new AbortController();
    const job = w.render(1, stop.signal);
    await vi.waitFor(() => expect(w.deps.render).toHaveBeenCalledTimes(1));
    const reason = new Error('worker is shutting down');
    stop.abort(reason);
    // The job ends at once with its own stop, while the job in front still holds the line.
    await expect(job).rejects.toBe(reason);
    expect(started).toBe(1);
    front.open();
    await inFront;
    await tail.catch(() => {});
    expect(started).toBe(1);
    expect(w.rowWrites()).toBe(0);
    expect(w.puts).toEqual([]);
    expect(w.state.run).toMatchObject({ worker_failure_code: null, worker_result_at: null });
  });

  it('a GLB that fails validation ends the version as VALIDATION without asking Blender', async () => {
    const w = world();
    w.reviewObjects.set(BUILD_KEY, wrongSizeBuild);
    expect(await w.render()).toMatchObject({ status: 'WRITTEN', failureCode: 'VALIDATION', reason: 'SCALE_MISMATCH' });
    expect(w.deps.render).not.toHaveBeenCalled();
    expect(w.puts).toEqual([]);
    expect(w.state.version).toMatchObject({ status: 'FAILED', failure_code: 'VALIDATION', glb_key: null, renders: null });
    expect((w.state.version.validation as { issues: { code: string }[] }).issues.map((found) => found.code)).toEqual(['SCALE_MISMATCH']);
    expect(w.state.run.worker_failure_code).toBe('VALIDATION');
  });

  it('bytes that are not a GLB: VALIDATION', async () => {
    const w = world();
    w.reviewObjects.set(BUILD_KEY, Buffer.from('this is not glTF'));
    expect(await w.render()).toMatchObject({ status: 'WRITTEN', failureCode: 'VALIDATION', reason: 'GLB_INVALID' });
    expect(w.state.version).toMatchObject({ status: 'FAILED', failure_code: 'VALIDATION' });
    expect(w.deps.render).not.toHaveBeenCalled();
  });

  // Review M1: each of these is deterministic on the same bytes. Thrown on, it would cost both tries and their deadlines.
  it.each([
    ['normalizeGlb', 'GLB_NORMALISE_FAILED', () => vi.mocked(glb.normalizeGlb).mockRejectedValueOnce(new Error('accessor out of range'))],
    ['writeGlb', 'GLB_WRITE_FAILED', () => vi.mocked(glb.writeGlb).mockRejectedValueOnce(new Error('buffer view overlaps'))],
    ['inspectGlb', 'GLB_INSPECT_FAILED', () => vi.mocked(glb.inspectGlb).mockRejectedValueOnce(new Error('texture cannot be decoded'))],
    ['validateGlb', 'GLB_VALIDATE_FAILED', () => vi.mocked(glb.validateGlb).mockImplementationOnce(() => { throw new Error('report without bounds'); })],
  ])('a build that parses but makes %s throw ends the version as VALIDATION (%s), at once and without Blender', async (_name, code, arrange) => {
    const w = world();
    arrange();
    expect(await w.render()).toMatchObject({ status: 'WRITTEN', failureCode: 'VALIDATION', reason: code });
    expect(w.state.version).toMatchObject({ status: 'FAILED', failure_code: 'VALIDATION', glb_key: null });
    expect((w.state.version.validation as { issues: { code: string }[] }).issues).toEqual([{ code, params: {} }]);
    expect(w.state.run).toMatchObject({ worker_failure_code: 'VALIDATION', worker_result_at: 'now' });
    expect(w.deps.render).not.toHaveBeenCalled();
    expect(w.puts).toEqual([]);
    // The same build is fine once the step no longer throws: the verdict was the throw's, not a leftover of the test.
    const again = world();
    expect(await again.render()).toMatchObject({ status: 'WRITTEN' });
    expect(again.state.version.status).toBe('READY');
  });

  // Review M2: a build that is not there is the API's or storage's doing, never the model's.
  it('no build at all is not written as the model\'s fault: the try is given back, and the version stays RENDERING', async () => {
    const w = world();
    w.reviewObjects.delete(BUILD_KEY);
    expect(await w.render(1)).toMatchObject({ status: 'NO_RESULT', reason: 'BUILD_MISSING' });
    expect(w.rowWrites()).toBe(0);
    expect(w.state.version).toMatchObject({ status: 'RENDERING', failure_code: null });
    expect(w.state.run).toMatchObject({ worker_failure_code: null, worker_result_at: null });
    // The runner does not wait out the deadline: it is now.
    expect(w.givenBack()).toBe(1);
    expect(w.deadlinePassed()).toBe(true);
    // The second try finds the build (it was only late) and renders; had it still been missing, the round would end as WORKER_TIMEOUT.
    w.enqueueAgain();
    w.reviewObjects.set(BUILD_KEY, goodBuild);
    expect(await w.render(2)).toMatchObject({ status: 'WRITTEN' });
    const missing = world();
    missing.reviewObjects.delete(BUILD_KEY);
    missing.state.run.worker_tries = 2;
    expect(await missing.render(2)).toMatchObject({ status: 'NO_RESULT', reason: 'BUILD_MISSING' });
    expect(missing.deadlinePassed()).toBe(true);
    expect(missing.state.version.status).toBe('RENDERING');
  });

  it('a wrong bucket (any storage fault that is not "no such key") is thrown, never read as a missing build', async () => {
    const w = world();
    const noBucket = Object.assign(new Error('The specified bucket does not exist'), { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } });
    vi.mocked(w.deps.getBuild).mockRejectedValue(noBucket);
    await expect(w.render()).rejects.toBe(noBucket);
    expect(w.rowWrites()).toBe(0);
    expect(w.givenBack()).toBe(0);
    expect(w.state.version.status).toBe('RENDERING');
  });

  it('a build over the read cap and a product without a size are VALIDATION, each under its own reason', async () => {
    const big = world();
    vi.mocked(big.deps.getBuild).mockResolvedValue('TOO_LARGE');
    expect(await big.render()).toMatchObject({ status: 'WRITTEN', failureCode: 'VALIDATION', reason: 'BUILD_TOO_LARGE' });
    expect((big.state.version.validation as { issues: unknown[] }).issues).toEqual([{ code: 'BUILD_TOO_LARGE', params: {} }]);
    const sizeless = world();
    sizeless.state.product = { kind: 'OBJECT', width: 0.5, depth: null, height: 0.9 };
    expect(await sizeless.render()).toMatchObject({ status: 'WRITTEN', failureCode: 'VALIDATION', reason: 'DECLARED_SIZE_MISSING' });
    expect((sizeless.state.version.validation as { issues: unknown[] }).issues).toEqual([{ code: 'DECLARED_SIZE_MISSING', params: {} }]);
    expect(sizeless.reads).toEqual([]);
  });

  it('an over-size PNG is RENDER_FAILED, and none of the views is stored', async () => {
    const w = world();
    vi.mocked(w.deps.render).mockResolvedValue({ ...sixViews(), top_front: Buffer.alloc(1_572_865, 1) });
    expect(await w.render()).toMatchObject({ status: 'WRITTEN', failureCode: 'RENDER_FAILED', reason: 'RENDER_SIZE_top_front' });
    expect(w.puts).toEqual([]);
    expect(w.state.version).toMatchObject({ status: 'FAILED', failure_code: 'RENDER_FAILED', glb_key: null });
    // A view exactly at the cap passes.
    const atCap = world();
    vi.mocked(atCap.deps.render).mockResolvedValue({ ...sixViews(), top_front: Buffer.alloc(1_572_864, 1) });
    expect(await atCap.render()).toMatchObject({ status: 'WRITTEN' });
    expect(atCap.state.version.status).toBe('READY');
  });

  it('a missing view is RENDER_FAILED', async () => {
    const w = world();
    const views = sixViews() as Partial<Record<PhotoModelView, Buffer>>;
    delete views.left;
    vi.mocked(w.deps.render).mockResolvedValue(views as Record<PhotoModelView, Buffer>);
    expect(await w.render()).toMatchObject({ status: 'WRITTEN', failureCode: 'RENDER_FAILED' });
    expect(w.puts).toEqual([]);
  });

  it('Blender switched off is written at once: BLENDER_UNAVAILABLE on the run, the version stays RENDERING for the runner', async () => {
    const w = world();
    vi.mocked(w.deps.render).mockRejectedValue(new ConversionError('Blender is unavailable', 'BLENDER_UNAVAILABLE', false));
    expect(await w.render(1)).toMatchObject({ status: 'WRITTEN', failureCode: 'BLENDER_UNAVAILABLE', reason: 'BLENDER_OFF' });
    expect(w.state.run.worker_failure_code).toBe('BLENDER_UNAVAILABLE');
    expect(w.state.version).toMatchObject({ status: 'RENDERING', failure_code: null });
    expect(w.puts).toEqual([]);
  });

  it.each([
    ['the runner is gone', () => new BlenderInfrastructureError('runner socket closed')],
    ['the binary cannot be started', () => Object.assign(new Error('spawn blender ENOENT'), { code: 'ENOENT' })],
    ['the disk is full', () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })],
  ])('%s: the first try is given back without a verdict; the last try writes BLENDER_UNAVAILABLE', async (_name, error) => {
    const w = world();
    vi.mocked(w.deps.render).mockRejectedValue(error());
    expect(w.deadlinePassed()).toBe(false);
    expect(await w.render(1)).toMatchObject({ status: 'NO_RESULT', reason: 'BLENDER_PLUMBING' });
    expect(w.rowWrites()).toBe(0);
    expect(w.state.run).toMatchObject({ worker_failure_code: null, worker_result_at: null, worker_tries: 1 });
    // Review M3: the run does not idle for the rest of its 1500 s. The wait's deadline is now, so the runner's next
    // tick sends the job again.
    expect(w.givenBack()).toBe(1);
    expect(w.deadlinePassed()).toBe(true);
    w.enqueueAgain();
    expect(w.deadlinePassed()).toBe(false);
    expect(await w.render(2)).toMatchObject({ status: 'WRITTEN', failureCode: 'BLENDER_UNAVAILABLE', reason: 'BLENDER_PLUMBING_LAST_TRY' });
    expect(w.state.run.worker_failure_code).toBe('BLENDER_UNAVAILABLE');
    expect(w.state.version).toMatchObject({ status: 'RENDERING', failure_code: null });
    expect(w.puts).toEqual([]);
  });

  it('Blender\'s own verdict is RENDER_FAILED and ends the version', async () => {
    const w = world();
    vi.mocked(w.deps.render).mockRejectedValue(new Error('Command failed: blender exited with code 1'));
    expect(await w.render()).toMatchObject({ status: 'WRITTEN', failureCode: 'RENDER_FAILED' });
    expect(w.state.version).toMatchObject({ status: 'FAILED', failure_code: 'RENDER_FAILED' });
  });

  it('Blender\'s time limit is not a verdict: nothing is written and the try stays open', async () => {
    const w = world();
    vi.mocked(w.deps.render).mockRejectedValue(Object.assign(new Error('Command failed: blender timed out after 480 s'), { killed: true }));
    expect(await w.render()).toMatchObject({ status: 'NO_RESULT', reason: 'BLENDER_TIME_LIMIT' });
    expect(w.deadlinePassed()).toBe(true);
    // On the last try too: the try is given back, so the runner ends the round as WORKER_TIMEOUT at its next tick, and
    // enrolment is not paused.
    w.enqueueAgain();
    expect(await w.render(2)).toMatchObject({ status: 'NO_RESULT', reason: 'BLENDER_TIME_LIMIT' });
    expect(w.deadlinePassed()).toBe(true);
    expect(w.givenBack()).toBe(2);
    expect(w.rowWrites()).toBe(0);
    expect(w.state.run).toMatchObject({ worker_failure_code: null, worker_result_at: null });
    expect(w.state.version.status).toBe('RENDERING');
  });

  it('the caller\'s stop during the render is thrown on, never written as the model\'s fault', async () => {
    const w = world();
    const stop = new AbortController();
    const reason = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    vi.mocked(w.deps.render).mockImplementation((_glb, _size, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      stop.abort(reason);
    }));
    await expect(w.render(1, stop.signal)).rejects.toBe(reason);
    expect(w.rowWrites()).toBe(0);
  });

  it('a storage fault during the uploads is thrown for the queue to retry; nothing is written or deleted', async () => {
    const w = world();
    w.hooks.beforePut = (_key, index) => { if (index === 3) throw new Error('S3 503'); };
    await expect(w.render()).rejects.toThrow('S3 503');
    expect(w.puts).toHaveLength(3);
    expect(w.rowWrites()).toBe(0);
    // The redelivery stores the same names and then writes.
    w.hooks.beforePut = undefined;
    expect(await w.render()).toMatchObject({ status: 'WRITTEN' });
    expect([...w.reviewObjects.keys()]).toHaveLength(8);
  });

  it('a database fault at the write is thrown; the redelivery writes the same keys', async () => {
    const w = world();
    let failed = false;
    w.hooks.dbFault = (text) => { if (text === RECORD_RENDER_RESULT_SQL && !failed) { failed = true; return new Error('connection reset'); } return undefined; };
    await expect(w.render()).rejects.toThrow('connection reset');
    expect(w.state.version.status).toBe('RENDERING');
    const before = [...w.reviewObjects.keys()].sort();
    expect(await w.render()).toMatchObject({ status: 'WRITTEN' });
    expect([...w.reviewObjects.keys()].sort()).toEqual(before);
  });

  it('a failure code is written under the same guard: refused once the run no longer waits', async () => {
    const w = world();
    w.reviewObjects.set(BUILD_KEY, wrongSizeBuild);
    vi.mocked(w.deps.getBuild).mockImplementation(async () => { w.cancel(); return wrongSizeBuild; });
    expect(await w.render()).toMatchObject({ status: 'REFUSED', failureCode: 'VALIDATION' });
    expect(w.state.version).toMatchObject({ status: 'RENDERING', failure_code: null });
    expect(w.state.run.worker_failure_code).toBeNull();
  });

  it.each([
    ['another try', (w: ReturnType<typeof world>) => { w.state.run.worker_tries = 2; }],
    ['a run that is no longer waiting', (w: ReturnType<typeof world>) => { w.state.run.status = 'RUNNING'; }],
    ['a run at another step', (w: ReturnType<typeof world>) => { w.state.run.step = 'SCAN_MEASURE'; }],
    ['a version that is already rendered', (w: ReturnType<typeof world>) => { w.state.version.status = 'READY'; }],
    ['a version of an earlier round', (w: ReturnType<typeof world>) => { w.state.run.round_id = 'round-2'; }],
    ['a run without a round', (w: ReturnType<typeof world>) => { w.state.run.round_id = null; }],
    ['a result that is already there', (w: ReturnType<typeof world>) => { w.state.run.worker_result_at = 'earlier'; }],
  ])('does nothing for %s', async (_name, change) => {
    const w = world();
    change(w);
    expect(await w.render(1)).toMatchObject({ status: 'STALE' });
    expect(w.reads).toEqual([]);
    expect(w.statements).toEqual([RENDER_TARGET_SQL]);
  });

  it('refuses a payload that is not exactly ids and a try, without touching anything', async () => {
    const w = world();
    for (const payload of [
      { type: 'photo-model-render', versionId: VERSION, tries: 1, glbKey: BUILD_KEY },
      { type: 'photo-model-render', versionId: 'x', tries: 1 },
      { type: 'photo-model-render', versionId: VERSION },
      { type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 1, rawObjectKey: 'evidence/a/00.jpg' },
      // The scan job names its wait (review minor 3); without it, or with one that is not base 36, it is not a job.
      { type: 'photo-model-scan', runId: RUN, tries: 1 },
      { type: 'photo-model-scan', runId: RUN, wait: 'A:1', tries: 1 },
      null,
    ]) {
      expect(await handlePhotoModelJob(payload, log, w.deps)).toMatchObject({ status: 'STALE', reason: 'PAYLOAD_INVALID' });
    }
    expect(w.statements).toEqual([]);
    expect(w.reads).toEqual([]);
  });

  it('an unknown version id does nothing', async () => {
    const w = world();
    expect(await handlePhotoModelJob({ type: 'photo-model-render', versionId: RUN, tries: 1 }, log, w.deps)).toMatchObject({ status: 'STALE' });
    expect(w.reads).toEqual([]);
  });
});

describe('photo-model-scan', () => {
  it('measures the run\'s scan from its raw upload and writes the measure once', async () => {
    const w = world('SCAN_MEASURE');
    expect(await w.scan()).toMatchObject({ status: 'WRITTEN' });
    // The one object it read: the scan asset's raw upload. Nothing from the review bucket; nothing is stored.
    expect(w.reads).toEqual([`asset:${RAW_KEY}`]);
    expect(w.puts).toEqual([]);
    const stored = w.state.run.scan_measure as { schemaVersion: number; scanAssetId: string; sourceFormat: string; inputSha256: string; measure: { size: { verdict: string }; slices: unknown[] } };
    expect(stored).toMatchObject({ schemaVersion: 1, scanAssetId: ASSET, sourceFormat: 'GLB', inputSha256: sha(goodBuild) });
    expect(stored.measure.size.verdict).toBe('MATCH');
    expect(stored.measure.slices).toHaveLength(11);
    expect(w.state.run).toMatchObject({ worker_failure_code: null, worker_result_at: 'now' });
    // The job's signal goes with it, down to the converter (review minor 1).
    expect(w.deps.measure).toHaveBeenCalledWith(goodBuild, 'GLB', declared, { signal: expect.any(AbortSignal) });
  });

  it('plan rule 21: neither the measure nor the validation report the worker stores holds a "score" key, and one would be refused', async () => {
    const scanned = world('SCAN_MEASURE');
    await scanned.scan();
    expect(scanned.state.run.scan_measure).not.toBeNull();
    expect(hasScoreKey(scanned.state.run.scan_measure)).toBe(false);
    const rendered = world();
    await rendered.render();
    expect(hasScoreKey(rendered.state.version.validation)).toBe(false);
    expect(hasScoreKey(rendered.state.version.renders)).toBe(false);
    const failed = world();
    failed.reviewObjects.set(BUILD_KEY, wrongSizeBuild);
    await failed.render();
    expect(hasScoreKey(failed.state.version.validation)).toBe(false);
    // The walk itself, as the API's stores do it: any depth, any case.
    expect(hasScoreKey({ a: [{ b: { Score: 1 } }] })).toBe(true);
    expect(hasScoreKey({ symmetry: 0.9, scores: 1, underscore: 2 })).toBe(false);
    // A measure with one never reaches the row.
    const bad = world('SCAN_MEASURE');
    vi.mocked(bad.deps.measure).mockResolvedValue({ ok: true, measure: { alignment: { score: 0.9 } } as never });
    await expect(bad.scan()).rejects.toThrow('score');
    expect(bad.rowWrites()).toBe(0);
    expect(bad.state.run.scan_measure).toBeNull();
  });

  it('the converter is given the job\'s signal, so a conversion leaves Blender\'s line when the row deadline comes', async () => {
    const w = world('SCAN_MEASURE');
    w.state.run.deadline_ms = 40;
    let seen: AbortSignal | undefined;
    vi.mocked(w.deps.measure).mockImplementation((_raw, _format, _declared, options) => { seen = options.signal; return new Promise(() => {}); });
    expect(await w.scan()).toMatchObject({ status: 'NO_RESULT', reason: 'DEADLINE' });
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen!.aborted).toBe(true);
  });

  it('uses the slice heights the runner left on the row, and ignores a list that is not one', async () => {
    const w = world('SCAN_MEASURE');
    w.state.run.work = { scanSliceHeights: [0.1, 0.2, 0.3] };
    await w.scan();
    expect(w.deps.measure).toHaveBeenCalledWith(goodBuild, 'GLB', declared, { sliceHeights: [0.1, 0.2, 0.3], signal: expect.any(AbortSignal) });
    expect((w.state.run.scan_measure as { measure: { slices: { y: number }[] } }).measure.slices.map((slice) => slice.y)).toEqual([100, 200, 300]);
    for (const bad of [[0.1, 'x'], [], [0.1, -1], [9], 'all', { a: 1 }]) {
      const other = world('SCAN_MEASURE');
      other.state.run.work = { scanSliceHeights: bad };
      await other.scan();
      expect(other.deps.measure).toHaveBeenCalledWith(goodBuild, 'GLB', declared, { signal: expect.any(AbortSignal) });
    }
  });

  it('a doubled delivery writes once', async () => {
    const w = world('SCAN_MEASURE');
    await w.scan();
    const first = w.state.run.scan_measure;
    expect(await w.scan()).toMatchObject({ status: 'STALE' });
    expect(w.rowWrites()).toBe(1);
    expect(w.state.run.scan_measure).toBe(first);
    // Two at once: the second write is refused.
    const twice = world('SCAN_MEASURE');
    const hold = gate();
    vi.mocked(twice.deps.measure).mockImplementation(async (...args) => { await hold.wait; return measureRawScan(...args); });
    const both = [twice.scan(), twice.scan()];
    await vi.waitFor(() => expect(twice.deps.measure).toHaveBeenCalledTimes(2));
    hold.open();
    expect((await Promise.all(both)).map((result) => result.status).sort()).toEqual(['REFUSED', 'WRITTEN']);
  });

  it('a late result after the runner has sent the job again is refused', async () => {
    const w = world('SCAN_MEASURE');
    vi.mocked(w.deps.measure).mockImplementation(async (...args) => { w.enqueueAgain(); return measureRawScan(...args); });
    expect(await w.scan(1)).toMatchObject({ status: 'REFUSED' });
    expect(w.state.run).toMatchObject({ scan_measure: null, worker_result_at: null, worker_tries: 2 });
  });

  it('a cancelled run gets no measure', async () => {
    const w = world('SCAN_MEASURE');
    vi.mocked(w.deps.measure).mockImplementation(async (...args) => { w.cancel(); return measureRawScan(...args); });
    expect(await w.scan()).toMatchObject({ status: 'REFUSED' });
    expect(w.state.run.scan_measure).toBeNull();
  });

  it.each([
    ['SCAN_UNREADABLE', 'the file does not convert'],
    ['BLENDER_UNAVAILABLE', 'Blender is switched off'],
  ] as const)('writes %s when the measurement says %s', async (code, message) => {
    const w = world('SCAN_MEASURE');
    vi.mocked(w.deps.measure).mockResolvedValue({ ok: false, code, message });
    expect(await w.scan()).toMatchObject({ status: 'WRITTEN', failureCode: code });
    expect(w.state.run).toMatchObject({ scan_measure: null, worker_failure_code: code, worker_result_at: 'now' });
  });

  it('a scan file that does not parse is SCAN_UNREADABLE (the real measurement)', async () => {
    const w = world('SCAN_MEASURE');
    w.assetObjects.set(RAW_KEY, Buffer.from('not a model'));
    expect(await w.scan()).toMatchObject({ status: 'WRITTEN', failureCode: 'SCAN_UNREADABLE' });
  });

  it('Blender plumbing gives the first try back at once and lets the run go on unmeasured on the last', async () => {
    const first = world('SCAN_MEASURE');
    vi.mocked(first.deps.measure).mockRejectedValue(new BlenderInfrastructureError('runner socket closed'));
    expect(await first.scan(1)).toMatchObject({ status: 'NO_RESULT', reason: 'BLENDER_PLUMBING' });
    expect(first.rowWrites()).toBe(0);
    expect(first.givenBack()).toBe(1);
    expect(first.deadlinePassed()).toBe(true);
    expect(first.state.run).toMatchObject({ worker_failure_code: null, worker_result_at: null });

    const last = world('SCAN_MEASURE');
    last.state.run.worker_tries = 2;
    vi.mocked(last.deps.measure).mockRejectedValue(Object.assign(new ConversionError('USDZ could not be converted', 'USDZ_SOURCE_CONVERSION'), { plumbing: 'TIMEOUT' as const }));
    expect(await last.scan(2)).toMatchObject({ status: 'WRITTEN', failureCode: 'BLENDER_UNAVAILABLE' });
    expect(last.state.run.worker_failure_code).toBe('BLENDER_UNAVAILABLE');

    // An error that is not Blender's is thrown on the last try too: it says nothing about the scan or about Blender.
    const bug = world('SCAN_MEASURE');
    bug.state.run.worker_tries = 2;
    vi.mocked(bug.deps.measure).mockRejectedValue(new Error('disk full'));
    await expect(bug.scan(2)).rejects.toThrow('disk full');
    expect(bug.rowWrites()).toBe(0);
    expect(bug.givenBack()).toBe(0);
  });

  // Review M2, the scan side: a raw file that is not there is not the scan's fault.
  it('a raw file that is gone is not written as unreadable: the try is given back; a wrong bucket is thrown', async () => {
    const w = world('SCAN_MEASURE');
    w.assetObjects.delete(RAW_KEY);
    expect(await w.scan(1)).toMatchObject({ status: 'NO_RESULT', reason: 'SCAN_FILE_MISSING' });
    expect(w.reads).toEqual([`asset:${RAW_KEY}`]);
    expect(w.rowWrites()).toBe(0);
    expect(w.state.run).toMatchObject({ scan_measure: null, worker_failure_code: null, worker_result_at: null });
    expect(w.deadlinePassed()).toBe(true);
    expect(w.deps.measure).not.toHaveBeenCalled();

    const wrong = world('SCAN_MEASURE');
    const noBucket = Object.assign(new Error('The specified bucket does not exist'), { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } });
    vi.mocked(wrong.deps.getScanRaw).mockRejectedValue(noBucket);
    await expect(wrong.scan()).rejects.toBe(noBucket);
    expect(wrong.rowWrites()).toBe(0);
    expect(wrong.givenBack()).toBe(0);
  });

  it('the row deadline during the measurement leaves the try open; the caller\'s stop is thrown on', async () => {
    const w = world('SCAN_MEASURE');
    w.state.run.deadline_ms = 30;
    vi.mocked(w.deps.measure).mockImplementation(() => new Promise(() => {}));
    expect(await w.scan()).toMatchObject({ status: 'NO_RESULT', reason: 'DEADLINE' });
    expect(w.rowWrites()).toBe(0);

    const stopped = world('SCAN_MEASURE');
    const stop = new AbortController();
    const reason = new Error('shutting down');
    vi.mocked(stopped.deps.measure).mockImplementation(() => { stop.abort(reason); return new Promise(() => {}); });
    await expect(stopped.scan(1, stop.signal)).rejects.toBe(reason);
    expect(stopped.rowWrites()).toBe(0);
  });

  it.each([
    ['the run names no scan of its own product', (w: ReturnType<typeof world>) => { w.state.asset = null; }, 'SCAN_ASSET_UNUSABLE', 0],
    ['the product was deleted', (w: ReturnType<typeof world>) => { w.state.product!.deleted = true; }, 'PRODUCT_DELETED', 0],
    // Review minor 7: only the shape of a raw upload of THIS product is read.
    ['the row points at another product\'s raw upload', (w: ReturnType<typeof world>) => { w.state.asset!.raw_object_key = 'products/other/raw/mh2k7x1a-0123456789ab.glb'; }, 'SCAN_KEY_REFUSED', 0],
    ['the row points at the product\'s published model', (w: ReturnType<typeof world>) => { w.state.asset!.raw_object_key = `products/${PRODUCT}/assets/a.0123456789ab.glb`; }, 'SCAN_KEY_REFUSED', 0],
    ['the row points outside the raw folder by a path', (w: ReturnType<typeof world>) => { w.state.asset!.raw_object_key = `products/${PRODUCT}/raw/../../../evidence/set/00.jpg`; }, 'SCAN_KEY_REFUSED', 0],
    ['the row points at a file that is not a model', (w: ReturnType<typeof world>) => { w.state.asset!.raw_object_key = `products/${PRODUCT}/raw/mh2k7x1a-0123456789ab.jpg`; }, 'SCAN_KEY_REFUSED', 0],
    ['the asset is not a vendor scan', (w: ReturnType<typeof world>) => { w.state.asset!.tier = 'TIER1_TEAM'; }, 'SCAN_ASSET_UNUSABLE', 0],
    ['the asset is a repair child', (w: ReturnType<typeof world>) => { w.state.asset!.repair_source_asset_id = 'root'; }, 'SCAN_ASSET_UNUSABLE', 0],
    ['the asset was generated', (w: ReturnType<typeof world>) => { w.state.asset!.source_format = 'GENERATED'; }, 'SCAN_ASSET_UNUSABLE', 0],
    ['the row points at evidence', (w: ReturnType<typeof world>) => { w.state.asset!.raw_object_key = 'evidence/set/00.jpg'; }, 'SCAN_KEY_REFUSED', 0],
    ['the row points into the review bucket\'s keys', (w: ReturnType<typeof world>) => { w.state.asset!.raw_object_key = BUILD_KEY; }, 'SCAN_KEY_REFUSED', 0],
    ['the product has no size', (w: ReturnType<typeof world>) => { w.state.product = { kind: 'OBJECT', width: null, depth: 1, height: 1 }; }, 'DECLARED_SIZE_MISSING', 0],
    ['the product is gone', (w: ReturnType<typeof world>) => { w.state.product = null; }, 'DECLARED_SIZE_MISSING', 0],
  ])('when %s the run goes on unmeasured (SCAN_UNREADABLE)', async (_name, change, reason, reads) => {
    const w = world('SCAN_MEASURE');
    change(w);
    expect(await w.scan()).toMatchObject({ status: 'WRITTEN', failureCode: 'SCAN_UNREADABLE', reason });
    expect(w.reads).toHaveLength(reads);
    expect(w.deps.measure).not.toHaveBeenCalled();
    expect(w.state.run).toMatchObject({ scan_measure: null, worker_failure_code: 'SCAN_UNREADABLE' });
  });

  it('an over-size raw file is not measured', async () => {
    const w = world('SCAN_MEASURE');
    vi.mocked(w.deps.getScanRaw).mockResolvedValue('TOO_LARGE');
    expect(await w.scan()).toMatchObject({ status: 'WRITTEN', failureCode: 'SCAN_UNREADABLE', reason: 'SCAN_FILE_TOO_LARGE' });
  });

  it.each([
    ['another try', (w: ReturnType<typeof world>) => { w.state.run.worker_tries = 2; }],
    ['a run at the render step', (w: ReturnType<typeof world>) => { w.state.run.step = 'RENDER'; }],
    ['an ended run', (w: ReturnType<typeof world>) => { w.state.run.status = 'FAILED'; }],
    ['a result that is already there', (w: ReturnType<typeof world>) => { w.state.run.worker_result_at = 'earlier'; }],
  ])('does nothing for %s', async (_name, change) => {
    const w = world('SCAN_MEASURE');
    change(w);
    expect(await w.scan(1)).toMatchObject({ status: 'STALE' });
    expect(w.reads).toEqual([]);
    expect(w.statements).toEqual([SCAN_TARGET_SQL]);
  });

  it('a storage fault is thrown for the queue to retry', async () => {
    const w = world('SCAN_MEASURE');
    vi.mocked(w.deps.getScanRaw).mockRejectedValue(new Error('S3 503'));
    await expect(w.scan()).rejects.toThrow('S3 503');
    expect(w.rowWrites()).toBe(0);
  });

  it('the allow-list of a raw upload\'s key: what the upload routes make, for this product, and nothing else', () => {
    for (const extension of ['glb', 'gltf', 'obj', 'fbx', 'usdz']) expect(isScanRawKey(`products/p-1/raw/mh2k7x1a-0123456789ab.${extension}`, 'p-1')).toBe(true);
    for (const key of ['products/p-1/raw/scan.glb', 'products/p-1/raw/mh2k7x1a-0123456789ab.GLB', 'products/p-1/raw/a/mh2k7x1a-0123456789ab.glb',
      'products/p-2/raw/mh2k7x1a-0123456789ab.glb', '/products/p-1/raw/mh2k7x1a-0123456789ab.glb', 'evidence/p-1/00.jpg', BUILD_KEY, '', null, 7]) {
      expect(isScanRawKey(key, 'p-1'), String(key)).toBe(false);
    }
    // A product id that could carry a path is no product id.
    expect(isScanRawKey('products/../raw/mh2k7x1a-0123456789ab.glb', '..')).toBe(false);
    expect(isScanRawKey('products/p-1/raw/mh2k7x1a-0123456789ab.glb', null)).toBe(false);
  });
});

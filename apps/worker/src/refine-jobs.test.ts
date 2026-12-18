/** OC-11 slice 2a: the worker's refine jobs with their store, storage and Blender mocked (no database, no bucket, no Blender). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256, VIEWS } from './repair/contracts.js';
const mocks = vi.hoisted(() => ({
  refineWork: vi.fn(), recordApplyResult: vi.fn(), finishRefine: vi.fn(), acceptedApplySteps: vi.fn(), startRefineRun: vi.fn(),
  startRefineJob: vi.fn(), expireRefineJob: vi.fn(), REFINE_JOB_LEASE_MARGIN_MS: 300_000,
  getObject: vi.fn(), getRefineObject: vi.fn(), putObject: vi.fn(), putRefineObject: vi.fn(), putReviewObject: vi.fn(),
  applyRefineT1: vi.fn(), renderCandidate: vi.fn(), turnSideDown: vi.fn(), turnBack: vi.fn(),
  readGlb: vi.fn(), writeGlb: vi.fn(), normalizeGlb: vi.fn(), inspectGlb: vi.fn(), validateGlb: vi.fn(), computeBounds: vi.fn(), computeHeightMap: vi.fn(),
  buildMobileDerivative: vi.fn(), glbToUsdz: vi.fn(), analyseScanV2: vi.fn(), repairScanV2: vi.fn(), renderScan: vi.fn(),
  config: { BLENDER_MODE: 'local', REPAIR_TASK_TIMEOUT_MS: 900_000, SCAN_REFINE_DEADLINE_MINUTES: 20, ASSET_MAX_TRIANGLES: 50000,
    ASSET_MAX_FILE_BYTES: 5242880, ASSET_MAX_TEXTURE_PX: 2048, MOBILE_MAX_TRIANGLES: 25000, MOBILE_MAX_TEXTURE_PX: 1024 },
}));
vi.mock('./config.js', () => ({ config: mocks.config }));
vi.mock('./refine-store.js', () => mocks);
vi.mock('./storage.js', () => mocks);
vi.mock('./glb.js', () => mocks);
vi.mock('./repair/refine.js', () => mocks);
vi.mock('./repair/analyse.js', () => ({ analyseScanV2: mocks.analyseScanV2 }));
vi.mock('./repair/repair.js', () => ({ repairScanV2: mocks.repairScanV2 }));
vi.mock('./repair/render.js', () => ({ renderScan: mocks.renderScan }));
vi.mock('./convert.js', () => ({
  ConversionError: class extends Error { code: string; constructor(message: string, code = 'CONVERSION_FAILED') { super(message); this.code = code; } },
  glbToUsdz: mocks.glbToUsdz, fullGlbObjectKey: (id: string) => `full/${id}`, mobileGlbObjectKey: (id: string) => `mobile/${id}`, usdzObjectKey: (id: string) => `usdz/${id}`,
}));
import { handleRefineJob, refineRawCode, unfixedFindings } from './refine-jobs.js';

const RUN = '11111111-2222-4333-8444-555555555555';
const NONCE = '11111111-2222-4333-8444-666666666666';
const CHILD = 'child-1';
const root = Buffer.from('root');
const c0 = Buffer.from('c0');
const c1 = Buffer.from('c1');
const frame = { min: [-0.25, 0, -0.25], max: [0.25, 0.5, 0.25], width: 0.5, depth: 0.5, height: 0.5 };
const renders = (glb: Buffer) => ({ schemaVersion: 1, glb: { objectKey: `review/refine/${CHILD}/${sha256(glb)}.glb`, sha256: sha256(glb), bytes: glb.length }, frame, size: 512,
  entries: VIEWS.map((view) => ({ view, objectKey: `review/refine/${CHILD}/${'a'.repeat(64)}-${view}.png`, sha256: 'a'.repeat(64), width: 512, height: 512, contentType: 'image/png' })) });
const plan = { version: 'plan-v1', tier: 'T1', ops: [{ id: 'o1', op: 'close_hole', findingId: 'f1', code: 'HOLE', part: 'BACK', action: 'CLOSE_OPENING', frames: [2],
  regions: [{ view: 'front', box: [0.4, 0.4, 0.6, 0.6] }] }] };
const work = (change: Record<string, unknown> = {}, steps: unknown[] = []) => ({
  run: { id: RUN, root_asset_id: 'root-1', child_asset_id: CHILD, product_id: 'product', status: 'WORKER', mode: 'ENFORCED', end_reason: 'NOTHING_TO_FIX',
    root_sha256: sha256(root), base_sha256: sha256(c0), accepted_sha256: sha256(c0), final_sha256: sha256(c0), step: 2, worker_kind: 'APPLY', worker_nonce: NONCE,
    child_status: 'CONVERTING', child_metadata: { declared: { width: 0.5, depth: 0.5, height: 0.5 }, normalizedInputKey: 'immutable/root' }, ...change },
  steps: [{ n: 0, kind: 'PREPARE', in_sha256: sha256(root), out_sha256: sha256(c0), renders: renders(c0), result: { closedSide: 'back' }, verdict: 'ACCEPTED' }, ...steps],
});
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const metrics = { schemaVersion: 1, kind: 'refine-t1', operations: [{ id: 'o1', op: 'close_hole', status: 'APPLIED', code: null, targets: [], addedFaces: 20, removedFaces: 0, addedArea: 0.01, removedArea: 0 }],
  before: { faces: 100, boundaryEdges: 8, nonManifoldEdges: 0, components: 1, surfaceArea: 1.5 }, after: { faces: 120, boundaryEdges: 0, nonManifoldEdges: 0, components: 1, surfaceArea: 1.51 },
  sourceFaces: { before: 100, removed: 0, after: 100 } };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.config.BLENDER_MODE = 'local';
  mocks.recordApplyResult.mockResolvedValue(true);
  mocks.finishRefine.mockResolvedValue('FINISHED');
  mocks.startRefineJob.mockResolvedValue(true);
  mocks.expireRefineJob.mockResolvedValue(undefined);
  mocks.acceptedApplySteps.mockResolvedValue([]);
  mocks.getRefineObject.mockImplementation(async (key: string) => (key.includes(sha256(c0)) ? c0 : key.includes(sha256(c1)) ? c1 : 'MISSING'));
  mocks.readGlb.mockResolvedValue({}); mocks.normalizeGlb.mockResolvedValue({}); mocks.writeGlb.mockResolvedValue(c1);
  mocks.computeBounds.mockReturnValue({ min: frame.min, max: frame.max });
  mocks.inspectGlb.mockResolvedValue({ size: { width: 0.5, depth: 0.5, height: 0.5 }, triangleCount: 120 });
  mocks.validateGlb.mockReturnValue([]);
  mocks.applyRefineT1.mockResolvedValue({ glb: Buffer.from('raw-out'), metrics });
  mocks.renderCandidate.mockResolvedValue(Object.fromEntries(VIEWS.map((v) => [v, Buffer.from(`png-${v}`)])));
});

describe('refine-apply', () => {
  const steps = [{ n: 1, kind: 'INSPECT' }, { n: 2, kind: 'APPLY', in_sha256: sha256(c0), plan }];
  it('applies the plan to the accepted candidate in the frame its views were made in; stores the candidate; hands the run back', async () => {
    mocks.refineWork.mockResolvedValue(work({}, steps));
    await handleRefineJob({ type: 'refine-apply', runId: RUN, nonce: NONCE }, log as never);
    expect(mocks.refineWork).toHaveBeenCalledWith(RUN, NONCE, 'APPLY');
    expect(mocks.applyRefineT1).toHaveBeenCalledWith(c0, [{ id: 'o1', op: 'close_hole', regions: plan.ops[0]!.regions }], frame, 'back', expect.any(AbortSignal));
    expect(mocks.putRefineObject).toHaveBeenCalledWith(`review/refine/${CHILD}/${sha256(c1)}.glb`, c1, 'model/gltf-binary', expect.any(AbortSignal));
    const [runId, nonce, n, outcome] = mocks.recordApplyResult.mock.calls[0]!;
    expect([runId, nonce, n]).toEqual([RUN, NONCE, 2]);
    expect(outcome).toMatchObject({ outSha256: sha256(c1), rejectCode: null, renders: { size: 512 } });
    expect(outcome.result.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
  });
  it.each([
    ['a plan that does not parse', [{ n: 2, kind: 'APPLY', in_sha256: sha256(c0), plan: { ...plan, version: 'plan-v9' } }], {}, 'PLAN_INVALID'],
    ['a step of another candidate', [{ n: 2, kind: 'APPLY', in_sha256: sha256(c1), plan }], {}, 'STEP_MISMATCH'],
    ['Blender off', steps, { blender: 'off' }, 'BLENDER_UNAVAILABLE'],
  ])('%s: recorded without a candidate', async (_name, stepList, options, code) => {
    if ((options as { blender?: string }).blender) mocks.config.BLENDER_MODE = 'off';
    mocks.refineWork.mockResolvedValue(work({}, stepList));
    await handleRefineJob({ type: 'refine-apply', runId: RUN, nonce: NONCE }, log as never);
    expect(mocks.applyRefineT1).not.toHaveBeenCalled();
    expect(mocks.recordApplyResult.mock.calls[0]![3]).toMatchObject({ outSha256: null, rejectCode: code });
  });
  it('nothing applied, or a step check failing: no candidate', async () => {
    mocks.refineWork.mockResolvedValue(work({}, steps));
    mocks.applyRefineT1.mockResolvedValueOnce({ glb: Buffer.from('raw-out'), metrics: { ...metrics, operations: [{ ...metrics.operations[0], status: 'REFUSED', code: 'NO_TARGET' }] } });
    await handleRefineJob({ type: 'refine-apply', runId: RUN, nonce: NONCE }, log as never);
    expect(mocks.recordApplyResult.mock.calls[0]![3]).toMatchObject({ outSha256: null, rejectCode: 'NOTHING_APPLIED' });
    mocks.validateGlb.mockReturnValue([{ code: 'TRIANGLES_OVER_BUDGET', message: '' }]);
    await handleRefineJob({ type: 'refine-apply', runId: RUN, nonce: NONCE }, log as never);
    expect(mocks.recordApplyResult.mock.calls[1]![3]).toMatchObject({ outSha256: null, rejectCode: 'CHECKS_FAILED' });
    expect(mocks.putRefineObject).not.toHaveBeenCalled();
  });
  it('a job the run no longer waits for changes nothing', async () => {
    mocks.refineWork.mockResolvedValue(null);
    await handleRefineJob({ type: 'refine-apply', runId: RUN, nonce: NONCE }, log as never);
    expect(mocks.recordApplyResult).not.toHaveBeenCalled();
    expect(mocks.applyRefineT1).not.toHaveBeenCalled();
  });
  it('a payload that does not parse is refused', async () => {
    expect(await handleRefineJob({ type: 'refine-apply', runId: 'x', nonce: NONCE }, log as never)).toEqual({ status: 'REFUSED' });
    expect(mocks.refineWork).not.toHaveBeenCalled();
  });
  it('the lost-job clock starts when the job starts: its lease is this worker\'s task timeout plus the margin', async () => {
    mocks.refineWork.mockResolvedValue(work({}, steps));
    await handleRefineJob({ type: 'refine-apply', runId: RUN, nonce: NONCE }, log as never);
    expect(mocks.startRefineJob).toHaveBeenCalledWith(RUN, NONCE, 900_000 + 300_000);
    expect(mocks.startRefineJob.mock.invocationCallOrder[0]).toBeLessThan(mocks.refineWork.mock.invocationCallOrder[0]!);
    expect(mocks.expireRefineJob).not.toHaveBeenCalled();
  });
  it('a job whose nonce is no longer waited for does nothing; a job that throws ends its lease at once', async () => {
    mocks.startRefineJob.mockResolvedValueOnce(false);
    expect(await handleRefineJob({ type: 'refine-apply', runId: RUN, nonce: NONCE }, log as never)).toEqual({ status: 'DONE' });
    expect(mocks.refineWork).not.toHaveBeenCalled();
    mocks.refineWork.mockRejectedValueOnce(new Error('database gone'));
    await expect(handleRefineJob({ type: 'refine-apply', runId: RUN, nonce: NONCE }, log as never)).rejects.toThrow('database gone');
    expect(mocks.expireRefineJob).toHaveBeenCalledWith(RUN, NONCE);
  });
});

describe('refine-finalise', () => {
  it('nothing changed: the child is REJECTED with a REFINE_* code and the raw state; nothing is uploaded', async () => {
    mocks.refineWork.mockResolvedValue(work({ worker_kind: 'FINALISE', final_sha256: sha256(root), end_reason: 'AI_OFF' }));
    await handleRefineJob({ type: 'refine-finalise', runId: RUN, nonce: NONCE }, log as never);
    const [runId, nonce, update, metadata, reason] = mocks.finishRefine.mock.calls[0]!;
    expect([runId, nonce, reason]).toEqual([RUN, NONCE, 'AI_OFF']);
    expect(update).toMatchObject({ status: 'REJECTED', rejectionReason: expect.stringContaining('REFINE_AI_OFF') });
    expect(metadata).toMatchObject({ state: 'REJECTED', rejectionCode: 'REFINE_AI_OFF', refine: { state: 'RAW', reason: 'AI_OFF', ops: [] } });
    expect(mocks.putObject).not.toHaveBeenCalled();
  });
  it('E (2026-11-26): the faults the last look named that nothing fixed are kept with the raw state (codes only)', async () => {
    const planning = { version: 'planning-v1', tier: null, planned: [], refused: [{ findingId: 'f1', reason: 'ALREADY_TRIED' }, { findingId: 'f2', reason: 'LOW_CONFIDENCE' }] };
    mocks.refineWork.mockResolvedValue(work({ worker_kind: 'FINALISE', final_sha256: sha256(root), end_reason: 'NOTHING_TO_FIX' }, [
      { n: 1, kind: 'INSPECT', in_sha256: sha256(c0), out_sha256: null, plan: planning, verdict: 'NONE' },
      { n: 2, kind: 'APPLY', in_sha256: sha256(c0), out_sha256: null, plan, verdict: 'REJECTED' },
    ]));
    await handleRefineJob({ type: 'refine-finalise', runId: RUN, nonce: NONCE }, log as never);
    expect(mocks.finishRefine.mock.calls[0]![3]).toMatchObject({ refine: { state: 'RAW', reason: 'NOTHING_TO_FIX',
      unfixed: [{ findingId: 'f1', reason: 'ALREADY_TRIED' }, { findingId: 'f2', reason: 'LOW_CONFIDENCE' }] } });
  });
  it('unfixedFindings reads only the look at the accepted candidate, and only a planning-v1 record', () => {
    const look = (n: number, sha: string, refused: unknown) => ({ n, kind: 'INSPECT', in_sha256: sha, plan: { version: 'planning-v1', refused } });
    const run = { accepted_sha256: 'c1' };
    expect(unfixedFindings(run, [look(1, 'c0', [{ findingId: 'f1', reason: 'X' }]), look(3, 'c1', [{ findingId: 'f2', reason: 'NO_OP_FOR_FINDING' }])]))
      .toEqual([{ findingId: 'f2', reason: 'NO_OP_FOR_FINDING' }]);
    expect(unfixedFindings(run, [{ n: 3, kind: 'INSPECT', in_sha256: 'c1', plan: null }])).toEqual([]);
    expect(unfixedFindings(run, [{ n: 3, kind: 'INSPECT', in_sha256: 'c1', plan: { version: 'plan-v2', refused: [{ findingId: 'f1', reason: 'X' }] } }])).toEqual([]);
    expect(unfixedFindings(run, [look(3, 'c1', [{ findingId: 7, reason: 'X' }, { findingId: 'f3', reason: 'TIER_OFF' }])])).toEqual([{ findingId: 'f3', reason: 'TIER_OFF' }]);
  });
  it('a changed model: the child in review with its files and the summary of what was fixed', async () => {
    mocks.refineWork.mockResolvedValue(work({ worker_kind: 'FINALISE', final_sha256: sha256(c1), accepted_sha256: sha256(c1) }));
    mocks.acceptedApplySteps.mockResolvedValue([{ n: 2, kind: 'APPLY', plan, result: { operations: [{ id: 'o1', status: 'APPLIED' }] }, verdict: 'ACCEPTED' }]);
    mocks.getObject.mockResolvedValue(root);
    mocks.renderScan.mockResolvedValue(Object.fromEntries(VIEWS.map((v) => [v, Buffer.from(`r-${v}`)])));
    mocks.putObject.mockImplementation(async (key: string) => `https://cdn/${key}`);
    mocks.buildMobileDerivative.mockRejectedValue(new Error('optional'));
    mocks.glbToUsdz.mockRejectedValue(new Error('optional'));
    await handleRefineJob({ type: 'refine-finalise', runId: RUN, nonce: NONCE }, log as never);
    const [, , update, metadata] = mocks.finishRefine.mock.calls[0]!;
    expect(update).toMatchObject({ status: 'ADMIN_REVIEW', glbObjectKey: `full/${CHILD}`, triangleCount: 120 });
    expect(metadata).toMatchObject({ state: 'COMPLETED', refine: { state: 'REFINED', stepsApplied: 1,
      ops: [{ step: 2, op: 'close_hole', tier: 'T1', findingId: 'f1', code: 'HOLE', part: 'BACK', frames: [2] }] } });
    expect(metadata.before).toMatchObject({ phase: 'before', assetId: 'root-1' });
    expect(metadata.after).toMatchObject({ phase: 'after', assetId: CHILD });
    expect(metadata.warnings).toEqual(expect.arrayContaining(['MOBILE_DERIVATIVE_UNAVAILABLE', 'USDZ_DERIVATIVE_UNAVAILABLE']));
  });
  it('watch mode: the accepted steps are not the child\'s (c0 is), and are not listed as fixed', async () => {
    mocks.refineWork.mockResolvedValue(work({ worker_kind: 'FINALISE', mode: 'WATCH', final_sha256: sha256(c0), accepted_sha256: sha256(c1) }));
    mocks.getObject.mockResolvedValue(root);
    mocks.renderScan.mockResolvedValue(Object.fromEntries(VIEWS.map((v) => [v, Buffer.from(`r-${v}`)])));
    mocks.buildMobileDerivative.mockRejectedValue(new Error('optional'));
    mocks.glbToUsdz.mockRejectedValue(new Error('optional'));
    await handleRefineJob({ type: 'refine-finalise', runId: RUN, nonce: NONCE }, log as never);
    expect(mocks.acceptedApplySteps).not.toHaveBeenCalled();
    expect(mocks.finishRefine.mock.calls[0]![3]).toMatchObject({ refine: { state: 'REFINED', mode: 'WATCH', ops: [] } });
  });
  it('the raw codes', () => {
    expect([refineRawCode('NOTHING_TO_FIX'), refineRawCode('MAX_STEPS'), refineRawCode(null), refineRawCode('DEADLINE')])
      .toEqual(['REFINE_NOTHING_CHANGED', 'REFINE_NOTHING_CHANGED', 'REFINE_NOTHING_CHANGED', 'REFINE_DEADLINE']);
  });
});

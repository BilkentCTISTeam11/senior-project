import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessAssetJob, RepairAssetJob } from '@keyif/jobs';
import { sha256, VIEWS, type AnalysisReport } from './repair/contracts.js';
import { ConversionError } from './convert.js';
const mocks = vi.hoisted(() => ({
  updateAsset: vi.fn(), assertObjectAssetTarget: vi.fn(), getScanTarget: vi.fn(), saveRepairMetadata: vi.fn(),
  createRepairChild: vi.fn(), getRepairTarget: vi.fn(), claimRepair: vi.fn(), heartbeatRepair: vi.fn(),
  finishRepair: vi.fn(), markRepairEnqueued: vi.fn(), markRepairUnavailable: vi.fn(), promoteAsset: vi.fn(), query: vi.fn(),
  getObject: vi.fn(), putObject: vi.fn(), putReviewObject: vi.fn(), analyseScan: vi.fn(), repairScan: vi.fn(), renderScan: vi.fn(),
  readGlb: vi.fn(), normalizeGlb: vi.fn(), writeGlb: vi.fn(), inspectGlb: vi.fn(), validateGlb: vi.fn(),
  computeHeightMap: vi.fn(), buildMobileDerivative: vi.fn(), glbToUsdz: vi.fn(), blenderLineIdle: vi.fn(),
  config: { BLENDER_MODE: 'local', ASSET_MAX_TRIANGLES: 50000, ASSET_MAX_FILE_BYTES: 5242880, ASSET_MAX_TEXTURE_PX: 2048, REPAIR_TASK_TIMEOUT_MS: 900_000, SCAN_CHECKPOINT_TIMEOUT_MS: 480_000 },
}));
vi.mock('./config.js', () => ({ config: mocks.config }));
vi.mock('./model-child.js', () => import('../test/support/in-process-model.js'));
vi.mock('./db.js', () => ({ ...mocks, pool: { query: mocks.query } }));
vi.mock('./storage.js', () => mocks);
vi.mock('./glb.js', () => ({ ...mocks, buildParametricBox: vi.fn() }));
vi.mock('./repair/analyse.js', () => ({ analyseScan: mocks.analyseScan }));
vi.mock('./repair/repair.js', () => ({ repairScan: mocks.repairScan }));
vi.mock('./repair/render.js', () => ({ renderScan: mocks.renderScan }));
vi.mock('./convert.js', () => ({
  ConversionError: class extends Error { code: string; constructor(message: string, code = 'CONVERSION_FAILED') { super(message); this.code = code; } }, glbToUsdz: mocks.glbToUsdz,
  fullGlbObjectKey: (id: string) => `full/${id}`, mobileGlbObjectKey: (id: string) => `mobile/${id}`, usdzObjectKey: (id: string) => `usdz/${id}`,
  fbxToGlb: vi.fn(), gltfJsonToGlb: vi.fn(), objToGlb: vi.fn(), usdzToGlb: vi.fn(),
  blenderLineIdle: () => mocks.blenderLineIdle(),
}));
import { handleJob, setRepairEnqueuer } from './pipeline.js';
const declared = { width: 1, depth: 1, height: 1 };
const input = Buffer.from('normalized');
const output = Buffer.from('repaired');
const analysis = (bytes = input): AnalysisReport => ({
  schemaVersion: 1, inputHash: sha256(bytes), units: 'm', bounds: { min: [-.5, 0, -.5], max: [.5, 1, .5], ...declared },
  meshCount: 1, componentCount: 1, triangleCount: 10, surfaceArea: 5, boundaryEdgeCount: 4,
  nonManifoldEdgeCount: 0, branchedBoundaryCount: 0, loops: [], omittedLoopCount: 0,
  baseCoverage: 0, openBase: true, symmetry: { x: { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null },
    z: { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null }, bestPlane: null },
  safetyLimitsHit: false, selector: 'heuristic-v1', strategy: { strategy: 'cap_base' }, operations: ['cap_base'], skipReasons: [],
});
/** What re-analysis of a successful repair looks like: boundary closed, surface and triangles grew. */
const improved = (bytes: Buffer): AnalysisReport => ({ ...analysis(bytes), boundaryEdgeCount: 0, triangleCount: 12, surfaceArea: 5.16 });
const sourceJob: ProcessAssetJob = { type: 'process-asset', assetId: 'source', productId: 'product', rawObjectKey: 'raw', sourceFormat: 'GLB', declared: { width: 99, depth: 99, height: 99 } };
const repairJob: RepairAssetJob = { type: 'repair-asset', assetId: 'child', productId: 'product', sourceAssetId: 'source', inputHash: sha256(input), algorithmVersion: 'heuristic-v1' };
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const enqueue = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  mocks.config.BLENDER_MODE = 'local';
  mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared });
  mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: analysis(), declared });
  mocks.getObject.mockResolvedValue(input);
  mocks.readGlb.mockResolvedValue({}); mocks.normalizeGlb.mockResolvedValue({}); mocks.writeGlb.mockResolvedValue(input);
  mocks.inspectGlb.mockResolvedValue({ size: declared, triangleCount: 10, hasDefaultScene: true, primitivesWithoutNormals: 0 });
  mocks.validateGlb.mockReturnValue([]);
  mocks.analyseScan.mockImplementation(async bytes => (bytes.equals(output) ? improved(bytes) : analysis(bytes)));
  mocks.renderScan.mockResolvedValue(Object.fromEntries(VIEWS.map(v => [v, Buffer.from(v)])));
  mocks.putObject.mockImplementation(async key => `https://cdn/${key}`);
  mocks.createRepairChild.mockResolvedValue({ id: 'child', status: 'PENDING' });
  mocks.claimRepair.mockResolvedValue('token'); mocks.heartbeatRepair.mockResolvedValue(true); mocks.finishRepair.mockResolvedValue(true);
  mocks.repairScan.mockResolvedValue({ glb: output, metrics: { newFaceCount: 2 } });
  mocks.buildMobileDerivative.mockRejectedValue(new Error('optional mobile unavailable'));
  mocks.glbToUsdz.mockRejectedValue(new Error('optional USDZ unavailable'));
  mocks.blenderLineIdle.mockResolvedValue(undefined);
  enqueue.mockResolvedValue(undefined); setRepairEnqueuer(enqueue);
});
afterEach(() => { vi.useRealTimers(); });
describe('root vendor source checkpoint', () => {
  it('starts the checkpoint clock only when the Blender line is free (OC-10a part 3c)', async () => {
    let release!: () => void;
    mocks.blenderLineIdle.mockReturnValue(new Promise<void>(resolve => { release = resolve; }));
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const job = handleJob(sourceJob, log as never);
      await vi.waitFor(() => expect(mocks.blenderLineIdle).toHaveBeenCalledOnce());
      await new Promise(resolve => setTimeout(resolve, 20));
      // Behind a render: no clock is running and Blender has not been asked.
      expect(timeout).not.toHaveBeenCalled(); expect(mocks.analyseScan).not.toHaveBeenCalled();
      release();
      expect((await job).status).toBe('ADMIN_REVIEW');
      expect(timeout).toHaveBeenCalledWith(480_000);
      expect(timeout.mock.invocationCallOrder[0]).toBeLessThan(mocks.analyseScan.mock.invocationCallOrder[0]!);
    } finally { timeout.mockRestore(); }
  });
  it.each([
    ['TIER1_TEAM', null], ['TIER2_PARAMETRIC', null], ['TIER3_VENDOR_SCAN', 'parent'],
  ])('skips ineligible %s / parent %s', async (tier, repairSourceAssetId) => {
    mocks.getScanTarget.mockResolvedValue({ tier, repairSourceAssetId, declared });
    expect((await handleJob(sourceJob, log as never)).status).toBe('ADMIN_REVIEW');
    expect(mocks.analyseScan).not.toHaveBeenCalled(); expect(mocks.createRepairChild).not.toHaveBeenCalled();
  });
  it('normalizes before analysis and freezes DB declaration after source validation', async () => {
    const result = await handleJob(sourceJob, log as never);
    expect(result).toMatchObject({ assetId: 'source', status: 'ADMIN_REVIEW', repairedAssetId: 'child' });
    expect(mocks.normalizeGlb.mock.invocationCallOrder[0]).toBeLessThan(mocks.analyseScan.mock.invocationCallOrder[0]!);
    expect(mocks.validateGlb.mock.calls[0]?.[3]).toEqual(declared);
    expect(mocks.createRepairChild).toHaveBeenCalledWith(expect.objectContaining({ normalizedInputKey: 'full/source', declared, inputHash: sha256(input) }));
    expect(enqueue).toHaveBeenCalledWith(repairJob);
    expect(mocks.promoteAsset).not.toHaveBeenCalled();
  });
  it('records disabled capability without reports, previews or child', async () => {
    mocks.config.BLENDER_MODE = 'off';
    expect((await handleJob(sourceJob, log as never)).status).toBe('ADMIN_REVIEW');
    expect(mocks.saveRepairMetadata).toHaveBeenCalledWith('source', expect.objectContaining({ state: 'SKIPPED_BLENDER_UNAVAILABLE', analysis: null, before: null }));
    expect(mocks.analyseScan).not.toHaveBeenCalled(); expect(mocks.createRepairChild).not.toHaveBeenCalled();
  });
  it('preserves valid source when analysis fails', async () => {
    mocks.analyseScan.mockRejectedValue(new Error('Blender failed'));
    expect((await handleJob(sourceJob, log as never)).status).toBe('ADMIN_REVIEW');
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
    expect(mocks.updateAsset.mock.calls.some(([, u]) => u.status === 'FAILED')).toBe(false);
  });
  it('never repairs a rejected source', async () => {
    mocks.validateGlb.mockReturnValue([{ code: 'BAD', message: 'bad geometry' }]);
    expect((await handleJob(sourceJob, log as never)).status).toBe('REJECTED');
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
    // The Blender checkpoint only runs for sources that passed validation.
    expect(mocks.analyseScan).not.toHaveBeenCalled(); expect(mocks.renderScan).not.toHaveBeenCalled();
  });
  it('logs missing review previews instead of silently skipping them', async () => {
    mocks.putReviewObject.mockRejectedValue(new Error('Private review storage is not configured or key is invalid'));
    expect((await handleJob(sourceJob, log as never)).status).toBe('ADMIN_REVIEW');
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'source', err: expect.stringContaining('Private review storage') }), expect.stringContaining('S3_REVIEW_BUCKET'));
    expect(mocks.saveRepairMetadata).toHaveBeenCalledWith('source', expect.objectContaining({ previewWarning: 'BEFORE_PREVIEW_UNAVAILABLE' }));
  });
  it('avoids clone for none and preserves source on enqueue failure', async () => {
    const none = analysis(); none.strategy.strategy = 'none'; none.operations = [];
    mocks.analyseScan.mockResolvedValueOnce(none);
    expect((await handleJob(sourceJob, log as never)).status).toBe('ADMIN_REVIEW');
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
    enqueue.mockRejectedValue(new Error('Redis unavailable'));
    expect((await handleJob(sourceJob, log as never)).repairedAssetId).toBe('child');
    expect(mocks.markRepairEnqueued).not.toHaveBeenCalled();
  });
  it('never re-enqueues an existing terminal child', async () => {
    mocks.createRepairChild.mockResolvedValue({ id: 'child', status: 'VALIDATED' });
    await handleJob(sourceJob, log as never);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
describe('fenced repair child', () => {
  beforeEach(() => { mocks.writeGlb.mockResolvedValue(output); });
  it('stores child-only geometry with shared six-view framing and no promotion', async () => {
    mocks.writeGlb.mockResolvedValue(output);
    const result = await handleJob(repairJob, log as never);
    expect(result).toMatchObject({ assetId: 'child', status: 'ADMIN_REVIEW', glbObjectKey: 'full/child' });
    expect(mocks.getObject).toHaveBeenCalledWith('immutable/source', expect.any(AbortSignal));
    expect(mocks.validateGlb).toHaveBeenCalledWith(expect.anything(), output.length, expect.anything(), declared);
    expect(mocks.renderScan.mock.calls[0]?.[1]).toEqual(mocks.renderScan.mock.calls[1]?.[1]);
    const [id, token, update, metadata] = mocks.finishRepair.mock.calls[0]!;
    expect([id, token]).toEqual(['child', 'token']); expect(update).toMatchObject({ status: 'ADMIN_REVIEW', isCurrent: false });
    expect(metadata.before.entries.map((e: {view: string}) => e.view)).toEqual(VIEWS);
    expect(metadata.after.entries.map((e: {view: string}) => e.view)).toEqual(VIEWS);
    expect(mocks.putReviewObject).toHaveBeenCalledTimes(12);
    expect(mocks.updateAsset).not.toHaveBeenCalled(); expect(mocks.promoteAsset).not.toHaveBeenCalled();
  });
  it.each(['ADMIN_REVIEW', 'VALIDATED', 'REJECTED'])('leaves terminal %s untouched', async status => {
    mocks.getRepairTarget.mockResolvedValue({ status });
    expect((await handleJob(repairJob, log as never)).status).toBe(status);
    expect(mocks.claimRepair).not.toHaveBeenCalled(); expect(mocks.getObject).not.toHaveBeenCalled();
  });
  it('records non-retrying unavailable without consuming attempt', async () => {
    mocks.config.BLENDER_MODE = 'off';
    expect((await handleJob(repairJob, log as never)).reason).toBe('SKIPPED_BLENDER_UNAVAILABLE');
    expect(mocks.markRepairUnavailable).toHaveBeenCalledWith('child'); expect(mocks.claimRepair).not.toHaveBeenCalled();
  });
  it('does not process duplicate/live-lease delivery', async () => {
    mocks.claimRepair.mockResolvedValue(null);
    await handleJob(repairJob, log as never);
    expect(mocks.repairScan).not.toHaveBeenCalled(); expect(mocks.finishRepair).not.toHaveBeenCalled();
  });
  it('rejects identity before claim or storage', async () => {
    mocks.getRepairTarget.mockRejectedValue(new Error('wrong parent'));
    await expect(handleJob(repairJob, log as never)).rejects.toThrow('wrong parent');
    expect(mocks.claimRepair).not.toHaveBeenCalled(); expect(mocks.getObject).not.toHaveBeenCalled();
  });
  it('rejects only child for hash mismatch', async () => {
    mocks.getObject.mockResolvedValue(Buffer.from('tampered'));
    expect((await handleJob(repairJob, log as never)).status).toBe('REJECTED');
    expect(mocks.finishRepair).toHaveBeenCalledWith('child', 'token', expect.objectContaining({ status: 'REJECTED' }), expect.anything());
    expect(mocks.updateAsset).not.toHaveBeenCalled(); expect(mocks.repairScan).not.toHaveBeenCalled();
  });
  it('rejects worsening topology only in child', async () => {
    mocks.writeGlb.mockResolvedValue(output);
    mocks.analyseScan.mockResolvedValue({ ...analysis(output), boundaryEdgeCount: 5 });
    expect((await handleJob(repairJob, log as never)).status).toBe('REJECTED');
    expect(mocks.putObject).not.toHaveBeenCalled(); expect(mocks.updateAsset).not.toHaveBeenCalled();
  });
  it('fences stale final result and keeps source untouched', async () => {
    mocks.finishRepair.mockResolvedValue(false);
    expect((await handleJob(repairJob, log as never)).reason).toBe('REPAIR_LEASE_LOST');
    expect(mocks.updateAsset).not.toHaveBeenCalled(); expect(mocks.promoteAsset).not.toHaveBeenCalled();
  });
  it('rethrows infrastructure error after fenced child failure for bounded queue retry', async () => {
    mocks.repairScan.mockRejectedValue(new Error('runner died'));
    await expect(handleJob(repairJob, log as never)).rejects.toThrow('runner died');
    expect(mocks.finishRepair).toHaveBeenCalledWith('child', 'token', expect.objectContaining({ status: 'FAILED' }), expect.objectContaining({ state: 'FAILED' }));
    expect(mocks.updateAsset).not.toHaveBeenCalled();
  });
  it('aborts runner after persisted lease loss', async () => {
    vi.useFakeTimers();
    mocks.heartbeatRepair.mockResolvedValue(false);
    mocks.repairScan.mockImplementation((_input, _report, signal: AbortSignal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const pending = expect(handleJob(repairJob, log as never)).rejects.toThrow('Repair lease lost');
    await vi.advanceTimersByTimeAsync(30001);
    await pending;
    expect(mocks.finishRepair).toHaveBeenCalledWith('child', 'token', expect.objectContaining({ status: 'FAILED' }), expect.anything());
  });
  it('aborts runner at whole-task deadline', async () => {
    vi.useFakeTimers();
    mocks.repairScan.mockImplementation((_input, _report, signal: AbortSignal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const pending = expect(handleJob(repairJob, log as never)).rejects.toThrow('deadline');
    await vi.advanceTimersByTimeAsync(240001);
    // The default budget is generous enough for serialized Blender runs; 240 s no longer aborts.
    expect(mocks.finishRepair).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(900_000);
    await pending;
  });
  it('takes the whole-task deadline from configuration', async () => {
    vi.useFakeTimers();
    mocks.config.REPAIR_TASK_TIMEOUT_MS = 90_000;
    mocks.repairScan.mockImplementation((_input, _report, signal: AbortSignal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const pending = expect(handleJob(repairJob, log as never)).rejects.toThrow('deadline');
    await vi.advanceTimersByTimeAsync(90_001);
    await pending;
    mocks.config.REPAIR_TASK_TIMEOUT_MS = 900_000;
  });
  it('treats "no safe repair" as a terminal no-op: rejected child, no rethrow, no retry', async () => {
    mocks.repairScan.mockRejectedValue(new ConversionError('No safely supported repair operation remained after topology checks.', 'NO_SAFE_REPAIR'));
    const result = await handleJob(repairJob, log as never);
    expect(result).toMatchObject({ assetId: 'child', status: 'REJECTED' });
    const [, , update, metadata] = mocks.finishRepair.mock.calls[0]!;
    expect(update).toMatchObject({ status: 'REJECTED', rejectionReason: expect.stringContaining('NO_SAFE_REPAIR') });
    expect(metadata).toMatchObject({ state: 'SKIPPED_NO_SAFE_REPAIR', rejectionCode: 'NO_SAFE_REPAIR' });
    expect(mocks.finishRepair.mock.calls.some(([, , u]) => u.status === 'FAILED')).toBe(false);
    expect(mocks.updateAsset).not.toHaveBeenCalled();
  });
  it('treats a Blender-unavailable runner as a non-retrying skipped state', async () => {
    mocks.repairScan.mockRejectedValue(new ConversionError('Blender is unavailable', 'BLENDER_UNAVAILABLE'));
    const result = await handleJob(repairJob, log as never);
    expect(result).toMatchObject({ status: 'FAILED', reason: 'SKIPPED_BLENDER_UNAVAILABLE' });
    expect(mocks.finishRepair).toHaveBeenCalledWith('child', 'token', expect.objectContaining({ status: 'FAILED' }), { state: 'SKIPPED_BLENDER_UNAVAILABLE' });
  });
  it('rejects a repair that does not measurably improve the boundary as NO_IMPROVEMENT', async () => {
    mocks.analyseScan.mockImplementation(async bytes => ({ ...analysis(bytes), triangleCount: 12 }));
    const result = await handleJob(repairJob, log as never);
    expect(result).toMatchObject({ status: 'REJECTED', reason: expect.stringContaining('NO_IMPROVEMENT') });
    const [, , update, metadata] = mocks.finishRepair.mock.calls[0]!;
    expect(update).toMatchObject({ status: 'REJECTED', rejectionReason: expect.stringContaining('NO_IMPROVEMENT') });
    expect(metadata).toMatchObject({ state: 'REJECTED', rejectionCode: 'NO_IMPROVEMENT' });
    expect(mocks.putObject).not.toHaveBeenCalled();
  });
});

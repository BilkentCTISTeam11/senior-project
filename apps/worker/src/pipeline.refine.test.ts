/**
 * OC-11 slice 2a wiring: with SCAN_REFINE_ENABLED every root scan analysed by v2 gets one `refine-v1` child at the checkpoint
 * (in place of the v2 child, whatever v2's strategy says), and a `refine-v1` repair job is the run's PREPARE. Same mocking as
 * pipeline.repair-v2.test.ts; PREPARE itself is mocked here (refine-jobs.test.ts and the Blender test cover it).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessAssetJob, RepairAssetJob } from '@keyif/jobs';
import { sha256, VIEWS, type AnalysisReportV2 } from './repair/contracts.js';
const mocks = vi.hoisted(() => ({
  updateAsset: vi.fn(), assertObjectAssetTarget: vi.fn(), getScanTarget: vi.fn(), saveRepairMetadata: vi.fn(),
  createRepairChild: vi.fn(), createPartialScanChild: vi.fn(), getRepairTarget: vi.fn(), claimRepair: vi.fn(), heartbeatRepair: vi.fn(),
  finishRepair: vi.fn(), markRepairEnqueued: vi.fn(), markRepairUnavailable: vi.fn(), promoteAsset: vi.fn(), query: vi.fn(),
  getObject: vi.fn(), putObject: vi.fn(), putReviewObject: vi.fn(), analyseScan: vi.fn(), analyseScanV2: vi.fn(),
  repairScan: vi.fn(), repairScanV2: vi.fn(), renderScan: vi.fn(), prepareRefine: vi.fn(), hasCaptureEvidence: vi.fn(),
  readGlb: vi.fn(), normalizeGlb: vi.fn(), writeGlb: vi.fn(), inspectGlb: vi.fn(), validateGlb: vi.fn(),
  computeHeightMap: vi.fn(), buildMobileDerivative: vi.fn(), glbToUsdz: vi.fn(), blenderLineIdle: vi.fn(),
  config: { BLENDER_MODE: 'local', SCAN_REPAIR_VERSION: 'v2', SCAN_REPAIR_FLOOR_REMOVAL: 'off', SCAN_REFINE_ENABLED: true, ASSET_MAX_TRIANGLES: 50000,
    ASSET_MAX_FILE_BYTES: 5242880, ASSET_MAX_TEXTURE_PX: 2048, REPAIR_TASK_TIMEOUT_MS: 900_000, SCAN_CHECKPOINT_TIMEOUT_MS: 480_000 },
}));
vi.mock('./config.js', () => ({ config: mocks.config }));
vi.mock('./model-child.js', () => import('../test/support/in-process-model.js'));
vi.mock('./db.js', () => ({ ...mocks, pool: { query: mocks.query } }));
vi.mock('./storage.js', () => mocks);
vi.mock('./glb.js', () => ({ ...mocks, buildParametricBox: vi.fn() }));
vi.mock('./repair/analyse.js', () => ({ analyseScan: mocks.analyseScan, analyseScanV2: mocks.analyseScanV2 }));
vi.mock('./repair/repair.js', () => ({ repairScan: mocks.repairScan, repairScanV2: mocks.repairScanV2 }));
vi.mock('./repair/render.js', () => ({ renderScan: mocks.renderScan }));
vi.mock('./refine-jobs.js', () => ({ prepareRefine: mocks.prepareRefine }));
vi.mock('./convert.js', () => ({
  ConversionError: class extends Error { code: string; constructor(message: string, code = 'CONVERSION_FAILED') { super(message); this.code = code; } }, glbToUsdz: mocks.glbToUsdz,
  fullGlbObjectKey: (id: string) => `full/${id}`, mobileGlbObjectKey: (id: string) => `mobile/${id}`, usdzObjectKey: (id: string) => `usdz/${id}`,
  fbxToGlb: vi.fn(), gltfJsonToGlb: vi.fn(), objToGlb: vi.fn(), usdzToGlb: vi.fn(),
  blenderLineIdle: () => mocks.blenderLineIdle(), BLENDER_LINE_WAIT_MS: 660_000,
}));
import { handleJob, setRepairEnqueuer } from './pipeline.js';

const declared = { width: 1, depth: 1, height: 1 };
const input = Buffer.from('normalized');
const nullPlane = { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null };
/** A closed scan v2 has nothing to do for (strategy none). */
const v2None = (bytes = input): AnalysisReportV2 => ({
  schemaVersion: 2, inputHash: sha256(bytes), units: 'm', bounds: { min: [-.5, 0, -.5], max: [.5, 1, .5], width: 1, depth: 1, height: 1 },
  meshCount: 1, componentCount: 1, triangleCount: 10, surfaceArea: 3, boundaryEdgeCount: 0, nonManifoldEdgeCount: 0, branchedBoundaryCount: 0,
  loops: [], omittedLoopCount: 0, baseCoverage: 1, openBase: false, symmetry: { x: nullPlane, z: nullPlane, bestPlane: null },
  safetyLimitsHit: false, selector: 'heuristic-v2', strategy: { strategy: 'none' }, operations: [], skipReasons: [], declared,
  alignment: null, openBack: null, unsupported: [],
});
const sourceJob: ProcessAssetJob = { type: 'process-asset', assetId: 'source', productId: 'product', rawObjectKey: 'raw', sourceFormat: 'GLB', declared };
const refineJob: RepairAssetJob = { type: 'repair-asset', assetId: 'child', productId: 'product', sourceAssetId: 'source', inputHash: sha256(input), algorithmVersion: 'refine-v1' };
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const enqueue = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(mocks.config, { BLENDER_MODE: 'local', SCAN_REPAIR_VERSION: 'v2', SCAN_REFINE_ENABLED: true });
  mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared, captureFacts: { schemaVersion: 1 } });
  mocks.hasCaptureEvidence.mockResolvedValue(false);
  mocks.getObject.mockResolvedValue(input);
  mocks.readGlb.mockResolvedValue({}); mocks.normalizeGlb.mockResolvedValue({}); mocks.writeGlb.mockResolvedValue(input);
  mocks.inspectGlb.mockResolvedValue({ size: declared, triangleCount: 10, hasDefaultScene: true, primitivesWithoutNormals: 0 });
  mocks.validateGlb.mockReturnValue([]);
  mocks.analyseScanV2.mockImplementation(async (bytes: Buffer) => v2None(bytes));
  mocks.renderScan.mockResolvedValue(Object.fromEntries(VIEWS.map(v => [v, Buffer.from(v)])));
  mocks.putObject.mockImplementation(async (key: string) => `https://cdn/${key}`);
  mocks.createRepairChild.mockResolvedValue({ id: 'child', status: 'PENDING' });
  mocks.claimRepair.mockResolvedValue('token'); mocks.heartbeatRepair.mockResolvedValue(true);
  mocks.buildMobileDerivative.mockRejectedValue(new Error('optional'));
  mocks.glbToUsdz.mockRejectedValue(new Error('optional'));
  enqueue.mockResolvedValue(undefined); setRepairEnqueuer(enqueue);
});

describe('OC-11 slice 2a: the refined child at the checkpoint', () => {
  it('on: a refine-v1 child even when v2 has nothing to do, before the root\'s USDZ', async () => {
    const result = await handleJob(sourceJob, log as never);
    expect(result).toMatchObject({ status: 'ADMIN_REVIEW', repairedAssetId: 'child' });
    expect(mocks.createRepairChild).toHaveBeenCalledWith(expect.objectContaining({ algorithmVersion: 'refine-v1', analysis: v2None() }));
    expect(enqueue).toHaveBeenCalledWith(refineJob);
    expect(mocks.createRepairChild.mock.invocationCallOrder[0]!).toBeLessThan(mocks.glbToUsdz.mock.invocationCallOrder[0]!);
  });
  it('OC-25 (F3): a ready model file (no capture facts, no photo set) gets no refine child; v2\'s own rule applies', async () => {
    mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared, captureFacts: null });
    const result = await handleJob(sourceJob, log as never);
    expect(result).toMatchObject({ status: 'ADMIN_REVIEW' });
    expect(result.repairedAssetId).toBeUndefined();
    expect(mocks.hasCaptureEvidence).toHaveBeenCalledWith('source');
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    // With something for v2 to do, the v2 child is made as before the layer.
    mocks.analyseScanV2.mockImplementation(async (bytes: Buffer) => ({ ...v2None(bytes), strategy: { strategy: 'fill_holes' } }));
    await handleJob(sourceJob, log as never);
    expect(mocks.createRepairChild).toHaveBeenCalledWith(expect.objectContaining({ algorithmVersion: 'heuristic-v2' }));
  });
  it('OC-25 (F3): without capture facts but with a live photo set beside the asset, the refine child is made', async () => {
    mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared, captureFacts: null });
    mocks.hasCaptureEvidence.mockResolvedValue(true);
    expect(await handleJob(sourceJob, log as never)).toMatchObject({ repairedAssetId: 'child' });
    expect(mocks.createRepairChild).toHaveBeenCalledWith(expect.objectContaining({ algorithmVersion: 'refine-v1' }));
  });
  it('OC-25 (F3): capture facts are enough (the photos come after the upload); a failed evidence lookup refines nothing', async () => {
    await handleJob(sourceJob, log as never);
    expect(mocks.hasCaptureEvidence).not.toHaveBeenCalled();
    expect(mocks.createRepairChild).toHaveBeenCalledWith(expect.objectContaining({ algorithmVersion: 'refine-v1' }));
    mocks.createRepairChild.mockClear();
    mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared, captureFacts: null });
    mocks.hasCaptureEvidence.mockRejectedValue(new Error('db down'));
    expect(await handleJob(sourceJob, log as never)).toMatchObject({ status: 'ADMIN_REVIEW' });
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
  });
  it('off: today\'s v2 rule (no child for strategy none)', async () => {
    mocks.config.SCAN_REFINE_ENABLED = false;
    const result = await handleJob(sourceJob, log as never);
    expect(result.repairedAssetId).toBeUndefined();
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
  });
  it('on with v1: no refine child (the layer starts from v2\'s analysis)', async () => {
    mocks.config.SCAN_REPAIR_VERSION = 'v1';
    mocks.analyseScan.mockResolvedValue({ ...v2None(), schemaVersion: 1, selector: 'heuristic-v1', strategy: { strategy: 'none' } });
    await handleJob(sourceJob, log as never);
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
  });
  it('Blender off: no child (the root is recorded as not analysed)', async () => {
    mocks.config.BLENDER_MODE = 'off';
    await handleJob(sourceJob, log as never);
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
  });
});

describe('OC-11 slice 2a: a refine-v1 repair job is PREPARE', () => {
  it('claims the child with its version and hands it to prepareRefine', async () => {
    mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: v2None(), declared });
    mocks.prepareRefine.mockResolvedValue({ assetId: 'child', status: 'ADMIN_REVIEW', repairState: 'REFINING', processingMs: 1 });
    const result = await handleJob(refineJob, log as never);
    expect(result).toMatchObject({ repairState: 'REFINING' });
    expect(mocks.claimRepair).toHaveBeenCalledWith('child', 'refine-v1');
    expect(mocks.prepareRefine).toHaveBeenCalledWith(refineJob, expect.objectContaining({ normalizedInputKey: 'immutable/source' }), 'token', expect.any(AbortSignal), log, expect.any(Number));
    expect(mocks.repairScanV2).not.toHaveBeenCalled();
    expect(mocks.finishRepair).not.toHaveBeenCalled();
  });
  it('Blender off: the child is marked unavailable, nothing is claimed', async () => {
    mocks.config.BLENDER_MODE = 'off';
    mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: v2None(), declared });
    expect(await handleJob(refineJob, log as never)).toMatchObject({ status: 'FAILED', reason: 'SKIPPED_BLENDER_UNAVAILABLE' });
    expect(mocks.claimRepair).not.toHaveBeenCalled();
  });
});

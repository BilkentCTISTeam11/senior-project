/**
 * OC-07 wiring (07b-1): SCAN_REPAIR_VERSION, v2 children, and the size check for partial scans with owner decision D1.
 * Same mocking as pipeline.repair.test.ts, plus the v2 functions; the gates are the real ones behind call-through spies.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessAssetJob, RepairAssetJob } from '@keyif/jobs';
import { sha256, VIEWS, type AnalysisReport, type AnalysisReportV2 } from './repair/contracts.js';
import { ConversionError } from './convert.js';
import type * as Heuristic from './repair/heuristic.js';
import { issueReason } from './reason.js';
const mocks = vi.hoisted(() => ({
  updateAsset: vi.fn(), assertObjectAssetTarget: vi.fn(), getScanTarget: vi.fn(), saveRepairMetadata: vi.fn(),
  createRepairChild: vi.fn(), createPartialScanChild: vi.fn(), getRepairTarget: vi.fn(), claimRepair: vi.fn(), heartbeatRepair: vi.fn(),
  finishRepair: vi.fn(), markRepairEnqueued: vi.fn(), markRepairUnavailable: vi.fn(), promoteAsset: vi.fn(), query: vi.fn(),
  getObject: vi.fn(), putObject: vi.fn(), putReviewObject: vi.fn(), analyseScan: vi.fn(), analyseScanV2: vi.fn(),
  repairScan: vi.fn(), repairScanV2: vi.fn(), renderScan: vi.fn(),
  readGlb: vi.fn(), normalizeGlb: vi.fn(), writeGlb: vi.fn(), inspectGlb: vi.fn(), validateGlb: vi.fn(),
  computeHeightMap: vi.fn(), buildMobileDerivative: vi.fn(), glbToUsdz: vi.fn(), blenderLineIdle: vi.fn(), gateV1: vi.fn(), gateV2: vi.fn(),
  config: { BLENDER_MODE: 'local', SCAN_REPAIR_VERSION: 'v2', SCAN_REPAIR_FLOOR_REMOVAL: 'off', ASSET_MAX_TRIANGLES: 50000, ASSET_MAX_FILE_BYTES: 5242880, ASSET_MAX_TEXTURE_PX: 2048, REPAIR_TASK_TIMEOUT_MS: 900_000, SCAN_CHECKPOINT_TIMEOUT_MS: 480_000 },
}));
vi.mock('./config.js', () => ({ config: mocks.config }));
vi.mock('./model-child.js', () => import('../test/support/in-process-model.js'));
vi.mock('./db.js', () => ({ ...mocks, pool: { query: mocks.query } }));
vi.mock('./storage.js', () => mocks);
vi.mock('./glb.js', () => ({ ...mocks, buildParametricBox: vi.fn() }));
vi.mock('./repair/analyse.js', () => ({ analyseScan: mocks.analyseScan, analyseScanV2: mocks.analyseScanV2 }));
vi.mock('./repair/repair.js', () => ({ repairScan: mocks.repairScan, repairScanV2: mocks.repairScanV2 }));
vi.mock('./repair/render.js', () => ({ renderScan: mocks.renderScan }));
vi.mock('./repair/heuristic.js', async (original) => {
  const real = await original<typeof Heuristic>();
  return { ...real, assertRepairQuality: mocks.gateV1, assertRepairQualityV2: mocks.gateV2 };
});
vi.mock('./convert.js', () => ({
  ConversionError: class extends Error { code: string; constructor(message: string, code = 'CONVERSION_FAILED') { super(message); this.code = code; } }, glbToUsdz: mocks.glbToUsdz,
  fullGlbObjectKey: (id: string) => `full/${id}`, mobileGlbObjectKey: (id: string) => `mobile/${id}`, usdzObjectKey: (id: string) => `usdz/${id}`,
  fbxToGlb: vi.fn(), gltfJsonToGlb: vi.fn(), objToGlb: vi.fn(), usdzToGlb: vi.fn(),
  blenderLineIdle: () => mocks.blenderLineIdle(), BLENDER_LINE_WAIT_MS: 660_000,
}));
import { handleJob, setRepairEnqueuer } from './pipeline.js';

const declared = { width: 1, depth: 1, height: 1 };
const input = Buffer.from('normalized');
const output = Buffer.from('repaired');
const nullPlane = { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null };
const v1Analysis = (bytes = input): AnalysisReport => ({
  schemaVersion: 1, inputHash: sha256(bytes), units: 'm', bounds: { min: [-.5, 0, -.5], max: [.5, 1, .5], ...declared },
  meshCount: 1, componentCount: 1, triangleCount: 10, surfaceArea: 5, boundaryEdgeCount: 4,
  nonManifoldEdgeCount: 0, branchedBoundaryCount: 0, loops: [], omittedLoopCount: 0,
  baseCoverage: 0, openBase: true, symmetry: { x: nullPlane, z: nullPlane, bestPlane: null },
  safetyLimitsHit: false, selector: 'heuristic-v1', strategy: { strategy: 'cap_base' }, operations: ['cap_base'], skipReasons: [],
});
type Alignment = NonNullable<AnalysisReportV2['alignment']>;
/** A scan without its back: 1 m wide, 0.4 m of the declared 1 m deep, turned 0.3 rad. */
const v2Analysis = (bytes = input, change: Partial<AnalysisReportV2> = {}, alignment: Partial<Alignment> = {}): AnalysisReportV2 => ({
  schemaVersion: 2, inputHash: sha256(bytes), units: 'm', bounds: { min: [-.5, 0, -.2], max: [.5, 1, .2], width: 1, depth: 0.4, height: 1 },
  meshCount: 1, componentCount: 1, triangleCount: 10, surfaceArea: 3, boundaryEdgeCount: 40,
  nonManifoldEdgeCount: 0, branchedBoundaryCount: 0, loops: [], omittedLoopCount: 0,
  baseCoverage: 0, openBase: false, symmetry: { x: nullPlane, z: nullPlane, bestPlane: null },
  safetyLimitsHit: false, selector: 'heuristic-v2', strategy: { strategy: 'cap_back' }, operations: ['cap_back'], skipReasons: [],
  declared,
  alignment: { yaw: 0.3, fit: 0.05, runnerUpGap: 0.2, width: 1, depth: 0.4, uncertain: false, opening: true, rivalOpening: false, ...alignment },
  openBack: { area: 0.9, projectedArea: 0.9, perimeter: 3.6, maxGap: 0.01, vertexCount: 40 },
  unsupported: [],
  ...change,
});
/** The re-analysis of a good v2 repair: aligned, full depth, closed. */
const v2After = (bytes: Buffer): AnalysisReportV2 => v2Analysis(bytes, {
  bounds: { min: [-.5, 0, -.5], max: [.5, 1, .5], width: 1, depth: 1, height: 1 }, boundaryEdgeCount: 0, triangleCount: 14, surfaceArea: 4,
  openBack: null, operations: [], strategy: { strategy: 'none' },
}, { yaw: 0, width: 1, depth: 1, opening: false });

const sourceJob: ProcessAssetJob = { type: 'process-asset', assetId: 'source', productId: 'product', rawObjectKey: 'raw', sourceFormat: 'GLB', declared: { width: 99, depth: 99, height: 99 } };
const v1Job: RepairAssetJob = { type: 'repair-asset', assetId: 'child', productId: 'product', sourceAssetId: 'source', inputHash: sha256(input), algorithmVersion: 'heuristic-v1' };
const v2Job: RepairAssetJob = { ...v1Job, algorithmVersion: 'heuristic-v2' };
const scaleIssue = { code: 'SCALE_MISMATCH', message: 'Model measures 1.00 × 0.40 × 1.00 m but the listing says 1.00 × 1.00 × 1.00 m.',
  params: { model: '1.00 × 0.40 × 1.00', listing: '1.00 × 1.00 × 1.00', units: 1 } };
const shallow = { width: 1, depth: 0.4, height: 1 };
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const enqueue = vi.fn();

beforeEach(async () => {
  vi.resetAllMocks();
  mocks.config.BLENDER_MODE = 'local';
  mocks.config.SCAN_REPAIR_VERSION = 'v2';
  mocks.config.SCAN_REPAIR_FLOOR_REMOVAL = 'off';
  const real = await vi.importActual<typeof Heuristic>('./repair/heuristic.js');
  mocks.gateV1.mockImplementation(real.assertRepairQuality);
  mocks.gateV2.mockImplementation(real.assertRepairQualityV2);
  mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared });
  mocks.getObject.mockResolvedValue(input);
  mocks.readGlb.mockResolvedValue({}); mocks.normalizeGlb.mockResolvedValue({}); mocks.writeGlb.mockResolvedValue(input);
  mocks.inspectGlb.mockResolvedValue({ size: declared, triangleCount: 10, hasDefaultScene: true, primitivesWithoutNormals: 0 });
  mocks.validateGlb.mockReturnValue([]);
  mocks.analyseScan.mockImplementation(async (bytes: Buffer) => v1Analysis(bytes));
  mocks.analyseScanV2.mockImplementation(async (bytes: Buffer) => (bytes.equals(output) ? v2After(bytes) : v2Analysis(bytes)));
  mocks.renderScan.mockResolvedValue(Object.fromEntries(VIEWS.map(v => [v, Buffer.from(v)])));
  mocks.putObject.mockImplementation(async (key: string) => `https://cdn/${key}`);
  mocks.createRepairChild.mockResolvedValue({ id: 'child', status: 'PENDING' });
  mocks.createPartialScanChild.mockResolvedValue({ id: 'child', status: 'PENDING' });
  mocks.claimRepair.mockResolvedValue('token'); mocks.heartbeatRepair.mockResolvedValue(true); mocks.finishRepair.mockResolvedValue(true);
  mocks.repairScan.mockResolvedValue({ glb: output, metrics: { newFaceCount: 2 } });
  mocks.repairScanV2.mockResolvedValue({ glb: output, metrics: { schemaVersion: 2, operations: ['cap_back'], newFaceCount: 2, yaw: 0.3, warnings: [] } });
  mocks.buildMobileDerivative.mockRejectedValue(new Error('optional mobile unavailable'));
  mocks.glbToUsdz.mockRejectedValue(new Error('optional USDZ unavailable'));
  enqueue.mockResolvedValue(undefined); setRepairEnqueuer(enqueue);
});

describe('checkpoint with SCAN_REPAIR_VERSION=v2', () => {
  it('analyses with v2 against the database declaration, stores that analysis and enqueues a v2 child', async () => {
    const result = await handleJob(sourceJob, log as never);
    expect(result).toMatchObject({ status: 'ADMIN_REVIEW', repairedAssetId: 'child' });
    expect(mocks.analyseScan).not.toHaveBeenCalled();
    expect(mocks.analyseScanV2).toHaveBeenCalledWith(input, declared, expect.any(AbortSignal));
    expect(mocks.saveRepairMetadata).toHaveBeenCalledWith('source', expect.objectContaining({ state: 'ANALYSED', analysis: v2Analysis() }));
    expect(mocks.createRepairChild).toHaveBeenCalledWith(expect.objectContaining({ algorithmVersion: 'heuristic-v2', analysis: v2Analysis(), declared }));
    expect(enqueue).toHaveBeenCalledWith(v2Job);
    expect(mocks.createPartialScanChild).not.toHaveBeenCalled();
  });
  it('with v1 (or unset) the checkpoint is today\'s: v1 analysis, no version passed to the child, a v1 job', async () => {
    for (const setting of ['v1', undefined]) {
      vi.clearAllMocks();
      (mocks.config as { SCAN_REPAIR_VERSION?: string }).SCAN_REPAIR_VERSION = setting;
      await handleJob(sourceJob, log as never);
      expect(mocks.analyseScanV2).not.toHaveBeenCalled();
      expect(mocks.analyseScan).toHaveBeenCalledWith(input, expect.any(AbortSignal));
      expect(mocks.createRepairChild.mock.calls[0]![0]).not.toHaveProperty('algorithmVersion');
      expect(enqueue).toHaveBeenCalledWith(v1Job);
    }
  });
});

describe('repair child version', () => {
  beforeEach(() => { mocks.writeGlb.mockResolvedValue(output); });
  it('a v2 job runs the v2 schema, repair, re-analysis and gate', async () => {
    mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: v2Analysis(), declared });
    const result = await handleJob(v2Job, log as never);
    expect(result).toMatchObject({ status: 'ADMIN_REVIEW', glbObjectKey: 'full/child' });
    expect(mocks.claimRepair).toHaveBeenCalledWith('child', 'heuristic-v2');
    expect(mocks.repairScanV2).toHaveBeenCalledWith(input, v2Analysis(), expect.any(AbortSignal));
    expect(mocks.analyseScanV2).toHaveBeenCalledWith(output, declared, expect.any(AbortSignal));
    expect(mocks.gateV2).toHaveBeenCalledWith(v2Analysis(), v2After(output));
    expect(mocks.repairScan).not.toHaveBeenCalled(); expect(mocks.analyseScan).not.toHaveBeenCalled(); expect(mocks.gateV1).not.toHaveBeenCalled();
    expect(mocks.finishRepair.mock.calls[0]![3]).toMatchObject({ state: 'COMPLETED', afterAnalysis: v2After(output), metrics: { yaw: 0.3 } });
    expect(mocks.updateAsset).not.toHaveBeenCalled();
  });
  it('a v1 job runs the v1 path even when the setting is v2', async () => {
    mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: v1Analysis(), declared });
    mocks.analyseScan.mockImplementation(async (bytes: Buffer) => (bytes.equals(output) ? { ...v1Analysis(bytes), boundaryEdgeCount: 0, triangleCount: 12, surfaceArea: 5.16 } : v1Analysis(bytes)));
    expect((await handleJob(v1Job, log as never)).status).toBe('ADMIN_REVIEW');
    expect(mocks.repairScan).toHaveBeenCalledWith(input, v1Analysis(), expect.any(AbortSignal));
    expect(mocks.analyseScan).toHaveBeenCalledWith(output, expect.any(AbortSignal));
    expect(mocks.gateV1).toHaveBeenCalledOnce();
    expect(mocks.repairScanV2).not.toHaveBeenCalled(); expect(mocks.analyseScanV2).not.toHaveBeenCalled(); expect(mocks.gateV2).not.toHaveBeenCalled();
  });
  it('a v2 job refuses a stored v1 analysis without running anything', async () => {
    mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: v1Analysis(), declared });
    await expect(handleJob(v2Job, log as never)).rejects.toThrow();
    expect(mocks.repairScanV2).not.toHaveBeenCalled();
  });
  it('a v2 strategy mismatch is a terminal rejection of the child, never retried', async () => {
    mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: v2Analysis(), declared });
    mocks.repairScanV2.mockRejectedValue(new ConversionError('Repair strategy does not match geometry guards', 'REPAIR_STRATEGY_MISMATCH'));
    const result = await handleJob(v2Job, log as never);
    expect(result).toMatchObject({ assetId: 'child', status: 'REJECTED' });
    const [, , update, metadata] = mocks.finishRepair.mock.calls[0]!;
    expect(update).toMatchObject({ status: 'REJECTED', rejectionReason: expect.stringContaining('REPAIR_VALIDATION') });
    expect(metadata).toMatchObject({ state: 'REJECTED', rejectionCode: 'REPAIR_VALIDATION' });
    expect(mocks.finishRepair.mock.calls.some(([, , u]) => u.status === 'FAILED')).toBe(false);
  });
  it('a v2 gate refusal is a terminal rejection', async () => {
    mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: v2Analysis(), declared });
    mocks.analyseScanV2.mockImplementation(async (bytes: Buffer) => ({ ...v2After(bytes), bounds: { min: [-.5, 0, -.75], max: [.5, 1, .75], width: 1, depth: 1.5, height: 1 } }));
    const result = await handleJob(v2Job, log as never);
    expect(result).toMatchObject({ status: 'REJECTED', reason: expect.stringContaining('REPAIR_BOUNDS_CHANGED') });
    expect(mocks.putObject).not.toHaveBeenCalled();
  });
});

describe('OC-11 floor removal wiring (SCAN_REPAIR_FLOOR_REMOVAL)', () => {
  const floor = { measured: true, reason: null, cell: 0.005, lowest: 0, footprintArea: 1, layer: null, above: null,
    profile: { step: 0.001, top: [1], front: [1], side: [1] }, flatBottom: { area: 0, width: 0 } };
  it('on: the checkpoint asks the v2 analysis to measure the floor', async () => {
    mocks.config.SCAN_REPAIR_FLOOR_REMOVAL = 'on';
    await handleJob(sourceJob, log as never);
    expect(mocks.analyseScanV2).toHaveBeenCalledWith(input, declared, expect.any(AbortSignal), { floor: true });
  });
  it('on with v1: nothing of v2 runs', async () => {
    mocks.config.SCAN_REPAIR_FLOOR_REMOVAL = 'on';
    mocks.config.SCAN_REPAIR_VERSION = 'v1';
    await handleJob(sourceJob, log as never);
    expect(mocks.analyseScanV2).not.toHaveBeenCalled();
  });
  it('a child whose root was measured is measured too, whatever the setting says now', async () => {
    mocks.writeGlb.mockResolvedValue(output);
    const root = v2Analysis(input, { fusedFloor: floor });
    mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: root, declared });
    await handleJob(v2Job, log as never);
    expect(mocks.analyseScanV2).toHaveBeenCalledWith(output, declared, expect.any(AbortSignal), { floor: true });
  });
  it('a child whose root was not measured is analysed exactly as before, even with the setting on', async () => {
    mocks.config.SCAN_REPAIR_FLOOR_REMOVAL = 'on';
    mocks.writeGlb.mockResolvedValue(output);
    mocks.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis: v2Analysis(), declared });
    await handleJob(v2Job, log as never);
    expect(mocks.analyseScanV2.mock.calls).toEqual([[output, declared, expect.any(AbortSignal)]]);
  });
});

describe('size check for partial scans (D1)', () => {
  const todaysRejection = {
    status: 'REJECTED', rejectionReason: JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: scaleIssue.params }], text: scaleIssue.message }),
    triangleCount: 10, fileSize: input.length, bounds: shallow, processingMs: expect.any(Number),
  };
  beforeEach(() => {
    mocks.inspectGlb.mockResolvedValue({ size: shallow, triangleCount: 10, hasDefaultScene: true, primitivesWithoutNormals: 0 });
    mocks.validateGlb.mockReturnValue([scaleIssue]);
  });
  /** The size check's marks on the root: before the rejection, and its end without a child. */
  const running = ['source', { sizeCheck: 'RUNNING', sizeCheckAt: expect.any(String), sizeCheckUntil: expect.any(String) }];
  const noRepair = ['source', { sizeCheck: 'NO_REPAIR' }];
  /** The row ends as today's rejection and nothing of D1 is written; `marks`: the size check's marks, none if not analysed. */
  function expectTodaysRejectionOnly(result: Awaited<ReturnType<typeof handleJob>>, marks: unknown[][] = []) {
    // Today's reason is whatever validateGlb reported, encoded as today.
    const reason = issueReason(mocks.validateGlb.mock.results[0]!.value);
    expect(result).toEqual({ assetId: 'source', status: 'REJECTED', reason,
      triangleCount: 10, fileSize: input.length, bounds: shallow, processingMs: expect.any(Number) });
    expect(mocks.updateAsset.mock.calls.filter(([, u]) => !['CONVERTING', 'VALIDATING'].includes(u.status)))
      .toEqual([['source', { ...todaysRejection, rejectionReason: reason }]]);
    expect(mocks.putObject).not.toHaveBeenCalled();
    expect(mocks.saveRepairMetadata.mock.calls).toEqual(marks);
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  }

  it('a too-shallow partial scan stays rejected as today, keeps its model and gets a v2 child', async () => {
    const result = await handleJob(sourceJob, log as never);
    expect(result).toEqual({ assetId: 'source', status: 'REJECTED', reason: todaysRejection.rejectionReason,
      triangleCount: 10, fileSize: input.length, bounds: shallow, processingMs: expect.any(Number), repairedAssetId: 'child' });
    // 1. Today's rejection, exactly, before any Blender time is spent.
    expect(mocks.updateAsset.mock.calls.slice(2)).toEqual([['source', todaysRejection]]);
    expect(mocks.updateAsset.mock.invocationCallOrder[2]).toBeLessThan(mocks.analyseScanV2.mock.invocationCallOrder[0]!);
    // 0. The size check's mark, before the rejection: no reader sees the rejection without it.
    expect(mocks.saveRepairMetadata.mock.calls).toEqual([running]);
    expect(mocks.saveRepairMetadata.mock.invocationCallOrder[0]).toBeLessThan(mocks.updateAsset.mock.invocationCallOrder[2]!);
    expect(mocks.analyseScanV2).toHaveBeenCalledWith(input, declared, expect.any(AbortSignal));
    // 2. The normalised model in storage, then 3. the key, metadata and child in one transaction, then 4. the job.
    expect(mocks.putObject).toHaveBeenCalledExactlyOnceWith('full/source', input, 'model/gltf-binary');
    expect(mocks.createPartialScanChild).toHaveBeenCalledExactlyOnceWith(
      { sourceAssetId: 'source', productId: 'product', inputHash: sha256(input), normalizedInputKey: 'full/source',
        analysis: v2Analysis(), declared, algorithmVersion: 'heuristic-v2' },
      { normalizedInputKey: 'full/source', metadata: { schemaVersion: 1, state: 'ANALYSED', analysis: v2Analysis(), before: null, partialScan: { faces: ['back'] },
        // OC-07 07e: the closed-side record goes with it (here: no capture facts, and the mocked model cannot be measured).
        sizeCheck: 'REPAIR_CHILD', closedSide: { schemaVersion: 1, code: null, basis: [], side: null, phone: 'UNKNOWN', file: null } } },
    );
    expect(mocks.putObject.mock.invocationCallOrder[0]).toBeLessThan(mocks.createPartialScanChild.mock.invocationCallOrder[0]!);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(v2Job);
    expect(mocks.markRepairEnqueued).toHaveBeenCalledWith('child');
    // No public URL, no derivatives, no other root metadata (the child's mark is in the transaction), no ordinary child.
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.saveRepairMetadata.mock.calls).toEqual([running]);
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
    expect(mocks.updateAsset.mock.calls.some(([, u]) => u.status === 'FAILED' || 'glbUrl' in u || 'glbObjectKey' in u)).toBe(false);
  });

  it.each([
    // 1.35 × hypot(1.0, 0.6) = 1.574: a wardrobe is taller than its footprint's diagonal allows, and is no unit error.
    ['a wardrobe', { width: 1.0, depth: 0.6, height: 2.0 }, { width: 1.0, depth: 0.3, height: 2.0 }],
    ['a bookcase', { width: 0.8, depth: 0.3, height: 1.8 }, { width: 0.8, depth: 0.15, height: 1.8 }],
  ])('%s taller than its footprint is analysed and gets its child', async (_name, tall, scanned) => {
    mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared: tall });
    mocks.inspectGlb.mockResolvedValue({ size: scanned, triangleCount: 10, hasDefaultScene: true, primitivesWithoutNormals: 0 });
    const report = v2Analysis();
    mocks.analyseScanV2.mockResolvedValue({ ...report, declared: tall,
      bounds: { ...report.bounds, width: scanned.width, depth: scanned.depth, height: scanned.height },
      alignment: { ...report.alignment!, width: scanned.width, depth: scanned.depth } });
    const result = await handleJob(sourceJob, log as never);
    expect(mocks.analyseScanV2).toHaveBeenCalledWith(input, tall, expect.any(AbortSignal));
    expect(result).toMatchObject({ status: 'REJECTED', repairedAssetId: 'child' });
  });

  it('the RUNNING mark says when the check has ended at the latest: the Blender line wait, the analysis timeout and a margin (review M3)', async () => {
    const before = Date.now();
    await handleJob(sourceJob, log as never);
    const [, mark] = mocks.saveRepairMetadata.mock.calls[0] as [string, { sizeCheck: string; sizeCheckAt: string; sizeCheckUntil: string }];
    const at = Date.parse(mark.sizeCheckAt), until = Date.parse(mark.sizeCheckUntil);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
    expect(until - at).toBe(660_000 + mocks.config.SCAN_CHECKPOINT_TIMEOUT_MS + 300_000);
  });

  it('a failed enqueue keeps the committed child for the sweeper', async () => {
    enqueue.mockRejectedValue(new Error('Redis unavailable'));
    expect((await handleJob(sourceJob, log as never)).repairedAssetId).toBe('child');
    expect(mocks.markRepairEnqueued).not.toHaveBeenCalled();
  });

  it('an existing terminal child is not enqueued again', async () => {
    mocks.createPartialScanChild.mockResolvedValue({ id: 'child', status: 'ADMIN_REVIEW' });
    expect((await handleJob(sourceJob, log as never)).repairedAssetId).toBe('child');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ['setting v1', () => { mocks.config.SCAN_REPAIR_VERSION = 'v1'; }],
    ['Blender off', () => { mocks.config.BLENDER_MODE = 'off'; }],
    ['a second validation issue', () => { mocks.validateGlb.mockReturnValue([scaleIssue, { code: 'TRIANGLES_OVER_BUDGET', message: 'too many' }]); }],
    ['not a vendor scan', () => { mocks.getScanTarget.mockResolvedValue({ tier: 'TIER1_TEAM', repairSourceAssetId: null, declared }); }],
    ['a repair child', () => { mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: 'parent', declared }); }],
  ])('%s: today\'s rejection, no analysis', async (_name, arrange) => {
    arrange();
    expectTodaysRejectionOnly(await handleJob(sourceJob, log as never));
    expect(mocks.analyseScanV2).not.toHaveBeenCalled(); expect(mocks.analyseScan).not.toHaveBeenCalled();
  });

  it.each([
    // 1.35 × hypot(1, 1) = 1.909
    ['an extent beyond 1.35 × the declared diagonal', { width: 1.95, depth: 0.4, height: 1 }],
    ['a height beyond 1.35 × declared', { width: 1, depth: 0.4, height: 1.36 }],
    ['centimetres', { width: 100, depth: 40, height: 100 }],
  ])('unit error (%s): today\'s rejection without analysis', async (_name, size) => {
    mocks.inspectGlb.mockResolvedValue({ size, triangleCount: 10, hasDefaultScene: true, primitivesWithoutNormals: 0 });
    const result = await handleJob(sourceJob, log as never);
    expect(result).toMatchObject({ status: 'REJECTED', bounds: size });
    expect(result).not.toHaveProperty('repairedAssetId');
    expect(mocks.analyseScanV2).not.toHaveBeenCalled();
    expect(mocks.putObject).not.toHaveBeenCalled(); expect(mocks.createPartialScanChild).not.toHaveBeenCalled();
    // Nothing is checked, so nothing is marked: the phone shows the rejection at once.
    expect(mocks.saveRepairMetadata).not.toHaveBeenCalled();
  });

  it.each([
    ['analysis throwing', () => { mocks.analyseScanV2.mockRejectedValue(new Error('Blender failed')); }],
    ['analysis timing out', () => { mocks.analyseScanV2.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError')); }],
    ['Blender unavailable at run time', () => { mocks.analyseScanV2.mockRejectedValue(new ConversionError('Blender is unavailable', 'BLENDER_UNAVAILABLE')); }],
    ['alignment uncertain', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, { operations: [], strategy: { strategy: 'none' } }, { uncertain: true })); }],
    ['no alignment', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, { alignment: null, operations: [], strategy: { strategy: 'none' } })); }],
    ['no cap_back', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, { openBack: null, operations: ['fill_holes'], strategy: { strategy: 'fill_holes' } })); }],
    ['aligned width above 1.35×', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, {}, { width: 1.4 })); }],
    ['aligned width below 1/1.35', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, {}, { width: 0.7 })); }],
    ['height above 1.35×', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, { bounds: { min: [-.5, 0, -.2], max: [.5, 1.4, .2], width: 1, depth: 0.4, height: 1.4 } })); }],
    ['height below 1/1.35', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, { bounds: { min: [-.5, 0, -.2], max: [.5, 0.7, .2], width: 1, depth: 0.4, height: 0.7 } })); }],
    ['aligned depth above 1.35×', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, {}, { depth: 1.4 })); }],
    ['aligned depth unknown', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, {}, { depth: null })); }],
    ['an analysis of other bytes', () => { mocks.analyseScanV2.mockResolvedValue(v2Analysis(Buffer.from('other'))); }],
  ])('%s: today\'s rejection, no D1 write, the check marked ended', async (_name, arrange) => {
    arrange();
    expectTodaysRejectionOnly(await handleJob(sourceJob, log as never), [running, noRepair]);
    expect(mocks.analyseScanV2).toHaveBeenCalledOnce();
    expect(mocks.createPartialScanChild).not.toHaveBeenCalled();
    // RUNNING before the rejection; NO_REPAIR after the analysis.
    expect(mocks.saveRepairMetadata.mock.invocationCallOrder[0]).toBeLessThan(mocks.updateAsset.mock.invocationCallOrder[2]!);
    expect(mocks.saveRepairMetadata.mock.invocationCallOrder[1]).toBeGreaterThan(mocks.analyseScanV2.mock.invocationCallOrder[0]!);
  });

  it('the end mark failing to store never fails the job: the rejection stands', async () => {
    mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, { operations: [], strategy: { strategy: 'none' } }, { uncertain: true }));
    mocks.saveRepairMetadata.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('connection reset'));
    const result = await handleJob(sourceJob, log as never);
    expect(result).toMatchObject({ status: 'REJECTED' });
    expect(result).not.toHaveProperty('repairedAssetId');
    expect(mocks.updateAsset.mock.calls.some(([, u]) => u.status === 'FAILED')).toBe(false);
  });

  it.each([
    ['depth just inside 1.35×', {}, { depth: 1.35 }],
    ['width just inside 1.35×', {}, { width: 1.35 }],
    ['a combo with cap_back', { operations: ['cap_back', 'fill_holes'], strategy: { strategy: 'combo' } }, {}],
  ] as [string, Partial<AnalysisReportV2>, Partial<Alignment>][])('%s is a partial scan', async (_name, change, alignment) => {
    mocks.analyseScanV2.mockResolvedValue(v2Analysis(input, change, alignment));
    expect((await handleJob(sourceJob, log as never)).repairedAssetId).toBe('child');
  });

  it('child creation throwing: the transaction rolled back, today\'s rejection stands, never FAILED', async () => {
    mocks.createPartialScanChild.mockRejectedValue(new Error('deadlock detected'));
    const result = await handleJob(sourceJob, log as never);
    expect(result).toEqual({ assetId: 'source', status: 'REJECTED', reason: todaysRejection.rejectionReason,
      triangleCount: 10, fileSize: input.length, bounds: shallow, processingMs: expect.any(Number) });
    expect(mocks.updateAsset.mock.calls.filter(([, u]) => !['CONVERTING', 'VALIDATING'].includes(u.status))).toEqual([['source', todaysRejection]]);
    expect(enqueue).not.toHaveBeenCalled();
    expect(mocks.saveRepairMetadata.mock.calls).toEqual([running, noRepair]);
  });

  it('storage failing before the transaction: today\'s rejection stands', async () => {
    mocks.putObject.mockRejectedValue(new Error('S3 down'));
    const result = await handleJob(sourceJob, log as never);
    expect(result).not.toHaveProperty('repairedAssetId');
    expect(result.status).toBe('REJECTED');
    expect(mocks.createPartialScanChild).not.toHaveBeenCalled();
    expect(mocks.updateAsset.mock.calls.some(([, u]) => u.status === 'FAILED')).toBe(false);
    expect(mocks.saveRepairMetadata.mock.calls).toEqual([running, noRepair]);
  });
});

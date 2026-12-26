/**
 * OC-07 07e wiring: the closed-side record of a root vendor scan is stored before the scan reaches review (also with Blender
 * off), never for anything else, never as a repair. Same mocking as pipeline.repair-v2.test.ts; the measurement is mocked,
 * the rule (`closedSideRecord`) is the real one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessAssetJob } from '@keyif/jobs';
import { sha256, type AnalysisReportV2 } from './repair/contracts.js';
import type * as ClosedSide from './repair/closed-side.js';
const mocks = vi.hoisted(() => ({
  updateAsset: vi.fn(), assertObjectAssetTarget: vi.fn(), getScanTarget: vi.fn(), saveRepairMetadata: vi.fn(),
  createRepairChild: vi.fn(), createPartialScanChild: vi.fn(), getRepairTarget: vi.fn(), claimRepair: vi.fn(), heartbeatRepair: vi.fn(),
  finishRepair: vi.fn(), markRepairEnqueued: vi.fn(), markRepairUnavailable: vi.fn(), promoteAsset: vi.fn(), query: vi.fn(),
  getObject: vi.fn(), putObject: vi.fn(), putReviewObject: vi.fn(), analyseScan: vi.fn(), analyseScanV2: vi.fn(),
  repairScan: vi.fn(), repairScanV2: vi.fn(), renderScan: vi.fn(), measureClosedSide: vi.fn(),
  readGlb: vi.fn(), normalizeGlb: vi.fn(), writeGlb: vi.fn(), inspectGlb: vi.fn(), validateGlb: vi.fn(),
  computeHeightMap: vi.fn(), buildMobileDerivative: vi.fn(), glbToUsdz: vi.fn(), blenderLineIdle: vi.fn(),
  config: { BLENDER_MODE: 'local', SCAN_REPAIR_VERSION: 'v2', ASSET_MAX_TRIANGLES: 50000, ASSET_MAX_FILE_BYTES: 5242880, ASSET_MAX_TEXTURE_PX: 2048, REPAIR_TASK_TIMEOUT_MS: 900_000, SCAN_CHECKPOINT_TIMEOUT_MS: 480_000 },
}));
vi.mock('./config.js', () => ({ config: mocks.config }));
vi.mock('./model-child.js', () => import('../test/support/in-process-model.js'));
vi.mock('./db.js', () => ({ ...mocks, pool: { query: mocks.query } }));
vi.mock('./storage.js', () => mocks);
vi.mock('./glb.js', () => ({ ...mocks, buildParametricBox: vi.fn() }));
vi.mock('./repair/analyse.js', () => ({ analyseScan: mocks.analyseScan, analyseScanV2: mocks.analyseScanV2 }));
vi.mock('./repair/repair.js', () => ({ repairScan: mocks.repairScan, repairScanV2: mocks.repairScanV2 }));
vi.mock('./repair/render.js', () => ({ renderScan: mocks.renderScan }));
vi.mock('./repair/closed-side.js', async (original) => ({ ...(await original<typeof ClosedSide>()), measureClosedSide: mocks.measureClosedSide }));
vi.mock('./convert.js', () => ({
  ConversionError: class extends Error { code: string; constructor(message: string, code = 'CONVERSION_FAILED') { super(message); this.code = code; } }, glbToUsdz: mocks.glbToUsdz,
  fullGlbObjectKey: (id: string) => `full/${id}`, mobileGlbObjectKey: (id: string) => `mobile/${id}`, usdzObjectKey: (id: string) => `usdz/${id}`,
  fbxToGlb: vi.fn(), gltfJsonToGlb: vi.fn(), objToGlb: vi.fn(), usdzToGlb: vi.fn(),
  blenderLineIdle: () => mocks.blenderLineIdle(),
}));
import { handleJob, setRepairEnqueuer } from './pipeline.js';

const declared = { width: 0.47, depth: 0.54, height: 0.99 };
const input = Buffer.from('normalized');
const nullPlane = { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null };
/** The chair's analysis with a right listing: closed, aligned, no opening, nothing to do. */
const closedAnalysis = (): AnalysisReportV2 => ({
  schemaVersion: 2, inputHash: sha256(input), units: 'm', bounds: { min: [-0.23, 0, -0.27], max: [0.23, 0.99, 0.27], width: 0.47, depth: 0.54, height: 0.99 },
  meshCount: 1, componentCount: 1, triangleCount: 25000, surfaceArea: 0.98, boundaryEdgeCount: 0,
  nonManifoldEdgeCount: 0, branchedBoundaryCount: 0, loops: [], omittedLoopCount: 0,
  baseCoverage: 1, openBase: false, symmetry: { x: nullPlane, z: nullPlane, bestPlane: null },
  safetyLimitsHit: false, selector: 'heuristic-v2', strategy: { strategy: 'none' }, operations: [], skipReasons: [],
  declared, alignment: { yaw: -0.017, fit: 0.988, runnerUpGap: 0.1, width: 0.47, depth: 0.54, uncertain: false, opening: false, rivalOpening: false },
  openBack: null, unsupported: [],
});
/**
 * Measurements of a closed scan whose unseen side is coarse, plain and off the floor at one corner (the chair's numbers). Side
 * names are the review renders' (review M2): the chair's own back is at -Z, which the render called "front" shows.
 */
const chairSignals: ClosedSide.FileSignals = {
  closed: true, boundaryEdgeCount: 0, yaw: -0.018, height: 0.987,
  corners: { 'back-left': 0, 'back-right': 0.0008, 'front-left': 0.0146, 'front-right': 0.1805 },
  sides: {
    back: { area: 0.2555, triangles: 10345, trianglesPerM2: 40486, contrast: 0.01022 },
    front: { area: 0.2455, triangles: 1957, trianglesPerM2: 7971, contrast: 0.00606 },
    left: { area: 0.0617, triangles: 1123, trianglesPerM2: 18195, contrast: 0.01011 },
    right: { area: 0.0854, triangles: 5444, trianglesPerM2: 63734, contrast: 0.01730 },
  },
};
const seenSignals: ClosedSide.FileSignals = { ...chairSignals, sides: { ...chairSignals.sides, front: { ...chairSignals.sides.back } } };
const noPass = { schemaVersion: 1, userCompletedScanPass: false, shotsTaken: 23, scanPasses: 1, completedScanPasses: 0 };
const job: ProcessAssetJob = { type: 'process-asset', assetId: 'source', productId: 'product', rawObjectKey: 'raw', sourceFormat: 'GLB', declared: { width: 99, depth: 99, height: 99 } };
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const enqueue = vi.fn();
const closedSideSaves = () => mocks.saveRepairMetadata.mock.calls.filter(([, metadata]) => 'closedSide' in metadata);
const reviewUpdate = () => mocks.updateAsset.mock.invocationCallOrder[mocks.updateAsset.mock.calls.findIndex(([, u]) => u.status === 'ADMIN_REVIEW')]!;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.config.BLENDER_MODE = 'local';
  mocks.config.SCAN_REPAIR_VERSION = 'v2';
  mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared, captureFacts: null });
  mocks.getObject.mockResolvedValue(input);
  mocks.readGlb.mockResolvedValue({}); mocks.normalizeGlb.mockResolvedValue({}); mocks.writeGlb.mockResolvedValue(input);
  mocks.inspectGlb.mockResolvedValue({ size: declared, triangleCount: 25000, hasDefaultScene: true, primitivesWithoutNormals: 0 });
  mocks.validateGlb.mockReturnValue([]);
  mocks.analyseScanV2.mockResolvedValue(closedAnalysis());
  mocks.renderScan.mockResolvedValue({ front: Buffer.from('f'), back: Buffer.from('b'), left: Buffer.from('l'), right: Buffer.from('r'), top: Buffer.from('t'), bottom: Buffer.from('u') });
  mocks.putObject.mockImplementation(async (key: string) => `https://cdn/${key}`);
  mocks.measureClosedSide.mockResolvedValue(chairSignals);
  mocks.buildMobileDerivative.mockRejectedValue(new Error('optional'));
  mocks.glbToUsdz.mockRejectedValue(new Error('optional'));
  enqueue.mockResolvedValue(undefined); setRepairEnqueuer(enqueue);
});

describe('the closed-side record of a root vendor scan', () => {
  it('the chair, with a right listing and an old app: flagged from the file, stored before review, and no repair child', async () => {
    const result = await handleJob(job, log as never);
    expect(result).toMatchObject({ status: 'ADMIN_REVIEW' });
    expect(result).not.toHaveProperty('repairedAssetId', expect.any(String));
    const [[, { closedSide }]] = closedSideSaves() as [[string, { closedSide: ClosedSide.ClosedSideRecord }]];
    expect(closedSide).toMatchObject({ schemaVersion: 1, code: 'CLOSED_SIDE_SUSPECTED', basis: ['FILE_SIGNALS'], side: 'front', phone: 'UNKNOWN' });
    expect(closedSide.file).toMatchObject({ closed: true, corners: { 'front-right': 0.1805 } });
    expect(mocks.saveRepairMetadata.mock.invocationCallOrder[mocks.saveRepairMetadata.mock.calls.findIndex(([, m]) => 'closedSide' in m)]!).toBeLessThan(reviewUpdate());
    // Never a repair: the strategy stays none and no child is made.
    expect(mocks.createRepairChild).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ basis: ['FILE_SIGNALS'], side: 'front' }), expect.stringContaining('not repaired'));
  });

  it('the phone\'s "no completed pass" flags a scan the file does not', async () => {
    mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared, captureFacts: noPass });
    mocks.measureClosedSide.mockResolvedValue(seenSignals);
    await handleJob(job, log as never);
    expect(closedSideSaves()[0]![1].closedSide).toMatchObject({ code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS'], side: null, phone: 'NO_SCAN_PASS' });
  });

  it('with Blender off the record is still stored (it needs no Blender)', async () => {
    mocks.config.BLENDER_MODE = 'off';
    mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared, captureFacts: noPass });
    expect(await handleJob(job, log as never)).toMatchObject({ status: 'ADMIN_REVIEW' });
    expect(mocks.analyseScanV2).not.toHaveBeenCalled();
    expect(closedSideSaves()[0]![1].closedSide).toMatchObject({ code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS', 'FILE_SIGNALS'] });
  });

  it('a failed measurement is logged and leaves the phone\'s fact to decide; it never rejects the scan', async () => {
    mocks.measureClosedSide.mockRejectedValue(new Error('texture unreadable'));
    mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared, captureFacts: noPass });
    expect(await handleJob(job, log as never)).toMatchObject({ status: 'ADMIN_REVIEW' });
    expect(closedSideSaves()[0]![1].closedSide).toMatchObject({ code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS'], file: null });
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'source' }), expect.stringContaining('closed-side measurement failed'));
  });

  it('nothing suspected is stored as such, so a reader can tell "checked" from "never checked"', async () => {
    mocks.measureClosedSide.mockResolvedValue(seenSignals);
    mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared,
      captureFacts: { ...noPass, userCompletedScanPass: true, completedScanPasses: 1 } });
    await handleJob(job, log as never);
    expect(closedSideSaves()[0]![1].closedSide).toMatchObject({ code: null, basis: [], phone: 'SCAN_PASS' });
  });

  it('a failed write of the record fails the job (retried) rather than sending the scan to review without it', async () => {
    mocks.saveRepairMetadata.mockImplementation(async (_id: string, metadata: Record<string, unknown>) => {
      if ('closedSide' in metadata) throw new Error('database unavailable');
    });
    await expect(handleJob(job, log as never)).rejects.toThrow('database unavailable');
    expect(mocks.updateAsset.mock.calls.some(([, u]) => u.status === 'ADMIN_REVIEW')).toBe(false);
    expect(mocks.updateAsset).toHaveBeenLastCalledWith('source', expect.objectContaining({ status: 'FAILED' }));
  });

  it.each([
    ['a repair child', { tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: 'parent' }],
    ['a photo model', { tier: 'TIER3_PHOTO_MODEL', repairSourceAssetId: null }],
    ['a team model', { tier: 'TIER1_TEAM', repairSourceAssetId: null }],
  ])('%s gets no record and no measurement', async (_name, target) => {
    mocks.getScanTarget.mockResolvedValue({ ...target, declared, captureFacts: noPass });
    await handleJob(job, log as never);
    expect(mocks.measureClosedSide).not.toHaveBeenCalled();
    expect(closedSideSaves()).toEqual([]);
  });

  it('a plain rejection stores no record: the scan does not go to review', async () => {
    mocks.validateGlb.mockReturnValue([{ code: 'TRIANGLES_OVER_BUDGET', message: 'too many' }]);
    mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared, captureFacts: noPass });
    expect(await handleJob(job, log as never)).toMatchObject({ status: 'REJECTED' });
    expect(closedSideSaves()).toEqual([]);
  });
});

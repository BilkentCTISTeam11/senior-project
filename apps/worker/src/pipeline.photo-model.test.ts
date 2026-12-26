/**
 * OC-10a part 10: process-asset for an asset of tier TIER3_PHOTO_MODEL (a vendor accepted a version of a photo model).
 * Same mocking as pipeline.repair-v2.test.ts. What must hold: the file is validated at the product's DECLARED size (the
 * model was built to it), stored and sent to ADMIN_REVIEW with its mobile and USDZ files tried; no scan analysis, no
 * before-previews (review renders), no repair child, no partial-scan child, whatever the repair settings say. The judge
 * is the API's and enrols TIER3_VENDOR_SCAN only (judge-store.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessAssetJob } from '@keyif/jobs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Detail } from './catalog-import/live-mirror-input.js';
const mocks = vi.hoisted(() => ({
  updateAsset: vi.fn(), assertObjectAssetTarget: vi.fn(), getScanTarget: vi.fn(), saveRepairMetadata: vi.fn(),
  createRepairChild: vi.fn(), createPartialScanChild: vi.fn(), getRepairTarget: vi.fn(), claimRepair: vi.fn(), heartbeatRepair: vi.fn(),
  finishRepair: vi.fn(), markRepairEnqueued: vi.fn(), markRepairUnavailable: vi.fn(), promoteAsset: vi.fn(), query: vi.fn(),
  getObject: vi.fn(), putObject: vi.fn(), putReviewObject: vi.fn(), analyseScan: vi.fn(), analyseScanV2: vi.fn(),
  repairScan: vi.fn(), repairScanV2: vi.fn(), renderScan: vi.fn(),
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
vi.mock('./convert.js', () => ({
  ConversionError: class extends Error { code: string; constructor(message: string, code = 'CONVERSION_FAILED') { super(message); this.code = code; } }, glbToUsdz: mocks.glbToUsdz,
  fullGlbObjectKey: (id: string) => `full/${id}`, mobileGlbObjectKey: (id: string) => `mobile/${id}`, usdzObjectKey: (id: string) => `usdz/${id}`,
  fbxToGlb: vi.fn(), gltfJsonToGlb: vi.fn(), objToGlb: vi.fn(), usdzToGlb: vi.fn(),
  blenderLineIdle: () => mocks.blenderLineIdle(),
}));
import { handleJob, setRepairEnqueuer } from './pipeline.js';

/** The size in the database (the product's declared size) is what the file is checked against, not the job's copy. */
const declared = { width: 0.6, depth: 0.55, height: 0.8 };
const glb = Buffer.from('glTF photo model');
const job: ProcessAssetJob = { type: 'process-asset', assetId: 'model', productId: 'product', rawObjectKey: 'products/product/raw/x-0123456789ab.glb', sourceFormat: 'GLB', declared: { width: 9, depth: 9, height: 9 } };
const scaleIssue = { code: 'SCALE_MISMATCH', message: 'Model measures 0.60 × 0.30 × 0.80 m but the listing says 0.60 × 0.55 × 0.80 m.' };
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const enqueue = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  mocks.config.BLENDER_MODE = 'local';
  mocks.config.SCAN_REPAIR_VERSION = 'v2';
  mocks.getScanTarget.mockResolvedValue({ tier: 'TIER3_PHOTO_MODEL', repairSourceAssetId: null, declared });
  mocks.getObject.mockResolvedValue(glb);
  mocks.readGlb.mockResolvedValue({}); mocks.normalizeGlb.mockResolvedValue({}); mocks.writeGlb.mockResolvedValue(glb);
  mocks.inspectGlb.mockResolvedValue({ size: declared, triangleCount: 1200, hasDefaultScene: true, primitivesWithoutNormals: 0 });
  mocks.validateGlb.mockReturnValue([]);
  mocks.putObject.mockImplementation(async (key: string) => `https://cdn/${key}`);
  mocks.buildMobileDerivative.mockRejectedValue(new Error('optional mobile unavailable'));
  mocks.glbToUsdz.mockRejectedValue(new Error('optional USDZ unavailable'));
  enqueue.mockResolvedValue(undefined); setRepairEnqueuer(enqueue);
});

const noScanExtras = () => {
  expect(mocks.analyseScan).not.toHaveBeenCalled();
  expect(mocks.analyseScanV2).not.toHaveBeenCalled();
  expect(mocks.renderScan).not.toHaveBeenCalled();
  expect(mocks.putReviewObject).not.toHaveBeenCalled();
  expect(mocks.saveRepairMetadata).not.toHaveBeenCalled();
  expect(mocks.createRepairChild).not.toHaveBeenCalled();
  expect(mocks.createPartialScanChild).not.toHaveBeenCalled();
  expect(enqueue).not.toHaveBeenCalled();
};

describe('OC-10a part 10: process-asset for TIER3_PHOTO_MODEL', () => {
  it('validated at the declared size, stored, ADMIN_REVIEW; no analysis, no review renders, no repair child (Blender on, repair v2 on)', async () => {
    const result = await handleJob(job, log as never);
    expect(result).toMatchObject({ assetId: 'model', status: 'ADMIN_REVIEW', glbObjectKey: 'full/model' });
    expect(result).not.toHaveProperty('repairedAssetId', expect.anything());
    expect(mocks.validateGlb).toHaveBeenCalledWith(expect.anything(), glb.length, expect.anything(), declared);
    expect(mocks.updateAsset).toHaveBeenCalledWith('model', expect.objectContaining({ status: 'ADMIN_REVIEW', glbObjectKey: 'full/model' }));
    noScanExtras();
  });

  it('a scale mismatch is today\'s rejection, with no partial-scan child (that path is for a scan only)', async () => {
    mocks.validateGlb.mockReturnValue([scaleIssue]);
    const result = await handleJob(job, log as never);
    expect(result).toMatchObject({ status: 'REJECTED' });
    expect(result).not.toHaveProperty('repairedAssetId');
    expect(mocks.putObject).not.toHaveBeenCalled();
    noScanExtras();
  });

  it('with Blender off nothing is recorded as a skipped scan analysis either', async () => {
    mocks.config.BLENDER_MODE = 'off';
    expect(await handleJob(job, log as never)).toMatchObject({ status: 'ADMIN_REVIEW' });
    noScanExtras();
  });

  it('the live-mirror input knows the tier (a closed zod enum; read as text: the schema is not exported)', () => {
    const source = readFileSync(fileURLToPath(new URL('./catalog-import/live-mirror-input.ts', import.meta.url)), 'utf8');
    expect(source).toMatch(/tier: z\.enum\(\['TIER1_TEAM', 'TIER2_PARAMETRIC', 'TIER3_VENDOR_SCAN', 'TIER3_PHOTO_MODEL'\]\)/);
    const tier: NonNullable<Detail['asset']>['tier'] = 'TIER3_PHOTO_MODEL';
    expect(tier).toBe('TIER3_PHOTO_MODEL');
  });
});

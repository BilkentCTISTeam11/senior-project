import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { updateAsset, putObject, getObject, promoteAsset, assertObjectAssetTarget } = vi.hoisted(() => ({
  updateAsset: vi.fn(), putObject: vi.fn(), getObject: vi.fn(), promoteAsset: vi.fn(), assertObjectAssetTarget: vi.fn(),
}));
vi.mock('./db.js', () => ({ updateAsset, promoteAsset, assertObjectAssetTarget }));
vi.mock('./storage.js', () => ({ putObject, getObject }));

import type { AssetJob } from '@keyif/jobs';
import * as glb from './glb.js';
import * as convert from './convert.js';
import { handleJob, tryBuildMobileDerivative } from './pipeline.js';

describe('mobile derivative failure', () => {
  it('logs a warning without changing a validated asset', async () => {
    const warn = vi.fn();
    await tryBuildMobileDerivative('asset', 'product', Buffer.from('invalid GLB'), { warn } as never);
    expect(warn).toHaveBeenCalledOnce();
    expect(updateAsset).not.toHaveBeenCalled();
    expect(putObject).not.toHaveBeenCalled();
  });
});


beforeEach(() => {
  vi.clearAllMocks();
  assertObjectAssetTarget.mockResolvedValue(undefined);
  updateAsset.mockResolvedValue(undefined);
  promoteAsset.mockResolvedValue(undefined);
  putObject.mockResolvedValue('http://example.test/generated.glb');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const dimensions = { width: 1, depth: 0.5, height: 0.5 };
const jobs: AssetJob[] = [
  { type: 'process-asset', assetId: 'asset', productId: 'product', rawObjectKey: 'raw.glb', sourceFormat: 'GLB', declared: dimensions },
  { type: 'generate-parametric', assetId: 'asset', productId: 'product', anchorType: 'FLOOR', declared: dimensions, photoUrl: 'http://example.test/photo.jpg' },
];
const logger = () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() });

describe.each(jobs)('handleJob $type identity boundary', job => {
  it.each(['missing asset/product', 'mismatched product', 'unsupported kind', 'lookup failure'])(
    'rejects %s before status/storage/fetch/geometry/promotion', async reason => {
      const error = new Error(reason);
      assertObjectAssetTarget.mockRejectedValue(error);
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      const geometry = [
        vi.spyOn(glb, 'readGlb'), vi.spyOn(glb, 'buildParametricBox'), vi.spyOn(glb, 'normalizeGlb'),
        vi.spyOn(glb, 'writeGlb'), vi.spyOn(glb, 'inspectGlb'), vi.spyOn(glb, 'computeHeightMap'),
        vi.spyOn(glb, 'buildMobileDerivative'), vi.spyOn(convert, 'objToGlb'),
        vi.spyOn(convert, 'fbxToGlb'), vi.spyOn(convert, 'gltfJsonToGlb'),
      ];
      await expect(handleJob(job, logger() as never)).rejects.toBe(error);
      expect(assertObjectAssetTarget).toHaveBeenCalledWith(job.assetId, job.productId);
      for (const sideEffect of [updateAsset, getObject, putObject, promoteAsset, fetch, ...geometry]) {
        expect(sideEffect).not.toHaveBeenCalled();
      }
    },
  );
});

describe.each(jobs)('valid target $type branch failure', job => {
  it('retains FAILED status and rethrows an actual processing failure after preflight', async () => {
    const failure = new Error('controlled processing failure');
    if (job.type === 'process-asset') getObject.mockRejectedValueOnce(failure);
    else vi.spyOn(glb, 'buildParametricBox').mockRejectedValueOnce(failure);
    // Avoid external photo access while testing the ordinary generated branch failure.
    const input = job.type === 'generate-parametric' ? { ...job, photoUrl: undefined } : job;
    await expect(handleJob(input, logger() as never)).rejects.toBe(failure);
    expect(assertObjectAssetTarget).toHaveBeenCalledWith('asset', 'product');
    expect(updateAsset).toHaveBeenCalledWith('asset', expect.objectContaining({ status: 'CONVERTING' }));
    expect(updateAsset).toHaveBeenLastCalledWith('asset', expect.objectContaining({ status: 'FAILED' }));
    expect(putObject).not.toHaveBeenCalled();
    expect(promoteAsset).not.toHaveBeenCalled();
  });
});

describe('valid OBJECT dispatch preserves ordinary processing', () => {
  it('processes a valid GLB into ADMIN_REVIEW with the existing mobile derivative', async () => {
    getObject.mockResolvedValue(await glb.buildParametricBox(dimensions));
    const result = await handleJob(jobs[0]!, logger() as never);
    expect(result).toMatchObject({ assetId: 'asset', status: 'ADMIN_REVIEW', triangleCount: 12 });
    expect(assertObjectAssetTarget).toHaveBeenCalledWith('asset', 'product');
    expect(assertObjectAssetTarget.mock.invocationCallOrder[0]).toBeLessThan(updateAsset.mock.invocationCallOrder[0]!);
    expect(updateAsset).toHaveBeenCalledWith('asset', expect.objectContaining({ status: 'ADMIN_REVIEW', mobileGlbUrl: expect.any(String) }));
    expect(getObject).toHaveBeenCalledWith('raw.glb');
    expect(putObject).toHaveBeenCalledTimes(2);
    expect(promoteAsset).not.toHaveBeenCalled();
  });

  it('generates and promotes an ordinary placeholder with the existing result shape', async () => {
    const job: AssetJob = { type: 'generate-parametric', assetId: 'asset', productId: 'product', anchorType: 'FLOOR', declared: dimensions };
    const result = await handleJob(job, logger() as never);
    expect(result).toMatchObject({ assetId: 'asset', status: 'VALIDATED', triangleCount: 12 });
    expect(updateAsset).toHaveBeenCalledWith('asset', expect.objectContaining({ status: 'VALIDATED' }));
    expect(promoteAsset).toHaveBeenCalledWith('asset', 'product');
    expect(putObject).toHaveBeenCalledTimes(2);
  });
});

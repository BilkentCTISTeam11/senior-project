import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as conversion from './convert.js';

const { updateAsset, putObject, query, usdz, getObject, importUsdz, promoteAsset, assertObjectAssetTarget, getScanTarget, saveRepairMetadata } = vi.hoisted(() => ({
  updateAsset: vi.fn(), putObject: vi.fn(), query: vi.fn(), usdz: vi.fn(), getObject: vi.fn(), importUsdz: vi.fn(),
  promoteAsset: vi.fn(), assertObjectAssetTarget: vi.fn(), getScanTarget: vi.fn(), saveRepairMetadata: vi.fn(),
}));
vi.mock('./convert.js', async (original) => ({ ...await original<typeof conversion>(), glbToUsdz: usdz, usdzToGlb: importUsdz }));
vi.mock('./db.js', () => ({ updateAsset, promoteAsset, assertObjectAssetTarget, getScanTarget, saveRepairMetadata, pool: { query } }));
vi.mock('./storage.js', () => ({ putObject, getObject }));
// The steps of a model run here, in this process; model-child.test.ts tests the process of their own.
vi.mock('./model-child.js', () => import('../test/support/in-process-model.js'));

import type { AssetJob } from '@keyif/jobs';
import * as glb from './glb.js';
import * as convert from './convert.js';
import { GlbRefusedError } from './glb-limits.js';
import * as child from './model-child.js';
import { buildParametricBox } from './glb.js';
import { handleJob, tryBuildMobileDerivative, tryBuildUsdzDerivative } from './pipeline.js';
import { ConversionError, fullGlbObjectKey, mobileGlbObjectKey, usdzObjectKey } from './convert.js';

beforeEach(() => {
  vi.clearAllMocks();
  assertObjectAssetTarget.mockResolvedValue(undefined);
  updateAsset.mockResolvedValue(undefined);
  getScanTarget.mockResolvedValue({ tier: 'TIER1_TEAM', repairSourceAssetId: null, declared: { width: 1, depth: 1, height: 1 } });
  saveRepairMetadata.mockResolvedValue(undefined);
  promoteAsset.mockResolvedValue(undefined);
  putObject.mockResolvedValue('http://example.test/generated.glb');
  // Blender is off unless a test enables the converter.
  usdz.mockRejectedValue(new ConversionError('off', 'USDZ_UNAVAILABLE'));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
/** The phone copy goes on the row while it still has this model and may be shown, whatever was decided meanwhile. */
const MOBILE_SQL = "UPDATE assets_3d SET mobile_glb_url = $2 WHERE id = $1 AND glb_object_key = $3 AND status IN ('ADMIN_REVIEW', 'VALIDATED')";
const logger = () => ({ warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() });

describe('mobile derivative failure', () => {
  it('logs a warning without changing a validated asset', async () => {
    const warn = vi.fn();
    await tryBuildMobileDerivative('asset', 'product', Buffer.from('invalid GLB'), { warn } as never);
    expect(warn).toHaveBeenCalledOnce();
    expect(updateAsset).not.toHaveBeenCalled();
    expect(putObject).not.toHaveBeenCalled();
  });
});

describe('immutable full GLB pipeline writes', () => {
  it.each(['process-asset', 'generate-parametric'] as const)('stores and persists the full content key for %s', async (type) => {
    const declared = { width: 1, depth: 1, height: 1 };
    getObject.mockResolvedValue(await buildParametricBox(declared));
    usdz.mockRejectedValue(new ConversionError('off', 'USDZ_UNAVAILABLE'));
    putObject.mockImplementation(async (key: string) => `https://cdn/${key}`);
    const job = type === 'process-asset'
      ? { type, assetId: 'asset', productId: 'product', declared, sourceFormat: 'GLB' as const, rawObjectKey: 'raw.glb' }
      : { type, assetId: 'asset', productId: 'product', declared };
    const result = await handleJob(job, logger() as never);
    const full = putObject.mock.calls.find((call) => /^products\/product\/assets\/asset\.[a-f0-9]{12}\.glb$/.test(call[0]))!;
    expect(full).toBeDefined();
    const [key, buffer, mime] = full;
    expect(key).toBe(fullGlbObjectKey('asset', 'product', buffer));
    expect(mime).toBe('model/gltf-binary');
    expect(result).toMatchObject({ glbObjectKey: key, status: type === 'process-asset' ? 'ADMIN_REVIEW' : 'VALIDATED' });
    expect(updateAsset).toHaveBeenCalledWith('asset', expect.objectContaining({ glbObjectKey: key, glbUrl: `https://cdn/${key}` }));
    expect(usdz).toHaveBeenCalledWith(buffer);
    expect(query).toHaveBeenCalledWith(MOBILE_SQL, ['asset', expect.any(String), key]);
  });
});

describe('USDZ derivatives preserve the source', () => {
  it('logs conversion failure without changing asset status or any field', async () => {
    usdz.mockRejectedValue(new ConversionError('bad USDZ', 'USDZ_CONVERSION'));
    const log = logger();
    await tryBuildUsdzDerivative('asset', 'product', Buffer.from('glb'), log as never);
    expect(log.warn).toHaveBeenCalledOnce();
    expect(updateAsset).not.toHaveBeenCalled(); expect(query).not.toHaveBeenCalled(); expect(putObject).not.toHaveBeenCalled();
  });
  it('skips unavailable Blender at debug level', async () => {
    usdz.mockRejectedValue(new ConversionError('off', 'USDZ_UNAVAILABLE'));
    const log = logger();
    await tryBuildUsdzDerivative('asset', 'product', Buffer.from('glb'), log as never);
    expect(log.debug).toHaveBeenCalledOnce(); expect(log.warn).not.toHaveBeenCalled(); expect(query).not.toHaveBeenCalled();
  });
  it('uploads the USDZ and updates only its URL', async () => {
    usdz.mockResolvedValue(Buffer.from('usdz')); putObject.mockResolvedValue('https://cdn/usdz');
    await tryBuildUsdzDerivative('asset', 'product', Buffer.from('full'), logger() as never);
    expect(usdz).toHaveBeenCalledWith(Buffer.from('full'));
    expect(putObject).toHaveBeenCalledWith(usdzObjectKey('asset', 'product', Buffer.from('usdz')), Buffer.from('usdz'), 'model/vnd.usdz+zip');
    expect(query).toHaveBeenCalledWith(MOBILE_SQL.replace('mobile_glb_url', 'usdz_url'), ['asset', 'https://cdn/usdz', fullGlbObjectKey('asset', 'product', Buffer.from('full'))]);
    expect(updateAsset).not.toHaveBeenCalled();
  });
  it('clears stale USDZ in the ADMIN_REVIEW source update before converting the full GLB', async () => {
    const full = await buildParametricBox({ width: 1, height: 1, depth: 1 });
    getObject.mockResolvedValue(full); usdz.mockRejectedValue(new ConversionError('off', 'USDZ_UNAVAILABLE'));
    putObject.mockResolvedValue('https://cdn/full');
    const result = await handleJob({ type: 'process-asset', assetId: 'asset', productId: 'product', rawObjectKey: 'raw.glb', sourceFormat: 'GLB', declared: { width: 1, height: 1, depth: 1 } }, logger() as never);
    expect(result.status).toBe('ADMIN_REVIEW');
    expect(updateAsset).toHaveBeenCalledWith('asset', expect.objectContaining({ status: 'ADMIN_REVIEW', mobileGlbUrl: null, usdzUrl: null }));
    const uploadedFull = putObject.mock.calls.find((call) => /^products\/product\/assets\/asset\.[a-f0-9]{12}\.glb$/.test(call[0]))!;
    expect(usdz).toHaveBeenCalledWith(uploadedFull[1]);
  });
  it('still completes a validated pipeline job when USDZ fails and uses the full GLB after clearing its stale USDZ URL', async () => {
    usdz.mockRejectedValue(new ConversionError('bad USDZ', 'USDZ_CONVERSION'));
    putObject.mockResolvedValue('https://cdn/glb');
    const result = await handleJob({ type: 'generate-parametric', assetId: 'asset', productId: 'product', declared: { width: 1, depth: 1, height: 1 } }, logger() as never);
    expect(result.status).toBe('VALIDATED');
    expect(updateAsset.mock.calls.map((call) => call[1].status)).toEqual(['CONVERTING', 'VALIDATED']);
    const full = putObject.mock.calls.find((call) => /^products\/product\/assets\/asset\.[a-f0-9]{12}\.glb$/.test(call[0]))!;
    const mobile = putObject.mock.calls.find((call) => /\.mobile\.[a-f0-9]{12}\.glb$/.test(call[0]))!;
    expect(usdz).toHaveBeenCalledWith(full[1]);
    expect(usdz.mock.calls[0]![0]).not.toBe(mobile[1]);
    expect(updateAsset).toHaveBeenCalledWith('asset', expect.objectContaining({ status: 'VALIDATED', mobileGlbUrl: null, usdzUrl: null }));
    expect(query).toHaveBeenCalledWith(MOBILE_SQL, ['asset', expect.any(String), full[0]]);
  });
});

describe('USDZ vendor sources', () => {
  const job = { type: 'process-asset' as const, sourceFormat: 'USDZ' as const, assetId: 'asset', productId: 'product', rawObjectKey: 'raw.usdz', declared: { width: 1, depth: 1, height: 1 } };
  it('converts, normalizes and validates before ADMIN_REVIEW and derivatives', async () => {
    getObject.mockResolvedValue(Buffer.from('raw USDZ'));
    importUsdz.mockResolvedValue(await buildParametricBox(job.declared));
    usdz.mockRejectedValue(new ConversionError('off', 'USDZ_UNAVAILABLE'));
    putObject.mockResolvedValue('https://cdn/glb');
    const result = await handleJob(job, logger() as never);
    expect(importUsdz).toHaveBeenCalledWith(Buffer.from('raw USDZ'));
    expect(result).toMatchObject({ status: 'ADMIN_REVIEW', triangleCount: 12, bounds: job.declared });
    expect(updateAsset.mock.calls.map((call) => call[1].status)).toEqual(['CONVERTING', 'VALIDATING', 'ADMIN_REVIEW']);
    expect(updateAsset).toHaveBeenCalledWith('asset', expect.objectContaining({ status: 'ADMIN_REVIEW', usdzUrl: null }));
  });
  it.each(['USDZ_SOURCE_CONVERSION', 'USDZ_SOURCE_UNAVAILABLE'])('rejects %s with a readable structured reason like FBX', async (code) => {
    getObject.mockResolvedValue(Buffer.from('raw USDZ'));
    importUsdz.mockRejectedValue(new ConversionError('USDZ conversion failed', code));
    const result = await handleJob(job, logger() as never);
    expect(result.status).toBe('REJECTED');
    const rejection = updateAsset.mock.calls.find((call) => call[1].status === 'REJECTED')![1];
    expect(JSON.parse(rejection.rejectionReason).issues[0].code).toBe(code);
    expect(putObject).not.toHaveBeenCalled();
  });
});


describe('Scene Viewer mobile derivatives', () => {
  it('uses the shared immutable mobile content key in the pipeline', async () => {
    const full = await buildParametricBox({ width: 1, depth: 1, height: 1 });
    putObject.mockResolvedValue('https://cdn/mobile');
    const log = logger();
    await tryBuildMobileDerivative('asset', 'product', full, log as never);
    const [key, buffer, mime] = putObject.mock.calls[0]!;
    expect(key).toBe(mobileGlbObjectKey('asset', 'product', buffer));
    expect(mime).toBe('model/gltf-binary');
    expect(query).toHaveBeenCalledWith(MOBILE_SQL, ['asset', 'https://cdn/mobile', fullGlbObjectKey('asset', 'product', full)]);
    expect(updateAsset).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ addedDefaultScene: false, addedNormals: 0 }), 'mobile derivative ready');
  });
  it('warns about source scene/normal gaps without rejecting the asset', async () => {
    const { readGlb, writeGlb } = await import('./glb.js');
    const doc = await readGlb(await buildParametricBox({ width: 1, depth: 1, height: 1 }));
    doc.getRoot().setDefaultScene(null);
    doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!.setAttribute('NORMAL', null);
    getObject.mockResolvedValue(await writeGlb(doc));
    usdz.mockRejectedValue(new ConversionError('off', 'USDZ_UNAVAILABLE'));
    putObject.mockResolvedValue('https://cdn/glb');
    const log = logger();
    const result = await handleJob({ type: 'process-asset', assetId: 'asset', productId: 'product', rawObjectKey: 'raw.glb', sourceFormat: 'GLB' }, log as never);
    expect(result.status).toBe('ADMIN_REVIEW');
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ hasDefaultScene: false, primitivesWithoutNormals: 1 }), expect.any(String));
    const full = putObject.mock.calls.find((call) => /^products\/product\/assets\/asset\.[a-f0-9]{12}\.glb$/.test(call[0]))!;
    const fullDoc = await readGlb(full[1]);
    expect(fullDoc.getRoot().getDefaultScene()).toBeTruthy();
    expect(fullDoc.getRoot().listMeshes()[0]!.listPrimitives()[0]!.getAttribute('NORMAL')).toBeNull();
    const mobile = putObject.mock.calls.find((call) => /\.mobile\.[a-f0-9]{12}\.glb$/.test(call[0]))!;
    expect((await readGlb(mobile[1])).getRoot().listMeshes()[0]!.listPrimitives()[0]!.getAttribute('NORMAL')).toBeTruthy();
  });
});

const dimensions = { width: 1, depth: 0.5, height: 0.5 };
const jobs: AssetJob[] = [
  { type: 'process-asset', assetId: 'asset', productId: 'product', rawObjectKey: 'raw.glb', sourceFormat: 'GLB', declared: dimensions },
  { type: 'generate-parametric', assetId: 'asset', productId: 'product', anchorType: 'FLOOR', declared: dimensions, photoUrl: 'http://example.test/photo.jpg' },
];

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
  beforeEach(() => { getScanTarget.mockResolvedValue({ tier: 'TIER1_TEAM', repairSourceAssetId: null, declared: dimensions }); });
  it('processes a valid GLB into ADMIN_REVIEW with the existing mobile derivative', async () => {
    getObject.mockResolvedValue(await glb.buildParametricBox(dimensions));
    const result = await handleJob(jobs[0]!, logger() as never);
    expect(result).toMatchObject({ assetId: 'asset', status: 'ADMIN_REVIEW', triangleCount: 12 });
    expect(assertObjectAssetTarget).toHaveBeenCalledWith('asset', 'product');
    expect(assertObjectAssetTarget.mock.invocationCallOrder[0]).toBeLessThan(updateAsset.mock.invocationCallOrder[0]!);
    expect(query).toHaveBeenCalledWith(MOBILE_SQL, ['asset', expect.any(String), result.glbObjectKey]);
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

describe('GENEL-27: a refused file ends as a failed validation the vendor can read', () => {
  const job = { type: 'process-asset' as const, sourceFormat: 'GLB' as const, assetId: 'asset', productId: 'product', rawObjectKey: 'raw.glb', declared: { width: 1, depth: 1, height: 1 } };
  const rejection = () => JSON.parse(updateAsset.mock.calls.find((call) => call[1].status === 'REJECTED')![1].rejectionReason) as { issues: { code: string; params: object }[]; text: string };
  const glbOf = (json: object) => {
    const text = JSON.stringify(json), body = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4));
    return Buffer.concat([Buffer.from(new Uint32Array([0x46546c67, 2, 20 + body.length, body.length, 0x4e4f534a]).buffer), body]);
  };
  const accessor = (count: number) => ({ asset: { version: '2.0' }, accessors: [{ componentType: 5126, type: 'VEC3', count }] });

  it.each([['GLB', 'GLB_TOO_COMPLEX'], ['GLTF', 'GLB_TOO_COMPLEX']] as const)('%s: %s', async (sourceFormat, code) => {
    getObject.mockResolvedValue(sourceFormat === 'GLB' ? glbOf(accessor(20_000_000)) : Buffer.from(JSON.stringify(accessor(20_000_000))));
    expect((await handleJob({ ...job, sourceFormat }, logger() as never)).status).toBe('REJECTED');
    expect(rejection().issues.map((i) => i.code)).toEqual([code]);
    expect(putObject).not.toHaveBeenCalled();
  });

  it('a model whose steps do not end within the limits is rejected once, and the log has the cause', async () => {
    getObject.mockResolvedValue(await buildParametricBox(job.declared));
    vi.spyOn(child, 'inModelChild').mockRejectedValue(new GlbRefusedError('GLB_TOO_COMPLEX', 'The model is too large to process.', 'over its time'));
    const log = logger();
    expect((await handleJob(job, log as never)).status).toBe('REJECTED');
    expect(rejection()).toEqual({ issues: [{ code: 'GLB_TOO_COMPLEX', params: {} }], text: 'The model is too large to process.' });
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ code: 'GLB_TOO_COMPLEX', detail: 'over its time' }), 'asset rejected (conversion)');
  });

  it('a process that cannot start is our fault: FAILED, and thrown so that the job is tried again', async () => {
    getObject.mockResolvedValue(await buildParametricBox(job.declared));
    const fault = new Error('the model process did not start');
    vi.spyOn(child, 'inModelChild').mockRejectedValue(fault);
    await expect(handleJob(job, logger() as never)).rejects.toBe(fault);
    expect(updateAsset).toHaveBeenLastCalledWith('asset', expect.objectContaining({ status: 'FAILED', rejectionReason: expect.stringContaining('PROCESSING_FAILED') }));
  });

  it('a step that runs out of its range on this file is the file\'s verdict, not a failure of ours', async () => {
    getObject.mockResolvedValue(await buildParametricBox(job.declared));
    vi.spyOn(glb, 'normalizeGlb').mockRejectedValue(new RangeError('Maximum call stack size exceeded'));
    expect((await handleJob(job, logger() as never)).status).toBe('REJECTED');
    expect(rejection().issues.map((i) => i.code)).toEqual(['GLB_TOO_COMPLEX']);
  });

  it('an image of another kind has its own code', async () => {
    const doc = await glb.readGlb(await buildParametricBox(job.declared));
    doc.getRoot().listMaterials()[0]!.setBaseColorTexture(doc.createTexture().setImage(new Uint8Array(Buffer.from('<svg/>'))).setMimeType('image/png'));
    getObject.mockResolvedValue(await glb.writeGlb(doc));
    expect((await handleJob(job, logger() as never)).status).toBe('REJECTED');
    expect(rejection().issues).toEqual([{ code: 'TEXTURE_FORMAT', params: {} }]);
  });

  it('the reason of an optional part that failed is cut for the log', async () => {
    getObject.mockResolvedValue(await buildParametricBox(job.declared));
    vi.spyOn(glb, 'computeHeightMap').mockImplementation(() => { throw new Error('x'.repeat(5_000)); });
    const log = logger();
    expect((await handleJob(job, log as never)).status).toBe('ADMIN_REVIEW');
    expect(log.warn).toHaveBeenCalledWith({ assetId: 'asset', err: { error: 'x'.repeat(500) } }, expect.stringContaining('height map failed'));
  });

  it('the main process reads an uploaded model nowhere', async () => {
    const box = await buildParametricBox(job.declared);
    getObject.mockResolvedValue(box);
    const model = await child.inModelChild({ kind: 'upload', raw: box, format: 'GLB', declared: job.declared, closedSide: false,
      budget: { maxTriangles: 50_000, maxFileBytes: 5e6, maxTexturePx: 2048 }, mobileBudget: { maxTriangles: 25_000, maxTexturePx: 1024 } });
    vi.spyOn(child, 'inModelChild').mockResolvedValue(model as never);
    const reads = [vi.spyOn(glb, 'readGlb'), vi.spyOn(glb, 'inspectGlb'), vi.spyOn(glb, 'normalizeGlb'), vi.spyOn(glb, 'buildMobileDerivative'), vi.spyOn(glb, 'computeHeightMap')];
    expect((await handleJob(job, logger() as never)).status).toBe('ADMIN_REVIEW');
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    expect(putObject.mock.calls.map(([, bytes]) => bytes)).toEqual([model.bytes, (model.mobile as { buffer: Buffer }).buffer]);
    expect(updateAsset).toHaveBeenCalledWith('asset', expect.objectContaining({ status: 'ADMIN_REVIEW', heightMap: model.heightMap, triangleCount: 12 }));
  });

  it.each([
    ['OBJ', 'OBJ_CONVERSION'], ['GLB', 'GLB_INVALID'], ['GLTF', 'GLTF_UNREADABLE'],
  ] as const)('%s: a file that cannot be read gets a plain sentence, and the log the cause', async (sourceFormat, code) => {
    getObject.mockResolvedValue(Buffer.from(sourceFormat === 'OBJ' ? 'v 0 0 0' : '{"asset":'));
    const log = logger();
    const result = await handleJob({ ...job, sourceFormat }, log as never);
    const reason = rejection();
    expect(reason.issues.map((i) => i.code)).toEqual([code]);
    for (const text of [reason.text, result.reason!]) expect(text).toMatch(/^[^:/(]+$/);
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'asset', detail: expect.stringMatching(/.+/) }), 'asset rejected (conversion)');
  });
});

describe('GENEL-27: the phone copies and a decision that comes first', () => {
  it('the iPhone copy too', async () => {
    query.mockResolvedValue({ rowCount: 0 });
    usdz.mockResolvedValue(Buffer.from('usdz'));
    const log = logger();
    await tryBuildUsdzDerivative('asset', 'product', Buffer.from('full'), log as never);
    expect(log.info).toHaveBeenCalledWith({ assetId: 'asset' }, expect.stringMatching(/USDZ derivative not stored/));
  });

  it('says in the log when the model was turned down or replaced meanwhile', async () => {
    query.mockResolvedValue({ rowCount: 0 });
    const log = logger();
    await tryBuildMobileDerivative('asset', 'product', await buildParametricBox({ width: 1, depth: 1, height: 1 }), log as never);
    expect(log.info).toHaveBeenCalledWith({ assetId: 'asset' }, expect.stringMatching(/not stored/));
  });
});

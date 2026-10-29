/**
 * Asset pipeline (FigJam "Asset Upload and Validation Pipeline v2"):
 *   consume job → fetch raw → convert to GLB → normalise → inspect → validate (CON-06 + scale)
 *   → store GLB → status ADMIN_REVIEW (vendor scans wait for an admin decision, V26) or VALIDATED for the
 *   platform-generated placeholder, or REJECTED with a human-readable reason. The current version only changes
 *   once an asset is VALIDATED (admin approval promotes it).
 */
import { type AssetJob, type AssetJobResult, type GenerateParametricJob, type ProcessAssetJob } from '@keyif/jobs';
import type pino from 'pino';
import { config } from './config.js';
import { ConversionError, fbxToGlb, fullGlbObjectKey, glbToUsdz, gltfJsonToGlb, objToGlb, mobileGlbObjectKey, usdzObjectKey, usdzToGlb } from './convert.js';
import { assertObjectAssetTarget, pool, promoteAsset, updateAsset } from './db.js';
import { buildMobileDerivative, buildParametricBox, computeHeightMap, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from './glb.js';
import { getObject, putObject } from './storage.js';
import { issueReason } from './reason.js';

const budget = {
  maxTriangles: config.ASSET_MAX_TRIANGLES,
  maxFileBytes: config.ASSET_MAX_FILE_BYTES,
  maxTexturePx: config.ASSET_MAX_TEXTURE_PX,
};

const mobileBudget = {
  maxTriangles: config.MOBILE_MAX_TRIANGLES,
  maxTexturePx: config.MOBILE_MAX_TEXTURE_PX,
};

function heightMapOrNull(doc: Parameters<typeof computeHeightMap>[0], assetId: string, log: pino.Logger) {
  try {
    return computeHeightMap(doc);
  } catch (err) {
    log.warn({ assetId, err }, 'height map failed; validated asset keeps bounding-box collision fallback');
    return null;
  }
}

/** Called only after the asset's status has been persisted; derivative errors never reject the source. */
export async function tryBuildMobileDerivative(
  assetId: string,
  productId: string,
  glb: Buffer,
  log: pino.Logger,
  status: 'VALIDATED' | 'ADMIN_REVIEW' = 'VALIDATED',
): Promise<void> {
  try {
    const { buffer, report } = await buildMobileDerivative(await readGlb(glb), mobileBudget, glb.length);
    const url = await putObject(mobileGlbObjectKey(assetId, productId, buffer), buffer, 'model/gltf-binary');
    await updateAsset(assetId, { status, mobileGlbUrl: url });
    log.info({ assetId, ...report }, 'mobile derivative ready');
  } catch (err) {
    log.warn({ assetId, err }, 'mobile derivative failed; full asset remains validated');
  }
}

/** Update only the derivative URL; a conversion failure must never change the source status. */
export async function tryBuildUsdzDerivative(assetId: string, productId: string, glb: Buffer, log: pino.Logger): Promise<void> {
  try {
    const buffer = await glbToUsdz(glb);
    const url = await putObject(usdzObjectKey(assetId, productId, buffer), buffer, 'model/vnd.usdz+zip');
    await pool.query('UPDATE assets_3d SET usdz_url = $2 WHERE id = $1', [assetId, url]);
    log.info({ assetId, bytes: buffer.length }, 'USDZ derivative ready');
  } catch (err) {
    if (err instanceof ConversionError && err.code === 'USDZ_UNAVAILABLE') {
      log.debug({ assetId }, 'USDZ derivative skipped; Blender disabled');
    } else {
      log.warn({ assetId, err }, 'USDZ derivative failed; source asset unchanged');
    }
  }
}

export async function handleJob(job: AssetJob, log: pino.Logger): Promise<AssetJobResult> {
  // Outside branch failure catches: an invalid queued tuple must not mark another asset FAILED.
  await assertObjectAssetTarget(job.assetId, job.productId);
  switch (job.type) {
    case 'process-asset':
      return processAsset(job, log);
    case 'generate-parametric':
      return generateParametric(job, log);
  }
}

async function processAsset(job: ProcessAssetJob, log: pino.Logger): Promise<AssetJobResult> {
  const started = Date.now();
  const done = (partial: Omit<AssetJobResult, 'assetId' | 'processingMs'>): AssetJobResult => ({
    assetId: job.assetId,
    processingMs: Date.now() - started,
    ...partial,
  });

  try {
    await updateAsset(job.assetId, { status: 'CONVERTING' });
    const raw = await getObject(job.rawObjectKey);

    let glb: Buffer;
    switch (job.sourceFormat) {
      case 'GLB':
        glb = raw;
        break;
      case 'GLTF':
        glb = await gltfJsonToGlb(raw);
        break;
      case 'OBJ':
        glb = await objToGlb(raw);
        break;
      case 'FBX':
        glb = await fbxToGlb(raw);
        break;
      case 'USDZ':
        glb = await usdzToGlb(raw);
        break;
    }

    await updateAsset(job.assetId, { status: 'VALIDATING' });
    let doc;
    try {
      doc = await readGlb(glb);
    } catch (err) {
      throw new ConversionError(`The file is not a valid glTF binary: ${(err as Error).message.split('\n')[0]}`, 'GLB_INVALID');
    }
    const sourceReport = await inspectGlb(doc);
    if (!sourceReport.hasDefaultScene || sourceReport.primitivesWithoutNormals > 0) {
      log.warn({ assetId: job.assetId, hasDefaultScene: sourceReport.hasDefaultScene, primitivesWithoutNormals: sourceReport.primitivesWithoutNormals }, 'GLB scene/normal gaps; reported only, mobile derivative repairs supported triangles');
    }
    doc = await normalizeGlb(doc);
    const out = await writeGlb(doc);
    const report = await inspectGlb(doc);
    const issues = validateGlb(report, out.length, budget, job.declared);

    if (issues.length > 0) {
      const reason = issueReason(issues);
      await updateAsset(job.assetId, {
        status: 'REJECTED',
        rejectionReason: reason,
        triangleCount: report.triangleCount,
        fileSize: out.length,
        bounds: report.size,
        processingMs: Date.now() - started,
      });
      log.info({ assetId: job.assetId, issues: issues.map((i) => i.code) }, 'asset rejected');
      return done({ status: 'REJECTED', reason, triangleCount: report.triangleCount, fileSize: out.length, bounds: report.size });
    }

    const key = fullGlbObjectKey(job.assetId, job.productId, out);
    const url = await putObject(key, out, 'model/gltf-binary');
    await updateAsset(job.assetId, {
      status: 'ADMIN_REVIEW',
      rejectionReason: null,
      glbObjectKey: key,
      glbUrl: url,
      mobileGlbUrl: null,
      usdzUrl: null,
      triangleCount: report.triangleCount,
      fileSize: out.length,
      bounds: report.size,
      heightMap: heightMapOrNull(doc, job.assetId, log),
      processingMs: Date.now() - started,
    });
    await tryBuildMobileDerivative(job.assetId, job.productId, out, log, 'ADMIN_REVIEW');
    await tryBuildUsdzDerivative(job.assetId, job.productId, out, log);
    log.info({ assetId: job.assetId, triangles: report.triangleCount, bytes: out.length, ms: Date.now() - started }, 'asset passed validation, waiting for admin review');
    return done({ status: 'ADMIN_REVIEW', glbObjectKey: key, triangleCount: report.triangleCount, fileSize: out.length, bounds: report.size });
  } catch (err) {
    if (err instanceof ConversionError) {
      await updateAsset(job.assetId, { status: 'REJECTED', rejectionReason: issueReason([{ code: err.code, message: err.message }]), processingMs: Date.now() - started });
      log.info({ assetId: job.assetId, reason: err.message }, 'asset rejected (conversion)');
      return done({ status: 'REJECTED', reason: err.message });
    }
    await updateAsset(job.assetId, {
      status: 'FAILED',
      rejectionReason: issueReason([{ code: 'PROCESSING_FAILED', message: 'Processing failed on our side. Please try again or contact support.' }]),
      processingMs: Date.now() - started,
    });
    log.error({ assetId: job.assetId, err }, 'asset processing failed');
    throw err; // let BullMQ retry per ASSET_JOB_OPTIONS
  }
}

async function generateParametric(job: GenerateParametricJob, log: pino.Logger): Promise<AssetJobResult> {
  const started = Date.now();
  try {
    await updateAsset(job.assetId, { status: 'CONVERTING' });
    let photo: Buffer | undefined;
    if (job.photoUrl) {
      try {
        const res = await fetch(job.photoUrl, { signal: AbortSignal.timeout(10_000) });
        if (res.ok) photo = Buffer.from(await res.arrayBuffer());
      } catch {
        photo = undefined; // untextured placeholder is still valid
      }
    }
    const glb = await buildParametricBox(job.declared, photo);
    const doc = await readGlb(glb);
    const report = await inspectGlb(doc);
    const key = fullGlbObjectKey(job.assetId, job.productId, glb);
    const url = await putObject(key, glb, 'model/gltf-binary');
    await updateAsset(job.assetId, {
      status: 'VALIDATED',
      rejectionReason: null,
      glbObjectKey: key,
      glbUrl: url,
      mobileGlbUrl: null,
      usdzUrl: null,
      triangleCount: report.triangleCount,
      fileSize: glb.length,
      bounds: report.size,
      heightMap: heightMapOrNull(doc, job.assetId, log),
      processingMs: Date.now() - started,
    });
    await promoteAsset(job.assetId, job.productId);
    await tryBuildMobileDerivative(job.assetId, job.productId, glb, log);
    await tryBuildUsdzDerivative(job.assetId, job.productId, glb, log);
    log.info({ assetId: job.assetId, ms: Date.now() - started }, 'parametric placeholder generated');
    return { assetId: job.assetId, status: 'VALIDATED', glbObjectKey: key, triangleCount: report.triangleCount, fileSize: glb.length, bounds: report.size, processingMs: Date.now() - started };
  } catch (err) {
    await updateAsset(job.assetId, { status: 'FAILED', rejectionReason: issueReason([{ code: 'PLACEHOLDER_FAILED', message: 'Placeholder generation failed. Please try again.' }]), processingMs: Date.now() - started });
    log.error({ assetId: job.assetId, err }, 'parametric generation failed');
    throw err;
  }
}

/**
 * Asset pipeline (FigJam "Asset Upload and Validation Pipeline v2"):
 *   consume job → fetch raw → convert to GLB → normalise → inspect → validate (CON-06 + scale)
 *   → store GLB → status ADMIN_REVIEW (vendor scans wait for an admin decision, V26) or VALIDATED for the
 *   platform-generated placeholder, or REJECTED with a human-readable reason. The current version only changes
 *   once an asset is VALIDATED (admin approval promotes it).
 */
import { type AssetJob, type AssetJobResult, type GenerateParametricJob, type ProcessAssetJob, type RepairAlgorithmVersion, type RepairAssetJob } from '@keyif/jobs';
import type pino from 'pino';
import { config } from './config.js';
import { BLENDER_LINE_WAIT_MS, blenderLineIdle, ConversionError, fbxToGlb, fullGlbObjectKey, glbToUsdz, mobileGlbObjectKey, usdzObjectKey, usdzToGlb } from './convert.js';
import { assertObjectAssetTarget, pool, promoteAsset, updateAsset, getScanTarget, hasCaptureEvidence, saveRepairMetadata, createRepairChild, createPartialScanChild, getRepairTarget, claimRepair, heartbeatRepair, finishRepair, markRepairEnqueued, markRepairUnavailable } from './db.js';
import { buildMobileDerivative, buildParametricBox, computeHeightMap, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb, type ValidationIssue } from './glb.js';
import { GlbRefusedError } from './glb-limits.js';
import { inModelChild } from './model-child.js';
import type { UploadedModel } from './model-steps.js';
import { getObject, putObject, putReviewObject } from './storage.js';
import { issueReason } from './reason.js';
import { analyseScan, analyseScanV2 } from './repair/analyse.js';
import { repairScan, repairScanV2 } from './repair/repair.js';
import { renderScan } from './repair/render.js';
import { closedSideRecord, type ClosedSideRecord } from './repair/closed-side.js';
import { analysisReportSchema, analysisReportV2Schema, renderManifestSchema, REPAIR_STRATEGY_MISMATCH, VIEWS, sha256, type AnalysisReport, type AnalysisReportV2 } from './repair/contracts.js';
import { assertRepairQuality, assertRepairQualityV2, RepairQualityError } from './repair/heuristic.js';
import { prepareRefine } from './refine-jobs.js';

const budget = {
  maxTriangles: config.ASSET_MAX_TRIANGLES,
  maxFileBytes: config.ASSET_MAX_FILE_BYTES,
  maxTexturePx: config.ASSET_MAX_TEXTURE_PX,
};

const mobileBudget = {
  maxTriangles: config.MOBILE_MAX_TRIANGLES,
  maxTexturePx: config.MOBILE_MAX_TEXTURE_PX,
};

const HEIGHT_MAP_FAILED = 'height map failed; validated asset keeps bounding-box collision fallback';
function heightMapOrNull(doc: Parameters<typeof computeHeightMap>[0], assetId: string, log: pino.Logger) {
  try {
    return computeHeightMap(doc);
  } catch (err) {
    log.warn({ assetId, err }, HEIGHT_MAP_FAILED);
    return null;
  }
}

/**
 * A derivative belongs to the row while it still has the model it was made from and may be shown: an admin may have decided
 * meanwhile. An approved version that is no longer the current one is shown too, in the designs made with it (FR-AST-07).
 */
async function storeDerivative(column: 'mobile_glb_url' | 'usdz_url', assetId: string, productId: string, glb: Buffer, url: string): Promise<boolean> {
  const stored = await pool.query(`UPDATE assets_3d SET ${column} = $2 WHERE id = $1 AND glb_object_key = $3 AND status IN ('ADMIN_REVIEW', 'VALIDATED')`,
    [assetId, url, fullGlbObjectKey(assetId, productId, glb)]);
  return stored?.rowCount !== 0;
}

/**
 * Called only after the asset's status has been persisted; derivative errors never reject the source. `built` is the copy the
 * model process made of an upload; our own placeholder is worked on here.
 */
export async function tryBuildMobileDerivative(
  assetId: string,
  productId: string,
  glb: Buffer,
  log: pino.Logger,
  built?: UploadedModel['mobile'],
): Promise<void> {
  try {
    if (built && 'error' in built) throw new Error(built.error);
    const { buffer, report } = built ?? await buildMobileDerivative(await readGlb(glb), mobileBudget, glb.length);
    const url = await putObject(mobileGlbObjectKey(assetId, productId, buffer), buffer, 'model/gltf-binary');
    if (await storeDerivative('mobile_glb_url', assetId, productId, glb, url)) log.info({ assetId, ...report }, 'mobile derivative ready');
    else log.info({ assetId }, 'mobile derivative not stored: the model was turned down or replaced meanwhile');
  } catch (err) {
    log.warn({ assetId, err }, 'mobile derivative failed; full asset remains validated');
  }
}

/** Update only the derivative URL; a conversion failure must never change the source status. */
export async function tryBuildUsdzDerivative(assetId: string, productId: string, glb: Buffer, log: pino.Logger): Promise<void> {
  try {
    const buffer = await glbToUsdz(glb);
    const url = await putObject(usdzObjectKey(assetId, productId, buffer), buffer, 'model/vnd.usdz+zip');
    if (await storeDerivative('usdz_url', assetId, productId, glb, url)) log.info({ assetId, bytes: buffer.length }, 'USDZ derivative ready');
    else log.info({ assetId }, 'USDZ derivative not stored: the model was turned down or replaced meanwhile');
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
    case 'repair-asset':
      return processRepair(job, log);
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
    const sourceTarget = await getScanTarget(job.assetId, job.productId);
    await updateAsset(job.assetId, { status: 'CONVERTING' });
    const raw = await getObject(job.rawObjectKey);

    // Blender converts FBX and USDZ in a process of its own. Everything after that, and the other conversions, is done in the
    // model process (GENEL-27): this one never opens the file, and works with what comes back.
    const glb = job.sourceFormat === 'FBX' ? await fbxToGlb(raw) : job.sourceFormat === 'USDZ' ? await usdzToGlb(raw) : raw;
    const format = job.sourceFormat === 'FBX' || job.sourceFormat === 'USDZ' ? 'GLB' : job.sourceFormat;

    await updateAsset(job.assetId, { status: 'VALIDATING' });
    const measured = sourceTarget.tier === 'TIER3_VENDOR_SCAN' && !sourceTarget.repairSourceAssetId;
    const model = await inModelChild({ kind: 'upload', raw: glb, format, declared: sourceTarget.declared, closedSide: measured, budget, mobileBudget });
    const { report, issues } = model;
    if (!model.source.hasDefaultScene || model.source.primitivesWithoutNormals > 0) {
      log.warn({ assetId: job.assetId, ...model.source }, 'GLB scene/normal gaps; reported only, mobile derivative repairs supported triangles');
    }
    // OC-07 07e: measured on the normalised model, for a root vendor scan, before anything decides its fate.
    const closedSide = closedSideOf(model.closedSide, sourceTarget, job.assetId, log);

    if (issues.length > 0) {
      const reason = issueReason(issues);
      const sizeCheck = sizeCheckPlan(sourceTarget, issues, report.size);
      // The size check's mark is stored before the rejection, so that no reader sees this rejection without knowing that
      // a check whose answer may be a repair child still follows (the phone waits only while it says RUNNING). The mark
      // carries the time by which the check has ended in any case (review M3): a mark left behind by a crash or by a failed
      // end write counts as ended after it, in the API's one rule (`apps/api/src/assets/size-recheck.ts` sizeCheckRunning).
      if (sizeCheck === 'analyse') await saveRepairMetadata(job.assetId, sizeCheckMark(Date.now()));
      await updateAsset(job.assetId, {
        status: 'REJECTED',
        rejectionReason: reason,
        triangleCount: report.triangleCount,
        fileSize: model.size,
        bounds: report.size,
        processingMs: Date.now() - started,
      });
      log.info({ assetId: job.assetId, issues: issues.map((i) => i.code) }, 'asset rejected');
      // OC-07 D1: after today's rejection is stored, a too-shallow partial scan may still get a v2 child.
      if (sizeCheck === 'unitError') log.info({ assetId: job.assetId }, 'size check: unit error, not analysed as a partial scan');
      const repairedAssetId = sizeCheck === 'analyse' ? await partialScanChild(job, sourceTarget, model.bytes!, log, closedSide) : undefined;
      // Every way out of the check without a child: the rejection stands and no child will come.
      if (sizeCheck === 'analyse' && !repairedAssetId) await endSizeCheck(job.assetId, log);
      return done({ status: 'REJECTED', reason, triangleCount: report.triangleCount, fileSize: model.size, bounds: report.size,
        ...(repairedAssetId ? { repairedAssetId } : {}) });
    }

    const out = model.bytes!; // within the budget, so it came back
    // Only a source that passed validation spends Blender time on analysis and previews.
    // OC-10a part 10: a TIER3_PHOTO_MODEL asset (a vendor accepted a photo-model version) gets none of the scan's extras: the
    // checkpoint (analysis, before-previews, repair child) and the partial-scan child are for a root TIER3_VENDOR_SCAN only, so
    // it is validated at the product's declared size above (the model was built to that size), stored and sent to review.
    // Its review renders are the version's own six, which the API shows the admin from the run.
    const checkpoint = await scanCheckpoint(job, out, log, sourceTarget);
    // OC-07 07e (rule 19, never silent): the flag is on the row before it reaches review, and before a repair child copies
    // the root's record. A failed write fails the job (retried), rather than sending the scan to review without it.
    if (closedSide) await saveRepairMetadata(job.assetId, { closedSide });
    const heightMap = model.heightMap && 'error' in model.heightMap ? null : model.heightMap;
    if (!heightMap) log.warn({ assetId: job.assetId, err: model.heightMap }, HEIGHT_MAP_FAILED);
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
      heightMap,
      processingMs: Date.now() - started,
    });
    const repairedAssetId = await enqueueScanChild(job, key, out, checkpoint, log);
    await tryBuildMobileDerivative(job.assetId, job.productId, out, log, model.mobile);
    await tryBuildUsdzDerivative(job.assetId, job.productId, out, log);
    log.info({ assetId: job.assetId, triangles: report.triangleCount, bytes: out.length, ms: Date.now() - started }, 'asset passed validation, waiting for admin review');
    return done({ status: 'ADMIN_REVIEW', repairedAssetId, glbObjectKey: key, triangleCount: report.triangleCount, fileSize: out.length, bounds: report.size });
  } catch (err) {
    if (err instanceof ConversionError || err instanceof GlbRefusedError) {
      await updateAsset(job.assetId, { status: 'REJECTED', rejectionReason: issueReason([{ code: err.code, message: err.message }]), processingMs: Date.now() - started });
      log.info({ assetId: job.assetId, code: err.code, reason: err.message, detail: err.detail }, 'asset rejected (conversion)');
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

// The producer is supplied by main; importing this pipeline never opens a Redis connection.
let enqueueRepair: ((job: RepairAssetJob) => Promise<void>) | undefined;
export function setRepairEnqueuer(producer: (job: RepairAssetJob) => Promise<void>): void {
  enqueueRepair = producer;
}
export async function enqueueRepairJob(job: RepairAssetJob): Promise<void> {
  if (!enqueueRepair) throw new Error('Repair queue producer unavailable');
  await enqueueRepair(job);
  await markRepairEnqueued(job.assetId);
}

async function renderManifest(assetId: string, phase: 'before' | 'after', bytes: Buffer,
  analysis: Pick<AnalysisReport, 'bounds'>, signal: AbortSignal) {
  const images = await renderScan(bytes, analysis.bounds, signal);
  const entries = [];
  for (const view of VIEWS) {
    signal.throwIfAborted();
    const png = images[view];
    const hash = sha256(png);
    const objectKey = `review/scan-repair/${assetId}/${phase}/${hash}-${view}.png`;
    await putReviewObject(objectKey, png, 'image/png', signal);
    entries.push({ view, objectKey, sha256: hash, width: 256, height: 256, contentType: 'image/png' });
  }
  return renderManifestSchema.parse({ schemaVersion: 1, assetId, inputHash: sha256(bytes), phase,
    cameraRevision: 'gltf-six-v1', bounds: analysis.bounds, entries });
}

/**
 * OC-07 07e: the closed-side record of a root vendor scan (null for anything else): the phone's fact and the file's signals.
 * Never throws and never rejects: a measurement that fails leaves `file: null`, and the phone's fact still decides.
 */
function closedSideOf(measured: UploadedModel['closedSide'], target: Awaited<ReturnType<typeof getScanTarget>>, assetId: string,
  log: pino.Logger): ClosedSideRecord | null {
  if (!measured) return null;
  if ('error' in measured) log.warn({ assetId, err: measured.error }, 'closed-side measurement failed; only the phone\'s capture facts decide the flag');
  const record = closedSideRecord('error' in measured ? null : measured.signals, target.captureFacts);
  if (record.code) log.info({ assetId, basis: record.basis, side: record.side }, 'closed side suspected; flagged for review, not repaired');
  return record;
}

type ScanCheckpoint = { analysis: AnalysisReport | AnalysisReportV2; before?: unknown; declared: ProcessAssetJob['declared']; captureFacts?: unknown };
/** The version new scans are analysed with (OC-07). Only an explicit v2 switches; anything else is today's v1. */
const configuredVersion = (): RepairAlgorithmVersion => (config.SCAN_REPAIR_VERSION === 'v2' ? 'heuristic-v2' : 'heuristic-v1');
/** A child's version is its stored analysis's, never the setting read again later. */
const analysisVersion = (analysis: AnalysisReport | AnalysisReportV2): RepairAlgorithmVersion =>
  (analysis.selector === 'heuristic-v2' ? 'heuristic-v2' : 'heuristic-v1');
async function scanCheckpoint(job: ProcessAssetJob, bytes: Buffer, log: pino.Logger, target: Awaited<ReturnType<typeof getScanTarget>>): Promise<ScanCheckpoint | null> {
  // Nothing in this optional checkpoint may reject a valid uploaded source.
  try {
    if (target.tier !== 'TIER3_VENDOR_SCAN' || target.repairSourceAssetId) return null;
    if (config.BLENDER_MODE === 'off') {
      await saveRepairMetadata(job.assetId, { schemaVersion: 1, state: 'SKIPPED_BLENDER_UNAVAILABLE', analysis: null, before: null });
      return null;
    }
    // OC-10a part 3c: the checkpoint's clock starts when the Blender line is free, not when the job joins it, so a
    // photo-model render in front (up to 480 s) cannot use the checkpoint's time up before Blender has started on it.
    await blenderLineIdle();
    const signal = AbortSignal.timeout(config.SCAN_CHECKPOINT_TIMEOUT_MS);
    // OC-11: the floor is measured only when switched on; otherwise the call is exactly v2's.
    const analysis = configuredVersion() === 'heuristic-v2'
      ? (config.SCAN_REPAIR_FLOOR_REMOVAL === 'on'
        ? await analyseScanV2(bytes, target.declared, signal, { floor: true })
        : await analyseScanV2(bytes, target.declared, signal))
      : await analyseScan(bytes, signal);
    if (analysis.inputHash !== sha256(bytes)) throw new Error('Analysis input hash mismatch');
    let before;
    let previewWarning;
    try { before = await renderManifest(job.assetId, 'before', bytes, analysis, signal); }
    catch (err) {
      previewWarning = 'BEFORE_PREVIEW_UNAVAILABLE';
      log.warn({ assetId: job.assetId, err: (err as Error).message }, 'before previews unavailable; is S3_REVIEW_BUCKET configured and Blender rendering?');
    }
    await saveRepairMetadata(job.assetId, { schemaVersion: 1, state: 'ANALYSED', analysis,
      before: before ?? null, ...(previewWarning ? { previewWarning } : {}) });
    return { analysis, before, declared: target.declared, captureFacts: target.captureFacts ?? null };
  } catch (err) {
    log.warn({ assetId: job.assetId, err }, 'optional scan analysis failed; source validation continues');
    try { await saveRepairMetadata(job.assetId, { schemaVersion: 1, state: 'ANALYSIS_FAILED', analysis: null, before: null }); } catch { /* best effort */ }
    return null;
  }
}
/** OC-25 (F3): the phone's capture facts on the row, or a live photo set for the asset. A failed lookup refines nothing. */
async function scanHasEvidence(assetId: string, checkpoint: ScanCheckpoint, log: pino.Logger): Promise<boolean> {
  if (checkpoint.captureFacts !== undefined && checkpoint.captureFacts !== null) return true;
  try {
    if (await hasCaptureEvidence(assetId)) return true;
  } catch (err) {
    log.warn({ assetId, err }, 'capture evidence lookup failed; the scan is not refined');
    return false;
  }
  log.info({ assetId }, 'no capture facts or capture evidence (a ready model file); the scan is not refined');
  return false;
}
async function enqueueScanChild(job: ProcessAssetJob, normalizedInputKey: string, bytes: Buffer,
  checkpoint: ScanCheckpoint | null, log: pino.Logger): Promise<string | undefined> {
  if (!checkpoint) return undefined;
  // OC-11 slice 2a (R7.1): with the refinement layer on, every root scan analysed by v2 gets one refine child, in place of the
  // v2 child and whatever v2's strategy says (`none` included: the AI may still find faults). v2's strategy runs in its PREPARE.
  // OC-25 (F3): only a scan with capture evidence: the phone's capture facts, or a live photo set already beside it. A ready
  // model file from the web panel has neither; its refine run would only wait for photos that never come.
  const refine = config.SCAN_REFINE_ENABLED && checkpoint.analysis.selector === 'heuristic-v2' && await scanHasEvidence(job.assetId, checkpoint, log);
  if (!refine && checkpoint.analysis.strategy.strategy === 'none') return undefined;
  const algorithmVersion: RepairAlgorithmVersion = refine ? 'refine-v1' : analysisVersion(checkpoint.analysis);
  try {
    const child = await createRepairChild({ sourceAssetId: job.assetId, productId: job.productId,
      inputHash: sha256(bytes), normalizedInputKey, analysis: checkpoint.analysis,
      before: checkpoint.before, declared: checkpoint.declared,
      ...(algorithmVersion !== 'heuristic-v1' ? { algorithmVersion } : {}) });
    if (['ADMIN_REVIEW', 'VALIDATED', 'REJECTED'].includes(child.status)) return child.id;
    try {
      await enqueueRepairJob({ type: 'repair-asset', assetId: child.id, productId: job.productId,
        sourceAssetId: job.assetId, inputHash: sha256(bytes), algorithmVersion });
    } catch (err) { log.warn({ assetId: child.id, err }, 'repair enqueue deferred to reconciliation'); }
    return child.id;
  } catch (err) {
    log.warn({ assetId: job.assetId, err }, 'repair child creation failed; source remains reviewable');
    return undefined;
  }
}

/** Today's size rule, the same ratio as validateGlb's. */
const SIZE_TOLERANCE = 1.35;
const sizeRatio = (a: number, b: number) => Math.max(a, b) / Math.max(1e-6, Math.min(a, b));

/**
 * What the size check for partial scans does with a rejection, decided before the rejection is stored and without
 * Blender: `skip` (not a v2 single-SCALE_MISMATCH root vendor scan with Blender on), `unitError` (centimetres,
 * millimetres: refused without spending Blender time) or `analyse`.
 */
function sizeCheckPlan(target: Awaited<ReturnType<typeof getScanTarget>>, issues: ValidationIssue[],
  size: { width: number; depth: number; height: number }): 'skip' | 'unitError' | 'analyse' {
  if (configuredVersion() !== 'heuristic-v2' || config.BLENDER_MODE === 'off' || target.tier !== 'TIER3_VENDOR_SCAN' ||
      target.repairSourceAssetId || issues.length !== 1 || issues[0]!.code !== 'SCALE_MISMATCH') return 'skip';
  const declared = target.declared;
  // The declared diagonal bounds the footprint of a scan that arrived turned; the height has its own bound (a wardrobe
  // is taller than its footprint's diagonal).
  const reach = SIZE_TOLERANCE * Math.hypot(declared.width, declared.depth);
  if (Math.max(size.width, size.depth) > reach || size.height > SIZE_TOLERANCE * declared.height) return 'unitError';
  return 'analyse';
}

/** What the size check may still take after its mark: the wait in the Blender line, its analysis, then the put and the child's transaction. */
export const SIZE_CHECK_MARGIN_MS = 300_000;
export const sizeCheckLongestMs = () => BLENDER_LINE_WAIT_MS + config.SCAN_CHECKPOINT_TIMEOUT_MS + SIZE_CHECK_MARGIN_MS;
/** The RUNNING mark: when it was set, and the time after which the check has ended whatever happened to this process. */
function sizeCheckMark(now: number): { sizeCheck: 'RUNNING'; sizeCheckAt: string; sizeCheckUntil: string } {
  return { sizeCheck: 'RUNNING', sizeCheckAt: new Date(now).toISOString(), sizeCheckUntil: new Date(now + sizeCheckLongestMs()).toISOString() };
}

/**
 * The size check ended without a child: the root's mark says so, and the phone shows the rejection. Never throws; if
 * this write fails the mark stays RUNNING until its `sizeCheckUntil`, after which every reader counts the check as ended.
 */
async function endSizeCheck(assetId: string, log: pino.Logger): Promise<void> {
  try { await saveRepairMetadata(assetId, { sizeCheck: 'NO_REPAIR' }); }
  catch (err) { log.warn({ assetId, err }, 'size check end not stored; the mark counts as ended at its sizeCheckUntil'); }
}

/**
 * OC-07 "The size check for partial scans, and D1". Runs after today's SCALE_MISMATCH rejection is stored, only for a
 * `sizeCheckPlan` of `analyse`, and never throws: every outcome other than a partial scan with a committed child leaves
 * exactly that rejection. A partial scan keeps its normalised model (key only, no public URL) and partial-scan metadata,
 * and gets a v2 child, all in one transaction; the enqueue that follows is reconciled by the sweeper if it fails.
 */
async function partialScanChild(job: ProcessAssetJob, target: Awaited<ReturnType<typeof getScanTarget>>, bytes: Buffer,
  log: pino.Logger, closedSide: ClosedSideRecord | null): Promise<string | undefined> {
  const declared = target.declared;
  try {
    await blenderLineIdle(); // as in scanCheckpoint: the clock starts after the wait in the Blender line
    const analysis = await analyseScanV2(bytes, declared, AbortSignal.timeout(config.SCAN_CHECKPOINT_TIMEOUT_MS));
    if (analysis.inputHash !== sha256(bytes)) return undefined;
    const alignment = analysis.alignment;
    const partial = alignment !== null && !alignment.uncertain && alignment.width !== null && alignment.depth !== null &&
      analysis.operations.includes('cap_back') &&
      sizeRatio(alignment.width, declared.width) <= SIZE_TOLERANCE &&
      sizeRatio(analysis.bounds.height, declared.height) <= SIZE_TOLERANCE &&
      // Only too deep fails: a shallow depth is what the back panel completes.
      alignment.depth / declared.depth <= SIZE_TOLERANCE;
    if (!partial) {
      log.info({ assetId: job.assetId, strategy: analysis.strategy.strategy, uncertain: alignment?.uncertain ?? null }, 'size check: not a partial scan; rejection stands');
      return undefined;
    }
    const key = fullGlbObjectKey(job.assetId, job.productId, bytes);
    await putObject(key, bytes, 'model/gltf-binary');
    const inputHash = sha256(bytes);
    const child = await createPartialScanChild(
      { sourceAssetId: job.assetId, productId: job.productId, inputHash, normalizedInputKey: key, analysis,
        declared, algorithmVersion: 'heuristic-v2' },
      { normalizedInputKey: key, metadata: { schemaVersion: 1, state: 'ANALYSED', analysis, before: null, partialScan: { faces: ['back'] },
        sizeCheck: 'REPAIR_CHILD', ...(closedSide ? { closedSide } : {}) } },
    );
    log.info({ assetId: job.assetId, repairedAssetId: child.id }, 'partial scan: source stays rejected, v2 repair child created');
    if (['ADMIN_REVIEW', 'VALIDATED', 'REJECTED'].includes(child.status)) return child.id;
    try {
      await enqueueRepairJob({ type: 'repair-asset', assetId: child.id, productId: job.productId,
        sourceAssetId: job.assetId, inputHash, algorithmVersion: 'heuristic-v2' });
    } catch (err) { log.warn({ assetId: child.id, err }, 'repair enqueue deferred to reconciliation'); }
    return child.id;
  } catch (err) {
    log.warn({ assetId: job.assetId, err }, 'partial scan check failed; the size rejection stands');
    return undefined;
  }
}


class RepairValidationError extends Error {}
async function processRepair(job: RepairAssetJob, log: pino.Logger): Promise<AssetJobResult> {
  const started = Date.now();
  // Verify all queue identities before any update, including unavailable/claim writes.
  const target = await getRepairTarget(job);
  const result = (status: AssetJobResult['status'], reason?: string): AssetJobResult =>
    ({ assetId: job.assetId, status, processingMs: Date.now() - started, reason });
  if (['ADMIN_REVIEW', 'VALIDATED', 'REJECTED'].includes(target.status)) {
    return result(target.status as 'ADMIN_REVIEW' | 'VALIDATED' | 'REJECTED');
  }
  if (config.BLENDER_MODE === 'off') {
    await markRepairUnavailable(job.assetId);
    return result('FAILED', 'SKIPPED_BLENDER_UNAVAILABLE');
  }
  const token = await claimRepair(job.assetId, job.algorithmVersion);
  if (!token) return result('FAILED', 'REPAIR_NOT_CLAIMED');
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(new Error('Repair task deadline exceeded')), config.REPAIR_TASK_TIMEOUT_MS);
  const { signal } = controller;
  let heartbeatRunning = false;
  const heartbeat = setInterval(() => {
    if (heartbeatRunning) return;
    heartbeatRunning = true;
    void heartbeatRepair(job.assetId, token).then(ok => {
      if (!ok) controller.abort(new Error('Repair lease lost'));
    }).catch(() => controller.abort(new Error('Repair heartbeat failed')))
      .finally(() => { heartbeatRunning = false; });
  }, 30_000);
  heartbeat.unref();
  try {
    // OC-11 slice 2a: a refine child's repair job is its run's PREPARE; the run then goes on outside this job.
    if (job.algorithmVersion === 'refine-v1') return await prepareRefine(job, target, token, signal, log, started);
    // The job's version alone chooses schema, repair, re-analysis and gate; v1 is exactly the earlier path.
    const v2 = job.algorithmVersion === 'heuristic-v2';
    const before = v2 ? analysisReportV2Schema.parse(target.analysis) : analysisReportSchema.parse(target.analysis);
    const input = await getObject(target.normalizedInputKey, signal);
    if (sha256(input) !== job.inputHash || before.inputHash !== job.inputHash) throw new RepairValidationError('Immutable input hash mismatch');
    signal.throwIfAborted();
    const repaired = v2 ? await repairScanV2(input, before as AnalysisReportV2, signal) : await repairScan(input, before as AnalysisReport, signal);
    const doc = await normalizeGlb(await readGlb(repaired.glb));
    const bytes = await writeGlb(doc);
    const report = await inspectGlb(doc);
    const issues = validateGlb(report, bytes.length, budget, target.declared);
    if (issues.length) throw new RepairValidationError(issueReason(issues));
    // OC-11: the child is measured for a floor whenever its root was, whatever the setting says now.
    const measureFloor = v2 && (before as AnalysisReportV2).fusedFloor !== undefined;
    const after = v2
      ? (measureFloor
        ? await analyseScanV2(bytes, (before as AnalysisReportV2).declared, signal, { floor: true })
        : await analyseScanV2(bytes, (before as AnalysisReportV2).declared, signal))
      : await analyseScan(bytes, signal);
    if (after.inputHash !== sha256(bytes)) throw new RepairValidationError('Post-analysis hash mismatch');
    if (v2) assertRepairQualityV2(before as AnalysisReportV2, after as AnalysisReportV2);
    else assertRepairQuality(before as AnalysisReport, after as AnalysisReport);
    const warnings: string[] = [];
    const commonBounds = {
      min: before.bounds.min.map((v, i) => Math.min(v, after.bounds.min[i]!)),
      max: before.bounds.max.map((v, i) => Math.max(v, after.bounds.max[i]!)),
    };
    const frame = { bounds: { ...before.bounds, ...commonBounds,
      width: commonBounds.max[0]! - commonBounds.min[0]!,
      height: commonBounds.max[1]! - commonBounds.min[1]!,
      depth: commonBounds.max[2]! - commonBounds.min[2]!,
    } } as Pick<AnalysisReport, 'bounds'>;
    let beforeManifest;
    let afterManifest;
    // Regenerate the child's comparison pair with the exact same common frame.
    try { beforeManifest = await renderManifest(job.sourceAssetId, 'before', input, frame, signal); }
    catch (err) {
      warnings.push('BEFORE_PREVIEW_UNAVAILABLE');
      log.warn({ assetId: job.assetId, err: (err as Error).message }, 'before previews unavailable; is S3_REVIEW_BUCKET configured and Blender rendering?');
    }
    try { afterManifest = await renderManifest(job.assetId, 'after', bytes, frame, signal); }
    catch (err) {
      warnings.push('AFTER_PREVIEW_UNAVAILABLE');
      log.warn({ assetId: job.assetId, err: (err as Error).message }, 'after previews unavailable; is S3_REVIEW_BUCKET configured and Blender rendering?');
    }
    signal.throwIfAborted();
    const key = fullGlbObjectKey(job.assetId, job.productId, bytes);
    const url = await putObject(key, bytes, 'model/gltf-binary', undefined, signal);
    let mobileGlbUrl: string | null = null;
    let usdzUrl: string | null = null;
    try {
      const mobile = await buildMobileDerivative(await readGlb(bytes), mobileBudget, bytes.length);
      signal.throwIfAborted();
      mobileGlbUrl = await putObject(mobileGlbObjectKey(job.assetId, job.productId, mobile.buffer), mobile.buffer, 'model/gltf-binary', undefined, signal);
    } catch { warnings.push('MOBILE_DERIVATIVE_UNAVAILABLE'); }
    // USDZ remains optional. A deadline or lease loss cannot finalize a partial run.
    try {
      signal.throwIfAborted();
      const usdz = await glbToUsdz(bytes, signal);
      signal.throwIfAborted();
      usdzUrl = await putObject(usdzObjectKey(job.assetId, job.productId, usdz), usdz, 'model/vnd.usdz+zip', undefined, signal);
    } catch { warnings.push('USDZ_DERIVATIVE_UNAVAILABLE'); }
    signal.throwIfAborted();
    const updated = await finishRepair(job.assetId, token, { status: 'ADMIN_REVIEW', isCurrent: false,
      rejectionReason: null, glbObjectKey: key, glbUrl: url, mobileGlbUrl, usdzUrl,
      triangleCount: report.triangleCount, fileSize: bytes.length, bounds: report.size,
      heightMap: heightMapOrNull(doc, job.assetId, log), processingMs: Date.now() - started },
    { state: 'COMPLETED', afterAnalysis: after, metrics: repaired.metrics, warnings, before: beforeManifest ?? null,
      ...(afterManifest ? { after: afterManifest } : {}) });
    if (!updated) return result('FAILED', 'REPAIR_LEASE_LOST');
    return { ...result('ADMIN_REVIEW'), glbObjectKey: key, triangleCount: report.triangleCount,
      fileSize: bytes.length, bounds: report.size };
  } catch (err) {
    const conversionCode = err instanceof ConversionError ? err.code : undefined;
    if (conversionCode === 'BLENDER_UNAVAILABLE') {
      // Capability, not a fault of this scan: no retry spin; an explicit retry after restoring Blender can reuse the child.
      await finishRepair(job.assetId, token, { status: 'FAILED', rejectionReason: issueReason([
        { code: 'SKIPPED_BLENDER_UNAVAILABLE', message: 'Blender is unavailable; the scan was not repaired.' },
      ]), processingMs: Date.now() - started }, { state: 'SKIPPED_BLENDER_UNAVAILABLE' });
      return result('FAILED', 'SKIPPED_BLENDER_UNAVAILABLE');
    }
    // Deterministic outcomes are terminal no-ops: nothing was wrong with the infrastructure, so retrying cannot help.
    const noSafeRepair = conversionCode === 'NO_SAFE_REPAIR';
    const quality = err instanceof RepairQualityError;
    if (noSafeRepair || quality || err instanceof RepairValidationError || conversionCode === REPAIR_STRATEGY_MISMATCH) {
      const code = noSafeRepair ? 'NO_SAFE_REPAIR' : quality ? err.code : 'REPAIR_VALIDATION';
      const message = (err as Error).message;
      await finishRepair(job.assetId, token, { status: 'REJECTED', rejectionReason: issueReason([{ code, message }]),
        processingMs: Date.now() - started }, { state: noSafeRepair ? 'SKIPPED_NO_SAFE_REPAIR' : 'REJECTED', rejectionCode: code });
      log.info({ assetId: job.assetId, code }, 'repair child rejected without retry; source untouched');
      return result('REJECTED', message);
    }
    await finishRepair(job.assetId, token, { status: 'FAILED', rejectionReason: issueReason([
      { code: 'REPAIR_INFRASTRUCTURE', message: 'Scan repair infrastructure failed.' },
    ]), processingMs: Date.now() - started }, { state: 'FAILED' });
    throw err;
  } finally {
    clearTimeout(deadline);
    clearInterval(heartbeat);
  }
}

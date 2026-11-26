/**
 * OC-11 slice 2a: the worker's three parts of an AI refinement run (docs/tasks/capture/OC-11-ai-directed-repair.md R6, R7 and
 * "As built: slice 2a"). The API's runner (`apps/api/src/capture-ai/refine.runner.ts`) does the calls and the plans.
 *
 *   PREPARE   the refine child's `repair-asset` job: c0 from the root (v2's own strategy when it has one, tiny debris without
 *             AI), its six 512 px views, the run (status API)                                     -> `prepareRefine`
 *   APPLY     `refine-apply`: the newest APPLY step's plan on the accepted candidate; step checks; views -> the step, run API
 *   FINALISE  `refine-finalise`: the child from the run's final candidate (GLB, mobile GLB, USDZ, review pair, ADMIN_REVIEW),
 *             or REJECTED `REFINE_*` when nothing changed (the root is then what is shown)          -> the child, run DONE
 *
 * Rules: the worker never reads a frame, an evidence key or a model answer; it reads the plan (closed codes, regions) and the
 * candidates (review bucket, named by sha256). Every write is guarded by the run's nonce (`refine-store.ts`). Never blocking:
 * a step that cannot be applied is recorded with its code and the API decides; a FINALISE that fails is tried once more by
 * the sweep and then ends the child FAILED (the root is shown).
 */
import { refineJobSchema, type RefineJob } from '@keyif/jobs/photo-model';
import type { RepairAssetJob, AssetJobResult } from '@keyif/jobs';
import type pino from 'pino';
import { config } from './config.js';
import { ConversionError, fullGlbObjectKey, glbToUsdz, mobileGlbObjectKey, usdzObjectKey } from './convert.js';
import { type RepairTarget } from './db.js';
import { buildMobileDerivative, computeBounds, computeHeightMap, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from './glb.js';
import { issueReason } from './reason.js';
import {
  acceptedApplySteps, expireRefineJob, finishRefine, recordApplyResult, REFINE_JOB_LEASE_MARGIN_MS, refineWork, startRefineJob, startRefineRun, type RefineStepRow,
} from './refine-store.js';
import { analyseScanV2 } from './repair/analyse.js';
import { analysisReportV2Schema, boundsSchema, renderManifestSchema, REPAIR_STRATEGY_MISMATCH, sha256, VIEWS, type AnalysisReport, type AnalysisReportV2, type DeclaredSize, type View } from './repair/contracts.js';
import { assertRepairQualityV2, RepairQualityError } from './repair/heuristic.js';
import { applyRefineT1, renderCandidate, turnBack, turnSideDown } from './repair/refine.js';
import { checksPassed, refineStepChecks, type RefineCheck, type Size } from './repair/refine-checks.js';
import { REFINE_RENDER_SIZE, refineModelKey, refinePlanSchema, refineRenderKey, refineRendersSchema, type RefinePlannedOp, type RefineRenders } from './repair/refine-contracts.js';
import { renderScan } from './repair/render.js';
import { repairScanV2 } from './repair/repair.js';
import { getObject, getRefineObject, putObject, putRefineObject, putReviewObject } from './storage.js';

const budget = { maxTriangles: config.ASSET_MAX_TRIANGLES, maxFileBytes: config.ASSET_MAX_FILE_BYTES, maxTexturePx: config.ASSET_MAX_TEXTURE_PX };
const mobileBudget = { maxTriangles: config.MOBILE_MAX_TRIANGLES, maxTexturePx: config.MOBILE_MAX_TEXTURE_PX };

const normalised = async (bytes: Buffer): Promise<Buffer> => writeGlb(await normalizeGlb(await readGlb(bytes)));
type Bounds = AnalysisReport['bounds'];
async function boundsOf(bytes: Buffer): Promise<Bounds> {
  const { min, max } = computeBounds(await readGlb(bytes));
  return boundsSchema.parse({ min, max, width: max[0] - min[0], height: max[1] - min[1], depth: max[2] - min[2] });
}
const sizeOf = (b: Bounds): Size => ({ width: b.width, depth: b.depth, height: b.height });

/** The closed side a refine run may never act on, in the candidates' frame; `TURNED` when PREPARE turned the scan (unknown). */
export type RefineClosedSide = View | null | 'TURNED';
function closedSideOf(metadata: unknown, turned: boolean): RefineClosedSide {
  const side = (metadata as { closedSide?: { code?: unknown; side?: unknown } } | null)?.closedSide;
  const named = side && side.code && typeof side.side === 'string' && (VIEWS as readonly string[]).includes(side.side) ? side.side as View : null;
  return named && turned ? 'TURNED' : named;
}

/** Stores a candidate (its GLB and its six views) in the review bucket; the manifest the steps keep. */
async function storeCandidate(childId: string, glb: Buffer, signal: AbortSignal): Promise<{ renders: RefineRenders; frame: Bounds }> {
  const frame = await boundsOf(glb);
  const views = await renderCandidate(glb, frame, signal);
  const glbSha = sha256(glb);
  const glbKey = refineModelKey(childId, glbSha);
  signal.throwIfAborted();
  await putRefineObject(glbKey, glb, 'model/gltf-binary', signal);
  const entries = [];
  for (const view of VIEWS) {
    const png = views[view];
    const sha = sha256(png);
    const objectKey = refineRenderKey(childId, sha, view);
    await putRefineObject(objectKey, png, 'image/png', signal);
    entries.push({ view, objectKey, sha256: sha, width: REFINE_RENDER_SIZE, height: REFINE_RENDER_SIZE, contentType: 'image/png' as const });
  }
  return { renders: refineRendersSchema.parse({ schemaVersion: 1, glb: { objectKey: glbKey, sha256: glbSha, bytes: glb.length }, frame, size: REFINE_RENDER_SIZE, entries }), frame };
}

async function loadCandidate(childId: string, sha: string, signal: AbortSignal): Promise<Buffer | null> {
  const bytes = await getRefineObject(refineModelKey(childId, sha), signal);
  if (bytes === 'MISSING' || bytes === 'TOO_LARGE' || sha256(bytes) !== sha) return null;
  return bytes;
}

/** Deterministic outcomes of v2's own repair: c0 is then the root itself, with the code recorded. */
const deterministic = (err: unknown): string | null => {
  if (err instanceof RepairQualityError) return err.code;
  if (err instanceof ConversionError && (err.code === 'NO_SAFE_REPAIR' || err.code === REPAIR_STRATEGY_MISMATCH)) return err.code;
  if (err instanceof RefineValidationError) return 'REPAIR_VALIDATION';
  return null;
};
class RefineValidationError extends Error {}

// ------------------------------------------------------------------------------------------------------------- PREPARE

/**
 * PREPARE (R6.1 step 1), run by `processRepair` for a `refine-v1` child after its claim. Throws what `processRepair` handles
 * as for any repair (Blender unavailable: FAILED, not retried; infrastructure: FAILED and retried). Returns the job result.
 */
export async function prepareRefine(job: RepairAssetJob, target: RepairTarget, token: string, signal: AbortSignal, log: pino.Logger,
  started: number): Promise<AssetJobResult> {
  const before = analysisReportV2Schema.parse(target.analysis);
  const input = await getObject(target.normalizedInputKey, signal);
  if (sha256(input) !== job.inputHash || before.inputHash !== job.inputHash) throw new ConversionError('Immutable input hash mismatch', REPAIR_STRATEGY_MISMATCH, false);
  const declared = target.declared;
  const steps: { op: string; outcome: string; code?: string }[] = [];
  let c0 = input;
  let turned = false;
  // 1. v2's own strategy, exactly as a v2 child would run it (slice 1's floor included when the root was measured for it).
  if (before.strategy.strategy !== 'none') {
    try {
      const repaired = await repairScanV2(input, before, signal);
      const bytes = await normalised(repaired.glb);
      const issues = validateGlb(await inspectGlb(await readGlb(bytes)), bytes.length, budget, declared);
      if (issues.length) throw new RefineValidationError(issueReason(issues));
      const after = before.fusedFloor !== undefined
        ? await analyseScanV2(bytes, before.declared, signal, { floor: true })
        : await analyseScanV2(bytes, before.declared, signal);
      assertRepairQualityV2(before, after);
      c0 = bytes;
      turned = repaired.metrics.yaw !== 0;
      steps.push(...repaired.metrics.operations.map((op) => ({ op, outcome: 'APPLIED' })));
    } catch (err) {
      const code = deterministic(err);
      if (!code) throw err;
      steps.push({ op: before.strategy.strategy, outcome: 'REFUSED', code });
      log.info({ assetId: job.assetId, code }, 'refine PREPARE: v2 strategy refused; c0 starts from the root');
    }
  }
  // 2. Tiny debris, without AI (R4 remove_piece: components <= 0.5 % of the surface, >= 2 cm from the body). No frame is
  // cited here, so (rule 19, R4 "refused when the piece defines a bound and no frame is cited") refine.py never removes a
  // piece that sets one of the candidate's bounds or lies on the suspected closed side, and the step checks keep the strict
  // 2 cm bound (no removed piece explains a shrink). A turned scan's closed side is unknown in its frame: no debris then.
  const closedSide = closedSideOf(target.repairMetadata, turned);
  if (closedSide === 'TURNED') steps.push({ op: 'remove_debris', outcome: 'REFUSED', code: 'SIDE_UNKNOWN' });
  else try {
    const frame = await boundsOf(c0);
    const debris = await applyRefineT1(c0, [{ id: 'd1', op: 'remove_debris', regions: [] }], frame, closedSide, signal);
    if (debris.metrics.operations[0]?.status === 'APPLIED') {
      const bytes = await normalised(debris.glb);
      const checks = refineStepChecks({ declared, base: sizeOf(frame), candidate: sizeOf(await boundsOf(bytes)),
        issues: validateGlb(await inspectGlb(await readGlb(bytes)), bytes.length, budget, declared), metrics: debris.metrics });
      if (checksPassed(checks)) {
        c0 = bytes;
        steps.push({ op: 'remove_debris', outcome: 'APPLIED' });
      } else steps.push({ op: 'remove_debris', outcome: 'REFUSED', code: 'CHECKS_FAILED' });
    }
  } catch (err) {
    if (err instanceof ConversionError && err.code === 'BLENDER_UNAVAILABLE') throw err;
    // Debris removal is optional: c0 stays as it was.
    steps.push({ op: 'remove_debris', outcome: 'REFUSED', code: 'DEBRIS_FAILED' });
    log.warn({ assetId: job.assetId, err: (err as Error).message }, 'refine PREPARE: debris removal failed; c0 kept');
  }
  signal.throwIfAborted();
  const { renders } = await storeCandidate(job.assetId, c0, signal);
  const run = await startRefineRun({ childId: job.assetId, token, rootId: job.sourceAssetId, rootSha256: job.inputHash, baseSha256: sha256(c0),
    deadlineMinutes: config.SCAN_REFINE_DEADLINE_MINUTES, prepare: { result: { operations: steps, closedSide, turned }, renders } });
  if (!run) return { assetId: job.assetId, status: 'FAILED', reason: 'REPAIR_LEASE_LOST', processingMs: Date.now() - started };
  log.info({ assetId: job.assetId, runId: run.runId, operations: steps, changed: sha256(c0) !== job.inputHash }, 'refine PREPARE done; the API inspects next');
  // The child stays CONVERTING while its run lasts; the job itself is done.
  return { assetId: job.assetId, status: 'ADMIN_REVIEW', repairState: 'REFINING', processingMs: Date.now() - started };
}

// ------------------------------------------------------------------------------------------------------------- APPLY

/** The manifest of the step whose output is `sha` (PREPARE's c0 or an accepted APPLY's): the frame its views were made in. */
function rendersOf(steps: readonly RefineStepRow[], sha: string): RefineRenders | null {
  const step = [...steps].reverse().find((s) => s.out_sha256 === sha && s.renders);
  const parsed = refineRendersSchema.safeParse(step?.renders);
  return parsed.success ? parsed.data : null;
}

type ApplyOutcome = { glb: Buffer | null; result: Record<string, unknown>; code: string | null };

/**
 * Slice 3 (R4: "more than 25 % of the surface in one scan" refused): the surface already replaced by the run's accepted T3
 * steps, and the surface it is a share of (the input of the first of them; none yet: the current step's own input).
 */
export function priorTubeArea(steps: readonly RefineStepRow[]): { priorRemoved: number; scanSurface?: number } {
  let priorRemoved = 0;
  let scanSurface: number | undefined;
  for (const step of steps) {
    if (step.kind !== 'APPLY' || step.verdict !== 'ACCEPTED' || (step.plan as { tier?: string } | null)?.tier !== 'T3') continue;
    const result = step.result as { before?: { surfaceArea?: number }; operations?: { op?: string; status?: string; removedArea?: number }[] } | null;
    scanSurface ??= typeof result?.before?.surfaceArea === 'number' ? result.before.surfaceArea : undefined;
    for (const op of result?.operations ?? []) if (op.op === 'replace_tube' && op.status === 'APPLIED') priorRemoved += op.removedArea ?? 0;
  }
  return { priorRemoved, ...(scanSurface ? { scanSurface } : {}) };
}

/** A floor or wall slab through slice 1's `remove_floor` (the wall: turned down, cut as a floor, turned back). Exported for the Blender test. */
export async function applyFloorLike(base: Buffer, op: RefinePlannedOp, declared: DeclaredSize, signal: AbortSignal): Promise<ApplyOutcome> {
  const side = op.op === 'remove_wall_slab' ? op.side as 'front' | 'back' | 'left' | 'right' : null;
  let glb = base;
  let frameDeclared = declared;
  if (side) {
    const turned = await turnSideDown(base, side, declared);
    glb = await normalised(turned.glb);
    frameDeclared = turned.declared;
  }
  const before = await analyseScanV2(glb, frameDeclared, signal, { floor: true });
  const opResult = { id: op.id, op: op.op, status: 'REFUSED' as 'REFUSED' | 'APPLIED', code: null as string | null, floor: before.fusedFloor ?? null };
  if (!before.operations.includes('remove_floor')) {
    opResult.code = side ? 'WALL_NOT_DETECTED' : 'FLOOR_NOT_DETECTED';
    return { glb: null, result: { operations: [opResult] }, code: 'NOTHING_APPLIED' };
  }
  const repaired = await repairScanV2(glb, before, signal);
  let out = await normalised(repaired.glb);
  const after = await analyseScanV2(out, frameDeclared, signal, { floor: true });
  try { assertRepairQualityV2(before, after); }
  catch (err) {
    if (!(err instanceof RepairQualityError)) throw err;
    opResult.code = err.code;
    return { glb: null, result: { operations: [opResult], floorMetrics: repaired.metrics.floor ?? null }, code: 'CHECKS_FAILED' };
  }
  if (side) out = await normalised(await turnBack(out, side));
  opResult.status = 'APPLIED';
  return { glb: out, result: { operations: [opResult], floorMetrics: repaired.metrics.floor ?? null, slabAxis: side === 'left' || side === 'right' ? 'width' : side ? 'depth' : 'height' }, code: null };
}

async function applyStep(job: RefineJob, log: pino.Logger, signal: AbortSignal): Promise<void> {
  const work = await refineWork(job.runId, job.nonce, 'APPLY');
  if (!work) { log.info({ runId: job.runId }, 'refine-apply: the run no longer waits for this job'); return; }
  const { run, steps } = work;
  const step = steps.find((s) => s.n === run.step && s.kind === 'APPLY');
  const record = (outcome: { outSha256: string | null; result: unknown; renders: unknown; rejectCode: string | null }) =>
    recordApplyResult(run.id, job.nonce, run.step, outcome);
  if (!step || step.in_sha256 !== run.accepted_sha256) { await record({ outSha256: null, result: null, renders: null, rejectCode: 'STEP_MISMATCH' }); return; }
  const plan = refinePlanSchema.safeParse(step.plan);
  if (!plan.success) { await record({ outSha256: null, result: null, renders: null, rejectCode: 'PLAN_INVALID' }); return; }
  if (config.BLENDER_MODE === 'off') { await record({ outSha256: null, result: null, renders: null, rejectCode: 'BLENDER_UNAVAILABLE' }); return; }
  const childId = run.child_asset_id;
  const metadata = run.child_metadata ?? {};
  const declared = metadata.declared as DeclaredSize | undefined;
  const baseRenders = rendersOf(steps, step.in_sha256);
  const base = await loadCandidate(childId, step.in_sha256, signal);
  if (!declared || !baseRenders || !base) { await record({ outSha256: null, result: null, renders: null, rejectCode: 'CANDIDATE_MISSING' }); return; }
  const prepare = steps.find((s) => s.kind === 'PREPARE')?.result as { closedSide?: RefineClosedSide } | undefined;
  const closedSide = prepare?.closedSide ?? null;
  let outcome: ApplyOutcome;
  try {
    const floorLike = plan.data.ops[0]!.op === 'remove_floor' || plan.data.ops[0]!.op === 'remove_wall_slab';
    if (floorLike) outcome = await applyFloorLike(base, plan.data.ops[0]!, declared, signal);
    else {
      // T1 clean-up and (slice 3) T3 `replace_tube` both run in refine.py; a T3 operation carries its part kind and material.
      const t1 = await applyRefineT1(base, plan.data.ops.map((o) => ({ id: o.id, op: o.op as 'remove_piece' | 'close_hole' | 'cap_tube_end' | 'replace_tube', regions: o.regions,
        ...(o.op === 'replace_tube' ? { part: o.part, ...(o.material ? { material: o.material } : {}) } : {}) })),
      baseRenders.frame, closedSide === 'TURNED' ? null : closedSide, signal);
      const out = await normalised(t1.glb);
      const applied = t1.metrics.operations.some((o) => o.status === 'APPLIED');
      outcome = { glb: applied ? out : null, result: { ...t1.metrics }, code: applied ? null : 'NOTHING_APPLIED' };
    }
    if (outcome.glb) {
      const doc = await readGlb(outcome.glb);
      const checks: RefineCheck[] = refineStepChecks({
        declared, base: sizeOf(baseRenders.frame), candidate: sizeOf(await boundsOf(outcome.glb)),
        issues: validateGlb(await inspectGlb(doc), outcome.glb.length, budget, declared),
        ...(outcome.result.kind === 'refine-t1' || outcome.result.kind === 'refine-t3' ? { metrics: outcome.result as never } : {}),
        // Each removal's union extent (it covers every removed component, also past the 64 listed targets).
        removed: ((outcome.result.operations ?? []) as { status: string; extent?: { min: number[]; max: number[] }; targets?: { min?: number[]; max?: number[] }[] }[])
          .filter((o) => o.status === 'APPLIED')
          .flatMap((o) => (o.extent ? [o.extent] : (o.targets ?? []).flatMap((t) => (t.min && t.max ? [{ min: t.min, max: t.max }] : [])))),
        baseExtent: baseRenders.frame,
        ...(typeof outcome.result.slabAxis === 'string' ? { slabAxis: outcome.result.slabAxis as keyof Size } : {}),
        ...(plan.data.tier === 'T3' ? { tube: { regions: Object.fromEntries(plan.data.ops.map((o) => [o.id, o.regions])), frame: baseRenders.frame, ...priorTubeArea(steps) } } : {}),
      });
      outcome.result = { ...outcome.result, checks };
      if (!checksPassed(checks)) outcome = { glb: null, result: outcome.result, code: 'CHECKS_FAILED' };
    }
  } catch (err) {
    if (err instanceof ConversionError && err.code === 'BLENDER_UNAVAILABLE') outcome = { glb: null, result: {}, code: 'BLENDER_UNAVAILABLE' };
    else if (err instanceof ConversionError || err instanceof RepairQualityError) outcome = { glb: null, result: { error: (err as Error).name }, code: 'APPLY_FAILED' };
    else throw err;
  }
  signal.throwIfAborted();
  if (!outcome.glb) {
    await record({ outSha256: null, result: outcome.result, renders: null, rejectCode: outcome.code ?? 'NOTHING_APPLIED' });
    log.info({ runId: run.id, n: run.step, code: outcome.code }, 'refine-apply: step not applied');
    return;
  }
  const { renders } = await storeCandidate(childId, outcome.glb, signal);
  const stored = await record({ outSha256: sha256(outcome.glb), result: outcome.result, renders, rejectCode: null });
  log.info({ runId: run.id, n: run.step, stored }, 'refine-apply: candidate made; the API inspects it');
}

// ------------------------------------------------------------------------------------------------------------- FINALISE

/** The child's rejection code when the run ends with the uploaded scan unchanged (always `REFINE_*`, R7.1). */
export const refineRawCode = (endReason: string | null): string =>
  (!endReason || endReason === 'NOTHING_TO_FIX' || endReason === 'MAX_STEPS' ? 'REFINE_NOTHING_CHANGED' : `REFINE_${endReason}`);

async function reviewManifest(assetId: string, phase: 'before' | 'after', bytes: Buffer, frame: Bounds, signal: AbortSignal) {
  const images = await renderScan(bytes, frame, signal);
  const entries = [];
  for (const view of VIEWS) {
    const png = images[view];
    const hash = sha256(png);
    const objectKey = `review/scan-repair/${assetId}/${phase}/${hash}-${view}.png`;
    await putReviewObject(objectKey, png, 'image/png', signal);
    entries.push({ view, objectKey, sha256: hash, width: 256, height: 256, contentType: 'image/png' });
  }
  return renderManifestSchema.parse({ schemaVersion: 1, assetId, inputHash: sha256(bytes), phase, cameraRevision: 'gltf-six-v1', bounds: frame, entries });
}

/**
 * E (2026-11-26): the findings of the run's last look at its accepted candidate that no operation fixed, with the planner's
 * reason (codes only), from the planning the API keeps on that INSPECT step. Empty when the look found nothing, or for a
 * run planned before the planning was recorded.
 */
export function unfixedFindings(run: { accepted_sha256: string | null }, steps: readonly Pick<RefineStepRow, 'kind' | 'in_sha256' | 'plan' | 'n'>[]): { findingId: string; reason: string }[] {
  const look = [...steps].sort((a, b) => b.n - a.n).find((s) => s.kind === 'INSPECT' && s.in_sha256 === run.accepted_sha256);
  const planning = look?.plan as { version?: unknown; refused?: unknown } | null | undefined;
  if (!planning || planning.version !== 'planning-v1' || !Array.isArray(planning.refused)) return [];
  return planning.refused.flatMap((r: unknown) => {
    const { findingId, reason } = (r ?? {}) as { findingId?: unknown; reason?: unknown };
    return typeof findingId === 'string' && typeof reason === 'string' ? [{ findingId, reason }] : [];
  });
}

/** What the projections read of a finished run (`repair_metadata.refine`): codes only. */
function refineSummary(run: { id: string; mode: string | null; end_reason: string | null }, state: 'REFINED' | 'RAW', prepare: unknown, accepted: readonly RefineStepRow[],
  unfixed: readonly { findingId: string; reason: string }[] = []) {
  const ops = accepted.flatMap((step) => {
    const plan = refinePlanSchema.safeParse(step.plan);
    if (!plan.success) return [];
    const results = ((step.result as { operations?: { id?: string; status?: string }[] } | null)?.operations ?? []);
    return plan.data.ops.filter((op) => results.some((r) => r.id === op.id && r.status === 'APPLIED'))
      .map((op) => ({ step: step.n, op: op.op, tier: plan.data.tier, findingId: op.findingId, code: op.code, part: op.part, frames: op.frames,
        ...(op.material ? { material: op.material } : {}) }));
  });
  return { state, runId: run.id, mode: run.mode, reason: run.end_reason, stepsApplied: accepted.length, ops, unfixed: [...unfixed],
    prepare: (prepare as { operations?: unknown } | null)?.operations ?? [] };
}

async function finaliseStep(job: RefineJob, log: pino.Logger, signal: AbortSignal): Promise<void> {
  const started = Date.now();
  const work = await refineWork(job.runId, job.nonce, 'FINALISE');
  if (!work) { log.info({ runId: job.runId }, 'refine-finalise: the run no longer waits for this job'); return; }
  const { run, steps } = work;
  const endReason = run.end_reason ?? 'NOTHING_TO_FIX';
  const prepare = steps.find((s) => s.kind === 'PREPARE')?.result ?? null;
  const unfixed = unfixedFindings(run, steps);
  const metadata = run.child_metadata ?? {};
  const finalSha = run.final_sha256 ?? run.base_sha256;
  // ENFORCED: the accepted APPLY steps are what the vendor sees; WATCH (and OFF): only c0, the AI's steps are the admin's record.
  const accepted = run.mode === 'ENFORCED' && finalSha === run.accepted_sha256 ? await acceptedApplySteps(run.id) : [];
  const raw = async () => {
    const code = refineRawCode(endReason);
    const done = await finishRefine(run.id, job.nonce, {
      status: 'REJECTED', rejectionReason: issueReason([{ code, message: 'The scan was not changed by the refinement; the uploaded scan is shown.' }]),
      processingMs: Date.now() - started,
    }, { state: 'REJECTED', rejectionCode: code, refine: refineSummary(run, 'RAW', prepare, [], unfixed) }, endReason);
    log.info({ runId: run.id, code, done }, 'refine-finalise: ended with the uploaded scan');
  };
  if (finalSha === run.root_sha256) { await raw(); return; }
  const glb = await loadCandidate(run.child_asset_id, finalSha, signal);
  if (!glb) throw new Error('Refine candidate missing');
  const doc = await readGlb(glb);
  const report = await inspectGlb(doc);
  const declared = metadata.declared as DeclaredSize | undefined;
  const issues = validateGlb(report, glb.length, budget, declared);
  if (issues.length) { log.warn({ runId: run.id, issues: issues.map((i) => i.code) }, 'refine-finalise: final candidate fails validation; raw scan kept'); await raw(); return; }
  const warnings: string[] = [];
  const rootAnalysis = analysisReportV2Schema.safeParse(metadata.analysis);
  let afterAnalysis: AnalysisReportV2 | null = null;
  try {
    afterAnalysis = rootAnalysis.success && declared
      ? (rootAnalysis.data.fusedFloor !== undefined ? await analyseScanV2(glb, declared, signal, { floor: true }) : await analyseScanV2(glb, declared, signal))
      : null;
  } catch { warnings.push('AFTER_ANALYSIS_UNAVAILABLE'); }
  const finalBounds = await boundsOf(glb);
  const rootBounds = rootAnalysis.success ? rootAnalysis.data.bounds : finalBounds;
  const min = rootBounds.min.map((v, i) => Math.min(v, finalBounds.min[i]!)) as [number, number, number];
  const max = rootBounds.max.map((v, i) => Math.max(v, finalBounds.max[i]!)) as [number, number, number];
  const frame = { min, max, width: max[0] - min[0], height: max[1] - min[1], depth: max[2] - min[2] };
  let beforeManifest = null;
  let afterManifest = null;
  try {
    const rootBytes = typeof metadata.normalizedInputKey === 'string' ? await getObject(metadata.normalizedInputKey, signal) : null;
    if (rootBytes && sha256(rootBytes) === run.root_sha256) beforeManifest = await reviewManifest(run.root_asset_id, 'before', rootBytes, frame, signal);
    else warnings.push('BEFORE_PREVIEW_UNAVAILABLE');
  } catch { warnings.push('BEFORE_PREVIEW_UNAVAILABLE'); }
  try { afterManifest = await reviewManifest(run.child_asset_id, 'after', glb, frame, signal); }
  catch { warnings.push('AFTER_PREVIEW_UNAVAILABLE'); }
  signal.throwIfAborted();
  const key = fullGlbObjectKey(run.child_asset_id, run.product_id, glb);
  const url = await putObject(key, glb, 'model/gltf-binary', undefined, signal);
  let mobileGlbUrl: string | null = null;
  let usdzUrl: string | null = null;
  try {
    const mobile = await buildMobileDerivative(await readGlb(glb), mobileBudget, glb.length);
    mobileGlbUrl = await putObject(mobileGlbObjectKey(run.child_asset_id, run.product_id, mobile.buffer), mobile.buffer, 'model/gltf-binary', undefined, signal);
  } catch { warnings.push('MOBILE_DERIVATIVE_UNAVAILABLE'); }
  try {
    const usdz = await glbToUsdz(glb, signal);
    usdzUrl = await putObject(usdzObjectKey(run.child_asset_id, run.product_id, usdz), usdz, 'model/vnd.usdz+zip', undefined, signal);
  } catch { warnings.push('USDZ_DERIVATIVE_UNAVAILABLE'); }
  signal.throwIfAborted();
  let heightMap: ReturnType<typeof computeHeightMap> | null;
  try { heightMap = computeHeightMap(doc); } catch { heightMap = null; }
  const done = await finishRefine(run.id, job.nonce, {
    status: 'ADMIN_REVIEW', rejectionReason: null, glbObjectKey: key, glbUrl: url, mobileGlbUrl, usdzUrl,
    triangleCount: report.triangleCount, fileSize: glb.length, bounds: report.size, heightMap, processingMs: Date.now() - started,
  }, { state: 'COMPLETED', afterAnalysis, warnings, before: beforeManifest, ...(afterManifest ? { after: afterManifest } : {}),
    refine: refineSummary(run, 'REFINED', prepare, accepted, unfixed) }, endReason);
  log.info({ runId: run.id, done, warnings }, 'refine-finalise: refined child in review');
}

/**
 * The photo-model queue's refine branch: one payload, parsed strictly; a payload that does not parse is dropped. Called once
 * the job leaves the queue and the gate: it writes the job's start and lease (this worker's `REPAIR_TASK_TIMEOUT_MS`, which
 * also aborts the job, plus a margin) under its nonce, so the lost-job rule counts from here, never from the queue time. A job
 * that throws ends its lease at once, so the sweep (or the API) replaces it without waiting for the lease.
 */
export async function handleRefineJob(payload: unknown, log: pino.Logger): Promise<{ status: string }> {
  const parsed = refineJobSchema.safeParse(payload);
  if (!parsed.success) { log.warn('refine job payload refused'); return { status: 'REFUSED' }; }
  const job = parsed.data;
  if (!(await startRefineJob(job.runId, job.nonce, config.REPAIR_TASK_TIMEOUT_MS + REFINE_JOB_LEASE_MARGIN_MS))) {
    log.info({ runId: job.runId, type: job.type }, 'refine job: the run no longer waits for this job');
    return { status: 'DONE' };
  }
  const signal = AbortSignal.timeout(config.REPAIR_TASK_TIMEOUT_MS);
  try {
    if (job.type === 'refine-apply') await applyStep(job, log, signal);
    else await finaliseStep(job, log, signal);
  } catch (error) {
    await expireRefineJob(job.runId, job.nonce).catch(() => undefined);
    throw error;
  }
  return { status: 'DONE' };
}

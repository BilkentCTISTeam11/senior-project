import type { StorageService } from '../storage/storage.service';
import { isRefineRenderKey, reviewManifestEntries } from '../storage/review-keys';
import { REFINE_END_REASONS } from './refine-plan';
import type { RefineStep } from './refine-store';

/**
 * OC-11 slice 2a: what the refinement layer shows, built from codes only (never from stored text).
 *
 * Vendor (R8 "API"): `refinement` on a refined child: RUNNING while its run lasts, REFINED when the child carries the
 * refined model, RAW when the run ended with the uploaded scan unchanged (with the closed end reason). No sentence is
 * attached: the web and phone choose the drafted sentences of R8 from it (slice 2b), held back until the owner reads them
 * (plan rule 29); the gating itself (no raw-scan preview while a run lasts, no "rejected" version for an unchanged run) is
 * not held back.
 *
 * Admin: the run and every step: before and after views per step (presigned, five minutes), the AI's located faults, the
 * planned operations with what the worker did, the next look's verdict on each, the checks, the step's verdict and cost.
 */
export type VendorRefinement = { state: 'RUNNING' } | { state: 'REFINED'; by: RefinedBy } | { state: 'RAW'; reason: string };
/**
 * OC-11 slice 2b: what made a refined child's model, so that the vendor's sentence stays true. `AI`: the AI compared the
 * model with the scan photos in enforced mode (at least one accepted step, or it looked and planned nothing more / reached
 * the step cap). `CLEANUP`: only the clean-up without AI is shown (watch or off mode, or the run ended before or at its
 * first look: no frames, no consent, a cap, a failed call).
 */
export type RefinedBy = 'AI' | 'CLEANUP';

const jsonObject = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const PROCESSING = ['PENDING', 'CONVERTING', 'VALIDATING'];

/** E (2026-11-26): findings the run's last look named that no operation could fix (the worker's `unfixed`). */
const unfixedCount = (refine: Record<string, unknown> | undefined): number => Array.isArray(refine?.unfixed) ? refine!.unfixed.length : 0;

function refinedBy(refine: Record<string, unknown>): RefinedBy {
  if (refine.mode !== 'ENFORCED') return 'CLEANUP';
  const steps = typeof refine.stepsApplied === 'number' ? refine.stepsApplied : 0;
  if (steps > 0) return 'AI';
  // E: the AI looked, but every fault it named stayed unfixed: "the faults that could be fixed were fixed" would mislead.
  if (unfixedCount(refine) > 0) return 'CLEANUP';
  return refine.reason === 'NOTHING_TO_FIX' || refine.reason === 'MAX_STEPS' ? 'AI' : 'CLEANUP';
}

export function vendorRefinement(asset: { status: string; repairAlgorithmVersion?: string | null; repairMetadata?: unknown }): VendorRefinement | null {
  if (asset.repairAlgorithmVersion !== 'refine-v1') return null;
  if (PROCESSING.includes(asset.status)) return { state: 'RUNNING' };
  const refine = jsonObject(jsonObject(asset.repairMetadata)?.refine);
  // 2b: a refined child stays REFINED whatever an admin later decides (2a reported an admin's rejection of it as RAW, which
  // the web and phone would have hidden as "nothing changed"); its status says the rest.
  if (refine?.state === 'REFINED') return { state: 'REFINED', by: refinedBy(refine) };
  if (asset.status === 'REJECTED' || asset.status === 'FAILED') {
    const reason = typeof refine?.reason === 'string' && (REFINE_END_REASONS as readonly string[]).includes(refine.reason) ? refine.reason : 'WORKER_FAILED';
    // 2b: in watch mode the AI's steps are never shown, so a run that ended NOTHING_TO_FIX may still have found and fixed
    // faults; the vendor's "nothing to fix" sentence is chosen only for an enforced run (`WATCH` is this projection's code).
    if (reason === 'NOTHING_TO_FIX' && refine?.mode === 'WATCH') return { state: 'RAW', reason: 'WATCH' };
    // E (2026-11-26, the owner's partial scan): the AI named faults but none could be fixed. Not "no fault was found"
    // (`NOT_FIXED` is this projection's code; the phone and web show their "could not be corrected" sentence for it).
    if (reason === 'NOTHING_TO_FIX' && unfixedCount(refine) > 0) return { state: 'RAW', reason: 'NOT_FIXED' };
    return { state: 'RAW', reason };
  }
  return null;
}

type Presign = Pick<StorageService, 'presignReviewGet'>;
type View = { view: string; url: string };

async function viewsOf(renders: unknown, storage: Presign): Promise<View[] | null> {
  const entries = jsonObject(renders)?.entries;
  if (!Array.isArray(entries)) return null;
  try {
    const views: View[] = [];
    for (const entry of entries) {
      const e = jsonObject(entry);
      if (!e || !isRefineRenderKey(e.objectKey) || typeof e.view !== 'string') return null;
      views.push({ view: e.view, url: await storage.presignReviewGet(e.objectKey, 300) });
    }
    return views;
  } catch { return null; }
}

async function rootViews(child: { id: string; repairSourceAssetId: string | null; repairMetadata: unknown }, storage: Presign): Promise<View[] | null> {
  const entries = reviewManifestEntries(child, 'before');
  if (!entries) return null;
  try { return await Promise.all(entries.map(async (e) => ({ view: e.view, url: await storage.presignReviewGet(e.objectKey, 300) }))); }
  catch { return null; }
}

export interface AdminRefineStep {
  n: number;
  kind: RefineStep['kind'];
  verdict: RefineStep['verdict'];
  rejectCode: string | null;
  before: View[] | null;
  after: View[] | null;
  score: number | null;
  findings: unknown[];
  ops: {
    id: string; op: string; findingId: string; code: string; part: string; frames: number[]; status: string | null; refusal: string | null; verdict: string | null;
    /** Slice 3 (T3, `replace_tube`): the material chosen, the second look's verdict, and what tube.py measured (numbers only). */
    material?: string | null; secondVerdict?: string | null; fit?: Record<string, unknown> | null;
  }[];
  checks: unknown[];
  costMicroUsd: string | null;
  createdAt: Date;
}

/** The numbers of a replaced tube the admin sees (finite numbers only; the worker validated the rest when it wrote them). */
const TUBE_FIT_NUMBERS = ['radius', 'taper', 'rmsKept', 'radiusSpread', 'coverage', 'length', 'kept', 'slices', 'bridged', 'gap', 'bridges', 'splits',
  'envelopeShare', 'crossings', 'insideFaces', 'removedFaces', 'removedArea', 'addedFaces', 'addedArea', 'twinRadius', 'details', 'swollen', 'traced'] as const;
function tubeFitOf(value: unknown): Record<string, unknown> | null {
  const fit = jsonObject(value);
  if (!fit) return null;
  const out: Record<string, unknown> = {};
  for (const key of TUBE_FIT_NUMBERS) if (typeof fit[key] === 'number' && Number.isFinite(fit[key])) out[key] = fit[key];
  if (Array.isArray(fit.joins)) out.joinSteps = (fit.joins as unknown[]).map((j) => jsonObject(j)?.step).filter((s): s is number => typeof s === 'number');
  // Rule 38: which fit, and for the sound-part fit "radius from the sound part at ..." (its place, length and distance).
  if (fit.mode === 'SOUND_ENDS' || fit.mode === 'SOUND_PART') out.mode = fit.mode;
  const sound = jsonObject(fit.soundPart);
  if (out.mode === 'SOUND_PART' && sound) {
    const at = Array.isArray(sound.at) && sound.at.length === 3 && sound.at.every((v) => typeof v === 'number' && Number.isFinite(v)) ? sound.at : null;
    out.radiusFrom = { radius: sound.radius, sections: sound.sections, distance: sound.distance, at };
  }
  return out;
}

/** The admin's projection of one run (null when the asset has none). */
export async function adminRefine(input: {
  run: Record<string, unknown>; steps: RefineStep[]; child: { id: string; repairSourceAssetId: string | null; repairMetadata: unknown };
}, storage: Presign) {
  const { run, steps } = input;
  const byOut = new Map(steps.filter((s) => s.outSha256 && s.renders).map((s) => [s.outSha256!, s.renders]));
  const projected: AdminRefineStep[] = [];
  for (const step of steps) {
    const answer = jsonObject(step.answer);
    const result = jsonObject(step.result);
    const plan = jsonObject(step.plan);
    const next = steps.find((s) => s.kind === 'INSPECT' && s.n > step.n);
    const verdictsOf = (inspect: RefineStep | undefined) =>
      Array.isArray(jsonObject(inspect?.answer)?.previous) ? (jsonObject(inspect?.answer)!.previous as { op?: string; verdict?: string }[]) : [];
    const verdicts = verdictsOf(next);
    // Slice 3: the second look at a T3 step (two of two) is the INSPECT that records `vote: 2` for it.
    const second = steps.find((s) => s.kind === 'INSPECT' && jsonObject(s.result)?.vote === 2 && jsonObject(s.result)?.confirms === step.n);
    const outcomes = Array.isArray(result?.operations) ? (result!.operations as { id?: string; status?: string; code?: string | null; fit?: unknown }[]) : [];
    const ops = step.kind === 'APPLY' && Array.isArray(plan?.ops)
      ? (plan!.ops as (AdminRefineStep['ops'][number] & { material?: string })[]).map((op) => {
        const outcome = outcomes.find((o) => o.id === op.id);
        const base = { id: op.id, op: op.op, findingId: op.findingId, code: op.code, part: op.part, frames: op.frames,
          status: outcome?.status ?? null, refusal: outcome?.code ?? null, verdict: verdicts.find((v) => v.op === op.id)?.verdict ?? null };
        if (op.op !== 'replace_tube') return base;
        return { ...base, material: op.material ?? null, secondVerdict: verdictsOf(second).find((v) => v.op === op.id)?.verdict ?? null,
          fit: tubeFitOf(outcome?.fit) };
      })
      : [];
    projected.push({
      n: step.n, kind: step.kind, verdict: step.verdict, rejectCode: step.rejectCode,
      before: step.kind === 'PREPARE' ? await rootViews(input.child, storage) : step.kind === 'APPLY' && step.inSha256 ? await viewsOf(byOut.get(step.inSha256), storage) : null,
      after: step.kind === 'INSPECT' ? null : await viewsOf(step.renders, storage),
      score: typeof answer?.score === 'number' ? answer.score : null,
      findings: Array.isArray(answer?.findings) ? answer!.findings as unknown[] : [],
      ops,
      checks: Array.isArray(result?.checks) ? result!.checks as unknown[] : [],
      costMicroUsd: step.costMicroUsd === null ? null : step.costMicroUsd.toString(),
      createdAt: step.createdAt,
    });
  }
  return {
    runId: String(run.id), status: String(run.status), mode: (run.mode as string | null) ?? null, endReason: (run.end_reason as string | null) ?? null,
    applySteps: Number(run.apply_steps), stepsApplied: Number(run.steps_applied), spentMicroUsd: String(run.spent_micro_usd),
    changed: run.final_sha256 !== null && run.final_sha256 !== run.root_sha256,
    deadlineAt: run.deadline_at as Date, createdAt: run.created_at as Date, finishedAt: (run.finished_at as Date | null) ?? null,
    steps: projected,
  };
}

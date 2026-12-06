/**
 * Selection of at most three alternatives. Selection does NOT trust caller-supplied reports: it re-runs `verifyCandidate` for every
 * candidate against one shared context (one constraints object, one baseline, one mode), so a single constraintsHash and baseline
 * binding hold for the whole set by construction. It never relaxes a constraint and never ranks by itself: ordering is an injected comparator.
 */
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { baselineEvidenceOf, isIssuedReport, reportVerified, sceneHashOf, verifyCandidate, type VerificationReport, type VerifyContext, type VerifyInput } from './verify';

export interface CandidateInput { readonly id: string; readonly scene: SceneDocument; readonly baseRevision: string }
export interface VerifiedCandidate { readonly id: string; readonly scene: SceneDocument; readonly report: VerificationReport }
/** Lower sorts first. Must be deterministic; ties fall back to the candidate id. */
export type AlternativeComparator = (a: VerifiedCandidate, b: VerifiedCandidate) => number;

/** Provisional (Renoda provisional). 5 cm / 5 degrees is within hand-placement noise; 25 cm / 15 degrees is the least that reads as a different option. */
export const ALTERNATIVE_THRESHOLDS = Object.freeze({ maxDisplacementM: 0.05, maxRotationRad: (5 * Math.PI) / 180, diverseDisplacementM: 0.25, diverseRotationRad: (15 * Math.PI) / 180 });
/** The cap is a frozen constant; no caller input can raise it. */
export const MAX_ALTERNATIVES = 3 as const;
export type AlternativeThresholds = { readonly [K in keyof typeof ALTERNATIVE_THRESHOLDS]?: number };

export type RejectionReason = 'not_verified' | 'duplicate_id' | 'duplicate_scene' | 'near_duplicate_of_baseline' | 'near_duplicate' | 'not_different_enough' | 'over_cap';
export interface SelectedAlternative {
  readonly id: string;
  readonly candidate: VerifiedCandidate;
  readonly changedItemIds: readonly string[];
  readonly maxDisplacementM: number;
  readonly maxRotationRad: number;
}
/** The current layout as a read-only reference: always reported, never verified-for-application, never recommended. */
export interface ReferenceLayout { readonly report: VerificationReport; readonly eligibleForApplication: false; readonly label: 'current' }
/**
 * Verifies the unchanged baseline under the context's policy and returns it as a reference. The baseline may fail hard checks (pre-existing
 * problems); the reference still carries its full report. It is never an alternative and never eligible for application.
 */
export function referenceOf(ctx: VerifyContext, baselineEvidence?: VerifyInput['baselineEvidence']): ReferenceLayout {
  const report = verifyCandidate({ ...ctx, candidate: { id: 'current', scene: ctx.baseline, baseRevision: ctx.constraints.baseRevision }, ...(baselineEvidence ? { baselineEvidence } : {}) });
  return Object.freeze({ report, eligibleForApplication: false as const, label: 'current' as const });
}

export interface AlternativeSelection {
  /** 'invalid_input' = a threshold was not a finite positive number; nothing was verified. */
  readonly status: 'alternatives' | 'no_satisfactory_alternative' | 'invalid_input';
  readonly alternatives: readonly SelectedAlternative[];
  /** The unchanged current layout is itself verified (by full-scene hash equality with the baseline), so keeping it stays an option. */
  readonly baselineRetained: boolean;
  readonly rejected: readonly { readonly id: string; readonly reason: RejectionReason }[];
  readonly invalidThresholds: readonly string[];
  /** s4.5 only: the current layout's own report (read-only reference; present even when the baseline fails hard checks). */
  readonly reference?: ReferenceLayout;
}
export interface SelectAlternativesInput {
  readonly context: VerifyContext;
  readonly candidates: readonly CandidateInput[];
  readonly comparator?: AlternativeComparator;
  /** Absent = 3. A non-finite number = 0 (fail closed). Otherwise floor-clamped to 0..3. */
  readonly max?: number;
  readonly thresholds?: AlternativeThresholds;
}

const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const wrap = (x: number) => { const t = Math.PI * 2; const m = ((x % t) + t) % t; return Math.min(m, t - m); };
interface Distance { readonly maxDisplacementM: number; readonly maxRotationRad: number; readonly changed: readonly string[] }

/** Per-item pose distance (3D position and yaw). Different inventories are infinitely far apart. */
export function poseDistance(a: SceneDocument, b: SceneDocument, tolM = 1e-3, tolRad = 1e-3): Distance {
  const bm = new Map<string, PlacedItem>(b.items.map((i) => [i.id, i]));
  if (a.items.length !== b.items.length || a.items.some((i) => !bm.has(i.id))) return { maxDisplacementM: Infinity, maxRotationRad: Infinity, changed: [] };
  let dm = 0, dr = 0;
  const changed: string[] = [];
  for (const i of a.items) {
    const j = bm.get(i.id)!;
    const d = Math.hypot(i.position.x - j.position.x, i.position.y - j.position.y, i.position.z - j.position.z), r = wrap(i.rotationY - j.rotationY);
    dm = Math.max(dm, d); dr = Math.max(dr, r);
    if (d > tolM || r > tolRad) changed.push(i.id);
  }
  return { maxDisplacementM: dm, maxRotationRad: dr, changed: changed.sort(lex) };
}

const SELECTED = new WeakSet<object>();
/** True only for an alternative produced by `selectAlternatives` in this module instance. */
export const isSelectedAlternative = (a: unknown): a is SelectedAlternative => typeof a === 'object' && a !== null && SELECTED.has(a);

export function selectAlternatives(input: SelectAlternativesInput): AlternativeSelection {
  const t = { ...ALTERNATIVE_THRESHOLDS };
  const invalid: string[] = [];
  for (const [k, v] of Object.entries(input.thresholds ?? {})) {
    if (!(k in ALTERNATIVE_THRESHOLDS) || typeof v !== 'number' || !Number.isFinite(v) || v <= 0) invalid.push(k);
    else (t as Record<string, number>)[k] = v;
  }
  if (invalid.length) return { status: 'invalid_input', alternatives: [], baselineRetained: false, rejected: [], invalidThresholds: invalid.sort(lex) };
  const cap = input.max === undefined ? MAX_ALTERNATIVES : Number.isFinite(input.max) ? Math.min(MAX_ALTERNATIVES, Math.max(0, Math.floor(input.max))) : 0;
  const compare = input.comparator ?? (() => 0);
  const { context } = input;
  const baseHash = sceneHashOf(context.baseline);
  const evidence = baselineEvidenceOf(context);
  const rejected: { id: string; reason: RejectionReason }[] = [];
  const near = (d: Distance) => d.maxDisplacementM <= t.maxDisplacementM && d.maxRotationRad <= t.maxRotationRad;
  const different = (d: Distance) => d.maxDisplacementM >= t.diverseDisplacementM || d.maxRotationRad >= t.diverseRotationRad;
  let baselineRetained = false;
  const ids = new Set<string>(), hashes = new Set<string>();
  const pool: VerifiedCandidate[] = [];
  for (const c of [...input.candidates].sort((a, b) => lex(a.id, b.id))) {
    if (ids.has(c.id)) { rejected.push({ id: c.id, reason: 'duplicate_id' }); continue; }
    ids.add(c.id);
    const hash = sceneHashOf(c.scene);
    if (hashes.has(hash)) { rejected.push({ id: c.id, reason: 'duplicate_scene' }); continue; }
    hashes.add(hash);
    const report = verifyCandidate({ ...context, candidate: { id: c.id, scene: c.scene, baseRevision: c.baseRevision }, baselineEvidence: evidence });
    if (!isIssuedReport(report) || !reportVerified(report) || report.sceneHash !== hash) { rejected.push({ id: c.id, reason: 'not_verified' }); continue; }
    if (hash === baseHash) { baselineRetained = true; continue; }
    pool.push({ id: c.id, scene: c.scene, report });
  }
  const picked: SelectedAlternative[] = [];
  for (const c of pool.sort((a, b) => compare(a, b) || lex(a.id, b.id))) {
    const fromBaseline = poseDistance(context.baseline, c.scene);
    if (near(fromBaseline)) { rejected.push({ id: c.id, reason: 'near_duplicate_of_baseline' }); continue; }
    let reason: RejectionReason | undefined;
    for (const p of picked) {
      const d = poseDistance(p.candidate.scene, c.scene);
      if (near(d)) { reason = 'near_duplicate'; break; }
      if (!different(d)) { reason = 'not_different_enough'; break; }
    }
    if (reason) { rejected.push({ id: c.id, reason }); continue; }
    if (picked.length >= cap) { rejected.push({ id: c.id, reason: 'over_cap' }); continue; }
    const alt: SelectedAlternative = Object.freeze({ id: c.id, candidate: Object.freeze(c), changedItemIds: Object.freeze(fromBaseline.changed), maxDisplacementM: fromBaseline.maxDisplacementM, maxRotationRad: fromBaseline.maxRotationRad });
    SELECTED.add(alt);
    picked.push(alt);
  }
  return Object.freeze({ status: picked.length ? 'alternatives' as const : 'no_satisfactory_alternative' as const, alternatives: Object.freeze(picked), baselineRetained,
    rejected: Object.freeze(rejected), invalidThresholds: Object.freeze([]),
    // s4.5: `baselineRetained` already requires the baseline to be verified (all hard checks, no contradiction, advisory pass); the reference is reported either way
    ...(context.policy === 's4.5' ? { reference: referenceOf(context, evidence) } : {}) });
}

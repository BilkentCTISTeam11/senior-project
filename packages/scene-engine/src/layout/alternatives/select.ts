/**
 * Selection of at most three alternatives from candidates that are ALREADY verified. This module never verifies, never relaxes a
 * constraint and never ranks by itself: ordering is an injected comparator (filled later by visual-v2 or profile ranking).
 */
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { candidateIdOf, poseHashOf } from '../graph/select';
import type { VerificationReport } from './verify';

export interface VerifiedCandidate {
  readonly id: string;
  readonly scene: SceneDocument;
  readonly report: VerificationReport;
  /** The unchanged current layout offered as an option. */
  readonly isBaseline?: true;
}
/** Lower sorts first. Must be deterministic; ties fall back to the candidate id. */
export type AlternativeComparator = (a: VerifiedCandidate, b: VerifiedCandidate) => number;

/** Provisional (Renoda provisional) thresholds. 5 cm and 5 degrees are within hand-placement noise, so such poses are one option. */
export const ALTERNATIVE_THRESHOLDS = Object.freeze({ maxDisplacementM: 0.05, maxRotationRad: (5 * Math.PI) / 180, diverseDisplacementM: 0.25, hardCap: 3 });
export type AlternativeThresholds = { readonly [K in keyof typeof ALTERNATIVE_THRESHOLDS]?: number };

export type RejectionReason = 'not_verified' | 'report_mismatch' | 'duplicate_pose' | 'near_duplicate_of_baseline' | 'near_duplicate' | 'not_different_enough' | 'over_cap';
export interface SelectedAlternative {
  readonly id: string;
  readonly candidate: VerifiedCandidate;
  readonly changedItemIds: readonly string[];
  readonly maxDisplacementM: number;
  readonly maxRotationRad: number;
}
export interface AlternativeSelection {
  readonly status: 'alternatives' | 'no_satisfactory_alternative';
  readonly alternatives: readonly SelectedAlternative[];
  /** A verified baseline was offered, so keeping the current layout stays an option next to the alternatives. */
  readonly baselineRetained: boolean;
  readonly rejected: readonly { readonly id: string; readonly reason: RejectionReason }[];
}
export interface SelectAlternativesInput {
  readonly baseline: SceneDocument;
  readonly candidates: readonly VerifiedCandidate[];
  readonly comparator?: AlternativeComparator;
  readonly max?: number;
  readonly thresholds?: AlternativeThresholds;
}

const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const wrap = (x: number) => { const t = Math.PI * 2; const m = ((x % t) + t) % t; return Math.min(m, t - m); };
interface Distance { readonly maxDisplacementM: number; readonly maxRotationRad: number; readonly changed: readonly string[] }

/** Per-item pose distance of two scenes. Different inventories are infinitely far apart. */
export function poseDistance(a: SceneDocument, b: SceneDocument, tolM = 1e-3, tolRad = 1e-3): Distance {
  const bm = new Map<string, PlacedItem>(b.items.map((i) => [i.id, i]));
  if (a.items.length !== b.items.length || a.items.some((i) => !bm.has(i.id))) return { maxDisplacementM: Infinity, maxRotationRad: Infinity, changed: [] };
  let dm = 0, dr = 0;
  const changed: string[] = [];
  for (const i of a.items) {
    const j = bm.get(i.id)!;
    const d = Math.hypot(i.position.x - j.position.x, i.position.z - j.position.z), r = wrap(i.rotationY - j.rotationY);
    dm = Math.max(dm, d); dr = Math.max(dr, r);
    if (d > tolM || r > tolRad) changed.push(i.id);
  }
  return { maxDisplacementM: dm, maxRotationRad: dr, changed: changed.sort(lex) };
}

export function selectAlternatives(input: SelectAlternativesInput): AlternativeSelection {
  const t = { ...ALTERNATIVE_THRESHOLDS, ...input.thresholds };
  const cap = Math.max(0, Math.min(t.hardCap, Math.floor(input.max ?? t.hardCap)));
  const compare = input.comparator ?? (() => 0);
  const rejected: { id: string; reason: RejectionReason }[] = [];
  const near = (d: Distance) => d.maxDisplacementM <= t.maxDisplacementM && d.maxRotationRad <= t.maxRotationRad;
  let baselineRetained = false;
  const seen = new Set<string>();
  const pool: VerifiedCandidate[] = [];
  for (const c of [...input.candidates].sort((a, b) => lex(a.id, b.id))) {
    // Trust only a verification that describes this exact scene, and only a fully verified one.
    if (c.report.poseHash !== poseHashOf(c.scene)) { rejected.push({ id: c.id, reason: 'report_mismatch' }); continue; }
    if (!c.report.verified) { rejected.push({ id: c.id, reason: 'not_verified' }); continue; }
    const key = candidateIdOf(c.scene);
    if (seen.has(key)) { rejected.push({ id: c.id, reason: 'duplicate_pose' }); continue; }
    seen.add(key);
    if (c.isBaseline) { baselineRetained = true; continue; }
    pool.push(c);
  }
  const ordered = pool.sort((a, b) => compare(a, b) || lex(a.id, b.id));
  const picked: SelectedAlternative[] = [];
  for (const c of ordered) {
    const fromBaseline = poseDistance(input.baseline, c.scene);
    if (near(fromBaseline)) { rejected.push({ id: c.id, reason: 'near_duplicate_of_baseline' }); continue; }
    let reason: RejectionReason | undefined;
    for (const p of picked) {
      const d = poseDistance(p.candidate.scene, c.scene);
      if (near(d)) { reason = 'near_duplicate'; break; }
      const sameSet = d.changed.length === 0 || (fromBaseline.changed.join() === p.changedItemIds.join());
      if (sameSet && d.maxDisplacementM < t.diverseDisplacementM) { reason = 'not_different_enough'; break; }
    }
    if (reason) { rejected.push({ id: c.id, reason }); continue; }
    if (picked.length >= cap) { rejected.push({ id: c.id, reason: 'over_cap' }); continue; }
    picked.push({ id: c.id, candidate: c, changedItemIds: fromBaseline.changed, maxDisplacementM: fromBaseline.maxDisplacementM, maxRotationRad: fromBaseline.maxRotationRad });
  }
  return { status: picked.length ? 'alternatives' : 'no_satisfactory_alternative', alternatives: picked, baselineRetained, rejected };
}

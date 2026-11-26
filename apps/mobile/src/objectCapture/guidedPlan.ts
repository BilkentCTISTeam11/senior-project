import type { ProductCaptureFrame, ProductCapturePlannedTarget } from './depthCapture';
import type { ShotStep } from './shotPlan';

/**
 * OC-12 S4R-5 (§12.1.7-12.1.8): where a guided capture stands in its plan. A step is done when a still was stored for it
 * and "not shot" when the vendor skipped it ("Çekilmedi": a tight space, against a wall); the engine then closes that
 * side with the template and labels it. Material close-ups show the vendor's hint for their part. Pure.
 */

export type PlanProgress = { done: readonly string[]; notShot: readonly string[] };

export const NO_PROGRESS: PlanProgress = { done: [], notShot: [] };

/** The first step neither done nor skipped; null when the plan is through. */
export function currentStep(plan: readonly ShotStep[], progress: PlanProgress): ShotStep | null {
  return plan.find((step) => !progress.done.includes(step.id) && !progress.notShot.includes(step.id)) ?? null;
}

export function markDone(progress: PlanProgress, step: ShotStep): PlanProgress {
  if (progress.done.includes(step.id)) return progress;
  return { done: [...progress.done, step.id], notShot: progress.notShot.filter((id) => id !== step.id) };
}

export function markNotShot(progress: PlanProgress, step: ShotStep): PlanProgress {
  if (progress.notShot.includes(step.id) || progress.done.includes(step.id)) return progress;
  return { done: progress.done, notShot: [...progress.notShot, step.id] };
}

/**
 * The manifest's `notShot`: the distinct targets of skipped steps that no stored still covers. A skipped material
 * close-up (`closeup_detail`) is listed only when no part's detail close-up was stored.
 */
export function notShotTargets(plan: readonly ShotStep[], progress: PlanProgress): ProductCapturePlannedTarget[] {
  const shot = new Set(plan.filter((step) => progress.done.includes(step.id)).map((step) => step.target));
  const targets: ProductCapturePlannedTarget[] = [];
  for (const step of plan) {
    if (progress.notShot.includes(step.id) && !shot.has(step.target) && !targets.includes(step.target)) targets.push(step.target);
  }
  return targets;
}

/**
 * A resumed capture's progress from its draft: a step is done when a stored frame has its target (and part, for a
 * material close-up); a step whose target is in the draft's `notShot` is skipped. Manual frames count for no step.
 */
export function progressFromDraft(plan: readonly ShotStep[], frames: readonly Pick<ProductCaptureFrame, 'target' | 'part'>[],
  notShot: readonly ProductCapturePlannedTarget[]): PlanProgress {
  let progress = NO_PROGRESS;
  for (const step of plan) {
    if (frames.some((f) => f.target === step.target && (step.part === null || f.part === step.part))) progress = markDone(progress, step);
    else if (notShot.includes(step.target)) progress = markNotShot(progress, step);
  }
  return progress;
}

/** Counts for the progress line: steps done, skipped and in the plan. */
export function progressCounts(plan: readonly ShotStep[], progress: PlanProgress): { done: number; notShot: number; total: number } {
  const ids = new Set(plan.map((step) => step.id));
  return { done: progress.done.filter((id) => ids.has(id)).length, notShot: progress.notShot.filter((id) => ids.has(id)).length, total: plan.length };
}

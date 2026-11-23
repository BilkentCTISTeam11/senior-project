import type { Points } from './geometry-metrics.js';
import { alignGenerated, type AlignResult, type Mat4, type MeasuredBox } from './gen-align.js';
import type { GenChainConfig } from './gen-config.js';
import { hullQa, type HullResult, measuredPoints, type MeasuredSource, type PosedView } from './visual-hull.js';

/**
 * RS-03 (PR-2): the generation chain for one scanned object that has no accepted catalogue product.
 *   GEN views -> rank -> SAM 3D on the best N (injected generator) -> metric alignment to the ARKit box -> QA -> best result
 *   -> else visual hull (+ LiDAR) -> else the box/template (the editor's existing fallback).
 * Pure orchestration: the generator (the fal client in the M9 tool, or a recorded fixture in tests) is injected; nothing here calls a
 * paid or external service. The cost is `calls * $0.02` on fal.
 */
export interface GenViewMeta {
  score?: number | null;
  sharpness?: number | null;
  visibility?: number | null;
  azimuthDeg?: number | null;
  cameraToWorld: Mat4;
  intrinsics: PosedView['intrinsics'];
}

export interface GenView {
  index: number;
  /** Only GEN crops are eligible (M9 bug 4: a stale MATCH crop must never be the SAM 3D input). */
  kind: 'GEN' | 'MATCH';
  meta: GenViewMeta;
  mask?: PosedView['mask'];
  depth?: PosedView['depth'];
}

/**
 * score (absent = 1) x sharpness x visibility (absent = 0): exactly the M9 tool's `view_value` (`fullplan.py:47-50`); its `skip_reason` skips
 * an object whose views are all at or below MIN_VIEW_VALUE, as `rankGenViews` does here.
 */
export function viewValue(meta: GenViewMeta): number {
  return (meta.score ?? 1) * (meta.sharpness ?? 0) * (meta.visibility ?? 0);
}

export const MIN_VIEW_VALUE = 1e-6;

/** Eligible GEN views, best first (ties: lower index), as the M9 tool's `max(views, key=(value, -index))`. */
export function rankGenViews(views: readonly GenView[]): GenView[] {
  return views.filter((v) => v.kind === 'GEN' && viewValue(v.meta) > MIN_VIEW_VALUE).sort((a, b) => viewValue(b.meta) - viewValue(a.meta) || a.index - b.index);
}

/** Generator: returns surface samples of the generated mesh in its export frame (+Y up), or null when the call failed. */
export type Generator = (view: GenView) => Promise<Points | null>;

export interface ChainObject {
  category: string;
  box: MeasuredBox;
  views: readonly GenView[];
}

export interface Attempt {
  index: number;
  status: 'ok' | 'failed' | 'qa_rejected';
  residual: number | null;
}

export type ChainResult =
  | { kind: 'generated'; viewIndex: number; align: AlignResult; attempts: Attempt[]; calls: number; measuredSource: MeasuredSource | null; alignFallback: boolean }
  | { kind: 'hull'; hull: HullResult; attempts: Attempt[]; calls: number; measuredSource: MeasuredSource; reason: ChainFallbackReason }
  | { kind: 'box'; attempts: Attempt[]; calls: number; reason: ChainFallbackReason; hullRejected?: string };

export type ChainFallbackReason = 'NO_GEN_VIEW' | 'GENERATOR_FAILED' | 'QA_REJECTED';

export interface ChainOptions {
  hullCells?: number;
}

/** The GEN views that carry a mask, as posed views (the input of the measured points). */
export function posed(views: readonly GenView[]): PosedView[] {
  return views.flatMap((v) => (v.mask ? [{ cameraToWorld: v.meta.cameraToWorld, intrinsics: v.meta.intrinsics, mask: v.mask, ...(v.depth ? { depth: v.depth } : {}) }] : []));
}

export function viewsToSend(config: GenChainConfig, measuredSource: MeasuredSource | null): number {
  if (config.views !== 'auto') return config.views;
  return measuredSource === 'hull+depth' || measuredSource === 'depth' ? 4 : 1;
}

export async function runGenChain(object: ChainObject, generate: Generator, config: GenChainConfig, opts: ChainOptions = {}): Promise<ChainResult> {
  const ranked = rankGenViews(object.views);
  const attempts: Attempt[] = [];
  if (!ranked.length) return { kind: 'box', attempts, calls: 0, reason: 'NO_GEN_VIEW' };
  const legacy = config.align === 'legacy';
  // The measured points use every posed GEN view, not just the ones sent to the generator.
  const measured = legacy ? null : measuredPoints(object.box, posed(ranked), { cells: opts.hullCells });
  // Without measured points every residual is null and the first view would win anyway: never pay for more than one call then.
  const n = Math.min(ranked.length, measured ? viewsToSend(config, measured.source) : 1);
  let best: { view: GenView; align: AlignResult } | null = null;
  let calls = 0;
  for (const view of ranked.slice(0, n)) {
    calls++;
    let pts: Points | null;
    try {
      pts = await generate(view);
    } catch {
      pts = null;
    }
    if (!pts || pts.length < 9) { attempts.push({ index: view.index, status: 'failed', residual: null }); continue; }
    // Without measured points (no mask on any view) the measured mode cannot choose a turn: the legacy placement is used for that object.
    const mode = legacy || !measured ? 'legacy' : 'measured';
    // The no-measured-points fallback of the new chain takes the azimuth from the pose in the SAVED box frame (M9 bug 1: a detector
    // object's `azimuthDeg` is measured against the provisional box); only the rollback keeps the metadata's azimuth. The bin-centre
    // yaw (bug 2) remains on this path: nothing measured to choose by.
    const azimuthDeg = legacy ? view.meta.azimuthDeg : null;
    let align: AlignResult;
    try {
      align = alignGenerated({ points: pts, box: object.box, measured: measured?.points, view: { azimuthDeg, cameraToWorld: view.meta.cameraToWorld } }, mode);
    } catch {
      attempts.push({ index: view.index, status: 'failed', residual: null });
      continue;
    }
    const rejected = config.qaMaxResidual !== null && align.residual !== null && align.residual > config.qaMaxResidual;
    attempts.push({ index: view.index, status: rejected ? 'qa_rejected' : 'ok', residual: align.residual });
    if (rejected) continue;
    if (!best || (align.residual ?? Infinity) < (best.align.residual ?? Infinity)) best = { view, align };
  }
  if (best) return { kind: 'generated', viewIndex: best.view.index, align: best.align, attempts, calls, measuredSource: measured?.source ?? null, alignFallback: !legacy && !measured };
  const reason: ChainFallbackReason = attempts.some((a) => a.status === 'qa_rejected') ? 'QA_REJECTED' : 'GENERATOR_FAILED';
  if (config.hullFallback === 'off' || !measured) return { kind: 'box', attempts, calls, reason };
  if (config.hullFallback === 'depth' && measured.source === 'hull') return { kind: 'box', attempts, calls, reason, hullRejected: 'HULL_NEEDS_DEPTH' };
  const qa = hullQa(object.box, measured.hull, object.category);
  if (!qa.ok) return { kind: 'box', attempts, calls, reason, hullRejected: qa.reason };
  return { kind: 'hull', hull: measured.hull, attempts, calls, measuredSource: measured.source, reason };
}

import {
  baselineQuality, compareLayoutQuality, evaluateLayoutQuality, qualityGateMode,
  type LayoutQualityReport, type LayoutRelation, type LayoutResult, type ProductDims, type QualityContext, type RuleMode,
} from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { qualityModeOf, type ArrangeIntent } from './arrange-intent';
import type { CandidatePool } from './candidate-pool';

/** One gate evaluation at a route decision (seating trace `qualityShadow`); `legacy` is the living floor's verdict where it still decides. */
export interface QualityShadowEntry {
  route: 'single' | 'mixed' | 'joint' | 'full-room' | 'kitchen' | 'place';
  rank: number;
  gate: 'pass' | 'fail';
  /** Counted floor violations as `ruleId:itemId`. */
  floor: string[];
  legacy?: 'pass' | 'fail';
  /** What the route did with it: only set when the gate changed the decision (active mode). */
  action?: 'rejected' | 'least-bad';
}

/** The trace form of a report: every counted / ignored violation without the debug text, plus the metrics. */
export const qualityTrace = (r: LayoutQualityReport, mode: RuleMode, intent: ArrangeIntent) => ({
  mode, intent: intent.mode, geometric: r.geometric,
  functional: { ok: r.functional.ok, violations: r.functional.violations.map(({ message: _m, ...v }) => v), ignored: r.functional.ignored.map(({ message: _m, ...v }) => v) },
  metrics: r.metrics,
});

const relationItems = (relations: unknown): readonly LayoutRelation[] | undefined => {
  const items = (relations as { items?: unknown } | null | undefined)?.items;
  return Array.isArray(items) ? (items as LayoutRelation[]) : undefined;
};
const solvable = (r: LayoutResult) => r.status === 'COMPLETE' || r.status === 'PARTIAL';

/**
 * AI-32 Phase 1 (design D2 sections 5-6): the functional quality gate for one proposal. `mode` comes from `qualityGateMode()`:
 * - off: `evaluate*` return undefined at once (no evaluation, byte-identical behaviour);
 * - shadow: evaluations are recorded (`entries`, the final trace) and never change a decision;
 * - active: `fails` is true for a counted floor violation, so the routes try their next existing candidate, then the input, then the least bad.
 * Evaluations are memoised per scene object; the baseline report is computed once.
 */
export class QualityRun {
  readonly mode: RuleMode;
  readonly entries: QualityShadowEntry[] = [];
  readonly timesMs: number[] = [];
  private readonly memo = new WeakMap<SceneDocument, LayoutQualityReport>();
  private base?: LayoutQualityReport;
  /**
   * AI-33 Phase 3 (design 6.3 P1): the proposal's candidate pool, set by the pipeline only when `AI_GLOBAL_LAYOUT_SCORE` is experimental, or
   * shadow with a proposal observer. Unset otherwise (and always on `qualityOff()`), so every route's `quality.pool?.add(...)` is a no-op.
   */
  pool?: CandidatePool;

  constructor(
    readonly intent: ArrangeIntent,
    private readonly room: RoomDocument,
    private readonly products: ReadonlyMap<string, ProductDims>,
    private readonly seatingIntent?: 'tv' | 'conversation',
    mode: RuleMode = qualityGateMode(),
  ) { this.mode = mode; }

  get on(): boolean { return this.mode !== 'off'; }
  get enforce(): boolean { return this.mode === 'active'; }

  /** The baseline (input) judged on its own, once. */
  baselineReport(relations?: unknown): LayoutQualityReport {
    return this.base ??= baselineQuality(this.intent.baseline, { room: this.room, products: this.products,
      ...(relationItems(relations) ? { relations: relationItems(relations)! } : {}), ...(this.seatingIntent ? { seatingIntent: this.seatingIntent } : {}) });
  }

  evaluate(scene: SceneDocument, o: { relations?: unknown; geometric?: QualityContext['geometric'] } = {}): LayoutQualityReport | undefined {
    if (!this.on) return undefined;
    const known = this.memo.get(scene);
    if (known) return known;
    const mode = qualityModeOf(this.intent), relations = relationItems(o.relations);
    let report: LayoutQualityReport;
    try {
      report = evaluateLayoutQuality(scene, {
        room: this.room, products: this.products, mode, scope: this.intent.scopeIds, baseline: this.intent.baseline,
        ...(mode !== 'full' ? { baselineReport: this.baselineReport(o.relations) } : {}),
        ...(relations ? { relations } : {}), ...(this.seatingIntent ? { seatingIntent: this.seatingIntent } : {}),
        ...(o.geometric !== undefined ? { geometric: o.geometric } : {}),
      });
    } catch {
      return undefined; // a measurement never fails a proposal: no report means no decision change
    }
    this.timesMs.push(report.metrics.ms ?? 0);
    this.memo.set(scene, report);
    return report;
  }

  /** A solver result (undefined unless COMPLETE / PARTIAL); its own validation is the geometric check. */
  ofResult(solved: { result: LayoutResult; relations: unknown }): LayoutQualityReport | undefined {
    if (!this.on || !solvable(solved.result)) return undefined;
    return this.evaluate(solved.result.scene, { relations: solved.relations, geometric: { validation: solved.result.validation, unreachableOpeningIds: solved.result.unreachableOpeningIds } });
  }

  /** A layout given as its items (the input's other fields kept); `result` supplies the geometric check when the items are its scene. */
  ofItems(items: PlacedItem[], result?: LayoutResult, relations?: unknown): LayoutQualityReport | undefined {
    if (!this.on) return undefined;
    if (result && solvable(result) && result.scene.items === items) return this.ofResult({ result, relations });
    return this.evaluate({ ...this.intent.baseline, items }, { relations, geometric: false });
  }

  /** Active mode and a counted floor violation. */
  fails(report: LayoutQualityReport | undefined): boolean { return this.enforce && !!report && !report.functional.ok; }

  record(route: QualityShadowEntry['route'], rank: number, report: LayoutQualityReport | undefined, extra: Partial<Pick<QualityShadowEntry, 'legacy' | 'action'>> = {}): void {
    if (!report) return;
    this.entries.push({ route, rank, gate: report.functional.ok ? 'pass' : 'fail',
      floor: report.functional.violations.filter((v) => v.severity === 'floor').map((v) => `${v.ruleId}:${v.itemIds[0]}`), ...extra });
  }
}

/** A gate that never evaluates (mode off): the default for direct calls of a route method that are not given one (unit tests). */
export const qualityOff = (): QualityRun =>
  new QualityRun({ mode: 'rearrange', scopeIds: new Set(), lockedIds: new Set(), baseline: { items: [] } as unknown as SceneDocument }, {} as RoomDocument, new Map(), undefined, 'off');

/** The least bad of the evaluated options (`compareLayoutQuality`, first wins ties); undefined for none. */
export function leastBad<T>(options: readonly { report: LayoutQualityReport; value: T }[]): { report: LayoutQualityReport; value: T } | undefined {
  let best: { report: LayoutQualityReport; value: T } | undefined;
  for (const o of options) if (!best || compareLayoutQuality(o.report, best.report) < 0) best = o;
  return best;
}

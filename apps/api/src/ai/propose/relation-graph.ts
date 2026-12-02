import {
  baselineQuality, buildRelationGraph, diffQualityReports, evaluateLayoutQuality, evaluateRelationGraph,
  type GraphEntity, type GraphEvalContext, type GraphEvaluation, type GraphOptions, type LayoutQualityReport, type LayoutRelation,
  type ProductDims, type QualityContext, type QualityDiff, type QualityRuleId, type RelationGraph, templateById,
} from '@keyif/scene-engine';
import type { AnchorType, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { qualityModeOf, type ArrangeIntent } from './arrange-intent';

/**
 * AI-33 Phase 2 (design phase2/design.md section 7): the Spatial Relationship Graph in SHADOW mode for one proposal.
 *
 * Flag `AI_RELATION_GRAPH` = off (default) | shadow. The env schema rejects any other value (including `active`, reserved for Phase 3)
 * at startup with "AI_RELATION_GRAPH must be one of off|shadow (got '<value>')" (owner decision 5: never silently off at boot). This
 * reader only runs on that validated process.env; for a process.env no schema validated (unit tests, scripts) it treats anything but
 * `shadow` as off. The run is created
 * only with a proposal observer (pipeline.ts), builds the graph ONCE on the final relations, evaluates the baseline and the final scene,
 * diffs the graph report against the legacy functional-quality report and returns a capture-safe trace for the 'hard-check' event.
 * It never changes placement, a score, a candidate order or the response, and it never throws (`{ error: 'GRAPH_FAILED' }`).
 */
export type RelationGraphMode = 'off' | 'shadow';
export function relationGraphMode(env: NodeJS.ProcessEnv = process.env): RelationGraphMode {
  return (env.AI_RELATION_GRAPH ?? '').trim().toLowerCase() === 'shadow' ? 'shadow' : 'off';
}

/** Trace caps (design 7.4). */
export const GRAPH_TRACE_CAPS = { nodes: 128, edges: 200, unsatisfied: 100 } as const;

type Tier = 'floor' | 'comfort' | 'aesthetic';
const COUNTED: ReadonlySet<string> = new Set<Tier>(['floor', 'comfort', 'aesthetic']);

export interface GraphTrace {
  v: 1; mode: 'shadow'; hash: string; options: GraphOptions;
  ms: { build: number; evalBaseline: number; evalFinal: number };
  counts: {
    nodes: number; roles: number; edges: number; superseded: number; groups: number; unresolved: number;
    unsatisfied: Record<Tier, number>; extras: number; unknownItems: number;
  };
  nodes: { id: string; slug: string; roles: string[]; cands: string[]; conf: 'registry' | 'heuristic'; scope: string; unknown?: string }[];
  groups: { id: string; kind: string; anchors: string[]; members: [string, string][]; focal?: string }[];
  edges: { id: string; t: string; s: string; o: string; g?: string; x?: true; p: string; st: 'bound' | 'superseded'; ev: string[] }[];
  unresolved: { code: string; ids: string[]; cands: string[]; chosen?: string }[];
  /**
   * Unsatisfied edges. Phase 3 owner decision 1: discriminated by `k` — `'legacy'` (the template reproduces a Phase 1 FQ rule; `rule` is
   * that real `QualityRuleId`) or `'graph'` (graph-only template: no legacy rule, identified by `t` = template id only).
   */
  unsatisfied: ({ edge: string; t: string; ids: string[]; tier: Tier; measured: number | null; limit: number | readonly [number, number] | null; unit: string; magnitude: number; standard: string | null }
    & ({ k: 'legacy'; rule: QualityRuleId } | { k: 'graph' }))[];
  baseline: { floorCount: number; comfortCount: number };
  final: { ok: boolean; floorCount: number; comfortCount: number };
  diff: QualityDiff;
  truncated?: true;
}
export interface GraphTraceFailure { v: 1; mode: 'shadow'; error: 'GRAPH_FAILED'; stage: 'build' | 'evaluate' | 'legacy' | 'diff' | 'trace' }

const now = () => globalThis.performance?.now?.() ?? Date.now();
const r2 = (ms: number) => Math.round(ms * 100) / 100;
const relationItems = (relations: unknown): readonly LayoutRelation[] => {
  const items = (relations as { items?: unknown } | null | undefined)?.items;
  return Array.isArray(items) ? (items as LayoutRelation[]) : [];
};

/** The graph's entities: every working item (with its parent) plus the new instances by request id (a moved instance is its working item). */
export const graphEntitiesOf = (
  working: SceneDocument,
  instances: readonly { requestId: string; productId: string; primaryAnchor: AnchorType; moved?: PlacedItem }[],
): GraphEntity[] => {
  const out: GraphEntity[] = working.items.map((i) => ({
    id: i.id, productId: i.productId, anchor: i.anchor,
    ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}), ...(i.config ? { config: i.config } : {}), ...(i.params ? { params: i.params } : {}),
  }));
  const known = new Set(out.map((e) => e.id));
  for (const inst of instances) {
    if (inst.moved || known.has(inst.requestId)) continue;
    known.add(inst.requestId);
    out.push({ id: inst.requestId, productId: inst.productId, anchor: inst.primaryAnchor });
  }
  return out;
};

/** The capture-safe trace of one graph run: ids, slugs, codes and numbers only (no product names, no free text). */
export function graphTraceOf(
  graph: RelationGraph, baseline: GraphEvaluation, final: GraphEvaluation, diff: QualityDiff, ms: GraphTrace['ms'],
): GraphTrace {
  let truncated = false;
  const cap = <T>(list: readonly T[], n: number): T[] => {
    if (list.length > n) truncated = true;
    return list.slice(0, n);
  };
  const rolesOf = new Map<string, string[]>();
  for (const r of graph.roles) rolesOf.set(r.nodeId, [...new Set([...(rolesOf.get(r.nodeId) ?? []), r.role])]);
  const edgeById = new Map(graph.edges.map((e) => [e.id, e]));
  const unsatisfied = final.edges.filter((e) => COUNTED.has(e.tier));
  const tally: Record<Tier, number> = { floor: 0, comfort: 0, aesthetic: 0 };
  for (const e of unsatisfied) tally[e.tier as Tier] += 1;
  const trace: GraphTrace = {
    v: 1, mode: 'shadow', hash: graph.hash, options: { ...graph.options },
    ms: { build: r2(ms.build), evalBaseline: r2(ms.evalBaseline), evalFinal: r2(ms.evalFinal) },
    counts: {
      nodes: graph.nodes.length, roles: graph.roles.length, edges: graph.edges.filter((e) => e.status === 'bound').length,
      superseded: graph.edges.filter((e) => e.status === 'superseded').length, groups: graph.groups.length, unresolved: graph.unresolved.length,
      unsatisfied: tally, extras: final.extras.length, unknownItems: final.unknownItems,
    },
    nodes: cap(graph.nodes, GRAPH_TRACE_CAPS.nodes).map((n) => ({
      id: n.id, slug: n.slug, roles: rolesOf.get(n.id) ?? [], cands: [...n.candidates], conf: n.confidence, scope: n.scope,
      ...(n.unknown ? { unknown: n.unknown } : {}),
    })),
    groups: graph.groups.map((g) => ({
      id: g.id, kind: g.kind, anchors: [...g.anchorIds], members: g.members.map((m): [string, string] => [m.nodeId, m.role]),
      ...(g.focalId ? { focal: g.focalId } : {}),
    })),
    edges: cap(graph.edges, GRAPH_TRACE_CAPS.edges).map((e) => ({
      id: e.id, t: e.templateId, s: e.source, o: e.target, ...(e.groupId ? { g: e.groupId } : {}), ...(e.crossGroup ? { x: true as const } : {}),
      p: e.provenance, st: e.status, ev: [...e.evidence],
    })),
    unresolved: graph.unresolved.map((u) => ({ code: u.code, ids: [...u.nodeIds], cands: [...u.candidates], ...(u.chosen ? { chosen: u.chosen } : {}) })),
    unsatisfied: cap(unsatisfied, GRAPH_TRACE_CAPS.unsatisfied).map((r) => {
      const e = edgeById.get(r.edgeId);
      const legacy = e ? templateById(e.templateId).legacy : undefined;
      return {
        edge: r.edgeId, t: e?.templateId ?? '', ids: e ? [e.source, e.target] : [], tier: r.tier as Tier,
        measured: r.measured ?? null, limit: r.limit ?? null, unit: r.unit, magnitude: r.magnitude, standard: r.standard,
        ...(legacy ? { k: 'legacy' as const, rule: legacy.ruleId } : { k: 'graph' as const }),
      };
    }),
    baseline: { floorCount: baseline.report.metrics.floorCount, comfortCount: baseline.report.metrics.comfortCount },
    final: { ok: final.report.functional.ok, floorCount: final.report.metrics.floorCount, comfortCount: final.report.metrics.comfortCount },
    diff,
  };
  return truncated ? { ...trace, truncated: true } : trace;
}

/**
 * One proposal's graph run (created only when the flag is shadow AND a proposal observer exists). `finish` is the only entry point: it
 * builds the graph (relations are known only after the solve), evaluates baseline + final, diffs against the legacy report and never throws.
 */
export class RelationGraphRun {
  graph?: RelationGraph;

  constructor(
    private readonly intent: ArrangeIntent,
    private readonly room: RoomDocument,
    private readonly products: ReadonlyMap<string, ProductDims>,
    private readonly entities: readonly GraphEntity[],
    private readonly seatingIntent?: 'tv' | 'conversation',
  ) {}

  finish(final: SceneDocument, keptRelations: unknown, legacyFinal: LayoutQualityReport | undefined,
    geometric: QualityContext['geometric']): GraphTrace | GraphTraceFailure {
    let stage: GraphTraceFailure['stage'] = 'build';
    try {
      const relations = relationItems(keptRelations);
      const intent = this.intent;
      const mode = qualityModeOf(intent);
      const seating = this.seatingIntent ? { seatingIntent: this.seatingIntent } : {};
      const t0 = now();
      const graph = buildRelationGraph({
        entities: this.entities, products: this.products, baseline: intent.baseline, relations,
        intent: { mode: intent.mode, scopeIds: intent.scopeIds, lockedIds: intent.lockedIds, ...(intent.referenceId ? { referenceId: intent.referenceId } : {}), ...seating },
      });
      this.graph = graph;
      const t1 = now();
      stage = 'evaluate';
      // The baseline judged on its own (any mode, no scope), as baselineQuality does for the legacy gate.
      const baseCtx: GraphEvalContext = { room: this.room, products: this.products, mode: 'full', geometric: false, ...seating };
      const baseEval = evaluateRelationGraph(graph, intent.baseline, baseCtx);
      const t2 = now();
      const finalCtx: GraphEvalContext = {
        room: this.room, products: this.products, mode, scope: intent.scopeIds, baseline: intent.baseline,
        ...(mode !== 'full' ? { baselineReport: baseEval.report } : {}), ...seating, ...(geometric !== undefined ? { geometric } : {}),
      };
      const finalEval = evaluateRelationGraph(graph, final, finalCtx);
      const t3 = now();
      stage = 'legacy';
      // The gate's report when the gate ran; otherwise the same evaluation QualityRun would make (so the diff exists with AI_DESIGN_RULES=off).
      const legacy = legacyFinal ?? evaluateLayoutQuality(final, {
        room: this.room, products: this.products, mode, scope: intent.scopeIds, baseline: intent.baseline,
        ...(mode !== 'full' ? { baselineReport: baselineQuality(intent.baseline, { room: this.room, products: this.products, ...(relations.length ? { relations } : {}), ...seating }) } : {}),
        ...(relations.length ? { relations } : {}), ...seating, ...(geometric !== undefined ? { geometric } : {}),
      });
      stage = 'diff';
      const diff = diffQualityReports(legacy, finalEval.report, graph, finalEval,
        { scene: final, room: this.room, products: this.products, ...(relations.length ? { relations } : {}) });
      stage = 'trace';
      return graphTraceOf(graph, baseEval, finalEval, diff, { build: t1 - t0, evalBaseline: t2 - t1, evalFinal: t3 - t2 });
    } catch {
      return { v: 1, mode: 'shadow', error: 'GRAPH_FAILED', stage }; // a measurement never fails a proposal
    }
  }
}

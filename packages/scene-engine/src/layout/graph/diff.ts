/**
 * AI-33 Phase 2, agent A (design 5.4): the shadow comparison of a legacy gate report with a graph report of the same scene. Every key that
 * differs is explained by the FIRST matching documented intentional difference, or listed as `unexplained` (invariant: empty on every
 * fixture). Keys: `${ruleId}|${itemIds[0]}|${severity}` over the COUNTED violations (`functional.violations`); a key present on both sides
 * with another severity is reported once in `severityChanged` as `${ruleId}|${itemIds[0]}|${legacySeverity}>${graphSeverity}`.
 *
 * Classifiers, in order (each names the GraphOptions setting that removes it, design 5.4):
 *   ARMCHAIR_REASSIGNED      an item of the violation is a reading seat / reading-group member in the graph (legacy: every armchair joins
 *                            the largest seating group). Setting: armchairBinding 'legacyLargest'.
 *   CHAIR_FACING_SIDE_NORMAL dining.chairFacing while the graph judges the bound side's normal only; legacy (D5) takes min(angle to the
 *                            table centre, angle to the side normal), so a chair turned to the centre passes legacy and fails the graph.
 *                            Setting: chairFacing 'legacyMin'.
 *   SUPPORT_FLOOR_ALLOWED    support.surface only in legacy, on an item whose allowedAnchors contain FLOOR (legacy flags any SURFACE-
 *                            catalogued item on the floor). Setting: supportStrict true.
 *   SEAT_REASSIGNED          dining.* (or zones.separation of a dining / desk group) where a seat is bound to another table than legacy
 *                            gives it (legacy: every chair to the largest table, desk 1), or to none. Setting: seatBinding 'legacyLargest'.
 *   FOCAL_REASSIGNED         seating.* (or zones.separation of a seating group holding a focal) where the group's focal or its primary
 *                            claim differs from legacy best view. Setting: focalBinding 'legacyBestView'.
 *   HEURISTIC_ROLE           an item of the violation has heuristic-confidence roles (floor downgraded to comfort; legacy has no roles).
 *   MEMBER_REASSIGNED        an item of the violation (or a member of a group it names) belongs to another group, or to none, than in
 *                            legacy's kind tables (context membership: coffee to the nearest anchor, side table / rug / nightstand / work
 *                            items by proximity). Setting: armchairBinding 'legacyLargest' (the scene-context membership switch).
 *
 * With `legacyCtx` (the scene, products and relations the legacy report was made from) the classifiers compare against legacy's own
 * `detectGroups` and best-view focal; without it they infer legacy bindings from the legacy violations themselves (table / focal ids in
 * `itemIds[1]`) and from the graph's provenance (scene-context members).
 *
 * Graph-only extras (`GraphEvaluation.extras`, `GraphExtraViolation`: `kind: 'graph'`, `templateId`, NO legacy `ruleId`) are never
 * diffed: legacy has no rule for them. The keys below take a `QualityViolation` (a real `QualityRuleId`), so passing an extra is a type
 * error (Phase 3 owner decision 1).
 */
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../../validation';
import type { LayoutQualityReport, QualityViolation } from '../functionalQuality';
import { detectGroups, type LayoutGroup } from '../groups';
import type { LayoutRelation } from '../relations';
import { GRAPH_TV_SLUGS } from './evaluate';
import { bestViewFocal, buildPieces, tvFocals } from './measures';
import type { DiffReason, GraphEvaluation, GraphGroup, QualityDiff, RelationGraph } from './types';

/** What the legacy report was computed from (optional; sharper classification). */
export interface LegacyDiffContext {
  scene: SceneDocument;
  room: RoomDocument;
  products: ReadonlyMap<string, ProductDims>;
  relations?: readonly LayoutRelation[];
}

const keyOf = (v: QualityViolation) => `${v.ruleId}|${v.itemIds[0]}|${v.severity}`;
const baseOf = (v: QualityViolation) => `${v.ruleId}|${v.itemIds[0]}`;
const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Legacy vs graph report of the same scene (design 5.4). Pure. */
export function diffQualityReports(legacy: LayoutQualityReport, graph: LayoutQualityReport, g: RelationGraph, _e?: GraphEvaluation, legacyCtx?: LegacyDiffContext): QualityDiff {
  const L = bucket(legacy.functional.violations), G = bucket(graph.functional.violations);
  const out: QualityDiff = { same: 0, onlyLegacy: [], onlyGraph: [], severityChanged: [], intentional: [], unexplained: [] };
  const why = classifier(g, legacyCtx);
  const record = (key: string, lv: QualityViolation | undefined, gv: QualityViolation | undefined) => {
    const reason = why(lv, gv);
    if (reason) out.intentional.push({ reason, key }); else out.unexplained.push(key);
  };
  const keys = [...new Set([...L.keys(), ...G.keys()])].sort(lexical);
  const lRest: QualityViolation[] = [], gRest: QualityViolation[] = [];
  for (const k of keys) {
    const ls = L.get(k) ?? [], gs = G.get(k) ?? [];
    const n = Math.min(ls.length, gs.length);
    out.same += n;
    lRest.push(...ls.slice(n));
    gRest.push(...gs.slice(n));
  }
  // Same rule and head on both sides with another severity: one severity change (paired in key order).
  for (const lv of lRest) {
    const i = gRest.findIndex((gv) => baseOf(gv) === baseOf(lv));
    if (i < 0) { out.onlyLegacy.push(keyOf(lv)); record(keyOf(lv), lv, undefined); continue; }
    const [gv] = gRest.splice(i, 1);
    const key = `${baseOf(lv)}|${lv.severity}>${gv!.severity}`;
    out.severityChanged.push(key);
    record(key, lv, gv);
  }
  for (const gv of gRest) { out.onlyGraph.push(keyOf(gv)); record(keyOf(gv), undefined, gv); }
  return out;
}

function bucket(vs: readonly QualityViolation[]): Map<string, QualityViolation[]> {
  const m = new Map<string, QualityViolation[]>();
  for (const v of vs) (m.get(keyOf(v)) ?? m.set(keyOf(v), []).get(keyOf(v))!).push(v);
  return m;
}

function classifier(g: RelationGraph, lctx: LegacyDiffContext | undefined): (lv?: QualityViolation, gv?: QualityViolation) => DiffReason | undefined {
  const o = g.options;
  const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
  const roleOf = new Map(g.roles.map((r) => [r.nodeId, r]));
  const groupOf = new Map<string, GraphGroup>();
  for (const gr of g.groups) { for (const id of gr.anchorIds) groupOf.set(id, gr); for (const m of gr.members) groupOf.set(m.nodeId, gr); }
  const anchorGroup = new Map(g.groups.map((gr) => [gr.anchorIds[0]!, gr]));
  const legacyGroups: LayoutGroup[] | undefined = lctx
    ? detectGroups(lctx.scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })), lctx.products, lctx.relations ?? []) : undefined;
  const legacyGroupOf = new Map<string, LayoutGroup>();
  for (const lg of legacyGroups ?? []) { legacyGroupOf.set(lg.anchor, lg); for (const m of lg.members) legacyGroupOf.set(m.id, lg); }
  const legacyFocal = new Map<string, string | undefined>();
  if (lctx && legacyGroups) {
    const pieces = buildPieces(lctx.scene, lctx.room, lctx.products);
    const focals = tvFocals([...pieces.values()], pieces, GRAPH_TV_SLUGS);
    for (const lg of legacyGroups.filter((x) => x.type === 'seating')) {
      const member = lg.members.find((m) => m.role === 'focal' && pieces.get(m.id)?.floor)?.id;
      const anchor = pieces.get(lg.anchor);
      legacyFocal.set(lg.anchor, member ?? (anchor ? bestViewFocal(anchor, focals)?.item.id : undefined));
    }
  }
  const idsOf = (lv?: QualityViolation, gv?: QualityViolation) => [...new Set([...(lv?.itemIds ?? []), ...(gv?.itemIds ?? [])])];
  /** Group anchors a separation key names (its first two ids). */
  const pairOf = (v: QualityViolation) => v.itemIds.slice(0, 2).map((id) => anchorGroup.get(id)).filter((x): x is GraphGroup => !!x);
  const legacyTableOf = (seat: string, lv?: QualityViolation): string | undefined => {
    if (legacyGroups) { const lg = legacyGroupOf.get(seat); return lg && (lg.type === 'dining' || lg.type === 'desk') && lg.anchor !== seat ? lg.anchor : undefined; }
    if (lv?.ruleId.startsWith('dining.')) return lv.itemIds[1];
    // Legacy port: chairs to the largest table (area, then id).
    const tables = g.groups.filter((x) => x.kind === 'dining').map((x) => nodeById.get(x.anchorIds[0]!)!).sort((a, b) => b.caps.area - a.caps.area || lexical(a.id, b.id));
    return tables[0]?.id;
  };
  const graphTableOf = (seat: string) => { const gr = groupOf.get(seat); return gr && (gr.kind === 'dining' || gr.kind === 'work') && gr.anchorIds[0] !== seat ? gr.anchorIds[0] : undefined; };
  const membershipDiffers = (id: string): boolean => {
    const gr = groupOf.get(id);
    if (legacyGroups) {
      const lg = legacyGroupOf.get(id);
      return (gr?.anchorIds[0] ?? null) !== (lg?.anchor ?? null);
    }
    return roleOf.get(id)?.provenance === 'sceneContext' && !!gr && !gr.anchorIds.includes(id);
  };
  const membersOf = (gr: GraphGroup) => [...gr.anchorIds, ...gr.members.map((m) => m.nodeId)];

  return (lv, gv) => {
    const v = (lv ?? gv)!;
    const ids = idsOf(lv, gv);
    const rule = v.ruleId;
    const groupsNamed = rule === 'zones.separation' ? [...pairOf(v)] : [groupOf.get(v.itemIds[0]!)].filter((x): x is GraphGroup => !!x);
    // The violation's items plus every member of the group(s) it is about, on both sides (a member that moved changes the group's rules).
    const legacyNamed = (rule === 'zones.separation' ? v.itemIds.slice(0, 2) : [v.itemIds[0]!]).map((id) => legacyGroupOf.get(id)).filter((x): x is LayoutGroup => !!x);
    // Without the legacy context, a scene-context member of ANY group of the same kind may be one legacy's kind table gave to this group.
    const sameKind = legacyGroups ? [] : g.groups.filter((x) => groupsNamed.some((n) => n.kind === x.kind)).flatMap((x) => x.members.map((m) => m.nodeId))
      .filter((id) => roleOf.get(id)?.provenance === 'sceneContext');
    const involved = [...new Set([...ids, ...groupsNamed.flatMap(membersOf), ...legacyNamed.flatMap((lg) => [lg.anchor, ...lg.members.map((m) => m.id)]), ...sameKind])];
    // 1. reading corners
    if (o.armchairBinding === 'context' && involved.some((id) => roleOf.get(id)?.role === 'readingSeat' || groupOf.get(id)?.kind === 'reading')) return 'ARMCHAIR_REASSIGNED';
    // 2. chair facing measure
    if (rule === 'dining.chairFacing' && o.chairFacing === 'sideNormal' && (o.seatBinding !== 'capacity' || graphTableOf(v.itemIds[0]!) === legacyTableOf(v.itemIds[0]!, lv))) return 'CHAIR_FACING_SIDE_NORMAL';
    // 3. support strictness
    if (rule === 'support.surface' && !o.supportStrict && lv && !gv && nodeById.get(v.itemIds[0]!)?.caps.anchors.includes('FLOOR')) return 'SUPPORT_FLOOR_ALLOWED';
    // 4. seats -> tables
    if (o.seatBinding === 'capacity') {
      const seats = rule.startsWith('dining.') ? [v.itemIds[0]!]
        : rule === 'zones.separation' ? groupsNamed.filter((x) => x.kind === 'dining' || x.kind === 'work').flatMap((x) => x.members.map((m) => m.nodeId)) : [];
      if (seats.some((s) => graphTableOf(s) !== legacyTableOf(s, lv))) return 'SEAT_REASSIGNED';
      if (g.unresolved.some((u) => (u.code === 'CAPACITY_EXCEEDED' || u.code === 'NO_TARGET') && u.nodeIds.some((id) => seats.includes(id)))) return 'SEAT_REASSIGNED';
    }
    // 5. focals
    if (o.focalBinding === 'matching') {
      const seating = groupsNamed.filter((x) => x.kind === 'seating');
      if (rule.startsWith('seating.') || rule === 'zones.separation') {
        for (const gr of seating) {
          const legacy = legacyGroups ? legacyFocal.get(gr.anchorIds[0]!) : (lv && /^seating\.(focal|sightLine)/.test(rule) ? lv.itemIds[1] : undefined);
          const joined = gr.members.some((m) => m.role === 'focal');
          if (gr.focalId !== legacy && (legacyGroups || legacy !== undefined || joined)) return 'FOCAL_REASSIGNED';
          if (gr.focalId && g.groups.filter((x) => x.kind === 'seating' && x.focalId === gr.focalId).length > 1) return 'FOCAL_REASSIGNED';
          // A matched focal is a member of its seating group (its solids count for separation); legacy joins it only through an edge.
          if (rule === 'zones.separation' && joined && legacyGroupOf.get(gr.focalId!)?.anchor !== gr.anchorIds[0]) return 'FOCAL_REASSIGNED';
        }
      }
    }
    // 6. heuristic roles
    if (involved.some((id) => nodeById.get(id)?.confidence === 'heuristic')) return 'HEURISTIC_ROLE';
    // 7. context membership
    if (involved.some(membershipDiffers)) return 'MEMBER_REASSIGNED';
    return undefined;
  };
}

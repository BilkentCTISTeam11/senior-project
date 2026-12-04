/**
 * AI-33 Phase 2, agent C: `buildRelationGraph` (design 3.3-3.5, 4.3). Builds the INTENDED-relation graph ONCE from intent + baseline +
 * kept relations: binding (./bind.ts) decides roles, groups, focals, seats and supports; this module instantiates the templates
 * (./templates.ts) over that binding, resolves provenance precedence (user > llmRelation > template > sceneContext > engine; losers stay
 * as `superseded` edges), assigns stable ids, hashes and deep-freezes. The graph holds no measurement: evaluation never rebinds it.
 * Every dims read goes through roles.ts `capabilitiesOf` (itemDims); this module never looks a product up by id.
 *
 * Group-forming vs cross-group: membership comes only from group-forming templates (bind.ts records the forming relation of every
 * member); separation is instantiated after grouping, between legacy-typed groups of different kind, and never merges groups.
 * Determinism: inputs are sorted by id inside bind.ts; edges are ordered by template registry order, source, target, status; the
 * result (and its hash) is identical for identical inputs in any order.
 */
import { bindGraph, type BoundGroup } from './bind';
import { fnv1a, stableJSON } from './hash';
import { RELATION_TEMPLATES, TEMPLATE_INDEX, templateById } from './templates';
import {
  DEFAULT_GRAPH_OPTIONS, PROVENANCE_RANK, type BuildRelationGraphArgs, type EvidenceCode, type GraphGroup, type GraphIntent, type GraphOptions,
  type IntendedEdge, type Provenance, type RelationGraph, type Unresolved,
} from './types';

const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A read-only Set that serialises as its sorted members (so the graph stays JSON-serialisable and immutable). */
class FrozenIdSet extends Set<string> {
  private sealed = false;
  constructor(values: Iterable<string>) {
    super([...values].sort(lexical));
    this.sealed = true;
  }
  override add(value: string): this {
    if (this.sealed) throw new TypeError('frozen set');
    return super.add(value);
  }
  override delete(): boolean { throw new TypeError('frozen set'); }
  override clear(): void { throw new TypeError('frozen set'); }
  toJSON(): string[] { return [...this]; }
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !(o instanceof Set) && !Object.isFrozen(o)) {
    for (const v of Object.values(o as object)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

/** `'e:' + fnv1a(templateId|source|target)`. */
export const edgeIdOf = (templateId: string, source: string, target: string): string => `e:${fnv1a(`${templateId}|${source}|${target}`)}`;

/** Builds the intended-relation graph once (deterministic, deepFrozen). Evaluation never rebinds it. */
export function buildRelationGraph(args: BuildRelationGraphArgs): RelationGraph {
  const options: GraphOptions = { ...DEFAULT_GRAPH_OPTIONS, ...stripUndefined(args.options ?? {}) };
  const b = bindGraph(args, options);
  const intentKind = args.intent.seatingIntent ?? 'tv';
  const edges = new Map<string, IntendedEdge>();
  const unresolved: Unresolved[] = [...b.unresolved];

  const add = (templateId: string, source: string, target: string, provenance: Provenance, evidence: readonly EvidenceCode[], group?: BoundGroup, crossGroup = false) => {
    const t = templateById(templateId);
    if (t.intents && !t.intents.includes(intentKind)) return;
    const id = edgeIdOf(templateId, source, target);
    const had = edges.get(id);
    // The same intended relation proposed twice keeps the higher-precedence proposal (first one on a tie).
    if (had && PROVENANCE_RANK[had.provenance] >= PROVENANCE_RANK[provenance]) return;
    edges.set(id, {
      id, templateId, source, target, ...(group ? { groupId: group.id } : {}), crossGroup, provenance,
      evidence: [...new Set(evidence)].sort(), status: 'bound',
    });
  };
  const TEMPLATE_EVIDENCE: EvidenceCode[] = ['ROLE_COMPATIBLE'];

  for (const g of b.groups) {
    const anchor = g.anchorIds[0]!;
    const member = new Map(g.members.map((m) => [m.nodeId, m]));
    const provOf = (id: string): [Provenance, EvidenceCode[]] => {
      if (id === g.focalId && !member.has(id)) return [g.focalProvenance ?? 'template', g.focalEvidence ?? TEMPLATE_EVIDENCE];
      const m = member.get(id);
      return m ? [m.provenance, m.evidence] : ['template', TEMPLATE_EVIDENCE];
    };
    /** Provenance of a pair: the non-anchor end's binding (the source when it is a member, else the target). */
    const pair = (templateId: string, source: string, target: string) => {
      const [p, e] = source !== anchor && member.has(source) ? provOf(source) : provOf(target);
      add(templateId, source, target, p, e, g);
    };
    const byRole = (r: string) => g.members.filter((m) => m.legacyRole === r).map((m) => m.nodeId);
    switch (g.kind) {
      case 'seating': {
        const seats = [anchor, ...byRole('armchair')];
        const coffee = byRole('coffee')[0];
        const focal = g.focalId;
        // Group-forming first (membership relations).
        if (focal) {
          const [p, e] = provOf(focal);
          add('faces:viewer>focal', anchor, focal, p, e, g);
          add('faces:anchor>focal.conv', anchor, focal, p, e, g);
          for (const s of seats) pair('faces:seat>focal.comfort', s, focal);
          add('distanceBand:viewer>focal', anchor, focal, p, e, g);
          add('sightLine:viewer>focal', anchor, focal, p, e, g);
        }
        if (coffee) {
          for (const s of seats) pair('distanceBand:seat>coffee', s, coffee);
          if (focal) pair('inFrontOf:anchor>coffee', anchor, coffee);
          for (const s of seats) pair('distanceBand:seat>coffee.comfort', s, coffee);
          pair('aligned:anchor>coffee', anchor, coffee);
        } else {
          for (const s of byRole('armchair')) pair('near:member>anchor', s, anchor);
        }
        if (focal || coffee) for (const s of seats) pair('faces:seat>groupTarget', s, g.id);
        for (const s of byRole('side')) pair('near:side>seat', s, anchor);
        for (const r of byRole('rug')) pair('centeredOn:rug>group', r, g.id);
        for (const p of byRole('pendant')) pair('centeredOn:pendant>group', p, g.id);
        break;
      }
      case 'dining':
      case 'work': {
        const dining = g.kind === 'dining';
        const seats = byRole('seat');
        for (const s of seats) {
          pair(dining ? 'faces:diningSeat>table' : 'faces:workSeat>desk', s, anchor);
          pair(dining ? 'distanceBand:diningSeat>table' : 'distanceBand:workSeat>desk', s, anchor);
          pair(dining ? 'near:diningSeat>table.overTuck' : 'near:workSeat>desk.overTuck', s, anchor);
          pair(dining ? 'clearance:diningSeat.back' : 'clearance:workSeat.back', s, 'room');
        }
        if (dining && seats.length) add('around:seats>table', g.id, anchor, 'template', TEMPLATE_EVIDENCE, g);
        for (const r of byRole('rug')) pair('centeredOn:rug>group', r, g.id);
        for (const p of byRole('pendant')) pair('centeredOn:pendant>group', p, g.id);
        for (const m of g.members.filter((x) => !x.legacyRole)) pair('near:workMember>desk', m.nodeId, anchor);
        break;
      }
      case 'sleeping': {
        const stands = byRole('nightstand');
        for (const k of stands) pair('beside:bedside>bed', k, anchor);
        add('clearance:bed.sides', anchor, 'room', 'template', TEMPLATE_EVIDENCE, g);
        add('againstWall:bed', anchor, 'wall', 'template', TEMPLATE_EVIDENCE, g);
        if (stands.length === 2) add('symmetry:bedside', anchor, g.id, 'template', TEMPLATE_EVIDENCE, g);
        for (const r of byRole('rug')) pair('centeredOn:rug>group', r, g.id);
        break;
      }
      case 'reading': {
        for (const m of g.members) {
          if (m.role === 'lighting') pair('near:readingSeat>lamp', anchor, m.nodeId);
          else pair('near:side>seat', m.nodeId, anchor);
        }
        break;
      }
    }
  }

  // Cross-group: separation between legacy-typed groups of different kind (never group-forming). Source = the smaller group id.
  const typed = b.groups.filter((g) => g.kind !== 'reading').sort((x, y) => lexical(x.id, y.id));
  for (let i = 0; i < typed.length; i++) for (let j = i + 1; j < typed.length; j++) {
    if (typed[i]!.kind === typed[j]!.kind) continue;
    add('separation:group<>group', typed[i]!.id, typed[j]!.id, 'template', TEMPLATE_EVIDENCE, undefined, true);
  }

  const groupOfNode = new Map<string, BoundGroup>();
  for (const g of b.groups) { for (const id of g.anchorIds) groupOfNode.set(id, g); for (const m of g.members) groupOfNode.set(m.nodeId, g); }
  for (const s of b.supports) add('supportedBy:guest>host', s.guest, s.host, s.provenance, s.evidence, groupOfNode.get(s.guest));

  const against = new Set(args.relations.filter((r) => r.against).map((r) => r.item));
  const roleOf = new Map(b.roles.map((r) => [r.nodeId, r]));
  for (const n of b.nodes) {
    if (roleOf.get(n.id)?.role !== 'storage') continue;
    const g = groupOfNode.get(n.id);
    if (n.caps.useZone) add('clearance:storage.front', n.id, 'room', 'template', TEMPLATE_EVIDENCE, g);
    if (n.caps.layoutKinds.includes('wallHugging') || against.has(n.id))
      add('againstWall:storage', n.id, 'wall', against.has(n.id) ? 'llmRelation' : 'template', against.has(n.id) ? [] : TEMPLATE_EVIDENCE, g);
  }
  const explicitDestinations = new Set((args.relations ?? []).filter(r => r.destination?.length).map(r => r.item));
  for (const r of b.references) {
    if (!explicitDestinations.has(r.source)) add('near:moved>reference', r.source, r.target, 'user', ['USER_REFERENCE']);
  }

  // Superseded proposals (design 3.3): kept for audit, never evaluated.
  for (const l of b.lost) {
    const t = templateById(l.templateId);
    if (t.intents && !t.intents.includes(intentKind)) continue;
    const id = edgeIdOf(l.templateId, l.source, l.target);
    if (edges.has(id)) continue;
    const winnerId = l.winner ? edgeIdOf(l.winner.templateId, l.winner.source, l.winner.target) : undefined;
    edges.set(id, {
      id, templateId: l.templateId, source: l.source, target: l.target, crossGroup: false, provenance: l.provenance,
      evidence: [...new Set(l.evidence)].sort(), status: 'superseded', ...(winnerId && edges.has(winnerId) ? { supersededBy: winnerId } : {}),
    });
    if (l.provenance === 'user' || l.provenance === 'llmRelation')
      unresolved.push({ code: 'PROVENANCE_CONFLICT', nodeIds: [l.source], candidates: [l.target, ...(l.winner ? [l.winner.target] : [])].sort(lexical), ...(l.winner ? { chosen: l.winner.target } : {}) });
  }

  const order = (e: IntendedEdge) => TEMPLATE_INDEX.get(e.templateId) ?? RELATION_TEMPLATES.length;
  const edgeList = [...edges.values()].sort((x, y) => order(x) - order(y) || lexical(x.source, y.source) || lexical(x.target, y.target) || lexical(x.status, y.status));
  const groups: GraphGroup[] = b.groups.map((g) => ({
    id: g.id, kind: g.kind, anchorIds: [...g.anchorIds], members: g.members.map((m) => ({ nodeId: m.nodeId, role: m.role })),
    ...(g.focalId ? { focalId: g.focalId } : {}),
    ...(g.kind !== 'reading' ? { legacyType: ({ seating: 'seating', dining: 'dining', work: 'desk', sleeping: 'bed' } as const)[g.kind] } : {}),
  }));
  const key = (u: Unresolved) => `${u.code}|${u.nodeIds.join(',')}|${u.candidates.join(',')}|${u.chosen ?? ''}`;
  const seen = new Set<string>();
  const unresolvedList = unresolved.filter((u) => (seen.has(key(u)) ? false : (seen.add(key(u)), true))).sort((x, y) => lexical(key(x), key(y)));
  const intent: GraphIntent = {
    mode: args.intent.mode, scopeIds: new FrozenIdSet(args.intent.scopeIds), lockedIds: new FrozenIdSet(args.intent.lockedIds),
    ...(args.intent.referenceId !== undefined ? { referenceId: args.intent.referenceId } : {}),
    ...(args.intent.seatingIntent !== undefined ? { seatingIntent: args.intent.seatingIntent } : {}),
  };
  const body: Omit<RelationGraph, 'hash'> = {
    version: 1, intent, options, focalBinding: b.focalBinding, nodes: b.nodes, roles: b.roles, edges: edgeList, groups, unresolved: unresolvedList,
  };
  // Normalise through JSON (drops undefined, copies caps) so the frozen graph is plain data.
  const plain = JSON.parse(stableJSON({ ...body, intent: { ...intent, scopeIds: [], lockedIds: [] } })) as Omit<RelationGraph, 'hash'>;
  const graph: RelationGraph = { ...plain, intent, hash: fnv1a(stableJSON(body)) };
  return deepFreeze(graph);
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

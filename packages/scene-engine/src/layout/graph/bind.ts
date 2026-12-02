/**
 * AI-33 Phase 2, agent C: deterministic binding and grouping (design 4.1-4.3). Decides ONCE, from intent + baseline poses + kept
 * relations, which node plays which contextual role, which group it belongs to and which node it is bound to. It measures nothing about
 * a candidate scene: poor geometry never drops an intended relation (a sofa facing away from its TV keeps that TV, a far chair keeps its
 * table). Baseline poses are scene-context evidence and only break ties between equally supported targets (seats, focals) or choose
 * among targets the kind tables leave open (coffee, rugs, side tables, nightstands, reading corners).
 *
 * Structure:
 *   1. nodes (roles.ts capabilitiesOf / candidateRoles; scope from intent)
 *   2. support links (guest -> parentItemId, or LLM onSurface)
 *   3. reading corners ('context' armchair binding)
 *   4. anchors -> groups
 *   5. focals ('matching': max-score assignment; 'legacyBestView': edge, else best view at baseline, else deferred)
 *   6. seats -> tables ('capacity': Kuhn-Munkres over capacity slots; 'legacyLargest': the legacy port below)
 *   7. coffee by nearest anchor at baseline ('context'), then the LEGACY PORT (a faithful port of groups.ts detectGroups over graph nodes:
 *      edges to anchors, kind tables with capacities, edges to members) for everything not decided above
 *   8. post-port context members: side tables, rugs (coverage), nightstands (proximity), work-zone lamp / bookcase
 *   9. roles + unresolved records
 * With LEGACY_GRAPH_OPTIONS nothing is pre-assigned or skipped, so the port alone runs and `toLayoutGroups` equals `detectGroups`.
 *
 * Local binding heuristics (NOT design standards; gate-local like FQ's focal search radius, design 4.1 step 6 / 10, risk 7):
 *   READING_LAMP_BIND_M 1.2 (centre distance), READING_SIDE_BIND_M 0.6 (edge gap), WORK_STORAGE_BIND_M 1.0 (edge gap),
 *   FOCAL_SEARCH_M 6 (= FQ), FOCAL_TIE_DEG 5 / FOCAL_TIE_M 0.1, SHARED_RUG_SHARE 0.1.
 * The "context" member heuristics (coffee nearest anchor, side / rug / nightstand / work proximity, reading corners) run only with
 * `armchairBinding: 'context'` (the only option that means "scene-context membership"); see the report's open question.
 */
import type { Vec2 } from '@keyif/scene-schema';
import { footprintCorners, polygonDistance } from '../../geometry';
import { convexIntersectionArea } from '../cohesion';
import { DESIGN_STANDARDS as DS } from '../designStandards';
import { MAX_DINING_CHAIRS } from '../diningArchetypes';
import type { GroupRole, GroupType } from '../groups';
import { itemReferences, type LayoutRelation } from '../relations';
import { fnv1a, stableJSON } from './hash';
import { capabilitiesOf, candidateRoles, roleEntryOf, type RegistryEntry } from './roles';
import type {
  BuildRelationGraphArgs, Capabilities, CandidateRoles, EvidenceCode, GraphNode, GraphOptions, GroupKind, NodeScope, Pose2, Provenance,
  Role, RoleAssignment, Unresolved,
} from './types';

export const READING_LAMP_BIND_M = 1.2;
export const READING_SIDE_BIND_M = 0.6;
export const WORK_STORAGE_BIND_M = 1.0;
export const FOCAL_SEARCH_M = 6;
export const FOCAL_TIE_DEG = 5;
export const FOCAL_TIE_M = 0.1;
export const SHARED_RUG_SHARE = 0.1;
/** Integer evidence weights (design 4.2): categorical x 1e6; baseline proximity < 1e6 can only break ties. */
const W = 1e6;
const SCORE = { user: 10000 * W, llm: 1000 * W, role: 100 * W, zone: 50 * W, intent: 10 * W, secondary: 10 * W } as const;
const DESK_SEATS = 1, BED_NIGHTSTANDS = 2;

const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const deg = (rad: number) => (rad * 180) / Math.PI;

// ---------------------------------------------------------------------------------------------------------------------------------
// Output of binding (graph.ts turns it into edges, ids, hash)
// ---------------------------------------------------------------------------------------------------------------------------------

/** A member and the group-forming relation that made it one. `target` = node id or group key ('#anchorId', resolved by graph.ts). */
export interface BoundMember {
  nodeId: string;
  role: Role;
  legacyRole?: GroupRole;
  provenance: Provenance;
  evidence: EvidenceCode[];
}
export interface BoundGroup {
  /** Stable id: 'g:' + kind + ':' + fnv1a(sorted anchor ids joined by '|'). */
  id: string;
  kind: GroupKind;
  anchorIds: string[];
  anchorRole: Role;
  members: BoundMember[];
  focalId?: string;
  /** Whether this group holds the focal as a member (one-to-one primary binding) or only shares it (non-primary / scene-context). */
  focalMember?: boolean;
  focalProvenance?: Provenance;
  focalEvidence?: EvidenceCode[];
  area: number;
}
export interface BoundSupport { guest: string; host: string; provenance: Provenance; evidence: EvidenceCode[] }
/** An explicit (user / LLM) proposal that lost its slot; graph.ts emits it as a superseded edge of `templateId`. */
export interface LostProposal {
  templateId: string;
  source: string;
  target: string;
  provenance: Provenance;
  evidence: EvidenceCode[];
  winner?: { templateId: string; source: string; target: string };
}
export interface Binding {
  nodes: GraphNode[];
  roles: RoleAssignment[];
  groups: BoundGroup[];
  supports: BoundSupport[];
  lost: LostProposal[];
  references: { source: string; target: string }[];
  unresolved: Unresolved[];
  focalBinding: 'bound' | 'deferred';
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------------------------------------------------------------

interface N {
  id: string;
  caps: Capabilities;
  cand: CandidateRoles;
  entry?: RegistryEntry;
  pose?: Pose2;
  parent?: string;
  node: GraphNode;
}

const floorOf = (n: N) => n.caps.placedAnchor === 'FLOOR';
const isSofa = (n: N) => n.entry?.seatClass === 'sofa';
const isArmchair = (n: N) => n.entry?.seatClass === 'armchair';
const isSeatingMember = (n: N) => n.entry?.seatClass === 'armchair' || n.entry?.seatClass === 'pouf';
/** groups.ts `isSeat`. */
const isSeat = (n: N) => n.caps.layoutKinds.includes('tuckingSeat') || n.caps.layoutKinds.includes('solidSeat')
  || (floorOf(n) && n.caps.validatorKind === 'chair');
const isRug = (n: N) => floorOf(n) && n.caps.flat;
const isKindRug = (n: N) => floorOf(n) && n.caps.layoutKinds.includes('rug');
const isFocalKind = (n: N) => n.caps.layoutKinds.includes('focal');
const isPendant = (n: N) => n.entry?.lightingClass === 'pendant';
const supportClass = (n: N) => n.entry?.supportClass;
const isTaskChair = (n: N) => n.entry?.seatClass === 'task';
const has = (n: N, r: Role) => n.cand.roles.includes(r);

function rectOf(n: N): Vec2[] | undefined {
  const p = n.pose;
  return p ? footprintCorners({ cx: p.x, cz: p.z, width: n.caps.w, depth: n.caps.d, rotationY: p.rotationY }) : undefined;
}
const gapOf = (a: N, b: N): number => {
  const ra = rectOf(a), rb = rectOf(b);
  return ra && rb ? polygonDistance(ra, rb) : Infinity;
};
const centreDist = (a: N, b: N): number => (a.pose && b.pose ? Math.hypot(a.pose.x - b.pose.x, a.pose.z - b.pose.z) : Infinity);
const faceOf = (p: Pose2): Vec2 => [Math.sin(p.rotationY), Math.cos(p.rotationY)];
const frontOf = (n: N): Vec2 => {
  const p = n.pose!, f = faceOf(p);
  return [p.x + (f[0] * n.caps.d) / 2, p.z + (f[1] * n.caps.d) / 2];
};
/** FQ viewAngle: seat front-edge centre -> screen front, angle to the seat's facing (deg), and that distance. */
function viewOf(seat: N, focal: N): { off: number; distance: number } | undefined {
  if (!seat.pose || !focal.pose) return undefined;
  const front = frontOf(seat), screen = frontOf(focal), to: Vec2 = [screen[0] - front[0], screen[1] - front[1]];
  const distance = Math.hypot(to[0], to[1]), f = faceOf(seat.pose);
  const off = deg(Math.acos(Math.max(-1, Math.min(1, (to[0] * f[0] + to[1] * f[1]) / (distance || 1)))));
  return { off, distance };
}
/** FQ `towards(anchor, screenOf(f))`: angle between the anchor's facing and centre -> screen front (deg). */
function towardsOf(seat: N, focal: N): number | undefined {
  if (!seat.pose || !focal.pose) return undefined;
  const s = frontOf(focal), f = faceOf(seat.pose), to: Vec2 = [s[0] - seat.pose.x, s[1] - seat.pose.z];
  const len = Math.hypot(to[0], to[1]) || 1;
  return deg(Math.acos(Math.max(-1, Math.min(1, (to[0] * f[0] + to[1] * f[1]) / len))));
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------------------------------------------------------------

/** Evidence code of each referencing field of a kept relation. */
function referenceCodes(r: LayoutRelation): [string, EvidenceCode][] {
  const out: [string, EvidenceCode][] = [];
  if (r.facing) out.push([r.facing, 'LLM_FACING']);
  if (r.beside) out.push([r.beside.itemId, 'LLM_BESIDE']);
  for (const id of r.under ?? []) out.push([id, 'LLM_UNDER']);
  if (r.onSurface) out.push([r.onSurface, 'LLM_ON_SURFACE']);
  // `above` (a lamp over a table) has no own code; it is a centred-on-item relation.
  if (r.above) out.push([r.above, 'LLM_CENTERED_ITEM']);
  if (r.centeredOn?.type === 'item') out.push([r.centeredOn.itemId, 'LLM_CENTERED_ITEM']);
  return out;
}

class Links {
  private readonly adj = new Map<string, Map<string, Set<EvidenceCode>>>();
  readonly zone = new Map<string, string>();
  readonly against = new Set<string>();
  constructor(relations: readonly LayoutRelation[], known: ReadonlySet<string>) {
    const sorted = [...relations].sort((a, b) => lexical(a.item, b.item) || lexical(stableJSON(a), stableJSON(b)));
    for (const r of sorted) {
      if (!known.has(r.item)) continue;
      if (r.zone !== undefined && !this.zone.has(r.item)) this.zone.set(r.item, r.zone);
      if (r.against) this.against.add(r.item);
      // Same reference set as groups.ts (itemReferences), with a code per field.
      const refs = new Set(itemReferences(r));
      for (const [id, code] of referenceCodes(r)) if (refs.has(id)) this.link(r.item, id, code);
    }
  }
  private link(a: string, b: string, code: EvidenceCode) {
    if (a === b) return;
    for (const [x, y] of [[a, b], [b, a]] as const) {
      const m = this.adj.get(x) ?? new Map<string, Set<EvidenceCode>>();
      m.set(y, (m.get(y) ?? new Set()).add(code));
      this.adj.set(x, m);
    }
  }
  neighbours(id: string): string[] { return [...(this.adj.get(id)?.keys() ?? [])].sort(lexical); }
  linked(a: string, b: string): boolean { return this.adj.get(a)?.has(b) ?? false; }
  codes(a: string, b: string): EvidenceCode[] { return [...(this.adj.get(a)?.get(b) ?? [])].sort(); }
  /** Directed: `a`'s own relation has `facing: b`, or `b`'s has `facing: a` (LLM facing either way). */
  facing(a: string, b: string): boolean { return this.codes(a, b).includes('LLM_FACING'); }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Groups under construction
// ---------------------------------------------------------------------------------------------------------------------------------

const LEGACY_TYPE: Readonly<Record<Exclude<GroupKind, 'reading'>, GroupType>> = { seating: 'seating', dining: 'dining', work: 'desk', sleeping: 'bed' };

interface PG {
  kind: GroupKind;
  anchor: N;
  members: Map<string, BoundMember>;
  focal?: { node: N; member: boolean; provenance: Provenance; evidence: EvidenceCode[] };
}
const legacyTypeOf = (g: PG): GroupType | undefined => (g.kind === 'reading' ? undefined : LEGACY_TYPE[g.kind]);
const bySize = (a: N, b: N) => (b.caps.area - a.caps.area > 1e-12 ? 1 : a.caps.area - b.caps.area > 1e-12 ? -1 : lexical(a.id, b.id));
const groupId = (kind: GroupKind, anchorIds: readonly string[]) => `g:${kind}:${fnv1a([...anchorIds].sort(lexical).join('|'))}`;

/** groups.ts roleIn, over graph nodes. */
function legacyRoleIn(type: GroupType, n: N): GroupRole | undefined {
  if (isRug(n)) return type === 'seating' || type === 'bed' || type === 'dining' ? 'rug' : undefined;
  if (isPendant(n) && n.caps.placedAnchor === 'CEILING') return type === 'dining' || type === 'seating' ? 'pendant' : undefined;
  if (!floorOf(n)) return undefined;
  switch (type) {
    case 'seating':
      if (supportClass(n) === 'coffee') return 'coffee';
      if (isSeatingMember(n)) return 'armchair';
      if (isFocalKind(n)) return 'focal';
      if (supportClass(n) === 'side') return 'side';
      return undefined;
    case 'dining':
    case 'desk':
      return isSeat(n) ? 'seat' : undefined;
    case 'bed':
      return supportClass(n) === 'bedside' ? 'nightstand' : undefined;
  }
}
const KIND_ROLES: Readonly<Record<GroupType, readonly GroupRole[]>> = {
  seating: ['coffee', 'armchair', 'rug', 'pendant'], dining: ['seat', 'pendant'], bed: ['nightstand', 'rug'], desk: ['seat'],
};
const ROLE_ORDER: Readonly<Record<GroupRole, number>> = { coffee: 1, nightstand: 1, seat: 1, focal: 2, armchair: 3, side: 4, rug: 5, pendant: 6 };

// ---------------------------------------------------------------------------------------------------------------------------------
// Kuhn-Munkres (rows <= cols), deterministic for a given input order
// ---------------------------------------------------------------------------------------------------------------------------------

function hungarian(cost: number[][]): number[] {
  const n = cost.length, m = cost[0]?.length ?? 0;
  const u = new Array<number>(n + 1).fill(0), v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0), way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(Infinity), used = new Array<boolean>(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
        if (cur < minv[j]!) { minv[j] = cur; way[j] = j0; }
        if (minv[j]! < delta) { delta = minv[j]!; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]!]! += delta; v[j]! -= delta; } else minv[j]! -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]!; p[j0] = p[j1]!; j0 = j1; } while (j0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]! > 0) out[p[j]! - 1] = j - 1;
  return out;
}

/** Seat capacity of a dining surface from its size (design 4.2). */
export function diningCapacity(w: number, d: number): number {
  const pitch = DS.dining.seatPitchM, L = Math.max(w, d), Wd = Math.min(w, d);
  const perLong = Math.max(1, Math.floor(L / pitch + 1e-9));
  const ends = Wd >= pitch - 1e-9 ? 1 : 0;
  return Math.min(MAX_DINING_CHAIRS, 2 * perLong + 2 * ends);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// bind
// ---------------------------------------------------------------------------------------------------------------------------------

export function bindGraph(args: BuildRelationGraphArgs, options: GraphOptions): Binding {
  const { intent } = args;
  const unresolved: Unresolved[] = [];
  const lost: LostProposal[] = [];
  const context = options.armchairBinding === 'context';
  const tvIntent = (intent.seatingIntent ?? 'tv') === 'tv';

  // ---- 1. nodes ------------------------------------------------------------------------------------------------------------------
  const baseline = new Map((args.baseline?.items ?? []).map((i) => [i.id, i]));
  const entities = [...args.entities].sort((a, b) => lexical(a.id, b.id));
  const byId = new Map<string, N>();
  for (const e of entities) {
    if (byId.has(e.id)) continue;
    const caps = capabilitiesOf(e, args.products);
    if (!caps) {
      unresolved.push({ code: 'UNPLACEABLE_ROLE', nodeIds: [e.id], candidates: [] });
      continue;
    }
    const cand = candidateRoles(caps);
    const entry = cand.confidence === 'registry' ? roleEntryOf(caps.slug) : undefined;
    const b = baseline.get(e.id);
    const pose: Pose2 | undefined = b ? { x: b.position.x, z: b.position.z, rotationY: b.rotationY } : undefined;
    const scope: NodeScope = e.id === intent.referenceId ? 'reference'
      : intent.lockedIds.has(e.id) ? 'locked'
        : intent.scopeIds.has(e.id) ? (intent.mode === 'targeted' ? 'targeted' : b ? 'moved' : 'new')
          : b ? 'locked' : 'new';
    const node: GraphNode = {
      id: e.id, slug: caps.slug, caps, candidates: [...cand.roles], confidence: cand.confidence,
      ...(cand.unknown ? { unknown: cand.unknown } : {}), scope, ...(pose ? { baselinePose: pose } : {}),
    };
    byId.set(e.id, { id: e.id, caps, cand, ...(entry ? { entry } : {}), ...(pose ? { pose } : {}), ...(e.parentItemId ? { parent: e.parentItemId } : {}), node });
  }
  const all = [...byId.values()];
  const links = new Links(args.relations, new Set(byId.keys()));
  const unitOf = (n: N) => (n.parent ? byId.get(n.parent) : undefined);
  /** FQ tvFocals: a FLOOR TV unit; any TV not standing on a TV unit. A TV on a unit resolves to the unit. */
  const isFocalNode = (n: N) => n.entry?.focalKind === 'tv'
    && (n.entry.supportClass === 'unit' ? floorOf(n) && !n.parent : unitOf(n)?.entry?.supportClass !== 'unit');

  // ---- 2. support -----------------------------------------------------------------------------------------------------------------
  const supports: BoundSupport[] = [];
  for (const n of all) {
    if (!n.caps.needsSupport && !n.parent) continue;
    const onSurface = args.relations.filter((r) => r.item === n.id && r.onSurface && byId.has(r.onSurface)).map((r) => r.onSurface!).sort(lexical)[0];
    const parent = n.parent && byId.has(n.parent) ? n.parent : undefined;
    if (onSurface && parent && onSurface !== parent) {
      supports.push({ guest: n.id, host: onSurface, provenance: 'llmRelation', evidence: ['LLM_ON_SURFACE'] });
      lost.push({ templateId: 'supportedBy:guest>host', source: n.id, target: parent, provenance: 'engine', evidence: ['PARENT'],
        winner: { templateId: 'supportedBy:guest>host', source: n.id, target: onSurface } });
    } else if (onSurface) supports.push({ guest: n.id, host: onSurface, provenance: 'llmRelation', evidence: ['LLM_ON_SURFACE'] });
    else if (parent) supports.push({ guest: n.id, host: parent, provenance: 'engine', evidence: ['PARENT'] });
    else {
      supports.push({ guest: n.id, host: 'room', provenance: 'engine', evidence: ['PARENT'] });
      unresolved.push({ code: 'NO_TARGET', nodeIds: [n.id], candidates: [], chosen: 'room' });
    }
  }

  // ---- 3. reading corners (context) --------------------------------------------------------------------------------------------------
  const livingRefs = all.filter((n) => floorOf(n) && (isSofa(n) || supportClass(n) === 'coffee'));
  const seatingish = all.filter((n) => isSeatingMember(n) || isSofa(n) || supportClass(n) === 'coffee');
  const claimed = new Set<string>();
  const reading: { seat: N; partners: BoundMember[] }[] = [];
  if (context) {
    for (const a of all.filter((n) => floorOf(n) && isArmchair(n) && has(n, 'readingSeat'))) {
      if (seatingish.some((o) => o !== a && links.linked(a.id, o.id))) continue;
      const zone = links.zone.get(a.id);
      const otherZones = seatingish.filter((o) => o !== a).map((o) => links.zone.get(o.id)).filter((z): z is string => z !== undefined);
      const zoneApart = zone !== undefined && otherZones.length > 0 && otherZones.every((z) => z !== zone);
      if (!a.pose && !zoneApart) continue;
      const nearest = Math.min(Infinity, ...livingRefs.map((o) => gapOf(a, o)));
      if (a.pose && !(nearest > DS.coffeeTable.armchairMetric.reachM + 1e-9)) continue;
      const free = (o: N) => !claimed.has(o.id) && o !== a;
      const lamps = all.filter((o) => free(o) && has(o, 'lighting') && o.caps.placedAnchor !== 'CEILING' && !o.parent
        && (links.linked(a.id, o.id) || centreDist(a, o) <= READING_LAMP_BIND_M + 1e-9))
        .sort((x, y) => Number(links.linked(a.id, y.id)) - Number(links.linked(a.id, x.id)) || centreDist(a, x) - centreDist(a, y) || lexical(x.id, y.id));
      const sides = all.filter((o) => free(o) && supportClass(o) === 'side'
        && (links.linked(a.id, o.id) || gapOf(a, o) <= READING_SIDE_BIND_M + 1e-9))
        .sort((x, y) => Number(links.linked(a.id, y.id)) - Number(links.linked(a.id, x.id)) || gapOf(a, x) - gapOf(a, y) || lexical(x.id, y.id));
      if (!lamps.length && !sides.length && !zoneApart) continue;
      const partners: BoundMember[] = [];
      const partner = (o: N, role: Role) => {
        claimed.add(o.id);
        const llm = links.linked(a.id, o.id);
        partners.push({ nodeId: o.id, role, provenance: llm ? 'llmRelation' : 'sceneContext', evidence: llm ? links.codes(o.id, a.id) : ['BASELINE_PROXIMITY'] });
      };
      if (lamps[0]) partner(lamps[0], 'lighting');
      if (sides[0]) partner(sides[0], 'supportSurface');
      claimed.add(a.id);
      reading.push({ seat: a, partners });
    }
  }
  const readingIds = new Set(reading.map((r) => r.seat.id));

  // ---- 4. anchors ---------------------------------------------------------------------------------------------------------------------
  const sofas = all.filter((n) => floorOf(n) && isSofa(n));
  const seatingAnchors = sofas.length ? sofas
    : all.filter((n) => floorOf(n) && isArmchair(n) && !readingIds.has(n.id)).sort(bySize).slice(0, 1);
  const anchorsOf: [GroupKind, N[]][] = [
    ['seating', seatingAnchors],
    ['dining', all.filter((n) => floorOf(n) && n.entry?.anchorOf === 'dining')],
    ['sleeping', all.filter((n) => floorOf(n) && n.caps.layoutKinds.includes('bed'))],
    ['work', all.filter((n) => floorOf(n) && n.entry?.anchorOf === 'work')],
  ];
  const groups: PG[] = anchorsOf.flatMap(([kind, anchors]) => anchors.map((anchor) => ({ kind, anchor, members: new Map<string, BoundMember>() })))
    .sort((a, b) => bySize(a.anchor, b.anchor));
  const readingGroups: PG[] = reading.map((r) => ({ kind: 'reading', anchor: r.seat, members: new Map(r.partners.map((m) => [m.nodeId, m])) }));
  const anchorIds = new Set([...groups, ...readingGroups].map((g) => g.anchor.id));
  const groupOf = new Map<string, PG>();
  for (const g of readingGroups) for (const id of g.members.keys()) groupOf.set(id, g);
  const seating = groups.filter((g) => g.kind === 'seating');
  const seatRole: Role = tvIntent ? 'viewerSeat' : 'conversationSeat';
  const pre = (g: PG, n: N, m: Omit<BoundMember, 'nodeId'>) => { g.members.set(n.id, { nodeId: n.id, ...m }); groupOf.set(n.id, g); };
  const skip = new Set<string>(claimed);

  // ---- 5. focals ------------------------------------------------------------------------------------------------------------------
  const focals = all.filter((n) => isFocalNode(n) && !anchorIds.has(n.id) && !claimed.has(n.id));
  let focalBinding: 'bound' | 'deferred' = 'bound';
  if (options.focalBinding === 'matching') {
    // Every focal-kind node is decided here (a FLOOR TV standing on a unit included: its focal identity is the unit), never by the port.
    for (const n of all) if (isFocalKind(n) || focals.includes(n)) skip.add(n.id);
    const scoreOf = (g: PG, f: N): { score: number; evidence: EvidenceCode[]; llm: boolean } | undefined => {
      const a = g.anchor, llm = links.linked(a.id, f.id);
      const d = centreDist(a, f);
      if (!llm && Number.isFinite(d) && d > FOCAL_SEARCH_M + 1e-9) return undefined;
      const evidence: EvidenceCode[] = llm ? links.codes(a.id, f.id) : [];
      let score = SCORE.role;
      evidence.push('ROLE_COMPATIBLE');
      if (llm) score += SCORE.llm;
      if (intent.seatingIntent === 'tv') { score += SCORE.intent; evidence.push('USER_INTENT_TV'); }
      const view = viewOf(a, f);
      if (view) { score += Math.round(W * (1 - Math.min(1, view.off / 180))); evidence.push('BASELINE_VIEW'); }
      return { score, evidence: [...new Set(evidence)].sort(), llm };
    };
    const anchorsSorted = [...seating].sort((a, b) => lexical(a.anchor.id, b.anchor.id));
    const fs = [...focals].sort((a, b) => lexical(a.id, b.id));
    const scores = anchorsSorted.map((g) => fs.map((f) => scoreOf(g, f)));
    let best: number[] = anchorsSorted.map(() => -1);
    if (anchorsSorted.length <= 6 && fs.length <= 6) {
      let bestTotal = -1;
      const cur: number[] = [];
      const used = new Set<number>();
      const dfs = (i: number, total: number) => {
        if (i === anchorsSorted.length) { if (total > bestTotal) { bestTotal = total; best = [...cur]; } return; }
        for (let j = 0; j < fs.length; j++) {
          const s = scores[i]![j];
          if (!s || used.has(j)) continue;
          used.add(j); cur.push(j); dfs(i + 1, total + s.score); cur.pop(); used.delete(j);
        }
        cur.push(-1); dfs(i + 1, total); cur.pop();
      };
      dfs(0, 0);
    } else {
      const pairs = anchorsSorted.flatMap((_, i) => fs.map((__, j) => ({ i, j, s: scores[i]![j] }))).filter((p) => p.s)
        .sort((x, y) => y.s!.score - x.s!.score || x.i - y.i || x.j - y.j);
      const ui = new Set<number>(), uj = new Set<number>();
      for (const p of pairs) if (!ui.has(p.i) && !uj.has(p.j)) { ui.add(p.i); uj.add(p.j); best[p.i] = p.j; }
    }
    anchorsSorted.forEach((g, i) => {
      let j = best[i]!;
      if (j < 0) return;
      // FOCAL_TIE: another focal this anchor sees within 5 deg and 0.1 m (or an exact score tie without poses), no LLM distinction.
      const s = scores[i]![j]!;
      if (!s.llm) {
        const vj = viewOf(g.anchor, fs[j]!);
        const tied = fs.map((f, k) => ({ f, k, sk: scores[i]![k] })).filter(({ f, k, sk }) => {
          if (k === j || !sk || sk.llm) return false;
          const vk = viewOf(g.anchor, f);
          return vj && vk ? Math.abs(vj.off - vk.off) <= FOCAL_TIE_DEG + 1e-9 && Math.abs(vj.distance - vk.distance) <= FOCAL_TIE_M + 1e-9 : sk.score === s.score;
        });
        if (tied.length) {
          const set = [j, ...tied.map((t) => t.k)].sort((x, y) => x - y);
          const lex = set.find((k) => k === j || !best.includes(k)) ?? j;
          if (lex !== j) { best[i] = lex; j = lex; }
          unresolved.push({ code: 'FOCAL_TIE', nodeIds: [g.anchor.id], candidates: set.map((k) => fs[k]!.id), chosen: fs[j]!.id });
        }
      }
      const f = fs[j]!, sc = scores[i]![j]!;
      g.focal = { node: f, member: true, provenance: sc.llm ? 'llmRelation' : 'template', evidence: sc.evidence };
      pre(g, f, { role: 'focal', legacyRole: 'focal', provenance: g.focal.provenance, evidence: sc.evidence });
    });
    // Unmatched anchors share their best focal (non-primary, no membership): an L-shaped second sofa still watches the TV.
    anchorsSorted.forEach((g, i) => {
      if (g.focal) return;
      const k = fs.map((_, j) => j).filter((j) => scores[i]![j]).sort((x, y) => scores[i]![y]!.score - scores[i]![x]!.score || x - y)[0];
      if (k !== undefined) g.focal = { node: fs[k]!, member: false, provenance: 'template', evidence: scores[i]![k]!.evidence };
      // An explicit LLM facing that lost (its focal went to a better-supported group) is kept for audit.
      for (const [j, f] of fs.entries()) {
        const s = scores[i]![j];
        if (s?.llm && g.focal?.node !== f) {
          const winner = seating.find((o) => o.focal?.member && o.focal.node === f);
          lost.push({ templateId: tvIntent ? 'faces:viewer>focal' : 'faces:anchor>focal.conv', source: g.anchor.id, target: f.id,
            provenance: 'llmRelation', evidence: s.evidence,
            ...(winner ? { winner: { templateId: tvIntent ? 'faces:viewer>focal' : 'faces:anchor>focal.conv', source: winner.anchor.id, target: f.id } } : {}) });
        }
      }
    });
  }

  // ---- 6. seats -> tables (capacity) --------------------------------------------------------------------------------------------------
  const tables = groups.filter((g) => g.kind === 'dining' || g.kind === 'work').sort((a, b) => lexical(a.anchor.id, b.anchor.id));
  const seats = all.filter((n) => floorOf(n) && isSeat(n) && !anchorIds.has(n.id) && !claimed.has(n.id) && (has(n, 'diningSeat') || has(n, 'workSeat') || n.cand.confidence === 'registry'));
  const recorded = new Set<string>();
  if (options.seatBinding === 'capacity') {
    for (const s of seats) skip.add(s.id);
    // Explicit evidence: direct links, then links through seats (fixpoint, lexical order).
    const llmOf = new Map<string, Map<string, Set<EvidenceCode>>>(seats.map((s) => [s.id, new Map()]));
    for (const s of seats) for (const t of tables) if (links.linked(s.id, t.anchor.id)) llmOf.get(s.id)!.set(t.anchor.id, new Set(links.codes(s.id, t.anchor.id)));
    for (let changed = true; changed;) {
      changed = false;
      for (const s of seats) for (const o of links.neighbours(s.id)) {
        const via = llmOf.get(o);
        if (!via) continue;
        for (const t of via.keys()) {
          const mine = llmOf.get(s.id)!;
          if (!mine.has(t)) { mine.set(t, new Set(['LLM_BESIDE'])); changed = true; }
        }
      }
    }
    const zoneOf = (id: string) => links.zone.get(id);
    type Cell = { score: number; evidence: EvidenceCode[]; provenance: Provenance } | undefined;
    const cell = (s: N, t: PG): Cell => {
      const evidence: EvidenceCode[] = [];
      let score = 0;
      let provenance: Provenance = 'template';
      const user = intent.referenceId === t.anchor.id && (s.node.scope === 'targeted' || s.node.scope === 'moved' || s.node.scope === 'new');
      if (user) { score += SCORE.user; evidence.push('USER_REFERENCE'); provenance = 'user'; }
      const llm = llmOf.get(s.id)!.get(t.anchor.id);
      if (llm) { score += SCORE.llm; evidence.push(...llm); if (!user) provenance = 'llmRelation'; }
      const z = zoneOf(s.id);
      if (z !== undefined && z === zoneOf(t.anchor.id)) { score += SCORE.zone; evidence.push('LLM_ZONE'); }
      const want: Role = t.kind === 'dining' ? 'diningSeat' : 'workSeat';
      if (!s.entry?.barStool) {
        if (s.cand.roles[0] === want) { score += SCORE.role; evidence.push('ROLE_COMPATIBLE'); }
        else if (has(s, want)) { score += SCORE.secondary; evidence.push('ROLE_SECONDARY'); }
      }
      if (score < SCORE.secondary && !user && !llm) return undefined;
      const gap = gapOf(s, t.anchor);
      if (Number.isFinite(gap)) { score += Math.round(W / (1 + gap)); evidence.push('BASELINE_PROXIMITY'); }
      return { score, evidence: [...new Set(evidence)].sort(), provenance };
    };
    const slots = tables.flatMap((t) => {
      const cap = t.kind === 'work' ? DESK_SEATS : diningCapacity(t.anchor.caps.w, t.anchor.caps.d);
      return Array.from({ length: cap }, () => t);
    });
    const cells = seats.map((s) => tables.map((t) => cell(s, t)));
    const tIndex = new Map(tables.map((t, i) => [t, i]));
    if (seats.length && slots.length) {
      const maxScore = Math.max(0, ...cells.flat().map((c) => c?.score ?? 0));
      const BIG = 1e14, PAD = maxScore + 1;
      const cols = Math.max(slots.length, seats.length);
      const cost = seats.map((_, i) => Array.from({ length: cols }, (__, j) => {
        if (j >= slots.length) return PAD;
        const c = cells[i]![tIndex.get(slots[j]!)!];
        return c ? maxScore - c.score : BIG;
      }));
      const assign = hungarian(cost);
      seats.forEach((s, i) => {
        const j = assign[i]!;
        const t = j >= 0 && j < slots.length ? slots[j]! : undefined;
        const c = t ? cells[i]![tIndex.get(t)!] : undefined;
        if (t && c) {
          const role: Role = t.kind === 'dining' ? (has(s, 'diningSeat') ? 'diningSeat' : has(s, 'workSeat') ? 'workSeat' : s.cand.roles[0]!)
            : has(s, 'workSeat') ? 'workSeat' : has(s, 'diningSeat') ? 'diningSeat' : s.cand.roles[0]!;
          pre(t, s, { role, legacyRole: 'seat', provenance: c.provenance, evidence: [...c.evidence, 'CAPACITY' as const].sort() });
          const top = cells[i]!.filter(Boolean).map((x) => x!.score);
          const ties = tables.filter((_, k) => cells[i]![k]?.score === c.score);
          if (ties.length > 1 && top.filter((x) => x === c.score).length > 1)
            unresolved.push({ code: 'ROLE_AMBIGUOUS', nodeIds: [s.id], candidates: ties.map((x) => x.anchor.id), chosen: t.anchor.id });
          // Explicit proposals that lost this seat's slot.
          for (const [k, other] of tables.entries()) {
            const oc = cells[i]![k];
            if (other === t || !oc || (oc.provenance !== 'user' && oc.provenance !== 'llmRelation')) continue;
            const tpl = (g: PG) => (g.kind === 'dining' ? 'faces:diningSeat>table' : 'faces:workSeat>desk');
            lost.push({ templateId: tpl(other), source: s.id, target: other.anchor.id, provenance: oc.provenance, evidence: oc.evidence,
              winner: { templateId: tpl(t), source: s.id, target: t.anchor.id } });
          }
        } else {
          const compatible = tables.filter((_, k) => cells[i]![k]).map((x) => x.anchor.id);
          if (s.entry?.barStool && !compatible.length) return;
          unresolved.push({ code: compatible.length ? 'CAPACITY_EXCEEDED' : 'NO_TARGET', nodeIds: [s.id], candidates: compatible });
          recorded.add(s.id);
        }
      });
    } else {
      for (const s of seats) {
        if (s.entry?.barStool) continue;
        unresolved.push({ code: 'NO_TARGET', nodeIds: [s.id], candidates: [] });
        recorded.add(s.id);
      }
    }
  }

  // ---- 7a. coffee by nearest anchor at baseline (context) -----------------------------------------------------------------------------
  const coffees = all.filter((n) => floorOf(n) && supportClass(n) === 'coffee' && !anchorIds.has(n.id) && !claimed.has(n.id));
  if (context) {
    for (const c of coffees) {
      if (!c.pose || links.neighbours(c.id).length) continue;
      const free = seating.filter((g) => ![...g.members.values()].some((m) => m.legacyRole === 'coffee') && g.anchor.pose);
      if (!free.length) continue;
      const g = [...free].sort((a, b) => gapOf(c, a.anchor) - gapOf(c, b.anchor) || bySize(a.anchor, b.anchor))[0]!;
      pre(g, c, { role: 'supportSurface', legacyRole: 'coffee', provenance: 'sceneContext', evidence: ['BASELINE_PROXIMITY', 'ROLE_COMPATIBLE'] });
    }
    // Rugs, nightstands with poses and no LLM link are decided after the port (they need the full member sets).
    for (const n of all) {
      if (n.pose && !links.neighbours(n.id).length && (isRug(n) || supportClass(n) === 'bedside')) skip.add(n.id);
    }
  }

  // ---- 7b. legacy port (groups.ts detectGroups) for every node not decided above ------------------------------------------------------
  const portGroups = groups;
  const free = all.filter((n) => !anchorIds.has(n.id) && !skip.has(n.id) && !groupOf.has(n.id));
  const count = (g: PG, role: GroupRole) => [...g.members.values()].filter((m) => m.legacyRole === role).length;
  const capacity = (g: PG, role: GroupRole): number => role === 'nightstand' ? BED_NIGHTSTANDS
    : role === 'seat' ? (g.kind === 'work' ? DESK_SEATS : Infinity) : role === 'armchair' ? Infinity : 1;
  const graphRoleOf = (g: PG, n: N, role: GroupRole): Role => {
    switch (role) {
      case 'armchair': return has(n, seatRole) ? seatRole : n.cand.roles[0]!;
      case 'coffee': case 'side': case 'nightstand': return 'supportSurface';
      case 'focal': return 'focal';
      case 'rug': return has(n, 'floorCovering') ? 'floorCovering' : n.cand.roles[0]!;
      case 'pendant': return 'lighting';
      case 'seat': {
        const order: Role[] = g.kind === 'work' ? ['workSeat', 'diningSeat'] : ['diningSeat', 'workSeat'];
        return order.find((r) => has(n, r)) ?? n.cand.roles[0]!;
      }
    }
  };
  const join = (g: PG, n: N, role: GroupRole, provenance: Provenance, evidence: EvidenceCode[]) =>
    pre(g, n, { role: graphRoleOf(g, n, role), legacyRole: role, provenance, evidence });
  const edgePasses = (firstPass: number) => {
    for (let pass = firstPass, changed = true; changed; pass++) {
      changed = false;
      const joined = new Map(groupOf);
      for (const d of free) {
        if (groupOf.has(d.id)) continue;
        const linked = links.neighbours(d.id);
        const cands = portGroups.filter((g) => {
          const t = legacyTypeOf(g)!;
          return (pass === 0 ? linked.includes(g.anchor.id) : linked.some((id) => joined.get(id) === g)) && legacyRoleIn(t, d) !== undefined;
        });
        const g = cands[0];
        if (!g) continue;
        const via = pass === 0 ? g.anchor.id : linked.find((id) => joined.get(id) === g)!;
        join(g, d, legacyRoleIn(legacyTypeOf(g)!, d)!, 'llmRelation', links.codes(d.id, via));
        changed = true;
      }
      if (pass === 0) changed = true;
    }
  };
  edgePasses(0);
  const kindOrder = (d: N) => Math.min(99, ...(['seating', 'dining', 'bed', 'desk'] as const).map((t) => {
    const role = legacyRoleIn(t, d);
    return role === undefined ? 99 : ROLE_ORDER[role];
  }));
  for (const d of [...free].sort((a, b) => kindOrder(a) - kindOrder(b) || lexical(a.id, b.id))) {
    if (groupOf.has(d.id)) continue;
    let opts = portGroups.filter((g) => {
      const t = legacyTypeOf(g)!, role = legacyRoleIn(t, d);
      return role !== undefined && KIND_ROLES[t].includes(role) && !(role === 'seat' && d.entry?.barStool)
        && (role !== 'rug' || isKindRug(d)) && count(g, role) < capacity(g, role);
    });
    if (isSeat(d) && isTaskChair(d)) opts = [...opts.filter((g) => g.kind === 'work'), ...opts.filter((g) => g.kind !== 'work')];
    if (isPendant(d)) opts = [...opts.filter((g) => g.kind === 'dining'), ...opts.filter((g) => g.kind === 'seating' && count(g, 'coffee') > 0)];
    const linked = links.neighbours(d.id);
    const near = (g: PG) => linked.includes(g.anchor.id) || linked.some((id) => groupOf.get(id) === g);
    opts = [...opts.filter(near), ...opts.filter((g) => !near(g))];
    const g = opts[0];
    if (g) join(g, d, legacyRoleIn(legacyTypeOf(g)!, d)!, 'engine', ['LEGACY_DEFAULT']);
  }
  edgePasses(1);

  // ---- 8. post-port context members ---------------------------------------------------------------------------------------------------
  if (context) {
    const seatsOfGroup = (g: PG) => [g.anchor, ...[...g.members.values()].filter((m) => m.legacyRole === 'armchair').map((m) => byId.get(m.nodeId)!)];
    // Side tables: within wall.seatEndClearM of a seat of a seating group.
    for (const s of all.filter((n) => floorOf(n) && supportClass(n) === 'side' && !groupOf.has(n.id) && !anchorIds.has(n.id) && n.pose)) {
      const best = seating.flatMap((g) => seatsOfGroup(g).map((seat) => ({ g, gap: gapOf(s, seat) })))
        .filter((x) => x.gap <= DS.wall.seatEndClearM + 1e-9).sort((a, b) => a.gap - b.gap || lexical(a.g.anchor.id, b.g.anchor.id))[0];
      if (best) join(best.g, s, 'side', 'sceneContext', ['BASELINE_PROXIMITY']);
    }
    // Rugs: the group whose pieces the rug covers most (design 4.1 step 8).
    for (const r of all.filter((n) => isRug(n) && skip.has(n.id) && !groupOf.has(n.id))) {
      const rr = rectOf(r)!;
      const covered = groups.filter((g) => legacyRoleIn(legacyTypeOf(g)!, r) === 'rug' && count(g, 'rug') < 1).map((g) => ({
        g, area: [g.anchor, ...[...g.members.keys()].map((id) => byId.get(id)!)].filter((p) => !isRug(p) && p.pose && floorOf(p))
          .reduce((sum, p) => sum + convexIntersectionArea(rectOf(p)!, rr), 0),
      })).filter((x) => x.area > 1e-9).sort((a, b) => b.area - a.area || bySize(a.g.anchor, b.g.anchor));
      const top = covered[0];
      if (!top) continue;
      const shared = covered.filter((x) => x !== top && x.area >= top.area * (1 - SHARED_RUG_SHARE) - 1e-12);
      let g = top.g;
      if (shared.length) {
        g = [top, ...shared].map((x) => x.g).sort((a, b) => bySize(a.anchor, b.anchor))[0]!;
        unresolved.push({ code: 'SHARED_RUG', nodeIds: [r.id], candidates: [top, ...shared].map((x) => groupId(x.g.kind, [x.g.anchor.id])).sort(lexical), chosen: groupId(g.kind, [g.anchor.id]) });
      }
      join(g, r, 'rug', 'sceneContext', ['BASELINE_COVERAGE']);
    }
    // Nightstands: nearest bed with a free slot.
    for (const k of all.filter((n) => supportClass(n) === 'bedside' && skip.has(n.id) && !groupOf.has(n.id) && floorOf(n))) {
      const beds = groups.filter((g) => g.kind === 'sleeping' && count(g, 'nightstand') < BED_NIGHTSTANDS && g.anchor.pose)
        .sort((a, b) => gapOf(k, a.anchor) - gapOf(k, b.anchor) || bySize(a.anchor, b.anchor));
      if (beds[0]) join(beds[0], k, 'nightstand', 'sceneContext', ['BASELINE_PROXIMITY']);
    }
    // Work zone: a lamp on a desk; a bookcase linked to / near a desk.
    for (const desk of groups.filter((g) => g.kind === 'work')) {
      for (const s of supports.filter((x) => x.host === desk.anchor.id)) {
        const n = byId.get(s.guest)!;
        if (has(n, 'lighting') && !groupOf.has(n.id)) pre(desk, n, { role: 'lighting', provenance: s.provenance, evidence: s.evidence });
      }
      for (const n of all.filter((o) => has(o, 'storage') && o.cand.roles[0] === 'storage' && floorOf(o) && !groupOf.has(o.id) && !anchorIds.has(o.id))) {
        const llm = links.linked(n.id, desk.anchor.id) || (links.zone.get(n.id) !== undefined && links.zone.get(n.id) === links.zone.get(desk.anchor.id));
        if (llm) pre(desk, n, { role: 'storage', provenance: 'llmRelation', evidence: links.linked(n.id, desk.anchor.id) ? links.codes(n.id, desk.anchor.id) : ['LLM_ZONE'] });
        else if (gapOf(n, desk.anchor) <= WORK_STORAGE_BIND_M + 1e-9) pre(desk, n, { role: 'storage', provenance: 'sceneContext', evidence: ['BASELINE_PROXIMITY'] });
      }
    }
  }

  // ---- 5b. focals in legacy mode: edge member, else best view at baseline, else deferred -------------------------------------------
  if (options.focalBinding === 'legacyBestView') {
    for (const g of seating) {
      const member = [...g.members.values()].find((m) => m.legacyRole === 'focal');
      if (member) { g.focal = { node: byId.get(member.nodeId)!, member: true, provenance: member.provenance, evidence: member.evidence }; continue; }
      if (!focals.length) continue;
      if (!g.anchor.pose || focals.some((f) => !f.pose)) { focalBinding = 'deferred'; continue; }
      const best = focals.filter((f) => centreDist(g.anchor, f) <= FOCAL_SEARCH_M + 1e-6)
        .map((f) => ({ f, a: towardsOf(g.anchor, f)! })).sort((x, y) => x.a - y.a || lexical(x.f.id, y.f.id))[0];
      if (best) g.focal = { node: best.f, member: false, provenance: 'sceneContext', evidence: ['BASELINE_VIEW'] };
    }
  }

  // ---- 9. unresolved for supports that need a target ----------------------------------------------------------------------------------
  for (const n of all) {
    if (groupOf.has(n.id) || anchorIds.has(n.id) || recorded.has(n.id) || !floorOf(n)) continue;
    const kind = supportClass(n) === 'coffee' ? 'seating' : supportClass(n) === 'bedside' ? 'sleeping'
      : isSeat(n) && !n.entry?.barStool && (has(n, 'diningSeat') || has(n, 'workSeat')) ? 'table' : undefined;
    if (!kind) continue;
    const cands = groups.filter((g) => (kind === 'table' ? g.kind === 'dining' || g.kind === 'work' : g.kind === kind)).map((g) => g.anchor.id).sort(lexical);
    unresolved.push({ code: cands.length ? 'CAPACITY_EXCEEDED' : 'NO_TARGET', nodeIds: [n.id], candidates: cands });
  }

  // ---- output ------------------------------------------------------------------------------------------------------------------------
  const anchorRoleOf = (g: PG): Role => {
    const want: Role = g.kind === 'seating' ? seatRole : g.kind === 'reading' ? 'readingSeat' : g.kind === 'dining' ? 'diningSurface'
      : g.kind === 'work' ? 'workSurface' : 'sleepingSurface';
    return has(g.anchor, want) ? want : g.anchor.cand.roles[0]!;
  };
  const memberOrder = (m: BoundMember) => (m.legacyRole ? ROLE_ORDER[m.legacyRole] : 7);
  const outGroups: BoundGroup[] = [...groups, ...readingGroups].map((g) => ({
    id: groupId(g.kind, [g.anchor.id]),
    kind: g.kind,
    anchorIds: [g.anchor.id],
    anchorRole: anchorRoleOf(g),
    members: [...g.members.values()].sort((a, b) => memberOrder(a) - memberOrder(b) || lexical(a.nodeId, b.nodeId)),
    ...(g.focal ? { focalId: g.focal.node.id, focalMember: g.focal.member, focalProvenance: g.focal.provenance, focalEvidence: g.focal.evidence } : {}),
    area: g.anchor.caps.area,
  })).sort((a, b) => (b.area - a.area > 1e-12 ? 1 : a.area - b.area > 1e-12 ? -1 : lexical(a.anchorIds[0]!, b.anchorIds[0]!)));

  const gid = new Map<string, BoundGroup>();
  for (const g of outGroups) { for (const id of g.anchorIds) gid.set(id, g); for (const m of g.members) gid.set(m.nodeId, g); }
  const roles: RoleAssignment[] = all.map((n) => {
    const g = gid.get(n.id);
    if (g?.anchorIds.includes(n.id)) return { nodeId: n.id, role: g.anchorRole, groupId: g.id, provenance: 'template', confidence: n.cand.confidence, evidence: ['ROLE_COMPATIBLE'] };
    const m = g?.members.find((x) => x.nodeId === n.id);
    if (g && m) return { nodeId: n.id, role: m.role, groupId: g.id, provenance: m.provenance, confidence: n.cand.confidence, evidence: [...m.evidence] };
    // Ungrouped: a TV unit nobody binds stays storage; a TV on a unit keeps the focal role (its focal identity is the unit).
    const role: Role = n.cand.roles[0] === 'focal' && n.entry?.supportClass === 'unit' ? (n.cand.roles.find((r) => r !== 'focal') ?? 'focal') : n.cand.roles[0] ?? 'unknown';
    const evidence: EvidenceCode[] = n.parent && role === 'focal' ? ['PARENT'] : role === 'unknown' ? [] : ['ROLE_COMPATIBLE'];
    return { nodeId: n.id, role, provenance: n.parent && role === 'focal' ? 'engine' : 'template', confidence: n.cand.confidence, evidence };
  });

  const references = intent.referenceId && byId.has(intent.referenceId)
    ? all.filter((n) => n.id !== intent.referenceId && intent.scopeIds.has(n.id) && !intent.lockedIds.has(n.id)).map((n) => ({ source: n.id, target: intent.referenceId! }))
    : [];

  return {
    nodes: all.map((n) => n.node),
    roles,
    groups: outGroups,
    supports,
    lost,
    references,
    unresolved,
    focalBinding,
  };
}

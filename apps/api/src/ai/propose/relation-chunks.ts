import { groupTypesOf, type GroupType } from '@keyif/scene-engine';
import type { DropCode, RelationAlias } from './stages/relations';
import { CATEGORY_TREE } from './vocabulary';

/**
 * AI-17b (spec "AI-17b: relations chunks" + rev 2): above `CHUNK_MAX_ITEMS` A5 items, the relations stage is split into at most
 * `MAX_CHUNKS` parallel requests of at most `CHUNK_MAX_ITEMS` items each. Up to the threshold the single request is unchanged.
 */
export const CHUNK_MAX_ITEMS = 20;
export const MAX_CHUNKS = 4;

export type RelationCluster = 'living' | 'dining' | 'sleeping' | 'work' | 'kitchen';

/** The scene-engine group type a cluster stands for (the kitchen has none). */
const CLUSTER_OF_GROUP: Readonly<Record<GroupType, RelationCluster>> = { seating: 'living', dining: 'dining', bed: 'sleeping', desk: 'work' };

/**
 * API supplement to `groupTypesOf` (rev 2 required change 2): categories that belong with a group in a room but are no member of a
 * scene-engine group. `kitaplik` joins the work cluster only when a desk is planned (`WORK_IF_DESK`).
 */
const SUPPLEMENT: Readonly<Record<string, RelationCluster>> = {
  'yatak-basligi': 'sleeping', gardirop: 'sleeping', sifonyer: 'sleeping', 'makyaj-masasi': 'sleeping',
  'bar-arabasi': 'living',
  ...Object.fromEntries(Object.entries(CATEGORY_TREE)
    .filter(([, [parent]]) => parent === 'beyaz-esya' || parent === 'mutfak')
    .map(([slug]) => [slug, 'kitchen' as const])),
};
const WORK_IF_DESK = new Set(['kitaplik']);

/**
 * Categories deliberately outside every cluster (lighting, decor, storage, electronics, ...): packed one slot at a time after the
 * clusters. A new `CATEGORY_TREE` leaf must be added here or gain a cluster (coverage test). `set` (a seating set) is not a single
 * item the layout knows, so it is not clustered either.
 */
export const UNCLUSTERED_SLUGS: ReadonlySet<string> = new Set([
  'set', 'duvar-rafi', 'vitrin', 'ayakkabilik-portmanto', 'konsol-dresuar', 'dolap',
  'plafonyer', 'spot', 'ray-spot', 'panel-armatur', 'lambader', 'masa-lambasi', 'duvar-aplik', 'led-serit',
  'perde', 'stor', 'ayna', 'tablo', 'bitki', 'vazo-obje', 'duvar-saati', 'kutu-sepet',
  'monitor', 'bilgisayar-yazici', 'ses-sistemi', 'guvenlik-dedektor',
  'klima', 'petek', 'kombi', 'termosifon', 'tavan-vantilatoru', 'vantilator',
  'lavabo-dolabi', 'aynali-dolap', 'klozet', 'dusakabin', 'kuvet', 'havlupan', 'batarya', 'lavabo',
  'yazi-tahtasi', 'bolme-paneli', 'bahce-mobilyasi', 'semsiye-tente', 'cocuk-mobilyasi',
  'kapi', 'pencere', 'kornis',
  // Surfaces never reach A5 (they are finishes); listed so the coverage test stays exhaustive.
  'boya', 'parke', 'fayans', 'duvar-kagidi',
]);

/** Whether a slug has a clustering rule (scene-engine group, supplement or conditional work member); for the coverage test. */
export const hasClusterRule = (slug: string): boolean => groupTypesOf(slug).length > 0 || slug in SUPPLEMENT || WORK_IF_DESK.has(slug);

export interface ChunkRow { alias: string; slotId: string; category: string }

export interface ChunkPlan {
  /** Aliases per request, each sorted by alias number; never empty. One chunk = the unchunked request. */
  chunks: string[][];
  /** Pair closures larger than the chunk maximum that had to be split at slot boundaries (rev 2 item 6; recorded in observe). */
  splitClosures: number;
  /** Chunks that ended above the maximum because nothing fitted even at `MAX_CHUNKS` (defensive; 0 in practice). */
  overfull: number;
}

const aliasNumber = (alias: string): number => Number(alias.slice(1));

interface Unit { slotId: string; rank: number; category: string; aliases: string[] }
type Role = 'seat' | 'focal' | 'rug' | 'anchor' | 'member' | 'other';
interface Block { units: Unit[]; size: number; rank: number }

/**
 * Groups the A5 rows into relations chunks (spec B1/B2 + rev 2 item 6). Pure and deterministic: the rows are first put into alias
 * order, so a shuffled input gives the same chunks. A slot never splits. Clusters (from `groupTypesOf` + `SUPPLEMENT`) stay whole
 * when they fit the target size; a larger cluster splits only between its pair closures (every seat with every TV and the rug
 * under them; table with chairs and its rug; bed with nightstands, headboard and its rug; desk with its chair). A closure larger
 * than `maxItems` is split at slot boundaries, seats and TVs first, then the rug (counted in `splitClosures`). Blocks go largest
 * first (tie: slot rank) into the emptiest chunk that can take them (tie: lowest index); `k` starts at `ceil(n / maxItems)` and
 * grows up to `MAX_CHUNKS` when a block does not fit. The unclustered slots follow in slot order the same way.
 */
export function planRelationChunks(input: readonly ChunkRow[], opts: { maxItems?: number } = {}): ChunkPlan {
  const maxItems = Math.max(1, opts.maxItems ?? CHUNK_MAX_ITEMS);
  const rows = [...input].sort((a, b) => aliasNumber(a.alias) - aliasNumber(b.alias) || (a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0));
  const n = rows.length;
  if (n <= maxItems) return { chunks: n > 0 ? [rows.map((r) => r.alias)] : [], splitClosures: 0, overfull: 0 };

  // Slots in the order of their first alias.
  const units: Unit[] = [];
  const unitOf = new Map<string, Unit>();
  for (const row of rows) {
    let unit = unitOf.get(row.slotId);
    if (!unit) { unit = { slotId: row.slotId, rank: units.length, category: row.category, aliases: [] }; units.push(unit); unitOf.set(row.slotId, unit); }
    unit.aliases.push(row.alias);
  }
  const planned = new Set(units.map((u) => u.category));
  const plannedType = (type: GroupType) => [...planned].some((c) => groupTypesOf(c).some((g) => g.type === type && g.role === 'anchor'));
  const hasDining = plannedType('dining');
  const hasDesk = plannedType('desk');
  const hasBed = plannedType('bed');
  const hasSeating = [...planned].some((c) => groupTypesOf(c).some((g) => g.type === 'seating' && (g.role === 'anchor' || g.role === 'armchair')));

  // Cluster and role of each slot (rugs last: they join the first present of living, dining, sleeping).
  const clusterOf = new Map<Unit, RelationCluster | null>();
  const roleOf = new Map<Unit, Role>();
  for (const unit of units) {
    const groups = groupTypesOf(unit.category);
    const role = (type: GroupType) => groups.find((g) => g.type === type)?.role;
    let cluster: RelationCluster | null = null;
    let r: Role = 'member';
    const seatRole = role('dining') === 'seat' || role('desk') === 'seat';
    if (groups.some((g) => g.role === 'rug')) { r = 'rug'; cluster = null; }
    else if (seatRole) {
      const order: GroupType[] = unit.category === 'calisma-koltugu' ? ['desk', 'dining'] : ['dining', 'desk'];
      const type = order.find((t) => (t === 'dining' ? hasDining : hasDesk));
      cluster = type ? CLUSTER_OF_GROUP[type] : null;
      r = 'seat';
    } else if (role('seating') === 'pendant') {
      cluster = hasDining ? 'dining' : hasSeating ? 'living' : null;
    } else if (groups.length > 0) {
      const g = groups[0]!;
      cluster = CLUSTER_OF_GROUP[g.type];
      // Review fix 7: the coffee table stays with the seats it serves (spec B2: `sehpa` belongs with the seating).
      r = g.role === 'anchor' ? (g.type === 'seating' ? 'seat' : 'anchor') : g.role === 'armchair' ? 'seat' : g.role === 'focal' ? 'focal'
        : g.role === 'nightstand' || g.role === 'coffee' ? 'anchor' : 'member';
    } else if (SUPPLEMENT[unit.category]) {
      cluster = SUPPLEMENT[unit.category]!;
      if (unit.category === 'yatak-basligi') r = 'anchor';
    } else if (WORK_IF_DESK.has(unit.category)) cluster = hasDesk ? 'work' : null;
    if (cluster === null && r !== 'rug') r = 'other';
    clusterOf.set(unit, cluster);
    roleOf.set(unit, r);
  }
  const present = (c: RelationCluster) => units.some((u) => clusterOf.get(u) === c && roleOf.get(u) !== 'rug');
  for (const unit of units.filter((u) => roleOf.get(u) === 'rug')) {
    const cluster = (['living', 'dining', 'sleeping'] as const).find((c) => present(c) && (c !== 'dining' || hasDining) && (c !== 'sleeping' || hasBed)) ?? null;
    clusterOf.set(unit, cluster);
    if (cluster === null) roleOf.set(unit, 'other');
  }

  const k0 = Math.min(MAX_CHUNKS, Math.ceil(n / maxItems));
  const target = Math.ceil(n / k0);
  let splitClosures = 0;
  const blocks: Block[] = [];
  const blockOf = (us: Unit[]): Block => ({ units: us, size: us.reduce((s, u) => s + u.aliases.length, 0), rank: Math.min(...us.map((u) => u.rank)) });
  for (const cluster of ['living', 'dining', 'sleeping', 'work', 'kitchen'] as const) {
    const members = units.filter((u) => clusterOf.get(u) === cluster);
    if (members.length === 0) continue;
    const whole = blockOf(members);
    if (whole.size <= target) { blocks.push(whole); continue; }
    // Pair closures: the paired roles (seats, TVs, the rug, the anchor) form one closure; every other member is its own block.
    const paired = members.filter((u) => roleOf.get(u) !== 'member');
    const rest = members.filter((u) => roleOf.get(u) === 'member');
    if (paired.length > 0) {
      const closure = blockOf(paired);
      if (closure.size <= maxItems) blocks.push(closure);
      else {
        splitClosures += 1;
        const order = (u: Unit) => (roleOf.get(u) === 'seat' || roleOf.get(u) === 'focal' ? 0 : roleOf.get(u) === 'rug' ? 1 : 2);
        let piece: Unit[] = [];
        let size = 0;
        for (const u of [...paired].sort((a, b) => order(a) - order(b) || a.rank - b.rank)) {
          if (size + u.aliases.length > maxItems && piece.length > 0) { blocks.push(blockOf(piece)); piece = []; size = 0; }
          piece.push(u);
          size += u.aliases.length;
        }
        if (piece.length > 0) blocks.push(blockOf(piece));
      }
    }
    for (const u of rest) blocks.push(blockOf([u]));
  }
  const loose = units.filter((u) => clusterOf.get(u) === null).map((u) => blockOf([u]));
  const ordered = [...blocks.sort((a, b) => b.size - a.size || a.rank - b.rank), ...loose.sort((a, b) => a.rank - b.rank)];

  const pack = (k: number): { chunks: Unit[][]; overfull: number } | null => {
    const chunks: Unit[][] = Array.from({ length: k }, () => []);
    const sizes = new Array<number>(k).fill(0);
    let overfull = 0;
    for (const block of ordered) {
      let best = -1;
      for (let i = 0; i < k; i++) if (sizes[i]! + block.size <= maxItems && (best < 0 || sizes[i]! < sizes[best]!)) best = i;
      if (best < 0) {
        if (k < MAX_CHUNKS) return null;
        best = sizes.indexOf(Math.min(...sizes));
        overfull += 1;
      }
      chunks[best]!.push(...block.units);
      sizes[best]! += block.size;
    }
    return { chunks, overfull };
  };
  let packed: { chunks: Unit[][]; overfull: number } | null = null;
  for (let k = k0; !packed; k++) packed = pack(k);
  const chunks = packed.chunks
    .map((us) => us.flatMap((u) => u.aliases).sort((a, b) => aliasNumber(a) - aliasNumber(b)))
    .filter((c) => c.length > 0);
  return { chunks, splitClosures, overfull: packed.overfull };
}

/** The dependency fields of an alias relation, as `dependenciesOf` reads them in the solver (`facing` is no dependency). */
function dependencyEdges(r: RelationAlias): { field: 'onSurface' | 'above' | 'beside' | 'under' | 'centeredOn'; to: string }[] {
  return [
    ...(r.onSurface ? [{ field: 'onSurface' as const, to: r.onSurface }] : []),
    ...(r.above ? [{ field: 'above' as const, to: r.above }] : []),
    ...(r.beside ? [{ field: 'beside' as const, to: r.beside.itemId }] : []),
    ...(r.under ?? []).map((to) => ({ field: 'under' as const, to })),
    ...(r.centeredOn?.type === 'item' ? [{ field: 'centeredOn' as const, to: r.centeredOn.itemId }] : []),
  ];
}

/**
 * AI-17b (rev 2 required change 1): two chunks cannot see each other's answers, so together they can form a dependency cycle the
 * solver would fail as `DEPENDENCY_CYCLE` (a beside b in one chunk, b beside a in the other). Before the solve, every strongly
 * connected component of the dependency graph that spans more than one chunk loses edges until it no longer does: each time the
 * cross-chunk edge whose item is in the highest chunk (tie: the higher alias, then field order) is removed (`under` loses only that
 * reference). The removals are reported as `CONFLICT` trims. Cycles inside one chunk are left as they are (as unchunked today).
 * Pure and deterministic; the input is not mutated.
 */
export function breakCrossChunkCycles(
  relations: readonly RelationAlias[], chunkOf: ReadonlyMap<string, number>,
): { relations: RelationAlias[]; trimmed: { item: string; fields: string[]; code: DropCode }[] } {
  const byItem = new Map(relations.map((r) => [r.item, structuredClone(r)]));
  const trimmed: { item: string; fields: string[]; code: DropCode }[] = [];
  // Review fix 4: position-only fields go first; `above`/`onSurface` decide the item's anchor and are removed last.
  const FIELD_ORDER = ['beside', 'centeredOn', 'under', 'above', 'onSurface'];
  for (;;) {
    const nodes = [...byItem.keys()].sort((a, b) => aliasNumber(a) - aliasNumber(b));
    const edges = new Map(nodes.map((id) => [id, dependencyEdges(byItem.get(id)!).filter((e) => byItem.has(e.to) && e.to !== id)]));
    // Tarjan's strongly connected components.
    let index = 0;
    const idx = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const on = new Set<string>();
    const sccs: string[][] = [];
    const visit = (v: string) => {
      idx.set(v, index); low.set(v, index); index += 1; stack.push(v); on.add(v);
      for (const e of edges.get(v)!) {
        if (!idx.has(e.to)) { visit(e.to); low.set(v, Math.min(low.get(v)!, low.get(e.to)!)); }
        else if (on.has(e.to)) low.set(v, Math.min(low.get(v)!, idx.get(e.to)!));
      }
      if (low.get(v) === idx.get(v)) {
        const scc: string[] = [];
        for (let w = stack.pop()!; ; w = stack.pop()!) { on.delete(w); scc.push(w); if (w === v) break; }
        sccs.push(scc);
      }
    };
    for (const v of nodes) if (!idx.has(v)) visit(v);
    let cut: { item: string; field: string; to: string } | null = null;
    for (const scc of sccs) {
      if (scc.length < 2 || new Set(scc.map((a) => chunkOf.get(a) ?? 0)).size < 2) continue;
      const members = new Set(scc);
      const candidates = scc.flatMap((item) => edges.get(item)!
        .filter((e) => members.has(e.to) && (chunkOf.get(item) ?? 0) !== (chunkOf.get(e.to) ?? 0))
        .map((e) => ({ item, field: e.field, to: e.to })));
      candidates.sort((a, b) => (chunkOf.get(b.item) ?? 0) - (chunkOf.get(a.item) ?? 0) || aliasNumber(b.item) - aliasNumber(a.item)
        || FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field) || aliasNumber(a.to) - aliasNumber(b.to));
      const pick = candidates[0];
      if (pick && (!cut || (chunkOf.get(pick.item) ?? 0) > (chunkOf.get(cut.item) ?? 0)
        || ((chunkOf.get(pick.item) ?? 0) === (chunkOf.get(cut.item) ?? 0) && aliasNumber(pick.item) > aliasNumber(cut.item)))) cut = pick;
    }
    if (!cut) break;
    const r = byItem.get(cut.item)! as Record<string, unknown> & RelationAlias;
    if (cut.field === 'under') {
      const rest = (r.under ?? []).filter((x) => x !== cut!.to);
      if (rest.length > 0) r.under = rest; else delete r.under;
    } else delete r[cut.field as 'onSurface'];
    trimmed.push({ item: cut.item, fields: [cut.field], code: 'CONFLICT' });
  }
  return { relations: relations.map((r) => byItem.get(r.item)!), trimmed };
}

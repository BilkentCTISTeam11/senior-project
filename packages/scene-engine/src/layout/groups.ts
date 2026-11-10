import type { AnchorType } from '@keyif/scene-schema';
import { productKind, type ProductDims } from '../validation';
import { BAR_STOOLS, layoutKinds } from './kinds';
import { itemReferences, type LayoutRelation } from './relations';

/**
 * AI-07 E9c (spec 5 E9c.1): functional groups. Pure detection from relation edges first, then from the kind tables (spec 3.1).
 * Shared by the solver's group defaults (`effective.ts`) and the `groupCohesion` metric (`quality.ts`), so both read one
 * definition (the metric is therefore diagnostic, S12).
 */
export type GroupType = 'seating' | 'dining' | 'bed' | 'desk';
export type GroupRole =
  'coffee' | 'armchair' | 'focal' | 'side' | 'rug' | 'pendant' | 'seat' | 'nightstand';

export interface GroupEntity {
  id: string;
  productId: string;
  anchor: AnchorType;
}
export interface GroupMember {
  id: string;
  role: GroupRole;
  /** Joined through a relation edge (model relation), not through the kind tables. */
  viaEdge: boolean;
}
export interface LayoutGroup {
  type: GroupType;
  anchor: string;
  members: GroupMember[];
}

const SOFAS = new Set(['kanepe', 'moduler-kanepe']);
const ARMCHAIRS = new Set(['koltuk', 'berjer']);
const SEATING_MEMBERS = new Set(['koltuk', 'berjer', 'puf', 'armut-koltuk']);
const DINING_TABLES = new Set(['yemek-masasi', 'toplanti-masasi']);
const DESKS = new Set(['calisma-masasi']);
const PENDANTS = new Set(['avize-sarkit']);
/** A desk takes one seat by the kind tables; any further seat needs an edge. */
const DESK_SEATS = 1;
const BED_NIGHTSTANDS = 2;

/** Order of the members of a group when they are placed after their anchor (spec E9c.3: the anchor, then its members). */
export const ROLE_ORDER: Readonly<Record<GroupRole, number>> = Object.freeze({
  coffee: 1,
  nightstand: 1,
  seat: 1,
  focal: 2,
  armchair: 3,
  side: 4,
  rug: 5,
  pendant: 6,
});

const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

interface Described {
  entity: GroupEntity;
  dims: ProductDims;
  slug: string;
  area: number;
  isSeat: boolean;
  isRug: boolean;
  /** The kind-table rug (`hali`, spec 3.1): only it takes a group's rug slot without an edge (review finding 2). */
  isKindRug: boolean;
  isFocal: boolean;
}

/** The role an item can take in a group of `type` (whether through an edge or the kind tables). */
function roleIn(type: GroupType, d: Described, isAnchor: boolean): GroupRole | undefined {
  if (isAnchor) return undefined;
  const floor = d.entity.anchor === 'FLOOR';
  if (d.isRug) return type === 'seating' || type === 'bed' || type === 'dining' ? 'rug' : undefined;
  if (PENDANTS.has(d.slug) && d.entity.anchor === 'CEILING')
    return type === 'dining' || type === 'seating' ? 'pendant' : undefined;
  if (!floor) return undefined;
  switch (type) {
    case 'seating':
      if (d.slug === 'sehpa') return 'coffee';
      // A second sofa takes a seat of the main sofa's group (the L or facing seat around its coffee table).
      if (SEATING_MEMBERS.has(d.slug) || SOFAS.has(d.slug)) return 'armchair';
      if (d.isFocal) return 'focal';
      if (d.slug === 'yan-sehpa') return 'side';
      return undefined;
    case 'dining':
    case 'desk':
      return d.isSeat ? 'seat' : undefined;
    case 'bed':
      return d.slug === 'komodin' ? 'nightstand' : undefined;
  }
}

/** Roles that join through the kind tables alone (no edge); the others (focal, side, a dining rug) need an edge, as does a bar stool's seat. */
const KIND_ROLES: Readonly<Record<GroupType, readonly GroupRole[]>> = Object.freeze({
  seating: ['coffee', 'armchair', 'rug', 'pendant'],
  dining: ['seat', 'pendant'],
  bed: ['nightstand', 'rug'],
  desk: ['seat'],
});

/**
 * Groups of a room (spec E9c.1). Anchors: the largest sofa (else the largest armchair), dining/meeting table, bed and desk. Members
 * come first from relation edges in either direction (an item referencing the anchor, the anchor referencing it, or an edge to
 * a member), then from the kind tables into the group whose anchor has the largest footprint among the compatible ones, then
 * the smaller id (S3); a desk chair prefers a desk, a pendant a dining table. An item is in at most one group. Deterministic and
 * independent of the order of `entities` and `relations`.
 */
export function detectGroups(
  entities: readonly GroupEntity[],
  products: ReadonlyMap<string, ProductDims>,
  relations: readonly LayoutRelation[],
): LayoutGroup[] {
  const described = new Map<string, Described>();
  for (const entity of [...entities].sort((a, b) => lexical(a.id, b.id))) {
    const dims = products.get(entity.productId);
    if (!dims || described.has(entity.id)) continue;
    const kinds = layoutKinds(dims, entity.anchor);
    described.set(entity.id, {
      entity,
      dims,
      slug: dims.categorySlug ?? '',
      area: dims.width * dims.depth,
      isSeat:
        kinds.includes('tuckingSeat') ||
        kinds.includes('solidSeat') ||
        (entity.anchor === 'FLOOR' && productKind(dims, 'FLOOR') === 'chair'),
      isRug: entity.anchor === 'FLOOR' && productKind(dims, 'FLOOR') === 'rug',
      isKindRug: entity.anchor === 'FLOOR' && kinds.includes('rug'),
      isFocal: kinds.includes('focal'),
    });
  }
  const all = [...described.values()];
  const floor = (d: Described) => d.entity.anchor === 'FLOOR';
  const bySize = (a: Described, b: Described) =>
    b.area - a.area > 1e-12 ? 1 : a.area - b.area > 1e-12 ? -1 : lexical(a.entity.id, b.entity.id);
  // Rearrange review (2026-11-10): one seating group per room, anchored by the largest sofa; every other sofa was an empty group
  // of its own and floated anywhere (a second sofa facing a wall). The others are its seats (`roleIn`).
  const sofas = all.filter((d) => floor(d) && SOFAS.has(d.slug)).sort(bySize);
  const seatingAnchors = sofas.length
    ? sofas.slice(0, 1)
    : all
        .filter((d) => floor(d) && ARMCHAIRS.has(d.slug))
        .sort(bySize)
        .slice(0, 1);
  const anchorsOf: Array<[GroupType, Described[]]> = [
    ['seating', seatingAnchors],
    ['dining', all.filter((d) => floor(d) && DINING_TABLES.has(d.slug))],
    ['bed', all.filter((d) => floor(d) && layoutKinds(d.dims, 'FLOOR').includes('bed'))],
    ['desk', all.filter((d) => floor(d) && DESKS.has(d.slug))],
  ];
  // Groups ranked by anchor footprint (largest first), then id: the order every tie is broken in.
  const groups = anchorsOf
    .flatMap(([type, anchors]) => anchors.map((d) => ({ type, anchor: d })))
    .sort((a, b) => bySize(a.anchor, b.anchor));
  const anchorIds = new Set(groups.map((g) => g.anchor.entity.id));
  const membersOf = new Map<string, GroupMember[]>(groups.map((g) => [g.anchor.entity.id, []]));
  const groupOfMember = new Map<string, (typeof groups)[number]>();

  // Undirected relation edges between known entities, sorted for determinism.
  const edges = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (a === b || !described.has(a) || !described.has(b)) return;
    edges.set(a, (edges.get(a) ?? new Set()).add(b));
    edges.set(b, (edges.get(b) ?? new Set()).add(a));
  };
  for (const r of relations) for (const id of itemReferences(r)) link(r.item, id);
  const neighbours = (id: string) => [...(edges.get(id) ?? [])].sort(lexical);

  const join = (
    group: (typeof groups)[number],
    d: Described,
    role: GroupRole,
    viaEdge: boolean,
  ) => {
    membersOf.get(group.anchor.entity.id)!.push({ id: d.entity.id, role, viaEdge });
    groupOfMember.set(d.entity.id, group);
  };
  const free = all.filter((d) => !anchorIds.has(d.entity.id));
  // 1. Edges to an anchor, then edges to a member (repeated until nothing joins).
  const edgePasses = (firstPass: number) => {
    for (let pass = firstPass, changed = true; changed; pass++) {
      changed = false;
      // Pass 0: direct edges to an anchor only; later passes: edges to members joined in an earlier pass.
      const joined = new Map(groupOfMember);
      for (const d of free) {
        if (groupOfMember.has(d.entity.id)) continue;
        const linked = neighbours(d.entity.id);
        const candidates = groups.filter(
          (g) =>
            (pass === 0
              ? linked.includes(g.anchor.entity.id)
              : linked.some((id) => joined.get(id) === g)) &&
            roleIn(g.type, d, false) !== undefined,
        );
        const group = candidates[0];
        if (!group) continue;
        join(group, d, roleIn(group.type, d, false)!, true);
        changed = true;
      }
      if (pass === 0) changed = true;
    }
  };
  edgePasses(0);
  // 2. The kind tables, with capacities, for items without an edge.
  const count = (group: (typeof groups)[number], role: GroupRole) =>
    membersOf.get(group.anchor.entity.id)!.filter((m) => m.role === role).length;
  const capacity = (group: (typeof groups)[number], role: GroupRole): number =>
    role === 'nightstand'
      ? BED_NIGHTSTANDS
      : role === 'seat'
        ? group.type === 'desk'
          ? DESK_SEATS
          : Infinity
        : role === 'armchair'
          ? Infinity
          : 1;
  // In role order (coffee tables before the pendants that look for one), then id.
  const kindOrder = (d: Described) =>
    Math.min(
      99,
      ...(['seating', 'dining', 'bed', 'desk'] as const).map((t) => {
        const role = roleIn(t, d, false);
        return role === undefined ? 99 : ROLE_ORDER[role];
      }),
    );
  const ranked = [...free].sort(
    (a, b) => kindOrder(a) - kindOrder(b) || lexical(a.entity.id, b.entity.id),
  );
  for (const d of ranked) {
    if (groupOfMember.has(d.entity.id)) continue;
    let options = groups.filter((g) => {
      const role = roleIn(g.type, d, false);
      return (
        role !== undefined &&
        KIND_ROLES[g.type].includes(role) &&
        // AI-19 B (rev 2 item 8): a bar stool takes a dining or desk seat only through a model edge, never by kind.
        !(role === 'seat' && BAR_STOOLS.has(d.slug)) &&
        (role !== 'rug' || d.isKindRug) &&
        count(g, role) < capacity(g, role)
      );
    });
    if (d.isSeat && d.slug === 'calisma-koltugu')
      options = [
        ...options.filter((g) => g.type === 'desk'),
        ...options.filter((g) => g.type !== 'desk'),
      ];
    if (PENDANTS.has(d.slug))
      options = [
        ...options.filter((g) => g.type === 'dining'),
        // Above the coffee table of a seating group: only a group that has one.
        ...options.filter((g) => g.type === 'seating' && count(g, 'coffee') > 0),
      ];
    // A group that already holds an item this one has an edge to comes first (review finding 3: a rug `under` a coffee table
    // that joined by the kind tables follows it).
    const linked = neighbours(d.entity.id);
    const near = (g: (typeof groups)[number]) =>
      linked.includes(g.anchor.entity.id) || linked.some((id) => groupOfMember.get(id) === g);
    options = [...options.filter(near), ...options.filter((g) => !near(g))];
    const group = options[0];
    if (group) join(group, d, roleIn(group.type, d, false)!, false);
  }
  // 3. Edges to members that joined by the kind tables, for items still without a group.
  edgePasses(1);
  return groups.map((g) => ({
    type: g.type,
    anchor: g.anchor.entity.id,
    members: [...membersOf.get(g.anchor.entity.id)!].sort(
      (a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || lexical(a.id, b.id),
    ),
  }));
}

/** AI-17b: one functional group a category can take part in, as its anchor or with a member role. */
export interface GroupTypeOf {
  type: GroupType;
  role: GroupRole | 'anchor';
}

/**
 * AI-17b (rev 2 required change 2): the groups of `detectGroups` a category can join, read from the same tables (sofas, armchairs,
 * seating members, dining tables, desks, beds, nightstands, seats, rugs, TVs, pendants), per category slug only: a FLOOR item is
 * assumed (a pendant hangs from the CEILING), no capacities and no edges. Ordered seating, dining, bed, desk. The API groups the
 * items of one proposal into parallel relations requests with it, so a seat and its TV, a table and its chairs or a bed and its
 * nightstands share a request. Empty for a category no group knows.
 */
export function groupTypesOf(slug: string): GroupTypeOf[] {
  const kinds = layoutKinds({ categorySlug: slug, height: 0, depth: 1 }, 'FLOOR');
  const seat = kinds.includes('tuckingSeat') || kinds.includes('solidSeat');
  const rug = kinds.includes('rug');
  const pendant = PENDANTS.has(slug);
  const out: GroupTypeOf[] = [];
  const seating: GroupRole | 'anchor' | undefined = SOFAS.has(slug)
    ? 'anchor'
    : ARMCHAIRS.has(slug) || SEATING_MEMBERS.has(slug)
      ? 'armchair'
      : slug === 'sehpa'
        ? 'coffee'
        : kinds.includes('focal')
          ? 'focal'
          : slug === 'yan-sehpa'
            ? 'side'
            : rug
              ? 'rug'
              : pendant
                ? 'pendant'
                : undefined;
  if (seating) out.push({ type: 'seating', role: seating });
  const dining: GroupRole | 'anchor' | undefined = DINING_TABLES.has(slug)
    ? 'anchor'
    : seat
      ? 'seat'
      : rug
        ? 'rug'
        : pendant
          ? 'pendant'
          : undefined;
  if (dining) out.push({ type: 'dining', role: dining });
  const bed: GroupRole | 'anchor' | undefined = kinds.includes('bed')
    ? 'anchor'
    : slug === 'komodin'
      ? 'nightstand'
      : rug
        ? 'rug'
        : undefined;
  if (bed) out.push({ type: 'bed', role: bed });
  const desk: GroupRole | 'anchor' | undefined = DESKS.has(slug) ? 'anchor' : seat ? 'seat' : undefined;
  if (desk) out.push({ type: 'desk', role: desk });
  return out;
}

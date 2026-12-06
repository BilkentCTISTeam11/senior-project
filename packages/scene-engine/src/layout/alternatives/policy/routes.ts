/**
 * requiredCirculation (HARD). A route is a disc of diameter w (the explicitly required clear width) moving through the room. It starts at
 * the door MOUTH, anywhere along the door line (protocol 2.4 `entry`: a door whose mouth cannot be entered is not usable, whatever lies
 * deeper in its strip), so a blocker standing at the one interior sample point 0.7 m in does not fail a usable door. The strip (door width
 * x 0.9 m) is the region the route then crosses; it is not a separate start set, because starting from deep in the strip would pass a door
 * that an item blocks at the entry. It must reach a standing position within r + 0.05 m of the destination item's footprint, on any
 * side. Obstacles are floor-standing footprints higher than 2 cm (the same flat-covering height the protected-region check uses), plus
 * captured objects and structures; walls are the room polygon edges with door spans removed.
 *
 * Decision rule (eps = 1 mm, the engine pose tolerance): pass when a passage of width w + eps is PROVEN, fail when a passage of
 * width w - eps is DISPROVEN, uncertain otherwise (uncertain is a fail for hard checks and is disclosed with the measured band). The
 * proof uses the exact polygon distance field; the raster only proposes and is refined adaptively where a pinch needs it.
 *
 * Assumption A1 (consistent with adjudication/protocol.md section 2.2): without explicit `requiredRoutes`, the destination set is every
 * door to every seat and every bed (any side) at `requiredCirculationWidthM`. Seats are slugs the role registry classifies as seats, beds
 * are `yatak`.
 */
import type { Vec2 } from '@keyif/scene-schema';
import { S45 } from './constants';
import { ClearanceField, LeafTree, halfDiagonal, type DoorSpec, type Leaf, type WallLike } from './clearance';
import { distPointPolygon, polygonGap } from './geometry';

export type RouteVerdict = 'pass' | 'fail' | 'uncertain';
export interface RouteQuery {
  readonly key: string; readonly doorId: string; readonly itemId: string; readonly itemPoly: readonly Vec2[]; readonly widthM: number;
  /** Comparison only (the oracle's single sample point): start from a 1 cm disc at this point instead of anywhere along the door line. */
  readonly seedPoint?: Vec2;
}
/** Exact polygon clearance at the pinch of a route that is not a pass: the bottleneck of the widest path and its two nearest features. */
/** DIAGNOSTIC ONLY: evidence for a human reading a non-pass route. It never decides a verdict. */
export interface Pinch { readonly diagnostic: true; readonly at: Vec2; readonly clearanceM: number; readonly features: readonly [string, string]; readonly exactGapM: number }
export interface RouteOutcome {
  readonly key: string; readonly doorId: string; readonly itemId: string; readonly widthM: number; readonly verdict: RouteVerdict;
  /** Proven bounds [lo, hi] of the widest passable width of this route (hi from the outer bound, lo from the inner bound). Present for non-pass outcomes. */
  readonly bandM?: readonly [number, number];
  readonly pinch?: Pinch;
  readonly reason?: 'budget' | 'resolution' | 'door_geometry' | 'no_door' | 'no_destination';
}
export interface RouteSpace { readonly field: ClearanceField }

export function buildRouteSpace(polygon: readonly Vec2[], walls: readonly WallLike[], doors: readonly DoorSpec[], obstacles: readonly (readonly Vec2[])[]): RouteSpace {
  return { field: new ClearanceField(polygon, walls, doors, obstacles) };
}

class MaxHeap {
  private a: [number, number][] = [];
  get size() { return this.a.length; }
  push(k: number, v: number) { const a = this.a; a.push([k, v]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p]![0] >= a[i]![0]) break; [a[p], a[i]] = [a[i]!, a[p]!]; i = p; } }
  pop(): [number, number] {
    const a = this.a, top = a[0]!, last = a.pop()!;
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l]![0] > a[m]![0]) m = l; if (r < a.length && a[r]![0] > a[m]![0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i]!, a[m]!]; i = m; } }
    return top;
  }
}

const cmp = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const bbox = (poly: readonly Vec2[], grow: number): [number, number, number, number] => [Math.min(...poly.map((p) => p[0])) - grow, Math.min(...poly.map((p) => p[1])) - grow, Math.max(...poly.map((p) => p[0])) + grow, Math.max(...poly.map((p) => p[1])) + grow];
const centreDistOf = (l: Leaf, poly: readonly Vec2[]) => distPointPolygon(l.x + l.s / 2, l.z + l.s / 2, poly);

/**
 * Best path over the current leaves: maximises the minimum of `key` along the path (a widest path). Leaves with key < `floor` are excluded.
 * Returns the path (seed first, goal last) or undefined when no goal is reachable.
 */
function widestPath(tree: LeafTree, seeds: readonly Leaf[], isGoal: (l: Leaf) => boolean, key: (l: Leaf) => number, floor: number, skip?: ReadonlySet<number>): { path: Leaf[]; min: number } | undefined {
  const best = new Map<number, number>(), parent = new Map<number, Leaf | undefined>();
  const heap = new MaxHeap();
  const byId = new Map<number, Leaf>();
  for (const s of seeds) {
    const k = key(s);
    if (k < floor || skip?.has(s.id)) continue;
    if (k > (best.get(s.id) ?? -Infinity)) { best.set(s.id, k); parent.set(s.id, undefined); byId.set(s.id, s); heap.push(k, s.id); }
  }
  while (heap.size) {
    const [k, id] = heap.pop();
    if (k < (best.get(id) ?? -Infinity)) continue;
    const leaf = byId.get(id)!;
    if (isGoal(leaf)) {
      const path: Leaf[] = [];
      for (let cur: Leaf | undefined = leaf; cur; cur = parent.get(cur.id)) path.push(cur);
      return { path: path.reverse(), min: k };
    }
    for (const n of tree.neighbors(leaf)) {
      const kk = key(n);
      if (kk < floor || skip?.has(n.id)) continue;
      const cand = Math.min(k, kk);
      if (cand > (best.get(n.id) ?? -Infinity)) { best.set(n.id, cand); parent.set(n.id, leaf); byId.set(n.id, n); heap.push(cand, n.id); }
    }
  }
  return undefined;
}

/** Widest passable width bounds [W_lo, W_hi] of a route over the current leaves (inner / outer bound of the widest path). */
function widthBand(tree: LeafTree, query: RouteQuery, seeds: readonly Leaf[]): [number, number] {
  const r = query.widthM / 2, slack = S45.accessSlackM;
  const run = (mode: 'inner' | 'outer'): number => {
    const key = (l: Leaf) => mode === 'inner' ? l.c - halfDiagonal(l) : l.c + halfDiagonal(l);
    const ringOk = (l: Leaf) => { const d = centreDistOf(l, query.itemPoly); return mode === 'inner' ? d <= r + slack : d - halfDiagonal(l) <= r + slack; };
    const dest = new Set(tree.leavesIn(...bbox(query.itemPoly, r + slack + tree.h0)).filter(ringOk).map((l) => l.id));
    const found = widestPath(tree, seeds, (l) => dest.has(l.id), key, 0);
    return found ? 2 * found.min : 0;
  };
  return [run('inner'), run('outer')];
}

/**
 * Decides every (door, item) query of one scene. One adaptive tree is shared by all queries. A query is decided by best-first refinement:
 * take the most promising path (widest by the OUTER bound c + hd); it passes when every leaf on it is proven free at w + eps (inner bound);
 * otherwise only the weak leaves of that path are subdivided. No path at all at w - eps (outer bound) is a proven fail. Leaves that cannot
 * be refined further (finest level) are "stuck"; a route that exists only through stuck leaves is uncertain.
 */
export function decideRoutes(space: RouteSpace, queries: readonly RouteQuery[], opts: { readonly maxRefines?: number } = {}): RouteOutcome[] {
  const { field } = space;
  const out = new Map<string, RouteOutcome>();
  const done = (q: RouteQuery, verdict: RouteVerdict, extra: Partial<RouteOutcome> = {}): void => { out.set(q.key, { key: q.key, doorId: q.doorId, itemId: q.itemId, widthM: q.widthM, verdict, ...extra }); };
  const xs = field.polygon.map((p) => p[0]), zs = field.polygon.map((p) => p[1]);
  const h0 = Math.max(S45.coarseCellM, Math.sqrt(((Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs))) / S45.targetRootLeaves));
  const levels = Math.max(1, Math.ceil(Math.log2(h0 / S45.finestCellM)));
  const tree = new LeafTree(field, h0, levels, S45.maxLeaves, opts.maxRefines ?? S45.maxRefinesPerVerification);
  // per item: exact distance of a leaf centre to the item footprint, shared by every door, iteration and band computation of this verification
  const distCache = new Map<string, Map<number, number>>();
  const centreDist = (l: Leaf, q: RouteQuery): number => {
    let m = distCache.get(q.itemId); if (!m) distCache.set(q.itemId, m = new Map());
    let d = m.get(l.id); if (d === undefined) m.set(l.id, d = distPointPolygon(l.x + l.s / 2, l.z + l.s / 2, q.itemPoly));
    return d;
  };
  const doorOf = new Map(field.doors.map((d) => [d.id, d]));
  const slack = S45.accessSlackM;
  const SAMPLE_R = 0.005;
  const seedsOf = (q: RouteQuery): Leaf[] => q.seedPoint
    ? tree.leavesIntersecting([[q.seedPoint[0] - SAMPLE_R, q.seedPoint[1] - SAMPLE_R], [q.seedPoint[0] + SAMPLE_R, q.seedPoint[1] - SAMPLE_R], [q.seedPoint[0] + SAMPLE_R, q.seedPoint[1] + SAMPLE_R], [q.seedPoint[0] - SAMPLE_R, q.seedPoint[1] + SAMPLE_R]])
    : tree.leavesIntersecting(doorOf.get(q.doorId)!.line);
  const decideOne = (q: RouteQuery): void => {
    const door = doorOf.get(q.doorId);
    if (tree.overBudget) return done(q, 'uncertain', { reason: 'budget' });
    if (!door || !door.valid) return done(q, 'uncertain', { reason: 'door_geometry' });
    const r = q.widthM / 2, rIn = (q.widthM + S45.epsM) / 2, rOut = (q.widthM - S45.epsM) / 2;
    const inner = (l: Leaf) => l.c - halfDiagonal(l) >= rIn;
    const centreRing = (l: Leaf) => centreDist(l, q) <= r + slack;
    const outerRing = (l: Leaf) => centreDist(l, q) - halfDiagonal(l) <= r + slack;
    const outerKey = (l: Leaf) => l.c + halfDiagonal(l);
    const stuck = new Set<number>();
    for (let iter = 0; iter < 800; iter++) {
      const seeds = seedsOf(q);
      // the most promising route to a standing position whose centre is in the access ring (widest by the OUTER bound)
      const found = widestPath(tree, seeds, centreRing, outerKey, rOut, stuck.size ? stuck : undefined);
      if (!found) {
        // no such route among the leaves we may still rely on: either it is DISPROVEN (no outer-bound route to the ring at all) or unproven
        const any = widestPath(tree, seeds, outerRing, outerKey, rOut);
        if (!any) return done(q, 'fail');
        const goal = any.path[any.path.length - 1]!;
        if (!centreRing(goal) && tree.refine(goal)) continue;
        return done(q, 'uncertain', { reason: tree.refineExhausted ? 'budget' : 'resolution' });
      }
      const weak = found.path.filter((l) => !inner(l));
      if (!weak.length) return done(q, 'pass');
      for (const l of weak) if (!tree.refine(l)) stuck.add(l.id);
      if (tree.refineExhausted && weak.every((l) => stuck.has(l.id) || l.kids)) return done(q, 'uncertain', { reason: 'budget' });
    }
    done(q, 'uncertain', { reason: 'budget' });
  };
  // Stable order (door, item, width, key), so the outcome never depends on the order the caller lists the queries in. The global refinement budget is
  // shared fairly: each query may use an equal share of what is still left (unused budget flows on to the next query). A query that runs out of its
  // share is uncertain with reason 'budget' (never a pass) and is reported as such.
  const ordered = [...queries].sort((a, b) => cmp(a.doorId, b.doorId) || cmp(a.itemId, b.itemId) || a.widthM - b.widthM || cmp(a.key, b.key));
  const decidedAs = new Map<string, string>();
  ordered.forEach((q, i) => {
    const sig = `${q.doorId}|${q.itemId}|${q.widthM}|${q.seedPoint ?? ''}`;
    const prev = decidedAs.get(sig);
    if (prev !== undefined) { const o = out.get(prev)!; done(q, o.verdict, o.reason ? { reason: o.reason } : {}); return; }
    decidedAs.set(sig, q.key);
    tree.allow(Math.ceil(tree.refinesLeft / (ordered.length - i)));
    decideOne(q);
  });
  // A query that spent its share but could still make progress gets another go with what is left (the tree keeps the refinements, so a retry continues
  // where it stopped). Rounds repeat in the same stable order until nothing improves or the global budget is spent.
  for (let round = 0; round < 8 && tree.refinesLeft > 0; round++) {
    const again = ordered.filter((q) => { const o = out.get(q.key); return o?.verdict === 'uncertain' && o.reason === 'budget' && decidedAs.get(`${q.doorId}|${q.itemId}|${q.widthM}|${q.seedPoint ?? ''}`) === q.key; });
    if (!again.length || tree.overBudget) break;
    const before = tree.refinesUsed;
    again.forEach((q, i) => { tree.allow(Math.ceil(tree.refinesLeft / (again.length - i))); decideOne(q); });
    if (tree.refinesUsed === before) break;
  }
  // duplicates follow the query that was actually decided
  for (const q of ordered) {
    const rep = decidedAs.get(`${q.doorId}|${q.itemId}|${q.widthM}|${q.seedPoint ?? ''}`)!;
    if (rep !== q.key) { const o = out.get(rep)!; done(q, o.verdict, o.reason ? { reason: o.reason } : {}); }
  }
  const pinchOf = (q: RouteQuery): Pinch | undefined => {
    const path = widestPath(tree, seedsOf(q), (l) => centreDist(l, q) - halfDiagonal(l) <= q.widthM / 2 + slack, (l) => l.c + halfDiagonal(l), 0)?.path;
    if (!path?.length) return undefined;
    const neck = path.reduce((a, b) => b.c < a.c ? b : a);
    const at: Vec2 = [neck.x + neck.s / 2, neck.z + neck.s / 2];
    const [f1, f2] = field.nearestFeatures(at[0], at[1]);
    return f1 && f2 ? { diagnostic: true as const, at, clearanceM: neck.c, features: [f1.id, f2.id], exactGapM: polygonGap(f1.polygon, f2.polygon) } : undefined;
  };
  // every route that is not a pass carries the proven bounds of its widest passable width
  let budget = 24;
  for (const q of ordered) {
    const o = out.get(q.key)!;
    if (o.verdict === 'pass' || o.reason === 'door_geometry' || (o.reason === 'budget' && tree.overBudget) || budget-- <= 0) continue;
    const pinch = pinchOf(q);
    done(q, o.verdict, { ...(o.reason ? { reason: o.reason } : {}), bandM: widthBand(tree, q, seedsOf(q)), ...(pinch ? { pinch } : {}) });
  }
  return queries.map((q) => out.get(q.key)!);
}

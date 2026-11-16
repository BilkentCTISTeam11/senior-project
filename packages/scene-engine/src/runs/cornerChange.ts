/**
 * CV3-05a §5.2 `setCorner` (M7, re-check n3): the engine half of a corner change, pure and unit-tested here; the store
 * (05a1b) writes the result. The corner module at the vertex is removed or replaced; in each run the contiguous chain
 * of members at the corner end shifts by Δ = new minimum − old first distance (Δ < 0 closes up, Δ > 0 ripples the
 * members beyond it). On overflow the far forced filler is narrowed to its 3 cm minimum, then dropped; still
 * overflowing → `overflow`.
 */
import { FILLER_RANGE, RUN_EPS } from './constants';
import { PLANNED_CORNER_LEGS, cornerOffsets, isCornerModule, type CornerChoice, type CornerLeg } from './corners';
import { alongInterval } from './frame';
import { runObstacleHit } from './drag';
import type { RunObstacle } from './obstacles';
import type { CornerResolution, RunLayout, RunMember, RunsLayout } from './types';

export type CornerChangeRefusal = 'notACorner' | 'notAllowed' | 'overflow' | 'obstacle';

export interface CornerChange {
  ok: true;
  /** The corner modules at the vertex that go. */
  remove: string[];
  /** The new corner module (absent for NONE). The store builds it at the current template revision. */
  add: { runId: string; role: 'cornerL' | 'cornerBlind' | 'wallCorner'; runOffset: number; width: number; options: Record<string, string> } | null;
  /** New `runOffset`s of the shifted members. */
  offsets: Map<string, number>;
  /** Far forced fillers narrowed (new width) or dropped (`removeFillers`) to make room. */
  widths: Map<string, number>;
  removeFillers: string[];
  /**
   * Re-review R-mn1: spans freed at a corner end (run `t`) when the minimum shrank (Δ < 0) but the run stays against
   * its far wall: the members do not slide off the wall, and the store fills the span (`fillRun`).
   */
  freed: { runId: string; t0: number; t1: number }[];
  /** The corner was implicit (unlinked): the store also writes the reciprocal `corners` entries. */
  link: boolean;
}

interface Placed { m: RunMember; dist: number; width: number }

/**
 * The corner change at room `vertex` between the two runs of `kind` that meet there (linked or implicit). `sizes`
 * overrides the new module's plan size (default: the pinned Renoda sizes).
 */
export function cornerChangePlan(
  layout: RunsLayout,
  vertex: number,
  kind: 'BASE' | 'WALL',
  choice: CornerChoice,
  sizes?: {
    module?: CornerLeg;
    /**
     * 05a1b review mn5/n5: each run's hard obstacles (`runObstacles`). A shifted, narrowed or new module that would meet
     * one refuses the change with `obstacle` (without them, only the store's parity check would catch it).
     */
    obstacles?: ReadonlyMap<string, readonly RunObstacle[]>;
    /** The new module's height (default 0.86 BASE, 0.72 WALL), for the obstacle check. */
    moduleHeight?: number;
  },
): CornerChange | { ok: false; reason: CornerChangeRefusal } {
  const c = layout.corners.find((x) => x.vertex === vertex && layout.runs.get(x.runs[0])?.run.kind === kind && (x.status === 'ok' || x.status === 'angle'));
  if (!c) return { ok: false, reason: 'notACorner' };
  const P = layout.runs.get(c.runs[0])!, Q = layout.runs.get(c.runs[1])!;
  if (!P.frame || !Q.frame) return { ok: false, reason: 'notACorner' };
  if (choice.type !== 'NONE' && (c.status !== 'ok' || (choice.type === 'L' && choice.owner !== 'Q') || (choice.type === 'BLIND' && kind === 'WALL')))
    return { ok: false, reason: 'notAllowed' };

  // Members of each run by distance from the vertex; the corner modules at the vertex go.
  const byDist = (l: RunLayout, atStart: boolean): Placed[] =>
    l.members
      .map((m) => {
        const [a0, a1] = alongInterval(l.frame!, m.t0, m.t1);
        return { m, dist: atStart ? a0 : l.frame!.wallLength - a1, width: m.width };
      })
      .sort((a, b) => a.dist - b.dist);
  const pMembers = byDist(P, false), qMembers = byDist(Q, true);
  const remove: string[] = [];
  for (const list of [pMembers, qMembers]) if (list[0] && isCornerModule(list[0].m)) remove.push(list.shift()!.m.item.id);

  const legs = PLANNED_CORNER_LEGS[kind];
  const moduleLeg = choice.type === 'NONE' ? null : (sizes?.module ?? (kind === 'WALL' ? legs.L : legs[choice.type]));
  const [ownerList, joinerList] = choice.owner === 'Q' ? [qMembers, pMembers] : [pMembers, qMembers];
  const leg = (list: Placed[], fallback: CornerLeg): CornerLeg => (list[0] ? { width: list[0].width, depth: list[0].m.depth } : fallback);
  const offsets = cornerOffsets(Q.frame.wall.start, P.frame.wall, Q.frame.wall, choice.owner === 'Q', choice.type, moduleLeg ?? leg(ownerList, legs.NONE), leg(joinerList, legs.joiner));

  const result: CornerChange = { ok: true, remove, add: null, offsets: new Map(), widths: new Map(), removeFillers: [], freed: [], link: !c.linked };
  const owner = choice.owner === 'Q' ? Q : P;
  for (const [l, list, isOwner] of [[P, pMembers, choice.owner === 'P'], [Q, qMembers, choice.owner === 'Q']] as const) {
    // Rounded up to the 0.1 mm of a stored offset, so a minimum is never undercut by the rounding.
    const required = Math.ceil((isOwner ? offsets.ownerOffsetMin + (moduleLeg ? moduleLeg.width : 0) : offsets.joinerReserve) * 10000 - 1e-6) / 10000;
    const shifted = shift(l, list, required, c, layout);
    if (!shifted) return { ok: false, reason: 'overflow' };
    for (const [id, t] of shifted.offsets) result.offsets.set(id, t);
    for (const [id, w] of shifted.widths) result.widths.set(id, w);
    result.removeFillers.push(...shifted.removeFillers);
    if (shifted.freed) result.freed.push({ runId: l.run.id, ...shifted.freed });
  }
  if (moduleLeg) {
    const atStart = owner === Q;
    const role = kind === 'WALL' ? 'wallCorner' : choice.type === 'L' ? 'cornerL' : 'cornerBlind';
    result.add = {
      runId: owner.run.id, role, width: moduleLeg.width,
      runOffset: toT(owner, atStart, Math.ceil(offsets.ownerOffsetMin * 10000 - 1e-6) / 10000, moduleLeg.width),
      options: role === 'cornerBlind' ? { blindSide: atStart ? 'L' : 'R' } : {},
    };
  }
  if (sizes?.obstacles) {
    const removed = new Set([...result.remove, ...result.removeFillers]);
    for (const l of [P, Q]) {
      const obstacles = sizes.obstacles.get(l.run.id) ?? [];
      if (!obstacles.length) continue;
      for (const m of l.members) {
        if (removed.has(m.item.id) || (!result.offsets.has(m.item.id) && !result.widths.has(m.item.id))) continue;
        const t0 = result.offsets.get(m.item.id) ?? m.t0;
        if (runObstacleHit(obstacles, m, t0, t0 + (result.widths.get(m.item.id) ?? m.width))) return { ok: false, reason: 'obstacle' };
      }
      const add = result.add;
      if (add && add.runId === l.run.id) {
        const moduleType = add.role === 'wallCorner' ? 'WALL_CORNER' : add.role === 'cornerL' ? 'BASE_CORNER_L' : 'BASE_CORNER_BLIND';
        const height = sizes.moduleHeight ?? (kind === 'WALL' ? 0.72 : 0.86);
        if (runObstacleHit(obstacles, { moduleType, height }, add.runOffset, add.runOffset + add.width)) return { ok: false, reason: 'obstacle' };
      }
    }
  }
  return result;
}

/** A distance from the vertex as the run's `t` of a member of `width`. */
function toT(l: RunLayout, atStart: boolean, dist: number, width: number): number {
  const f = l.frame!;
  const along0 = atStart ? dist : f.wallLength - dist - width;
  const t = f.sigma === 1 ? along0 - l.run.inset : f.wallLength - l.run.inset - (along0 + width);
  return Math.round(t * 10000) / 10000 + 0;
}

/** Shifts the run's corner-end chain to `required` and ripples it; narrows or drops the far forced filler if needed. */
function shift(l: RunLayout, list: Placed[], required: number, c: CornerResolution, layout: RunsLayout) {
  const atStart = c.runs[1] === l.run.id;
  const f = l.frame!;
  // The far limit: the wall end, or the minimum of a checked corner at the other end.
  const farSide = atStart ? 'end' : 'start';
  const other = layout.corners.find((x) => x !== c && x.checked && x.runs.includes(l.run.id) && (x.runs[1] === l.run.id ? 'start' : 'end') === farSide);
  const farLimit = f.wallLength - (other ? (other.owner === l.run.id ? other.ownerOffsetMin : other.joinerReserve) : 0);
  const out = { offsets: new Map<string, number>(), widths: new Map<string, number>(), removeFillers: [] as string[], freed: null as { t0: number; t1: number } | null };
  if (!list.length) return out;
  const delta = required - list[0]!.dist;
  // R-mn1: closing up would pull a chain that reaches the far wall off it: keep it, and free the corner-end span.
  if (delta < -RUN_EPS) {
    let reach = list[0]!.dist + list[0]!.width;
    let whole = true;
    for (let i = 1; i < list.length; i++) {
      if (list[i]!.dist - reach > RUN_EPS) { whole = false; break; }
      reach = list[i]!.dist + list[i]!.width;
    }
    if (whole && reach >= farLimit - FILLER_RANGE[0]) {
      const t0 = Math.min(toT(l, atStart, required, 0), toT(l, atStart, list[0]!.dist, 0));
      const t1 = Math.max(toT(l, atStart, required, 0), toT(l, atStart, list[0]!.dist, 0));
      out.freed = { t0, t1 };
      return out;
    }
  }
  const widths = list.map((p) => p.width);
  const isFarFiller = (i: number) => i === list.length - 1 && list[i]!.m.moduleType === 'FILLER';
  for (let attempt = 0; attempt < 3; attempt++) {
    // Chain: contiguous members from the vertex move by Δ; the rest only as far as the ripple pushes them.
    const dists: number[] = [];
    let cursor = -Infinity;
    let chain = true;
    list.forEach((p, i) => {
      if (i > 0 && p.dist - (list[i - 1]!.dist + list[i - 1]!.width) > RUN_EPS) chain = false;
      const want = chain ? p.dist + delta : p.dist;
      const d = Math.max(want, cursor);
      dists.push(d);
      cursor = d + widths[i]!;
    });
    const kept = list.map((_, i) => i).filter((i) => !(attempt === 2 && isFarFiller(i)));
    const far = Math.max(...kept.map((i) => dists[i]! + widths[i]!));
    if (far <= farLimit + RUN_EPS && Math.min(...dists) >= -RUN_EPS) {
      for (const i of kept) {
        if (Math.abs(dists[i]! - list[i]!.dist) > 1e-9) out.offsets.set(list[i]!.m.item.id, toT(l, atStart, dists[i]!, widths[i]!));
        if (widths[i] !== list[i]!.width) out.widths.set(list[i]!.m.item.id, widths[i]!);
      }
      if (attempt === 2) out.removeFillers.push(list[list.length - 1]!.m.item.id);
      return out;
    }
    if (!isFarFiller(list.length - 1)) return null;
    // Attempt 1: narrow the far filler to its minimum (the members beyond the chain do not move).
    if (attempt === 0) widths[list.length - 1] = FILLER_RANGE[0];
  }
  return null;
}


import { compareObjectiveKeys, type ObjectiveKey } from '@keyif/scene-engine';
import type { ActionGroup } from './action-plan';

/*
 * S3.3 (WB): bounded geometric REPLANNING. Pure helpers only; the executor (`plan-executor.ts`) owns the search state and calls them.
 * Replanning never creates a second layout engine: it re-runs the SAME coordinated beam, global objective and final gate over
 *   (1) alternative dependency-compatible group orders, and
 *   (2) widened candidate sets (and adaptive probes) for the BLOCKED actions only,
 * inside what is left of the SAME `PlanBudget` (evaluation counter, wall clock). It can only replace the incumbent with a strictly better
 * verified one. Gated by `PlanExecutionArgs.replan` (the service reads AI_PLAN_REPLAN; flag off = this module is never reached).
 */
export interface ReplanTrace { attempted: boolean; phases: number; evaluations: number; improved: boolean }
export const REPLAN_MAX_ORDERS = 6;
export const REPLAN_MAX_PHASES = 8;
/** Candidate-cap and adaptive-probe multiplier of a widened (blocked) action. */
export const REPLAN_WIDEN_FACTOR = 4;
/** Hard ceiling of a widened per-action candidate list (the validated budget maximum is 96). */
/** Review fix: never above the validated `maxCandidatesPerAction` maximum (96). */
export const REPLAN_WIDE_CAP_MAX = 96;

/**
 * Replan only a SEMANTICALLY VALID plan whose search ended without a proof: `not_found` (search exhausted) or a safe `partial` whose unmet
 * actions are not proven infeasible. Never: satisfied, infeasible (geometric proof), unsafe, refusals (stale / unsupported / validation /
 * unsafe baseline never reach a search), or a search whose budget is already spent (nothing left to share).
 */
export function replanEligible(args: { outcome: string; unmetReason?: string | undefined; budgetSpent: boolean; greedyOnly: boolean }): boolean {
  if (args.greedyOnly || args.budgetSpent) return false;
  if (args.outcome === 'not_found') return true;
  return args.outcome === 'partial' && args.unmetReason === 'not_found';
}

/** Indices of `groups` (dependency-closed, `dependsOn` lists group ids = first member id) in one valid topological order, preferring `rank` low. */
function topoOrder(groups: readonly ActionGroup[], rank: (index: number) => number): number[] {
  const idOf = groups.map(g => g.actionIds[0]!);
  const done = new Set<string>();
  const out: number[] = [];
  while (out.length < groups.length) {
    const ready = groups.map((g, i) => i).filter(i => !out.includes(i) && groups[i]!.dependsOn.every(d => done.has(d)));
    if (!ready.length) break;
    ready.sort((a, b) => rank(a) - rank(b) || a - b);
    out.push(ready[0]!);
    done.add(idOf[ready[0]!]!);
  }
  return out;
}

/**
 * Alternative group orders (as index permutations of `groups`) the dependency graph allows, never the original: (1) blocked groups first,
 * (2) the original order reversed where allowed, (3) deterministic further topological orders, at most `REPLAN_MAX_ORDERS` in all.
 * `jointWith` members are one group, so they always stay together.
 */
export function alternativeOrders(groups: readonly ActionGroup[], blockedGroupIdx: ReadonlySet<number>): number[][] {
  const original = groups.map((_, i) => i);
  const key = (o: readonly number[]) => o.join(',');
  const seen = new Set([key(original)]);
  const out: number[][] = [];
  const add = (o: number[]) => { if (o.length === groups.length && !seen.has(key(o)) && out.length < REPLAN_MAX_ORDERS) { seen.add(key(o)); out.push(o); } };
  add(topoOrder(groups, i => (blockedGroupIdx.has(i) ? 0 : 1)));
  add(topoOrder(groups, i => -i));
  add(topoOrder(groups, i => (blockedGroupIdx.has(i) ? 1 : 0)));
  // Further orders: depth-first enumeration of topological orders in lexicographic order, capped.
  const walk = (prefix: number[], done: Set<string>) => {
    if (out.length >= REPLAN_MAX_ORDERS) return;
    if (prefix.length === groups.length) { add([...prefix]); return; }
    for (let i = 0; i < groups.length && out.length < REPLAN_MAX_ORDERS; i++) {
      if (prefix.includes(i) || !groups[i]!.dependsOn.every(d => done.has(d))) continue;
      prefix.push(i); done.add(groups[i]!.actionIds[0]!);
      walk(prefix, done);
      prefix.pop(); done.delete(groups[i]!.actionIds[0]!);
    }
  };
  walk([], new Set());
  return out;
}

/**
 * The replan result replaces the incumbent only when STRICTLY better: more satisfied actions, or exactly the same satisfied actions with a
 * strictly better global objective. A different set of the same size (another partial) is a sideways move and never replaces it.
 */
export function strictlyBetter<T extends { satisfied: readonly string[]; key: ObjectiveKey }>(base: T | undefined, next: T | undefined): next is T {
  if (!next || next.satisfied.length === 0) return false;
  if (!base) return true;
  if (next.satisfied.length !== base.satisfied.length) return next.satisfied.length > base.satisfied.length;
  const same = base.satisfied.every(id => next.satisfied.includes(id));
  return same && compareObjectiveKeys(next.key, base.key) < 0;
}

/** M9-1e-A spec note 1 — one repair pass over the BLOCKs `validateScene` found on the adapter's own items. */
import type { PlacementIssue } from '../validation';
import { RETRY_CANDIDATES, type BoxOutcome, type RunBuild, type State } from './assemble';

/**
 * One repair pass (spec note 1). A width the carcass rejects (`CONFIG_*`) takes the box's next-best decomposition, at most
 * three candidates per box ranked by cost and then structure, counted once per pass; when they are used up the box is
 * removed (`REMOVED_BY_REPAIR`). A corner BLOCK first unlinks the corner; any other BLOCK removes the offending box, or
 * (a run-level BLOCK) the run's last box. Returns false when nothing could be changed.
 */
export function repair(blocks: readonly PlacementIssue[], live: readonly RunBuild[], st: State): boolean {
  const boxOfItem = new Map<string, BoxOutcome>();
  const retried = new Set<string>();
  for (const b of live)
    for (const out of b.outcomes)
      for (const m of out.modules) {
        boxOfItem.set(b.modules[m]!.itemId, out);
      }
  let changed = false;
  const drop = (out: BoxOutcome) => {
    if (!st.dropped.has(out.box.box.id)) {
      st.dropped.set(out.box.box.id, 'REMOVED_BY_REPAIR');
      changed = true;
    }
  };
  for (const issue of blocks) {
    const named = issue.itemIds.map((id) => boxOfItem.get(id)).filter((x): x is BoxOutcome => x !== undefined);
    const runId = typeof issue.details?.runId === 'string' ? issue.details.runId : undefined;
    if (issue.code.startsWith('CONFIG_') && named.length) {
      for (const out of named) {
        const id = out.box.box.id;
        if (retried.has(id)) continue; // one retry per box and pass, however many of its modules are rejected
        retried.add(id);
        const k = (st.retry.get(id) ?? 0) + 1;
        const decomposable = out.box.role === 'cabinet' || out.box.role === 'tall' || out.box.role === 'wall';
        if (!decomposable || k >= Math.min(RETRY_CANDIDATES, out.candidates)) drop(out);
        else {
          st.retry.set(id, k);
          changed = true;
        }
      }
      continue;
    }
    if ((issue.code.startsWith('CORNER_') || issue.code === 'BLIND_CORNER_CLEARANCE') && runId) {
      const run = live.find((b) => b.plan.id === runId)?.plan;
      const fresh = run ? (['start', 'end'] as const).filter((s) => run.links[s] !== undefined && !st.unlinked.has(`${runId}|${s}`)) : [];
      if (run && fresh.length) {
        for (const side of fresh) {
          st.unlinked.add(`${runId}|${side}`);
          const partner = run.links[side]!;
          st.unlinked.add(`${partner}|${side === 'start' ? 'end' : 'start'}`);
        }
        changed = true;
        continue;
      }
    }
    if (named.length) {
      drop(named[named.length - 1]!);
      continue;
    }
    // A run-level BLOCK without a module: the run's last box goes.
    const run = runId ? live.find((b) => b.plan.id === runId) : undefined;
    const last = run?.outcomes.filter((x) => x.modules.length && !st.dropped.has(x.box.box.id)).pop();
    if (last) drop(last);
  }
  return changed;
}


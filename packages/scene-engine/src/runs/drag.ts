/**
 * CV3-05a §5.3 (M3) — the mid-drag validity of a run member, exported for 05a3: the along-run operation must accept the
 * offset (`moveInRun`, refuse mode), no hard obstacle of the member's family may meet it (`runObstacles`), and a
 * corner or blind module must stay its run's corner-side end member (`cornerModuleMisplaced`). No `validateScene`.
 */
import { RUN_EPS } from './constants';
import { moveInRun, type RunEditResult } from './ops';
import { isTallMember, type RunObstacle } from './obstacles';
import { cornerModuleMisplaced } from './structural';
import type { RunLayout } from './types';

export type RunDragRefusal = Extract<RunEditResult, { ok: false }>['reason'] | 'obstacle' | 'cornerModule';
export type RunDragResult = { ok: true; offsets: Map<string, number> } | { ok: false; reason: RunDragRefusal; obstacleId?: string };

/** Whether a member of `height` / `moduleType` at `[t0, t1]` meets a blocking obstacle of its family. */
export function runObstacleHit(
  obstacles: readonly RunObstacle[],
  member: { moduleType: RunLayout['members'][number]['moduleType']; height: number },
  t0: number,
  t1: number,
): RunObstacle | undefined {
  const tall = isTallMember(member);
  return obstacles.find(
    (o) =>
      o.blocks &&
      // A storage window span (`blocksAbove`) is judged by the member's own top (floor-standing: its height), not by "tall".
      (o.blocksAbove !== undefined ? member.height > o.blocksAbove + RUN_EPS : tall || !o.tallOnly) &&
      Math.min(t1, o.t1) - Math.max(t0, o.t0) > 1e-6,
  );
}

/**
 * §5.3: may `itemId` stand at `runOffset` in `layout` (built once per drag; `obstacles` from `runObstacles` on the
 * same layout)? A refused offset keeps the last valid one in the editor.
 */
export function runDragCheck(layout: RunLayout, itemId: string, runOffset: number, obstacles: readonly RunObstacle[]): RunDragResult {
  const moved = moveInRun(layout, itemId, runOffset);
  if (!moved.ok) return moved;
  const member = layout.members.find((m) => m.item.id === itemId)!;
  const hit = runObstacleHit(obstacles, member, runOffset, runOffset + member.width);
  if (hit) return { ok: false, reason: 'obstacle', obstacleId: hit.id };
  if (member.moduleType !== null) {
    const placed = layout.members.map((m) => {
      const t0 = moved.offsets.get(m.item.id) ?? m.t0;
      return { item: m.item, t0, t1: t0 + m.width, moduleType: m.moduleType };
    });
    const self = placed.find((p) => p.item.id === itemId)!;
    if (cornerModuleMisplaced(layout.run, placed, self)) return { ok: false, reason: 'cornerModule' };
  }
  return moved;
}

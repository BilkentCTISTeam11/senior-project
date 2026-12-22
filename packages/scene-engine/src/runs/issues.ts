/**
 * CV3-03 §6.2 — the geometric (G) and warning (W) run issues of a laid-out scene. G codes depend on the room or the
 * structures; they come out as BLOCKs here and `validateScene` softens a G issue whose key the stored scene's
 * geometric baseline holds (§6.3). W codes are always WARNINGs. Every issue carries `details.runId`.
 */
import type { SceneDocument } from '@keyif/scene-schema';
import type { IssueCode, PlacementIssue, ProductDims } from '../validation';
import { CORNER_GAP_TOL, RUN_EPS, WINDOW_WORKTOP_CLEARANCE } from './constants';
import { alongInterval } from './frame';
import { gapSuggestion } from './layout';
import { type ObstacleRoom, gapExplained, isBaseHeightMember as isBaseHeight, isTallMember as isTall, memberBottom as bottomOf, runObstacleIndex, runObstaclesIn, runWallKey as wallKey } from './obstacles';
import { isDoorLike } from './openings';
import type { CornerResolution, RunLayout, RunMember, RunsLayout } from './types';

/** The G codes (§6.1): BLOCK unless the geometric baseline holds the key. */
export const RUN_GEOMETRIC_CODES: ReadonlySet<IssueCode> = new Set<IssueCode>([
  'RUN_DETACHED', 'RUN_OVERFLOW', 'RUN_SPAN_OVERLAP', 'RUN_OPENING_CONFLICT', 'WALL_UNIT_OVER_WINDOW', 'RUN_STACK_CONFLICT',
  'CORNER_MISMATCH', 'CORNER_COLLISION', 'BLIND_CORNER_CLEARANCE',
]);

const mm = (metres: number) => Math.round(metres * 1000) / 1000;
const meets = (a0: number, a1: number, b0: number, b1: number, eps = 1e-6) => Math.min(a1, b1) - Math.max(a0, b0) > eps;

/**
 * With `scene` (and `dims` for the no-go items), a `RUN_GAP` that the run's obstacles explain is not reported
 * (CV3-05a ADR-05a-3); the obstacle index is built once, so the cost stays linear in the items.
 */
export function runIssues(
  layout: RunsLayout,
  scene?: Pick<SceneDocument, 'items'>,
  dims?: ReadonlyMap<string, ProductDims> | null,
  room?: ObstacleRoom,
): PlacementIssue[] {
  const issues: PlacementIssue[] = [];
  let index: ReturnType<typeof runObstacleIndex> | undefined;
  const block = (issue: Omit<PlacementIssue, 'severity'>) => issues.push({ ...issue, severity: 'BLOCK' });
  const warn = (issue: Omit<PlacementIssue, 'severity'>) => issues.push({ ...issue, severity: 'WARNING' });

  const framed: RunLayout[] = [];
  for (const l of layout.runs.values()) {
    const runId = l.run.id;
    if (l.detach) {
      // One issue per member (review M2): deleting a member then leaves the others' keys unchanged.
      const detached = (itemIds: string[]) =>
        block({ code: 'RUN_DETACHED', itemIds, message: 'This kitchen run is no longer on its wall.', details: { runId, reason: l.detach! } });
      if (!l.members.length) detached([]);
      for (const m of l.members) detached([m.item.id]);
      continue;
    }
    const frame = l.frame;
    if (!frame) continue;
    framed.push(l);
    for (const m of l.members) {
      const [a0, a1] = alongInterval(frame, m.t0, m.t1);
      if (a0 < -RUN_EPS || a1 > frame.wallLength + RUN_EPS)
        block({ code: 'RUN_OVERFLOW', itemIds: [m.item.id], message: 'This module reaches past the end of its wall.', details: { runId } });
    }
    for (const o of l.openings) {
      // Keys carry the opening and its kind (review M1); one issue per member (review M2).
      if (isDoorLike(o)) {
        const lowest = l.members.length ? Math.min(...l.members.map(bottomOf)) : Infinity;
        if (l.run.kind === 'WALL' && !(o.top > lowest)) continue;
        if (!meets(o.t0, o.t1, l.extent[0], l.extent[1])) continue;
        const details = { runId, openingId: o.openingId, kind: 'door', key: `${o.openingId}:door` };
        const hit = l.members.filter((m) => meets(o.t0, o.t1, m.t0, m.t1));
        if (!hit.length) block({ code: 'RUN_OPENING_CONFLICT', itemIds: [], message: 'This kitchen run crosses a door.', details });
        for (const m of hit) block({ code: 'RUN_OPENING_CONFLICT', itemIds: [m.item.id], message: 'This kitchen run crosses a door.', details });
        continue;
      }
      if (l.lineKind === 'STORAGE') {
        // CV3-09 §4.6: no worktop and no splash. A storage member is judged by its own top: a sill lower than the top
        // is `RUN_OPENING_CONFLICT` (never `WALL_UNIT_OVER_WINDOW`, however tall the module is).
        for (const m of l.members)
          if (meets(o.t0, o.t1, m.t0, m.t1) && o.sill < bottomOf(m) + m.height - RUN_EPS)
            block({
              code: 'RUN_OPENING_CONFLICT', itemIds: [m.item.id], message: 'A window sill is lower than the top of this storage module.',
              details: { runId, openingId: o.openingId, kind: 'window', key: `${o.openingId}:window`, line: 'storage' },
            });
        continue;
      }
      if (l.run.kind === 'BASE')
        for (const m of l.members)
          if (isBaseHeight(m) && meets(o.t0, o.t1, m.t0, m.t1) && o.sill < bottomOf(m) + m.height + WINDOW_WORKTOP_CLEARANCE)
            block({
              code: 'RUN_OPENING_CONFLICT', itemIds: [m.item.id], message: 'A window sill is lower than the worktop here.',
              details: { runId, openingId: o.openingId, kind: 'window', key: `${o.openingId}:window` },
            });
      for (const m of l.members)
        if ((l.run.kind === 'WALL' || isTall(m)) && meets(o.t0, o.t1, m.t0, m.t1) && meets(bottomOf(m), bottomOf(m) + m.height, o.sill, o.top))
          block({
            code: 'WALL_UNIT_OVER_WINDOW', itemIds: [m.item.id], message: 'This module covers a window.',
            details: { runId, openingId: o.openingId, key: `${o.openingId}:window` },
          });
    }
    const obstacles = scene && l.gaps.length ? runObstaclesIn(l, (index ??= runObstacleIndex(layout, scene, dims, room))) : [];
    for (const g of l.gaps) {
      if (obstacles.length && gapExplained(g.t0, g.t0 + g.width, obstacles)) continue;
      warn({
        code: 'RUN_GAP', itemIds: [], message: 'There is a gap in this kitchen run.',
        details: { runId, t0: mm(g.t0), width: mm(g.width), suggestion: g.suggestion },
      });
    }
  }

  // Runs on one wall or face: spans of one kind must not overlap; wall units must clear tall base-run members.
  for (let i = 0; i < framed.length; i++)
    for (let j = i + 1; j < framed.length; j++) {
      const a = framed[i]!, b = framed[j]!;
      if (wallKey(a) !== wallKey(b)) continue;
      if (a.run.kind === b.run.kind) {
        const [a0, a1] = alongInterval(a.frame!, a.extent[0], a.extent[1]);
        const [b0, b1] = alongInterval(b.frame!, b.extent[0], b.extent[1]);
        if (meets(a0, a1, b0, b1, RUN_EPS))
          block({
            code: 'RUN_SPAN_OVERLAP', itemIds: [], message: 'Two kitchen runs on this wall overlap.',
            details: { runId: a.run.id, otherRunId: b.run.id, key: [a.run.id, b.run.id].sort().join('+') },
          });
        continue;
      }
      const [wallRun, baseRun] = a.run.kind === 'WALL' ? [a, b] : [b, a];
      // Security review 1: at most one issue per wall unit (the first tall unit it runs into along the wall), so the
      // response grows linearly with the members, never with their pairs.
      const talls = baseRun.members
        .filter(isTall)
        .map((t) => ({ t, along: alongInterval(baseRun.frame!, t.t0, t.t1) }))
        .sort((x, y) => x.along[0] - y.along[0] || (x.t.item.id < y.t.item.id ? -1 : 1));
      for (const w of wallRun.members) {
        const [w0, w1] = alongInterval(wallRun.frame!, w.t0, w.t1);
        const hit = talls.find(({ t, along: [t0, t1] }) =>
          meets(w0, w1, t0, t1, RUN_EPS) && meets(bottomOf(w), bottomOf(w) + w.height, bottomOf(t), bottomOf(t) + t.height, RUN_EPS));
        if (hit)
          block({
            code: 'RUN_STACK_CONFLICT', itemIds: [w.item.id, hit.t.item.id], message: 'This wall unit runs into a tall unit.',
            details: { runId: wallRun.run.id },
          });
      }
    }

  for (const c of layout.corners) {
    if (c.cornerModuleIds?.length || c.status === 'not-adjacent') {
      block({
        code: 'CORNER_MISMATCH', itemIds: c.cornerModuleIds ?? [], message: 'This kitchen corner does not fit the room corner.',
        details: { runId: c.owner, status: c.status, angleDeg: Math.round(c.angleDeg * 10) / 10, key: `${c.status}:${sideOf(c, c.owner)}` },
      });
      continue;
    }
    if (!c.checked) continue;
    const pair = [c.ownerItemId!, c.joinerItemId!];
    const ownerOffset = c.ownerOffset!, joinerOffset = c.joinerOffset!;
    if (!(ownerOffset >= c.ownerOffsetMin - RUN_EPS)) {
      if (c.type === 'BLIND' && ownerOffset >= c.ownerWallMin! - RUN_EPS)
        block({
          code: 'BLIND_CORNER_CLEARANCE', itemIds: [c.ownerItemId!], message: 'Pull the blind corner module further out so its door opens.',
          details: { runId: c.owner, overlap: mm(c.ownerOffsetMin - ownerOffset), key: `owner:${sideOf(c, c.owner)}` },
        });
      else
        block({
          code: 'CORNER_COLLISION', itemIds: pair, message: 'The modules at this corner collide.',
          details: { runId: c.owner, overlap: Number.isFinite(c.ownerOffsetMin) ? mm(c.ownerOffsetMin - ownerOffset) : 'unbounded', key: `owner:${sideOf(c, c.owner)}` },
        });
    } else if (c.linked && ownerOffset > c.ownerOffsetMin + CORNER_GAP_TOL)
      warn({
        code: 'CORNER_GAP', itemIds: [c.ownerItemId!], message: 'There is a gap at this kitchen corner.',
        details: { runId: c.owner, gap: mm(ownerOffset - c.ownerOffsetMin), suggestion: gapSuggestion(ownerOffset - c.ownerOffsetMin) },
      });
    if (!(joinerOffset >= c.joinerReserve - RUN_EPS))
      block({
        code: 'CORNER_COLLISION', itemIds: pair, message: 'The modules at this corner collide.',
        details: { runId: c.joiner, overlap: Number.isFinite(c.joinerReserve) ? mm(c.joinerReserve - joinerOffset) : 'unbounded', key: `joiner:${sideOf(c, c.joiner)}` },
      });
    else if (c.linked && joinerOffset > c.joinerReserve + CORNER_GAP_TOL)
      warn({
        code: 'CORNER_GAP', itemIds: [c.joinerItemId!], message: 'There is a gap at this kitchen corner.',
        details: { runId: c.joiner, gap: mm(joinerOffset - c.joinerReserve), suggestion: gapSuggestion(joinerOffset - c.joinerReserve) },
      });
    // O3: a plain butt joint whose owner module has fronts behind the joiner's front plane is a dead corner.
    const owner = layout.runs.get(c.owner)?.members.find((m) => m.item.id === c.ownerItemId);
    if (
      c.type === 'NONE' && owner && hasFronts(owner) && ownerOffset < c.ownerCoveredTo! - RUN_EPS && joinerOffset <= c.joinerReserve + CORNER_GAP_TOL
    )
      warn({ code: 'CORNER_DEAD', itemIds: [owner.item.id], message: 'Part of this module is hidden behind the corner.', details: { runId: c.owner } });
  }
  return issues;
}

/** The wall end of `runId` a corner is at: P (`runs[0]`) meets it at its wall end, Q at its wall start. */
const sideOf = (c: CornerResolution, runId: string) => (c.runs[1] === runId ? 'start' : 'end');

/** Fillers, end panels and panel-only wall fillers have no fronts that a corner could hide. */
function hasFronts(m: RunMember): boolean {
  if (m.moduleType === 'FILLER' || m.moduleType === 'END_PANEL' || m.moduleType === 'STORAGE_FILLER' || m.moduleType === 'STORAGE_END_PANEL') return false;
  return m.item.config?.options?.panelOnly !== true;
}

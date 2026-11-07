/**
 * CV3-03 §5.5 — the along-run editing operations (used by the 05a kitchen editor; pure and tested here). They return new
 * `runOffset`s and never touch a pose: the caller writes the offsets and re-derives (`applyRunPoses`).
 */
import type { KitchenRun, KitchenRunWallRef, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { wallsOf, type WallSegment } from '../polygon';
import { interiorWallFaces } from '../structureOpenings';
import { REATTACH_ANGLE_TOL, REATTACH_BAND, RUN_EPS, RUN_SNAP } from './constants';
import { isRunMemberItem } from './frame';
import { isDoorLike } from './openings';
import type { RunLayout, RunMember } from './types';

type Refusal = 'overflow' | 'occupied' | 'opening' | 'corner';
export type RunEditResult = { ok: true; offsets: Map<string, number> } | { ok: false; reason: Refusal };

/** The highest `t` a member may reach: the far wall end (or the free corner's reserve). */
const farLimit = (layout: RunLayout) => (layout.frame ? layout.frame.wallLength - layout.run.inset : Infinity);

export type RunSnapKind = 'fixed-end' | 'neighbour' | 'corner' | 'wall-end';

/**
 * Snaps a module of `width` dropped at `t` to the fixed end, a neighbour's edge, a corner limit or the free wall end
 * within `threshold` (nearest wins); otherwise `t` itself, never below 0. The free wall end (`wallLength - inset`) is a
 * target only when no corner limit stands at that end.
 */
export function snapAlongRun(
  layout: RunLayout,
  width: number,
  t: number,
  threshold = RUN_SNAP,
): { runOffset: number; snappedTo: RunSnapKind | null } {
  const candidates: [number, RunSnapKind][] = [];
  if (layout.cornerLimits.fixed !== undefined) candidates.push([layout.cornerLimits.fixed, 'corner']);
  else candidates.push([0, 'fixed-end']);
  if (layout.cornerLimits.free !== undefined) candidates.push([layout.cornerLimits.free - width, 'corner']);
  else if (layout.frame) candidates.push([farLimit(layout) - width, 'wall-end']);
  for (const m of layout.members) candidates.push([m.t1, 'neighbour'], [m.t0 - width, 'neighbour']);
  let best: { runOffset: number; snappedTo: RunSnapKind | null } = { runOffset: Math.max(0, t), snappedTo: null };
  // Inclusive: a gap of exactly `threshold` snaps (1e-6 m absorbs float noise on the 0.1 mm grid).
  let distance = threshold + 1e-6;
  for (const [value, kind] of candidates) {
    if (value < 0) continue;
    const d = Math.abs(value - t);
    // Nearest wins; on a tie the earlier candidate (corner, then fixed end, then neighbours).
    if (d < distance - 1e-12) {
      distance = d;
      best = { runOffset: value, snappedTo: kind };
    }
  }
  return best;
}

const crossesDoor = (layout: RunLayout, t0: number, t1: number, lowest: number) =>
  layout.openings.some(
    (o) => isDoorLike(o) && (layout.run.kind === 'BASE' || o.top > lowest) && Math.min(t1, o.t1) - Math.max(t0, o.t0) > 1e-6,
  );

/** Places `[runOffset, runOffset + width]` among `others`, rippling later members toward the far end if asked. */
function place(
  layout: RunLayout,
  others: readonly RunMember[],
  item: { id: string; width: number },
  runOffset: number,
  mode: 'ripple' | 'refuse',
): RunEditResult {
  const t0 = runOffset;
  const t1 = runOffset + item.width;
  if (t0 < -RUN_EPS) return { ok: false, reason: 'overflow' };
  if (layout.cornerLimits.fixed !== undefined && t0 < layout.cornerLimits.fixed - RUN_EPS) return { ok: false, reason: 'corner' };
  const offsets = new Map<string, number>([[item.id, runOffset]]);
  const moved: { t0: number; t1: number }[] = [{ t0, t1 }];
  const sorted = [...others].sort((a, b) => a.t0 - b.t0);
  let cursor = t1;
  for (const m of sorted) {
    if (m.t1 <= t0 + RUN_EPS) continue; // before the insertion point
    if (m.t0 < t0 - RUN_EPS) return { ok: false, reason: 'occupied' }; // straddles it
    if (m.t0 >= cursor - RUN_EPS) {
      cursor = Math.max(cursor, m.t1);
      continue;
    }
    if (mode === 'refuse') return { ok: false, reason: 'occupied' };
    offsets.set(m.item.id, cursor);
    moved.push({ t0: cursor, t1: cursor + m.width });
    cursor += m.width;
  }
  const lowest = Math.min(...layout.members.map((m) => (m.pose ?? m.item).position.y), Infinity);
  for (const span of moved) {
    if (span.t1 > farLimit(layout) + RUN_EPS) return { ok: false, reason: 'overflow' };
    if (layout.cornerLimits.free !== undefined && span.t1 > layout.cornerLimits.free + RUN_EPS) return { ok: false, reason: 'corner' };
    if (crossesDoor(layout, span.t0, span.t1, lowest)) return { ok: false, reason: 'opening' };
  }
  return { ok: true, offsets };
}

/** Inserts a module; `ripple` moves only the members beyond the insertion point, toward the far end. */
export function insertIntoRun(layout: RunLayout, item: { id: string; width: number }, runOffset: number, mode: 'ripple' | 'refuse'): RunEditResult {
  return place(layout, layout.members.filter((m) => m.item.id !== item.id), item, runOffset, mode);
}

/**
 * Removes a member. Only `close: true` moves the members beyond it toward the fixed end (by its width). `removeRun` is
 * true when the run is left empty: the caller then removes the run and the partner's reciprocal `corners` entry
 * (`filterSceneItems`).
 */
export function removeFromRun(layout: RunLayout, itemId: string, close: boolean): { offsets: Map<string, number>; removeRun: boolean } {
  const removed = layout.members.find((m) => m.item.id === itemId);
  const rest = layout.members.filter((m) => m.item.id !== itemId);
  const offsets = new Map<string, number>();
  if (removed && close)
    for (const m of rest) if (m.t0 >= removed.t1 - RUN_EPS) offsets.set(m.item.id, Math.max(0, m.t0 - removed.width));
  return { offsets, removeRun: rest.length === 0 };
}

/** Resizes a member in place; a wider member ripples the members beyond it. */
export function resizeInRun(layout: RunLayout, itemId: string, width: number): RunEditResult {
  const member = layout.members.find((m) => m.item.id === itemId);
  if (!member) return { ok: false, reason: 'occupied' };
  return place(layout, layout.members.filter((m) => m !== member), { id: itemId, width }, member.t0, 'ripple');
}

/** Moves a member to another offset; it does not push others (`occupied` when the place is taken). */
export function moveInRun(layout: RunLayout, itemId: string, runOffset: number): RunEditResult {
  const member = layout.members.find((m) => m.item.id === itemId);
  if (!member) return { ok: false, reason: 'occupied' };
  return place(layout, layout.members.filter((m) => m !== member), { id: itemId, width: member.width }, runOffset, 'refuse');
}

/**
 * The repair for a detached run: a room wall or interior-wall face (the swapped face included) parallel within 5° to the
 * members' cached facing, with every member's back face within `REATTACH_BAND` of it, and long enough for the run.
 * The nearest wins. Never applied automatically.
 */
export function suggestReattach(
  room: Pick<RoomDocument, 'floorPolygon' | 'walls' | 'structures'>,
  run: KitchenRun,
  scene: Pick<SceneDocument, 'items'>,
  _dims?: unknown,
): KitchenRunWallRef | null {
  const members = scene.items.filter((item) => isRunMemberItem(item, run.id) && item.config);
  if (!members.length) return null;
  const length = run.inset + Math.max(...members.map((m) => (m.runOffset ?? 0) + m.config!.width));
  const candidates: { ref: KitchenRunWallRef; wall: WallSegment }[] = [];
  if (room.walls && room.walls.length === room.floorPolygon.length)
    wallsOf(room.floorPolygon).forEach((wall, i) => candidates.push({ ref: { wallId: room.walls![i]!.id }, wall }));
  (room.structures ?? [])
    .filter((s) => s.kind === 'WALL')
    .forEach((s, k) => {
      const [a, b] = interiorWallFaces(s, k);
      candidates.push({ ref: { structureId: s.id, side: 'A' }, wall: a }, { ref: { structureId: s.id, side: 'B' }, wall: b });
    });
  const cosTol = Math.cos((REATTACH_ANGLE_TOL * Math.PI) / 180);
  let best: { ref: KitchenRunWallRef; score: number } | null = null;
  for (const { ref, wall } of candidates) {
    if (!(wall.length + RUN_EPS >= length)) continue;
    let score = 0;
    let fits = true;
    for (const m of members) {
      const front: Vec2 = [Math.sin(m.rotationY), Math.cos(m.rotationY)];
      if (front[0] * wall.inwardNormal[0] + front[1] * wall.inwardNormal[1] < cosTol) {
        fits = false;
        break;
      }
      const back: Vec2 = [m.position.x - (front[0] * m.config!.depth) / 2, m.position.z - (front[1] * m.config!.depth) / 2];
      const offWall = (back[0] - wall.start[0]) * wall.inwardNormal[0] + (back[1] - wall.start[1]) * wall.inwardNormal[1];
      const along = (back[0] - wall.start[0]) * wall.dir[0] + (back[1] - wall.start[1]) * wall.dir[1];
      if (Math.abs(offWall) > REATTACH_BAND || along < -REATTACH_BAND || along > wall.length + REATTACH_BAND) {
        fits = false;
        break;
      }
      score += Math.abs(offWall);
    }
    if (fits && (!best || score < best.score)) best = { ref, score };
  }
  return best?.ref ?? null;
}

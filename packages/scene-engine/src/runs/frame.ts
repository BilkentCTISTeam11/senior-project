/**
 * CV3-03 §5.1 — a run's frame on its wall or interior-wall face, or why it has none. Room walls are resolved by their
 * stable id (`resolveWall`, CV3-01a §3.3), faces by structure id and side, so a room edit, re-anchor or rotation never
 * changes the stored run.
 */
import type { KitchenRun, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { resolveWall } from '../wallIds';
import { RUN_EPS } from './constants';
import type { RunDetach, RunFrame, RunMemory, RunMemoryPose, RunSide } from './types';

/** The stored run members' poses of `scene` (03d review m1/m4), to pass as the memory of the next derivation. */
export function runMemoryOf(scene: Pick<SceneDocument, 'items'>): RunMemory {
  const memory = new Map<string, RunMemoryPose>();
  for (const item of scene.items)
    if (item.runId !== undefined && item.slot === undefined && !memory.has(item.id))
      memory.set(item.id, { position: item.position, rotationY: item.rotationY, ...(item.wallIndex !== undefined ? { wallIndex: item.wallIndex } : {}) });
  return memory;
}

type FrameRoom = Pick<RoomDocument, 'floorPolygon' | 'walls' | 'structures'>;

export const fixedSideOf = (run: Pick<KitchenRun, 'fixedEnd'>): RunSide => (run.fixedEnd === 'END' ? 'end' : 'start');
export const freeSideOf = (run: Pick<KitchenRun, 'fixedEnd'>): RunSide => (run.fixedEnd === 'END' ? 'start' : 'end');

/** The items that are placed members of `runId` by their fields alone (no slot guest). */
export const isRunMemberItem = (item: PlacedItem, runId: string): boolean => item.runId === runId && item.slot === undefined;

/**
 * Review m2: the items that move only with their run (`applyRunPoses`): run members and the slot guests of a member.
 * The room-edit hooks skip exactly these; a slot guest of a free configured host keeps moving with the hooks.
 */
export function runOwnedPredicate(scene: Pick<SceneDocument, 'items'>): (item: PlacedItem) => boolean {
  const members = new Set(scene.items.flatMap((item) => (item.runId !== undefined ? [item.id] : [])));
  return (item) => item.runId !== undefined || (item.slot !== undefined && members.has(item.slot.hostItemId));
}

/**
 * The frame of `run`, or `{ detached }`:
 * - `no-wall-ids` / `wall-missing`: the room has no wall ids, or the wall / structure is gone;
 * - `degenerate`: the wall is shorter than `RUN_EPS` or has no finite direction;
 * - `face-swapped` (interior faces only): the members' mean cached facing differs from the face normal by more than 90°
 *   (path dependent by design, m4: one 120° turn detaches, two 60° turns with a derivation in between do not);
 * - `corner-moved`: a `corners` entry at the fixed end names a run no longer on the adjacent room wall (a wall split or
 *   a deleted vertex), so the run never jumps to a new vertex.
 */
export function runFrame(
  room: FrameRoom,
  run: KitchenRun,
  scene: Pick<SceneDocument, 'items' | 'kitchenRuns'>,
  memory?: RunMemory,
): RunFrame | { detached: RunDetach } {
  const ref = run.wall;
  const resolved = resolveWall(room, ref);
  if (!resolved) {
    const noIds = 'wallId' in ref && (!room.walls || room.walls.length !== room.floorPolygon.length);
    return { detached: noIds ? 'no-wall-ids' : 'wall-missing' };
  }
  const wall = resolved.segment;
  const finite = [...wall.start, ...wall.dir, ...wall.inwardNormal].every(Number.isFinite);
  if (!finite || !(wall.length >= RUN_EPS)) return { detached: 'degenerate' };

  // Review m1: only an interior-wall face can swap (a structure turned by about π); a room wall's inward normal is fixed
  // by the polygon winding, so the cached facing of its members proves nothing there.
  if ('structureId' in ref) {
    let sx = 0;
    let sz = 0;
    // 03d review m1: with a memory (the stored scene), only stored members vote, with their stored (server-derived)
    // rotation; a new member never outvotes them, and a brand-new run has no vote and attaches.
    for (const item of scene.items) {
      if (!isRunMemberItem(item, run.id)) continue;
      const rotationY = memory ? memory.get(item.id)?.rotationY : item.rotationY;
      if (rotationY === undefined || !Number.isFinite(rotationY)) continue;
      sx += Math.sin(rotationY);
      sz += Math.cos(rotationY);
    }
    if (sx * wall.inwardNormal[0] + sz * wall.inwardNormal[1] < -1e-9) return { detached: 'face-swapped' };
  }

  const fixedSide = fixedSideOf(run);
  const partnerId = run.corners?.[fixedSide];
  if ('wallId' in ref && partnerId !== undefined && partnerId !== run.id) {
    const partner = scene.kitchenRuns?.find((r) => r.id === partnerId);
    if (partner) {
      const n = room.floorPolygon.length;
      const expected = fixedSide === 'start' ? (resolved.index - 1 + n) % n : (resolved.index + 1) % n;
      const at = 'wallId' in partner.wall ? resolveWall(room, partner.wall) : null;
      if (!at || at.index !== expected) return { detached: 'corner-moved' };
    }
  }

  const sigma = run.fixedEnd === 'END' ? -1 : 1;
  return {
    runId: run.id,
    kind: run.kind,
    wall,
    roomWallIndex: 'wallId' in ref ? resolved.index : null,
    ...('structureId' in ref ? { structureId: ref.structureId } : {}),
    sigma,
    fixedAlong: sigma === 1 ? run.inset : wall.length - run.inset,
    wallLength: wall.length,
  };
}

/** A member interval `[t0, t1]` as along-wall metres from the wall start, ascending. */
export function alongInterval(frame: Pick<RunFrame, 'fixedAlong' | 'sigma'>, t0: number, t1: number): [number, number] {
  const a = frame.fixedAlong + frame.sigma * t0;
  const b = frame.fixedAlong + frame.sigma * t1;
  return a <= b ? [a, b] : [b, a];
}

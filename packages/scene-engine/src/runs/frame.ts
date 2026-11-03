/**
 * CV3-03 §5.1 — a run's frame on its wall or interior-wall face, or why it has none. Room walls are resolved by their
 * stable id (`resolveWall`, CV3-01a §3.3), faces by structure id and side, so a room edit, re-anchor or rotation never
 * changes the stored run.
 */
import type { KitchenRun, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { resolveWall } from '../wallIds';
import { RUN_EPS } from './constants';
import type { RunDetach, RunFrame, RunSide } from './types';

type FrameRoom = Pick<RoomDocument, 'floorPolygon' | 'walls' | 'structures'>;

export const fixedSideOf = (run: Pick<KitchenRun, 'fixedEnd'>): RunSide => (run.fixedEnd === 'END' ? 'end' : 'start');
export const freeSideOf = (run: Pick<KitchenRun, 'fixedEnd'>): RunSide => (run.fixedEnd === 'END' ? 'start' : 'end');

/** The items that are placed members of `runId` by their fields alone (no slot guest). */
export const isRunMemberItem = (item: PlacedItem, runId: string): boolean => item.runId === runId && item.slot === undefined;

/**
 * The frame of `run`, or `{ detached }`:
 * - `no-wall-ids` / `wall-missing`: the room has no wall ids, or the wall / structure is gone;
 * - `degenerate`: the wall is shorter than `RUN_EPS` or has no finite direction;
 * - `face-swapped`: the members' mean cached facing differs from the wall's inward normal by more than 90° (path
 *   dependent by design, m4: one 120° rotation detaches, two 60° rotations with a save in between do not);
 * - `corner-moved`: a `corners` entry at the fixed end names a run no longer on the adjacent room wall (a wall split or
 *   a deleted vertex), so the run never jumps to a new vertex.
 */
export function runFrame(room: FrameRoom, run: KitchenRun, scene: Pick<SceneDocument, 'items' | 'kitchenRuns'>): RunFrame | { detached: RunDetach } {
  const ref = run.wall;
  const resolved = resolveWall(room, ref);
  if (!resolved) {
    const noIds = 'wallId' in ref && (!room.walls || room.walls.length !== room.floorPolygon.length);
    return { detached: noIds ? 'no-wall-ids' : 'wall-missing' };
  }
  const wall = resolved.segment;
  const finite = [...wall.start, ...wall.dir, ...wall.inwardNormal].every(Number.isFinite);
  if (!finite || !(wall.length >= RUN_EPS)) return { detached: 'degenerate' };

  let sx = 0;
  let sz = 0;
  for (const item of scene.items)
    if (isRunMemberItem(item, run.id) && Number.isFinite(item.rotationY)) {
      sx += Math.sin(item.rotationY);
      sz += Math.cos(item.rotationY);
    }
  if (sx * wall.inwardNormal[0] + sz * wall.inwardNormal[1] < -1e-9) return { detached: 'face-swapped' };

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

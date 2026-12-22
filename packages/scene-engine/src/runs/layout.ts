/**
 * CV3-03 §5.2 and §5.6 — run layout and derived poses. Every member pose is derived from the run's frame and the
 * member's `runOffset` (I5); reflow after a room or structure edit is simply a re-derivation, and nothing stored on a run
 * or a member changes.
 */
import type { KitchenRun, PlacedItem, RoomDocument, SceneDocument, Vec3 } from '@keyif/scene-schema';
import { footprintCorners } from '../geometry';
import { minCeilingOverFootprint, type CeilingMembersField } from '../ceilingSurface';
import { floorElevationAt } from '../raisedAreas';
import { isStorageEntry, type ConfigLineKind, type TemplateCatalog } from '../templateCatalog';
import { FILLER_RANGE, POSE_EPS, RUN_EPS } from './constants';
import { resolveCorners } from './corners';
import { fixedSideOf, freeSideOf, runFrame } from './frame';
import { openingSpans } from './openings';
import type { GapSuggestion, MemberPose, RunGap, RunLayout, RunMember, RunMemory, RunsLayout } from './types';

type RunsRoom = Pick<
  RoomDocument,
  'floorPolygon' | 'walls' | 'structures' | 'raisedAreas' | 'ceilingAreas' | 'ceilingHeight' | 'ceilingFrame' | 'openings' | 'structureOpenings'
> &
  CeilingMembersField;
type RunsScene = Pick<SceneDocument, 'items' | 'kitchenRuns'>;
/** Kept for the §5.2 signature: member sizes come from their own `config`, never from the product catalogue. */
type Dims = ReadonlyMap<string, unknown> | null | undefined;

export function gapSuggestion(width: number): GapSuggestion {
  return width < FILLER_RANGE[0] ? 'shift' : width <= FILLER_RANGE[1] ? 'filler' : 'module';
}

const finitePose = (pose: MemberPose) =>
  Number.isFinite(pose.position.x) && Number.isFinite(pose.position.y) && Number.isFinite(pose.position.z) && Number.isFinite(pose.rotationY);

function layoutRun(
  room: RunsRoom,
  scene: RunsScene,
  run: KitchenRun,
  templates: TemplateCatalog | null | undefined,
  memory?: RunMemory,
): RunLayout {
  const resolved = runFrame(room, run, scene, memory);
  const frame = 'detached' in resolved ? null : resolved;
  let detach = 'detached' in resolved ? resolved.detached : undefined;
  const members: RunMember[] = [];
  let lineKind: ConfigLineKind | null = null;
  for (const item of scene.items) {
    if (item.runId !== run.id || item.slot !== undefined || !item.config || item.runOffset === undefined) continue;
    const entry = templates?.get(item.productId);
    if (entry && lineKind === null) lineKind = isStorageEntry(entry) ? 'STORAGE' : 'KITCHEN';
    const { width, depth, height } = item.config;
    members.push({
      item, moduleType: entry?.moduleType ?? null, lineId: entry?.lineId ?? null, width, depth, height,
      t0: item.runOffset, t1: item.runOffset + width, derived: false,
    });
  }
  members.sort((a, b) => a.t0 - b.t0 || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0));

  if (frame) {
    const { wall } = frame;
    const n = wall.inwardNormal;
    const rotationY = Math.atan2(n[0], n[1]) + 0; // + 0: never −0
    const centre = (m: RunMember) => {
      const along = frame.fixedAlong + frame.sigma * (m.t0 + m.width / 2);
      return {
        x: wall.start[0] + wall.dir[0] * along + n[0] * (m.depth / 2),
        z: wall.start[1] + wall.dir[1] * along + n[1] * (m.depth / 2),
      };
    };
    if (run.kind === 'BASE') {
      for (const m of members) {
        if (m.moduleType === null) continue; // m6: an unknown template keeps its cached pose
        const { x, z } = centre(m);
        m.pose = { position: { x, y: floorElevationAt(room, x, z), z }, rotationY };
        m.derived = true;
      }
    } else {
      // O1: top-aligned at the line's wall-unit bottom plus the tallest member, under the lowest local ceiling.
      const known = members.filter((m) => m.moduleType !== null && templates?.get(m.item.productId)?.lineCarcassKnown === true);
      if (known.length) {
        const bottom = templates!.get(known[0]!.item.productId)!.lineCarcass.wallUnitBottom;
        let ceiling = Infinity;
        for (const m of known) {
          const { x, z } = centre(m);
          // CV2-23 C0c: per member footprint, then the line minimum.
          ceiling = Math.min(ceiling, minCeilingOverFootprint(room, footprintCorners({ cx: x, cz: z, width: m.width, depth: m.depth, rotationY })));
        }
        const top = Math.min(bottom + Math.max(...known.map((m) => m.height)), ceiling);
        for (const m of known) {
          const { x, z } = centre(m);
          m.pose = {
            position: { x, y: top - m.height, z },
            rotationY,
            ...(frame.roomWallIndex !== null ? { wallIndex: frame.roomWallIndex } : {}),
          };
          m.derived = true;
        }
      }
    }
    // I9: a non-finite pose is never written; the run is detached as degenerate and every member keeps its cache.
    if (members.some((m) => m.pose && !finitePose(m.pose))) {
      detach = 'degenerate';
      for (const m of members) {
        m.derived = false;
        delete m.pose;
      }
    }
  }

  const attached = frame !== null && detach === undefined;
  let far = members.reduce((max, m) => Math.max(max, m.t1), 0);
  if (attached && run.corners?.[freeSideOf(run)] !== undefined) far = Math.max(far, frame.wallLength - run.inset);
  const gaps: RunGap[] = [];
  let cursor: number | null = run.corners?.[fixedSideOf(run)] !== undefined ? null : 0;
  for (const m of members) {
    if (cursor !== null && m.t0 - cursor > RUN_EPS) gaps.push({ t0: cursor, width: m.t0 - cursor, suggestion: gapSuggestion(m.t0 - cursor) });
    cursor = Math.max(cursor ?? m.t1, m.t1);
  }
  return {
    run,
    lineKind,
    frame: attached ? frame : null,
    ...(detach ? { detach } : {}),
    members,
    extent: [0, far],
    gaps,
    openings: attached ? openingSpans(room, frame) : [],
    cornerLimits: {},
  };
}

/**
 * §5.2: every run's frame, members (by `t0`), extent, gaps and openings, the corners, the member index and the D10 fade
 * map. A run id that repeats is laid out once (the first; `RUN_DUPLICATE_ID` is structural).
 */
export function layoutRuns(room: RunsRoom, scene: RunsScene, _dims?: Dims, templates?: TemplateCatalog | null, memory?: RunMemory): RunsLayout {
  const runs = new Map<string, RunLayout>();
  for (const run of scene.kitchenRuns ?? []) if (!runs.has(run.id)) runs.set(run.id, layoutRun(room, scene, run, templates, memory));
  const corners = resolveCorners(room, runs);
  const memberOf = new Map<string, string>();
  const fadeWall = new Map<string, number>();
  for (const layout of runs.values())
    for (const m of layout.members) {
      memberOf.set(m.item.id, layout.run.id);
      if (layout.frame?.roomWallIndex !== undefined && layout.frame.roomWallIndex !== null)
        fadeWall.set(m.item.id, layout.frame.roomWallIndex);
    }
  // Guests follow their root's fade: slot guests of a member, and SURFACE guests whose root is a member.
  const byId = new Map(scene.items.map((item) => [item.id, item] as const));
  const rootWall = (item: PlacedItem, depth = 0): number | undefined => {
    if (depth > 8) return undefined;
    const direct = fadeWall.get(item.id);
    if (direct !== undefined && item.runId !== undefined) return direct;
    const hostId = item.slot?.hostItemId ?? (item.anchor === 'SURFACE' ? item.parentItemId : undefined);
    const host = hostId === undefined ? undefined : byId.get(hostId);
    return host ? rootWall(host, depth + 1) : undefined;
  };
  for (const item of scene.items)
    if (!fadeWall.has(item.id) && (item.slot || item.parentItemId)) {
      const wall = rootWall(item);
      if (wall !== undefined) fadeWall.set(item.id, wall);
    }
  return { runs, corners, memberOf, fadeWall };
}

const moved = (a: Vec3, b: Vec3) => Math.abs(a.x - b.x) > POSE_EPS || Math.abs(a.y - b.y) > POSE_EPS || Math.abs(a.z - b.z) > POSE_EPS;
const angleDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** Rigid carry (I6): `guest' = hostAfter ∘ hostBefore⁻¹ ∘ guestBefore`. */
function carry(hostBefore: PlacedItem, hostAfter: Pick<PlacedItem, 'position' | 'rotationY'>, guestBefore: PlacedItem) {
  const delta = hostAfter.rotationY - hostBefore.rotationY;
  const c = Math.cos(delta);
  const s = Math.sin(delta);
  const dx = guestBefore.position.x - hostBefore.position.x;
  const dz = guestBefore.position.z - hostBefore.position.z;
  return {
    position: {
      x: hostAfter.position.x + dx * c + dz * s,
      y: hostAfter.position.y + guestBefore.position.y - hostBefore.position.y,
      z: hostAfter.position.z - dx * s + dz * c,
    },
    rotationY: guestBefore.rotationY + delta,
  };
}

/** `applyRunPoses` and the layout it derived from (`validateScene` builds the layout once). */
export function deriveRuns<S extends RunsScene>(
  room: RunsRoom,
  scene: S,
  dims?: Dims,
  templates?: TemplateCatalog | null,
  before: RunsScene = scene,
  memory?: RunMemory,
): { scene: S; layout: RunsLayout } {
  const layout = layoutRuns(room, scene, dims, templates, memory);
  if (!scene.kitchenRuns?.length) return { scene, layout };
  const poses = new Map<PlacedItem, MemberPose>();
  for (const run of layout.runs.values())
    for (const m of run.members) {
      if (m.derived && m.pose) poses.set(m.item, m.pose);
      // 03d review m4: a member of a detached run keeps its stored pose (the client cannot move it while detached).
      else if (!run.frame && memory?.has(m.item.id)) poses.set(m.item, memory.get(m.item.id)!);
    }
  if (!poses.size) return { scene, layout };

  let changed = false;
  const hostAfter = new Map<string, PlacedItem>();
  const items = scene.items.map((item) => {
    const pose = poses.get(item);
    if (!pose) return item;
    const wallChanged = pose.wallIndex !== item.wallIndex;
    if (!wallChanged && !moved(pose.position, item.position) && angleDiff(pose.rotationY, item.rotationY) <= 1e-9) {
      hostAfter.set(item.id, item);
      return item;
    }
    changed = true;
    const { wallIndex: _wallIndex, ...rest } = item;
    const next: PlacedItem = { ...rest, position: pose.position, rotationY: pose.rotationY, ...(pose.wallIndex !== undefined ? { wallIndex: pose.wallIndex } : {}) };
    hostAfter.set(item.id, next);
    return next;
  });

  // I6: guests move rigidly with their host, from the pre-edit (`before`) poses of host and guest: slot guests and
  // (review B1) SURFACE guests, recessed ones included, transitively (a guest on a guest of a member).
  const beforeById = new Map<string, PlacedItem>();
  for (const item of before.items) if (!beforeById.has(item.id)) beforeById.set(item.id, item);
  const sceneById = new Map<string, PlacedItem>();
  for (const item of scene.items) if (!sceneById.has(item.id)) sceneById.set(item.id, item);
  const hostOf = (item: PlacedItem) =>
    item.runId !== undefined ? undefined : item.slot ? item.slot.hostItemId : item.anchor === 'SURFACE' ? item.parentItemId : undefined;
  const carried = [...items];
  const done = new Set<number>();
  for (let grew = true; grew; ) {
    grew = false;
    carried.forEach((guest, index) => {
      if (done.has(index)) return;
      const hostId = hostOf(guest);
      const host = hostId === undefined ? undefined : hostAfter.get(hostId);
      if (!host) return;
      done.add(index);
      grew = true;
      const pair =
        beforeById.has(guest.id) && beforeById.has(host.id)
          ? [beforeById.get(host.id)!, beforeById.get(guest.id)!]
          : [sceneById.get(host.id)!, guest];
      const next = carry(pair[0]!, host, pair[1]!);
      const wallIndex = guest.anchor === 'WALL' && host.wallIndex !== undefined ? host.wallIndex : guest.wallIndex;
      let result = guest;
      if (
        Number.isFinite(next.position.x + next.position.y + next.position.z + next.rotationY) &&
        (moved(next.position, guest.position) || angleDiff(next.rotationY, guest.rotationY) > 1e-9 || wallIndex !== guest.wallIndex)
      ) {
        changed = true;
        result = { ...guest, ...next, ...(wallIndex !== undefined ? { wallIndex } : {}) };
        carried[index] = result;
      }
      if (!hostAfter.has(guest.id)) hostAfter.set(guest.id, result);
    });
  }
  return { scene: changed ? { ...scene, items: carried } : scene, layout };
}

/**
 * §5.2 (I5, I6, I9): the scene with every derivable member pose written (`position`, `rotationY`, `wallIndex`) and the
 * slot and SURFACE guests of members carried rigidly with their hosts from the `before` poses. Never changes `runOffset`, `inset`, widths or any
 * other user field. Returns the same object when nothing moves by more than 1e-4 m; idempotent.
 */
export function applyRunPoses<S extends RunsScene>(
  room: RunsRoom,
  scene: S,
  dims?: Dims,
  templates?: TemplateCatalog | null,
  before: RunsScene = scene,
  memory?: RunMemory,
): S {
  return deriveRuns(room, scene, dims, templates, before, memory).scene;
}

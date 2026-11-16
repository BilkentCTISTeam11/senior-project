import { rotateY, StairParamsSchema, type Vec2 } from '@keyif/scene-schema';

/**
 * P3-3d (docs/tasks/mobile/P3-3d-manual-placement.md section 6): manual placement of scanned rooms on the home plan. Pure; the
 * web, the phone and the API share these functions, so the preview a user sees is the write the server makes.
 *
 * A placement is the stored transform of a space: room-local -> home frame is `spaceToHome`, i.e. `R(rotationY)(local) + (x, z)`
 * with `R(theta)(x, z) = (x cos theta + z sin theta, -x sin theta + z cos theta)` (`rotateY`). A positive `rotationY` turns the room
 * counter-clockwise on the plan (x right, z down). Only `x`, `z` and `rotationY` are stored; the UI pivot is the room's centroid.
 *
 * A draft holds only the poses the user set (space id -> pose). `applyPlacementDraft` lays it over a home, and rebases every
 * STAIR whose LOWER space moved with `rebaseStairParams`: stair params are in the home frame, so without it the stair would stay
 * behind. The server uses the same two functions (`placementMoved`, `placementStairRewrites`) for `PUT /homes/:id/placements`.
 */

export interface PlacementPose {
  x: number;
  z: number;
  rotationY: number;
}

/** Space id -> the pose the user gave it. */
export type PlacementDraft = Readonly<Record<string, PlacementPose>>;

/** A pose that differs from the stored one by no more than this (metres / radians) is not a move. */
export const PLACEMENT_EPS = 1e-6;
/** Nudges of the same gesture within this window share one undo step. */
export const PLACEMENT_NUDGE_COALESCE_MS = 500;
/** The undo history keeps this many steps. */
export const PLACEMENT_HISTORY_CAP = 100;

export interface PlacementSpaceLike extends PlacementPose {
  id: string;
  placed: boolean;
}

export interface PlacementConnectionLike {
  id: string;
  kind?: string;
  spaceAId: string;
  spaceBId: string | null;
  params?: unknown;
}

export const placementPoseOf = (s: PlacementPose): PlacementPose => ({ x: s.x, z: s.z, rotationY: s.rotationY });

/**
 * True when the two poses differ by more than `eps` in x, z or rotation. Rotations are compared as angles: a turn of 2 pi (or
 * pi against -pi) is no difference.
 */
export function placementPoseChanged(a: PlacementPose, b: PlacementPose, eps = PLACEMENT_EPS): boolean {
  return (
    Math.abs(a.x - b.x) > eps ||
    Math.abs(a.z - b.z) > eps ||
    Math.abs(placementNormaliseAngle(a.rotationY - b.rotationY)) > eps
  );
}

/**
 * The draft entry of `id` as it counts: an entry equal to the stored pose of a PLACED space is the same as no entry (it moves
 * nothing); an unplaced space always counts, because giving it any pose places it. Ids that are not in `base` always count.
 */
function placementEffectiveEntry(draft: PlacementDraft, id: string, base: ReadonlyMap<string, PlacementSpaceLike> | undefined, eps: number): PlacementPose | undefined {
  const pose = draft[id];
  if (!pose) return undefined;
  const stored = base?.get(id);
  if (stored && stored.placed && !placementPoseChanged(placementPoseOf(stored), pose, eps)) return undefined;
  return pose;
}

/**
 * Equality of two drafts (same ids, poses equal within `eps`). With `base` (the stored spaces), an entry that equals the stored pose
 * of a placed space counts as absent, so {} equals a draft of no-op entries (an unplaced space's entry is a real move).
 */
export function placementDraftEquals(a: PlacementDraft, b: PlacementDraft, eps = PLACEMENT_EPS, base?: readonly PlacementSpaceLike[]): boolean {
  const byId = base ? new Map(base.map((s) => [s.id, s])) : undefined;
  const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const id of ids) {
    const pa = placementEffectiveEntry(a, id, byId, eps);
    const pb = placementEffectiveEntry(b, id, byId, eps);
    if (pa === undefined || pb === undefined) {
      if (pa !== pb) return false;
    } else if (placementPoseChanged(pa, pb, eps)) return false;
  }
  return true;
}

export interface PlacementMove {
  spaceId: string;
  from: PlacementPose;
  to: PlacementPose;
  /** The space was `placed` before: false = it sits at its stored coordinates only because a capture left it unplaced. */
  wasPlaced: boolean;
}

/**
 * The spaces a draft really moves, in `base` order. A pose equal to the stored one within `PLACEMENT_EPS` is a no-op and is
 * dropped (it keeps `captureManaged`), EXCEPT for an unplaced space: giving it any pose, even its stored coordinates, places
 * it. Ids that are not in `base` are ignored.
 */
export function placementMoved(base: readonly PlacementSpaceLike[], draft: PlacementDraft, eps = PLACEMENT_EPS): PlacementMove[] {
  const out: PlacementMove[] = [];
  for (const s of base) {
    const to = draft[s.id];
    if (!to) continue;
    const from = placementPoseOf(s);
    if (s.placed && !placementPoseChanged(from, to, eps)) continue;
    out.push({ spaceId: s.id, from, to: placementPoseOf(to), wasPlaced: s.placed });
  }
  return out;
}

/** Radians brought into (-pi, pi]. */
export function placementNormaliseAngle(a: number): number {
  let r = a % (2 * Math.PI);
  if (r > Math.PI) r -= 2 * Math.PI;
  else if (r <= -Math.PI) r += 2 * Math.PI;
  return r;
}

/**
 * The pose that results from turning a placed room by `delta` radians (rotateY sense: positive = counter-clockwise on the plan)
 * about the home-frame point `pivot`: every home point `h` of the room goes to `R(delta)(h - pivot) + pivot`.
 */
export function rotateAbout(pose: PlacementPose, pivot: Vec2, delta: number): PlacementPose {
  const [dx, dz] = rotateY([pose.x - pivot[0], pose.z - pivot[1]], delta);
  return { x: dx + pivot[0], z: dz + pivot[1], rotationY: pose.rotationY + delta };
}

/** The pose moved by (dx, dz) in the home frame. */
export const translatePose = (pose: PlacementPose, dx: number, dz: number): PlacementPose => ({ ...pose, x: pose.x + dx, z: pose.z + dz });

/** Area centroid of a simple polygon (the vertex mean when it is degenerate), room-local. The UI pivot of a room. */
export function placementPivot(polygon: readonly Vec2[]): Vec2 {
  let a2 = 0, cx = 0, cz = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i]!;
    const q = polygon[(i + 1) % polygon.length]!;
    const cross = p[0] * q[1] - q[0] * p[1];
    a2 += cross;
    cx += (p[0] + q[0]) * cross;
    cz += (p[1] + q[1]) * cross;
  }
  if (Math.abs(a2) < 1e-12) {
    const n = polygon.length || 1;
    return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * a2), cz / (3 * a2)];
}

/** Room-local point -> home frame under a pose. */
export function placementToHome(pose: PlacementPose, local: readonly [number, number]): Vec2 {
  const [rx, rz] = rotateY(local, pose.rotationY);
  return [rx + pose.x, rz + pose.z];
}

export interface PlacementShift {
  /** Home-frame x and z (m) of where a room-local reference point (the centroid) went. */
  dx: number;
  dz: number;
  /** Rotation in degrees, counter-clockwise on the plan, within (-180, 180]. */
  rotationDeg: number;
}

/** "Kayma": how far a pose is from the stored one, measured at `reference` (room-local; the centroid). */
export function placementShift(from: PlacementPose, to: PlacementPose, reference: readonly [number, number]): PlacementShift {
  const a = placementToHome(from, reference);
  const b = placementToHome(to, reference);
  return { dx: b[0] - a[0], dz: b[1] - a[1], rotationDeg: (placementNormaliseAngle(to.rotationY - from.rotationY) * 180) / Math.PI };
}

/**
 * Re-bases stair params when the stair's lower space moves from `from` to `to`: the stair keeps its place in the room.
 * `origin' = R(phi)(origin - p0) + p1`, `direction' = direction + phi`, `phi = r1 - r0` (p0, r0 / p1, r1 = position and rotation of
 * the space before / after). This is `spaceToHome(new, l) = R(phi)(spaceToHome(old, l) - p0) + p1`. It holds for the radial types too
 * (their `direction` is the start angle in the same sense). Only `origin` and `direction` change; every other key is kept as stored
 * (the result is the raw object spread, never normalised params).
 */
export function rebaseStairParams<T extends { origin: readonly [number, number]; direction: number }>(params: T, from: PlacementPose, to: PlacementPose): T {
  const phi = to.rotationY - from.rotationY;
  const [rx, rz] = rotateY([params.origin[0] - from.x, params.origin[1] - from.z], phi);
  return { ...params, origin: [rx + to.x, rz + to.z] as [number, number], direction: params.direction + phi };
}

export interface PlacementStairRewrite {
  connectionId: string;
  /** The stored params object with only `origin` and `direction` replaced. */
  params: Record<string, unknown>;
}

export interface PlacementStairRewrites {
  rewrites: PlacementStairRewrite[];
  /** Stairs whose re-based params no longer pass `StairParamsSchema` (origin out of range): the write must be refused. */
  invalid: string[];
  /** Stairs of a moved lower space whose stored params do not pass `StairParamsSchema`: left as they are (never blocks). */
  unreadable?: string[];
}

/**
 * The STAIR connections a draft rewrites: those whose LOWER space (A) moves, whether or not it was placed before (the stair was
 * authored against the stored pose of the room, (0, 0, 0) for an unplaced one, so it is re-based from that pose too; when the draft
 * gives an unplaced room exactly its stored pose nothing changes and nothing is rewritten). A moved UPPER space does not move the
 * stair. Stairs without params or without a second space are left untouched and never block; stairs of a moved lower space whose
 * params do not parse are left untouched and listed in `unreadable` (the server logs them).
 */
export function placementStairRewrites(
  base: readonly PlacementSpaceLike[],
  draft: PlacementDraft,
  connections: readonly PlacementConnectionLike[],
): PlacementStairRewrites {
  const moved = new Map(placementMoved(base, draft).filter((m) => placementPoseChanged(m.from, m.to)).map((m) => [m.spaceId, m]));
  const rewrites: PlacementStairRewrite[] = [];
  const invalid: string[] = [];
  const unreadable: string[] = [];
  if (moved.size === 0) return { rewrites, invalid, unreadable };
  for (const c of connections) {
    if (c.kind !== 'STAIR' || c.spaceBId === null) continue;
    const move = moved.get(c.spaceAId);
    if (!move) continue;
    if (c.params === null || c.params === undefined || typeof c.params !== 'object' || Array.isArray(c.params)) continue;
    if (!StairParamsSchema.safeParse(c.params).success) {
      unreadable.push(c.id);
      continue;
    }
    const next = rebaseStairParams(c.params as { origin: [number, number]; direction: number } & Record<string, unknown>, move.from, move.to);
    if (!StairParamsSchema.safeParse(next).success) invalid.push(c.id);
    else rewrites.push({ connectionId: c.id, params: next });
  }
  return { rewrites, invalid, unreadable };
}

/**
 * The home with a draft laid over it: moved spaces get the draft pose and `placed: true`, and the stairs of moved lower spaces are
 * re-based (see `placementStairRewrites`). Unmoved spaces and connections keep their object identity. A stair whose re-based params
 * would be invalid is left as it is.
 */
export function applyPlacementDraft<S extends PlacementSpaceLike, C extends PlacementConnectionLike, I extends { spaces: readonly S[]; connections: readonly C[] }>(
  input: I,
  draft: PlacementDraft,
): I {
  const moved = new Map(placementMoved(input.spaces, draft).map((m) => [m.spaceId, m.to]));
  if (moved.size === 0) return input;
  const { rewrites } = placementStairRewrites(input.spaces, draft, input.connections);
  const byConnection = new Map(rewrites.map((r) => [r.connectionId, r.params]));
  return {
    ...input,
    spaces: input.spaces.map((s) => (moved.has(s.id) ? { ...s, ...moved.get(s.id)!, placed: true } : s)),
    connections: input.connections.map((c) => (byConnection.has(c.id) ? { ...c, params: byConnection.get(c.id) } : c)),
  };
}

// ───────────────────────── undo history ─────────────────────────

/**
 * Undo history of a draft. One step per gesture end; nudges that follow each other within `PLACEMENT_NUDGE_COALESCE_MS` share a step.
 * `at` (a millisecond timestamp) is always passed in, so the module stays pure.
 *
 * `base` (the stored spaces, optional) lets the history see that a draft entry equal to the stored pose of a placed space is no
 * move at all: {} and {a: stored pose of a} are the same draft, so committing the second is not a step.
 */
export interface PlacementHistory {
  past: PlacementDraft[];
  present: PlacementDraft;
  /** Timestamp of the last nudge commit; null after any other commit. */
  nudgedAt: number | null;
  base?: readonly PlacementSpaceLike[];
}

export function createPlacementHistory(initial: PlacementDraft = {}, base?: readonly PlacementSpaceLike[]): PlacementHistory {
  return base ? { past: [], present: initial, nudgedAt: null, base } : { past: [], present: initial, nudgedAt: null };
}

/**
 * Commits `next` as the present draft. An unchanged draft (entries equal to the stored pose count as absent, see `base`) is not a
 * step. A nudge that follows another within the coalescing window joins its step; when that brings the draft back to the step
 * before, the step is dropped.
 */
export function placementCommit(history: PlacementHistory, next: PlacementDraft, options: { at: number; nudge?: boolean }): PlacementHistory {
  if (placementDraftEquals(history.present, next, PLACEMENT_EPS, history.base)) return history;
  const nudge = options.nudge === true;
  if (nudge && history.nudgedAt !== null && options.at - history.nudgedAt <= PLACEMENT_NUDGE_COALESCE_MS && history.past.length > 0) {
    const before = history.past[history.past.length - 1]!;
    if (placementDraftEquals(before, next, PLACEMENT_EPS, history.base)) return { ...history, past: history.past.slice(0, -1), present: before, nudgedAt: null };
    return { ...history, past: history.past, present: next, nudgedAt: options.at };
  }
  const past = [...history.past, history.present];
  if (past.length > PLACEMENT_HISTORY_CAP) past.splice(0, past.length - PLACEMENT_HISTORY_CAP);
  return { ...history, past, present: next, nudgedAt: nudge ? options.at : null };
}

export const placementCanUndo = (history: PlacementHistory): boolean => history.past.length > 0;

/** One step back; the history is returned unchanged when there is none. */
export function placementUndo(history: PlacementHistory): PlacementHistory {
  if (history.past.length === 0) return history;
  return { ...history, past: history.past.slice(0, -1), present: history.past[history.past.length - 1]!, nudgedAt: null };
}

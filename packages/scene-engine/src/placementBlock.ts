import { rotateY, type Vec2 } from '@keyif/scene-schema';
import { STRIP_GAP, type HomePlanRoom, type PlanBounds } from './homePlan';
import type { NestedPair } from './nestedPairs';
import { placementNormaliseAngle, placementToHome, rotateAbout, type PlacementDraft, type PlacementPose } from './placementDraft';
import type { SharedWalls } from './sharedWalls';

/**
 * P3-5b (docs/tasks/mobile/P3-5-resume-later.md, Rev 2, D5, D9, D10, D11): the BLOCK of rooms that one scan session added to a home
 * and that is placed on the plan as one rigid piece. Pure; the phone, the web and the API share it.
 *
 * A block member keeps its SESSION-frame pose (the pose the room had in the scan session's own frame, stored on the server as
 * `session_pose`). A `BlockPose { dx, dz, yaw }` is the home pose of the session frame itself: a rigid motion in the plane, with
 *
 *   x' = R(yaw)(x, z) + (dx, dz)      rotationY' = rotationY + yaw      R = `rotateY`
 *
 * which is exactly `applyResumeGroup` of apps/mobile/src/capture/homePlacement.ts without its 1 mm rounding and without `dy` (D11:
 * a block never moves vertically). The functions do not round and do not normalise `rotationY` (the sum is the same as the
 * phone's); only `blockPoseFromMember` returns a yaw in (-pi, pi]. Every function is deterministic.
 */

/** The home pose of the session frame: a turn of `yaw` radians (`rotateY` sense) and a shift of (dx, dz) metres. */
export interface BlockPose {
  dx: number;
  dz: number;
  yaw: number;
}
export const BLOCK_IDENTITY: BlockPose = { dx: 0, dz: 0, yaw: 0 };

/** `HomeSpaceView.sessionPose`: the space origin's pose in its scan session's frame, and the session's key. */
export interface BlockSessionPose {
  key: string;
  x: number;
  z: number;
  rotationY: number;
}

/** What a block needs of a room: its shape and openings (the door snap and the start pose read them). */
export type BlockRoom = Pick<HomePlanRoom, 'floorPolygon' | 'openings' | 'structures' | 'structureOpenings'> & { invalid?: boolean };

/** A space as the clients hold it (structurally a `HomePlanSpace` plus `sessionPose`). */
export interface BlockSpaceLike {
  id: string;
  levelId: string;
  elevation: number;
  placed: boolean;
  sessionPose?: BlockSessionPose | null;
  room: BlockRoom;
}

/** A member of a block: its session-frame pose, its level and floor offset, and its room. */
export interface BlockMember {
  id: string;
  levelId: string;
  elevation: number;
  pose: PlacementPose;
  room: BlockRoom;
}
export interface SessionBlock {
  key: string;
  /** Sorted by space id. */
  members: BlockMember[];
}

const finite = (n: number) => Number.isFinite(n);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * D5: the blocks of a home: the live UNPLACED spaces with a session pose, grouped by the pose's key (one space is a valid block; a
 * member placed by hand has left the block). The caller passes the live spaces only. Blocks are sorted by key, members by id, so
 * the result does not depend on the input order. A non-finite session pose is skipped.
 */
export function sessionBlocks(spaces: readonly BlockSpaceLike[]): SessionBlock[] {
  const groups = new Map<string, BlockMember[]>();
  for (const s of spaces) {
    const sp = s.sessionPose;
    if (s.placed || !sp || !finite(sp.x) || !finite(sp.z) || !finite(sp.rotationY)) continue;
    const list = groups.get(sp.key) ?? [];
    list.push({ id: s.id, levelId: s.levelId, elevation: s.elevation, pose: { x: sp.x, z: sp.z, rotationY: sp.rotationY }, room: s.room });
    groups.set(sp.key, list);
  }
  return [...groups.keys()].sort(byText).map((key) => ({ key, members: groups.get(key)!.sort((a, b) => byText(a.id, b.id)) }));
}

/** D9: the home pose of one member from its session pose and the block pose (the formula of `applyResumeGroup`). */
export function blockMemberPose(session: PlacementPose, block: BlockPose): PlacementPose {
  const [x, z] = rotateY([session.x, session.z], block.yaw);
  return { x: x + block.dx, z: z + block.dz, rotationY: session.rotationY + block.yaw };
}

/** The P3-3d draft of the whole block: one entry per member, ready for `placementCommit` (one undo step). */
export function blockDraft(members: readonly Pick<BlockMember, 'id' | 'pose'>[], block: BlockPose): PlacementDraft {
  const out: Record<string, PlacementPose> = {};
  for (const m of members) out[m.id] = blockMemberPose(m.pose, block);
  return out;
}

/**
 * The inverse: the block pose that puts a member with the session pose `session` at the home pose `home` (a door snap, an
 * alignment refinement or a hand placement of one member fixes the block). The yaw is in (-pi, pi].
 */
export function blockPoseFromMember(session: PlacementPose, home: PlacementPose): BlockPose {
  const yaw = placementNormaliseAngle(home.rotationY - session.rotationY);
  const [x, z] = rotateY([session.x, session.z], yaw);
  return { dx: home.x - x, dz: home.z - z, yaw };
}

/**
 * The block pose that results from turning the whole block by `delta` radians (`rotateY` sense) about the home-frame point `pivot`:
 * every home point `h` goes to `R(delta)(h - pivot) + pivot`. Same as `rotateAbout` on the member poses (rotations add), so a
 * block rotates exactly like a room.
 */
export function rotateBlockAbout(block: BlockPose, pivot: Vec2, delta: number): BlockPose {
  const p = rotateAbout({ x: block.dx, z: block.dz, rotationY: block.yaw }, pivot, delta);
  return { dx: p.x, dz: p.z, yaw: p.rotationY };
}

/** The block moved by (dx, dz) in the home frame. */
export const translateBlock = (block: BlockPose, dx: number, dz: number): BlockPose => ({ ...block, dx: block.dx + dx, dz: block.dz + dz });

/** Home-frame points of the members' polygons under `block` (members with an unusable polygon are left out). */
function homePoints(members: readonly Pick<BlockMember, 'pose' | 'room'>[], block: BlockPose): Vec2[] {
  const out: Vec2[] = [];
  for (const m of members) {
    const poly = m.room.floorPolygon;
    if (m.room.invalid || poly.length < 3 || !poly.every((p) => finite(p[0]) && finite(p[1]))) continue;
    const pose = blockMemberPose(m.pose, block);
    for (const p of poly) out.push(placementToHome(pose, p));
  }
  return out;
}
function boundsOfPoints(points: readonly Vec2[]): PlanBounds | null {
  if (points.length === 0) return null;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  return { minX, minZ, maxX, maxZ };
}

/** The centre of the block's home-frame bounds under `block` (the pivot for turning it); null when no member has a polygon. */
export function blockCentre(members: readonly BlockMember[], block: BlockPose): Vec2 | null {
  const b = boundsOfPoints(homePoints(members, block));
  return b ? [(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2] : null;
}

/**
 * D10: where a block starts: yaw 0, its top-left corner (minimum x and z of all its rooms) at the right edge of the placed bounds
 * plus `STRIP_GAP` (1 m) and the bounds' top: the strip rule of `homePlan`. With no placed bounds the corner goes to the origin.
 * `bounds` is the placed bounds of the level the block starts on (`homePlan(...).bounds`); a block over several levels may pass
 * the bounds of each of its levels, which are merged. Members without a usable polygon are ignored.
 */
export function blockStartPose(bounds: PlanBounds | null | readonly (PlanBounds | null)[], members: readonly BlockMember[]): BlockPose {
  const list = (Array.isArray(bounds) ? bounds : [bounds]) as readonly (PlanBounds | null)[];
  let merged: PlanBounds | null = null;
  for (const b of list) {
    if (!b) continue;
    merged = merged ? { minX: Math.min(merged.minX, b.minX), minZ: Math.min(merged.minZ, b.minZ), maxX: Math.max(merged.maxX, b.maxX), maxZ: Math.max(merged.maxZ, b.maxZ) } : b;
  }
  const targetX = merged ? merged.maxX + STRIP_GAP : 0;
  const targetZ = merged ? merged.minZ : 0;
  const own = boundsOfPoints(homePoints(members, BLOCK_IDENTITY));
  return { dx: targetX - (own?.minX ?? 0), dz: targetZ - (own?.minZ ?? 0), yaw: 0 };
}

/** `blockDeltaFromProposal` accepts a proposal that is one rigid motion of the session poses to within this (1 mm rounding of the phone's drafts, plus the fit). */
export const BLOCK_DELTA_POSITION_TOLERANCE = 0.0015;
/** ... and to within this many radians in rotation (the phone rounds rotations to 0.001 as well). */
export const BLOCK_DELTA_ANGLE_TOLERANCE = 0.001;

/**
 * P3-5 Rev 3: the block's pose change in a proposal that kept the block rigid (`proposeAlignment` with `rigidGroups`). The phone and
 * the web store ONE pose per block (`session_pose`), so the per-member draft is turned back into it:
 *
 *   newBlock = translateBlock(rotateBlockAbout(block, [block.dx, block.dz], dRotation), dx, dz)
 *
 * i.e. the block turns by `dRotation` about its own origin (the session frame's origin in the home frame; NOT the alignment group's
 * pivot, whose shift is `PlacementAlignGroup.pivotDx / pivotDz`), then moves by (dx, dz). `block` is the new pose itself (yaw in
 * (-pi, pi]). `proposal` must list every member (the proposal's `draft` does when the block is in the draft, which block mode
 * always does); a draft that lists none of the members means the block does not move.
 *
 * The listed poses may be rounded (the phone rounds drafts to 1 mm): the best rigid motion is fitted (the turn from the member
 * positions when they are spread over 2 m or more, else from the member angles; the shift by least squares) and accepted when every
 * member is within `BLOCK_DELTA_POSITION_TOLERANCE` and `BLOCK_DELTA_ANGLE_TOLERANCE` of it. The returned pose therefore reproduces
 * the proposal within that tolerance. Returns null when the members are only partly listed, when there are none, or when no rigid
 * motion fits, so a half-applied block never becomes a pose.
 */
export interface BlockPoseDelta {
  block: BlockPose;
  /** Shift of the block ORIGIN after the turn (m). */
  dx: number;
  dz: number;
  /** Turn of the block about its own origin (rad, in (-pi, pi]). */
  dRotation: number;
}
export function blockDeltaFromProposal(members: readonly Pick<BlockMember, 'id' | 'pose'>[], block: BlockPose, proposal: PlacementDraft): BlockPoseDelta | null {
  if (members.length === 0) return null;
  const listed = members.filter((m) => proposal[m.id] !== undefined);
  if (listed.length === 0) return { block, dx: 0, dz: 0, dRotation: 0 };
  if (listed.length !== members.length) return null;
  const n = members.length;
  for (const m of members) {
    const q = proposal[m.id]!;
    if (!finite(q.x) || !finite(q.z) || !finite(q.rotationY) || !finite(m.pose.x) || !finite(m.pose.z) || !finite(m.pose.rotationY)) return null;
  }
  // centroids of the session poses and of the proposed poses
  let sx = 0, sz = 0, px = 0, pz = 0;
  for (const m of members) {
    sx += m.pose.x; sz += m.pose.z;
    px += proposal[m.id]!.x; pz += proposal[m.id]!.z;
  }
  sx /= n; sz /= n; px /= n; pz /= n;
  // the turn: from the positions when the members are spread out (rounding then costs the least angle), else from the angles
  const sense = Math.sign(rotateY([1, 0], 1)[1]) || 1; // the rotateY sense: which way a positive yaw turns a vector
  let dot = 0, cross = 0, spread = 0, sinSum = 0, cosSum = 0;
  for (const m of members) {
    const ax = m.pose.x - sx, az = m.pose.z - sz;
    const bx = proposal[m.id]!.x - px, bz = proposal[m.id]!.z - pz;
    dot += ax * bx + az * bz;
    cross += ax * bz - az * bx;
    spread += ax * ax + az * az;
    const d = proposal[m.id]!.rotationY - m.pose.rotationY;
    sinSum += Math.sin(d);
    cosSum += Math.cos(d);
  }
  const yaw = placementNormaliseAngle(Math.sqrt(spread / n) >= 2 ? sense * Math.atan2(cross, dot) : Math.atan2(sinSum, cosSum));
  const [rx, rz] = rotateY([sx, sz], yaw);
  const next: BlockPose = { dx: px - rx, dz: pz - rz, yaw };
  for (const m of members) {
    const want = proposal[m.id]!, got = blockMemberPose(m.pose, next);
    if (Math.hypot(got.x - want.x, got.z - want.z) > BLOCK_DELTA_POSITION_TOLERANCE) return null;
    if (Math.abs(placementNormaliseAngle(got.rotationY - want.rotationY)) > BLOCK_DELTA_ANGLE_TOLERANCE) return null;
  }
  return { block: next, dx: next.dx - block.dx, dz: next.dz - block.dz, dRotation: placementNormaliseAngle(next.yaw - block.yaw) };
}

const oneMember = (a: string, b: string, memberIds: ReadonlySet<string>) => memberIds.has(a) !== memberIds.has(b);

/**
 * D10: the nested-overlap pairs a block placement is responsible for: pairs with EXACTLY ONE member in the block. Old-old pairs
 * are not the block's, and neither are the member-member pairs (a scan's own nested pair is not a placement error). Order kept.
 */
export function blockOverlapPairs(pairs: readonly NestedPair[], memberIds: ReadonlySet<string>): NestedPair[] {
  return pairs.filter((p) => oneMember(p.aId, p.bId, memberIds));
}

/**
 * D10: the number of room pairs the block placement leaves crossing (`CROSSING` notes of `sharedWalls`), counting each pair once
 * and only pairs with exactly one member in the block (the "N uyari" of the save prompt). `null` when the shared-wall pass failed.
 */
export function blockCrossings(shared: Pick<SharedWalls, 'notes'> | null, memberIds: ReadonlySet<string>): number | null {
  if (!shared) return null;
  const pairs = new Set<string>();
  for (const note of shared.notes) {
    if (note.kind !== 'CROSSING' || !oneMember(note.a.spaceId, note.b.spaceId, memberIds)) continue;
    pairs.add([note.a.spaceId, note.b.spaceId].sort().join('|'));
  }
  return pairs.size;
}

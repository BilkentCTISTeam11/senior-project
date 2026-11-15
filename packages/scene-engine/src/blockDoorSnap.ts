import { rotateY, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanSpace } from './homePlan';
import { PLACEMENT_ALIGN_BAND_MIN } from './placementAlign';
import { blockMemberPose, blockPoseFromMember, type BlockMember, type BlockPose, type BlockRoom } from './placementBlock';
import { placementToHome, type PlacementPose } from './placementDraft';
import { placementDoorSegments } from './placementSnap';
import { signedArea } from './polygon';
import { polygonIntersectionArea } from './stairOverlap';

/**
 * P3-5c (Rev 2, D12, D13): the door snap of a block. The user names one door of the old plan and one door of a block member; the
 * block is put so that the two doors face each other across the wall. Pure and deterministic.
 *
 * One door pair fixes the three degrees of freedom of the block's planar motion: the wall direction (a turn), the place along the
 * wall (the door centres coincide along it) and the gap across it (the two inner faces are `PLACEMENT_ALIGN_BAND_MIN` = 0.11 m apart,
 * so the door centres lie 0.11 m apart on the wall normal; 0.10 would sit on `SHARED_D_FLAG_MAX` and the aligner would push it).
 * A door in a polygon edge has an inward normal; the new room's inward normal is made the OPPOSITE of the old room's, which settles
 * the 180 degree choice (the new room goes to the other side of the old wall). An interior-wall (structure) opening has no side:
 *
 * - new = structure opening, old = edge door: two candidates, the new room turned by a half turn about the door;
 * - new = edge door, old = structure opening: two candidates, the new room on either side of the old wall;
 * - both structure openings: two candidates (the half turn); the 0.11 m gap is taken on the old wall's left normal (the other
 *   side differs by 0.22 m only, within the estimate; the thickness chips of P3-3d set the real wall afterwards).
 *
 * Candidates are ordered by the area they overlap with the placed rooms of the same level (least first, ties keep the fixed
 * generation order). When the two best differ by no more than `BLOCK_DOOR_AMBIGUOUS_AREA` the answer is `AMBIGUOUS`: the caller asks the
 * user, and may still preview `block` (the first candidate).
 *
 * Gates, in this order: the doors exist and the rooms are usable (`NO_MATCH`); the floors are within `DOOR_MATCH.level` (`LEVEL`);
 * the widths differ by at most `WIDTH_MISMATCH` (`WIDTH`); the door pair after the snap is within `DOOR_MATCH.tangential` of the target
 * (`NO_MATCH`, see `blockDoorResidual`). The last one cannot fire for a finite exact snap (centres are made to coincide); it guards
 * degenerate input, and the same measure is exported for the caller to check a block pose after a refinement moved it.
 */

/** P3-2 §4.3 capture-connection thresholds (P3-1: median 8 cm, max 31 cm), moved here from the phone's `homeDoors.ts` (D13). */
export const DOOR_MATCH = {
  /** Same level: home-frame floor heights within this, metres. */
  level: 0.5,
  /** Wall directions parallel or anti-parallel: |cos| above this. */
  parallel: 0.9,
  /** Centre distance, metres (wall thickness included). */
  centre: 0.6,
  /** Offset along the wall, metres. */
  tangential: 0.35,
  /** Stair to upper space fallback: nearest polygon edge within this, metres. */
  stairNearest: 1,
} as const;
/** P3-2h §2: a linked pair whose widths differ by more than this (metres) is one door measured at two widths. */
export const WIDTH_MISMATCH = 0.15;
/** Two candidates whose overlaps differ by no more than this (m2) cannot be told apart: `AMBIGUOUS`. */
export const BLOCK_DOOR_AMBIGUOUS_AREA = 0.1;

export type BlockDoorSnapReason = 'OK' | 'AMBIGUOUS' | 'NO_MATCH' | 'LEVEL' | 'WIDTH';

export interface BlockDoorCandidate {
  block: BlockPose;
  /** m2 of the block's rooms overlapping the placed rooms of their level (0 for a clean placement). */
  overlap: number;
  /** New door width minus old door width, metres. */
  widthDelta: number;
  /** Door centre offset along the old wall after the snap (0 by construction). */
  offsetAlong: number;
  /** Distance of the door centres across the old wall after the snap (`PLACEMENT_ALIGN_BAND_MIN`). */
  gapAcross: number;
}

export interface BlockDoorSnapInput {
  /** The home's levels: floor heights are `level.elevation + space.elevation`. */
  levels: readonly { id: string; elevation: number }[];
  /** The placed spaces of the old plan (anchor lookup and overlap ranking); unplaced ones are ignored. */
  placed: readonly HomePlanSpace[];
  oldSpaceId: string;
  oldDoorId: string;
  /** All members of the block (their session poses); the overlap ranking needs all of them. */
  members: readonly BlockMember[];
  /** The member that holds the new door. */
  newSpaceId: string;
  newDoorId: string;
}

export interface BlockDoorSnapResult {
  reason: BlockDoorSnapReason;
  /** The proposed block pose: `OK` and `AMBIGUOUS` only (the first candidate); null otherwise. */
  block: BlockPose | null;
  /** `OK`: one or two, `AMBIGUOUS`: two, otherwise empty. Ordered by overlap. */
  candidates: BlockDoorCandidate[];
  /** Of the first candidate; for `WIDTH` the width difference that failed the gate; 0 otherwise. */
  widthDelta: number;
  offsetAlong: number;
  gapAcross: number;
}

const GAP = PLACEMENT_ALIGN_BAND_MIN;
const finite = (n: number) => Number.isFinite(n);
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const neg = (v: Vec2): Vec2 => [-v[0], -v[1]];
const leftOf = (v: Vec2): Vec2 => [-v[1], v[0]];
const angleOf = (v: Vec2) => Math.atan2(v[1], v[0]);
const usable = (room: BlockRoom) =>
  !room.invalid && room.floorPolygon.length >= 3 && room.floorPolygon.every((p) => finite(p[0]) && finite(p[1])) && Math.abs(signedArea(room.floorPolygon)) > 1e-4;

/** One door in its room's own frame. */
interface LocalDoor {
  centre: Vec2;
  /** Unit direction a to b along the host wall. */
  dir: Vec2;
  width: number;
  /** Unit inward normal for an edge door; null for a structure opening (no side). */
  inward: Vec2 | null;
}

function localDoor(room: BlockRoom, doorId: string): LocalDoor | null {
  if (!usable(room)) return null;
  const seg = placementDoorSegments(room).get(doorId);
  if (!seg) return null;
  const width = Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]);
  if (!(width > 0) || !finite(width)) return null;
  const dir: Vec2 = [(seg.b[0] - seg.a[0]) / width, (seg.b[1] - seg.a[1]) / width];
  const edge = room.openings.some((o) => o.id === doorId);
  // wallsOf: for a positive signed area the interior is to the left of each edge, (-dz, dx); the other winding flips it.
  const inward = edge ? (signedArea(room.floorPolygon) > 0 ? leftOf(dir) : neg(leftOf(dir))) : null;
  return { centre: seg.centre, dir, width, inward };
}

interface Resolved {
  oldPose: PlacementPose;
  oldDoor: LocalDoor;
  oldCentre: Vec2;
  oldDir: Vec2;
  oldInward: Vec2 | null;
  member: BlockMember;
  newDoor: LocalDoor;
  oldFloor: number;
  newFloor: number;
}

function resolve(input: BlockDoorSnapInput): Resolved | null {
  const old = input.placed.find((s) => s.id === input.oldSpaceId);
  const member = input.members.find((m) => m.id === input.newSpaceId);
  if (!old || !old.placed || !member) return null;
  if (![old.x, old.z, old.rotationY, member.pose.x, member.pose.z, member.pose.rotationY].every(finite)) return null;
  const oldDoor = localDoor(old.room, input.oldDoorId);
  const newDoor = localDoor(member.room, input.newDoorId);
  const oldLevel = input.levels.find((l) => l.id === old.levelId);
  const newLevel = input.levels.find((l) => l.id === member.levelId);
  if (!oldDoor || !newDoor || !oldLevel || !newLevel) return null;
  const oldPose: PlacementPose = { x: old.x, z: old.z, rotationY: old.rotationY };
  return {
    oldPose, oldDoor, member, newDoor,
    oldCentre: placementToHome(oldPose, oldDoor.centre),
    oldDir: rotateY(oldDoor.dir, old.rotationY),
    oldInward: oldDoor.inward ? rotateY(oldDoor.inward, old.rotationY) : null,
    oldFloor: oldLevel.elevation + old.elevation,
    newFloor: newLevel.elevation + member.elevation,
  };
}

/** Area of the block's rooms (under `block`) overlapping the placed rooms of the same level. */
function overlapOf(input: BlockDoorSnapInput, block: BlockPose): number {
  const placed = input.placed
    .filter((s) => s.placed && usable(s.room) && [s.x, s.z, s.rotationY].every(finite))
    .map((s) => ({ levelId: s.levelId, poly: s.room.floorPolygon.map((p) => placementToHome({ x: s.x, z: s.z, rotationY: s.rotationY }, p)) }));
  let total = 0;
  for (const m of input.members) {
    if (!usable(m.room)) continue;
    const pose = blockMemberPose(m.pose, block);
    const poly = m.room.floorPolygon.map((p) => placementToHome(pose, p));
    for (const o of placed) if (o.levelId === m.levelId) total += polygonIntersectionArea(poly, o.poly);
  }
  return total;
}

export interface BlockDoorResidual {
  /** Door centre offset along the old wall, metres (signed). */
  along: number;
  /** Distance of the door centres across the old wall, metres (absolute; the target is `PLACEMENT_ALIGN_BAND_MIN`). */
  across: number;
  /** New door width minus old door width. */
  widthDelta: number;
  /** Angle between the two door walls in degrees, 0 to 90 (parallel or anti-parallel = 0). */
  angleDeg: number;
}

/**
 * How well the door pair of `input` fits under `block`: the numbers the card shows ("kayma"). The residual the gate uses is
 * `hypot(along, across - PLACEMENT_ALIGN_BAND_MIN)`. Null when a door or a room cannot be read. Use it after an alignment
 * refinement moved the block to see whether the door pair still holds.
 */
export function blockDoorResidual(input: BlockDoorSnapInput, block: BlockPose): BlockDoorResidual | null {
  const r = resolve(input);
  if (!r) return null;
  const home = blockMemberPose(r.member.pose, block);
  const centre = placementToHome(home, r.newDoor.centre);
  const dir = rotateY(r.newDoor.dir, home.rotationY);
  const delta: Vec2 = [centre[0] - r.oldCentre[0], centre[1] - r.oldCentre[1]];
  const cos = Math.min(1, Math.abs(dot(dir, r.oldDir)));
  const out = {
    along: dot(delta, r.oldDir),
    across: Math.abs(dot(delta, leftOf(r.oldDir))),
    widthDelta: r.newDoor.width - r.oldDoor.width,
    angleDeg: (Math.acos(cos) * 180) / Math.PI,
  };
  return Object.values(out).every(finite) ? out : null;
}

const fail = (reason: BlockDoorSnapReason, widthDelta = 0): BlockDoorSnapResult => ({ reason, block: null, candidates: [], widthDelta, offsetAlong: 0, gapAcross: 0 });

/** See the module comment. */
export function blockDoorSnap(input: BlockDoorSnapInput): BlockDoorSnapResult {
  const r = resolve(input);
  if (!r) return fail('NO_MATCH');
  if (Math.abs(r.oldFloor - r.newFloor) > DOOR_MATCH.level) return fail('LEVEL');
  const widthDelta = r.newDoor.width - r.oldDoor.width;
  if (Math.abs(widthDelta) > WIDTH_MISMATCH) return fail('WIDTH', widthDelta);

  // The directions the new room can lie in, away from the old wall.
  const mOld = leftOf(r.oldDir);
  const sides: Vec2[] = r.oldInward ? [neg(r.oldInward)] : [mOld, neg(mOld)];
  // Home rotation of the new member for each candidate, with the side it goes to. Fixed generation order.
  const raw: { rotation: number; side: Vec2 }[] = [];
  if (r.newDoor.inward) {
    for (const side of sides) raw.push({ rotation: angleOf(r.newDoor.inward) - angleOf(side), side });
  } else {
    // rotateY turns a vector at angle a to angle a - rotation: the door wall must end up parallel to the old one, either way round.
    const turn = angleOf(r.newDoor.dir) - angleOf(r.oldDir);
    for (const rotation of [turn, turn + Math.PI]) raw.push({ rotation, side: sides[0]! });
  }

  const candidates: BlockDoorCandidate[] = [];
  for (const { rotation, side } of raw) {
    const target: Vec2 = [r.oldCentre[0] + GAP * side[0], r.oldCentre[1] + GAP * side[1]];
    const [cx, cz] = rotateY(r.newDoor.centre, rotation);
    const home: PlacementPose = { x: target[0] - cx, z: target[1] - cz, rotationY: rotation };
    const block = blockPoseFromMember(r.member.pose, home);
    const res = blockDoorResidual(input, block);
    if (!res || Math.hypot(res.along, res.across - GAP) > DOOR_MATCH.tangential) continue;
    candidates.push({ block, overlap: overlapOf(input, block), widthDelta, offsetAlong: res.along, gapAcross: res.across });
  }
  if (candidates.length === 0) return fail('NO_MATCH');
  // Least overlap first; a stable sort keeps the generation order for equal overlaps.
  candidates.sort((a, b) => (Math.abs(a.overlap - b.overlap) > 1e-9 ? a.overlap - b.overlap : 0));
  const first = candidates[0]!;
  const ambiguous = candidates.length > 1 && candidates[1]!.overlap - first.overlap <= BLOCK_DOOR_AMBIGUOUS_AREA;
  return {
    reason: ambiguous ? 'AMBIGUOUS' : 'OK',
    block: first.block,
    candidates,
    widthDelta,
    offsetAlong: first.offsetAlong,
    gapAcross: first.gapAcross,
  };
}

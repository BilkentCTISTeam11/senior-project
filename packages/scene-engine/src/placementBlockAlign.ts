import {
  ALIGN_BIG_MOVE_M,
  ALIGN_BIG_TURN_DEG,
  proposeAlignment,
  type PlacementAlignInput,
  type PlacementAlignMove,
  type PlacementAlignResidual,
  type PlacementAlignBlocked,
  type PlacementAlignResult,
  type PlacementAlignStats,
} from './placementAlign';
import { blockDeltaFromProposal, blockDraft, type BlockMember, type BlockPose, type BlockPoseDelta } from './placementBlock';
import { nestedPairs } from './nestedPairs';
import { applyPlacementDraft, type PlacementDraft } from './placementDraft';
import { sharedWalls } from './sharedWalls';

/**
 * P3-5 Rev 3 (docs/tasks/mobile/P3-5-resume-later.md), owner decision 2026-11-16: "Kaymalari duzelt" in BLOCK mode aligns the capture
 * block as ONE rigid body, and every room that is not a member of the block is fixed. This is the single entry point the web
 * (`HomePlacementPanel`, block mode) and the phone (`useBlockPlacement`) call. Pure and deterministic.
 *
 * What the clients hold in block mode, and what is adapted here:
 * - The members are UNPLACED on the server (`placed: false`, session pose only); they exist as placed rooms only in the DRAFT
 *   (`blockDraft`). `proposeAlignment` lays its draft over the input first (`applyPlacementDraft` marks the drafted spaces placed),
 *   so the members count as placed there. A caller that left a member out of the draft would make `rigidGroups` drop it (an unplaced
 *   member is not a room of the solve): to make that impossible this function lays `blockDraft(members, block)` over the given
 *   `draft` itself, so `block` is the one source of the members' poses and the draft may be anything (even `{}`).
 * - The clients' `members` (`BlockMember`: the session pose and the room) carry what `blockDeltaFromProposal` needs; the home is
 *   passed as the `PlacementAlignInput` the normal-mode "Kaymalari duzelt" gets (the web passes its `HomeDetail`, the phone
 *   `placementAlignInput(home)`).
 * - No `levelIds`: a block may span levels. Every space that is not a member is `pinned`, so nothing but the block can move.
 * - A single-room block is a block of one: the engine ignores a one-room rigid group and solves the room alone, which is the same.
 */

/** Why nothing is proposed. */
export type BlockAlignNoneReason =
  /** None of `members` is a space of the home (the block is gone: a reload changed it), or the block pose is not a number. */
  | 'NO_MEMBERS'
  /** No pair of walls or doors between the block and a home room can be found (no placed room on the block's levels, or the block is far away). */
  | 'NOTHING_TO_ALIGN'
  /** The block already sits in the band: the proposal moves nothing. */
  | 'ALREADY_ALIGNED'
  /** The block is held fixed as a whole (a member held back because its stair would overlap another, or a level anchor): nothing can move. */
  | 'GROUP_FIXED'
  /** Some members are not placed even with the draft (`uncarried`), so the block cannot move as one body. */
  | 'UNCARRIED_MEMBERS'
  /** Walls need a bigger shift or turn than the limits allow (3 degrees, 1.5 m): nothing is half-applied. */
  | 'LIMIT'
  /** Walls remain out of the band that cannot be brought in with the other constraints (a notch, a nested room); nothing moved. */
  | 'UNSOLVABLE'
  /** Nothing moved, and the block overlaps old rooms (scanned inside each other, or walls crossing): the summary carries the NESTED residuals and the overlap / crossing counts. */
  | 'OVERLAPS'
  /** The proposal is not one rigid motion of the block (cannot happen with a healthy engine; never half-applied). */
  | 'NOT_RIGID';

/** What the normal-mode summary card shows, for the block as a whole. */
export interface BlockAlignSummary {
  /** The block as one move: the shift of the block's pivot (area-weighted centre of its solved rooms) and its turn, as a `PlacementAlignMove` (`spaceId` = the group id, the smallest member id). Zeros when nothing moves. */
  move: PlacementAlignMove;
  /** `move` or any member's move is "check it": over `ALIGN_BIG_MOVE_M` at a centroid, or over `ALIGN_BIG_TURN_DEG` (the engine's constants, the clients' `isBigAlignMove`). */
  big: boolean;
  /** The rooms that move (the members, carried ones included), sorted by id, each with its own centroid shift and the "check it" mark. */
  moves: (PlacementAlignMove & { big: boolean })[];
  /** The rooms the engine held fixed that are NOT members and share at least one candidate pair (wall, door, crossing, overlap) with a member: the card says "the other rooms stay". */
  fixedSpaceIds: string[];
  /** Counts of what the block does to the home, before and after: only pairs with EXACTLY ONE member (the "N uyari" of the save prompt; pairs inside the block and between old rooms are not the block's). */
  before: PlacementAlignStats;
  after: PlacementAlignStats;
  /** What could not be fixed, as `proposeAlignment` reports it, limited to pairs that involve a member. */
  residual: PlacementAlignResidual[];
  /** Members held back for a stair. */
  blocked: PlacementAlignBlocked[];
}

export type BlockAlignResult =
  | {
      kind: 'MOVED';
      /** The block's NEW pose (yaw in (-pi, pi]): commit `blockDraft(members, block)` as one history step (the clients' "one undo step"). */
      block: BlockPose;
      /** The pose change as `blockDeltaFromProposal` gives it (turn about the block origin by `dRotation`, then shift by `dx`, `dz`). */
      delta: BlockPoseDelta;
      /** The engine's own per-member poses (members and carried members only): `blockDraft(members, block)` reproduces them within 1.5 mm. */
      proposed: PlacementDraft;
      summary: BlockAlignSummary;
    }
  | {
      kind: 'NONE';
      reason: BlockAlignNoneReason;
      /** `UNCARRIED_MEMBERS`: the members that are not placed even with the draft. */
      uncarried?: string[];
      /** Present when the engine ran (every reason except `NO_MEMBERS` and `NOTHING_TO_ALIGN` for a home without rooms on the block's levels): what it found it could not fix. */
      summary?: BlockAlignSummary;
    };

export interface BlockAlignOptions {
  /** Limit of the block's turn, degrees (default: the engine's 3). */
  maxRotationDeg?: number;
}

/** Counts of the pairs with exactly one member (the block's own responsibility), for the home `applied` (the draft laid over it). */
function blockStats(applied: PlacementAlignInput, memberIds: ReadonlySet<string>): PlacementAlignStats {
  const level = new Map(applied.spaces.map((s) => [s.id, s.levelId]));
  const mine = (a: string, b: string) => memberIds.has(a) !== memberIds.has(b) && level.get(a) === level.get(b);
  const sw = sharedWalls(applied);
  return {
    crossings: sw.notes.filter((n) => n.kind === 'CROSSING' && mine(n.a.spaceId, n.b.spaceId)).length,
    flagged: sw.bodies.filter((b) => b.placementFlag && mine(b.a.spaceId, b.b.spaceId)).length,
    overlaps: nestedPairs(applied as unknown as Parameters<typeof nestedPairs>[0]).filter((p) => mine(p.aId, p.bId)).length,
  };
}

/** The non-members that form a pair with a member (a shared wall, a door, a crossing, a nested room) in `applied`, same level. */
function partnersOf(applied: PlacementAlignInput, memberIds: ReadonlySet<string>): Set<string> {
  const level = new Map(applied.spaces.map((s) => [s.id, s.levelId]));
  const out = new Set<string>();
  const add = (a: string, b: string) => {
    if (memberIds.has(a) === memberIds.has(b) || level.get(a) !== level.get(b)) return;
    out.add(memberIds.has(a) ? b : a);
  };
  const sw = sharedWalls(applied);
  for (const b of sw.bodies) add(b.a.spaceId, b.b.spaceId);
  for (const n of sw.notes) add(n.a.spaceId, n.b.spaceId);
  for (const p of nestedPairs(applied as unknown as Parameters<typeof nestedPairs>[0])) add(p.aId, p.bId);
  return out;
}

const isBig = (m: Pick<PlacementAlignMove, 'dx' | 'dz' | 'dRotationDeg'>) =>
  Math.hypot(m.dx, m.dz) > ALIGN_BIG_MOVE_M + 1e-8 || Math.abs(m.dRotationDeg) > ALIGN_BIG_TURN_DEG + 1e-6;

function summaryOf(
  result: PlacementAlignResult,
  input: PlacementAlignInput,
  start: PlacementDraft,
  memberIds: ReadonlySet<string>,
  firstId: string,
): BlockAlignSummary {
  const moves = result.moves.map((m) => ({ ...m, big: isBig(m) }));
  const group = result.groups?.find((g) => g.spaceIds.some((id) => memberIds.has(id)));
  const move: PlacementAlignMove = group
    ? { spaceId: group.groupId, dx: group.pivotDx, dz: group.pivotDz, dRotationDeg: group.dRotationDeg, groupId: group.groupId }
    : (result.moves[0] ?? { spaceId: firstId, dx: 0, dz: 0, dRotationDeg: 0 });
  const startApplied = applyPlacementDraft(input, start);
  const before = blockStats(startApplied, memberIds);
  const residual = result.residual.filter((r) => r.spaceIds.some((id) => memberIds.has(id)));
  // a room the block pairs with before or after the move, or that a residual names
  const partners = new Set([...partnersOf(startApplied, memberIds), ...(result.moves.length > 0 ? partnersOf(applyPlacementDraft(input, result.draft), memberIds) : []), ...residual.flatMap((r) => r.spaceIds).filter((id) => !memberIds.has(id))]);
  return {
    move,
    big: isBig(move) || moves.some((m) => m.big),
    moves,
    fixedSpaceIds: result.fixedSpaceIds.filter((id) => !memberIds.has(id) && partners.has(id)),
    before,
    after: result.moves.length > 0 ? blockStats(applyPlacementDraft(input, result.draft), memberIds) : before,
    residual,
    blocked: result.blocked,
  };
}

/**
 * Aligns the block `members` (placed at `block`) to the rest of `input` as one rigid body.
 *
 * `input` is the home as in normal mode (members unplaced, as the server has them). `draft` is the clients' history `present`
 * (whatever is in it for non-members is kept as it is; the members' entries are replaced by `blockDraft(members, block)`).
 * `block` is the block's CURRENT pose (web `blockPoseOfDraft`, phone `currentBlock()`); `members` are the block's `BlockMember`s.
 */
export function proposeBlockAlignment(
  input: PlacementAlignInput,
  draft: PlacementDraft,
  block: BlockPose,
  members: readonly Pick<BlockMember, 'id' | 'pose'>[],
  options: BlockAlignOptions = {},
): BlockAlignResult {
  const inHome = new Set(input.spaces.map((s) => s.id));
  const own = members.filter((m) => inHome.has(m.id));
  if (own.length === 0 || ![block.dx, block.dz, block.yaw].every(Number.isFinite)) return { kind: 'NONE', reason: 'NO_MEMBERS' };
  const memberIds = new Set(own.map((m) => m.id));

  // A block with no placed home room on any of its levels has nothing to line up with.
  const memberLevels = new Set(input.spaces.filter((s) => memberIds.has(s.id)).map((s) => s.levelId));
  if (!input.spaces.some((s) => !memberIds.has(s.id) && s.placed && memberLevels.has(s.levelId))) return { kind: 'NONE', reason: 'NOTHING_TO_ALIGN' };

  const start: PlacementDraft = { ...draft, ...blockDraft(own, block) };
  const ids = [...memberIds].sort();
  const result = proposeAlignment(input, start, {
    pinned: input.spaces.filter((s) => !memberIds.has(s.id)).map((s) => s.id),
    rigidGroups: [ids],
    ...(options.maxRotationDeg !== undefined ? { maxRotationDeg: options.maxRotationDeg } : {}),
  });
  const summary = summaryOf(result, input, start, memberIds, ids[0]!);

  const uncarried = (result.groups ?? []).flatMap((g) => g.uncarried ?? []);
  if (uncarried.length > 0) return { kind: 'NONE', reason: 'UNCARRIED_MEMBERS', uncarried, summary };
  if (result.fixedSpaceIds.some((id) => memberIds.has(id))) return { kind: 'NONE', reason: 'GROUP_FIXED', summary };

  if (result.moves.length === 0) {
    if (summary.residual.some((r) => r.reason === 'LIMIT')) return { kind: 'NONE', reason: 'LIMIT', summary };
    if (summary.residual.some((r) => r.reason === 'UNSOLVABLE')) return { kind: 'NONE', reason: 'UNSOLVABLE', summary };
    // Rooms scanned inside each other, or walls crossing: not "aligned" and not "nothing to line up with" (the summary has the residuals and the counts).
    if (summary.residual.some((r) => r.reason === 'NESTED') || summary.after.overlaps > 0 || summary.after.crossings > 0) return { kind: 'NONE', reason: 'OVERLAPS', summary };
    // Nothing moved and nothing is wrong (or only a THICK gap / a DOOR_OFFSET, which are in `summary.residual`): the block is in the band if some wall of it faces a home room, else there is nothing to line up with.
    const applied = applyPlacementDraft(input, start);
    const level = new Map(applied.spaces.map((s) => [s.id, s.levelId]));
    const sw = sharedWalls(applied);
    const facing = [...sw.bodies.map((b) => [b.a.spaceId, b.b.spaceId]), ...sw.notes.map((n) => [n.a.spaceId, n.b.spaceId])].some(
      ([a, b]) => memberIds.has(a!) !== memberIds.has(b!) && level.get(a!) === level.get(b!),
    );
    return { kind: 'NONE', reason: facing ? 'ALREADY_ALIGNED' : 'NOTHING_TO_ALIGN', summary };
  }

  const delta = blockDeltaFromProposal(own, block, result.draft);
  if (!delta) return { kind: 'NONE', reason: 'NOT_RIGID', summary };
  const proposed: Record<string, PlacementDraft[string]> = {};
  for (const m of result.moves) proposed[m.spaceId] = result.draft[m.spaceId]!;
  return { kind: 'MOVED', block: delta.block, delta, proposed, summary };
}

import {
  BLOCK_IDENTITY,
  blockCrossings,
  blockDoorResidual,
  blockDoorSnap,
  blockMemberPose,
  blockOverlapPairs,
  blockStartPose,
  DOOR_MATCH,
  homePlan,
  nestedPairs,
  PLACEMENT_ALIGN_BAND_MIN,
  placementDoorSegments,
  sessionBlocks,
  sharedWalls,
  type BlockDoorSnapInput,
  type BlockMember,
  type BlockPose,
  type BlockSpaceLike,
  type DollhouseInput,
  type HomePlanInput,
  type HomePlanSpace,
  type NestedPair,
  type PlacementDraft,
  type SessionBlock,
  type SharedWalls,
} from '@keyif/scene-engine';
import type { HomeDetail, HomeSpaceView } from '../capture/homeCapture.api';
import { clampPose, normalizeAngle } from './placementLayout';

/**
 * P3-5b/5c (docs/tasks/mobile/P3-5-resume-later.md Rev 2): the pure parts of the phone's block placement: which blocks a home holds, where a block
 * starts, the save body, the marks and the door lists of the door snap. The math (`blockDraft`, `blockDoorSnap`, ...) is the engine's.
 */

const NO_VOIDS: never[] = [];
const planInput = (home: Pick<HomeDetail, 'levels' | 'spaces' | 'connections'>) => home as unknown as HomePlanInput;

/** D5: the pending blocks of a home (the live unplaced spaces with a session pose, by the pose's key). */
export const pendingBlocks = (home: Pick<HomeDetail, 'spaces'>): SessionBlock[] => sessionBlocks(home.spaces as unknown as BlockSpaceLike[]);

/**
 * D10: where a block starts: one metre right of the placed bounds of the level(s) its rooms are on, at the top of them. A block whose levels have
 * nothing placed starts beside the placed rooms of the whole home, or at the origin when nothing is placed anywhere.
 */
export function blockStart(home: Pick<HomeDetail, 'levels' | 'spaces' | 'connections'>, block: SessionBlock): BlockPose {
  const boundsOf = (levelId: string) => homePlan(planInput(home), levelId, { voids: NO_VOIDS }).bounds;
  const own = [...new Set(block.members.map((m) => m.levelId))].map(boundsOf);
  const bounds = own.some(Boolean) ? own : home.levels.map((l) => boundsOf(l.id));
  return blockStartPose(bounds, block.members);
}

/** The pose of a member in a draft (a member the draft lacks sits at its session pose, as in the identity block). */
const draftPose = (member: BlockMember, draft: PlacementDraft) => draft[member.id] ?? blockMemberPose(member.pose, BLOCK_IDENTITY);

/**
 * The one write of a block: EVERY member once (the server answers 409 BLOCK_CHANGED for a partial or foreign set, so no stray entry of the
 * draft is ever sent), in member order, with `rotationY` normalised and the pose inside the API's range.
 */
export function blockPayload(members: readonly BlockMember[], draft: PlacementDraft): { spaces: { id: string; x: number; z: number; rotationY: number }[] } {
  return {
    spaces: members.map((m) => {
      const p = clampPose(draftPose(m, draft));
      return { id: m.id, x: p.x, z: p.z, rotationY: normalizeAngle(p.rotationY) };
    }),
  };
}

export function safeShared(home: HomeDetail): SharedWalls | null {
  try {
    return sharedWalls(home as unknown as DollhouseInput);
  } catch {
    return null;
  }
}

export interface BlockMarks {
  /** Room pairs (one member in the block, one not) the draft leaves crossing; `null` when the shared-wall pass failed. */
  crossings: number | null;
  /** Rooms scanned inside each other (nested overlap) across the block's border. */
  overlaps: number;
  /** The rooms drawn red: both rooms of every such pair. */
  ids: Set<string>;
}

/** D10: the marks of the block placement in `applied` (the draft laid over the home). Pairs inside the block, and between old rooms, are not the placement's. */
export function blockMarks(applied: HomeDetail, memberIds: ReadonlySet<string>, shared: SharedWalls | null = safeShared(applied)): BlockMarks {
  const nested = ((): NestedPair[] => {
    try {
      return blockOverlapPairs(nestedPairs(planInput(applied)), memberIds);
    } catch {
      return [];
    }
  })();
  const ids = new Set<string>();
  for (const pair of nested) { ids.add(pair.aId); ids.add(pair.bId); }
  if (shared) {
    for (const note of shared.notes) {
      if (note.kind !== 'CROSSING' || memberIds.has(note.a.spaceId) === memberIds.has(note.b.spaceId)) continue;
      ids.add(note.a.spaceId);
      ids.add(note.b.spaceId);
    }
  }
  return { crossings: blockCrossings(shared, memberIds), overlaps: nested.length, ids };
}

// ───────────────────────────── 5c: door snap ─────────────────────────────

export type DoorKind = 'DOOR' | 'OPENING';
export interface DoorRow {
  id: string;
  type: DoorKind;
  widthCm: number;
  /** 1-based number of the polygon edge the door is in; null for a door on an interior wall. */
  wall: number | null;
}

/**
 * The doors a user can pick in `space`: DOOR and OPENING (never a window) that exist as door segments, and that belong to no connection yet: the link
 * is created after the placement with `POST /connections`, which answers 409 OPENING_IN_USE for an opening that is taken (the block's own capture doors
 * among its rooms included).
 */
export function freeDoors(space: Pick<HomeSpaceView, 'id' | 'room'>, connections: Pick<HomeDetail['connections'][number], 'spaceAId' | 'spaceBId' | 'openingAId' | 'openingBId'>[]): DoorRow[] {
  const taken = new Set(connections.flatMap((c) => [
    ...(c.openingAId ? [`${c.spaceAId}:${c.openingAId}`] : []),
    ...(c.spaceBId && c.openingBId ? [`${c.spaceBId}:${c.openingBId}`] : []),
  ]));
  const room = space.room as unknown as Pick<HomePlanSpace['room'], 'floorPolygon' | 'openings' | 'structures' | 'structureOpenings'>;
  const segments = placementDoorSegments(room);
  const rows: DoorRow[] = [];
  const add = (id: string, type: string, wall: number | null) => {
    const seg = segments.get(id);
    if ((type !== 'DOOR' && type !== 'OPENING') || !seg || taken.has(`${space.id}:${id}`)) return;
    rows.push({ id, type, widthCm: Math.round(Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]) * 100), wall });
  };
  for (const o of room.openings) add(o.id, o.type, Number.isInteger(o.wallIndex) ? o.wallIndex + 1 : null);
  for (const o of room.structureOpenings) add(o.id, o.type, null);
  return rows;
}

export interface BlockDoorPick { oldSpaceId: string; oldDoorId: string; newSpaceId: string; newDoorId: string }

/** The engine's input for one pick: the home's levels, its placed rooms and the block's members. */
export function blockSnapInput(home: HomeDetail, members: readonly BlockMember[], pick: BlockDoorPick): BlockDoorSnapInput {
  return {
    levels: home.levels,
    placed: (home.spaces as unknown as HomePlanSpace[]).filter((s) => s.placed),
    oldSpaceId: pick.oldSpaceId, oldDoorId: pick.oldDoorId,
    members, newSpaceId: pick.newSpaceId, newDoorId: pick.newDoorId,
  };
}

export const snapPick = (home: HomeDetail, members: readonly BlockMember[], pick: BlockDoorPick) => blockDoorSnap(blockSnapInput(home, members, pick));

/**
 * Whether the picked door pair still holds under `block` (a drag, a turn or an undo after the snap can break it): the door centres within
 * `DOOR_MATCH.tangential` of the snap's target (0.11 m across the wall, on it along it). The link is created only when this is true.
 */
export function doorPairHolds(home: HomeDetail, members: readonly BlockMember[], pick: BlockDoorPick, block: BlockPose): boolean {
  const residual = blockDoorResidual(blockSnapInput(home, members, pick), block);
  return !!residual && Math.hypot(residual.along, residual.across - PLACEMENT_ALIGN_BAND_MIN) <= DOOR_MATCH.tangential;
}

/** The connection kind of a picked pair: a DOOR when either side is one (as `captureConnections`), else an OPENING. */
export function doorLinkKind(a: DoorKind, b: DoorKind): DoorKind {
  return a === 'DOOR' || b === 'DOOR' ? 'DOOR' : 'OPENING';
}

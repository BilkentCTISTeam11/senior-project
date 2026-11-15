import { useMemo } from 'react';
import {
  ALIGN_BIG_MOVE_M,
  ALIGN_BIG_TURN_DEG,
  applyPlacementDraft,
  blockDraft,
  blockPoseFromMember,
  blockStartPose,
  ensureCounterClockwise,
  homePlan,
  homeSpaceVoids,
  placementDoorSegments,
  placementPivot,
  placementShift,
  placementSnap,
  placementToHome,
  pointInPolygon,
  rotatePlanPoint,
  sessionBlocks,
  sharedWalls,
  viewBoundsOf,
  wallsOf,
  type BlockMember,
  type BlockPose,
  type HomePlan,
  type PlacementAlignMove,
  type PlacementAlignResidual,
  type PlacementAlignResidualReason,
  type PlacementDoorStatus,
  type PlacementDraft,
  type PlacementPose,
  type PlacementShift,
  type PlanBounds,
  type PlanRoom,
  type SharedWallBody,
  type SharedWallNote,
  type SharedWalls,
  type SpaceVoid,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import type { HomeDetail, HomeSpaceView } from './homes.api';

/**
 * P3-3d web layout mode: the pure helpers of the placement panel (what is drawn, what is said, where a tap lands). Everything is in
 * the home frame, metres, unless it says "view" (the frame the plan is drawn in: the home turned by the view angle).
 */

/** Wall thickness chips on a selected shared wall, metres (spec section 6). Never applied automatically. */
export const THICKNESS_CHIPS = [0.1, 0.15, 0.2, 0.25, 0.3] as const;
/** A move of a placed room beyond this many metres is a re-placement, not a drift correction: it asks on save. */
export const FAR_MOVE_M = 1;
/** Screen pixels around a small room that still count as a hit. */
export const ROOM_HIT_MARGIN_PX = 10;

export const poseOfSpace = (s: Pick<HomeSpaceView, 'x' | 'z' | 'rotationY'>): PlacementPose => ({ x: s.x, z: s.z, rotationY: s.rotationY });

/**
 * The pose that draws an UNPLACED room where the plan's strip puts it: a pure translation (the strip ignores the stored pose).
 * `polygon` is the strip polygon of the base plan, `floorPolygon` the room's own polygon (same vertex order).
 */
export function stripPoseOf(polygon: readonly Vec2[], floorPolygon: readonly (readonly [number, number])[]): PlacementPose {
  const p = polygon[0], q = floorPolygon[0];
  return p && q ? { x: p[0] - q[0], z: p[1] - q[1], rotationY: 0 } : { x: 0, z: 0, rotationY: 0 };
}

/** The pose a room is DRAWN with: the draft's, else the stored one, else (unplaced) where the frozen strip holds it. */
export function displayPose(space: HomeSpaceView, draft: PlacementDraft, basePlan: Pick<HomePlan, 'rooms'>): PlacementPose {
  const own = draft[space.id];
  if (own) return own;
  if (space.placed) return poseOfSpace(space);
  const stripped = basePlan.rooms.find((r) => r.spaceId === space.id);
  return stripped ? stripPoseOf(stripped.polygon, space.room.floorPolygon) : poseOfSpace(space);
}

/**
 * The plan of the draft home with the unplaced strip frozen from the base: a room still unplaced in the draft stays exactly where the
 * base plan drew it, so rooms leaving the strip do not shuffle the ones that remain.
 */
export function frozenStripPlan(base: HomePlan, drawn: HomePlan): HomePlan {
  const baseRooms = new Map(base.rooms.map((r) => [r.spaceId, r]));
  const rooms: PlanRoom[] = drawn.rooms.map((r) => (r.placed ? r : (baseRooms.get(r.spaceId) ?? r)));
  return { ...drawn, rooms };
}

/**
 * View-frame fit bounds of everything the level can show (placed rooms, the strip, the level's stairs), with a margin. `drawn` (the
 * plan of the draft home) adds the draft poses on a side only where they reach past the base bounds plus margin: the extent only ever
 * grows, so a room dragged past the edge stays in view, while small moves never rescale the plan.
 */
export function placementFitExtent(base: HomePlan, viewAngle: number, margin = 0.5, drawn?: HomePlan): PlanBounds | null {
  const pointsOf = (plan: HomePlan): Vec2[] => [...plan.rooms.flatMap((r) => r.polygon), ...plan.stairs.flatMap((s) => s.footprint)];
  const b = viewBoundsOf(pointsOf(base), viewAngle);
  if (!b) return null;
  const box = { minX: b.minX - margin, minZ: b.minZ - margin, maxX: b.maxX + margin, maxZ: b.maxZ + margin };
  const d = drawn ? viewBoundsOf(pointsOf(drawn), viewAngle) : null;
  if (!d) return box;
  return {
    minX: d.minX < box.minX ? d.minX - margin : box.minX,
    minZ: d.minZ < box.minZ ? d.minZ - margin : box.minZ,
    maxX: d.maxX > box.maxX ? d.maxX + margin : box.maxX,
    maxZ: d.maxZ > box.maxZ ? d.maxZ + margin : box.maxZ,
  };
}

/** The level whose rooms are drawn as a faint ghost: the one below, else the one above. */
export function ghostLevelId(levels: readonly { id: string; sortOrder: number }[], levelId: string): string | null {
  const sorted = [...levels].sort((a, b) => a.sortOrder - b.sortOrder);
  const i = sorted.findIndex((l) => l.id === levelId);
  if (i < 0) return null;
  return sorted[i - 1]?.id ?? sorted[i + 1]?.id ?? null;
}

/** A home point of a room drawn with pose `from`, where it goes when the room is shown with pose `to` (the point keeps its room-local place). */
export function movePoint(from: PlacementPose, to: PlacementPose, p: Vec2): Vec2 {
  // local = R(-r)(p - pos); in `rotateY`'s sense R(-r) is `rotatePlanPoint(+r)`.
  return placementToHome(to, rotatePlanPoint([p[0] - from.x, p[1] - from.z], from.rotationY));
}

/**
 * A room drawn with pose `from`, as it looks when shown with pose `to`: the outline, the label point and the zones (outline and label
 * point; P3-4) go through `movePoint`; the rest (name, areas, flags) is the room's own. The label of a moving room stays upright and
 * follows the room, while the drawn outlines are carried by the `moveMatrix` transform.
 */
export function moveRoomPose(from: PlacementPose, to: PlacementPose, room: PlanRoom): PlanRoom {
  const move = (p: Vec2) => movePoint(from, to, p);
  return {
    ...room,
    polygon: room.polygon.map(move),
    labelPoint: room.labelPoint ? move(room.labelPoint) : null,
    zones: (room.zones ?? []).map((z) => ({ ...z, polygon: z.polygon.map(move), labelPoint: move(z.labelPoint) })),
  };
}

/**
 * The SVG `matrix(...)` that carries the screen picture of a rigid room move: a room drawn with pose `from` is shown at pose `to`.
 * `project` is the plan's fit projection (home metres -> view box). Derived from three reference points, so it is right for any
 * view angle and any sign convention: `project(placementToHome(to, local)) = M * project(placementToHome(from, local))`.
 */
export function moveMatrix(project: (p: Vec2) => Vec2, from: PlacementPose, to: PlacementPose): string {
  const homePts: Vec2[] = [[0, 0], [1, 0], [0, 1]];
  const s = homePts.map(project);
  const t = homePts.map((p) => project(movePoint(from, to, p)));
  const ux = s[1]![0] - s[0]![0], uy = s[1]![1] - s[0]![1], vx = s[2]![0] - s[0]![0], vy = s[2]![1] - s[0]![1];
  const det = ux * vy - uy * vx;
  if (!(Math.abs(det) > 1e-12)) return 'matrix(1 0 0 1 0 0)';
  const tux = t[1]![0] - t[0]![0], tuy = t[1]![1] - t[0]![1], tvx = t[2]![0] - t[0]![0], tvy = t[2]![1] - t[0]![1];
  // A maps u -> tu and v -> tv: A = T * S^-1.
  const a = (tux * vy - tvx * uy) / det, c = (tvx * ux - tux * vx) / det;
  const b = (tuy * vy - tvy * uy) / det, d = (tvy * ux - tuy * vx) / det;
  const e = t[0]![0] - (a * s[0]![0] + c * s[0]![1]);
  const f = t[0]![1] - (b * s[0]![0] + d * s[0]![1]);
  return `matrix(${a} ${b} ${c} ${d} ${e} ${f})`;
}

/**
 * The room under `point`: the selected room first, else the smallest polygon; a small room still gets `margin` metres around it.
 * (Kept local to the web plan for now; it moves to the shared engine if the stair editor or the phone plan need the same hit rule.)
 */
export function hitRoom(plan: Pick<HomePlan, 'rooms'>, point: Vec2, selectedSpaceId: string | null | undefined, margin = 0): string | null {
  const inside = plan.rooms.filter((r) => !r.invalid && r.polygon.length >= 3 && pointInPolygon(point, r.polygon));
  if (selectedSpaceId && inside.some((r) => r.spaceId === selectedSpaceId)) return selectedSpaceId;
  const smallest = [...inside].sort((a, b) => a.area - b.area)[0];
  if (smallest) return smallest.spaceId;
  if (!(margin > 0)) return null;
  let best: { id: string; d: number } | null = null;
  for (const r of plan.rooms) {
    if (r.invalid || r.polygon.length < 3) continue;
    const d = distanceToPolygon(point, r.polygon);
    if (d <= margin && (!best || d < best.d)) best = { id: r.spaceId, d };
  }
  return best ? best.id : null;
}

function distanceToPolygon(p: Vec2, polygon: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = polygon[j]!, [bx, by] = polygon[i]!;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const k = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - (ax + k * dx), p[1] - (ay + k * dy)));
  }
  return best;
}

/** The shift of a room against its stored pose as the user sees it: centimetres right / down on screen and degrees counter-clockwise. */
export interface ShiftView {
  right: number;
  down: number;
  deg: number;
}

/** "Kayma": `placementShift` at the room's centroid, turned into the VIEW frame so "right" and "up" are what the screen shows. */
export function shiftView(from: PlacementPose, to: PlacementPose, floorPolygon: readonly (readonly [number, number])[], viewAngle: number): ShiftView {
  const centroid = placementPivot(floorPolygon.map((p) => [p[0], p[1]] as Vec2));
  const s: PlacementShift = placementShift(from, to, centroid);
  const [vx, vz] = rotatePlanPoint([s.dx, s.dz], viewAngle);
  return { right: vx * 100, down: vz * 100, deg: s.rotationDeg };
}

/** Rounded parts of a shift line; a part that rounds to zero is left out (`deg` has one decimal). */
export function shiftParts(v: ShiftView): { right: number; down: number; deg: number } {
  const round = (n: number) => (Math.abs(n) < 0.5 ? 0 : Math.round(n));
  return { right: round(v.right), down: round(v.down), deg: Math.abs(v.deg) < 0.05 ? 0 : Math.round(v.deg * 10) / 10 };
}

/**
 * Where to move a room so the inner-face gap of a shared wall becomes `target` metres: the translation (home frame) of the SELECTED
 * room along the faces' normal; the neighbour stays. Null when the selected room is not part of the body.
 */
export function thicknessMove(body: SharedWallBody, selectedSpaceId: string, target: number): Vec2 | null {
  const [a0, a1, b1, b0] = body.polygon;
  const len = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
  if (!(len > 1e-9)) return null;
  const dir: Vec2 = [(a1[0] - a0[0]) / len, (a1[1] - a0[1]) / len];
  const n: Vec2 = [-dir[1], dir[0]];
  const midA: Vec2 = [(a0[0] + a1[0]) / 2, (a0[1] + a1[1]) / 2];
  const midB: Vec2 = [(b0[0] + b1[0]) / 2, (b0[1] + b1[1]) / 2];
  const side = (midB[0] - midA[0]) * n[0] + (midB[1] - midA[1]) * n[1] >= 0 ? 1 : -1;
  const w: Vec2 = [n[0] * side, n[1] * side]; // from A's face towards B's face
  const delta = target - body.thickness;
  if (body.a.spaceId === selectedSpaceId) return [-w[0] * delta, -w[1] * delta];
  if (body.b.spaceId === selectedSpaceId) return [w[0] * delta, w[1] * delta];
  return null;
}

export interface PlacementAnalysis {
  /** The draft home (draft laid over the base). */
  home: HomeDetail;
  /** Shared walls of the draft home; undefined when the engine fails (the rooms then show no analysis). */
  shared: SharedWalls | undefined;
}

/** The draft home and its P3-3f shared walls; a failure leaves `shared` undefined. Not cached: the caller memoizes on the draft. */
export function analysePlacement(base: HomeDetail, draft: PlacementDraft): PlacementAnalysis {
  const home = applyPlacementDraft(base, draft);
  let shared: SharedWalls | undefined;
  try {
    shared = sharedWalls(home);
  } catch (error) {
    if (typeof console !== 'undefined') console.warn('[placement] shared walls failed', error);
  }
  return { home, shared };
}

/** Bodies of a room (a or b), and the notes about it. */
export const bodiesOf = (shared: SharedWalls | undefined, spaceId: string): SharedWallBody[] =>
  (shared?.bodies ?? []).filter((b) => b.a.spaceId === spaceId || b.b.spaceId === spaceId);
export const notesOf = (shared: SharedWalls | undefined, spaceId: string): SharedWallNote[] =>
  (shared?.notes ?? []).filter((n) => n.a.spaceId === spaceId || n.b.spaceId === spaceId);

/** The id of the other room of a body or note. */
export const otherOf = (item: { a: { spaceId: string }; b: { spaceId: string } }, spaceId: string): string => (item.a.spaceId === spaceId ? item.b.spaceId : item.a.spaceId);

/** Home-frame segment of wall `index` of a room at the given pose (wall numbering as `sharedWalls`: the polygon made counter-clockwise first). */
export function wallSegmentAt(space: Pick<HomeSpaceView, 'room'>, pose: PlacementPose, index: number): [Vec2, Vec2] | null {
  const ccw = ensureCounterClockwise(space.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2));
  const poly = ccw.map((p) => placementToHome(pose, p));
  const w = wallsOf(poly)[index];
  return w ? [w.start, w.end] : null;
}

/**
 * Red segments for the CROSSING notes of the given level: both walls of the pair, at the draft poses. `movingId` splits off the walls
 * of the room being dragged (`moving`, with the pose they were computed at): the plan carries those by the drag transform.
 */
export function crossingParts(home: HomeDetail, shared: SharedWalls | undefined, levelId: string, movingId?: string | null): { fixed: [Vec2, Vec2][]; moving: [Vec2, Vec2][]; movingPose: PlacementPose | null } {
  const fixed: [Vec2, Vec2][] = [];
  const moving: [Vec2, Vec2][] = [];
  let movingPose: PlacementPose | null = null;
  const byId = new Map(home.spaces.map((s) => [s.id, s]));
  for (const n of shared?.notes ?? []) {
    if (n.kind !== 'CROSSING') continue;
    for (const side of [n.a, n.b]) {
      const s = byId.get(side.spaceId);
      if (!s || s.levelId !== levelId) continue;
      const seg = wallSegmentAt(s, poseOfSpace(s), side.wallIndex);
      if (!seg) continue;
      if (movingId && s.id === movingId) {
        moving.push(seg);
        movingPose = poseOfSpace(s);
      } else fixed.push(seg);
    }
  }
  return { fixed, moving, movingPose };
}

/** The members of block `key` in `home` (live unplaced spaces with that session key, sorted by id); empty when the block is gone. */
export const blockMembersOf = (home: Pick<HomeDetail, 'spaces'>, key: string): BlockMember[] => sessionBlocks(home.spaces as never).find((b) => b.key === key)?.members ?? [];

/**
 * The draft that puts block `key` where a block starts: beside the placed bounds of the level(s) of its rooms with a 1 m gap, yaw 0
 * (`blockStartPose`). One entry per member; seeded once when the block mode opens.
 */
export function blockStartDraft(home: HomeDetail, key: string): PlacementDraft {
  const members = blockMembersOf(home, key);
  const levelIds = [...new Set(members.map((m) => m.levelId))];
  return blockDraft(members, blockStartPose(levelIds.map((id) => homePlan(home, id).bounds), members));
}

/** The block pose a draft implies (from the first member that has an entry); null when no member has one. */
export function blockPoseOfDraft(members: readonly BlockMember[], draft: PlacementDraft): BlockPose | null {
  const m = members.find((x) => draft[x.id]);
  return m ? blockPoseFromMember(m.pose, draft[m.id]!) : null;
}

/** The same members (ids and session poses) in two lists: a reload that changed nothing about the block. */
export function sameBlockMembers(a: readonly BlockMember[], b: readonly BlockMember[]): boolean {
  return a.length === b.length && a.every((m, i) => {
    const o = b[i]!;
    return m.id === o.id && m.pose.x === o.pose.x && m.pose.z === o.pose.z && m.pose.rotationY === o.pose.rotationY;
  });
}

/**
 * P3-5 5b block mode: the red walls of the CROSSING notes with exactly ONE side in the block (the pairs `blockCrossings` counts; a scan's own
 * member-member pairs and old-old pairs are not the block's). With `grabbedId` (a member under the pointer) the walls of the members go to
 * `moving` and ride one rigid transform with the block; `movingPose` is then the pose of the GRABBED member in `home` (the transform is the
 * same for every member, so one `from` pose serves all). Without it every wall is `fixed`.
 */
export function blockCrossingParts(
  home: HomeDetail,
  shared: SharedWalls | undefined,
  levelId: string,
  memberIds: ReadonlySet<string>,
  grabbedId: string | null,
): { fixed: [Vec2, Vec2][]; moving: [Vec2, Vec2][]; movingPose: PlacementPose | null } {
  const fixed: [Vec2, Vec2][] = [];
  const moving: [Vec2, Vec2][] = [];
  const byId = new Map(home.spaces.map((s) => [s.id, s]));
  const grabbed = grabbedId ? byId.get(grabbedId) : undefined;
  for (const n of shared?.notes ?? []) {
    if (n.kind !== 'CROSSING' || memberIds.has(n.a.spaceId) === memberIds.has(n.b.spaceId)) continue;
    for (const side of [n.a, n.b]) {
      const s = byId.get(side.spaceId);
      if (!s || s.levelId !== levelId) continue;
      const seg = wallSegmentAt(s, poseOfSpace(s), side.wallIndex);
      if (!seg) continue;
      if (grabbed && memberIds.has(s.id)) moving.push(seg);
      else fixed.push(seg);
    }
  }
  return { fixed, moving, movingPose: grabbed && moving.length > 0 ? poseOfSpace(grabbed) : null };
}

/** An angle in radians turned into (-pi, pi]; a saved rotation never accumulates full turns. */
export function normaliseRotation(r: number): number {
  const turn = 2 * Math.PI;
  let a = r % turn;
  if (a > Math.PI) a -= turn;
  else if (a <= -Math.PI) a += turn;
  return Object.is(a, -0) ? 0 : a;
}

export interface DoorChip {
  connectionId: string;
  /** Home frame: the selected room's door centre. */
  at: Vec2;
  matched: boolean;
  offsetMm: number;
}

/** Chips for door statuses of one room at a pose (eligible doors only: walls parallel within 3 degrees and a passage, not a stray pair). */
export function chipsFromStatuses(space: Pick<HomeSpaceView, 'room'>, pose: PlacementPose, doors: readonly PlacementDoorStatus[]): DoorChip[] {
  const segments = placementDoorSegments(space.room);
  const chips: DoorChip[] = [];
  for (const d of doors) {
    if (!d.eligible) continue;
    const seg = segments.get(d.ownOpeningId);
    if (!seg) continue;
    chips.push({ connectionId: d.connectionId, at: placementToHome(pose, seg.centre), matched: d.matched, offsetMm: d.offsetMm });
  }
  return chips;
}

/** Door status chips of a room at rest at `pose` (no snapping). */
export function doorChips(home: HomeDetail, spaceId: string, pose: PlacementPose, others: readonly HomeSpaceView[]): DoorChip[] {
  const space = home.spaces.find((s) => s.id === spaceId);
  if (!space) return [];
  const result = placementSnap({ space, start: pose, pose, others, connections: home.connections }, { radius: 0, enabled: false });
  return chipsFromStatuses(space, pose, result.doors);
}

/** Straight-line distance between where a room's centroid was and is, metres. */
export function movedDistance(from: PlacementPose, to: PlacementPose, floorPolygon: readonly (readonly [number, number])[]): number {
  const c = placementPivot(floorPolygon.map((p) => [p[0], p[1]] as Vec2));
  const a = placementToHome(from, c), b = placementToHome(to, c);
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

// ---- "Kaymalari duzelt" (spec section 7) -----------------------------------------------------------------------------------

/** The `homes.placement.align.*` key of the plain-word text of each residual reason (a missing reason is a compile error). */
export const ALIGN_RESIDUAL_KEY: Record<PlacementAlignResidualReason, string> = {
  NESTED: 'residualNested',
  UNSOLVABLE: 'residualUnsolvable',
  BOTH_FIXED: 'residualBothFixed',
  LIMIT: 'residualLimit',
  THICK: 'residualThick',
  DOOR_OFFSET: 'residualDoor',
};

export interface AlignMoveView {
  spaceId: string;
  /** Rounded parts as in the shift line: centimetres right / down on screen, degrees counter-clockwise (a part that rounds to zero is 0). */
  parts: { right: number; down: number; deg: number };
  /** Over the engine's `ALIGN_BIG_MOVE_M` or `ALIGN_BIG_TURN_DEG`: the user is asked to check it. */
  big: boolean;
}

/** One proposed move as the user sees it: the home-frame shift turned through `viewAngle` like `shiftView`. */
export function alignMoveView(move: PlacementAlignMove, viewAngle: number): AlignMoveView {
  const [vx, vz] = rotatePlanPoint([move.dx, move.dz], viewAngle);
  return {
    spaceId: move.spaceId,
    parts: shiftParts({ right: vx * 100, down: vz * 100, deg: move.dRotationDeg }),
    big: Math.hypot(move.dx, move.dz) > ALIGN_BIG_MOVE_M || Math.abs(move.dRotationDeg) > ALIGN_BIG_TURN_DEG,
  };
}

export interface AlignResidualLine {
  reason: PlacementAlignResidualReason;
  spaceIds: [string, string];
  /** THICK: the gap; DOOR_OFFSET: the door offset (at least 1); else null. */
  cm: number | null;
}

/** The residuals as lines for the summary: one per room pair and reason (several wall pairs between two rooms say the same thing once). */
export function alignResidualLines(residual: readonly PlacementAlignResidual[]): AlignResidualLine[] {
  const seen = new Set<string>();
  const lines: AlignResidualLine[] = [];
  for (const r of residual) {
    const key = `${r.reason}|${r.spaceIds[0]}|${r.spaceIds[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cm = (r.reason === 'THICK' || r.reason === 'DOOR_OFFSET') && r.d !== null ? Math.max(1, Math.round(Math.abs(r.d) * 100)) : null;
    lines.push({ reason: r.reason, spaceIds: r.spaceIds, cm });
  }
  return lines;
}

/**
 * P3-6q: the gallery voids of a home (`homeSpaceVoids`), derived once per saved version and handed to every `homePlan` and
 * `homeAreaTable` call, which would otherwise derive them again on each call. The key is the spaces and levels (react-query keeps
 * the very arrays across a refetch that changed nothing) plus the lower ends of the STAIR connections (the one thing the derivation
 * reads from the connections): a stair draft frame changes the connections' params only, so it does not derive again.
 * `null` (the caller was given the voids, or draws a plan that is not its own) derives nothing and returns `[]`.
 */
const NO_VOIDS: SpaceVoid[] = [];
export function useHomeSpaceVoids(home: HomeDetail | null | undefined): SpaceVoid[] {
  const stairLower = home ? home.connections.filter((c) => c.kind === 'STAIR').map((c) => c.spaceAId).sort().join('|') : '';
  const spaces = home?.spaces, levels = home?.levels;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `home` is read through its spaces, levels and stair lower ends only (see above)
  return useMemo(() => (home ? homeSpaceVoids(home) : NO_VOIDS), [spaces, levels, stairLower]);
}

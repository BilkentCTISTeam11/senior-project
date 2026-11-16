import {
  ALIGN_BIG_MOVE_M,
  ALIGN_BIG_TURN_DEG,
  placementMoved,
  placementPivot,
  placementPoseChanged,
  placementPoseOf,
  placementShift,
  placementToHome,
  rotateAbout,
  translatePose,
  type HomePlan,
  type PlacementAlignInput,
  type PlacementAlignMove,
  type PlacementAlignResidualReason,
  type PlacementAlignSpace,
  type PlacementDraft,
  type PlacementMove,
  type PlacementPose,
  type PlacementSnapLine,
  type SharedWallBody,
  type SharedWalls,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import type { SharedValue } from 'react-native-reanimated';
import type { HomeDetail, HomeSpaceView } from '../capture/homeCapture.api';
import { distanceToPolygon, pointInPolygon, projectPlanPoint, type PlanProjection } from './canvasTransform';

/**
 * P3-3d commit 4 (docs/tasks/mobile/P3-3d-manual-placement.md section 6): the pure parts of the phone's "Yerlesimi duzenle" mode.
 * Frames: the draft and every pose are in the HOME frame; what the user sees and touches is the VIEW frame (the plan is drawn turned
 * by `viewAngle`, see `projectPlanPoint`), so nudges and the "saga / yukari" words go through `viewToHome` / `homeToView`. A
 * counter-clockwise turn on screen is a positive `rotationY` whatever the view angle (rotations commute), so rotation needs no map.
 */

export const NUDGE_CM = 1;
export const NUDGE_LONG_CM = 5;
/** A move longer than this (metres, measured at the room's centroid) asks for confirmation on save. */
export const BIG_MOVE_M = 1;
/** Smallest touch target (points): a smaller room gets a wider hit margin. */
export const MIN_TARGET_PT = 44;
export const HIT_MARGIN_PT = 12;
/** A one-finger touch that starts on the selected room becomes a drag only after it has moved this far (points); a shorter touch is a tap. */
export const DRAG_SLOP_PT = 6;
/** The API's `HOME_MAX_OFFSET`: a pose beyond it would be a 400, so a drag stops there. */
export const POSE_LIMIT = 10_000;
/** The wall thicknesses a user may pick for a selected shared wall (cm). Never applied automatically. */
export const THICKNESS_CHOICES_CM = [10, 15, 20, 25, 30] as const;
/** The throttle of the full recompute (shared walls, crossings, doors) while a room is dragged, milliseconds. */
export const LIVE_THROTTLE_MS = 120;

/** `[active, x0, z0, r0, x1, z1, r1]`: the dragged room is drawn moved from pose 0 (where its geometry is) to pose 1 (the live pose). */
export const IDLE_TRANSFORM: readonly number[] = [0, 0, 0, 0, 0, 0, 0];

/** What `HomeFloorPlan` needs to draw and drive the layout mode; built by `useHomePlacement`. */
export interface PlacementLayoutView {
  /** The home as it was when the mode opened: the unplaced strip is frozen from it. */
  baseHome: HomeDetail;
  /** The shared walls of the draft home (the screen computes them once for the panel and the plan). */
  shared: SharedWalls | null;
  selectedId: string | null;
  selectedBodyId: string | null;
  /** Set while a finger moves a room: its walls and bodies are hidden or drawn by transform, never from state per frame. */
  draggingId: string | null;
  /** Rooms moved in this session or placed by hand before: they carry "elle yerlestirildi". */
  handPlacedIds: ReadonlySet<string>;
  /** Rooms drawn red: the room being placed and every room it crosses. */
  crossingIds: ReadonlySet<string>;
  /** The level drawn as a faint ghost (stacked walls). */
  ghostLevelId: string | null;
  snapLines: readonly PlacementSnapLine[];
  /** The text above the finger while dragging. */
  readout: string | null;
  /** See `IDLE_TRANSFORM`; written from the JS side per move, read by the UI thread. */
  transform: SharedValue<number[]>;
  /**
   * P3-5b: block mode. The rooms that move together (a pending scan's rooms): drawn in the moving group, any of them grabs a drag, and `selectedId`
   * plays no part in either. Absent in the single-room mode, which behaves exactly as before.
   */
  groupIds?: ReadonlySet<string>;
  /** P3-5b: with `groupIds`, the rooms being dragged (all of the group while it moves); `draggingId` is then only the flag. */
  draggingIds?: ReadonlySet<string> | null;
  /** `bodyId` set = a shared wall was tapped (its room stays selected); both null = nothing hit. */
  onSelect: (spaceId: string | null, bodyId: string | null) => void;
  /** One-finger drag of the selected room: home point and the screen scale (points per metre, zoom included) for the snap radius. */
  onDrag: (point: Vec2, phase: 'start' | 'move' | 'end' | 'cancel', pixelsPerMetre: number) => void;
}

// ───────────────────────────── frames ─────────────────────────────

/** A step of (right, down) on screen, metres, as a step in the home frame (the inverse of the view turn). */
export function viewToHome(right: number, down: number, angle: number): Vec2 {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [right * c + down * s, -right * s + down * c];
}
/** A home-frame step as (right, down) on screen, metres. */
export function homeToView(dx: number, dz: number, angle: number): Vec2 {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [dx * c - dz * s, dx * s + dz * c];
}

/**
 * The SVG matrix `[a b c d e f]` that carries a drawing made at pose 0 to pose 1 (`xf` = `IDLE_TRANSFORM` layout) under the plan
 * projection: `svg' = R(phi)(svg - project(p0)) + project(p1)`, `phi = r1 - r0` (the rotation sense of `rotateY`). It is exact with a
 * view angle too, because rotations commute. Runs on the UI thread.
 */
export function poseMatrix(xf: readonly number[], projection: PlanProjection): [number, number, number, number, number, number] {
  'worklet';
  if (!xf[0]) return [1, 0, 0, 1, 0, 0];
  const a = projectPlanPoint([xf[1]!, xf[2]!], projection), b = projectPlanPoint([xf[4]!, xf[5]!], projection);
  const phi = xf[6]! - xf[3]!;
  const c = Math.cos(phi), s = Math.sin(phi);
  return [c, -s, s, c, b[0] - (c * a[0] + s * a[1]), b[1] - (-s * a[0] + c * a[1])];
}

// ───────────────────────────── poses ─────────────────────────────

export const clampPose = (p: PlacementPose): PlacementPose => {
  const c = (v: number) => (Number.isFinite(v) ? Math.max(-POSE_LIMIT, Math.min(POSE_LIMIT, v)) : 0);
  return { x: c(p.x), z: c(p.z), rotationY: Number.isFinite(p.rotationY) ? p.rotationY : 0 };
};

/** The pose that puts an unplaced room where the (frozen) strip draws it: the strip only moves a room, never turns it. */
export function stripPoseOf(space: Pick<HomeSpaceView, 'id' | 'room'>, plan: Pick<HomePlan, 'rooms'>): PlacementPose | null {
  const room = plan.rooms.find((r) => r.spaceId === space.id);
  const first = space.room.floorPolygon[0];
  if (!room || room.polygon.length === 0 || !first) return null;
  return { x: room.polygon[0]![0] - first[0]!, z: room.polygon[0]![1] - first[1]!, rotationY: 0 };
}

/** Where a room is now: the draft's pose, else its stored one, else (unplaced) its place in the strip. */
export function currentPose(space: HomeSpaceView, draft: PlacementDraft, basePlan: Pick<HomePlan, 'rooms'> | null): PlacementPose | null {
  const drafted = draft[space.id];
  if (drafted) return drafted;
  if (space.placed) return placementPoseOf(space);
  return basePlan ? stripPoseOf(space, basePlan) : null;
}

const polygonOf = (space: Pick<HomeSpaceView, 'room'>) => space.room.floorPolygon as unknown as Vec2[];

/** The home-frame point a room turns about: its centroid at `pose`. */
export const pivotHome = (space: Pick<HomeSpaceView, 'room'>, pose: PlacementPose): Vec2 => placementToHome(pose, placementPivot(polygonOf(space)));

export const rotatedPose = (space: Pick<HomeSpaceView, 'room'>, pose: PlacementPose, deltaRad: number): PlacementPose =>
  clampPose(rotateAbout(pose, pivotHome(space, pose), deltaRad));

/** A nudge of (right, down) metres on screen. */
export const nudgedPose = (pose: PlacementPose, right: number, down: number, angle: number): PlacementPose => {
  const [dx, dz] = viewToHome(right, down, angle);
  return clampPose(translatePose(pose, dx, dz));
};

// ───────────────────────────── readouts ─────────────────────────────

export interface ShiftWords {
  /** Centimetres on screen, positive = right / up, and degrees counter-clockwise (rounded as shown). */
  rightCm: number;
  upCm: number;
  deg: number;
}

/** "Kayma" of a room against its stored pose, in what the user sees (screen directions). */
export function shiftWords(from: PlacementPose, to: PlacementPose, space: Pick<HomeSpaceView, 'room'>, angle: number): ShiftWords {
  const shift = placementShift(from, to, placementPivot(polygonOf(space)));
  const [right, down] = homeToView(shift.dx, shift.dz, angle);
  return { rightCm: Math.round(right * 100), upCm: Math.round(-down * 100), deg: Math.round(shift.rotationDeg * 10) / 10 };
}

/** One move of a "Kaymalari duzelt" proposal (a home-frame centroid shift and a turn) in what the user sees: screen directions. */
export function moveWords(move: Pick<PlacementAlignMove, 'dx' | 'dz' | 'dRotationDeg'>, angle: number): ShiftWords {
  const [right, down] = homeToView(move.dx, move.dz, angle);
  return { rightCm: Math.round(right * 100), upCm: Math.round(-down * 100), deg: Math.round(move.dRotationDeg * 10) / 10 };
}

/** A proposed move that is more than a drift correction: over the engine's `ALIGN_BIG_MOVE_M` at the centroid or over `ALIGN_BIG_TURN_DEG`. */
export const isBigAlignMove = (move: Pick<PlacementAlignMove, 'dx' | 'dz' | 'dRotationDeg'>): boolean =>
  Math.hypot(move.dx, move.dz) > ALIGN_BIG_MOVE_M + 1e-8 || Math.abs(move.dRotationDeg) > ALIGN_BIG_TURN_DEG + 1e-6;

/** The `homes.placement.align.*` key of the plain-word text of each residual reason (a missing reason is a compile error). */
export const ALIGN_RESIDUAL_KEY: Record<PlacementAlignResidualReason, string> = {
  NESTED: 'residualNested',
  UNSOLVABLE: 'residualUnsolvable',
  BOTH_FIXED: 'residualBothFixed',
  LIMIT: 'residualLimit',
  THICK: 'residualThick',
  DOOR_OFFSET: 'residualDoor',
};

/**
 * The engine input of "Kaymalari duzelt" from the home as the API sent it. `captureManaged` (false = placed by hand earlier: the engine
 * moves such a room only at a heavy cost) is read from the typed space, so a client without it does not compile. The room's JSON blobs
 * (openings, structures, raised areas) are typed loosely by the generated client and validated by the API: only those are narrowed.
 */
export function placementAlignInput(home: Pick<HomeDetail, 'levels' | 'spaces' | 'connections'>): PlacementAlignInput {
  type AlignRoom = PlacementAlignSpace['room'];
  return {
    levels: home.levels,
    connections: home.connections,
    spaces: home.spaces.map((s): PlacementAlignSpace => ({
      ...s,
      captureManaged: s.captureManaged,
      room: {
        ...s.room,
        floorPolygon: s.room.floorPolygon.map((p): [number, number] => [p[0]!, p[1]!]),
        openings: s.room.openings as unknown as AlignRoom['openings'],
        structureOpenings: s.room.structureOpenings as unknown as AlignRoom['structureOpenings'],
        structures: s.room.structures as unknown as AlignRoom['structures'],
        raisedAreas: s.room.raisedAreas as unknown as AlignRoom['raisedAreas'],
        zones: s.room.zones as unknown as AlignRoom['zones'],
      },
    })),
  };
}

export interface LayoutFeedback {
  /** Rooms the focus room crosses or touches: overlap in cm (0 = the faces only touch). */
  crossings: { otherId: string; overlapCm: number }[];
  /** Rooms across a gap wider than a partition (note THICK_HINT), cm. */
  gaps: { otherId: string; cm: number }[];
  /** Shared walls whose faces almost touch (0.05 to 0.10 m): a placement issue. */
  flags: { otherId: string; cm: number }[];
}
export const EMPTY_FEEDBACK: LayoutFeedback = { crossings: [], gaps: [], flags: [] };

/** What the shared-wall pass says about one room (the selected or dragged one). */
export function layoutFeedback(shared: SharedWalls | null, focusId: string | null): LayoutFeedback {
  if (!shared || !focusId) return EMPTY_FEEDBACK;
  const crossings = new Map<string, number>(), gaps = new Map<string, number>(), flags = new Map<string, number>();
  const other = (a: string, b: string) => (a === focusId ? b : b === focusId ? a : null);
  for (const note of shared.notes) {
    const id = other(note.a.spaceId, note.b.spaceId);
    if (!id) continue;
    if (note.kind === 'CROSSING') crossings.set(id, Math.max(crossings.get(id) ?? 0, Math.round(Math.max(0, -note.distance) * 100)));
    else if (note.thickHint) gaps.set(id, Math.max(gaps.get(id) ?? 0, Math.round(note.distance * 100)));
  }
  for (const body of shared.bodies) {
    const id = other(body.a.spaceId, body.b.spaceId);
    if (id && body.placementFlag) flags.set(id, Math.round(body.thickness * 100));
  }
  const list = (m: Map<string, number>, key: 'overlapCm' | 'cm') => [...m].map(([otherId, value]) => ({ otherId, [key]: value }));
  return { crossings: list(crossings, 'overlapCm') as LayoutFeedback['crossings'], gaps: list(gaps, 'cm') as LayoutFeedback['gaps'], flags: list(flags, 'cm') as LayoutFeedback['flags'] };
}

/**
 * Room pairs the draft leaves crossing, where at least one of the two was moved: the "N uyari" of the save prompt. `null` when the shared-wall
 * pass failed (`shared` is null): the caller says it could not check instead of reporting no warnings.
 */
export function crossingWarnings(shared: SharedWalls | null, movedIds: ReadonlySet<string>): number | null {
  if (!shared) return null;
  const pairs = new Set<string>();
  for (const note of shared.notes) {
    if (note.kind !== 'CROSSING' || (!movedIds.has(note.a.spaceId) && !movedIds.has(note.b.spaceId))) continue;
    pairs.add([note.a.spaceId, note.b.spaceId].sort().join('|'));
  }
  return pairs.size;
}

export interface LayoutWall { id: string; otherId: string; thicknessCm: number; loadBearing: boolean }
/** The shared walls of `focusId` on a level (rows of the panel; a ~3 px quad on the plan is hard to hit). */
export function layoutWalls(shared: SharedWalls | null, focusId: string | null, levelId: string | null): LayoutWall[] {
  if (!shared || !focusId) return [];
  return shared.bodies.filter((b) => b.levelId === levelId && (b.a.spaceId === focusId || b.b.spaceId === focusId))
    .map((b) => ({ id: b.id, otherId: b.a.spaceId === focusId ? b.b.spaceId : b.a.spaceId, thicknessCm: Math.round(b.thickness * 100), loadBearing: b.loadBearingNote }));
}

/**
 * The home-frame step that sets the gap of a shared wall to `targetCm` by moving `selectedId`: along the normal of the face pair,
 * away from (more) or toward (less) the other room. Null when the room is not on that wall or the gap already is the target.
 */
export function thicknessMove(body: SharedWallBody, selectedId: string, targetCm: number): Vec2 | null {
  const [a0, a1, b1, b0] = body.polygon;
  const length = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
  if (!(length > 0) || (body.a.spaceId !== selectedId && body.b.spaceId !== selectedId)) return null;
  let n: Vec2 = [-(a1[1] - a0[1]) / length, (a1[0] - a0[0]) / length];
  const across = ((b0[0] + b1[0]) / 2 - (a0[0] + a1[0]) / 2) * n[0] + ((b0[1] + b1[1]) / 2 - (a0[1] + a1[1]) / 2) * n[1];
  if (across < 0) n = [-n[0], -n[1]];
  const gap = Math.abs(across), delta = targetCm / 100 - gap;
  if (Math.abs(delta) < 1e-6) return null;
  // Room A lies on the near side of n, room B on the far side: widening the gap moves A back along -n and B forward along +n.
  const sign = body.a.spaceId === selectedId ? -1 : 1;
  return [sign * n[0] * delta, sign * n[1] * delta];
}

// ───────────────────────────── hit tests ─────────────────────────────

/** Selected room first, else the smallest room under the point or within `marginM` of it; null when none. */
export function layoutHit(plan: Pick<HomePlan, 'rooms'>, point: Vec2, selectedId: string | null, marginM: number): string | null {
  let best: { id: string; inside: boolean; area: number; d: number } | null = null;
  for (const r of plan.rooms) {
    if (r.invalid || r.polygon.length < 3) continue;
    const inside = pointInPolygon(point, r.polygon);
    const d = inside ? 0 : distanceToPolygon(point, r.polygon);
    if (d > marginM) continue;
    if (r.spaceId === selectedId) return r.spaceId;
    if (!best || (inside && !best.inside) || (inside === best.inside && (r.area < best.area || (r.area === best.area && d < best.d)))) best = { id: r.spaceId, inside, area: r.area, d };
  }
  return best ? best.id : null;
}

/** The shared wall of the selected room under the point (within `marginM`), or null. */
export function bodyHit(shared: SharedWalls | null, levelId: string | null, selectedId: string | null, point: Vec2, marginM: number): string | null {
  if (!shared || !selectedId) return null;
  let best: string | null = null, bestD = Infinity;
  for (const b of shared.bodies) {
    if (b.levelId !== levelId || (b.a.spaceId !== selectedId && b.b.spaceId !== selectedId)) continue;
    const d = pointInPolygon(point, b.polygon) ? 0 : distanceToPolygon(point, b.polygon);
    if (d <= marginM && d < bestD) { best = b.id; bestD = d; }
  }
  return best;
}

/**
 * The on-screen size (points, at zoom 1) of the shorter side of a polygon's bounding box in the VIEW frame: the plan is drawn turned by
 * the view angle, so the box is measured on the projected points, not on the home-frame bbox. 0 for a polygon without area.
 */
export function roomSizePt(polygon: readonly Vec2[], projection: PlanProjection): number {
  if (polygon.length < 3) return 0;
  const points = polygon.map((p) => projectPlanPoint(p, projection));
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  return Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}

/**
 * The hit margin (points on screen) around the selected room that arms a drag: none (the touch must be inside the room, so a tap on a
 * neighbour or on the wall between stays a tap), except for a room whose shorter side is under the 44 pt minimum target at the current
 * zoom, which is padded out to 44 pt. Runs on the UI thread.
 */
export function hitMarginPt(sizePt: number, zoom: number): number {
  'worklet';
  const onScreen = sizePt * zoom;
  return onScreen < MIN_TARGET_PT ? (MIN_TARGET_PT - onScreen) / 2 : 0;
}

// ───────────────────────────── save ─────────────────────────────

export interface PlacementBody { spaces: { id: string; x: number; z: number; rotationY: number }[] }

/** An angle in radians as the equivalent one in (-PI, PI]; one already in range is returned as is. */
export function normalizeAngle(radians: number): number {
  if (!Number.isFinite(radians)) return 0;
  if (radians > -Math.PI && radians <= Math.PI) return radians;
  const wrapped = radians - 2 * Math.PI * Math.floor((radians + Math.PI) / (2 * Math.PI));
  return wrapped <= -Math.PI ? Math.PI : wrapped;
}

/** The one write: only the spaces the draft really moves (`placementMoved`), in base order, with `rotationY` normalised. Empty = nothing to save. */
export function placementPayload(base: Pick<HomeDetail, 'spaces'>, draft: PlacementDraft): { body: PlacementBody; moved: PlacementMove[] } {
  const moved = placementMoved(base.spaces, draft);
  return { moved, body: { spaces: moved.map((m) => ({ id: m.spaceId, x: m.to.x, z: m.to.z, rotationY: normalizeAngle(m.to.rotationY) })) } };
}

/** Moves of placed rooms longer than `thresholdM` at the centroid: those are placements, not drift corrections. */
export function bigMoves(base: Pick<HomeDetail, 'spaces'>, moved: readonly PlacementMove[], thresholdM = BIG_MOVE_M): { spaceId: string; name: string; metres: number }[] {
  const out: { spaceId: string; name: string; metres: number }[] = [];
  for (const m of moved) {
    const space = base.spaces.find((s) => s.id === m.spaceId);
    if (!space || !m.wasPlaced) continue;
    const shift = placementShift(m.from, m.to, placementPivot(polygonOf(space)));
    const metres = Math.hypot(shift.dx, shift.dz);
    if (metres > thresholdM) out.push({ spaceId: m.spaceId, name: space.room.name, metres });
  }
  return out;
}

/**
 * HOME_CHANGED: the draft kept for a refetched home. An entry survives when its room's stored pose (and `placed`) is the same in the
 * old and the new base, or the new base already holds the draft's pose; the others are dropped and named.
 */
export function reconcileDraft(oldBase: Pick<HomeDetail, 'spaces'>, freshBase: Pick<HomeDetail, 'spaces'>, draft: PlacementDraft): { draft: PlacementDraft; dropped: string[] } {
  const kept: Record<string, PlacementPose> = {};
  const dropped: string[] = [];
  for (const [id, pose] of Object.entries(draft)) {
    const before = oldBase.spaces.find((s) => s.id === id), after = freshBase.spaces.find((s) => s.id === id);
    if (!before || !after) { dropped.push(id); continue; }
    const same = before.placed === after.placed && !placementPoseChanged(placementPoseOf(before), placementPoseOf(after));
    const already = after.placed && !placementPoseChanged(placementPoseOf(after), pose);
    if (same || already) kept[id] = pose;
    else dropped.push(id);
  }
  return { draft: kept, dropped };
}

/** The level whose rooms are drawn as a ghost: the one just below, else the one above. */
export function ghostLevelOf(levels: readonly { id: string; sortOrder: number }[], levelId: string | null): string | null {
  const sorted = [...levels].sort((a, b) => a.sortOrder - b.sortOrder);
  const index = sorted.findIndex((l) => l.id === levelId);
  if (index < 0 || sorted.length < 2) return null;
  return (sorted[index - 1] ?? sorted[index + 1])?.id ?? null;
}

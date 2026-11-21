import { rotatePlanPoint, type DollhouseRoomGeometry } from '@keyif/scene-engine';
import { spaceToHome } from '@keyif/scene-schema';
import { AZIMUTH, FOV, type CameraFrame, type DollhouseFrame } from './dollhouseView';

/**
 * P3-3e pure stage model of the home overview (outside -> level -> room). No React, no three.js objects: it says where the
 * camera goes and what every level, room and stair looks like at the end of a stage change; the renderer interpolates with
 * `lerpStageTarget` (the same `lerpFrame` maths as the dollhouse) and applies the values to its groups and materials.
 * Spec: docs/tasks/mobile/P3-3e-home-overview.md section 4, overridden by section 8.2.
 */

export type OverviewStage = 'out' | 'level' | 'room';
export type OverviewPickable = 'levels' | 'rooms';

/** Home-frame box, metres. */
export interface OverviewBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface OverviewLevel {
  id: string;
  /** Metres; levels are ordered by this, never by their position in the array. */
  elevation: number;
}

/** A placed, drawable room (callers leave unplaced and invalid rooms out). */
export interface OverviewRoom {
  spaceId: string;
  levelId: string;
  box: OverviewBox;
  /** E31: an outdoor space (balcony, terrace, garden). The ground plate lies under the lowest INDOOR floor (`homeShellMeshes`), so `groundLift` leaves these out. */
  outdoor?: boolean;
}

export interface OverviewStair {
  connectionId: string;
  lowerLevelId: string;
  upperLevelId: string;
  /** The hall rooms the stair connects; used to name the ghost room of the level that is not shown. */
  lowerSpaceId?: string;
  upperSpaceId?: string;
}

export interface OverviewHome {
  levels: readonly OverviewLevel[];
  rooms: readonly OverviewRoom[];
  stairs?: readonly OverviewStair[];
  /** `homeViewAngle` (radians): the default view looks at the home corner-on, as in `isometricPosition`. */
  viewAngle?: number;
}

/** Where the overview is. `levelId` is set in the `level` and `room` stages, `spaceId` in `room`. */
export interface OverviewState {
  stage: OverviewStage;
  levelId: string | null;
  spaceId: string | null;
}

export interface LevelStageState {
  /** Metres added to the level's y (levels above the chosen one slide up). */
  offsetY: number;
  /** 0..1: colour lerp towards the background (ghost levels below). */
  dim: number;
  /** 0..1: opacity ramp of a level that slides away. */
  alpha: number;
  /** False once the level is gone (alpha 0 at the end of the move); stays true while it moves. */
  visible: boolean;
  /**
   * Home-frame y band (before `offsetY`) that the level's walls and floors are clipped to. Every level has one so it interpolates
   * without a pop: the whole home's height range when the level is shown in full (outside, the chosen level, levels that slide away),
   * and in the level and room stages for the levels BELOW the chosen one only the physical cross-section at the chosen floor
   * (`contextBand`: from the chosen floor datum to the low-wall cut). A lower storey's own floors, short walls and roof lie outside
   * that band, so they disappear; a tall hall wall that really reaches into the chosen storey stays, cut at the same low height.
   */
  clipBand?: [number, number];
  /** True when `clipBand` is the whole home's range (nothing to clip): the renderer then sets no clip planes at all. Kept only when both ends of a move have it. */
  bandFull?: boolean;
}

export interface OrbitLimits {
  /** Radians from +Y (three's polar angle). */
  minPolar: number;
  maxPolar: number;
  /** Azimuth of the frame's camera (atan2(dx, dz) from target to position). The orbit is free around the vertical axis in every stage (owner, 2026-11-10: no azimuth limit). */
  baseAzimuth: number;
  minDistance: number;
  maxDistance: number;
}

export interface StairStageState {
  connectionId: string;
  /** Drawn at all (`alpha > 0`). */
  drawn: boolean;
  /**
   * 0..1 opacity. Outside every stair is shown; in the level and room stages only the stairs that touch the chosen level are
   * (the incoming one as non-pickable context through its floor opening, the outgoing one), the others fade out.
   */
  alpha: number;
  /** The level of the stair that is not shown while the other one is, whose connected hall is drawn as a ghost. */
  ghostLevelId: string | null;
  /** The hall room on `ghostLevelId` (when the stair names it). */
  ghostSpaceId: string | null;
}

export interface StageTarget {
  /** The normalised state this target is for (a stale or missing id is already repaired). */
  state: OverviewState;
  frame: CameraFrame;
  levels: Record<string, LevelStageState>;
  /** Level ids, lowest elevation first. */
  levelOrder: string[];
  /** 0..1 colour dim per room (the other rooms of the level in the room stage); 0 for every other room. */
  roomDim: Record<string, number>;
  capsOn: boolean;
  /** Every stage shows all walls (rev 3: the level and room stages cut them low instead, see `wallCut`); `cutaway` is no longer produced. */
  wallMode: 'all' | 'cutaway';
  /**
   * Rev 3 (spec section 9): per room, the home-frame y (metres) above which its walls are clipped. A room whose walls stand at full
   * height has its top there (`box.maxY`); the rooms of the chosen level in the level and room stages are cut low
   * (`lowWallCut`). Interpolated per room with the stage move, so the walls sink on the way in and rise on the way out.
   */
  wallCut: Record<string, number>;
  orbit: OrbitLimits;
  pickable: readonly OverviewPickable[];
  stairs: StairStageState[];
  /**
   * E31: metres the ground plate is raised from its place under the lowest floor (`groundLift`). 0 outside; in the level and room
   * stages the chosen level's own floor, so a chosen upper level stands ON the ground instead of hanging in the air above it (the
   * owner: its height offset need not show). Interpolated with the stage move.
   */
  groundLift: number;
  /**
   * P3-3e-3 S3: 0..1, how much of the furniture boxes of the drawn rooms is shown: 0 outside, 1 in the level and room stages. The level
   * alpha stays 1 outside, so it cannot fade them on the way in and out; the renderer multiplies this into the boxes' alpha. Interpolated
   * with the stage move.
   */
  contents: number;
}

/** Stage change duration, ms. */
export const STAGE_MS = 700;
/** Room to room duration, ms. */
export const ROOM_TO_ROOM_MS = 450;
/** Levels below the chosen one dim by this share towards the background. */
export const LOWER_LEVEL_DIM = 0.35;
/** The other rooms of the chosen level in the room stage. */
export const OTHER_ROOM_DIM = 0.45;
/** Levels above slide up by this many home heights. */
export const SLIDE_FACTOR = 1.2;
/** Camera elevation above the horizon (radians) in the level and room stages. */
export const LEVEL_ELEVATION = (55 * Math.PI) / 180;
export const ROOM_ELEVATION = (50 * Math.PI) / 180;
/** Low walls (rev 3): a quarter of the room's height, at least 0.5 m and at most 0.8 m above its floor. */
export const WALL_CUT_SHARE = 0.25;
export const WALL_CUT_MIN = 0.5;
export const WALL_CUT_MAX = 0.8;
/** Room zoom-out limit relative to the room box fit distance. */
export const ROOM_ZOOM_OUT = 1.5;

const DEG = Math.PI / 180;
const OUT_ELEVATION = (35 * Math.PI) / 180; // the dollhouse's isometric elevation
const FALLBACK_LEVEL_HEIGHT = 2.6;
const FALLBACK_FRAME: DollhouseFrame = { target: [0, 0, 0], radius: 5 };

// -- Geometry helpers -----------------------------------------------------------------------------------------------------

/** The home-frame box of a dollhouse room: wall corners through the room's transform, y from the floor (-0.1, as `frameOf`) to the top. */
export function roomBoxOf(room: Pick<DollhouseRoomGeometry, 'transform' | 'walls' | 'height'>): OverviewBox | null {
  if (room.walls.length === 0) return null;
  const t = { ...room.transform, elevation: 0 };
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const w of room.walls) {
    for (const p of [w.start, w.end]) {
      const h = spaceToHome(t, 0, p);
      minX = Math.min(minX, h.x); maxX = Math.max(maxX, h.x);
      minZ = Math.min(minZ, h.z); maxZ = Math.max(maxZ, h.z);
    }
  }
  if (![minX, maxX, minZ, maxZ].every(Number.isFinite)) return null;
  return { minX, minY: room.transform.y - 0.1, minZ, maxX, maxY: room.transform.y + room.height, maxZ };
}

/** An `OverviewHome` from the dollhouse rooms (rooms without a box are left out). */
export function overviewHomeFrom(
  rooms: readonly (Pick<DollhouseRoomGeometry, 'spaceId' | 'levelId' | 'transform' | 'walls' | 'height'> & Partial<Pick<DollhouseRoomGeometry, 'kind' | 'roomType'>>)[],
  levels: readonly OverviewLevel[],
  stairs: readonly OverviewStair[] = [],
  viewAngle = 0,
): OverviewHome {
  const out: OverviewRoom[] = [];
  for (const r of rooms) {
    const box = roomBoxOf(r);
    // The engine's rule (`isOutdoorSpace`): the kind or the room type says OUTDOOR.
    const outdoor = r.kind === 'OUTDOOR' || r.roomType === 'OUTDOOR';
    if (box) out.push({ spaceId: r.spaceId, levelId: r.levelId, box, ...(outdoor ? { outdoor } : {}) });
  }
  return { levels: levels.map((l) => ({ id: l.id, elevation: l.elevation })), rooms: out, stairs, viewAngle };
}

function unionBox(boxes: readonly OverviewBox[]): OverviewBox | null {
  if (boxes.length === 0) return null;
  return {
    minX: Math.min(...boxes.map((b) => b.minX)), minY: Math.min(...boxes.map((b) => b.minY)), minZ: Math.min(...boxes.map((b) => b.minZ)),
    maxX: Math.max(...boxes.map((b) => b.maxX)), maxY: Math.max(...boxes.map((b) => b.maxY)), maxZ: Math.max(...boxes.map((b) => b.maxZ)),
  };
}

/** Same box maths as `frameOf`: centre, and half the diagonal (at least 1 m). */
function frameOfBox(box: OverviewBox | null): DollhouseFrame {
  if (!box) return FALLBACK_FRAME;
  return {
    target: [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, (box.minZ + box.maxZ) / 2],
    radius: Math.max(1, Math.hypot(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ) / 2),
  };
}

/** Levels lowest elevation first (stable for equal elevations). */
export function levelsByElevation(home: Pick<OverviewHome, 'levels'>): OverviewLevel[] {
  return home.levels.map((l, i) => ({ l, i })).sort((a, b) => a.l.elevation - b.l.elevation || a.i - b.i).map((x) => x.l);
}

function homeBox(home: OverviewHome): OverviewBox | null {
  return unionBox(home.rooms.map((r) => r.box));
}

/** The box of a level's rooms; a level without rooms gets the home's x/z extent and a default storey height. */
export function levelBox(home: OverviewHome, levelId: string): OverviewBox | null {
  const level = home.levels.find((l) => l.id === levelId);
  if (!level) return null;
  const own = unionBox(home.rooms.filter((r) => r.levelId === levelId).map((r) => r.box));
  if (own) return own;
  const all = homeBox(home);
  return { minX: all?.minX ?? -2, maxX: all?.maxX ?? 2, minZ: all?.minZ ?? -2, maxZ: all?.maxZ ?? 2, minY: level.elevation - 0.1, maxY: level.elevation + FALLBACK_LEVEL_HEIGHT };
}

function fitDistance(frame: DollhouseFrame): number {
  return (frame.radius / Math.sin((FOV * DEG) / 2)) * 1.05;
}

/** Camera pose looking at the frame's target from `elevation` radians above the horizon (azimuth as `isometricPosition`). */
export function orbitPose(frame: DollhouseFrame, elevation: number, viewAngle = 0): CameraFrame {
  const distance = fitDistance(frame);
  const horizontal = distance * Math.cos(elevation);
  const [ox, oz] = rotatePlanPoint([horizontal * Math.sin(AZIMUTH), horizontal * Math.cos(AZIMUTH)], -(Number.isFinite(viewAngle) ? viewAngle : 0));
  const [tx, ty, tz] = frame.target;
  return { position: [tx + ox, ty + distance * Math.sin(elevation), tz + oz], target: [tx, ty, tz] };
}

function azimuthOf(pose: CameraFrame): number {
  return Math.atan2(pose.position[0] - pose.target[0], pose.position[2] - pose.target[2]);
}

/** The height above the floor at which a room of height `height` is cut: `clamp(0.25 x height, 0.5, 0.8)`, never above the room's top. */
export function lowWallHeight(height: number): number {
  return Math.min(Math.max(0, height), Math.min(WALL_CUT_MAX, Math.max(WALL_CUT_MIN, WALL_CUT_SHARE * height)));
}

/** The room's wall cut as a home-frame y: its floor (the box starts 0.1 m under it, as `roomBoxOf`) plus `lowWallHeight`. */
function lowCutY(box: OverviewBox): number {
  const floor = box.minY + 0.1;
  return floor + lowWallHeight(box.maxY - floor);
}

/**
 * Level and room stages: the physical cross-section of a lower storey at the chosen floor. From the chosen level's lowest room floor
 * (the datum; a stepped room keeps its own floor and cut) up to the highest low-wall cut of the chosen rooms. Nothing below the
 * datum is drawn, so a lower storey's floors and short walls are absent and only a wall that really reaches the chosen floor shows.
 */
export function contextBand(home: OverviewHome, levelId: string): [number, number] {
  const rooms = home.rooms.filter((r) => r.levelId === levelId);
  if (rooms.length === 0) {
    const level = home.levels.find((l) => l.id === levelId);
    const floor = level?.elevation ?? 0;
    return [floor, floor + lowWallHeight(FALLBACK_LEVEL_HEIGHT)];
  }
  return [Math.min(...rooms.map((r) => r.box.minY + 0.1)), Math.max(...rooms.map((r) => lowCutY(r.box)))];
}

/**
 * E31: how far the ground plate rises for a chosen level: from the home's lowest INDOOR floor (where `homeShellMeshes` lays the
 * plate; a garden or balcony below it does not count) to the level's own lowest indoor floor, never down. A level without an indoor
 * room uses its elevation.
 */
export function groundLift(home: OverviewHome, levelId: string | null): number {
  const level = home.levels.find((l) => l.id === levelId);
  const indoor = home.rooms.filter((r) => !r.outdoor);
  if (!level || indoor.length === 0) return 0;
  const base = Math.min(...indoor.map((r) => r.box.minY));
  const own = indoor.filter((r) => r.levelId === level.id).map((r) => r.box.minY);
  const floor = own.length > 0 ? Math.min(...own) : level.elevation - 0.1;
  return Number.isFinite(base) && Number.isFinite(floor) ? Math.max(0, floor - base) : 0;
}

// -- State ----------------------------------------------------------------------------------------------------------------

const rank: Record<OverviewStage, number> = { out: 0, level: 1, room: 2 };

function levelIdsWithRooms(home: OverviewHome): Set<string> {
  return new Set(home.rooms.filter((r) => home.levels.some((l) => l.id === r.levelId)).map((r) => r.levelId));
}

/** The level the overview opens on: the lowest level that has rooms, else the lowest level. */
export function defaultLevelId(home: OverviewHome): string | null {
  const sorted = levelsByElevation(home);
  const withRooms = levelIdsWithRooms(home);
  return (sorted.find((l) => withRooms.has(l.id)) ?? sorted[0])?.id ?? null;
}

/** One placed room: 'room'; one level (with rooms): 'level'; else 'out'. */
export function initialStage(home: OverviewHome): OverviewStage {
  const rooms = home.rooms.filter((r) => home.levels.some((l) => l.id === r.levelId));
  if (rooms.length === 1) return 'room';
  if (levelIdsWithRooms(home).size === 1 || (rooms.length === 0 && home.levels.length === 1)) return 'level';
  return 'out';
}

/** `initialStage` with its ids filled in. */
export function initialState(home: OverviewHome): OverviewState {
  const stage = initialStage(home);
  if (stage === 'out') return { stage, levelId: null, spaceId: null };
  const rooms = home.rooms.filter((r) => home.levels.some((l) => l.id === r.levelId));
  if (stage === 'room') return { stage, levelId: rooms[0]!.levelId, spaceId: rooms[0]!.spaceId };
  return { stage, levelId: defaultLevelId(home), spaceId: null };
}

/**
 * Repairs a state against the home: a room names its level; an unknown room falls back to the level stage when the level is
 * known (else the level default); an unknown level in the level stage falls back to the default level; no levels means `out`.
 */
export function normalizeState(home: OverviewHome, state: OverviewState): OverviewState {
  if (state.stage === 'out') return { stage: 'out', levelId: null, spaceId: null };
  if (state.stage === 'room') {
    const room = home.rooms.find((r) => r.spaceId === state.spaceId && home.levels.some((l) => l.id === r.levelId));
    if (room) return { stage: 'room', levelId: room.levelId, spaceId: room.spaceId };
  }
  const levelId = home.levels.some((l) => l.id === state.levelId) ? state.levelId : defaultLevelId(home);
  if (!levelId) return { stage: 'out', levelId: null, spaceId: null };
  return { stage: 'level', levelId, spaceId: null };
}

/** One step back: room -> level -> out; null at the top, and never above the initial stage. */
export function stageUp(state: OverviewState, home: OverviewHome): OverviewState | null {
  const s = normalizeState(home, state);
  if (s.stage === 'out') return null;
  const up: OverviewState = s.stage === 'room' ? { stage: 'level', levelId: s.levelId, spaceId: null } : { stage: 'out', levelId: null, spaceId: null };
  return rank[up.stage] < rank[initialStage(home)] ? null : up;
}

// -- URL ------------------------------------------------------------------------------------------------------------------

const PARAM_KEYS = ['stage', 'level', 'room'] as const;

/**
 * `?stage=out|level|room&level=...&room=...`. Unknown stage, unknown or stale ids, or a stage above the initial one (a
 * one-level home never shows `out`) fall back to the initial state. The room names its level; a different `level` is ignored.
 */
export function parseStageParams(params: URLSearchParams, home: OverviewHome): OverviewState {
  const initial = initialState(home);
  const stage = params.get('stage');
  if (stage !== 'out' && stage !== 'level' && stage !== 'room') return initial;
  if (rank[stage] < rank[initial.stage]) return initial;
  if (stage === 'out') return { stage, levelId: null, spaceId: null };
  if (stage === 'level') {
    const levelId = params.get('level');
    return home.levels.some((l) => l.id === levelId) ? { stage, levelId, spaceId: null } : initial;
  }
  const room = home.rooms.find((r) => r.spaceId === params.get('room') && home.levels.some((l) => l.id === r.levelId));
  return room ? { stage, levelId: room.levelId, spaceId: room.spaceId } : initial;
}

/** The three params of a state; `level` and `room` are left out when they do not apply. */
export function stageParams(state: OverviewState): Record<'stage' | 'level' | 'room', string | undefined> {
  return {
    stage: state.stage,
    level: state.stage === 'out' ? undefined : state.levelId ?? undefined,
    room: state.stage === 'room' ? state.spaceId ?? undefined : undefined,
  };
}

/** A copy of `current` with the stage, level and room params set to `state`; every other param is kept as it is. */
export function mergeStageParams(current: URLSearchParams, state: OverviewState): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const k of PARAM_KEYS) next.delete(k);
  for (const [k, v] of Object.entries(stageParams(state))) if (v !== undefined) next.set(k, v);
  return next;
}

// -- Targets --------------------------------------------------------------------------------------------------------------

function stairStates(home: OverviewHome, levels: Record<string, LevelStageState>, chosen: string | null): StairStageState[] {
  const shown = (id: string) => !!levels[id] && levels[id]!.visible && levels[id]!.alpha > 0;
  return (home.stairs ?? []).map((s) => {
    const lo = shown(s.lowerLevelId), up = shown(s.upperLevelId);
    const touchesChosen = chosen === null || s.lowerLevelId === chosen || s.upperLevelId === chosen;
    const drawn = (lo || up) && touchesChosen;
    const alpha = drawn ? 1 : 0;
    // E31: the flight of a stair that ARRIVES on the chosen level is drawn too: the ground plate stands under the chosen level with a
    // hole at the stairwell, so the flight is seen going down through the opening (and nowhere else).
    if (!drawn || (lo && up)) return { connectionId: s.connectionId, drawn, alpha, ghostLevelId: null, ghostSpaceId: null };
    return lo
      ? { connectionId: s.connectionId, drawn, alpha, ghostLevelId: s.upperLevelId, ghostSpaceId: s.upperSpaceId ?? null }
      : { connectionId: s.connectionId, drawn, alpha, ghostLevelId: s.lowerLevelId, ghostSpaceId: s.lowerSpaceId ?? null };
  });
}

/**
 * Everything the renderer needs at the end of a stage. `levelId` / `spaceId` that do not match the home are repaired (see
 * `normalizeState`); the result carries the repaired state.
 */
export function stageTarget(stage: OverviewStage, home: OverviewHome, levelId: string | null = null, spaceId: string | null = null): StageTarget {
  const state = normalizeState(home, { stage, levelId, spaceId });
  const viewAngle = home.viewAngle ?? 0;
  const sorted = levelsByElevation(home);
  const levelOrder = sorted.map((l) => l.id);
  const all = homeBox(home);
  const slide = SLIDE_FACTOR * (all ? all.maxY - all.minY : FALLBACK_LEVEL_HEIGHT);

  const levels: Record<string, LevelStageState> = {};
  const roomDim: Record<string, number> = {};
  const wallCut: Record<string, number> = {};
  for (const r of home.rooms) { roomDim[r.spaceId] = 0; wallCut[r.spaceId] = r.box.maxY; }

  // Every level's full-height band (one metre of slack): the same two numbers on both ends of a move keep the clip from popping.
  const fullBand: [number, number] = all ? [all.minY - 1, all.maxY + 1] : [-1, FALLBACK_LEVEL_HEIGHT * 4];

  if (state.stage === 'out') {
    for (const l of sorted) levels[l.id] = { offsetY: 0, dim: 0, alpha: 1, visible: true, clipBand: fullBand, bandFull: true };
    const frame = frameOfBox(all);
    const pose = orbitPose(frame, OUT_ELEVATION, viewAngle);
    const d = fitDistance(frame);
    return {
      state, frame: pose, levels, levelOrder, roomDim, capsOn: true, wallMode: 'all', wallCut,
      orbit: { minPolar: 20 * DEG, maxPolar: 85 * DEG, baseAzimuth: azimuthOf(pose), minDistance: d * 0.4, maxDistance: d * 2.5 },
      pickable: ['levels'], stairs: stairStates(home, levels, null), groundLift: 0, contents: 0,
    };
  }

  const chosen = state.levelId!;
  const chosenIdx = levelOrder.indexOf(chosen);
  sorted.forEach((l, i) => {
    if (i === chosenIdx) levels[l.id] = { offsetY: 0, dim: 0, alpha: 1, visible: true, clipBand: fullBand, bandFull: true };
    else if (i > chosenIdx) levels[l.id] = { offsetY: slide, dim: 0, alpha: 0, visible: false, clipBand: fullBand, bandFull: true };
    // Below the chosen level: only the cross-section at the chosen floor (see `contextBand`), never the lower storey itself.
    else levels[l.id] = { offsetY: 0, dim: LOWER_LEVEL_DIM, alpha: 1, visible: true, clipBand: contextBand(home, chosen) };
  });

  // The level and room stages: low walls on the chosen level's rooms.
  for (const r of home.rooms) if (r.levelId === chosen) wallCut[r.spaceId] = lowCutY(r.box);

  if (state.stage === 'level') {
    const frame = frameOfBox(levelBox(home, chosen));
    const pose = orbitPose(frame, LEVEL_ELEVATION, viewAngle);
    const d = fitDistance(frame);
    return {
      state, frame: pose, levels, levelOrder, roomDim, capsOn: false, wallMode: 'all', wallCut,
      orbit: { minPolar: 25 * DEG, maxPolar: 70 * DEG, baseAzimuth: azimuthOf(pose), minDistance: d * 0.35, maxDistance: d * 1.8 },
      pickable: ['rooms'], stairs: stairStates(home, levels, chosen), groundLift: groundLift(home, chosen), contents: 1,
    };
  }

  const room = home.rooms.find((r) => r.spaceId === state.spaceId)!;
  for (const r of home.rooms) if (r.levelId === chosen && r.spaceId !== room.spaceId) roomDim[r.spaceId] = OTHER_ROOM_DIM;
  const frame = frameOfBox(room.box);
  const pose = orbitPose(frame, ROOM_ELEVATION, viewAngle);
  const d = fitDistance(frame);
  return {
    state, frame: pose, levels, levelOrder, roomDim, capsOn: false, wallMode: 'all', wallCut,
    orbit: { minPolar: 20 * DEG, maxPolar: 75 * DEG, baseAzimuth: azimuthOf(pose), minDistance: d * 0.3, maxDistance: d * ROOM_ZOOM_OUT },
    pickable: ['rooms'], stairs: stairStates(home, levels, chosen), groundLift: groundLift(home, chosen), contents: 1,
  };
}

// -- Motion ---------------------------------------------------------------------------------------------------------------

/**
 * Duration of the move between two states: 450 ms room to room, 700 ms for any other change, 0 when nothing changes or
 * when `reduced` motion asks for a jump.
 */
export function moveDuration(from: OverviewState, to: OverviewState, reduced = false): number {
  if (reduced) return 0;
  if (from.stage === to.stage && from.levelId === to.levelId && from.spaceId === to.spaceId) return 0;
  return from.stage === 'room' && to.stage === 'room' ? ROOM_TO_ROOM_MS : STAGE_MS;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Blend of two targets; `t` is already eased (0 = a, 1 = b; the endpoints return `a` and `b` themselves). Camera, offsets,
 * dims, alphas, the wall cut heights and the ground lift interpolate; a level stays visible while either end shows it; clip bands, caps, wall mode, orbit limits
 * and pickability do not interpolate: the orbit limits and pickability of `b` apply only at t = 1 (a's before, none are
 * pickable while moving), caps are on only if both ends have them on, and walls are all shown only if both ends show all.
 */
export function lerpStageTarget(a: StageTarget, b: StageTarget, t: number): StageTarget {
  if (!(t > 0)) return a;
  if (t >= 1) return b;
  const lerpPose = (p: [number, number, number], q: [number, number, number]): [number, number, number] => [mix(p[0], q[0], t), mix(p[1], q[1], t), mix(p[2], q[2], t)];
  const levels: Record<string, LevelStageState> = {};
  for (const id of new Set([...Object.keys(a.levels), ...Object.keys(b.levels)])) {
    const x = a.levels[id], y = b.levels[id];
    if (!x || !y) { levels[id] = { ...(y ?? x!) }; continue; }
    const band = x.clipBand && y.clipBand ? ([mix(x.clipBand[0], y.clipBand[0], t), mix(x.clipBand[1], y.clipBand[1], t)] as [number, number]) : x.clipBand ?? y.clipBand;
    levels[id] = { offsetY: mix(x.offsetY, y.offsetY, t), dim: mix(x.dim, y.dim, t), alpha: mix(x.alpha, y.alpha, t), visible: x.visible || y.visible, ...(band ? { clipBand: band } : {}), ...(x.bandFull && y.bandFull ? { bandFull: true } : {}) };
  }
  const roomDim: Record<string, number> = {};
  for (const id of new Set([...Object.keys(a.roomDim), ...Object.keys(b.roomDim)])) roomDim[id] = mix(a.roomDim[id] ?? 0, b.roomDim[id] ?? 0, t);
  const wallCut: Record<string, number> = {};
  for (const id of new Set([...Object.keys(a.wallCut), ...Object.keys(b.wallCut)])) wallCut[id] = mix(a.wallCut[id] ?? b.wallCut[id]!, b.wallCut[id] ?? a.wallCut[id]!, t);
  const stairIds = new Set([...a.stairs.map((s) => s.connectionId), ...b.stairs.map((s) => s.connectionId)]);
  const stairs: StairStageState[] = [];
  for (const id of stairIds) {
    const x = a.stairs.find((s) => s.connectionId === id), y = b.stairs.find((s) => s.connectionId === id);
    if (!x || !y) { stairs.push({ ...(y ?? x!) }); continue; }
    const ghost = t < 0.5 ? x : y;
    stairs.push({ connectionId: id, drawn: x.drawn || y.drawn, alpha: mix(x.alpha, y.alpha, t), ghostLevelId: ghost.ghostLevelId, ghostSpaceId: ghost.ghostSpaceId });
  }
  return {
    state: b.state,
    frame: { position: lerpPose(a.frame.position, b.frame.position), target: lerpPose(a.frame.target, b.frame.target) },
    levels,
    levelOrder: b.levelOrder,
    roomDim,
    capsOn: a.capsOn && b.capsOn,
    wallMode: a.wallMode === 'all' && b.wallMode === 'all' ? 'all' : 'cutaway',
    wallCut,
    orbit: a.orbit,
    pickable: [],
    stairs,
    groundLift: mix(a.groundLift, b.groundLift, t),
    contents: mix(a.contents, b.contents, t),
  };
}

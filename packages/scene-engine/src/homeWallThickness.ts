import type { Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS_DEFAULT } from '@keyif/scene-schema';
import { isCounterClockwise } from './polygon';
import type { SharedWalls } from './sharedWalls';
import { isDefaultThickness, wallThicknessOf, type WallThicknessRoom } from './wallThickness';

/**
 * LV-8k-2 (8k-2a): the per-wall thickness PROFILE of one room inside its home (pure, no I/O, never throws).
 *
 * Strict rule: any merged neighbour interval (`SharedWalls.byRoom`) makes the WHOLE wall shared: it shows the derived body thickness and a typed
 * value stays stored but inactive. `CROSSING` / `THICK_HINT` pairs, short overlaps and OUTDOOR / unplaced rooms are not neighbours (`sharedWalls`
 * excludes them), and interior structure walls are never read. Typed values come from the room document; the home only supplies the neighbours.
 * `sharedWalls` works on the counter-clockwise ring, so its wall index is mapped back to the STORED edge (same map as `wallShellOf`).
 */

/** A free wall whose typed body reaches into a not-merged neighbour (`THICK_HINT` / `CROSSING`): reported, never clamped. */
export interface WallThicknessNote {
  kind: 'INTRUDES';
  otherSpaceId: string;
  /** Inner-face distance to the other room along this wall (m, negative when the rooms overlap). */
  gap: number;
}

export type WallThicknessSource = 'TYPED' | 'SHARED' | 'DEFAULT';

export interface WallThicknessEntry {
  /** The wall's id when the room stores ids for every edge. */
  wallId?: string;
  /** Index in the room's stored edge order (the order of `floorPolygon`). */
  storedIndex: number;
  /** Index on the counter-clockwise ring, the frame of `sharedWalls`. */
  ccwIndex: number;
  /** The stored value when it is in range and not the default; kept even while inactive. */
  typed?: number;
  shared: boolean;
  /** The body thickness (m) of the dominant neighbour interval; present exactly when `shared`. */
  derived?: number;
  /** What the wall IS: derived on a shared wall, else typed, else 0.10. Display value; the shell takes `shellThicknessesOf`. */
  effective: number;
  source: WallThicknessSource;
  /** A typed value is stored but a neighbour makes it inactive. */
  inactiveTyped: boolean;
  notes: WallThicknessNote[];
}

export interface WallThicknessProfile {
  spaceId: string;
  /** One entry per stored edge, in stored order. */
  walls: WallThicknessEntry[];
}

/** The part of a home this module reads: the spaces' ids and polygons (the shapes `GET /homes/:id` returns satisfy it). */
export interface WallProfileHome {
  spaces: readonly { id: string; room: { floorPolygon: readonly Vec2[] } }[];
}

export interface WallProfileInput {
  spaceId: string;
  /** The room as the editor holds it (typed thicknesses and wall ids live here). */
  room: WallThicknessRoom & { walls?: readonly { id?: string | undefined; thickness?: number | undefined }[] | undefined };
  home: WallProfileHome;
  /** `sharedWalls(home)`; absent (the computation failed) = every wall is free. */
  shared: SharedWalls | undefined;
}

/** A body reaches into a neighbour only past this margin (m): coplanar faces (T equal to the gap) do not count. */
const INTRUDE_MARGIN = 0.005;
const KEY_SCALE = 1e4;

const sameFrame = (a: readonly Vec2[], b: readonly Vec2[]): boolean =>
  a.length === b.length && a.every((p, i) => Math.round(p[0] * KEY_SCALE) === Math.round(b[i]![0] * KEY_SCALE) && Math.round(p[1] * KEY_SCALE) === Math.round(b[i]![1] * KEY_SCALE));

/**
 * The profile of `spaceId`, or `null` when there is nothing trustworthy to say: the space is not in the home, the home holds another polygon for it
 * (a room edit not yet saved), the polygon is degenerate or anything throws. Callers then behave as without a home (8k-1).
 */
export function wallThicknessProfile(input: WallProfileInput): WallThicknessProfile | null {
  try {
    const { spaceId, room, home, shared } = input;
    const polygon = room.floorPolygon;
    const n = polygon.length;
    if (n < 3 || !polygon.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return null;
    const space = home.spaces.find((s) => s.id === spaceId);
    if (!space || !sameFrame(space.room.floorPolygon, polygon)) return null;
    const ccw = isCounterClockwise(polygon);
    // `ensureCounterClockwise` reverses a clockwise ring: edge `j` of the reversed ring is stored edge `n - 2 - j`.
    const storedOf = (j: number): number => (ccw ? j : (n - 2 - j + n) % n);
    const ids = Array.isArray(room.walls) && room.walls.length === n ? room.walls.map((w) => w?.id) : [];
    const bodyById = new Map((shared?.bodies ?? []).map((b) => [b.id, b] as const));
    const intervals = shared?.byRoom.get(spaceId)?.intervals ?? [];
    const walls: WallThicknessEntry[] = new Array<WallThicknessEntry>(n);
    for (let j = 0; j < n; j++) {
      const storedIndex = storedOf(j);
      const mine = intervals.filter((iv) => iv.wallIndex === j);
      const dominant = [...mine].sort((x, y) => y.u1 - y.u0 - (x.u1 - x.u0) || (x.bodyId < y.bodyId ? -1 : x.bodyId > y.bodyId ? 1 : 0))[0];
      const derived = dominant ? bodyById.get(dominant.bodyId)?.thickness : undefined;
      const isShared = dominant !== undefined && derived !== undefined && Number.isFinite(derived);
      const stored = wallThicknessOf(room, storedIndex);
      const typed = isDefaultThickness(stored) ? undefined : stored;
      const notes: WallThicknessNote[] = [];
      if (!isShared && typed !== undefined) {
        for (const note of shared?.notes ?? []) {
          const other = note.a.spaceId === spaceId && note.a.wallIndex === j ? note.b : note.b.spaceId === spaceId && note.b.wallIndex === j ? note.a : null;
          if (other && typed > note.distance + INTRUDE_MARGIN) notes.push({ kind: 'INTRUDES', otherSpaceId: other.spaceId, gap: note.distance });
        }
        notes.sort((x, y) => (x.otherSpaceId < y.otherSpaceId ? -1 : x.otherSpaceId > y.otherSpaceId ? 1 : x.gap - y.gap));
      }
      const id = ids[storedIndex];
      walls[storedIndex] = {
        ...(typeof id === 'string' ? { wallId: id } : {}),
        storedIndex,
        ccwIndex: j,
        ...(typed !== undefined ? { typed } : {}),
        shared: isShared,
        ...(isShared ? { derived } : {}),
        effective: isShared ? derived! : (typed ?? WALL_THICKNESS_DEFAULT),
        source: isShared ? 'SHARED' : typed !== undefined ? 'TYPED' : 'DEFAULT',
        inactiveTyped: isShared && typed !== undefined,
        notes,
      };
    }
    return { spaceId, walls };
  } catch {
    return null;
  }
}

/** True when any wall of the profile is shared. */
export const hasSharedWall = (profile: WallThicknessProfile | null | undefined): boolean => Boolean(profile?.walls.some((w) => w.shared));

/** A cheap value signature (callers keep the previous profile object while it is unchanged, so memos downstream do not rerun). */
export const wallProfileSignature = (profile: WallThicknessProfile | null | undefined): string =>
  profile ? JSON.stringify([profile.spaceId, profile.walls.map((w) => [w.wallId ?? '', w.typed ?? 0, w.shared ? Math.round((w.derived ?? 0) * 1e4) : 0, w.notes.map((x) => [x.otherSpaceId, Math.round(x.gap * 1e4)])])]) : '';

/** The profile's thicknesses for the single-room shell: a shared wall keeps the default body (the neighbour's union is not drawn there), a free wall its effective value. */
export const shellThicknessesOf = (profile: WallThicknessProfile): number[] => profile.walls.map((w) => (w.shared ? WALL_THICKNESS_DEFAULT : w.effective));

const profiled = new WeakMap<object, WeakMap<WallThicknessProfile, object>>();

/**
 * The room as the wall readers must see it under `profile`: a shared wall's typed thickness (inactive there) is removed, so every 8k-1 reader
 * (`wallThicknessOf`, `nicheMax`, `wallShellFallsBack`, the shell array, `resolveDesign`'s niche cap and its WARNING / BLOCK split) already gives the
 * per-wall answer (a shared wall = the default body, 0.08 niche). Returns `room` ITSELF without a profile, without a shared wall that stores a thickness or
 * for a profile of another length; memoised on (room, profile) identity. READ-ONLY use: never store it or send it to the API.
 */
export function profileRoom<T extends WallThicknessRoom>(room: T, profile: WallThicknessProfile | null | undefined): T {
  if (!profile || !Array.isArray(room.walls) || room.walls.length !== room.floorPolygon.length || profile.walls.length !== room.walls.length) return room;
  // Keyed on `shared` (not on the profile's own copy of the typed value), so a profile one render behind a thickness edit still strips right.
  if (!room.walls.some((w, i) => profile.walls[i]?.shared && w?.thickness !== undefined)) return room;
  let byProfile = profiled.get(room);
  if (!byProfile) profiled.set(room, (byProfile = new WeakMap()));
  const hit = byProfile.get(profile);
  if (hit) return hit as T;
  const walls = room.walls.map((w, i) => {
    if (!profile.walls[i]?.shared) return w;
    const { thickness: _dropped, ...rest } = w as typeof w & Record<string, unknown>;
    return rest as typeof w;
  });
  const next = { ...room, walls } as T;
  byProfile.set(profile, next);
  return next;
}

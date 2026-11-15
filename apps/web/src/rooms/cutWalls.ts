import { DoubleSide, MeshStandardMaterial, Color, Plane, SRGBColorSpace, Vector3, type BufferGeometry } from 'three';
import { sharedBodyMesh, sharedRoomOpenings, sharedWallSkips, type DollhouseRoomGeometry, type DollhouseWallLift, type MeshData, type SharedWallBody } from '@keyif/scene-engine';
import { toGeometry } from '../lib/meshGeometry';
import type { HomeDetail } from './homes.api';
import { lowWallHeight } from './overviewStage';
import { bodyCapFor, wallCapFor } from './wallCap';

/**
 * Low-wall visuals shared by the home overview and the classic 3D dollhouse (E22b): the solid cap laid on cut walls and the shared
 * wall bodies with their caps. Built once per geometry; the callers place them at the cut and own the disposal.
 */
export const WALL_TONE = '#dcdad5';
/** How much darker the cap on a cut wall is, so the cut reads as a wall top. */
export const CAP_DARKEN = 0.85;

export const plain = (m: MeshData): BufferGeometry | null => (m.indices.length > 0 ? toGeometry(m) : null);

/** The solid top laid on the cut walls of one room: its geometry (built once) and its own material (a room can be dimmed alone). */
export interface WallCapVisual {
  geo: BufferGeometry;
  mat: MeshStandardMaterial;
}

type WallSkip = ReturnType<typeof sharedWallSkips>[number];

/** P3-6m: the lifted stretches of one room's own walls as cap skips (every height: the wall is not cut there). */
function liftSkips(lifts: readonly DollhouseWallLift[], spaceId: string): WallSkip[] {
  return lifts.filter((l) => l.spaceId === spaceId && l.bodyId === undefined).map((l) => ({ wallIndex: l.wallIndex, u0: l.u0, u1: l.u1, y0: -Infinity, y1: Infinity, corners: true }));
}

/** P3-6m: what the classic 3B reads from `Dollhouse.wallLifts`: the room walls and the shared bodies that are not cut low. */
export interface WallLiftIndex {
  walls: ReadonlyMap<string, ReadonlySet<number>>;
  bodies: ReadonlySet<string>;
}
export const NO_WALL_LIFTS: WallLiftIndex = { walls: new Map(), bodies: new Set() };
export function indexWallLifts(lifts: readonly DollhouseWallLift[] | undefined): WallLiftIndex {
  if (!lifts || lifts.length === 0) return NO_WALL_LIFTS;
  const walls = new Map<string, Set<number>>();
  const bodies = new Set<string>();
  for (const l of lifts) {
    if (l.bodyId !== undefined) bodies.add(l.bodyId);
    else (walls.get(l.spaceId) ?? walls.set(l.spaceId, new Set()).get(l.spaceId)!).add(l.wallIndex);
  }
  return { walls, bodies };
}

/** The wall tone darkened in sRGB (a darkening of the linear value would barely show). */
export function capColor(): Color {
  const rgb = { r: 0, g: 0, b: 0 };
  new Color(WALL_TONE).getRGB(rgb, SRGBColorSpace);
  return new Color().setRGB(rgb.r * CAP_DARKEN, rgb.g * CAP_DARKEN, rgb.b * CAP_DARKEN, SRGBColorSpace);
}

/**
 * The wall caps of the drawn rooms (P3-3e §9): per room one flat mesh of the wall cross-section at the low cut, built once per room
 * geometry. Rooms with nothing to cap (no band, a full-height room) are left out. The scene moves each mesh to the animated cut.
 */
export function buildWallCaps(home: HomeDetail, rooms: readonly DollhouseRoomGeometry[], lifts: readonly DollhouseWallLift[] = [], excludeSpaceIds?: ReadonlySet<string>): Map<string, WallCapVisual> {
  const caps = new Map<string, WallCapVisual>();
  for (const room of rooms) {
    if (excludeSpaceIds?.has(room.spaceId)) continue; // P3-6o: a tall (uncut) room has no cut, so no cap
    const cap = roomCapVisual(home, room, lowWallHeight(room.height), liftSkips(lifts, room.spaceId));
    if (cap) caps.set(room.spaceId, cap);
  }
  return caps;
}

/** The cap of one room cut `cut` metres above its floor (null: nothing to cap there). The material is the caller's to dispose. */
function roomCapVisual(home: HomeDetail, room: DollhouseRoomGeometry, cut: number, lifted: readonly WallSkip[] = []): WallCapVisual | null {
  const doc = home.spaces.find((s) => s.id === room.spaceId)?.room;
  if (!doc) return null;
  // P3-3f: the cap gaps follow the openings the room was cut with (a shared wall's union openings, the hall's inferred one).
  const openings = room.shared ? sharedRoomOpenings(doc.openings, room.shared) : doc.openings;
  // The part of the band over a replaced interval is the body's cap (`bodyCapFor`), not this room's.
  // P3-6m: a wall stretch lifted behind a wall handrail stays full height, so the cut leaves no cap there.
  const own = room.shared ? sharedWallSkips(room.shared) : [];
  const skips = [...own, ...lifted];
  const mesh = wallCapFor(room, { openings, structures: doc.structures, structureOpenings: doc.structureOpenings, ...(skips.length > 0 ? { skips } : {}) }, cut);
  const geo = mesh ? plain(mesh) : null;
  if (!geo) return null;
  return { geo, mat: capMaterial() };
}

function capMaterial(): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: capColor(), side: DoubleSide });
  mat.userData.noClip = true; // it sits on the plane that clips the walls
  mat.userData.wallCap = true;
  return mat;
}

/**
 * E22b (review): the cross-section of a LOWER storey at the chosen floor. The overview shows a lower storey only between the chosen
 * floor and the low-wall cut (`contextBand`); a wall that is taller than that (a double-height hall) would otherwise read as a hollow
 * sheet, open at its cut. Each room or shared body that the band top passes through gets a cap at the band top, built once for the
 * final band top of the chosen level (the shape differs only by door/window gaps); the scene moves it with the animated band top and
 * shows it only while that top lies inside the wall (`contextCapY`), with the level's own dim and fade.
 */
export interface ContextCaps {
  rooms: { room: DollhouseRoomGeometry; cap: WallCapVisual }[];
  bodies: { body: SharedWallBody; cap: WallCapVisual }[];
}

export const EMPTY_CONTEXT_CAPS: ContextCaps = { rooms: [], bodies: [] };

/** Where the cap of a wall spanning `bottom..top` sits for a band ending at `bandTop` (home frame): the band top, only while it passes through the wall. */
export function contextCapY(bandTop: number | undefined, bottom: number, top: number): number | null {
  if (bandTop === undefined) return null;
  return bandTop > bottom + 1e-3 && bandTop < top - 1e-3 ? bandTop : null;
}

export function buildContextCaps(home: HomeDetail, rooms: readonly DollhouseRoomGeometry[], bodies: readonly SharedWallBody[], chosenLevelId: string | null, bandTop: number | null): ContextCaps {
  if (chosenLevelId === null || bandTop === null) return EMPTY_CONTEXT_CAPS;
  const out: ContextCaps = { rooms: [], bodies: [] };
  for (const room of rooms) {
    if (room.levelId === chosenLevelId) continue;
    const y = contextCapY(bandTop, room.transform.y, room.transform.y + room.height);
    if (y === null) continue;
    const cap = roomCapVisual(home, room, y - room.transform.y);
    if (cap) out.rooms.push({ room, cap });
  }
  for (const body of bodies) {
    if (body.levelId === chosenLevelId || contextCapY(bandTop, body.yMin, body.yMax) === null) continue;
    const mesh = bodyCapFor(body, bandTop);
    const geo = mesh ? plain(mesh) : null;
    if (geo) out.bodies.push({ body, cap: { geo, mat: capMaterial() } });
  }
  return out;
}

export function disposeContextCaps(c: ContextCaps): void {
  for (const { cap } of [...c.rooms, ...c.bodies]) { cap.geo.dispose(); cap.mat.dispose(); }
}

/** A shared wall body of the drawn level: its own meshes (top, ends, jambs) and the solid top laid on it where the walls are cut. */
export interface BodyVisual {
  body: SharedWallBody;
  geo: BufferGeometry | null;
  mat: MeshStandardMaterial;
  cap: WallCapVisual | null;
}

/**
 * P3-3f: the shared bodies of the drawn level, built once per set of bodies. Each has its own materials (clip plane and dim follow
 * the rooms it stands between: `applyLook`). The baked levels carry their bodies already (`bakeHomeLevels`).
 */
export function buildBodies(bodies: readonly SharedWallBody[]): Map<string, BodyVisual> {
  const out = new Map<string, BodyVisual>();
  for (const body of bodies) {
    const geo = plain(sharedBodyMesh(body));
    const mat = new MeshStandardMaterial({ color: WALL_TONE, side: DoubleSide });
    const capMesh = bodyCapFor(body, body.yMin + lowWallHeight(body.yMax - body.yMin));
    const capGeo = capMesh ? plain(capMesh) : null;
    let cap: WallCapVisual | null = null;
    if (capGeo) {
      cap = { geo: capGeo, mat: capMaterial() };
    }
    out.set(body.id, { body, geo, mat, cap });
  }
  return out;
}


/**
 * The cut height (home frame) of a shared body from the cuts of its two rooms: the TALLER one governs. The body's two big faces are
 * the rooms' own inner faces, each as tall as that room's cut, so cutting the body at the lower cut would leave the taller room's
 * inner face standing above it as a hollow sheet. (Clipping per room is not possible: the body is one mesh with one plane.) A room
 * with no cut entry is not on this stage; the other one's cut stands.
 * P3-6o: `tallA`/`tallB` mark a room that is uncut (tall, full height): that side counts as +Infinity, so the taller side governs and
 * the body stays uncut. The result is then `undefined` ("not cut", the same value the callers already treat as no clip and no cap,
 * `cutY !== undefined && cutY < body.yMax`), also when the other side is not on this stage. Both flags default to false: unchanged.
 */
export function bodyCutY(cutA: number | undefined, cutB: number | undefined, tallA = false, tallB = false): number | undefined {
  if (tallA || tallB) return undefined;
  if (cutA === undefined) return cutB;
  if (cutB === undefined) return cutA;
  return Math.max(cutA, cutB);
}


/**
 * P3-6p: the cut of the LOW band of a shared body next to a tall (open) room. With exactly one tall side the body stands full height
 * above the OTHER room's cut and stays low (that cut) below it, so the low neighbour keeps its continuous wall and cap whatever fades.
 * `undefined` (no band): both rooms tall, or the body is lifted behind a wall handrail (it stands whole). With no tall side it is the
 * plain `bodyCutY`.
 */
export function bodyBandCutY(cutA: number | undefined, cutB: number | undefined, tallA = false, tallB = false, lifted = false): number | undefined {
  if (lifted || (tallA && tallB)) return undefined;
  if (tallA) return cutB;
  if (tallB) return cutA;
  return bodyCutY(cutA, cutB);
}

/**
 * How the classic 3B draws one shared body (P3-6p): `low` one piece cut at `cutY` (with its cap), `whole` one uncut piece, `split` a low band
 * plus a full-height upper part cut at `cutY`. A `low` body next to a tall room has nothing above the neighbour's cut: it has no `cutY` (no
 * clip, no cap) and no `inside` (it never fades).
 */
export interface BodyStance {
  mode: 'low' | 'whole' | 'split';
  cutY?: number;
  /** The open side ('a' or 'b'): the body fades while the camera sees it from the other room (a normal on that face). Absent: no facing rule. */
  inside?: 'a' | 'b';
}
/** A cut this close to the top of a body leaves nothing above it (m). */
const BODY_TOP_EPS = 1e-3;

/**
 * P3-6p: the stance of a body from the rooms it stands between. `tall` holds the rooms standing full height (stair rooms and the open
 * room), `open` is the selected room that opens. The inside is the open room when it is one of the two, else the one tall side
 * (a stair room opens its inner bodies), else none (two stair rooms: segment rules only).
 */
export function bodyStance(
  body: { a: { spaceId: string }; b: { spaceId: string }; yMax: number },
  cuts: ReadonlyMap<string, { y: number }>,
  tall: ReadonlySet<string>,
  open: string | null,
  lifted: boolean,
): BodyStance {
  const idA = body.a.spaceId, idB = body.b.spaceId;
  const tallA = tall.has(idA), tallB = tall.has(idB);
  const side: 'a' | 'b' | undefined = open === idA ? 'a' : open === idB ? 'b' : tallA && !tallB ? 'a' : tallB && !tallA ? 'b' : undefined;
  const inside: { inside?: 'a' | 'b' } = side ? { inside: side } : {};
  const cutA = cuts.get(idA)?.y, cutB = cuts.get(idB)?.y;
  if (lifted) return { mode: 'whole', ...inside };
  if (tallA || tallB) {
    const band = bodyBandCutY(cutA, cutB, tallA, tallB, lifted);
    if (band === undefined) return { mode: 'whole', ...inside };
    if (band >= body.yMax - BODY_TOP_EPS) return { mode: 'low' }; // nothing above the neighbour's cut: it is the low wall
    return { mode: 'split', cutY: band, ...inside };
  }
  const cutY = bodyCutY(cutA, cutB);
  if (cutY === undefined || cutY >= body.yMax - BODY_TOP_EPS) return { mode: 'whole' };
  return { mode: 'low', cutY };
}

/** P3-6p: the pieces of a split body: the band (keep y <= cut), the upper part (keep y >= cut), both on the body's geometry, and the cap for the real cut. */
export interface BodyBandVisual {
  band: MeshStandardMaterial;
  upper: MeshStandardMaterial;
  cap: WallCapVisual | null;
}

/**
 * P3-6p: the extra visuals of a body split at `cutY` (home frame). The cap is built for the REAL cut (its door gaps depend on the height),
 * and pushed back in depth like the room caps so it loses against the opaque upper part's faces. Materials and cap are the caller's to dispose.
 */
export function buildBodyBand(body: SharedWallBody, cutY: number): BodyBandVisual {
  const band = new MeshStandardMaterial({ color: WALL_TONE, side: DoubleSide, clippingPlanes: [new Plane(new Vector3(0, -1, 0), cutY)] });
  const upper = new MeshStandardMaterial({ color: WALL_TONE, side: DoubleSide, clippingPlanes: [new Plane(new Vector3(0, 1, 0), -cutY)] });
  const mesh = bodyCapFor(body, cutY);
  const geo = mesh ? plain(mesh) : null;
  let cap: WallCapVisual | null = null;
  if (geo) {
    cap = { geo, mat: capMaterial() };
    cap.mat.polygonOffset = true;
    cap.mat.polygonOffsetFactor = 1;
    cap.mat.polygonOffsetUnits = 1;
  }
  return { band, upper, cap };
}

export function disposeBodyBand(v: BodyBandVisual): void {
  v.band.dispose();
  v.upper.dispose();
  v.cap?.geo.dispose();
  v.cap?.mat.dispose();
}

import { DoubleSide, MeshStandardMaterial, Color, SRGBColorSpace, type BufferGeometry } from 'three';
import { sharedBodyMesh, sharedRoomOpenings, sharedWallSkips, type DollhouseRoomGeometry, type MeshData, type SharedWallBody } from '@keyif/scene-engine';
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
export function buildWallCaps(home: HomeDetail, rooms: readonly DollhouseRoomGeometry[]): Map<string, WallCapVisual> {
  const caps = new Map<string, WallCapVisual>();
  for (const room of rooms) {
    const cap = roomCapVisual(home, room, lowWallHeight(room.height));
    if (cap) caps.set(room.spaceId, cap);
  }
  return caps;
}

/** The cap of one room cut `cut` metres above its floor (null: nothing to cap there). The material is the caller's to dispose. */
function roomCapVisual(home: HomeDetail, room: DollhouseRoomGeometry, cut: number): WallCapVisual | null {
  const doc = home.spaces.find((s) => s.id === room.spaceId)?.room;
  if (!doc) return null;
  // P3-3f: the cap gaps follow the openings the room was cut with (a shared wall's union openings, the hall's inferred one).
  const openings = room.shared ? sharedRoomOpenings(doc.openings, room.shared) : doc.openings;
  // The part of the band over a replaced interval is the body's cap (`bodyCapFor`), not this room's.
  const skips = room.shared ? sharedWallSkips(room.shared) : undefined;
  const mesh = wallCapFor(room, { openings, structures: doc.structures, structureOpenings: doc.structureOpenings, ...(skips ? { skips } : {}) }, cut);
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
 */
export function bodyCutY(cutA: number | undefined, cutB: number | undefined): number | undefined {
  if (cutA === undefined) return cutB;
  if (cutB === undefined) return cutA;
  return Math.max(cutA, cutB);
}


import {
  effectiveAnchor,
  getCaptureKeyDef,
  resolveCaptureKey,
  spaceToHome,
  toCaptureKey,
  type CapturedEdit,
  type CapturedObject,
  type PlacedItem,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { effectiveCapturedObjects } from './capturedEdits';
import { itemDims } from './itemDims';
import type { GeometricSize } from './geometricSize';
import type { DollhouseRooms } from './homeDollhouse';
import { distanceToBoundary, placedItemRotationY } from './geometry';
import { pointInPolygon } from './polygon';

/**
 * P3-3e-3 S1: furniture boxes of the home views. Pure, no three.js.
 *
 * `homeContentsOf` slims one room's captured objects (after the latest design's edits) to the wire shape the API sends and the
 * web draws; `homeBoxes` places those boxes in the HOME frame as compact typed arrays for one InstancedMesh per room.
 */

/** Per-level cap: the 400 largest boxes by volume (ties by id) are drawn; the rest are counted as `truncated`. */
export const HOME_BOXES_MAX = 400;

/** Distance (m) a box centre may lie outside the floor polygon before the box is dropped (scan drift at the walls). */
const OUTSIDE_MARGIN = 0.5;
/** A box whose footprint is under this on BOTH sides is dropped. */
const MIN_FOOTPRINT = 0.1;
/** No rounded dimension goes below this (a 4 mm box would round to a degenerate zero). */
const MIN_DIMENSION = 0.01;

/** One box on the wire: `i` captured id, `c` resolved capture key, `x y z` room frame with `y` the BOTTOM, `w d h` size, `r` yaw, `k` colour. */
export interface HomeContentObject {
  i: string;
  c: string;
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  r: number;
  k?: string;
}

/** `GET /homes/:id/contents` per room. */
export interface HomeRoomContents {
  spaceId: string;
  objects: readonly HomeContentObject[];
}

/** The response of `GET /homes/:id/contents`: the level it is for and the rooms (`truncated` is the server's own count). */
export interface HomeContents {
  levelId?: string;
  truncated?: number;
  rooms: readonly HomeRoomContents[];
}

/** Objects the views drop, counted by the rule that dropped them. `size` also covers any non-finite number. */
export interface HomeBoxSkipped {
  hidden: number;
  role: number;
  ceiling: number;
  size: number;
  footprint: number;
  outside: number;
  aboveCeiling: number;
}

const noSkips = (): HomeBoxSkipped => ({ hidden: 0, role: 0, ceiling: 0, size: 0, footprint: 0, outside: 0, aboveCeiling: 0 });

/** What of a design `homeContentsOf` reads: the edits and the ids of the items (a missing list makes every replacement stale). */
export interface HomeContentsScene {
  capturedEdits?: readonly CapturedEdit[] | undefined;
  items?: readonly { id: string }[] | undefined;
}

/** The room geometry that the polygon, ceiling and clamp rules need (room frame, metres). */
export interface HomeContentsRoom {
  floorPolygon: readonly Vec2[];
  ceilingHeight: number;
}

const HEX = /^#[0-9a-f]{6}$/;
const round2 = (v: number): number => Math.round(v * 100) / 100 + 0;
const round3 = (v: number): number => Math.round(v * 1000) / 1000 + 0;
const finite = (...v: number[]): boolean => v.every(Number.isFinite);
const SKIPPED_ROLES: ReadonlySet<string> = new Set(['structure', 'opening', 'surface']);

/**
 * The room rules shared by both functions. Returns the (clamped) height, or the rule that drops the box. `y` is the bottom.
 * The top is clamped to the ceiling: `min(h, ceilingHeight - y)`.
 */
function roomRule(x: number, y: number, z: number, h: number, room: HomeContentsRoom): number | 'outside' | 'aboveCeiling' {
  const p: Vec2 = [x, z];
  if (!pointInPolygon(p, room.floorPolygon) && distanceToBoundary(p, room.floorPolygon) > OUTSIDE_MARGIN) return 'outside';
  if (y > room.ceilingHeight) return 'aboveCeiling';
  return Math.min(h, room.ceilingHeight - y);
}

/**
 * Slims a room's captured objects for the home views. With `scene` the latest design's edits are applied first
 * (`effectiveCapturedObjects`): hidden and replaced objects go, moved ones move, a stale replacement keeps the scan. Then the skip
 * table: `visible: false`; role structure / opening / surface; anchor CEILING (`effectiveAnchor`); non-finite or zero size;
 * footprint under 0.1 m on both sides; and, only when `room` is given, a centre more than 0.5 m outside the floor polygon and a
 * bottom above the ceiling (the height is clamped to the ceiling). Kept: item and fixture roles, WALL anchors (they float as
 * scanned), `unknown`. Values are rounded to 1 cm and 3 decimals (radians); order is the input order.
 */
export function homeContentsOf(
  objects: readonly CapturedObject[],
  scene?: HomeContentsScene,
  room?: HomeContentsRoom,
): { objects: HomeContentObject[]; skipped: HomeBoxSkipped } {
  const effective = scene
    ? effectiveCapturedObjects(
        { capturedObjects: objects as CapturedObject[] },
        // effectiveCapturedObjects reads only the ids of the items.
        { capturedEdits: scene.capturedEdits as CapturedEdit[] | undefined, items: (scene.items ?? []) as SceneDocument['items'] },
      )
    : objects;
  const skipped = noSkips();
  const out: HomeContentObject[] = [];
  for (const o of effective) {
    if (o.visible === false) {
      skipped.hidden++;
      continue;
    }
    const key = toCaptureKey(o.category, undefined, o.rawCategory);
    const role = getCaptureKeyDef(key)?.role;
    if (role !== undefined && SKIPPED_ROLES.has(role)) {
      skipped.role++;
      continue;
    }
    if (effectiveAnchor(o) === 'CEILING') {
      skipped.ceiling++;
      continue;
    }
    const { x, y, z } = o.position;
    if (!finite(o.width, o.depth, o.height, x, y, z, o.rotationY) || o.width <= 0 || o.depth <= 0 || o.height <= 0) {
      skipped.size++;
      continue;
    }
    if (o.width < MIN_FOOTPRINT && o.depth < MIN_FOOTPRINT) {
      skipped.footprint++;
      continue;
    }
    let h = o.height;
    if (room) {
      const rule = roomRule(x, y, z, h, room);
      if (rule === 'outside') skipped.outside++;
      else if (rule === 'aboveCeiling') skipped.aboveCeiling++;
      if (typeof rule === 'string') continue;
      h = rule;
    }
    out.push({
      i: o.id,
      c: key,
      x: round2(x),
      y: round2(y),
      z: round2(z),
      w: Math.max(MIN_DIMENSION, round2(o.width)),
      d: Math.max(MIN_DIMENSION, round2(o.depth)),
      h: Math.max(MIN_DIMENSION, round2(h)),
      r: round3(o.rotationY),
      ...(o.colorHex !== undefined && HEX.test(o.colorHex) ? { k: o.colorHex } : {}),
    });
  }
  return { objects: out, skipped };
}

/** What `homeItemBoxesOf` needs of a catalogue entry: the product's size, and whether it is a door/window product (never a room item). */
export type HomeItemDims = GeometricSize & { opening?: unknown };

/**
 * P3-7 S3 (Rev 4 item 6): the boxes of a DESIGN's placed items, in the same wire shape and room frame as the scan's boxes, so one level cap
 * and one drawing path serve both. Pure.
 *
 * - Size: `itemDims(item, dims)`, the editor's own path (`PlacedItemMesh` sizes its mesh with `effectiveProduct`): a configured item uses its
 *   `config` size, a stretched one its clamped `params` value on the stretched axis and the product size on the others, else the product's
 *   (measured-bounds) size. An item whose product is not in `dims` counts as `size`.
 * - `y` is the box BOTTOM for EVERY anchor (FLOOR, WALL, CEILING, SURFACE): the editor renders an item as a group at `position` with its box at
 *   `[0, height / 2, 0]` (`PlacedItemMesh`), and `ceilingFit` / lighting read `position.y` as the bottom. `position.x/z` is the footprint centre.
 * - Yaw: `placedItemRotationY` (a WALL item faces into the room from its wall, a run member keeps its derived rotation).
 * - Skipped: door/window products (`opening`; they belong to a wall opening, not the room), CEILING-anchored items (like the scan's), non-finite
 *   or non-positive sizes, a footprint under 10 cm on both sides, and the room rules (centre more than 0.5 m outside the floor, bottom above the
 *   ceiling; the height is clamped to the ceiling).
 * Colour is left out (the client tones by category); `c` is `unknown` (the catalogue categories are not capture keys).
 */
export function homeItemBoxesOf(
  items: readonly PlacedItem[],
  dims: ReadonlyMap<string, HomeItemDims>,
  room: HomeContentsRoom,
): { objects: HomeContentObject[]; skipped: HomeBoxSkipped } {
  const skipped = noSkips();
  const out: HomeContentObject[] = [];
  for (const item of items) {
    const size = itemDims(item, dims);
    if (!size) {
      skipped.size++;
      continue;
    }
    if (size.opening) {
      skipped.role++;
      continue;
    }
    if (item.anchor === 'CEILING') {
      skipped.ceiling++;
      continue;
    }
    const { x, y, z } = item.position;
    const rotationY = placedItemRotationY(item, room.floorPolygon);
    if (!finite(size.width, size.depth, size.height, x, y, z, rotationY) || size.width <= 0 || size.depth <= 0 || size.height <= 0) {
      skipped.size++;
      continue;
    }
    if (size.width < MIN_FOOTPRINT && size.depth < MIN_FOOTPRINT) {
      skipped.footprint++;
      continue;
    }
    const rule = roomRule(x, y, z, size.height, room);
    if (rule === 'outside') skipped.outside++;
    else if (rule === 'aboveCeiling') skipped.aboveCeiling++;
    if (typeof rule === 'string') continue;
    out.push({
      i: item.id,
      c: 'unknown',
      x: round2(x),
      y: round2(y),
      z: round2(z),
      w: Math.max(MIN_DIMENSION, round2(size.width)),
      d: Math.max(MIN_DIMENSION, round2(size.depth)),
      h: Math.max(MIN_DIMENSION, round2(rule)),
      r: round3(rotationY),
    });
  }
  return { objects: out, skipped };
}

/**
 * Box tones by the top-level taxonomy parent (sRGB hex, tuned on the phone): seating and beds textile blue-grey; tables and
 * storage wood; kitchen, appliances and bathroom light grey; electronics dark grey; decor (plants included) green; everything
 * else, `unknown` included, warm grey. Each contrasts with the home floor tones (`HOME_BAKE_COLORS.floor`).
 */
export const HOME_BOX_COLORS = {
  textile: '#8b98a9',
  wood: '#b48a5c',
  light: '#c8ccd1',
  dark: '#4b4e55',
  green: '#7ea67a',
  other: '#b4a898',
} as const;

export type HomeBoxGroup = keyof typeof HOME_BOX_COLORS;

const GROUP_OF_PARENT: Readonly<Record<string, HomeBoxGroup>> = {
  seating: 'textile',
  beds: 'textile',
  tables: 'wood',
  storage: 'wood',
  kitchen: 'light',
  appliances: 'light',
  bathroom: 'light',
  electronics: 'dark',
  decor: 'green',
};

/** The tone group of a capture key (resolved through the registry, so aliases and unknown children land on their parent). */
export function homeBoxGroup(key: string): HomeBoxGroup {
  const resolved = resolveCaptureKey(key);
  return GROUP_OF_PARENT[resolved.split('.')[0]!] ?? 'other';
}

/** sRGB components 0..1 of a `#rrggbb` string (set them with the sRGB colour space on the three.js side). */
const rgbOf = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255,
];
const GROUP_RGB: Readonly<Record<HomeBoxGroup, [number, number, number]>> = {
  textile: rgbOf(HOME_BOX_COLORS.textile),
  wood: rgbOf(HOME_BOX_COLORS.wood),
  light: rgbOf(HOME_BOX_COLORS.light),
  dark: rgbOf(HOME_BOX_COLORS.dark),
  green: rgbOf(HOME_BOX_COLORS.green),
  other: rgbOf(HOME_BOX_COLORS.other),
};

export interface HomeBoxOptions {
  /** Per-level cap; default `HOME_BOXES_MAX`. */
  maxBoxes?: number;
  /**
   * Reserved for the cut-height question (spec open question 2): the top (m, home frame) to clip a room's boxes at. Not used in v1
   * (boxes stand at full height); kept in the signature so the answer can flip without an API change.
   */
  clipTop?: (spaceId: string) => number | undefined;
}

/** The boxes of one room in the home frame, index-aligned arrays (ready for an InstancedMesh of a unit box). */
export interface HomeBoxRoom {
  spaceId: string;
  levelId: string;
  count: number;
  /** x y z per box: the box CENTRE in the home frame. */
  centres: Float32Array;
  /** Scale per box as [width (x), height (y), depth (z)], i.e. the editor's `capturedObjectBox` size. */
  sizes: Float32Array;
  /** Rotation about +Y (three.js `rotation.y`), room yaw + object yaw. */
  yaws: Float32Array;
  /** sRGB r g b per box, 0..1. */
  colours: Float32Array;
  ids: string[];
}

export interface HomeBoxes {
  /** Only rooms with at least one box, in `ctx.rooms` order; boxes inside a room are by volume desc, then id. */
  rooms: HomeBoxRoom[];
  /** Boxes dropped by the per-level cap here (not the server's own `truncated`). */
  truncated: number;
  /** The rules `homeBoxes` itself applied (role, outside, aboveCeiling, size). */
  skipped: HomeBoxSkipped;
}

interface Candidate {
  roomIndex: number;
  spaceId: string;
  id: string;
  volume: number;
  cx: number;
  cy: number;
  cz: number;
  w: number;
  h: number;
  d: number;
  yaw: number;
  rgb: [number, number, number];
}

/** Largest volume first, ties by id then space id (plain comparison, no locale): the order of the cap and of the output. */
export function compareHomeBoxes(a: { volume: number; id: string; spaceId: string }, b: { volume: number; id: string; spaceId: string }): number {
  if (a.volume !== b.volume) return b.volume - a.volume;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0;
}

/**
 * Places the contents in the home frame. `ctx.rooms[i]` and `ctx.spaces[i]` are index-aligned; the centre is
 * `spaceToHome({ ...room.transform, elevation: 0 }, room.transform.y, [x, z])` and `y = room.transform.y + position.y + h / 2`
 * (`position.y` is the box bottom). Yaw = room yaw + object yaw. The room rules (polygon, ceiling, role) are re-applied here as
 * defence in depth; the wire carries no anchor, so a CEILING anchor can only be dropped on the server. Boxes of rooms the
 * contents do not name, of other levels than `contents.levelId`, and of rooms that are not drawn are never produced.
 */
export function homeBoxes(
  ctx: DollhouseRooms,
  contents: HomeContents | readonly HomeRoomContents[],
  options: HomeBoxOptions = {},
): HomeBoxes {
  const list = Array.isArray(contents) ? (contents as readonly HomeRoomContents[]) : (contents as HomeContents).rooms;
  const levelId = Array.isArray(contents) ? undefined : (contents as HomeContents).levelId;
  const max = Math.max(0, Math.floor(options.maxBoxes ?? HOME_BOXES_MAX));
  const skipped = noSkips();

  const bySpace = new Map<string, HomeContentObject[]>();
  for (const entry of list) {
    const objects = bySpace.get(entry.spaceId);
    if (objects) objects.push(...entry.objects);
    else bySpace.set(entry.spaceId, [...entry.objects]);
  }

  const byLevel = new Map<string, Candidate[]>();
  ctx.rooms.forEach((room, roomIndex) => {
    if (levelId !== undefined && room.levelId !== levelId) return;
    const objects = bySpace.get(room.spaceId);
    if (!objects?.length) return;
    const space = ctx.spaces[roomIndex]!;
    const geometry: HomeContentsRoom = { floorPolygon: space.room.floorPolygon as Vec2[], ceilingHeight: room.height };
    const t = room.transform;
    const origin = { x: t.x, z: t.z, rotationY: t.rotationY, elevation: 0 };
    for (const o of objects) {
      if (!finite(o.x, o.y, o.z, o.w, o.d, o.h, o.r) || o.w <= 0 || o.d <= 0 || o.h <= 0) {
        skipped.size++;
        continue;
      }
      const role = getCaptureKeyDef(resolveCaptureKey(o.c))?.role;
      if (role !== undefined && SKIPPED_ROLES.has(role)) {
        skipped.role++;
        continue;
      }
      const rule = roomRule(o.x, o.y, o.z, o.h, geometry);
      if (rule === 'outside') skipped.outside++;
      else if (rule === 'aboveCeiling') skipped.aboveCeiling++;
      if (typeof rule === 'string') continue;
      const home = spaceToHome(origin, t.y, [o.x, o.z]);
      const bucket = byLevel.get(room.levelId) ?? [];
      byLevel.set(room.levelId, bucket);
      bucket.push({
        roomIndex,
        spaceId: room.spaceId,
        id: o.i,
        volume: o.w * o.d * o.h,
        cx: home.x,
        cy: t.y + o.y + rule / 2,
        cz: home.z,
        w: o.w,
        h: rule,
        d: o.d,
        yaw: t.rotationY + o.r,
        rgb: o.k !== undefined && HEX.test(o.k) ? rgbOf(o.k) : GROUP_RGB[homeBoxGroup(o.c)],
      });
    }
  });

  let truncated = 0;
  const perRoom = new Map<number, Candidate[]>();
  for (const bucket of byLevel.values()) {
    bucket.sort(compareHomeBoxes);
    truncated += Math.max(0, bucket.length - max);
    for (const c of bucket.slice(0, max)) {
      const kept = perRoom.get(c.roomIndex);
      if (kept) kept.push(c);
      else perRoom.set(c.roomIndex, [c]);
    }
  }

  const rooms: HomeBoxRoom[] = [];
  ctx.rooms.forEach((room, roomIndex) => {
    const kept = perRoom.get(roomIndex);
    if (!kept?.length) return;
    const n = kept.length;
    const out: HomeBoxRoom = {
      spaceId: room.spaceId,
      levelId: room.levelId,
      count: n,
      centres: new Float32Array(n * 3),
      sizes: new Float32Array(n * 3),
      yaws: new Float32Array(n),
      colours: new Float32Array(n * 3),
      ids: new Array<string>(n),
    };
    kept.forEach((c, k) => {
      out.centres.set([c.cx, c.cy, c.cz], k * 3);
      out.sizes.set([c.w, c.h, c.d], k * 3);
      out.yaws[k] = c.yaw;
      out.colours.set(c.rgb, k * 3);
      out.ids[k] = c.id;
    });
    rooms.push(out);
  });
  return { rooms, truncated, skipped };
}

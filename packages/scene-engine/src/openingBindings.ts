/**
 * CV2-16d0b: how a design follows an edit of the room's doors and windows (spec CV2-16d0 §2.3).
 *
 * - An opening finish (`scene.openings`) is keyed by opening id; one whose opening is gone is pruned.
 * - A curtain rail is scene geometry with no window id: it belongs to the window or outer-wall door it overlaps most (CV2-16g1b-3: a door
 *   can carry a rail). When that opening moves or is resized, the rail follows (centre shift and length change) and every curtain that hung on it follows, kept on the rail, so
 *   `CURTAIN_NOT_ON_RAIL` (a BLOCK) cannot start firing because of a room edit.
 * - A deleted opening leaves its rail and curtains where they are (never deleted or silently moved).
 *
 * Pure. The editor (`relevelForRoom`) and the server's fan-out to the room's other designs run this same function.
 */
import { type CurtainRail, type RoomDocument, type RoomOpening, type SceneDocument } from '@keyif/scene-schema';
import { curtainOnRail, openingTakesCurtainRail, railAt, railHeight, railsOverlap } from './curtainRails';
import { itemDims } from './itemDims';
import { isCurtain } from './mountRules';
import { roomOpenings } from './openingProducts';
import { wallsOf } from './polygon';
import { itemWallSegment } from './runs/walls';
import type { ProductDims } from './validation';

type BindingRoom = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas' | 'ceilingFrame' | 'openings'> &
  Partial<Pick<RoomDocument, 'structureOpenings'>>;

export type OpeningBindingNote =
  | { code: 'FINISH_PRUNED'; openingId: string }
  | { code: 'RAIL_FOLLOWED_WINDOW'; railId: string; openingId: string }
  | { code: 'CURTAIN_FOLLOWED_RAIL'; railId: string; itemId: string };

/** The least a rail is long, as `railForWindow` makes it. */
const MIN_RAIL_LENGTH = 0.3;
const EPS = 1e-9;

const overlapOf = (a: { offset: number; width: number }, b: { offset: number; length: number }): number =>
  Math.min(a.offset + a.width, b.offset + b.length) - Math.max(a.offset, b.offset);

/**
 * The opening (window or outer-wall door) of `rooms.openings` a rail belongs to: the one on its wall with the largest span overlap,
 * or null with none (a rail over a deleted opening, or a free-standing one). Ties go to the earlier opening.
 */
function openingOfRail(rail: CurtainRail, openings: readonly RoomOpening[]): RoomOpening | null {
  let best: RoomOpening | null = null;
  let most = 1e-6;
  for (const w of openings) {
    if (w.wallIndex !== rail.wallIndex) continue;
    const o = overlapOf(w, rail);
    if (o > most) {
      most = o;
      best = w;
    }
  }
  return best;
}

export function reconcileOpeningBindings(
  oldRoom: BindingRoom | null,
  newRoom: BindingRoom,
  scene: SceneDocument,
  products: ReadonlyMap<string, Pick<ProductDims, 'categorySlug' | 'width' | 'depth' | 'height'>>,
): { scene: SceneDocument; notes: OpeningBindingNote[] } {
  const notes: OpeningBindingNote[] = [];
  let next = scene;

  // 1. A finish is pruned only when its opening really was deleted by this edit: present in the pre-edit room, absent from the new
  //    one. An id the old room never had stays (a draft's id, a stale room read, a load): the editor re-keys a draft on confirm.
  const ids = new Set(roomOpenings(newRoom).map((o) => o.id));
  const wasThere = new Set(oldRoom ? roomOpenings(oldRoom).map((o) => o.id) : []);
  const finishes = scene.openings ?? [];
  const gone = finishes.filter((f) => wasThere.has(f.openingId) && !ids.has(f.openingId));
  if (gone.length > 0) {
    for (const f of gone) notes.push({ code: 'FINISH_PRUNED', openingId: f.openingId });
    next = { ...next, openings: finishes.filter((f) => !gone.includes(f)) };
  }

  // 2. Rails and curtains follow their window. Without the pre-edit room there is nothing to compare: never move a rail.
  const rails = scene.curtainRails ?? [];
  if (!oldRoom || rails.length === 0) return { scene: next, notes };
  const oldRailOpenings = oldRoom.openings.filter((o) => openingTakesCurtainRail(o));
  const newById = new Map(newRoom.openings.map((o) => [o.id, o]));
  const walls = wallsOf(newRoom.floorPolygon);

  const nextRails = [...rails];
  /** Curtains that hung on a rail before the edit, by rail id (identity by id: a rail's position changes below). */
  const hungOn = new Map<string, string[]>();
  const alongOf = (item: SceneDocument['items'][number]): number | null => {
    const wall = itemWallSegment(item, newRoom, null, walls);
    return wall ? (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1] : null;
  };
  for (const item of scene.items) {
    const dims = itemDims(item, products);
    if (!dims || !isCurtain({ anchor: item.anchor, categorySlug: dims.categorySlug })) continue;
    const along = alongOf(item);
    const rail = along === null ? null : railAt(rails, item.wallIndex, along);
    if (rail) hungOn.set(rail.id, [...(hungOn.get(rail.id) ?? []), item.id]);
  }

  const moved = new Map<string, { rail: CurtainRail; delta: number }>();
  rails.forEach((rail, index) => {
    const before = openingOfRail(rail, oldRailOpenings);
    const after = before ? newById.get(before.id) : undefined;
    // Same id, same wall, same type; a changed wall or type is a delete plus a new one: the rail stays.
    if (!before || !after || after.type !== before.type || after.wallIndex !== before.wallIndex) return;
    const horizontal = Math.abs(after.offset - before.offset) >= EPS || Math.abs(after.width - before.width) >= EPS;
    const vertical = Math.abs(after.sillHeight - before.sillHeight) >= EPS || Math.abs(after.height - before.height) >= EPS;
    if (!horizontal && !vertical) return;
    const wall = walls[rail.wallIndex];
    if (!wall) return;
    if (!horizontal) {
      // Only the opening's sill or height changed: the rail stays, its height follows the opening head (railHeight).
      const height = railHeight(rail, newRoom);
      if (Math.abs(height - rail.height) < EPS) return;
      const lifted: CurtainRail = { ...rail, height };
      nextRails[index] = lifted;
      moved.set(rail.id, { rail: lifted, delta: 0 });
      notes.push({ code: 'RAIL_FOLLOWED_WINDOW', railId: rail.id, openingId: after.id });
      return;
    }
    const delta = after.offset + after.width / 2 - (before.offset + before.width / 2);
    const length = Math.min(wall.length, Math.max(MIN_RAIL_LENGTH, rail.length + (after.width - before.width)));
    let start = rail.offset + rail.length / 2 + delta - length / 2;
    start = Math.max(0, Math.min(wall.length - length, start));
    let end = start + length;
    // A neighbouring rail on the same wall is never run into: the moved rail is trimmed where it would overlap.
    for (const other of nextRails) {
      if (other.id === rail.id || !railsOverlap({ ...rail, offset: start, length: end - start }, other)) continue;
      if (other.offset + other.length / 2 < start + (end - start) / 2) start = Math.max(start, other.offset + other.length);
      else end = Math.min(end, other.offset);
    }
    if (end - start < MIN_RAIL_LENGTH) {
      // Trimming would leave nothing usable: keep the full length and accept the overlap.
      start = Math.max(0, Math.min(wall.length - length, rail.offset + rail.length / 2 + delta - length / 2));
      end = start + length;
    }
    const resized: CurtainRail = { ...rail, offset: start, length: end - start };
    resized.height = railHeight(resized, newRoom);
    nextRails[index] = resized;
    moved.set(rail.id, { rail: resized, delta });
    notes.push({ code: 'RAIL_FOLLOWED_WINDOW', railId: rail.id, openingId: after.id });
  });
  if (moved.size === 0) return { scene: next, notes };

  // 3. Every curtain that hung on a moved rail follows it by the same shift and stays on it (centre inside the rail).
  const items = scene.items.map((item) => {
    const owner = [...moved.entries()].find(([id]) => hungOn.get(id)?.includes(item.id));
    const dims = itemDims(item, products);
    const wall = itemWallSegment(item, newRoom, null, walls);
    const along = alongOf(item);
    if (!owner || !dims || !wall || along === null) return item;
    const { rail, delta } = owner[1];
    const hung = curtainOnRail(rail, wall, along + delta, dims.height, rail.height, dims.width);
    notes.push({ code: 'CURTAIN_FOLLOWED_RAIL', railId: rail.id, itemId: item.id });
    // Keep the curtain's own distance from the wall (the standoff the editor set), move only along it and in height.
    const shift = hung.along - along;
    return {
      ...item,
      position: {
        x: item.position.x + wall.dir[0] * shift,
        y: hung.y,
        z: item.position.z + wall.dir[1] * shift,
      },
    };
  });
  return { scene: { ...next, curtainRails: nextRails, items }, notes };
}

/**
 * Whether an edit changes a door/window in a way a design must follow: one added, removed, moved, resized or retyped (a changed swing
 * or sill alone moves no rail, but a sill does move a rail's height, so it counts). The server loads and reconciles the room's designs
 * only then; `reconcileOpeningBindings` returns the same scene for every other edit.
 */
export function openingsChanged(a: BindingRoom, b: BindingRoom): boolean {
  const key = (r: BindingRoom) =>
    JSON.stringify(
      roomOpenings(r)
        .map((o) => [o.id, 'wallIndex' in o ? o.wallIndex : o.structureId, o.type, o.offset, o.width, o.height, o.sillHeight])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
  return key(a) !== key(b);
}

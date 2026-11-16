import { createHash } from 'node:crypto';
import { CapturedEditSchema, CapturedObjectSchema, PlacedItemSchema, Vec2Schema, type CapturedEdit, type CapturedObject, type PlacedItem, type Vec2 } from '@keyif/scene-schema';
import {
  compareHomeBoxes,
  HOME_BOXES_MAX,
  homeContentsOf,
  homeItemBoxesOf,
  type HomeBoxSkipped,
  type HomeItemDims,
  type HomeContentObject,
  type HomeContentsRoom,
} from '@keyif/scene-engine';

/**
 * P3-3e-3 S2 (docs/tasks/mobile/P3-3e3-furniture-boxes.md §2): the pure half of `GET /homes/:id/contents`. The service reads
 * slim JSON slices (never whole room or design documents); this file turns them into the wire body and the ETag.
 *
 * raw-room: nothing here parses a RoomDocument. The inputs are the scan's facts (captured objects, floor polygon, ceiling height)
 * plus the latest design's `capturedEdits`; `effectiveRoom` only merges `designZones` and never touches captured objects.
 */

/** Bumped whenever the skip rules, the cap or the wire shape change, so cached ETags of the old output cannot match. */
export const CONTENTS_ETAG_VERSION = 'v1';

/** A room's captured objects are read up to this many array elements (the room DTO allows 150; a safety net, not a cap). */
export const CONTENTS_OBJECTS_PER_ROOM_READ_MAX = 1000;

/** One placed, live space of the level with the versions the ETag needs (timestamps as Postgres text: full precision). */
export interface ContentsSpaceRow {
  spaceId: string;
  roomId: string;
  roomUpdatedAt: string;
  designId: string | null;
  designVersion: number | null;
  designUpdatedAt: string | null;
}

/**
 * Recipe: sha256 over the version constant, home id, level id and one line per space (sorted by space id):
 * `spaceId|roomId|rooms.updated_at|designId|design.version|design.updated_at` of the LATEST live design of the room (blank when none).
 * `home.updated_at` is deliberately not an input: a captured-object retype and a design save never move it.
 */
export function contentsEtag(homeId: string, levelId: string, spaces: readonly ContentsSpaceRow[]): string {
  const hash = createHash('sha256');
  hash.update(`${CONTENTS_ETAG_VERSION}\nhome:${homeId}\nlevel:${levelId}\n`);
  for (const s of [...spaces].sort((a, b) => (a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0))) {
    hash.update(`${s.spaceId}|${s.roomId}|${s.roomUpdatedAt}|${s.designId ?? ''}|${s.designVersion ?? ''}|${s.designUpdatedAt ?? ''}\n`);
  }
  return `"${hash.digest('hex').slice(0, 32)}"`;
}

/** What the heavy read returns per room (JSON slices as Postgres gave them, unvalidated). */
export interface ContentsRoomInput {
  spaceId: string;
  objects: unknown;
  floorPolygon: unknown;
  ceilingHeight: number;
  /** The latest design's `capturedEdits` and the ids of its items; `hasDesign` false means no live design. */
  hasDesign: boolean;
  edits: unknown;
  itemIds: unknown;
  /** P3-7 S3 (set contents only): the design's placed items as stored (`scene.items`), unvalidated; drawn as boxes when `buildContents` is given `dims`. */
  items?: unknown;
}

export interface HomeContentsBody {
  levelId: string;
  /** Boxes dropped by the per-level cap (largest volume first is kept). */
  truncated: number;
  /** Objects the server dropped, summed over the level, by the rule that dropped them (malformed objects count under `size`). */
  skipped: HomeBoxSkipped;
  /** Only rooms with at least one box, in the order given. */
  rooms: { spaceId: string; objects: HomeContentObject[] }[];
}

const emptySkips = (): HomeBoxSkipped => ({ hidden: 0, role: 0, ceiling: 0, size: 0, footprint: 0, outside: 0, aboveCeiling: 0 });
const arrayOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Each element on its own: one malformed object or edit drops only itself, never the room. */
function parseObjects(raw: unknown): { objects: CapturedObject[]; malformed: number } {
  const objects: CapturedObject[] = [];
  let malformed = 0;
  for (const o of arrayOf(raw)) {
    // `jsonb_build_object` writes a missing field as JSON null; the schema's optional fields do not take null. The SQL strips them,
    // this is the same rule again for any caller.
    const clean = o !== null && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null)) : o;
    const parsed = CapturedObjectSchema.safeParse(clean);
    if (parsed.success) objects.push(parsed.data);
    else malformed++;
  }
  return { objects, malformed };
}

/** Each item on its own, like the objects: a malformed one drops only itself (counted under `size`). */
function parseItems(raw: unknown): { items: PlacedItem[]; malformed: number } {
  const items: PlacedItem[] = [];
  let malformed = 0;
  for (const i of arrayOf(raw)) {
    const parsed = PlacedItemSchema.safeParse(i);
    if (parsed.success) items.push(parsed.data);
    else malformed++;
  }
  return { items, malformed };
}

function parseEdits(raw: unknown): CapturedEdit[] {
  return arrayOf(raw).flatMap((e) => {
    const parsed = CapturedEditSchema.safeParse(e);
    return parsed.success ? [parsed.data] : [];
  });
}

function geometryOf(floorPolygon: unknown, ceilingHeight: number): HomeContentsRoom | undefined {
  const polygon = Vec2Schema.array().min(3).safeParse(floorPolygon);
  if (!polygon.success || !Number.isFinite(ceilingHeight) || ceilingHeight <= 0) return undefined;
  return { floorPolygon: polygon.data as Vec2[], ceilingHeight };
}

/**
 * The response body: every room through `homeContentsOf` (latest design's edits applied, skip table, room rules), then the
 * per-level cap: the `HOME_BOXES_MAX` largest boxes by `compareHomeBoxes` (volume of the rounded wire size, ties by id, then space
 * id: the order the web uses) are kept, the rest are counted as `truncated`. Inside a room the order is that same order.
 */
export function buildContents(
  levelId: string,
  rooms: readonly ContentsRoomInput[],
  max = HOME_BOXES_MAX,
  /** P3-7 S3: the catalogue sizes of the members' products; with it each room's `items` are drawn as boxes beside the scan's, under the same cap. */
  itemDims?: ReadonlyMap<string, HomeItemDims>,
): HomeContentsBody {
  const skipped = emptySkips();
  const all: { spaceId: string; object: HomeContentObject; volume: number }[] = [];
  for (const room of rooms) {
    const { objects, malformed } = parseObjects(room.objects);
    skipped.size += malformed;
    const scene = room.hasDesign
      ? { capturedEdits: parseEdits(room.edits), items: arrayOf(room.itemIds).filter((id): id is string => typeof id === 'string').map((id) => ({ id })) }
      : undefined;
    const result = homeContentsOf(objects, scene, geometryOf(room.floorPolygon, room.ceilingHeight));
    for (const key of Object.keys(skipped) as (keyof HomeBoxSkipped)[]) skipped[key] += result.skipped[key];
    for (const object of result.objects) all.push({ spaceId: room.spaceId, object, volume: object.w * object.d * object.h });
    const geometry = itemDims ? geometryOf(room.floorPolygon, room.ceilingHeight) : undefined;
    if (itemDims && room.items !== undefined) {
      const { items, malformed: badItems } = parseItems(room.items);
      skipped.size += badItems;
      if (geometry) {
        const placed = homeItemBoxesOf(items, itemDims, geometry);
        for (const key of Object.keys(skipped) as (keyof HomeBoxSkipped)[]) skipped[key] += placed.skipped[key];
        for (const object of placed.objects) all.push({ spaceId: room.spaceId, object, volume: object.w * object.d * object.h });
      } else {
        skipped.size += items.length; // a room without a usable outline or ceiling has no frame to draw the items in
      }
    }
  }
  all.sort((a, b) => compareHomeBoxes({ volume: a.volume, id: a.object.i, spaceId: a.spaceId }, { volume: b.volume, id: b.object.i, spaceId: b.spaceId }));
  const kept = all.slice(0, Math.max(0, max));
  const bySpace = new Map<string, HomeContentObject[]>();
  for (const k of kept) {
    const list = bySpace.get(k.spaceId);
    if (list) list.push(k.object);
    else bySpace.set(k.spaceId, [k.object]);
  }
  return {
    levelId,
    truncated: all.length - kept.length,
    skipped,
    rooms: rooms.flatMap((r) => {
      const objects = bySpace.get(r.spaceId);
      return objects ? [{ spaceId: r.spaceId, objects }] : [];
    }),
  };
}

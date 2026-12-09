import { countedPlacements, effectiveRoom } from '@keyif/scene-engine';
import { type RoomDocument, RoomDocumentSchema, type SceneDocument, SceneDocumentSchema } from '@keyif/scene-schema';
import { type Prisma } from '../generated/prisma/client';

/**
 * S6 §4.5: `designs.placement_count`, the counted placements of a design (`countedPlacements`: default spots up to the room's cap
 * and plain matcher items are free, a kitchen run is one placement) against the room as designed (`effectiveRoom`). The one
 * definition for the save path, the room geometry writes and the backfill script.
 */
export function designPlacementCount(scene: SceneDocument, room: RoomDocument): number {
  return countedPlacements(scene, effectiveRoom(room, scene));
}

/** A design row as far as its count goes. */
export interface CountedDesignRow {
  id: string;
  version: number;
  placementCount: number;
  scene: unknown;
}

/** The exact count of a stored row against its room, or null when the scene does not parse (the row is left as it is). */
export function recount(row: Pick<CountedDesignRow, 'scene'>, room: RoomDocument): number | null {
  const scene = SceneDocumentSchema.safeParse(row.scene);
  return scene.success ? designPlacementCount(scene.data, room) : null;
}

/**
 * Writes only `placement_count`, compare-and-set on the version it was counted at: never bumps `version` (the editor's autosave
 * compare-and-set) or `updated_at`; a save that landed in between wrote its own exact count and wins. True when a row changed.
 */
export async function writePlacementCount(db: Prisma.TransactionClient, row: Pick<CountedDesignRow, 'id' | 'version'>, count: number): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE designs SET placement_count = ${count}
     WHERE id = ${row.id} AND version = ${row.version} AND deleted_at IS NULL AND placement_count <> ${count}`;
  return n > 0;
}

/**
 * S6 §4.5 review: a room geometry write (floor polygon PATCH, merge) can change the default-spot cap, so the counts of the room's
 * live designs are recomputed in the same transaction (after the room row is written and locked). Returns the rows changed.
 */
export async function recountRoomPlacements(db: Prisma.TransactionClient, roomId: string, room: RoomDocument): Promise<number> {
  const rows = await db.design.findMany({
    where: { roomId, deletedAt: null },
    select: { id: true, version: true, placementCount: true, scene: true },
  });
  let changed = 0;
  for (const row of rows) {
    const count = recount(row, room);
    if (count !== null && count !== row.placementCount && (await writePlacementCount(db, row, count))) changed++;
  }
  return changed;
}

/** The parsed room document of a row, or null (a malformed one leaves its designs as they are). */
export function roomDocumentOf(document: unknown): RoomDocument | null {
  const parsed = RoomDocumentSchema.safeParse(document); // raw-room: the floor polygon for the default-spot cap
  return parsed.success ? parsed.data : null;
}

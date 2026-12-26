import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { SceneDocumentSchema, isEmptyElectrical } from '@keyif/scene-schema';
import { MAX_STRUCTURES, MERGE_MAX_OBJECTS, type MergeRefusal } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';

/**
 * P3-4d S2 rules that need no database (docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §3.3, §3.4, §5).
 */

/**
 * Whether a design holds work that deleting its room would lose. Owner answer 1 (and spec §3.4): an empty design (the phone editor
 * creates one when a room is opened) never blocks; a design with content does (owner, 2026-11-15: items, wall finishes and the like):
 * a placed item, a wall, opening, structure, floor, ceiling or baseboard finish, an edit of a captured object, a rail, a run, a
 * composition or an electrical point. Lighting settings alone do not count. A scene that does not parse may hold anything, so it counts. Read from the scene JSON, not from the denormalised `itemCount`.
 */
export function designHasContent(scene: unknown): boolean {
  const parsed = SceneDocumentSchema.safeParse(scene);
  if (!parsed.success) return true;
  const d = parsed.data;
  // What the editor writes for a room nobody designed: the schema defaults of a scene with nothing in it.
  const blank = SceneDocumentSchema.parse({ schemaVersion: d.schemaVersion, roomId: d.roomId });
  const any = (list: readonly unknown[] | undefined) => (list?.length ?? 0) > 0;
  return (
    any(d.items) || any(d.walls) || any(d.openings) || any(d.capturedEdits) || any(d.structureFinishes) || any(d.curtainRails) ||
    any(d.kitchenRuns) || any(d.compositions) || any(d.designZones) || (d.electrical !== undefined && !isEmptyElectrical(d.electrical)) || d.ceiling !== undefined || d.baseboard !== undefined ||
    JSON.stringify(d.floor) !== JSON.stringify(blank.floor) || JSON.stringify(d.defaultWall) !== JSON.stringify(blank.defaultWall)
  );
}

/**
 * The limits a later `PATCH /rooms/:id` or a capture enforces on the lists the merge fills (review 2 A4): 20 wall openings and 20
 * interior-wall openings (the DTOs' `ArrayMaxSize(20)`), `MAX_STRUCTURES` interior walls and columns, 150 captured objects (the capture
 * DTO's cap, `MERGE_MAX_OBJECTS`). A room over a cap that the merge did not push further is not refused for it (a legacy room).
 */
export const MERGE_CAPS = { openings: 20, structureOpenings: 20, structures: MAX_STRUCTURES, capturedObjects: MERGE_MAX_OBJECTS } as const;

/**
 * `MERGE_TOO_LARGE` details when the merged document (what `prepareMergeDocument` built) holds more of a list than its cap AND more than
 * A held before (something moved in); null when every list is within its cap or did not grow. The API's own guard, so the answer does not
 * depend on the engine build; the counts of every list are in the details, the engine's keys (`objects`, `structures`) among them.
 */
export function mergeTooLarge(
  before: Pick<RoomDocument, 'openings' | 'structureOpenings' | 'structures' | 'capturedObjects'>,
  after: Pick<RoomDocument, 'openings' | 'structureOpenings' | 'structures' | 'capturedObjects'>,
): Record<string, unknown> | null {
  const count = (d: typeof after) => ({
    openings: d.openings.length,
    structureOpenings: d.structureOpenings?.length ?? 0,
    structures: d.structures?.length ?? 0,
    objects: d.capturedObjects.length,
  });
  const was = count(before);
  const now = count(after);
  const caps = { openings: MERGE_CAPS.openings, structureOpenings: MERGE_CAPS.structureOpenings, structures: MERGE_CAPS.structures, objects: MERGE_CAPS.capturedObjects };
  const over = (Object.keys(caps) as (keyof typeof caps)[]).filter((k) => now[k] > caps[k] && now[k] > was[k]);
  if (over.length === 0) return null;
  return {
    ...now,
    maxOpenings: caps.openings,
    maxStructureOpenings: caps.structureOpenings,
    maxStructures: caps.structures,
    maxObjects: caps.objects,
    over,
  };
}

const REFUSAL_MESSAGES: Record<Exclude<MergeRefusal, 'ROOM_HAS_DESIGN'>, string> = {
  MERGE_NOT_NESTED: 'The two rooms are not nested: the smaller one does not lie inside the larger one.',
  MERGE_FLOOR_MISMATCH: 'The two floors are too far apart in height to be one room.',
  MERGE_KIND_MISMATCH: 'An outdoor space cannot be merged with an indoor room.',
  MERGE_HAS_AREAS: 'The smaller room has raised floor or ceiling areas, which cannot move into a zone.',
  MERGE_TOO_LARGE: 'The merged room would hold more wall openings, interior-wall openings, interior walls or captured objects than a room may.',
  MERGE_NOT_ONE_PIECE: 'The merged floor would not be one piece.',
};

/**
 * The HTTP error of a refusal of `mergeRoomIntoZone` (or of the service's own checks with the same codes): 409 `ROOM_HAS_DESIGN` naming
 * the room with the number of its designs that have content (`designCounts`, by room id), 422 for every other code, all
 * `{ code, message, details }` like the neighbouring home errors.
 */
export function mergeRefusalException(
  code: MergeRefusal,
  details: Record<string, unknown>,
  designCounts: ReadonlyMap<string, number> = new Map(),
): ConflictException | UnprocessableEntityException {
  if (code === 'ROOM_HAS_DESIGN') {
    const roomId = String(details.roomId);
    return new ConflictException({
      code,
      message: `The room "${String(details.name)}" has a design with items. Remove the items or delete the design first.`,
      details: { ...details, count: designCounts.get(roomId) ?? 1 },
    });
  }
  return new UnprocessableEntityException({ code, message: REFUSAL_MESSAGES[code], details });
}

type StructureOpeningHolder = Pick<RoomDocument, 'structureOpenings'>;

/**
 * Review 2 item 5 (spec §3.3: a connection goes stale only when its opening was DROPPED). The engine's `openingIdMap` lists B's wall
 * openings only; B's interior-wall (structure) openings move with their id kept (a re-minted id on a clash cannot be recovered here:
 * the engine does not report it, so that connection still goes stale, which is rare because opening ids are UUIDs). A B opening
 * counts as moved when the merged document holds it and A did not hold that id before. Returns a new map; `openingIdMap` is not changed.
 */
export function openingIdMapWithMovedStructureOpenings(
  openingIdMap: ReadonlyMap<string, string>,
  b: StructureOpeningHolder,
  a: StructureOpeningHolder,
  merged: StructureOpeningHolder,
): Map<string, string> {
  const out = new Map(openingIdMap);
  const aIds = new Set((a.structureOpenings ?? []).map((o) => o.id));
  const mergedIds = new Set((merged.structureOpenings ?? []).map((o) => o.id));
  for (const o of b.structureOpenings ?? []) if (mergedIds.has(o.id) && !aIds.has(o.id) && !out.has(o.id)) out.set(o.id, o.id);
  return out;
}

/** The columns of a `home_connections` row the merge reads. */
export interface MergeConnectionRow {
  id: string;
  kind: 'DOOR' | 'OPENING' | 'STAIR' | 'RAMP' | 'LIFT';
  spaceAId: string;
  spaceBId: string | null;
  openingAId: string | null;
  openingBId: string | null;
  stale: boolean;
  source: 'USER' | 'CAPTURE';
}

export interface MergeConnectionUpdate {
  id: string;
  /** Only the changed columns; the service adds `source: USER`. */
  data: { spaceAId?: string; spaceBId?: string; openingAId?: string | null; openingBId?: string | null; stale?: true };
}

export interface MergeConnectionPlan {
  /** Row ids to delete first (the partial unique indexes are checked per statement). */
  deletes: string[];
  updates: MergeConnectionUpdate[];
  /** The summary's `connections`: rows deleted, rows kept and re-pointed, kept rows that lost their opening. */
  removed: number;
  repointed: number;
  stale: number;
  /** A STAIR that stays starts in B (B is its lower space, spaceAId): A must be a stair room then. */
  bLowerStair: boolean;
}

/**
 * Spec §3.3: what the merge does to the connections of the home, from the rows and `openingIdMap` (B opening id to the A opening that
 * replaces it; dropped openings are absent). Connections between A and B go. A connection of B to X is re-pointed to A: the
 * opening is remapped, one that has no replacement is cleared and the row marked stale, a row whose (A, opening) pair is already
 * used by another connection (either side, as `OPENING_IN_USE` sees it; also by another row of this merge) is deleted, and a DOOR or
 * OPENING left without any opening is deleted when A already has a connection of that kind to the same X. STAIR rows are never
 * deleted for being a duplicate. The service marks every kept row `source: USER` (a CAPTURE row would be diffed away by the next
 * capture layout that names A). `afterRoomDocument` prunes whatever stale openings remain.
 */
export function planMergeConnections(
  rows: readonly MergeConnectionRow[],
  aId: string,
  bId: string,
  openingIdMap: ReadonlyMap<string, string>,
): MergeConnectionPlan {
  const touchesB = (r: MergeConnectionRow) => r.spaceAId === bId || r.spaceBId === bId;
  const deletes: string[] = [];
  const updates: MergeConnectionUpdate[] = [];
  const claimed = new Set<string>();
  const pairs = new Set<string>();
  const pairKey = (kind: string, other: string | null) => `${kind}|${other ?? ''}`;
  // What A already holds: its opening pairs and its DOOR / OPENING neighbours.
  for (const r of rows) {
    if (touchesB(r)) continue;
    if (r.spaceAId === aId) {
      if (r.openingAId !== null) claimed.add(r.openingAId);
      pairs.add(pairKey(r.kind, r.spaceBId));
    }
    if (r.spaceBId === aId) {
      if (r.openingBId !== null) claimed.add(r.openingBId);
      pairs.add(pairKey(r.kind, r.spaceAId));
    }
  }
  let repointed = 0;
  let stale = 0;
  let bLowerStair = false;
  for (const r of rows) {
    if (!touchesB(r)) continue;
    if (r.spaceAId === aId || r.spaceBId === aId) {
      deletes.push(r.id);
      continue;
    }
    const bIsA = r.spaceAId === bId;
    const own = bIsA ? r.openingAId : r.openingBId;
    const other = bIsA ? r.spaceBId : r.spaceAId;
    const kept = own === null ? null : (openingIdMap.get(own) ?? null);
    const lost = own !== null && kept === null;
    const peerOpening = bIsA ? r.openingBId : r.openingAId;
    if (r.kind !== 'STAIR') {
      const inUse = kept !== null && claimed.has(kept);
      const duplicate = (r.kind === 'DOOR' || r.kind === 'OPENING') && kept === null && peerOpening === null && pairs.has(pairKey(r.kind, other));
      if (inUse || duplicate) {
        deletes.push(r.id);
        continue;
      }
      if (kept !== null) claimed.add(kept);
      pairs.add(pairKey(r.kind, other));
    } else if (bIsA) bLowerStair = true;
    updates.push({
      id: r.id,
      data: bIsA
        ? { spaceAId: aId, ...(own !== null ? { openingAId: kept } : {}), ...(lost ? { stale: true as const } : {}) }
        : { spaceBId: aId, ...(own !== null ? { openingBId: kept } : {}), ...(lost ? { stale: true as const } : {}) },
    });
    repointed++;
    if (lost) stale++;
  }
  return { deletes, updates, removed: deletes.length, repointed, stale, bLowerStair };
}

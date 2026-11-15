import {
  addHole,
  deleteAreaVertex,
  freeToRect,
  insertVertexAtMidpoint,
  openingsBelowRaisedFloor,
  rectToSplit,
  splitToRect,
  toFree,
  type ConvertResult,
  type DragMissing,
  type DragResult,
  type EditableArea,
  type EditRoom,
} from '@keyif/scene-engine';
import type { RaisedArea, RoomDocument, RoomOpening } from '@keyif/scene-schema';
import { rowFromArea, type AreaKind, type AreaRow, type ListDraft, type ParsedLists } from '../sheets/areaListDraft';

/**
 * LV-8b step 3: pure helpers between the engine's edit model and the 8a list draft. The room the plan edits is the room the
 * PARSED rows describe (typed heights included), never `row.base` or the stored document.
 */
export type PlanRoom = RoomDocument;

/** The draft room the plan draws and edits: the stored room with the lists, outline and ceiling height of the draft. */
export function planRoomFrom(
  room: RoomDocument,
  floorPolygon: RoomDocument['floorPolygon'],
  ceilingHeight: number,
  parsed: Pick<ParsedLists, 'raised' | 'ceiling' | 'frame'>,
): PlanRoom {
  return {
    ...room,
    floorPolygon,
    ceilingHeight: Number.isFinite(ceilingHeight) ? ceilingHeight : room.ceilingHeight,
    raisedAreas: parsed.raised,
    ceilingAreas: parsed.ceiling,
    ceilingFrame: parsed.frame ?? undefined,
  };
}

/** The row of `key` takes `area` as its new base (texts re-derived); every other row keeps its object. */
export function replaceAreaRow(draft: ListDraft, kind: AreaKind, key: string, area: EditableArea): ListDraft {
  const rows = kind === 'raised' ? draft.raised : draft.ceiling;
  // LV-8d-3: a hole, a step line or a slope cannot be a thin slab; the thickness goes in the same step (the engine already drops it for a
  // hole and a rectangle -> line conversion) and the row says so once.
  const cleaned = { ...area } as EditableArea & { thickness?: number; transition?: unknown };
  if (cleaned.thickness !== undefined && (cleaned.transition || (cleaned.holes?.length ?? 0) > 0 || cleaned.split || cleaned.bandSplit)) delete cleaned.thickness;
  const next = rows.map((r) => {
    if (r.key !== key) return r;
    const row: AreaRow = { ...rowFromArea(kind, cleaned), key };
    if (typeof (r.base as { thickness?: number }).thickness === 'number' && cleaned.thickness === undefined) row.slabCleared = true;
    return row;
  });
  return kind === 'raised' ? { ...draft, raised: next } : { ...draft, ceiling: next };
}

export const areaOf = (room: EditRoom, kind: AreaKind, id: string): EditableArea | undefined =>
  (kind === 'raised' ? room.raisedAreas : room.ceilingAreas).find((a) => a.id === id);

/** Which list holds `id` (ids are unique across both lists). */
export function kindOf(room: EditRoom, id: string): AreaKind | null {
  if (room.raisedAreas.some((a) => a.id === id)) return 'raised';
  if (room.ceilingAreas.some((a) => a.id === id)) return 'ceiling';
  return null;
}

export type ConvertOp = 'toFree' | 'toRect' | 'toSplit';

/** The conversion a toolbar / row button asks for; `toRect` is "Dikdörtgene çevir" (split / band) or "Dikdörtgen yap" (free). */
export function convertArea(op: ConvertOp, room: EditRoom, area: EditableArea, edge?: number): ConvertResult {
  if (op === 'toFree') return toFree(room, area);
  if (op === 'toSplit') return rectToSplit(room, area, edge);
  return area.polygon && !area.split && !area.bandSplit ? freeToRect(area) : splitToRect(room, area);
}

/** Which conversions an area offers (each still checked by the engine when pressed). */
export function convertOps(area: EditableArea): ConvertOp[] {
  if (area.split || area.bandSplit) return ['toFree', 'toRect'];
  if (area.polygon) return (area.holes?.length ?? 0) > 0 ? [] : ['toRect'];
  return ['toFree', 'toSplit'];
}

export type VertexResult = DragResult | DragMissing;
export const vertexOps = { deleteAreaVertex, insertVertexAtMidpoint, addHole };

/**
 * Per-area door lift (spec §6): for every area id in `ids` the openings below THAT area's floor get `sillHeight` = its floor
 * height and `height = min(height, ceiling - floor)`; an opening listed by two lifted areas takes the HIGHER floor. Returns the
 * input list itself when nothing changes.
 */
export function liftOpeningsForAreas(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'> & { openings: RoomOpening[]; raisedAreas: RaisedArea[] },
  ids: ReadonlySet<string>,
): { openings: RoomOpening[]; changed: boolean } {
  const target = new Map<string, number>();
  for (const area of room.raisedAreas) {
    if (!ids.has(area.id)) continue;
    for (const o of openingsBelowRaisedFloor({ ...room, raisedAreas: [area] })) {
      target.set(o.openingId, Math.max(target.get(o.openingId) ?? 0, o.floorHeight));
    }
  }
  if (target.size === 0) return { openings: room.openings, changed: false };
  return {
    changed: true,
    openings: room.openings.map((o) => {
      const floor = target.get(o.id);
      return floor === undefined ? o : { ...o, sillHeight: floor, height: Math.min(o.height, room.ceilingHeight - floor) };
    }),
  };
}

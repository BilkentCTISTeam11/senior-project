import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { MatchProposal } from './matchTypes';

/**
 * M9-4 P3 (spec section 5): the lights of the scan, counted in the web from what it already has. Pure. The detector finds marks, not every
 * light: it may find 5 of 24 ceiling spots, so these are counts and never a grid (the sheet says so and points to the light tool). Table
 * lamps are lane items of the surface section, not lights.
 */
export type LightClass = 'spot' | 'ceiling' | 'chandelier' | 'track' | 'sconce' | 'floor';

export const LIGHT_CLASSES: Readonly<Record<LightClass, readonly string[]>> = {
  spot: ['lighting.spotlight'],
  ceiling: ['lighting.ceiling'],
  chandelier: ['lighting.chandelier', 'lighting.pendant'],
  track: ['lighting.track'],
  sconce: ['lighting.wall_sconce'],
  floor: ['lighting.floor_lamp'],
};
const ORDER: readonly LightClass[] = ['spot', 'ceiling', 'chandelier', 'track', 'sconce', 'floor'];

export interface LightRow {
  cls: LightClass;
  /** Marks of this class in the scan (visible, from the detector). */
  scanned: number;
  /** Of those, the ones now replaced by an item the matcher proposed and the user placed (origin MATCH). */
  placed: number;
}

/** One row per class that has at least one mark. A member counts as placed only when it has a proposal entry and its replacement is a MATCH item. */
export function buildLightRows(
  room: Pick<RoomDocument, 'capturedObjects'>,
  proposal: Pick<MatchProposal, 'entries'> | null,
  scene: Pick<SceneDocument, 'items' | 'capturedEdits'>,
): LightRow[] {
  const proposed = new Set((proposal?.entries ?? []).map((e) => e.capturedId));
  const matchItems = new Set(scene.items.filter((i) => i.origin === 'MATCH').map((i) => i.id));
  const rows: LightRow[] = [];
  for (const cls of ORDER) {
    const members = room.capturedObjects.filter((o) => o.visible && o.source === 'DETECTOR' && LIGHT_CLASSES[cls].includes(o.category));
    if (members.length === 0) continue;
    const placed = members.filter((o) => {
      const replacedBy = scene.capturedEdits?.find((e) => e.capturedId === o.id)?.replacedByItemId;
      return proposed.has(o.id) && !!replacedBy && matchItems.has(replacedBy);
    }).length;
    rows.push({ cls, scanned: members.length, placed });
  }
  return rows;
}

/** The ceiling-type classes: only these can stand in for the default ceiling spots (a floor lamp or a wall sconce does not light the room the same way). */
const CEILING_CLASSES: readonly LightClass[] = ['spot', 'ceiling', 'chandelier', 'track'];

/** The scan's ceiling-type lights and how many of them were placed: "Varsayılan spotları kaldır" is offered only when `placed` is above 0 (and default spots stand). */
export function ceilingLightCounts(rows: readonly LightRow[]): { scanned: number; placed: number } {
  const ceiling = rows.filter((r) => CEILING_CLASSES.includes(r.cls));
  return { scanned: ceiling.reduce((n, r) => n + r.scanned, 0), placed: ceiling.reduce((n, r) => n + r.placed, 0) };
}

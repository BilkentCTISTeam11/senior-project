import { CURTAIN_RAIL_STANDOFF, railAt, railForWindow, windowRailSpan } from '../curtainRails';
import { wallsOf } from '../polygon';
import type { LayoutRelations } from './relations';
import type { LayoutInput } from './types';

/* AI-14 F10c curtain strips (moved out of `scoring.ts` by AI-19 H so `effective.ts` can read them without an import cycle). */

/** AI-14 F10c: the minimum depth of a curtain strip in front of its wall (metres). */
export const CURTAIN_STRIP_M = 0.15;

export interface CurtainStrip { wallIndex: number; start: number; end: number; reach: number }

const stripCache = new WeakMap<LayoutRelations, WeakMap<LayoutInput, CurtainStrip[]>>();

/**
 * AI-14 F10c: the floor strips curtains of this solve will hang over: one per window that carries an `onWindow` relation (only
 * those: a sofa under a window without a curtain is not penalised). Along the wall the window's rail span (existing rail, else
 * `railForWindow`) widened to the curtain's own width when it hangs centred; into the room `CURTAIN_STRIP_M`, or the curtain's
 * real reach (rail standoff plus half its depth) when that is deeper. Pure (cached per relations and input object; neither is mutated during a solve).
 */
export function curtainStrips(input: LayoutInput, relations: LayoutRelations): CurtainStrip[] {
  const byInput = stripCache.get(relations) ?? new WeakMap<LayoutInput, CurtainStrip[]>();
  stripCache.set(relations, byInput);
  const cached = byInput.get(input);
  if (cached) return cached;
  const walls = wallsOf(input.room.floorPolygon);
  const strips: CurtainStrip[] = [];
  for (const relation of relations.items) {
    if (relation.onWindow === undefined) continue;
    const opening = input.room.openings.find((o) => o.id === relation.onWindow && o.type === 'WINDOW');
    const wall = opening && walls[opening.wallIndex];
    if (!opening || !wall) continue;
    const centre = opening.offset + opening.width / 2;
    const rail = railAt(input.scene.curtainRails, wall.index, centre) ?? railForWindow(opening, wall, input.room.ceilingHeight, 'strip');
    const span = windowRailSpan(rail, opening);
    const request = input.requests.find((r) => r.itemId === relation.item);
    const dims = request && input.products.get(request.productId);
    const centred = (relation.onWindowAlign ?? 'centre') === 'centre';
    const half = dims && centred ? dims.width / 2 : 0;
    strips.push({
      wallIndex: wall.index,
      start: Math.min(span.start, centre - half),
      end: Math.max(span.end, centre + half),
      reach: Math.max(CURTAIN_STRIP_M, CURTAIN_RAIL_STANDOFF + (dims ? dims.depth / 2 : 0)),
    });
  }
  byInput.set(input, strips);
  return strips;
}

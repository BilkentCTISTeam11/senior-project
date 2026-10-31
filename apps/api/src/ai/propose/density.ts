import { layoutDensityEstimate, type ProductDims } from '@keyif/scene-engine';
import type { AnchorType, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { Brief } from './stages/brief';

/**
 * AI-07 E9e (spec 5 E9e, reviews R10, R11 and architect re-read 6): the density cap. Before A5 (where E6c drops curtains beyond a
 * window's capacity), the pre-solve floor density of the room (`layoutDensityEstimate`: the union of fixed and captured floor
 * footprints plus every requested non-rug FLOOR footprint, chairs seated at a table left out, over free floor) is compared with a
 * per-room-type cap calibrated on the replay corpus (`AI-07-E9e-replay.md`; at most 2% of core cells drop an instance). Above
 * the cap, the lowest-ranked droppable items leave the proposal as honest `ROOM_FULL` until the estimate is at or below the cap.
 * A5 never sees them, so no relation can reference a dropped instance. Pure and deterministic.
 */

/**
 * Calibrated cap (owner decision 1, 2026-10-31; `AI-07-E9e-replay.md`): on the `e9c0` corpus 7 of 432 core cells are above 0.65
 * and 6 of them drop an instance (1.4%; the seventh has only must-haves); at 0.60 12 would (2.8%), above the 2% gate. The ordinary rooms of every room type stay below it (bedroom core
 * p98 0.62, living p95 0.48), so no room type needs its own value; a type listed here would override `DEFAULT`.
 */
export const DENSITY_CAPS: Readonly<Partial<Record<NonNullable<Brief['roomType']>, number>> & { DEFAULT: number }> = Object.freeze({
  DEFAULT: 0.65,
});

export const densityCapFor = (roomType: Brief['roomType'] | null | undefined): number =>
  (roomType ? DENSITY_CAPS[roomType] : undefined) ?? DENSITY_CAPS.DEFAULT;

/** One object instance before A5. */
export interface DensityItem {
  id: string;
  productId: string;
  /** The anchor the instance is requested with (its product's primary anchor, or a moved item's own). */
  anchor: AnchorType;
  /** Its slot's priority (higher is more important). */
  priority: number;
  /** 1-based instance number within its slot (a four-chair slot has instances 1-4). */
  instance: number;
  /** A must-have, pinned or moved instance: never dropped. */
  keep: boolean;
}

export interface DensityDrop {
  cap: number;
  /** Estimate before and after the drop. */
  before: number;
  after: number;
  /** Dropped instance ids, in drop order (a group anchor followed by the members dropped with it). */
  dropped: string[];
}

const lexical = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The drop (spec 5 E9e.2-3): units are ranked by slot priority (lowest first), then the later instance of a multi-count slot,
 * then the larger footprint, then id; must-have, pinned and moved instances are never dropped. Group-aware (kind tables only, no
 * relations exist before A5): a group member that takes floor (a second armchair, a coffee table, a nightstand) is a unit of its
 * own and always goes before its anchor; an anchor can go only once none of its remaining members takes floor and none is kept,
 * and then takes its remaining members (tucked chairs, a rug, a pendant) with it, so no member is left without its anchor. Items
 * that take no floor (a rug, a wall or ceiling item, a tucked chair) are never dropped on their own.
 *
 * Review fixes: nothing is dropped when the cap cannot be reached at all; after the cap is reached, units not needed for it come
 * back in reverse drop order (a member only with its anchor). The cap (0.65) is on the scale of this pre-solve estimate, not
 * of the post-solve `densityRatio` (see `layoutDensityEstimate`).
 */
export function densityDrops(
  room: RoomDocument,
  scene: SceneDocument,
  products: ReadonlyMap<string, ProductDims>,
  items: readonly DensityItem[],
  cap: number,
): DensityDrop {
  const estimate = layoutDensityEstimate(room, scene, products, items);
  const before = estimate.ratio;
  if (!(estimate.freeM2 > 0) || before <= cap) return { cap, before, after: before, dropped: [] };
  const byId = new Map(items.map((i) => [i.id, i]));
  const area = (id: string) => estimate.areas.get(id) ?? 0;
  const membersOf = new Map<string, string[]>();
  for (const g of estimate.groups) {
    if (!byId.has(g.anchor)) continue;
    membersOf.set(g.anchor, g.members.map((m) => m.id).filter((id) => byId.has(id)));
  }
  const anchorOf = new Map<string, string>();
  for (const [anchor, members] of membersOf) for (const m of members) anchorOf.set(m, anchor);
  const left = new Set(items.map((i) => i.id));
  const units: { unit: string[]; gain: number }[] = [];
  let used = estimate.fixedM2 + [...estimate.areas.values()].reduce((a, b) => a + b, 0);
  const ratio = () => used / estimate.freeM2;
  while (ratio() > cap) {
    let best: { unit: string[]; gain: number; head: DensityItem } | null = null;
    for (const id of [...left].sort(lexical)) {
      const head = byId.get(id)!;
      if (head.keep) continue;
      let unit = [id];
      const members = membersOf.get(id)?.filter((m) => left.has(m));
      if (members) {
        if (members.some((m) => byId.get(m)!.keep || area(m) > 0)) continue;
        unit = [id, ...members];
      }
      const gain = unit.reduce((n, m) => n + area(m), 0);
      if (!(gain > 0)) continue;
      const better = !best
        || head.priority - best.head.priority < 0
        || (head.priority === best.head.priority && (head.instance > best.head.instance
          || (head.instance === best.head.instance && (gain > best.gain + 1e-12
            || (Math.abs(gain - best.gain) <= 1e-12 && lexical(id, best.head.id) < 0)))));
      if (better) best = { unit, gain, head };
    }
    if (!best) break;
    for (const m of best.unit) left.delete(m);
    units.push({ unit: best.unit, gain: best.gain });
    used -= best.gain;
  }
  // Review finding 1: when even every droppable unit cannot bring the room to the cap (its must-haves or its existing furniture
  // alone are above it), nothing is dropped: the drop would only cost items and gain no room. The solver's NO_FIT / walkway
  // rules decide, and a proposal never ends NOTHING_PLACED because of the cap.
  if (ratio() > cap + 1e-12) return { cap, before, after: before, dropped: [] };
  // Review finding 2 (give-back): the ranking stays, but a unit that is not needed to stay at the cap comes back, in reverse
  // drop order. A member unit comes back only when its anchor is not dropped (an anchor is dropped after its members, so
  // reverse order considers the anchor first).
  const out = new Set(units.flatMap((u) => u.unit));
  for (let k = units.length - 1; k >= 0; k--) {
    const { unit, gain } = units[k]!;
    const anchor = anchorOf.get(unit[0]!);
    if (anchor !== undefined && out.has(anchor)) continue;
    if ((used + gain) / estimate.freeM2 > cap + 1e-12) continue;
    used += gain;
    for (const m of unit) out.delete(m);
  }
  const dropped = units.flatMap((u) => u.unit).filter((id) => out.has(id));
  return { cap, before, after: ratio(), dropped };
}

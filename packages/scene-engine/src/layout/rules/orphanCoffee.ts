import { footprintCorners } from '../../geometry';
import { itemDims } from '../../itemDims';
import { footprintOf } from '../../validation';
import { hasSeat, laneAt, orphanCandidate, orphanRoomTypeOk, ORPHAN_ROOM_TYPES, tvAxisOf, tvReferenceOf, type OrphanSized } from '../orphanCoffee';
import type { RuleContext, RuleSpec } from './types';

/*
 * AI-31 C1: `seating.orphanCoffee`, the report side of the coffee table post-pass (`../orphanCoffee.ts`). A room with a TV but no
 * seat keeps its coffee table on the TV axis, between the screen and the first foreign footprint (the dining group). Shadow by default:
 * the rule only reports; the pipeline runs the post-pass when the rule's mode is `active`.
 */

/** Passing offset from the TV axis (m). */
export const ORPHAN_AXIS_PASS_M = 0.3;

export interface OrphanCoffeeMetrics extends Record<string, number> {
  /** Lateral distance of the coffee table's centre from the TV axis (m). */
  axisOffsetM: number;
  /** 1 when the table's centre lies in front of the TV and before the first foreign footprint in its lane. */
  betweenTvAndForeign: 0 | 1;
}

const sizedOf = (ctx: RuleContext): OrphanSized[] => ctx.caches.get('orphanCoffee.sized', () => ctx.items.flatMap((item) => {
  const dims = itemDims(item, ctx.input.products);
  if (!dims) return [];
  return [{ item, slug: dims.categorySlug ?? '', dims, corners: footprintCorners(footprintOf(item, dims, ctx.input.room.floorPolygon)) }];
}));

export function measureOrphanCoffee(ctx: RuleContext): OrphanCoffeeMetrics | null {
  if (!orphanRoomTypeOk(ctx.input.context?.roomType)) return null;
  const sized = sizedOf(ctx);
  if (hasSeat(sized)) return null;
  const ref = tvReferenceOf(sized);
  // The same guard as the pass (`movableCoffee`). The final layout carries no request, so it is judged on scene facts: every
  // floor sehpa without a child that is not MANUAL (a MANUAL one the user moved this request is movable for the pass only).
  const table = orphanCandidate({ items: ctx.items }, sized, null, false);
  if (!ref || !table) return null;
  const poly = ctx.input.room.floorPolygon;
  const axis = tvAxisOf(ref, poly);
  const rel: [number, number] = [table.item.position.x - axis.origin[0], table.item.position.z - axis.origin[1]];
  const t = rel[0] * axis.n[0] + rel[1] * axis.n[1], lateral = rel[0] * axis.d[0] + rel[1] * axis.d[1];
  const long = Math.max(table.dims.width, table.dims.depth);
  const ignore = new Set([table.item.id, ref.item.id, ...ctx.items.filter((i) => i.parentItemId === ref.item.id || i.parentItemId === table.item.id).map((i) => i.id)]);
  const lane = laneAt(sized, axis, ref.item.anchor === 'WALL', ignore, long / 2, lateral, table.dims.height, poly);
  return { axisOffsetM: Math.round(Math.abs(lateral) * 1000) / 1000, betweenTvAndForeign: t > lane.front && t < lane.nearestForeign ? 1 : 0 };
}

export const orphanCoffeeRule: RuleSpec<OrphanCoffeeMetrics> = {
  id: 'seating.orphanCoffee',
  rooms: ORPHAN_ROOM_TYPES,
  needs: [],
  measure: measureOrphanCoffee,
  cost: (m) => (m.axisOffsetM <= ORPHAN_AXIS_PASS_M + 1e-9 && m.betweenTvAndForeign === 1 ? 0 : 1 + m.axisOffsetM),
  weight: 1,
  defaultMode: 'active',
  source: 'AI-31 C1 (coffee table between the TV and the dining group; owner rating round 2026-11-24, s31-3)',
  explain: (m, locale) => {
    const off = m.axisOffsetM.toFixed(2), between = m.betweenTvAndForeign === 1;
    if (m.axisOffsetM <= ORPHAN_AXIS_PASS_M + 1e-9 && between) {
      return locale === 'tr' ? 'Sehpa televizyonun önünde, ekran ile yemek grubunun arasında duruyor.' : 'The coffee table stands in front of the TV, between the screen and the dining group.';
    }
    if (locale === 'tr') return `Sehpa televizyon ekseninden ${off} m kaçık${between ? '' : ' ve ekran ile yemek grubunun arasında değil'}.`;
    return `The coffee table is ${off} m off the TV axis${between ? '' : ' and not between the screen and the dining group'}.`;
  },
};

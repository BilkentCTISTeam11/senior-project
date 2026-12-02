import type { PlacedItem } from '@keyif/scene-schema';
import { placedItemRotationY } from '../../geometry';
import { itemDims } from '../../itemDims';
import { DESIGN_STANDARDS as DS } from '../designStandards';
import { POPULATIONS } from '../graph/registry';
import type { RuleContext, RuleSpec } from './types';
import { tvScreenOf } from './tv';

/*
 * AI-31 C5 (spec docs/tasks/ai/AI-31-C4-C5-spec.md): `seating.allSeatsView`. Every seat of a TV group should see the screen within about 30
 * degrees, not only the best seat and the viewer (the generator's `tvAngle` charges those two and, per seat, only beyond 60 degrees). The angle
 * is the generator's `errs[]` one: from the seat centre to the screen's front-plane centre against the seat's facing. The same term feeds the
 * generator's `costs.seatView` (only with `designRules.allSeatsView`), through `seatViewCost` below.
 */

/** Same list as the seating generator's seat detection. */
/** Seats with a facing (the generator's seat list without `puf` / `armut-koltuk`, which have none). */
const SEAT_SLUGS = POPULATIONS.livingSeat4; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)
/** A seat belongs to the TV group only in front of the screen, within this distance (m), and turned at most this far away (deg):
 *  a reading chair facing the window or a second group elsewhere is not judged. */
const GROUP_MAX_DIST_M = 4.5, GROUP_MAX_ERR_DEG = 90;
/** A seat within this angle (deg) sees the screen comfortably: no cost. */
export const SEAT_VIEW_FREE_DEG = DS.tvViewing.angleDeg.floor;
/** The term saturates here (deg); above it the generator's own per-seat steps (0.4 beyond 60, 2.5 beyond 100) take over. */
export const SEAT_VIEW_CAP_DEG = DS.tvViewing.angleDeg.conversationFloor;
/** Points per degree between 30 and 60: at most 0.9 per seat. */
export const SEAT_VIEW_COST_PER_DEG = 0.03;

/** The cost of one seat at a view error (deg). The generator and the rule both call this, so they agree. */
export const seatViewCost = (errDeg: number): number => SEAT_VIEW_COST_PER_DEG * Math.max(0, Math.min(errDeg, SEAT_VIEW_CAP_DEG) - SEAT_VIEW_FREE_DEG);

export interface AllSeatsViewMetrics extends Record<string, number> {
  seatCount: number;
  /** The largest view error over the seats, degrees. */
  worstSeatDeg: number;
  /** Sum over the seats of the capped excess over 30 deg (degrees); the cost is 0.03 times this. */
  excessDeg: number;
  /** The worst seat is a sofa (1) or another seat (0), for the explain text. */
  worstIsSofa: 0 | 1;
}

export function measureAllSeatsView(ctx: RuleContext): AllSeatsViewMetrics | null {
  if (ctx.input.context?.seatingIntent === 'conversation') return null;
  const screen = tvScreenOf(ctx);
  if (!screen) return null;
  const poly = ctx.input.room.floorPolygon;
  const seats = ctx.items.flatMap((item: PlacedItem) => {
    const d = itemDims(item, ctx.input.products);
    return d && item.anchor === 'FLOOR' && SEAT_SLUGS.includes(d.categorySlug ?? '') ? [{ item, slug: d.categorySlug ?? '' }] : [];
  });
  if (seats.length === 0) return null;
  let worst = -1, worstIsSofa: 0 | 1 = 0, excess = 0, counted = 0;
  for (const s of seats) {
    const rot = placedItemRotationY(s.item, poly);
    const dx = screen.centre[0] - s.item.position.x, dz = screen.centre[1] - s.item.position.z, len = Math.hypot(dx, dz) || 1;
    // The generator's `toFocal`: the angle between the seat's facing and the direction to the screen centre.
    const err = Math.acos(Math.max(-1, Math.min(1, (Math.sin(rot) * dx + Math.cos(rot) * dz) / len))) * 180 / Math.PI;
    const inFront = -(screen.normal[0] * dx + screen.normal[1] * dz) > 0.05;
    if (!inFront || len > GROUP_MAX_DIST_M || err > GROUP_MAX_ERR_DEG + 1e-9) continue;
    counted++;
    excess += Math.max(0, Math.min(err, SEAT_VIEW_CAP_DEG) - SEAT_VIEW_FREE_DEG);
    if (err > worst + 1e-9) { worst = err; worstIsSofa = s.slug === 'kanepe' || s.slug === 'moduler-kanepe' ? 1 : 0; }
  }
  if (counted === 0) return null;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return { seatCount: counted, worstSeatDeg: r3(worst), excessDeg: r3(excess), worstIsSofa };
}

export const allSeatsViewRule: RuleSpec<AllSeatsViewMetrics> = {
  id: 'seating.allSeatsView',
  rooms: ['ANY'],
  needs: ['tv'],
  measure: measureAllSeatsView,
  cost: (m) => SEAT_VIEW_COST_PER_DEG * m.excessDeg,
  weight: 1,
  defaultMode: 'active',
  source: 'AI-31 C5 (every seat sees the TV within 30 deg; owner rating a-capture-8)',
  explain: (m, locale) => {
    const deg = Math.round(m.worstSeatDeg);
    if (m.excessDeg <= 1e-9) return locale === 'tr' ? 'Her koltuk ekrana 30° içinde bakıyor.' : 'Every seat views the screen within 30°.';
    if (locale === 'tr') return `${m.worstIsSofa ? 'Kanepe' : 'Koltuk'} ekrana ${deg}° açıyla bakıyor; 30° içi rahattır.`;
    return `The ${m.worstIsSofa ? 'sofa' : 'armchair'} views the screen at ${deg}°; within 30° is comfortable.`;
  },
};

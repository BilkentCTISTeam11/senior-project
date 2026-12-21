import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { footprintCorners, placedItemRotationY, polygonDistance } from '../../geometry';
import { itemDims } from '../../itemDims';
import { DESIGN_STANDARDS as DS } from '../designStandards';
import { POPULATION_SETS, POPULATIONS } from '../graph/registry';
import type { RuleContext, RuleSpec } from './types';

/*
 * AI-31 C2b (spec docs/tasks/ai/AI-31-C-rules-spec.md): `seating.rugCoversSeats`, a report-only rule. It looks at the FINAL scene, independent
 * of the generator: does the rug under a seating group carry the front legs of every seat? The cost is never fed back into placement
 * (the generator's own rug terms are untouched; C2a is a separate, flagged change). C2a added `rugOversizeM` (the generator's oversize rule, reported only).
 * AI-32 B1 (owner decision 2026-11-30): the oversize cap follows the generator, at most `DESIGN_STANDARDS.rug.pastGroupPerSideM` (0.5 m) past
 * the group on each side: group span + 2 x 0.5 per axis (was a stale + 0.3 m in total), and `rugOverhangM` reports a side reaching further.
 */

/** The seating generator's seat list: AI-33 B2 role registry population (graph/registry.ts, a leaf; parity in roles.parity.test.ts). */
const SEAT_SLUGS = POPULATIONS.seatingAll;
// B2 kept (not a registry population): only a hali is the group rug here; the floorCovering population also holds kilim and paspas.
const RUG_SLUG = 'hali';
/** AI-33 B2: the coffee-table population (was `COFFEE_SLUG = 'sehpa'`). */
const COFFEE_TABLES = POPULATION_SETS.coffee;
/** A rug belongs to the group when its footprint is within this distance of the seats' footprint union. */
export const RUG_NEAR_M = 0.5;
/** The generator's front-leg points (seatingArchetypes `scoreGroup`): lateral +-0.35 w, d/2 - 0.1 forward. */
export const FRONT_LEG_LATERAL = DS.rug.frontLegLateral;
export const FRONT_LEG_INSET_M = DS.rug.frontLegInsetM;
/** Margin around the leg bounding box in the advised size, and the size grid. */
export const ADVISED_MARGIN_M = DS.rug.advisedMarginM;
const SIZE_STEP_M = 0.1;
/** Cost per uncovered front leg (the generator's own `rug` term). */
export const UNCOVERED_LEG_COST = 0.35;
/** The generator's rule (seatingArchetypes `RUG_PAST_GROUP_M`): a rug reaches at most this past the group on a side. */
export const RUG_PAST_SIDE_M = DS.rug.pastGroupPerSideM;
/** So a rug is never larger than the group footprint + this per axis. */
export const OVERSIZE_M = 2 * RUG_PAST_SIDE_M;
const EPS = 1e-6;

export interface RugCoversSeatsMetrics extends Record<string, number> {
  seatCount: number;
  legCount: number;
  uncoveredLegs: number;
  /** Smallest shortfall of the rug against the leg bounding box over its two turns; 0 when the rug is large enough. */
  rugUndersizeM: number;
  /**
   * AI-31 C2a: how far the rug exceeds the group footprint + 2 x 0.5 m (the generator's oversize rule); per turn the larger overshoot of the two axes,
   * the smaller of the two turns; 0 when the rug fits.
   */
  rugOversizeM: number;
  /** AI-32 B1: how far the rug, as it lies, reaches more than 0.5 m past the group footprint on its worst side; 0 when within. */
  rugOverhangM: number;
  /** The rug size that fits the group (footprint + 2 x 0.5 m rounded down to 0.1 m), long side first. */
  fitLongM: number;
  fitShortM: number;
  /** Rug size that fits the group AND carries the legs, long side first; only when the rug is oversize on one axis and undersize on the other (else 0). */
  carryLongM: number;
  carryShortM: number;
  rugLongM: number;
  rugShortM: number;
  /** Advised rug size, long side first (0 when no advice is needed). */
  advisedLongM: number;
  advisedShortM: number;
}

interface Sized { item: PlacedItem; width: number; depth: number; slug: string }

const sizedOf = (ctx: RuleContext): Sized[] => ctx.caches.get('rugCoversSeats.sized', () => ctx.items.flatMap((item) => {
  const d = itemDims(item, ctx.input.products);
  return d ? [{ item, width: d.width, depth: d.depth, slug: d.categorySlug ?? '' }] : [];
}));

const cornersOf = (s: Sized, ctx: RuleContext): Vec2[] => footprintCorners({
  cx: s.item.position.x, cz: s.item.position.z, width: s.width, depth: s.depth, rotationY: placedItemRotationY(s.item, ctx.input.room.floorPolygon),
});

const nearestDistance = (corners: readonly Vec2[], others: readonly (readonly Vec2[])[]) => Math.min(...others.map((o) => polygonDistance(corners, o)));
const ceilToStep = (v: number) => Math.ceil(v / SIZE_STEP_M - 1e-9) * SIZE_STEP_M;
const floorToStep = (v: number) => Math.floor(v / SIZE_STEP_M + 1e-9) * SIZE_STEP_M;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The seats of a rug's group: the seats within `RUG_NEAR_M` of the rug, plus (transitively) every seat within that distance of a seat
 * already in the group. A seat elsewhere in the room (another seating area) is not part of it.
 */
function groupSeatsOf(rugShape: readonly Vec2[], seats: readonly Sized[], shapes: readonly (readonly Vec2[])[]): Sized[] {
  const inGroup = new Set<number>();
  seats.forEach((_, i) => { if (polygonDistance(rugShape, shapes[i]!) <= RUG_NEAR_M + EPS) inGroup.add(i); });
  for (let grew = inGroup.size > 0; grew;) {
    grew = false;
    seats.forEach((_, i) => {
      if (inGroup.has(i)) return;
      for (const j of inGroup) if (polygonDistance(shapes[i]!, shapes[j]!) <= RUG_NEAR_M + EPS) { inGroup.add(i); grew = true; break; }
    });
  }
  return seats.filter((_, i) => inGroup.has(i));
}

/**
 * The rug measure for a final layout; `null` when there is no seat or no rug next to a seat. With several rugs near seats the one whose
 * group holds the most seats is judged (ties: the lowest rug id).
 */
export function measureRugCoversSeats(ctx: RuleContext): RugCoversSeatsMetrics | null {
  const all = sizedOf(ctx);
  const allSeats = all.filter((s) => s.item.anchor === 'FLOOR' && SEAT_SLUGS.includes(s.slug));
  if (allSeats.length === 0) return null;
  const allShapes = allSeats.map((s) => cornersOf(s, ctx));
  const candidates = all.filter((s) => s.slug === RUG_SLUG)
    .map((rug) => ({ rug, seats: groupSeatsOf(cornersOf(rug, ctx), allSeats, allShapes) }))
    .filter((c) => c.seats.length > 0)
    .sort((a, b) => b.seats.length - a.seats.length || (a.rug.item.id < b.rug.item.id ? -1 : a.rug.item.id > b.rug.item.id ? 1 : 0));
  const pick = candidates[0];
  if (!pick) return null;
  const { rug, seats } = pick;
  const seatShapes = seats.map((s) => cornersOf(s, ctx));
  const poly = ctx.input.room.floorPolygon;
  const rr = placedItemRotationY(rug.item, poly), rc = Math.cos(rr), rs = Math.sin(rr);
  // World point -> rug frame (local x along the rug width, local z along its depth, as `footprintCorners`).
  const toRug = (p: Vec2): Vec2 => { const dx = p[0] - rug.item.position.x, dz = p[1] - rug.item.position.z; return [dx * rc - dz * rs, dx * rs + dz * rc]; };

  const legs: Vec2[] = [];
  for (const s of seats) {
    const rot = placedItemRotationY(s.item, poly), fx = Math.sin(rot), fz = Math.cos(rot);
    const along = s.depth / 2 - FRONT_LEG_INSET_M;
    for (const arm of [-FRONT_LEG_LATERAL, FRONT_LEG_LATERAL]) {
      const side = arm * s.width;
      legs.push(toRug([s.item.position.x + fx * along - fz * side, s.item.position.z + fz * along + fx * side]));
    }
  }
  const hx = rug.width / 2, hz = rug.depth / 2;
  const uncoveredLegs = legs.filter(([x, z]) => Math.abs(x) > hx + 1e-9 || Math.abs(z) > hz + 1e-9).length;

  // Leg bounding box in the rug's own frame; the rug may be turned a quarter, so the better of the two fits counts.
  const xs = legs.map((l) => l[0]), zs = legs.map((l) => l[1]);
  const Lx = Math.max(...xs) - Math.min(...xs), Lz = Math.max(...zs) - Math.min(...zs);
  const shortfall = (rx: number, rz: number) => Math.max(0, Lx - rx, Lz - rz);
  const asIs = shortfall(rug.width, rug.depth), turned = shortfall(rug.depth, rug.width);
  const undersize = Math.min(asIs, turned);

  // The group footprint (the group's seats and the coffee table next to them) in the rug frame, for the generator's oversize cap (<= footprint + 2 x 0.5).
  const group = [...seatShapes, ...all.filter((s) => COFFEE_TABLES.has(s.slug)).map((s) => cornersOf(s, ctx)).filter((c) => nearestDistance(c, seatShapes) <= RUG_NEAR_M + EPS)]
    .flatMap((c) => c.map(toRug));
  const span = (axis: 0 | 1) => Math.max(...group.map((p) => p[axis])) - Math.min(...group.map((p) => p[axis]));
  // C2a: the oversize overshoot per turn (the rug may be turned a quarter, as for the undersize), the smaller one counts.
  const overshoot = (rx: number, rz: number) => Math.max(0, rx - (span(0) + OVERSIZE_M), rz - (span(1) + OVERSIZE_M));
  const oversize = Math.min(overshoot(rug.width, rug.depth), overshoot(rug.depth, rug.width));
  // B1: the generator's per-side limit (`rugWithinLimits`), for the rug as it lies: its edge past the group box on the worst side.
  const gx = group.map((p) => p[0]), gz = group.map((p) => p[1]);
  const reach = Math.max(Math.min(...gx) + hx, hx - Math.max(...gx), Math.min(...gz) + hz, hz - Math.max(...gz));
  const overhang = Math.max(0, reach - RUG_PAST_SIDE_M);
  // The advised fit only shrinks the axis that overshoots; an axis that already fits keeps the rug's size (never advise a longer rug).
  const [ox, oz] = overshoot(rug.depth, rug.width) < overshoot(rug.width, rug.depth) ? [rug.depth, rug.width] : [rug.width, rug.depth];
  const fits = (r: number, groupSpan: number) => r <= groupSpan + OVERSIZE_M + EPS;
  const fitOf = (r: number, groupSpan: number) => fits(r, groupSpan) ? r : Math.min(r, floorToStep(groupSpan + OVERSIZE_M));
  const fitX = fitOf(ox, span(0)), fitZ = fitOf(oz, span(1));
  // Only the axis that falls short grows (to the leg box + margin on the 0.1 m grid, capped by the group footprint + 2 x 0.5); the axis that fits keeps the rug's size.
  const advise = (current: number, len: number, groupSpan: number) =>
    len <= current + EPS ? current : Math.max(current, Math.min(ceilToStep(len + ADVISED_MARGIN_M), ceilToStep(groupSpan + OVERSIZE_M)));
  // Oversize on one axis and undersize on the other: one size that fixes both (the overshooting axis shrinks, the short one grows).
  let carryLongM = 0, carryShortM = 0;
  if (oversize > EPS && undersize > EPS) {
    const cx = fits(ox, span(0)) ? advise(ox, Lx, span(0)) : fitX, cz = fits(oz, span(1)) ? advise(oz, Lz, span(1)) : fitZ;
    carryLongM = round3(Math.max(cx, cz)); carryShortM = round3(Math.min(cx, cz));
  }

  let advisedLongM = 0, advisedShortM = 0;
  if (undersize > EPS) {
    const [rx, rz] = turned < asIs ? [rug.depth, rug.width] : [rug.width, rug.depth];
    const ax = advise(rx, Lx, span(0)), az = advise(rz, Lz, span(1));
    advisedLongM = round3(Math.max(ax, az)); advisedShortM = round3(Math.min(ax, az));
  }
  return {
    seatCount: seats.length, legCount: legs.length, uncoveredLegs, rugUndersizeM: round3(undersize), rugOversizeM: round3(oversize), rugOverhangM: round3(overhang),
    fitLongM: round3(Math.max(fitX, fitZ)), fitShortM: round3(Math.min(fitX, fitZ)), carryLongM, carryShortM,
    rugLongM: round3(Math.max(rug.width, rug.depth)), rugShortM: round3(Math.min(rug.width, rug.depth)), advisedLongM, advisedShortM,
  };
}

const fmt = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

export const rugCoversSeatsRule: RuleSpec<RugCoversSeatsMetrics> = {
  id: 'seating.rugCoversSeats',
  rooms: ['ANY'],
  needs: [],
  measure: measureRugCoversSeats,
  cost: (m) => UNCOVERED_LEG_COST * m.uncoveredLegs,
  weight: 1,
  defaultMode: 'shadow',
  source: 'AI-31 C2b (rug carries the front legs of every seat; owner rating round 2026-11-24)',
  explain: (m, locale) => {
    if (m.rugOversizeM > EPS && m.rugUndersizeM > EPS && m.carryLongM > 0) {
      return locale === 'tr'
        ? `Halı bu grup için bir yönde büyük, diğer yönde küçük; yaklaşık ${fmt(m.carryLongM)} x ${fmt(m.carryShortM)} m bir halı hem gruba uyar hem tüm ön ayakları taşır.`
        : `The rug is larger than this group on one side and too small on the other; a rug of about ${fmt(m.carryLongM)} x ${fmt(m.carryShortM)} m fits the group and carries all front legs.`;
    }
    if (m.rugOversizeM > EPS) {
      return locale === 'tr'
        ? `Halı bu grup için büyük; yaklaşık ${fmt(m.fitLongM)} x ${fmt(m.fitShortM)} m bir halı uygun.`
        : `The rug is larger than this group; a rug of about ${fmt(m.fitLongM)} x ${fmt(m.fitShortM)} m fits it.`;
    }
    if (m.uncoveredLegs > 0 && m.rugUndersizeM > EPS) {
      return locale === 'tr'
        ? `Halı bu grup için küçük; yaklaşık ${fmt(m.advisedLongM)} x ${fmt(m.advisedShortM)} m bir halı tüm ön ayakları taşırdı.`
        : `The rug is small for this group; a rug of about ${fmt(m.advisedLongM)} x ${fmt(m.advisedShortM)} m would carry all front legs.`;
    }
    if (m.uncoveredLegs > 0) return locale === 'tr' ? 'Halı tüm ön ayakları taşıyacak şekilde kaydırılabilir.' : 'The rug could be moved to carry all front legs.';
    if (m.rugOverhangM > EPS) {
      return locale === 'tr'
        ? 'Halı tüm ön ayakları taşıyor ama bir yanda gruptan 0.5 m\'den fazla taşıyor; gruba doğru kaydırılabilir.'
        : 'The rug carries all front legs but reaches more than 0.5 m past the group on one side; it could be moved toward the group.';
    }
    return locale === 'tr' ? 'Halı tüm ön ayakları taşıyor.' : 'The rug carries all front legs.';
  },
};

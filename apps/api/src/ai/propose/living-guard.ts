import { footprintCorners, footprintOf, itemDims, polygonDistance, type ProductDims } from '@keyif/scene-engine';
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';

/**
 * Never-worse guard for a rearrange of a TV living group next to a dining group (owner capture 013a8fe84f86bf93, 2026-11-30): the seating
 * plan fell back and the plain re-solve put the TV 5.8 m from the sofa behind the dining table, far worse than the input. A small designer
 * score of the living group (lower is better, points as in the generator: 1 a mild defect, >= 3 a clear one) compares the input with a
 * result; the pipeline keeps the input living group when the result scores worse by more than LIVING_GUARD_MARGIN.
 *
 *   distance   sofa front-edge centre to the TV unit front outside 1.8-3.5 m: 2 points per metre
 *   facing     sofa facing more than 30 deg off the TV: 3 points + 0.1 per degree beyond
 *   sightLine  a dining table or chair crosses the sofa-to-TV line: 5 points
 *   coffee     sofa front to coffee table gap outside 0.35-0.50 m: 4 points per metre; coffee centre off the sofa axis beyond 0.2 m: 2 per metre
 *
 * `undefined` when the layout has no sofa or no TV (nothing to compare: the guard does not apply).
 */
export const LIVING_GUARD_MARGIN = 0.5;
const SOFAS = ['kanepe', 'moduler-kanepe'];
const DINING = ['yemek-masasi', 'sandalye'];

export interface LivingScore { score: number; terms: Record<string, number>; metrics: Record<string, number> }

/** Segment p-q meets the convex polygon `poly` (inside or crossing an edge). */
export function segmentHitsConvex(p: Vec2, q: Vec2, poly: readonly Vec2[]): boolean {
  let area = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; area += a[0] * b[1] - b[0] * a[1]; }
  const sign = area >= 0 ? 1 : -1;
  let t0 = 0, t1 = 1;
  const d: Vec2 = [q[0] - p[0], q[1] - p[1]];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const n: Vec2 = [-(b[1] - a[1]) * sign, (b[0] - a[0]) * sign];
    const num = n[0] * (p[0] - a[0]) + n[1] * (p[1] - a[1]), den = n[0] * d[0] + n[1] * d[1];
    if (Math.abs(den) < 1e-12) { if (num < 0) return false; continue; }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/** The sofa (largest), TV unit (or TV) and coffee table of a layout with the sofa-to-TV line; undefined without a sofa or a TV. */
function livingGeometry(items: readonly PlacedItem[], products: ReadonlyMap<string, ProductDims>, polygon: readonly Vec2[]) {
  const slug = (i: PlacedItem) => itemDims(i, products)?.categorySlug ?? '';
  const floor = items.filter((i) => i.anchor === 'FLOOR' && !i.parentItemId);
  const sofa = floor.filter((i) => SOFAS.includes(slug(i)))
    .sort((a, b) => { const da = itemDims(a, products)!, db = itemDims(b, products)!; return db.width * db.depth - da.width * da.depth || (a.id < b.id ? -1 : 1); })[0];
  const unit = floor.find((i) => slug(i) === 'tv-unitesi') ?? items.find((i) => slug(i) === 'televizyon');
  if (!sofa || !unit) return undefined;
  const sd = itemDims(sofa, products)!, ud = itemDims(unit, products)!;
  const f: Vec2 = [Math.sin(sofa.rotationY), Math.cos(sofa.rotationY)];
  const front: Vec2 = [sofa.position.x + f[0] * sd.depth / 2, sofa.position.z + f[1] * sd.depth / 2];
  const screen: Vec2 = [unit.position.x + Math.sin(unit.rotationY) * ud.depth / 2, unit.position.z + Math.cos(unit.rotationY) * ud.depth / 2];
  const to: Vec2 = [screen[0] - front[0], screen[1] - front[1]];
  const distance = Math.hypot(to[0], to[1]);
  const offDeg = Math.acos(Math.max(-1, Math.min(1, (to[0] * f[0] + to[1] * f[1]) / (distance || 1)))) * 180 / Math.PI;
  const shape = (i: PlacedItem) => footprintCorners(footprintOf(i, itemDims(i, products)!, polygon as Vec2[]));
  const blocked = floor.some((i) => DINING.includes(slug(i)) && segmentHitsConvex(front, screen, shape(i)));
  const coffee = floor.find((i) => slug(i) === 'sehpa');
  return { sofa, f, front, to, distance, offDeg, shape, blocked, coffee };
}

export function livingDesignerScore(items: readonly PlacedItem[], products: ReadonlyMap<string, ProductDims>, polygon: readonly Vec2[]): LivingScore | undefined {
  const g = livingGeometry(items, products, polygon);
  if (!g) return undefined;
  const { sofa, f, distance, offDeg, shape, blocked, coffee } = g;
  const terms: Record<string, number> = {
    distance: 2 * (Math.max(0, 1.8 - distance) + Math.max(0, distance - 3.5)),
    facing: offDeg > 30 ? 3 + 0.1 * (offDeg - 30) : 0,
    sightLine: blocked ? 5 : 0,
    coffee: 0,
  };
  const metrics: Record<string, number> = { sofaTvM: distance, sofaTvOffDeg: offDeg };
  if (coffee) {
    const gap = polygonDistance(shape(sofa), shape(coffee));
    const rel: Vec2 = [coffee.position.x - sofa.position.x, coffee.position.z - sofa.position.z];
    const lateral = Math.abs(rel[0] * f[1] - rel[1] * f[0]);
    terms.coffee = 4 * (Math.max(0, 0.35 - gap) + Math.max(0, gap - 0.5)) + 2 * Math.max(0, lateral - 0.2);
    metrics.coffeeGapM = gap; metrics.coffeeLateralM = lateral;
  }
  return { score: Object.values(terms).reduce((a, b) => a + b, 0), terms, metrics };
}

/** True when `result` is worse for the living group than `input` by more than the margin (both scorable). */
export function livingResultWorse(input: LivingScore | undefined, result: LivingScore | undefined): boolean {
  return !!input && !!result && result.score > input.score + LIVING_GUARD_MARGIN + 1e-9;
}

/**
 * Absolute quality floor (owner run 0a300935adf86212, 2026-11-30): the relative guard above accepted a living group with the sofa facing the
 * window wall, the coffee table behind it and the TV at 90 deg, because the bad input scored even worse. A living group the pipeline commits
 * (solver-left or generated) must pass these designer checks on its own, whatever the input scored:
 *
 *   facing    sofa facing within 30 deg of the TV (sofa front-edge centre to the TV unit front)
 *   distance  sofa front-edge centre to the TV unit front 1.5-3.5 m
 *   sightLine no dining table or chair crosses the sofa-to-TV line
 *   coffee    (with a coffee table) sofa-to-coffee footprint gap 0.30-0.55 m, the coffee centre in front of the sofa front and short of the TV
 *
 * `undefined` without a sofa or a TV (nothing to check). `failures` names the failed checks.
 */
export const LIVING_FLOOR_LIMITS = { facingDeg: 30, distanceM: [1.5, 3.5], coffeeGapM: [0.3, 0.55] } as const;

export interface LivingFloor { pass: boolean; failures: string[]; metrics: Record<string, number> }

export function livingFloorCheck(items: readonly PlacedItem[], products: ReadonlyMap<string, ProductDims>, polygon: readonly Vec2[]): LivingFloor | undefined {
  const g = livingGeometry(items, products, polygon);
  if (!g) return undefined;
  const failures: string[] = [];
  const metrics: Record<string, number> = { sofaTvM: g.distance, sofaTvOffDeg: g.offDeg };
  if (g.offDeg > LIVING_FLOOR_LIMITS.facingDeg + 1e-6) failures.push('facing');
  if (g.distance < LIVING_FLOOR_LIMITS.distanceM[0] - 1e-6 || g.distance > LIVING_FLOOR_LIMITS.distanceM[1] + 1e-6) failures.push('distance');
  if (g.blocked) failures.push('sightLine');
  if (g.coffee) {
    const gap = polygonDistance(g.shape(g.sofa), g.shape(g.coffee));
    // Coffee centre along the sofa facing, measured from the sofa front edge; the TV screen along the same axis.
    const rel: Vec2 = [g.coffee.position.x - g.front[0], g.coffee.position.z - g.front[1]];
    const along = rel[0] * g.f[0] + rel[1] * g.f[1];
    const screenAlong = g.to[0] * g.f[0] + g.to[1] * g.f[1];
    metrics.coffeeGapM = gap; metrics.coffeeAlongM = along;
    if (gap < LIVING_FLOOR_LIMITS.coffeeGapM[0] - 1e-6 || gap > LIVING_FLOOR_LIMITS.coffeeGapM[1] + 1e-6 || along <= 0 || along >= screenAlong) failures.push('coffee');
  }
  return { pass: failures.length === 0, failures, metrics };
}

/**
 * Joint zoning (owner decision A, 2026-11-30): the dining group is part of the never-worse comparison when it moves together with the living
 * group. Points as above (lower is better):
 *
 *   chairFacing  a dining chair facing more than 30 deg off the table centre: 3 points each
 *   chairTucked  a dining chair further than 0.30 m from the table edge: 4 points per metre beyond, each
 *   zoneGap      living floor items (sofa, coffee table, TV unit, rug, ...) closer than 0.9 m to a dining table or chair: 2 points per metre short
 *
 * `undefined` without one dining table and at least one chair. `groupsDesignerScore` adds it to the living score.
 */
export const DINING_GUARD_ZONE_GAP_M = 0.9;
const LIVING_FLOOR = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk', 'sehpa', 'yan-sehpa', 'tv-unitesi', 'hali'];

export function diningGuardScore(items: readonly PlacedItem[], products: ReadonlyMap<string, ProductDims>, polygon: readonly Vec2[]): LivingScore | undefined {
  const slug = (i: PlacedItem) => itemDims(i, products)?.categorySlug ?? '';
  const floor = items.filter((i) => i.anchor === 'FLOOR' && !i.parentItemId);
  const tables = floor.filter((i) => slug(i) === 'yemek-masasi');
  const chairs = floor.filter((i) => slug(i) === 'sandalye');
  if (tables.length !== 1 || !chairs.length) return undefined;
  const table = tables[0]!;
  const shape = (i: PlacedItem) => footprintCorners(footprintOf(i, itemDims(i, products)!, polygon as Vec2[]));
  const tableShape = shape(table);
  let facing = 0, tucked = 0, worstFacingDeg = 0, worstTuckM = 0;
  for (const chair of chairs) {
    const f: Vec2 = [Math.sin(chair.rotationY), Math.cos(chair.rotationY)];
    const to: Vec2 = [table.position.x - chair.position.x, table.position.z - chair.position.z];
    const off = Math.acos(Math.max(-1, Math.min(1, (to[0] * f[0] + to[1] * f[1]) / (Math.hypot(to[0], to[1]) || 1)))) * 180 / Math.PI;
    worstFacingDeg = Math.max(worstFacingDeg, off);
    if (off > 30) facing += 3;
    const gap = polygonDistance(shape(chair), tableShape);
    worstTuckM = Math.max(worstTuckM, gap);
    tucked += 4 * Math.max(0, gap - 0.3);
  }
  const dining = [table, ...chairs].map(shape);
  const living = floor.filter((i) => LIVING_FLOOR.includes(slug(i))).map(shape);
  const zoneGapM = Math.min(Infinity, ...living.flatMap((a) => dining.map((b) => polygonDistance(a, b))));
  const terms = { chairFacing: facing, chairTucked: tucked, zoneGap: Number.isFinite(zoneGapM) ? 2 * Math.max(0, DINING_GUARD_ZONE_GAP_M - zoneGapM) : 0 };
  const metrics: Record<string, number> = { chairOffDegMax: worstFacingDeg, chairTableGapMaxM: worstTuckM, ...(Number.isFinite(zoneGapM) ? { zoneGapM } : {}) };
  return { score: terms.chairFacing + terms.chairTucked + terms.zoneGap, terms, metrics };
}

/** Living score plus dining score (each when present); `undefined` when neither applies. */
export function groupsDesignerScore(items: readonly PlacedItem[], products: ReadonlyMap<string, ProductDims>, polygon: readonly Vec2[]): LivingScore | undefined {
  const living = livingDesignerScore(items, products, polygon), dining = diningGuardScore(items, products, polygon);
  if (!living && !dining) return undefined;
  const prefixed = (s: LivingScore | undefined, p: string, key: 'terms' | 'metrics') => Object.fromEntries(Object.entries(s?.[key] ?? {}).map(([k, v]) => [`${p}${k}`, v]));
  return {
    score: (living?.score ?? 0) + (dining?.score ?? 0),
    terms: { ...prefixed(living, '', 'terms'), ...prefixed(dining, 'dining.', 'terms') },
    metrics: { ...prefixed(living, '', 'metrics'), ...prefixed(dining, 'dining.', 'metrics') },
  };
}

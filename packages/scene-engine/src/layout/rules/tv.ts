import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { placedItemRotationY } from '../../geometry';
import { itemDims } from '../../itemDims';
import { wallsOf, type WallSegment } from '../../polygon';
import { DESIGN_STANDARDS as DS } from '../designStandards';
import { POPULATIONS } from '../graph/registry';
import type { RuleContext, RuleSpec } from './types';

/*
 * AI-31 T4 (spec section 6): the TV rules. Pure geometry first (`screenGlare`), then thin adapters that read the final layout's items,
 * then the three RuleSpecs. Registration is the orchestrator's job (`registry.ts`); the seating generator calls `screenGlare`
 * directly from its focal-frame `Geom` (seatingArchetypes.ts, flag-gated), so nothing here depends on the generator (no import cycle).
 */

// ---- 6.1 reflection geometry ---------------------------------------------------------------------------------------------------

/** Samples per window; a sample is a point of the window opening on its wall plane. */
export const GLARE_SAMPLES = 5;
/** A sample closer than this to the screen plane (or behind it) cannot reflect toward the room. */
const GLARE_MIN_FRONT_M = 0.05;
/** The reflected ray may miss the screen edge by this much and still count (the glass is bigger than the image). */
const GLARE_EDGE_MARGIN_M = 0.1;
/** Cost per full glare fraction: 2.5 points when every window sample mirrors into the viewer's eyes. */
export const GLARE_COST_PER_FRACTION = 2.5;
/** From this rounded percentage the explain text also advises a blind or curtain. */
const GLARE_ADVICE_PCT = 20;

export interface GlareWindow { a: Vec2; b: Vec2; width: number }
export interface GlareInput {
  /** Screen centre in plan. */
  screenCentre: Vec2;
  /** Unit normal of the screen plane, pointing into the room (the way the screen faces). */
  wallNormal: Vec2;
  /** Unit direction along the screen plane. */
  wallDir: Vec2;
  /** Half the screen (TV) width. */
  halfWidth: number;
  /** The viewer's eye point in plan. */
  eye: Vec2;
  windows: readonly GlareWindow[];
}
export interface GlareResult {
  /** Width-weighted share of window samples whose mirror image lies behind the screen where the viewer's eye sees it. 0..1. */
  hitFraction: number;
  /** Windows that took part (not skipped: every window that has at least one sample in front of the screen plane). */
  windowsSeen: number;
}

const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];

/**
 * Section 6.1. K = 5 samples per window; sample P is skipped when (P - c).n <= 0.05 (it is on or behind the screen plane, so the
 * TV wall's own windows drop out); otherwise mirror P in the screen plane, intersect the ray eye -> P' with the screen line (it
 * must cross it between the eye and P', 0 < s < 1) and count a glare when the crossing lies within half the screen width + 10 cm of
 * the centre. Skipped samples stay in the window's width but add no glare. Curtains and occlusion are ignored (conservative).
 */
export function screenGlare(input: GlareInput): GlareResult {
  const { screenCentre: c, wallNormal: n, wallDir: t, halfWidth, eye: E, windows } = input;
  const eyeFront = dot([E[0] - c[0], E[1] - c[1]], n);
  let weight = 0, hit = 0, seen = 0;
  for (const w of windows) {
    if (!(w.width > 0)) continue;
    let considered = 0, hits = 0;
    for (let k = 0; k < GLARE_SAMPLES; k++) {
      const f = (k + 0.5) / GLARE_SAMPLES;
      const P: Vec2 = [w.a[0] + (w.b[0] - w.a[0]) * f, w.a[1] + (w.b[1] - w.a[1]) * f];
      const front = dot([P[0] - c[0], P[1] - c[1]], n);
      if (front <= GLARE_MIN_FRONT_M) continue;
      considered++;
      if (eyeFront <= 0) continue; // a viewer behind the screen plane cannot see the glass
      const Pm: Vec2 = [P[0] - 2 * front * n[0], P[1] - 2 * front * n[1]];
      const denom = dot([Pm[0] - E[0], Pm[1] - E[1]], n);
      if (denom >= 0) continue;
      const s = -eyeFront / denom;
      if (!(s > 0 && s < 1)) continue;
      const x = dot([E[0] + s * (Pm[0] - E[0]) - c[0], E[1] + s * (Pm[1] - E[1]) - c[1]], t);
      if (Math.abs(x) <= halfWidth + GLARE_EDGE_MARGIN_M) hits++;
    }
    if (considered === 0) continue;
    seen++;
    weight += w.width;
    hit += w.width * hits / GLARE_SAMPLES;
  }
  return { hitFraction: weight > 0 ? hit / weight : 0, windowsSeen: seen };
}

// ---- item adapters (final layout) ------------------------------------------------------------------------------------------------

// B2 kept (not a registry population): the TV and its unit are read separately (width / 1.5 for a unit), POPULATIONS.tvAny merges them.
const TV_SLUG = 'televizyon', UNIT_SLUG = 'tv-unitesi';
/** The seating generator's seat list: AI-33 B2 role registry populations (graph/registry.ts, a leaf; parity in roles.parity.test.ts). */
const SEAT_SLUGS = POPULATIONS.seatingAll;
const SOFA_SLUGS = POPULATIONS.sofa;

interface Sized { item: PlacedItem; slug: string; width: number; depth: number; height: number }

function sizedItems(ctx: RuleContext): Sized[] {
  return ctx.caches.get('tv.sized', () => ctx.items.flatMap((item) => {
    const d = itemDims(item, ctx.input.products);
    return d ? [{ item, slug: d.categorySlug ?? '', width: d.width, depth: d.depth, height: d.height }] : [];
  }));
}

export interface TvScreen {
  /** Screen centre in plan, on the screen's front plane. */
  centre: Vec2;
  normal: Vec2;
  dir: Vec2;
  halfWidth: number;
  /** Index of the room wall the TV stands on, when it stands within 0.6 m of one that faces the same way. */
  wallIndex: number | null;
}

/** The screen of the layout: the `televizyon` item, else the `tv-unitesi` (a screen of unit width / 1.5, as the generator's diagonal fallback). */
export function tvScreenOf(ctx: RuleContext): TvScreen | null {
  return ctx.caches.get('tv.screen', () => {
    const all = sizedItems(ctx);
    // Several screens: the lowest id wins, so the result never depends on scene item order.
    const byId = (slug: string) => all.filter((s) => s.slug === slug).sort((a, b) => (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))[0];
    const tv = byId(TV_SLUG) ?? byId(UNIT_SLUG);
    if (!tv) return null;
    const rot = placedItemRotationY(tv.item, ctx.input.room.floorPolygon);
    const normal: Vec2 = [Math.sin(rot), Math.cos(rot)];
    const dir: Vec2 = [normal[1], -normal[0]];
    const width = tv.slug === TV_SLUG ? tv.width : tv.width / 1.5;
    const centre: Vec2 = [tv.item.position.x + normal[0] * tv.depth / 2, tv.item.position.z + normal[1] * tv.depth / 2];
    const walls: WallSegment[] = ctx.caches.get('tv.walls', () => wallsOf(ctx.input.room.floorPolygon));
    let wallIndex: number | null = null, best = 0.6;
    for (const w of walls) {
      if (dot(w.inwardNormal, normal) < 0.99) continue;
      const gap = Math.abs(dot([tv.item.position.x - w.start[0], tv.item.position.z - w.start[1]], w.inwardNormal));
      if (gap < best) { best = gap; wallIndex = w.index; }
    }
    return { centre, normal, dir, halfWidth: width / 2, wallIndex };
  });
}

/**
 * The viewer: the generator's `mainView` (seatingArchetypes `scoreGroup`). The intended viewing seat is the "far-seat taste pick"
 * (the smaller sofa of a two-sofa U, else the largest seat) when it looks at the TV within 30 degrees; otherwise the seat with the
 * smallest angle error (the larger one on a tie). The eye is the front centre of that seat.
 */
export function mainSeatEye(ctx: RuleContext, screen: TvScreen): Vec2 | null {
  const poly = ctx.input.room.floorPolygon;
  const seats = sizedItems(ctx).filter((s) => SEAT_SLUGS.includes(s.slug))
    .map((s) => ({ ...s, area: s.width * s.depth }))
    .sort((a, b) => b.area - a.area || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0));
  if (seats.length === 0) return null;
  const errs = seats.map((s) => {
    const rot = placedItemRotationY(s.item, poly);
    const dx = screen.centre[0] - s.item.position.x, dz = screen.centre[1] - s.item.position.z, len = Math.hypot(dx, dz) || 1;
    return Math.acos(Math.max(-1, Math.min(1, (Math.sin(rot) * dx + Math.cos(rot) * dz) / len))) * 180 / Math.PI;
  });
  let best = 0;
  seats.forEach((s, i) => { if (errs[i]! < errs[best]! - 1e-9 || (Math.abs(errs[i]! - errs[best]!) <= 1e-9 && s.area > seats[best]!.area)) best = i; });
  const sofas = seats.filter((s) => SOFA_SLUGS.includes(s.slug));
  const preferred = seats.length === 3 && sofas.length === 2 ? sofas[1]! : seats[0]!;
  const prefIdx = seats.indexOf(preferred);
  const view = errs[prefIdx]! <= DS.tvViewing.angleDeg.floor + 1e-6 ? prefIdx : best;
  const ms = seats[view]!, rot = placedItemRotationY(ms.item, poly);
  return [ms.item.position.x + Math.sin(rot) * ms.depth / 2, ms.item.position.z + Math.cos(rot) * ms.depth / 2];
}

/** Windows of the room as plan segments on their wall plane, without those on the TV's wall (`focalWall` covers them). */
export function glareWindowsOf(ctx: RuleContext, screen: TvScreen): GlareWindow[] {
  const walls: WallSegment[] = ctx.caches.get('tv.walls', () => wallsOf(ctx.input.room.floorPolygon));
  return ctx.input.room.openings.flatMap((o): GlareWindow[] => {
    const wall = walls[o.wallIndex];
    if (o.type !== 'WINDOW' || !wall || o.wallIndex === screen.wallIndex) return [];
    return [{
      a: [wall.start[0] + wall.dir[0] * o.offset, wall.start[1] + wall.dir[1] * o.offset],
      b: [wall.start[0] + wall.dir[0] * (o.offset + o.width), wall.start[1] + wall.dir[1] * (o.offset + o.width)],
      width: o.width,
    }];
  });
}

// ---- rule specs --------------------------------------------------------------------------------------------------------------------

type GlareMetrics = { hitFraction: number; windowsSeen: number };

export const TV_SCREEN_GLARE: RuleSpec<GlareMetrics> = {
  id: 'tv.screenGlare',
  rooms: ['ANY'],
  needs: ['tv'],
  measure(ctx) {
    const screen = tvScreenOf(ctx);
    if (!screen) return null;
    const eye = mainSeatEye(ctx, screen);
    if (!eye) return null;
    return screenGlare({ screenCentre: screen.centre, wallNormal: screen.normal, wallDir: screen.dir, halfWidth: screen.halfWidth, eye, windows: glareWindowsOf(ctx, screen) });
  },
  cost: (m) => GLARE_COST_PER_FRACTION * m.hitFraction,
  weight: 1,
  defaultMode: 'active',
  source: 'AI-31 section 6.1 (reflection geometry; owner request)',
  explain: (m, locale) => {
    if (m.hitFraction <= 0) return locale === 'tr' ? 'Ekran, oturma yerinden bakınca pencere yansıması almıyor.' : 'No window reflects off the screen toward the main seat.';
    const pct = Math.round(m.hitFraction * 100);
    const base = locale === 'tr'
      ? `Pencere ışığı ${pct}% oranında ekrandan oturan kişinin gözüne yansıyor.`
      : `Window light reflects off the screen toward the main seat for ${pct}% of the window width.`;
    // C6: from 20 % (rounded, so 0.19999999999999998 counts) the layout cannot fix the glare; the advice is a curtain.
    return pct >= GLARE_ADVICE_PCT ? `${base} ${locale === 'tr' ? 'Pencereye stor veya perde önerilir.' : 'A blind or curtain on the window is advised.'}` : base;
  },
};

/** TV item standing on a `tv-unitesi` parent, else null (a wall TV or a free TV has no unit to measure against). */
function tvOnUnit(ctx: RuleContext): { tv: Sized; unit: Sized } | null {
  const all = sizedItems(ctx);
  for (const tv of all) {
    if (tv.slug !== TV_SLUG || !tv.item.parentItemId) continue;
    const unit = all.find((s) => s.item.id === tv.item.parentItemId && s.slug === UNIT_SLUG);
    if (unit) return { tv, unit };
  }
  return null;
}

/** Target screen-centre band above the floor (m). */
export const TV_CENTRE_BAND: readonly [number, number] = DS.tvViewing.screenCentreHeightM;
export const TV_CENTRE_HEIGHT: RuleSpec<{ centreM: number; outOfBandM: number }> = {
  id: 'tv.centreHeight',
  rooms: ['ANY'],
  needs: ['tv'],
  measure(ctx) {
    const pair = tvOnUnit(ctx);
    if (!pair) return null;
    const centreM = pair.unit.height + pair.tv.height / 2;
    return { centreM, outOfBandM: Math.max(0, TV_CENTRE_BAND[0] - centreM, centreM - TV_CENTRE_BAND[1]) };
  },
  cost: (m) => m.outOfBandM * 5,
  weight: 1,
  defaultMode: 'shadow',
  source: 'AI-31 section 6.2 (screen centre 1.00-1.20 m)',
};

/** The unit should be 1.3-1.8 x the TV width and at least 0.2 m wider. */
export const TV_UNIT_RATIO_BAND: readonly [number, number] = DS.tvViewing.unitWidthRatio;
export const TV_UNIT_MIN_SLACK_M = DS.tvViewing.unitMinSlackM;
export const TV_UNIT_WIDTH: RuleSpec<{ ratio: number; slackM: number }> = {
  id: 'tv.unitWidth',
  rooms: ['ANY'],
  needs: ['tv'],
  measure(ctx) {
    const pair = tvOnUnit(ctx);
    if (!pair) return null;
    return { ratio: pair.unit.width / pair.tv.width, slackM: pair.unit.width - pair.tv.width };
  },
  cost: (m) => m.slackM < 0 ? 3
    : m.ratio < TV_UNIT_RATIO_BAND[0] - 1e-9 || m.ratio > TV_UNIT_RATIO_BAND[1] + 1e-9 || m.slackM < TV_UNIT_MIN_SLACK_M - 1e-9 ? 1 : 0,
  weight: 1,
  defaultMode: 'shadow',
  source: 'AI-31 section 6.3 (unit 1.3-1.8 x TV width, >= 0.2 m wider)',
};

/** The three TV rules in registry order. The orchestrator appends these to `REGISTRY`. */
export const TV_RULES: readonly RuleSpec[] = [TV_SCREEN_GLARE, TV_CENTRE_HEIGHT, TV_UNIT_WIDTH];

import pc from 'polygon-clipping';
import { CONNECTION_PARAMS_MAX_BYTES, spaceToHome, StairParamsSchema, type StairParams, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanLevel, HomePlanSpace } from './homePlan';
import { stairFloorMismatches } from './levelFloor';
import { minAreaRect } from './polygon';
import { defaultStairParams, fitStair, stairFits, type StairType } from './stairDefaults';
import { stairPresetDraft } from './stairPresets';
import { stairLayout, stairWarnings } from './stairs';
import { stairWellGeometry } from './stairWellGeometry';
import { stairwellOpening } from './stairwell';

/**
 * P3-6i i1: the params a home scan seeds into a STAIR connection (pure). An ESTIMATE, never a survey: the caller labels it
 * "Tahmini (taramadan)" until the user edits it, and no regulation number is asserted here.
 *
 * Rev 2 rules. The type comes from the shape of the stair hall (the lower space): `a` = long / short side of its
 * minimum-area rectangle; a > 2.5 tries STRAIGHT, L, U; 1.3 <= a <= 2.5 tries U, L, STRAIGHT; a < 1.3 tries L, U. U is the
 * `ours-2-3` preset (open well, turned inner balusters, turned guard), STRAIGHT is `straight-simple`, L a plain L (no glass).
 * Every candidate gets a stairwell guard at 1.10 m (edge height 1.10 m), width 1.00 m when that fits (else the preset's
 * 0.90 m), and is tried with turn LEFT then RIGHT. The first candidate that passes every guard wins; none gives null.
 *
 * Guards: both spaces exist, are placed, valid and on different known levels; A is the lower one (the connection's own
 * convention: a reversed pair has no layout, so no seed); no `STAIR_FLOOR_MISMATCH` on either end; the riser is 0.10-0.25 m;
 * L and U need a rise of at least 1.2 m; `stairWarnings` has no non-info warning; the footprint fits the hall (checked
 * here, with a stricter outline test for concave halls); at least 95 % of the stairwell opening lies inside the upper
 * space; the params pass `StairParamsSchema` and stay under `CONNECTION_PARAMS_MAX_BYTES`.
 */
export interface StairSeedInput {
  levels: readonly HomePlanLevel[];
  spaces: readonly HomePlanSpace[];
}

/** Share of the stairwell opening that must lie inside the upper space. */
export const STAIR_SEED_MIN_OPENING_INSIDE = 0.95;
/** Smallest rise (m) for an L or U seed. */
export const STAIR_SEED_MIN_RISE_TURNING = 1.2;
/** Stairwell guard and edge height of a seed, m. */
export const STAIR_SEED_EDGE_HEIGHT = 1.1;
/** Width tried first, m. */
export const STAIR_SEED_WIDTH = 1.0;
/** Footprint area (m²) allowed outside the hall polygon (the sampled `stairFits` check can miss a concave notch). */
const FOOTPRINT_OUTSIDE_MAX = 0.05;

const finite = (n: number) => Number.isFinite(n);

function usable(s: HomePlanSpace | undefined): s is HomePlanSpace {
  if (!s || !s.placed || s.room.invalid) return false;
  if (!finite(s.x) || !finite(s.z) || !finite(s.rotationY) || !finite(s.elevation)) return false;
  const poly = s.room.floorPolygon;
  if (poly.length < 3 || !poly.every((p) => finite(p[0]) && finite(p[1]))) return false;
  return poly.every((p, i) => {
    const q = poly[(i + 1) % poly.length]!;
    return Math.hypot(q[0] - p[0], q[1] - p[1]) >= 1e-3;
  });
}

const toHome = (s: HomePlanSpace, levelElevation: number): Vec2[] =>
  s.room.floorPolygon.map((p): Vec2 => {
    const h = spaceToHome(s, levelElevation, [p[0], p[1]]);
    return [h.x, h.z];
  });

const ring = (r: readonly Vec2[]): [number, number][] => r.map((p) => [p[0], p[1]] as [number, number]);
function mpArea(mp: ReturnType<typeof pc.union>): number {
  let a = 0;
  for (const poly of mp)
    poly.forEach((r, i) => {
      let s = 0;
      for (let k = 0; k < r.length; k++) {
        const p = r[k]!;
        const q = r[(k + 1) % r.length]!;
        s += p[0] * q[1] - q[0] * p[1];
      }
      a += (i === 0 ? 1 : -1) * Math.abs(s / 2);
    });
  return a;
}
const ringArea = (r: readonly Vec2[]): number => mpArea([[ring(r)]]);

function candidateTypes(a: number): StairType[] {
  if (a > 2.5) return ['STRAIGHT', 'L', 'U'];
  if (a >= 1.3) return ['U', 'L', 'STRAIGHT'];
  return ['L', 'U'];
}

interface Ctx {
  rise: number;
  lowerY: number;
  upperY: number;
  lowerPolygon: Vec2[];
  upperPolygon: Vec2[];
}

const railingsFor = (p: StairParams): NonNullable<StairParams['railings']> => ({ ...(p.railings ?? {}), stairwellGuard: true, edgeHeight: STAIR_SEED_EDGE_HEIGHT });

/** The unfitted-then-fitted draft of one candidate, or null. */
function draftFor(type: StairType, width: number, turn: 'LEFT' | 'RIGHT', c: Ctx): StairParams | null {
  const geom = { rise: c.rise, lowerY: c.lowerY, upperY: c.upperY, lowerPolygon: c.lowerPolygon };
  const keep = { width, turn } as const;
  if (type === 'U') {
    const p = stairPresetDraft('ours-2-3', defaultStairParams('U', c.rise, keep), geom);
    return p ? { ...p, railings: railingsFor(p) } : null;
  }
  if (type === 'STRAIGHT') {
    const p = stairPresetDraft('straight-simple', defaultStairParams('STRAIGHT', c.rise, keep), geom);
    return p ? { ...p, version: 2, railings: railingsFor(p) } : null;
  }
  // A plain L: flat landing, no glass, no side rails.
  const base: StairParams = { ...defaultStairParams('L', c.rise, keep), version: 2, landing: { kind: 'LANDING' } };
  const f = fitStair(base, c.lowerPolygon, c.lowerY, c.upperY);
  const p: StairParams = { ...base, origin: f.origin, direction: f.direction };
  return { ...p, railings: railingsFor(p) };
}

/** Every guard that needs a fitted draft; the parsed params when all pass, else null. */
function accept(draft: StairParams, c: Ctx): StairParams | null {
  const parsed = StairParamsSchema.safeParse(draft);
  if (!parsed.success) return null;
  const p = parsed.data;
  if (JSON.stringify(p).length > CONNECTION_PARAMS_MAX_BYTES) return null;
  const riser = c.rise / p.riserCount;
  if (!(riser >= 0.1 - 1e-9 && riser <= 0.25 + 1e-9)) return null;
  if (stairWarnings(p, c.lowerY, c.upperY).some((w) => w.severity !== 'info')) return null;
  if (!stairFits(p, c.lowerPolygon, c.lowerY, c.upperY)) return null;
  const layout = stairLayout(p, c.lowerY, c.upperY);
  if (layout.flights.length === 0 && !layout.radial) return null;
  if (![...layout.footprint, ...layout.arrow].every((q) => finite(q[0]) && finite(q[1]))) return null;
  // The sampled `stairFits` can let a notch of a concave hall through: bound the footprint area outside the hall.
  try {
    if (mpArea(pc.difference([ring(layout.footprint)], [ring(c.lowerPolygon)])) > FOOTPRINT_OUTSIDE_MAX) return null;
    const exclude = stairWellGeometry(layout, p, c.lowerY, c.upperY)?.exclude ?? [];
    const opening = stairwellOpening(layout, c.upperY, { exclude });
    const total = opening.reduce((s, r) => s + ringArea(r), 0);
    if (!(total > 1e-6)) return null;
    let inside = 0;
    for (const r of opening) inside += mpArea(pc.intersection([ring(r)], [ring(c.upperPolygon)]));
    if (inside / total < STAIR_SEED_MIN_OPENING_INSIDE) return null;
  } catch {
    return null;
  }
  return p;
}

/**
 * `StairParams` for a new STAIR connection between the two spaces (A lower, B upper), or null when it cannot be trusted
 * (see the module notes). Pure and deterministic; never throws.
 */
export function seedStairParams(input: StairSeedInput, ids: { spaceAId: string; spaceBId: string }): StairParams | null {
  try {
    const a = input.spaces.find((s) => s.id === ids.spaceAId);
    const b = input.spaces.find((s) => s.id === ids.spaceBId);
    if (!usable(a) || !usable(b) || a.id === b.id) return null;
    const la = input.levels.find((l) => l.id === a.levelId);
    const lb = input.levels.find((l) => l.id === b.levelId);
    if (!la || !lb || la.id === lb.id || !finite(la.elevation) || !finite(lb.elevation)) return null;
    const lowerY = la.elevation + a.elevation;
    const upperY = lb.elevation + b.elevation;
    const rise = upperY - lowerY;
    if (!finite(rise) || rise < 0.1) return null; // reversed, same height or too low: no layout
    if (stairFloorMismatches(input, a, b).length > 0) return null;
    const c: Ctx = { rise, lowerY, upperY, lowerPolygon: toHome(a, la.elevation), upperPolygon: toHome(b, lb.elevation) };
    const rect = minAreaRect(c.lowerPolygon);
    if (!(rect.width > 0.05) || !(rect.length > 0)) return null;
    for (const type of candidateTypes(rect.length / rect.width)) {
      if (type !== 'STRAIGHT' && rise < STAIR_SEED_MIN_RISE_TURNING) continue;
      const defaultWidth = defaultStairParams(type, rise).width;
      const widths = defaultWidth === STAIR_SEED_WIDTH ? [defaultWidth] : [STAIR_SEED_WIDTH, defaultWidth];
      const turns: ('LEFT' | 'RIGHT')[] = type === 'STRAIGHT' ? ['LEFT'] : ['LEFT', 'RIGHT'];
      for (const width of widths) {
        for (const turn of turns) {
          const draft = draftFor(type, width, turn, c);
          const ok = draft && accept(draft, c);
          if (ok) return ok;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

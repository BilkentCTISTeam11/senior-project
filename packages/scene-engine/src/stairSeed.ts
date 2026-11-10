import pc from 'polygon-clipping';
import { CONNECTION_PARAMS_MAX_BYTES, spaceToHome, StairParamsSchema, type StairParams, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanLevel, HomePlanSpace } from './homePlan';
import { stairFloorMismatches } from './levelFloor';
import { minAreaRect, signedArea } from './polygon';
import { defaultStairParams, fitStair, rotateStair, stairFits, stairFootprintCentre, stairWithCentre, type StairType } from './stairDefaults';
import { stairPresetDraft } from './stairPresets';
import { stairLayout, stairWarnings } from './stairs';
import { stairWellGeometry } from './stairWellGeometry';
import { stairwellOpening } from './stairwell';
import { stairRoomEligible } from './stairRoom';
import { stairSuggestionForSpace } from './stairFromScan';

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
 * Guards: both spaces exist, are placed, valid and on different known levels; the lower space is a stair room (P3-6k: kind
 * STAIR_HALL or a captured stair, `stairRoomEligible`); A is the lower one (the connection's own
 * convention: a reversed pair has no layout, so no seed); no `STAIR_FLOOR_MISMATCH` on either end; the riser is 0.10-0.25 m;
 * L and U need a rise of at least 1.2 m; `stairWarnings` has no non-info warning; the footprint fits the hall (checked
 * here, with a stricter outline test for concave halls); at least 95 % of the stairwell opening lies inside the upper
 * space; the params pass `StairParamsSchema` and stay under `CONNECTION_PARAMS_MAX_BYTES`.
 *
 * P3-6l: when the lower room has scanned stairs boxes, `stairFromScanObjects` is tried first; a result that is not low
 * confidence and passes the fit, schema, riser and upper-opening guards wins (the arrival clearances and the comfort warnings are not
 * asked of a stair that was seen where it stands); else the shape rules below apply.
 *
 * Rev 3 (reviewer finding: the foot sat against a wall, doors were ignored, nothing checked the top). Every candidate is
 * also tried in the other direction along the hall (the fitted pose turned by pi about its footprint centre), centred
 * along the hall and at the far end of the hall, centred across or against either long wall (each in both directions). New guards: a 0.6 m x width clear rectangle in front of the first riser lies at least
 * 95 % inside the lower hall; a 0.6 m x width rectangle beyond the top edge (after a top landing) lies at least 95 % inside
 * the upper space; the footprint does not overlap (over 0.01 m2) the 0.6 m deep strip in front of a DOOR or OPENING of
 * the lower space (windows ignored). Of the accepted candidates of the first type that has any, the one whose foot centre
 * is nearest to a door of the lower space wins (distances compared in 0.1 m steps; ties keep the candidate order:
 * width, turn, then across-centred / either wall, along fitted end / centred / far end, each fitted then turned). Without doors the first accepted candidate wins.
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
/** Depth (m) of the clear area in front of the first riser, beyond the top edge, and in front of a door. */
export const STAIR_SEED_CLEARANCE = 0.6;
/** Share of a clearance rectangle that must lie inside its floor. */
export const STAIR_SEED_MIN_CLEARANCE_INSIDE = 0.95;
/** Footprint area (m2) allowed over a door strip. */
const DOOR_STRIP_OVERLAP_MAX = 0.01;
/** Foot-to-door distances are compared in steps of this size (m), so width / turn noise does not decide. */
const DOOR_DISTANCE_STEP = 0.1;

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
  /** Door and passage openings of the lower space: the swing-free strip (home frame ring) and the centre of the opening on its wall. */
  doors: { strip: Vec2[]; centre: Vec2 }[];
}

/** DOOR and OPENING openings of the lower space as strips (opening width x CLEARANCE into the room), home frame. */
function doorStrips(a: HomePlanSpace, polygon: readonly Vec2[]): Ctx['doors'] {
  const n = polygon.length;
  const ccw = signedArea(polygon) > 0;
  const out: Ctx['doors'] = [];
  for (const o of a.room.openings) {
    if (o.type !== 'DOOR' && o.type !== 'OPENING') continue;
    if (!Number.isInteger(o.wallIndex) || o.wallIndex < 0 || o.wallIndex >= n || !finite(o.offset) || !finite(o.width) || !(o.width > 0)) continue;
    const p = polygon[o.wallIndex]!;
    const q = polygon[(o.wallIndex + 1) % n]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!(len > 1e-9)) continue;
    const dx = (q[0] - p[0]) / len;
    const dz = (q[1] - p[1]) / len;
    const inward: Vec2 = ccw ? [-dz, dx] : [dz, -dx];
    const s0: Vec2 = [p[0] + dx * o.offset, p[1] + dz * o.offset];
    const s1: Vec2 = [p[0] + dx * (o.offset + o.width), p[1] + dz * (o.offset + o.width)];
    const d = STAIR_SEED_CLEARANCE;
    out.push({
      strip: [s0, s1, [s1[0] + inward[0] * d, s1[1] + inward[1] * d], [s0[0] + inward[0] * d, s0[1] + inward[1] * d]],
      centre: [(s0[0] + s1[0]) / 2, (s0[1] + s1[1]) / 2],
    });
  }
  return out;
}

/** Share of `rect` (any orientation) inside `polygon`. */
function shareInside(rectRing: readonly Vec2[], polygon: readonly Vec2[]): number {
  const total = ringArea(rectRing);
  if (!(total > 1e-9)) return 0;
  return mpArea(pc.intersection([ring(rectRing)], [ring(polygon)])) / total;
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

/** A candidate that passed every guard, with the centre of its first riser edge (home frame). */
interface Accepted {
  params: StairParams;
  foot: Vec2;
}

/** Every guard that needs a fitted draft; the parsed params and foot when all pass, else null. */
function accept(draft: StairParams, c: Ctx, fromScan = false): Accepted | null {
  const parsed = StairParamsSchema.safeParse(draft);
  if (!parsed.success) return null;
  const p = parsed.data;
  if (JSON.stringify(p).length > CONNECTION_PARAMS_MAX_BYTES) return null;
  const riser = c.rise / p.riserCount;
  if (!(riser >= 0.1 - 1e-9 && riser <= 0.25 + 1e-9)) return null;
  // A stair taken from the scan keeps comfort warnings (the scan measured it); only a layout that cannot be built is refused.
  const refused = (w: { code: string; severity?: string }) => (fromScan ? w.code === 'WINDERS_UNFIT' || w.code === 'RISE_INVALID' || w.code === 'RISER_COUNT' : w.severity !== 'info');
  if (stairWarnings(p, c.lowerY, c.upperY).some(refused)) return null;
  if (!stairFits(p, c.lowerPolygon, c.lowerY, c.upperY)) return null;
  const layout = stairLayout(p, c.lowerY, c.upperY);
  if (layout.flights.length === 0 && !layout.radial) return null;
  if (![...layout.footprint, ...layout.arrow].every((q) => finite(q[0]) && finite(q[1]))) return null;
  const flight0 = layout.flights[0];
  const lastFlight = layout.flights[layout.flights.length - 1];
  const topEdge = layout.topEdge;
  if (!flight0 || !lastFlight || !topEdge || layout.arrow.length < 2) return null;
  const d = STAIR_SEED_CLEARANCE;
  // Foot: the first riser edge (or the end of a bottom landing), the walker arrives against the walking direction.
  const fd = flight0.dir;
  const bl = p.bottomLanding ?? 0;
  const footAt: Vec2 = [layout.arrow[0]![0] - (bl > 0 ? 0 : (p.nosing ?? 0)) * fd[0], layout.arrow[0]![1] - (bl > 0 ? 0 : (p.nosing ?? 0)) * fd[1]];
  const hw = p.width / 2;
  const fp = flight0.perp;
  const footRect: Vec2[] = [
    [footAt[0] + fp[0] * hw, footAt[1] + fp[1] * hw],
    [footAt[0] - fp[0] * hw, footAt[1] - fp[1] * hw],
    [footAt[0] - fp[0] * hw - fd[0] * d, footAt[1] - fp[1] * hw - fd[1] * d],
    [footAt[0] + fp[0] * hw - fd[0] * d, footAt[1] + fp[1] * hw - fd[1] * d],
  ];
  // A stair taken from the scan stands where it was seen: the arrival clearances (foot, top, doors) are not asked of it.
  if (!fromScan && shareInside(footRect, c.lowerPolygon) < STAIR_SEED_MIN_CLEARANCE_INSIDE) return null;
  // Top: beyond the last riser edge (and a top landing), walking on in the last flight's direction.
  const td = lastFlight.dir;
  const tl = p.topLanding ?? 0;
  const t0: Vec2 = [topEdge[0][0] + td[0] * tl, topEdge[0][1] + td[1] * tl];
  const t1: Vec2 = [topEdge[1][0] + td[0] * tl, topEdge[1][1] + td[1] * tl];
  const topRect: Vec2[] = [t0, t1, [t1[0] + td[0] * d, t1[1] + td[1] * d], [t0[0] + td[0] * d, t0[1] + td[1] * d]];
  if (!fromScan && shareInside(topRect, c.upperPolygon) < STAIR_SEED_MIN_CLEARANCE_INSIDE) return null;
  try {
    for (const door of fromScan ? [] : c.doors) if (mpArea(pc.intersection([ring(layout.footprint)], [ring(door.strip)])) > DOOR_STRIP_OVERLAP_MAX) return null;
  } catch {
    return null;
  }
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
  return { params: p, foot: [layout.arrow[0]![0], layout.arrow[0]![1]] };
}

/**
 * The poses tried for one draft. Along the hall: its footprint at the fitted end, centred, and at the far end (the fitted
 * pose mirrored through the hall centre). Across the hall: centred (as fitted), then against either long wall (0.10 m
 * inset), because an L or a U may need its arrival side clear. Each in the fitted direction and turned by pi (foot at the
 * other end of the footprint). Duplicates (a stair as long as the hall) are dropped; the order is the order of trial.
 */
function poses(draft: StairParams, c: Ctx, rect: { centre: Vec2; angle: number; width: number }): StairParams[] {
  const hallCentre = rect.centre;
  const c0 = stairFootprintCentre(draft, c.lowerY, c.upperY);
  const across: Vec2 = [-Math.sin(rect.angle), Math.cos(rect.angle)];
  let lo = Infinity, hi = -Infinity;
  for (const q of stairLayout(draft, c.lowerY, c.upperY).footprint) {
    const t = q[0] * across[0] + q[1] * across[1];
    lo = Math.min(lo, t);
    hi = Math.max(hi, t);
  }
  const slack = Math.max(0, (rect.width - (hi - lo)) / 2 - 0.1);
  const shifts = slack > 0.05 && finite(slack) ? [0, slack, -slack] : [0];
  const along: Vec2[] = [c0, hallCentre, [2 * hallCentre[0] - c0[0], 2 * hallCentre[1] - c0[1]]];
  const turned = rotateStair(draft, 2, c.lowerY, c.upperY);
  const out: StairParams[] = [];
  const add = (p: StairParams) => {
    if (!out.some((o) => o.direction === p.direction && Math.hypot(o.origin[0] - p.origin[0], o.origin[1] - p.origin[1]) < 1e-6)) out.push(p);
  };
  for (const sh of shifts) {
    for (const centre of along) {
      const at: Vec2 = [centre[0] + across[0] * sh, centre[1] + across[1] * sh];
      add(stairWithCentre(draft, at, c.lowerY, c.upperY));
      add(stairWithCentre(turned, at, c.lowerY, c.upperY));
    }
  }
  return out;
}

/** Foot-to-nearest-door distance in `DOOR_DISTANCE_STEP` steps; 0 when the lower space has no door. */
function doorRank(foot: Vec2, doors: Ctx['doors']): number {
  if (doors.length === 0) return 0;
  const dist = Math.min(...doors.map((d) => Math.hypot(foot[0] - d.centre[0], foot[1] - d.centre[1])));
  return Math.round(dist / DOOR_DISTANCE_STEP);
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
    if (!stairRoomEligible(a)) return null; // P3-6k: only a stair room (STAIR_HALL or a captured stair) gets a seeded stair
    const la = input.levels.find((l) => l.id === a.levelId);
    const lb = input.levels.find((l) => l.id === b.levelId);
    if (!la || !lb || la.id === lb.id || !finite(la.elevation) || !finite(lb.elevation)) return null;
    const lowerY = la.elevation + a.elevation;
    const upperY = lb.elevation + b.elevation;
    const rise = upperY - lowerY;
    if (!finite(rise) || rise < 0.1) return null; // reversed, same height or too low: no layout
    if (stairFloorMismatches(input, a, b).length > 0) return null;
    const lowerPolygon = toHome(a, la.elevation);
    const c: Ctx = { rise, lowerY, upperY, lowerPolygon, upperPolygon: toHome(b, lb.elevation), doors: doorStrips(a, lowerPolygon) };
    // P3-6l: the scanned stairs boxes first, when they give a stair that is not low confidence and passes the same guards.
    const scan = stairSuggestionForSpace(a, la.elevation, rise);
    if (scan?.homeParams && scan.confidence !== 'low') {
      const ok = accept({ ...scan.homeParams, version: 2, railings: railingsFor(scan.homeParams) }, c, true);
      if (ok) return ok.params;
    }
    const rect = minAreaRect(c.lowerPolygon);
    if (!(rect.width > 0.05) || !(rect.length > 0)) return null;
    for (const type of candidateTypes(rect.length / rect.width)) {
      if (type !== 'STRAIGHT' && rise < STAIR_SEED_MIN_RISE_TURNING) continue;
      const defaultWidth = defaultStairParams(type, rise).width;
      const widths = defaultWidth === STAIR_SEED_WIDTH ? [defaultWidth] : [STAIR_SEED_WIDTH, defaultWidth];
      const turns: ('LEFT' | 'RIGHT')[] = type === 'STRAIGHT' ? ['LEFT'] : ['LEFT', 'RIGHT'];
      let best: { params: StairParams; rank: number } | null = null;
      for (const width of widths) {
        for (const turn of turns) {
          const draft = draftFor(type, width, turn, c);
          if (!draft) continue;
          for (const pose of poses(draft, c, rect)) {
            const ok = accept(pose, c);
            if (!ok) continue;
            const rank = doorRank(ok.foot, c.doors);
            if (!best || rank < best.rank) best = { params: ok.params, rank };
          }
        }
      }
      if (best) return best.params;
    }
    return null;
  } catch {
    return null;
  }
}

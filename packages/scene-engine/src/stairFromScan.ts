import pc from 'polygon-clipping';
import { STAIR_EVIDENCE_MAX_PER_ROOM, StairParamsSchema, spaceToHome, toCaptureKey, type StairEvidence, type StairParams, type Vec2 } from '@keyif/scene-schema';
import { footprintCorners } from './geometry';
import { polygonArea } from './polygon';
import { STAIR_EVIDENCE_APPLY_DERIVED, STAIR_EVIDENCE_MIN_OVERLAP, STAIR_EVIDENCE_MIN_OVERLAP_POOR, stairEvidenceFitPoor, stairEvidenceSummary, type StairEvidenceSummary } from './stairEvidence';
import { raisedOutline } from './raisedAreas';
import { STAIR_DEFAULT_TREAD, STAIR_MAX_RISERS, STAIR_MIN_RISERS, STAIR_TARGET_RISE, defaultStairParams, pointInOrNearPolygon, stairFits } from './stairDefaults';
import { polygonIntersectionArea } from './stairOverlap';
import { stairLayout } from './stairs';

/**
 * P3-6l: a stair suggested from the RoomPlan `structure.stairs` boxes of the lower room (pure, room frame, metres).
 * The scan only suggests: riser count and type stay the user's choice, nothing is saved here, and the rise is never the
 * sum of the box heights (RoomPlan's box tops are rough).
 *
 * Boxes: position is the box centre in x / z and its BOTTOM in y (`normalizeCapture`: `y = centre.y - height / 2 - floorY`);
 * `width` runs along the box's local X axis `[cos r, -sin r]` and `depth` along its local Z axis `[sin r, cos r]`
 * (the same convention as `footprintCorners`).
 *
 * Run axis (rev 2): NOT the long side. Per flight the two box axes are scored by how well their length matches the going
 * the box rise needs (`rise / 0.175 * 0.27`, log ratio); an axis that carries the next flight's box (or comes from the
 * previous one) beyond the box end scores better by `AXIS_TOWARD_BONUS` (a lateral neighbour, as in a U, decides nothing); the long side only decides a tie, with a reason.
 * (The first box of an L stair includes its turn landing, so "towards the next flight" alone would pick the wrong
 * axis for it: the going check is the main evidence, the neighbour a tie-breaker that is strong enough for a wide box.)
 */

/** A captured object as the scan needs it: geometry and category only (no ids, colours, attributes; CON-12). */
export interface StairScanObject {
  category: string;
  rawCategory?: string;
  visible?: boolean;
  width: number;
  depth: number;
  height: number;
  position: { x: number; y: number; z: number };
  rotationY: number;
}
/**
 * A raised-floor area of the room as stored (room frame): minimum corner and size, plus (LV-4m) the region `polygon` that
 * goes with a `split` and the height `elevation` of the raised side. Without `elevation` only the rectangle match applies.
 */
export interface StairScanArea {
  x: number;
  z: number;
  width: number;
  depth: number;
  elevation?: number;
  polygon?: readonly Vec2[];
  split?: unknown;
}
export type StairScanConfidence = 'high' | 'medium' | 'low';
export type StairScanReasonCode =
  /** A stairs box lower than `STAIR_SCAN_MIN_HEIGHT`: a level change or a spurious box (value = height, m). */
  | 'LOW_BOX_IGNORED'
  /** A stairs box that matches a raised area of the room within `STAIR_SCAN_RAISED_MATCH` (value = count). */
  | 'RAISED_AREA_BOX_IGNORED'
  /** Two boxes of one flight (overlapping in plan and in height) were read as one flight (value = count merged). */
  | 'BOXES_MERGED'
  | 'NO_FLIGHT_BOXES'
  /** The rise was not given: top of the highest box minus bottom of the lowest (value = m). Always low. */
  | 'RISE_FROM_BOXES'
  | 'RISE_UNKNOWN'
  | 'RISE_TOO_LOW'
  /** The run axis of a flight was the long side because nothing else decided (value = flight number, 1-based). */
  | 'AXIS_FROM_LONG_SIDE'
  /** A flight's heading is off the 90 degree grid of the first flight (value = degrees, the largest). */
  | 'SKEWED'
  /** A flight starts far from where the previous one ended (value = the largest gap, m). */
  | 'CHAIN_GAP'
  /** The share of the boxes covered by the suggested footprint is low (value = share 0..1). */
  | 'LOW_COVERAGE'
  /** The suggested footprint is not inside the hall (value = share of the footprint inside, 0..1). */
  | 'OUTSIDE_HALL'
  /** The flight layout is not one of STRAIGHT, L, U (value = number of flights). */
  | 'LAYOUT_UNRECOGNISED'
  /** The tread depth the boxes imply is outside the editor's limits and was clamped (value = the raw depth, m). */
  | 'TREAD_CLAMPED'
  /** The suggestion's tread depth is below `STAIR_SCAN_MIN_TREAD`: nothing is suggested (value = the tread depth, m). */
  | 'TREAD_TOO_SHORT'
  /** The suggestion is wider than `STAIR_SCAN_MAX_WIDTH` while the boxes are not: nothing is suggested (value = the width, m). */
  | 'WIDTH_IMPLAUSIBLE'
  /** Winders did not fit the riser count: a flat landing was used instead. */
  | 'WINDERS_DROPPED'
  /** The suggestion did not fit the hall by a few cm and was shrunk to fit: the width was cut (value = the new width, m). */
  | 'WIDTH_REDUCED'
  /** ... the tread depth was cut (value = the new tread depth, m). */
  | 'TREAD_REDUCED'
  /**
   * The tread depth is a guess, not a measurement (value = the guessed tread depth, m): a winder U-turn's boxes do not measure the
   * tread, and the hall was too short for a tread of `STAIR_SCAN_MIN_TREAD`, so a steeper one was taken. Shown at any confidence.
   * LV-6a keeps this guess for a winder turn (wedges cannot be measured); LV-6e fits the turn to the scanned treads.
   */
  | 'TREAD_ESTIMATED'
  /** ... only the winder count / flight split was moved to make it fit. */
  | 'LAYOUT_ADJUSTED'
  | 'RISERS_ESTIMATED'
  /** The current draft's per-step list (STRAIGHT) could not be kept: the suggestion is not STRAIGHT, or an observed riser count replaced it. */
  | 'STEPS_DROPPED'
  /** The scan evidence is not a stair (too few treads, or no plausible plan): it changed nothing. Information only. */
  | 'EVIDENCE_NOT_OBSERVED'
  /** The risers were counted in the scan: floor, every tread and the top were seen (value = the riser count). Information only. */
  | 'EVIDENCE_RISERS_COUNTED'
  /** The riser count was derived from the home's rise and the measured mean riser, the only count that fits (value = the riser count). Always shown. */
  | 'EVIDENCE_RISERS_DERIVED'
  /** The measured mean riser fits more than one riser count: the count is the draft's or the estimate (value = the mean riser, m). Always shown. */
  | 'EVIDENCE_RISERS_AMBIGUOUS'
  /** A counted stair's top is higher or lower than the home's rise (value = the difference, m); the drawn stair keeps the home's rise. Always shown. */
  | 'EVIDENCE_RISE_DIFFERS'
  /** The first or the last riser differs from the others (value = the difference, m). Always shown. */
  | 'EVIDENCE_END_RISER_DIFFERS'
  /** The top seen may be a mid landing or the home's rise is off: the count was not taken from it. Always shown. */
  | 'EVIDENCE_TOP_UNCERTAIN'
  /** The scan's registration is poor and the evidence could not be bound to the stair safely: it was not used. Always shown. */
  | 'EVIDENCE_FIT_POOR'
  /** The tread depth is the going measured along a straight run of the scan (value = the going, m). Information only. */
  | 'EVIDENCE_GOING_USED';
export interface StairScanReason {
  code: StairScanReasonCode;
  value?: number;
}
/**
 * What the scan evidence gives the reading (LV-6, `stairEvidenceSummary` is the only producer). The rise is never replaced by evidence.
 * `observed` false only adds its `reasons` (`EVIDENCE_NOT_OBSERVED`, or `EVIDENCE_FIT_POOR` when the evidence was not bound).
 */
export interface StairScanEvidence {
  observed: boolean;
  /** Counted or derived riser count: replaces the draft's or the estimated count. */
  riserCount?: number;
  /** Mean riser measured, m: information only. */
  meanRiser?: number;
  /** Going measured along a straight run, m: replaces the tread depth read from the boxes (not a winder turn's fitted one). */
  going?: number;
  /** Largest minus smallest going of the runs, m; over 0.03 lowers the confidence to medium when the going is used. */
  goingSpread?: number;
  /** Treads in the runs the going comes from: an L or U takes the going when they are at least half of its treads. */
  goingTreads?: number;
  /** Reasons the evidence brings (counted, derived, ambiguous, rise differs, ...), appended to the result's reasons. */
  reasons?: StairScanReason[];
}
export interface StairScanInput {
  /** The lower room's captured objects, room frame (already normalised). Anything that is not a visible stair is skipped. */
  objects: readonly StairScanObject[];
  /** The lower room's floor polygon, room frame. */
  hallPolygon: readonly Vec2[];
  /** Floor-to-floor, m; unknown (not finite or not above 0) reads the boxes' extent. */
  rise: number;
  /** The current params: railings, well, nosing, wall side and the other style fields are kept when compatible. */
  base?: StairParams;
  /** The room's raised areas: a stairs box that matches one is a platform, not a flight. */
  raisedAreas?: readonly StairScanArea[];
  /** LV-6: what the scan evidence of this stair says (see `StairScanEvidence`). */
  evidence?: StairScanEvidence;
}
export interface StairScanResult {
  params: StairParams | null;
  confidence: StairScanConfidence;
  reasons: StairScanReason[];
  /** |sum of the flights' box heights - rise|, m; reported whenever it was computed (the UI applies its own threshold). */
  riseMismatch?: number;
  /** Flights found (boxes read as one flight count once). */
  flights: number;
}

/** A stairs box needs at least this height to count as a flight, m. */
export const STAIR_SCAN_MIN_HEIGHT = 0.5;
/** High confidence needs at least this share of the boxes' union covered by the footprint. */
export const STAIR_SCAN_MIN_COVERAGE = 0.7;
/** High confidence needs every flight within this many degrees of the 90 degree grid. */
export const STAIR_SCAN_MAX_SKEW_DEG = 15;
/** A flight may start this far (m) below / above the previous flight's top before the confidence drops to medium. */
export const STAIR_SCAN_CHAIN_TOLERANCE = 0.25;
/** A stairs box matches a raised area when every edge is within this many metres. */
export const STAIR_SCAN_RAISED_MATCH = 0.1;
/** A stairs box also counts as a raised platform when at least this share of its footprint lies inside a raised area's outline ... */
export const STAIR_SCAN_RAISED_INSIDE = 0.7;
/** ... and its height is within this many metres of that area's elevation. */
export const STAIR_SCAN_RAISED_HEIGHT_MATCH = 0.1;
/** The UI shows the rise mismatch from this size on, m. */
export const STAIR_SCAN_RISE_MISMATCH_NOTE = 0.1;
/** Footprint share inside the hall below which a suggestion is only low confidence. */
export const STAIR_SCAN_MIN_INSIDE = 0.9;
/** At most this many of the alternative readings of a scan (best-ranked first) are tried with the costly shrink-to-fit. */
export const STAIR_SCAN_MAX_SHRUNK_READINGS = 2;
/** Two boxes are one flight seen twice only when each overlaps the other this much in plan (share of the smaller) AND in height. */
export const STAIR_SCAN_MERGE_OVERLAP = 0.8;
/** A middle box rising more than this (m) is a winder turn. */
export const STAIR_SCAN_WINDER_MIN_RISE = 0.3;
/** A suggestion with a tread depth below this (m) is not offered: the boxes were read wrongly (the editor's own limit is lower). */
export const STAIR_SCAN_MIN_TREAD = 0.2;
/** A suggestion wider than this (m) is not offered unless every flight box is at least this wide across its run. */
export const STAIR_SCAN_MAX_WIDTH = 1.2;
/** The editor's own lower limit of a tread depth, m. */
const STAIR_TREAD_EDITOR_MIN = 0.15;
const AXIS_TOWARD_BONUS = 0.15;
const AXIS_TIE = 0.05;
const MIN_ALONG = 0.15;

type Ring = [number, number][];
/** Rings are snapped to 1 mm: polygon-clipping can fail on near-coincident edges (float noise of the scan). */
const toRing = (r: readonly Vec2[]): Ring => r.map(([x, z]) => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000] as [number, number]);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const cm = (v: number) => Math.round(v * 100) / 100;
const mm = (v: number) => Math.round(v * 1000) / 1000;
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const finite = (n: number) => Number.isFinite(n);

function mpArea(mp: ReturnType<typeof pc.union>): number {
  let a = 0;
  for (const poly of mp) poly.forEach((r, i) => (a += (i === 0 ? 1 : -1) * polygonArea(r as Vec2[])));
  return a;
}

function isStairObject(o: StairScanObject): boolean {
  if (o.visible === false) return false;
  return toCaptureKey(o.category, undefined, o.rawCategory) === 'structure.stairs';
}

interface Flight {
  members: StairScanObject[];
  primary: StairScanObject;
  bottom: number;
  top: number;
  /** Unit vectors of the primary box's width and depth axes. */
  ax: Vec2;
  az: Vec2;
  /** Union bounds in the primary's axes, relative to the primary's centre: [minX, maxX, minZ, maxZ]. */
  ext: [number, number, number, number];
  /** Centre of the union bounds. */
  centre: Vec2;
}

const boxRing = (o: StairScanObject): Vec2[] => footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY });

function buildFlight(members: StairScanObject[]): Flight {
  const primary = members.reduce((a, b) => (b.height > a.height ? b : a));
  const c = Math.cos(primary.rotationY);
  const s = Math.sin(primary.rotationY);
  const ax: Vec2 = [c, -s];
  const az: Vec2 = [s, c];
  const p: Vec2 = [primary.position.x, primary.position.z];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const m of members)
    for (const q of boxRing(m)) {
      const d: Vec2 = [q[0] - p[0], q[1] - p[1]];
      x0 = Math.min(x0, dot(d, ax)); x1 = Math.max(x1, dot(d, ax));
      z0 = Math.min(z0, dot(d, az)); z1 = Math.max(z1, dot(d, az));
    }
  const mx = (x0 + x1) / 2;
  const mz = (z0 + z1) / 2;
  return {
    members,
    primary,
    bottom: Math.min(...members.map((m) => m.position.y)),
    top: Math.max(...members.map((m) => m.position.y + m.height)),
    ax,
    az,
    ext: [x0, x1, z0, z1],
    centre: [p[0] + ax[0] * mx + az[0] * mz, p[1] + ax[1] * mx + az[1] * mz],
  };
}

const wrapPi = (a: number) => {
  let w = a % (2 * Math.PI);
  if (w > Math.PI) w -= 2 * Math.PI;
  else if (w <= -Math.PI) w += 2 * Math.PI;
  return w;
};

/** Distance from a point to the polygon boundary. */
function distToBoundary(p: Vec2, polygon: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz;
    const t = l2 === 0 ? 0 : clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2, 0, 1);
    best = Math.min(best, Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz)));
  }
  return best;
}

/** True when the box's footprint bounds match the raised area's rectangle (and, for a polygon area, its outline) within `STAIR_SCAN_RAISED_MATCH` on every edge. */
function matchesRaisedArea(o: StairScanObject, areas: readonly StairScanArea[]): boolean {
  const ring = boxRing(o);
  const x0 = Math.min(...ring.map((q) => q[0])), x1 = Math.max(...ring.map((q) => q[0]));
  const z0 = Math.min(...ring.map((q) => q[1])), z1 = Math.max(...ring.map((q) => q[1]));
  const t = STAIR_SCAN_RAISED_MATCH + 1e-9;
  const boxArea = o.width * o.depth;
  // A polygon raised area (LV-4m, with its split) matches by bounds only when the box also lies mostly inside the real outline;
  // a rectangular area keeps the plain bounds match.
  const insideOutline = (a: StairScanArea): boolean => {
    if (!a.polygon || !a.split) return true;
    try {
      return boxArea > 1e-9 && polygonIntersectionArea(ring, raisedOutline(a)) / boxArea >= STAIR_SCAN_RAISED_INSIDE - 1e-9;
    } catch {
      return false;
    }
  };
  if (areas.some((a) => Math.abs(a.x - x0) <= t && Math.abs(a.z - z0) <= t && Math.abs(a.x + a.width - x1) <= t && Math.abs(a.z + a.depth - z1) <= t && insideOutline(a))) return true;
  // LV-4m: a split raised side is a polygon; the box is a platform when most of it lies inside the outline at about that height.
  const area = o.width * o.depth;
  return areas.some((a) => {
    if (a.elevation === undefined || !finite(a.elevation) || Math.abs(o.height - a.elevation) > STAIR_SCAN_RAISED_HEIGHT_MATCH + 1e-9) return false;
    try {
      const outline = raisedOutline(a);
      return area > 1e-9 && polygonIntersectionArea(ring, outline) / area >= STAIR_SCAN_RAISED_INSIDE - 1e-9;
    } catch {
      return false;
    }
  });
}

interface Run {
  /** Unit run axis (positive sign applied) and the flight's length along it. */
  axis: Vec2;
  len: number;
  /** The across dimension of the primary box (the stair width this flight suggests). */
  across: number;
}

interface WindersTurnInput {
  hall: readonly Vec2[];
  rise: number;
  riserCount: number;
  /** Heading of the first flight (unit) and the side the other flight lies on. */
  h0: Vec2;
  turn: 'LEFT' | 'RIGHT';
  first: Flight;
  last: Flight;
  mid: Flight;
  /** Width, winders per quarter turn read from the boxes the plain way. */
  widthHint: number;
  winderHint: number;
  union: ReturnType<typeof pc.union> | null;
  unionArea: number;
  keep: Partial<StairParams>;
}
interface WindersTurnFit {
  params: StairParams;
  coverage: number;
  widthReduced: boolean;
  layoutAdjusted: boolean;
}

/**
 * A U stair turning on winders around a (round) well, sized from the WHOLE turn: the three boxes of such a stair are the first
 * flight with the first quarter of winders, the winder strip between the flights, and the second quarter with the second flight,
 * so the end boxes' spans say nothing about the flights' going (a few treads each) or about the tread depth, only where the stair
 * stands: the foot at the first box's lower end, the first box's side. Width, well gap, winders per quarter, flight split and
 * tread depth are searched on a small grid for the variant that fits the hall and agrees best with the boxes' union (F1 of
 * footprint and union). A tread of 0.20 m or more is preferred as long as it covers 80 % of the boxes; a steeper one (down to the
 * editor's limit) is only taken when nothing with a decent tread does (the hall is short for the riser count). Null when no variant fits the hall and covers at least `STAIR_SCAN_MIN_COVERAGE` of the boxes.
 */
function fitWindersTurn(i: WindersTurnInput): WindersTurnFit | null {
  if (!i.union || i.unionArea <= 1e-9) return null;
  const perp: Vec2 = [i.h0[1], -i.h0[0]];
  const ts: Vec2 = i.turn === 'RIGHT' ? [-perp[0], -perp[1]] : perp;
  const ring = i.first.members.flatMap(boxRing);
  const aMin = Math.min(...ring.map((q) => dot(q, i.h0)));
  const lat = ring.map((q) => dot(q, ts));
  const latMin = Math.min(...lat);
  const latMax = Math.max(...lat);
  const all = [i.first, i.mid, i.last].flatMap((f) => f.members.flatMap(boxRing)).map((q) => dot(q, ts));
  const span = Math.max(...all) - Math.min(...all);
  const direction = Math.atan2(-i.h0[1], i.h0[0]);

  const w0 = clamp(cm(i.widthHint), 0.5, 1.5);
  // The width read from the boxes, then every 5 cm below it down to 0.8 m (the owner's stairs are round widths).
  const widths = [w0];
  for (let w = cm(Math.floor((w0 - 1e-9) / 0.05) * 0.05); w >= 0.8 - 1e-9 && widths.length < 8; w = cm(w - 0.05)) widths.push(w);
  const g0 = clamp(cm(span - 2 * w0), 0.2, 0.5);
  const gaps = [...new Set([0.2, 0.3, 0.4, 0.5, g0])].sort((x, y) => x - y);
  const q0 = clamp(Math.round(i.winderHint), 2, 4);
  // The middle box's rise over the riser height is only a hint (the boxes' tops are rough and the end boxes hold winders too): 2..4 are all tried, the hint first.
  const quarters = [...new Set([q0, 4, 3, 2])];

  interface Cand { params: StairParams; f1: number; recall: number }
  const evaluate = (w: number, g: number, q: number, n1: number, t: number, lo: number): Cand | null => {
    const column = clamp(cm(g - 0.1), 0.1, 0.4);
    const params: StairParams = {
      version: 2, type: 'U', turn: i.turn, width: w, riserCount: i.riserCount, treadDepth: t, flightSplit: n1, flightGap: g,
      landingDepth: clamp(w, 0.5, 3), direction,
      origin: [i.h0[0] * aMin + ts[0] * lo, i.h0[1] * aMin + ts[1] * lo],
      landing: { kind: 'WINDERS', winderCount: q }, well: { mode: 'COLUMN', column: { shape: 'ROUND', size: column } },
      ...i.keep,
    } as StairParams;
    const fp = stairLayout(params, 0, i.rise).footprint;
    if (fp.length < 3) return null;
    for (let k = 0; k < fp.length; k++) {
      const a = fp[k]!;
      const b = fp[(k + 1) % fp.length]!;
      if (!pointInOrNearPolygon(a, i.hall) || !pointInOrNearPolygon([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], i.hall)) return null;
    }
    let inter: number;
    try {
      inter = mpArea(pc.intersection([toRing(fp)], i.union!));
    } catch {
      return null;
    }
    const area = polygonArea(fp);
    const recall = inter / i.unionArea;
    const precision = area > 1e-9 ? inter / area : 0;
    return { params, recall, f1: recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : 0 };
  };

  const search = (treads: readonly number[], minRecall: number): Cand | null => {
    let best: Cand | null = null;
    for (const w of widths)
      for (const g of gaps)
        for (const q of quarters) {
          const free = i.riserCount - 2 * q;
          if (free < 3) continue;
          const mid = Math.round((free - 1) / 2);
          for (const n1 of [...new Set([mid, mid - 1, mid + 1])].filter((v) => v >= 1 && v <= free - 1))
            for (const t of treads)
              for (const lo of [(latMin + latMax) / 2, latMin + w / 2]) {
                const c = evaluate(w, g, q, n1, t, lo);
                if (c && c.recall >= minRecall - 1e-9 && (!best || c.f1 > best.f1 + 1e-9)) best = c;
              }
        }
    return best;
  };
  // Preference: a decent tread (>= 0.20) that covers 80 % of the boxes; else any tread that does; else the same two at 70 %.
  const comfortable = [0.27, 0.24, 0.22, 0.2];
  const anyTread = [...comfortable, 0.18, 0.16, STAIR_TREAD_EDITOR_MIN];
  const good = 0.8;
  const best = search(comfortable, good) ?? search(anyTread, good) ?? search(comfortable, STAIR_SCAN_MIN_COVERAGE) ?? search(anyTread, STAIR_SCAN_MIN_COVERAGE);
  if (!best) return null;
  const p = best.params;
  return { params: p, coverage: best.recall, widthReduced: p.width < w0 - 0.04, layoutAdjusted: true };
}

const rank: Record<StairScanConfidence, number> = { low: 0, medium: 1, high: 2 };

export function stairFromScanObjects(input: StairScanInput): StairScanResult {
  const reasons: StairScanReason[] = [];
  let cap: StairScanConfidence = 'high';
  const lower = (c: StairScanConfidence) => {
    if (rank[c] < rank[cap]) cap = c;
  };
  const fail = (flights: number, extra?: StairScanReason): StairScanResult => ({
    params: null,
    confidence: 'low',
    reasons: extra ? [...reasons, extra] : reasons,
    flights,
  });

  // 1. Flight boxes: visible stairs, tall enough, not a raised platform.
  const boxes: StairScanObject[] = [];
  let raisedIgnored = 0;
  for (const o of input.objects) {
    if (!isStairObject(o)) continue;
    if (![o.width, o.depth, o.height, o.position.x, o.position.y, o.position.z, o.rotationY].every(finite) || !(o.width > 0) || !(o.depth > 0) || !(o.height > 0)) continue;
    if (o.height < STAIR_SCAN_MIN_HEIGHT) {
      reasons.push({ code: 'LOW_BOX_IGNORED', value: mm(o.height) });
    } else if (input.raisedAreas && matchesRaisedArea(o, input.raisedAreas)) raisedIgnored++;
    else boxes.push(o);
  }
  if (raisedIgnored > 0) reasons.push({ code: 'RAISED_AREA_BOX_IGNORED', value: raisedIgnored });
  if (boxes.length === 0) return fail(0, { code: 'NO_FLIGHT_BOXES' });

  // 2. Order by bottom, merge boxes that are one flight seen twice (overlap in plan and in height).
  boxes.sort((a, b) => a.position.y - b.position.y);
  const groups: StairScanObject[][] = [];
  let merged = 0;
  for (const b of boxes) {
    const ring = boxRing(b);
    const area = b.width * b.depth;
    const home = groups.find((g) =>
      g.some((m) => {
        const mTop = m.position.y + m.height;
        const bTop = b.position.y + b.height;
        const vertical = Math.min(mTop, bTop) - Math.max(m.position.y, b.position.y);
        if (vertical < STAIR_SCAN_MERGE_OVERLAP * Math.min(m.height, b.height) - 1e-9) return false;
        return polygonIntersectionArea(ring, boxRing(m)) >= STAIR_SCAN_MERGE_OVERLAP * Math.min(area, m.width * m.depth) - 1e-9;
      }),
    );
    if (home) {
      home.push(b);
      merged++;
    } else groups.push([b]);
  }
  if (merged > 0) reasons.push({ code: 'BOXES_MERGED', value: merged });
  const flights = groups.map(buildFlight).sort((a, b) => a.bottom - b.bottom);
  const n = flights.length;

  // 3. Rise.
  let rise = input.rise;
  if (!finite(rise) || !(rise > 0)) {
    rise = Math.max(...flights.map((f) => f.top)) - Math.min(...flights.map((f) => f.bottom));
    reasons.push({ code: 'RISE_FROM_BOXES', value: mm(rise) });
    lower('low');
    if (!(rise > 0)) return fail(n, { code: 'RISE_UNKNOWN' });
  }
  const ev = input.evidence;
  let observedCount: number | undefined;
  if (ev) {
    if (!ev.observed) reasons.push(...(ev.reasons && ev.reasons.length > 0 ? ev.reasons : [{ code: 'EVIDENCE_NOT_OBSERVED' as const }]));
    else {
      if (ev.reasons) reasons.push(...ev.reasons);
      // A count is taken only when its riser height is buildable, like the draft's (0.10 to 0.25 m).
      if (ev.riserCount !== undefined && Number.isInteger(ev.riserCount) && ev.riserCount >= STAIR_MIN_RISERS && ev.riserCount <= STAIR_MAX_RISERS && rise / ev.riserCount >= 0.1 - 1e-9 && rise / ev.riserCount <= 0.25 + 1e-9) observedCount = ev.riserCount;
    }
  }
  if (rise < 0.1) return fail(n, { code: 'RISE_TOO_LOW', value: mm(rise) });
  const sumHeights = flights.reduce((s, f) => s + (f.top - f.bottom), 0);
  const riseMismatch = mm(Math.abs(sumHeights - rise));

  // 4-8. Every reading of the flights' run axes (at most 3 flights: 2^n) is built and judged; the best one wins: confidence first,
  // then how well the going of each end flight matches its rise (rev 2 (b)), then how much of the boxes it covers. The reading from
  // the per-flight evidence (`choice` null) is tried first and wins ties.
  const commonReasons = reasons;
  const commonCap = cap;
  type Reading = { result: StairScanResult; coverage: number; mismatch: number; gatedCap?: StairScanConfidence; rankingCap?: StairScanConfidence };
  const reading = (choice: readonly (0 | 1)[] | null): Reading => {
  const reasons: StairScanReason[] = [...commonReasons];
  let cap: StairScanConfidence = commonCap;
  const lower = (c: StairScanConfidence) => {
    if (rank[c] < rank[cap]) cap = c;
  };
  const fail = (count: number, extra?: StairScanReason) => ({
    result: { params: null, confidence: 'low' as const, reasons: extra ? [...reasons, extra] : reasons, flights: count },
    coverage: -1,
    mismatch: Infinity,
  });
  let coverage = 0;
  let goingError = 0;
  const runs: Run[] = [];
  const headings: Vec2[] = [];
  flights.forEach((f, i) => {
    const flightRise = f.top - f.bottom;
    const expected = Math.max(0.2, (flightRise / STAIR_TARGET_RISE) * STAIR_DEFAULT_TREAD);
    const cands = [
      { axis: f.ax, len: f.ext[1] - f.ext[0], across: f.primary.depth },
      { axis: f.az, len: f.ext[3] - f.ext[2], across: f.primary.width },
    ].map((c) => {
      let score = Math.abs(Math.log(Math.max(c.len, 0.05) / expected));
      const nb = flights[i + 1] ?? flights[i - 1];
      if (nb) {
        const proj = dot([nb.centre[0] - f.centre[0], nb.centre[1] - f.centre[1]], c.axis);
        if (Math.abs(proj) >= c.len / 2 - 0.05) score -= AXIS_TOWARD_BONUS;
      }
      return { ...c, score };
    });
    let pick = cands[0]!.score <= cands[1]!.score ? cands[0]! : cands[1]!;
    if (choice) pick = cands[choice[i]!]!;
    else if (Math.abs(cands[0]!.score - cands[1]!.score) < AXIS_TIE) {
      pick = cands[0]!.len >= cands[1]!.len ? cands[0]! : cands[1]!;
      reasons.push({ code: 'AXIS_FROM_LONG_SIDE', value: i + 1 });
    }
    if (!(n === 3 && i === 1)) goingError += Math.abs(Math.log(Math.max(pick.len, 0.05) / expected)); // a turning middle box has no run of its own
    // Heading: towards the next flight, else away from the previous one, else (a lone flight, or a lateral neighbour) away
    // from the hall wall its end touches, else the box's own forward axis.
    const toward = (a: Flight, b: Flight): number => dot([b.centre[0] - a.centre[0], b.centre[1] - a.centre[1]], pick.axis);
    let sign = 0;
    const next = flights[i + 1];
    const prev = flights[i - 1];
    if (next && Math.abs(toward(f, next)) >= MIN_ALONG) sign = Math.sign(toward(f, next));
    else if (prev && Math.abs(toward(prev, f)) >= MIN_ALONG) sign = Math.sign(toward(prev, f));
    else if (prev && headings[i - 1] && Math.abs(Math.abs(dot(headings[i - 1]!, pick.axis)) - 1) < 0.2) sign = -Math.sign(dot(headings[i - 1]!, pick.axis)) || 1;
    if (sign === 0) {
      const half = pick.len / 2;
      const endA: Vec2 = [f.centre[0] + pick.axis[0] * half, f.centre[1] + pick.axis[1] * half];
      const endB: Vec2 = [f.centre[0] - pick.axis[0] * half, f.centre[1] - pick.axis[1] * half];
      const dA = distToBoundary(endA, input.hallPolygon);
      const dB = distToBoundary(endB, input.hallPolygon);
      // The end touching a wall is the foot: the flight rises away from it.
      sign = Math.abs(dA - dB) > 0.05 ? (dA < dB ? -1 : 1) : 1;
    }
    runs.push({ axis: pick.axis, len: pick.len, across: pick.across });
    headings.push([pick.axis[0] * sign, pick.axis[1] * sign]);
  });

  // Snap to the first flight's 90 degree grid; the skew lowers the confidence.
  const theta = headings.map((h) => Math.atan2(h[1], h[0]));
  const ks = theta.map((t) => Math.round(wrapPi(t - theta[0]!) / (Math.PI / 2)));
  let skew = 0;
  theta.forEach((t, i) => {
    if (n === 3 && i === 1) return; // a turning middle box has no run of its own
    skew = Math.max(skew, Math.abs(wrapPi(t - theta[0]! - ks[i]! * (Math.PI / 2))));
  });
  const skewDeg = Math.round((skew * 180) / Math.PI * 10) / 10;
  if (skewDeg > STAIR_SCAN_MAX_SKEW_DEG + 1e-9) {
    reasons.push({ code: 'SKEWED', value: skewDeg });
    lower('medium');
  }
  // Chaining: each flight starts near where the previous one ended.
  let chain = 0;
  const midRise = n === 3 ? flights[1]!.top - flights[1]!.bottom : 0;
  for (let i = 1; i < n; i++) {
    const gap = flights[i]!.bottom - flights[i - 1]!.top;
    // A winder turn rises through its own box: the last box of a three-box stair that starts inside it (a negative gap no deeper
    // than the turn's rise) is the other half of the turn, not a break in the chain.
    if (i === 2 && midRise > STAIR_SCAN_WINDER_MIN_RISE && gap < 0 && -gap <= midRise + 0.05) continue;
    if (Math.abs(gap) > Math.abs(chain)) chain = gap;
  }
  if (Math.abs(chain) > STAIR_SCAN_CHAIN_TOLERANCE + 1e-9) {
    reasons.push({ code: 'CHAIN_GAP', value: mm(chain) });
    lower('medium');
  }

  // 5. Type.
  const wrap4 = (k: number) => ((k % 4) + 4) % 4; // 0, 1 (a quarter clockwise on a plan with z down = RIGHT), 2, 3 (= LEFT)
  const turnOf = (k: number): 'LEFT' | 'RIGHT' => (wrap4(k) === 1 ? 'RIGHT' : 'LEFT');
  let type: 'STRAIGHT' | 'L' | 'U';
  let turn: 'LEFT' | 'RIGHT' = 'LEFT';
  let winders = false;
  let mid: number | null = null; // index of a turning middle box (3 flights)
  if (n === 1) type = 'STRAIGHT';
  else if (n === 2) {
    const d = wrap4(ks[1]! - ks[0]!);
    if (d === 0) type = 'STRAIGHT';
    else if (d === 2) type = 'U';
    else {
      type = 'L';
      turn = turnOf(d);
    }
  } else if (n === 3) {
    // First and last decide; the middle box is the turn (winders when it rises more than 0.3 m, else a flat landing).
    const total = wrap4(ks[2]! - ks[0]!);
    if (total === 2) type = 'U';
    else if (total === 1 || total === 3) {
      type = 'L';
      turn = turnOf(total);
    } else return fail(n, { code: 'LAYOUT_UNRECOGNISED', value: n });
    mid = 1;
    winders = flights[1]!.top - flights[1]!.bottom > STAIR_SCAN_WINDER_MIN_RISE;
  } else return fail(n, { code: 'LAYOUT_UNRECOGNISED', value: n });

  const first = flights[0]!;
  if (type === 'U') {
    // The turn side is the side the other flight lies on.
    const h = headings[0]!;
    const lat = dot([flights[n - 1]!.centre[0] - first.centre[0], flights[n - 1]!.centre[1] - first.centre[1]], [h[1], -h[0]]);
    turn = lat >= 0 ? 'LEFT' : 'RIGHT';
  }
  const lastIdx = n - 1;
  const ends = n === 1 ? [0] : [0, n - 1];
  const widths = ends.map((i) => runs[i]!.across);
  const width = clamp(cm(widths.reduce((a, b) => a + b, 0) / widths.length), 0.5, 3);
  // The end boxes of a three-box stair include the turn: only what lies beyond the middle box is flight.
  const spanOf = (f: Flight, axis: Vec2): [number, number] => {
    const ps = f.members.flatMap(boxRing).map((q) => dot(q, axis));
    return [Math.min(...ps), Math.max(...ps)];
  };
  const beyondMiddle = (i: number): number => {
    if (n !== 3) return runs[i]!.len;
    const a = spanOf(flights[i]!, runs[i]!.axis);
    const m = spanOf(flights[1]!, runs[i]!.axis);
    return Math.max(0.1, runs[i]!.len - Math.max(0, Math.min(a[1], m[1]) - Math.max(a[0], m[0])));
  };
  const L1 = beyondMiddle(0);
  const L2 = n > 1 ? beyondMiddle(lastIdx) : 0;

  // 6. Risers, tread depth, split, gap, landing. The riser count is the user's choice: the current draft's count stays (while its
  // riser height is buildable), an observed (counted or derived) count may replace it, and only a stair without a usable draft takes the estimate.
  // A STRAIGHT draft's per-step list stays only for a STRAIGHT suggestion (the steps then also give the riser count).
  const b = input.base;
  const riseEach = STAIR_TARGET_RISE;
  const keepSteps = !!b?.steps && b.steps.length > 0 && b.type === 'STRAIGHT' && type === 'STRAIGHT' && observedCount === undefined;
  const baseCount = keepSteps ? b!.steps!.length : b?.riserCount;
  const baseUsable = baseCount !== undefined && Number.isInteger(baseCount) && baseCount >= STAIR_MIN_RISERS && baseCount <= STAIR_MAX_RISERS && (keepSteps || (rise / baseCount >= 0.1 - 1e-9 && rise / baseCount <= 0.25 + 1e-9));
  let riserCount = clamp(Math.round(rise / riseEach), STAIR_MIN_RISERS, STAIR_MAX_RISERS);
  if (observedCount !== undefined) riserCount = clamp(observedCount, STAIR_MIN_RISERS, STAIR_MAX_RISERS);
  else if (baseUsable) riserCount = baseCount!;
  else reasons.push({ code: 'RISERS_ESTIMATED', value: riserCount });
  if (b?.steps && !keepSteps) reasons.push({ code: 'STEPS_DROPPED' });
  const riserH = rise / riserCount;
  const h0 = headings[0]!;
  const perp: Vec2 = [h0[1], -h0[0]]; // the left of the first heading
  const turnSide: Vec2 = turn === 'RIGHT' ? [-perp[0], -perp[1]] : perp;
  let flightSplit: number | undefined;
  let flightGap: number | undefined;
  let landingDepth: number | undefined;
  let landing: StairParams['landing'] | undefined;
  let treads = Math.max(1, riserCount - 1);
  let walking = L1;
  if (type !== 'STRAIGHT') {
    const share = L1 / Math.max(L1 + L2, 0.1);
    flightSplit = clamp(Math.round(riserCount * share), 1, riserCount - 1);
    landingDepth = clamp(width, 0.5, 3);
    treads = Math.max(1, riserCount - 2);
    if (n === 2) walking = type === 'L' ? L1 + L2 - width : L1 + L2;
    else walking = L1 + L2;
    if (type === 'U') {
      const lat = Math.abs(dot([flights[lastIdx]!.centre[0] - first.centre[0], flights[lastIdx]!.centre[1] - first.centre[1]], turnSide));
      flightGap = clamp(cm(lat - width), 0, 0.5);
    }
    if (mid !== null) {
      const m = flights[mid]!;
      if (winders) {
        const midRisers = (m.top - m.bottom) / riserH;
        const perQuarter = clamp(Math.round(type === 'U' ? midRisers / 2 : midRisers), 2, 4);
        const count = perQuarter * (type === 'U' ? 2 : 1);
        if (riserCount - count < 2) {
          reasons.push({ code: 'WINDERS_DROPPED' });
        } else {
          landing = { kind: 'WINDERS', winderCount: perQuarter };
          flightSplit = clamp(Math.round((riserCount - count) * share), 1, riserCount - count - 1);
          treads = Math.max(1, riserCount - count - 1);
          if (type === 'U') flightGap = Math.max(flightGap ?? 0, 0.2);
        }
      }
      if (!landing) {
        // A flat landing as deep as the middle box along the first flight's heading.
        const along = m.members.flatMap(boxRing).map((q) => dot(q, h0));
        landingDepth = clamp(Math.max(width, Math.max(...along) - Math.min(...along)), 0.5, 3);
        landing = { kind: 'LANDING' };
      }
    } else landing = { kind: 'LANDING' };
  }
  // LV-6: the going measured along a straight run replaces the tread the boxes give (STRAIGHT; an L or U when the runs hold at least
  // half of its treads: the number of runs says nothing, one flight can split into two runs). A stair with winders keeps its guess (wedges look like treads to the evidence, spec 5.3), and so
  // does a winder turn fitted below (the reason goes with it).
  const evGoing = ev?.observed && ev.going !== undefined && finite(ev.going) && ev.going > 0 ? ev.going : undefined;
  const goingUsed = evGoing !== undefined && landing?.kind !== 'WINDERS' && (type === 'STRAIGHT' || ev!.goingTreads === undefined || ev!.goingTreads * 2 >= treads - 1e-9);
  const rawTread = goingUsed ? evGoing! : walking / treads;
  if (goingUsed) {
    reasons.push({ code: 'EVIDENCE_GOING_USED', value: mm(evGoing!) });
    if (ev!.goingSpread !== undefined && ev!.goingSpread > 0.03 + 1e-9) lower('medium');
  }
  const treadDepth = clamp(mm(rawTread), 0.15, 0.5);
  if (Math.abs(treadDepth - rawTread) > 0.005) reasons.push({ code: 'TREAD_CLAMPED', value: mm(rawTread) });

  // 7. Params: the foot of the first flight at its box's lower end, on its centre line.
  const half = L1 / 2;
  const origin: [number, number] = [first.centre[0] - h0[0] * half, first.centre[1] - h0[1] * half];
  const direction = Math.atan2(-h0[1], h0[0]);
  const keep: Partial<StairParams> = { width, riserCount, treadDepth, origin, direction };
  if (type !== 'STRAIGHT') {
    keep.turn = turn;
    if (flightSplit !== undefined) keep.flightSplit = flightSplit;
    if (landingDepth !== undefined) keep.landingDepth = landingDepth;
    if (flightGap !== undefined) keep.flightGap = flightGap;
  }
  if (b) for (const k of ['nosing', 'openRisers', 'wallSide'] as const) if (b[k] !== undefined) (keep as Record<string, unknown>)[k] = b[k];
  let params: StairParams = defaultStairParams(type, rise, keep);
  if (keepSteps) params = { ...params, steps: b!.steps!.map((st) => ({ ...st })) };
  if (landing) params = { ...params, landing: landing.kind === 'WINDERS' && b?.landing?.kind === 'WINDERS' && b.landing.innerRadius !== undefined ? { ...landing, innerRadius: b.landing.innerRadius } : landing };
  // The current draft's railings and well are kept when compatible (`wellOwn`: a well the suggestion chose itself stays unless the draft has one).
  const styled = (p: StairParams, wellOwn?: StairParams['well']): StairParams => {
    let out = p;
    if (b && !(b.type === 'SPIRAL' || b.type === 'HELICAL')) {
      if (b.railings !== undefined) out = { ...out, railings: b.railings };
      const gap = out.flightGap ?? 0;
      const w = b.well;
      if (w && type === 'U' && gap > 0 && !(w.mode === 'COLUMN' && w.column && w.column.size >= gap - 1e-9)) out = { ...out, well: w };
      else if (wellOwn) out = { ...out, well: wellOwn };
    } else if (wellOwn) out = { ...out, well: wellOwn };
    if (out.landing !== undefined || out.well !== undefined || out.railings !== undefined) out = { ...out, version: 2 };
    return out;
  };
  params = styled(params);

  // 8. Placement checks: the boxes' union covered by the footprint, the footprint inside the hall. A stair that does not fit but is
  // Assess the reading without changing its dimensions to fit the hall.
  const parsed = StairParamsSchema.safeParse(params);
  if (!parsed.success) return fail(n, { code: 'LAYOUT_UNRECOGNISED', value: n });
  params = parsed.data;
  const union = (() => {
    try {
      const [firstBox, ...otherBoxes] = boxes.map((o) => [toRing(boxRing(o))] as [Ring]);
      return pc.union(firstBox!, ...otherBoxes);
    } catch {
      return null;
    }
  })();
  const unionArea = union ? mpArea(union) : 0;
  interface Assessment {
    degenerate: boolean;
    /** null: the union could not be computed. */
    coverage: number | null;
    /** Share of the footprint inside the hall; null when it fits. */
    outside: number | null;
  }
  const assess = (p: StairParams): Assessment => {
    const footprint = stairLayout(p, 0, rise).footprint;
    if (footprint.length < 3) return { degenerate: true, coverage: null, outside: null };
    let share: number | null = null;
    if (union) {
      try {
        share = unionArea > 1e-9 ? mpArea(pc.intersection([toRing(footprint)], union)) / unionArea : 0;
      } catch {
        share = null;
      }
    }
    let outside: number | null = null;
    if (!stairFits(p, input.hallPolygon, 0, rise)) {
      const fpArea = polygonArea(footprint);
      outside = fpArea > 1e-9 ? polygonIntersectionArea(footprint, input.hallPolygon) / fpArea : 0;
    }
    return { degenerate: false, coverage: share, outside };
  };
  let a = assess(params);
  // A winder U-turn read from the end boxes' spans does not fit its hall or the boxes: size it from the whole turn instead.
  let treadFloor = STAIR_SCAN_MIN_TREAD;
  if (type === 'U' && mid !== null && landing?.kind === 'WINDERS' && (a.degenerate || a.outside !== null || (a.coverage !== null && a.coverage < STAIR_SCAN_MIN_COVERAGE))) {
    const fit = fitWindersTurn({
      hall: input.hallPolygon, rise, riserCount, h0, turn, first, last: flights[lastIdx]!, mid: flights[mid]!, widthHint: width,
      winderHint: landing.winderCount ?? 3, union, unionArea, keep: Object.fromEntries((['nosing', 'openRisers', 'wallSide'] as const).filter((k) => b?.[k] !== undefined).map((k) => [k, b![k]])),
    });
    if (fit) {
      for (let k = reasons.length - 1; k >= 0; k--) if (reasons[k]!.code === 'TREAD_CLAMPED') reasons.splice(k, 1);
      params = styled(fit.params, fit.params.well);
      const parsedFit = StairParamsSchema.safeParse(params);
      if (parsedFit.success) {
        params = parsedFit.data;
        a = assess(params);
        if (fit.widthReduced) reasons.push({ code: 'WIDTH_REDUCED', value: params.width });
        if (params.treadDepth < STAIR_SCAN_MIN_TREAD - 1e-9) {
          // The boxes do not measure the tread (the turn is most of the rise); the hall asked for a steeper one: allowed down to the editor's limit, never high.
          treadFloor = STAIR_TREAD_EDITOR_MIN;
          reasons.push({ code: 'TREAD_ESTIMATED', value: params.treadDepth });
          lower('medium');
        } else if (fit.layoutAdjusted) reasons.push({ code: 'LAYOUT_ADJUSTED' });
      }
    }
  }
  let rankingCap: StairScanConfidence = cap;
  if (a.degenerate) {
    reasons.push({ code: 'LAYOUT_UNRECOGNISED', value: n });
    lower('low');
  } else {
    if (a.coverage === null) {
      reasons.push({ code: 'LOW_COVERAGE', value: 0 });
      lower('low');
    } else {
      coverage = a.coverage;
      if (a.coverage < STAIR_SCAN_MIN_COVERAGE) {
        reasons.push({ code: 'LOW_COVERAGE', value: Math.round(a.coverage * 100) / 100 });
        lower(a.coverage < 0.4 ? 'low' : 'medium');
      }
    }
    rankingCap = cap;
    if (a.outside !== null) {
      reasons.push({ code: 'OUTSIDE_HALL', value: Math.round(a.outside * 100) / 100 });
      lower(a.outside >= STAIR_SCAN_MIN_INSIDE ? 'medium' : 'low');
    }
  }
  // 9. Usability gate on the suggestion: an unbuildable-looking reading is not offered, the next-ranked one may be.
  const tooShort = params.treadDepth < treadFloor - 1e-9;
  const tooWide = params.width > STAIR_SCAN_MAX_WIDTH + 1e-9 && !ends.every((i) => runs[i]!.across >= STAIR_SCAN_MAX_WIDTH - 1e-9);
  if (tooShort || tooWide) {
    reasons.push(tooShort ? { code: 'TREAD_TOO_SHORT', value: mm(params.treadDepth) } : { code: 'WIDTH_IMPLAUSIBLE', value: mm(params.width) });
    // `gatedCap`: what the reading would have been without the gate; the best refused reading is the one that fits best (it explains).
    return { result: { params: null, confidence: 'low', reasons, riseMismatch, flights: n }, coverage, mismatch: goingError, gatedCap: rankingCap, rankingCap };
  }
  return { result: { params, confidence: cap, reasons, riseMismatch, flights: n }, coverage, mismatch: goingError, rankingCap };
  };

  const choices: (readonly (0 | 1)[] | null)[] = [null];
  if (n <= 3) for (let mask = 0; mask < 1 << n; mask++) choices.push(Array.from({ length: n }, (_, i) => ((mask >> i) & 1) as 0 | 1));
  // A reading with params ranks by confidence; one refused by the usability gate ranks below all of them (by what it would have been).
  const score = (r: Reading) => (r.result.params ? rank[r.rankingCap ?? r.result.confidence] : r.gatedCap ? -0.9 + rank[r.gatedCap] * 0.1 : -1);
  const better = (r: Reading, cur: Reading) => (score(r) !== score(cur) ? score(r) > score(cur) : Math.abs(r.mismatch - cur.mismatch) > 1e-6 ? r.mismatch < cur.mismatch : r.coverage > cur.coverage + 1e-6);
  const readings: Reading[] = choices.map((choice) => reading(choice));
  let best: Reading | null = null;
  for (const r of readings) if (!best || better(r, best)) best = r;
  return best!.result;
}

/** The most stairs boxes a room view carries (a stair has a handful; the cap keeps a damaged document from bloating the home read). */
export const STAIR_SCAN_MAX_OBJECTS = 12;

/**
 * The slim, geometry-and-category-only list the home read carries (CON-12: no ids, colours, textures, attributes): the
 * visible captured stairs of a room document as `StairScanObject`s with the category resolved to `structure.stairs`.
 * Anything that is not a finite box is skipped. `objects` is untrusted (parsed JSON).
 */
export function stairScanObjectsOf(objects: readonly unknown[]): StairScanObject[] {
  const out: StairScanObject[] = [];
  for (const item of objects) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    if (typeof o.category !== 'string' || o.visible === false) continue;
    if (toCaptureKey(o.category, undefined, typeof o.rawCategory === 'string' ? o.rawCategory : undefined) !== 'structure.stairs') continue;
    const p = o.position as Record<string, unknown> | null | undefined;
    const nums = [o.width, o.depth, o.height, o.rotationY, p?.x, p?.y, p?.z];
    if (!nums.every((v) => typeof v === 'number' && Number.isFinite(v)) || (o.width as number) <= 0 || (o.depth as number) <= 0 || (o.height as number) <= 0) continue;
    out.push({
      category: 'structure.stairs',
      width: o.width as number,
      depth: o.depth as number,
      height: o.height as number,
      position: { x: p!.x as number, y: p!.y as number, z: p!.z as number },
      rotationY: o.rotationY as number,
    });
    if (out.length >= STAIR_SCAN_MAX_OBJECTS) break;
  }
  return out;
}

const INFO_REASONS: ReadonlySet<StairScanReasonCode> = new Set<StairScanReasonCode>([
  'LOW_BOX_IGNORED', 'RAISED_AREA_BOX_IGNORED', 'BOXES_MERGED', 'RISERS_ESTIMATED', 'EVIDENCE_NOT_OBSERVED', 'EVIDENCE_RISERS_COUNTED', 'EVIDENCE_GOING_USED',
]);
const ALWAYS_NOTED: ReadonlySet<StairScanReasonCode> = new Set<StairScanReasonCode>([
  'STEPS_DROPPED', 'TREAD_ESTIMATED', 'EVIDENCE_RISERS_DERIVED', 'EVIDENCE_RISERS_AMBIGUOUS', 'EVIDENCE_RISE_DIFFERS', 'EVIDENCE_END_RISER_DIFFERS',
  'EVIDENCE_TOP_UNCERTAIN', 'EVIDENCE_FIT_POOR',
]);
/**
 * The reasons a person should read: for a high-confidence suggestion only `ALWAYS_NOTED` (what it did to the draft, a size it guessed,
 * or what the scan evidence says that the person must check; the housekeeping and information reasons never count), else every reason
 * that is not housekeeping or information. A suggestion without params always lists its reasons.
 */
export function stairScanNotes(result: Pick<StairScanResult, 'params' | 'confidence' | 'reasons'>): StairScanReason[] {
  // Two reasons say what the suggestion did to the person's own draft or measurements: they are shown at any confidence.
  if (result.params && result.confidence === 'high') return result.reasons.filter((r) => ALWAYS_NOTED.has(r.code));
  return result.reasons.filter((r) => !INFO_REASONS.has(r.code));
}

/** The guessed tread depth (m) of a suggestion whose tread was not measured (`TREAD_ESTIMATED`), else null: the editors show it as its own warning. */
export function stairScanEstimatedTread(result: Pick<StairScanResult, 'params' | 'reasons'>): number | null {
  if (!result.params) return null;
  const r = result.reasons.find((x) => x.code === 'TREAD_ESTIMATED');
  return r ? (r.value ?? result.params.treadDepth) : null;
}

// ---- the suggestion for a space (home frame) -------------------------------------------------------------------------

/** What the editor and the seed need of a space: its scanned stair objects, raised areas and polygon, in the room frame. */
export interface StairScanSpace {
  x: number;
  z: number;
  rotationY: number;
  elevation: number;
  room: {
    floorPolygon: readonly Vec2[];
    stairObjects?: readonly StairScanObject[];
    raisedAreas?: readonly StairScanArea[];
    /** LV-6: the scan evidence of the room's stairs (at most two); bound to a stair by its ROI (`pickStairEvidence`). */
    stairEvidence?: readonly StairEvidence[];
  };
}

/** True when the space's room has at least one stairs box the scan can read (visible, structure.stairs, tall enough). */
export function hasStairScanObjects(space: Pick<StairScanSpace, 'room'> | null | undefined): boolean {
  return !!space?.room.stairObjects?.some((o) => isStairObject(o) && o.height >= STAIR_SCAN_MIN_HEIGHT);
}

export interface StairScanSuggestion extends StairScanResult {
  /**
   * `params` moved into the home frame (the editor and the connection store the home frame). Null (like `params`) when the
   * boxes were not recognised OR the suggested stair does not fit the hall (`fits` false, reason OUTSIDE_HALL): the editor
   * then explains instead of replacing the draft with a stair that stands in the walls.
   */
  homeParams: StairParams | null;
  /** False when the recognised stair does not fit the hall; `params` and `homeParams` are then null. */
  fits: boolean;
  /** LV-6: the summary of the evidence bound to this stair (what the scan saw: treads, mean riser, runs), for the UI's lines. */
  evidence?: StairEvidenceSummary;
}

/**
 * Which evidence belongs to the room's stairs (LV-6 5.5): the one whose ROI holds the largest share of the flight boxes' area,
 * `sum area(box in roi) / sum area(box)` over the visible stairs boxes of at least `STAIR_SCAN_MIN_HEIGHT`; none under
 * `STAIR_EVIDENCE_MIN_OVERLAP`. A poor fit cannot be placed by its ROI: it is bound only when it is the room's one evidence (nothing
 * to confuse it with); with several, a poor best candidate binds nothing (`poorUnbound`). Pure; the box list is the stair's, not an index.
 */
export function pickStairEvidence(
  objects: readonly StairScanObject[],
  evidences: readonly StairEvidence[] | undefined,
  raisedAreas?: readonly StairScanArea[],
): { evidence: StairEvidence | null; overlap: number; poorUnbound: boolean } {
  type Picked = { evidence: StairEvidence | null; overlap: number; poorUnbound: boolean };
  const none: Picked = { evidence: null, overlap: 0, poorUnbound: false };
  if (!evidences || evidences.length === 0) return none;
  const list = evidences.slice(0, STAIR_EVIDENCE_MAX_PER_ROOM);
  // The flight boxes the reading takes: a box that is a raised platform is not one.
  const boxes = objects.filter((o) => isStairObject(o) && o.height >= STAIR_SCAN_MIN_HEIGHT && finite(o.width) && finite(o.depth) && o.width > 0 && o.depth > 0 && [o.position.x, o.position.z, o.rotationY].every(finite) && !(raisedAreas && matchesRaisedArea(o, raisedAreas)));
  const total = boxes.reduce((a, o) => a + o.width * o.depth, 0);
  if (total <= 1e-9) return none;
  let overlap = 0;
  let bestEvidence: StairEvidence | null = null;
  for (const e of list) {
    const roi = Array.isArray(e?.roi) ? e.roi.filter((q) => Array.isArray(q) && finite(q[0]) && finite(q[1])) : [];
    if (roi.length < 3) continue;
    const share = boxes.reduce((a, o) => a + polygonIntersectionArea(boxRing(o), roi), 0) / total;
    if (!bestEvidence || share > overlap + 1e-12) {
      bestEvidence = e;
      overlap = share;
    }
  }
  if (!bestEvidence) return none;
  if (stairEvidenceFitPoor(bestEvidence)) {
    // A poor fit: its ROI may be off, so the usual overlap cannot be asked for. The room's only evidence is still bound when its ROI
    // touches the boxes at all (the lower floor); anything else binds nothing and says so.
    if (list.length === 1 && overlap >= STAIR_EVIDENCE_MIN_OVERLAP_POOR - 1e-12) return { evidence: bestEvidence, overlap, poorUnbound: false };
    return { evidence: null, overlap, poorUnbound: true };
  }
  if (overlap < STAIR_EVIDENCE_MIN_OVERLAP - 1e-12) return { evidence: null, overlap, poorUnbound: false };
  return { evidence: bestEvidence, overlap, poorUnbound: false };
}

/** The reading's evidence input from a summary: only a counted or derived count is a riser count; an ambiguous one is a note. */
export function stairScanEvidenceOf(summary: StairEvidenceSummary, applyDerived: boolean = STAIR_EVIDENCE_APPLY_DERIVED): StairScanEvidence {
  if (!summary.observed) return { observed: false, reasons: summary.reasons };
  // A counted count is applied; a derived one only once the probe allows it (until then it stays a note).
  const count = summary.count.kind === 'counted' || (summary.count.kind === 'derived' && applyDerived) ? summary.count.value : undefined;
  return {
    observed: true,
    ...(count !== undefined ? { riserCount: count } : {}),
    ...(summary.meanRiser !== undefined ? { meanRiser: summary.meanRiser } : {}),
    ...(summary.going !== undefined ? { going: summary.going, ...(summary.goingTreads !== undefined ? { goingTreads: summary.goingTreads } : {}) } : {}),
    ...(summary.goingSpread !== undefined ? { goingSpread: summary.goingSpread } : {}),
    reasons: summary.reasons,
  };
}

/**
 * `stairFromScanObjects` for a placed space: the room-frame result carried into the home frame (origin by `spaceToHome`,
 * direction by the space's rotation). Null when the room has no stairs box. `rise` is the floor-to-floor of the stair's two spaces.
 */
export function stairSuggestionForSpace(
  space: StairScanSpace,
  levelElevation: number,
  rise: number | null,
  base?: StairParams,
): StairScanSuggestion | null {
  if (!hasStairScanObjects(space) || space.room.floorPolygon.length < 3) return null;
  const picked = pickStairEvidence(space.room.stairObjects ?? [], space.room.stairEvidence, space.room.raisedAreas);
  const summary = picked.evidence ? stairEvidenceSummary(picked.evidence, rise) : undefined;
  const evidence: StairScanEvidence | undefined = summary ? stairScanEvidenceOf(summary) : picked.poorUnbound ? { observed: false, reasons: [{ code: 'EVIDENCE_FIT_POOR' }] } : undefined;
  const result = stairFromScanObjects({
    objects: space.room.stairObjects ?? [],
    hallPolygon: space.room.floorPolygon,
    rise: rise ?? 0,
    ...(base ? { base } : {}),
    ...(space.room.raisedAreas ? { raisedAreas: space.room.raisedAreas } : {}),
    ...(evidence ? { evidence } : {}),
  });
  const fits = !result.reasons.some((r) => r.code === 'OUTSIDE_HALL');
  if (!result.params || !fits) return { ...result, params: null, homeParams: null, fits, ...(summary ? { evidence: summary } : {}) };
  const h = spaceToHome(space, levelElevation, result.params.origin);
  const homeParams: StairParams = { ...result.params, origin: [h.x, h.z], direction: result.params.direction + space.rotationY };
  return { ...result, homeParams, fits, ...(summary ? { evidence: summary } : {}) };
}


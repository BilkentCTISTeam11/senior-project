/**
 * LV-8d: the ceiling frame's cross-section ("profile"): a polyline from the wall inward, `[{ run, drop }, ...]` (see
 * `FrameStep` in scene-schema). Pure and a leaf module (imports only geometry helpers), so `ceilingAreas`, `ceilingSurface`
 * and `extrude` can all use it.
 *
 * Band `k` is the entry `k` with `run > 0`: it spans ring `k - 1` to ring `k`, where `ring -1` is the room outline and ring `k`
 * is the outline inset by the cumulative run through entry `k`. A `run: 0` entry is a vertical step on the ring it stands on (it
 * reuses the previous ring). The same `k` is the `ring` of a face and a frame top mesh and the plane key `frame:k`.
 *
 * Every function that reads a frame's height or width goes through {@link frameMaxDrop} and {@link frameTotalRun}: a frame with
 * a profile carries server-derived `width` / `elevation` that the engine never trusts. When the profile is invalid or no longer
 * fits the room (the outline was edited later), the readers fall back to {@link legacyFrameOf}: one flat band of the total run
 * at the max drop. Nothing here throws on a stored profile.
 */
import { type CeilingFrame, type FrameStep, type Vec2 } from '@keyif/scene-schema';
import { footprintInsidePolygon } from './geometry';
import { offsetPolygon, offsetPolygonPerEdge } from './offset';
import { ensureCounterClockwise, polygonArea, validatePolygon } from './polygon';

/** Largest number of profile entries (a validator check; the schema has no cap). */
export const FRAME_PROFILE_MAX_STEPS = 8;
/** A `run` is 0 (a vertical step) or at least this, metres. */
export const FRAME_MIN_RUN = 0.02;
/** The largest drop must reach this, metres; a riser must change the drop by at least this. */
export const FRAME_MIN_DROP = 0.02;
/** The same slope range as a LV-5e CHAMFER, degrees. */
export const FRAME_MIN_ANGLE = 5;
export const FRAME_MAX_ANGLE = 85;
/** Two drops this close (m) are the same height: the band is flat. */
const FLAT_EPS = 1e-6;
/** The smallest region (m2) of an exact inset of a ceiling (the open centre of a frame, a dropped area, the rest of a split). */
export const MIN_REGION_AREA = 0.05;

/** LV-8d-3: the thickness range of a slab (a thin drop with air above it), metres. */
export const SLAB_MIN_THICKNESS = 0.01;
export const SLAB_MAX_THICKNESS = 0.3;
/** LV-8d-3: the least air between the slab's top and the main ceiling (`drop - thickness`), metres. */
export const SLAB_MIN_AIR = 0.02;
/** LV-8d-3: a slab AREA keeps this far from every wall, metres (frame lips never touch a wall: a solid band precedes them). */
export const SLAB_MIN_WALL_GAP = 0.1;

/** LV-8d-3: why a `thickness` is refused (`CEILING_SLAB_INVALID.reason`). */
export type SlabReason =
  | 'THICKNESS_RANGE'
  | 'SLAB_ON_SLOPE'
  | 'SLAB_ON_RISER'
  | 'SLAB_ON_RING'
  | 'SLAB_ON_SPLIT'
  | 'SLAB_AT_WALL'
  | 'SLAB_OVERLAP'
  | 'SLAB_NOT_LAST'
  | 'SLAB_NEEDS_LEDGE';

export const SLAB_REASON_TEXT: Record<SlabReason, string> = {
  THICKNESS_RANGE: 'A slab must be 1 to 30 cm thick and leave at least 2 cm of air above it.',
  SLAB_ON_SLOPE: 'A slab cannot have a sloped edge.',
  SLAB_ON_RISER: 'A slab cannot be a vertical step.',
  SLAB_ON_RING: 'A slab cannot have holes.',
  SLAB_ON_SPLIT: 'A slab cannot be a step zone (split or band).',
  SLAB_AT_WALL: 'A slab must keep at least 10 cm from every wall.',
  SLAB_OVERLAP: 'A slab cannot overlap another dropped area or the ceiling frame.',
  SLAB_NOT_LAST: 'Only the last entry of a ceiling frame profile can be a slab, and only one.',
  SLAB_NEEDS_LEDGE: 'A slab lip needs a flat solid ledge of the same drop before it.',
};

/** LV-8d-3: a `thickness` is present (`undefined` and a stored `null` mean a solid drop). */
export const hasThickness = (v: unknown): boolean => v !== undefined && v !== null;

/** LV-8d-3: `THICKNESS_RANGE` when `thickness` is not a finite number in range or leaves less than 2 cm of air under `drop`. */
export function slabRangeIssue(thickness: unknown, drop: unknown): 'THICKNESS_RANGE' | null {
  if (typeof thickness !== 'number' || !Number.isFinite(thickness)) return 'THICKNESS_RANGE';
  if (thickness < SLAB_MIN_THICKNESS - 1e-9 || thickness > SLAB_MAX_THICKNESS + 1e-9) return 'THICKNESS_RANGE';
  if (typeof drop !== 'number' || !Number.isFinite(drop) || drop - thickness < SLAB_MIN_AIR - 1e-9) return 'THICKNESS_RANGE';
  return null;
}

/** LV-8d-3: the slab entry of a profile: its index `k` (the band's entry index) and thickness. */
export interface FrameSlab {
  k: number;
  thickness: number;
}

/**
 * LV-8d-3: the reason a profile's slab marking is refused, or `null` (no slab entry, or a valid one). Checked on the first
 * entry that carries a `thickness`: `THICKNESS_RANGE`, `SLAB_ON_RISER` (`run: 0`), `SLAB_NOT_LAST` (another entry follows or
 * another carries a thickness: exactly one slab entry, the last), `SLAB_ON_SLOPE` (its drop differs from the one before),
 * `SLAB_NEEDS_LEDGE` (no entry before it, or that one is a vertical step, or not flat: the ledge is a solid flat band with
 * `run > 0` at the SAME drop). Garbage entries never throw.
 */
export function slabReasonOfSteps(steps: readonly FrameStep[]): SlabReason | null {
  const s = steps.findIndex((e) => hasThickness(e?.thickness));
  if (s < 0) return null;
  const step = steps[s]!;
  if (slabRangeIssue(step.thickness, step.drop)) return 'THICKNESS_RANGE';
  if (!(step.run > 0)) return 'SLAB_ON_RISER';
  if (s !== steps.length - 1 || steps.some((e, i) => i !== s && hasThickness(e?.thickness))) return 'SLAB_NOT_LAST';
  const before = s > 0 ? steps[s - 1]! : undefined;
  const beforeDrop = before ? before.drop : 0;
  if (Math.abs(step.drop - beforeDrop) >= FLAT_EPS) return 'SLAB_ON_SLOPE';
  if (!before || !(before.run > 0)) return 'SLAB_NEEDS_LEDGE';
  const ledgeStart = s > 1 ? steps[s - 2]!.drop : 0;
  if (Math.abs(before.drop - ledgeStart) >= FLAT_EPS) return 'SLAB_NEEDS_LEDGE';
  return null;
}

/** LV-8d-3: the valid slab entry of a profile, or `null` (none, or refused: a refused slab is drawn as its solid twin). */
export function slabOfSteps(steps: readonly FrameStep[]): FrameSlab | null {
  if (!Array.isArray(steps) || slabReasonOfSteps(steps) !== null) return null;
  const k = steps.findIndex((e) => hasThickness(e?.thickness));
  return k < 0 ? null : { k, thickness: steps[k]!.thickness as number };
}

/** LV-8d-3: {@link slabReasonOfSteps} for a frame (`null` for a frame without a profile). */
export function frameSlabReason(frame: Pick<CeilingFrame, 'profile'>): SlabReason | null {
  return hasFrameProfile(frame) ? slabReasonOfSteps(frame.profile) : null;
}

/** LV-8d-3: {@link slabOfSteps} for a frame (`null` for a frame without a profile). */
export function frameSlabOf(frame: Pick<CeilingFrame, 'profile'> | undefined | null): FrameSlab | null {
  return hasFrameProfile(frame) ? slabOfSteps(frame.profile) : null;
}

export type FrameProfileReason =
  | 'EMPTY'
  | 'TOO_MANY'
  | 'RUN_RANGE'
  | 'NO_WIDTH'
  | 'DOUBLE_RISER'
  | 'NO_DROP'
  | 'SLOPE_ANGLE'
  | 'WITH_TRANSITION'
  | 'ZERO_RISER'
  | 'TRAILING_RISER'
  | 'FLAT_AT_CEILING';

/** Why a ring does not fit the room (`CEILING_FRAME_TOO_WIDE.reason`). */
export type FrameRingReason = 'MITRE_TOO_LONG' | 'DEGENERATE' | 'PARALLEL' | 'NESTING';

export type FrameProfileResult =
  | {
      ok: true;
      /** The counter-clockwise room outline (`ring -1`). */
      poly: Vec2[];
      /** `rings[k]` = the outline inset by the cumulative run through entry `k`; a `run: 0` entry reuses the previous ring. */
      rings: Vec2[][];
      steps: FrameStep[];
      /** The last ring: the open centre. */
      open: Vec2[];
    }
  | { ok: false; code: 'CEILING_FRAME_PROFILE_INVALID'; reason: FrameProfileReason; message: string }
  | { ok: false; code: 'CEILING_FRAME_TOO_WIDE'; reason: FrameRingReason; message: string };

type FrameLike = Pick<CeilingFrame, 'width' | 'elevation'> & Partial<Pick<CeilingFrame, 'transition' | 'profile'>>;

/** True when the frame carries a profile (an array: a stored `null` or garbage counts as none). */
export function hasFrameProfile<T extends Partial<Pick<CeilingFrame, 'profile'>>>(frame: T | undefined | null): frame is T & { profile: FrameStep[] } {
  return Array.isArray(frame?.profile);
}

/**
 * The ONE gate for "this room's ceiling height comes from the faces, not the legacy point test": a transition on an area or the
 * frame, a frame profile, or ceiling members.
 */
export function usesCeilingFaces(room: {
  ceilingAreas: readonly { transition?: unknown }[];
  ceilingFrame?: Pick<CeilingFrame, 'transition' | 'profile'> | undefined;
  ceilingMembers?: readonly unknown[] | undefined;
}): boolean {
  return (
    room.ceilingAreas.some((a) => a.transition) ||
    !!room.ceilingFrame?.transition ||
    hasFrameProfile(room.ceilingFrame) ||
    !!room.ceilingMembers?.length
  );
}

const finiteOr0 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The largest drop: for a profile the max over its entries, else `elevation`. */
export function frameMaxDrop(frame: Pick<CeilingFrame, 'elevation'> & Partial<Pick<CeilingFrame, 'profile'>>): number {
  if (!hasFrameProfile(frame)) return frame.elevation;
  let max = 0;
  for (const step of frame.profile) max = Math.max(max, finiteOr0(step?.drop));
  return max;
}

/** The total run: for a profile the sum of its runs, else `width`. */
export function frameTotalRun(frame: Pick<CeilingFrame, 'width'> & Partial<Pick<CeilingFrame, 'profile'>>): number {
  if (!hasFrameProfile(frame)) return frame.width;
  let sum = 0;
  for (const step of frame.profile) sum += finiteOr0(step?.run);
  return sum;
}

/**
 * Whether the frame changes the ceiling at all: every frame without a profile does; a profile only when it has some run and some
 * drop. A degenerate stored profile (`[]`, `[{0,0}]`) is no frame for the plane model and the holes (no `frame` key, the main
 * ceiling is cut normally).
 */
export function hasFrameEffect(frame: CeilingFrame): boolean {
  return !hasFrameProfile(frame) || legacyFrameOf(frame) !== null;
}

/**
 * LV-8d §10.9: what the readers draw when a profile cannot be used (invalid, or no longer fits the room): the legacy flat band
 * of the total run at the max drop. `null` when that band has no effect (no run or no drop), so the ceiling stays flat. A frame
 * without a profile is returned as is.
 */
export function legacyFrameOf(frame: CeilingFrame): CeilingFrame | null {
  if (!hasFrameProfile(frame)) return frame;
  const width = frameTotalRun(frame);
  const elevation = frameMaxDrop(frame);
  return width > 0 && elevation > 0 ? { width, elevation } : null;
}

const REASON_TEXT: Record<FrameProfileReason, string> = {
  EMPTY: 'The ceiling frame profile needs at least one step.',
  TOO_MANY: `The ceiling frame profile can have at most ${FRAME_PROFILE_MAX_STEPS} steps.`,
  RUN_RANGE: 'A ceiling frame step must be vertical (width 0) or at least 2 cm wide.',
  NO_WIDTH: 'The ceiling frame profile needs some width.',
  DOUBLE_RISER: 'Two vertical steps in a row are one step; merge them.',
  NO_DROP: 'The ceiling frame profile must drop by at least 2 cm.',
  SLOPE_ANGLE: 'A sloped step must be between 5° and 85°.',
  WITH_TRANSITION: 'A ceiling frame with a profile cannot also have a sloped edge.',
  ZERO_RISER: 'A vertical step must change the drop by at least 2 cm.',
  TRAILING_RISER: 'The profile cannot end with a vertical step; it closes to the main ceiling by itself.',
  FLAT_AT_CEILING: 'A step cannot lie flat at the main ceiling height.',
};

const RING_TEXT: Record<FrameRingReason, string> = {
  MITRE_TOO_LONG: 'The ceiling frame profile is too wide for a sharp corner of this room.',
  DEGENERATE: 'The ceiling frame profile does not fit this room shape.',
  PARALLEL: 'The ceiling frame profile does not fit this room shape (collinear walls).',
  NESTING: 'The ceiling frame profile must leave an open centre.',
};

const invalid = (reason: FrameProfileReason): { reason: FrameProfileReason; message: string } => ({ reason, message: REASON_TEXT[reason] });

/**
 * The rules of a profile that need no room (the first failure): `WITH_TRANSITION`, `EMPTY`, `TOO_MANY`, `RUN_RANGE`, `NO_WIDTH`,
 * `NO_DROP`, `DOUBLE_RISER`, `TRAILING_RISER`, `ZERO_RISER`, `FLAT_AT_CEILING`, then `SLOPE_ANGLE` on the delta between
 * consecutive drops over the entry's run (the first entry from drop 0). A non-finite or negative drop counts as `NO_DROP`
 * (the schema never lets one through). `null` when the profile is fine, or when the frame has none.
 */
export function validateFrameProfile(frame: FrameLike): { reason: FrameProfileReason; message: string } | null {
  if (!hasFrameProfile(frame)) return null;
  const steps = frame.profile;
  if (frame.transition !== undefined) return invalid('WITH_TRANSITION');
  if (steps.length === 0) return invalid('EMPTY');
  if (steps.length > FRAME_PROFILE_MAX_STEPS) return invalid('TOO_MANY');
  let sum = 0;
  let maxDrop = 0;
  for (const step of steps) {
    const run = step?.run;
    const drop = step?.drop;
    if (typeof run !== 'number' || !Number.isFinite(run) || run < 0 || (run > 0 && run < FRAME_MIN_RUN - 1e-9)) return invalid('RUN_RANGE');
    if (typeof drop !== 'number' || !Number.isFinite(drop) || drop < 0) return invalid('NO_DROP');
    sum += run;
    maxDrop = Math.max(maxDrop, drop);
  }
  if (!(sum > 0)) return invalid('NO_WIDTH');
  if (maxDrop < FRAME_MIN_DROP - 1e-9) return invalid('NO_DROP');
  if (steps[steps.length - 1]!.run === 0) return invalid('TRAILING_RISER');
  for (let k = 1; k < steps.length; k++) if (steps[k]!.run === 0 && steps[k - 1]!.run === 0) return invalid('DOUBLE_RISER');
  let prev = 0;
  for (const step of steps) {
    if (step.run === 0 && Math.abs(step.drop - prev) < FRAME_MIN_DROP - 1e-9) return invalid('ZERO_RISER');
    if (step.run > 0 && prev < FLAT_EPS && step.drop < FLAT_EPS) return invalid('FLAT_AT_CEILING');
    if (step.run > 0 && Math.abs(step.drop - prev) >= FLAT_EPS) {
      const angle = (Math.atan2(Math.abs(step.drop - prev), step.run) * 180) / Math.PI;
      if (angle < FRAME_MIN_ANGLE - 1e-9 || angle > FRAME_MAX_ANGLE + 1e-9) return invalid('SLOPE_ANGLE');
    }
    prev = step.drop;
  }
  return null;
}

/**
 * An exact inset must keep every edge's direction and be a simple polygon of real size that lies inside `source` (the ring it was
 * cut from). Shared by the transition frame (`ceilingFrameTransitionGeometry`) and the profile rings.
 */
export function validInset(source: readonly Vec2[], inset: readonly Vec2[]): boolean {
  const n = source.length;
  for (let i = 0; i < n; i++) {
    const [sx, sz] = source[(i + 1) % n]!;
    const [px, pz] = source[i]!;
    const [ox, oz] = inset[(i + 1) % n]!;
    const [ix, iz] = inset[i]!;
    if ((sx - px) * (ox - ix) + (sz - pz) * (oz - iz) <= 1e-9) return false;
  }
  return validatePolygon(inset).length === 0 && polygonArea(inset) >= MIN_REGION_AREA && footprintInsidePolygon(inset, source);
}

const geometryCache = new WeakMap<object, { floor: readonly Vec2[]; result: FrameProfileResult }>();

/**
 * The exact rings of a profile frame, or why it cannot be built: a profile rule ({@link validateFrameProfile}) or a ring that does
 * not fit (`CEILING_FRAME_TOO_WIDE` with a {@link FrameRingReason}). Each ring is `offsetPolygonPerEdge` of the outline by the
 * cumulative run (so every band quad is planar and vertex `i` of every ring is vertex `i` of the outline) and passes
 * {@link validInset} against the previous ring. Memoised per frame object and floor polygon; the result must not be mutated.
 * A frame without a profile is not handled here (`ceilingFrameTransitionGeometry` and the legacy open polygon stay as they are).
 */
export function frameProfileGeometry(floorPolygon: readonly Vec2[], frame: FrameLike): FrameProfileResult {
  const cached = geometryCache.get(frame);
  if (cached && cached.floor === floorPolygon) return cached.result;
  const result = buildFrameProfileGeometry(floorPolygon, frame);
  geometryCache.set(frame, { floor: floorPolygon, result });
  return result;
}

function buildFrameProfileGeometry(floorPolygon: readonly Vec2[], frame: FrameLike): FrameProfileResult {
  const bad = validateFrameProfile(frame);
  if (bad) return { ok: false, code: 'CEILING_FRAME_PROFILE_INVALID', ...bad };
  if (!hasFrameProfile(frame)) {
    return { ok: false, code: 'CEILING_FRAME_PROFILE_INVALID', ...invalid('EMPTY') };
  }
  const ring = (reason: FrameRingReason): FrameProfileResult => ({ ok: false, code: 'CEILING_FRAME_TOO_WIDE', reason, message: RING_TEXT[reason] });
  const poly = ensureCounterClockwise(floorPolygon);
  const steps = frame.profile;
  const rings: Vec2[][] = [];
  let previous = poly;
  let cumulative = 0;
  for (const step of steps) {
    if (step.run === 0) {
      rings.push(previous); // a vertical step stands on the previous ring
      continue;
    }
    cumulative += step.run;
    const inset = offsetPolygonPerEdge(poly, poly.map(() => cumulative));
    if (!inset.ok) return ring(inset.reason === 'MITRE_TOO_LONG' ? 'MITRE_TOO_LONG' : inset.reason === 'PARALLEL' ? 'PARALLEL' : 'DEGENERATE');
    if (!validInset(previous, inset.polygon)) return ring('NESTING');
    rings.push(inset.polygon);
    previous = inset.polygon;
  }
  return { ok: true, poly, rings, steps, open: previous };
}

/**
 * The open polygon of a frame (what lies inside the frame's last edge) for every reader that cuts, avoids or hangs from it: the
 * exact last ring for a profile; if the profile cannot be used, the open centre of the legacy flat fallback band (the whole
 * floor when that band has no effect); for a frame without a profile exactly {@link ceilingFrameOpenPolygon}. `null` = no open centre.
 */
export function frameOpenOf(floorPolygon: readonly Vec2[], frame: CeilingFrame): Vec2[] | null {
  if (!hasFrameProfile(frame)) return ceilingFrameOpenPolygon(floorPolygon, frame);
  const geo = frameProfileGeometry(floorPolygon, frame);
  if (geo.ok) return geo.open;
  const fallback = legacyFrameOf(frame);
  return fallback ? ceilingFrameOpenPolygon(floorPolygon, fallback) : ensureCounterClockwise(floorPolygon);
}

/** One band of a profile (an entry with `run > 0`). */
export interface FrameBand {
  /** The entry index: the `ring` of the band's faces, the key `frame:k`. */
  k: number;
  outer: Vec2[];
  inner: Vec2[];
  /** The drops at the outer and inner ring (m below the main ceiling). */
  dropOuter: number;
  dropInner: number;
  /** Both ends at the same height. */
  flat: boolean;
  /** LV-8d-3: set only on the band of a valid slab entry (a cove lip): its thickness, metres. */
  thickness?: number;
}

/** The bands of a valid profile geometry, in order. */
export function frameBands(geo: Extract<FrameProfileResult, { ok: true }>): FrameBand[] {
  const bands: FrameBand[] = [];
  const slab = slabOfSteps(geo.steps);
  let outer = geo.poly;
  let drop = 0;
  geo.steps.forEach((step, k) => {
    if (step.run > 0) {
      const inner = geo.rings[k]!;
      bands.push({
        k, outer, inner, dropOuter: drop, dropInner: step.drop, flat: Math.abs(step.drop - drop) < FLAT_EPS,
        ...(slab && slab.k === k ? { thickness: slab.thickness } : {}),
      });
      outer = inner;
    }
    drop = step.drop;
  });
  return bands;
}

/** A vertical face of a profile: on `ring` between the two drops, seen from the side with the smaller drop (the higher ceiling). */
export interface FrameRiser {
  ring: Vec2[];
  /** Metres below the main ceiling of the top and the bottom edge (`topDrop <= bottomDrop`). */
  topDrop: number;
  bottomDrop: number;
  /**
   * `OUTWARD`: the face looks toward the wall (the drop grows inward), the normal of a counter-clockwise ring. `INWARD`: toward
   * the open centre (the drop falls inward, or the closing riser), the normal of the reversed ring.
   */
  facing: 'OUTWARD' | 'INWARD';
}

/**
 * The risers of a valid profile: one per `run: 0` entry after the first (on that entry's ring), and the closing riser on the last
 * ring when the last drop is not 0 (LV-8d-3: for a valid cove, the closing riser on the last solid band's ring down to the slab's top,
 * then the lip's fascia on the last ring). The wall-side start (a profile that begins with a `run: 0` entry) is the lip, see
 * {@link frameLipDrop}, not a riser here.
 */
export function frameRisers(geo: Extract<FrameProfileResult, { ok: true }>): FrameRiser[] {
  const risers: FrameRiser[] = [];
  geo.steps.forEach((step, k) => {
    if (k === 0 || step.run > 0) return;
    const before = geo.steps[k - 1]!.drop;
    risers.push({
      ring: geo.rings[k]!,
      topDrop: Math.min(before, step.drop),
      bottomDrop: Math.max(before, step.drop),
      facing: step.drop > before ? 'OUTWARD' : 'INWARD',
    });
  });
  const last = geo.steps[geo.steps.length - 1]!.drop;
  const slab = slabOfSteps(geo.steps);
  if (slab) {
    // LV-8d-3: a cove. The closing riser belongs to the last SOLID band (the ledge before the lip): it stands on that band's inner
    // ring and runs down to the slab's top level (`D - T`); the lip has only its fascia (height T, on the open ring) and top face.
    risers.push({ ring: geo.rings[slab.k - 1]!, topDrop: 0, bottomDrop: last - slab.thickness, facing: 'INWARD' });
    risers.push({ ring: geo.open, topDrop: last - slab.thickness, bottomDrop: last, facing: 'INWARD' });
    return risers;
  }
  if (last > FLAT_EPS) risers.push({ ring: geo.open, topDrop: 0, bottomDrop: last, facing: 'INWARD' });
  return risers;
}

/** The drop of the lip at the wall: only a profile that starts with a vertical entry has one (`null` otherwise). */
export function frameLipDrop(geo: Extract<FrameProfileResult, { ok: true }>): number | null {
  const first = geo.steps[0]!;
  return first.run === 0 ? first.drop : null;
}

/**
 * The open centre the LEGACY code computes for a frame: the room outline inset by `frame.width` with the per-vertex mitre, or `null`
 * when there is no positive opening: `offsetPolygon`'s per-vertex mitre offset moves each vertex based only on its own two adjacent
 * edges, so a border wider than the room's own half-width doesn't collapse to an empty shape — it overshoots past the centre and
 * comes back out the other side as a smaller polygon that still has a positive area, just wound the wrong way along the edges it
 * overshot on. A genuine inward offset keeps every edge parallel to, and pointing the same way as, its source edge (just shifted
 * inward); an edge whose direction has flipped signals an overshoot there. (Moved here from `ceilingAreas` so this module stays a
 * leaf; `ceilingAreas` re-exports it.)
 */
export function ceilingFrameOpenPolygon(floorPolygon: readonly Vec2[], frame: Pick<CeilingFrame, 'width'>): Vec2[] | null {
  const poly = ensureCounterClockwise(floorPolygon);
  const open = offsetPolygon(poly, -frame.width);
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const [sx, sz] = poly[(i + 1) % n]!;
    const [px, pz] = poly[i]!;
    const [ox, oz] = open[(i + 1) % n]!;
    const [ix, iz] = open[i]!;
    const dot = (sx - px) * (ox - ix) + (sz - pz) * (oz - iz);
    if (dot <= 1e-9) return null;
  }
  return open;
}

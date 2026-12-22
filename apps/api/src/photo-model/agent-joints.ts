/**
 * OC-27 Part 3 (`sc-4d`, spec §5.0g): the joints the agent declares in `measure` (spec §5.5's A2), read on the build's GLB.
 * Product-neutral: a joint names two of the table's parts, a relation and a face, and the code reads only geometry; nothing
 * here knows a chair, a post or an arm. The agent declares what the photos show; the probes tell whether the build does it.
 * Lines only (architect review of §5.0g): never a refusal; a joint not met is JOINT_UNMET for the reviewer and the logs.
 *
 * Axes are the script's (mm, X width with left at −x, Y depth with the front at −y, Z up). A face names a direction:
 * front −y, back +y, left −x, right +x, top +z, bottom −z. `t` below is the coordinate along that direction.
 *
 *  - `mounted_on(a, b, face)`: a stands against b on b's `face` side (a post in front of a body: front; a seat against the
 *    inside of a left wall: right; a leg under a body: bottom). On lines along the face's direction through a's cut centre
 *    (four heights of the band the two share; for top and bottom the vertical line through the centre of a's end next to b),
 *    the gap from b's nearest surface facing that way to a's near face: within ±tolerance is a touch; more is a gap; less, on
 *    a side face, is a embedded by that much. A sink from above or below is met (as the embedding probe holds, it is hidden,
 *    and the prompt sinks a swept edge into the part beneath it on purpose).
 *  - `flush_with(a, b, face)`: a's and b's faces looking that way lie in one plane. a is read at its cut centre, b on a
 *    parallel line 12 mm beside a (on the side towards b's centre), or at b's own cut centre when b lies wholly beside a
 *    there. For top and bottom, a's top (bottom) against b's beside a's top cut, in the directions where b is. The step (a
 *    proud > 0) within ±tolerance at every probe.
 *  - `continues_into(a, b, top)`: a sits on b's top and its sides run on from b's without a step (a roll on a wall). At
 *    stations round b (rays from b's centre every 15° that meet a), along the wall's own normal (from the cut of a and b
 *    just below the seam), the largest jump of the outer and of the inner surface of a ∪ b between samples 2.5 mm apart,
 *    from 40 mm below the seam (a's bottom there) to 40 mm below the union's top there (spike §5). At most one a build
 *    (`JOINT_CONTINUES_MAX`) and only on meshes under `JOINT_CONTINUES_MAX_TRIANGLES`: else not read.
 *
 * A part is the build's part as the other checks find it (`jointParts`: the name, a joined part's member, a family of pieces,
 * a loose name); a part made of pieces is read piece by piece and their inside intervals joined (overlapping pieces make no
 * inner face). A row naming several separate parts (`leg` for `leg_1`…`leg_4`) checks each of them. A part the build lacks
 * makes the joint unmet (`missing`); a probe that reads nothing is "not read", never a difference. Pure: no I/O.
 */
import { SC4D_TEXT, SC4F_TEXT } from './agent-prompts';
import { sliceAlong } from './agent-form';
import { hitsAlong, type PartMesh } from './agent-thickness';

export const JOINT_RELATIONS = ['mounted_on', 'flush_with', 'continues_into'] as const;
export type JointRelation = (typeof JOINT_RELATIONS)[number];
export const JOINT_FACES = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type JointFace = (typeof JOINT_FACES)[number];
export interface Joint { a: string; b: string; relation: JointRelation; face: JointFace }

/** Spec §5.5: a touch, a flush face and a continuing surface are within 5 mm. */
export const JOINT_TOLERANCE_MM = 5;
/** How far beside a part its neighbour is read for `flush_with` (spike §7: 10–15 mm). */
export const JOINT_BESIDE_MM = 12;
/** A face farther than this from a's is a line that missed b's face (past its end, into another of its walls): not read. */
export const JOINT_REACH_MM = 100;
/** At most this many joints a table holds (the armchair's reference plan has 14). */
export const JOINT_MAX = 16;
/** At most this many results a build gives (a row naming several parts checks each). */
export const JOINT_RESULTS_MAX = 32;
/** A row naming several separate parts checks at most this many of them. */
const INSTANCES_MAX = 8;
/** Architect review: `continues_into` is the slow probe (≈ 1 s on 18k triangles): at most one a build, on meshes this small. */
export const JOINT_CONTINUES_MAX = 1;
export const JOINT_CONTINUES_MAX_TRIANGLES = 60_000;

export interface JointProbe {
  /** Where: `z<height>` for a side face's probe, `<x>,<y>` for an end's, `<label> <x>,<y>` beside a top, `<deg>°` for a station. */
  at: string;
  /** mm (0.1 mm): the gap (mounted_on, embedded < 0), the step (flush_with, a proud > 0) or the largest jump (continues_into). Null: not read. */
  valueMm: number | null;
  /** mounted_on: a runs right through b and out of its far side. */
  through?: true;
  /** OC-30 step 0 (`sc-4f`): the gap is filled by this part of the build, which touches both (a chain): the value is the largest step left. */
  via?: string;
  /** OC-30 step 4 (`sc-5a`): the lines read over a's footprint there, and how many of them touch. */
  footprint?: { read: number; touching: number };
  /** OC-30 step 4 (`sc-5a`): a's end is sunk into b's side and b hides it whole (a butt joint or a tenon): met. */
  hidden?: true;
  /** OC-30 step 4 (`sc-5a`): enough of a's footprint touches b (`JOINT_FOOTPRINT_TOUCH`): met. */
  touch?: true;
}
export interface JointResult {
  /** The joint as checked: for a row naming several parts, `a` or `b` is the one part read. */
  joint: Joint;
  /** met: every probe read is within tolerance; unmet: one is not, or a part is missing; unread: no probe read. */
  verdict: 'met' | 'unmet' | 'unread';
  /** The probe furthest from met (its value), null when none was read. */
  worstMm: number | null;
  /** The part(s) the build lacks. */
  missing?: string[];
  /** OC-30 step 0 (`sc-4f`): the name(s) no part of the build answers to: not read, never a joint not met (batch 1's M18, M49). */
  unmatched?: string[];
  probes: JointProbe[];
}

/** One part of the build as a joint reads it: its name and its meshes (one, or its pieces). */
export interface JointPart { name: string; meshes: PartMesh[]; min: [number, number, number]; max: [number, number, number] }

type Axis = 0 | 1 | 2;
const DIRECTION: Record<JointFace, { axis: Axis; sign: 1 | -1 }> = {
  front: { axis: 1, sign: -1 }, back: { axis: 1, sign: 1 }, left: { axis: 0, sign: -1 }, right: { axis: 0, sign: 1 }, top: { axis: 2, sign: 1 }, bottom: { axis: 2, sign: -1 },
};
const tenth = (value: number): number => Math.round(value * 10) / 10 + 0;
const SHARES = [0.2, 0.4, 0.6, 0.8] as const;
const FLUSH_SHARES = [0.1, 0.25, 0.4, 0.55, 0.7] as const;
/** OC-30 step 4 (`sc-5a`): where a footprint is read, as shares of a's cut (inside its edges). */
const FOOTPRINT_SHARES = [0.1, 0.3, 0.5, 0.7, 0.9] as const;
/** OC-30 step 4 (`sc-5a`): the share of a footprint's lines read that must touch for the probe to be met. */
export const JOINT_FOOTPRINT_TOUCH = 0.2;

const partOf = (name: string, meshes: PartMesh[]): JointPart => {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) for (const k of [0, 1, 2] as const) { min[k] = Math.min(min[k], mesh.min[k]); max[k] = Math.max(max[k], mesh.max[k]); }
  return { name, meshes, min, max };
};

/** Inside intervals of sorted crossings (pairs); none for an odd count. */
const intervalsOf = (hits: readonly number[]): [number, number][] => {
  if (hits.length % 2 !== 0) return [];
  const out: [number, number][] = [];
  for (let i = 0; i < hits.length; i += 2) out.push([hits[i]!, hits[i + 1]!]);
  return out;
};
/** Intervals joined where they overlap or meet within 0.5 mm. */
function merged(all: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [s, e] of [...all].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && s <= last[1] + 0.5) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}
/** Sorted crossings without the double crossing of a line through an edge two triangles share. */
const deduped = (values: number[]): number[] => values.sort((p, q) => p - q).filter((value, i, all) => i === 0 || value - all[i - 1]! > 1e-6);

/** The part's inside intervals on the line along `axis` through `p` (the axis's own coordinate ignored), in `t` = sign · coordinate. */
function insideT(part: JointPart, axis: Axis, sign: 1 | -1, p: readonly [number, number, number]): [number, number][] {
  const [u, v] = ([0, 1, 2] as const).filter((each) => each !== axis) as [Axis, Axis];
  return merged(part.meshes.flatMap((mesh) => intervalsOf(deduped(hitsAlong(mesh, axis, u, v, p[u], p[v]).map((value) => sign * value)))));
}

/** The horizontal cut of a part at `z`: its x and y extent; null when it cuts nothing. */
export function cutBox(part: JointPart, z: number): { x0: number; x1: number; y0: number; y1: number } | null {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const mesh of part.meshes) {
    const t = mesh.tri;
    for (let i = 0; i < t.length; i += 9) {
      for (const [p, q] of [[0, 3], [3, 6], [6, 0]] as const) {
        const za = t[i + p + 2]!, zb = t[i + q + 2]!;
        if ((za - z) * (zb - z) > 0 || za === zb) continue;
        const s = (z - za) / (zb - za);
        const x = t[i + p]! + s * (t[i + q]! - t[i + p]!), y = t[i + p + 1]! + s * (t[i + q + 1]! - t[i + p + 1]!);
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
  }
  return Number.isFinite(x0) ? { x0, x1, y0, y1 } : null;
}

type Cut = { x0: number; x1: number; y0: number; y1: number };
/**
 * Where a part is read at height `z`: each of its separate cuts there (the closed loops of its meshes, largest first, at most
 * four: a row `legs` built as one part of four legs is read at each leg, not between them), else its whole cut's box.
 */
function cutsAt(part: JointPart, z: number): Cut[] {
  // The largest loops only (code review: a part of many small bodies, a grille or slats, made the hole test below quadratic).
  const loops = part.meshes.flatMap((mesh) => sliceAlong(mesh, [0, 0, z], [0, 0, 1])).filter((loop) => loop.closed && loop.area > 1)
    .sort((p, q) => q.area - p.area).slice(0, LOOPS_MAX)
    .map((loop) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const point of loop.points) { x0 = Math.min(x0, point[0]); x1 = Math.max(x1, point[0]); y0 = Math.min(y0, point[1]); y1 = Math.max(y1, point[1]); }
      return { loop, box: { x0, x1, y0, y1 } };
    });
  // A loop inside a larger one is a hole's edge (a ring's inside): it is not a part of its own. Inside its polygon, not its box:
  // a separate body in the notch of an L- or U-shaped loop is a body.
  const outer = loops.filter(({ loop }, i) => !loops.slice(0, i).some((big) => insidePolygon(loop.centre[0], loop.centre[1], big.loop.points, big.box))).slice(0, 4);
  if (outer.length > 1) return outer.map(({ box }) => box);
  const box = cutBox(part, z);
  return box ? [box] : [];
}

/** At most this many loops of one cut are compared (largest first). */
const LOOPS_MAX = 16;
/** Whether (x, y) lies inside the polygon (its points' x and y; `box` its extent, a quick reject). */
function insidePolygon(x: number, y: number, points: readonly (readonly number[])[], box: Cut): boolean {
  if (x <= box.x0 || x >= box.x1 || y <= box.y0 || y >= box.y1) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = [points[i]![0]!, points[i]![1]!], [xj, yj] = [points[j]![0]!, points[j]![1]!];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const verdictOf = (probes: readonly JointProbe[], ok: (probe: JointProbe & { valueMm: number }) => boolean): Pick<JointResult, 'verdict' | 'worstMm'> => {
  const read = probes.filter((probe): probe is JointProbe & { valueMm: number } => probe.valueMm !== null);
  if (read.length === 0) return { verdict: 'unread', worstMm: null };
  const bad = read.filter((probe) => !ok(probe));
  const pool = (bad.length > 0 ? bad : read).map((probe) => probe.valueMm);
  const worst = pool.reduce((w, value) => (Math.abs(value) > Math.abs(w) ? value : w), pool[0]!);
  return { verdict: bad.length === 0 ? 'met' : 'unmet', worstMm: worst };
};
const withinTolerance = (probe: { valueMm: number }): boolean => Math.abs(probe.valueMm) <= JOINT_TOLERANCE_MM;
/**
 * A part sunk into the one above or below it is met (hidden, and the prompt's sink rule); a gap is not, and neither is a part
 * that runs right through b and out of its far side (code review: then the sink is not hidden).
 */
const touchingOrSunk = (probe: JointProbe & { valueMm: number }): boolean => probe.valueMm <= JOINT_TOLERANCE_MM && probe.through !== true;

/** The band of heights two parts share; null when they share none. */
const sharedBand = (a: JointPart, b: JointPart): [number, number] | null => {
  const lo = Math.max(a.min[2], b.min[2]), hi = Math.min(a.max[2], b.max[2]);
  return hi - lo > 1 ? [lo, hi] : null;
};

/** The value nearest `to`; null for none. */
const nearestTo = (values: readonly number[], to: number): number | null =>
  values.reduce<number | null>((best, t) => (best === null || Math.abs(t - to) < Math.abs(best - to) ? t : best), null);

/**
 * OC-30 step 0 (`sc-4f`): a gap on a probe line that other parts of the build fill, touching both a and b (batch 1: M19's top
 * over its top band, M14's body over its ledge): walking from b's face towards a's near face over the other parts' inside
 * intervals on the line, each step within the tolerance. The largest step and the first part of the chain; null when the
 * chain breaks (a real gap).
 */
function bridged(others: readonly JointPart[], axis: Axis, sign: 1 | -1, p: readonly [number, number, number], face: number, near: number): { stepMm: number; via: string } | null {
  const spans = others.flatMap((part) => insideT(part, axis, sign, p).map(([s, e]) => ({ s, e, name: part.name }))).sort((x, y) => x.s - y.s);
  let reached = face, step = 0;
  let via: string | null = null;
  for (;;) {
    if (near - reached <= JOINT_TOLERANCE_MM) return via === null ? null : { stepMm: Math.max(step, near - reached), via };
    const next = spans.filter((span) => span.s <= reached + JOINT_TOLERANCE_MM && span.e > reached + 0.05).sort((x, y) => y.e - x.e)[0];
    if (!next) return null;
    step = Math.max(step, next.s - reached);
    via ??= next.name;
    reached = next.e;
  }
}

/** Two cut boxes that overlap (with the tolerance): seen from the probe's axis, one body. */
const overlapping = (p: Cut, q: Cut): boolean => p.x0 <= q.x1 + JOINT_TOLERANCE_MM && q.x0 <= p.x1 + JOINT_TOLERANCE_MM && p.y0 <= q.y1 + JOINT_TOLERANCE_MM && q.y0 <= p.y1 + JOINT_TOLERANCE_MM;

/** mounted_on: the gap from b's nearest surface facing the face's way to a's near face (embedded < 0). */
function mountedOn(a: JointPart, b: JointPart, face: JointFace, rules: JointRules = {}): JointProbe[] {
  const { axis, sign } = DIRECTION[face];
  const probes: JointProbe[] = [];
  // Never a or b again, nor a part made of their own meshes (a piece of either).
  const own = new Set([...a.meshes, ...b.meshes]);
  const others = rules.sc4f ? (rules.parts ?? []).filter((part) => part.name !== a.name && part.name !== b.name && !part.meshes.some((mesh) => own.has(mesh))) : [];
  /** One line's reading (see `read`); null when it reads nothing. */
  const gapAt = (p: readonly [number, number, number]): { value: number; through: boolean; via?: string; near: number; face: number } | null => {
    const ia = insideT(a, axis, sign, p), ib = insideT(b, axis, sign, p);
    if (ia.length === 0 || ib.length === 0) return null;
    // b's face towards a: of b's surfaces facing the face's way (each inside interval's far end), the one nearest a's near face
    // (b may be a U round a, or have walls beyond it); none within reach is a line that missed b there.
    const near = ia[0]![0];
    const face = nearestTo(ib.map(([, end]) => end), near);
    if (face === null) return null;
    const gap = near - face;
    // Code review: a part standing clear of b by more than the reach, with no surface of b nearer, is a gap, not a missed line.
    if (Math.abs(gap) > JOINT_REACH_MM && gap < 0) return null;
    // OC-30 step 0 (`sc-4f`): a gap another part fills, touching both, is a chain (a part between them), not a gap.
    const chain = gap > JOINT_TOLERANCE_MM && others.length > 0 ? bridged(others, axis, sign, p, face, near) : null;
    if (chain) return { value: chain.stepMm, through: false, via: chain.via, near, face };
    const facing = ib.find(([, end]) => end === face)!;
    return { value: gap, through: near < facing[0] - JOINT_TOLERANCE_MM, near, face };
  };
  /**
   * The probe through `p`; `box`, a's cut there (its end for top and bottom), for `sc-5a`'s footprint and hidden-end readings.
   */
  const read = (p: [number, number, number], at: string, box?: Cut): void => {
    const got = gapAt(p);
    if (rules.sc5a && box) {
      // OC-30 step 4 (`sc-5a`): the same reading over a's whole footprint (a grid over its cut), only where the centre line
      // misses b (a ringed b, a narrow slat off a's centre). It touches when at least `JOINT_FOOTPRINT_TOUCH` of the whole grid
      // (and two lines) touch: then the probe is met. It never overrides a centre reading, and a footprint that does not touch
      // adds nothing: "not read" stays (a footprint line through a declared joint the build does not have, M20's wings, must
      // not become a line; architect review: one grazing corner must not make an unmet centre met).
      // Read only where the centre missed (code review: the grid is the slow part, and a centre reading stands anyway).
      const grid = got ? [] : footprintOf(p, box);
      const lines = grid.map(gapAt).filter((each): each is NonNullable<typeof each> => each !== null);
      const touches = (each: { value: number; through: boolean }): boolean => (axis === 2 ? each.value <= JOINT_TOLERANCE_MM && !each.through : Math.abs(each.value) <= JOINT_TOLERANCE_MM);
      const touching = lines.filter(touches);
      const footprint = got ? undefined : { read: lines.length, touching: touching.length };
      const touched = !got && touching.length >= Math.max(2, JOINT_FOOTPRINT_TOUCH * grid.length);
      const shown = got ?? (touched ? touching.reduce((nearest, each) => (Math.abs(each.value) < Math.abs(nearest.value) ? each : nearest)) : null);
      if (!shown) { probes.push({ at, valueMm: null, ...(footprint ? { footprint } : {}) }); return; }
      const probe: JointProbe = { at, valueMm: tenth(shown.value), ...(shown.via ? { via: shown.via } : {}), ...(shown.through && !shown.via ? { through: true as const } : {}), ...(footprint ? { footprint } : {}) };
      if (touched) probe.touch = true;
      // An end sunk into b's side that b hides whole: a butt joint or a tenon.
      if (axis !== 2 && shown.value < -JOINT_TOLERANCE_MM && !shown.through && !shown.via && endHidden(shown.near, shown.face, p, box)) probe.hidden = true;
      probes.push(probe);
      return;
    }
    if (!got) { probes.push({ at, valueMm: null }); return; }
    probes.push({ at, valueMm: tenth(got.value), ...(got.via ? { via: got.via } : {}), ...(got.through && !got.via ? { through: true as const } : {}) });
  };
  /** Grid points over a's cut through `p` (5 × 5 over the end for top and bottom, 5 across the face's band otherwise). */
  const footprintOf = (p: readonly [number, number, number], box: Cut): [number, number, number][] => {
    if (axis === 2) return FOOTPRINT_SHARES.flatMap((sx) => FOOTPRINT_SHARES.map((sy): [number, number, number] => [box.x0 + sx * (box.x1 - box.x0), box.y0 + sy * (box.y1 - box.y0), p[2]]));
    return FOOTPRINT_SHARES.map((share): [number, number, number] => (axis === 1 ? [box.x0 + share * (box.x1 - box.x0), p[1], p[2]] : [p[0], box.y0 + share * (box.y1 - box.y0), p[2]]));
  };
  /**
   * OC-30 step 4 (`sc-5a`): a's end sunk into b from the side is hidden when, halfway into the sink, b's material covers a's at
   * every point of a grid over a's section (its width across the face at the probe, its whole height): a butt joint or a tenon
   * (batch 1: M47's side rails 40 mm into the front legs, M20's foot rail 5.5 mm into the side rail). Part of a outside b there
   * would show: then it is not.
   */
  const endHidden = (near: number, face: number, p: readonly [number, number, number], box: Cut): boolean => {
    // a must come out of b's face (architect review): a part sunk whole into b is buried, not butted.
    if (!insideT(a, axis, sign, p).some(([s0, s1]) => s0 <= near + 0.05 && s1 > face + 1)) return false;
    const t = (near + face) / 2;
    let checked = 0;
    for (const sa of FOOTPRINT_SHARES) for (const sz of FOOTPRINT_SHARES) {
      const q: [number, number, number] = axis === 1 ? [box.x0 + sa * (box.x1 - box.x0), p[1], 0] : [p[0], box.y0 + sa * (box.y1 - box.y0), 0];
      q[2] = a.min[2] + sz * (a.max[2] - a.min[2]);
      const inside = (part: JointPart, slack = 0): boolean => insideT(part, axis, sign, q).some(([s0, s1]) => s0 - slack <= t && t <= s1 + slack);
      if (!inside(a)) continue;
      checked += 1;
      // Within the tolerance of b's material counts as covered (a rounded edge of b over a square end of a).
      if (!inside(b, JOINT_TOLERANCE_MM)) return false;
    }
    return checked > 0;
  };
  if (axis === 2) {
    // The vertical line through the centre of a's end next to b (spike §5: b's sloped underside reads differently at a's corners).
    // Its bodies found at both ends (a short leg of four does not reach the end next to b, but stands on the floor with the rest).
    // OC-30 step 0 (`sc-4f`): a body found at the end next to b is read there only: the line through its far end's centre leaves
    // a sloped or splayed body through its side, short of its end (batch 1: M54's splayed legs read 81-104 mm, M14's wedge 80).
    // The far end gives only the bodies the near end lacks: as many as it has more, those farthest from every near body.
    const nearCuts = cutsAt(a, sign > 0 ? a.min[2] + 2 : a.max[2] - 2);
    const allFar = cutsAt(a, sign > 0 ? a.max[2] - 2 : a.min[2] + 2);
    const farCuts = !rules.sc4f ? allFar : allFar.filter((box) => !nearCuts.some((own) => overlapping(own, box)))
      .map((box) => ({ box, d: Math.min(...nearCuts.map((own) => Math.hypot((own.x0 + own.x1 - box.x0 - box.x1) / 2, (own.y0 + own.y1 - box.y0 - box.y1) / 2))) }))
      .sort((p, q) => q.d - p.d).slice(0, Math.max(0, allFar.length - nearCuts.length)).map(({ box }) => box);
    const centres: { cx: number; cy: number; box: Cut }[] = [];
    for (const box of [...nearCuts, ...farCuts]) {
      const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
      if (!centres.some((each) => Math.hypot(each.cx - cx, each.cy - cy) < 5)) centres.push({ cx, cy, box });
    }
    if (centres.length === 0) return [{ at: 'end', valueMm: null }];
    for (const { cx, cy, box } of centres.slice(0, 4)) read([cx, cy, 0], `${tenth(cx)},${tenth(cy)}`, box);
    return probes;
  }
  const band = sharedBand(a, b);
  if (!band) return [{ at: 'band', valueMm: null }];
  for (const share of SHARES) {
    const z = band[0] + share * (band[1] - band[0]);
    const cuts = cutsAt(a, z);
    if (cuts.length === 0) { probes.push({ at: `z${tenth(z)}`, valueMm: null }); continue; }
    for (const box of cuts) read([(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, z], `z${tenth(z)}`, box);
  }
  return probes;
}

/** flush_with: a's face against b's nearest face of the same direction, read beside a (a proud > 0). */
function flushWith(a: JointPart, b: JointPart, face: JointFace): JointProbe[] {
  const { axis, sign } = DIRECTION[face];
  const probes: JointProbe[] = [];
  const step = (pa: [number, number, number], pb: [number, number, number]): number | null => {
    const ia = insideT(a, axis, sign, pa), ib = insideT(b, axis, sign, pb);
    if (ia.length === 0 || ib.length === 0) return null;
    const aFace = ia[ia.length - 1]![1];
    const bFace = nearestTo(ib.map(([, end]) => end), aFace);
    return bFace !== null && Math.abs(aFace - bFace) <= JOINT_REACH_MM ? tenth(aFace - bFace) : null;
  };
  if (axis === 2) {
    const cuts = cutsAt(a, sign > 0 ? a.max[2] - 3 : a.min[2] + 3);
    if (cuts.length === 0) return [{ at: 'top', valueMm: null }];
    for (const box of cuts) {
      const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
      for (const [px, py, label] of [[box.x0 - JOINT_BESIDE_MM, cy, '-x'], [box.x1 + JOINT_BESIDE_MM, cy, '+x'], [cx, box.y0 - JOINT_BESIDE_MM, '-y'], [cx, box.y1 + JOINT_BESIDE_MM, '+y']] as const) {
        if (insideT(b, 2, sign, [px, py, 0]).length === 0) continue;
        probes.push({ at: `${label} ${tenth(px)},${tenth(py)}`, valueMm: step([cx, cy, 0], [px, py, 0]) });
      }
    }
    return probes.length > 0 ? probes : [{ at: 'beside', valueMm: null }];
  }
  const band = sharedBand(a, b);
  if (!band) return [{ at: 'band', valueMm: null }];
  const across: Axis = axis === 0 ? 1 : 0;
  const bCentre = (b.min[across] + b.max[across]) / 2;
  for (const share of FLUSH_SHARES) {
    const z = band[0] + share * (band[1] - band[0]);
    const at = `z${tenth(z)}`;
    const cuts = cutsAt(a, z), bBox = cutBox(b, z);
    if (cuts.length === 0 || !bBox) { probes.push({ at, valueMm: null }); continue; }
    for (const box of cuts) {
      const lo = across === 0 ? box.x0 : box.y0, hi = across === 0 ? box.x1 : box.y1;
      const bLo = across === 0 ? bBox.x0 : bBox.y0, bHi = across === 0 ? bBox.x1 : bBox.y1;
      const towards = bCentre >= (lo + hi) / 2 ? 1 : -1;
      const edge = towards > 0 ? hi : lo;
      // Beside a on b's side; b's own centre when b lies wholly beyond that point (a narrow neighbour, a post beside a seat).
      let where = edge + towards * JOINT_BESIDE_MM;
      if (where < bLo || where > bHi) {
        const own = (bLo + bHi) / 2;
        if (towards * (own - edge) <= 0) { probes.push({ at, valueMm: null }); continue; }
        where = own;
      }
      const pa: [number, number, number] = [0, 0, z], pb: [number, number, number] = [0, 0, z];
      pa[across] = (lo + hi) / 2;
      pb[across] = where;
      probes.push({ at, valueMm: step(pa, pb) });
    }
  }
  return probes;
}

/** A point and unit direction in the horizontal plane. */
type Ray2 = { o: [number, number]; d: [number, number] };
/** The triangles a vertical plane through the ray's line crosses (the slab one station reads: ≈ 100× fewer). */
function slab(mesh: PartMesh, ray: Ray2): PartMesh {
  const t = mesh.tri;
  const [ox, oy] = ray.o, [dx, dy] = ray.d;
  const keep: number[] = [];
  for (let i = 0; i < t.length; i += 9) {
    let lo = Infinity, hi = -Infinity;
    for (const k of [0, 3, 6]) {
      const w = -(t[i + k]! - ox) * dy + (t[i + k + 1]! - oy) * dx;
      lo = Math.min(lo, w); hi = Math.max(hi, w);
    }
    if (lo <= 1e-6 && hi >= -1e-6) keep.push(i);
  }
  const tri = new Float64Array(keep.length * 9);
  keep.forEach((i, n) => tri.set(t.subarray(i, i + 9), n * 9));
  return { name: mesh.name, tri, min: mesh.min, max: mesh.max };
}
/** Crossings of the horizontal line o + s·d at height z with the mesh, as s. */
function lineHits(mesh: PartMesh, ray: Ray2, z: number): number[] {
  const t = mesh.tri;
  const out: number[] = [];
  const [ox, oy] = ray.o, [dx, dy] = ray.d;
  for (let i = 0; i < t.length; i += 9) {
    // The triangle in the line's frame: s along d, w across it (horizontal), z.
    const s = [0, 3, 6].map((k) => (t[i + k]! - ox) * dx + (t[i + k + 1]! - oy) * dy);
    const w = [0, 3, 6].map((k) => -(t[i + k]! - ox) * dy + (t[i + k + 1]! - oy) * dx);
    const zz = [0, 3, 6].map((k) => t[i + k + 2]!);
    const det = (w[1]! - w[2]!) * (zz[0]! - zz[2]!) + (zz[2]! - zz[1]!) * (w[0]! - w[2]!);
    if (Math.abs(det) < 1e-9) continue;
    const l1 = ((w[1]! - w[2]!) * (z - zz[2]!) + (zz[2]! - zz[1]!) * (0 - w[2]!)) / det;
    const l2 = ((w[2]! - w[0]!) * (z - zz[2]!) + (zz[0]! - zz[2]!) * (0 - w[2]!)) / det;
    const l3 = 1 - l1 - l2;
    if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
    out.push(l1 * s[0]! + l2 * s[1]! + l3 * s[2]!);
  }
  return deduped(out);
}
/** The inside intervals of the parts' meshes on a horizontal line, joined. */
const lineInside = (meshes: readonly PartMesh[], ray: Ray2, z: number): [number, number][] => merged(meshes.flatMap((mesh) => intervalsOf(lineHits(mesh, ray, z))));
const vertical = (part: JointPart, x: number, y: number): [number, number][] => insideT(part, 2, 1, [x, y, 0]);

/** The station's line across the wall: where the ray from b's centre meets a, and the wall's normal there. */
function station(a: JointPart, b: JointPart, deg: number): { line: Ray2; seam: number; top: number } | null {
  const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2;
  const d: [number, number] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  const ray: Ray2 = { o: [cx, cy], d };
  // Where the ray meets a: the first of a's inside intervals on the whole line that ends ahead of b's centre, and its middle; b's
  // centre itself when it lies inside a's footprint (a straight wall and its roll: then every ray reads that one station). A rising
  // part may miss its middle height on this ray: then its own lower and upper quarters.
  const aSlab = a.meshes.map((mesh) => slab(mesh, ray));
  const first = (z: number): [number, number] | null => lineInside(aSlab, ray, z).find(([, end]) => end > 0) ?? null;
  const met = first((a.min[2] + a.max[2]) / 2) ?? first(a.min[2] + 0.25 * (a.max[2] - a.min[2])) ?? first(a.min[2] + 0.75 * (a.max[2] - a.min[2]));
  if (!met) return null;
  const sMid = met[0] <= 0 ? 0 : (met[0] + met[1]) / 2;
  const px = cx + sMid * d[0], py = cy + sMid * d[1];
  const under = vertical(a, px, py);
  if (under.length === 0) return null;
  const seam = under[0]![0];
  // The wall's normal: from the union's horizontal cut 20 mm below the seam, the outer surface near the ray, two rays ±2° apart.
  const zc = seam - 20;
  const outerAt = (deg2: number): [number, number] | null => {
    const r: Ray2 = { o: [cx, cy], d: [Math.cos((deg2 * Math.PI) / 180), Math.sin((deg2 * Math.PI) / 180)] };
    const iv = merged([...lineInside(b.meshes.map((mesh) => slab(mesh, r)), r, zc), ...lineInside(a.meshes.map((mesh) => slab(mesh, r)), r, zc)])
      .find(([s0, s1]) => s0 - 0.5 <= sMid && sMid <= s1 + 0.5);
    return iv ? [cx + iv[1] * r.d[0], cy + iv[1] * r.d[1]] : null;
  };
  const p1 = outerAt(deg - 2), p2 = outerAt(deg + 2);
  let n: [number, number] = d;
  if (p1 && p2) {
    const tx = p2[0] - p1[0], ty = p2[1] - p1[1];
    const len = Math.hypot(tx, ty);
    if (len > 1e-6) {
      n = [ty / len, -tx / len];
      if (n[0] * d[0] + n[1] * d[1] < 0) n = [-n[0], -n[1]];
    }
  }
  const tops = [...under, ...vertical(b, px, py)].map(([, end]) => end);
  return { line: { o: [px, py], d: n }, seam, top: Math.max(...tops) };
}

/** continues_into: the largest surface jump of a ∪ b across the seam, at stations round b. */
function continuesInto(a: JointPart, b: JointPart, face: JointFace): JointProbe[] {
  if (face !== 'top') return [{ at: 'face', valueMm: null }];
  const triangles = [...a.meshes, ...b.meshes].reduce((sum, mesh) => sum + mesh.tri.length / 9, 0);
  if (triangles > JOINT_CONTINUES_MAX_TRIANGLES) return [{ at: 'triangles', valueMm: null }];
  const probes: JointProbe[] = [];
  for (let deg = 0; deg < 360; deg += 15) {
    const s = station(a, b, deg);
    if (!s) continue;
    const meshes = [...a.meshes, ...b.meshes].map((mesh) => slab(mesh, s.line));
    let worst = 0, read = 0;
    let prev: [number, number] | null = null;
    for (let z = s.seam - 40; z <= s.top - 40; z += 2.5) {
      const iv = lineInside(meshes, s.line, z).find(([s0, s1]) => s0 - 0.5 <= 0 && 0 <= s1 + 0.5);
      if (!iv) continue;
      read++;
      if (prev) worst = Math.max(worst, Math.abs(iv[0] - prev[0]), Math.abs(iv[1] - prev[1]));
      prev = iv;
    }
    probes.push({ at: `${deg}°`, valueMm: read >= 4 ? tenth(worst) : null });
  }
  return probes.length > 0 ? probes : [{ at: 'stations', valueMm: null }];
}

/** A name folded as the table's rows are compared: lower case, each run of other characters one underscore. */
const keyOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * The build's parts as the joints find them, as `formChecks` finds a row's part (agent-form.ts): `raw` the build's meshes as
 * built (pieces apart), `groups` the parts made of pieces (`pieceGroups`), `kept` a joined part's member's part (`report.merged`),
 * `loose` the table's loose name match (`sameLoosely`). A name resolves to: the raw part of that name (a piece named on its
 * own is that piece), a part made of pieces, the part a joined member became, the same name folded, else every top-level
 * part the name loosely names (a row `leg` for `leg_1`…`leg_4`: each is checked).
 */
export function jointParts(raw: readonly PartMesh[], groups: readonly { part: string; pieces: readonly string[] }[], kept: ReadonlyMap<string, string> = new Map(),
  loose: (a: string, b: string) => boolean = () => false): ((name: string) => JointPart[]) & { all: readonly JointPart[] } {
  const byName = new Map(raw.map((mesh) => [mesh.name, mesh]));
  const inGroup = new Set(groups.flatMap((group) => group.pieces));
  const top: JointPart[] = [
    ...groups.map((group) => partOf(group.part, group.pieces.map((piece) => byName.get(piece)).filter((mesh): mesh is PartMesh => mesh !== undefined))).filter((part) => part.meshes.length > 0),
    ...raw.filter((mesh) => !inGroup.has(mesh.name)).map((mesh) => partOf(mesh.name, [mesh])),
  ];
  const named = (name: string): JointPart | null => top.find((part) => part.name === name) ?? (byName.has(name) ? partOf(name, [byName.get(name)!]) : null);
  const find = (name: string): JointPart[] => {
    const exact = named(name) ?? (kept.has(name) ? named(kept.get(name)!) : null) ?? top.find((part) => keyOf(part.name) === keyOf(name)) ?? null;
    if (exact) return [exact];
    return top.filter((part) => loose(part.name, name)).slice(0, INSTANCES_MAX);
  };
  // OC-30 step 0 (`sc-4f`): every top-level part, for the chain rule (`JointRules.parts`).
  return Object.assign(find, { all: top });
}

/**
 * OC-30 step 0 (§5.0i J as amended, `sc-4f`): the false-alarm fixes of batch 1; absent, the rules as before, result for result.
 * `parts`: every part of the build (`jointParts(...).all`), for the chain rule.
 */
export interface JointRules { sc4f?: boolean; parts?: readonly JointPart[]; sc5a?: boolean }

/** Every declared joint read on the build's parts (`find`: `jointParts`); a row naming several parts gives a result for each. */
export function jointChecks(joints: readonly Joint[], find: (name: string) => JointPart[], rules: JointRules = {}): JointResult[] {
  const out: JointResult[] = [];
  let continues = 0;
  for (const joint of joints.slice(0, JOINT_MAX)) {
    const as = find(joint.a), bs = find(joint.b);
    const missing = [...(as.length > 0 ? [] : [joint.a]), ...(bs.length > 0 ? [] : [joint.b])];
    // OC-30 step 0 (`sc-4f`): a name no part answers to is not read (the table's own line names the part the build lacks).
    if (missing.length > 0 && rules.sc4f) { out.push({ joint, verdict: 'unread', worstMm: null, unmatched: missing, probes: [] }); continue; }
    if (missing.length > 0) { out.push({ joint, verdict: 'unmet', worstMm: null, missing, probes: [] }); continue; }
    // Several parts on a side: each pair that lies within reach of each other (a leg and the body above it, not every leg with every rail).
    const near = (a: JointPart, b: JointPart): boolean => [0, 1, 2].every((k) => a.min[k]! <= b.max[k]! + JOINT_REACH_MM && b.min[k]! <= a.max[k]! + JOINT_REACH_MM);
    const pairs = as.flatMap((a) => bs.filter((b) => a !== b && (as.length === 1 && bs.length === 1 || near(a, b))).map((b) => [a, b] as const));
    // Code review: a joint whose parts all lie apart still gives a result (the counts add up to the declared joints).
    if (pairs.length === 0) { out.push({ joint, verdict: 'unread', worstMm: null, probes: [{ at: 'no pair within reach', valueMm: null }] }); continue; }
    for (const [a, b] of pairs) {
      const named: Joint = as.length > 1 || bs.length > 1 ? { ...joint, a: as.length > 1 ? a.name : joint.a, b: bs.length > 1 ? b.name : joint.b } : joint;
      let probes: JointProbe[];
      if (joint.relation === 'continues_into') probes = continues++ < JOINT_CONTINUES_MAX ? continuesInto(a, b, joint.face) : [{ at: 'one a build', valueMm: null }];
      else probes = joint.relation === 'mounted_on' ? mountedOn(a, b, joint.face, rules) : flushWith(a, b, joint.face);
      const base = joint.relation === 'continues_into' ? (probe: { valueMm: number }) => probe.valueMm <= JOINT_TOLERANCE_MM
        : joint.relation === 'mounted_on' && DIRECTION[joint.face].axis === 2 ? touchingOrSunk : withinTolerance;
      // OC-30 step 4 (`sc-5a`): a footprint that touches, or an end b hides whole, is met (only sc-5a probes carry them).
      const ok = (probe: JointProbe & { valueMm: number }): boolean => probe.touch === true || probe.hidden === true || base(probe);
      out.push({ joint: named, ...verdictOf(probes, ok), probes });
      if (out.length >= JOINT_RESULTS_MAX) return out;
    }
  }
  return out;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isRelation = (value: unknown): value is JointRelation => typeof value === 'string' && (JOINT_RELATIONS as readonly string[]).includes(value);
const isFace = (value: unknown): value is JointFace => typeof value === 'string' && (JOINT_FACES as readonly string[]).includes(value);
/** A part name as a table row holds one: printable ASCII, 1 to 64 characters (agent-gates.ts `NAME`). */
const PRINTABLE = /^[\x20-\x7e]{1,64}$/;
/** A value as a line quotes it: printable characters only, at most 40. */
const shown = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)).replace(/[^\x20-\x7e]+/g, ' ').slice(0, 40);

/** Why a declared joint was left out (a line of `measure`'s answer; the rest of the table stands). */
export const JOINT_DROPPED = {
  notList: `joints is a list of at most ${JOINT_MAX} entries {a, b, rel, face}`,
  shape: (k: number): string => `joint ${k}: needs a and b (part names), rel (mounted_on, flush_with or continues_into) and face (front, back, left, right, top or bottom)`,
  name: (k: number, name: string): string => `joint ${k}: ${name} is not a part of the table`,
  same: (k: number): string => `joint ${k}: a and b are the same part`,
  continues: (k: number): string => `joint ${k}: continues_into is read with face top only (a part running on from the top of the part below it)`,
  twice: (k: number): string => `joint ${k}: the same joint twice`,
  over: `joints past the first ${JOINT_MAX} are left out`,
} as const;

/**
 * `measure`'s `joints` read leniently (spec §5.0g): an entry that does not read is left out with a line, never refused. `rows`:
 * the table's part names; `same`: how a name is matched to a row (`sameLoosely`). The stored names are the matched rows'.
 */
export function jointsOfInput(value: unknown, rows: readonly string[], same: (a: string, b: string) => boolean): { joints: Joint[]; dropped: string[] } {
  if (!Array.isArray(value)) return { joints: [], dropped: [JOINT_DROPPED.notList] };
  const joints: Joint[] = [];
  const dropped: string[] = [];
  let over = false;
  value.forEach((raw: unknown, index) => {
    const k = index + 1;
    if (joints.length >= JOINT_MAX) {
      if (!over) dropped.push(JOINT_DROPPED.over);
      over = true;
      return;
    }
    if (!isRecord(raw) || typeof raw.a !== 'string' || typeof raw.b !== 'string' || !isRelation(raw.rel) || !isFace(raw.face)) { dropped.push(JOINT_DROPPED.shape(k)); return; }
    // Code review: the stored name is the table row's (printable, checked when the row was), never the agent's own string, which
    // reaches the reviewer's text and the logs.
    const rowOf = (name: string): string | undefined => (PRINTABLE.test(name)
      ? rows.find((row) => row === name) ?? rows.find((row) => keyOf(row) === keyOf(name)) ?? rows.find((row) => same(row, name)) : undefined);
    const given = [raw.a.trim(), raw.b.trim()];
    const unknown = given.find((name) => rowOf(name) === undefined);
    if (unknown !== undefined) { dropped.push(JOINT_DROPPED.name(k, shown(unknown))); return; }
    const a = rowOf(given[0]!)!, b = rowOf(given[1]!)!;
    if (keyOf(a) === keyOf(b)) { dropped.push(JOINT_DROPPED.same(k)); return; }
    if (raw.rel === 'continues_into' && raw.face !== 'top') { dropped.push(JOINT_DROPPED.continues(k)); return; }
    const joint: Joint = { a, b, relation: raw.rel, face: raw.face };
    if (joints.some((each) => keyOf(each.a) === keyOf(a) && keyOf(each.b) === keyOf(b) && each.relation === joint.relation && each.face === joint.face)) { dropped.push(JOINT_DROPPED.twice(k)); return; }
    joints.push(joint);
  });
  return { joints, dropped };
}

/** A stored table's joints read back; anything that does not read is left out. */
export function jointsOfStored(value: unknown): Joint[] {
  return (Array.isArray(value) ? value : []).flatMap((raw): Joint[] => (isRecord(raw) && typeof raw.a === 'string' && typeof raw.b === 'string' && PRINTABLE.test(raw.a) && PRINTABLE.test(raw.b)
    && isRelation(raw.relation) && isFace(raw.face) ? [{ a: raw.a, b: raw.b, relation: raw.relation, face: raw.face }] : [])).slice(0, JOINT_MAX);
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
/** A stored result (the build log's `joints`) read back; null for anything that does not read. */
function resultOf(raw: unknown): JointResult | null {
  if (!isRecord(raw) || !isRecord(raw.joint) || (raw.verdict !== 'met' && raw.verdict !== 'unmet' && raw.verdict !== 'unread')) return null;
  const [joint] = jointsOfStored([raw.joint]);
  if (!joint) return null;
  const worst = typeof raw.worstMm === 'number' && Number.isFinite(raw.worstMm) ? raw.worstMm : null;
  const missing = Array.isArray(raw.missing) ? raw.missing.filter((name): name is string => typeof name === 'string').slice(0, 2) : [];
  const unmatched = Array.isArray(raw.unmatched) ? raw.unmatched.filter((name): name is string => typeof name === 'string' && PRINTABLE.test(name)).slice(0, 2) : [];
  const probes = (Array.isArray(raw.probes) ? raw.probes : []).flatMap((probe): JointProbe[] => (isRecord(probe) && typeof probe.at === 'string'
    ? [{
      at: probe.at.slice(0, 40), valueMm: typeof probe.valueMm === 'number' && Number.isFinite(probe.valueMm) ? probe.valueMm : null, ...(probe.through === true ? { through: true as const } : {}),
      ...(typeof probe.via === 'string' && PRINTABLE.test(probe.via) ? { via: probe.via } : {}),
      // OC-30 step 4 (`sc-5a`): the footprint's counts, and a probe met by its footprint or by an end b hides whole.
      ...(isRecord(probe.footprint) && isCount(probe.footprint.read) && isCount(probe.footprint.touching) ? { footprint: { read: probe.footprint.read, touching: probe.footprint.touching } } : {}),
      ...(probe.touch === true ? { touch: true as const } : {}), ...(probe.hidden === true ? { hidden: true as const } : {}),
    }] : []))
    .slice(0, 32);
  return { joint, verdict: raw.verdict, worstMm: worst, ...(missing.length > 0 ? { missing } : {}), ...(unmatched.length > 0 ? { unmatched } : {}), probes };
}
/** The stored results of a build (its log entry's `joints`), read defensively. */
export const jointResultsOf = (value: unknown): JointResult[] => (Array.isArray(value) ? value : []).map(resultOf).filter((result): result is JointResult => result !== null).slice(0, JOINT_RESULTS_MAX);

/** OC-30 step 0 (`sc-4f`, S0.7): a build's joint verdicts counted, for the version's report (a name no part answers to apart). */
export function jointCounts(results: readonly JointResult[]): { met: number; unmet: number; unread: number; unmatched: number } {
  return {
    met: results.filter((result) => result.verdict === 'met').length, unmet: results.filter((result) => result.verdict === 'unmet').length,
    unread: results.filter((result) => result.verdict === 'unread' && !result.unmatched).length, unmatched: results.filter((result) => result.unmatched !== undefined).length,
  };
}

/** The joints not met (JOINT_UNMET): the build log, the API log and the reviewer's questions. */
export const jointsUnmet = (results: readonly JointResult[]): JointResult[] => results.filter((result) => result.verdict === 'unmet');

/** A joint as the lines name it: `a rel b (face)`. */
export const jointLabel = (joint: Joint): string => `${joint.a} ${joint.relation} ${joint.b} (${joint.face})`;
/** One line for a joint not met (`SC4D_TEXT`); null for one met or not read. */
export function jointLine(result: JointResult): string | null {
  const { joint } = result;
  const label = jointLabel(joint);
  if (result.missing) return SC4D_TEXT.missing(label, result.missing);
  // OC-30 step 0 (`sc-4f`): a name no part answers to is said, as not read (only sc-4f results carry `unmatched`).
  if (result.unmatched) return SC4F_TEXT.jointUnmatched(label, result.unmatched);
  if (result.verdict !== 'unmet' || result.worstMm === null) return null;
  const value = result.worstMm;
  const worst = result.probes.find((probe) => probe.valueMm === value);
  const at = worst?.at ?? '';
  if (joint.relation === 'continues_into') return SC4D_TEXT.step(label, joint.a, joint.b, value, at);
  if (joint.relation === 'mounted_on' && worst?.through) return SC4D_TEXT.through(label, joint.a, joint.b, -value, at);
  if (joint.relation === 'mounted_on') return value > 0 ? SC4D_TEXT.gap(label, joint.a, joint.b, value, at) : SC4D_TEXT.inside(label, joint.a, joint.b, -value, at);
  return value > 0 ? SC4D_TEXT.proud(label, joint.a, joint.b, value, at) : SC4D_TEXT.behind(label, joint.a, joint.b, -value, at);
}
/** The build result's block: a line per joint not met, then the counts. */
export function jointLines(results: readonly JointResult[]): string {
  const lines = results.map(jointLine).filter((line): line is string => line !== null);
  return SC4D_TEXT.joints(lines, results.filter((result) => result.verdict === 'met').length, results.filter((result) => result.verdict === 'unread').length);
}

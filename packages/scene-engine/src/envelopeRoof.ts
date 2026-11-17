import type { HomeExterior, Vec2 } from '@keyif/scene-schema';
import {
  ENVELOPE_PATCH_MIN_AREA,
  ENVELOPE_ROOF_THICKNESS,
  ENVELOPE_STEP_MIN,
  ENVELOPE_ROOF_WING_MIN_WIDTH,
  type BuildingRoofScope,
  type BuildingRoofSettings,
  type Envelope,
  type EnvelopeLevel,
  type EnvelopeNote,
  type EnvelopeNoteCode,
  type EnvelopeRoom,
  type RoofCell,
  type RoofPatch,
  type RoofPatchRun,
  type RoofResult,
  type RoofCrease,
  type RoofSettings,
  type RoofType,
  type RoofWing,
  type WingRefusal,
} from './envelopeTypes';
import { along, boundaryIntervals, coveredRanges, edgesOf, finite, meanWidth, pointInPoly, rightNormal, subtractIntervals } from './envelopeGeometry';
import { convexHull, differenceMulti, intersectMulti, multiArea, offsetMulti, polyArea, simplifyRing, unionMulti, type MultiPoly2, type Poly2 } from './offsetRing';
import { minAreaRect, signedArea } from './polygon';
import { buildWingedRoof } from './envelopeWings';

/** GABLE: the patch must fill at least this share of its oriented rectangle and have at most one reflex vertex. */
const GABLE_MIN_FILL = 0.88;
/** HIP: the patch must fill at least this share of its convex hull. */
const HIP_MIN_FILL = 0.97;
/** A ridge more than this above the eave is worth a second look (m). */
const RIDGE_HIGH = 4;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const rad = (deg: number) => (deg * Math.PI) / 180;

/**
 * P3-9 S1: the roof settings with every default filled in (owner answer 1: a home with nothing chosen gets a gable at 30 degrees with a
 * 0.5 m eave). SHED defaults to 12 degrees, FLAT to no overhang and a 0.50 m parapet (1.10 m when accessible); a value outside its range is
 * clamped and named in `clamped`; a non-finite one falls back to the default. The stored object is never written by viewing a page.
 */
export function resolveRoofSettings(exterior: HomeExterior | null | undefined): RoofSettings {
  const r = exterior?.roof;
  const type: RoofType = r?.type ?? 'GABLE';
  const clamped: string[] = [];
  const num = (name: string, value: number | undefined, def: number, lo: number, hi: number): number => {
    if (typeof value !== 'number' || !finite(value)) return def;
    const c = clamp(value, lo, hi);
    if (c !== value) clamped.push(name);
    return c;
  };
  const accessible = r?.accessible === true;
  const pitchDeg = num('pitchDeg', r?.pitchDeg, type === 'SHED' ? 12 : 30, 5, 50);
  const overhang = type === 'FLAT' ? 0 : num('overhang', r?.overhang, 0.5, 0, 1);
  const parapet = num('parapet', r?.parapet, accessible ? 1.1 : 0.5, 0.15, 1.4);
  const fall = typeof r?.fall === 'number' && finite(r.fall) ? ((r.fall % 360) + 360) % 360 : null;
  return { type, pitchDeg, overhang, ridge: r?.ridge === 'SHORT' ? 'SHORT' : 'LONG', fall, parapet, accessible, scope: r?.scope === 'ALL' ? 'ALL' : 'TOP', clamped };
}

// ───────────────────────────── patches ─────────────────────────────

/**
 * P3-9 S1: the roof patches: every connected piece of a level's cap region that no storey stands on (`EnvelopeLevel.capRegion`, noise under
 * 0.05 m2 or narrower than 0.08 m left out). The `ROOF` patches carry the chosen roof: the highest level's (nothing stands on it) with scope
 * TOP, every patch with scope ALL; the others are flat `TERRACE` patches (the setbacks). `runs` are the patch's boundary edges that lie on the
 * level's outer face (an eave or a parapet goes there, not along an upper storey); `spaceIds` the level's rooms under the patch.
 */
export function roofPatches(env: Pick<Envelope, 'levels'>, settings: RoofSettings | BuildingRoofSettings): RoofPatch[] {
  const out: RoofPatch[] = [];
  for (const lv of env.levels) {
    let index = 0;
    const outerEdges = edgesOf(lv.outer);
    const above = lv.aboveLevelId ? env.levels.find((l) => l.levelId === lv.aboveLevelId) : undefined;
    for (const polygon of lv.capRegion) {
      if (polygon.length === 0 || polyArea(polygon) < ENVELOPE_PATCH_MIN_AREA || meanWidth(polygon) < ENVELOPE_STEP_MIN) continue;
      const isRoof = lv.aboveLevelId === null || settings.scope === 'ALL' || (settings.scope === 'WINGS' && meanWidth(polygon) >= ENVELOPE_ROOF_WING_MIN_WIDTH);
      const runs: RoofPatchRun[] = [];
      for (const ring of polygon) {
        ring.forEach((p, i) => {
          const q = ring[(i + 1) % ring.length]!;
          const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (!(len > 1e-6)) return;
          const normal = rightNormal(p, q);
          for (const [s0, s1] of boundaryIntervals(p, q, outerEdges, 2e-3)) {
            if (!(s1 - s0 > 1e-3)) continue;
            // not along the storey above: it stands over the edge (flush or overhanging) and its wall rises there
            const a = along(p, q, s0), b = along(p, q, s1);
            const free = subtractIntervals([[0, s1 - s0]], coveredRanges(a, b, s1 - s0, normal, above?.outer));
            for (const [f0, f1] of free) if (f1 - f0 > 1e-3) runs.push({ a: along(a, b, f0), b: along(a, b, f1), normal });
          }
        });
      }
      const spaceIds: string[] = [];
      for (const r of lv.rooms) {
        try {
          if (multiArea(intersectMulti([[r.poly]], [polygon])) > 0.01) spaceIds.push(r.spaceId);
        } catch {
          /* the room is not counted under this patch */
        }
      }
      out.push({
        id: `${lv.levelId}#${index++}`,
        levelId: lv.levelId,
        kind: isRoof ? 'ROOF' : 'TERRACE',
        polygon: polygon.map((r) => r.map((p) => [p[0], p[1]] as Vec2)),
        area: polyArea(polygon),
        eaveY: lv.capTopY,
        capBottomY: lv.capBottomY,
        spaceIds,
        runs,
      });
    }
  }
  return out;
}

// ───────────────────────────── geometry helpers ─────────────────────────────

const flatCells = (grown: MultiPoly2, y: number): RoofCell[] => grown.filter((p) => p.length > 0).map((p) => ({ ring: p[0]!.map((v) => [v[0], v[1]] as Vec2), holes: p.slice(1).map((h) => h.map((v) => [v[0], v[1]] as Vec2)), plane: [0, 0, y] }));

/** Reflex vertices of a counter-clockwise ring. */
function reflexCount(ring: readonly Vec2[]): number {
  const n = ring.length;
  let c = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[(i + n - 1) % n]!, b = ring[i]!, d = ring[(i + 1) % n]!;
    if ((b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]) < -1e-9) c++;
  }
  return c;
}

/** `ring` clipped to `f >= 0` (Sutherland-Hodgman; `f` is linear in the point). */
function clipHalfPlane(ring: readonly Vec2[], f: (p: Vec2) => number): Vec2[] {
  const out: Vec2[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!, b = ring[(i + 1) % n]!;
    const fa = f(a), fb = f(b);
    if (fa >= -1e-12) out.push(a);
    if ((fa > 1e-12 && fb < -1e-12) || (fa < -1e-12 && fb > 1e-12)) {
      const k = fa / (fa - fb);
      out.push([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])]);
    }
  }
  return out;
}

const planeHeight = (c: RoofCell, p: Vec2): number => c.plane[0] * p[0] + c.plane[1] * p[1] + c.plane[2];

function distToRing(p: Vec2, ring: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
    const k = l2 === 0 ? 0 : clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2, 0, 1);
    best = Math.min(best, Math.hypot(p[0] - (a[0] + k * dx), p[1] - (a[1] + k * dz)));
  }
  return best;
}

/** The cell that holds a point (boundary points included), or null outside the roof. */
export function roofCellAt(cells: readonly RoofCell[], p: Vec2): RoofCell | null {
  for (const c of cells) {
    const poly: Poly2 = [c.ring, ...c.holes];
    if (pointInPoly(p, poly) || poly.some((r) => distToRing(p, r) < 1e-6)) return c;
  }
  return null;
}

/** The roof top height at a point (the cell that holds it, boundary points included), or null outside the roof. */
export function roofHeightAt(cells: readonly RoofCell[], p: Vec2): number | null {
  const c = roofCellAt(cells, p);
  return c ? planeHeight(c, p) : null;
}

interface Built {
  cells: RoofCell[];
  grown: MultiPoly2;
  ridgeY: number;
  ridgeLine: [Vec2, Vec2] | null;
  /** S1b: a winged roof's wings and creases. */
  wings?: RoofWing[];
  creases?: RoofCrease[];
}

/** S1b: a notched rectilinear patch (what the single gable / hip refuse) as wings; `built` or the limit that refused it. */
function tryWinged(patch: RoofPatch, settings: RoofSettings | BuildingRoofSettings, hip: boolean, tan: number): { built: Built } | { refusal: WingRefusal } {
  try {
    const w = buildWingedRoof({ polygon: patch.polygon, eave: patch.eaveY, tan, overhang: settings.overhang, hip, ridgeShort: settings.ridge === 'SHORT' });
    if (!w.ok) return { refusal: w.refusal };
    return { built: { cells: w.cells, grown: w.grown, ridgeY: w.ridgeY, ridgeLine: w.ridgeLine, wings: w.wings, creases: w.creases } };
  } catch {
    return { refusal: 'DEGENERATE' };
  }
}

function grow(polygon: MultiPoly2, d: number): MultiPoly2 {
  if (d <= 0) return polygon;
  const g = offsetMulti(polygon, d);
  if (g.length === 0) throw new Error('empty grown patch');
  return g;
}

/** Two consecutive ring vertices closer than this (m, 1 micrometre) are one vertex; far below the 1e-5 weld of the mesh tests and anything drawn. */
const REPEAT_EPS = 1e-6;

/**
 * A ring without consecutive repeated vertices (closer than `REPEAT_EPS`, the closing vertex included). The cells of a hip that meet at the apex of a
 * square (or of any equal-sided hull) are clipped to a point that float noise splits in two: the extra vertex made a zero-area triangle that
 * doubled the edges of the neighbouring cells and left the roof open at some rotations. The cells of an exact apex have no repeat: unchanged. A single gable over a notched plan has the same artefact where the grown patch is clipped on a retry grid
 * (several vertices a few micrometres apart).
 */
function dropRepeats(ring: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > REPEAT_EPS) out.push(p);
  }
  while (out.length > 1 && Math.hypot(out[0]![0] - out[out.length - 1]![0], out[0]![1] - out[out.length - 1]![1]) <= REPEAT_EPS) out.pop();
  return out;
}

function buildGable(outer: readonly Vec2[], patch: Poly2, eave: number, tan: number, overhang: number, ridgeShort: boolean): Built {
  const rect = minAreaRect(outer);
  const u: Vec2 = [Math.cos(rect.angle), Math.sin(rect.angle)];
  const w: Vec2 = [-u[1], u[0]];
  const ridge = ridgeShort ? w : u;
  const across = ridgeShort ? u : w;
  const c = rect.centre;
  const dot = (p: Vec2, v: Vec2) => (p[0] - c[0]) * v[0] + (p[1] - c[1]) * v[1];
  const half = Math.max(...outer.map((p) => Math.abs(dot(p, across))));
  if (!(half > 1e-6)) throw new Error('degenerate gable');
  const grown = grow([patch], overhang);
  const all = grown.flatMap((p) => p[0]!);
  const R = Math.max(...all.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]))) + 10;
  const quad = (sign: 1 | -1): Vec2[] => [
    [c[0] - ridge[0] * R, c[1] - ridge[1] * R],
    [c[0] + ridge[0] * R, c[1] + ridge[1] * R],
    [c[0] + ridge[0] * R + across[0] * R * sign, c[1] + ridge[1] * R + across[1] * R * sign],
    [c[0] - ridge[0] * R + across[0] * R * sign, c[1] - ridge[1] * R + across[1] * R * sign],
  ];
  const cells: RoofCell[] = [];
  for (const sign of [1, -1] as const) {
    // s = (p - c) . across; side +: h = eave + tan * (half - s), side -: h = eave + tan * (half + s)
    const k = -sign * tan;
    const plane: [number, number, number] = [k * across[0], k * across[1], eave + tan * half - k * (c[0] * across[0] + c[1] * across[1])];
    for (const poly of intersectMulti(grown, [[quad(sign)]])) {
      const ring = dropRepeats(poly[0]!.map((p) => [p[0], p[1]] as Vec2));
      if (ring.length < 3) continue;
      cells.push({ ring, holes: poly.slice(1).map((h) => dropRepeats(h.map((p) => [p[0], p[1]] as Vec2))).filter((h) => h.length >= 3), plane });
    }
  }
  const along_ = outer.map((p) => dot(p, ridge));
  const lo = Math.min(...along_), hi = Math.max(...along_);
  return { cells, grown, ridgeY: eave + tan * half, ridgeLine: [[c[0] + ridge[0] * lo, c[1] + ridge[1] * lo], [c[0] + ridge[0] * hi, c[1] + ridge[1] * hi]] };
}

function buildHip(outer: readonly Vec2[], eave: number, tan: number, overhang: number): Built {
  const hull = convexHull(outer);
  if (hull.length < 3 || Math.abs(signedArea(hull)) < 1e-9) throw new Error('degenerate hip');
  const grown = grow([[hull]], overhang);
  const n = hull.length;
  const nOut = hull.map((p, i) => rightNormal(p, hull[(i + 1) % n]!));
  // d_i(p): distance inside the edge-i line (negative outside)
  const d = (i: number, p: Vec2) => -((p[0] - hull[i]![0]) * nOut[i]![0] + (p[1] - hull[i]![1]) * nOut[i]![1]);
  const cells: RoofCell[] = [];
  for (let i = 0; i < n; i++) {
    for (const poly of grown) {
      let ring: Vec2[] = poly[0]!;
      for (let j = 0; j < n && ring.length >= 3; j++) if (j !== i) ring = clipHalfPlane(ring, (p) => d(j, p) - d(i, p));
      ring = dropRepeats(ring);
      if (ring.length < 3 || Math.abs(signedArea(ring)) < 1e-9) continue;
      // h = eave + tan * d_i(p) with d_i(p) = n_i . P_i - n_i . p
      cells.push({ ring: ring.map((p) => [p[0], p[1]] as Vec2), holes: [], plane: [-tan * nOut[i]![0], -tan * nOut[i]![1], eave + tan * (nOut[i]![0] * hull[i]![0] + nOut[i]![1] * hull[i]![1])] });
    }
  }
  let ridgeY = -Infinity;
  for (const c of cells) for (const p of c.ring) ridgeY = Math.max(ridgeY, planeHeight(c, p));
  const top: Vec2[] = [];
  for (const c of cells) for (const p of c.ring) if (planeHeight(c, p) >= ridgeY - 1e-6 && !top.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6)) top.push(p);
  let ridgeLine: [Vec2, Vec2] | null = null;
  let best = -1;
  for (let i = 0; i < top.length; i++) for (let j = i; j < top.length; j++) {
    const l = Math.hypot(top[i]![0] - top[j]![0], top[i]![1] - top[j]![1]);
    if (l > best) { best = l; ridgeLine = [top[i]!, top[j]!]; }
  }
  return { cells, grown, ridgeY, ridgeLine };
}

function buildShed(outer: readonly Vec2[], patch: Poly2, runs: readonly RoofPatchRun[], eave: number, tan: number, overhang: number, fall: number | null): Built {
  const rect = minAreaRect(outer);
  const w: Vec2 = [-Math.sin(rect.angle), Math.cos(rect.angle)]; // the short axis (the long one is the eave line)
  let dir: Vec2;
  if (fall !== null) dir = [Math.sin(rad(fall)), -Math.cos(rad(fall))];
  else {
    const az = (v: Vec2) => ((Math.atan2(v[0], -v[1]) * 180) / Math.PI + 360) % 360;
    const neg: Vec2 = [-w[0], -w[1]];
    const score = (v: Vec2) => runs.reduce((s, r) => s + (r.normal[0] * v[0] + r.normal[1] * v[1] > 0.7 ? Math.hypot(r.b[0] - r.a[0], r.b[1] - r.a[1]) : 0), 0);
    const sw = score(w), sn = score(neg);
    dir = sw > sn + 1e-9 ? w : sn > sw + 1e-9 ? neg : az(w) <= az(neg) ? w : neg;
  }
  const s = (p: Vec2) => p[0] * dir[0] + p[1] * dir[1];
  const hi = Math.max(...outer.map(s)), lo = Math.min(...outer.map(s));
  const grown = grow([patch], overhang);
  const plane: [number, number, number] = [-tan * dir[0], -tan * dir[1], eave + tan * hi];
  const cells: RoofCell[] = grown.map((p) => ({ ring: p[0]!.map((v) => [v[0], v[1]] as Vec2), holes: p.slice(1).map((h) => h.map((v) => [v[0], v[1]] as Vec2)), plane }));
  return { cells, grown, ridgeY: eave + tan * (hi - lo), ridgeLine: null };
}

// ───────────────────────────── the roof ─────────────────────────────

/**
 * P3-9 S1: the roof of one patch. A `TERRACE` patch is a flat cap with a parapet. A `ROOF` patch follows `settings`:
 * - FLAT: the cap (slab of the level's cap thickness) with a parapet on the free runs; never refused.
 * - SHED: one plane over any simple polygon, falling across the shorter side of the oriented rectangle (or `fall`).
 * - GABLE: the plane `h = eave + tan(p) * (half - |u - ridge|)` over the patch grown by the overhang, split at the ridge, when the patch fills at least
 *   88 % of its oriented rectangle with at most one reflex vertex and no hole.
 * - HIP: `h = eave + tan(p) * min(distance inside each edge)` over the convex hull, when the patch fills at least 97 % of its hull.
 * - S1b, WINGS: what those two refuse (a notched plan: L, T, U, Z, stepped) is split into rectangular wings, each with its own ridge at the same eave
 *   height, the roof the upper envelope of the wings (`envelopeWings.ts`: method and limits); `RoofResult.wings`, `creases`. Still refused with
 *   `ROOF_SHAPE_UNSUPPORTED` / `ROOF_NOT_CONVEX` and `wingRefusal` naming the limit: a plan that is not rectilinear (4 degrees), a patch with a hole,
 *   more than six wings, a wing under 1.5 m wide.
 * A refused (or failing) pitched roof falls back to FLAT with the refusal note: the user's choice is never overridden silently.
 * The plane meets the wall top (`eaveY`) at the wall face; the overhang continues the slope below it (the drip edge is `overhang * tan`
 * under the eave). The faces tile the grown patch; the slab is `ENVELOPE_ROOF_THICKNESS` thick (vertical). Notes: `ROOF_SCHEMATIC` always,
 * `RIDGE_HIGH` (ridge over 4 m above the eave), `ROOF_BELOW_CEILING` (the underside at a corner of a room under the roof is below that
 * room's ceiling), `ROOF_SETTING_CLAMPED`. `rooms` are the level's rooms. Pure; never throws.
 */
export function roofFor(patch: RoofPatch, settings: RoofSettings | BuildingRoofSettings, rooms: readonly EnvelopeRoom[]): RoofResult {
  const requested: RoofType = patch.kind === 'ROOF' ? settings.type : 'FLAT';
  const notes: EnvelopeNote[] = [{ code: 'ROOF_SCHEMATIC', levelId: patch.levelId, patchId: patch.id }];
  const note = (code: EnvelopeNoteCode, value?: number, spaceId?: string) => notes.push({ code, levelId: patch.levelId, patchId: patch.id, ...(value !== undefined ? { value } : {}), ...(spaceId ? { spaceId } : {}) });
  if (patch.kind === 'ROOF' && settings.clamped.length > 0) note('ROOF_SETTING_CLAMPED', settings.clamped.length);

  const outer = patch.polygon[0] ?? [];
  const tan = Math.tan(rad(settings.pitchDeg));
  let built: Built | null = null;
  let type: RoofType = requested;
  let refusal: EnvelopeNoteCode | null = null;
  let wingRefusal: WingRefusal | null = null;

  if (requested !== 'FLAT') {
    try {
      // The shape is classified on the ring simplified at the misalignment threshold: two scanned rooms a few cm out of line leave jogs that are
      // scan noise, not an L (each jog would count as two reflex vertices). The roof itself is built from the real patch.
      const cls = simplifyRing(outer, ENVELOPE_STEP_MIN, 3);
      const area = polyArea([cls]);
      if (requested === 'GABLE') {
        const rect = minAreaRect(cls);
        if (patch.polygon.length > 1 || !(area / Math.max(1e-9, rect.length * rect.width) >= GABLE_MIN_FILL) || reflexCount(cls) > 1) {
          // S1b: a notched plan the single gable cannot close is split into rectangular wings (still refused with the old note where that cannot be done honestly)
          const w = tryWinged(patch, settings, false, tan);
          if ('built' in w) built = w.built;
          else {
            refusal = 'ROOF_SHAPE_UNSUPPORTED';
            wingRefusal = w.refusal;
          }
        } else built = buildGable(outer, patch.polygon, patch.eaveY, tan, settings.overhang, settings.ridge === 'SHORT');
      } else if (requested === 'HIP') {
        const hullArea = Math.abs(signedArea(convexHull(cls)));
        if (patch.polygon.length > 1 || !(area / Math.max(1e-9, hullArea) >= HIP_MIN_FILL)) {
          const w = tryWinged(patch, settings, true, tan);
          if ('built' in w) built = w.built;
          else {
            refusal = 'ROOF_NOT_CONVEX';
            wingRefusal = w.refusal;
          }
        } else built = buildHip(outer, patch.eaveY, tan, settings.overhang);
      } else {
        built = buildShed(outer, patch.polygon, patch.runs, patch.eaveY, tan, settings.overhang, settings.fall);
      }
      if (built && !(finite(built.ridgeY) && built.cells.length > 0 && built.cells.every((c) => c.plane.every(finite) && c.ring.every((p) => finite(p[0]) && finite(p[1]))))) {
        built = null;
        refusal = requested === 'HIP' ? 'ROOF_NOT_CONVEX' : 'ROOF_SHAPE_UNSUPPORTED';
      }
    } catch {
      built = null;
      refusal = requested === 'HIP' ? 'ROOF_NOT_CONVEX' : 'ROOF_SHAPE_UNSUPPORTED';
    }
    if (!built) {
      type = 'FLAT';
      note(refusal ?? 'ROOF_SHAPE_UNSUPPORTED');
    }
  }

  if (type === 'FLAT' || !built) {
    const grown: MultiPoly2 = [patch.polygon];
    return {
      patchId: patch.id,
      levelId: patch.levelId,
      requested,
      type: 'FLAT',
      fallback: requested !== 'FLAT',
      pitchDeg: settings.pitchDeg,
      overhang: 0,
      eaveY: patch.eaveY,
      ridgeY: null,
      thickness: Math.max(0.05, patch.eaveY - patch.capBottomY),
      grown,
      cells: flatCells(grown, patch.eaveY),
      parapet: settings.parapet,
      ridgeLine: null,
      runs: patch.runs,
      notes,
      wings: null,
      creases: [],
      wingRefusal,
    };
  }

  if (built.ridgeY - patch.eaveY > RIDGE_HIGH) note('RIDGE_HIGH', built.ridgeY - patch.eaveY);
  // the underside at a corner of a room under the roof must not be below that room's ceiling
  let worst = 0;
  let worstRoom: string | undefined;
  for (const r of rooms) {
    if (!patch.spaceIds.includes(r.spaceId)) continue;
    for (const p of r.poly) {
      const h = roofHeightAt(built.cells, p);
      if (h === null) continue;
      const short = r.top - (h - ENVELOPE_ROOF_THICKNESS);
      if (short > worst) { worst = short; worstRoom = r.spaceId; }
    }
  }
  if (worst > 1e-6) note('ROOF_BELOW_CEILING', worst, worstRoom);

  return {
    patchId: patch.id,
    levelId: patch.levelId,
    requested,
    type,
    fallback: false,
    pitchDeg: settings.pitchDeg,
    overhang: settings.overhang,
    eaveY: patch.eaveY,
    ridgeY: built.ridgeY,
    thickness: ENVELOPE_ROOF_THICKNESS,
    grown: built.grown,
    cells: built.cells,
    parapet: null,
    ridgeLine: built.ridgeLine,
    runs: patch.runs,
    notes,
    wings: built.wings ?? null,
    creases: built.creases ?? [],
    wingRefusal: null,
  };
}

/** The region with every part narrower than `2 * w` opened away (an erosion by `w`, then a mitred growth by `w`); the region itself when a step fails. */
function openRegion(mp: MultiPoly2, w: number): MultiPoly2 {
  if (mp.length === 0) return mp;
  try {
    return offsetMulti(offsetMulti(mp, -w), w);
  } catch {
    return mp;
  }
}

/** The roofs of every patch of the envelope for the given settings (`null` = the derived defaults). Pure; never throws. */
export function buildRoofs(env: Pick<Envelope, 'levels'>, exterior: HomeExterior | null | undefined): RoofResult[] {
  return buildRoofsWith(env, resolveRoofSettings(exterior));
}

/** `buildRoofs` for already resolved settings (a home's `resolveRoofSettings` or a building's `resolveBuildingRoofSettings`). Pure; never throws. */
export function buildRoofsWith(env: Pick<Envelope, 'levels'>, settings: RoofSettings | BuildingRoofSettings): RoofResult[] {
  const roomsOf = new Map<string, readonly EnvelopeRoom[]>(env.levels.map((l: EnvelopeLevel) => [l.levelId, l.rooms]));
  return roofPatches(env, settings).map((p) => roofFor(p, settings, roomsOf.get(p.levelId) ?? []));
}

// ───────────────────────────── buildings ─────────────────────────────

/** The roof input of a building (`BuildingExterior.roof`, S3): every field optional, the scope defaults to `WINGS`, the type to HIP (owner 2026-11-16). */
export interface BuildingRoofInput {
  type?: RoofType;
  pitchDeg?: number;
  overhang?: number;
  ridge?: 'LONG' | 'SHORT';
  fall?: number;
  parapet?: number;
  accessible?: boolean;
  scope?: BuildingRoofScope;
}

/**
 * P3-8e: the roof settings of a building. Same defaults, ranges and clamping as `resolveRoofSettings` (shared code path), except the default type
 * is HIP (kırma, owner answer 2026-11-16) and the scope is read as it is (`TOP`, `ALL` or `WINGS`, default `WINGS`): it does NOT go through the
 * home enum mapping, which turns everything but `ALL` into `TOP`.
 */
export function resolveBuildingRoofSettings(roof: BuildingRoofInput | null | undefined): BuildingRoofSettings {
  const { type, scope: _scope, ...rest } = roof ?? {};
  const base = resolveRoofSettings({ v: 1, roof: { ...rest, type: type ?? 'HIP', scope: 'TOP' } } as HomeExterior);
  const scope: BuildingRoofScope = roof?.scope === 'TOP' || roof?.scope === 'ALL' || roof?.scope === 'WINGS' ? roof.scope : 'WINGS';
  return { ...base, scope };
}

/**
 * P3-8e: the roofs of a building before the cut against higher wings: `buildRoofsWith` on the cap regions with the ribbons opened away (see
 * `buildBuildingRoofs`). Exported for the tests that show the cut is needed; the views use `buildBuildingRoofs`.
 */
export function buildBuildingRoofsUntrimmed(env: Pick<Envelope, 'levels'>, settings: BuildingRoofSettings): RoofResult[] {
  // The cap region keeps a 0.05 m ribbon where a higher wing stands flush over the level (the cap tucks under its wall); next to a stepped wing the
  // ribbon is part of the wing's patch and turns it into a patch with a hole (no pitched roof). Roofs read the region with such ribbons opened away.
  const cleaned = { levels: env.levels.map((l) => ({ ...l, capRegion: openRegion(l.capRegion, ENVELOPE_STEP_MIN / 2) })) };
  return buildRoofsWith(cleaned, settings);
}

/**
 * P3-8e: the roofs of a building: `buildRoofsWith` then, for every roof, the edges that stand against a HIGHER wing lose their overhang: each roof
 * face and its footprint are cut by the outer faces of every level above the roof's level (shrunk 0.05 m, the very line the cap region stops at), so
 * no roof reaches into a higher skin. Faces keep their planes; a face the cut splits becomes several. A failing cut leaves that roof as built.
 */
export function buildBuildingRoofs(env: Pick<Envelope, 'levels'>, settings: BuildingRoofSettings): RoofResult[] {
  const roofs = buildBuildingRoofsUntrimmed(env, settings);
  const patchOf = new Map<string, Poly2>();
  try {
    for (const p of roofPatches(env, settings)) patchOf.set(p.id, p.polygon);
  } catch {
    /* no patch: only the plain cut */
  }
  const floorOf = new Map(env.levels.map((l) => [l.levelId, l.floorY]));
  return roofs.map((roof) => {
    const floor = floorOf.get(roof.levelId);
    if (floor === undefined) return roof;
    const higher = env.levels.filter((l) => l.floorY > floor + 0.05 && l.outer.length > 0);
    if (higher.length === 0) return roof;
    try {
      let region = unionMulti(higher.map((l) => offsetMulti(l.outer, -0.05)).filter((m) => m.length > 0));
      if (region.length === 0) return roof;
      // The eave that would stand in front of a taller facade (a flap beside the wing's wall, outside the roof's own patch) ends at the wall:
      // everything of the overhang band within `overhang` of a higher outer face that is not over the patch is cut away too.
      if (roof.overhang > 1e-6) {
        try {
          const patch = patchOf.get(roof.patchId);
          const band = unionMulti(higher.map((l) => offsetMulti(l.outer, roof.overhang)).filter((m) => m.length > 0));
          const flap = patch ? differenceMulti(band, [patch]) : [];
          if (flap.length > 0) region = unionMulti([region, flap]);
        } catch {
          /* the plain cut stands */
        }
      }
      const cells: RoofCell[] = roof.cells.flatMap((c) => {
        const cut = differenceMulti([[c.ring, ...c.holes]], region);
        return cut.filter((p) => p.length > 0 && polyArea([p[0]!]) > 1e-6).map((p) => ({ ring: p[0]!.map((v) => [v[0], v[1]] as Vec2), holes: p.slice(1).map((h) => h.map((v) => [v[0], v[1]] as Vec2)), plane: c.plane }));
      });
      if (cells.length === 0) return roof;
      return { ...roof, cells, grown: differenceMulti(roof.grown, region) };
    } catch {
      return roof;
    }
  });
}

import type { StairEvidence, StairEvidencePatch, StairParams, Vec2 } from '@keyif/scene-schema';
import { polygonArea } from './polygon';
import type { StairScanObject } from './stairFromScan';
import { stairLayout } from './stairs';

/**
 * Synthetic stair evidence for the LV-6a tests (NOT exported from the package index). One patch per tread, winder and landing of
 * `stairLayout(params, 0, rise)` that is "seen" (what a top-down view can see of the tread top), with this noise model:
 *   - elevation: Gaussian, sigma `elevSigma` (default 5 mm), plus the optional scale and offset;
 *   - position: per patch one rigid offset, uniform in +-`posMax` on each axis (default 5 cm; sigma = posMax / sqrt 3 = 2.9 cm),
 *     and per hull vertex a further uniform +-`vertexMax` (default 1 cm).
 * Everything is driven by a seeded mulberry32, so a test can sweep seeds. Rung numbers are `round(y / riser)` of the layout.
 */

export const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export interface FixtureItem {
  rung: number;
  kind: 'tread' | 'winder' | 'landing';
  polygon: Vec2[];
  y: number;
}
export interface FixtureOptions {
  seed?: number;
  /** Which layout items are seen (default all). */
  seen?: (item: FixtureItem) => boolean;
  /** Elevation noise sigma, m (default 0.005). */
  elevSigma?: number;
  /** Uniform +- bound of the rigid offset of a patch, m (default 0.05). */
  posMax?: number;
  /** Uniform +- bound added to every hull vertex, m (default 0.01). */
  vertexMax?: number;
  /** Multiplies every elevation (a depth scale error). */
  scale?: number;
  /** Added to every elevation, floor patch included (a vertical offset of the room's floor). */
  offset?: number;
  /** A floor patch (1.2 m x the width, in front of the foot, at elevation 0). */
  floorPatch?: boolean;
  /** The upper floor as a large patch beyond the last tread, at the layout's top elevation (rung n). */
  upperFloor?: boolean;
  /** Extra patches (outliers): elevation, centre and half sizes; the hull is an axis-aligned rectangle. */
  extra?: { elevation: number; centre: Vec2; half?: Vec2 }[];
  fit?: StairEvidence['fit'];
}

const gauss = (rnd: () => number) => Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12))) * Math.cos(2 * Math.PI * rnd());

const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
/** Convex hull, counter-clockwise (monotone chain). */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const lower: Vec2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Vec2[] = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Drops the vertices that change the hull's area least until at most `max` remain. */
function simplify(h: Vec2[], max: number): Vec2[] {
  const out = [...h];
  while (out.length > max) {
    let best = 0;
    let bestA = Infinity;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length]!;
      const b = out[i]!;
      const c = out[(i + 1) % out.length]!;
      const tri = Math.abs(cross(a, b, c)) / 2;
      if (tri < bestA) {
        bestA = tri;
        best = i;
      }
    }
    out.splice(best, 1);
  }
  return out;
}

const centroid = (poly: readonly Vec2[]): Vec2 => {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const f = p[0] * q[1] - q[0] * p[1];
    a += f;
    cx += (p[0] + q[0]) * f;
    cz += (p[1] + q[1]) * f;
  }
  return Math.abs(a) < 1e-12 ? poly[0]! : [cx / (3 * a), cz / (3 * a)];
};

/** The layout's treads, winders and (non-bottom) landings with their rung numbers. */
export function fixtureItems(params: StairParams, rise: number): FixtureItem[] {
  const layout = stairLayout(params, 0, rise);
  const riser = rise / params.riserCount;
  const rungOf = (y: number) => Math.round(y / riser);
  const items: FixtureItem[] = [];
  for (const f of layout.flights) for (const t of f.treads) items.push({ rung: rungOf(t.y), kind: 'tread', polygon: t.polygon, y: t.y });
  for (const w of layout.winders) items.push({ rung: rungOf(w.y), kind: 'winder', polygon: w.polygon, y: w.y });
  for (const l of layout.landings) if (l.kind !== 'BOTTOM') items.push({ rung: rungOf(l.y), kind: 'landing', polygon: l.polygon, y: l.y });
  return items.filter((i) => i.rung >= 1).sort((a, b) => a.rung - b.rung);
}

/** The evidence a phone would report for `params` seen as `options` say. `rise` is the true floor-to-floor the stair is built for. */
export function stairEvidenceFixture(params: StairParams, rise: number, options: FixtureOptions = {}): StairEvidence {
  const rnd = mulberry32(options.seed ?? 1);
  const elevSigma = options.elevSigma ?? 0.005;
  const posMax = options.posMax ?? 0.05;
  const vertexMax = options.vertexMax ?? 0.01;
  const scale = options.scale ?? 1;
  const offset = options.offset ?? 0;
  const layout = stairLayout(params, 0, rise);
  const uni = (m: number) => (rnd() * 2 - 1) * m;
  const patches: StairEvidencePatch[] = [];
  const add = (poly: Vec2[], y: number, noisy = true) => {
    const dx = noisy ? uni(posMax) : 0;
    const dz = noisy ? uni(posMax) : 0;
    const moved = poly.map((q): Vec2 => [q[0] + dx + (noisy ? uni(vertexMax) : 0), q[1] + dz + (noisy ? uni(vertexMax) : 0)]);
    const hull = simplify(convexHull(moved), 8);
    const area = polygonArea(poly);
    const c = centroid(poly);
    patches.push({
      elevation: y * scale + offset + (noisy ? gauss(rnd) * elevSigma : 0),
      mad: 0.004,
      area,
      samples: Math.round(area / 0.0025) * 12,
      hull: hull as StairEvidencePatch['hull'],
      centre: [c[0] + dx, c[1] + dz],
    });
  };
  for (const item of fixtureItems(params, rise)) if (!options.seen || options.seen(item)) add(item.polygon, item.y);
  const first = layout.flights[0];
  const lastFlight = layout.flights[layout.flights.length - 1];
  if (options.floorPatch && first) {
    const d = first.dir;
    const n: Vec2 = [-d[1], d[0]];
    const o = params.origin;
    const hw = params.width / 2;
    const a: Vec2 = [o[0] - d[0] * 1.2 - n[0] * hw, o[1] - d[1] * 1.2 - n[1] * hw];
    const b: Vec2 = [o[0] - n[0] * hw, o[1] - n[1] * hw];
    const c: Vec2 = [o[0] + n[0] * hw, o[1] + n[1] * hw];
    const e: Vec2 = [o[0] - d[0] * 1.2 + n[0] * hw, o[1] - d[1] * 1.2 + n[1] * hw];
    add([a, b, c, e], 0);
  }
  if (options.upperFloor && layout.topEdge && lastFlight) {
    const d = lastFlight.dir;
    const [p, q] = layout.topEdge;
    add([p, q, [q[0] + d[0], q[1] + d[1]], [p[0] + d[0], p[1] + d[1]]], rise);
  }
  for (const x of options.extra ?? []) {
    const [hx, hz] = x.half ?? [0.3, 0.3];
    const poly: Vec2[] = [[x.centre[0] - hx, x.centre[1] - hz], [x.centre[0] + hx, x.centre[1] - hz], [x.centre[0] + hx, x.centre[1] + hz], [x.centre[0] - hx, x.centre[1] + hz]];
    add(poly, x.elevation, false);
  }
  patches.sort((a, b) => a.elevation - b.elevation);
  const xs = layout.footprint.map((q) => q[0]);
  const zs = layout.footprint.map((q) => q[1]);
  const g = 0.3;
  const x0 = Math.min(...xs) - g, x1 = Math.max(...xs) + g, z0 = Math.min(...zs) - g, z1 = Math.max(...zs) + g;
  return {
    version: 1,
    roi: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]],
    patches,
    floorY: 0,
    cells: Math.round(patches.reduce((s, p) => s + p.area, 0) / 0.0025),
    roiCells: Math.round(((x1 - x0) * (z1 - z0)) / 0.0025),
    fit: options.fit ?? { wallPeak: 0.01, wallMad: 0.01, floorDelta: 0 },
    extractor: 'lv6-test',
  };
}

/** One stairs box over the stair's footprint bounds (the boxes RoomPlan would report, as far as the evidence binding cares). */
export function fixtureBox(params: StairParams, rise: number): StairScanObject {
  const fp = stairLayout(params, 0, rise).footprint;
  const xs = fp.map((q) => q[0]);
  const zs = fp.map((q) => q[1]);
  const w = Math.max(...xs) - Math.min(...xs);
  const d = Math.max(...zs) - Math.min(...zs);
  return { category: 'structure.stairs', width: w, depth: d, height: rise, position: { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: 0, z: (Math.max(...zs) + Math.min(...zs)) / 2 }, rotationY: 0 };
}

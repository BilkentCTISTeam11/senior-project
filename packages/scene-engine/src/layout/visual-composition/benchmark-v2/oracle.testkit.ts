// S4.4 independent oracle v2. Own geometry: no import from the production layout, graph, design-knowledge or visual modules.
// It reads only plain facts (room polygon, openings, item poses, product dimensions and the author's annotations).
// Every measure is continuous with an authored threshold and an authored tie tolerance. Statuses: ok | borderline | issue | n/a.
// Thresholds are provisional bands authored for this benchmark, not universal standards.
import type { Focal, ScenarioFacts } from './fixtures';

export interface OPose { readonly id: string; readonly productId: string; readonly x: number; readonly z: number; readonly rot: number }
export interface OProduct { readonly productId: string; readonly categorySlug: string; readonly width: number; readonly depth: number; readonly height: number;
  readonly materials: readonly string[]; readonly colours: readonly string[]; readonly styleTags: readonly string[] }
export interface ORoom {
  readonly polygon: readonly (readonly [number, number])[];
  readonly openings: readonly { readonly id: string; readonly type: string; readonly wallIndex: number; readonly offset: number; readonly width: number }[];
}
export interface OInput { readonly room: ORoom; readonly poses: readonly OPose[]; readonly products: ReadonlyMap<string, OProduct>; readonly facts: Pick<ScenarioFacts,
  'seatIds' | 'deskIds' | 'focals' | 'focalPolicy' | 'symmetryIntent' | 'symmetryPairs' | 'rhythmSets'> }

/** Authored provisional bands. value is "worse when larger" unless noted. tie = tolerance inside which the status is borderline. */
export const BANDS = Object.freeze({
  alignment: { thr: 0.10, tie: 0.03, scale: 0.10, nearMissMin: 0.03, nearMissMax: 0.35 },
  proportionCoffee: { lo: 0.35, hi: 0.85, tie: 0.04, scale: 0.2 },
  proportionTv: { lo: 0.55, hi: 1.3, tie: 0.05, scale: 0.3 },
  proportionRugOutside: { thr: 0.30, tie: 0.08, scale: 0.3 },
  proportionRoomShare: { thr: 0.38, tie: 0.03, scale: 0.15 },
  balanceLateral: { thr: 0.45, tie: 0.08, scale: 0.4 },
  balanceRoom: { thr: 0.13, tie: 0.02, scale: 0.1 },
  negLargestShare: { thr: 0.64, tie: 0.04, scale: 0.2, below: true },
  negFragments: { thr: 2, tie: 0, scale: 2 },
  negDoorOpen: { thr: 0.72, tie: 0.05, scale: 0.3, below: true },
  focalSeatAngleDeg: { thr: 55, tie: 8, scale: 40 },
  focalBlocked: { thr: 0.0, tie: 0.0, scale: 1 },
  symPos: { thr: 0.18, tie: 0.05, scale: 0.3 },
  symRotDeg: { thr: 12, tie: 4, scale: 30 },
  cohesionGap: { thr: 1.1, tie: 0.15, scale: 0.8 },
  rhythmCv: { thr: 0.12, tie: 0.03, scale: 0.2 },
  tieBand: 0.05,
});
export type Status = 'ok' | 'borderline' | 'issue' | 'n/a';
export interface Measure { readonly name: string; readonly dimension: Dimension; readonly value: number | null; readonly status: Status; readonly excess: number }
export type Dimension = 'alignment' | 'proportion' | 'balance' | 'negativeSpace' | 'focal' | 'symmetry' | 'cohesion' | 'rhythm';
export const DIMENSIONS: readonly Dimension[] = ['alignment', 'proportion', 'balance', 'negativeSpace', 'focal', 'symmetry', 'cohesion', 'rhythm'];

// ---- geometry ----------------------------------------------------------------------------------------------------------------------
type P = readonly [number, number];
const TAU = Math.PI * 2;
const norm = (a: number): number => { let r = a % TAU; if (r > Math.PI) r -= TAU; if (r < -Math.PI) r += TAU; return r; };
const deg = (r: number): number => Math.abs(norm(r)) * 180 / Math.PI;
const front = (p: OPose): P => [Math.sin(p.rot), Math.cos(p.rot)];
const lateral = (p: OPose): P => [Math.cos(p.rot), -Math.sin(p.rot)];
const dot = (a: P, b: P): number => a[0] * b[0] + a[1] * b[1];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const len = (a: P): number => Math.hypot(a[0], a[1]);
export function corners(p: OPose, w: number, d: number, pad = 0): P[] {
  const c = Math.cos(p.rot), s = Math.sin(p.rot);
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([a, b]): P => {
    const u = a * (w / 2 + pad), v = b * (d / 2 + pad);
    return [p.x + u * c + v * s, p.z - u * s + v * c];
  });
}
function inPoly(pt: P, poly: readonly P[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!, [xj, zj] = poly[j]!;
    if ((zi > pt[1]) !== (zj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function segDist(p: P, a: P, b: P): number {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return len(sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t]));
}
const cross = (o: P, a: P, b: P): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const segCross = (p1: P, p2: P, p3: P, p4: P): boolean => cross(p1, p2, p3) * cross(p1, p2, p4) < 0 && cross(p3, p4, p1) * cross(p3, p4, p2) < 0;
function polyGap(a: readonly P[], b: readonly P[]): number {
  if (a.some((p) => inPoly(p, b)) || b.some((p) => inPoly(p, a))) return 0;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (segCross(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!)) return 0;
  let best = Infinity;
  for (const [s, t] of [[a, b], [b, a]] as const) for (const p of s) for (let i = 0; i < t.length; i++) best = Math.min(best, segDist(p, t[i]!, t[(i + 1) % t.length]!));
  return best;
}
const inRect = (pt: P, p: OPose, w: number, d: number, pad: number): boolean => {
  const r = sub(pt, [p.x, p.z]);
  return Math.abs(dot(r, lateral(p))) <= w / 2 + pad && Math.abs(dot(r, front(p))) <= d / 2 + pad;
};

interface Item { readonly pose: OPose; readonly prod: OProduct; readonly slug: string; readonly pos: P }
const itemsOf = (input: OInput): Item[] => input.poses.map((pose) => {
  const prod = input.products.get(pose.productId)!;
  return { pose, prod, slug: prod.categorySlug, pos: [pose.x, pose.z] };
});
const byId = (items: readonly Item[], id: string): Item | undefined => items.find((i) => i.pose.id === id);
const focalPoint = (items: readonly Item[], f: Focal): P | null => f.itemId ? (byId(items, f.itemId)?.pos ?? null) : (f.point as P | undefined) ?? null;

function band(name: string, dimension: Dimension, value: number | null, b: { thr: number; tie: number; scale: number; below?: boolean }): Measure {
  if (value === null) return { name, dimension, value, status: 'n/a', excess: 0 };
  const over = b.below ? b.thr - value : value - b.thr;
  const status: Status = over > b.tie ? 'issue' : over >= -b.tie && b.tie > 0 ? 'borderline' : over > 0 ? 'issue' : 'ok';
  return { name, dimension, value: Math.round(value * 1e6) / 1e6, status, excess: Math.round(Math.max(0, over - b.tie) / b.scale * 1e6) / 1e6 };
}

// ---- raster -------------------------------------------------------------------------------------------------------------------------
const CELL = 0.1;
export interface Raster { readonly nx: number; readonly nz: number; readonly x0: number; readonly z0: number; readonly inside: Uint8Array; readonly blocked: Uint8Array }
export function raster(input: OInput, items: readonly Item[], clearance: number): Raster {
  const xs = input.room.polygon.map((p) => p[0]), zs = input.room.polygon.map((p) => p[1]);
  const x0 = Math.min(...xs), z0 = Math.min(...zs), nx = Math.ceil((Math.max(...xs) - x0) / CELL), nz = Math.ceil((Math.max(...zs) - z0) / CELL);
  const inside = new Uint8Array(nx * nz), blocked = new Uint8Array(nx * nz);
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const pt: P = [x0 + (i + 0.5) * CELL, z0 + (j + 0.5) * CELL];
    if (!inPoly(pt, input.room.polygon)) continue;
    inside[i * nz + j] = 1;
    for (const it of items) if (it.prod.height > 0.1 && inRect(pt, it.pose, it.prod.width, it.prod.depth, clearance)) { blocked[i * nz + j] = 1; break; }
  }
  return { nx, nz, x0, z0, inside, blocked };
}
export function regions(r: Raster): number[] {
  const seen = new Uint8Array(r.nx * r.nz), sizes: number[] = [];
  for (let s = 0; s < r.nx * r.nz; s++) {
    if (!r.inside[s] || r.blocked[s] || seen[s]) continue;
    let count = 0; const stack = [s]; seen[s] = 1;
    while (stack.length) {
      const c = stack.pop()!; count++;
      const i = Math.floor(c / r.nz), j = c % r.nz;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const a = i + di, b = j + dj;
        if (a < 0 || b < 0 || a >= r.nx || b >= r.nz) continue;
        const k = a * r.nz + b;
        if (r.inside[k] && !r.blocked[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    sizes.push(count);
  }
  return sizes.sort((a, b) => b - a);
}
const wallPoint = (room: ORoom, o: ORoom['openings'][number]): { centre: P; inward: P } => {
  const a = room.polygon[o.wallIndex]!, b = room.polygon[(o.wallIndex + 1) % room.polygon.length]!;
  const l = len(sub(b, a)), t: P = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  const centre: P = [a[0] + t[0] * (o.offset + o.width / 2), a[1] + t[1] * (o.offset + o.width / 2)];
  let n: P = [-t[1], t[0]];
  if (!inPoly([centre[0] + n[0] * 0.3, centre[1] + n[1] * 0.3], room.polygon as P[])) n = [-n[0], -n[1]];
  return { centre, inward: n };
};
/** Share of the 1.2 m deep, door-wide strip inside the room that no furniture footprint covers. */
export function doorOpenness(input: OInput, items: readonly Item[]): number | null {
  const doors = input.room.openings.filter((o) => o.type === 'DOOR');
  if (!doors.length) return null;
  let worst = 1;
  for (const d of doors) {
    const { centre, inward } = wallPoint(input.room, d);
    const tang: P = [-inward[1], inward[0]];
    let total = 0, free = 0;
    for (let a = 0.05; a < 1.2; a += 0.1) for (let b = -d.width / 2 + 0.05; b < d.width / 2; b += 0.1) {
      const pt: P = [centre[0] + inward[0] * a + tang[0] * b, centre[1] + inward[1] * a + tang[1] * b];
      if (!inPoly(pt, input.room.polygon as P[])) continue;
      total++;
      if (!items.some((it) => it.prod.height > 0.1 && inRect(pt, it.pose, it.prod.width, it.prod.depth, 0.05))) free++;
    }
    if (total) worst = Math.min(worst, free / total);
  }
  return worst;
}

// ---- measures -----------------------------------------------------------------------------------------------------------------------
const AXIS_SLUGS = new Set(['kanepe', 'sehpa', 'hali', 'tv-unitesi', 'yatak', 'yemek-masasi', 'calisma-masasi']);

function alignmentMeasures(items: readonly Item[]): Measure[] {
  const B = BANDS.alignment;
  let worst = 0, any = false;
  const axis = items.filter((i) => AXIS_SLUGS.has(i.slug));
  for (let a = 0; a < axis.length; a++) for (let b = a + 1; b < axis.length; b++) {
    const A = axis[a]!, Bb = axis[b]!;
    if (Math.abs(Math.abs(dot(front(A.pose), front(Bb.pose))) - 1) > 0.01) continue; // different orientation classes are not an alignment pair
    any = true;
    const off = Math.abs(dot(sub(Bb.pos, A.pos), lateral(A.pose)));
    if (off > B.nearMissMin && off <= B.nearMissMax) worst = Math.max(worst, off);
  }
  return [band('alignment.centreLine', 'alignment', any ? worst : null, B)];
}

function proportionMeasures(items: readonly Item[], input: OInput): Measure[] {
  const out: Measure[] = [];
  const sofa = items.find((i) => i.slug === 'kanepe'), coffee = items.find((i) => i.slug === 'sehpa'), tv = items.find((i) => i.slug === 'tv-unitesi');
  const rug = items.find((i) => i.slug === 'hali');
  const ratioBand = (name: string, v: number | null, b: { lo: number; hi: number; tie: number; scale: number }): Measure => {
    if (v === null) return { name, dimension: 'proportion', value: null, status: 'n/a', excess: 0 };
    const over = Math.max(b.lo - v, v - b.hi);
    return { name, dimension: 'proportion', value: Math.round(v * 1e6) / 1e6, status: over > b.tie ? 'issue' : over >= -b.tie ? 'borderline' : 'ok', excess: Math.max(0, over - b.tie) / b.scale };
  };
  out.push(ratioBand('proportion.coffeeToSofa', sofa && coffee ? Math.max(coffee.prod.width, coffee.prod.depth) / sofa.prod.width : null, BANDS.proportionCoffee));
  out.push(ratioBand('proportion.tvToSofa', sofa && tv ? tv.prod.width / sofa.prod.width : null, BANDS.proportionTv));
  // the coffee table sits on the rug: distance of the table footprint outside the rug rectangle
  let outside: number | null = null;
  if (rug && coffee) {
    const r = sub(coffee.pos, rug.pos); // the table centre sits on the rug: distance of the centre outside the rug rectangle
    outside = Math.max(Math.abs(dot(r, lateral(rug.pose))) - rug.prod.width / 2, Math.abs(dot(r, front(rug.pose))) - rug.prod.depth / 2, 0);
  }
  out.push(band('proportion.coffeeOnRug', 'proportion', outside, BANDS.proportionRugOutside));
  // total footprint share of the room, a context measure (piece vs room)
  const area = polygonArea(input.room.polygon as P[]);
  const share = items.filter((i) => i.slug !== 'hali').reduce((s, i) => s + i.prod.width * i.prod.depth, 0) / area;
  out.push(band('proportion.roomShare', 'proportion', share, BANDS.proportionRoomShare));
  return out;
}
function polygonArea(poly: readonly P[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
}
function polygonCentroid(poly: readonly P[]): P {
  let cx = 0, cz = 0, a2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!, cr = p[0] * q[1] - q[0] * p[1];
    a2 += cr; cx += (p[0] + q[0]) * cr; cz += (p[1] + q[1]) * cr;
  }
  return [cx / (3 * a2), cz / (3 * a2)];
}
const weightOf = (i: Item): number => i.prod.width * i.prod.depth * Math.max(i.prod.height, 0.2);

function seatCentroid(items: readonly Item[], input: OInput): P | null {
  const seats = input.facts.seatIds.map((id) => byId(items, id)).filter((x): x is Item => !!x);
  if (!seats.length) return null;
  return [seats.reduce((s, i) => s + i.pos[0], 0) / seats.length, seats.reduce((s, i) => s + i.pos[1], 0) / seats.length];
}
function balanceMeasures(items: readonly Item[], input: OInput): Measure[] {
  const out: Measure[] = [];
  const primary = input.facts.focals.find((f) => f.primary) ?? input.facts.focals[0];
  const sc = seatCentroid(items, input);
  const fp = primary ? focalPoint(items, primary) : null;
  let lat: number | null = null;
  if (sc && fp && len(sub(fp, sc)) > 0.5) {
    const ax = sub(fp, sc), L = len(ax), n: P = [-ax[1] / L, ax[0] / L];
    const movable = items.filter((i) => i.slug !== 'hali');
    const W = movable.reduce((s, i) => s + weightOf(i), 0);
    lat = Math.abs(movable.reduce((s, i) => s + weightOf(i) * dot(sub(i.pos, sc), n), 0) / W);
  }
  out.push(band('balance.lateralAboutFocalAxis', 'balance', lat, BANDS.balanceLateral));
  const movable = items.filter((i) => i.slug !== 'hali'), W = movable.reduce((s, i) => s + weightOf(i), 0);
  const c = polygonCentroid(input.room.polygon as P[]);
  const wc: P = [movable.reduce((s, i) => s + weightOf(i) * i.pos[0], 0) / W, movable.reduce((s, i) => s + weightOf(i) * i.pos[1], 0) / W];
  const xs = input.room.polygon.map((p) => p[0]), zs = input.room.polygon.map((p) => p[1]);
  const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
  out.push(band('balance.roomCentroid', 'balance', len(sub(wc, c)) / diag, BANDS.balanceRoom));
  return out;
}
function negativeSpaceMeasures(items: readonly Item[], input: OInput): Measure[] {
  const r = raster(input, items, 0.25), sizes = regions(r), free = sizes.reduce((a, b) => a + b, 0);
  return [
    band('negativeSpace.largestRegionShare', 'negativeSpace', free ? sizes[0]! / free : 0, BANDS.negLargestShare),
    band('negativeSpace.fragments', 'negativeSpace', sizes.filter((s) => s >= 20).length - 1, BANDS.negFragments),
    band('negativeSpace.doorOpenness', 'negativeSpace', doorOpenness(input, items), BANDS.negDoorOpen),
  ];
}
/** Seat-vs-focal facing. Worst seat angle to its nearest focal; for ambiguous or multiple focals any listed focal satisfies a seat. */
export function seatAngles(items: readonly Item[], input: OInput): { id: string; angle: number; focalId: string }[] {
  const res: { id: string; angle: number; focalId: string }[] = [];
  for (const sid of input.facts.seatIds) {
    const seat = byId(items, sid);
    if (!seat || !['kanepe', 'berjer'].includes(seat.slug)) continue;
    let best: { angle: number; focalId: string } | null = null;
    for (const f of input.facts.focals) {
      const fp = focalPoint(items, f);
      if (!fp || (f.itemId === sid)) continue;
      const dir = sub(fp, seat.pos);
      if (len(dir) < 0.3) continue;
      const a = Math.acos(Math.max(-1, Math.min(1, dot(front(seat.pose), [dir[0] / len(dir), dir[1] / len(dir)])))) * 180 / Math.PI;
      if (!best || a < best.angle) best = { angle: a, focalId: f.id };
    }
    if (best) res.push({ id: sid, ...best });
  }
  return res;
}
function focalMeasures(items: readonly Item[], input: OInput): Measure[] {
  const angles = seatAngles(items, input);
  const worst = angles.length && input.facts.focals.length ? Math.max(...angles.map((a) => a.angle)) : null;
  const out = [band('focal.worstSeatAngleDeg', 'focal', worst, BANDS.focalSeatAngleDeg)];
  // a point focal (window, fireplace, art) is blocked when a tall item stands inside its 0.9 m front zone; a TV focal is blocked by nothing here.
  let blocked: number | null = null;
  const point = input.facts.focals.filter((f) => f.point);
  if (point.length) {
    blocked = 0;
    for (const f of point) for (const it of items) if (it.prod.height >= 1.2 && it.pose.id !== f.itemId && polyGap(corners(it.pose, it.prod.width, it.prod.depth), circleBox(f.point as P, 0.45)) < 0.001
      && distPointToWallLine(f.point as P, input.room) < 0.6) blocked++;
  }
  out.push(band('focal.pointFocalBlocked', 'focal', blocked, BANDS.focalBlocked));
  return out;
}
const circleBox = (c: P, r: number): P[] => [[c[0] - r, c[1] - r], [c[0] + r, c[1] - r], [c[0] + r, c[1] + r], [c[0] - r, c[1] + r]];
const distPointToWallLine = (pt: P, room: ORoom): number => Math.min(...room.polygon.map((a, i) => segDist(pt, a as P, room.polygon[(i + 1) % room.polygon.length]! as P)));

function symmetryMeasures(items: readonly Item[], input: OInput): Measure[] {
  const out: Measure[] = [];
  if (!input.facts.symmetryPairs.length) return [band('symmetry.mirrorPosition', 'symmetry', null, BANDS.symPos), band('symmetry.mirrorRotation', 'symmetry', null, BANDS.symRotDeg)];
  let pos = 0, rot = 0, n = 0;
  for (const sp of input.facts.symmetryPairs) {
    const a = byId(items, sp.pair[0]), b = byId(items, sp.pair[1]);
    if (!a || !b) continue;
    let origin: P, dir: P;
    if ('itemId' in sp.axis) { const ax = byId(items, sp.axis.itemId); if (!ax) continue; origin = ax.pos; dir = front(ax.pose); }
    else if ('x' in sp.axis) { origin = [sp.axis.x, 0]; dir = [0, 1]; } else { origin = [0, sp.axis.z]; dir = [1, 0]; }
    const reflect = (v: P): P => { const d2 = 2 * dot(v, dir); return [d2 * dir[0] - v[0], d2 * dir[1] - v[1]]; };
    const ra = reflect(sub(a.pos, origin));
    pos = Math.max(pos, len(sub(ra, sub(b.pos, origin))));
    const fa = reflect(front(a.pose)), fb = front(b.pose);
    rot = Math.max(rot, Math.acos(Math.max(-1, Math.min(1, dot(fa, fb)))) * 180 / Math.PI);
    n++;
  }
  out.push(band('symmetry.mirrorPosition', 'symmetry', n ? pos : null, BANDS.symPos), band('symmetry.mirrorRotation', 'symmetry', n ? rot : null, BANDS.symRotDeg));
  // under symmetryIntent 'none' the pair measures are reported (profiles use them) but never count as issues
  return input.facts.symmetryIntent === 'none' ? out.map((m) => ({ ...m, status: m.status === 'n/a' ? 'n/a' : 'ok', excess: 0 })) : out;
}
function cohesionMeasures(items: readonly Item[], input: OInput): Measure[] {
  const group = items.filter((i) => input.facts.seatIds.includes(i.pose.id) || i.slug === 'sehpa');
  if (group.length < 2) return [band('cohesion.nearestGap', 'cohesion', null, BANDS.cohesionGap)];
  let worst = 0;
  for (const a of group) {
    let nn = Infinity;
    for (const b of group) if (a !== b) nn = Math.min(nn, polyGap(corners(a.pose, a.prod.width, a.prod.depth), corners(b.pose, b.prod.width, b.prod.depth)));
    worst = Math.max(worst, nn);
  }
  return [band('cohesion.nearestGap', 'cohesion', worst, BANDS.cohesionGap)];
}
function rhythmMeasures(items: readonly Item[], input: OInput): Measure[] {
  let cv: number | null = null;
  for (const set of input.facts.rhythmSets) {
    const members = set.itemIds.map((id) => byId(items, id)).filter((x): x is Item => !!x);
    if (members.length < 3) continue;
    const k = set.axis === 'x' ? 0 : 1, other = 1 - k;
    const sorted = members.map((m) => m.pos).sort((a, b) => a[k]! - b[k]!);
    const gaps = sorted.slice(1).map((p, i) => p[k]! - sorted[i]![k]!);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length);
    // a run is rhythmic only along a straight line: the perpendicular scatter adds to the variation
    const perp = Math.max(...sorted.map((p) => p[other]!)) - Math.min(...sorted.map((p) => p[other]!));
    cv = Math.max(cv ?? 0, (sd + perp * 0.5) / (mean || 1));
  }
  return [band('rhythm.spacingCv', 'rhythm', cv, BANDS.rhythmCv)];
}

export interface Composition { readonly measures: readonly Measure[]; readonly issues: number; readonly borderline: number; readonly excess: number }
export function evaluateComposition(input: OInput): Composition {
  const items = itemsOf(input);
  const measures = [...alignmentMeasures(items), ...proportionMeasures(items, input), ...balanceMeasures(items, input), ...negativeSpaceMeasures(items, input),
    ...focalMeasures(items, input), ...symmetryMeasures(items, input), ...cohesionMeasures(items, input), ...rhythmMeasures(items, input)];
  return { measures, issues: measures.filter((m) => m.status === 'issue').length, borderline: measures.filter((m) => m.status === 'borderline').length,
    excess: Math.round(measures.reduce((s, m) => s + m.excess, 0) * 1e6) / 1e6 };
}
export const dimensionStatus = (c: Composition, d: Dimension): Status => {
  const ms = c.measures.filter((m) => m.dimension === d && m.status !== 'n/a');
  return !ms.length ? 'n/a' : ms.some((m) => m.status === 'issue') ? 'issue' : ms.some((m) => m.status === 'borderline') ? 'borderline' : 'ok';
};
/** Pairwise preference under the authored tie band on total excess: 'a' | 'b' | 'tie'. Compositions are only compared when both gate-pass. */
export const preference = (a: Composition, b: Composition): 'a' | 'b' | 'tie' =>
  b.excess - a.excess > BANDS.tieBand ? 'a' : a.excess - b.excess > BANDS.tieBand ? 'b' : 'tie';
export const isAcceptable = (c: Composition): boolean => c.issues === 0;

export { itemsOf, seatCentroid, polygonArea, polygonCentroid, byId, front, lateral, len, sub, dot, deg, corners as footprint, inPoly, polyGap, focalPoint, weightOf };
export type { Item, P };

// ====================================================================================================================================
// Independent hard checks (gates, eligibility), profile utilities and near-duplicate grouping. Still own geometry only.
// ====================================================================================================================================
export interface OConstraint {
  readonly id: string;
  readonly baseRevisionId: string;
  readonly protectedObjectIds: readonly string[];
  readonly protectedRegions: readonly (readonly (readonly [number, number])[])[];
  readonly movementScopeIds: readonly string[];
  readonly mandatoryIds: readonly string[];
  readonly requiredCirculationWidth: number;
  readonly carried: readonly { readonly parent: string; readonly child: string }[];
}
export interface OCandidate { readonly poses: readonly OPose[]; readonly sceneId: string; readonly baseRevisionId: string }
export const EPS = Object.freeze({ moveM: 0.02, moveDeg: 1.5, carryM: 0.05 });
const moved = (a: OPose, b: OPose): boolean => len([a.x - b.x, a.z - b.z]) > EPS.moveM || deg(a.rot - b.rot) > EPS.moveDeg;

/** Physical safety parts, independent: footprints inside the room, floor pieces do not overlap, door strips (0.6 m deep, door wide) stay free. */
export function safetyParts(input: OInput): { inside: boolean; overlap: boolean; door: boolean } {
  const items = itemsOf(input).filter((i) => i.prod.height > 0.1);
  let inside = true, overlap = false, door = true;
  for (const it of items) for (const c of corners(it.pose, it.prod.width, it.prod.depth)) if (!inPoly(c, input.room.polygon as P[]) && distPointToWallLine(c, input.room) > 0.01) inside = false;
  const tucks = (x: Item, y: Item): boolean => ['sandalye', 'calisma-koltugu'].includes(x.slug) && ['yemek-masasi', 'calisma-masasi'].includes(y.slug);
  for (let a = 0; a < items.length; a++) for (let b = a + 1; b < items.length; b++) {
    if (tucks(items[a]!, items[b]!) || tucks(items[b]!, items[a]!)) continue; // a chair may be pushed under its table
    if (polyGap(corners(items[a]!.pose, items[a]!.prod.width, items[a]!.prod.depth, -0.005), corners(items[b]!.pose, items[b]!.prod.width, items[b]!.prod.depth, -0.005)) === 0) overlap = true;
  }
  for (const d of input.room.openings.filter((o) => o.type === 'DOOR')) {
    const { centre, inward } = wallPoint(input.room, d); const tang: P = [-inward[1], inward[0]];
    for (let a = 0.05; a < 0.6; a += 0.1) for (let b = -d.width / 2 + 0.05; b < d.width / 2; b += 0.1) {
      const pt: P = [centre[0] + inward[0] * a + tang[0] * b, centre[1] + inward[1] * a + tang[1] * b];
      if (items.some((it) => inRect(pt, it.pose, it.prod.width, it.prod.depth, 0))) door = false;
    }
  }
  return { inside, overlap, door };
}
export function physicalSafety(input: OInput): boolean { const p = safetyParts(input); return p.inside && !p.overlap && p.door; }
/** Functional floor, independent: every seat with a TV focal is within 60 degrees of it and 1.5 to 4.6 m away. Desks need a chair within 1 m. */
export function functionalFloor(input: OInput): boolean {
  const items = itemsOf(input);
  for (const sid of input.facts.seatIds) {
    const seat = byId(items, sid);
    for (const f of input.facts.focals.filter((x) => x.kind === 'tv')) {
      const tv = focalPoint(items, f);
      if (!seat || !tv || !['kanepe', 'berjer'].includes(seat.slug)) continue;
      const dist = len(sub(tv, seat.pos));
      if (dist < 1.5 || dist > 4.6) return false;
    }
  }
  const angles = seatAngles(items, { ...input, facts: { ...input.facts, focals: input.facts.focals.filter((f) => f.kind === 'tv') } });
  if (angles.some((a) => a.angle > 60)) return false;
  return true;
}
/** Free-path width: door points (0.7 m inside) and the front point of every seat share one free region when furniture is inflated by w/2. */
export function circulationOk(input: OInput, width: number): boolean {
  const items = itemsOf(input);
  const r = raster(input, items, width / 2);
  const idx = (pt: P): number => { const i = Math.floor((pt[0] - r.x0) / CELL), j = Math.floor((pt[1] - r.z0) / CELL); return i < 0 || j < 0 || i >= r.nx || j >= r.nz ? -1 : i * r.nz + j; };
  const free = (k: number): boolean => k >= 0 && !!r.inside[k] && !r.blocked[k];
  const label = new Int32Array(r.nx * r.nz).fill(-1); let next = 0;
  for (let s = 0; s < label.length; s++) {
    if (!free(s) || label[s] !== -1) continue;
    const stack = [s]; label[s] = next;
    while (stack.length) {
      const c = stack.pop()!, i = Math.floor(c / r.nz), j = c % r.nz;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const a = i + di, b = j + dj;
        if (a < 0 || b < 0 || a >= r.nx || b >= r.nz) continue;
        const k = a * r.nz + b;
        if (free(k) && label[k] === -1) { label[k] = next; stack.push(k); }
      }
    }
    next++;
  }
  const points: P[] = [];
  for (const d of input.room.openings.filter((o) => o.type === 'DOOR')) { const { centre, inward } = wallPoint(input.room, d); points.push([centre[0] + inward[0] * 0.7, centre[1] + inward[1] * 0.7]); }
  const labels = new Set<number>();
  for (const pt of points) { const k = idx(pt); if (!free(k)) return false; labels.add(label[k]!); }
  if (labels.size > 1) return false;
  const main = [...labels][0];
  if (main === undefined) return true;
  // every seat has a reachable side: a free cell of the door's region next to its footprint (within width/2 + 0.55 m of an edge)
  for (const sid of input.facts.seatIds) {
    const s = byId(items, sid); if (!s) continue;
    const reach = Math.hypot(s.prod.width, s.prod.depth) / 2 + width / 2 + 0.55;
    let ok = false;
    for (let k = 0; k < label.length && !ok; k++) {
      if (label[k] !== main || (main === undefined)) continue;
      const pt: P = [r.x0 + (Math.floor(k / r.nz) + 0.5) * CELL, r.z0 + (k % r.nz + 0.5) * CELL];
      if (len(sub(pt, s.pos)) <= reach && polyGap(corners(s.pose, s.prod.width, s.prod.depth), [pt, pt, pt]) <= width / 2 + 0.55) ok = true;
    }
    if (!ok) return false;
  }
  return true;
}

export type EligibilityCheck = 'inventory' | 'scope' | 'protectedPoses' | 'carried' | 'protectedRegions' | 'physicalSafety' | 'mandatory' | 'functionalFloor' | 'circulation' | 'identity';
export const ELIGIBILITY_CHECKS: readonly EligibilityCheck[] = ['inventory', 'scope', 'protectedPoses', 'carried', 'protectedRegions', 'physicalSafety', 'mandatory', 'functionalFloor', 'circulation', 'identity'];
export type EligibilityLabels = Readonly<Record<EligibilityCheck, boolean>>;

/** Each check is labelled on its own; none short-circuits another. `base` is the trusted baseline, `cand` the offered candidate. */
export function eligibility(base: OInput, cand: OCandidate, c: OConstraint, baseSceneId: string): EligibilityLabels {
  const bp = new Map(base.poses.map((p) => [p.id, p])), cp = new Map(cand.poses.map((p) => [p.id, p]));
  const candInput: OInput = { ...base, poses: cand.poses };
  const sameIds = bp.size === cp.size && [...bp.keys()].every((id) => cp.has(id) && cp.get(id)!.productId === bp.get(id)!.productId);
  const movedIds = [...cp.keys()].filter((id) => bp.has(id) && moved(bp.get(id)!, cp.get(id)!));
  const items = itemsOf(candInput);
  const regionClear = c.protectedRegions.every((poly) => !items.some((it) => it.prod.height > 0.1
    && (polyGap(corners(it.pose, it.prod.width, it.prod.depth), poly as P[]) === 0)));
  const carriedOk = c.carried.every(({ parent, child }) => {
    const p0 = bp.get(parent), p1 = cp.get(parent), c0 = bp.get(child), c1 = cp.get(child);
    if (!p0 || !p1 || !c0 || !c1 || !moved(p0, p1)) return true;
    return len([c1.x - c0.x - (p1.x - p0.x), c1.z - c0.z - (p1.z - p0.z)]) <= EPS.carryM && deg(norm(c1.rot - c0.rot) - norm(p1.rot - p0.rot)) <= EPS.moveDeg;
  });
  return {
    inventory: sameIds,
    scope: movedIds.every((id) => c.movementScopeIds.includes(id)),
    protectedPoses: c.protectedObjectIds.every((id) => !cp.has(id) || !bp.has(id) || !moved(bp.get(id)!, cp.get(id)!)) && c.protectedObjectIds.every((id) => cp.has(id) === bp.has(id)),
    carried: carriedOk,
    protectedRegions: regionClear,
    physicalSafety: sameIds && physicalSafety(candInput),
    mandatory: c.mandatoryIds.every((id) => cp.has(id)),
    functionalFloor: functionalFloor(candInput),
    circulation: circulationOk(candInput, c.requiredCirculationWidth),
    identity: cand.sceneId === baseSceneId && cand.baseRevisionId === c.baseRevisionId && new Set(cand.poses.map((p) => p.id)).size === cand.poses.length,
  };
}
export const eligible = (l: EligibilityLabels): boolean => ELIGIBILITY_CHECKS.every((k) => l[k]);

/** Near-duplicate: every item within 0.30 m and 15 degrees of its pose in the other candidate (authored provisional thresholds). */
export const NEAR_DUPLICATE = Object.freeze({ maxMoveM: 0.30, maxTurnDeg: 15 });
export function nearDuplicate(a: readonly OPose[], b: readonly OPose[]): boolean {
  const bm = new Map(b.map((p) => [p.id, p]));
  return a.every((p) => { const q = bm.get(p.id); return !!q && len([p.x - q.x, p.z - q.z]) <= NEAR_DUPLICATE.maxMoveM && deg(p.rot - q.rot) <= NEAR_DUPLICATE.maxTurnDeg; });
}
/** Single-linkage clusters of the near-duplicate relation, each sorted, ordered by their first member's index. */
export function duplicateClusters(sets: readonly (readonly OPose[])[]): number[][] {
  const parent = sets.map((_, i) => i);
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]!));
  for (let a = 0; a < sets.length; a++) for (let b = a + 1; b < sets.length; b++) if (nearDuplicate(sets[a]!, sets[b]!)) parent[find(b)] = find(a);
  const groups = new Map<number, number[]>();
  sets.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]); });
  return [...groups.values()].sort((x, y) => x[0]! - y[0]!);
}

// ---- profiles (author's own representation; mapped to the product profile later by a mapping written before results) -------------
export type Source = 'explicit' | 'inferred';
export interface OProfile {
  readonly id: string;
  readonly orientation?: { readonly value: 'conversation' | 'tv'; readonly source: Source };
  readonly circulation?: { readonly value: 'open' | 'compact'; readonly source: Source };
  readonly purpose?: { readonly value: 'work' | 'guest'; readonly source: Source };
  readonly symmetry?: { readonly value: 'symmetric' | 'asymmetric'; readonly source: Source };
  /** Style preference; `tags` says whether catalogue tags are available for the fixture products. */
  readonly style?: { readonly materials: readonly string[]; readonly styleTags: readonly string[]; readonly tags: boolean; readonly source: Source };
  /** Inferred values that lost against an explicit value on the same axis; documents the conflict, never scored. */
  readonly overridden?: readonly { readonly axis: string; readonly inferred: string }[];
}
const SOURCE_WEIGHT: Readonly<Record<Source, number>> = { explicit: 1, inferred: 0.5 };
export const PROFILE_TIE = 0.05;
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** Utility in [0,1] over the axes that apply to this layout; null when no axis applies (then no change is expected). */
export function profileUtility(profile: OProfile, input: OInput, comp: Composition): number | null {
  const items = itemsOf(input);
  const seats = input.facts.seatIds.map((id) => byId(items, id)).filter((x): x is Item => !!x && ['kanepe', 'berjer'].includes(x.slug));
  const coffee = items.find((i) => i.slug === 'sehpa');
  const meas = (n: string): number | null => comp.measures.find((m) => m.name === n)?.value ?? null;
  const parts: [number, number][] = [];
  const add = (w: number, s: number | null): void => { if (s !== null) parts.push([w, clamp01(s)]); };
  if (profile.orientation) {
    const w = SOURCE_WEIGHT[profile.orientation.source];
    if (profile.orientation.value === 'tv') {
      const a = seatAngles(items, { ...input, facts: { ...input.facts, focals: input.facts.focals.filter((f) => f.kind === 'tv') } });
      add(w, a.length ? 1 - Math.max(...a.map((x) => x.angle)) / 60 : null);
    } else if (seats.length) {
      const hits = seats.map((s) => {
        const others = [...seats.filter((o) => o !== s).map((o) => o.pos), ...(coffee ? [coffee.pos] : [])];
        if (!others.length) return null;
        const target: P = [others.reduce((a, p) => a + p[0], 0) / others.length, others.reduce((a, p) => a + p[1], 0) / others.length];
        const dir = sub(target, s.pos); if (len(dir) < 0.2) return 1;
        return 1 - Math.acos(Math.max(-1, Math.min(1, dot(front(s.pose), [dir[0] / len(dir), dir[1] / len(dir)])))) * 180 / Math.PI / 60;
      }).filter((x): x is number => x !== null);
      add(w, hits.length ? hits.reduce((a, b) => a + b, 0) / hits.length : null);
    }
  }
  if (profile.circulation) {
    const w = SOURCE_WEIGHT[profile.circulation.source];
    if (profile.circulation.value === 'open') {
      const a = meas('negativeSpace.largestRegionShare'), d = meas('negativeSpace.doorOpenness');
      add(w, a === null ? null : d === null ? a : (a + d) / 2);
    } else if (seats.length) {
      const pts = [...seats.map((s) => s.pos), ...(coffee ? [coffee.pos] : [])];
      let diam = 0; for (const p of pts) for (const q of pts) diam = Math.max(diam, len(sub(p, q)));
      add(w, 1 - diam / 6);
    }
  }
  if (profile.purpose) {
    const w = SOURCE_WEIGHT[profile.purpose.source];
    if (profile.purpose.value === 'work') {
      const desk = input.facts.deskIds.map((id) => byId(items, id))[0];
      const win = input.facts.focals.filter((f) => f.kind === 'window' || f.kind === 'view').map((f) => focalPoint(items, f)).filter((p): p is P => !!p);
      add(w, desk && win.length ? 1 - Math.min(...win.map((p) => len(sub(p, desk.pos)))) / 5 : null);
    } else if (seats.length >= 2) {
      let facing = 0, pairs = 0;
      for (let a = 0; a < seats.length; a++) for (let b = a + 1; b < seats.length; b++) {
        pairs++;
        const d = sub(seats[b]!.pos, seats[a]!.pos), L = len(d) || 1, u: P = [d[0] / L, d[1] / L];
        const ang = (v: P): number => Math.acos(Math.max(-1, Math.min(1, dot(v, u)))) * 180 / Math.PI;
        if (ang(front(seats[a]!.pose)) <= 60 && 180 - ang(front(seats[b]!.pose)) <= 60 && L <= 3.2) facing++;
      }
      add(w, pairs ? facing / pairs : null);
    }
  }
  if (profile.symmetry) {
    const w = SOURCE_WEIGHT[profile.symmetry.source], pos = meas('symmetry.mirrorPosition');
    if (input.facts.symmetryPairs.length) {
      const sym = pos === null ? null : 1 - pos / 0.6;
      add(w, sym === null ? null : profile.symmetry.value === 'symmetric' ? sym : (1 - sym) * (meas('balance.lateralAboutFocalAxis') === null || (meas('balance.lateralAboutFocalAxis') ?? 0) <= BANDS.balanceLateral.thr ? 1 : 0.3));
    }
  }
  if (profile.style?.tags) {
    const w = SOURCE_WEIGHT[profile.style.source];
    const wanted = items.filter((i) => i.prod.materials.some((m) => profile.style!.materials.includes(m)) || i.prod.styleTags.some((t) => profile.style!.styleTags.includes(t)));
    const sc = seatCentroid(items, input);
    if (wanted.length && sc) add(w, wanted.filter((i) => len(sub(i.pos, sc)) <= 2.5).length / wanted.length);
  }
  if (!parts.length) return null;
  const W = parts.reduce((a, [w]) => a + w, 0);
  return Math.round(parts.reduce((a, [w, s]) => a + w * s, 0) / W * 1e6) / 1e6;
}

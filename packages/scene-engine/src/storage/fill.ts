/**
 * CV3-09 §4.10 — the decorative interior fill: books, lying stacks, folded stacks and storage boxes on `SHELVES` zones, hanging
 * garments on `HANG` zones. Pure and deterministic: every random choice comes from mulberry32 keyed by `seed` (the item id), the
 * zone key and the cell, so the same item shows the same fill on every device and reload, and changing a zone re-rolls only that
 * zone. Not catalogue products, not Parts, not in the cut list, not priced, not selectable, never an input to validation.
 *
 * Units and frame: 0.1 mm integers in the module frame of the Part list (centres, even sizes). Zone clear boxes come from the
 * Part list itself (sides, bottom, back, dividers, shelves, rails), so the fill never disagrees with the geometry; `interior`
 * supplies the zone kinds and heights. Inside a zone the fill is laid out in a local frame `(u, y, w)`: `u` along the shelf or
 * rail, `w` from the back to the front. A corner's second leg runs along Z, so its instances carry `rotYDeg: 90`.
 *
 * Instances: `sizeMm` is the unrotated box `[along u, height, depth]`; the world transform is `T(positionMm) Ry(rotYDeg)
 * Rz(rotZDeg) S(sizeMm)`. `fillExtent` gives the axis-aligned world size (a leaning book is wider and taller than its box).
 * At most two instanced draws per item: all `BOX` instances (books, stacks, boxes and, since 09r-8, hangers), all `GARMENT`
 * instances (`fillGroups`).
 */
import { SHELF_SETBACK } from '../carcass/constants';
import { evenUnits } from '../carcass/builder';
import { PART_LENGTH_AXIS, PART_WIDTH_AXIS, type Part } from '../carcass/partFormat';
import { type ResolvedInterior, type ResolvedZone } from './interior';
import { shellParts } from './shell';
import { SLIDING_TRACK_ZONE } from './constants';

export type FillKind = 'BOX' | 'GARMENT';

export interface FillInstance {
  kind: FillKind;
  /** The zone key (`b1z2`): 09g draws a zone's instances only while the zone is visible (§7.5). */
  zone: string;
  /** Centre, integers in 0.1 mm units, module frame. */
  positionMm: [number, number, number];
  /** Unrotated box `[x, y, z]` before `rotYDeg` / `rotZDeg`, even integers in 0.1 mm units. */
  sizeMm: [number, number, number];
  /** Palette index 0..`FILL_PALETTE_SIZE - 1` (§7.5; 09r-8: spine, hanger and garment ranges, see `FILL_SPINE_TINTS`). */
  tint: number;
  /** Quarter turn about Y (the second leg of a corner runs along Z). */
  rotYDeg: 0 | 90;
  /** Lean about the box's own Z axis before `rotYDeg`, whole degrees: the rare leaning last book of a row, and (09r-8) a slight 1-3 degree tilt of a few books. */
  rotZDeg: number;
}

export interface FillCaps {
  box: number;
  garment: number;
}

/**
 * Per module and independent of the device (A9). 160 boxes + 24 garments, each garment with its hanger box (09r-8: the hangers ride on
 * the garment cap, outside the box cap): at most 160 x 12 + 24 x (20 + 12) = 2 688 triangles in two draws.
 */
export const FILL_CAPS: Readonly<FillCaps> = { box: 160, garment: 24 };
/** The muted general tints 0..15: folded stacks, storage boxes, drawer stacks. */
export const FILL_TINTS = 16;
/** CV3-09r-8: the palette the web draws the fill with has this many entries (general, spines, hangers, deep garment colours). */
export const FILL_PALETTE_SIZE = 34;
const range = (from: number, n: number): readonly number[] => Array.from({ length: n }, (_, k) => from + k);
/** CV3-09r-8: ten book spine tints (richer than the general palette), 16..25. */
export const FILL_SPINE_TINTS: readonly number[] = range(16, 10);
/** CV3-09r-8: hanger tints (wood, black, white), 26..28; one per rail. */
export const FILL_HANGER_TINTS: readonly number[] = range(26, 3);
/** CV3-09r-8: garment tints: eight of the muted general ones and five deep clothing colours (29..33: navy, charcoal, denim, white, black). */
export const FILL_GARMENT_TINTS: readonly number[] = [1, 3, 5, 7, 8, 10, 13, 15, ...range(29, 5)];
/** CV3-09r-8: a hanger is a thin `BOX` bar just under the rail (in the BOX draw, so no extra draw call): this tall and thick, in 0.1 mm. */
export const FILL_HANGER_SIZE = { height: 100, thickness: 100 } as const;

export interface StorageFillOptions {
  /** The module's `decor` option (CV3-09 §3.3); absent = `auto`. `none` returns `[]`. */
  decor?: 'auto' | 'none';
  caps?: Partial<FillCaps>;
}

// ───────────────────────────── seeded random ─────────────────────────────

/** FNV-1a, 32 bit. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The stream of one zone cell (or a hanging rail): the seed, the zone key and a stream name. */
export const fillRng = (seed: string, zone: string, stream: string): (() => number) => mulberry32(hash(`${seed}|${zone}|${stream}`));

type Rng = () => number;
const int = (r: Rng, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
const pickOf = (r: Rng, xs: readonly number[]): number => xs[Math.floor(r() * xs.length)]!;
const even = (n: number): number => n - (n % 2);
const ceilEven = (n: number): number => 2 * Math.ceil(n / 2);

// ───────────────────────────── extents ─────────────────────────────

/** Axis-aligned world size of an instance (a leaning box is wider and taller); rounded up to even units. */
export function fillExtent(i: Pick<FillInstance, 'sizeMm' | 'rotYDeg' | 'rotZDeg'>): [number, number, number] {
  const [sx, sy, sz] = i.sizeMm;
  const a = (i.rotZDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  const ex = i.rotZDeg === 0 ? sx : ceilEven(c * sx + s * sy);
  const ey = i.rotZDeg === 0 ? sy : ceilEven(s * sx + c * sy);
  return i.rotYDeg === 90 ? [sz, ey, ex] : [ex, ey, sz];
}

/** The bounding box of a Part (same axes as `storageLine.testkit.extent`): `[min, max]` per module axis. */
function partBox(p: Part): [number, number][] {
  const ext = { x: 0, y: 0, z: 0 };
  ext[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
  ext[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
  ext[p.thicknessAxis] = p.sizeMm[2];
  return (['x', 'y', 'z'] as const).map((a, k) => [p.positionMm[k]! - ext[a] / 2, p.positionMm[k]! + ext[a] / 2]);
}

// ───────────────────────────── clear boxes ─────────────────────────────

/** Where a bay's content runs: `axis` is the world axis the shelves or rail run along. */
interface Run {
  axis: 'x' | 'z';
  /** Along the run, `u` (for `axis: 'x'` the run is along world Z and `u = -z`). */
  u0: number;
  u1: number;
  /** Back to front, `w` (world Z for `axis: 'x'`, world X for the corner's second leg), shelf setback taken off the front. */
  w0: number;
  w1: number;
}

/** Clear air kept around the fill (units): 10 mm to every panel; 10 mm of front on top of the shelf setback. */
const GAP = 100;
const SHELF_SETBACK_U = evenUnits(SHELF_SETBACK);
const TRACK_ZONE_U = evenUnits(SLIDING_TRACK_ZONE);

/**
 * The run of every bay, read off the Part list by role and geometry (never by part key, so a key rename cannot silently empty
 * the fill); `null` when the layout carries no storage shell (filler, end panel). The shell's `BOTTOM` and `BACK` panels carry
 * no `zone` (the top box floor is `zone: 'top'`); a corner has two of each, its legs told apart by the back's thickness axis.
 */
function runsOf(parts: Part[], interior: ResolvedInterior): { runs: Map<number, Run>; oy: number } | null {
  const shell = (role: Part['role']) => shellParts(parts, role);
  const bottoms = shell('BOTTOM');
  const backs = shell('BACK');
  const runs = new Map<number, Run>();
  if (bottoms.length === 2) {
    // Corner: leg A runs along X (back thickness along Z), leg B along Z (back thickness along X); the vertical divider between
    // the legs is the shell divider whose thickness is along Z and that spans the zone-free height.
    const backA = backs.find((p) => p.thicknessAxis === 'z');
    const backB = backs.find((p) => p.thicknessAxis === 'x');
    const [bottomA, bottomB] = [...bottoms].sort((p, q) => partBox(p)[2]![0] - partBox(q)[2]![0]);
    const divider = shell('DIVIDER').find((p) => p.thicknessAxis === 'z');
    if (!backA || !backB || !bottomA || !bottomB || !divider || interior.bays.length !== 2) return null;
    const a = partBox(bottomA);
    const b = partBox(bottomB);
    const d = partBox(divider);
    runs.set(1, { axis: 'z', u0: a[0]![0], u1: a[0]![1], w0: partBox(backA)[2]![1], w1: d[2]![0] - SHELF_SETBACK_U });
    runs.set(2, { axis: 'x', u0: -b[2]![1], u1: -d[2]![1], w0: partBox(backB)[0]![1], w1: b[0]![1] - SHELF_SETBACK_U });
    return { runs, oy: a[1]![1] };
  }
  const [bottom] = bottoms;
  const [back] = backs;
  if (bottoms.length !== 1 || backs.length !== 1 || !bottom || !back) return null;
  const bb = partBox(bottom);
  const ox = bb[0]![0];
  const zFront = bb[2]![1] - (parts.some((p) => p.role === 'SLIDING_PANEL') ? TRACK_ZONE_U : 0);
  for (const bay of interior.bays) runs.set(bay.index, { axis: 'z', u0: ox + bay.x0, u1: ox + bay.x1, w0: partBox(back)[2]![1], w1: zFront - SHELF_SETBACK_U });
  return { runs, oy: bb[1]![1] };
}

/** One shelf cell: the air between a floor and a ceiling over a run. */
interface Cell {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
  w0: number;
  w1: number;
}

/** What a placement is: `u` is the centre along the run, `y` the bottom, `w` the centre in depth. */
interface Place {
  kind: FillKind;
  u: number;
  y: number;
  w: number;
  size: [number, number, number];
  tint: number;
  rotZ: number;
}

// ───────────────────────────── shelf cells ─────────────────────────────

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/** Books (standing rows, a lying stack, a leaning last book), folded stacks, a storage box, or nothing. */
function fillCell(rng: Rng, cell: Cell): Place[] {
  const ch = cell.y1 - cell.y0 - GAP;
  const run = cell.u1 - cell.u0;
  const depth = cell.w1 - cell.w0;
  if (ch < 1500 || run < 1200 || depth < 1400) return [];
  if (rng() < 0.2) return []; // about one cell in five stays empty
  // Deeper cells prefer folded stacks and boxes; up to 0.40 m of module depth (about 3 400 clear) prefers books.
  const deep = depth > 3400;
  const roll = rng();
  const kind = deep ? (roll < 0.2 ? 'books' : roll < 0.7 ? 'stacks' : 'box') : roll < 0.85 ? 'books' : 'box';
  if (kind === 'books') return books(rng, cell, ch, run, depth);
  if (kind === 'stacks') return stacks(rng, cell, ch, run, depth);
  return [storageBox(rng, cell, ch, run, depth)];
}

/**
 * CV3-09r-8: a shelf of books. A row has a nominal height and depth; books come in series of 1-5 (a set: same spine tint, height and
 * depth) and single books, each 0.75-1.0 of the row height and 0.85-1.0 of its depth, front edges in line. A few stand tilted by
 * 1-3 degrees (placed by their tilted extent, so they never cut a neighbour), sometimes a lying stack of 2-4 books (largest at the
 * bottom), and rarely the last book leans on the row. Spines take the ten spine tints.
 */
function books(rng: Rng, cell: Cell, ch: number, run: number, depth: number): Place[] {
  const out: Place[] = [];
  const rowPad = int(rng, 0, 300);
  const frontW = (d: number) => clamp(cell.w1 - rowPad - d / 2, cell.w0 + d / 2, cell.w1 - d / 2);
  const rowH = Math.min(int(rng, 1800, 2600), ch);
  const rowD = Math.min(int(rng, 1400, 2400), depth);
  let u = cell.u0 + even(int(rng, 0, 300));
  const stop = cell.u0 + Math.floor(run * (0.55 + 0.45 * rng()));
  let left = 0;
  let set = { tint: 0, h: 0, t: 0, d: 0 };
  for (let guard = 0; guard < 64; guard++) {
    if (rng() < 0.08 && ch >= 1800) {
      // A lying stack: 2-4 books flat, the long side along the shelf, each a little smaller than the one below.
      let length = even(int(rng, 1800, 2600));
      let d = even(Math.min(int(rng, 1400, 2400), depth));
      if (u + length > Math.min(stop, cell.u1)) break;
      const centre = u + length / 2;
      const next = u + length;
      let y = cell.y0;
      const n = int(rng, 2, 4);
      for (let k = 0; k < n; k++) {
        const t = even(int(rng, 180, 450));
        if (y + t - cell.y0 > ch) break;
        out.push({ kind: 'BOX', u: centre, y, w: frontW(d), size: [length, t, d], tint: pickOf(rng, FILL_SPINE_TINTS), rotZ: 0 });
        y += t;
        length = even(Math.round(length * (0.85 + 0.15 * rng())));
        d = even(Math.round(d * (0.85 + 0.15 * rng())));
      }
      u = next + int(rng, 0, 20);
      left = 0;
      continue;
    }
    if (left <= 0) {
      // A new series (a boxed set) or a single book.
      left = rng() < 0.35 ? int(rng, 2, 5) : 1;
      set = {
        tint: pickOf(rng, FILL_SPINE_TINTS),
        h: even(Math.round(rowH * (0.75 + 0.25 * rng()))),
        t: even(int(rng, 180, 450)),
        d: even(Math.round(rowD * (0.85 + 0.15 * rng()))),
      };
    }
    left--;
    const { h, t, d } = set;
    // A few books stand slightly tilted, towards the previous one; the tilt is dropped when it would not clear the shelf above.
    let deg = rng() < 0.1 ? int(rng, 1, 3) : 0;
    let [ex, ey] = fillExtent({ sizeMm: [t, h, d], rotYDeg: 0, rotZDeg: deg });
    if (ey > ch) [deg, ex] = [0, t];
    if (u + ex > Math.min(stop, cell.u1)) break;
    out.push({ kind: 'BOX', u: u + ex / 2, y: cell.y0, w: frontW(d), size: [t, h, d], tint: set.tint, rotZ: deg });
    u += ex + int(rng, 0, 20);
  }
  // Sometimes the last book leans on the row (its upper edge towards the neighbour).
  if (out.length && rng() < 0.4) {
    const t = even(int(rng, 180, 450));
    const deg = int(rng, 10, 22);
    const a = (deg * Math.PI) / 180;
    const h = even(Math.floor(Math.min(int(rng, 1800, 2600), (ch - t * Math.sin(a)) / Math.cos(a))));
    const d = even(Math.min(int(rng, 1400, 2400), depth));
    const place: Place = { kind: 'BOX', u: 0, y: cell.y0, w: frontW(d), size: [t, h, d], tint: pickOf(rng, FILL_SPINE_TINTS), rotZ: deg };
    const [ex, ey] = fillExtent({ sizeMm: place.size, rotYDeg: 0, rotZDeg: deg });
    if (h >= 1500 && ey <= ch && u + ex <= cell.u1) out.push({ ...place, u: u + ex / 2, y: cell.y0 });
  }
  return out;
}

function stacks(rng: Rng, cell: Cell, ch: number, run: number, depth: number): Place[] {
  const out: Place[] = [];
  const stop = cell.u0 + Math.floor(run * (0.5 + 0.5 * rng()));
  const d = even(Math.min(3500, depth));
  let u = cell.u0 + even(int(rng, 0, 400));
  for (let guard = 0; guard < 16; guard++) {
    const w = 2500;
    if (u + w > Math.min(stop, cell.u1)) break;
    const h = even(Math.min(int(rng, 600, 1800), ch));
    out.push({ kind: 'BOX', u: u + w / 2, y: cell.y0, w: cell.w1 - d / 2, size: [w, h, d], tint: int(rng, 0, 15), rotZ: 0 });
    u += w + even(int(rng, 200, 600));
  }
  return out;
}

function storageBox(rng: Rng, cell: Cell, ch: number, run: number, depth: number): Place {
  const w = even(Math.min(int(rng, 3000, 4200), run));
  const h = even(Math.min(int(rng, 2000, 3000), ch));
  const d = even(Math.min(int(rng, 3000, 3600), depth));
  const at = int(rng, 0, Math.max(0, run - w));
  return { kind: 'BOX', u: cell.u0 + even(at) + w / 2, y: cell.y0, w: cell.w1 - d / 2, size: [w, h, d], tint: int(rng, 0, 15), rotZ: 0 };
}

// ───────────────────────────── hanging zones ─────────────────────────────

/**
 * Garments on the rail every 55-90 mm over 60 % of its length, clipped to the zone and never touching the floor. CV3-09r-8: each
 * garment hangs on a hanger (a thin `BOX` bar right under the rail, one hanger tint per rail) and varies per slot: short (shirts,
 * jackets, 0.6-0.85 m) or long (coats, dresses, 0.9-1.1 m), 0.82-1.0 of the shoulder width, a garment tint.
 */
function garments(rng: Rng, rail: Part, floorY: number, run: Run, max: number): Place[] {
  const rb = partBox(rail);
  const alongX = run.axis === 'z';
  const [r0, r1] = alongX ? rb[0]! : [-rb[2]![1], -rb[2]![0]];
  const wc = alongX ? (rb[2]![0] + rb[2]![1]) / 2 : (rb[0]![0] + rb[0]![1]) / 2;
  const railBottom = rb[1]![0];
  const depth = even(Math.min(4500, 2 * Math.min(wc - (run.w0 + GAP), run.w1 - GAP - wc)));
  const hanger = FILL_HANGER_SIZE.height;
  const avail = railBottom - hanger - floorY - 200;
  if (depth < 2500 || avail < 4000) return [];
  const span = r1 - r0 - 400;
  if (span < 1000) return [];
  const used = Math.floor(span * 0.6);
  let u = r0 + 200 + int(rng, 0, span - used);
  const end = u + used;
  const hangerTint = pickOf(rng, FILL_HANGER_TINTS);
  const out: Place[] = [];
  let count = 0;
  while (count < max) {
    const pitch = int(rng, 550, 900);
    const t = even(Math.round(pitch * 0.7));
    if (u + t > end) break;
    const long = rng() < 0.3;
    const len = even(Math.min(long ? int(rng, 9000, 11000) : int(rng, 6000, 8500), avail));
    const width = even(Math.round(depth * (0.82 + 0.18 * rng())));
    const top = railBottom - hanger;
    out.push({ kind: 'GARMENT', u: u + t / 2, y: top - len, w: wc, size: [t, len, width], tint: pickOf(rng, FILL_GARMENT_TINTS), rotZ: 0 });
    out.push({ kind: 'BOX', u: u + t / 2, y: top, w: wc, size: [Math.min(FILL_HANGER_SIZE.thickness, t), hanger, even(Math.round(width * 0.94))], tint: hangerTint, rotZ: 0 });
    count++;
    u += pitch;
  }
  return out;
}

// ───────────────────────────── the generator ─────────────────────────────

/**
 * The decorative fill of a storage module's Part list, deterministic from `seed` (the item id). `interior` is the resolved
 * interior the layout was drawn from. Zones are filled top first, bays left to right (a cap leaves the later, lower zones
 * empty); `DRAWERS` zones get nothing. A filler, an end panel or `decor: 'none'` gives `[]`.
 */
export function storageFill(layout: { parts: Part[] }, interior: ResolvedInterior, seed: string, options: StorageFillOptions = {}): FillInstance[] {
  if (options.decor === 'none') return [];
  const caps = { ...FILL_CAPS, ...options.caps };
  const frame = runsOf(layout.parts, interior);
  if (!frame) return [];
  const { runs, oy } = frame;
  const zones = interior.bays
    .flatMap((bay) => bay.zones.map((zone) => ({ bay: bay.index, zone })))
    .filter(({ zone }) => zone.kind !== 'DRAWERS')
    .sort((a, b) => b.zone.y1 - a.zone.y1 || a.bay - b.bay);
  const count = { BOX: 0, GARMENT: 0 };
  const limit = { BOX: caps.box, GARMENT: caps.garment };
  const out: FillInstance[] = [];
  // `counted: false` is a hanger: it belongs to its garment (the garment cap bounds it), not to the box cap.
  const emit = (zone: ResolvedZone, run: Run, p: Place, counted = true) => {
    if (counted && count[p.kind] >= limit[p.kind]) return;
    const rotYDeg = run.axis === 'x' ? 90 : 0;
    const yc = p.y + fillExtent({ sizeMm: p.size, rotYDeg: 0, rotZDeg: p.rotZ })[1] / 2;
    const position: [number, number, number] = run.axis === 'z' ? [p.u, yc, p.w] : [p.w, yc, -p.u];
    out.push({ kind: p.kind, zone: zone.key, positionMm: position, sizeMm: p.size, tint: p.tint, rotYDeg, rotZDeg: p.rotZ });
    if (counted) count[p.kind]++;
  };
  for (const { bay, zone } of zones) {
    const run = runs.get(bay);
    if (!run) continue;
    if (zone.kind === 'SHELVES') {
      const shelves = layout.parts.filter((p) => p.role === 'SHELF' && p.zone === zone.key).map(partBox).sort((a, b) => a[1]![0] - b[1]![0]);
      const floors = [oy + zone.y0, ...shelves.map((s) => s[1]![1])];
      const ceilings = [...shelves.map((s) => s[1]![0]), oy + zone.y1];
      // Top cell first.
      for (let k = floors.length - 1; k >= 0; k--) {
        const cell: Cell = { u0: run.u0 + GAP, u1: run.u1 - GAP, y0: floors[k]!, y1: ceilings[k]!, w0: run.w0 + GAP, w1: run.w1 - GAP };
        for (const p of fillCell(fillRng(seed, zone.key, `cell${k}`), cell)) emit(zone, run, p);
      }
    } else if (zone.kind === 'HANG') {
      const rail = layout.parts.find((p) => p.role === 'HANGING_RAIL' && p.zone === zone.key);
      if (!rail) continue;
      // A garment and its hanger (pairs): the hanger rides on the garment cap, so the box cap never leaves a garment without one.
      const placed = garments(fillRng(seed, zone.key, 'rail'), rail, oy + zone.y0, run, limit.GARMENT - count.GARMENT);
      for (let k = 0; k + 1 < placed.length; k += 2) {
        if (count.GARMENT >= limit.GARMENT) break;
        emit(zone, run, placed[k]!);
        emit(zone, run, placed[k + 1]!, false);
      }
    }
  }
  return out;
}

// ───────────────────────────── draw groups ─────────────────────────────

/** One instanced draw: `count` instances, 4x4 column-major matrices in metres (T Ry Rz S, `count * 16` floats) and tint indices. */
export interface FillGroup {
  kind: FillKind;
  count: number;
  matrices: Float32Array;
  tints: Uint8Array;
}

/** The instance transforms grouped for at most two instanced draws per item: all boxes, all garments (empty kinds are left out). */
export function fillGroups(instances: readonly FillInstance[]): FillGroup[] {
  const groups: FillGroup[] = [];
  for (const kind of ['BOX', 'GARMENT'] as const) {
    const list = instances.filter((i) => i.kind === kind);
    if (!list.length) continue;
    const matrices = new Float32Array(list.length * 16);
    const tints = new Uint8Array(list.length);
    list.forEach((i, n) => {
      const m = matrixOf(i);
      matrices.set(m, n * 16);
      tints[n] = i.tint;
    });
    groups.push({ kind, count: list.length, matrices, tints });
  }
  return groups;
}

/** T(position) Ry(rotYDeg) Rz(rotZDeg) S(size), column-major, metres. */
function matrixOf(i: FillInstance): number[] {
  const U = 10_000;
  const by = (i.rotYDeg * Math.PI) / 180;
  const bz = (i.rotZDeg * Math.PI) / 180;
  const [cy, sy, cz, sz] = [Math.cos(by), Math.sin(by), Math.cos(bz), Math.sin(bz)];
  // Rz first (columns of Rz), then Ry applied on the left: R = Ry * Rz.
  const rz = [cz, sz, 0, -sz, cz, 0, 0, 0, 1]; // column-major 3x3
  const ry = [cy, 0, -sy, 0, 1, 0, sy, 0, cy];
  const r: number[] = [];
  for (let col = 0; col < 3; col++)
    for (let row = 0; row < 3; row++) r.push(ry[row]! * rz[col * 3]! + ry[3 + row]! * rz[col * 3 + 1]! + ry[6 + row]! * rz[col * 3 + 2]!);
  const s = [i.sizeMm[0] / U, i.sizeMm[1] / U, i.sizeMm[2] / U];
  return [
    r[0]! * s[0]!, r[1]! * s[0]!, r[2]! * s[0]!, 0,
    r[3]! * s[1]!, r[4]! * s[1]!, r[5]! * s[1]!, 0,
    r[6]! * s[2]!, r[7]! * s[2]!, r[8]! * s[2]!, 0,
    i.positionMm[0] / U, i.positionMm[1] / U, i.positionMm[2] / U, 1,
  ];
}

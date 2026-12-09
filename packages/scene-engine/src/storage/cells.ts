/**
 * CV3-09s §3.2/§3.3 — the shelf cells of a storage module, shared by the decorative fill (CV3-09 §4.10) and shelf hosting (a catalogue
 * SURFACE guest standing on a lower shelf). One computation, so the fill and a guest can never disagree about where a cell is.
 *
 * Units and frame: 0.1 mm integers in the module frame of the Part list (`x` across, `y` up from the module base, `z` back to front),
 * as the fill. `shelfCellsWorld` maps hostable cells to metres in the world frame of a placed item (the frame `StorageItemMesh` draws
 * in: the item's position and `rotationY`, local +X across, +Z to the front).
 *
 * Policy stays with the callers (owner questions Q1/Q5 of the spec are open): every cell carries the facts a caller needs to decide
 * (`front`, `closedFront`, `sliding`, `moduleHasHang`), and the engine never refuses a cell for being behind a door or in a wardrobe.
 */
import { type PlacedItemShelf } from '@keyif/scene-schema';
import { SHELF_SETBACK } from '../carcass/constants';
import { evenUnits } from '../carcass/builder';
import { PART_LENGTH_AXIS, PART_WIDTH_AXIS, type Part } from '../carcass/partFormat';
import { footprintCorners, type Footprint } from '../geometry';
import { SURFACE_BASE_TOLERANCE, SURFACE_OVERHANG } from '../surfaceSupport';
import { type ResolvedInterior, type ResolvedZone } from './interior';
import { shellParts } from './shell';
import { LED_STRIP, SLIDING_TRACK_ZONE } from './constants';

const U = 10_000;
const SHELF_SETBACK_U = evenUnits(SHELF_SETBACK);
const TRACK_ZONE_U = evenUnits(SLIDING_TRACK_ZONE);
const LED_U = evenUnits(LED_STRIP.height);

/** CV3-09s §3.3: clear air a hosted guest keeps to each side panel or divider of its cell (metres). */
export const SHELF_SIDE_GAP = 0.005;
/** CV3-09s §3.3: clear air a hosted guest keeps under the shelf above (metres). */
export const SHELF_HEADROOM = 0.01;
const EPS = 1e-9;

/** The bounding box of a Part: `[min, max]` per module axis, units. */
export function partBox(p: Part): [number, number][] {
  const ext = { x: 0, y: 0, z: 0 };
  ext[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
  ext[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
  ext[p.thicknessAxis] = p.sizeMm[2];
  return (['x', 'y', 'z'] as const).map((a, k) => [p.positionMm[k]! - ext[a] / 2, p.positionMm[k]! + ext[a] / 2]);
}

/** Where a bay's content runs: `axis` is the world axis the shelves or rail run along. */
export interface StorageRun {
  axis: 'x' | 'z';
  /** Along the run, `u` (for `axis: 'x'` the run is along world Z and `u = -z`). */
  u0: number;
  u1: number;
  /** Back to front, `w` (world Z for `axis: 'x'`, world X for the corner's second leg): back face to the shelf front. */
  w0: number;
  w1: number;
}

/** The runs of a module's bays and the top of its bottom panel (`oy`, the base of the zone frame). */
export interface StorageFrame {
  runs: Map<number, StorageRun>;
  oy: number;
  /** Two legs (`STORAGE_CORNER`). */
  corner: boolean;
  /** Sliding panels in front (`STORAGE_SLIDING`); the track zone is already off the front. */
  sliding: boolean;
}

/**
 * The run of every bay, read off the Part list by role and geometry (never by part key, so a key rename cannot silently empty
 * the fill); `null` when the layout carries no storage shell (filler, end panel). The shell's `BOTTOM` and `BACK` panels carry
 * no `zone` (the top box floor is `zone: 'top'`); a corner has two of each, its legs told apart by the back's thickness axis.
 */
export function storageFrame(parts: Part[], interior: ResolvedInterior): StorageFrame | null {
  const shell = (role: Part['role']) => shellParts(parts, role);
  const bottoms = shell('BOTTOM');
  const backs = shell('BACK');
  const runs = new Map<number, StorageRun>();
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
    return { runs, oy: a[1]![1], corner: true, sliding: false };
  }
  const [bottom] = bottoms;
  const [back] = backs;
  if (bottoms.length !== 1 || backs.length !== 1 || !bottom || !back) return null;
  const bb = partBox(bottom);
  const ox = bb[0]![0];
  const sliding = parts.some((p) => p.role === 'SLIDING_PANEL');
  const zFront = bb[2]![1] - (sliding ? TRACK_ZONE_U : 0);
  for (const bay of interior.bays) runs.set(bay.index, { axis: 'z', u0: ox + bay.x0, u1: ox + bay.x1, w0: partBox(back)[2]![1], w1: zFront - SHELF_SETBACK_U });
  return { runs, oy: bb[1]![1], corner: false, sliding };
}

/**
 * The cells of one SHELVES zone, bottom first: cell k stands on the zone floor (k = 0) or on shelf k, under shelf k + 1 or the zone
 * top. `y` is the raw air (no LED allowance), units in the module frame. The fill draws cell k from stream `cell${k}`.
 */
export function zoneCells(parts: Part[], oy: number, zone: ResolvedZone): { cell: number; y0: number; y1: number }[] {
  const shelves = parts.filter((p) => p.role === 'SHELF' && p.zone === zone.key).map(partBox).sort((a, b) => a[1]![0] - b[1]![0]);
  const floors = [oy + zone.y0, ...shelves.map((s) => s[1]![1])];
  const ceilings = [...shelves.map((s) => s[1]![0]), oy + zone.y1];
  return floors.map((y0, cell) => ({ cell, y0, y1: ceilings[cell]! }));
}

/** `b2z1:0`: the key of a cell (the fill's `reserved` set, a stable sort key for memo deps). */
export const shelfCellKey = (shelf: PlacedItemShelf): string => `${shelf.zone}:${shelf.cell}`;

/** A cell that can host a SURFACE guest; units, module frame (`u` along X, `w` along Z). */
export interface ShelfCell {
  /** The SHELVES zone key (`b2z1`). */
  zone: string;
  /** From the bottom of the zone (the fill's k). */
  cell: number;
  /** 1-based bay. */
  bay: number;
  /** The zone's own front. */
  front: ResolvedZone['front'];
  /** True when a closed front stands before the cell: a DOOR or GLASS zone front, or the panels of a sliding module. */
  closedFront: boolean;
  /** The module has sliding panels (which bay they expose is view state, owner Q1). */
  sliding: boolean;
  /** The module has a HANG zone (wardrobe-like; owner Q5 decides whether such modules host). */
  moduleHasHang: boolean;
  /** Along the shelf, between the bay's side faces. */
  u: [number, number];
  /** Cell floor (top of the shelf or zone floor) to the usable ceiling (under the shelf above, less the LED strip when `led`). */
  y: [number, number];
  /** Back face to the shelf front. */
  w: [number, number];
  /** The LED option lowered the ceiling. */
  led: boolean;
}

/**
 * CV3-09s §3.2: the hostable cells of a storage module, bays left to right, zones and cells bottom to top. Only SHELVES zones of
 * a single-run storage shell (`STORAGE`, `STORAGE_SLIDING`); a corner, filler or end panel gives none, as do HANG and DRAWERS zones
 * and the top box. With `led` the ceiling is lowered by `LED_STRIP.height` over the whole cell (conservative).
 */
export function shelfCells(parts: Part[], interior: ResolvedInterior): ShelfCell[] {
  const frame = storageFrame(parts, interior);
  if (!frame || frame.corner) return [];
  const led = interior.led === true;
  const moduleHasHang = interior.bays.some((bay) => bay.zones.some((zone) => zone.kind === 'HANG'));
  const out: ShelfCell[] = [];
  for (const bay of interior.bays) {
    const run = frame.runs.get(bay.index);
    if (!run) continue;
    for (const zone of bay.zones) {
      if (zone.kind !== 'SHELVES') continue;
      for (const { cell, y0, y1 } of zoneCells(parts, frame.oy, zone))
        out.push({
          zone: zone.key,
          cell,
          bay: bay.index,
          front: zone.front,
          closedFront: frame.sliding || zone.front !== 'OPEN',
          sliding: frame.sliding,
          moduleHasHang,
          u: [run.u0, run.u1],
          y: [y0, led ? y1 - LED_U : y1],
          w: [run.w0, run.w1],
          led,
        });
    }
  }
  return out;
}

/** Where a placed host stands: its position (the module base) and rotation about +Y. */
export interface ShelfHostPose {
  position: { x: number; y: number; z: number };
  rotationY: number;
}

/** A hostable cell in metres: host-local `x`/`z` spans and world floor and ceiling heights, plus the host pose. */
export interface ShelfCellWorld extends ShelfCell {
  /** Host-local metres along X (between the side faces) and Z (back face to the shelf front). */
  x: [number, number];
  z: [number, number];
  /** World heights in metres: the cell floor (a guest's base) and the usable ceiling. */
  floorY: number;
  ceilingY: number;
  pose: ShelfHostPose;
}

/** Hostable cells in metres for a host at `pose` (the frame `StorageItemMesh` draws in). */
export function shelfCellsWorld(pose: ShelfHostPose, cells: readonly ShelfCell[]): ShelfCellWorld[] {
  return cells.map((c) => ({
    ...c,
    x: [c.u[0] / U, c.u[1] / U],
    z: [c.w[0] / U, c.w[1] / U],
    floorY: pose.position.y + c.y[0] / U,
    ceilingY: pose.position.y + c.y[1] / U,
    pose,
  }));
}

/** Host-local point of a world point (inverse of `footprintCorners`' rotation). */
export function shelfHostLocal(pose: ShelfHostPose, [x, z]: readonly [number, number]): [number, number] {
  const dx = x - pose.position.x;
  const dz = z - pose.position.z;
  const c = Math.cos(pose.rotationY);
  const s = Math.sin(pose.rotationY);
  return [dx * c - dz * s, dx * s + dz * c];
}

export type ShelfFitReason = 'shelf-footprint' | 'shelf-height';
export type ShelfSupportReason = 'shelf-missing' | 'shelf-zone' | ShelfFitReason | 'shelf-recess' | 'base-height';
export type ShelfSupport = { supported: true; cell: ShelfCellWorld; baseY: number } | { supported: false; reason: ShelfSupportReason };

/**
 * CV3-09s §3.3: does a guest (its world footprint and height) fit `cell`? The footprint must lie inside the cell less
 * `SHELF_SIDE_GAP` at each side and between the back face and the shelf front; an OPEN front (no sliding panels) may overhang the
 * shelf front by `SURFACE_OVERHANG`, a closed front none. The height must clear the ceiling less `SHELF_HEADROOM`.
 */
export function shelfFit(cell: ShelfCellWorld, guest: Footprint, guestHeight: number): { fits: true } | { fits: false; reason: ShelfFitReason } {
  const overhang = cell.closedFront ? 0 : SURFACE_OVERHANG;
  const [x0, x1] = [cell.x[0] + SHELF_SIDE_GAP, cell.x[1] - SHELF_SIDE_GAP];
  const [z0, z1] = [cell.z[0], cell.z[1] + overhang];
  const inside = footprintCorners(guest).every((corner) => {
    const [x, z] = shelfHostLocal(cell.pose, corner);
    return x >= x0 - EPS && x <= x1 + EPS && z >= z0 - EPS && z <= z1 + EPS;
  });
  if (!inside) return { fits: false, reason: 'shelf-footprint' };
  if (guestHeight > cell.ceilingY - cell.floorY - SHELF_HEADROOM + EPS) return { fits: false, reason: 'shelf-height' };
  return { fits: true };
}

/** A storage host for `shelfSupport`: its resolved interior (null when it has none) and its hostable cells in metres. */
export interface ShelfHost {
  interior: ResolvedInterior | null;
  cells: readonly ShelfCellWorld[];
}

/** The `ShelfHost` of a storage module drawn from `layout` with `interior`, standing at `pose`. */
export function shelfHostOf(pose: ShelfHostPose, layout: { parts: Part[] }, interior: ResolvedInterior | null | undefined): ShelfHost {
  if (!interior) return { interior: null, cells: [] };
  return { interior, cells: shelfCellsWorld(pose, shelfCells(layout.parts, interior)) };
}

/**
 * CV3-09s §3.3: the support of a guest addressed to `shelf` of `host`. Reasons: `shelf-missing` (no such zone, or no such cell),
 * `shelf-zone` (the zone is not SHELVES, or the module does not host on shelves: corner), `shelf-recess` (a recessed guest),
 * `shelf-footprint`, `shelf-height`, and `base-height` when `baseY` (the guest's stored base) is given and is off the cell floor by
 * more than `SURFACE_BASE_TOLERANCE`. Whether the cell is behind a closed front never matters here (validation is view independent).
 */
export function shelfSupport(
  host: ShelfHost,
  shelf: PlacedItemShelf,
  guest: Footprint,
  guestHeight: number,
  options: { recessed?: boolean; baseY?: number } = {},
): ShelfSupport {
  const zone = host.interior?.bays.flatMap((bay) => bay.zones).find((z) => z.key === shelf.zone);
  if (!zone) return { supported: false, reason: 'shelf-missing' };
  if (zone.kind !== 'SHELVES') return { supported: false, reason: 'shelf-zone' };
  const inZone = host.cells.filter((c) => c.zone === shelf.zone);
  if (!inZone.length) return { supported: false, reason: 'shelf-zone' };
  const cell = inZone.find((c) => c.cell === shelf.cell);
  if (!cell) return { supported: false, reason: 'shelf-missing' };
  if (options.recessed) return { supported: false, reason: 'shelf-recess' };
  const fit = shelfFit(cell, guest, guestHeight);
  if (!fit.fits) return { supported: false, reason: fit.reason };
  const baseY = cell.floorY;
  if (options.baseY !== undefined && Math.abs(options.baseY - baseY) > SURFACE_BASE_TOLERANCE + EPS) return { supported: false, reason: 'base-height' };
  return { supported: true, cell, baseY };
}

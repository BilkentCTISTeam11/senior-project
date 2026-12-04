/**
 * CV3-09 §4.5 — the storage generators: `storage` (shell, bays, zones, hinged doors, internal and external drawers, hanging
 * rails, glass fronts, top box), `storage-filler` and `storage-end-panel`. Same integer 0.1 mm geometry, key order and
 * envelope rule as the kitchen generators of `carcass/parts.ts`; they draw from the resolved interior (`CarcassInput.interior`).
 *
 * Frame: the interior's origin is the inner face of the left side (`xL + panelT`) and the top face of the bottom panel
 * (`plinthH + panelT`); `ResolvedInterior` spans are relative to it. Fronts overlay the carcass (z in `[zF − frontT, zF]`):
 * a front block reaches the middle of the divider it meets, minus half the edge gap, so neighbouring fronts leave one
 * edge gap and nothing overlaps. Internal drawer fronts sit inside the carcass front plane (behind the door).
 *
 * Motion tagging (§4.4, §4.9; read by `storageMotion` in 09c): every part that moves with a front carries `group`, the key of
 * its motion group, and `zone`, the resolved zone key (the lowest zone of a door set; `frontSetsOf` lists the zones of every
 * set) or `top` for the top box. Group keys: hinged leaf `door-b<bay>-<n>` (n counts the leaves of the bay's door sets bottom to
 * top, left to right), top box leaf `top-b<bay>-<n>`, drawer `drawer-b<bay>z<zone>-<i>`. A leaf's group holds its panel parts
 * (frame, pane, inset) and its handle; a drawer's holds its front, handle and hidden `DRAWER_BOX` parts. A leaf's hinge side is
 * the side opposite its handle (a double pair: left leaf `L`, right leaf `R`; a single leaf: the bay's `hinge`), and every
 * part of a group carries `motion` (`hinge` + side, or `slide` + travel = the drawer box depth) so 09g needs no inference.
 *
 * Front styles (box-only): `flat`, `fluted` (relief is a material effect), `arched` (as flat until 09l): one panel;
 * `shaker`: four frame members over a 6 mm panel (`<key>-panel`); `cane`: the same with that panel flagged
 * `Part.inset` (the web draws flagged parts with the cane look; the key is the same as shaker's). A `GLASS` door is a 20 mm metal frame and a `GLASS_PANE` and
 * ignores `frontStyle`. Internal drawer fronts are flat.
 */
import {
  AUTO_SINGLE_DOOR_MAX,
  FRONT_MIN_H,
  GLASS_T,
  HANDLE_BAR,
  HANDLE_INSET,
  HANDLE_KNOB,
  SHELF_PITCH_MIN,
  SHELF_SETBACK,
  type MaterialSlot,
} from '../carcass/constants';
import {
  ALL_EDGES,
  END_EDGES,
  FRONT_EDGE,
  type Box,
  type Builder,
  type Frame,
  type V3,
  carcassBox,
  cells,
  checkDoorPitch,
  equal,
  evenUnits,
  fillerStrip,
  handleFor,
  standalone,
  units,
} from '../carcass/builder';
import { type CarcassOptions } from '../carcass/options';
import { type CarcassInput, type Part, type PartAxis, type PartEdges, type PartMotion, type PartRole } from '../carcass/partFormat';
import {
  DOOR_HANDLE_HEIGHT,
  DOOR_HANDLE_TALL_MIN,
  DRAWER_BOX,
  GLASS_DOOR_FRAME_W,
  HANGING_RAIL,
  INTERNAL_DRAWER_FINGER_GAP,
  LED_STRIP,
  SHAKER_FRAME_MAX_SHARE,
  SHAKER_FRAME_W,
  SHAKER_PANEL_T,
  STORAGE_DOOR_MAX_H,
  TOP_BOX_BELOW_MIN,
} from './constants';
import { type ResolvedBay, type ResolvedInterior, type ResolvedZone } from './interior';

export interface Tag {
  zone?: string;
  group?: string;
  motion?: PartMotion;
}

/** A door set: consecutive zones of one bay with the same `DOOR` or `GLASS` front. */
export interface FrontSet {
  bay: number;
  front: 'DOOR' | 'GLASS';
  /** Zone keys, bottom to top. */
  zones: string[];
}

/** The door sets of a bay, bottom to top (a zone with an `OPEN` front breaks a set; so does a change between `DOOR` and `GLASS`). */
export function frontSetsOf(bay: ResolvedBay): FrontSet[] {
  const sets: FrontSet[] = [];
  let open: FrontSet | null = null;
  for (const zone of bay.zones) {
    if (zone.front === 'OPEN') {
      open = null;
      continue;
    }
    if (open && open.front === zone.front) open.zones.push(zone.key);
    else {
      open = { bay: bay.index, front: zone.front, zones: [zone.key] };
      sets.push(open);
    }
  }
  return sets;
}

/** The roles that sit behind a closed door: not meshed while every front of their zone is opaque (§7.3 interior culling). */
const INTERIOR_ROLES: ReadonlySet<PartRole> = new Set<PartRole>(['SHELF', 'HANGING_RAIL', 'DRAWER_BOX', 'DRAWER_FRONT', 'LED_STRIP']);

/**
 * The mesh filter of the closed representation (§7.3): visible parts except the contents of zones whose fronts are `DOOR`
 * (a `GLASS` or `OPEN` zone shows its contents). External drawer fronts are fronts of an `OPEN` zone, so they stay. With
 * `behindPanels` (a sliding module: its opaque panels cover every zone) the contents of every zone are culled; the caller
 * passes false for `panelMix` `alt-glass`, whose glass panels show part of the interior.
 */
export function closedStorageFilter(interior: ResolvedInterior, behindPanels = false): (part: Part) => boolean {
  const opaque = new Set<string>();
  for (const bay of interior.bays) for (const zone of bay.zones) if (behindPanels || zone.front === 'DOOR') opaque.add(zone.key);
  return (part) => part.visible && !(part.zone !== undefined && opaque.has(part.zone) && INTERIOR_ROLES.has(part.role));
}

/** Boxes with `zone` and `group` set on the parts they add. */
export class Draw {
  constructor(private readonly b: Builder) {}

  box(
    list: Part[],
    tag: Tag,
    key: string,
    role: PartRole,
    slot: MaterialSlot,
    min: V3,
    max: V3,
    axis: PartAxis,
    grain: boolean | null,
    edges?: PartEdges,
    kind: Part['kind'] = 'PANEL',
  ): Part | undefined {
    const n = list.length;
    this.b.box(list, key, role, slot, min, max, axis, grain, edges, kind);
    return this.tag(list, n, tag);
  }

  /** Tags every part added to `list` since it had `from` parts. Returns the first one. */
  tag(list: Part[], from: number, tag: Tag): Part | undefined {
    for (let i = from; i < list.length; i++) Object.assign(list[i]!, tag);
    return list[from];
  }
}

export interface FrontView {
  d: Draw;
  b: Builder;
  f: Frame;
  style: CarcassOptions['frontStyle'];
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** A front's edge at a cut through the middle of a divider: the lower front ends `ceil(gap / 2)` short, the upper starts `floor(gap / 2)` after. */
export const lowCut = (mid: number, eg: number) => mid + Math.floor(eg / 2);
export const highCut = (mid: number, eg: number) => mid - Math.ceil(eg / 2);

/** What the storage and sliding generators share once the shell and the interior are checked. */
export interface StorageShell {
  interior: ResolvedInterior;
  d: Draw;
  view: FrontView;
  /** Origin of the interior frame: inner face of the left side, top face of the bottom panel. */
  ox: number;
  oy: number;
  /** Clear height of the zones (below the top box). */
  lowerClear: number;
  /** Inner face of the back panel. */
  zInner: number;
}

/**
 * The shell (sides, bottom, top, back, plinth when standalone) and the check that the resolved interior is the one for this
 * envelope. Null (with the issue reported) when it is not. `zFront` of the later steps is the plane the interior stops at.
 */
export function storageShell(b: Builder, f: Frame, o: CarcassOptions, input: CarcassInput): StorageShell | null {
  const interior = input.interior;
  const { pT, P, H, zB, zC } = f;
  const c: Box = { x0: f.xL, x1: f.xR, y0: P, y1: H, z0: zB, z1: zC };
  carcassBox(b, f, c, 'panel', true);
  standalone(b, f, false);
  if (!interior || !interior.bays.length) {
    b.issue('interior-shape');
    return null;
  }
  const d = new Draw(b);
  const ox = f.xL + pT;
  const oy = P + pT;
  const lowerClear = interior.topBox ? interior.topBox[0] - pT : H - pT - oy;
  const lastBay = interior.bays[interior.bays.length - 1]!;
  // The interior must be the one resolved for this envelope (width, height, top box): a stale one is a caller bug.
  const topBoxFits = !interior.topBox || oy + interior.topBox[1] + pT === H;
  if (lastBay.x1 !== f.W - 2 * pT || !topBoxFits || interior.bays.some((bay) => bay.zones[bay.zones.length - 1]?.y1 !== lowerClear)) {
    b.issue('interior-shape');
    return null;
  }
  if (interior.topBox && oy + interior.topBox[0] < units(TOP_BOX_BELOW_MIN)) b.issue('top-box');
  return { interior, d, view: { d, b, f, style: o.frontStyle }, ox, oy, lowerClear, zInner: zB + f.bT };
}

/**
 * Dividers between bays (they stop under the top box floor) and between the zones of a bay, the top box floor, shelves and
 * hanging rails. The interior stops at `zFront` (the carcass front for `storage`, set back by the track zone for sliding).
 */
export function storageInterior(b: Builder, f: Frame, sh: StorageShell, zFront: number): void {
  const { interior, d, ox, oy, lowerClear, zInner } = sh;
  const { pT } = f;
  interior.bays.slice(0, -1).forEach((bay, i) =>
    d.box(b.carcass, {}, `divider-v-${i + 1}`, 'DIVIDER', 'carcass', [ox + bay.x1, oy, zInner], [ox + bay.x1 + pT, oy + lowerClear, zFront], 'x', true, FRONT_EDGE),
  );
  for (const bay of interior.bays)
    bay.zones.slice(0, -1).forEach((zone, k) =>
      d.box(b.carcass, {}, `divider-b${bay.index}-${k + 1}`, 'DIVIDER', 'carcass', [ox + bay.x0, oy + zone.y1, zInner], [ox + bay.x1, oy + zone.y1 + pT, zFront], 'y', true, FRONT_EDGE),
    );
  if (interior.topBox)
    d.box(b.carcass, { zone: 'top' }, 'bottom-top-box', 'BOTTOM', 'carcass', [ox, oy + interior.topBox[0] - pT, zInner], [f.xR - pT, oy + interior.topBox[0], f.zC], 'y', true, FRONT_EDGE);
  for (const bay of interior.bays)
    for (const zone of bay.zones) {
      const x0 = ox + bay.x0;
      const x1 = ox + bay.x1;
      if (zone.kind === 'SHELVES') shelvesOf(b, d, f, zone, [x0, x1], [oy + zone.y0, oy + zone.y1], zFront);
      else if (zone.kind === 'HANG') {
        const top = oy + zone.y1 - evenUnits(HANGING_RAIL.drop);
        const zc = Math.round((zInner + zFront) / 2);
        const half = evenUnits(HANGING_RAIL.width) / 2;
        d.box(b.hardware, { zone: zone.key }, `rail-${zone.key}`, 'HANGING_RAIL', 'metal', [x0, top - evenUnits(HANGING_RAIL.height), zc - half], [x1, top, zc + half], 'y', null, undefined, 'HARDWARE');
      }
    }
  if (interior.led) ledStrips(b, d, f, sh, zFront);
}

/**
 * CV3-09r-6: the LED strips, near the front. A hanging zone has one under its ceiling (the divider or top panel above it); a shelf
 * zone one per cell, under the zone top and under each shelf. A zone switched off (`ledOff`) gets none and a single cell can be
 * switched off (`ledCellsOff`, from the top), so geometry, price, glow and Render all follow. Only with the option on, so a module
 * without it keeps its parts and goldens. Drawer zones and the top box get none. Keys: `led-b1z2` (top), `led-b1z2-c2` (second
 * cell from the top), ...
 */
export function ledStrips(b: Builder, d: Draw, f: Frame, sh: Pick<StorageShell, 'interior' | 'ox' | 'oy'>, zFront: number): void {
  const { interior, ox, oy } = sh;
  const inset = evenUnits(LED_STRIP.inset);
  const z1 = zFront - evenUnits(SHELF_SETBACK) - evenUnits(LED_STRIP.setback);
  const z0 = z1 - evenUnits(LED_STRIP.depth);
  for (const bay of interior.bays)
    for (const zone of bay.zones) {
      if (zone.kind === 'DRAWERS' || zone.ledOff) continue;
      // The ceiling of every cell, top first.
      const shelves = zone.kind === 'SHELVES' ? shelfBottoms(f.pT, zone, oy + zone.y0, oy + zone.y1) : [];
      [oy + zone.y1, ...shelves.reverse()].forEach((top, i) => {
        if (((zone.ledCellsOff ?? 0) >> i) & 1) return;
        const key = i === 0 ? `led-${zone.key}` : `led-${zone.key}-c${i + 1}`;
        d.box(b.hardware, { zone: zone.key }, key, 'LED_STRIP', 'metal', [ox + bay.x0 + inset, top - evenUnits(LED_STRIP.height), z0], [ox + bay.x1 - inset, top, z1], 'y', null, undefined, 'HARDWARE');
      });
    }
}

/** Where a block of fronts begins and ends: the edges of zones and bays, each in the middle of the divider it meets. */
export function frontEdges(f: Frame, sh: StorageShell) {
  const { interior, oy, lowerClear, ox } = sh;
  const { pT, eg, H, P } = f;
  const lowEdge = (zone: ResolvedZone) => (zone.y0 === 0 ? P + eg : lowCut(oy + zone.y0 - pT / 2, eg));
  const highEdge = (zone: ResolvedZone) => {
    if (zone.y1 !== lowerClear) return highCut(oy + zone.y1 + pT / 2, eg);
    return interior.topBox ? highCut(oy + interior.topBox[0] - pT / 2, eg) : H - eg;
  };
  const bayX = (bay: ResolvedBay): [number, number] => {
    const lo = bay.index === 1 ? f.xL : ox + bay.x0 - pT / 2;
    const hi = bay.index === interior.bays.length ? f.xR : ox + bay.x1 + pT / 2;
    return [bay.index === 1 ? lo + eg : lowCut(lo, eg), bay.index === interior.bays.length ? hi - eg : highCut(hi, eg)];
  };
  return { lowEdge, highEdge, bayX };
}

/** The top box doors, one set per bay (all variants with a top box). */
export function topBoxDoors(f: Frame, sh: StorageShell): void {
  const { interior, oy, view } = sh;
  if (!interior.topBox) return;
  const { bayX } = frontEdges(f, sh);
  const mid = oy + interior.topBox[0] - f.pT / 2;
  for (const bay of interior.bays) doorSet(view, `top-b${bay.index}-`, 0, bayX(bay), bay.x1 - bay.x0, [lowCut(mid, f.eg), f.H - f.eg], 'top', 'DOOR', bay.hinge);
}

export function storageGenerator(b: Builder, f: Frame, o: CarcassOptions, input: CarcassInput): void {
  const sh = storageShell(b, f, o, input);
  if (!sh) return;
  const { interior, view, ox, oy } = sh;
  storageInterior(b, f, sh, f.zC);
  // Fronts, per bay bottom to top, then the top box.
  const { lowEdge, highEdge, bayX } = frontEdges(f, sh);
  for (const bay of interior.bays) {
    let leaf = 0;
    const zoneOf = (key: string) => bay.zones.find((z) => z.key === key)!;
    for (const set of frontSetsOf(bay)) {
      const first = zoneOf(set.zones[0]!);
      const last = zoneOf(set.zones[set.zones.length - 1]!);
      leaf = doorSet(view, `door-b${bay.index}-`, leaf, bayX(bay), bay.x1 - bay.x0, [lowEdge(first), highEdge(last)], first.key, set.front, bay.hinge);
    }
    for (const zone of bay.zones)
      if (zone.kind === 'DRAWERS') {
        const external = zone.front === 'OPEN';
        drawersOf(view, zone, [ox + bay.x0, ox + bay.x1], [oy + zone.y0, oy + zone.y1], external ? bayX(bay) : null, external ? [lowEdge(zone), highEdge(zone)] : null);
      }
  }
  topBoxDoors(f, sh);
}

/** The underside of each shelf of a zone, bottom first: `n` shelves at equal clear pitch (the rule of the kitchen generators). */
function shelfBottoms(pT: number, zone: ResolvedZone, lo: number, hi: number): number[] {
  const pitch = Math.floor((hi - lo - zone.n * pT) / (zone.n + 1));
  return Array.from({ length: zone.n }, (_, i) => lo + (i + 1) * pitch + i * pT);
}

function shelvesOf(b: Builder, d: Draw, f: Frame, zone: ResolvedZone, [x0, x1]: [number, number], [lo, hi]: [number, number], zFront: number): void {
  const n = zone.n;
  if (n <= 0) return;
  const clear = hi - lo - n * f.pT;
  const pitch = Math.floor(clear / (n + 1));
  if (Math.min(pitch, clear - pitch * n) < units(SHELF_PITCH_MIN)) b.issue('shelf-pitch', zone.key);
  shelfBottoms(f.pT, zone, lo, hi).forEach((y, i) =>
    d.box(b.carcass, { zone: zone.key }, `shelf-${zone.key}-${i + 1}`, 'SHELF', 'carcass', [x0, y, f.zB + f.bT], [x1, y + f.pT, zFront - evenUnits(SHELF_SETBACK)], 'y', true, FRONT_EDGE),
  );
}

/**
 * One door set over the gapped `xs` and `ys`; `clear` is the clear bay width (between the sides or dividers, 0.1 mm units), which
 * decides the leaf count (one leaf up to `AUTO_SINGLE_DOOR_MAX` = 0.60 m clear, two above) and the pitch check (CV3-09 09b2 review
 * MINOR 1). Returns the leaf counter after this set.
 */
export function doorSet(
  v: FrontView,
  prefix: string,
  leaf: number,
  xs: [number, number],
  clear: number,
  ys: [number, number],
  zone: string,
  front: 'DOOR' | 'GLASS',
  hinge: 'L' | 'R',
): number {
  const { b, f } = v;
  const n = clear <= units(AUTO_SINGLE_DOOR_MAX) ? 1 : 2;
  const height = ys[1] - ys[0];
  cells(xs[0] - f.eg, xs[1] + f.eg, f.eg, equal(n)).forEach((cols, i) => {
    leaf += 1;
    const key = `${prefix}${leaf}`;
    checkDoorPitch(b, key, clear / n);
    if (height < units(FRONT_MIN_H) || height > units(STORAGE_DOOR_MAX_H)) b.issue('front-height', key);
    const side = n === 1 ? hinge : i === 0 ? 'L' : 'R';
    const tag: Tag = { zone, group: key, motion: { kind: 'hinge', side } };
    if (front === 'GLASS') glassDoor(v, key, cols, ys, tag);
    else panelFront(v, key, 'DOOR', cols, ys, [f.zF - f.fT, f.zF], v.style, tag);
    doorHandle(v, key.replace(/^door-/, 'handle-').replace(/^top-/, 'handle-top-'), cols, ys, side, tag);
  });
  return leaf;
}

/** A flat, shaker or cane panel front on the Z plane at `z`. */
export function panelFront(v: FrontView, key: string, role: 'DOOR' | 'DRAWER_FRONT' | 'SLIDING_PANEL', xs: [number, number], ys: [number, number], z: [number, number], style: CarcassOptions['frontStyle'], tag: Tag): void {
  const { b, d } = v;
  if (style !== 'shaker' && style !== 'cane') {
    d.box(b.fronts, tag, key, role, 'front', [xs[0], ys[0], z[0]], [xs[1], ys[1], z[1]], 'z', true, ALL_EDGES);
    return;
  }
  const fw = 2 * Math.floor(Math.min(units(SHAKER_FRAME_W), SHAKER_FRAME_MAX_SHARE * Math.min(xs[1] - xs[0], ys[1] - ys[0])) / 2);
  const pt = evenUnits(SHAKER_PANEL_T);
  d.box(b.fronts, tag, `${key}-stile-l`, role, 'front', [xs[0], ys[0], z[0]], [xs[0] + fw, ys[1], z[1]], 'z', true, ALL_EDGES);
  d.box(b.fronts, tag, `${key}-stile-r`, role, 'front', [xs[1] - fw, ys[0], z[0]], [xs[1], ys[1], z[1]], 'z', true, ALL_EDGES);
  d.box(b.fronts, tag, `${key}-rail-b`, role, 'front', [xs[0] + fw, ys[0], z[0]], [xs[1] - fw, ys[0] + fw, z[1]], 'z', false, ALL_EDGES);
  d.box(b.fronts, tag, `${key}-rail-t`, role, 'front', [xs[0] + fw, ys[1] - fw, z[0]], [xs[1] - fw, ys[1], z[1]], 'z', false, ALL_EDGES);
  const panel = d.box(b.fronts, tag, `${key}-panel`, role, 'front', [xs[0] + fw, ys[0] + fw, z[0]], [xs[1] - fw, ys[1] - fw, z[0] + pt], 'z', null);
  // The cane look is drawn on the recessed panel; the explicit `inset` flag says which part it is (no key convention).
  if (panel && style === 'cane') panel.inset = true;
}

/** A glass door: a 20 mm metal frame around a pane. */
export function glassDoor(v: FrontView, key: string, xs: [number, number], ys: [number, number], tag: Tag): void {
  const { b, d, f } = v;
  const fw = evenUnits(GLASS_DOOR_FRAME_W);
  const z: [number, number] = [f.zF - f.fT, f.zF];
  d.box(b.fronts, tag, `${key}-stile-l`, 'DOOR', 'metal', [xs[0], ys[0], z[0]], [xs[0] + fw, ys[1], z[1]], 'z', null, ALL_EDGES);
  d.box(b.fronts, tag, `${key}-stile-r`, 'DOOR', 'metal', [xs[1] - fw, ys[0], z[0]], [xs[1], ys[1], z[1]], 'z', null, ALL_EDGES);
  d.box(b.fronts, tag, `${key}-rail-b`, 'DOOR', 'metal', [xs[0] + fw, ys[0], z[0]], [xs[1] - fw, ys[0] + fw, z[1]], 'z', null, ALL_EDGES);
  d.box(b.fronts, tag, `${key}-rail-t`, 'DOOR', 'metal', [xs[0] + fw, ys[1] - fw, z[0]], [xs[1] - fw, ys[1], z[1]], 'z', null, ALL_EDGES);
  const mid = f.zF - f.fT / 2;
  const gt = evenUnits(GLASS_T);
  d.box(b.fronts, tag, `${key}-glass`, 'GLASS_PANE', 'glass', [xs[0] + fw, ys[0] + fw, mid - gt / 2], [xs[1] - fw, ys[1] - fw, mid + gt / 2], 'z', null);
}

/**
 * A door handle on the free edge (opposite the hinge). A door taller than `DOOR_HANDLE_TALL_MIN` has it at
 * `DOOR_HANDLE_HEIGHT` above the floor (kept inside the door); shorter ones as the kitchen doors (`handleFor`).
 */
export function doorHandle(v: FrontView, key: string, xs: [number, number], ys: [number, number], hinge: 'L' | 'R', tag: Tag): void {
  const { b, f } = v;
  const from = b.hardware.length;
  if (ys[1] - ys[0] > units(DOOR_HANDLE_TALL_MIN)) {
    const half = (f.handle === 'knob' ? evenUnits(HANDLE_KNOB) : evenUnits(HANDLE_BAR.length)) / 2 + units(HANDLE_INSET);
    const yc = clamp(units(DOOR_HANDLE_HEIGHT), ys[0] + half, ys[1] - half);
    // A range exactly one handle plus both insets high puts the handle at its centre (`handleFor` 'top' places it at the top inset).
    handleFor(b, f, key, xs, [yc - half, yc + half], 'top', hinge);
  } else handleFor(b, f, key, xs, ys, ys[1] <= units(DOOR_HANDLE_HEIGHT) ? 'top' : 'bottom', hinge);
  v.d.tag(b.hardware, from, tag);
}

/**
 * The `n` drawers of a zone. External (`OPEN` front): fronts over `fxs` × `fys` in the front style with handles; internal
 * (behind a door): flat fronts inside the carcass with a finger gap and no handle. Each drawer has a hidden box (two sides,
 * back, bottom).
 */
export function drawersOf(v: FrontView, zone: ResolvedZone, [x0, x1]: [number, number], [y0, y1]: [number, number], fxs: [number, number] | null, fys: [number, number] | null): void {
  const { b, d, f } = v;
  const boxCells = cells(y0, y1, f.eg, equal(zone.n));
  const frontCells = fys ? cells(fys[0] - f.eg, fys[1] + f.eg, f.eg, equal(zone.n)) : boxCells;
  const finger = fys ? 0 : evenUnits(INTERNAL_DRAWER_FINGER_GAP);
  const t = evenUnits(DRAWER_BOX.t);
  const sc = evenUnits(DRAWER_BOX.sideClearance);
  frontCells.forEach(([lo, top], i) => {
    const key = `drawer-${zone.key}-${i + 1}`;
    const [c0, c1] = boxCells[i]!;
    const by0 = c0 + evenUnits(DRAWER_BOX.lift);
    const by1 = c1 - evenUnits(DRAWER_BOX.topRoom);
    const bz1 = fys ? f.zC : f.zC - f.fT;
    const bz0 = Math.max(f.zB + f.bT + evenUnits(DRAWER_BOX.backSetback), bz1 - evenUnits(DRAWER_BOX.depthMax));
    const boxOk = by1 - by0 >= units(DRAWER_BOX.minH) && bz1 - bz0 >= units(DRAWER_BOX.minDepth);
    const tag: Tag = { zone: zone.key, group: key, motion: { kind: 'slide', travel: boxOk ? bz1 - bz0 : 0 } };
    const hi = top - finger;
    if (hi - lo < units(FRONT_MIN_H)) b.issue('drawer-height', key);
    const xs: [number, number] = fxs ?? [x0 + f.eg, x1 - f.eg];
    if (fys) {
      panelFront(v, key, 'DRAWER_FRONT', xs, [lo, hi], [f.zF - f.fT, f.zF], v.style, tag);
      const from = b.hardware.length;
      handleFor(b, f, `handle-${zone.key}-${i + 1}`, xs, [lo, hi], 'drawer', 'L');
      d.tag(b.hardware, from, tag);
    } else panelFront(v, key, 'DRAWER_FRONT', xs, [lo, hi], [f.zC - f.fT, f.zC], 'flat', tag);
    // The hidden box behind the front, inside the zone's clear box.
    if (!boxOk) {
      b.issue('drawer-height', key);
      return;
    }
    const bx0 = x0 + sc;
    const bx1 = x1 - sc;
    const hidden = (suffix: string, min: V3, max: V3, axis: PartAxis, grain: boolean | null) => {
      const part = d.box(b.fronts, tag, `${key}-${suffix}`, 'DRAWER_BOX', 'carcass', min, max, axis, grain);
      if (part) part.visible = false;
    };
    hidden('side-l', [bx0, by0, bz0], [bx0 + t, by1, bz1], 'x', true);
    hidden('side-r', [bx1 - t, by0, bz0], [bx1, by1, bz1], 'x', true);
    hidden('bottom', [bx0 + t, by0, bz0], [bx1 - t, by0 + t, bz1], 'y', true);
    hidden('back', [bx0 + t, by0 + t, bz0], [bx1 - t, by1, bz0 + t], 'z', null);
  });
}

/** `storage-filler`: a front strip with a return, plinth zone to the top (the run draws the plinth). */
export function storageFillerGenerator(b: Builder, f: Frame): void {
  fillerStrip(b, f, f.P, f.H);
  standalone(b, f, false);
}

/** `storage-end-panel`: one panel from the floor (it covers the plinth zone) to the top, in the front finish when the revision offers it. */
export function storageEndPanelGenerator(b: Builder, f: Frame): void {
  b.box(f.frontPanel ? b.fronts : b.carcass, 'end-panel', 'END_PANEL', f.frontPanel ? 'front' : 'carcass', [f.xL, 0, f.zB], [f.xR, f.H, f.zF], 'x', true, END_EDGES);
}

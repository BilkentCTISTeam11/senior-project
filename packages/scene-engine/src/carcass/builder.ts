/**
 * CV3-02a §3–§4 / CV3-09 §4.1 — the shared builder of the carcass generators: the `Builder` that collects boxes, the
 * `Frame` of a module in 0.1 mm units, the layout helpers and the front/shelf/handle helpers every generator draws with.
 * Pure move out of `parts.ts` (CV3-09b1): the kitchen generators and the storage generators both import from here.
 */
import {
  AUTO_SINGLE_DOOR_MAX,
  DOOR_LEAF,
  EDGE_GAP,
  FRONT_GAP,
  FRONT_MAX_H,
  FRONT_MIN_H,
  FRONT_T,
  GLASS_FRAME_W,
  GLASS_T,
  GOLA_H,
  HANDLE_BAR,
  HANDLE_INSET,
  HANDLE_KNOB,
  HANDLE_OVERHANG_MAX,
  RAIL_W,
  SHELF_PITCH_MIN,
  SHELF_SETBACK,
  TOP_SMALL_DRAWER_PITCH,
  type HandleStyle,
  type MaterialSlot,
} from './constants';
import { PART_LENGTH_AXIS, PART_UNITS_PER_METRE, PART_WIDTH_AXIS, type CarcassInput, type CarcassIssue, type CarcassIssueReason, type Part, type PartAxis, type PartEdges, type PartRole } from './partFormat';
import { type CarcassOptions } from './options';

export const AXIS_INDEX: Readonly<Record<PartAxis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };
export type V3 = [number, number, number];

export const units = (metres: number) => Math.round(metres * PART_UNITS_PER_METRE);
export const evenUnits = (metres: number) => 2 * Math.round((metres * PART_UNITS_PER_METRE) / 2);

export const FRONT_EDGE: PartEdges = { lengthA: true };
export const ALL_EDGES: PartEdges = { lengthA: true, lengthB: true, widthA: true, widthB: true };
export const END_EDGES: PartEdges = { lengthA: true, widthA: true };

/** The module in units, with its zones. */
export interface Frame {
  W: number;
  H: number;
  D: number;
  xL: number;
  xR: number;
  zB: number;
  zF: number;
  /** Carcass front (= zF − front thickness − front gap). */
  zC: number;
  pT: number;
  bT: number;
  P: number;
  K: number;
  R: number;
  /** Wall-unit bottom above the floor: the split line of tall fronts (review 2). */
  WB: number;
  fT: number;
  eg: number;
  handle: HandleStyle;
  inRun: boolean;
  frontPanel: boolean;
}

export class Builder {
  readonly carcass: Part[] = [];
  readonly fronts: Part[] = [];
  readonly hardware: Part[] = [];
  readonly issues: CarcassIssue[] = [];

  /** Panels must stay inside the envelope; hardware may stand proud of its front by `HANDLE_OVERHANG_MAX` (review 9). */
  constructor(
    private readonly envMin: V3,
    private readonly envMax: V3,
  ) {}

  issue(reason: CarcassIssueReason, part?: string): void {
    if (!this.issues.some((i) => i.reason === reason && i.part === part)) this.issues.push(part === undefined ? { reason } : { reason, part });
  }

  /** A box from integer `min`/`max` corners; an odd extent loses its last unit to the gap on the high side. */
  box(
    list: Part[],
    key: string,
    role: PartRole,
    slot: MaterialSlot,
    min: V3,
    max: V3,
    thicknessAxis: PartAxis,
    grainAlongLength: boolean | null,
    edges?: PartEdges,
    kind: Part['kind'] = 'PANEL',
  ): void {
    const hi = max.map((v, i) => ((v - min[i]!) % 2 ? v - 1 : v)) as V3;
    const ext = hi.map((v, i) => v - min[i]!) as V3;
    const overhang = kind === 'HARDWARE' ? units(HANDLE_OVERHANG_MAX) : 0;
    if (ext.some((e) => e <= 0) || min.some((v, i) => v < this.envMin[i]!) || hi.some((v, i) => v > this.envMax[i]! + (i === 2 ? overhang : 0))) {
      this.issue('envelope', key);
      return;
    }
    const size: [number, number, number] = [
      ext[AXIS_INDEX[PART_LENGTH_AXIS[thicknessAxis]]],
      ext[AXIS_INDEX[PART_WIDTH_AXIS[thicknessAxis]]],
      ext[AXIS_INDEX[thicknessAxis]],
    ];
    list.push({
      key,
      role,
      kind,
      visible: true,
      sizeMm: size,
      thicknessAxis,
      positionMm: [(min[0] + hi[0]) / 2, (min[1] + hi[1]) / 2, (min[2] + hi[2]) / 2],
      slot,
      grainAlongLength,
      ...(edges ? { edges } : {}),
    });
  }
}

export function frameOf(input: CarcassInput): Frame {
  const W = evenUnits(input.width);
  const H = evenUnits(input.height);
  const D = evenUnits(input.depth);
  const fT = evenUnits(FRONT_T);
  // Line constants are exact even units here: `carcassLayout` refuses a line that is not (`lineCarcassIssues`).
  return {
    W,
    H,
    D,
    xL: -W / 2,
    xR: W / 2,
    zB: -D / 2,
    zF: D / 2,
    zC: D / 2 - fT - evenUnits(FRONT_GAP),
    pT: evenUnits(input.line.panelT),
    bT: evenUnits(input.line.backT),
    P: evenUnits(input.line.plinthH),
    K: evenUnits(input.line.worktopT),
    R: evenUnits(input.line.toeRecess),
    WB: evenUnits(input.line.wallUnitBottom),
    fT,
    eg: units(EDGE_GAP),
    handle: input.handle,
    frontPanel: input.frontPanel === true,
    inRun: input.inRun,
  };
}

// ───────────────────────────── layout helpers ─────────────────────────────

/**
 * Fronts between `lo` and `hi`: a gap at both ends and between. `sizes[i]` fixes a front's size; `null` shares the rest
 * equally and the last `null` takes the remainder, so fronts and gaps add up to the span exactly.
 */
export function cells(lo: number, hi: number, gap: number, sizes: readonly (number | null)[]): [number, number][] {
  const avail = hi - lo - (sizes.length + 1) * gap;
  const fixed = sizes.reduce<number>((sum, s) => sum + (s ?? 0), 0);
  const free = sizes.filter((s) => s === null).length;
  const rest = avail - fixed;
  const share = free ? Math.floor(rest / free) : 0;
  const last = sizes.lastIndexOf(null);
  let at = lo + gap;
  return sizes.map((s, i) => {
    const size = s ?? (i === last ? rest - share * (free - 1) : share);
    const range: [number, number] = [at, at + size];
    at += size + gap;
    return range;
  });
}

/** One front between `lo` and `hi` with a gap at both ends. */
export const single = (lo: number, hi: number, gap: number): [number, number] => cells(lo, hi, gap, [null])[0]!;

/** Fronts cut at `cuts` (ascending, strictly inside): each cut's gap is shared (low side floor, high side ceil). */
export function stacked(lo: number, cuts: readonly number[], hi: number, gap: number): [number, number][] {
  const edges = [lo, ...cuts, hi];
  return edges.slice(0, -1).map((a, i) => [a + (i === 0 ? gap : Math.ceil(gap / 2)), edges[i + 1]! - (i === cuts.length ? gap : Math.floor(gap / 2))]);
}

export const equal = (n: number) => Array.from({ length: n }, () => null);

export function checkDoorPitch(b: Builder, key: string, pitch: number): void {
  if (pitch < units(DOOR_LEAF.min) - 1e-9 || pitch > units(DOOR_LEAF.max) + 1e-9) b.issue('door-width', key);
}

/** A front between `FRONT_MIN_H` and `FRONT_MAX_H` high. */
export function checkFrontHeight(b: Builder, key: string, [y0, y1]: [number, number], reason: 'front-height' | 'drawer-height'): void {
  if (y1 - y0 < units(FRONT_MIN_H) || y1 - y0 > units(FRONT_MAX_H)) b.issue(reason, key);
}

export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}

/**
 * Sides, bottom, top (a panel, base rails, or only the back rail over an oven niche) and an optional back. With gola
 * above lowered fronts the front rail is left out: the gola profile takes its place (review 12).
 */
export function carcassBox(b: Builder, f: Frame, c: Box, top: 'panel' | 'rails' | 'back-rail', back: boolean, golaTop = false): void {
  const { pT, bT } = f;
  const zb = back ? c.z0 + bT : c.z0;
  const rail = evenUnits(RAIL_W);
  b.box(b.carcass, 'side-l', 'SIDE', 'carcass', [c.x0, c.y0, c.z0], [c.x0 + pT, c.y1, c.z1], 'x', true, FRONT_EDGE);
  b.box(b.carcass, 'side-r', 'SIDE', 'carcass', [c.x1 - pT, c.y0, c.z0], [c.x1, c.y1, c.z1], 'x', true, FRONT_EDGE);
  b.box(b.carcass, 'bottom', 'BOTTOM', 'carcass', [c.x0 + pT, c.y0, zb], [c.x1 - pT, c.y0 + pT, c.z1], 'y', true, FRONT_EDGE);
  if (top === 'panel') b.box(b.carcass, 'top', 'TOP', 'carcass', [c.x0 + pT, c.y1 - pT, zb], [c.x1 - pT, c.y1, c.z1], 'y', true, FRONT_EDGE);
  else {
    if (top === 'rails' && !golaTop)
      b.box(b.carcass, 'rail-front', 'RAIL', 'carcass', [c.x0 + pT, c.y1 - pT, c.z1 - rail], [c.x1 - pT, c.y1, c.z1], 'y', true, FRONT_EDGE);
    b.box(b.carcass, 'rail-back', 'RAIL', 'carcass', [c.x0 + pT, c.y1 - pT, zb], [c.x1 - pT, c.y1, zb + rail], 'y', true);
  }
  if (back) b.box(b.carcass, 'back', 'BACK', 'carcass', [c.x0 + pT, c.y0, c.z0], [c.x1 - pT, c.y1, c.z0 + bT], 'z', null);
}

/** `n` shelves with equal clear pitch between `lo` (top of the bottom) and `hi` (underside of the top); last pitch takes the rest. */
export function shelves(b: Builder, f: Frame, n: number, c: Box, lo: number, hi: number): void {
  if (n <= 0) return;
  const clear = hi - lo - n * f.pT;
  const pitch = Math.floor(clear / (n + 1));
  if (Math.min(pitch, clear - pitch * n) < units(SHELF_PITCH_MIN)) b.issue('shelf-pitch');
  let y = lo;
  for (let i = 1; i <= n; i++) {
    y += pitch;
    b.box(b.carcass, `shelf-${i}`, 'SHELF', 'carcass', [c.x0 + f.pT, y, c.z0 + f.bT], [c.x1 - f.pT, y + f.pT, c.z1 - evenUnits(SHELF_SETBACK)], 'y', true, FRONT_EDGE);
    y += f.pT;
  }
}

export type HandlePlace = 'top' | 'bottom' | 'drawer';

/** A handle for a front on the Z plane; `hinge` (doors) puts it on the opposite edge. Gola draws no handle. */
export function handleFor(b: Builder, f: Frame, key: string, [x0, x1]: [number, number], [y0, y1]: [number, number], place: HandlePlace, hinge: 'L' | 'R'): void {
  if (f.handle === 'gola') return;
  const inset = units(HANDLE_INSET);
  const z: [number, number] = [f.zF, f.zF + evenUnits(HANDLE_BAR.projection)];
  const knob = f.handle === 'knob';
  const len = knob ? evenUnits(HANDLE_KNOB) : evenUnits(HANDLE_BAR.length);
  const thick = knob ? evenUnits(HANDLE_KNOB) : evenUnits(HANDLE_BAR.width);
  // A bar projects HANDLE_BAR.projection; a knob is a cube of its own side.
  const add = (min: [number, number], max: [number, number]) =>
    b.box(b.hardware, key, 'HANDLE', 'handle', [min[0], min[1], z[0]], [max[0], max[1], knob ? z[0] + len : z[1]], 'z', null, undefined, 'HARDWARE');
  // A door too low for an upright bar takes it across, like a drawer front.
  if (place === 'drawer' || (!knob && y1 - y0 < len + 2 * inset)) {
    const xc = Math.round((x0 + x1) / 2);
    const yc = Math.round(y1 - Math.min(inset, (y1 - y0) / 2));
    add([xc - len / 2, yc - thick / 2], [xc + len / 2, yc + thick / 2]);
    return;
  }
  const xs: [number, number] = hinge === 'L' ? [x1 - inset - thick, x1 - inset] : [x0 + inset, x0 + inset + thick];
  let ys: [number, number];
  if (y1 - y0 < len + 2 * inset) {
    const yc = Math.round((y0 + y1) / 2);
    ys = [yc - len / 2, yc + len / 2];
  } else ys = place === 'top' ? [y1 - inset - len, y1 - inset] : [y0 + inset, y0 + inset + len];
  add([xs[0], ys[0]], [xs[1], ys[1]]);
}

/**
 * Gola grip profile (hardware, handle slot) recessed behind the fronts at `[yTop − GOLA_H, yTop]`: the L profile under
 * the worktop, or a C profile between stacked fronts (review 12).
 */
export function golaProfile(b: Builder, f: Frame, key: string, x0: number, x1: number, yTop: number, z1 = f.zC): void {
  b.box(b.hardware, key, 'RAIL', 'handle', [x0 + f.pT, yTop - evenUnits(GOLA_H), z1 - evenUnits(0.02)], [x1 - f.pT, yTop, z1], 'y', null, undefined, 'HARDWARE');
}

export const golaDrop = (f: Frame) => (f.handle === 'gola' ? evenUnits(GOLA_H) : 0);

/**
 * Doors side by side on the Z plane over `xs` and the (already gapped) front range `ys`: plain or glass (frame plus pane),
 * each with a handle. Keys and handles are numbered from `first` (rows continue the numbering). Returns the door count.
 */
export function doors(
  b: Builder,
  f: Frame,
  o: CarcassOptions,
  [x0, x1]: [number, number],
  ys: [number, number],
  place: HandlePlace,
  { glass = false, count, first = 1 }: { glass?: boolean; count?: number; first?: number } = {},
): number {
  const n = count ?? o.doors ?? (x1 - x0 <= units(AUTO_SINGLE_DOOR_MAX) ? 1 : 2);
  if (n <= 0) return 0;
  const columns = cells(x0, x1, f.eg, equal(n));
  const zf: [number, number] = [f.zF - f.fT, f.zF];
  const fw = evenUnits(GLASS_FRAME_W);
  columns.forEach((xs, i) => {
    const key = `door-${first + i}`;
    checkDoorPitch(b, key, (x1 - x0) / n);
    checkFrontHeight(b, key, ys, 'front-height');
    if (glass) {
      b.box(b.fronts, `${key}-stile-l`, 'DOOR', 'front', [xs[0], ys[0], zf[0]], [xs[0] + fw, ys[1], zf[1]], 'z', true, ALL_EDGES);
      b.box(b.fronts, `${key}-stile-r`, 'DOOR', 'front', [xs[1] - fw, ys[0], zf[0]], [xs[1], ys[1], zf[1]], 'z', true, ALL_EDGES);
      b.box(b.fronts, `${key}-rail-b`, 'DOOR', 'front', [xs[0] + fw, ys[0], zf[0]], [xs[1] - fw, ys[0] + fw, zf[1]], 'z', false, ALL_EDGES);
      b.box(b.fronts, `${key}-rail-t`, 'DOOR', 'front', [xs[0] + fw, ys[1] - fw, zf[0]], [xs[1] - fw, ys[1], zf[1]], 'z', false, ALL_EDGES);
      const mid = f.zF - f.fT / 2;
      const gt = evenUnits(GLASS_T);
      b.box(b.fronts, `${key}-glass`, 'GLASS_PANE', 'glass', [xs[0] + fw, ys[0] + fw, mid - gt / 2], [xs[1] - fw, ys[1] - fw, mid + gt / 2], 'z', null);
    } else b.box(b.fronts, key, 'DOOR', 'front', [xs[0], ys[0], zf[0]], [xs[1], ys[1], zf[1]], 'z', true, ALL_EDGES);
    const hinge = n === 1 ? o.hinge : i === 0 ? 'L' : 'R';
    handleFor(b, f, `handle-${first + i}`, xs, ys, place, hinge);
  });
  return n;
}

/**
 * Drawer fronts stacked bottom→top over `[x0, x1] × [y0, y1]`, each with a handle. With `gola`, every front gives
 * `GOLA_H` at its top to a grip profile behind it (`gola-<i>`).
 */
export function drawers(
  b: Builder,
  f: Frame,
  n: number,
  splitMode: CarcassOptions['drawerSplit'],
  [x0, x1]: [number, number],
  [y0, y1]: [number, number],
  gola: boolean,
): void {
  if (n <= 0) {
    b.issue('drawer-height');
    return;
  }
  const sizes = splitMode === 'top-small' && n > 1 ? [...equal(n - 1), units(TOP_SMALL_DRAWER_PITCH) - f.eg] : equal(n);
  const xs = single(x0, x1, f.eg);
  cells(y0, y1, f.eg, sizes).forEach(([lo, hi], i) => {
    const key = `drawer-${i + 1}`;
    const ys: [number, number] = [lo, gola ? hi - evenUnits(GOLA_H) : hi];
    checkFrontHeight(b, key, ys, 'drawer-height');
    b.box(b.fronts, key, 'DRAWER_FRONT', 'front', [xs[0], ys[0], f.zF - f.fT], [xs[1], ys[1], f.zF], 'z', true, ALL_EDGES);
    if (gola) golaProfile(b, f, `gola-${i + 1}`, x0, x1, hi);
    handleFor(b, f, `handle-${i + 1}`, xs, ys, 'drawer', 'L');
  });
}

/** A front strip with a return behind it (FILLER, WALL panelOnly): the strip faces the run, the return reaches the back. */
export function fillerStrip(b: Builder, f: Frame, y0: number, y1: number): void {
  b.box(b.carcass, 'filler-return', 'FILLER', 'carcass', [f.xL, y0, f.zB], [f.xL + Math.min(f.pT, f.W), y1, f.zF - f.fT], 'x', true, FRONT_EDGE);
  b.box(b.fronts, 'filler-front', 'FILLER', 'front', [f.xL, y0, f.zF - f.fT], [f.xR, y1, f.zF], 'z', true, ALL_EDGES);
}

/** A standalone floor module draws its own plinth (toe recess from the front) and, for the base family, a worktop-thickness top. */
export function standalone(b: Builder, f: Frame, worktop: boolean): void {
  if (f.inRun) return;
  b.box(b.carcass, 'plinth', 'PLINTH', 'carcass', [f.xL, 0, f.zF - f.R - f.pT], [f.xR, f.P, f.zF - f.R], 'z', false);
  if (worktop) b.box(b.carcass, 'worktop', 'WORKTOP_STUB', 'carcass', [f.xL, f.H - f.K, f.zB], [f.xR, f.H, f.zF], 'y', true, FRONT_EDGE);
}


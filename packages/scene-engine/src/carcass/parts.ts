/**
 * CV3-02a §3–§4 — the Part list of a configured module: pure, deterministic, integer 0.1 mm geometry that is the single
 * source for the mesh (02b), the feasibility check (§5) and later cut lists (CV3-10). No three.js.
 *
 * Frame: module-local, origin at the bottom centre of the envelope (the floor for floor modules, the wall-unit bottom
 * for wall modules), +Y up, +Z to the front. The envelope (`width × height × depth`) is the placement box:
 * - Floor BASE family (and FILLER / END_PANEL up to `FLOOR_TALL_MIN_HEIGHT`): plinth zone `[0, plinthH]`, carcass,
 *   worktop zone `[height − worktopT, height]`. TALL family (and taller FILLER / END_PANEL): plinth zone, carcass to the
 *   top. The zones are always reserved; `inRun` only decides who draws plinth and worktop (the module when standalone,
 *   the run in 04).
 * - WALL family: envelope = carcass box.
 * - Depth: carcass depth + `FRONT_T` + `FRONT_GAP`. Handles stand proud of the front (hardware, outside the envelope).
 * - Corner modules: `width` is leg A (along X, its back at −Z), `depth` is leg B (along Z, its back at −X); each leg's
 *   envelope depth is `BASE_LEG_DEPTH` / `WALL_LEG_DEPTH`.
 *
 * Fronts (review 2): no door or drawer front is taller than `FRONT_MAX_H`; tall doors stack in two rows split at the
 * line's `wallUnitBottom`. Every Part stays inside the envelope (handles excepted, up to `HANDLE_OVERHANG_MAX` in front).
 *
 * Units and exactness: envelope sizes and line constants are rounded to even 0.1 mm units, every Part size is even and
 * every centre an integer. Fronts that divide a span give the remainder to the last one; an odd 0.1 mm left over goes
 * to the gap on the high side, so fronts and gaps always sum to the span exactly.
 *
 * Part axes: `sizeMm` is `[length, width, thickness]` along fixed module axes per `thicknessAxis` (`PART_LENGTH_AXIS`,
 * `PART_WIDTH_AXIS`): thickness X → length Y, width Z; thickness Y → length X, width Z; thickness Z → length Y, width X.
 * `grainAlongLength` says whether the grain runs along that length. Edges name the panel's own edges: `lengthA`/`lengthB`
 * run along the length at the high/low end of the width axis, `widthA`/`widthB` run along the width at the high/low end
 * of the length axis.
 */
import { type ConfigModuleType, type SlotKind } from '@keyif/scene-schema';
import {
  APPLIANCE_NICHE_MIN_W,
  AUTO_SINGLE_DOOR_MAX,
  BASE_LEG_DEPTH,
  BLIND_PART_W,
  DISHWASHER_NICHE_MIN,
  DOOR_LEAF,
  EDGE_GAP,
  FLOOR_TALL_MIN_HEIGHT,
  FRIDGE_NICHE_H,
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
  OVEN_NICHE_H,
  RAIL_W,
  SHELF_PITCH_MIN,
  SHELF_SETBACK,
  TALL_OVEN_BELOW,
  TOP_SMALL_DRAWER_PITCH,
  WALL_LEG_DEPTH,
  lineCarcassIssues,
  type HandleStyle,
  type LineCarcass,
  type MaterialSlot,
} from './constants';
import { carcassOptionsOf, carcassVariantOf, type CarcassOptions, type CarcassVariant } from './options';

export type PartRole =
  | 'SIDE'
  | 'BOTTOM'
  | 'TOP'
  | 'RAIL'
  | 'BACK'
  | 'SHELF'
  | 'DIVIDER'
  | 'PLINTH'
  | 'WORKTOP_STUB'
  | 'DOOR'
  | 'DRAWER_FRONT'
  | 'GLASS_PANE'
  | 'FILLER'
  | 'END_PANEL'
  | 'HANDLE';

export type PartAxis = 'x' | 'y' | 'z';

export interface PartEdges {
  lengthA?: boolean;
  lengthB?: boolean;
  widthA?: boolean;
  widthB?: boolean;
}

export interface Part {
  /** Stable; order: carcass parts, then fronts left→right and bottom→top, then hardware. Never depends on width. */
  key: string;
  role: PartRole;
  /** Handles and gola rails are hardware (not in the cut list, not in the envelope). */
  kind: 'PANEL' | 'HARDWARE';
  /** Reserved: invisible parts (drawer boxes) come later; 02a emits none. */
  visible: boolean;
  /** [length, width, thickness], integers in 0.1 mm units (all even). */
  sizeMm: [number, number, number];
  thicknessAxis: PartAxis;
  /** Centre, integers in 0.1 mm units. */
  positionMm: [number, number, number];
  slot: MaterialSlot;
  /** null = no grain. */
  grainAlongLength: boolean | null;
  /** Edge banding; only banded edges are listed. */
  edges?: PartEdges;
}

/** The module axis of a Part's length and width for each thickness axis. */
export const PART_LENGTH_AXIS: Readonly<Record<PartAxis, PartAxis>> = { x: 'y', y: 'x', z: 'y' };
export const PART_WIDTH_AXIS: Readonly<Record<PartAxis, PartAxis>> = { x: 'z', y: 'z', z: 'x' };

/** 0.1 mm units per metre. */
export const PART_UNITS_PER_METRE = 10_000;

export type CarcassIssueReason =
  | 'unsupported'
  | 'carcass-defaults'
  | 'envelope'
  | 'door-width'
  | 'front-height'
  | 'drawer-height'
  | 'shelf-pitch'
  | 'niche'
  | 'panel-only';

/** Why a configuration cannot be built; `part` names the Part (or would-be Part) when there is one. */
export interface CarcassIssue {
  reason: CarcassIssueReason;
  part?: string;
}

export interface CarcassInput {
  moduleType: ConfigModuleType;
  /** The template revision's first slot kind (chooses the generator with the module type). */
  firstSlotKind?: SlotKind;
  /** Envelope in metres. */
  width: number;
  height: number;
  depth: number;
  /** The resolved config options (declared defaults filled in). */
  options: Readonly<Record<string, string | number | boolean>>;
  line: LineCarcass;
  handle: HandleStyle;
  /** In a kitchen run, the run draws plinth and worktop (04). */
  inRun: boolean;
  /** D13/R12: an END_PANEL drawn in the front finish (its revision offers `frontFinish`); else the carcass. */
  frontPanel?: boolean;
}

export interface CarcassLayout {
  variant: CarcassVariant | null;
  parts: Part[];
  issues: CarcassIssue[];
}

const AXIS_INDEX: Readonly<Record<PartAxis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };
type V3 = [number, number, number];

const units = (metres: number) => Math.round(metres * PART_UNITS_PER_METRE);
const evenUnits = (metres: number) => 2 * Math.round((metres * PART_UNITS_PER_METRE) / 2);

const FRONT_EDGE: PartEdges = { lengthA: true };
const ALL_EDGES: PartEdges = { lengthA: true, lengthB: true, widthA: true, widthB: true };
const END_EDGES: PartEdges = { lengthA: true, widthA: true };

/** The module in units, with its zones. */
interface Frame {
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

class Builder {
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

function frameOf(input: CarcassInput): Frame {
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
function cells(lo: number, hi: number, gap: number, sizes: readonly (number | null)[]): [number, number][] {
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
const single = (lo: number, hi: number, gap: number): [number, number] => cells(lo, hi, gap, [null])[0]!;

/** Fronts cut at `cuts` (ascending, strictly inside): each cut's gap is shared (low side floor, high side ceil). */
function stacked(lo: number, cuts: readonly number[], hi: number, gap: number): [number, number][] {
  const edges = [lo, ...cuts, hi];
  return edges.slice(0, -1).map((a, i) => [a + (i === 0 ? gap : Math.ceil(gap / 2)), edges[i + 1]! - (i === cuts.length ? gap : Math.floor(gap / 2))]);
}

const equal = (n: number) => Array.from({ length: n }, () => null);

function checkDoorPitch(b: Builder, key: string, pitch: number): void {
  if (pitch < units(DOOR_LEAF.min) - 1e-9 || pitch > units(DOOR_LEAF.max) + 1e-9) b.issue('door-width', key);
}

/** A front between `FRONT_MIN_H` and `FRONT_MAX_H` high. */
function checkFrontHeight(b: Builder, key: string, [y0, y1]: [number, number], reason: 'front-height' | 'drawer-height'): void {
  if (y1 - y0 < units(FRONT_MIN_H) || y1 - y0 > units(FRONT_MAX_H)) b.issue(reason, key);
}

interface Box {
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
function carcassBox(b: Builder, f: Frame, c: Box, top: 'panel' | 'rails' | 'back-rail', back: boolean, golaTop = false): void {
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
function shelves(b: Builder, f: Frame, n: number, c: Box, lo: number, hi: number): void {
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

type HandlePlace = 'top' | 'bottom' | 'drawer';

/** A handle for a front on the Z plane; `hinge` (doors) puts it on the opposite edge. Gola draws no handle. */
function handleFor(b: Builder, f: Frame, key: string, [x0, x1]: [number, number], [y0, y1]: [number, number], place: HandlePlace, hinge: 'L' | 'R'): void {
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
function golaProfile(b: Builder, f: Frame, key: string, x0: number, x1: number, yTop: number, z1 = f.zC): void {
  b.box(b.hardware, key, 'RAIL', 'handle', [x0 + f.pT, yTop - evenUnits(GOLA_H), z1 - evenUnits(0.02)], [x1 - f.pT, yTop, z1], 'y', null, undefined, 'HARDWARE');
}

const golaDrop = (f: Frame) => (f.handle === 'gola' ? evenUnits(GOLA_H) : 0);

/**
 * Doors side by side on the Z plane over `xs` and the (already gapped) front range `ys`: plain or glass (frame plus pane),
 * each with a handle. Keys and handles are numbered from `first` (rows continue the numbering). Returns the door count.
 */
function doors(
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
function drawers(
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

/** A standalone floor module draws its own plinth (toe recess from the front) and, for the base family, a worktop-thickness top. */
function standalone(b: Builder, f: Frame, worktop: boolean): void {
  if (f.inRun) return;
  b.box(b.carcass, 'plinth', 'PLINTH', 'carcass', [f.xL, 0, f.zF - f.R - f.pT], [f.xR, f.P, f.zF - f.R], 'z', false);
  if (worktop) b.box(b.carcass, 'worktop', 'WORKTOP_STUB', 'carcass', [f.xL, f.H - f.K, f.zB], [f.xR, f.H, f.zF], 'y', true, FRONT_EDGE);
}

// ───────────────────────────── generators ─────────────────────────────

type Generator = (b: Builder, f: Frame, o: CarcassOptions) => void;

const baseBox = (f: Frame): Box => ({ x0: f.xL, x1: f.xR, y0: f.P, y1: f.H - f.K, z0: f.zB, z1: f.zC });
const tallBox = (f: Frame): Box => ({ x0: f.xL, x1: f.xR, y0: f.P, y1: f.H, z0: f.zB, z1: f.zC });
const wallBox = (f: Frame): Box => ({ x0: f.xL, x1: f.xR, y0: 0, y1: f.H, z0: f.zB, z1: f.zC });
const gola = (f: Frame) => f.handle === 'gola';

/** Base doors (and the sink base): the doors stop `GOLA_H` lower under a gola profile. */
function baseDoors(b: Builder, f: Frame, o: CarcassOptions, c: Box): void {
  const n = doors(b, f, o, [f.xL, f.xR], single(c.y0, c.y1 - golaDrop(f), f.eg), 'top');
  if (n && gola(f)) golaProfile(b, f, 'gola-rail', f.xL, f.xR, c.y1);
}

const base: Generator = (b, f, o) => {
  const c = baseBox(f);
  carcassBox(b, f, c, 'rails', true, gola(f) && (o.doors ?? 1) > 0);
  shelves(b, f, o.shelves, c, c.y0 + f.pT, c.y1 - f.pT);
  baseDoors(b, f, o, c);
  standalone(b, f, true);
};

const baseSink: Generator = (b, f, o) => {
  const c = baseBox(f);
  carcassBox(b, f, c, 'rails', false, gola(f) && (o.doors ?? 1) > 0);
  baseDoors(b, f, o, c);
  standalone(b, f, true);
};

const baseDrawer: Generator = (b, f, o) => {
  const c = baseBox(f);
  carcassBox(b, f, c, 'rails', true, gola(f));
  drawers(b, f, o.drawers ?? 3, o.drawerSplit, [f.xL, f.xR], [c.y0, c.y1], gola(f));
  standalone(b, f, true);
};

/**
 * BASE + OVEN_UNDER: an open oven niche under the worktop over an optional drawer (a fixed front without one). The front
 * ends one gap under the oven shelf top, so it covers the shelf edge (review 7); with gola the drawer opens push-to-open.
 */
const baseOven: Generator = (b, f, o) => {
  const c = baseBox(f);
  carcassBox(b, f, c, 'back-rail', true);
  const shelfTop = c.y1 - evenUnits(OVEN_NICHE_H);
  if (c.x1 - c.x0 - 2 * f.pT < units(APPLIANCE_NICHE_MIN_W) || shelfTop - f.pT <= c.y0 + f.pT) b.issue('niche');
  b.box(b.carcass, 'shelf-oven', 'SHELF', 'carcass', [c.x0 + f.pT, shelfTop - f.pT, c.z0 + f.bT], [c.x1 - f.pT, shelfTop, c.z1], 'y', true, FRONT_EDGE);
  const n = o.drawers ?? 0;
  if (n > 0) drawers(b, f, n, 'equal', [f.xL, f.xR], [c.y0, shelfTop], false);
  else {
    const xs = single(f.xL, f.xR, f.eg);
    const ys = single(c.y0, shelfTop, f.eg);
    b.box(b.fronts, 'front-fixed', 'FILLER', 'front', [xs[0], ys[0], f.zF - f.fT], [xs[1], ys[1], f.zF], 'z', true, ALL_EDGES);
  }
  standalone(b, f, true);
};

/** BASE + DISHWASHER: one full integrated front over an open, carcass-less niche; plinth zone reserved. */
const baseDishwasher: Generator = (b, f) => {
  const top = f.H - f.K;
  if (f.W < units(DISHWASHER_NICHE_MIN.width) || top < units(DISHWASHER_NICHE_MIN.height)) b.issue('niche');
  const xs = single(f.xL, f.xR, f.eg);
  const ys = single(f.P, top - golaDrop(f), f.eg);
  checkDoorPitch(b, 'door-1', f.W);
  checkFrontHeight(b, 'door-1', ys, 'front-height');
  b.box(b.fronts, 'door-1', 'DOOR', 'front', [xs[0], ys[0], f.zF - f.fT], [xs[1], ys[1], f.zF], 'z', true, ALL_EDGES);
  handleFor(b, f, 'handle-1', xs, ys, 'drawer', 'L');
  if (gola(f)) golaProfile(b, f, 'gola-rail', f.xL, f.xR, top);
  standalone(b, f, true);
};

/**
 * L corner: an L carcass along both walls (backs at −Z and −X) with a bi-fold door pair on the inner faces. Door A laps
 * over door B's edge as a real bi-fold pair does, so no slot shows at the inner corner (review 6).
 */
function cornerL(b: Builder, f: Frame, legDepth: number, y0: number, y1: number, place: HandlePlace, golaTop: boolean): void {
  const Le = evenUnits(legDepth);
  const Dc = Le - f.fT - evenUnits(FRONT_GAP);
  const { xL, xR, zB, zF, pT, bT } = f;
  // The B-leg horizontals run along Z: their visible front edge is `widthA`, and their grain runs along Z (the width).
  const B_EDGE: PartEdges = { widthA: true };
  if (f.W <= Le || f.D <= Le) b.issue('envelope');
  b.box(b.carcass, 'side-a', 'SIDE', 'carcass', [xR - pT, y0, zB], [xR, y1, zB + Dc], 'x', true, FRONT_EDGE);
  b.box(b.carcass, 'side-b', 'SIDE', 'carcass', [xL, y0, zF - pT], [xL + Dc, y1, zF], 'z', true, FRONT_EDGE);
  b.box(b.carcass, 'bottom-a', 'BOTTOM', 'carcass', [xL + bT, y0, zB + bT], [xR - pT, y0 + pT, zB + Dc], 'y', true, FRONT_EDGE);
  b.box(b.carcass, 'bottom-b', 'BOTTOM', 'carcass', [xL + bT, y0, zB + Dc], [xL + Dc, y0 + pT, zF - pT], 'y', false, B_EDGE);
  b.box(b.carcass, 'top-a', 'TOP', 'carcass', [xL + bT, y1 - pT, zB + bT], [xR - pT, y1, zB + Dc], 'y', true, FRONT_EDGE);
  b.box(b.carcass, 'top-b', 'TOP', 'carcass', [xL + bT, y1 - pT, zB + Dc], [xL + Dc, y1, zF - pT], 'y', false, B_EDGE);
  b.box(b.carcass, 'back-a', 'BACK', 'carcass', [xL, y0, zB], [xR - pT, y1, zB + bT], 'z', null);
  b.box(b.carcass, 'back-b', 'BACK', 'carcass', [xL, y0, zB + bT], [xL + bT, y1, zF - pT], 'x', null);
  const ys = single(y0, y1 - (golaTop ? golaDrop(f) : 0), f.eg);
  const xa = single(xL + Le - f.fT, xR, f.eg);
  const zb = single(zB + Le, zF, f.eg);
  checkDoorPitch(b, 'door-a', f.W - Le);
  checkDoorPitch(b, 'door-b', f.D - Le);
  checkFrontHeight(b, 'door-a', ys, 'front-height');
  b.box(b.fronts, 'door-a', 'DOOR', 'front', [xa[0], ys[0], zB + Le - f.fT], [xa[1], ys[1], zB + Le], 'z', true, ALL_EDGES);
  b.box(b.fronts, 'door-b', 'DOOR', 'front', [xL + Le - f.fT, ys[0], zb[0]], [xL + Le, ys[1], zb[1]], 'x', true, ALL_EDGES);
  // The handle sits on door A's free edge, proud of its face (`handleFor` works on the envelope front, so offset Z).
  handleFor(b, { ...f, zF: zB + Le }, 'handle-1', xa, ys, place, 'L');
  if (golaTop) {
    b.box(b.hardware, 'gola-rail-a', 'RAIL', 'handle', [xL + Dc, y1 - evenUnits(GOLA_H), zB + Dc - evenUnits(0.02)], [xR - pT, y1, zB + Dc], 'y', null, undefined, 'HARDWARE');
    b.box(b.hardware, 'gola-rail-b', 'RAIL', 'handle', [xL + Dc - evenUnits(0.02), y1 - evenUnits(GOLA_H), zB + Dc], [xL + Dc, y1, zF - pT], 'y', null, undefined, 'HARDWARE');
  }
}

const baseCornerL: Generator = (b, f) => {
  cornerL(b, f, BASE_LEG_DEPTH, f.P, f.H - f.K, 'top', gola(f));
  if (f.inRun) return;
  const Le = evenUnits(BASE_LEG_DEPTH);
  const { xL, xR, zB, zF, pT, R, P, H, K } = f;
  b.box(b.carcass, 'plinth-a', 'PLINTH', 'carcass', [xL + Le - R - pT, 0, zB + Le - R - pT], [xR, P, zB + Le - R], 'z', false);
  b.box(b.carcass, 'plinth-b', 'PLINTH', 'carcass', [xL + Le - R - pT, 0, zB + Le - R], [xL + Le - R, P, zF], 'x', false);
  b.box(b.carcass, 'worktop-a', 'WORKTOP_STUB', 'carcass', [xL, H - K, zB], [xR, H, zB + Le], 'y', true, FRONT_EDGE);
  b.box(b.carcass, 'worktop-b', 'WORKTOP_STUB', 'carcass', [xL, H - K, zB + Le], [xL + Le, H, zF], 'y', false, { widthA: true });
};

/**
 * Blind corner: one carcass, a blind front panel of the run depth on `blindSide` (it runs under the perpendicular run;
 * review 8) and one door over the rest.
 */
const baseCornerBlind: Generator = (b, f, o) => {
  const c = baseBox(f);
  carcassBox(b, f, c, 'rails', true, gola(f));
  shelves(b, f, o.shelves, c, c.y0 + f.pT, c.y1 - f.pT);
  const blind = evenUnits(BLIND_PART_W);
  const cut = o.blindSide === 'L' ? f.xL + blind : f.xR - blind;
  const [left, right] = stacked(f.xL, [cut], f.xR, f.eg) as [[number, number], [number, number]];
  const [blindXs, doorXs] = o.blindSide === 'L' ? [left, right] : [right, left];
  const ys = single(c.y0, c.y1 - golaDrop(f), f.eg);
  checkDoorPitch(b, 'door-1', f.W - blind);
  checkFrontHeight(b, 'door-1', ys, 'front-height');
  const blindPart = () => b.box(b.fronts, 'blind-panel', 'FILLER', 'front', [blindXs[0], ys[0], f.zF - f.fT], [blindXs[1], ys[1], f.zF], 'z', true, ALL_EDGES);
  const door = () => b.box(b.fronts, 'door-1', 'DOOR', 'front', [doorXs[0], ys[0], f.zF - f.fT], [doorXs[1], ys[1], f.zF], 'z', true, ALL_EDGES);
  if (o.blindSide === 'L') {
    blindPart();
    door();
  } else {
    door();
    blindPart();
  }
  handleFor(b, f, 'handle-1', doorXs, ys, 'top', o.hinge);
  if (gola(f)) golaProfile(b, f, 'gola-rail', f.xL, f.xR, c.y1);
  standalone(b, f, true);
};

/** A front strip with a return behind it (FILLER, WALL panelOnly): the strip faces the run, the return reaches the back. */
function fillerStrip(b: Builder, f: Frame, y0: number, y1: number): void {
  b.box(b.carcass, 'filler-return', 'FILLER', 'carcass', [f.xL, y0, f.zB], [f.xL + Math.min(f.pT, f.W), y1, f.zF - f.fT], 'x', true, FRONT_EDGE);
  b.box(b.fronts, 'filler-front', 'FILLER', 'front', [f.xL, y0, f.zF - f.fT], [f.xR, y1, f.zF], 'z', true, ALL_EDGES);
}

const wall: Generator = (b, f, o) => {
  if (o.panelOnly) {
    if ((o.doors ?? 0) !== 0 || o.shelves > 0 || o.glass) b.issue('panel-only');
    fillerStrip(b, f, 0, f.H);
    return;
  }
  const c = wallBox(f);
  carcassBox(b, f, c, 'panel', true);
  shelves(b, f, o.shelves, c, c.y0 + f.pT, c.y1 - f.pT);
  // Wall units with gola open push-to-open: no handle part and no profile.
  doors(b, f, o, [f.xL, f.xR], single(0, f.H, f.eg), 'bottom', { glass: o.glass });
};

const wallCorner: Generator = (b, f) => cornerL(b, f, WALL_LEG_DEPTH, 0, f.H, 'bottom', false);

/**
 * TALL: two rows of doors split at the wall-unit bottom, so the door line runs on with the wall units and no front is
 * taller than `FRONT_MAX_H` (review 2); doors per row by width (or `doors`). Glass only in the upper row. With gola the
 * lower doors stop `GOLA_H` short of the split over a C profile; the upper doors open from it.
 */
const tall: Generator = (b, f, o) => {
  const c = tallBox(f);
  carcassBox(b, f, c, 'panel', true);
  shelves(b, f, o.shelves, c, c.y0 + f.pT, c.y1 - f.pT);
  if (f.WB <= c.y0 || f.WB >= c.y1) {
    b.issue('front-height');
    standalone(b, f, false);
    return;
  }
  const [lower, upper] = stacked(c.y0, [f.WB], c.y1, f.eg) as [[number, number], [number, number]];
  const n = doors(b, f, o, [f.xL, f.xR], [lower[0], lower[1] - golaDrop(f)], 'top');
  doors(b, f, o, [f.xL, f.xR], upper, 'bottom', { glass: o.glass, first: n + 1 });
  if (n && gola(f)) golaProfile(b, f, 'gola-rail', f.xL, f.xR, f.WB);
  standalone(b, f, false);
};

/** TALL_APPLIANCE + OVEN_TALL: drawers below (their fronts cover the oven shelf edge), the open oven niche, a door above. */
const tallOven: Generator = (b, f, o) => {
  const c = tallBox(f);
  carcassBox(b, f, c, 'panel', true);
  const nicheBottom = c.y0 + evenUnits(TALL_OVEN_BELOW);
  const nicheTop = nicheBottom + evenUnits(OVEN_NICHE_H);
  if (c.x1 - c.x0 - 2 * f.pT < units(APPLIANCE_NICHE_MIN_W) || nicheTop + f.pT >= c.y1 - f.pT) b.issue('niche');
  b.box(b.carcass, 'shelf-oven', 'SHELF', 'carcass', [c.x0 + f.pT, nicheBottom - f.pT, c.z0 + f.bT], [c.x1 - f.pT, nicheBottom, c.z1], 'y', true, FRONT_EDGE);
  b.box(b.carcass, 'divider', 'DIVIDER', 'carcass', [c.x0 + f.pT, nicheTop, c.z0 + f.bT], [c.x1 - f.pT, nicheTop + f.pT, c.z1], 'y', true, FRONT_EDGE);
  const n = o.drawers ?? 1;
  drawers(b, f, n, o.drawerSplit, [f.xL, f.xR], [c.y0, nicheBottom], gola(f));
  // One door above the niche (push-to-open with gola); its handle is numbered after the drawer handles.
  const xs = single(f.xL, f.xR, f.eg);
  const ys = single(nicheTop, c.y1, f.eg);
  checkDoorPitch(b, 'door-1', f.W);
  checkFrontHeight(b, 'door-1', ys, 'front-height');
  b.box(b.fronts, 'door-1', 'DOOR', 'front', [xs[0], ys[0], f.zF - f.fT], [xs[1], ys[1], f.zF], 'z', true, ALL_EDGES);
  handleFor(b, f, `handle-${Math.max(n, 0) + 1}`, xs, ys, 'bottom', o.hinge);
  standalone(b, f, false);
};

/**
 * TALL_APPLIANCE + FRIDGE_INT: a carcass around the integrated fridge niche with three fronts: the freezer below the
 * split at `fridgeSplit` mm from the floor, the fridge up to the niche divider, and a storage door above (review 3). The
 * split must lie inside the niche with room for both fronts (`niche`).
 */
const tallFridge: Generator = (b, f, o) => {
  const c = tallBox(f);
  carcassBox(b, f, c, 'panel', true);
  const dividerBottom = c.y0 + f.pT + evenUnits(FRIDGE_NICHE_H);
  if (c.x1 - c.x0 - 2 * f.pT < units(APPLIANCE_NICHE_MIN_W) || dividerBottom + f.pT > c.y1 - f.pT) b.issue('niche');
  b.box(b.carcass, 'divider', 'DIVIDER', 'carcass', [c.x0 + f.pT, dividerBottom, c.z0 + f.bT], [c.x1 - f.pT, dividerBottom + f.pT, c.z1], 'y', true, FRONT_EDGE);
  const cut = Math.round(o.fridgeSplit * 10);
  if (cut < c.y0 + units(FRONT_MIN_H) || cut > dividerBottom - units(FRONT_MIN_H) || dividerBottom >= c.y1) {
    b.issue('niche');
    standalone(b, f, false);
    return;
  }
  const xs = single(f.xL, f.xR, f.eg);
  const [freezer, fridge, top] = stacked(c.y0, [cut, dividerBottom], c.y1, f.eg) as [[number, number], [number, number], [number, number]];
  const fronts: [string, [number, number], HandlePlace][] = [
    ['door-1', [freezer[0], freezer[1] - golaDrop(f)], 'top'],
    ['door-2', fridge, 'bottom'],
    ['door-3', top, 'bottom'],
  ];
  fronts.forEach(([key, ys, place], i) => {
    checkDoorPitch(b, key, f.W);
    checkFrontHeight(b, key, ys, 'front-height');
    b.box(b.fronts, key, 'DOOR', 'front', [xs[0], ys[0], f.zF - f.fT], [xs[1], ys[1], f.zF], 'z', true, ALL_EDGES);
    handleFor(b, f, `handle-${i + 1}`, xs, ys, place, o.hinge);
  });
  if (gola(f)) golaProfile(b, f, 'gola-rail', f.xL, f.xR, cut);
  standalone(b, f, false);
};

/** Floor filler: tall above `FLOOR_TALL_MIN_HEIGHT`, otherwise a base-run part with the worktop zone reserved. */
const filler: Generator = (b, f) => {
  const tallPart = f.H > units(FLOOR_TALL_MIN_HEIGHT);
  fillerStrip(b, f, f.P, tallPart ? f.H : f.H - f.K);
  standalone(b, f, !tallPart);
};

/** End panel: one carcass panel from the floor (it covers the plinth zone) to the worktop zone or the top. */
const endPanel: Generator = (b, f) => {
  const tallPart = f.H > units(FLOOR_TALL_MIN_HEIGHT);
  b.box(f.frontPanel ? b.fronts : b.carcass, 'end-panel', 'END_PANEL', f.frontPanel ? 'front' : 'carcass', [f.xL, 0, f.zB], [f.xR, tallPart ? f.H : f.H - f.K, f.zF], 'x', true, END_EDGES);
  if (!f.inRun && !tallPart) b.box(b.carcass, 'worktop', 'WORKTOP_STUB', 'carcass', [f.xL, f.H - f.K, f.zB], [f.xR, f.H, f.zF], 'y', true, FRONT_EDGE);
};

const GENERATORS: Readonly<Record<CarcassVariant, Generator>> = {
  base,
  'base-oven': baseOven,
  'base-dishwasher': baseDishwasher,
  'base-sink': baseSink,
  'base-drawer': baseDrawer,
  'base-corner-l': baseCornerL,
  'base-corner-blind': baseCornerBlind,
  wall,
  'wall-corner': wallCorner,
  tall,
  'tall-oven': tallOven,
  'tall-fridge': tallFridge,
  filler,
  'end-panel': endPanel,
};

/** The Part list of a module and what keeps it from being buildable (empty `issues` = feasible). */
export function carcassLayout(input: CarcassInput): CarcassLayout {
  const variant = carcassVariantOf(input.moduleType, input.firstSlotKind);
  const env = carcassEnvelope(input);
  const b = new Builder(env.min, env.max);
  if (!variant) {
    b.issue('unsupported');
    return { variant, parts: [], issues: b.issues };
  }
  // Review 9: a line value that is not exact geometry is refused, never rounded.
  if (lineCarcassIssues(input.line).length) {
    b.issue('carcass-defaults');
    return { variant, parts: [], issues: b.issues };
  }
  GENERATORS[variant](b, frameOf(input), carcassOptionsOf(input.options));
  return { variant, parts: [...b.carcass, ...b.fronts, ...b.hardware], issues: b.issues };
}

/** The Part list alone. */
export const carcassParts = (input: CarcassInput): Part[] => carcassLayout(input).parts;

/** The envelope in units with its reserved zones (§3), for checks and the run (03/04). */
export function carcassEnvelope(input: Pick<CarcassInput, 'moduleType' | 'width' | 'height' | 'depth' | 'line'>): {
  min: V3;
  max: V3;
  plinth: [number, number] | null;
  worktop: [number, number] | null;
} {
  const W = evenUnits(input.width);
  const H = evenUnits(input.height);
  const D = evenUnits(input.depth);
  const P = evenUnits(input.line.plinthH);
  const K = evenUnits(input.line.worktopT);
  const wallFamily = input.moduleType === 'WALL' || input.moduleType === 'WALL_CORNER';
  const tallFamily =
    input.moduleType === 'TALL' ||
    input.moduleType === 'TALL_APPLIANCE' ||
    ((input.moduleType === 'FILLER' || input.moduleType === 'END_PANEL') && H > units(FLOOR_TALL_MIN_HEIGHT));
  return {
    min: [-W / 2, 0, -D / 2],
    max: [W / 2, H, D / 2],
    plinth: wallFamily ? null : [0, P],
    worktop: wallFamily || tallFamily ? null : [H - K, H],
  };
}

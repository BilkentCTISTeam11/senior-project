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
import { isStorageModuleType } from '@keyif/scene-schema';
import { type CarcassVariant, carcassOptionsOf, carcassVariantOf, type CarcassOptions } from './options';
import {
  APPLIANCE_NICHE_MIN_W,
  BASE_LEG_DEPTH,
  BLIND_PART_W,
  DISHWASHER_NICHE_MIN,
  FLOOR_TALL_MIN_HEIGHT,
  FRIDGE_NICHE_H,
  FRONT_GAP,
  FRONT_MIN_H,
  GOLA_H,
  OVEN_NICHE_H,
  TALL_OVEN_BELOW,
  WALL_LEG_DEPTH,
  lineCarcassIssues,
} from './constants';
import {
  ALL_EDGES,
  Builder,
  END_EDGES,
  FRONT_EDGE,
  type Box,
  type Frame,
  type HandlePlace,
  carcassBox,
  checkDoorPitch,
  checkFrontHeight,
  doors,
  drawers,
  evenUnits,
  fillerStrip,
  frameOf,
  golaDrop,
  golaProfile,
  handleFor,
  shelves,
  single,
  stacked,
  standalone,
  units,
  type V3,
} from './builder';
import { type CarcassInput, type CarcassIssue, type Part, type PartEdges } from './partFormat';
import { cornerGenerator } from '../storage/corner';
import { slidingGenerator } from '../storage/sliding';
import { storageEndPanelGenerator, storageFillerGenerator, storageGenerator } from '../storage/parts';

export * from './partFormat';

export interface CarcassLayout {
  variant: CarcassVariant | null;
  parts: Part[];
  issues: CarcassIssue[];
}

// ───────────────────────────── generators ─────────────────────────────

type Generator = (b: Builder, f: Frame, o: CarcassOptions, input: CarcassInput) => void;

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

const GENERATORS: Readonly<Partial<Record<CarcassVariant, Generator>>> = {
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
  storage: storageGenerator,
  'storage-sliding': slidingGenerator,
  'storage-corner': cornerGenerator,
  'storage-filler': storageFillerGenerator,
  'storage-end-panel': storageEndPanelGenerator,
};

/** The Part list of a module and what keeps it from being buildable (empty `issues` = feasible). */
export function carcassLayout(input: CarcassInput): CarcassLayout {
  const variant = carcassVariantOf(input.moduleType, input.firstSlotKind);
  const env = carcassEnvelope(input);
  const b = new Builder(env.min, env.max);
  const generator = variant ? GENERATORS[variant] : undefined;
  if (!variant || !generator) {
    b.issue('unsupported');
    return { variant, parts: [], issues: b.issues };
  }
  // Review 9: a line value that is not exact geometry is refused, never rounded.
  if (lineCarcassIssues(input.line).length) {
    b.issue('carcass-defaults');
    return { variant, parts: [], issues: b.issues };
  }
  generator(b, frameOf(input), carcassOptionsOf(input.options), input);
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
  // CV3-09 §4.6: storage modules have a plinth zone and no worktop zone.
  const storage = isStorageModuleType(input.moduleType);
  const wallFamily = input.moduleType === 'WALL' || input.moduleType === 'WALL_CORNER';
  const tallFamily =
    input.moduleType === 'TALL' ||
    input.moduleType === 'TALL_APPLIANCE' ||
    ((input.moduleType === 'FILLER' || input.moduleType === 'END_PANEL') && H > units(FLOOR_TALL_MIN_HEIGHT));
  return {
    min: [-W / 2, 0, -D / 2],
    max: [W / 2, H, D / 2],
    plinth: wallFamily ? null : [0, P],
    worktop: wallFamily || tallFamily || storage ? null : [H - K, H],
  };
}

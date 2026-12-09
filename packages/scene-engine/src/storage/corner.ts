/**
 * CV3-09 §4.5 — the `storage-corner` generator (09c): the CV3-02 `cornerL` L carcass at `legDepth`, plinth to top, with the
 * resolved interior of its two bays drawn as two legs.
 *
 * Frame (as `cornerL`): `width` is leg A, along X with its back at -Z; `depth` is leg B, along Z with its back at -X. Each leg's
 * envelope depth is `legDepth` (`Le`); the carcass depth is `Dc = Le - frontT - frontGap`. Leg A (bay 1) owns the corner square: it
 * runs the full width, x from the inner face of the left back panel (`xL + backT`) to the inner face of the right side, so
 * `clearA = W - backT - panelT`. A vertical divider closes the square towards leg B (bay 2), which runs z from there to the inner
 * face of the end panel: `clearB = D - Dc - 2 panelT`. `cornerLegsOf` is that rule, shared with `resolveStorageInteriorOf`.
 *
 * Contents: each leg's zones as `storage` (shelves stop at the leg boundary; the rail of a `HANG` zone runs along its leg); no
 * drawers (`zone-kind`: the corner offers `SHELVES` and `HANG`). Fronts: none (`OPEN`) or, with `DOOR`, a bi-fold pair: one leaf over
 * leg A (`door-b1-1`, hinged at its outer end, side R, handle at the corner end) and one over leg B (`door-b2-1`, hinged at the
 * front end, side L as seen from in front of it; handle at the corner end), split at the top box (`top-b<bay>-1`). Door A laps
 * over the corner square, so no slot shows. Leaf pitch is `W - legDepth` and `D - legDepth` (`door-width` outside 0.25-0.60 m).
 */
import { FRONT_GAP, FRONT_MIN_H, FRONT_T, SHELF_PITCH_MIN, SHELF_SETBACK } from '../carcass/constants';
import { Builder, FRONT_EDGE, type Frame, type V3, checkDoorPitch, evenUnits, single, units } from '../carcass/builder';
import { type CarcassOptions } from '../carcass/options';
import { PART_LENGTH_AXIS, PART_WIDTH_AXIS, type CarcassInput, type Part, type PartAxis, type PartEdges } from '../carcass/partFormat';
import { HANGING_RAIL, STORAGE_BAY_W, STORAGE_DOOR_MAX_H, TOP_BOX_BELOW_MIN, LEG_DEPTH_MM } from './constants';
import { mmToUnits, type ResolvedBay, type ResolvedZone } from './interior';
import { Draw, type FrontView, type StorageShell, type Tag, doorHandle, frontEdges, frontSetsOf, lowCut, panelFront } from './parts';

/** Carcass depth and the two clear leg lengths of a corner, 0.1 mm units. */
export interface CornerLegs {
  /** Leg depth (envelope), carcass depth. */
  Le: number;
  Dc: number;
  /** Clear length of leg A (bay 1) and leg B (bay 2). */
  clearA: number;
  clearB: number;
}

/**
 * The legs of a corner of `width` (leg A) x `depth` (leg B) metres with leg depth `legDepthMm`, in the same even units as
 * `frameOf`. `back` and `panel` are the line's back and panel thickness (metres).
 */
export function cornerLegsOf(width: number, depth: number, legDepthMm: number, line: { backT: number; panelT: number }): CornerLegs {
  const Le = mmToUnits(legDepthMm);
  const Dc = Le - evenUnits(FRONT_T) - evenUnits(FRONT_GAP);
  const pT = evenUnits(line.panelT);
  return { Le, Dc, clearA: evenUnits(width) - evenUnits(line.backT) - pT, clearB: evenUnits(depth) - Dc - 2 * pT };
}

export function cornerGenerator(b: Builder, f: Frame, o: CarcassOptions, input: CarcassInput): void {
  const { xL, xR, zB, zF, pT, bT, P, H, fT, eg } = f;
  const interior = input.interior;
  if (o.legDepth === undefined || o.legDepth < LEG_DEPTH_MM.min || o.legDepth > LEG_DEPTH_MM.max) {
    b.issue('envelope');
    return;
  }
  const { Le, Dc, clearA, clearB } = cornerLegsOf(input.width, input.depth, o.legDepth, input.line);
  if (f.W <= Le || f.D <= Le) b.issue('envelope');
  // The L carcass (as `cornerL`): leg A's horizontals run along X, leg B's along Z (grain along Z, their front edge is `widthA`).
  const B_EDGE: PartEdges = { widthA: true };
  b.box(b.carcass, 'side-a', 'SIDE', 'carcass', [xR - pT, P, zB], [xR, H, zB + Dc], 'x', true, FRONT_EDGE);
  b.box(b.carcass, 'side-b', 'SIDE', 'carcass', [xL, P, zF - pT], [xL + Dc, H, zF], 'z', true, FRONT_EDGE);
  b.box(b.carcass, 'bottom-a', 'BOTTOM', 'carcass', [xL + bT, P, zB + bT], [xR - pT, P + pT, zB + Dc], 'y', true, FRONT_EDGE);
  b.box(b.carcass, 'bottom-b', 'BOTTOM', 'carcass', [xL + bT, P, zB + Dc], [xL + Dc, P + pT, zF - pT], 'y', false, B_EDGE);
  b.box(b.carcass, 'top-a', 'TOP', 'carcass', [xL + bT, H - pT, zB + bT], [xR - pT, H, zB + Dc], 'y', true, FRONT_EDGE);
  b.box(b.carcass, 'top-b', 'TOP', 'carcass', [xL + bT, H - pT, zB + Dc], [xL + Dc, H, zF - pT], 'y', false, B_EDGE);
  b.box(b.carcass, 'back-a', 'BACK', 'carcass', [xL, P, zB], [xR - pT, H, zB + bT], 'z', null);
  b.box(b.carcass, 'back-b', 'BACK', 'carcass', [xL, P, zB + bT], [xL + bT, H, zF - pT], 'x', null);
  if (!f.inRun) {
    const R = f.R;
    b.box(b.carcass, 'plinth-a', 'PLINTH', 'carcass', [xL + Le - R - pT, 0, zB + Le - R - pT], [xR, P, zB + Le - R], 'z', false);
    b.box(b.carcass, 'plinth-b', 'PLINTH', 'carcass', [xL + Le - R - pT, 0, zB + Le - R], [xL + Le - R, P, zF], 'x', false);
  }
  if (!interior || interior.bays.length !== 2) {
    b.issue('interior-shape');
    return;
  }
  const [bayA, bayB] = interior.bays as [ResolvedBay, ResolvedBay];
  const oy = P + pT;
  const lowerClear = interior.topBox ? interior.topBox[0] - pT : H - pT - oy;
  const stale =
    bayA.x1 - bayA.x0 !== clearA ||
    bayB.x1 - bayB.x0 !== clearB ||
    !!interior.topBox && oy + interior.topBox[1] + pT !== H ||
    interior.bays.some((bay) => bay.zones[bay.zones.length - 1]?.y1 !== lowerClear);
  if (stale || clearA < units(STORAGE_BAY_W.min) || clearB < units(STORAGE_BAY_W.min)) {
    b.issue('interior-shape');
    return;
  }
  if (interior.topBox && oy + interior.topBox[0] < units(TOP_BOX_BELOW_MIN)) b.issue('top-box');
  const view: FrontView = { d: new Draw(b), b, f, style: o.frontStyle };
  const sh: StorageShell = { interior, d: view.d, view, ox: xL + bT, oy, lowerClear, zInner: zB + bT };
  const ox = xL + bT;
  const zA0 = zB + bT;
  const zA1 = zB + Dc;
  const zB0 = zB + Dc + pT;
  const zB1 = zF - pT;
  const xB1 = xL + Dc;

  // Dividers: the vertical one between the legs, the zone dividers of each leg, the top box floor.
  const place = (list: Part[], tag: Tag, key: string, role: Part['role'], slot: Part['slot'], min: V3, max: V3, axis: PartAxis, grain: boolean | null, edges?: PartEdges, kind: Part['kind'] = 'PANEL') => {
    const n = list.length;
    b.box(list, key, role, slot, min, max, axis, grain, edges, kind);
    for (let i = n; i < list.length; i++) Object.assign(list[i]!, tag);
  };
  place(b.carcass, {}, 'divider-v-1', 'DIVIDER', 'carcass', [ox, oy, zA1], [xB1, oy + lowerClear, zB0], 'z', true, undefined);
  bayA.zones.slice(0, -1).forEach((zone, k) =>
    place(b.carcass, {}, `divider-b1-${k + 1}`, 'DIVIDER', 'carcass', [ox, oy + zone.y1, zA0], [ox + clearA, oy + zone.y1 + pT, zA1], 'y', true, FRONT_EDGE),
  );
  bayB.zones.slice(0, -1).forEach((zone, k) =>
    place(b.carcass, {}, `divider-b2-${k + 1}`, 'DIVIDER', 'carcass', [ox, oy + zone.y1, zB0], [xB1, oy + zone.y1 + pT, zB1], 'y', false, B_EDGE),
  );
  if (interior.topBox) {
    const y1 = oy + interior.topBox[0];
    place(b.carcass, { zone: 'top' }, 'bottom-top-box-a', 'BOTTOM', 'carcass', [ox, y1 - pT, zA0], [xR - pT, y1, zA1], 'y', true, FRONT_EDGE);
    place(b.carcass, { zone: 'top' }, 'bottom-top-box-b', 'BOTTOM', 'carcass', [ox, y1 - pT, zA1], [xB1, y1, zB1], 'y', false, B_EDGE);
  }

  // Contents. Leg A as `storage` (z from the back to the carcass front); leg B rotated a quarter turn.
  const shelves = (zone: ResolvedZone, leg: 'A' | 'B') => {
    const n = zone.n;
    if (n <= 0) return;
    const lo = oy + zone.y0;
    const clear = zone.y1 - zone.y0 - n * pT;
    const pitch = Math.floor(clear / (n + 1));
    if (Math.min(pitch, clear - pitch * n) < units(SHELF_PITCH_MIN)) b.issue('shelf-pitch', zone.key);
    let y = lo;
    for (let i = 1; i <= n; i++) {
      y += pitch;
      const setback = evenUnits(SHELF_SETBACK);
      if (leg === 'A') place(b.carcass, { zone: zone.key }, `shelf-${zone.key}-${i}`, 'SHELF', 'carcass', [ox, y, zA0], [ox + clearA, y + pT, zA1 - setback], 'y', true, FRONT_EDGE);
      else place(b.carcass, { zone: zone.key }, `shelf-${zone.key}-${i}`, 'SHELF', 'carcass', [ox, y, zB0], [xB1 - setback, y + pT, zB1], 'y', false, B_EDGE);
      y += pT;
    }
  };
  const rail = (zone: ResolvedZone, leg: 'A' | 'B') => {
    const top = oy + zone.y1 - evenUnits(HANGING_RAIL.drop);
    const half = evenUnits(HANGING_RAIL.width) / 2;
    const y: [number, number] = [top - evenUnits(HANGING_RAIL.height), top];
    if (leg === 'A') {
      const zc = Math.round((zA0 + zA1) / 2);
      place(b.hardware, { zone: zone.key }, `rail-${zone.key}`, 'HANGING_RAIL', 'metal', [ox, y[0], zc - half], [ox + clearA, y[1], zc + half], 'y', null, undefined, 'HARDWARE');
    } else {
      const xc = Math.round((ox + xB1) / 2);
      place(b.hardware, { zone: zone.key }, `rail-${zone.key}`, 'HANGING_RAIL', 'metal', [xc - half, y[0], zB0], [xc + half, y[1], zB1], 'y', null, undefined, 'HARDWARE');
    }
  };
  for (const [bay, leg] of [[bayA, 'A'], [bayB, 'B']] as const)
    for (const zone of bay.zones) {
      if (zone.kind === 'DRAWERS') b.issue('zone-kind', zone.key);
      else if (zone.kind === 'SHELVES') shelves(zone, leg);
      else rail(zone, leg);
    }

  // Fronts: a bi-fold pair of leaves (one per leg) per door set, then the top box leaves.
  const { lowEdge, highEdge } = frontEdges(f, sh);
  const leaf = (prefix: string, n: number, bay: ResolvedBay, ys: [number, number], zone: string) => {
    const key = `${prefix}b${bay.index}-${n}`;
    const A = bay.index === 1;
    // The leaf the generator draws is what `door-width` judges (09c review MINOR): leaf A spans from `fT` inside the corner
    // square to the end side, leaf B from the leg depth to the front, each less the front gap at both ends.
    const xs = single(xL + Le - fT, xR, eg);
    const zs = single(zB + Le, zF, eg);
    checkDoorPitch(b, key, A ? xs[1] - xs[0] : zs[1] - zs[0]);
    if (ys[1] - ys[0] < units(FRONT_MIN_H) || ys[1] - ys[0] > units(STORAGE_DOOR_MAX_H)) b.issue('front-height', key);
    const hKey = key.replace(/^door-/, 'handle-').replace(/^top-/, 'handle-top-');
    if (A) {
      const tag: Tag = { zone, group: key, motion: { kind: 'hinge', side: 'R' } };
      const va: FrontView = { ...view, f: { ...f, zF: zB + Le } };
      panelFront(view, key, 'DOOR', xs, ys, [zB + Le - fT, zB + Le], o.frontStyle, tag);
      doorHandle(va, hKey, xs, ys, 'R', tag);
      return;
    }
    // Leaf B is drawn as a leaf on a Z plane in a frame turned a quarter turn (virtual x = -z, virtual z = x), then turned back.
    const tmp = new Builder([-1e8, -1e8, -1e8], [1e8, 1e8, 1e8]);
    const vb: FrontView = { d: new Draw(tmp), b: tmp, f: { ...f, zF: xL + Le }, style: o.frontStyle };
    const vxs: [number, number] = [-zs[1], -zs[0]];
    const tag: Tag = { zone, group: key, motion: { kind: 'hinge', side: 'L' } };
    panelFront(vb, key, 'DOOR', vxs, ys, [xL + Le - fT, xL + Le], o.frontStyle, tag);
    doorHandle(vb, hKey, vxs, ys, 'L', tag);
    turnBack(b, tmp.fronts, b.fronts);
    turnBack(b, tmp.hardware, b.hardware);
  };
  for (const bay of interior.bays) {
    let n = 0;
    const zoneOf = (key: string) => bay.zones.find((z) => z.key === key)!;
    for (const set of frontSetsOf(bay)) {
      const first = zoneOf(set.zones[0]!);
      const last = zoneOf(set.zones[set.zones.length - 1]!);
      n += 1;
      leaf('door-', n, bay, [lowEdge(first), highEdge(last)], first.key);
    }
  }
  if (interior.topBox) {
    const mid = oy + interior.topBox[0] - pT / 2;
    for (const bay of interior.bays) leaf('top-', 1, bay, [lowCut(mid, eg), H - eg], 'top');
  }
}

/** Parts drawn on a virtual Z plane (x' = -z, z' = x) back into the module: a quarter turn about Y. */
function turnBack(b: Builder, from: readonly Part[], list: Part[]): void {
  const turn: Record<PartAxis, PartAxis> = { x: 'z', y: 'y', z: 'x' };
  for (const p of from) {
    const ext: Record<PartAxis, number> = { x: 0, y: 0, z: 0 };
    ext[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
    ext[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
    ext[p.thicknessAxis] = p.sizeMm[2];
    const [cx, cy, cz] = p.positionMm;
    // Virtual (x', y, z') -> real (x, y, z) = (z', y, -x').
    const min: V3 = [cz - ext.z / 2, cy - ext.y / 2, -cx - ext.x / 2];
    const max: V3 = [cz + ext.z / 2, cy + ext.y / 2, -cx + ext.x / 2];
    const n = list.length;
    b.box(list, p.key, p.role, p.slot, min, max, turn[p.thicknessAxis], p.grainAlongLength, p.edges, p.kind);
    const made = list[n];
    if (!made) continue;
    made.visible = p.visible;
    for (const k of ['zone', 'group', 'motion', 'inset'] as const) if (p[k] !== undefined) Object.assign(made, { [k]: p[k] });
  }
}

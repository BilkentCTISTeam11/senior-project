/**
 * CV3-09 §4.5 — the `storage-sliding` generator (09c): the `storage` shell with its grid interior set back by
 * `SLIDING_TRACK_ZONE`, `panels` sliding panels on two tracks and the top box doors of `storage`.
 *
 * Frame: the shell (sides, bottom, top, back) reaches the carcass front `zC`; the interior (dividers, shelves, rails, drawers)
 * stops at `zS = zC - SLIDING_TRACK_ZONE`. The panels stand in the zone `[zS, zC]`, recessed between the sides: odd panels (1, 3)
 * on the front track (0), even ones on the rear track (1), so neighbours are always on different tracks; neighbours overlap by
 * `SLIDING_OVERLAP`. They rest on the bottom `TRACK` and are guided by the top one. Every zone's front is `OPEN` (the panels
 * cover them), so a drawer is internal: a flat front inside the interior with a finger gap and no handle.
 *
 * Panels: a `SLIDING_PANEL` in the front style, or, with `panelMix` `alt-mirror` / `alt-glass`, every second panel (2, 4) is a
 * 20 mm metal frame (`SLIDING_PANEL`, metal slot) around a `MIRROR` or a `GLASS_PANE` (glass slot; the tint is the web's
 * `glassTint`), ignoring the front style. Each panel has a metal edge grip (`HANDLE`), always drawn (the line's handle style does
 * not apply to a recessed sliding panel). Keys: `panel-<i>`, `grip-<i>`, `track-bottom`, `track-top`.
 *
 * Motion: every part of panel `i` is in group `panel-<i>` with `motion: { kind: 'track', track, min, max }` (`PartMotion`).
 */
import { FRONT_MIN_H, GLASS_T } from '../carcass/constants';
import { ALL_EDGES, type Builder, type Frame, type V3, evenUnits, units } from '../carcass/builder';
import { type CarcassOptions } from '../carcass/options';
import { type CarcassInput } from '../carcass/partFormat';
import {
  DOOR_HANDLE_HEIGHT,
  GLASS_DOOR_FRAME_W,
  SLIDING_FACE,
  SLIDING_GRIP,
  SLIDING_OVERLAP,
  SLIDING_PANEL_MAX_H,
  SLIDING_PANEL_W,
  SLIDING_TRACK_H,
  SLIDING_TRACK_Z,
  SLIDING_TRACK_ZONE,
} from './constants';
import { type Draw, type Tag, clamp, drawersOf, panelFront, storageInterior, storageShell, topBoxDoors } from './parts';

/** One sliding panel's place: the x range of its closed position (units), its track and slide limits (offsets, `min <= 0 <= max`). */
export interface PanelPlace {
  index: number;
  track: 0 | 1;
  x0: number;
  x1: number;
  min: number;
  max: number;
}

/**
 * The panels of a sliding module over the clear span `[xs0, xs1]`: `n` panels of one even width, each overlapping the next by
 * exactly `overlap`, the first against `xs0`; the few units the rounding leaves go to the gap on the right. Integers in 0.1 mm
 * units. `min` / `max` keep a panel inside the span and clear of the next panel on its own track (`i ± 2`): two panels on one
 * track cannot pass, so with 3 or 4 panels a panel stops `overlap` short of its neighbour's position.
 */
export function panelPlaces(xs0: number, xs1: number, n: number, overlap: number): PanelPlace[] {
  const w = 2 * Math.floor((xs1 - xs0 + (n - 1) * overlap) / n / 2);
  const x0Of = (i: number) => xs0 + i * (w - overlap);
  return Array.from({ length: n }, (_, i) => {
    const x0 = x0Of(i);
    const lo = i >= 2 ? x0Of(i - 2) + w : xs0;
    const hi = i + 2 < n ? x0Of(i + 2) : xs1;
    return { index: i + 1, track: (i % 2) as 0 | 1, x0, x1: x0 + w, min: lo - x0, max: hi - (x0 + w) };
  });
}

export function slidingGenerator(b: Builder, f: Frame, o: CarcassOptions, input: CarcassInput): void {
  const sh = storageShell(b, f, o, input);
  if (!sh) return;
  const { interior, d, view, ox, oy, lowerClear } = sh;
  const zS = f.zC - evenUnits(SLIDING_TRACK_ZONE);
  storageInterior(b, f, sh, zS);
  // Internal drawers inside the interior front (the panels are the fronts).
  const inner = { ...view, f: { ...f, zC: zS } };
  for (const bay of interior.bays)
    for (const zone of bay.zones) if (zone.kind === 'DRAWERS') drawersOf(inner, zone, [ox + bay.x0, ox + bay.x1], [oy + zone.y0, oy + zone.y1], null, null);

  const clear0 = ox;
  const clear1 = f.xR - f.pT;
  const n = o.panels;
  const trackH = evenUnits(SLIDING_TRACK_H);
  const yTop = oy + lowerClear;
  const tz: [number, number] = [f.zC - evenUnits(SLIDING_TRACK_Z[1]), f.zC - evenUnits(SLIDING_TRACK_Z[0])];
  const rail = (key: string, y0: number, y1: number) => d.box(b.hardware, {}, key, 'TRACK', 'metal', [clear0, y0, tz[0]], [clear1, y1, tz[1]], 'y', null, undefined, 'HARDWARE');
  rail('track-bottom', oy, oy + trackH);
  rail('track-top', yTop - trackH, yTop);

  const ys: [number, number] = [oy + trackH, yTop - trackH];
  const height = ys[1] - ys[0];
  for (const pl of panelPlaces(clear0 + f.eg, clear1 - f.eg, n, units(SLIDING_OVERLAP))) {
    const key = `panel-${pl.index}`;
    const width = pl.x1 - pl.x0;
    if (width < units(SLIDING_PANEL_W.min) || width > units(SLIDING_PANEL_W.max)) b.issue('panel-width', key);
    if (height < units(FRONT_MIN_H) || height > units(SLIDING_PANEL_MAX_H)) b.issue('front-height', key);
    const face = pl.track === 0 ? SLIDING_FACE.front : SLIDING_FACE.rear;
    const z: [number, number] = [f.zC - evenUnits(face[1]), f.zC - evenUnits(face[0])];
    const tag: Tag = { group: key, motion: { kind: 'track', track: pl.track, min: pl.min, max: pl.max } };
    const xs: [number, number] = [pl.x0, pl.x1];
    if (pl.index % 2 === 0 && o.panelMix !== 'same') framedPanel(d, b, key, xs, ys, z, o.panelMix === 'alt-mirror' ? 'MIRROR' : 'GLASS_PANE', tag);
    else panelFront(view, key, 'SLIDING_PANEL', xs, ys, z, o.frontStyle, tag);
    // The grip: on the face, at the edge towards the neighbour for a front panel, in the middle for a rear one (uncovered
    // there). Centred at the door handle height, kept inside the panel.
    const gw = evenUnits(SLIDING_GRIP.width);
    const gl = evenUnits(SLIDING_GRIP.length);
    const inset = units(SLIDING_GRIP.inset);
    const xc = pl.track === 1 ? Math.round((pl.x0 + pl.x1) / 2) : pl.index < n ? pl.x1 - inset : pl.x0 + inset;
    const yc = clamp(units(DOOR_HANDLE_HEIGHT), ys[0] + gl / 2 + inset, ys[1] - gl / 2 - inset);
    const gmin: V3 = [xc - gw / 2, yc - gl / 2, z[1]];
    const gmax: V3 = [xc + gw / 2, yc + gl / 2, z[1] + evenUnits(SLIDING_GRIP.projection)];
    d.box(b.hardware, tag, `grip-${pl.index}`, 'HANDLE', 'metal', gmin, gmax, 'z', null, undefined, 'HARDWARE');
  }
  topBoxDoors(f, sh);
}

/** A mirror or glass panel: a 20 mm metal frame (four members, one panel thick) around the pane. */
function framedPanel(d: Draw, b: Builder, key: string, xs: [number, number], ys: [number, number], z: [number, number], pane: 'MIRROR' | 'GLASS_PANE', tag: Tag): void {
  const fw = evenUnits(GLASS_DOOR_FRAME_W);
  d.box(b.fronts, tag, `${key}-stile-l`, 'SLIDING_PANEL', 'metal', [xs[0], ys[0], z[0]], [xs[0] + fw, ys[1], z[1]], 'z', null, ALL_EDGES);
  d.box(b.fronts, tag, `${key}-stile-r`, 'SLIDING_PANEL', 'metal', [xs[1] - fw, ys[0], z[0]], [xs[1], ys[1], z[1]], 'z', null, ALL_EDGES);
  d.box(b.fronts, tag, `${key}-rail-b`, 'SLIDING_PANEL', 'metal', [xs[0] + fw, ys[0], z[0]], [xs[1] - fw, ys[0] + fw, z[1]], 'z', null, ALL_EDGES);
  d.box(b.fronts, tag, `${key}-rail-t`, 'SLIDING_PANEL', 'metal', [xs[0] + fw, ys[1] - fw, z[0]], [xs[1] - fw, ys[1], z[1]], 'z', null, ALL_EDGES);
  const mid = (z[0] + z[1]) / 2;
  const gt = evenUnits(GLASS_T);
  d.box(b.fronts, tag, `${key}-${pane === 'MIRROR' ? 'mirror' : 'glass'}`, pane, 'glass', [xs[0] + fw, ys[0] + fw, mid - gt / 2], [xs[1] - fw, ys[1] - fw, mid + gt / 2], 'z', null);
}

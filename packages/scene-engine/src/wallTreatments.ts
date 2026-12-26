/**
 * CV3-10 (spec §4.1-§4.3) — the pure geometry and reference price of a wall treatment: the relief panel on a lining (`wallPanelParts`), its
 * recesses (`recessParts`), the hidden LED strips (`ledRuns`) and the price lines (`wallTreatmentPrice`). The web (10-2) only maps the boxes
 * to meshes; nothing here knows three.js.
 *
 * Frame: every box is in the WALL frame of its zone's wall: `s` metres along the wall from its start vertex (the zone's `from/to` frame),
 * `y` metres above the base floor, `d` metres from the wall's room-side face into the room (the lining occupies `0..protrusion`). A
 * box is `[s0, s1] × [y0, y1] × [d0, d1]`.
 *
 * Every number here is an **E**stimate until the owner answers (Q1 prices, Q4 LED colour, Q7 look references); the constants are named so
 * one edit changes them.
 */
import { BUILT_IN_LED_KELVIN, WALL_TREATMENT_LIMITS, type LightLineType, type WallLedEdge, type WallPanel, type WallPanelStyle, type WallRecess } from '@keyif/scene-schema';
import type { ResolvedDesign, ResolvedWallZone } from './designZones';
import { LED_STRIP_PER_M_KURUS } from './runs/storagePrice';
import { LED_STRIP } from './storage/constants';

export { LED_STRIP_PER_M_KURUS };

// ───────────────────────────── constants ─────────────────────────────

/** Sheet thicknesses (metres): the back board behind çıtas, a T&G board, the FRAMED back sheet, a FLAT sheet. */
export const WALL_PANEL_SHEET = Object.freeze({ slatBack: 0.008, board: 0.016, framedBack: 0.016, flat: 0.018 });
/** The V-groove between two T&G boards (a gap in the geometry), metres. */
export const WALL_PANEL_V_GROOVE = 0.003;
/** FRAMED: the moulding's relief and the chair rail's height / relief; frames are about this wide before the even split. */
export const WALL_PANEL_FRAMED = Object.freeze({ mouldingDepth: 0.012, railHeight: 0.06, railDepth: 0.02, targetFrameWidth: 0.6, minFrameSide: 0.1 });
/** The clear reveal kept around an opening a panel is cut around (spec §4.1: 1 cm). */
export const WALL_PANEL_REVEAL = 0.01;
/** A recess shelf's thickness and the inset of a recess LED strip from each side (spec §4.3, §4.2). */
export const WALL_RECESS_SHELF_T = 0.025;
export const WALL_RECESS_LED_INSET = 0.02;
/** SLAT with a lit edge: the çıtas end this far short of that edge (the strip height + 2 mm), the shadow gap the strip sits in. */
export const WALL_SLAT_LED_GAP = LED_STRIP.height + 0.002;

/** Reference prices (integer kuruş, excluding KDV). All placeholders: spec §10 Q1. */
// TODO(owner Q1): price — placeholders SLAT 2 200, BOARD 1 600, FRAMED 2 800, FLAT 1 200 TL per m² of panel face.
export const WALL_PANEL_PER_M2_KURUS: Readonly<Record<WallPanelStyle, number>> = Object.freeze({ SLAT: 220_000, BOARD: 160_000, FRAMED: 280_000, FLAT: 120_000 });
// TODO(owner Q1): price — placeholder 3 500 TL per recess.
export const WALL_RECESS_PIECE_KURUS = 350_000;
// TODO(owner Q1): price — placeholder 600 TL per recess shelf.
export const WALL_SHELF_PIECE_KURUS = 60_000;
// TODO(owner Q1): price — placeholder 900 TL per m² of a build-out that exists only for recesses (no panel on it).
export const WALL_BUILDOUT_PER_M2_KURUS = 90_000;
// TODO(owner Q2): price — placeholder 1 500 TL per m² of a back-lit niche back (CV3-11).
export const RECESS_BACKLIGHT_PER_M2_KURUS = 150_000;
// TODO(owner Q1): spread of the wall treatment band — placeholder ±20 % (like the storage card).
export const WALL_TREATMENT_SPREAD_BP = 2_000;

// ───────────────────────────── types ─────────────────────────────

export type WallTreatmentRole = 'BACK' | 'SLAT' | 'BOARD' | 'RAIL' | 'MOULDING' | 'SHEET' | 'RECESS_BACK' | 'SHELF' | 'LED_STRIP' | 'LED_PROFILE';

export interface WallBox {
  key: string;
  role: WallTreatmentRole;
  s: [number, number];
  y: [number, number];
  d: [number, number];
}

/** The part of a resolved wall zone the treatment geometry reads (a `ResolvedWallZone` fits). */
export type TreatmentZone = Pick<ResolvedWallZone, 'zoneId' | 'from' | 'to' | 'top' | 'bottom' | 'protrusion' | 'panel' | 'recesses'>;

/** An opening rectangle in the wall frame (`RoomOpening` fits), for the cut of §4.1. */
export interface WallHole {
  offset: number;
  width: number;
  sillHeight: number;
  height: number;
}

export interface WallPanelParts {
  style: WallPanelStyle;
  boxes: WallBox[];
  /** Back board + relief, metres (the front `panelDepth` of the lining is panel). */
  panelDepth: number;
}

export type LedRunKind = 'PANEL_TOP' | 'PANEL_BOTTOM' | 'RECESS' | 'RECESS_SIDE' | 'RECESS_SHELF' | 'COVE' | 'SHADOW_GAP' | 'SLOT' | 'WASHER' | 'STAIR';
export interface LedRun {
  zoneId: string;
  kind: LedRunKind;
  /** The recess, for kinds RECESS, RECESS_SIDE and RECESS_SHELF. */
  recessId?: string;
  /** The strip's box (8 × 16 mm section, `LED_STRIP`). */
  box: WallBox;
  /** Metres of strip (priced). */
  length: number;
  /** Colour temperature, K (fixed `BUILT_IN_LED_KELVIN` in v1, owner Q4). */
  kelvin: number;
}

// ───────────────────────────── helpers ─────────────────────────────

const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const box = (key: string, role: WallTreatmentRole, s0: number, s1: number, y0: number, y1: number, d0: number, d1: number): WallBox => ({
  key,
  role,
  s: [r6(s0), r6(s1)],
  y: [r6(y0), r6(y1)],
  d: [r6(d0), r6(d1)],
});
const EPS = 1e-6;

/** `b` minus the hole rectangles (each grown by the reveal): up to four pieces per hole (left, right, below, above), in key order `a`..`d`. */
function cutAround(b: WallBox, holes: readonly WallHole[]): WallBox[] {
  let pieces = [b];
  for (const h of holes) {
    const hs0 = h.offset - WALL_PANEL_REVEAL;
    const hs1 = h.offset + h.width + WALL_PANEL_REVEAL;
    const hy0 = h.sillHeight - WALL_PANEL_REVEAL;
    const hy1 = h.sillHeight + h.height + WALL_PANEL_REVEAL;
    const next: WallBox[] = [];
    for (const p of pieces) {
      if (p.s[1] <= hs0 + EPS || p.s[0] >= hs1 - EPS || p.y[1] <= hy0 + EPS || p.y[0] >= hy1 - EPS) {
        next.push(p);
        continue;
      }
      const ms0 = Math.max(p.s[0], hs0);
      const ms1 = Math.min(p.s[1], hs1);
      const parts: WallBox[] = [];
      if (ms0 - p.s[0] > EPS) parts.push(box(`${p.key}a`, p.role, p.s[0], ms0, p.y[0], p.y[1], p.d[0], p.d[1]));
      if (p.s[1] - ms1 > EPS) parts.push(box(`${p.key}b`, p.role, ms1, p.s[1], p.y[0], p.y[1], p.d[0], p.d[1]));
      if (hy0 - p.y[0] > EPS) parts.push(box(`${p.key}c`, p.role, ms0, ms1, p.y[0], hy0, p.d[0], p.d[1]));
      if (p.y[1] - hy1 > EPS) parts.push(box(`${p.key}d`, p.role, ms0, ms1, hy1, p.y[1], p.d[0], p.d[1]));
      next.push(...parts);
    }
    pieces = next;
  }
  return pieces;
}

/** `n` members of `width` evenly over `[s0, s1]` with `gap` between them, the leftover split equally at both ends. */
function evenMembers(s0: number, s1: number, width: number, gap: number): [number, number][] {
  const span = s1 - s0;
  const n = Math.max(0, Math.floor((span + gap + EPS) / (width + gap)));
  const used = n * width + Math.max(0, n - 1) * gap;
  const start = s0 + (span - used) / 2;
  return Array.from({ length: n }, (_, i) => [start + i * (width + gap), start + i * (width + gap) + width]);
}

/** The FRAMED frames of one horizontal band: `count` frames of equal width, `inset` from the band edges and between frames, each four mouldings. */
function framesOf(key: string, s0: number, s1: number, y0: number, y1: number, inset: number, moulding: number, d0: number, d1: number): WallBox[] {
  const { targetFrameWidth, minFrameSide } = WALL_PANEL_FRAMED;
  const height = y1 - y0 - 2 * inset;
  if (height < 2 * moulding + minFrameSide) return [];
  const span = s1 - s0 - inset;
  const count = Math.max(1, Math.round(span / (targetFrameWidth + inset)));
  const width = span / count - inset;
  if (width < 2 * moulding + minFrameSide) return [];
  const out: WallBox[] = [];
  for (let i = 0; i < count; i++) {
    const fs0 = s0 + inset + i * (width + inset);
    const fs1 = fs0 + width;
    const fy0 = y0 + inset;
    const fy1 = y1 - inset;
    const k = `${key}f${i}`;
    out.push(
      box(`${k}b`, 'MOULDING', fs0, fs1, fy0, fy0 + moulding, d0, d1),
      box(`${k}t`, 'MOULDING', fs0, fs1, fy1 - moulding, fy1, d0, d1),
      box(`${k}l`, 'MOULDING', fs0, fs0 + moulding, fy0 + moulding, fy1 - moulding, d0, d1),
      box(`${k}r`, 'MOULDING', fs1 - moulding, fs1, fy0 + moulding, fy1 - moulding, d0, d1),
    );
  }
  return out;
}

const defaulted = (value: number | undefined, range: readonly [number, number, number]): number => value ?? range[2];

/** The panel's style parameters with the defaults filled in (`WALL_TREATMENT_LIMITS`). */
export function wallPanelSettings(panel: WallPanel) {
  const L = WALL_TREATMENT_LIMITS;
  return {
    slatWidth: defaulted(panel.slatWidth, L.slat.width),
    slatDepth: defaulted(panel.slatDepth, L.slat.depth),
    slatGap: defaulted(panel.slatGap, L.slat.gap),
    backBoard: panel.backBoard ?? true,
    boardWidth: defaulted(panel.boardWidth, L.board.width),
    vGroove: panel.vGroove ?? true,
    railHeight: defaulted(panel.railHeight, L.framed.rail),
    frameInset: defaulted(panel.frameInset, L.framed.inset),
    moulding: defaulted(panel.moulding, L.framed.moulding),
  };
}

/** Back board + relief of a panel style, metres. */
export function wallPanelDepth(panel: WallPanel): number {
  const p = wallPanelSettings(panel);
  const sheet = WALL_PANEL_SHEET;
  switch (panel.style) {
    case 'SLAT':
      return r6((p.backBoard ? sheet.slatBack : 0) + p.slatDepth);
    case 'BOARD':
      return sheet.board;
    case 'FRAMED':
      return r6(sheet.framedBack + Math.max(WALL_PANEL_FRAMED.mouldingDepth, WALL_PANEL_FRAMED.railDepth));
    default:
      return sheet.flat;
  }
}

// ───────────────────────────── geometry ─────────────────────────────

/**
 * The boxes of a zone's relief panel (spec §4.1), or null without a panel or a lining. The panel's front is the lining's front
 * (`d = protrusion`); a lining thinner than the panel depth clamps the relief to it. `holes` (scanned or designed openings of the wall)
 * are cut out with a 1 cm reveal; today a lining over an opening is dropped by `resolveDesign`, so it is a guard for later.
 *
 * - SLAT: an optional back board, then çıtas of `slatWidth` with `slatGap` between them, centred on the span (pitch = width + gap).
 * - BOARD: T&G boards of `boardWidth` from `from`, the last one cut; with `vGroove` each board is 3 mm narrower (the groove).
 * - FRAMED: a back sheet, a chair rail at `bottom + railHeight` when the zone is taller than the rail, and in each band frames of four
 *   mouldings, `frameInset` from the band edges and from each other, about 60 cm wide.
 * - FLAT: one sheet.
 */
export function wallPanelParts(zone: TreatmentZone, holes: readonly WallHole[] = []): WallPanelParts | null {
  const panel = zone.panel;
  if (!panel || zone.protrusion === undefined) return null;
  const p = wallPanelSettings(panel);
  const front = zone.protrusion;
  const s0 = zone.from;
  const s1 = zone.to;
  const y0 = zone.bottom ?? 0;
  const y1 = zone.top;
  const depth = Math.min(wallPanelDepth(panel), front);
  const back = front - depth;
  const out: WallBox[] = [];
  switch (panel.style) {
    case 'SLAT': {
      const relief = Math.min(p.slatDepth, front);
      if (p.backBoard) out.push(box('back', 'BACK', s0, s1, y0, y1, back, front - relief));
      // A lit edge is a shadow gap: the çıtas stop short of it, so the strip runs continuously in front of the back board (not between çıtas).
      const edges = edgesOf(panel.led);
      const sy0 = edges.includes('BOTTOM') ? y0 + WALL_SLAT_LED_GAP : y0;
      const sy1 = edges.includes('TOP') ? y1 - WALL_SLAT_LED_GAP : y1;
      evenMembers(s0, s1, p.slatWidth, p.slatGap).forEach(([a, b], i) => out.push(box(`slat${i}`, 'SLAT', a, b, sy0, sy1, front - relief, front)));
      break;
    }
    case 'BOARD': {
      const groove = p.vGroove ? WALL_PANEL_V_GROOVE : 0;
      for (let i = 0, a = s0; a < s1 - EPS; i++, a += p.boardWidth) {
        const b = Math.min(s1, a + p.boardWidth);
        // The groove is on each board's right edge; the last board ends flush with the zone.
        const right = b < s1 - EPS ? b - groove : b;
        if (right - a > EPS) out.push(box(`board${i}`, 'BOARD', a, right, y0, y1, back, front));
      }
      break;
    }
    case 'FRAMED': {
      const sheetFront = back + WALL_PANEL_SHEET.framedBack;
      out.push(box('back', 'BACK', s0, s1, y0, y1, back, Math.min(front, sheetFront)));
      const relief = [Math.min(front, sheetFront), Math.min(front, sheetFront + WALL_PANEL_FRAMED.mouldingDepth)] as const;
      const railY = y0 + p.railHeight;
      const hasRail = y1 - railY > WALL_PANEL_FRAMED.railHeight + 2 * p.frameInset + WALL_PANEL_FRAMED.minFrameSide;
      if (hasRail) {
        const r0 = railY - WALL_PANEL_FRAMED.railHeight / 2;
        const r1 = railY + WALL_PANEL_FRAMED.railHeight / 2;
        out.push(box('rail', 'RAIL', s0, s1, r0, r1, back, Math.min(front, sheetFront + WALL_PANEL_FRAMED.railDepth)));
        out.push(...framesOf('lo', s0, s1, y0, r0, p.frameInset, p.moulding, relief[0], relief[1]));
        out.push(...framesOf('hi', s0, s1, r1, y1, p.frameInset, p.moulding, relief[0], relief[1]));
      } else out.push(...framesOf('lo', s0, s1, y0, y1, p.frameInset, p.moulding, relief[0], relief[1]));
      break;
    }
    default:
      out.push(box('sheet', 'SHEET', s0, s1, y0, y1, back, front));
  }
  return { style: panel.style, boxes: holes.length ? out.flatMap((b) => cutAround(b, holes)) : out, panelDepth: r6(depth) };
}

/** The heights of a recess's shelf centres: evenly spaced. */
function shelfCentres(recess: WallRecess): number[] {
  const n = recess.shelves ?? 0;
  const pitch = (recess.top - recess.bottom) / (n + 1);
  return Array.from({ length: n }, (_, i) => recess.bottom + (i + 1) * pitch);
}

/**
 * The boxes inside each applied recess (spec §4.3): its back face (`RECESS_BACK`, at `d = protrusion − depth`, 1 mm thick, carries
 * `backFinish`) and `shelves` evenly spaced 25 mm shelves spanning the recess. The hole in the lining is the render's job (the recess
 * rectangle itself). Empty without recesses.
 */
export function recessParts(zone: TreatmentZone): { recessId: string; boxes: WallBox[] }[] {
  if (zone.protrusion === undefined) return [];
  const front = zone.protrusion;
  return (zone.recesses ?? []).map((recess) => {
    const back = front - recess.depth;
    const boxes = [box(`${recess.id}:back`, 'RECESS_BACK', recess.from, recess.to, recess.bottom, recess.top, back - 0.001, back)];
    shelfCentres(recess).forEach((cy, i) =>
      boxes.push(box(`${recess.id}:shelf${i}`, 'SHELF', recess.from, recess.to, cy - WALL_RECESS_SHELF_T / 2, cy + WALL_RECESS_SHELF_T / 2, back, front)),
    );
    return { recessId: recess.id, boxes };
  });
}

const edgesOf = (led: WallLedEdge | undefined): ('TOP' | 'BOTTOM')[] => (led === 'BOTH' ? ['TOP', 'BOTTOM'] : led ? [led] : []);

/**
 * The hidden LED strips of a zone (spec §4.2): a panel strip along the whole span in the shadow gap at the lining's top and/or bottom edge
 * (just behind the front, facing the wall), and one under the top of each lit recess, `WALL_RECESS_LED_INSET` short of each side,
 * `LED_STRIP.setback` behind the recess front. Section `LED_STRIP` (8 × 16 mm), colour `BUILT_IN_LED_KELVIN`.
 */
export function ledRuns(zone: TreatmentZone): LedRun[] {
  if (zone.protrusion === undefined) return [];
  const front = zone.protrusion;
  const out: LedRun[] = [];
  const y0 = zone.bottom ?? 0;
  const y1 = zone.top;
  // SLAT: the strip sits in the shadow gap in front of the back board (never into it, whatever the relief depth).
  const floor = zone.panel?.style === 'SLAT' ? Math.max(0, front - Math.min(wallPanelSettings(zone.panel).slatDepth, front)) : 0;
  for (const edge of edgesOf(zone.panel?.led)) {
    const d1 = front - 0.002;
    const y = edge === 'TOP' ? [y1 - LED_STRIP.height, y1] : [y0, y0 + LED_STRIP.height];
    out.push({
      zoneId: zone.zoneId,
      kind: edge === 'TOP' ? 'PANEL_TOP' : 'PANEL_BOTTOM',
      box: box(`led:${edge}`, 'LED_STRIP', zone.from, zone.to, y[0]!, y[1]!, Math.max(floor, d1 - LED_STRIP.depth), d1),
      length: r6(zone.to - zone.from),
      kelvin: BUILT_IN_LED_KELVIN,
    });
  }
  for (const recess of zone.recesses ?? []) {
    // Every recess strip sits `LED_STRIP.setback` behind the recess front, never behind its back.
    const d1 = front - LED_STRIP.setback;
    const d0 = Math.max(front - recess.depth, d1 - LED_STRIP.depth);
    const push = (kind: LedRunKind, key: string, s0: number, s1: number, y0r: number, y1r: number, length: number): void => {
      if (length > EPS) out.push({ zoneId: zone.zoneId, kind, recessId: recess.id, box: box(key, 'LED_STRIP', s0, s1, y0r, y1r, d0, d1), length: r6(length), kelvin: BUILT_IN_LED_KELVIN });
    };
    const s0 = recess.from + WALL_RECESS_LED_INSET;
    const s1 = recess.to - WALL_RECESS_LED_INSET;
    if (recess.led) push('RECESS', `led:${recess.id}`, s0, s1, recess.top - LED_STRIP.height, recess.top, s1 - s0);
    // CV3-11 §4.6: two vertical strips at the sides, and one under the front edge of every shelf.
    if (recess.ledSides) {
      const lo = recess.bottom + WALL_RECESS_LED_INSET;
      const hi = recess.top - WALL_RECESS_LED_INSET;
      push('RECESS_SIDE', `led:${recess.id}:left`, recess.from, recess.from + LED_STRIP.height, lo, hi, hi - lo);
      push('RECESS_SIDE', `led:${recess.id}:right`, recess.to - LED_STRIP.height, recess.to, lo, hi, hi - lo);
    }
    if (recess.ledShelves)
      shelfCentres(recess).forEach((cy, i) => {
        const under = cy - WALL_RECESS_SHELF_T / 2;
        push('RECESS_SHELF', `led:${recess.id}:shelf${i}`, s0, s1, under - LED_STRIP.height, under, s1 - s0);
      });
  }
  return out;
}

// ───────────────────────────── price ─────────────────────────────

export type WallTreatmentLineKind = 'wallPanel' | 'recess' | 'led' | 'recessBackGlow' | 'lightLine' | 'stairLight';
export interface WallTreatmentPriceLine {
  kind: WallTreatmentLineKind;
  zoneId: string;
  /** Integer kuruş, excluding KDV. */
  kurus: number;
  /** The billed quantity: m² of panel face (`wallPanel`) or of back-lit back (`recessBackGlow`), recesses (`recess`), metres of strip (`led`, `lightLine`). */
  quantity: number;
  unit: 'M2' | 'PIECE' | 'METRE';
  /** `wallPanel`: the style. */
  style?: WallPanelStyle;
  /** `lightLine`: the CV3-11 line type; a cove between two ceiling steps has a name of its own (GENEL-28). */
  lightType?: LightLineType | 'COVE_GAP';
  /** Components, each an integer: `panel`; `recesses`, `shelves`, `buildout`; `strip`; `backGlow`; `strip`, `profile`. */
  parts: Record<string, number>;
}
export interface WallTreatmentPrice {
  lines: WallTreatmentPriceLine[];
  low: number;
  mid: number;
  high: number;
}

/** Recess rectangles cut out of the panel face (m²), so a panel is billed for the face it covers. */
const recessArea = (recesses: readonly WallRecess[] | undefined): number => (recesses ?? []).reduce((sum, r) => sum + (r.to - r.from) * (r.top - r.bottom), 0);
const kurusOf = (rate: number, quantity: number): number => Math.round(rate * quantity);
const toMm = (metres: number): number => Math.round(metres * 1000);

/**
 * The reference price of every wall treatment of a resolved design (spec §4.1-§4.3), zone by zone in `wallZones` order:
 * - `wallPanel`: m² of the zone's net face (`ResolvedWallZone.area`, openings out) less its applied recesses × `WALL_PANEL_PER_M2_KURUS[style]`;
 * - `recess`: `WALL_RECESS_PIECE_KURUS` per applied recess + `WALL_SHELF_PIECE_KURUS` per shelf, plus the build-out m² × `WALL_BUILDOUT_PER_M2_KURUS`
 *   when the lining carries no panel (it exists only for the recesses);
 * - `led`: metres of strip (`ledRuns`, recess extras included, integer mm) × `LED_STRIP_PER_M_KURUS` (the storage rate);
 * - `recessBackGlow`: m² of the back-lit backs × `RECESS_BACKLIGHT_PER_M2_KURUS` (a back with a `backFinish` is not back-lit).
 * Lines are integer kuruş; the band is `mid ± mid · WALL_TREATMENT_SPREAD_BP`. `builtInLedOn: false` does not change it (dark, still priced).
 */
export function wallTreatmentPrice(design: Pick<ResolvedDesign, 'wallZones'>): WallTreatmentPrice {
  const lines: WallTreatmentPriceLine[] = [];
  for (const zone of design.wallZones) {
    if (zone.protrusion === undefined || (!zone.panel && !zone.recesses)) continue;
    if (zone.panel) {
      const area = r6(Math.max(0, zone.area - recessArea(zone.recesses)));
      const panel = kurusOf(WALL_PANEL_PER_M2_KURUS[zone.panel.style], area);
      lines.push({ kind: 'wallPanel', zoneId: zone.zoneId, kurus: panel, quantity: area, unit: 'M2', style: zone.panel.style, parts: { panel } });
    }
    const recesses = zone.recesses ?? [];
    if (recesses.length) {
      const parts = {
        recesses: WALL_RECESS_PIECE_KURUS * recesses.length,
        shelves: WALL_SHELF_PIECE_KURUS * recesses.reduce((n, r) => n + (r.shelves ?? 0), 0),
        buildout: zone.panel ? 0 : kurusOf(WALL_BUILDOUT_PER_M2_KURUS, zone.area),
      };
      lines.push({ kind: 'recess', zoneId: zone.zoneId, kurus: parts.recesses + parts.shelves + parts.buildout, quantity: recesses.length, unit: 'PIECE', parts });
    }
    const mm = ledRuns(zone).reduce((sum, run) => sum + toMm(run.length), 0);
    if (mm > 0) {
      const strip = Math.round((LED_STRIP_PER_M_KURUS * mm) / 1000);
      lines.push({ kind: 'led', zoneId: zone.zoneId, kurus: strip, quantity: mm / 1000, unit: 'METRE', parts: { strip } });
    }
    const lit = r6(recessArea(recesses.filter((r) => r.backGlow === true && r.backFinish === undefined)));
    if (lit > 0) {
      const backGlow = kurusOf(RECESS_BACKLIGHT_PER_M2_KURUS, lit);
      lines.push({ kind: 'recessBackGlow', zoneId: zone.zoneId, kurus: backGlow, quantity: lit, unit: 'M2', parts: { backGlow } });
    }
  }
  return wallPriceOf(lines);
}

/** The total and the `WALL_TREATMENT_SPREAD_BP` band of a set of `estimate.walls` lines. */
export function wallPriceOf(lines: WallTreatmentPriceLine[]): WallTreatmentPrice {
  const mid = lines.reduce((sum, line) => sum + line.kurus, 0);
  if (!Number.isFinite(mid)) throw new RangeError('wallTreatmentPrice: non-finite input');
  const spread = Math.round((mid * WALL_TREATMENT_SPREAD_BP) / 10_000);
  return { lines, low: mid - spread, mid, high: mid + spread };
}

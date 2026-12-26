import { dimensionGeometry, planTextBox, type PlanTextBoxInput } from './planAnnotation';
import { PLAN_BLOCKS, PLAN_NOTE_LINE_SPACING, type PlanBlock, type PlanDrawing, type PlanEntity, type PlanPoint } from './planDrawing';
import { PLAN_CEILING_LAYER, PLAN_SYMBOL_LEGEND } from './planCeilingSymbols';
import { PLAN_FURNITURE_LEGEND_COLUMNS, PLAN_FURNITURE_LEGEND_HEADER, PLAN_FURNITURE_LEGEND_TEXT_HEIGHT } from './planFurniture';
import { clipPlanText, planTextWidth } from './planTextMetrics';

/**
 * PRO-V1-4 (docs/tasks/pro/PRO-V1-4-pdf-sheet.md D1, D3, D4, D8–D10, R1, R6, R8): one printed sheet of a plan drawing, in paper
 * millimetres (x right, y DOWN, origin top-left), as a flat list of paths and texts. `planSheetToSvg` and the web's PDF writer draw
 * the same list in the same order, so the two outputs cannot drift. Pure.
 *
 * The plan is placed at EXACTLY 1:scale (paper mm = model mm / scale, y down stays y down) and never shrunk: when it does not fit
 * the sheet, `planSheet` refuses (D3). The drawing must be built for the sheet: `homePlanDrawing(…, { sheet: true,
 * annotationScale: scale / 50 })`, so its title, level marks, notes and legend are data that this module lays out in paper space and
 * its in-plan text plots at 2.5 / 3.5 mm at both scales. Anything else throws (a programming error, not a user error).
 */

/** ISO 216, landscape (portrait swaps them). */
export const PAPER = { A3: { w: 420, h: 297 }, A4: { w: 297, h: 210 } } as const;
export type PlanSheetPaper = keyof typeof PAPER;

export interface PlanSheetFields {
  project: string;
  client: string;
  sheetName: string;
  /** As printed, e.g. "14.12.2026". */
  date: string;
  drawnBy: string;
  revision: string;
  pageNo: number;
  pageCount: number;
}
export interface PlanSheetOptions {
  paper: PlanSheetPaper;
  /** 1/20 is for the unfolding of a wall (PRO-V2-13). */
  scale: 20 | 50 | 100;
  fields: PlanSheetFields;
}

/**
 * Paper mm, y down. `d` uses absolute M, L, A and Z only, numbers rounded to 0.01 mm, arc flags as separate numbers. `layer` names
 * where an item comes from (the plan layer, or a PLAN_SHEET_LAYER part); renderers may ignore it.
 */
export type SheetItem =
  | { kind: 'path'; d: string; stroke?: { width: number; dash?: number[] }; fill?: string; layer?: string }
  /** `size` is the cap height in mm (an em is size / PLAN_FONT_CAP_RATIO); `at` is the baseline's start or middle; `rotation` radians, y down. */
  | { kind: 'text'; at: [number, number]; size: number; text: string; anchor: 'start' | 'middle'; rotation?: number; layer?: string };
export interface PlanSheet {
  width: number;
  height: number;
  items: SheetItem[];
}
export type PlanSheetResult =
  | { ok: true; sheet: PlanSheet }
  /**
   * `part: 'plan'`: no layout leaves room for the plan; `need` is the plan's paper size with its margin and `have` the room the closest layout
   * left for it (paper mm). `part: 'blocks'`: the plan would fit, but the legend and notes do not fit beside it in any layout (`need` and
   * `have` then describe the plan, which fits; a caller should name the legend and notes, not the plan).
   */
  | { ok: false; reason: 'doesNotFit'; part: 'plan' | 'blocks'; need: { w: number; h: number }; have: { w: number; h: number } };

/** Item `layer` of the paper-space parts. */
export const PLAN_SHEET_LAYER = {
  frame: 'SHEET-FRAME',
  title: 'SHEET-TITLE',
  legend: 'SHEET-LEGEND',
  notes: 'SHEET-NOTES',
  levels: 'SHEET-LEVELS',
  scale: 'SHEET-SCALE',
} as const;

/** Layout constants, paper mm. Text sizes are cap heights. */
export const PLAN_SHEET = {
  /** ISO 5457: binding margin on the left, 10 mm on the other sides, 0.7 mm frame line. */
  frameLeft: 20,
  frameMargin: 10,
  frameLine: 0.7,
  /** ISO 7200 width; three rows of 15 mm. */
  titleWidth: 180,
  titleHeight: 45,
  /** Around the plan's geometry (R8), inside its area. */
  planMargin: 5,
  /** Between the plan and the paper-space blocks, and between blocks. */
  gap: 4,
  /** Paper-space blocks (legend, notes) keep this from the frame line. */
  blockInset: 3,
  labelSize: 1.8,
  valueSize: 2.5,
  bigValueSize: 3.5,
  legendTitleSize: 3.5,
  legendSize: 2.5,
  noteSize: 1.8,
  levelSize: 2.5,
  scaleLabelSize: 1.8,
  /** The narrowest the notes column is wrapped to (the 0–5 m / 0–10 m scale bar is 100 mm plus its labels). */
  infoMinWidth: 110,
} as const;

export const PLAN_SHEET_PRINT_NOTE = 'Ölçek yalnızca %100 / gerçek boyut baskıda doğrudur.';
/** D8: 45 % grey poché of cut walls and columns. */
const HATCH_FILL = '#737373';
/** D8: dashed entities, 2 mm dash / 1 mm gap on paper at both scales. */
const DASH = [2, 1];
/** PRO-V2-11: a hidden LED; the pattern of the DXF's DASHDOT at 1/50. */
const DASHDOT = [4, 1, 0.5, 1];
const MIN_STROKE = 0.13;
/** The key of the opening marks of an unfolding. */
const KEY_HEIGHT = 9;
const FIELD_MAX = 60;

// ----- path text -------------------------------------------------------------------------------------------------------------

/** 0.01 mm, never "-0", never an exponent (paper coordinates are below 1000). */
const fmt = (v: number): string => {
  const r = Math.round(v * 100) / 100;
  return String(r === 0 ? 0 : r);
};
const pt = (p: PlanPoint): string => `${fmt(p[0])} ${fmt(p[1])}`;
const polyD = (points: readonly PlanPoint[], closed: boolean): string =>
  points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${pt(p)}`).join(' ') + (closed ? ' Z' : '');

// ----- model primitives (inserts and dimensions expanded) --------------------------------------------------------------------

type Prim =
  | { kind: 'poly'; layer: string; points: PlanPoint[]; closed: boolean; dashed: boolean; dashdot?: boolean; width?: number }
  | { kind: 'arc'; layer: string; centre: PlanPoint; radius: number; from: PlanPoint; to: PlanPoint }
  | { kind: 'hatch'; layer: string; loops: PlanPoint[][] }
  | { kind: 'text'; layer: string; t: PlanTextBoxInput };

type Xf = (p: PlanPoint) => PlanPoint;
const ID: Xf = (p) => p;

/** Flattens an entity into primitives in the drawing frame: an INSERT through its transform, a dimension into its drawn parts. */
function flatten(e: PlanEntity, blocks: ReadonlyMap<string, PlanBlock>, out: Prim[], xf: Xf = ID, scale = 1, rot = 0, layer?: string): void {
  const L = layer ?? e.layer;
  switch (e.kind) {
    case 'polyline': out.push({ kind: 'poly', layer: L, points: e.points.map(xf), closed: e.closed, dashed: e.dashed === true || e.linetype === 'dashed', ...(e.linetype === 'dashdot' ? { dashdot: true } : {}), ...(e.width ? { width: e.width } : {}) }); return;
    case 'line': out.push({ kind: 'poly', layer: L, points: [xf(e.a), xf(e.b)], closed: false, dashed: e.dashed === true }); return;
    // Block arcs are only drawn with a uniform scale (the door leaf, scale [w, ±w]), so the radius scales by |sx|.
    case 'arc': out.push({ kind: 'arc', layer: L, centre: xf(e.centre), radius: e.radius * scale, from: xf(e.from), to: xf(e.to) }); return;
    case 'hatch': out.push({ kind: 'hatch', layer: L, loops: e.loops.map((l) => l.map(xf)) }); return;
    case 'text':
      out.push({ kind: 'text', layer: L, t: { at: xf(e.at), size: e.height * scale, text: e.text, anchor: e.align === 'center' ? 'middle' : 'start', rotation: (e.rotation ?? 0) + rot } });
      return;
    case 'mtext':
      // DXF semantics of the notes MTEXT: top-left attachment, first baseline one text height below the top, pitch LINE_SPACING.
      e.lines.forEach((text, i) => out.push({ kind: 'text', layer: L, t: { at: xf([e.at[0], e.at[1] + e.height * (1 + i * PLAN_NOTE_LINE_SPACING)]), size: e.height * scale, text, anchor: 'start', rotation: rot } }));
      return;
    case 'dimension': {
      const g = dimensionGeometry(e);
      for (const [a, b] of [...g.extension, g.line, ...g.ticks]) out.push({ kind: 'poly', layer: L, points: [xf(a), xf(b)], closed: false, dashed: false });
      out.push({ kind: 'text', layer: L, t: { ...g.text, at: xf(g.text.at), size: g.text.size * scale, rotation: g.text.rotation + rot } });
      return;
    }
    case 'insert': {
      const block = blocks.get(e.block);
      if (!block) return;
      const [sx, sy] = e.scale;
      const c = Math.cos(e.rotation), s = Math.sin(e.rotation);
      // Block point → drawing frame: scale, turn by `rotation` (y-down rotation matrix, as in the DXF writer's axis map), move to `at`.
      const local: Xf = ([x, y]) => { const u = x * sx, v = y * sy; return xf([e.at[0] + u * c - v * s, e.at[1] + u * s + v * c]); };
      for (const be of block.entities) flatten(be, blocks, out, local, scale * Math.abs(sx), rot + e.rotation, L);
      return;
    }
  }
}

// ----- extents (R8) ----------------------------------------------------------------------------------------------------------

interface Box { x0: number; y0: number; x1: number; y1: number }
const emptyBox = (): Box => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
const grow = (b: Box, p: PlanPoint) => {
  if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
  b.x0 = Math.min(b.x0, p[0]); b.y0 = Math.min(b.y0, p[1]); b.x1 = Math.max(b.x1, p[0]); b.y1 = Math.max(b.y1, p[1]);
};
/** The short way from `from` to `to` (as the drawing defines an arc): start angle and signed sweep. */
const arcSweep = (a: Extract<Prim, { kind: 'arc' }>): [number, number] => {
  const a1 = Math.atan2(a.from[1] - a.centre[1], a.from[0] - a.centre[0]);
  const a2 = Math.atan2(a.to[1] - a.centre[1], a.to[0] - a.centre[0]);
  let d = a2 - a1;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  return [a1, d];
};
function primBox(p: Prim, b: Box): void {
  switch (p.kind) {
    case 'poly': p.points.forEach((q) => grow(b, q)); return;
    case 'hatch': p.loops.forEach((l) => l.forEach((q) => grow(b, q))); return;
    case 'text': planTextBox(p.t).forEach((q) => grow(b, q)); return;
    case 'arc': {
      // End points plus every axis extreme the sweep passes (the true bbox of the arc, not of its circle).
      grow(b, p.from); grow(b, p.to);
      const [a1, d] = arcSweep(p);
      for (let k = -4; k <= 4; k++) {
        const theta = (k * Math.PI) / 2;
        const t = d >= 0 ? theta - a1 : a1 - theta;
        const rel = ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        if (rel <= Math.abs(d)) grow(b, [p.centre[0] + p.radius * Math.cos(theta), p.centre[1] + p.radius * Math.sin(theta)]);
      }
    }
  }
}

// ----- paper-space blocks ----------------------------------------------------------------------------------------------------

/** Items of a block laid out at (0, 0); placed later by an offset. */
interface Laid { w: number; h: number; fills: SheetItem[]; strokes: SheetItem[]; texts: SheetItem[] }
const text = (at: PlanPoint, size: number, t: string, layer: string, anchor: 'start' | 'middle' = 'start'): SheetItem => ({ kind: 'text', at: [at[0], at[1]], size, text: t, anchor, layer });
const stroke = (d: string, width: number, layer: string): SheetItem => ({ kind: 'path', d, stroke: { width }, layer });

function moveItem(it: SheetItem, dx: number, dy: number): SheetItem {
  if (it.kind === 'text') return { ...it, at: [it.at[0] + dx, it.at[1] + dy] };
  // Re-emit the path with every coordinate pair moved (arc radii, rotation and flags stay).
  const tok = it.d.split(' ');
  const outTok: string[] = [];
  for (let i = 0; i < tok.length;) {
    const c = tok[i++]!;
    outTok.push(c);
    if (c === 'M' || c === 'L') { outTok.push(fmt(Number(tok[i]) + dx), fmt(Number(tok[i + 1]) + dy)); i += 2; }
    else if (c === 'A') { outTok.push(...tok.slice(i, i + 5), fmt(Number(tok[i + 5]) + dx), fmt(Number(tok[i + 6]) + dy)); i += 7; }
  }
  return { ...it, d: outTok.join(' ') };
}

/** Rows of the furniture legend (R1): the drawing's rows and its clipping, with the model columns turned into paper columns. */
function legendBlock(rows: PlanDrawing['furnitureLegend']): Laid | null {
  if (rows.length === 0) return null;
  const L = PLAN_SHEET_LAYER.legend;
  const size = PLAN_SHEET.legendSize;
  // The rows were clipped at PLAN_FURNITURE_LEGEND_TEXT_HEIGHT against the model columns: the same ratio keeps them inside these.
  const f = size / PLAN_FURNITURE_LEGEND_TEXT_HEIGHT;
  const cols = PLAN_FURNITURE_LEGEND_COLUMNS.map((c) => c * f);
  const pitch = size * PLAN_NOTE_LINE_SPACING;
  const texts: SheetItem[] = [text([0, PLAN_SHEET.legendTitleSize], PLAN_SHEET.legendTitleSize, 'MOBİLYA LEJANDI', L)];
  const headerY = PLAN_SHEET.legendTitleSize + 2 * size;
  PLAN_FURNITURE_LEGEND_HEADER.forEach((h, c) => texts.push(text([cols[c]!, headerY], size, h, L)));
  // The rows start 1 mm lower than the line pitch alone would put them, so the rule under the header clears their cap tops.
  const rowsY = headerY + 1;
  rows.forEach((r, k) => [String(r.number), r.name, r.vendor, r.size, String(r.count)].forEach((t, c) => texts.push(text([cols[c]!, rowsY + pitch * (k + 1)], size, t, L))));
  const w = cols[4]! + Math.max(planTextWidth(PLAN_FURNITURE_LEGEND_HEADER[4], size), ...rows.map((r) => planTextWidth(String(r.count), size)));
  // A thin rule between the header's descenders and the first row's cap tops.
  const ruleY = headerY + 1.2;
  const h = rowsY + pitch * rows.length + size * 0.4;
  return { w, h, fills: [], strokes: [stroke(polyD([[0, ruleY], [w, ruleY]], false), MIN_STROKE, L)], texts };
}

/** PRO-V2-11: the legend of a ceiling plan: a symbol or a line type, what it is, and how many or how long. */
function symbolLegendBlock(rows: NonNullable<PlanDrawing['symbolLegend']>, layers: PlanDrawing['layers']): Laid {
  const L = PLAN_SHEET_LAYER.legend, size = PLAN_SHEET.legendSize;
  const [middle, textX, quantityX] = PLAN_SYMBOL_LEGEND.columns.map((c) => c / 50) as [number, number, number], pitch = PLAN_SYMBOL_LEGEND.pitch / 50;
  const headerY = PLAN_SHEET.legendTitleSize + 2 * size, ruleY = headerY + 1.2;
  const texts: SheetItem[] = [text([0, PLAN_SHEET.legendTitleSize], PLAN_SHEET.legendTitleSize, PLAN_SYMBOL_LEGEND.title, L)];
  PLAN_SYMBOL_LEGEND.header.forEach((h, c) => texts.push(text([[0, textX, quantityX][c]!, headerY], size, h, L)));
  const w = quantityX + Math.max(planTextWidth(PLAN_SYMBOL_LEGEND.header[2], size), ...rows.map((r) => planTextWidth(r.quantity, size)));
  const strokes: SheetItem[] = [stroke(polyD([[0, ruleY], [w, ruleY]], false), MIN_STROKE, L)];
  const widthOf = new Map(layers.map((l) => [l.name, Math.max(MIN_STROKE, l.lineweight / 100)]));
  rows.forEach((r, i) => {
    const y = headerY + 1 + pitch * (i + 1), at = ([x, dy]: PlanPoint): PlanPoint => [middle + x / 50, y - size / 2 + dy / 50];
    for (const e of r.symbol) {
      if (e.kind !== 'polyline' && e.kind !== 'line') continue;
      const points = e.kind === 'line' ? [e.a, e.b] : e.points, dash = e.kind === 'polyline' && e.linetype === 'dashdot' ? DASHDOT : e.dashed ? DASH : null;
      strokes.push({ kind: 'path', d: polyD(points.map(at), e.kind === 'polyline' && e.closed), stroke: { width: e.kind === 'polyline' && e.width ? e.width / 50 : widthOf.get(e.layer) ?? MIN_STROKE, ...(dash ? { dash: [...dash] } : {}) }, layer: L });
    }
    texts.push(text([textX, y], size, r.text, L));
    if (r.quantity) texts.push(text([quantityX, y], size, r.quantity, L));
  });
  return { w, h: headerY + 1 + pitch * rows.length + size * 0.4, fills: [], strokes, texts };
}

/** Greedy word wrap by drawn width; a word wider than the line is clipped with "…". */
function wrapByWidth(line: string, width: number, size: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const word of line.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (cur && planTextWidth(next, size) > width) { out.push(cur); cur = word; } else cur = next;
  }
  if (cur) out.push(cur);
  return out.map((l) => (planTextWidth(l, size) > width ? clipPlanText(l, width, size) : l));
}

/** Level marks, the graphic scale bar with the print note (D4), then the notes, wrapped to `width`. */
function infoBlock(drawing: PlanDrawing, scale: PlanSheetOptions['scale'], width: number): Laid {
  const fills: SheetItem[] = [], strokes: SheetItem[] = [], texts: SheetItem[] = [];
  let y = 0;
  // Level marks: the drawing's level-mark symbol at 1/50 size (a 4.8 mm triangle on a 10 mm line), then "±0,00  Zemin".
  const mark = PLAN_BLOCKS.find((b) => b.name === 'ROLOVE_LEVELMARK')!;
  for (const l of drawing.levelMarks) {
    y += 5;
    const at: PlanPoint = [5, y];
    for (const e of mark.entities) {
      const m = (p: PlanPoint): PlanPoint => [at[0] + p[0] / 50, at[1] + p[1] / 50];
      if (e.kind === 'polyline') strokes.push(stroke(polyD(e.points.map(m), e.closed), MIN_STROKE, PLAN_SHEET_LAYER.levels));
      if (e.kind === 'line') strokes.push(stroke(polyD([m(e.a), m(e.b)], false), MIN_STROKE, PLAN_SHEET_LAYER.levels));
    }
    texts.push(text([12, y], PLAN_SHEET.levelSize, clipPlanText(`${l.kot}  ${l.name}`, width - 12, PLAN_SHEET.levelSize), PLAN_SHEET_LAYER.levels));
    y += 2;
  }
  // PRO-V2-13: what a mark on a door means, right of the levels.
  if (drawing.openingKey) {
    const x = drawing.levelMarks.length > 0 ? 18 + Math.max(...drawing.levelMarks.map((l) => planTextWidth(`${l.kot}  ${l.name}`, PLAN_SHEET.levelSize))) : 0, foot = Math.max(y, KEY_HEIGHT);
    const at = ([u, v]: PlanPoint): PlanPoint => [x + u / 50, foot + v / 50], widthOf = new Map(drawing.layers.map((l) => [l.name, Math.max(MIN_STROKE, l.lineweight / 100)]));
    for (const e of drawing.openingKey) {
      if (e.kind === 'text') texts.push(text(at(e.at), e.height / 50, e.text, e.layer));
      if (e.kind === 'line') strokes.push({ kind: 'path', d: polyD([at(e.a), at(e.b)], false), stroke: { width: widthOf.get(e.layer) ?? MIN_STROKE, ...(e.dashed ? { dash: [...DASH] } : {}) }, layer: e.layer });
      if (e.kind === 'polyline') strokes.push(stroke(polyD(e.points.map(at), e.closed), widthOf.get(e.layer) ?? MIN_STROKE, e.layer));
    }
    y = foot;
  }
  // Scale bar: 1 m segments of 1000 / scale mm (50 mm at 1/20, 20 mm at 1/50, 10 mm at 1/100), 100 mm of them, alternately filled.
  const S = PLAN_SHEET_LAYER.scale;
  if (drawing.levelMarks.length > 0 || drawing.openingKey) y += PLAN_SHEET.gap;
  y += PLAN_SHEET.scaleLabelSize;
  texts.push(text([0, y], PLAN_SHEET.scaleLabelSize, `Ölçek 1/${scale}`, S));
  y += 1.5;
  const step = 1000 / scale, n = scale / 10, barH = 2;
  for (let i = 0; i < n; i++) {
    const r = polyD([[i * step, y], [(i + 1) * step, y], [(i + 1) * step, y + barH], [i * step, y + barH]], true);
    if (i % 2 === 0) fills.push({ kind: 'path', d: r, fill: '#000000', layer: S });
    strokes.push(stroke(r, MIN_STROKE, S));
  }
  y += barH + 1.2 + PLAN_SHEET.scaleLabelSize;
  for (let i = 0; i <= n; i++) texts.push(text([i * step, y], PLAN_SHEET.scaleLabelSize, i === n ? `${n} m` : String(i), S, 'middle'));
  // Notes: the print note first (R10), then the drawing's notes (the export notice among them), wrapped to the column.
  const pitch = PLAN_SHEET.noteSize * PLAN_NOTE_LINE_SPACING;
  y += PLAN_SHEET.gap;
  const lines = [PLAN_SHEET_PRINT_NOTE, ...drawing.notes].flatMap((l) => wrapByWidth(l, width, PLAN_SHEET.noteSize));
  lines.forEach((l, i) => texts.push(text([0, y + PLAN_SHEET.noteSize + i * pitch], PLAN_SHEET.noteSize, l, PLAN_SHEET_LAYER.notes)));
  y += PLAN_SHEET.noteSize + Math.max(0, lines.length - 1) * pitch + PLAN_SHEET.noteSize * 0.4;
  return { w: width, h: y, fills, strokes, texts };
}

/** The title block (D9, D10), top-left at (0, 0): 180 × 45 mm, three rows of 15 mm. */
function titleBlock(o: PlanSheetOptions): Laid {
  const T = PLAN_SHEET_LAYER.title;
  const f = o.fields;
  const cut = (s: string) => [...s.trim()].slice(0, FIELD_MAX).join('');
  type Cell = [label: string, value: string, x: number, y: number, w: number, size: number];
  const cells: Cell[] = [
    ['Proje', cut(f.project), 0, 0, 110, PLAN_SHEET.bigValueSize],
    ['Müşteri', cut(f.client), 110, 0, 70, PLAN_SHEET.valueSize],
    ['Pafta adı', cut(f.sheetName), 0, 15, 110, PLAN_SHEET.bigValueSize],
    ['Ölçek', `1/${o.scale}`, 110, 15, 35, PLAN_SHEET.valueSize],
    ['Tarih', cut(f.date), 145, 15, 35, PLAN_SHEET.valueSize],
    ['Çizen', cut(f.drawnBy), 0, 30, 70, PLAN_SHEET.valueSize],
    ['Revizyon', cut(f.revision), 70, 30, 30, PLAN_SHEET.valueSize],
    ['Pafta no', `${f.pageNo}/${f.pageCount}`, 100, 30, 30, PLAN_SHEET.valueSize],
  ];
  const strokes: SheetItem[] = [stroke(polyD([[0, 0], [180, 0], [180, 45], [0, 45]], true), 0.5, T)];
  const inner = [[[0, 15], [180, 15]], [[0, 30], [180, 30]], [[110, 0], [110, 30]], [[145, 15], [145, 30]], [[70, 30], [70, 45]], [[100, 30], [100, 45]], [[130, 30], [130, 45]]] as PlanPoint[][];
  for (const l of inner) strokes.push(stroke(polyD(l, false), 0.25, T));
  const texts: SheetItem[] = [];
  const pad = 1.5;
  for (const [label, value, x, y, w, size] of cells) {
    texts.push(text([x + pad, y + pad + PLAN_SHEET.labelSize], PLAN_SHEET.labelSize, label, T));
    // Values clipped by their drawn width (Liberation Sans metrics, the font both renderers use) to stay inside the cell.
    if (value) texts.push(text([x + pad, y + 15 - 3], size, clipPlanText(value, w - 2 * pad, size), T));
  }
  texts.push(text([155, 30 + 15 / 2 + PLAN_SHEET.labelSize / 2], PLAN_SHEET.labelSize, 'Renoda', T, 'middle'));
  return { w: 180, h: 45, fills: [], strokes, texts };
}

// ----- layout ----------------------------------------------------------------------------------------------------------------

interface Placement { plan: PlanPoint; blocks: { laid: Laid; at: PlanPoint }[] }
interface Attempt { fits: boolean; planFits: boolean; have: { w: number; h: number }; placement?: Placement }

/**
 * Tries the layouts of R1 on one paper orientation, in order, and returns the first that fits:
 *   (a) a 180 mm column at the right above the title block holds the legend and the notes; the plan gets the rest;
 *   (b) a band under the plan, left of the title block, holds them stacked; the plan gets the full frame width above it;
 *   (c) the legend in that band and the notes in a column right of the plan (as wide as the plan leaves, at least 110 mm);
 *   (d) the notes in the band and the legend in that column.
 * (c) and (d) are additions to R1: a 12 × 9 m flat at 1/50 is 250 mm wide with its margin, wider than (a) leaves on A3 (210 mm), and
 * its 15-row legend stacked under the notes is taller than (b) leaves; split between the two places it fits (the R1 acceptance).
 * PRO-V2-11: a ceiling plan (`stacked`) has one more, (e): both in the column right of the plan. Its legend is short, but too wide for the band of an A4.
 * The plan always sits at the top-left of the frame.
 */
function layout(W: number, H: number, need: { w: number; h: number }, legend: Laid | null, info: (w: number) => Laid, stacked = false): Attempt[] {
  const fx0 = PLAN_SHEET.frameLeft, fy0 = PLAN_SHEET.frameMargin, fx1 = W - PLAN_SHEET.frameMargin, fy1 = H - PLAN_SHEET.frameMargin;
  const tbx0 = fx1 - PLAN_SHEET.titleWidth, tby0 = fy1 - PLAN_SHEET.titleHeight;
  const g = PLAN_SHEET.gap, pad = PLAN_SHEET.blockInset;
  // Paper-space blocks keep `pad` from the frame line and `gap` from the title block and the plan's area.
  const bx0 = fx0 + pad, by0 = fy0 + pad, bx1 = fx1 - pad, by1 = fy1 - pad;
  const fw = fx1 - fx0, fh = fy1 - fy0;
  const bandW = tbx0 - g - bx0;
  const colMaxH = tby0 - g - by0;
  /** Height left for the plan above `bottom`, and above the title block when the plan reaches over it. */
  const planH = (bottom: number) => Math.min(bottom - fy0, need.w > tbx0 - g - fx0 ? tby0 - g - fy0 : Infinity);
  const stack = (blocks: Laid[], x: number, y: number) => {
    const out: { laid: Laid; at: PlanPoint }[] = [];
    for (const b of blocks) { out.push({ laid: b, at: [x, y] }); y += b.h + g; }
    return out;
  };
  const height = (blocks: Laid[]) => blocks.reduce((sum, b) => sum + b.h, 0) + g * Math.max(0, blocks.length - 1);
  const attempts: Attempt[] = [];
  const plan: PlanPoint = [fx0, fy0];

  // (a) right column, the title block's width.
  {
    const colX = tbx0 + pad, colW = bx1 - colX;
    const blocks = [...(legend ? [legend] : []), info(colW)];
    const have = { w: tbx0 - g - fx0, h: fh };
    const blocksFit = blocks.every((b) => b.w <= colW + 1e-9) && height(blocks) <= colMaxH;
    const planFits = need.w <= have.w && need.h <= have.h;
    attempts.push({ fits: blocksFit && planFits, planFits, have, placement: { plan, blocks: stack(blocks, colX, by0) } });
  }
  // (b) band under the plan, left of the title block.
  if (bandW >= PLAN_SHEET.infoMinWidth) {
    const blocks = [...(legend ? [legend] : []), info(bandW)];
    const top = by1 - height(blocks);
    const have = { w: fw, h: planH(top - g) };
    const blocksFit = blocks.every((b) => b.w <= bandW + 1e-9);
    const planFits = need.w <= have.w && need.h <= have.h;
    attempts.push({ fits: blocksFit && planFits, planFits, have, placement: { plan, blocks: stack(blocks, bx0, top) } });
  }
  // (c) legend in the band, notes in a column right of the plan; (d) the other way round.
  const colX = fx0 + need.w + g;
  const colW = bx1 - colX;
  const notesInColumn = { col: () => [info(Math.max(colW, PLAN_SHEET.infoMinWidth))], band: legend ? [legend] : [], colMin: PLAN_SHEET.infoMinWidth };
  const variants = legend ? [notesInColumn, { col: () => [legend], band: [info(Math.max(bandW, PLAN_SHEET.infoMinWidth))], colMin: legend.w }] : [notesInColumn];
  if (legend && stacked) variants.push({ col: () => [legend, info(Math.max(colW, PLAN_SHEET.infoMinWidth))], band: [], colMin: Math.max(legend.w, PLAN_SHEET.infoMinWidth) });
  for (const v of variants) {
    const colBlocks = v.col(), bandBlocks = v.band, colMin = v.colMin;
    const top = bandBlocks.length > 0 ? by1 - height(bandBlocks) : fy1;
    const have = { w: bx1 - colMin - g - fx0, h: planH(bandBlocks.length > 0 ? top - g : fy1) };
    const colFits = colW >= colMin - 1e-9 && colBlocks.every((b) => b.w <= colW + 1e-9) && height(colBlocks) <= colMaxH;
    const bandFits = bandBlocks.every((b) => b.w <= bandW + 1e-9);
    // The band (left, bottom) and the column (right, top) must not meet in the corner between them.
    const bandRight = bx0 + Math.max(0, ...bandBlocks.map((b) => b.w));
    const clear = bandBlocks.length === 0 || bandRight + g <= colX || by0 + height(colBlocks) + g <= top;
    const planFits = need.w <= have.w && need.h <= have.h;
    attempts.push({
      fits: colFits && bandFits && clear && planFits,
      planFits,
      have,
      placement: { plan, blocks: [...stack(colBlocks, colX, by0), ...stack(bandBlocks, bx0, top)] },
    });
  }
  return attempts;
}

/** The sheet of a drawing built with `{ sheet: true, annotationScale: scale / 50 }`, or why it does not fit. */
export function planSheet(drawing: PlanDrawing, options: PlanSheetOptions): PlanSheetResult {
  if (!drawing.sheet) throw new Error('planSheet: build the drawing with { sheet: true }');
  const k = options.scale / 50;
  if (drawing.annotationScale !== k) throw new Error(`planSheet: annotationScale ${drawing.annotationScale} does not match 1/${options.scale} (expected ${k})`);
  const s = options.scale;

  const blocks = new Map(drawing.blocks.map((b) => [b.name, b]));
  const prims: Prim[] = [];
  for (const e of drawing.entities) flatten(e, blocks, prims);
  const box = emptyBox();
  for (const p of prims) primBox(p, box);
  if (!Number.isFinite(box.x0)) Object.assign(box, { x0: 0, y0: 0, x1: 0, y1: 0 });
  const m = PLAN_SHEET.planMargin;
  const need = { w: (box.x1 - box.x0) / s + 2 * m, h: (box.y1 - box.y0) / s + 2 * m };

  const legend = drawing.symbolLegend?.length ? symbolLegendBlock(drawing.symbolLegend, drawing.layers) : legendBlock(drawing.furnitureLegend);
  const info = (w: number) => infoBlock(drawing, options.scale, w);
  const { w: PW, h: PH } = PAPER[options.paper];
  let best: Attempt | null = null;
  let planOnly: Attempt | null = null;
  let chosen: { W: number; H: number; placement: Placement } | null = null;
  // D3: landscape unless only portrait fits.
  for (const [W, H] of [[PW, PH], [PH, PW]] as const) {
    for (const a of layout(W, H, need, legend, info, Boolean(drawing.symbolLegend?.length))) {
      if (a.fits && a.placement) { chosen = { W, H, placement: a.placement }; break; }
      if (a.planFits && !planOnly) planOnly = a;
      const over = (x: Attempt) => Math.max(need.w - x.have.w, need.h - x.have.h);
      if (!best || over(a) < over(best)) best = a;
    }
    if (chosen) break;
  }
  if (!chosen) {
    // The plan has room in some layout: what does not fit is the legend and notes, and saying the plan needs more room would be false.
    if (planOnly) return { ok: false, reason: 'doesNotFit', part: 'blocks', need, have: { ...planOnly.have } };
    const have = best ? { w: Math.max(0, best.have.w), h: Math.max(0, best.have.h) } : { w: 0, h: 0 };
    return { ok: false, reason: 'doesNotFit', part: 'plan', need, have };
  }

  const { W, H, placement } = chosen;
  const fills: SheetItem[] = [], strokes: SheetItem[] = [], texts: SheetItem[] = [];
  // The plan at exactly 1:scale: paper = plan origin + (model − bbox min) / scale.
  const ox = placement.plan[0] + m, oy = placement.plan[1] + m;
  const P = (p: PlanPoint): PlanPoint => [ox + (p[0] - box.x0) / s, oy + (p[1] - box.y0) / s];
  const lw = new Map(drawing.layers.map((l) => [l.name, l.lineweight]));
  const strokeOf = (layer: string, dashed: boolean, dashdot = false) => {
    const width = Math.max(MIN_STROKE, (lw.get(layer) ?? 25) / 100);
    return dashdot ? { width, dash: [...DASHDOT] } : dashed ? { width, dash: [...DASH] } : { width };
  };
  for (const p of prims) {
    switch (p.kind) {
      case 'poly':
        if (p.points.length >= 2) strokes.push({ kind: 'path', d: polyD(p.points.map(P), p.closed), stroke: { ...strokeOf(p.layer, p.dashed, p.dashdot), ...(p.width ? { width: p.width / s } : {}) }, layer: p.layer });
        break;
      case 'hatch': {
        const d = p.loops.filter((l) => l.length >= 3).map((l) => polyD(l.map(P), true)).join(' ');
        // The dot of a leader is ink, not a cut wall.
        if (d) fills.push({ kind: 'path', d, fill: p.layer === PLAN_CEILING_LAYER.text ? '#000000' : HATCH_FILL, layer: p.layer });
        break;
      }
      case 'arc': {
        const [, d] = arcSweep(p);
        // y down: SVG's sweep flag 1 runs towards increasing angle in this frame, which is the sign of the short sweep.
        strokes.push({ kind: 'path', d: `M ${pt(P(p.from))} A ${fmt(p.radius / s)} ${fmt(p.radius / s)} 0 0 ${d >= 0 ? 1 : 0} ${pt(P(p.to))}`, stroke: strokeOf(p.layer, false), layer: p.layer });
        break;
      }
      case 'text': {
        const at = P(p.t.at);
        const item: SheetItem = { kind: 'text', at: [at[0], at[1]], size: p.t.size / s, text: p.t.text, anchor: p.t.anchor, layer: p.layer };
        if (p.t.rotation) item.rotation = p.t.rotation;
        texts.push(item);
        break;
      }
    }
  }

  const place = (l: Laid, at: PlanPoint) => {
    fills.push(...l.fills.map((i) => moveItem(i, at[0], at[1])));
    strokes.push(...l.strokes.map((i) => moveItem(i, at[0], at[1])));
    texts.push(...l.texts.map((i) => moveItem(i, at[0], at[1])));
  };
  for (const b of placement.blocks) place(b.laid, b.at);
  const fx0 = PLAN_SHEET.frameLeft, fy0 = PLAN_SHEET.frameMargin, fx1 = W - PLAN_SHEET.frameMargin, fy1 = H - PLAN_SHEET.frameMargin;
  place(titleBlock(options), [fx1 - PLAN_SHEET.titleWidth, fy1 - PLAN_SHEET.titleHeight]);
  strokes.push(stroke(polyD([[fx0, fy0], [fx1, fy0], [fx1, fy1], [fx0, fy1]], true), PLAN_SHEET.frameLine, PLAN_SHEET_LAYER.frame));

  // R6: every fill first (the poché must not cover half of each wall stroke), then every stroke, then every text.
  return { ok: true, sheet: { width: W, height: H, items: [...fills, ...strokes, ...texts] } };
}

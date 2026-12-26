import type { LengthUnit } from './length';
import type { PlanDrawing } from './planDrawing';
import { PLAN_TEXT_DESCENDER } from './planAnnotation';
import { PAPER, PLAN_SHEET, planSheet, type PlanSheet, type PlanSheetFields, type PlanSheetPaper, type PlanSheetResult } from './planSheet';
import { PLAN_NAME_TEXT_HEIGHT, PLAN_TEXT_HEIGHT, type PlanEntity, type PlanPoint } from './planShell';
import { planTextWidth } from './planTextMetrics';
import { drawWall, finishUnfolding, PLAN_UNFOLDING_LAYER, pointsOf, unfoldingName, unfoldingNumbers, type UnfoldingTextScale } from './planUnfolding';
import { unfoldingNotes, type OpeningMark } from './planUnfoldingNotes';
import { unfoldingView, type UnfoldingView, type UnfoldingWall, type WallUnfoldingInput } from './wallUnfolding';

/**
 * PRO-V2-13 §14: several walls of a room in one file, beside each other in rows, on one page or several. Each wall is drawn as in a file of its own and
 * then moved; nothing is joined at a corner. Pure.
 */

/** 1/20, 1/50, 1/100 and the size of the texts in the drawing at each. */
const TEXT_SCALE = { 20: 0.4, 50: 1, 100: 2 } as const;
export type UnfoldingSheetScale = keyof typeof TEXT_SCALE;
/** Between two walls and between two rows, in the drawing at 1/50: 10 mm on paper. */
const GAP = 500;

/**
 * §14.2: the order of the chosen walls as somebody sees them who turns to the right: the right end of a wall is the left end of the next. The row
 * begins after the longest run of walls of the room that are not chosen (of two equal ones, where the smaller number begins) and goes round once.
 * The faces of interior walls follow in the order given. `count`: the walls of the room.
 */
export function unfoldingOrder(walls: readonly UnfoldingWall[], count: number): UnfoldingWall[] {
  const chosen = walls.filter((w) => typeof w === 'number').sort((a, b) => a - b), has = new Set(chosen);
  const before = (w: number): number => { let n = 0; while (n < count && !has.has((w - 1 - n + 2 * count) % count)) n += 1; return n; };
  const longest = Math.max(0, ...chosen.map(before)), first = chosen.findIndex((w) => before(w) === longest);
  return [...chosen.slice(first), ...chosen.slice(0, first), ...walls.filter((w) => typeof w !== 'number')];
}

/** A wall that is drawn, with its name under it; `box` holds all of it but the name. */
interface Block { view: UnfoldingView; entities: PlanEntity[]; marks: ReadonlySet<OpeningMark> | null; box: { x0: number; x1: number; y0: number; y1: number }; name: string; beside: { text: string; x: number }[] }

function blocksOf(input: WallUnfoldingInput, views: readonly UnfoldingView[], numbers: ReadonlyMap<string, number>, k: UnfoldingTextScale, unit: LengthUnit, marks: boolean): Block[] {
  const inFile = new Set(views.map((v) => v.wall)), count = input.room.floorPolygon.length;
  return views.map((view): Block => {
    const { entities, marks: drawn } = drawWall(view, numbers, { k, unit, marks }), box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
    for (const e of entities) for (const [x, y] of pointsOf(e)) { box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x); box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y); }
    const { wall, name } = view, next = (step: number): number | null => { const w = typeof wall === 'number' ? (wall + step + count) % count : null; return w !== null && inFile.has(w) ? w + 1 : null; };
    const left = next(-1), right = next(1), nameEnd = planTextWidth(name, PLAN_NAME_TEXT_HEIGHT * k);
    // The name is there whatever the length of the wall, since the levels beside it reach further; the neighbours only where they have room.
    let end = nameEnd;
    const beside = [...(left === null ? [] : [`← Duvar ${left}`]), ...(right === null ? [] : [`Duvar ${right} →`])].map((text) => { const x = end + 2 * PLAN_TEXT_HEIGHT * k; end = x + planTextWidth(text, PLAN_TEXT_HEIGHT * k); return { text, x }; });
    const kept = end <= box.x1;
    return { view, entities, marks: drawn, box, name, beside: kept ? beside : [] };
  });
}

const moved = (e: PlanEntity, dx: number, dy: number): PlanEntity => {
  const m = ([x, y]: PlanPoint): PlanPoint => [x + dx, y + dy];
  switch (e.kind) {
    case 'polyline': return { ...e, points: e.points.map(m) };
    case 'hatch': return { ...e, loops: e.loops.map((l) => l.map(m)) };
    case 'line': case 'dimension': return { ...e, a: m(e.a), b: m(e.b) };
    case 'arc': return { ...e, centre: m(e.centre), from: m(e.from), to: m(e.to) };
    default: return { ...e, at: m(e.at) };
  }
};

/** Rows of walls no wider than `limit` (a wall that is wider by itself has a row of its own), with their size. */
interface Rows { rows: Block[][]; w: number; h: number }
const widthOf = (b: Block): number => b.box.x1 - b.box.x0;
const rowWidth = (row: readonly Block[], k: number): number => row.reduce((sum, b) => sum + widthOf(b), 0) + GAP * k * (row.length - 1);
/** Above the floor line of a row, and from it to under the names. */
const heightsOf = (row: readonly Block[], k: number) => {
  const foot = Math.max(...row.map((b) => b.box.y1)), base = foot + (PLAN_TEXT_HEIGHT + PLAN_NAME_TEXT_HEIGHT) * k;
  return { up: Math.max(...row.map((b) => -b.box.y0)), base, down: base + PLAN_NAME_TEXT_HEIGHT * PLAN_TEXT_DESCENDER * k };
};
function rowsOf(blocks: readonly Block[], limit: number, k: number): Rows {
  const rows: Block[][] = [];
  for (const b of blocks) {
    const last = rows[rows.length - 1];
    if (last && rowWidth([...last, b], k) <= limit) last.push(b); else rows.push([b]);
  }
  const h = rows.reduce((sum, row) => { const { up, down } = heightsOf(row, k); return sum + up + down; }, 0) + GAP * k * (rows.length - 1);
  return { rows, w: Math.max(...rows.map((r) => rowWidth(r, k))), h };
}

interface Kit { input: WallUnfoldingInput; numbers: ReturnType<typeof unfoldingNumbers>; title: string; k: UnfoldingTextScale; unit: LengthUnit; sheet: boolean }
/** One page: the rows under each other, each on one floor line. The first wall begins at x = 0 and its floor is at y = 0. */
function drawRows({ input, numbers, title, k, unit, sheet }: Kit, { rows }: Rows, paged: boolean): PlanDrawing {
  const entities: PlanEntity[] = [], blocks = rows.flat(), views = blocks.map((b) => b.view), start = blocks[0]!.box.x0;
  let floor = 0;
  rows.forEach((row, i) => {
    const { up, base } = heightsOf(row, k);
    if (i > 0) floor += heightsOf(rows[i - 1]!, k).down + GAP * k + up;
    let x = start;
    for (const b of row) {
      const dx = x - b.box.x0, layer = PLAN_UNFOLDING_LAYER.text;
      for (const e of b.entities) entities.push(moved(e, dx, floor));
      entities.push({ kind: 'text', layer, at: [dx, floor + base], height: PLAN_NAME_TEXT_HEIGHT * k, text: b.name });
      for (const n of b.beside) entities.push({ kind: 'text', layer, at: [dx + n.x, floor + base], height: PLAN_TEXT_HEIGHT * k, text: n.text });
      x += widthOf(b) + GAP * k;
    }
  });
  const sets = blocks.flatMap((b) => (b.marks ? [b.marks] : [])), marks = sets.length === 0 ? null : new Set<OpeningMark>(sets.flatMap((s) => [...s]));
  const notes = unfoldingNotes(input, views, numbers.numbers, unit, marks, { paged, neighbours: blocks.some((b) => b.beside.length > 0) });
  return finishUnfolding({ title, entities, marks, notes, furnitureLegend: numbers.legendOf(views), top: Math.max(...views.flatMap((v) => v.ceiling.flatMap((e) => e.y))), k, sheet });
}

export interface UnfoldingsOptions {
  /** What the walls are together, for the title: "dolaplı duvarlar". */
  name: string;
  unit?: LengthUnit;
}
/** All walls in one row, for the DXF. */
export function wallUnfoldings(input: WallUnfoldingInput, walls: readonly UnfoldingWall[], { name, unit = 'cm' }: UnfoldingsOptions): PlanDrawing {
  const views = unfoldingOrder(walls, input.room.floorPolygon.length).map((w) => unfoldingView(input, w)), numbers = unfoldingNumbers(input, views);
  return drawRows({ input, numbers, title: unfoldingName(input.roomName, name), k: 1, unit, sheet: false }, rowsOf(blocksOf(input, views, numbers.numbers, 1, unit, true), Infinity, 1), false);
}

export interface UnfoldingPagesOptions extends UnfoldingsOptions {
  paper: PlanSheetPaper;
  scale: 'auto' | UnfoldingSheetScale;
  fields: Omit<PlanSheetFields, 'sheetName' | 'pageNo' | 'pageCount'>;
}
type Refusal = Extract<PlanSheetResult, { ok: false }>;
export type UnfoldingPages = { ok: true; sheets: PlanSheet[]; scale: UnfoldingSheetScale; title: string } | (Refusal & { wall: UnfoldingWall });

/**
 * §14.4: the sheets of several walls, all at one scale. `auto`: 1/20 on one page, 1/50 on one page, 1/50 on several, then 1/100. A refusal names the
 * first wall that does not fit alone; the caller has the name in its own language.
 */
export function unfoldingPages(input: WallUnfoldingInput, walls: readonly UnfoldingWall[], { name, unit = 'cm', paper, scale: asked, fields }: UnfoldingPagesOptions): UnfoldingPages {
  const views = unfoldingOrder(walls, input.room.floorPolygon.length).map((w) => unfoldingView(input, w)), numbers = unfoldingNumbers(input, views), title = unfoldingName(input.roomName, name);
  const { frameLeft, frameMargin, planMargin } = PLAN_SHEET, { w: long, h: short } = PAPER[paper], inside = (across: number) => across - frameLeft - frameMargin - 2 * planMargin, upright = (down: number) => down - 2 * frameMargin - 2 * planMargin;
  /** The room for the walls on both ways to turn the paper, before the legend and the notes. */
  const frames = [{ w: inside(long), h: upright(short) }, { w: inside(short), h: upright(long) }] as const;

  const at = (scale: UnfoldingSheetScale) => {
    const k = TEXT_SCALE[scale], kit: Kit = { input, numbers, title, k, unit, sheet: true };
    let made: Block[] | null = null;
    const all = () => (made ??= blocksOf(input, views, numbers.numbers, k, unit, scale === 20));
    const sheetOf = (drawing: PlanDrawing, pageNo: number, pageCount: number) => planSheet(drawing, { paper, scale, fields: { ...fields, sheetName: title, pageNo, pageCount } });
    /** The blocks on one page: in as few rows as fit the frame, then in narrower ones, which leave room beside them. */
    const page = (blocks: readonly Block[], paged: boolean): PlanDrawing | null => {
      const widest = Math.max(...blocks.map(widthOf));
      for (let limit = frames[0].w * scale; limit >= widest;) {
        const rows = rowsOf(blocks, limit, k);
        if (frames.some((f) => rows.w <= f.w * scale && rows.h <= f.h * scale)) {
          const drawing = drawRows(kit, rows, paged);
          if (sheetOf(drawing, 1, 1).ok) return drawing;
        }
        limit = rows.w - 1e-6;
      }
      return null;
    };
    const result = (drawings: readonly PlanDrawing[]): UnfoldingPages => ({
      ok: true, scale, title, sheets: drawings.map((d, i) => { const r = sheetOf(d, i + 1, drawings.length); if (!r.ok) throw new Error('a page that fitted does not fit'); return r.sheet; }),
    });
    return {
      onePage: (): UnfoldingPages | null => {
        // Not worth drawing: the bare walls are too long or too large for the paper.
        const bare = views.reduce((sum, v) => sum + v.length * Math.min(...v.ceiling.flatMap((e) => e.y)), 0) * (1000 / scale) ** 2;
        if (views.some((v) => (v.length * 1000) / scale > frames[0].w) || bare > frames[0].w * frames[0].h) return null;
        const drawing = page(all(), false);
        return drawing && result([drawing]);
      },
      several: (): UnfoldingPages => {
        const blocks = all();
        for (const b of blocks) {
          const alone = sheetOf(drawRows(kit, rowsOf([b], Infinity, k), true), 1, 1);
          if (!alone.ok) return { ...alone, wall: b.view.wall };
        }
        const pages: PlanDrawing[] = [];
        for (let from = 0; from < blocks.length;) {
          // Not all of them on the first page: that was tried, and with one page the note on several would be false.
          let to = pages.length === 0 ? blocks.length - 1 : blocks.length, drawing: PlanDrawing | null = null;
          while (to > from && !(drawing = page(blocks.slice(from, to), true))) to -= 1;
          if (!drawing) throw new Error('a wall that fits alone has no page');
          pages.push(drawing);
          from = to;
        }
        return result(pages);
      },
    };
  };
  const both = (scale: UnfoldingSheetScale): UnfoldingPages => { const s = at(scale); return s.onePage() ?? s.several(); };
  if (asked !== 'auto') return both(asked);
  const large = at(20).onePage();
  if (large) return large;
  const middle = both(50);
  return middle.ok ? middle : both(100);
}

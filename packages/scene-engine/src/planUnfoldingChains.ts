import { formatLength, type LengthUnit } from './length';
import { dimensionGeometry, PLAN_DIM_OVERSHOOT, PLAN_TEXT_DESCENDER } from './planAnnotation';
import { PLAN_LAYER, type PlanEntity, type PlanPoint } from './planShell';
import { planTextWidth } from './planTextMetrics';
import type { Span } from './unfoldingFrame';
import { flatCeiling, type UnfoldingSubject, type UnfoldingView } from './wallUnfolding';

/**
 * PRO-V2-13 §6: the chains of dimensions around a wall. `unfoldingChains` says what is measured, in metres; `drawChains` writes it: a part whose
 * text fits is a `dimension`, a narrower one the same lines with its text outside on a leader (D7), so that no size is ever left out.
 */
export interface UnfoldingChain { parts: { from: number; to: number }[] }
export interface UnfoldingChains { below: UnfoldingChain[]; above: UnfoldingChain[]; left: UnfoldingChain[]; right: UnfoldingChain[] }

/** Lengths nearer than half a millimetre are the same. */
const SAME = 5e-4;
const same = (a: number, b: number): boolean => Math.abs(a - b) < SAME;

/** D6: the first row holds the intervals and the gaps between them and up to both ends of the wall; an interval that overlaps goes into a further row. */
function rowsOf(intervals: readonly Span[], length: number): UnfoldingChain[] {
  const rows: Span[][] = [];
  for (const i of [...intervals].sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
    const outside = i[0] < -SAME || i[1] > length + SAME;
    let row = rows.findIndex((r, k) => (k > 0 || !outside) && (r.length === 0 || i[0] > r[r.length - 1]![1] - SAME));
    if (row < 0) { while (rows.length < (outside ? 1 : 0)) rows.push([]); row = rows.push([]) - 1; }
    rows[row]!.push(i);
  }
  return rows.map((row, k): UnfoldingChain => {
    if (k > 0) return { parts: row.map(([from, to]) => ({ from, to })) };
    const parts: UnfoldingChain['parts'] = [];
    let at = 0;
    for (const [from, to] of row) {
      if (from > at + SAME) { parts.push({ from: at, to: from }); at = from; }
      const end = same(to, length) ? length : to;
      parts.push({ from: at, to: end });
      at = end;
    }
    if (at < length) parts.push({ from: at, to: length });
    return { parts };
  });
}

interface Column { stops: number[]; ceiling: number | null }
/** One entry for each different set of heights; a set whose heights are all in another one with the same bottom and top needs none. */
function differentHeights(view: UnfoldingView, subjects: readonly UnfoldingSubject[], byCeiling: boolean): Column[] {
  const all = subjects.map((s): Column => ({ stops: s.module!.stops, ceiling: flatCeiling(view, s.u) }));
  const inside = (a: Column, b: Column): boolean => same(a.stops[0]!, b.stops[0]!) && same(a.stops[a.stops.length - 1]!, b.stops[b.stops.length - 1]!) && a.stops.every((y) => b.stops.some((z) => same(y, z)))
    && (!byCeiling || a.ceiling === b.ceiling || (a.ceiling !== null && b.ceiling !== null && same(a.ceiling, b.ceiling)));
  return all.filter((a, i) => !all.some((b, j) => j !== i && inside(a, b) && (!inside(b, a) || j < i)));
}
function columnOf(stops: readonly number[], ceiling: number | null): UnfoldingChain {
  const at = [0, ...stops, ...(ceiling !== null && ceiling > stops[stops.length - 1]! ? [ceiling] : [])];
  return { parts: at.slice(1).map((to, i) => ({ from: at[i]!, to })).filter((p) => p.to - p.from >= SAME) };
}

export function unfoldingChains(view: UnfoldingView): UnfoldingChains {
  const modules = view.subjects.filter((s) => s.module).sort((a, b) => a.u[0] - b.u[0] || (a.id < b.id ? -1 : 1));
  const of = (...places: string[]) => modules.filter((s) => places.includes(s.module!.place));
  const low = of('BASE', 'TALL'), wall = of('WALL'), base = differentHeights(view, of('BASE'), wall.length === 0), upper = differentHeights(view, wall, true);
  const left: UnfoldingChain[] = [];
  for (let i = 0; i < Math.max(base.length, upper.length); i++) {
    const b = base[i], w = upper[i];
    if (b && w && w.stops[0]! >= b.stops[b.stops.length - 1]! - SAME) left.push(columnOf([...b.stops, ...w.stops], w.ceiling));
    else for (const c of [b, w]) if (c) left.push(columnOf(c.stops, c.ceiling));
  }
  return {
    below: [...(low.length > 0 ? rowsOf(low.map((s) => s.u), view.length) : []), { parts: [{ from: 0, to: view.length }] }],
    above: [...(wall.length > 0 ? rowsOf([...wall, ...of('TALL')].map((s) => s.u), view.length) : []), ...(view.openings.length > 0 ? rowsOf(view.openings.map((o) => o.u), view.length) : [])],
    left, right: differentHeights(view, of('TALL'), true).map((c) => columnOf(c.stops, c.ceiling)),
  };
}

// ----- drawing ------------------------------------------------------------------------------------------------------------------

/** Where the chains of one side stand: `t` runs along them and `o` away from the wall, both in millimetres of the drawing. */
export interface ChainSide {
  P: (t: number, o: number) => PlanPoint;
  /** The sign of a `dimension`'s offset that points away from the wall. */
  sign: 1 | -1;
  /** The angle of the texts. */
  rotation: number;
  /** Where the extension line of `t` starts: at the wall, 0 unless its edge is not straight. */
  start: (t: number) => number;
  /** How long the side is: texts stay beside it, clear of those round the corner. */
  length: number;
}
interface Box { t: number; o: number; w: number; h: number }
const DIMS = PLAN_LAYER.dimension;

/**
 * Texts of these sizes along a line, each as near to its `target` (ascending) as they fit side by side between `from` and `to`. Their order stays, so
 * that no two leaders cross; more than fit there reach beyond both ends.
 */
export function spread(targets: readonly number[], sizes: readonly number[], from = -Infinity, to = Infinity): number[] {
  // What each must at least be away from the first; without it the places only have to be in order.
  const shift: number[] = [];
  sizes.forEach((w, i) => shift.push(i === 0 ? 0 : shift[i - 1]! + (sizes[i - 1]! + w) / 2));
  const groups: { sum: number; n: number }[] = [];
  targets.forEach((t, i) => {
    let g = { sum: t - shift[i]!, n: 1 };
    for (let last = groups[groups.length - 1]; last && last.sum / last.n > g.sum / g.n; last = groups[groups.length - 1]) { groups.pop(); g = { sum: last.sum + g.sum, n: last.n + g.n }; }
    groups.push(g);
  });
  const n = sizes.length, low = from + (sizes[0] ?? 0) / 2, high = to - (sizes[n - 1] ?? 0) / 2 - (shift[n - 1] ?? 0);
  return groups.flatMap((g) => Array.from({ length: g.n }, () => (low > high ? (low + high) / 2 : Math.min(high, Math.max(low, g.sum / g.n))))).map((z, i) => z + shift[i]!);
}

/** Draws the chains of one side one outside the other. Returns how far they reach from the wall. */
export function drawChains(chains: readonly UnfoldingChain[], { P, sign, rotation, start, length }: ChainSide, height: number, unit: LengthUnit, out: PlanEntity[]): number {
  const OFFSET = 1.6 * height, GAP = 0.5 * height, BETWEEN = height, LEADER = 0.9 * height, textH = (1 + PLAN_TEXT_DESCENDER) * height, up: PlanPoint = [Math.sin(rotation), -Math.cos(rotation)];
  const texts: Box[] = [], reached = new Map<number, number>();
  let base = GAP / 2;
  for (const chain of chains) {
    const line = base + OFFSET;
    const parts = chain.parts.map((p) => ({ a: p.from * 1000, b: p.to * 1000, text: formatLength(p.to - p.from, unit, 'tr') }));
    // Long extension lines, from the wall or from the chain before; they stop before a text and go on after it.
    for (const t of new Set(parts.flatMap((p) => [p.a, p.b]))) {
      const from = reached.get(Math.round(t)) ?? start(t);
      reached.set(Math.round(t), line + PLAN_DIM_OVERSHOOT * height);
      const cuts = texts.filter((b) => Math.abs(b.t - t) < b.w / 2 + 0.2 * height && b.o + b.h / 2 > from && b.o - b.h / 2 < base).sort((x, y) => x.o - y.o);
      let at = from;
      for (const stop of [...cuts.map((b) => [b.o - b.h / 2 - 0.2 * height, b.o + b.h / 2 + 0.2 * height] as const), [base, base] as const]) {
        if (stop[0] - at > 1) out.push({ kind: 'line', layer: DIMS, a: P(t, at), b: P(t, stop[0]) });
        at = Math.max(at, stop[1]);
      }
    }
    const narrow: { text: string; w: number; t: number }[] = [];
    for (const p of parts) {
      const w = planTextWidth(p.text, height), t = (p.a + p.b) / 2;
      const entity = { kind: 'dimension', layer: DIMS, a: P(p.a, base), b: P(p.b, base), offset: sign * OFFSET, text: p.text, height } as const;
      if (w + BETWEEN <= p.b - p.a) {
        out.push(entity);
        texts.push({ t, o: base + OFFSET / 2, w, h: textH });
        continue;
      }
      const g = dimensionGeometry(entity);
      for (const [a, b] of [...g.extension, g.line, ...g.ticks]) out.push({ kind: 'line', layer: DIMS, a, b });
      narrow.push({ text: p.text, w, t });
    }
    // D7: the texts of the narrow parts stand outside the row, moved apart so that none touches another, each on a leader to its part.
    const o = line + LEADER + textH / 2, places = spread(narrow.map((p) => p.t), narrow.map((p) => p.w + BETWEEN), 0, length);
    narrow.forEach((p, i) => {
      const t = places[i]!, c = P(t, o), down = -((1 - PLAN_TEXT_DESCENDER) / 2) * height;
      out.push({ kind: 'line', layer: DIMS, a: P(p.t, line), b: P(t, o - textH / 2) });
      // `at` is the baseline: the box reaches from the descender below it to the cap top above it.
      out.push({ kind: 'text', layer: DIMS, at: [c[0] + up[0] * down, c[1] + up[1] * down], height, text: p.text, align: 'center', ...(rotation === 0 ? {} : { rotation }) });
      texts.push({ t, o, w: p.w, h: textH });
    });
    base = (narrow.length > 0 ? o + textH / 2 : line + PLAN_DIM_OVERSHOOT * height) + GAP;
  }
  return chains.length === 0 ? 0 : base - GAP;
}

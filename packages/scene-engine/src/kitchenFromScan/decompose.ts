/**
 * M9-1e-A §2 — one scanned box width as a short sequence of module widths (and at most one filler), by a small exact
 * search in whole centimetres. Cost (tenths): 5 per module, 15 per filler, 20 more per non-filler module under 0.40 m,
 * 10 per centimetre the sum is off. Ties go to the narrower filler, then to the smaller width spread of the modules
 * (sum of squares), then to the order found.
 */
import type { ConfigDimensionRange } from '@keyif/scene-schema';

export interface Part {
  cm: number;
  filler: boolean;
}

export interface Decomposition {
  parts: Part[];
  sumCm: number;
  /** Total cost in tenths of a unit (spec cost x 10). */
  cost: number;
}

export interface DecomposeInput {
  /** Allowed module widths in whole cm, ascending. */
  modules: readonly number[];
  /** Allowed filler widths in whole cm, ascending (empty = no filler). */
  fillers: readonly number[];
  /** Target in whole cm. */
  targetCm: number;
  /** The sum may not exceed this (the wall bound). */
  maxCm: number;
  /** The sum may be this far below the target. */
  under?: number;
  /** The sum may be this far above the target. */
  over?: number;
  /** At most this many candidates (default 3). */
  limit?: number;
}

const MODULE_COST = 5;
const FILLER_COST = 15;
const NARROW_COST = 20;
const NARROW_CM = 40;
const ERR_COST = 10;

interface Cell {
  cost: number;
  /** Filler width (cm), then the sum of squares of the module widths: the tie-breakers. */
  fw: number;
  sq: number;
  w: number;
  filler: boolean;
  from: number;
  fromFiller: boolean;
}

const better = (a: { cost: number; fw: number; sq: number }, b: { cost: number; fw: number; sq: number } | undefined) =>
  !b || a.cost < b.cost || (a.cost === b.cost && (a.fw < b.fw || (a.fw === b.fw && a.sq < b.sq)));

export function decompose(input: DecomposeInput): Decomposition[] {
  const { modules, fillers, targetCm, maxCm } = input;
  const under = input.under ?? 5;
  const over = input.over ?? 3;
  const limit = input.limit ?? 3;
  const top = Math.min(maxCm, targetCm + over);
  if (top < 1 || !modules.length) return [];
  // The candidates differ in structure (module count, filler or not): that is what a retry needs, a 1 cm change of one
  // module would fail the same way. cells[f][n][s]: best way to reach exactly s cm with n modules and (f = 1) a filler.
  const maxN = Math.min(24, Math.ceil(top / modules[0]!));
  const blank = () => Array.from({ length: maxN + 1 }, () => new Array<Cell | undefined>(top + 1));
  const cells: (Cell | undefined)[][][] = [blank(), blank()];
  cells[0]![0]![0] = { cost: 0, fw: 0, sq: 0, w: 0, filler: false, from: 0, fromFiller: false };
  for (let s = 0; s <= top; s++)
    for (const f of [0, 1] as const)
      for (let n = 0; n <= maxN; n++) {
        const here = cells[f]![n]![s];
        if (!here) continue;
        if (n < maxN)
          for (const w of modules) {
            const to = s + w;
            if (to > top) break;
            const next = { cost: here.cost + MODULE_COST + (w < NARROW_CM ? NARROW_COST : 0), fw: here.fw, sq: here.sq + w * w };
            if (better(next, cells[f]![n + 1]![to])) cells[f]![n + 1]![to] = { ...next, w, filler: false, from: s, fromFiller: f === 1 };
          }
        if (f === 0)
          for (const w of fillers) {
            const to = s + w;
            if (to > top) break;
            const next = { cost: here.cost + FILLER_COST, fw: here.fw + w, sq: here.sq };
            if (better(next, cells[1]![n]![to])) cells[1]![n]![to] = { ...next, w, filler: true, from: s, fromFiller: false };
          }
      }

  // The best sum per structure, then the structures by cost, narrower filler, spread, larger sum, fewer fillers.
  const ranked: { s: number; f: 0 | 1; n: number; total: number; fw: number; sq: number }[] = [];
  for (const f of [0, 1] as const)
    for (let n = 1; n <= maxN; n++) {
      let best: (typeof ranked)[number] | undefined;
      for (let s = Math.max(1, targetCm - under); s <= top; s++) {
        const cell = cells[f]![n]![s];
        if (!cell) continue;
        const cand = { s, f, n, total: cell.cost + ERR_COST * Math.abs(targetCm - s), fw: cell.fw, sq: cell.sq };
        if (!best || cand.total < best.total || (cand.total === best.total && (cand.fw < best.fw || (cand.fw === best.fw && (cand.sq < best.sq || (cand.sq === best.sq && cand.s > best.s)))))) best = cand;
      }
      if (best) ranked.push(best);
    }
  ranked.sort((a, b) => a.total - b.total || a.fw - b.fw || a.sq - b.sq || b.s - a.s || a.n - b.n || a.f - b.f);

  const out: Decomposition[] = [];
  for (const r of ranked.slice(0, limit)) {
    const parts: Part[] = [];
    let s = r.s;
    let f: 0 | 1 = r.f;
    let n = r.n;
    while (s > 0) {
      const cell = cells[f]![n]![s]!;
      parts.push({ cm: cell.w, filler: cell.filler });
      s = cell.from;
      if (!cell.filler) n--;
      f = cell.fromFiller ? 1 : 0;
    }
    // Larger modules first from the fixed end, the filler last.
    const ordered = [...parts.filter((p) => !p.filler).sort((a, b) => b.cm - a.cm), ...parts.filter((p) => p.filler)];
    out.push({ parts: ordered, sumCm: r.s, cost: r.total });
  }
  return out;
}

const cm = (m: number) => Math.round(m * 100);

/** The widths (whole cm) a template range offers: its `standard` list, or every step of the grid (`stepped`). */
export function widthGridCm(range: ConfigDimensionRange, policy: 'standard' | 'stepped'): number[] {
  const standard = (range.standard ?? []).map(cm);
  const values = new Set<number>(standard);
  if (policy === 'stepped' || standard.length === 0) {
    if (range.step) {
      const step = Math.max(1, cm(range.step));
      for (let w = cm(range.min); w <= cm(range.max); w += step) values.add(w);
    } else {
      values.add(cm(range.min));
      values.add(cm(range.max));
    }
  }
  return [...values].filter((w) => w >= cm(range.min) && w <= cm(range.max)).sort((a, b) => a - b);
}

/** Every step of a range regardless of the policy (fillers). */
export const steppedGridCm = (range: ConfigDimensionRange): number[] => widthGridCm(range, 'stepped');

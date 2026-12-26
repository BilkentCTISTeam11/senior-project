import type { Vec2 } from '@keyif/scene-schema';
import { heightAt, hull, metres, TENTHS, tenths, type Span, type UnfoldingEdge } from './unfoldingFrame';

/** PRO-V2-13 D4: what covers what. Rectangles with a depth, and which of their lines and faces are seen from the front. Pure. */

/** Strips and lines under 5 mm are the gaps between fronts: no part is seen through them. */
export const SEEN = 50;
/** Lines this near are one line. */
const SAME = 4;

type UnfoldingLayer = 'WALL' | 'MODULE' | 'PRODUCT';
export interface UnfoldingLine { layer: UnfoldingLayer; a: Vec2; b: Vec2; existing: boolean }
export interface UnfoldingRect { u: Span; y: Span }
export interface Shape {
  id: string;
  layer: UnfoldingLayer;
  u: Span; y: Span; d: Span;
  /** Hides what is behind it; false for what is only drawn on a face. */
  covers: boolean;
  /** Edges that are not drawn: they lie in the floor or the ceiling. */
  open?: 'TOP' | 'BOTTOM' | 'BOTH';
  /** Not drawn above the ceiling or below the floor. */
  clip?: boolean;
  existing?: boolean;
}

interface Tenths { u: Span; y: Span }
const subtractSpans = (from: readonly Span[], cuts: readonly Span[]): Span[] =>
  cuts.reduce<Span[]>((left, [a, b]) => left.flatMap(([x, y]): Span[] => (b <= x || a >= y ? [[x, y]] : [...(a > x ? [[x, a] as Span] : []), ...(b < y ? [[b, y] as Span] : [])])), [...from]);
const common = (a: readonly Span[], b: readonly Span[]): Span[] =>
  a.flatMap(([p, q]) => b.flatMap(([r, s]): Span[] => (Math.min(q, s) > Math.max(p, r) ? [[Math.max(p, r), Math.min(q, s)]] : [])));
const cutRect = (r: Tenths, c: Tenths): Tenths[] => {
  const u0 = Math.max(r.u[0], c.u[0]), u1 = Math.min(r.u[1], c.u[1]), y0 = Math.max(r.y[0], c.y[0]), y1 = Math.min(r.y[1], c.y[1]);
  if (u0 >= u1 || y0 >= y1) return [r];
  const parts: Tenths[] = [
    { u: [r.u[0], u0], y: r.y }, { u: [u1, r.u[1]], y: r.y }, { u: [u0, u1], y: [r.y[0], y0] }, { u: [u0, u1], y: [y1, r.y[1]] },
  ];
  return parts.filter((p) => p.u[1] > p.u[0] && p.y[1] > p.y[0]);
};

/** The parts of the wall's outline on [u0, u1] that lie beyond the height `y`: above the ceiling, or below the floor. */
function beyond(edges: readonly UnfoldingEdge[], y: number, side: 1 | -1): Span[] {
  return edges.flatMap(({ u: [a, b], y: [ya, yb] }): Span[] => {
    const at = (h: number) => (y - h) * side > 1e-6, fa = at(ya), fb = at(yb);
    if (!fa && !fb) return [];
    if (fa && fb) return [tenths([a, b])];
    const cross = a + ((b - a) * (y - ya)) / (yb - ya);
    return [tenths(fa ? [a, cross] : [cross, b])];
  });
}

/** The visible lines and faces of the shapes. The nearer shape hides the farther one, of two at one depth the first by id. */
export function visible(shapes: readonly Shape[], floor: readonly UnfoldingEdge[], ceiling: readonly UnfoldingEdge[], length: number): { lines: UnfoldingLine[]; faces: Map<string, UnfoldingRect[]> } {
  const all = shapes.map((s) => ({ s, u: tenths(s.u), y: tenths(s.y), front: Math.round(s.d[1] * TENTHS) })).sort((a, b) => b.front - a.front || (a.s.id < b.s.id ? -1 : 1));
  const covers = all.filter((s) => s.s.covers);
  const drawn = { h: new Map<number, Span[]>(), v: new Map<number, Span[]>() };
  const taken = (map: Map<number, Span[]>, at: number): Span[] => { const out: Span[] = []; for (let i = at - SAME; i <= at + SAME; i++) out.push(...(map.get(i) ?? [])); return out; };
  const add = (map: Map<number, Span[]>, at: number, span: Span) => map.set(at, [...(map.get(at) ?? []), span]);
  // The outline of the wall is drawn by the caller; nothing is drawn on it again.
  for (const e of [...floor, ...ceiling]) if (Math.abs(e.y[0] - e.y[1]) < 1e-6) add(drawn.h, tenths([e.y[0], 0])[0], tenths(e.u));
  for (const u of [0, length]) add(drawn.v, tenths([u, 0])[0], tenths([heightAt(floor, u), heightAt(ceiling, u)]));
  for (const row of [floor, ceiling]) row.slice(1).forEach((e, i) => add(drawn.v, tenths([e.u[0], 0])[0], tenths(hull([row[i]!.y[1], e.y[0]]))));

  const lines: UnfoldingLine[] = [], faces = new Map<string, UnfoldingRect[]>();
  for (const me of all) {
    const front = covers.filter((c) => c !== me && (c.front > me.front || (c.front === me.front && c.s.id < me.s.id)) && c.u[0] <= me.u[1] && c.u[1] >= me.u[0] && c.y[0] <= me.y[1] && c.y[1] >= me.y[0]);
    let seen: Tenths[] = [{ u: me.u, y: me.y }];
    for (const c of front) seen = seen.flatMap((r) => cutRect(r, c));
    const whole = seen.filter((r) => r.u[1] - r.u[0] >= SEEN && r.y[1] - r.y[0] >= SEEN).sort((a, b) => area(b) - area(a) || a.u[0] - b.u[0] || a.y[0] - b.y[0]);
    if (whole.length === 0) continue;
    faces.set(me.s.id, whole.map((r) => ({ u: metres(r.u), y: metres(r.y) })));
    /** Hidden where both sides of the line are hidden: a line between two shapes that touch is seen by neither. */
    const edge = (along: 'u' | 'y', at: number) => {
      const across = along === 'u' ? 'y' : 'u', map = along === 'u' ? drawn.h : drawn.v;
      const low = front.filter((c) => c[across][0] < at && at <= c[across][1]).map((c) => c[along]), high = front.filter((c) => c[across][0] <= at && at < c[across][1]).map((c) => c[along]);
      const out: Span[] = !me.s.clip ? [] : along === 'u' ? [...beyond(ceiling, at / TENTHS, 1), ...beyond(floor, at / TENTHS, -1)]
        : [[-Infinity, Math.round(heightAt(floor, at / TENTHS) * TENTHS)], [Math.round(heightAt(ceiling, at / TENTHS) * TENTHS), Infinity]];
      for (const span of subtractSpans([me[along]], [...common(low, high), ...out, ...taken(map, at)])) {
        if (span[1] - span[0] < SEEN) continue;
        add(map, at, span);
        const [p, q] = metres(span), c = at / TENTHS;
        lines.push({ layer: me.s.layer, a: along === 'u' ? [p, c] : [c, p], b: along === 'u' ? [q, c] : [c, q], existing: me.s.existing === true });
      }
    };
    if (me.s.open !== 'BOTTOM' && me.s.open !== 'BOTH') edge('u', me.y[0]);
    if (me.s.open !== 'TOP' && me.s.open !== 'BOTH') edge('u', me.y[1]);
    edge('y', me.u[0]);
    edge('y', me.u[1]);
  }
  return { lines, faces };
}
const area = (r: Tenths): number => (r.u[1] - r.u[0]) * (r.y[1] - r.y[0]);

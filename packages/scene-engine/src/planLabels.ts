import type { PlanPoint } from './planShell';
import { pointInPolygon } from './polygon';

/**
 * PRO-V2-11 D6: finds room for the texts of a ceiling plan. Pure; drawing frame (mm, y down).
 *
 * A `LabelField` knows what is drawn already: `solids` (texts, symbols, cut walls, openings of stairs), which a label never covers while
 * there is another place, and `lines` (borders, outlines, LED), which it only crosses when it has to.
 */
type Segment = readonly [PlanPoint, PlanPoint];
/** The box of a label: its middle, its size along and across the text, and the angle of the text. */
export interface LabelBox { at: PlanPoint; w: number; h: number; angle: number }
/** A region: an outline and its holes. */
export type LabelRegion = readonly (readonly PlanPoint[])[];

/** Places tried along each side of a region's box; odd, so that its middle is one of them. */
const GRID = 33;
/** Two distances this near count as equal, and the place nearer to the middle wins: the last digits must not decide. */
const EVEN = 5;

const edgesOf = (ring: readonly PlanPoint[]): Segment[] => ring.map((p, i) => [p, ring[(i + 1) % ring.length]!]);
const distance = (p: PlanPoint, [a, b]: Segment): number => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};
const inRegion = (p: PlanPoint, region: LabelRegion): boolean => region.every((ring, i) => pointInPolygon(p, ring as PlanPoint[]) === (i === 0));

export function boxCorners({ at, w, h, angle }: LabelBox): PlanPoint[] {
  const c = Math.cos(angle), s = Math.sin(angle);
  return ([[-w, -h], [w, -h], [w, h], [-w, h]] as const).map(([x, y]) => [at[0] + (x * c - y * s) / 2, at[1] + (x * s + y * c) / 2]);
}
/** Whether a segment has a point in the box. */
function meets([a, b]: Segment, { at, w, h, angle }: LabelBox): boolean {
  // Most lines are nowhere near the box.
  const r = (w + h) / 2;
  if (Math.min(a[0], b[0]) > at[0] + r || Math.max(a[0], b[0]) < at[0] - r || Math.min(a[1], b[1]) > at[1] + r || Math.max(a[1], b[1]) < at[1] - r) return false;
  const c = Math.cos(angle), s = Math.sin(angle);
  const local = (p: PlanPoint): PlanPoint => { const x = p[0] - at[0], y = p[1] - at[1]; return [x * c + y * s, y * c - x * s]; };
  const p = local(a), q = local(b);
  let t0 = 0, t1 = 1;
  for (const [v, d, half] of [[p[0], q[0] - p[0], w / 2], [p[1], q[1] - p[1], h / 2]] as const) {
    if (Math.abs(d) < 1e-9) { if (Math.abs(v) >= half) return false; continue; }
    const [near, far] = [(-half - v) / d, (half - v) / d].sort((x, y) => x - y) as [number, number];
    t0 = Math.max(t0, near);
    t1 = Math.min(t1, far);
  }
  return t0 < t1;
}
const cross = ([a, b]: Segment, [p, q]: Segment): boolean => {
  const side = (u: PlanPoint, v: PlanPoint, w: PlanPoint) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  return side(p, q, a) * side(p, q, b) < 0 && side(a, b, p) * side(a, b, q) < 0;
};

export class LabelField {
  private readonly solids: { ring: readonly PlanPoint[]; edges: Segment[] }[] = [];
  private readonly lines: Segment[] = [];

  addSolid(ring: readonly PlanPoint[]): void { this.solids.push({ ring, edges: edgesOf(ring) }); }
  addLine(points: readonly PlanPoint[], closed = false): void {
    this.lines.push(...(closed ? edgesOf(points) : points.slice(1).map((p, i): Segment => [points[i]!, p])));
  }

  /** The right edge of everything that must not be covered. */
  right(): number { return Math.max(-Infinity, ...this.solids.flatMap((s) => s.ring.map((p) => p[0]))); }

  private onSolid(box: LabelBox): boolean {
    return this.solids.some((s) => s.edges.some((e) => meets(e, box)) || pointInPolygon(box.at, s.ring as PlanPoint[]));
  }
  /** Whether the box covers nothing; with `overLines` only solids count. */
  isFree(box: LabelBox, overLines = false): boolean {
    return !this.onSolid(box) && (overLines || !this.lines.some((e) => meets(e, box)));
  }

  /**
   * The widest place of the region for a w × h box: the one farthest from the region's edges and from what is drawn. `FREE`: the whole box in the
   * region and off every line; `OVER_LINES`: in the region, but lines may be crossed; `MIDDLE`: only its middle in the region. Never on a solid;
   * null when there is no such place.
   */
  widest(region: LabelRegion, w: number, h: number, angles: readonly number[], mode: 'FREE' | 'OVER_LINES' | 'MIDDLE' = 'FREE'): (LabelBox & { room: number }) | null {
    const xs = region[0]!.map((p) => p[0]), ys = region[0]!.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const middle: PlanPoint = [(x0 + x1) / 2, (y0 + y1) / 2];
    const edges = region.flatMap(edgesOf);
    const near = [...(mode === 'FREE' ? this.lines : []), ...this.solids.flatMap((s) => s.edges)].filter(([a, b]) =>
      Math.max(a[0], b[0]) > x0 && Math.min(a[0], b[0]) < x1 && Math.max(a[1], b[1]) > y0 && Math.min(a[1], b[1]) < y1);
    const places: { at: PlanPoint; room: number; off: number }[] = [];
    for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
      const at: PlanPoint = [x0 + ((x1 - x0) * (i + 0.5)) / GRID, y0 + ((y1 - y0) * (j + 0.5)) / GRID];
      if (!inRegion(at, region)) continue;
      const room = Math.min(...edges.map((e) => distance(at, e)), ...near.map((e) => distance(at, e)));
      places.push({ at, room, off: Math.hypot(at[0] - middle[0], at[1] - middle[1]) });
    }
    places.sort((a, b) => Math.round(b.room / EVEN) - Math.round(a.room / EVEN) || Math.round(a.off / EVEN) - Math.round(b.off / EVEN) || Math.round((a.at[1] - b.at[1]) / EVEN) || a.at[0] - b.at[0]);
    for (const { at, room } of places) for (const angle of angles) {
      const box = { at, w, h, angle };
      if (mode !== 'MIDDLE' && edges.some((e) => meets(e, box))) continue;
      if (this.isFree(box, mode !== 'FREE')) return { ...box, room };
    }
    return null;
  }

  /**
   * A place beside the region, at most `reach` from it, with its leader: from the point `dot` in the region to the nearest side of the box. The
   * box covers nothing; the leader may cross lines, but no solid other than the one it starts in. `within`: the outline the box has to be in.
   */
  beside(region: LabelRegion, dot: PlanPoint, w: number, h: number, reach: number, within?: readonly PlanPoint[]): { box: LabelBox; end: PlanPoint } | null {
    const edges = region.flatMap(edgesOf);
    let best: { box: LabelBox; end: PlanPoint; length: number } | null = null;
    const far = reach + Math.hypot(w, h) + Math.max(...region[0]!.map((p) => Math.hypot(p[0] - dot[0], p[1] - dot[1])));
    for (let r = h; r <= far; r += h / 2) {
      if (best && r - Math.hypot(w, h) / 2 > best.length) break;
      for (let i = 0; i < 32; i++) {
        const turn = (i * Math.PI) / 16;
        const box: LabelBox = { at: [dot[0] + r * Math.cos(turn), dot[1] + r * Math.sin(turn)], w, h, angle: 0 };
        const sides: PlanPoint[] = [[box.at[0] - w / 2, box.at[1]], [box.at[0] + w / 2, box.at[1]], [box.at[0], box.at[1] - h / 2], [box.at[0], box.at[1] + h / 2]];
        const end = sides.reduce((a, b) => (Math.hypot(b[0] - dot[0], b[1] - dot[1]) < Math.hypot(a[0] - dot[0], a[1] - dot[1]) - 1e-6 ? b : a));
        const length = Math.hypot(end[0] - dot[0], end[1] - dot[1]);
        if (length < h / 2 || (best && length >= best.length - EVEN)) continue;
        if (within && !pointInPolygon(box.at, within as PlanPoint[])) continue;
        if (inRegion(box.at, region) || edges.some((e) => meets(e, box)) || Math.min(...boxCorners(box).flatMap((p) => edges.map((e) => distance(p, e)))) > reach) continue;
        if (!this.isFree(box)) continue;
        const leader: Segment = [dot, end];
        if (this.solids.some((s) => !pointInPolygon(dot, s.ring as PlanPoint[]) && s.edges.some((e) => cross(leader, e)))) continue;
        best = { box, end, length };
      }
    }
    return best;
  }
}

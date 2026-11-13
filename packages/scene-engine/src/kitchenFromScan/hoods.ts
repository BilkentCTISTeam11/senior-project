/**
 * Range hoods on a wall: one span per physical hood, where the wall band must leave a gap. A hood has no CV3 template,
 * so it is never placed; its span only keeps the wall cabinets from running through it. A scan often holds the same hood
 * twice (a shifted duplicate): boxes whose spans overlap or touch are one hood.
 */
import type { HoodSpan, ScanBox } from './scan';

/** Free wall length kept on each side of a hood span, in metres. */
export const HOOD_CLEARANCE = 0.03;
/** Spans closer than this count as touching, in metres. */
const TOUCH = 0.02;

export interface HoodGap {
  wall: number;
  /** Along the wall from its start, clearance included. */
  a: number;
  b: number;
}

export interface HoodGaps {
  gaps: HoodGap[];
  /** Hood box id to the id of the box it duplicates (its span was not carved). */
  duplicates: Map<string, string>;
}

const distanceTo = (x: number, a: number, b: number) => (x < a ? a - x : x > b ? x - b : 0);

/** One gap per cluster of overlapping hood boxes: the placed item's, else the one over a cooker, else their union. */
export function hoodGapsOf(spans: readonly HoodSpan[], cookers: readonly ScanBox[], clearance: number = HOOD_CLEARANCE): HoodGaps {
  const gaps: HoodGap[] = [];
  const duplicates = new Map<string, string>();
  const walls = [...new Set(spans.map((s) => s.wall))].sort((x, y) => x - y);
  for (const wall of walls) {
    const sorted = spans
      .filter((s) => s.wall === wall)
      .sort((x, y) => x.a - y.a || (x.boxId < y.boxId ? -1 : x.boxId > y.boxId ? 1 : 0));
    const clusters: HoodSpan[][] = [];
    let reach = -Infinity;
    for (const s of sorted) {
      if (clusters.length && s.a <= reach + TOUCH) {
        clusters[clusters.length - 1]!.push(s);
        reach = Math.max(reach, s.b);
      } else {
        clusters.push([s]);
        reach = s.b;
      }
    }
    const centres = cookers.filter((c) => c.wall === wall).map((c) => (c.a + c.b) / 2);
    for (const cluster of clusters) {
      let chosen = cluster.filter((s) => s.replaced);
      if (!chosen.length && cluster.length > 1) chosen = cluster.filter((s) => centres.some((x) => distanceTo(x, s.a, s.b) === 0));
      if (!chosen.length) chosen = cluster;
      gaps.push({
        wall,
        a: Math.min(...chosen.map((s) => s.a)) - clearance,
        b: Math.max(...chosen.map((s) => s.b)) + clearance,
      });
      const keeper = chosen[0]!.boxId;
      for (const s of cluster) if (!chosen.includes(s)) duplicates.set(s.boxId, keeper);
    }
  }
  return { gaps, duplicates };
}

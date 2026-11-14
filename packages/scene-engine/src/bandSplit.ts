import { type AreaBand, type CeilingSplit, type Vec2 } from '@keyif/scene-schema';
import { deriveSplitRegion } from './ceilingSplit';
import { polygonArea } from './polygon';
import { MIN_EDGE } from './areaLimits';

/** LV-8a §3: the band's own limits. */
const MIN_BAND_AREA = 0.05;
const MIN_LINE_LENGTH = 0.1;
/** Two chords cross only when the crossing point is at least this far (metres) from every chord end. */
export const CHORD_END_MARGIN = 0.01;

/**
 * True when the chords cross properly: the crossing point lies at least 1 cm from both ends of both chords. Closer to an
 * end (touching at a wall point, sharing an endpoint, two diagonals meeting at a wall) is not a crossing; parallel and
 * coincident chords never cross. The 1 cm margin keeps the verdict stable under 1 mm / 1 cm rounding of the line points.
 */
export function chordsCross(c1: readonly [Vec2, Vec2], c2: readonly [Vec2, Vec2]): boolean {
  const d1x = c1[1][0] - c1[0][0];
  const d1z = c1[1][1] - c1[0][1];
  const d2x = c2[1][0] - c2[0][0];
  const d2z = c2[1][1] - c2[0][1];
  const len1 = Math.hypot(d1x, d1z);
  const len2 = Math.hypot(d2x, d2z);
  if (len1 < 1e-9 || len2 < 1e-9) return false;
  const denom = d1x * d2z - d1z * d2x;
  if (Math.abs(denom) < 1e-12 * len1 * len2) return false; // parallel or collinear
  const wx = c2[0][0] - c1[0][0];
  const wz = c2[0][1] - c1[0][1];
  const t = (wx * d2z - wz * d2x) / denom; // along c1
  const u = (wx * d1z - wz * d1x) / denom; // along c2
  const m1 = CHORD_END_MARGIN / len1;
  const m2 = CHORD_END_MARGIN / len2;
  return t >= m1 && t <= 1 - m1 && u >= m2 && u <= 1 - m2;
}

export type BandFailure = 'BAND_INVALID' | 'BAND_LINES_CROSS';

export type BandRegionResult =
  | {
      ok: true;
      /** Counter-clockwise region polygon (one polygon, always). */
      polygon: Vec2[];
      /** The room chords of `first` and of `second` (as `deriveSplitRegion` cuts them). */
      cuts: [[Vec2, Vec2], [Vec2, Vec2]];
      /**
       * LV-8b (additive): the EFFECTIVE chord ends of the two lines. `ends[0]` is `cuts[0]` (on the room); `ends[1]` is the chord
       * of `second` through the first region (`deriveSplitRegion(r1.polygon, second).cut`), whose ends may lie on the first line.
       */
      ends: [[Vec2, Vec2], [Vec2, Vec2]];
    }
  | { ok: false; code: BandFailure; reason: string };

/**
 * LV-8a §3: the region of a two-line area. `r1 = deriveSplitRegion(floor, first)`, then the second line cuts that piece
 * the same way (`deriveSplitRegion(r1.polygon, second)`). The result is the connected piece adjacent to the chord of
 * `first` on `first.side`, further cut by `second`; it is not "everything on `first.side`" in a non-convex room.
 * Failures: `BAND_INVALID` (a line does not cut, the second line's midpoint is not strictly inside the first region,
 * area < 0.05 m², an edge < 2 cm, a line < 0.10 m) and `BAND_LINES_CROSS` (see `chordsCross`).
 */
export function deriveBandRegion(floorPolygon: readonly Vec2[], band: AreaBand): BandRegionResult {
  const fail = (code: BandFailure, reason: string): BandRegionResult => ({ ok: false, code, reason });
  const len = (s: CeilingSplit) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
  if (len(band.first) < MIN_LINE_LENGTH || len(band.second) < MIN_LINE_LENGTH) {
    return fail('BAND_INVALID', 'Both step lines must be at least 0.10 m long.');
  }
  const r1 = deriveSplitRegion(floorPolygon, band.first);
  if (!r1.ok) return fail('BAND_INVALID', r1.reason);
  const r2 = deriveSplitRegion(floorPolygon, band.second);
  if (!r2.ok) return fail('BAND_INVALID', r2.reason);
  if (chordsCross(r1.cut, r2.cut)) return fail('BAND_LINES_CROSS', 'The two step lines must not cross each other.');
  // The midpoint of `second` must lie strictly inside the first region: deriveSplitRegion checks exactly that.
  const region = deriveSplitRegion(r1.polygon, band.second);
  if (!region.ok) return fail('BAND_INVALID', 'The second line must lie on the side of the first line that the step covers.');
  if (polygonArea(region.polygon) < MIN_BAND_AREA) return fail('BAND_INVALID', 'The step must be at least 0.05 m².');
  const n = region.polygon.length;
  for (let i = 0; i < n; i++) {
    const p = region.polygon[i]!;
    const q = region.polygon[(i + 1) % n]!;
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < MIN_EDGE) return fail('BAND_INVALID', 'The step has an edge shorter than 2 cm.');
  }
  return { ok: true, polygon: region.polygon, cuts: [r1.cut, r2.cut], ends: [r1.cut, region.cut] };
}

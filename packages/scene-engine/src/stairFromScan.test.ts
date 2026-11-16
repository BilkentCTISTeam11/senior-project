import { describe, expect, it } from 'vitest';
import evimStairBoxes from './__fixtures__/evimStairBoxes.json';
import { StairParamsSchema, spaceToHome, type StairParams, type Vec2 } from '@keyif/scene-schema';
import { stairLayout } from './stairs';
import { footprintCorners } from './geometry';
import { polygonArea } from './polygon';
import { polygonIntersectionArea } from './stairOverlap';
import { defaultStairParams, stairFits } from './stairDefaults';
import { STAIR_SHRINK_SPLIT_SPAN, STAIR_SHRINK_TREAD_FLOOR, shrinkStairToFit } from './stairShrinkToFit';
import {
  STAIR_SCAN_MAX_SKEW_DEG,
  STAIR_SCAN_MAX_WIDTH,
  STAIR_SCAN_MIN_COVERAGE,
  STAIR_SCAN_MIN_TREAD,
  hasStairScanObjects,
  stairScanObjectsOf,
  stairScanEstimatedTread,
  stairScanNotes,
  STAIR_SCAN_MAX_OBJECTS,
  stairFromScanObjects,
  type StairScanArea,
  stairSuggestionForSpace,
  type StairScanEvidence,
  type StairScanObject,
} from './stairFromScan';

/**
 * Synthetic boxes only (rounded values; none is a real home). Room frame: x right, z down. A box with rotationY 0 has its
 * width along +x and its depth along +z; rotationY -pi/2 turns the width onto +z and the depth onto -x.
 */
const HALF_PI = Math.PI / 2;
const box = (width: number, depth: number, height: number, x: number, y: number, z: number, rotationY = 0, category = 'structure.stairs'): StairScanObject => ({
  category,
  width,
  depth,
  height,
  position: { x, y, z },
  rotationY,
});
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const codes = (r: { reasons: { code: string }[] }) => r.reasons.map((x) => x.code);
/**
 * An L whose flights are long enough for 16 risers at 2.8 m (tread about 0.21 m, over STAIR_SCAN_MIN_TREAD): the usability gate
 * refuses the shorter 1.6 m flights the earlier fixtures used (tread 0.157 m). Up along +z (x 0.1..1.1, z 0..2), then along -x.
 */
const L_LONG = [box(1, 2, 1.4, 0.6, 0, 1), box(1, 2, 1.4, 2.1, 1.4, 2, -HALF_PI)];
const L_LONG_HALL = rect(3.2, 2.5);

describe('stairFromScanObjects: layouts', () => {

  it('a single box is a STRAIGHT stair along its run axis, foot at the lower end, tread from the length', () => {
    const r = stairFromScanObjects({ objects: [box(1, 3.2, 2, 1, 0, 2)], hallPolygon: rect(2, 4), rise: 2 });
    expect(r.flights).toBe(1);
    expect(r.params).toMatchObject({ type: 'STRAIGHT', width: 1, riserCount: 11, direction: -HALF_PI });
    expect(r.params!.treadDepth).toBeCloseTo(0.32, 3);
    expect(r.params!.origin[0]).toBeCloseTo(1, 6);
    expect(r.params!.origin[1]).toBeCloseTo(0.4, 6);
    expect(codes(r)).toContain('RISERS_ESTIMATED');
    expect(r.confidence).toBe('high');
    expect(r.riseMismatch).toBe(0);
  });

  it('LV rev 2: a first box wider than it is long keeps its run along the SHORT side (the going decides, not the long side)', () => {
    // 1.6 across the hall, 0.9 along the run, 0.6 m of rise: the rise needs about 0.9 m of going.
    const r = stairFromScanObjects({ objects: [box(1.6, 0.9, 0.6, 0.8, 0, 0.45)], hallPolygon: rect(1.6, 2), rise: 0.6 });
    expect(r.params).toMatchObject({ type: 'STRAIGHT', width: 1.6, direction: -HALF_PI });
    expect(codes(r)).not.toContain('AXIS_FROM_LONG_SIDE');
  });

  it('a square box with no evidence falls back to the long side and says so', () => {
    const r = stairFromScanObjects({ objects: [box(1.2, 1.2, 1.2, 0.6, 0, 0.6)], hallPolygon: rect(1.2, 1.2), rise: 1.2 });
    expect(codes(r)).toContain('AXIS_FROM_LONG_SIDE');
    expect(r.params).not.toBeNull();
  });

  it('two flights at 90 degrees are an L; the turn side follows the heading change', () => {
    const r = stairFromScanObjects({ objects: L_LONG, hallPolygon: L_LONG_HALL, rise: 2.8 });
    expect(r.flights).toBe(2);
    expect(r.params).toMatchObject({ type: 'L', turn: 'LEFT', width: 1, riserCount: 16, direction: -HALF_PI, version: 2, landing: { kind: 'LANDING' } });
    expect(StairParamsSchema.safeParse(r.params).success).toBe(true);
    expect(r.params!.origin[0]).toBeCloseTo(0.6, 6);
    expect(r.params!.origin[1]).toBeCloseTo(0, 6);
    expect(r.riseMismatch).toBe(0);
    // Mirror image: the second flight goes along -x, the turn is RIGHT.
    const mirrored = [box(1, 2, 1.4, 2.6, 0, 1), box(1, 2, 1.4, 1.1, 1.4, 2, HALF_PI)];
    const m = stairFromScanObjects({ objects: mirrored, hallPolygon: L_LONG_HALL, rise: 2.8 });
    expect(m.params).toMatchObject({ type: 'L', turn: 'RIGHT' });
  });

  it('two antiparallel flights are a U with a flat landing; the gap is the centre-line distance minus the width', () => {
    const r = stairFromScanObjects({
      objects: [box(0.9, 2, 1.2, 0.45, 0, 1), box(0.9, 2, 1.2, 1.45, 1.25, 1)],
      hallPolygon: rect(2.4, 3),
      rise: 2.45,
    });
    expect(r.params).toMatchObject({ type: 'U', turn: 'LEFT', width: 0.9, direction: -HALF_PI, landing: { kind: 'LANDING' } });
    expect(r.params!.flightGap).toBeCloseTo(0.1, 6);
    expect(r.params!.origin[1]).toBeCloseTo(0, 6);
  });

  it('three boxes, first and last antiparallel, a turning middle box: a U with winders', () => {
    const r = stairFromScanObjects({
      objects: [box(0.9, 2, 1.2, 0.45, 0, 1), box(2.3, 0.9, 0.7, 1.15, 1.2, 2.45), box(0.9, 2, 1.2, 1.85, 1.9, 1.0)],
      hallPolygon: rect(2.6, 3.4),
      rise: 3.1,
    });
    expect(r.flights).toBe(3);
    expect(codes(r)).not.toContain('OUTSIDE_HALL'); // it fits as read: nothing is shrunk or moved
    expect(codes(r)).not.toContain('LAYOUT_ADJUSTED');
    expect(r.params).toMatchObject({ type: 'U', turn: 'LEFT', version: 2, landing: { kind: 'WINDERS', winderCount: 2 } });
    expect(r.params!.flightGap!).toBeGreaterThanOrEqual(0.2);
    expect(StairParamsSchema.safeParse(r.params).success).toBe(true);
    // The first flight ends before the winders: the split leaves room for them.
    expect(r.params!.flightSplit!).toBeGreaterThanOrEqual(1);
    expect(r.params!.flightSplit!).toBeLessThanOrEqual(r.params!.riserCount - 4 - 1);
  });

  it('first and last at 90 degrees with a middle box: an L with winders', () => {
    const r = stairFromScanObjects({
      objects: [box(1, 1.6, 1.0, 0.6, 0, 0.8), box(1.1, 1.1, 0.7, 0.55, 1.0, 1.9, 0), box(1, 1.6, 1.0, 2.2, 1.7, 1.9, -HALF_PI)],
      hallPolygon: rect(3, 2.6),
      rise: 2.7,
    });
    expect(r.params).toMatchObject({ type: 'L', landing: { kind: 'WINDERS' } });
    expect(StairParamsSchema.safeParse(r.params).success).toBe(true);
  });

  it('an unrecognised layout (four flights, or a zigzag) gives null params with a reason', () => {
    const four = stairFromScanObjects({
      objects: [box(1, 1.6, 0.8, 0.6, 0, 0.8), box(1, 1.6, 0.8, 1.9, 0.8, 1.6, -HALF_PI), box(1, 1.6, 0.8, 3, 1.6, 0.8, 0), box(1, 1.6, 0.8, 4.3, 2.4, 1.6, -HALF_PI)],
      hallPolygon: rect(5, 3),
      rise: 3.2,
    });
    expect(four.params).toBeNull();
    expect(codes(four)).toContain('LAYOUT_UNRECOGNISED');
    expect(four.confidence).toBe('low');
    const none = stairFromScanObjects({ objects: [box(1, 1, 1, 0, 0, 0, 0, 'storage.cabinet')], hallPolygon: rect(2, 2), rise: 2 });
    expect(none.params).toBeNull();
    expect(codes(none)).toEqual(['NO_FLIGHT_BOXES']);
  });
});

describe('stairFromScanObjects: which boxes count', () => {
  const lBoxes = [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)];
  const hall = rect(2.8, 2.2);

  it('a spurious low box (platform, 0.2 m) is ignored with a reason and changes nothing', () => {
    const plain = stairFromScanObjects({ objects: lBoxes, hallPolygon: hall, rise: 2.8 });
    const r = stairFromScanObjects({ objects: [...lBoxes, box(1, 1, 0.2, 2, 0, 0.5)], hallPolygon: hall, rise: 2.8 });
    expect(r.params).toEqual(plain.params);
    expect(r.reasons).toContainEqual({ code: 'LOW_BOX_IGNORED', value: 0.2 });
  });

  it('hidden boxes and other categories are skipped; raw "stairs" and structure.stairs both count', () => {
    const r = stairFromScanObjects({
      objects: [{ ...lBoxes[0]!, visible: false }, { ...lBoxes[1]!, category: 'stairs' }, box(1, 1, 1, 0, 0, 0, 0, 'structure.step')],
      hallPolygon: hall,
      rise: 2.8,
    });
    expect(r.flights).toBe(1);
  });

  it('a box that matches a raised area within 10 cm is ignored whatever its height', () => {
    const r = stairFromScanObjects({
      objects: [...lBoxes, box(1.5, 1, 0.9, 2.05, 0, 1.6)],
      hallPolygon: hall,
      rise: 2.8,
      raisedAreas: [{ x: 1.35, z: 1.05, width: 1.45, depth: 1.05 }],
    });
    expect(r.reasons).toContainEqual({ code: 'RAISED_AREA_BOX_IGNORED', value: 1 });
    expect(r.flights).toBe(2);
    const without = stairFromScanObjects({ objects: [...lBoxes, box(1.5, 1, 0.9, 2.05, 0, 1.6)], hallPolygon: hall, rise: 2.8 });
    expect(codes(without)).not.toContain('RAISED_AREA_BOX_IGNORED');
  });

  it('LV-4m: a box inside a split raised side (a polygon) at about its elevation is a platform; another height or a box outside is not', () => {
    // The raised side of a split: a trapezoid of the 2.8 x 2.2 hall (bounding rectangle x 0..1.6, z 0..2.2), 0.9 m high.
    const area = { x: 0, z: 0, width: 1.6, depth: 2.2, elevation: 0.9, polygon: [[0, 0], [1.6, 0], [1, 2.2], [0, 2.2]] as Vec2[], split: { a: [1.6, 0], b: [1, 2.2], side: -1 } };
    const platform = box(0.9, 1.8, 0.9, 0.5, 0, 1.1);
    const plain = stairFromScanObjects({ objects: lBoxes, hallPolygon: hall, rise: 2.8 });
    const r = stairFromScanObjects({ objects: [...lBoxes, platform], hallPolygon: hall, rise: 2.8, raisedAreas: [area] });
    expect(r.reasons).toContainEqual({ code: 'RAISED_AREA_BOX_IGNORED', value: 1 });
    expect(r.params).toEqual(plain.params);
    // A box 0.4 m taller than the raised side is not that platform (height rule).
    const tall = stairFromScanObjects({ objects: [...lBoxes, { ...platform, height: 1.3 }], hallPolygon: hall, rise: 2.8, raisedAreas: [area] });
    expect(codes(tall)).not.toContain('RAISED_AREA_BOX_IGNORED');
    // The raised side's elevation is unknown (old data): only the rectangle match applies.
    const { elevation: _e, ...noElevation } = area;
    expect(codes(stairFromScanObjects({ objects: [...lBoxes, platform], hallPolygon: hall, rise: 2.8, raisedAreas: [noElevation] }))).not.toContain('RAISED_AREA_BOX_IGNORED');
    // A box mostly beyond the step line (outside the polygon, under 70 % inside) is not ignored.
    const beside = stairFromScanObjects({ objects: [...lBoxes, box(0.9, 1.8, 0.9, 1.4, 0, 1.1)], hallPolygon: hall, rise: 2.8, raisedAreas: [area] });
    expect(codes(beside)).not.toContain('RAISED_AREA_BOX_IGNORED');
  });

  it('a box that fills the bounding rectangle of an L-shaped raised polygon is not a platform; one inside the L is; a rectangle is unchanged', () => {
    const L: Vec2[] = [[0, 0], [1.6, 0], [1.6, 0.8], [0.7, 0.8], [0.7, 2.2], [0, 2.2]];
    const area = { x: 0, z: 0, width: 1.6, depth: 2.2, elevation: 0.9, polygon: L, split: { a: [1.6, 0], b: [0.7, 2.2], side: -1 } };
    const run = (b: StairScanObject, a: object) => stairFromScanObjects({ objects: [...lBoxes, b], hallPolygon: hall, rise: 2.8, raisedAreas: [a as StairScanArea] });
    // Fills the bounding rectangle but only 64 % lies in the L: kept.
    expect(codes(run(box(1.6, 2.2, 0.9, 0.8, 0, 1.1), area))).not.toContain('RAISED_AREA_BOX_IGNORED');
    // Fills the leg of the L: dropped.
    expect(codes(run(box(0.7, 2.2, 0.9, 0.35, 0, 1.1), area))).toContain('RAISED_AREA_BOX_IGNORED');
    // Same bounds on a rectangular area: dropped as before.
    const rectArea = { x: 0, z: 0, width: 1.6, depth: 2.2 };
    expect(codes(run(box(1.6, 2.2, 0.9, 0.8, 0, 1.1), rectArea))).toContain('RAISED_AREA_BOX_IGNORED');
  });

  it('near-duplicate boxes (80 % overlap in plan and in height) are one flight; a winder turn that merely overlaps its flights stays three', async () => {
    const dup = stairFromScanObjects({ objects: [...lBoxes, box(1, 1.6, 1.4, 1.9, 1.45, 1.65, -HALF_PI)], hallPolygon: hall, rise: 2.8 });
    expect(dup.flights).toBe(2);
    expect(codes(dup)).toContain('BOXES_MERGED');
    // Three boxes of a turn: the middle one overlaps both flights (a few tens of cm) and rises 0.7 m: still three flights, no merge.
    const turn = stairFromScanObjects({
      objects: [box(0.9, 2, 1.2, 0.45, 0, 1), box(2.3, 1.1, 0.7, 1.15, 1.2, 2.45), box(0.9, 2, 1.2, 1.85, 1.9, 1.0)],
      hallPolygon: rect(2.3, 3.1),
      rise: 3.1,
    });
    expect(turn.flights).toBe(3);
    expect(codes(turn)).not.toContain('BOXES_MERGED');
  });

  it('the owner-like layout (middle and last box overlapping, last one lower) is three flights, not merged', () => {
    const r = stairFromScanObjects({
      objects: [box(1.1, 1.6, 1.3, 0.55, 0, 0.8, Math.PI), box(1, 1.7, 1.3, 1.8, 1.3, 1.15, -HALF_PI), box(1.1, 0.6, 0.7, 2.1, 2.2, 0.8, 0)],
      hallPolygon: [[0, 0], [3, 0], [3, 1.6], [0, 1.6]],
      rise: 3.2,
    });
    expect(r.flights).toBe(3);
    expect(codes(r)).not.toContain('BOXES_MERGED');
  });
});

describe('stairFromScanObjects: rise, confidence, base', () => {
  const lBoxes = L_LONG;

  it('high confidence: aligned, chained, covered and inside the hall', () => {
    const r = stairFromScanObjects({ objects: lBoxes, hallPolygon: L_LONG_HALL, rise: 2.8 });
    expect(r.confidence).toBe('high');
    expect(stairFits(r.params!, L_LONG_HALL, 0, 2.8)).toBe(true);
  });

  it('a flight 30 degrees off the 90 degree grid lowers the confidence', () => {
    const r = stairFromScanObjects({ objects: [lBoxes[0]!, { ...lBoxes[1]!, rotationY: -HALF_PI + Math.PI / 6 }], hallPolygon: rect(3, 3), rise: 2.8 });
    expect(r.reasons.find((x) => x.code === 'SKEWED')!.value).toBeGreaterThan(STAIR_SCAN_MAX_SKEW_DEG);
    expect(r.confidence).not.toBe('high');
  });

  it('boxes outside the hall: the footprint share is reported and the confidence is low', () => {
    const r = stairFromScanObjects({ objects: lBoxes, hallPolygon: rect(1.2, 1.2), rise: 2.8 });
    expect(codes(r)).toContain('OUTSIDE_HALL');
    expect(r.confidence).toBe('low');
    expect(r.params).not.toBeNull();
    expect(stairFits(r.params!, rect(1.2, 1.2), 0, 2.8)).toBe(false);
  });

  it('low coverage of the boxes is medium with its share (the named threshold)', () => {
    // The second box stands far from where the L's second flight would be.
    const r = stairFromScanObjects({ objects: [lBoxes[0]!, box(1, 2, 1.4, 2.1, 1.4, 2, -HALF_PI), box(1, 2, 1.4, 5, 1.4, 4, -HALF_PI)], hallPolygon: rect(8, 6), rise: 2.8 });
    const cover = r.reasons.find((x) => x.code === 'LOW_COVERAGE');
    expect(cover?.value).toBeLessThan(STAIR_SCAN_MIN_COVERAGE);
  });

  it('a chain gap over 0.25 m is medium, never a failure', () => {
    const r = stairFromScanObjects({ objects: [lBoxes[0]!, box(1, 2, 1.4, 2.1, 2.0, 2, -HALF_PI)], hallPolygon: L_LONG_HALL, rise: 2.8 });
    expect(r.params).not.toBeNull();
    expect(r.reasons.find((x) => x.code === 'CHAIN_GAP')!.value).toBeCloseTo(0.6, 6);
    expect(r.confidence).toBe('medium');
  });

  it('the rise mismatch is always a number; the rise itself is the input, never the box sum', () => {
    const r = stairFromScanObjects({ objects: lBoxes, hallPolygon: L_LONG_HALL, rise: 2.85 });
    expect(r.riseMismatch).toBeCloseTo(0.05, 6);
    expect(r.params!.riserCount).toBe(16);
  });

  it('an unknown rise reads the boxes extent (top of the highest minus bottom of the lowest), low, RISE_FROM_BOXES; a rise of 0 or less gives null', () => {
    const r = stairFromScanObjects({ objects: lBoxes, hallPolygon: L_LONG_HALL, rise: 0 });
    expect(r.reasons).toContainEqual({ code: 'RISE_FROM_BOXES', value: 2.8 });
    expect(r.confidence).toBe('low');
    expect(r.params!.riserCount).toBe(16);
    // A rise that is not a positive number counts as unknown (never as a stair of that rise).
    const nan = stairFromScanObjects({ objects: [box(1, 2, 1, 1, -1, 1)], hallPolygon: rect(2, 3), rise: Number.NaN });
    expect(nan.reasons).toContainEqual({ code: 'RISE_FROM_BOXES', value: 1 });
    const negative = stairFromScanObjects({ objects: [box(1, 2, 1, 1, 0, 1)], hallPolygon: rect(2, 3), rise: -2 });
    expect(codes(negative)).toContain('RISE_FROM_BOXES');
    expect(negative.confidence).toBe('low');
  });

  it('keeps railings, well, nosing and wall side of the base when compatible; drops a column that no longer fits', () => {
    const base = {
      version: 2, type: 'U', origin: [5, 5], direction: 1, width: 0.9, riserCount: 14, treadDepth: 0.27, turn: 'LEFT', flightSplit: 7, landingDepth: 1, flightGap: 0.3,
      nosing: 0.03, wallSide: 'LEFT', openRisers: true,
      railings: { inner: { kind: 'GLASS', height: 0.95 }, stairwellGuard: true },
      well: { mode: 'COLUMN', column: { shape: 'ROUND', size: 0.25 } },
    } as StairParams;
    const u = stairFromScanObjects({
      objects: [box(0.9, 2, 1.2, 0.45, 0, 1), box(0.9, 2, 1.2, 1.55, 1.25, 1)],
      hallPolygon: rect(2.4, 3),
      rise: 2.45,
      base,
    });
    expect(u.params).toMatchObject({ type: 'U', nosing: 0.03, wallSide: 'LEFT', openRisers: true, railings: base.railings });
    expect(u.params!.flightGap).toBeCloseTo(0.2, 6);
    expect(u.params!.well).toBeUndefined(); // the 0.25 column does not fit a 0.20 well
    expect(u.params!.origin).not.toEqual([5, 5]); // placement comes from the scan
    const l = stairFromScanObjects({ objects: L_LONG, hallPolygon: L_LONG_HALL, rise: 2.8, base });
    expect(l.params).toMatchObject({ type: 'L', nosing: 0.03, railings: base.railings });
    expect(l.params!.well).toBeUndefined();
  });

  it('evidence: an observed riserCount sets the count, the evidence reasons are appended; not observed only adds its reasons', () => {
    const objects = [box(1, 3.2, 2, 1, 0, 2)];
    const seen = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: true, riserCount: 12, reasons: [{ code: 'EVIDENCE_RISERS_COUNTED', value: 12 }] } });
    expect(seen.params!.riserCount).toBe(12);
    expect(seen.reasons).toContainEqual({ code: 'EVIDENCE_RISERS_COUNTED', value: 12 });
    expect(codes(seen)).not.toContain('RISERS_ESTIMATED');
    expect(codes(stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: true } }))).not.toContain('EVIDENCE_NOT_OBSERVED');
    const unobserved = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: false, riserCount: 5, going: 0.3 } });
    expect(unobserved.params!.riserCount).toBe(11);
    expect(codes(unobserved)).toContain('EVIDENCE_NOT_OBSERVED');
    expect(codes(unobserved)).not.toContain('EVIDENCE_GOING_USED');
    const poor = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: false, reasons: [{ code: 'EVIDENCE_FIT_POOR' }] } });
    expect(codes(poor)).toContain('EVIDENCE_FIT_POOR');
    expect(codes(poor)).not.toContain('EVIDENCE_NOT_OBSERVED');
  });

  it('evidence: the rise is never replaced, and riserHeights / treadDepths / totalRise no longer exist (ignored when a stale caller sends them)', () => {
    const objects = [box(1, 3.2, 2, 1, 0, 2)];
    const plain = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2 });
    const stale = { observed: true, totalRise: 2.5, riserHeights: Array(12).fill(0.2), treadDepths: [0.3] } as unknown as StairScanEvidence;
    const r = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: stale });
    expect(r).toEqual(plain);
    // An unusable riserCount is ignored without a reason.
    for (const riserCount of [1, 2.5, Number.NaN, Infinity]) {
      const x = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: true, riserCount } });
      expect(x).toEqual(plain);
    }
  });

  describe('the riser count is the user\'s choice', () => {
    const objects = [box(1, 3.2, 2, 1, 0, 2)]; // one flight, 2 m: the estimate is 11 risers
    const straight = (riserCount: number): StairParams => ({ version: 1, type: 'STRAIGHT', origin: [5, 5], direction: 0, width: 1, riserCount, treadDepth: 0.27 });
    const run = (base?: StairParams, evidence?: Parameters<typeof stairFromScanObjects>[0]['evidence']) =>
      stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, ...(base ? { base } : {}), ...(evidence ? { evidence } : {}) });

    it('a base keeps its count (no estimate reason); the tread follows from the walking length / treads', () => {
      const r = run(straight(12));
      expect(r.params!.riserCount).toBe(12);
      expect(codes(r)).not.toContain('RISERS_ESTIMATED');
      expect(r.params!.treadDepth).toBeCloseTo(3.2 / 11, 3);
      expect(run().params!.riserCount).toBe(11); // no base: the estimate, with its reason
      expect(codes(run())).toContain('RISERS_ESTIMATED');
    });

    it('a clamped tread is reported, and a tread under the usability limit is not offered (TREAD_TOO_SHORT)', () => {
      // A 2.0 m long box with 20 risers (0.10 m each): 2.0 / 19 = 0.105 m, pulled to 0.15 m: under STAIR_SCAN_MIN_TREAD, so no params.
      const r = stairFromScanObjects({ objects: [box(1, 2, 2, 1, 0, 1)], hallPolygon: rect(2, 4), rise: 2, base: straight(20) });
      expect(r.params).toBeNull();
      expect(r.confidence).toBe('low');
      expect(r.reasons).toContainEqual({ code: 'TREAD_CLAMPED', value: 0.105 });
      expect(r.reasons).toContainEqual({ code: 'TREAD_TOO_SHORT', value: 0.15 });
      expect(stairScanNotes(r).map((x) => x.code)).toContain('TREAD_TOO_SHORT');
    });

    it('a count that makes the riser unbuildable (over 0.25 m) is not kept: the estimate is used and said', () => {
      const r = run(straight(6)); // 2 m / 6 = 0.33 m
      expect(r.params!.riserCount).toBe(11);
      expect(codes(r)).toContain('RISERS_ESTIMATED');
    });

    it('an observed riser count replaces the base count', () => {
      const r = run(straight(12), { observed: true, riserCount: 10, reasons: [{ code: 'EVIDENCE_RISERS_DERIVED', value: 10 }] });
      expect(r.params!.riserCount).toBe(10);
      expect(codes(r)).toContain('EVIDENCE_RISERS_DERIVED');
    });

    it('an L / U suggestion keeps the base count and its flight split follows it', () => {
      const l = stairFromScanObjects({ objects: L_LONG, hallPolygon: L_LONG_HALL, rise: 2.8, base: straight(14) });
      expect(l.params).toMatchObject({ type: 'L', riserCount: 14 });
      expect(l.params!.flightSplit).toBeGreaterThanOrEqual(1);
      expect(l.params!.flightSplit).toBeLessThanOrEqual(13);
    });

    describe('per-step list', () => {
      const steps = Array.from({ length: 12 }, (_, i) => ({ rise: 2 / 12, ...(i < 11 ? { going: 0.27 } : {}) }));
      const stepped: StairParams = { ...straight(12), steps };

      it('a STRAIGHT base keeps its steps for a STRAIGHT suggestion (and the count follows the steps)', () => {
        const r = run(stepped);
        expect(r.params!.steps).toEqual(steps);
        expect(r.params!.riserCount).toBe(12);
        expect(codes(r)).not.toContain('STEPS_DROPPED');
        expect(StairParamsSchema.safeParse(r.params).success).toBe(true);
      });

      it('an L suggestion drops them with STEPS_DROPPED (a note the person reads)', () => {
        const l = stairFromScanObjects({ objects: L_LONG, hallPolygon: L_LONG_HALL, rise: 2.8, base: { ...stepped, riserCount: 14, steps: [...steps, { rise: 0.1 }, { rise: 0.1 }] } });
        expect(l.params!.type).toBe('L');
        expect(l.params!.steps).toBeUndefined();
        expect(l.reasons).toContainEqual({ code: 'STEPS_DROPPED' });
        expect(stairScanNotes(l).map((x) => x.code)).toContain('STEPS_DROPPED');
        expect(l.params!.riserCount).toBe(14);
      });

      it('an observed riser count replaces the steps too (dropped, said)', () => {
        const r = run(stepped, { observed: true, riserCount: 10 });
        expect(r.params!.steps).toBeUndefined();
        expect(r.params!.riserCount).toBe(10);
        expect(codes(r)).toContain('STEPS_DROPPED');
      });
    });
  });

  it('owner-like hall (rounded copy), no base: the 18-riser stair its three boxes describe only fits with a 0.15 m tread: not offered (TREAD_TOO_SHORT)', () => {
    const r = stairFromScanObjects({
      objects: [box(1.1, 1.6, 1.3, 0.55, 0, 0.8, Math.PI), box(1, 1.7, 1.3, 1.8, 1.3, 1.15, -HALF_PI), box(1.1, 0.6, 0.7, 2.1, 2.2, 0.8, 0)],
      hallPolygon: [[0, 0], [3, 0], [3, 1.6], [0, 1.6]],
      rise: 3.2,
    });
    expect(r.flights).toBe(3);
    expect(r.params).toBeNull();
    expect(r.confidence).toBe('low');
    expect(codes(r)).toEqual(expect.arrayContaining(['TREAD_CLAMPED', 'OUTSIDE_HALL', 'TREAD_TOO_SHORT']));
    expect(r.reasons).toContainEqual({ code: 'TREAD_TOO_SHORT', value: 0.15 });
    expect(codes(r)).toContain('OUTSIDE_HALL');
    expect(r.riseMismatch).toBeGreaterThanOrEqual(0.1);
  });

  describe('shrink to fit (the owner-like stair hall: 2.99 x 1.64 m with a notch, three boxes, 15 risers)', () => {
    const HALL: Vec2[] = [[0, 0], [2.99, 0], [2.99, 0.19], [2.66, 0.19], [2.66, 1.64], [0, 1.64]];
    const OBJECTS = [box(1.1, 1.64, 1.31, 0.55, 0, 0.82, Math.PI), box(0.99, 1.66, 1.28, 1.83, 1.33, 1.14, -HALF_PI), box(1.07, 0.64, 0.74, 2.13, 2.18, 0.79, 0)];
    const base = { ...defaultStairParams('STRAIGHT', 3.2), riserCount: 15 };

    it('is a U with winders around a round well, steeper than 0.20 m (0.15 m, the editor minimum), medium, noted TREAD_ESTIMATED: offered and fitting the hall', () => {
      // Earlier read as an L with winders and a 0.084 m tread (the end boxes' spans taken for the flights): refused. The owner built this stair by hand as a U.
      const r = stairFromScanObjects({ objects: OBJECTS, hallPolygon: HALL, rise: 3.2, base });
      expect(r.params).not.toBeNull();
      expect(r.params!.type).toBe('U');
      expect(r.params!.landing).toEqual({ kind: 'WINDERS', winderCount: expect.any(Number) });
      expect(r.params!.landing!.winderCount).toBeGreaterThanOrEqual(3);
      expect(r.params!.well).toMatchObject({ mode: 'COLUMN', column: { shape: 'ROUND' } });
      expect(r.params!.width).toBeGreaterThanOrEqual(0.95);
      expect(r.params!.width).toBeLessThanOrEqual(1.1);
      expect(r.params!.riserCount).toBe(15);
      expect(r.params!.treadDepth).toBeGreaterThanOrEqual(0.15);
      expect(r.confidence).not.toBe('high');
      if (r.params!.treadDepth < STAIR_SCAN_MIN_TREAD) expect(codes(r)).toContain('TREAD_ESTIMATED');
      else expect(stairScanEstimatedTread(r)).toBeNull();
      expect(codes(r)).not.toContain('OUTSIDE_HALL');
      expect(stairFits(r.params!, HALL, 0, 3.2)).toBe(true);
      const s = stairSuggestionForSpace({ x: 0, z: 0, rotationY: 0, elevation: 0, room: { floorPolygon: HALL, stairObjects: OBJECTS } }, 0, 3.2, base)!;
      expect(s.fits).toBe(true);
      expect(s.homeParams).not.toBeNull();
    });

    it('a width cut that still leaves a buildable tread is offered (WIDTH_REDUCED stays a note)', () => {
      // 1 x 3.2 m box, 2 m rise: tread 0.32 m; the hall is 0.07 m too narrow for the width, so the width is cut and the tread stays.
      const r = stairFromScanObjects({ objects: [box(1, 3.2, 2, 0.5, 0, 1.6)], hallPolygon: rect(0.93, 3.4), rise: 2 });
      expect(r.params).not.toBeNull();
      expect(codes(r)).toContain('OUTSIDE_HALL');
      expect(codes(r)).not.toContain('WIDTH_REDUCED');
      expect(r.params!.width).toBe(1);
      expect(r.params!.treadDepth).toBeGreaterThanOrEqual(STAIR_SCAN_MIN_TREAD);
    });

    it('a hall that is far too small is not shrunk (best placement under 85 % inside): OUTSIDE_HALL stays', () => {
      const r = stairFromScanObjects({ objects: OBJECTS, hallPolygon: rect(1.5, 1.64), rise: 3.2, base });
      expect(codes(r)).toContain('OUTSIDE_HALL');
      expect(codes(r)).not.toContain('WIDTH_REDUCED');
      expect(codes(r)).not.toContain('TREAD_REDUCED');
    });

    it('a straight stair a few cm too long gets shorter treads (TREAD_REDUCED), the width is kept', () => {
      // One box 1 x 3.2 m, 2 m rise: the boxes give a tread of 0.32 m; the hall is 0.3 m shorter than that stair.
      const r = stairFromScanObjects({ objects: [box(1, 3.2, 2, 0.6, 0, 1.6)], hallPolygon: rect(1.2, 2.9), rise: 2 });
      expect(r.params!.type).toBe('STRAIGHT');
      expect(codes(r)).toContain('OUTSIDE_HALL');
      expect(codes(r)).not.toContain('TREAD_REDUCED');
      expect(codes(r)).not.toContain('WIDTH_REDUCED');
      expect(r.params!.width).toBe(1);
      expect(r.params!.treadDepth).toBeCloseTo(0.32);
      expect(r.params!.treadDepth).toBeGreaterThanOrEqual(STAIR_SHRINK_TREAD_FLOOR - 1e-9);
      expect(stairFits(r.params!, rect(1.2, 2.9), 0, 2)).toBe(false);
      expect(r.confidence).not.toBe('high');
    });
  });
});

describe('stairFromScanObjects: usability gate (tread depth and width of the final suggestion)', () => {
  it('the limits are named: 0.20 m tread, 1.20 m width', () => {
    expect(STAIR_SCAN_MIN_TREAD).toBe(0.2);
    expect(STAIR_SCAN_MAX_WIDTH).toBe(1.2);
  });

  it('a reading whose tread is under the limit is not offered: null params, TREAD_TOO_SHORT with the tread, low (also through the space suggestion)', () => {
    // The L_LONG flights, 3.4 m rise: 19 risers, 17 treads over 3 m of walking = 0.176 m (not clamped, still too short).
    const r = stairFromScanObjects({ objects: L_LONG, hallPolygon: rect(4, 3.5), rise: 3.4 });
    expect(r.params).toBeNull();
    expect(r.confidence).toBe('low');
    expect(r.reasons).toContainEqual({ code: 'TREAD_TOO_SHORT', value: 0.176 });
    expect(codes(r)).not.toContain('TREAD_CLAMPED');
    expect(stairScanNotes(r).map((x) => x.code)).toContain('TREAD_TOO_SHORT');
    const s = stairSuggestionForSpace({ x: 0, z: 0, rotationY: 0, elevation: 0, room: { floorPolygon: rect(4, 3.5), stairObjects: L_LONG } }, 0, 3.4)!;
    expect(s.params).toBeNull();
    expect(s.homeParams).toBeNull();
    expect(s.fits).toBe(true);
    // At 2.8 m the same boxes give 0.214 m: offered.
    expect(stairFromScanObjects({ objects: L_LONG, hallPolygon: L_LONG_HALL, rise: 2.8 }).params!.treadDepth).toBeGreaterThanOrEqual(STAIR_SCAN_MIN_TREAD);
  });

  it('a too-wide reading is skipped in favour of the next one that passes (here the straight reading of the same boxes)', () => {
    // A 1.0 m wide flight (up) and a 1.5 m wide one (along +x): read as an L the width is 1.25 m, over the limit while one box is under it.
    const boxes = [box(1.0, 3.4, 2.2, 0.6, 0, 1.7), box(1.5, 0.9, 0.6, 1.55, 2.2, 2.65, -HALF_PI)];
    const r = stairFromScanObjects({ objects: boxes, hallPolygon: rect(4, 4), rise: 2.8 });
    expect(r.params).not.toBeNull();
    expect(r.params!.type).toBe('STRAIGHT');
    expect(r.params!.width).toBeLessThanOrEqual(STAIR_SCAN_MAX_WIDTH);
    expect(codes(r)).not.toContain('WIDTH_IMPLAUSIBLE');
  });

  it('a width over the limit is fine when every flight box is at least that wide across its run', () => {
    const r = stairFromScanObjects({ objects: [box(1.3, 3.4, 2.2, 0.75, 0, 1.7), box(1.5, 0.9, 0.6, 1.85, 2.2, 2.65, -HALF_PI)], hallPolygon: rect(4, 4), rise: 2.8 });
    expect(r.params).toMatchObject({ type: 'L', width: 1.4 });
    expect(r.confidence).toBe('high');
    expect(codes(r)).not.toContain('WIDTH_IMPLAUSIBLE');
  });

  it('when no reading passes the width gate the result is null with WIDTH_IMPLAUSIBLE (value = the width)', () => {
    // Two antiparallel flights, 1.0 m and 1.5 m wide: a U 1.25 m wide whichever way the axes are read.
    const r = stairFromScanObjects({ objects: [box(1.0, 2.2, 1.2, 0.5, 0, 1.1), box(1.5, 2.2, 1.2, 1.95, 1.25, 1.1)], hallPolygon: rect(3.4, 3), rise: 2.45 });
    expect(r.params).toBeNull();
    expect(r.confidence).toBe('low');
    expect(r.reasons).toContainEqual({ code: 'WIDTH_IMPLAUSIBLE', value: 1.25 });
  });
});

describe('E22e2 scan dimensions', () => {
  it('keeps an observed riser count across hall sizes', () => {
    const objects = [box(1, 3.2, 2, 0.5, 0, 1.6)];
    const evidence = { observed: true, riserCount: 10 };
    const roomy = stairFromScanObjects({ objects, hallPolygon: rect(3, 4), rise: 2, evidence });
    const tight = stairFromScanObjects({ objects, hallPolygon: rect(0.93, 3.4), rise: 2, evidence });
    expect(roomy.params).not.toBeNull();
    expect(tight.params).toEqual(roomy.params);
    expect(tight.params!.riserCount).toBe(10);
    expect(codes(tight)).toContain('OUTSIDE_HALL');
  });
  it('does not change a box reading to fit a tighter hall', () => {
    const objects = [box(1, 3.2, 2, 0.5, 0, 1.6)];
    const roomy = stairFromScanObjects({ objects, hallPolygon: rect(3, 4), rise: 2 });
    const tight = stairFromScanObjects({ objects, hallPolygon: rect(0.93, 3.4), rise: 2 });
    expect(roomy.params).not.toBeNull();
    expect(tight.params).not.toBeNull();
    expect(tight.params).toEqual(roomy.params);
    expect(codes(tight)).toContain('OUTSIDE_HALL');
    expect(codes(tight)).not.toContain('WIDTH_REDUCED');
    expect(codes(tight)).not.toContain('TREAD_REDUCED');
  });
});

describe('shrinkStairToFit', () => {
  const straight = (width: number, riserCount: number, treadDepth: number): StairParams => ({ ...defaultStairParams('STRAIGHT', riserCount * 0.175), width, riserCount, treadDepth, origin: [0, 0], direction: 0 });
  const rise = (p: StairParams) => p.riserCount * 0.175;
  const run = (p: StairParams, hall: Vec2[]) => shrinkStairToFit(p, hall, 0, rise(p));

  it('null when the stair already fits somewhere', () => {
    expect(run(straight(0.9, 12, 0.25), rect(4, 2))).toBeNull();
  });

  it('null when the best placement is under 85 % inside', () => {
    const p = straight(1, 12, 0.27);
    expect(run(p, rect(3.5, 0.8))).toBeNull(); // 0.8 / 1.0 = 80 % of the width
  });

  it('keeps the width and cuts the tread first, never below 0.22 m', () => {
    const p = straight(0.9, 12, 0.27);
    const r = run(p, rect(2.75, 1))!;
    expect(r).not.toBeNull();
    expect(r.widthReduced).toBe(false);
    expect(r.treadReduced).toBe(true);
    expect(r.params.width).toBe(0.9);
    expect(r.params.treadDepth).toBeGreaterThanOrEqual(STAIR_SHRINK_TREAD_FLOOR - 1e-9);
    expect(r.params.treadDepth).toBeLessThan(0.27);
    expect(stairFits(r.params, rect(2.75, 1), 0, rise(p))).toBe(true);
  });

  it('cuts the width in 5 cm steps (the smallest cut that fits) and never raises the tread', () => {
    const p = straight(1, 12, 0.18);
    const r = run(p, rect(4, 0.93))!;
    expect(r.widthReduced).toBe(true);
    expect(r.treadReduced).toBe(false);
    expect(r.params.width).toBe(0.95);
    expect(r.params.treadDepth).toBe(0.18); // already under the floor: left alone
  });

  it('never cuts the width by more than 0.15 m or below 0.80 m', () => {
    expect(run(straight(0.88, 12, 0.25), rect(4, 0.76))).toBeNull(); // would need 0.76 m, the floor is 0.80
    const r = run(straight(1.2, 12, 0.25), rect(4, 1.05))!; // 1.05 m is 0.15 below: allowed
    expect(r.params.width).toBe(1.05);
    expect(run(straight(1.2, 12, 0.25), rect(4, 1.0))).toBeNull(); // 1.0 m is 0.20 below: share 83 % anyway
  });

  it('an L with winders in the notched hall: 1.00 m is about 8 cm too wide whatever the split, so 0.95 m with the split moved fits', () => {
    const l: StairParams = { ...defaultStairParams('L', 3.2, { riserCount: 15, width: 1 }), treadDepth: 0.22, flightSplit: 9, landing: { kind: 'WINDERS', winderCount: 4 }, version: 2 };
    const hall: Vec2[] = [[0, 0], [2.99, 0], [2.99, 0.19], [2.66, 0.19], [2.66, 1.64], [0, 1.64]];
    const r = shrinkStairToFit(l, hall, 0, 3.2)!;
    expect(r).not.toBeNull();
    expect(r.widthReduced).toBe(true);
    expect(r.treadReduced).toBe(false);
    expect(r.params.width).toBe(0.95);
    expect(r.params.treadDepth).toBe(0.22);
    expect(r.params.landing).toMatchObject({ kind: 'WINDERS' });
    expect(r.params.landing!.winderCount).toBeGreaterThanOrEqual(2);
    expect(r.params.landing!.winderCount).toBeLessThanOrEqual(4);
    expect(Math.abs(r.params.flightSplit! - 9)).toBeLessThanOrEqual(STAIR_SHRINK_SPLIT_SPAN);
    expect(StairParamsSchema.safeParse(r.params).success).toBe(true);
    expect(stairFits(r.params, hall, 0, 3.2)).toBe(true);
  });
});

describe('stairSuggestionForSpace: room frame to home frame', () => {
  it('moves the origin with spaceToHome and turns the direction by the space rotation; null without stairs boxes', () => {
    const space = {
      x: 10, z: 5, rotationY: HALF_PI, elevation: 0,
      room: { floorPolygon: L_LONG_HALL, stairObjects: L_LONG },
    };
    const s = stairSuggestionForSpace(space, 0, 2.8)!;
    const home = spaceToHome(space, 0, s.params!.origin);
    expect(s.homeParams!.origin[0]).toBeCloseTo(home.x, 9);
    expect(s.homeParams!.origin[1]).toBeCloseTo(home.z, 9);
    expect(s.homeParams!.direction).toBeCloseTo(s.params!.direction + HALF_PI, 9);
    // The same footprint, rotated: areas agree.
    const area = (p: StairParams) => stairLayout(p, 0, 2.8).footprint.length;
    expect(area(s.homeParams!)).toBe(area(s.params!));
    expect(stairSuggestionForSpace({ ...space, room: { floorPolygon: space.room.floorPolygon } }, 0, 2.8)).toBeNull();
    expect(stairSuggestionForSpace({ ...space, room: { ...space.room, stairObjects: [box(1, 1, 0.2, 0, 0, 0)] } }, 0, 2.8)).toBeNull();
  });

  it('a suggestion that does not fit the hall is treated like not recognised: no params, no homeParams, fits false, the reason stays', () => {
    const base = { x: 0, z: 0, rotationY: 0, elevation: 0 };
    const stairObjects = L_LONG;
    const fit = stairSuggestionForSpace({ ...base, room: { floorPolygon: L_LONG_HALL, stairObjects } }, 0, 2.8)!;
    expect(fit.fits).toBe(true);
    expect(fit.homeParams).not.toBeNull();
    const tight = stairSuggestionForSpace({ ...base, room: { floorPolygon: rect(1.2, 1.2), stairObjects } }, 0, 2.8)!;
    expect(tight.fits).toBe(false);
    expect(tight.params).toBeNull();
    expect(tight.homeParams).toBeNull();
    expect(tight.reasons.map((r) => r.code)).toContain('OUTSIDE_HALL');
    expect(stairScanNotes(tight).map((r) => r.code)).toContain('OUTSIDE_HALL');
    // Not recognised for another reason: no params, fits stays true.
    const four = stairSuggestionForSpace({ ...base, room: { floorPolygon: rect(9, 9), stairObjects: [...stairObjects, box(1, 1.6, 0.8, 3, 2.8, 0.8), box(1, 1.6, 0.8, 4.3, 3.6, 1.6, -HALF_PI)] } }, 0, 2.8)!;
    expect(four.homeParams).toBeNull();
    expect(four.fits).toBe(true);
  });

  it('hasStairScanObjects: only visible tall stairs boxes', () => {
    expect(hasStairScanObjects({ room: { stairObjects: [box(1, 1, 1, 0, 0, 0)] } as never })).toBe(true);
    expect(hasStairScanObjects({ room: { stairObjects: [{ ...box(1, 1, 1, 0, 0, 0), visible: false }] } as never })).toBe(false);
    expect(hasStairScanObjects({ room: {} as never })).toBe(false);
    expect(hasStairScanObjects(null)).toBe(false);
  });
});

describe('stairScanObjectsOf: the slim list of the home read', () => {
  const full = { id: 'x', category: 'structure.stairs', rawCategory: 'stairs', source: 'ROOMPLAN', colorHex: '#aabbcc', textureUrl: 'https://x/t.png', visible: true, userCorrected: false, width: 1, depth: 2, height: 3, position: { x: 1, y: 0, z: 2 }, rotationY: 0.5 };
  it('keeps geometry and the resolved category only; skips hidden, other categories and broken boxes', () => {
    const out = stairScanObjectsOf([full, { ...full, category: 'stairs', rawCategory: undefined }, { ...full, visible: false }, { ...full, category: 'seating.sofa', rawCategory: 'sofa' }, { ...full, width: 0 }, { ...full, position: null }, null, 'x']);
    expect(out).toEqual([
      { category: 'structure.stairs', width: 1, depth: 2, height: 3, position: { x: 1, y: 0, z: 2 }, rotationY: 0.5 },
      { category: 'structure.stairs', width: 1, depth: 2, height: 3, position: { x: 1, y: 0, z: 2 }, rotationY: 0.5 },
    ]);
    expect(Object.keys(out[0]!).sort()).toEqual(['category', 'depth', 'height', 'position', 'rotationY', 'width']);
  });
  it('is capped', () => {
    expect(stairScanObjectsOf(Array.from({ length: 40 }, () => full))).toHaveLength(STAIR_SCAN_MAX_OBJECTS);
  });
});

describe('stairScanNotes', () => {
  it('nothing for high confidence; housekeeping reasons never; every other reason otherwise', () => {
    const high = stairFromScanObjects({ objects: [box(1, 3.2, 2, 1, 0, 2), box(1, 1, 0.2, 5, 0, 5)], hallPolygon: rect(2, 4), rise: 2 });
    expect(high.confidence).toBe('high');
    expect(codes(high)).toEqual(expect.arrayContaining(['LOW_BOX_IGNORED', 'RISERS_ESTIMATED']));
    expect(stairScanNotes(high)).toEqual([]);
    const low = stairFromScanObjects({ objects: [box(1, 3.2, 2, 1, 0, 2)], hallPolygon: rect(1, 1), rise: 2 });
    expect(stairScanNotes(low).map((r) => r.code)).toContain('OUTSIDE_HALL');
    expect(stairScanNotes(low).map((r) => r.code)).not.toContain('RISERS_ESTIMATED');
  });
});

/**
 * The owner's real hall (home Evim, 'Stairs', 2.994 x 1.637 m): three RoomPlan boxes A (1.10 x 1.64, rise 0..1.31, along z), C (0.99 x 1.66,
 * 1.33..2.61, along x) and B (1.07 x 0.64, 2.18..2.92); rise 3.258. The owner built the stair by hand: a U with WINDERS (4 per quarter,
 * 8 in all) around a round column well (0.4, gap 0.5, width 1.0, 15 risers, tread 0.15, flight split 3). The boxes are that stair's parts:
 * A = the first flight with the first quarter of winders (88 % of A is inside the owner's footprint), C = the winder strip (97 %), B = the
 * second quarter with the second flight (96 %). They are NOT three flights with two turns, so the end boxes' spans are not the flights' goings.
 * The stair as stored pokes 0.076 m out of the hall; the suggestion is sized to fit it (the stored stair is the "base", as in the editor).
 */
describe('Evim hall stair boxes (real data)', () => {
  const hallPolygon = evimStairBoxes.hallPolygon as Vec2[];
  const objects = evimStairBoxes.stairs as StairScanObject[];
  // The owner's stored stair (home frame), moved into the room frame of the hall: space x -1.407, z -0.963, rotation -1.286.
  const stored: StairParams = {
    version: 2, type: 'U', turn: 'LEFT', width: 1, riserCount: 15, treadDepth: 0.15, flightSplit: 3, landingDepth: 1.01, flightGap: 0.5,
    origin: [0.6196899494476068, 0.013173604105267328], direction: -Math.PI / 2,
    landing: { kind: 'WINDERS', winderCount: 4 }, well: { mode: 'COLUMN', column: { size: 0.4, shape: 'ROUND' } },
  };
  const run = (base?: StairParams) => stairFromScanObjects({ objects, hallPolygon, rise: evimStairBoxes.rise, ...(base ? { base } : {}) });
  const boxRing = (o: StairScanObject) => footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY });
  const share = (p: StairParams) => {
    const fp = stairLayout(p, 0, evimStairBoxes.rise).footprint;
    return objects.map((o) => polygonIntersectionArea(fp, boxRing(o)) / (o.width * o.depth));
  };

  it("the owner's hand-built stair overlaps the boxes: A, C and B are covered 88 / 97 / 96 %", () => {
    const [b, a, c] = share(stored);
    expect(a).toBeGreaterThan(0.85);
    expect(c).toBeGreaterThan(0.95);
    expect(b).toBeGreaterThan(0.95);
  });

  it('with the owner stair as the base (15 risers, the editor retest) it is a U on winders around a round well that fits the hall and covers the boxes', () => {
    const r = run(stored);
    expect(r.flights).toBe(3);
    expect(r.riseMismatch).toBeLessThan(0.1);
    expect(r.params).not.toBeNull();
    const p = r.params!;
    expect(p.type).toBe('U');
    expect(p.landing).toEqual({ kind: 'WINDERS', winderCount: expect.any(Number) });
    expect([3, 4]).toContain(p.landing!.winderCount);
    expect(p.width).toBeGreaterThanOrEqual(0.95);
    expect(p.width).toBeLessThanOrEqual(1.1);
    expect(p.well).toMatchObject({ mode: 'COLUMN', column: { shape: 'ROUND' } });
    expect(p.riserCount).toBe(15);
    expect(p.turn).toBe('LEFT');
    expect(stairFits(p, hallPolygon, 0, evimStairBoxes.rise)).toBe(true);
    // Covered share of the boxes' union and of each box.
    const fp = stairLayout(p, 0, evimStairBoxes.rise).footprint;
    const parts = share(p);
    expect(Math.min(...parts)).toBeGreaterThan(0.7);
    expect(parts.reduce((x, y) => x + y, 0) / parts.length).toBeGreaterThan(0.8);
    expect(polygonIntersectionArea(fp, hallPolygon) / polygonArea(fp)).toBeGreaterThan(0.99);
    expect(r.confidence).not.toBe('high'); // the 0.15 m tread is the editor minimum
    // The tread was not measured: it is noted as a guess (shown at any confidence), never as a shrink.
    expect(r.reasons).toContainEqual({ code: 'TREAD_ESTIMATED', value: p.treadDepth });
    expect(codes(r)).not.toContain('TREAD_REDUCED');
    expect(stairScanNotes(r).map((x) => x.code)).toContain('TREAD_ESTIMATED');
    expect(stairScanNotes({ ...r, confidence: 'high' }).map((x) => x.code)).toContain('TREAD_ESTIMATED');
    expect(stairScanEstimatedTread(r)).toBe(p.treadDepth);
    expect(stairScanEstimatedTread({ params: null, reasons: r.reasons })).toBeNull();
    expect(codes(r)).not.toContain('OUTSIDE_HALL');
  });

  it('without a draft (19 risers by default) the hall cannot take the stair: not offered, with the true reasons, not forced', () => {
    const r = run();
    expect(r.flights).toBe(3);
    expect(r.params).toBeNull();
    expect(codes(r)).toContain('OUTSIDE_HALL');
  });
});

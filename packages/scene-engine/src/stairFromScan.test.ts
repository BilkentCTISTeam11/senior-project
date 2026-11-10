import { describe, expect, it } from 'vitest';
import { StairParamsSchema, spaceToHome, type StairParams, type Vec2 } from '@keyif/scene-schema';
import { stairLayout } from './stairs';
import { stairFits } from './stairDefaults';
import {
  STAIR_SCAN_MAX_SKEW_DEG,
  STAIR_SCAN_MIN_COVERAGE,
  hasStairScanObjects,
  stairScanObjectsOf,
  stairScanNotes,
  STAIR_SCAN_MAX_OBJECTS,
  stairFromScanObjects,
  stairSuggestionForSpace,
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

describe('stairFromScanObjects: layouts', () => {
  // Two boxes: up along +z (x 0.1..1.1, z 0..1.6), then along +x (z 1.1..2.1, x 1.1..2.7). 16 risers, 2.8 m.
  const lBoxes = [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)];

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
    const r = stairFromScanObjects({ objects: lBoxes, hallPolygon: rect(2.8, 2.2), rise: 2.8 });
    expect(r.flights).toBe(2);
    expect(r.params).toMatchObject({ type: 'L', turn: 'LEFT', width: 1, riserCount: 16, direction: -HALF_PI, version: 2, landing: { kind: 'LANDING' } });
    expect(StairParamsSchema.safeParse(r.params).success).toBe(true);
    expect(r.params!.origin[0]).toBeCloseTo(0.6, 6);
    expect(r.params!.origin[1]).toBeCloseTo(0, 6);
    expect(r.riseMismatch).toBe(0);
    // Mirror image: the second flight goes along -x, the turn is RIGHT.
    const mirrored = [box(1, 1.6, 1.4, 2.2, 0, 0.8), box(1, 1.6, 1.4, 0.9, 1.4, 1.6, HALF_PI)];
    const m = stairFromScanObjects({ objects: mirrored, hallPolygon: rect(2.8, 2.2), rise: 2.8 });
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
      hallPolygon: rect(2.3, 3),
      rise: 3.1,
    });
    expect(r.flights).toBe(3);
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
  const lBoxes = [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)];

  it('high confidence: aligned, chained, covered and inside the hall', () => {
    const r = stairFromScanObjects({ objects: lBoxes, hallPolygon: rect(2.8, 2.2), rise: 2.8 });
    expect(r.confidence).toBe('high');
    expect(stairFits(r.params!, rect(2.8, 2.2), 0, 2.8)).toBe(true);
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
  });

  it('low coverage of the boxes is medium with its share (the named threshold)', () => {
    // The second box stands far from where the L's second flight would be.
    const r = stairFromScanObjects({ objects: [lBoxes[0]!, box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI), box(1, 1.6, 1.4, 5, 1.4, 4, -HALF_PI)], hallPolygon: rect(8, 6), rise: 2.8 });
    const cover = r.reasons.find((x) => x.code === 'LOW_COVERAGE');
    expect(cover?.value).toBeLessThan(STAIR_SCAN_MIN_COVERAGE);
  });

  it('a chain gap over 0.25 m is medium, never a failure', () => {
    const r = stairFromScanObjects({ objects: [lBoxes[0]!, box(1, 1.6, 1.4, 1.9, 2.0, 1.6, -HALF_PI)], hallPolygon: rect(2.8, 2.2), rise: 3.4 });
    expect(r.params).not.toBeNull();
    expect(r.reasons.find((x) => x.code === 'CHAIN_GAP')!.value).toBeCloseTo(0.6, 6);
    expect(r.confidence).toBe('medium');
  });

  it('the rise mismatch is always a number; the rise itself is the input, never the box sum', () => {
    const r = stairFromScanObjects({ objects: lBoxes, hallPolygon: rect(2.8, 2.2), rise: 3.2 });
    expect(r.riseMismatch).toBeCloseTo(0.4, 6);
    expect(r.params!.riserCount).toBe(18);
  });

  it('an unknown rise reads the boxes extent (top of the highest minus bottom of the lowest), low, RISE_FROM_BOXES; a rise of 0 or less gives null', () => {
    const r = stairFromScanObjects({ objects: lBoxes, hallPolygon: rect(2.8, 2.2), rise: 0 });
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
    const l = stairFromScanObjects({ objects: [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)], hallPolygon: rect(2.8, 2.2), rise: 2.8, base });
    expect(l.params).toMatchObject({ type: 'L', nosing: 0.03, railings: base.railings });
    expect(l.params!.well).toBeUndefined();
  });

  it('evidence: observed totalRise (more than 3 cm off) replaces the rise, observed risers set the count; not observed only adds a reason', () => {
    const objects = [box(1, 3.2, 2, 1, 0, 2)];
    const seen = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: true, totalRise: 2.1, riserHeights: Array(12).fill(0.175) } });
    expect(seen.params!.riserCount).toBe(12);
    expect(codes(seen)).toEqual(expect.arrayContaining(['EVIDENCE_RISE_USED', 'EVIDENCE_RISERS_USED']));
    expect(codes(seen)).not.toContain('RISERS_ESTIMATED');
    const small = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: true, totalRise: 2.02 } });
    expect(codes(small)).not.toContain('EVIDENCE_RISE_USED');
    const unobserved = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: false, totalRise: 5, riserHeights: [0.2, 0.2] } });
    expect(unobserved.params!.riserCount).toBe(11);
    expect(codes(unobserved)).toContain('EVIDENCE_NOT_OBSERVED');
  });

  it('evidence: observed riser heights that are too few or hold a bad value are rejected with a reason, not ignored silently', () => {
    const objects = [box(1, 3.2, 2, 1, 0, 2)];
    for (const riserHeights of [[0.2], [], Array(12).fill(0.175).map((h, i) => (i === 3 ? 0 : h)), Array(12).fill(0.175).map((h, i) => (i === 5 ? Number.NaN : h))]) {
      const r = stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: true, riserHeights } });
      expect(r.reasons).toContainEqual({ code: 'EVIDENCE_RISERS_REJECTED', value: riserHeights.length });
      expect(codes(r)).not.toContain('EVIDENCE_RISERS_USED');
      expect(r.params!.riserCount).toBe(11); // the estimate stands
      expect(stairScanNotes(r).map((x) => x.code)).toContain('EVIDENCE_RISERS_REJECTED');
    }
    // No riser heights at all is not a rejection.
    expect(codes(stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: true } }))).not.toContain('EVIDENCE_RISERS_REJECTED');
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

    it('a clamped tread is reported', () => {
      // A 2.0 m long box with 20 risers (0.10 m each): 2.0 / 19 = 0.105 m, pulled to 0.15 m.
      const r = stairFromScanObjects({ objects: [box(1, 2, 2, 1, 0, 1)], hallPolygon: rect(2, 4), rise: 2, base: straight(20) });
      expect(r.params!.riserCount).toBe(20);
      expect(r.params!.treadDepth).toBe(0.15);
      expect(r.reasons).toContainEqual({ code: 'TREAD_CLAMPED', value: 0.105 });
    });

    it('a count that makes the riser unbuildable (over 0.25 m) is not kept: the estimate is used and said', () => {
      const r = run(straight(6)); // 2 m / 6 = 0.33 m
      expect(r.params!.riserCount).toBe(11);
      expect(codes(r)).toContain('RISERS_ESTIMATED');
    });

    it('observed riser heights replace the base count', () => {
      const r = run(straight(12), { observed: true, riserHeights: Array(10).fill(0.2) });
      expect(r.params!.riserCount).toBe(10);
      expect(codes(r)).toContain('EVIDENCE_RISERS_USED');
    });

    it('an L / U suggestion keeps the base count and its flight split follows it', () => {
      const l = stairFromScanObjects({ objects: [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)], hallPolygon: rect(2.8, 2.2), rise: 2.8, base: straight(14) });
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
        const l = stairFromScanObjects({ objects: [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)], hallPolygon: rect(2.8, 2.2), rise: 2.8, base: { ...stepped, riserCount: 14, steps: [...steps, { rise: 0.1 }, { rise: 0.1 }] } });
        expect(l.params!.type).toBe('L');
        expect(l.params!.steps).toBeUndefined();
        expect(l.reasons).toContainEqual({ code: 'STEPS_DROPPED' });
        expect(stairScanNotes(l).map((x) => x.code)).toContain('STEPS_DROPPED');
        expect(l.params!.riserCount).toBe(14);
      });

      it('observed riser heights replace the steps too (dropped, said)', () => {
        const r = run(stepped, { observed: true, riserHeights: Array(10).fill(0.2) });
        expect(r.params!.steps).toBeUndefined();
        expect(r.params!.riserCount).toBe(10);
        expect(codes(r)).toContain('STEPS_DROPPED');
      });
    });
  });

  it('owner-like hall (rounded copy): a 2.99 x 1.64 m hall cannot take the 18-riser stair its three boxes describe; the result says so (not high)', () => {
    const r = stairFromScanObjects({
      objects: [box(1.1, 1.6, 1.3, 0.55, 0, 0.8, Math.PI), box(1, 1.7, 1.3, 1.8, 1.3, 1.15, -HALF_PI), box(1.1, 0.6, 0.7, 2.1, 2.2, 0.8, 0)],
      hallPolygon: [[0, 0], [3, 0], [3, 1.6], [0, 1.6]],
      rise: 3.2,
    });
    expect(r.flights).toBe(3);
    expect(r.params).not.toBeNull();
    expect(r.params!.riserCount).toBe(18);
    expect(r.params!.treadDepth).toBe(0.15);
    expect(codes(r)).toEqual(expect.arrayContaining(['TREAD_CLAMPED', 'OUTSIDE_HALL']));
    expect(r.confidence).not.toBe('high');
    expect(r.riseMismatch).toBeGreaterThanOrEqual(0.1);
  });
});

describe('stairSuggestionForSpace: room frame to home frame', () => {
  it('moves the origin with spaceToHome and turns the direction by the space rotation; null without stairs boxes', () => {
    const space = {
      x: 10, z: 5, rotationY: HALF_PI, elevation: 0,
      room: { floorPolygon: rect(2.8, 2.2), stairObjects: [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)] },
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
    const stairObjects = [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)];
    const fit = stairSuggestionForSpace({ ...base, room: { floorPolygon: rect(2.8, 2.2), stairObjects } }, 0, 2.8)!;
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

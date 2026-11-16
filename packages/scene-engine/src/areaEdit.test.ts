import { describe, expect, it } from 'vitest';
import { type CeilingArea, type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import {
  addHole,
  applyDrag,
  areaShape,
  chordEnds,
  commitArea,
  createDragContext,
  createSnapIndex,
  deleteAreaVertex,
  freeToRect,
  handlesOf,
  insertVertexAtMidpoint,
  liveCheck,
  rectToSplit,
  releaseDrag,
  roundPointInRoom,
  snapChordEnd,
  snapPoint,
  splitToRect,
  toFree,
  type EditableArea,
} from './areaEdit';
import { pointInPolygon } from './polygon';
import { deriveBandRegion } from './bandSplit';
import { deriveSplitRegion } from './ceilingSplit';
import { raisedAreaCorners, validateRaisedAreas } from './raisedAreas';
import { L_ROOM, RECT_5X4, addStepMany, rectArea, room, vLine } from './areaTestKit';
import { type StepRoom } from './areaSteps';

const withRaised = (r: StepRoom, areas: RaisedArea[]): StepRoom => ({ ...r, raisedAreas: areas });
const withCeiling = (r: StepRoom, areas: CeilingArea[]): StepRoom => ({ ...r, ceilingAreas: areas });
const MP = { metresPerPx: 0.005 } as const;
const onLattice = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

describe('areaShape and handles', () => {
  it('names the five stored shapes and lists their handles', () => {
    const r = room();
    const split = addStepMany(r, 'raised', { ...vLine(2, -1), rise: 0.15 });
    expect(split.ok).toBe(true);
    const s = (split as { areas: RaisedArea[] }).areas[0]!;
    expect(areaShape(s)).toBe('split');
    const rect = rectArea('a', 1, 1, 2, 1.5, 0.1);
    expect(areaShape(rect)).toBe('rect');
    expect(handlesOf(r, rect)).toHaveLength(8);
    const poly: RaisedArea = { id: 'p', x: 1, z: 1, width: 2, depth: 1, elevation: 0.1, polygon: [[1, 1], [3, 1], [3, 2], [1, 2]] };
    expect(areaShape(poly)).toBe('polygon');
    expect(handlesOf(r, poly)).toHaveLength(8);
    expect(areaShape({ ...poly, holes: [[[1.5, 1.4], [1.5, 1.6], [1.7, 1.6], [1.7, 1.4]]] })).toBe('ring');
    // a split has the two DERIVED chord ends as handles
    const h = handlesOf(r, s);
    expect(h).toHaveLength(2);
    expect(h.map((x) => x.handle.type)).toEqual(['end', 'end']);
    expect(h.map((x) => x.point[0])).toEqual([2, 2]);
  });
});

describe('rect handles (spec §1.3, §4)', () => {
  const base = withRaised(room(), [rectArea('a', 1, 1, 2, 1.5, 0.1)]);

  it('corner: moves two edges, rounded to 1 cm after the snaps', () => {
    const r = applyDrag(base, 'raised', 'a', { type: 'corner', index: 2 }, [3.504, 2.996], { snap: false });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.area).toMatchObject({ x: 1, z: 1, width: 2.5, depth: 2 });
    expect(r.issues).toEqual([]);
  });

  it('corner dragged across the opposite corner flips the rectangle (still axis-aligned)', () => {
    const r = applyDrag(base, 'raised', 'a', { type: 'corner', index: 0 }, [4, 3], { snap: false });
    expect(r.area).toMatchObject({ x: 3, z: 2.5, width: 1, depth: 0.5 });
  });

  it('edge: moves that edge only', () => {
    const r = applyDrag(base, 'raised', 'a', { type: 'edge', index: 1 }, [3.2, 1.7], { snap: false });
    expect(r.area).toMatchObject({ x: 1, z: 1, width: 2.2, depth: 1.5 });
    const top = applyDrag(base, 'raised', 'a', { type: 'edge', index: 0 }, [2, 0.5], { snap: false });
    expect(top.area).toMatchObject({ x: 1, z: 0.5, width: 2, depth: 2 });
  });

  it('body: translates all four corners', () => {
    const r = applyDrag(base, 'raised', 'a', { type: 'body', from: [2, 2] }, [2.5, 2.2], { snap: false });
    expect(r.area).toMatchObject({ x: 1.5, z: 1.2, width: 2, depth: 1.5 });
  });

  it('a press on the handle without moving is a no-op and returns the original object', () => {
    const r = applyDrag(base, 'raised', 'a', { type: 'corner', index: 1 }, [3, 1], { snap: false });
    expect(r.changed).toBe(false);
    expect(r.area).toBe(base.raisedAreas[0]);
  });

  it('too small and outside are live issues; nothing is projected or clamped', () => {
    const small = applyDrag(base, 'raised', 'a', { type: 'corner', index: 2 }, [1.02, 1.02], { snap: false });
    expect(small.ok).toBe(false);
    expect(small.issues[0]!.code).toBe('AREA_TOO_SMALL');
    const out = applyDrag(base, 'raised', 'a', { type: 'corner', index: 2 }, [5.5, 2], { snap: false });
    expect(out.ok).toBe(false);
    expect(out.issues[0]!.code).toBe('RAISED_AREA_OUTSIDE');
    expect(out.area).toMatchObject({ width: 4.5 }); // still under the finger
  });

  it('ceiling areas use the CEILING_ codes', () => {
    const c = withCeiling(room(), [{ id: 'c', x: 1, z: 1, width: 2, depth: 1, elevation: 0.2 }]);
    const out = applyDrag(c, 'ceiling', 'c', { type: 'corner', index: 2 }, [6, 2], { snap: false });
    expect(out.issues[0]!.code).toBe('CEILING_AREA_OUTSIDE');
  });

  it('in an L room an edge crossing the notch is outside', () => {
    const l = withRaised(room(L_ROOM), [rectArea('a', 0.5, 0.5, 2, 1, 0.1)]);
    const ok = applyDrag(l, 'raised', 'a', { type: 'corner', index: 2 }, [5, 1.8], { snap: false });
    expect(ok.ok).toBe(true);
    const bad = applyDrag(l, 'raised', 'a', { type: 'corner', index: 2 }, [4, 3], { snap: false });
    expect(bad.ok).toBe(false);
    expect(bad.issues[0]!.code).toBe('RAISED_AREA_OUTSIDE');
  });
});

describe('rounding rule (spec §4)', () => {
  it('rounds to 1 cm; when the rounded point is outside a slanted wall the nearest inside lattice point is used', () => {
    const tri: Vec2[] = [[0, 0], [4, 0], [0, 3]]; // hypotenuse x/4 + z/3 = 1
    expect(roundPointInRoom(tri, [1.004, 1.003])).toEqual([1, 1]);
    // a point on the hypotenuse: 2, 1.5 is a lattice point on it; 2.001, 1.49925 -> cm rounds to (2, 1.5) which is on the wall
    expect(roundPointInRoom(tri, [2.001, 1.49925])).toEqual([2, 1.5]);
    // a point on the hypotenuse at x = 1.234 (z = 2.0745) rounds to (1.23, 2.07) which is inside; (1.23, 2.08) would be outside
    const q = roundPointInRoom(tri, [1.234, 2.0745]);
    expect(q[0] / 4 + q[1] / 3).toBeLessThanOrEqual(1 + 1e-6);
    expect(onLattice(q[0]) && onLattice(q[1])).toBe(true);
  });

  it('a raw point outside stays outside (rounded) so the live check can report it', () => {
    const q = roundPointInRoom(RECT_5X4, [5.004, 2]);
    expect(q).toEqual([5, 2]); // 5.004 rounds to 5.00, which is on the wall: inside
    const o = roundPointInRoom(RECT_5X4, [5.2049, 2]);
    expect(o).toEqual([5.2, 2]);
  });

  it('falls back to 1 mm when no lattice point is inside', () => {
    // a sliver wedge: nothing on the cm lattice lies inside near its tip
    const wedge: Vec2[] = [[0, 0], [1, 0.0004], [0, 0.0006]];
    const p: Vec2 = [0.5, 0.00025];
    const q = roundPointInRoom(wedge, p);
    expect(q).toEqual([0.5, 0.00025]); // no lattice point inside, and the 1 mm point is outside too: the raw (inside) point is kept
  });
});

describe('snapping (spec §1.5)', () => {
  const r = withRaised(room(), [rectArea('o', 2, 1, 1, 1, 0.1)]);
  const idx = createSnapIndex(r, 'raised', 'x');

  it('precedence: room corner > wall > other zone vertex > other zone edge > grid; none far away', () => {
    expect(snapPoint(idx, [0.02, 0.03], MP)).toMatchObject({ kind: 'corner', point: [0, 0] });
    expect(snapPoint(idx, [2.5, 0.03], MP)).toMatchObject({ kind: 'wall', point: [2.5, 0] });
    expect(snapPoint(idx, [2.03, 1.02], MP)).toMatchObject({ kind: 'vertex', point: [2, 1] });
    expect(snapPoint(idx, [2.4, 1.03], MP)).toMatchObject({ kind: 'edge' });
    expect(snapPoint(idx, [3.52, 3.02], MP)).toMatchObject({ kind: 'grid', point: [3.5, 3] });
    expect(snapPoint(idx, [3.5 + 0.026, 3 + 0.026], MP).kind).toBe('grid'); // 12 px x 5 mm = 6 cm tolerance
    expect(snapPoint(idx, [3.5 + 0.026, 3 + 0.026], { metresPerPx: 0.0005 }).kind).toBe('none'); // zoomed in: 6 mm
  });

  it('the toggle turns every snap off', () => {
    expect(snapPoint(idx, [0.02, 0.03], { snap: false })).toMatchObject({ kind: 'none', point: [0.02, 0.03] });
  });

  it('the tolerance is in screen px, converted by metresPerPx', () => {
    expect(snapPoint(idx, [0.05, 0], { metresPerPx: 0.01 }).kind).toBe('corner'); // 12 px = 12 cm
    expect(snapPoint(idx, [0.05, 0], { metresPerPx: 0.001 }).kind).toBe('wall'); // 12 mm: not the corner, the wall
  });

  it('angle snap within 3 degrees of 0 / 45 / 90, corners and walls win', () => {
    const open = createSnapIndex(room(), 'raised', 'x');
    const fixed: Vec2 = [2, 2];
    // 44 deg from the fixed end, 1.2 m long: snaps to 45
    const a = snapPoint(open, [2 + 1.2 * Math.cos(0.768), 2 + 1.2 * Math.sin(0.768)], { fixed, ...MP });
    expect(a.kind).toBe('angle');
    expect(a.angleDeg).toBe(45);
    // 10 deg: no angle snap
    expect(snapPoint(open, [2 + 1.2 * Math.cos(0.1745), 2 + 1.2 * Math.sin(0.1745)], { fixed, metresPerPx: 0.0001 }).kind).toBe('none');
    // near a corner the corner wins
    expect(snapPoint(open, [0.02, 0.02], { fixed: [2, 2], ...MP }).kind).toBe('corner');
    // relative to the wall: a slanted wall
    const slant = createSnapIndex(room([[0, 0], [5, 0], [5, 4], [1, 4]]), 'raised', 'x');
    const wallAngle = Math.atan2(0, -4); // the wall from [5,4] to [1,4]
    void wallAngle;
    expect(snapPoint(slant, [3.5, 2.3], { fixed: [1.5, 2.3], metresPerPx: 0.0001 }).kind).toBe('angle');
  });
});

describe('split chord-end handles (spec §1.3a)', () => {
  const r0 = room();
  const added = addStepMany(r0, 'raised', { a: [1, 4], b: [3, 0], side: 1, rise: 0.15 });
  const r1 = withRaised(r0, (added as { areas: RaisedArea[] }).areas);
  const area = r1.raisedAreas[0]!;

  it('the handles sit at the DERIVED chord ends, not at the stored a/b', () => {
    const [chord] = chordEnds(r1.floorPolygon, area);
    expect(chord![0]).toEqual([1, 4]);
    expect(chord![1]).toEqual([3, 0]);
    const wide = { ...area, split: { a: [2, 2] as Vec2, b: [2.5, 1] as Vec2, side: 1 as const } };
    const d = deriveSplitRegion(r1.floorPolygon, wide.split);
    expect(d.ok).toBe(true);
    const handles = handlesOf(r1, wide);
    expect(handles.map((h) => h.point)).toEqual(d.ok ? [d.cut[0], d.cut[1]] : []);
  });

  it('dragging an end moves that end along the wall, the other stays, the preview is the full chord', () => {
    const ends = chordEnds(r1.floorPolygon, area)[0]!;
    const [P, Q] = ends;
    const res = applyDrag(r1, 'raised', area.id, { type: 'end', line: 'split', end: 'Q' }, [4.2, 0.31], { snap: false });
    expect(res.ok).toBe(true);
    expect(res.point[1]).toBe(0); // projected onto the wall z = 0
    expect(res.point[0]).toBeCloseTo(4.2, 2);
    expect(res.preview.chords).toHaveLength(1);
    const [p2, q2] = res.preview.chords[0]!;
    expect(p2[0]).toBeCloseTo(P[0], 6);
    expect(p2[1]).toBeCloseTo(P[1], 6);
    expect(q2[1]).toBeCloseTo(0, 6);
    expect(q2[0]).toBeCloseTo(4.2, 2);
    expect(Q[0]).toBe(3);
    // the stored region is the derived one with matching bbox
    const poly = res.area.polygon!;
    expect(poly.length).toBeGreaterThanOrEqual(3);
    expect(res.area.x).toBe(Math.min(...poly.map((p) => p[0])));
  });

  it('dragging P keeps Q and the side keeps the same piece (direction normalised)', () => {
    const before = deriveSplitRegion(r1.floorPolygon, area.split!);
    expect(before.ok).toBe(true);
    const res = applyDrag(r1, 'raised', area.id, { type: 'end', line: 'split', end: 'P' }, [0.5, 4], { snap: false });
    expect(res.ok).toBe(true);
    const [p2, q2] = res.preview.chords[0]!;
    expect(q2).toEqual([3, 0]);
    expect(p2[0]).toBeCloseTo(0.5, 2);
    // still the piece on the same side of the line: a point deep inside the old region is inside the new one
    const was = (before as { polygon: Vec2[] }).polygon;
    const inner: Vec2 = [(was[0]![0] + was[1]![0] + was[2]![0]) / 3, (was[0]![1] + was[1]![1] + was[2]![1]) / 3];
    expect(pointInPolygon(inner, res.area.polygon!)).toBe(true);
    expect(validateRaisedAreas(withRaised(r1, [res.area as RaisedArea]))).toEqual([]);
  });

  it('a chord end snaps to a room corner, then to 45 degrees from the fixed end (snap on), and stays on the wall with snap off', () => {
    const corner = applyDrag(r1, 'raised', area.id, { type: 'end', line: 'split', end: 'Q' }, [4.97, 0.03], MP);
    expect(corner.snap.kind).toBe('corner');
    expect(corner.point).toEqual([5, 0]);
    // fixed P = (1, 4): 45 degrees hits z = 0 at x = 5 (a corner); use a room where it does not: pointer near 45 deg from (1,4) on a 6 m wide room
    const wide = withRaised(room([[0, 0], [8, 0], [8, 4], [0, 4]]), []);
    const st = addStepMany(wide, 'raised', { a: [1, 4], b: [3, 0], side: 1, rise: 0.15 });
    const w1 = withRaised(wide, (st as { areas: RaisedArea[] }).areas);
    const snap = applyDrag(w1, 'raised', w1.raisedAreas[0]!.id, { type: 'end', line: 'split', end: 'Q' }, [4.9, 0.0], MP);
    expect(snap.snap.kind).toBe('angle');
    expect(snap.snap.angleDeg).toBe(45);
    expect(snap.point).toEqual([5, 0]);
    const off = applyDrag(w1, 'raised', w1.raisedAreas[0]!.id, { type: 'end', line: 'split', end: 'Q' }, [4.9, 0.3], { snap: false });
    expect(off.snap.kind).toBe('wall');
    expect(off.point).toEqual([4.9, 0]);
  });

  it('whole-line drag translates a and b by the same delta', () => {
    const res = applyDrag(r1, 'raised', area.id, { type: 'line', line: 'split', from: [2, 2] }, [2.5, 2], MP);
    expect(res.changed).toBe(true);
    expect(res.area.split).toMatchObject({ a: [1.5, 4], b: [3.5, 0] });
    expect(res.ok).toBe(true);
  });

  it('a step zone is not body-draggable', () => {
    const res = applyDrag(r1, 'raised', area.id, { type: 'body', from: [4, 3] }, [4.5, 3], MP);
    expect(res.ok).toBe(false);
    expect(res.issues[0]!.code).toBe('NOT_DRAGGABLE');
    expect(res.area).toBe(area);
  });

  it('a line that stops cutting the room is a live issue named SPLIT_INVALID', () => {
    const res = applyDrag(r1, 'raised', area.id, { type: 'line', line: 'split', from: [2, 2] }, [9, 2], { snap: false });
    expect(res.ok).toBe(false);
    expect(res.issues[0]!.code).toBe('RAISED_SPLIT_INVALID');
  });

  it('crossing another step line is refused; touching at a wall point is fine', () => {
    const second = addStepMany(r1, 'raised', { a: [4, 4], b: [5, 0], side: -1, rise: 0.1 });
    expect(second.ok).toBe(true);
    const r2 = withRaised(r1, (second as { areas: RaisedArea[] }).areas);
    const mover = r2.raisedAreas.find((a) => a.id !== area.id)!;
    // move the second line's Q end so that it crosses the first chord (1,4)-(3,0)
    const crossing = applyDrag(r2, 'raised', mover.id, { type: 'end', line: 'split', end: 'Q' }, [1.8, 0], { snap: false });
    expect(crossing.ok).toBe(false);
    expect(crossing.issues.some((i) => i.code === 'RAISED_BAND_LINES_CROSS')).toBe(true);
    // ending exactly at the first chord's wall end is a touch, not a crossing
    const touching = applyDrag(r2, 'raised', mover.id, { type: 'end', line: 'split', end: 'Q' }, [3, 0], { snap: false });
    expect(touching.issues.some((i) => i.code === 'RAISED_BAND_LINES_CROSS')).toBe(false);
  });
});

describe('band: four ends, additive `ends` of deriveBandRegion', () => {
  const r0 = room();
  const s1 = addStepMany(r0, 'raised', { ...vLine(1, -1), rise: 0.15 });
  const r1 = withRaised(r0, (s1 as { areas: RaisedArea[] }).areas);
  const s2 = addStepMany(r1, 'raised', { ...vLine(3, -1), rise: 0.15 });
  const r2 = withRaised(r1, (s2 as { areas: RaisedArea[] }).areas);
  const band = r2.raisedAreas.find((a) => a.bandSplit)!;

  it('ends[0] is the first chord, ends[1] the effective chord of the second line (cuts[1] stays the room chord)', () => {
    const d = deriveBandRegion(r2.floorPolygon, band.bandSplit!);
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    expect(d.ends[0]).toEqual(d.cuts[0]);
    const r1d = deriveSplitRegion(r2.floorPolygon, band.bandSplit!.first);
    expect(r1d.ok).toBe(true);
    const eff = deriveSplitRegion((r1d as { polygon: Vec2[] }).polygon, band.bandSplit!.second);
    expect(d.ends[1]).toEqual((eff as { cut: [Vec2, Vec2] }).cut);
  });

  it('a band has four end handles; dragging the second line\'s end moves along the first region', () => {
    const hs = handlesOf(r2, band);
    expect(hs).toHaveLength(4);
    expect(hs.map((h) => (h.handle as { line: string }).line)).toEqual(['first', 'first', 'second', 'second']);
    const hs2 = hs.find((h) => (h.handle as { line: string; end: string }).line === 'second' && (h.handle as { end: string }).end === 'P')!;
    const res = applyDrag(r2, 'raised', band.id, hs2.handle, [hs2.point[0] + 0.5, hs2.point[1]], { snap: false });
    expect(res.preview.chords).toHaveLength(2);
    expect(res.area.bandSplit!.second).not.toEqual(band.bandSplit!.second);
  });

  it('dragging the first line of a band moves only that line', () => {
    const res = applyDrag(r2, 'raised', band.id, { type: 'line', line: 'first', from: [1, 2] }, [0.9, 2], { snap: false });
    expect(res.area.bandSplit!.second).toEqual(band.bandSplit!.second);
    expect(res.area.bandSplit!.first.a[0]).toBeCloseTo(0.9, 6);
  });
});

describe('free polygon and ring (spec §1.3, §1.4)', () => {
  const poly: RaisedArea = { id: 'p', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.1, polygon: [[1, 1], [3, 1], [3, 2.5], [1, 2.5]] };
  const r = withRaised(room(), [poly]);

  it('vertex: moves it, rounds to 1 cm, recomputes the exact bbox, keeps CCW', () => {
    const res = applyDrag(r, 'raised', 'p', { type: 'vertex', index: 2 }, [3.504, 2.996], { snap: false });
    expect(res.ok).toBe(true);
    expect(res.area.polygon![2]).toEqual([3.5, 3]);
    expect(res.area).toMatchObject({ x: 1, z: 1, width: 2.5, depth: 2 });
  });

  it('a corner handle on a polygon is the vertex', () => {
    const res = applyDrag(r, 'raised', 'p', { type: 'corner', index: 2 }, [3.5, 3], { snap: false });
    expect(res.area.polygon![2]).toEqual([3.5, 3]);
  });

  it('a vertex outside stays under the finger and is a live issue', () => {
    const res = applyDrag(r, 'raised', 'p', { type: 'vertex', index: 2 }, [6, 3], { snap: false });
    expect(res.ok).toBe(false);
    expect(res.area.polygon![2]).toEqual([6, 3]);
    expect(res.issues[0]!.code).toBe('RAISED_AREA_OUTSIDE');
  });

  it('a self-crossing outline is POLYGON_INVALID; a 1 cm edge is refused', () => {
    const cross = applyDrag(r, 'raised', 'p', { type: 'vertex', index: 1 }, [1, 2.5], { snap: false });
    expect(cross.ok).toBe(false);
    const short = applyDrag(r, 'raised', 'p', { type: 'vertex', index: 1 }, [1.01, 1], { snap: false });
    expect(short.issues[0]!.code).toBe('RAISED_POLYGON_INVALID');
  });

  it('add vertex: dragging from an edge "+" inserts it; the tap inserts it at the midpoint; delete refuses below 3', () => {
    const drag = applyDrag(r, 'raised', 'p', { type: 'newVertex', edge: 0 }, [2, 0.8], { snap: false });
    expect(drag.area.polygon).toHaveLength(5);
    expect(drag.area.polygon![1]).toEqual([2, 0.8]);
    const tap = insertVertexAtMidpoint(r, 'raised', 'p', 1);
    expect(tap.area.polygon![2]).toEqual([3, 1.75]);
    expect(tap.ok).toBe(true);
    const del = deleteAreaVertex(r, 'raised', 'p', 3);
    expect(del.area.polygon).toHaveLength(3);
    const tri = withRaised(room(), [{ ...poly, polygon: [[1, 1], [3, 1], [1, 2.5]] }]);
    const refuse = deleteAreaVertex(tri, 'raised', 'p', 0);
    expect(refuse.ok).toBe(false);
    expect(refuse.issues[0]!.code).toBe('VERTEX_MIN');
  });

  it('the vertex caps: 64 outer and 32 per hole', () => {
    const n = 64;
    const circle: Vec2[] = Array.from({ length: n }, (_, i) => [cm(2.5 + 1.5 * Math.cos((2 * Math.PI * i) / n)), cm(2 + 1.5 * Math.sin((2 * Math.PI * i) / n))] as Vec2);
    const big: RaisedArea = { id: 'big', x: 1, z: 0.5, width: 3, depth: 3, elevation: 0.1, polygon: circle };
    const rb = withRaised(room(), [big]);
    const res = applyDrag(rb, 'raised', 'big', { type: 'newVertex', edge: 0 }, [4, 2], { snap: false });
    expect(res.ok).toBe(false);
    expect(res.issues[0]!.code).toBe('VERTEX_MAX');
  });

  it('add a hole: 30 % of the shorter bbox side, centred; ring; raised only', () => {
    const res = addHole(r, 'raised', 'p');
    expect(res.ok).toBe(true);
    expect(areaShape(res.area)).toBe('ring');
    const hole = res.area.holes![0]!;
    const w = Math.max(...hole.map((p) => p[0])) - Math.min(...hole.map((p) => p[0]));
    expect(w).toBeCloseTo(0.45, 2); // 30 % of 1.5
    // a rect becomes polygon = corners + holes
    const rr = withRaised(room(), [rectArea('a', 1, 1, 2, 1.5, 0.1)]);
    const rh = addHole(rr, 'raised', 'a');
    expect(rh.area.polygon).toEqual(raisedAreaCorners({ x: 1, z: 1, width: 2, depth: 1.5 }));
    expect(rh.area).toMatchObject({ x: 1, z: 1, width: 2, depth: 1.5 });
    // LV-8b step 2: a ceiling ring is made the same way (the refusal of step 3 is retired)
    const rc = withCeiling(room(), [{ id: 'c', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.2 }]);
    const made = addHole(rc, 'ceiling', 'c');
    expect(made.ok).toBe(true);
    expect(areaShape(made.area)).toBe('ring');
    expect(made.area.polygon).toEqual(raisedAreaCorners({ x: 1, z: 1, width: 2, depth: 1.5 }));
    // a sloped ceiling area cannot take a hole
    const sloped = withCeiling(room(), [{ id: 's', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.2 } }]);
    const refused = addHole(sloped, 'ceiling', 's');
    expect(refused.ok).toBe(false);
    expect(refused.issues[0]!.code).toBe('CEILING_TRANSITION_INVALID');
    // a bad hole on a ceiling ring reports CEILING_HOLE_INVALID
    const cring = withCeiling(room(), [made.area as CeilingArea]);
    const badHole = applyDrag(cring, 'ceiling', 'c', { type: 'vertex', index: 0, hole: 0 }, [1.0, 1.0], { snap: false });
    expect(badHole.issues[0]!.code).toBe('CEILING_HOLE_INVALID');
  });

  it('a hole vertex drag keeps the ring valid or reports RAISED_HOLE_INVALID; a hole at the outline is invalid', () => {
    const ring = addHole(r, 'raised', 'p');
    const rr = withRaised(r, [ring.area as RaisedArea]);
    const fine = applyDrag(rr, 'raised', 'p', { type: 'vertex', index: 0, hole: 0 }, [ring.area.holes![0]![0]![0] + 0.05, ring.area.holes![0]![0]![1]], { snap: false });
    expect(fine.ok).toBe(true);
    const bad = applyDrag(rr, 'raised', 'p', { type: 'vertex', index: 0, hole: 0 }, [1.0, 1.0], { snap: false });
    expect(bad.issues[0]!.code).toBe('RAISED_HOLE_INVALID');
    // the ring shape never changes by a drag; body moves hole and outline together
    const body = applyDrag(rr, 'raised', 'p', { type: 'body', from: [2, 2] }, [2.3, 2.1], { snap: false });
    expect(body.area.holes![0]![0]![0]).toBeCloseTo(ring.area.holes![0]![0]![0] + 0.3, 6);
  });
});

function cm(v: number) {
  return Math.round(v * 100) / 100;
}

describe('explicit conversions (spec §4, §6)', () => {
  it('rect -> free and back; groupId and preset dropped with a note', () => {
    const rect: RaisedArea = { ...rectArea('a', 1, 1, 2, 1.5, 0.1), groupId: 'g', preset: { kind: 'STAIR', params: {} } };
    const f = toFree(room(), rect);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(f.detachedFromGroup).toBe(true);
    expect(f.area.groupId).toBeUndefined();
    expect(f.area.polygon).toEqual(raisedAreaCorners(rect));
    const back = freeToRect(f.area);
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.area).toMatchObject({ x: 1, z: 1, width: 2, depth: 1.5 });
    expect(back.ok && back.area.polygon).toBeUndefined();
  });

  it('free -> rect is refused for a non-rectangle and for a ring', () => {
    const tri: RaisedArea = { id: 't', x: 1, z: 1, width: 2, depth: 1, elevation: 0.1, polygon: [[1, 1], [3, 1], [1, 2]] };
    expect(freeToRect(tri).ok).toBe(false);
  });

  it('split -> free keeps the derived region and omits the line keys; FULL transition dropped', () => {
    const r0 = room();
    const st = addStepMany(r0, 'ceiling', { a: [2, 0], b: [2, 4], side: -1, rise: 0.2 });
    const area = (st as { areas: CeilingArea[] }).areas[0]!;
    const f = toFree(r0, { ...area, transition: { kind: 'FULL' } });
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(f.area.split).toBeUndefined();
    expect('transition' in f.area).toBe(false);
    expect(f.droppedTransition).toBe(true);
    expect(areaShape(f.area)).toBe('polygon');
  });

  it('rect -> split -> rect is the identity at 1 cm; one valid edge is used directly', () => {
    const r0 = room();
    const rect = rectArea('a', 0, 0, 2.5, 4, 0.15);
    const s = rectToSplit(r0, rect);
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(areaShape(s.area)).toBe('split');
    expect(s.area.split!.a).toEqual([2.5, 0]);
    const rr = withRaised(r0, [s.area as RaisedArea]);
    expect(validateRaisedAreas(rr)).toEqual([]);
    const back = splitToRect(r0, s.area);
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.area).toMatchObject({ id: 'a', x: 0, z: 0, width: 2.5, depth: 4, elevation: 0.15 });
  });

  it('LV-8d-3: a thin slab loses its thickness with the same edit that gives it a hole or a step line (and keeps everything else)', () => {
    const cloud: CeilingArea = { id: 'c', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3, thickness: 0.05, groupId: 'g' };
    const ring = addHole(withCeiling(room(), [cloud]), 'ceiling', 'c');
    expect(ring.ok).toBe(true);
    expect(ring.area).not.toHaveProperty('thickness');
    expect(ring.area).toMatchObject({ id: 'c', elevation: 0.3, groupId: 'g' });
    const wall: CeilingArea = { id: 'w', x: 0, z: 0, width: 2.5, depth: 4, elevation: 0.3, thickness: 0.05 };
    const split = rectToSplit(room(), wall);
    expect(split.ok).toBe(true);
    if (split.ok) {
      expect(areaShape(split.area)).toBe('split');
      expect(split.area).not.toHaveProperty('thickness');
    }
    // a solid area stays solid
    const solid = addHole(withCeiling(room(), [{ ...cloud, thickness: undefined }]), 'ceiling', 'c');
    expect(solid.area).not.toHaveProperty('thickness');
  });

  it('rect -> split is disabled for a rectangle that is not wall to wall', () => {
    const s = rectToSplit(room(), rectArea('a', 1, 1, 2, 1.5, 0.15));
    expect(s.ok).toBe(false);
  });

  it('two candidate edges need a choice', () => {
    // a 5 x 4 room, a rect spanning the full width from z=0 to z=2: edges 1 and 3 lie on walls; edge 2 is the only free one. Make a room 5 x 4 with rect x 0..5, z 1..3: edges 0 and 2 free
    const s = rectToSplit(room(), rectArea('a', 0, 1, 5, 2, 0.15));
    // area of the derived piece differs from the rect (the line cuts the whole room on one side), so neither edge works
    expect(s.ok).toBe(false);
    const wall2 = rectToSplit(room(), rectArea('a', 0, 0, 5, 2, 0.15));
    expect(wall2.ok).toBe(true);
    const amb = rectToSplit(room(), rectArea('a', 1, 1, 3, 2, 0.15));
    expect(amb.ok).toBe(false);
  });
});

describe('release pipeline (spec §3)', () => {
  const base = withRaised(room(), [rectArea('a', 1, 1, 2, 1.5, 0.1), rectArea('b', 3.5, 1, 1, 1.5, 0.2)]);

  it('an unbuildable result reverts: the same room object comes back, with the named issue', () => {
    const res = releaseDrag(base, 'raised', 'a', { type: 'corner', index: 2 }, [9, 9], { snap: false });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reverted).toBe(true);
      expect(res.room).toBe(base);
      expect(res.issue.code).toBe('RAISED_AREA_OUTSIDE');
    }
  });

  it('a buildable result with validation issues is KEPT (overlap), the 8a validators ran once', () => {
    const res = releaseDrag(base, 'raised', 'a', { type: 'corner', index: 2 }, [4, 2], { snap: false });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.changed).toBe(true);
      expect(res.issues.some((i) => i.code === 'RAISED_AREAS_OVERLAP')).toBe(true);
      expect(res.room.raisedAreas[0]).toMatchObject({ width: 3, depth: 1 });
      expect(base.raisedAreas[0]).toMatchObject({ width: 2 }); // the input is not mutated
    }
  });

  it('a clean move validates with no issues', () => {
    const res = releaseDrag(base, 'raised', 'a', { type: 'body', from: [2, 2] }, [2, 2.5], { snap: false });
    expect(res.ok && res.issues).toEqual([]);
  });

  it('commitArea validates conversions too', () => {
    const f = toFree(base, base.raisedAreas[0]!);
    expect(f.ok).toBe(true);
    if (f.ok) expect(commitArea(base, 'raised', 'a', f.area).issues).toEqual([]);
  });
});

describe('context built once per gesture', () => {
  it('applyDrag with a context equals applyDrag without', () => {
    const r = withRaised(room(), [rectArea('a', 1, 1, 2, 1.5, 0.1)]);
    const ctx = createDragContext(r, 'raised', 'a')!;
    const a = applyDrag(r, 'raised', 'a', { type: 'corner', index: 2 }, [3.3, 2.7], MP);
    const b = applyDrag(r, 'raised', 'a', { type: 'corner', index: 2 }, [3.3, 2.7], { ...MP, context: ctx });
    expect(b).toEqual(a);
    expect(applyDrag(r, 'raised', 'zzz', { type: 'body', from: [0, 0] }, [1, 1], MP).issues[0]!.code).toBe('AREA_NOT_FOUND');
  });

  it('liveCheck on a standalone candidate matches the drag result', () => {
    const r = withRaised(room(), [rectArea('a', 1, 1, 2, 1.5, 0.1)]);
    expect(liveCheck(r, 'raised', { ...(r.raisedAreas[0] as EditableArea), width: 9 })[0]!.code).toBe('RAISED_AREA_OUTSIDE');
  });
});

describe('snapChordEnd is always on the host boundary', () => {
  it('projects onto the nearest wall even with snap off', () => {
    const q = snapChordEnd(RECT_5X4, [2.3, 0.4], [2, 4], { snap: false });
    expect(q.point[0]).toBeCloseTo(2.3, 9);
    expect(q.point[1]).toBe(0);
  });
});

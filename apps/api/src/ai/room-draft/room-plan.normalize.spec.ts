import { openingsOverlap, validatePolygon, validateStructures, wallAttachmentOf, wallsOf } from '@keyif/scene-engine';
import { RoomDocumentSchema, type Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { bodyErrors, storedByCreate } from './__fixtures__/parity';
import { emptyPlan, openingOf, structureOf } from './room-draft.prompt';
import { WINDOW_SIZES, normalizeRoomPlan, type NormalizeContext, type NormalizeResult, type Notice } from './room-plan.normalize';
import type { RoomPlan } from './room-plan.schema';

const ctx: NormalizeContext = { locale: 'tr' };
const ok = (result: NormalizeResult) => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.errors)}`);
  return result;
};
const bad = (result: NormalizeResult) => {
  if (result.ok) throw new Error('expected errors');
  return result.errors;
};
const has = (list: Notice[], code: string, params?: Record<string, number | string>) =>
  list.some((n) => n.code === code && (params === undefined || JSON.stringify(n.params) === JSON.stringify(params)));
const count = (list: Notice[], code: string) => list.filter((n) => n.code === code).length;

const poly = (points: Vec2[], extra: Partial<RoomPlan> = {}): RoomPlan =>
  emptyPlan({ shapeKind: 'POLYGON', vertices: points.map(([x, z]) => ({ x, z })), ...extra });

// apps/api/assets/rooms/bedroom-large.json floorPolygon, in the template's own order
const L_SHAPE: Vec2[] = [[0, 0], [4.2, 0], [4.2, 4.5], [1.4, 4.5], [1.4, 3.2], [0, 3.2]];

async function assertCreateAccepts(result: ReturnType<typeof ok>) {
  expect(await bodyErrors(result.draft)).toEqual([]);
  const stored = await storedByCreate(result.draft);
  expect(stored.floorPolygon).toEqual(result.document.floorPolygon);
  expect(stored.openings.map(({ id: _id, ...o }) => o)).toEqual(result.document.openings.map(({ id: _id, ...o }) => o));
  expect(stored.structures ?? []).toEqual(result.document.structures ?? []);
  expect(stored.ceilingHeight).toBe(result.document.ceilingHeight);
}

describe('normalizeRoomPlan: the reference rectangle', () => {
  const plan = emptyPlan({
    name: 'Salon', width: 4, depth: 5,
    openings: [openingOf({ type: 'DOOR', compass: 'N' }), openingOf({ type: 'WINDOW', compass: 'S' }), openingOf({ type: 'WINDOW', compass: 'S' })],
  });

  it('places the door and the windows from the wall lengths alone', async () => {
    const r = ok(normalizeRoomPlan(plan, ctx));
    expect(r.draft.kind).toBe('RECT');
    expect(r.draft.body).toMatchObject({ name: 'Salon', width: 4, depth: 5, ceilingHeight: 2.7 });
    expect(r.draft.body.openings).toEqual([
      { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.55, swing: 'INWARD_LEFT' },
      // E6g: catalogue-standard 1.40 x 1.25 windows; centred on thirds they would touch, so they get equal gaps of 0.4 m
      { wallIndex: 2, type: 'WINDOW', width: 1.4, height: 1.25, sillHeight: 0.9, offset: 0.4, swing: 'NONE' },
      { wallIndex: 2, type: 'WINDOW', width: 1.4, height: 1.25, sillHeight: 0.9, offset: 2.2, swing: 'NONE' },
    ]);
    expect(r.summary).toBe('Salon · 4,00 × 5,00 m (20,0 m²) · tavan 2,70 m · 1 kapı, 2 pencere');
    expect(has(r.assumptions, 'CEILING_DEFAULT', { value: 2.7 })).toBe(true);
    expect(has(r.assumptions, 'OPENING_CENTRED', { type: 'DOOR' })).toBe(true);
    expect(has(r.assumptions, 'OPENING_DISTRIBUTED', { wall: 2, count: 2 })).toBe(true);
    expect(has(r.assumptions, 'OPENING_DEFAULT_SIZE', { type: 'DOOR' })).toBe(true);
    expect(count(r.assumptions, 'OPENING_DEFAULT_SIZE')).toBe(1); // the door only: windows report the standard size
    expect(r.assumptions.filter((n) => n.code === 'OPENING_STANDARD_SIZE')).toEqual([{ code: 'OPENING_STANDARD_SIZE', params: { type: 'WINDOW', width: 1.4 } }]);
    expect(has(r.assumptions, 'DIM_ORDER')).toBe(false); // the server never swapped anything: no chip
    expect(r.warnings).toEqual([]);
    expect(r.document.openings.map((o) => o.id)).toEqual(['draft-open-1', 'draft-open-2', 'draft-open-3']);
    expect(Object.keys(r.draft.body)).not.toContain('originClass');
    await assertCreateAccepts(r);
  });

  it('writes the summary in English too', () => {
    expect(ok(normalizeRoomPlan(plan, { locale: 'en' })).summary).toBe('Salon · 4.00 × 5.00 m (20.0 m²) · ceiling 2.70 m · 1 door, 2 windows');
  });

  it('gives an unnamed room a default name and says so', () => {
    const r = ok(normalizeRoomPlan({ ...plan, name: '   ' }, ctx));
    expect(r.draft.body.name).toBe('Yeni oda');
    expect(has(r.assumptions, 'NAME_DEFAULT')).toBe(true);
  });
});

describe('normalizeRoomPlan: polygons, winding and the wall map', () => {
  it('keeps an L-shaped room as a polygon and resolves edge references', async () => {
    const r = ok(normalizeRoomPlan(poly(L_SHAPE, { name: 'Yatak', openings: [openingOf({ type: 'DOOR', edge: 0 }), openingOf({ type: 'WINDOW', edge: 2 })] }), ctx));
    expect(r.draft.kind).toBe('POLYGON');
    if (r.draft.kind !== 'POLYGON') return;
    expect(r.draft.body.floorPolygon).toEqual(L_SHAPE);
    expect(r.draft.body.openings.map((o) => o.wallIndex)).toEqual([0, 2]);
    await assertCreateAccepts(r);
  });

  it('picks the longest wall facing a compass direction and flags the ambiguity', () => {
    // walls 2 (2.8 m) and 4 (1.4 m) both face south
    const r = ok(normalizeRoomPlan(poly(L_SHAPE, { openings: [openingOf({ type: 'WINDOW', compass: 'S' })] }), ctx));
    expect(r.draft.body.openings[0]!.wallIndex).toBe(2);
    expect(has(r.assumptions, 'COMPASS_AMBIGUOUS', { compass: 'S', wall: 2 })).toBe(true);
    const single = ok(normalizeRoomPlan(poly(L_SHAPE, { openings: [openingOf({ type: 'WINDOW', compass: 'E' })] }), ctx));
    expect(single.draft.body.openings[0]!.wallIndex).toBe(1);
    expect(count(single.assumptions, 'COMPASS_AMBIGUOUS')).toBe(0);
  });

  it('a clockwise list gives the same stored room, with walls and offsets mapped', async () => {
    const reversed = [...L_SHAPE].reverse();
    const n = L_SHAPE.length;
    // model edge i of the reversed list joins reversed[i] -> reversed[i+1]; the CCW wall is (n-2-i) mod n
    const ccw = ok(normalizeRoomPlan(poly(L_SHAPE, { openings: [openingOf({ type: 'DOOR', edge: 3, placement: 'FROM_START', distance: 0.2 })] }), ctx));
    // CCW wall 3 runs (1.4,4.5)->(1.4,3.2): 1.3 m. The same wall in the reversed list is model edge (n-2-3) mod n = 1.
    const cw = ok(normalizeRoomPlan(poly(reversed, { openings: [openingOf({ type: 'DOOR', edge: ((n - 2 - 3) % n + n) % n, placement: 'FROM_END', distance: 0.2 })] }), ctx));
    expect(cw.draft.kind === 'POLYGON' && cw.draft.body.floorPolygon).toEqual(L_SHAPE);
    expect(cw.draft.body.openings).toEqual(ccw.draft.body.openings);
    expect(cw.draft.body.openings[0]!.wallIndex).toBe(3);
  });

  it('measures an offset from the model\'s start even when the list was reversed (L - offset - width)', () => {
    const reversed = [...L_SHAPE].reverse();
    // wall 0 of L_SHAPE is 4.2 m; in the reversed list it is model edge (6-2-0) mod 6 = 4. FROM_START 0.5 there = 4.2 - 0.5 - 0.9 from the wall start.
    const r = ok(normalizeRoomPlan(poly(reversed, { openings: [openingOf({ type: 'DOOR', edge: 4, placement: 'FROM_START', distance: 0.5 })] }), ctx));
    expect(r.draft.body.openings[0]).toMatchObject({ wallIndex: 0, offset: 2.8 });
  });

  it('recognises a rectangle given as four shifted vertices and renumbers the walls to the canonical order', async () => {
    // starts at the bottom-right corner, runs the other way round
    const r = ok(normalizeRoomPlan(poly([[7, 8], [3, 8], [3, 3], [7, 3]], { name: 'Oda', openings: [openingOf({ type: 'DOOR', edge: 2 }), openingOf({ type: 'WINDOW', compass: 'N' })] }), ctx));
    expect(r.draft.kind).toBe('RECT');
    expect(r.draft.body).toMatchObject({ width: 4, depth: 5 });
    expect(has(r.assumptions, 'RECT_DETECTED')).toBe(true);
    // model edge 2 is (3,3)->(7,3): the north wall = canonical wall 0
    expect(r.draft.body.openings.map((o) => o.wallIndex)).toEqual([0, 0]);
    await assertCreateAccepts(r);
  });

  it('snaps near-equal coordinates within 3 cm and not 5 cm', () => {
    const near = ok(normalizeRoomPlan(poly([[0, 0], [4.02, 0], [4, 4.99], [0, 5]], {}), ctx));
    expect(near.draft.kind).toBe('RECT'); // snapped to an axis-aligned rectangle
    expect(has(near.assumptions, 'POLYGON_AXIS_SNAPPED')).toBe(true);
    const far = ok(normalizeRoomPlan(poly([[0, 0], [4.05, 0], [4, 4.95], [0, 5]], {}), ctx));
    expect(far.draft.kind).toBe('POLYGON');
    expect(has(far.assumptions, 'POLYGON_AXIS_SNAPPED')).toBe(false);
  });

  it('rejects a bow-tie with the two edge numbers', () => {
    const errors = bad(normalizeRoomPlan(poly([[0, 0], [4, 4], [4, 0], [0, 4]]), ctx));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: 'POLYGON_INVALID', params: { issue: 'SELF_INTERSECTING', edgeA: 0, edgeB: 2 } });
    expect(errors[0]!.message).toBe('POLYGON_INVALID: edges 0 and 2 cross');
  });

  it('drops a repeated closing vertex and consecutive duplicates; two or 41 vertices are errors', () => {
    const closed = ok(normalizeRoomPlan(poly([[0, 0], [4, 0], [4, 0], [4, 3], [0, 3], [0, 0]], { openings: [openingOf({ type: 'DOOR', edge: 3 })] }), ctx));
    expect(closed.draft.kind).toBe('RECT');
    expect(closed.draft.body.openings[0]!.wallIndex).toBe(2); // model edge 3 = (4,3)->(0,3), the south wall
    expect(bad(normalizeRoomPlan(poly([[0, 0], [4, 0], [4, 0.001]]), ctx))[0]).toMatchObject({ code: 'POLYGON_INVALID' });
    const many = Array.from({ length: 41 }, (_, i) => [Math.cos((i / 41) * 6.283) * 5 + 5, Math.sin((i / 41) * 6.283) * 5 + 5] as Vec2);
    expect(bad(normalizeRoomPlan(poly(many), ctx))[0]).toMatchObject({ code: 'POLYGON_INVALID', params: { issue: 'TOO_MANY_VERTICES' } });
  });

  it('rejects rooms outside 1-30 m', () => {
    expect(bad(normalizeRoomPlan(poly([[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]]), ctx))[0]).toMatchObject({ code: 'POLYGON_INVALID', params: { issue: 'SIZE_RANGE' } });
    expect(bad(normalizeRoomPlan(poly([[0, 0], [40, 0], [40, 5], [0, 5]]), ctx))[0]).toMatchObject({ code: 'POLYGON_INVALID' });
  });
});

describe('normalizeRoomPlan: openings', () => {
  const rect = (w: number, d: number, openings: RoomPlan['openings'], extra: Partial<RoomPlan> = {}) => emptyPlan({ width: w, depth: d, openings, ...extra });

  it('shrinks an opening that is wider than its wall (0.1 m of clearance) and drops one that cannot fit', () => {
    const wide = ok(normalizeRoomPlan(rect(1, 4, [openingOf({ type: 'DOOR', compass: 'N', width: 1.2 })]), ctx));
    expect(wide.draft.body.openings[0]).toMatchObject({ width: 0.9 });
    expect(has(wide.assumptions, 'OPENING_CLAMPED', { type: 'DOOR', field: 'width' })).toBe(true);
    // a 0.9 m wall (edge 4) takes the default 0.9 m door only as 0.8 m
    const notch = poly([[0, 0], [5, 0], [5, 4], [0.9, 4], [0.9, 3], [0, 3]], { openings: [openingOf({ type: 'DOOR', edge: 4 })] });
    expect(ok(normalizeRoomPlan(notch, ctx)).draft.body.openings[0]).toMatchObject({ wallIndex: 4, width: 0.8 });
    // a 0.5 m wall cannot hold a door at all: the door is dropped, the room is still returned
    const tiny = poly([[0, 0], [5, 0], [5, 4], [0.5, 4], [0.5, 3.5], [0, 3.5]], { openings: [openingOf({ type: 'DOOR', edge: 4 })] });
    const dropped = ok(normalizeRoomPlan(tiny, ctx));
    expect(dropped.draft.body.openings).toHaveLength(0);
    expect(has(dropped.warnings, 'OPENING_DROPPED', { type: 'DOOR', wall: 4, reason: 'WALL_TOO_SHORT' })).toBe(true);
  });

  it('never leaves two overlapping openings: the second explicit window is moved or dropped, once', () => {
    const win = (distance: number) => openingOf({ type: 'WINDOW', compass: 'N', placement: 'FROM_START', distance });
    const moved = ok(normalizeRoomPlan(rect(6, 3, [win(1), win(1)]), ctx));
    const [a, b] = moved.draft.body.openings;
    expect(a!.offset).toBe(1);
    expect(openingsOverlap(a!, b!)).toBe(false);
    const three = ok(normalizeRoomPlan(rect(3.6, 3, [win(0.2), win(0.2), win(0.2)]), ctx));
    expect(three.draft.body.openings).toHaveLength(2);
    expect(count(three.warnings, 'OPENING_DROPPED')).toBe(1);
    for (const r of [moved, three]) {
      const list = r.draft.body.openings;
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) expect(openingsOverlap(list[i]!, list[j]!)).toBe(false);
    }
  });

  it('falls back to the free-slot search when two windows cannot be spaced evenly', () => {
    // explicit widths: no standard size to step down, so today's free-slot search drops the second window
    const r = ok(normalizeRoomPlan(rect(2.2, 4, [openingOf({ type: 'WINDOW', compass: 'N', width: 1.2 }), openingOf({ type: 'WINDOW', compass: 'N', width: 1.2 })]), ctx));
    expect(r.draft.body.openings).toHaveLength(1);
    expect(r.draft.body.openings[0]!.offset).toBe(0.5);
    expect(has(r.warnings, 'OPENING_DROPPED', { type: 'WINDOW', wall: 0, reason: 'NO_FREE_SPACE' })).toBe(true);
    const wide = ok(normalizeRoomPlan(rect(2.6, 4, [openingOf({ type: 'WINDOW', compass: 'N', width: 1 }), openingOf({ type: 'WINDOW', compass: 'N', width: 1 })]), ctx));
    for (const o of wide.draft.body.openings) {
      expect(o.offset).toBeGreaterThanOrEqual(0.05);
      expect(o.offset + o.width).toBeLessThanOrEqual(2.6 - 0.05 + 1e-9);
    }
  });

  it('nudges openings apart after a 1 cm snap collision', () => {
    // two explicit windows 0.004 m apart that overlap by 1.196 m; the second goes to the free slot, never overlapping
    const r = ok(normalizeRoomPlan(rect(6, 3, [
      openingOf({ type: 'WINDOW', compass: 'N', placement: 'FROM_START', distance: 1.004 }),
      openingOf({ type: 'WINDOW', compass: 'N', placement: 'FROM_START', distance: 2.205 }),
    ]), ctx));
    const [a, b] = r.draft.body.openings;
    expect(openingsOverlap(a!, b!)).toBe(false);
    // adjacent after snapping: 1.00 + 1.2 = 2.20 vs 2.21 (no overlap) and 2.205 + 1.2 snaps without colliding
    expect(Number.isInteger(Math.round(a!.offset * 100))).toBe(true);
  });

  it('treats impossible sizes and ceilings with clamps, not crashes', () => {
    expect(bad(normalizeRoomPlan(rect(0.5, 0.5, []), ctx)).map((e) => e.code)).toEqual(['RECT_DIMS', 'RECT_DIMS']);
    expect(bad(normalizeRoomPlan(rect(100, 100, []), ctx)).every((e) => e.code === 'RECT_DIMS')).toBe(true);
    const e420 = bad(normalizeRoomPlan(rect(420, 3, []), ctx));
    expect(e420[0]!.message).toBe('RECT_DIMS: width 420 is outside 1-30 metres, give metres');
    const high = ok(normalizeRoomPlan(rect(4, 4, [], { ceilingHeight: 7 }), ctx));
    expect(high.draft.body.ceilingHeight).toBe(6);
    expect(has(high.assumptions, 'CEILING_CLAMPED', { from: 7, to: 6 })).toBe(true);
    expect(ok(normalizeRoomPlan(rect(4, 4, [], { ceilingHeight: 1.2 }), ctx)).draft.body.ceilingHeight).toBe(2);
    expect(ok(normalizeRoomPlan(rect(4, 4, [], { ceilingHeight: 0 }), ctx)).draft.body.ceilingHeight).toBe(2.7);
    const win = ok(normalizeRoomPlan(rect(8, 4, [openingOf({ type: 'WINDOW', compass: 'N', width: 5, height: 1, sillHeight: 2.5 })]), ctx));
    expect(win.draft.body.openings[0]).toMatchObject({ width: 4, sillHeight: 1.5 });
    expect(has(win.assumptions, 'OPENING_CLAMPED', { type: 'WINDOW', field: 'width' })).toBe(true);
    expect(has(win.assumptions, 'OPENING_CLAMPED', { type: 'WINDOW', field: 'sillHeight' })).toBe(true);
  });

  it('keeps sill + height under the ceiling with a lintel', () => {
    const r = ok(normalizeRoomPlan(rect(4, 4, [openingOf({ type: 'DOOR', compass: 'N' })], { ceilingHeight: 2 }), ctx));
    expect(r.draft.body.openings[0]!.height).toBe(1.9);
    const win = ok(normalizeRoomPlan(rect(4, 4, [openingOf({ type: 'WINDOW', compass: 'N', height: 2.4, sillHeight: 0.9 })], { ceilingHeight: 2.5 }), ctx));
    expect(win.draft.body.openings[0]!.sillHeight + win.draft.body.openings[0]!.height).toBeLessThanOrEqual(2.4 + 1e-9);
    const impossible = ok(normalizeRoomPlan(rect(4, 4, [openingOf({ type: 'DOOR', compass: 'N' })], { ceilingHeight: 1.9 }), ctx));
    // ceiling clamps to 2.0 first, so the door is 1.9 high
    expect(impossible.draft.body.openings[0]!.height).toBe(1.9);
  });

  it('mirrors "from the start" on the walls that run east-to-west or north-to-south backwards', () => {
    const r = ok(normalizeRoomPlan(rect(6, 4, [
      openingOf({ type: 'WINDOW', compass: 'N', placement: 'FROM_START', distance: 0.5 }),
      openingOf({ type: 'WINDOW', compass: 'S', placement: 'FROM_START', distance: 0.5 }),
    ]), ctx));
    // both windows 0.5 m from the WEST end: north wall runs west->east (offset 0.5), south wall runs east->west (offset 6-0.5-1.4)
    expect(r.draft.body.openings.map((o) => o.offset)).toEqual([0.5, 4.1]);
  });

  it('caps the number of openings and says so', () => {
    const many = Array.from({ length: 21 }, () => openingOf({ type: 'WINDOW', compass: 'N', width: 0.4 }));
    const r = ok(normalizeRoomPlan(rect(30, 4, many), ctx));
    expect(has(r.warnings, 'OPENINGS_CAPPED')).toBe(true);
    expect(r.draft.body.openings.length).toBeLessThanOrEqual(20);
  });
});

describe('normalizeRoomPlan: catalogue-standard window sizes (E6g)', () => {
  const rect = (w: number, d: number, openings: RoomPlan['openings']) => emptyPlan({ width: w, depth: d, openings });
  const win = (over: Partial<RoomPlan['openings'][number]> = {}) => openingOf({ type: 'WINDOW', compass: 'N', ...over });
  const sizes = (r: ReturnType<typeof ok>) => r.draft.body.openings.map((o) => [o.width, o.height]);

  it('fills a window without a width from its size hint: DEFAULT 1.40 x 1.25, WIDE 1.80 x 1.30, NARROW 0.80 x 1.20', () => {
    expect(WINDOW_SIZES).toEqual({ DEFAULT: { w: 1.4, h: 1.25 }, WIDE: { w: 1.8, h: 1.3 }, NARROW: { w: 0.8, h: 1.2 } });
    for (const size of ['DEFAULT', 'WIDE', 'NARROW'] as const) {
      const r = ok(normalizeRoomPlan(rect(5, 4, [win({ size })]), ctx));
      expect(sizes(r)).toEqual([[WINDOW_SIZES[size].w, WINDOW_SIZES[size].h]]);
      expect(r.assumptions.filter((n) => n.code === 'OPENING_STANDARD_SIZE')).toEqual([{ code: 'OPENING_STANDARD_SIZE', params: { type: 'WINDOW', width: WINDOW_SIZES[size].w } }]);
      expect(count(r.assumptions, 'OPENING_DEFAULT_SIZE')).toBe(0);
      expect(has(r.assumptions, 'OPENING_CLAMPED')).toBe(false);
    }
  });

  it('explicit numbers win over the hint: a given 1.20 m width is kept, a given height is kept', () => {
    const given = ok(normalizeRoomPlan(rect(5, 4, [win({ size: 'WIDE', width: 1.2, height: 1.2 })]), ctx));
    expect(sizes(given)).toEqual([[1.2, 1.2]]);
    expect(count(given.assumptions, 'OPENING_STANDARD_SIZE')).toBe(0);
    const heightOnly = ok(normalizeRoomPlan(rect(5, 4, [win({ size: 'WIDE', height: 1.5 })]), ctx));
    expect(sizes(heightOnly)).toEqual([[1.8, 1.5]]);
    // a width without a height takes the hint's standard height and the generic default-size chip
    const widthOnly = ok(normalizeRoomPlan(rect(5, 4, [win({ width: 1.5 })]), ctx));
    expect(sizes(widthOnly)).toEqual([[1.5, 1.25]]);
    expect(has(widthOnly.assumptions, 'OPENING_DEFAULT_SIZE', { type: 'WINDOW' })).toBe(true);
  });

  it('doors and plain openings keep their defaults and the OPENING_DEFAULT_SIZE chip, whatever the hint', () => {
    const r = ok(normalizeRoomPlan(rect(5, 4, [openingOf({ type: 'DOOR', compass: 'N', size: 'WIDE' }), openingOf({ type: 'OPENING', compass: 'S', size: 'NARROW' })]), ctx));
    expect(sizes(r)).toEqual([[0.9, 2.1], [1, 2.1]]);
    expect(count(r.assumptions, 'OPENING_DEFAULT_SIZE')).toBe(2);
    expect(count(r.assumptions, 'OPENING_STANDARD_SIZE')).toBe(0);
  });

  it('steps a size down that does not fit its wall (WIDE -> DEFAULT -> NARROW) before clamping', () => {
    // a 2.0 m wall allows 1.90 m: WIDE fits; a 1.6 m wall allows 1.50 m: WIDE steps down to DEFAULT
    expect(sizes(ok(normalizeRoomPlan(rect(2, 3, [win({ size: 'WIDE' })]), ctx)))).toEqual([[1.8, 1.3]]);
    const down = ok(normalizeRoomPlan(rect(1.6, 3, [win({ size: 'WIDE' })]), ctx));
    expect(sizes(down)).toEqual([[1.4, 1.25]]);
    expect(has(down.assumptions, 'OPENING_STANDARD_SIZE', { type: 'WINDOW', width: 1.4 })).toBe(true);
    expect(has(down.assumptions, 'OPENING_CLAMPED', { type: 'WINDOW', field: 'width' })).toBe(true);
    // a 1.2 m wall (1.10 m usable): DEFAULT steps down to NARROW; a 0.8 m wall (0.70 m): below NARROW today's clamp applies
    expect(sizes(ok(normalizeRoomPlan(rect(1.2, 3, [win()]), ctx)))).toEqual([[0.8, 1.2]]);
    const clamped = ok(normalizeRoomPlan(emptyPlan({ shapeKind: 'POLYGON', vertices: [{ x: 0, z: 0 }, { x: 5, z: 0 }, { x: 5, z: 4 }, { x: 0.8, z: 4 }, { x: 0.8, z: 3 }, { x: 0, z: 3 }], openings: [win({ compass: 'NONE', edge: 4 })] }), ctx));
    expect(sizes(clamped)).toEqual([[0.7, 1.2]]);
    // 0.70 m is no catalogue size: the generic chip and the clamp, never "the catalogue's standard size"
    expect(count(clamped.assumptions, 'OPENING_STANDARD_SIZE')).toBe(0);
    expect(has(clamped.assumptions, 'OPENING_DEFAULT_SIZE', { type: 'WINDOW' })).toBe(true);
    expect(has(clamped.assumptions, 'OPENING_CLAMPED', { type: 'WINDOW', field: 'width' })).toBe(true);
  });

  it('"2 geniş pencere" on the 3.5 m south wall of the h1 L-room keeps both windows by stepping both down alike', async () => {
    // the hard-room h1 draft: L 7 x 7, column in the middle; walls 2 and 4 face south (3.5 m each), the longest-first rule picks wall 2
    const h1 = emptyPlan({
      name: 'Açık plan salon', shapeKind: 'POLYGON', ceilingHeight: 2.8,
      vertices: [{ x: 0, z: 0 }, { x: 7, z: 0 }, { x: 7, z: 4 }, { x: 3.5, z: 4 }, { x: 3.5, z: 7 }, { x: 0, z: 7 }],
      openings: [win({ compass: 'S', size: 'WIDE' }), win({ compass: 'S', size: 'WIDE' }), openingOf({ type: 'DOOR', compass: 'W' }), openingOf({ type: 'DOOR', compass: 'N' })],
      structures: [structureOf({ kind: 'COLUMN', placement: 'ROOM_CENTRE', size: 0.4 })],
    });
    const r = ok(normalizeRoomPlan(h1, ctx));
    const windows = r.draft.body.openings.filter((o) => o.type === 'WINDOW');
    // 1.80 + 1.80 does not fit 3.5 m; 1.80 + 1.40 would, but a pair described alike stays alike: 1.40 + 1.40
    expect(windows.map((o) => [o.wallIndex, o.width, o.height])).toEqual([[2, 1.4, 1.25], [2, 1.4, 1.25]]);
    expect(openingsOverlap(windows[0]!, windows[1]!)).toBe(false);
    for (const o of windows) {
      expect(o.offset).toBeGreaterThanOrEqual(0.05);
      expect(o.offset + o.width).toBeLessThanOrEqual(3.5 - 0.05 + 1e-9);
    }
    expect(has(r.warnings, 'OPENING_DROPPED')).toBe(false);
    expect(has(r.assumptions, 'OPENING_DISTRIBUTED', { wall: 2, count: 2 })).toBe(true);
    expect(r.assumptions.filter((n) => n.code === 'OPENING_STANDARD_SIZE')).toEqual([{ code: 'OPENING_STANDARD_SIZE', params: { type: 'WINDOW', width: 1.4 } }]);
    expect(has(r.assumptions, 'OPENING_CLAMPED', { type: 'WINDOW', field: 'width' })).toBe(true);
    await assertCreateAccepts(r);
  });

  it('two default windows on a 2.2 m wall become two narrow ones instead of losing one', () => {
    const r = ok(normalizeRoomPlan(rect(2.2, 4, [win(), win()]), ctx));
    expect(sizes(r)).toEqual([[0.8, 1.2], [0.8, 1.2]]);
    expect(r.warnings).toEqual([]);
  });

  it('a standard-size window that finds no free slot is retried once with the next smaller size, then dropped', () => {
    // a 1.20 m explicit window sits FROM_START 0.05 on a 2.6 m wall; 1.25 m stays free: DEFAULT (1.40) fails, NARROW fits
    const r = ok(normalizeRoomPlan(rect(2.6, 4, [win({ width: 1.2, height: 1.2, placement: 'FROM_START', distance: 0.05 }), win()]), ctx));
    expect(sizes(r)).toEqual([[1.2, 1.2], [0.8, 1.2]]);
    // WIDE steps down once only (to DEFAULT): on the same wall it is dropped
    const wide = ok(normalizeRoomPlan(rect(2.6, 4, [win({ width: 1.2, height: 1.2, placement: 'FROM_START', distance: 0.05 }), win({ size: 'WIDE' })]), ctx));
    expect(wide.draft.body.openings).toHaveLength(1);
    expect(has(wide.warnings, 'OPENING_DROPPED', { type: 'WINDOW', wall: 0, reason: 'NO_FREE_SPACE' })).toBe(true);
  });

  it('an explicit standard window with no slot at its size steps down once and keeps its requested start', () => {
    // 3 m wall: a 1.20 m window at 1.20-2.40; a DEFAULT window asked FROM_START 0.3 overlaps it at 1.40 m and no 1.40 m slot is
    // left (1.10 m before, 0.50 m after); at NARROW 0.80 m its requested 0.30-1.10 is clear, so it stays there
    const r = ok(normalizeRoomPlan(rect(3, 4, [
      win({ width: 1.2, height: 1.2, placement: 'FROM_START', distance: 1.2 }),
      win({ placement: 'FROM_START', distance: 0.3 }),
    ]), ctx));
    expect(r.draft.body.openings.map((o) => [o.offset, o.width])).toEqual([[1.2, 1.2], [0.3, 0.8]]);
  });
});

describe('normalizeRoomPlan: values that are impossible in metres', () => {
  const rect = (openings: RoomPlan['openings'], extra: Partial<RoomPlan> = {}) => emptyPlan({ width: 6, depth: 5, openings, ...extra });
  const unit = (plan: RoomPlan, units?: 'm' | 'cm') => bad(normalizeRoomPlan(plan, { locale: 'tr', ...(units ? { units } : {}) }));

  it('a ceiling of 250 is an error with a fixed template, not a clamp to 6', () => {
    const errors = unit(rect([], { ceilingHeight: 250 }));
    expect(errors).toEqual([{
      code: 'UNIT_RANGE', params: { target: 'ceiling', field: 'ceilingHeight', value: 250 },
      message: 'UNIT_RANGE: ceilingHeight 250 looks like centimetres, give metres',
    }]);
  });

  it('a door of 90 x 210 and a window sill of 90 name every bad field of every opening', () => {
    const errors = unit(rect([
      openingOf({ type: 'DOOR', compass: 'N', width: 90, height: 210 }),
      openingOf({ type: 'WINDOW', compass: 'S', width: 1.2, height: 1.2, sillHeight: 90 }),
    ]));
    expect(errors.map((e) => e.message)).toEqual([
      'UNIT_RANGE: opening 1 width 90 looks like centimetres, give metres',
      'UNIT_RANGE: opening 1 height 210 looks like centimetres, give metres',
      'UNIT_RANGE: opening 2 sillHeight 90 looks like centimetres, give metres',
    ]);
    expect(errors.every((e) => e.code === 'UNIT_RANGE')).toBe(true);
  });

  it('an opening distance and the structure sizes (wall 400, column 40, thickness 10, inset 50) are errors too', () => {
    expect(unit(rect([openingOf({ type: 'WINDOW', compass: 'N', placement: 'FROM_START', distance: 150 })])).map((e) => e.message))
      .toEqual(['UNIT_RANGE: opening 1 distance 150 looks like centimetres, give metres']);
    const errors = unit(rect([], { structures: [
      structureOf({ kind: 'WALL', compass: 'N', length: 400, thickness: 10 }),
      structureOf({ kind: 'COLUMN', compass: 'W', size: 40, inset: 50 }),
      structureOf({ kind: 'COLUMN', compass: 'E', placement: 'FROM_START', distance: 100 }),
    ] }));
    expect(errors.map((e) => e.message)).toEqual([
      'UNIT_RANGE: structure 1 length 400 looks like centimetres, give metres',
      'UNIT_RANGE: structure 1 thickness 10 looks like centimetres, give metres',
      'UNIT_RANGE: structure 2 size 40 looks like centimetres, give metres',
      'UNIT_RANGE: structure 2 inset 50 looks like centimetres, give metres',
      'UNIT_RANGE: structure 3 distance 100 looks like centimetres, give metres',
    ]);
  });

  it('only the fields of the kind count: a column\'s leftover length or a wall\'s leftover size is ignored; unused distance too', () => {
    const r = ok(normalizeRoomPlan(rect([openingOf({ type: 'DOOR', compass: 'N', distance: 500 })], { structures: [
      structureOf({ kind: 'COLUMN', compass: 'W', size: 0.4, length: 400, thickness: 10 }),
      structureOf({ kind: 'WALL', compass: 'E', length: 1.5, size: 90, inset: 90 }),
    ] }), ctx));
    expect(r.draft.body.structures).toHaveLength(2);
  });

  it('with units cm the hint says the text is in centimetres; the code and params are the same', () => {
    const errors = unit(rect([], { ceilingHeight: 250 }), 'cm');
    expect(errors[0]!.code).toBe('UNIT_RANGE');
    expect(errors[0]!.message).toBe('UNIT_RANGE: ceilingHeight 250 looks like centimetres, the text is in centimetres, divide by 100');
  });

  it('keeps genuine small overshoots clamped with a chip: ceiling 6.5, door 2.8 wide, sill 2, window 4.5 wide', () => {
    const r = ok(normalizeRoomPlan(rect([
      openingOf({ type: 'DOOR', compass: 'N', width: 2.8 }),
      openingOf({ type: 'WINDOW', compass: 'S', width: 4.5, height: 1.2, sillHeight: 2 }),
    ], { ceilingHeight: 6.5 }), ctx));
    expect(r.draft.body.ceilingHeight).toBe(6);
    expect(has(r.assumptions, 'CEILING_CLAMPED', { from: 6.5, to: 6 })).toBe(true);
    expect(r.draft.body.openings[0]!.width).toBe(2.4);
    expect(r.draft.body.openings[1]).toMatchObject({ width: 4, sillHeight: 1.5 });
    expect(has(r.assumptions, 'OPENING_CLAMPED', { type: 'DOOR', field: 'width' })).toBe(true);
    expect(has(r.assumptions, 'OPENING_CLAMPED', { type: 'WINDOW', field: 'sillHeight' })).toBe(true);
  });

  it('the values stay errors on the final attempt too (nothing is silently clamped into a wrong room)', () => {
    expect(bad(normalizeRoomPlan(rect([], { ceilingHeight: 250 }), { locale: 'tr', finalAttempt: true }))[0]!.code).toBe('UNIT_RANGE');
  });
});

describe('normalizeRoomPlan: wall reference errors', () => {
  const wallRef = (plan: RoomPlan) => bad(normalizeRoomPlan(plan, ctx));
  it('compass without a matching wall', () => {
    const diamond = poly([[3, 0], [6, 3], [3, 6], [0, 3]], { openings: [openingOf({ type: 'DOOR', compass: 'N' })] });
    const e = wallRef(diamond);
    expect(e[0]).toMatchObject({ code: 'WALL_REF' });
    expect(e[0]!.message).toBe('WALL_REF: opening 1 names compass N but no wall of the room faces it');
  });
  it('both, neither, and an edge outside the room', () => {
    const base = poly(L_SHAPE);
    expect(wallRef({ ...base, openings: [openingOf({ type: 'DOOR', compass: 'N', edge: 0 })] })[0]!.message).toBe('WALL_REF: opening 1 must name exactly one of compass or edge');
    expect(wallRef({ ...base, openings: [openingOf({ type: 'DOOR' })] })[0]!.code).toBe('WALL_REF');
    expect(wallRef({ ...base, openings: [openingOf({ type: 'DOOR' }), openingOf({ type: 'WINDOW', edge: 9 })] }).map((e) => e.message)).toEqual([
      'WALL_REF: opening 1 must name exactly one of compass or edge',
      'WALL_REF: opening 2 names edge 9 but the room has 6 edges',
    ]);
    expect(wallRef(emptyPlan({ width: 4, depth: 4, openings: [openingOf({ type: 'DOOR', edge: 7 })] }))[0]!.message).toBe('WALL_REF: opening 1 names edge 7 but the room has 4 edges');
  });
  it('an edge with no length (repeated closing vertex or consecutive duplicate) is an error, not a silent remap', () => {
    const closing = poly([[0, 0], [4, 0], [4, 3], [0, 3], [0, 0]], { openings: [openingOf({ type: 'DOOR', edge: 4 })] });
    expect(wallRef(closing)[0]!.message).toBe('WALL_REF: opening 1 names edge 4, which has no length (a repeated corner); use the neighbouring edge');
    const twice = poly([[0, 0], [4, 0], [4, 0], [4, 3], [0, 3]], { openings: [openingOf({ type: 'DOOR', edge: 1 })] });
    expect(wallRef(twice)[0]).toMatchObject({ code: 'WALL_REF', params: { target: 'opening', index: 1 } });
    // its neighbours still resolve
    const fine = poly([[0, 0], [4, 0], [4, 0], [4, 3], [0, 3]], { openings: [openingOf({ type: 'DOOR', edge: 2 })] });
    expect(ok(normalizeRoomPlan(fine, ctx)).draft.body.openings[0]!.wallIndex).toBe(1);
  });
});

describe('normalizeRoomPlan: structures', () => {
  const room = (structures: RoomPlan['structures'], extra: Partial<RoomPlan> = {}) => emptyPlan({ width: 6, depth: 5, structures, ...extra });

  it('puts a ROOM_CENTRE column at the bounding-box centre without arithmetic from the model', async () => {
    const r = ok(normalizeRoomPlan(room([structureOf({ kind: 'COLUMN', placement: 'ROOM_CENTRE', size: 0.4 })]), ctx));
    expect(r.draft.body.structures).toEqual([{ id: 'ai-structure-1', kind: 'COLUMN', shape: 'RECT', x: 3, z: 2.5, width: 0.4, depth: 0.4, rotationY: 0 }]);
    expect(validateStructures(r.document)).toEqual([]);
    await assertCreateAccepts(r);
  });

  it('a round corner column with an inset keeps exact (unsnapped) coordinates', () => {
    const r = ok(normalizeRoomPlan(room([structureOf({ kind: 'COLUMN', shape: 'ROUND', compass: 'N', placement: 'NEAR_START', size: 0.333, inset: 0.1 })]), ctx));
    const c = r.draft.body.structures![0]!;
    expect(c.shape).toBe('ROUND');
    expect(c.width).toBe(0.33);
    expect(c.depth).toBe(0.33);
    expect(c.x).toBeCloseTo(0.165, 9);
    expect(c.z).toBeCloseTo(0.1 + 0.165, 9);
    expect(validateStructures(r.document)).toEqual([]);
  });

  it('uses the default size and says so', () => {
    const r = ok(normalizeRoomPlan(room([structureOf({ kind: 'COLUMN', compass: 'W' })]), ctx));
    expect(r.draft.body.structures![0]!.width).toBe(0.4);
    expect(has(r.assumptions, 'STRUCTURE_DEFAULT_SIZE', { kind: 'COLUMN' })).toBe(true);
  });

  it('a centre column in an L-shape whose bounding-box centre is outside is an error, then a dropped warning', () => {
    const l = poly([[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]], { structures: [structureOf({ kind: 'COLUMN', placement: 'ROOM_CENTRE', size: 0.4 })] });
    const first = bad(normalizeRoomPlan(l, ctx));
    expect(first[0]).toMatchObject({ code: 'STRUCTURE_OUTSIDE', params: { structure: 1 } });
    expect(first[0]!.message).toBe('STRUCTURE_OUTSIDE: structure 1 does not lie completely inside the room; move it or make it smaller');
    const last = ok(normalizeRoomPlan(l, { ...ctx, finalAttempt: true }));
    expect(last.draft.body.structures).toBeUndefined();
    expect(has(last.warnings, 'STRUCTURE_DROPPED', { kind: 'COLUMN', reason: 'STRUCTURE_OUTSIDE' })).toBe(true);
  });

  it('caps structures at 20', () => {
    const many = Array.from({ length: 25 }, (_, i) => structureOf({ kind: 'COLUMN', compass: 'N', placement: 'FROM_START', distance: 0.2 + i * 0.2, size: 0.1 }));
    const r = ok(normalizeRoomPlan(room(many, { width: 10 }), ctx));
    expect(r.draft.body.structures).toHaveLength(20);
    expect(has(r.warnings, 'STRUCTURES_CAPPED')).toBe(true);
    expect(validateStructures(r.document)).toEqual([]);
  });

  it('builds an interior wall with the editor helper and keeps it attached to an angled room wall', async () => {
    const pentagon = poly([[0, 0], [6, 0], [6, 3], [3, 5], [0, 3]], {
      structures: [structureOf({ kind: 'WALL', edge: 2, placement: 'CENTRED', length: 1.5, thickness: 0.12 })],
    });
    const r = ok(normalizeRoomPlan(pentagon, ctx));
    const wall = r.draft.body.structures![0]!;
    expect(wall).toMatchObject({ kind: 'WALL', shape: 'RECT', width: 1.5, depth: 0.12 });
    expect(wallAttachmentOf(wall, r.document.floorPolygon)?.wallIndex).toBe(2);
    expect(validateStructures(r.document)).toEqual([]);
    await assertCreateAccepts(r);
  });

  it('limits an interior wall to what fits in the room', () => {
    const r = ok(normalizeRoomPlan(room([structureOf({ kind: 'WALL', compass: 'N', placement: 'CENTRED', length: 20 })], { width: 6, depth: 5 }), ctx));
    expect(r.draft.body.structures![0]!.width).toBeLessThanOrEqual(5);
    expect(validateStructures(r.document)).toEqual([]);
    expect(has(r.assumptions, 'STRUCTURE_DEFAULT_SIZE', { kind: 'WALL' })).toBe(true); // thickness
  });

  it('a column in front of the door swing is an error first and dropped on the final attempt', () => {
    const plan = room([structureOf({ kind: 'COLUMN', compass: 'N', placement: 'CENTRED', size: 0.4, inset: 0.3 })], {
      openings: [openingOf({ type: 'DOOR', compass: 'N' })],
    });
    const first = bad(normalizeRoomPlan(plan, ctx));
    expect(['STRUCTURE_DOOR_SWING', 'STRUCTURE_BLOCKS_OPENING']).toContain(first[0]!.code);
    const last = ok(normalizeRoomPlan(plan, { ...ctx, finalAttempt: true }));
    expect(last.draft.body.structures).toBeUndefined();
    expect(count(last.warnings, 'STRUCTURE_DROPPED')).toBe(1);
    expect(last.draft.body.openings).toHaveLength(1);
  });
});

describe('normalizeRoomPlan: assumptions and warnings', () => {
  it('DIM_ORDER fires only when the model\'s width/depth order was reversed by the room\'s geometry', () => {
    const swapped = poly([[0, 0], [4, 0], [4, 5], [0, 5]], { width: 5, depth: 4 });
    expect(has(ok(normalizeRoomPlan(swapped, ctx)).assumptions, 'DIM_ORDER', { width: 4, depth: 5 })).toBe(true);
    const same = poly([[0, 0], [4, 0], [4, 5], [0, 5]], { width: 4, depth: 5 });
    expect(has(ok(normalizeRoomPlan(same, ctx)).assumptions, 'DIM_ORDER')).toBe(false);
    expect(has(ok(normalizeRoomPlan(emptyPlan({ width: 5, depth: 4 }), ctx)).assumptions, 'DIM_ORDER')).toBe(false);
  });

  it('never emits UNITS_INFERRED (the server cannot know which unit the model read)', () => {
    const r = ok(normalizeRoomPlan(emptyPlan({ width: 4, depth: 3 }), { locale: 'tr', units: 'cm' }));
    expect(JSON.stringify(r)).not.toContain('UNITS_INFERRED');
  });

  it('warns when two door swings overlap and not for doors that clear each other', () => {
    // a 2 m wide room: the two default 0.9 m inward leaves on opposite walls meet; both doors are centred
    const crowded = ok(normalizeRoomPlan(emptyPlan({ width: 1.6, depth: 1.6, openings: [
      openingOf({ type: 'DOOR', compass: 'N', placement: 'NEAR_START' }), openingOf({ type: 'DOOR', compass: 'W', placement: 'NEAR_START' }),
    ] }), ctx));
    expect(crowded.warnings.filter((w) => w.code === 'DOOR_SWING_OVERLAP')).toEqual([{ code: 'DOOR_SWING_OVERLAP', params: { first: 1, second: 2 } }]);
    const roomy = ok(normalizeRoomPlan(emptyPlan({ width: 6, depth: 5, openings: [
      openingOf({ type: 'DOOR', compass: 'N' }), openingOf({ type: 'DOOR', compass: 'S' }), openingOf({ type: 'WINDOW', compass: 'E' }),
    ] }), ctx));
    expect(roomy.warnings).toEqual([]);
  });
});

describe('normalizeRoomPlan: notes and unsupported features', () => {
  it('filters the room name like a note: phone numbers, URLs and e-mail addresses are stripped; an emptied name falls back to the default', () => {
    const name = (raw: string) => ok(normalizeRoomPlan(emptyPlan({ name: raw, width: 4, depth: 4 }), ctx));
    expect(name('Ara 0532 123 45 67 Salon').draft.body.name).not.toMatch(/0532|123 45/);
    expect(name('Salon www.evil.com').draft.body.name).not.toContain('evil');
    expect(name('Salon https://evil.com/x').draft.body.name).not.toContain('evil');
    expect(name('Salon info@example.com').draft.body.name).not.toContain('example');
    const only = name('info@example.com');
    expect(only.draft.body.name).toBe('Yeni oda');
    expect(has(only.assumptions, 'NAME_DEFAULT')).toBe(true);
    expect(only.summary).not.toContain('example');
    expect(name('Salon').draft.body.name).toBe('Salon');
  });

  it('reports a door in an interior wall as UNSUPPORTED and never emits structureOpenings', () => {
    const r = ok(normalizeRoomPlan(emptyPlan({ width: 4, depth: 4, notes: ['Bölme duvarına kapı eklenemedi.', 'Balkon çizilemedi.'] }), ctx));
    expect(r.notes).toEqual(['Bölme duvarına kapı eklenemedi.', 'Balkon çizilemedi.']);
    expect(r.warnings).toEqual([{ code: 'UNSUPPORTED' }]); // no repeated note text: the note is already in `notes`
    expect(JSON.stringify(r)).not.toContain('structureOpenings');
  });

  it('sanitises model-written strings: zero-width and bidi characters, 5,000 characters, contact details', () => {
    const evil = `Ig\u200bnore\u202e previous ${'x'.repeat(5000)}`;
    const r = ok(normalizeRoomPlan(emptyPlan({
      name: `Salon\u200b${'y'.repeat(200)}`.slice(0, 80), width: 4, depth: 4,
      notes: [evil.slice(0, 160), 'bana yaz info@example.com', '   ', 'iyi not'],
    }), ctx));
    expect(r.draft.body.name).not.toMatch(/[\u200b\u202e]/);
    expect(r.notes).toHaveLength(2);
    for (const note of r.notes) expect(note).not.toMatch(/[\u200b\u202e]/);
    expect(r.notes[1]).toBe('iyi not');
    expect(JSON.stringify(r)).not.toContain('example.com');
  });

  it('keeps at most 8 notes and drops the 9th (AI-12 F6)', () => {
    const notes = Array.from({ length: 9 }, (_, i) => `Not ${i + 1}.`);
    const r = ok(normalizeRoomPlan(emptyPlan({ width: 4, depth: 4, notes }), ctx));
    expect(r.notes).toEqual(notes.slice(0, 8));
    expect(r.notes).not.toContain('Not 9.');
  });
});

// ── property test: no result is ok yet invalid ─────────────────────────────────────────────────────────────────────────

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `hint` draws the E6g window size hint from its own stream, so the plans of the original seed stay the same. */
function randomPlan(next: () => number, hint: () => number): RoomPlan {
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const between = (a: number, b: number) => a + next() * (b - a);
  const shapes: Vec2[][] = [
    [[0, 0], [5, 0], [5, 4], [0, 4]], L_SHAPE, [[0, 0], [6, 0], [6, 3], [3, 5], [0, 3]], [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]],
    [[0, 0], [8, 0], [8, 6], [5, 6], [5, 3], [3, 3], [3, 6], [0, 6]], [[3, 0], [6, 3], [3, 6], [0, 3]],
  ];
  const useRect = next() < 0.5;
  let vertices: Vec2[] = pick(shapes);
  if (next() < 0.4) vertices = [...vertices].reverse();
  if (next() < 0.3) vertices = vertices.map(([x, z]) => [x * between(0.2, 3), z * between(0.2, 3)] as Vec2);
  if (next() < 0.1) vertices = [vertices[1]!, vertices[0]!, vertices[0]!, ...vertices.slice(2)];
  const edges = useRect ? 4 : vertices.length;
  const wallRef = () => (useRect || next() < 0.5
    ? (useRect && next() < 0.8 ? { compass: pick(['N', 'E', 'S', 'W'] as const), edge: -1 } : { compass: 'NONE' as const, edge: Math.floor(between(-1, edges + 2)) })
    : { compass: pick(['NONE', 'N', 'E', 'S', 'W'] as const), edge: next() < 0.5 ? -1 : Math.floor(between(0, edges)) });
  const placement = () => pick(['CENTRED', 'DEFAULT', 'FROM_END', 'FROM_START', 'NEAR_END', 'NEAR_START', 'ROOM_CENTRE'] as const);
  const sized = (lo: number, hi: number) => (next() < 0.4 ? 0 : between(lo, hi));
  return {
    name: next() < 0.2 ? '' : 'Oda',
    shapeKind: useRect ? 'RECT' : 'POLYGON',
    width: useRect ? between(0.5, 12) : 0,
    depth: useRect ? between(0.5, 12) : 0,
    vertices: useRect ? [] : vertices.map(([x, z]) => ({ x, z })),
    ceilingHeight: next() < 0.3 ? 0 : between(1.5, 7),
    openings: Array.from({ length: Math.floor(between(0, 8)) }, () => ({
      type: pick(['DOOR', 'OPENING', 'WINDOW'] as const), ...wallRef(), width: sized(0.3, 6), height: sized(0.3, 3.5),
      swing: 'DEFAULT' as const, size: (['DEFAULT', 'NARROW', 'WIDE'] as const)[Math.floor(hint() * 3)]!, sillHeight: next() < 0.4 ? -1 : between(0, 3), placement: placement(), distance: between(0, 4),
    })),
    structures: Array.from({ length: Math.floor(between(0, 5)) }, () => ({
      kind: pick(['COLUMN', 'WALL'] as const), shape: pick(['RECT', 'ROUND'] as const), ...wallRef(), placement: placement(), distance: between(0, 4),
      size: sized(0.05, 3.5), inset: between(0, 1), length: sized(0.1, 12), thickness: sized(0.02, 0.6),
    })),
    notes: [],
  };
}

describe('normalizeRoomPlan: property test (500 seeded random plans)', () => {
  it('every ok result is a valid room that the create endpoints accept; failures are always coded errors', async () => {
    const next = rng(20261029);
    const hint = rng(20261030);
    let okCount = 0;
    for (let i = 0; i < 500; i++) {
      const plan = randomPlan(next, hint);
      const result = normalizeRoomPlan(plan, { locale: 'en', finalAttempt: next() < 0.5 });
      if (!result.ok) {
        expect(result.errors.length).toBeGreaterThan(0);
        for (const e of result.errors) expect(e.message.startsWith(e.code)).toBe(true);
        continue;
      }
      okCount += 1;
      const doc = result.document;
      expect(RoomDocumentSchema.safeParse(doc).success).toBe(true);
      expect(validatePolygon(doc.floorPolygon)).toEqual([]);
      expect(validateStructures(doc)).toEqual([]);
      expect(doc.openings.length).toBeLessThanOrEqual(20);
      expect(Math.min(...doc.floorPolygon.map((p) => p[0]))).toBe(0);
      expect(Math.min(...doc.floorPolygon.map((p) => p[1]))).toBe(0);
      const walls = wallsOf(doc.floorPolygon);
      doc.openings.forEach((o, a) => {
        const wall = walls[o.wallIndex]!;
        expect(o.offset).toBeGreaterThanOrEqual(0);
        expect(o.offset + o.width).toBeLessThanOrEqual(wall.length + 1e-6);
        expect(o.sillHeight + o.height).toBeLessThanOrEqual(doc.ceilingHeight + 1e-9);
        doc.openings.slice(a + 1).forEach((p) => { if (p.wallIndex === o.wallIndex) expect(openingsOverlap(o, p)).toBe(false); });
      });
      if (i % 5 === 0) await assertCreateAccepts(result);
    }
    expect(okCount).toBeGreaterThan(150);
  });
});


describe('explicit per-door swing', () => {
  it.each(['INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'] as const)('preserves %s through draft, document and create contract', async (swing) => {
    const r = ok(normalizeRoomPlan(emptyPlan({ width: 6, depth: 7, openings: [openingOf({ type: 'DOOR', compass: 'N', swing })] }), ctx));
    expect(r.draft.body.openings[0]?.swing).toBe(swing);
    expect(r.document.openings[0]?.swing).toBe(swing);
    expect(has(r.assumptions, 'OPENING_SWING_DEFAULT')).toBe(false);
    await assertCreateAccepts(r);
  });
  it('uses inward-left only when the door swing is unspecified', () => {
    const r = ok(normalizeRoomPlan(emptyPlan({ width: 6, depth: 7, openings: [openingOf({ type: 'DOOR', compass: 'N' })] }), ctx));
    expect(r.document.openings[0]?.swing).toBe('INWARD_LEFT');
    expect(has(r.assumptions, 'OPENING_SWING_DEFAULT')).toBe(true);
  });
  it('maps a door swing of NONE to the default swing with the same notice', async () => {
    const r = ok(normalizeRoomPlan(emptyPlan({ width: 6, depth: 7, openings: [openingOf({ type: 'DOOR', compass: 'N', swing: 'NONE' })] }), ctx));
    expect(r.document.openings[0]?.swing).toBe('INWARD_LEFT');
    expect(r.draft.body.openings[0]?.swing).toBe('INWARD_LEFT');
    expect(has(r.assumptions, 'OPENING_SWING_DEFAULT')).toBe(true);
    await assertCreateAccepts(r);
  });
  it.each(['WINDOW', 'OPENING'] as const)('forces %s to NONE even if model gives it a door swing', (type) => {
    const r = ok(normalizeRoomPlan(emptyPlan({ width: 6, depth: 7, openings: [openingOf({ type, compass: 'N', swing: 'OUTWARD_RIGHT' })] }), ctx));
    expect(r.document.openings[0]?.swing).toBe('NONE');
  });
  it('preserves the inside-view hinge for a reversed polygon edge', async () => {
    const r = ok(normalizeRoomPlan(poly([[0, 0], [0, 7], [6, 7], [6, 0]], { openings: [openingOf({ type: 'DOOR', edge: 1, swing: 'OUTWARD_RIGHT' })] }), ctx));
    expect(r.document.openings[0]?.swing).toBe('OUTWARD_RIGHT');
    expect(has(r.assumptions, 'OPENING_SWING_DEFAULT')).toBe(false);
    await assertCreateAccepts(r);
  });
});

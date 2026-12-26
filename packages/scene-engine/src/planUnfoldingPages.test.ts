import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { everything, opening, partition, placed, SMALL_ROOMS, unfoldingInput, unfoldingKitchen } from './__fixtures__/unfoldingKitchen';
import { PLAN_TEXT_DESCENDER, planTextBox } from './planAnnotation';
import type { PlanDrawing, PlanEntity, PlanPoint } from './planDrawing';
import type { PlanSheet } from './planSheet';
import { polygonsOverlapArea } from './geometry';
import { PLAN_UNFOLDING_LAYER, pointsOf, wallUnfolding } from './planUnfolding';
import { unfoldingChains } from './planUnfoldingChains';
import { unfoldingOrder, unfoldingPages, wallUnfoldings, type UnfoldingPagesOptions } from './planUnfoldingPages';
import { ensureCounterClockwise, wallsOf } from './polygon';
import { lineMember } from './runs/parts.testkit';
import { rectRoom, rng, roomOf, run, sceneOf } from './runs/runs.testkit';
import { unfoldingView, unfoldingWalls, type UnfoldingWall, type WallUnfoldingInput } from './wallUnfolding';

/** PRO-V2-13 §14: several walls beside each other. */
const face = (structureId: string, side: 'A' | 'B'): UnfoldingWall => ({ structureId, side });
const A = face('part', 'A'), B = face('part', 'B');
const allWalls = (input: WallUnfoldingInput): UnfoldingWall[] => unfoldingWalls(input.room, input.scene).map((w) => w.wall);
const FIELDS = { project: 'Örnek Ev', client: '', date: '26.12.2026', drawnBy: '', revision: '' };
const pagesOf = (input: WallUnfoldingInput, walls: readonly UnfoldingWall[], options: Partial<UnfoldingPagesOptions> = {}) => {
  const r = unfoldingPages(input, walls, { name: 'bütün duvarlar', paper: 'A3', scale: 'auto', fields: FIELDS, ...options });
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r;
};
/** The names under the walls of a page with the place of each, in the order of drawing. */
const namesOn = (sheet: PlanSheet) => sheet.items.flatMap((i) => (i.kind === 'text' && i.layer === PLAN_UNFOLDING_LAYER.text && /^(Duvar \d+|Bölme \d+, [AB] yüzü)$/.test(i.text) && Math.abs(i.size - 3.5) < 1e-9 ? [{ name: i.text, at: i.at }] : []));
const pageNames = (r: { sheets: PlanSheet[] }) => r.sheets.map((s) => namesOn(s).map((n) => n.name));
const textsOn = (sheet: PlanSheet) => sheet.items.flatMap((i) => (i.kind === 'text' ? [i.text] : []));
const free = (...items: Parameters<typeof sceneOf>[0]) => sceneOf(items, []);
/** The outlines of the walls: closed and broad. */
const outlines = (d: PlanDrawing) => d.entities.flatMap((e) => (e.kind === 'polyline' && e.closed && e.width ? [e.points] : []));
const span = (values: readonly number[]) => [Math.min(...values), Math.max(...values)] as const;
const nameTexts = (d: PlanDrawing) => d.entities.flatMap((e) => (e.kind === 'text' && e.layer === PLAN_UNFOLDING_LAYER.text && /^(Duvar \d+|Bölme \d+, [AB] yüzü)$/.test(e.text) ? [e] : []));

describe('the order', () => {
  it.each([
    [[0, 3], 4, [3, 0]], [[0, 1], 4, [0, 1]], [[0, 2], 4, [0, 2]], [[0, 1, 2, 3], 4, [0, 1, 2, 3]], [[1, 2, 3], 4, [1, 2, 3]], [[0, 1, 3], 4, [3, 0, 1]],
    // Two gaps of one wall: the row begins after the one where the smaller number begins. With an unequal pair, after the longer.
    [[0, 2, 3], 5, [0, 2, 3]], [[0, 1, 3], 5, [0, 1, 3]], [[0, 1, 4], 6, [4, 0, 1]], [[1, 6], 8, [6, 1]], [[1, 4], 8, [1, 4]], [[2], 4, [2]],
  ] as [number[], number, number[]][])('walls %j of %d: %j', (walls, count, expected) => {
    expect(unfoldingOrder(walls, count)).toEqual(expected);
    expect(unfoldingOrder([...walls].reverse(), count)).toEqual(expected);
  });
  it('the faces come last, as they are given', () => {
    expect(unfoldingOrder([A, 0, B, 3], 4)).toEqual([3, 0, A, B]);
    expect(unfoldingOrder([A, B], 4)).toEqual([A, B]);
  });
  it('one wall ends where the next one begins, also in a room that is stored clockwise', () => {
    for (const ring of [[[0, 0], [4, 0], [4, 3], [0, 3]], [[0, 3], [4, 3], [4, 0], [0, 0]]] as Vec2[][]) {
      const input = unfoldingInput(roomOf(ring), free()), walls = wallsOf(ensureCounterClockwise(input.room.floorPolygon));
      const drawing = wallUnfoldings(input, [0, 3], { name: 'x' }), names = nameTexts(drawing).map((t) => Number(t.text.slice(6)) - 1);
      expect(names).toEqual([3, 0]);
      expect(walls[names[0]!]!.end).toEqual(walls[names[1]!]!.start);
      expect(drawing.entities.flatMap((e) => (e.kind === 'text' && /[←→]/.test(e.text) ? [e.text] : []))).toEqual(['Duvar 1 →', '← Duvar 4']);
    }
  });
});

it('a wall of length 0 is not in the list, the others keep their numbers, and all of them can be drawn', () => {
  for (const ring of [[[0, 0], [4, 0], [4, 0], [4, 3], [0, 3]], [[0, 3], [4, 3], [4, 0], [4, 0], [0, 0]]] as Vec2[][]) {
    const input = unfoldingInput(roomOf(ring), free()), list = unfoldingWalls(input.room, input.scene), empty = wallsOf(ensureCounterClockwise(input.room.floorPolygon)).findIndex((w) => w.length === 0);
    expect(list.map((w) => w.number)).toEqual([1, 2, 3, 4, 5].filter((n) => n !== empty + 1));
    expect(list.every((w) => w.name === `Duvar ${w.number}` && w.wall === w.number - 1)).toBe(true);
    expect(nameTexts(wallUnfoldings(input, allWalls(input), { name: 'x' }))).toHaveLength(4);
    expect(pageNames(pagesOf(input, allWalls(input))).flat()).toHaveLength(4);
  }
});

describe('one row', () => {
  const input = unfoldingKitchen(), drawing = wallUnfoldings(input, [0, 3], { name: 'dolaplı duvarlar' });
  it('has the walls on one floor line, the first at x = 0, at least 10 mm apart on paper', () => {
    const [first, second] = outlines(drawing) as [PlanPoint[], PlanPoint[]];
    expect(outlines(drawing)).toHaveLength(2);
    expect([span(first.map((p) => p[0])), span(first.map((p) => p[1]))]).toEqual([[0, 3000], [-2600, 0]]);
    expect(span(second.map((p) => p[1]))).toEqual([-2600, 0]);
    expect(span(second.map((p) => p[0]))[1] - span(second.map((p) => p[0]))[0]).toBeCloseTo(3600, 6);
  });
  it('has the names at one height, under the lowest dimension of all its walls', () => {
    const walls = [0, 1, 2, 3], below = walls.map((w) => unfoldingChains(unfoldingView(input, w)).below.length), all = wallUnfoldings(input, walls, { name: 'x' });
    expect(new Set(below).size).toBeGreaterThan(1);
    const names = nameTexts(all).map((t) => t.at[1]), lowest = Math.max(...all.entities.flatMap((e) => (e.kind === 'dimension' ? [e.a[1] + e.offset, e.b[1] + e.offset] : [])));
    expect(names).toHaveLength(4);
    expect(new Set(names).size).toBe(1);
    expect(names[0]).toBeGreaterThan(lowest);
    // The wall with one row of dimensions would have its name higher by itself.
    expect(nameTexts(wallUnfoldings(input, [2], { name: 'x' }))[0]!.at[1]).toBeLessThan(names[0]!);
    for (const sheet of pagesOf(input, walls, { scale: 20 }).sheets.concat(pagesOf(input, walls).sheets)) {
      const at = namesOn(sheet).map((n) => Math.round(n.at[1] * 100));
      expect(at.length).toBeGreaterThan(0);
      expect(new Set(at).size).toBe(1);
    }
  });
  it('is the two sheets of today, moved: every line of each wall is there again', () => {
    const single = (wall: UnfoldingWall) => wallUnfolding(input, wall).entities.filter((e) => e.kind === 'line' && (e.layer === PLAN_UNFOLDING_LAYER.module || e.layer === PLAN_UNFOLDING_LAYER.wall));
    const x = outlines(drawing).map((o) => Math.min(...o.map((p) => p[0])));
    const key = (e: PlanEntity, dx: number) => (e.kind === 'line' ? [e.a[0] + dx, e.a[1], e.b[0] + dx, e.b[1]].map((v) => Math.round(v * 10)).join() : '');
    const there = new Set(drawing.entities.map((e) => key(e, 0)));
    for (const [i, wall] of ([3, 0] as const).entries()) for (const e of single(wall)) expect(there.has(key(e, x[i]!)), key(e, x[i]!)).toBe(true);
    expect(drawing.entities.filter((e) => e.kind === 'dimension')).toHaveLength(([3, 0] as const).reduce((n, w) => n + wallUnfolding(input, w).entities.filter((e) => e.kind === 'dimension').length, 0));
  });
  it('names each wall at its left end, at one height, with its neighbours of the file', () => {
    const names = nameTexts(drawing), x = outlines(drawing).map((o) => Math.min(...o.map((p) => p[0])));
    expect(names.map((n) => [n.text, n.height])).toEqual([['Duvar 4', 175], ['Duvar 1', 175]]);
    expect(names.map((n) => n.at[0])).toEqual(x);
    expect(names[0]!.at[1]).toBe(names[1]!.at[1]);
    expect(drawing.notes.join(' ').replace(/\s+/g, ' ')).toContain('Duvar adının yanındaki ok, o uçtaki komşu duvarı gösterir.');
    // The opposite walls are no neighbours, and nothing is said about arrows.
    const apart = wallUnfoldings(input, [0, 2], { name: 'x' });
    expect(apart.entities.some((e) => e.kind === 'text' && /[←→]/.test(e.text))).toBe(false);
    expect(apart.notes.join(' ')).not.toContain('Duvar adının');
  });
  it('a raised floor stands above the common floor line', () => {
    const raised = SMALL_ROOMS.raisedFloor().input, all = outlines(wallUnfoldings(raised, allWalls(raised), { name: 'x' }));
    expect(all.map((o) => Math.max(...o.map((p) => p[1])))).toEqual([0, -150, 0, 0]);
    expect(Math.min(...all[0]!.filter((p) => p[1] > -1000).map((p) => p[1]))).toBe(-150);
  });
  it('10 mm on paper from the outermost line or text of one wall to that of the next, in a row and between two rows', () => {
    const at = drawing.entities.findIndex((e) => e.kind === 'text' && e.text === 'Duvar 4'), end = drawing.entities.findIndex((e) => e.kind === 'text' && e.text === 'Duvar 1' && e.height === 175);
    const x = (list: readonly PlanEntity[]) => span(list.flatMap(pointsOf).map((p) => p[0]));
    expect(x(drawing.entities.slice(at + 2, end))[0] - x(drawing.entities.slice(0, at))[1]).toBeCloseTo(500, 6);
    // In a page of two rows the lower one leaves room for the wall that reaches highest, here the second of them.
    const tall = unfoldingInput(rectRoom(6, 5, { openings: [opening('o', 3, 'WINDOW', 1, 1, 1, 1)] }), free()), sheet = pagesOf(tall, allWalls(tall)).sheets[0]!, names = namesOn(sheet), rows = [...new Set(names.map((n) => n.at[1]))].sort((a, b) => a - b);
    expect(names.map((n) => rows.indexOf(n.at[1]))).toEqual([0, 0, 1, 1]);
    const ys = sheet.items.flatMap((i) => (!/^[AI]-/.test(i.layer ?? '') ? [] : i.kind === 'path' ? i.d.match(/-?[\d.]+ -?[\d.]+/g)!.map((p) => Number(p.split(' ')[1])) : planTextBox({ at: i.at, size: i.size, text: i.text, anchor: i.anchor, rotation: i.rotation ?? 0 }).map((p) => p[1])));
    expect(Math.min(...ys.filter((y) => y > rows[0]! + 2)) - (rows[0]! + 3.5 * PLAN_TEXT_DESCENDER)).toBeCloseTo(10, 1);
  });
  it('explains the marks and lists the products of every wall, not only of the first', () => {
    // Wall 2 shows the side of the tall unit, without a door.
    const d = wallUnfoldings(input, [1, 3], { name: 'x' }), notes = d.notes.join(' ');
    expect(nameTexts(d).map((t) => t.text)).toEqual(['Duvar 2', 'Duvar 4']);
    expect(notes).toContain('Kesikli çizgiler modül kapağının');
    expect(d.entities.some((e) => e.kind === 'text' && e.text === 'menteşe')).toBe(true);
    expect(d.furnitureLegend.map((r) => r.name)).toEqual(expect.arrayContaining(['Buzdolabı boy', 'Yan panel']));
  });
  it('has its title, one legend and one header', () => {
    expect(drawing.title).toBe('Duvar açınımı – Mutfak, dolaplı duvarlar');
    const texts = drawing.entities.flatMap((e) => (e.kind === 'text' ? [e.text] : []));
    expect(texts.filter((t) => t === 'MOBİLYA LEJANDI')).toHaveLength(1);
    expect(texts.filter((t) => t === drawing.title)).toHaveLength(1);
    expect(drawing.entities.every((e) => drawing.layers.some((l) => l.name === e.layer))).toBe(true);
  });
  it('a wall shorter than its name has room for it, and no arrows', () => {
    // 30 cm between two walls: its name stands under it, not under the next.
    const jog = SMALL_ROOMS.jog().input, d = wallUnfoldings(jog, allWalls(jog), { name: 'x' }), boxes = d.entities.flatMap((e) => (e.kind === 'text' && e.layer === PLAN_UNFOLDING_LAYER.text ? [{ text: e.text, box: planTextBox({ at: e.at, size: e.height, text: e.text, anchor: e.align === 'center' ? 'middle' : 'start', rotation: 0 }) }] : []));
    const row = boxes.filter((b) => /Duvar \d/.test(b.text)).map((b) => span(b.box.map((p) => p[0]))).sort((p, q) => p[0] - q[0]);
    row.slice(1).forEach((r, i) => expect(r[0]).toBeGreaterThan(row[i]![1]));
    expect(nameTexts(d)).toHaveLength(6);
  });
});

/** Walls of the given lengths (m) round a room with teeth, so that there are many of them. */
function manyWalls(teeth: number, width: number, depth: number, items = true): WallUnfoldingInput {
  const ring: Vec2[] = [[0, 0], [2 * teeth * width, 0]];
  for (let i = 2 * teeth - 1; i >= 0; i--) { const z = i % 2 ? 4 : 4 + depth; ring.push([(i + 1) * width, z], [i * width, z]); }
  const clean = ring.filter((p, i) => { const q = ring[(i + ring.length - 1) % ring.length]!; return p[0] !== q[0] || p[1] !== q[1]; });
  const members = Array.from({ length: items ? Math.floor((2 * teeth * width) / 0.6) : 0 }, (_, i) => lineMember(`m${i}`, 'r', i * 0.6, i % 3 ? 'base' : 'drawer'));
  return unfoldingInput(roomOf(clean), sceneOf(members, items ? [run('r', 'w0')] : []));
}

describe('scale and pages', () => {
  it('the L kitchen: one page at 1/50 by itself, two at 1/20, both at 1/100 on one', () => {
    const input = unfoldingKitchen(), sum = (options: Partial<UnfoldingPagesOptions>) => { const r = pagesOf(input, [0, 3], options); return [r.scale, pageNames(r)]; };
    expect(sum({})).toEqual([50, [['Duvar 4', 'Duvar 1']]]);
    expect(sum({ scale: 20 })).toEqual([20, [['Duvar 4'], ['Duvar 1']]]);
    expect(sum({ scale: 100 })).toEqual([100, [['Duvar 4', 'Duvar 1']]]);
  });
  it('two short walls go on one page at 1/20', () => {
    const r = pagesOf(unfoldingInput(rectRoom(1.2, 1, { ceilingHeight: 2.4 }), free()), [0, 1]);
    expect([r.scale, pageNames(r)]).toEqual([20, [['Duvar 1', 'Duvar 2']]]);
  });
  it('all walls of a room of 4 × 3 m: one page in two rows, each row on one line', () => {
    const { input } = SMALL_ROOMS.door(), r = pagesOf(input, allWalls(input)), names = namesOn(r.sheets[0]!), rows = [...new Set(names.map((n) => Math.round(n.at[1] * 100)))];
    expect([r.scale, r.sheets.length, names.map((n) => n.name)]).toEqual([50, 1, ['Duvar 1', 'Duvar 2', 'Duvar 3', 'Duvar 4']]);
    expect(rows).toHaveLength(2);
    expect(rows[1]!).toBeGreaterThan(rows[0]! + 5000);
  });
  it('narrower rows where the notes need the place beside them', () => {
    const names = namesOn(pagesOf(everything(), [0, 1, 2]).sheets[0]!);
    expect(names.map((n) => n.name)).toEqual(['Duvar 1', 'Duvar 2', 'Duvar 3']);
    expect(new Set(names.map((n) => n.at[0])).size).toBe(1);
  });
  it('several pages at 1/50 come before one at 1/100', () => {
    const input = unfoldingInput(rectRoom(12, 10), free()), r = pagesOf(input, allWalls(input));
    expect([r.scale, pageNames(r)]).toEqual([50, [['Duvar 1', 'Duvar 2'], ['Duvar 3', 'Duvar 4']]]);
    expect(pagesOf(input, allWalls(input), { scale: 100 }).sheets).toHaveLength(1);
  });
  it('no text of a page lies on another', () => {
    const teeth = manyWalls(3, 1.5, 0.8), door = SMALL_ROOMS.door().input;
    for (const [input, walls, scale] of [[unfoldingKitchen(), [0, 3], 'auto'], [door, allWalls(door), 'auto'], [teeth, allWalls(teeth), 50], [teeth, allWalls(teeth), 100]] as const) for (const sheet of pagesOf(input, walls, { scale }).sheets) {
      const boxes = sheet.items.flatMap((i) => (i.kind === 'text' ? [{ text: i.text, box: planTextBox({ at: i.at, size: i.size, text: i.text, anchor: i.anchor, rotation: i.rotation ?? 0 }) }] : []));
      expect(boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => polygonsOverlapArea(a.box, b.box) > 1e-3).map((b) => [a.text, b.text]))).toEqual([]);
    }
  });
  it('a wall too long for 1/50 takes all to 1/100, and one too long for that refuses the file by its number', () => {
    const long = unfoldingInput(rectRoom(20, 3), free()), r = pagesOf(long, [0, 1]);
    expect(r.scale).toBe(100);
    const options = { name: 'x', paper: 'A3', fields: FIELDS } as const;
    expect(unfoldingPages(long, [1, 0], { ...options, scale: 50 })).toMatchObject({ ok: false, part: 'plan', wall: 0 });
    expect(unfoldingPages(unfoldingInput(rectRoom(3, 40), free()), [0, 1], { ...options, scale: 'auto' })).toMatchObject({ ok: false, part: 'plan', wall: 1 });
    // The kitchen's legend and notes do not fit on A4; the first wall of the order is named.
    expect(unfoldingPages(unfoldingKitchen(), [0, 3], { ...options, paper: 'A4', scale: 'auto' })).toMatchObject({ ok: false, part: 'blocks', wall: 3 });
    expect(unfoldingPages(partition(), [A, B], { ...options, paper: 'A4', scale: 20 })).toMatchObject({ ok: false, wall: A });
  });
  it('every page has its number, the same title, and says that there are others; one page does not', () => {
    const two = pagesOf(unfoldingKitchen(), [0, 3], { scale: 20, name: 'dolaplı duvarlar' }), note = /Numaralar bütün sayfalarda aynıdır/, joined = (s: PlanSheet) => textsOn(s).join(' ');
    expect(two.sheets.map((s) => textsOn(s).filter((t) => /^\d\/\d$/.test(t)))).toEqual([['1/2'], ['2/2']]);
    for (const s of two.sheets) { expect(textsOn(s)).toContain('Duvar açınımı – Mutfak, dolaplı duvarlar'); expect(joined(s)).toMatch(note); }
    const one = pagesOf(unfoldingKitchen(), [0, 3]);
    expect(textsOn(one.sheets[0]!)).toContain('1/1');
    expect(joined(one.sheets[0]!)).not.toMatch(note);
    expect(joined(one.sheets[0]!)).not.toContain('bu sayfada');
  });
  it('opening marks at 1/20 on every page with doors, at 1/50 on none', () => {
    const marks = (s: PlanSheet) => s.items.filter((i) => i.layer === PLAN_UNFOLDING_LAYER.opening).length;
    expect(pagesOf(unfoldingKitchen(), [0, 3], { scale: 20 }).sheets.map((s) => marks(s) > 5)).toEqual([true, true]);
    expect(pagesOf(unfoldingKitchen(), [0, 3], { scale: 50 }).sheets.map(marks)).toEqual([0]);
  });
  it('the two faces of an interior wall', () => {
    const r = pagesOf(partition(), [A, B]);
    expect([r.scale, pageNames(r)]).toEqual([50, [['Bölme 1, A yüzü', 'Bölme 1, B yüzü']]]);
  });
});

describe('in random rooms', () => {
  const input = (seed: number): WallUnfoldingInput => {
    const r = rng(seed), size = () => 1.2 + Math.round(r() * 40) / 10;
    if (seed % 3 === 0) return manyWalls(1 + (seed % 4), 1 + Math.round(r() * 15) / 10, 0.3 + Math.round(r() * 10) / 10, r() < 0.5);
    const room: RoomDocument = rectRoom(size(), size(), { ceilingHeight: 2.4 + Math.round(r() * 8) / 10, openings: r() < 0.5 ? [opening('o', 0, 'WINDOW', 0.2, 0.7, 1, 1)] : [] });
    return unfoldingInput(room, free(placed('sofa', 'chair', 0.5, 0.3), placed('table', 'table', 0.8, 0.8)));
  };
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))('%d: no wall is lost, doubled or out of order, and the walls of a page do not touch', (seed) => {
    const room = input(seed), r = rng(seed + 100), all = allWalls(room), some = all.filter(() => r() < 0.7), walls = some.length < 2 ? all : some;
    const nameOf = new Map(unfoldingWalls(room.room, room.scene).map((w) => [JSON.stringify(w.wall), w.name])), order = unfoldingOrder(walls, room.room.floorPolygon.length).map((w) => nameOf.get(JSON.stringify(w)));
    for (const scale of ['auto', 20, 50, 100] as const) {
      const result = unfoldingPages(room, walls, { name: 'x', paper: 'A3', scale, fields: FIELDS });
      if (!result.ok) { expect(walls).toContainEqual(result.wall); continue; }
      expect(pageNames(result).flat()).toEqual(order);
      for (const sheet of result.sheets) {
        // The outline of a wall is the only broad line of its layer.
        const boxes = sheet.items.flatMap((i) => (i.kind === 'path' && i.layer === PLAN_UNFOLDING_LAYER.wall && i.d.endsWith('Z') && Math.abs((i.stroke?.width ?? 0) - 0.5) < 1e-9 ? [i.d.match(/-?[\d.]+ -?[\d.]+/g)!.map((p) => p.split(' ').map(Number))] : []))
          .map((ps) => ({ x: span(ps.map((p) => p[0]!)), y: span(ps.map((p) => p[1]!)) }));
        expect(boxes).toHaveLength(namesOn(sheet).length);
        boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(a.x[1] + 10 <= b.x[0] || b.x[1] + 10 <= a.x[0] || a.y[1] + 10 <= b.y[0] || b.y[1] + 10 <= a.y[0]).toBe(true)));
      }
    }
  });
});

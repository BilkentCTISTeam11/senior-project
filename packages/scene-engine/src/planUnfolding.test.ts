import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { opening, partition, placed, SMALL_ROOMS, unfoldingInput, unfoldingKitchen, type SmallRoom } from './__fixtures__/unfoldingKitchen';
import { polygonsOverlapArea } from './geometry';
import { formatLength } from './length';
import { dimensionGeometry, planTextBox } from './planAnnotation';
import type { PlanDrawing, PlanEntity, PlanPoint } from './planDrawing';
import { planDrawingToDxf } from './planDxf';
import { planSheet } from './planSheet';
import { PLAN_UNFOLDING_LAYER, wallUnfolding, type WallUnfoldingOptions } from './planUnfolding';
import { unfoldingChains, type UnfoldingChain } from './planUnfoldingChains';

import { lineMember } from './runs/parts.testkit';
import { faced, rectRoom, roomOf, run, rng, sceneOf } from './runs/runs.testkit';
import { unfoldingView, type UnfoldingView, type UnfoldingWall, type WallUnfoldingInput } from './wallUnfolding';

/** PRO-V2-13 §9. The numbers are written by hand from the sizes of the fixture, in cm, metres or millimetres as the sheet has them. */
const cm = (c: UnfoldingChain | undefined): string => (c?.parts ?? []).map((p) => formatLength(p.to - p.from, 'cm', 'tr')).join(' ');
const chainsOf = (view: UnfoldingView) => { const c = unfoldingChains(view); return { below: c.below.map(cm), above: c.above.map(cm), left: c.left.map(cm), right: c.right.map(cm) }; };
const small = (name: SmallRoom, options: WallUnfoldingOptions = {}) => { const { input, wall } = SMALL_ROOMS[name](); return { input, wall, view: unfoldingView(input, wall), drawing: wallUnfolding(input, wall, options) }; };
const textsOf = (d: PlanDrawing, layer?: string): string[] => d.entities.flatMap((e) => (e.kind === 'text' && (!layer || e.layer === layer) ? [e.text] : []));
const notesOf = (name: SmallRoom): string[] => small(name, { sheet: true }).drawing.notes;
type Segment = [PlanPoint, PlanPoint];
const segments = (d: PlanDrawing, ...layers: string[]): Segment[] => d.entities.flatMap((e): Segment[] => {
  if (!layers.includes(e.layer)) return [];
  if (e.kind === 'line') return [[e.a, e.b]];
  if (e.kind !== 'polyline') return [];
  return e.points.slice(e.closed ? 0 : 1).map((p, i) => (e.closed ? [p, e.points[(i + 1) % e.points.length]!] : [e.points[i]!, p]));
});
const L = PLAN_UNFOLDING_LAYER;
/** Whether the line from a to b is drawn, in one piece or several. */
function isDrawn(d: PlanDrawing, a: PlanPoint, b: PlanPoint, ...layers: string[]): boolean {
  const flat = Math.abs(a[1] - b[1]) < 0.5, i = flat ? 0 : 1, j = flat ? 1 : 0;
  const spans = segments(d, ...layers).filter(([p, q]) => Math.abs(p[j] - a[j]) < 0.5 && Math.abs(q[j] - a[j]) < 0.5).map(([p, q]) => [Math.min(p[i], q[i]), Math.max(p[i], q[i])] as const).sort((x, y) => x[0] - y[0]);
  let at = Math.min(a[i], b[i]);
  for (const [from, to] of spans) if (from <= at + 0.5) at = Math.max(at, to);
  return at >= Math.max(a[i], b[i]) - 0.5;
}
const CASES: [string, () => { input: WallUnfoldingInput; wall: UnfoldingWall }][] = [
  ['kitchen wall 1', () => ({ input: unfoldingKitchen(), wall: 0 })], ['kitchen wall 2', () => ({ input: unfoldingKitchen(), wall: 3 })],
  ...(Object.keys(SMALL_ROOMS) as SmallRoom[]).map((n) => [n, SMALL_ROOMS[n]] as [string, () => { input: WallUnfoldingInput; wall: UnfoldingWall }]),
];

describe('the test kitchen: the acceptance', () => {
  const input = unfoldingKitchen();
  it('wall 1: the module widths, the openings and the heights', () => {
    expect(chainsOf(unfoldingView(input, 0))).toEqual({
      below: ['90 60 80 60 10 60', '360'], above: ['60 90 80 60 10 60', '150 80 130'], left: ['10 72 4 59 72 43'], right: ['10 207 43'],
    });
  });
  it('wall 2: the corner module with its other leg, the end panel with its decimal', () => {
    expect(chainsOf(unfoldingView(input, 3))).toEqual({ below: ['68,2 1,8 60 80 90', '300'], above: ['100 80 60 60'], left: ['10 72 4 59 72 43'], right: [] });
  });
  it('the texts of the sheet: every dimension, the window, the levels', () => {
    for (const annotationScale of [1, 2] as const) {
      const d = wallUnfolding(input, 0, { annotationScale });
      const dims = d.entities.flatMap((e) => (e.kind === 'dimension' ? [e.text] : e.kind === 'text' && e.layer === 'A-DIMS--T-' ? [e.text] : [])).sort();
      expect(dims).toEqual('90 60 80 60 10 60 360 60 90 80 60 10 60 150 80 130 10 72 4 59 72 43 10 207 43'.split(' ').sort());
      expect(textsOf(d, L.text).join(' ')).toMatch(/Pencere 80\/100\/105/);
      expect(textsOf(d, 'A-LEVL--T-').map((t) => t.split(' ')[0])).toEqual(expect.arrayContaining(['±0,00', '+0,86', '+1,05', '+1,45', '+2,05', '+2,17', '+2,60']));
    }
  });
  it('the unit can be passed in', () => {
    const d = wallUnfolding(input, 3, { unit: 'mm' });
    expect(d.entities.flatMap((e) => (e.kind === 'text' && e.layer === 'A-DIMS--T-' ? [e.text] : []))).toContain('18');
    expect(textsOf(wallUnfolding(input, 0, { unit: 'mm' }), L.text).join(' ')).toContain('800/1000/1050');
  });
  it('built in: the washer and the fridge have a legend row, the oven its box', () => {
    const d = wallUnfolding(input, 0, { sheet: true });
    const names = d.furnitureLegend.map((r) => r.name);
    expect(names.filter((n) => n.startsWith('Ankastre '))).toEqual(['Ankastre Bulaşık makinesi', 'Ankastre Buzdolabı', 'Ankastre fırın 60']);
    expect(d.notes.join(' ')).not.toMatch(/Tamamen kapalı/);
    // The oven: 230 + (60 − 59.5)/2 cm from the corner, from 22.5 to 82 cm.
    for (const [a, b] of [[[2302.5, -225], [2897.5, -225]], [[2302.5, -225], [2302.5, -820]]] as Segment[]) expect(isDrawn(d, a, b, 'I-FURN--E-', L.module)).toBe(true);
    expect(names).toContain('Fırın altı');
  });
  it('worktop and plinth run through to the corner on both walls, once', () => {
    const one = wallUnfolding(input, 0), two = wallUnfolding(input, 3);
    for (const y of [-820, -860]) {
      expect(isDrawn(one, [0, y], [3000, y], L.module)).toBe(true);
      expect(isDrawn(two, [682, y], [3000, y], L.module)).toBe(true);
    }
    expect(isDrawn(one, [0, -100], [3000, -100], L.module)).toBe(true);
    expect(isDrawn(two, [700, -100], [3000, -100], L.module)).toBe(true);
    // No joint inside the strip of the worktop.
    for (const d of [one, two]) expect(segments(d, L.module).filter(([a, b]) => a[0] === b[0] && Math.min(a[1], b[1]) < -825 && Math.max(a[1], b[1]) > -855 && a[0] > 700 && a[0] < 2990)).toEqual([]);
  });
  it('what stands elsewhere is counted by where it stands', () => {
    const notes = wallUnfolding(input, 0, { sheet: true }).notes;
    expect(notes).toContain('Başka duvarda, çizilmedi: 6 ürün.');
    expect(notes).toContain('Odada duvardan uzak, çizilmedi: 1 ürün.');
    // The sink and the hob without a depth stand on this wall; the vases stand on a module of the other one and on the table.
    expect(notes).toContain('Ürün üstünde duran, çizilmeyen: 2 ürün.');
    expect(notes).toContain('Tezgâha ne kadar gömüldüğü belli olmayan evye ve ocak, çizilmedi: 2.');
    expect(wallUnfolding(input, 3, { sheet: true }).notes).toContain('Ürün üstünde duran, çizilmeyen: 4 ürün.');
  });
});

describe('orientation', () => {
  /** An L-shaped room without any symmetry; its wall 4 goes from (1, 4) to (1, 1.5): seen from inside, z falls to the right. */
  const room = roomOf([[0, 0], [5, 0], [5, 4], [1, 4], [1, 1.5], [0, 1.5]] as Vec2[], { openings: [opening('w', 3, 'WINDOW', 0.4, 0.7, 1, 1.1)] });
  const drawing = wallUnfolding(unfoldingInput(room, sceneOf([placed('w', 'wardrobe', 1.3, 2.3, { rotationY: Math.PI / 2 })], [])), 3);
  it('the start of the wall is on the left and up is up', () => {
    // The window from 0.4 to 1.1 m; the wardrobe (1.20 m wide, its middle at z = 2.3) from 4 − 2.9 = 1.1 to 2.3 m.
    for (const [a, b] of [[[400, -1100], [400, -2100]], [[1100, -1100], [1100, -2100]], [[400, -2100], [1100, -2100]]] as Segment[]) expect(isDrawn(drawing, a, b, L.wall, 'I-FURN--E-')).toBe(true);
    for (const [a, b] of [[[2300, 0], [2300, -2100]], [[1100, -2100], [2300, -2100]]] as Segment[]) expect(isDrawn(drawing, a, b, 'I-FURN--E-')).toBe(true);
    expect(isDrawn(drawing, [200, 0], [200, -2100], 'I-FURN--E-')).toBe(false);
  });
  it('the DXF has heights upwards', () => {
    const dxf = planDrawingToDxf(drawing);
    expect(dxf).toContain('2300');
    const ys = [...dxf.matchAll(/\n *20\r?\n(-?[\d.]+)/g)].map((m) => Number(m[1]));
    expect(ys.filter((y) => Math.abs(y - 2100) < 0.01).length).toBeGreaterThan(0);
    expect(ys.filter((y) => Math.abs(y + 2100) < 0.01)).toEqual([]);
  });
});

describe('small rooms', () => {
  it('a slanted wall is seen straight on', () => {
    const { view, drawing } = small('slanted');
    expect(view.length).toBeCloseTo(5, 6);
    expect(isDrawn(drawing, [1000, -900], [2200, -900], L.wall)).toBe(true);
    // The chair stands 3 m along the wall, parallel to it, 45 cm wide.
    expect(view.subjects.find((s) => s.id === 'chair')!.u.map((v) => Math.round(v * 1000))).toEqual([2775, 3225]);
  });
  it('a window and a door: their edges, and the door without a line at the floor', () => {
    const { view, drawing } = small('door');
    expect(chainsOf(view).above).toEqual(['30 90 80 140 60']);
    expect(textsOf(drawing, L.text).join(' ')).toContain('Kapı 90/210');
    expect(textsOf(drawing, 'A-LEVL--T-').map((t) => t.split(' ')[0])).toEqual(expect.arrayContaining(['+2,10', '+0,90']));
  });
  it('a sloped ceiling: a slanted line with both heights', () => {
    const { drawing } = small('slopedCeiling');
    const outline = drawing.entities.find((e) => e.kind === 'polyline' && e.width) as Extract<PlanEntity, { kind: 'polyline' }>;
    expect(outline.points.map((p) => p.map(Math.round))).toEqual([[0, 0], [4000, 0], [4000, -2100], [1000, -2700], [0, -2700]]);
    expect(textsOf(drawing, 'A-LEVL--T-').filter((t) => t.includes('tavan'))).toEqual(['+2,10 tavan, sağ', '+2,70 tavan, sol']);
  });
  it('a dropped ceiling lowers the line, and the rest over a unit goes to the ceiling above it', () => {
    const { view, drawing } = small('droppedCeiling');
    const outline = drawing.entities.find((e) => e.kind === 'polyline' && e.width) as Extract<PlanEntity, { kind: 'polyline' }>;
    expect(outline.points.map((p) => p.map(Math.round))).toEqual([[0, 0], [4000, 0], [4000, -2400], [3000, -2400], [3000, -2700], [0, -2700]]);
    expect(chainsOf(view)).toMatchObject({ below: ['60 60 280', '400'], left: ['10 72 4 184'], right: ['10 207 53'] });
  });
  it('a raised floor is a step of the line and the first part of the chain', () => {
    const { view, drawing } = small('raisedFloor');
    expect(isDrawn(drawing, [1200, 0], [1200, -150], L.wall)).toBe(true);
    expect(isDrawn(drawing, [1200, -150], [3600, -150], L.wall)).toBe(true);
    expect(chainsOf(view)).toMatchObject({ below: ['60 60 60 60 120', '360'], left: ['10 72 4 174', '15 10 72 4 159'] });
    expect(textsOf(drawing, 'A-LEVL--T-').map((t) => t.split(' ')[0])).toEqual(expect.arrayContaining(['+0,15', '+0,86', '+1,01']));
  });
  it('a column at the wall is drawn, one further away is in a note', () => {
    const { drawing } = small('columns');
    expect(isDrawn(drawing, [800, 0], [800, -2700], L.wall)).toBe(true);
    expect(isDrawn(drawing, [2800, -1000], [2800, -2700], L.wall)).toBe(false);
    expect(notesOf('columns')).toContain('Duvardan uzak kolon ve iç duvar, çizilmedi: 1.');
  });
  it('an interior wall that meets the wall, and a hanging one below the ceiling', () => {
    const { drawing } = small('interiorWalls');
    expect(isDrawn(drawing, [1450, 0], [1450, -2700], L.wall)).toBe(true);
    expect(isDrawn(drawing, [2950, -2300], [3050, -2300], L.wall)).toBe(true);
    expect(isDrawn(drawing, [2950, 0], [2950, -2300], L.wall)).toBe(false);
  });
  it('a jog: the wall ends there, and a note names how it goes on', () => {
    const { view } = small('jog');
    expect(view.length).toBe(2);
    expect(notesOf('jog').join(' ')).toContain('Duvar sağ uçta 30 cm geride sürüyor (Duvar 3)');
    expect(chainsOf(view).below).toEqual(['60 140', '200']);
  });
  it('a straight wall in two pieces: a note at the end where it goes on in line', () => {
    const { view, input } = small('splitWall');
    expect(view.jogs).toEqual([{ side: 'right', offset: 0, wallIndex: 1 }]);
    expect(notesOf('splitWall')).toContain('Duvar sağ uçta aynı hizada sürüyor (Duvar 2).');
    expect(unfoldingView(input, 1).jogs).toEqual([{ side: 'left', offset: 0, wallIndex: 0 }]);
    expect(unfoldingView(input, 2).jogs).toEqual([]);
  });
  it('an interior wall in front of the wall: its door is in a note, unless the wall is seen end on', () => {
    expect(notesOf('wallInFront')).toContain('Duvarın önündeki iç duvarın açıklığı çizilmedi: kapı.');
    const { input } = SMALL_ROOMS.interiorWalls(), room = { ...input.room, structureOpenings: [{ id: 'd', structureId: 'wall', type: 'DOOR' as const, offset: 0.2, width: 0.8, height: 2, sillHeight: 0, swing: 'NONE' as const }] };
    expect(wallUnfolding({ ...input, room }, 0, { sheet: true }).notes.join(' ')).not.toContain('iç duvarın açıklığı');
  });
  it('a cornice runs over the corner unit on both walls, with a level mark at its top', () => {
    const { input } = SMALL_ROOMS.cornice();
    // The wall units hang from 1.45 to 2.17 m. On wall 3 the corner unit is at the right end, seen from the side.
    for (const [wall, from, to] of [[3, 1200, 3000], [0, 0, 1200]] as const) {
      const d = wallUnfolding(input, wall, { sheet: true });
      for (const y of [-2170, -2230]) expect(isDrawn(d, [from, y], [to, y], L.module), `wall ${wall} at ${y}`).toBe(true);
      expect(textsOf(d, 'A-LEVL--T-')).toEqual(['±0,00 zemin', '+1,45 üst dolap altı', '+2,17 üst dolap üstü', '+2,23 dolap kornişi üstü', '+2,70 tavan']);
    }
  });
  it('9 cm from the wall is at the wall, 11 cm is not', () => {
    const { view } = small('nearAndFar');
    expect(view.subjects.map((s) => s.id)).toEqual(['near']);
    expect(notesOf('nearAndFar')).toContain('Odada duvardan uzak, çizilmedi: 1 ürün.');
  });
  it('a turned product has its seen width and a note', () => {
    const { view, drawing } = small('turned');
    // 45°: (0.45 + 0.5)/√2 = 0.672 m; the side of the sofa: 0.90 m.
    expect(view.subjects.map((s) => [s.id, Math.round((s.u[1] - s.u[0]) * 1000)])).toEqual([['chair', 672], ['side', 900]]);
    expect(drawing.furnitureLegend.map((r) => r.size)).toEqual(['200×90×80', '45×50×85']);
    expect(notesOf('turned')).toContain('Dönük duran ürün, görünen genişliğiyle çizildi: 1, 2.');
  });
  it('an off-platform product has its box, number and legend row', () => {
    const { drawing } = small('external');
    expect(isDrawn(drawing, [1250, -1100], [2750, -1100], 'I-FURN--E-')).toBe(true);
    expect(drawing.furnitureLegend).toEqual([{ number: 1, name: 'Kendi büfem', vendor: 'Başka mağaza', size: '150×50×110', count: 1 }]);
  });
  it('scanned furniture: what stays is dashed with an M; hidden and replaced ones are no note', () => {
    const { drawing } = small('scanned');
    const dashed = drawing.entities.filter((e) => (e.kind === 'line' || e.kind === 'polyline') && e.dashed);
    expect(dashed.length).toBeGreaterThan(0);
    expect(dashed.every((e) => (e.kind === 'line' ? [e.a, e.b] : []).every((p) => p[0] >= 399 && p[0] <= 1201))).toBe(true);
    expect(textsOf(drawing, 'I-FURN--T-').filter((t) => t === 'M')).toHaveLength(1);
    expect(notesOf('scanned')).toContain('Duvardan uzak mevcut eşya, çizilmedi: 1.');
  });
  it('a wardrobe hides half of the window; nothing behind it is drawn, and it is named', () => {
    const { drawing } = small('wardrobe');
    expect(isDrawn(drawing, [1800, -2100], [2400, -2100], L.wall)).toBe(true);
    expect(segments(drawing, L.wall).some(([a, b]) => Math.max(a[0], b[0]) > 650 && Math.min(a[0], b[0]) < 1750 && Math.abs(a[1] + 900) < 1)).toBe(false);
    const notes = notesOf('wardrobe').join('\n');
    expect(notes).toContain('Tamamen kapalı kaldığı için görünmeyen ürün: Vazo.');
    expect(notes).toContain('Perde ve korniş çizilmedi: 1.');
    expect(notes).toContain('Tavan armatürü çizilmedi: 1.');
  });
  it('a run laid out from the right end: the gaps to both ends of the wall, 1,8 and 3', () => {
    expect(chainsOf(small('fixedEnd').view).below).toEqual(['60,2 120 3 90 1,8 25', '300']);
  });
  it('two runs on one wall, a linked corner, a corner that is not square', () => {
    expect(chainsOf(small('twoRuns').view).below).toEqual(['60 280 60', '400']);
    expect(chainsOf(small('linkedCorner').view).below).toEqual(['60 2 60 60 118', '300']);
    const { view } = small('slantedCorner');
    expect(view.subjects.find((s) => s.id === 'n')).toMatchObject({ outlineOnly: true });
    expect(notesOf('slantedCorner').join(' ')).toContain('Dik olmayan köşedeki modül yalnız dış hattıyla ve görünen genişliğiyle çizildi');
  });
  it('wall units of two heights: two columns, no height left out', () => {
    // Units of one run hang with their tops at one height: 145 + 90 = 235, the lower one from 235 − 72 = 163.
    expect(chainsOf(small('twoHeights').view)).toMatchObject({ above: ['60 60 180'], left: ['10 72 4 77 72 25', '145 90 25'] });
  });
  it('a module that cannot be built: its box, its width, its height and a note', () => {
    const { view, drawing } = small('notBuilt');
    expect(chainsOf(view)).toMatchObject({ below: ['60 59,7 180,3', '300'], left: ['10 72 4 184'] });
    expect(isDrawn(drawing, [1197, 0], [1197, -860], L.module)).toBe(true);
    expect(notesOf('notBuilt').join(' ')).toContain('Parçaları hesaplanamayan modül yalnız dış hattıyla çizildi');
  });
  it('lining, recess with shelves, niche, finish border and joinery', () => {
    const { drawing } = small('zones');
    for (const [a, b] of [
      [[500, -2200], [2000, -2200]], [[800, -1000], [1600, -1000]], [[2500, -1600], [3200, -1600]], [[3500, -1000], [3500, -2000]], [[4500, -800], [5500, -800]], [[4500, -300], [5500, -300]],
    ] as Segment[]) expect(isDrawn(drawing, a, b, L.wall)).toBe(true);
    // Two shelves of 2.5 cm between 1.00 and 1.90 m: their middles at 1.30 and 1.60 m.
    for (const y of [1287.5, 1312.5, 1587.5, 1612.5]) expect(isDrawn(drawing, [800, -y], [1600, -y], L.wall)).toBe(true);
    const notes = notesOf('zones').join('\n');
    expect(notes).toContain('Tasarımda olup uygulanamayan, çizilmeyen: 1 duvar alanı.');
    expect(notes).toContain('Işık hattı ve gizli LED çizilmedi.');
    expect(notes).toContain('Duvar paneli yalnız dış hattıyla çizildi');
  });
});

/** The boxes of all texts, those of the dimensions and of the header and legend with them. */
const textBoxes = (d: PlanDrawing): { text: string; ring: Vec2[] }[] => d.entities.flatMap((e) =>
  e.kind === 'dimension' ? [{ text: e.text, ring: planTextBox(dimensionGeometry(e).text) }]
  : e.kind === 'text' ? [{ text: e.text, ring: planTextBox({ at: e.at, size: e.height, text: e.text, anchor: e.align === 'center' ? 'middle' : 'start', rotation: e.rotation ?? 0 }) }] : []);
function overlapsOfTexts(d: PlanDrawing): string[] {
  const boxes = textBoxes(d), out: string[] = [];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => { if (polygonsOverlapArea(a.ring, b.ring) > 1) out.push(`${a.text} / ${b.text}`); }));
  return out;
}
/** Sizes that stand side by side with less than nine tenths of a text height between them, so that they read like one number. */
function runTogether(d: PlanDrawing): string[] {
  const texts = d.entities.flatMap((e) => ((e.kind === 'dimension' || e.kind === 'text') && e.layer === 'A-DIMS--T-' ? textBoxes({ ...d, entities: [e] }).map((t) => ({ ...t, x: [0, 1].map((i) => [Math.min(...t.ring.map((p) => p[i]!)), Math.max(...t.ring.map((p) => p[i]!))] as const), height: e.height })) : []));
  const upright = (t: (typeof texts)[number]) => Math.abs(t.ring[0]![0] - t.ring[1]![0]) < 0.5;
  return texts.flatMap((a, i) => texts.slice(i + 1).flatMap((b) => {
    const along = upright(a) ? 1 : 0, across = 1 - along, gap = (k: number) => Math.max(a.x[k]![0], b.x[k]![0]) - Math.min(a.x[k]![1], b.x[k]![1]);
    return upright(a) === upright(b) && gap(across) < -0.5 * a.height && gap(along) < 0.9 * a.height ? [`${a.text} ${b.text}`] : [];
  }));
}
const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
/** Pairs of lines of the wall that lie on each other. */
function drawnTwice(d: PlanDrawing): Segment[] {
  const list = segments(d, L.wall, L.module, 'I-FURN--E-');
  return list.filter(([a, b], i) => list.slice(i + 1).some(([p, q]) => ([0, 1] as const).some((j) => {
    const k = j === 0 ? 1 : 0;
    return near(a[j], b[j]) && near(p[j], a[j]) && near(q[j], a[j]) && Math.min(Math.max(a[k], b[k]), Math.max(p[k], q[k])) - Math.max(Math.min(a[k], b[k]), Math.min(p[k], q[k])) > 1;
  })));
}
/** Sizes and levels that an outline of the wall or of a thing on it runs through. */
function struckOut(d: PlanDrawing): string[] {
  const lines = segments(d, L.wall, L.module, 'I-FURN--E-');
  const texts = d.entities.flatMap((e) => ((e.kind === 'dimension' || e.kind === 'text') && (e.layer === 'A-DIMS--T-' || e.layer === 'A-LEVL--T-') ? textBoxes({ ...d, entities: [e] }) : []));
  return texts.filter(({ ring }) => {
    const [x0, x1, y0, y1] = [Math.min(...ring.map((p) => p[0])) + 1, Math.max(...ring.map((p) => p[0])) - 1, Math.min(...ring.map((p) => p[1])) + 1, Math.max(...ring.map((p) => p[1])) - 1];
    return lines.some(([a, b]) => Array.from({ length: 401 }, (_, i) => i / 400).some((t) => { const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t; return x > x0 && x < x1 && y > y0 && y < y1; }));
  }).map((t) => t.text);
}
/** Numbers and names of openings that the outline of the wall runs through. */
function onTheOutline(d: PlanDrawing): string[] {
  const outline = d.entities.filter((e) => e.kind === 'polyline' && e.layer === L.wall && e.width);
  expect(outline).toHaveLength(1);
  const texts = d.entities.filter((e) => e.kind === 'text' && (e.layer === L.text || e.layer === 'I-FURN--T-')).map((e) => ({ ...e, layer: 'A-DIMS--T-' }) as PlanEntity);
  return struckOut({ ...d, entities: [...outline, ...texts] });
}
/** Pairs of leaders of the labels that cross. */
function crossedLeaders(d: PlanDrawing): Segment[][] {
  const list = segments(d, L.text, 'I-FURN--T-'), side = (u: Vec2, v: Vec2, w: Vec2) => ((v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0])) / Math.hypot(v[0] - u[0], v[1] - u[1]);
  // One that begins on the other touches it; rounding must not make a crossing of that.
  const apart = (d: number, e: number) => d * e < 0 && Math.min(Math.abs(d), Math.abs(e)) > 0.01;
  return list.flatMap(([a, b], i) => list.slice(i + 1).filter(([p, q]) => apart(side(p, q, a), side(p, q, b)) && apart(side(a, b, p), side(a, b, q))).map((o) => [[a, b], o] as Segment[]));
}

function checkAll(input: WallUnfoldingInput, wall: UnfoldingWall): void {
  const view = unfoldingView(input, wall), chains = unfoldingChains(view);
  const first = chains.below[0];
  if (first) {
    expect(first.parts[0]!.from).toBe(0);
    expect(first.parts.at(-1)!.to).toBeCloseTo(view.length, 9);
    first.parts.slice(1).forEach((p, i) => expect(p.from).toBe(first.parts[i]!.to));
  }
  // Every module has its width in a row and its top in a column.
  for (const s of view.subjects.filter((x) => x.module)) {
    const rows = s.module!.place === 'WALL' ? chains.above : chains.below;
    expect(rows.some((c) => c.parts.some((p) => near(p.from * 1000, s.u[0] * 1000) && near(p.to * 1000, s.u[1] * 1000))), `${s.id} width`).toBe(true);
    const columns = s.module!.place === 'TALL' ? chains.right : chains.left;
    expect(columns.some((c) => c.parts.some((p) => near(p.to * 1000, s.y[1] * 1000)) && c.parts.some((p) => near(p.from * 1000, s.y[0] * 1000))), `${s.id} height`).toBe(true);
  }
  for (const annotationScale of [0.4, 1, 2] as const) for (const sheet of [false, true]) {
    const d = wallUnfolding(input, wall, { annotationScale, sheet });
    expect(overlapsOfTexts(d)).toEqual([]);
    expect(drawnTwice(d)).toEqual([]);
    expect(struckOut(d)).toEqual([]);
    expect(runTogether(d)).toEqual([]);
    if (sheet) { expect(onTheOutline(d)).toEqual([]); expect(crossedLeaders(d)).toEqual([]); }
    expect(textBoxes(d).filter((t) => t.text.trim() === '')).toEqual([]);
    const written = d.entities.flatMap((e) => (e.kind === 'dimension' ? [e.text] : e.kind === 'text' && e.layer === 'A-DIMS--T-' ? [e.text] : [])).sort();
    expect(written).toEqual([...chains.below, ...chains.above, ...chains.left, ...chains.right].flatMap((c) => c.parts.map((p) => formatLength(p.to - p.from, 'cm', 'tr'))).sort());
    expect(d.entities.every((e) => d.layers.some((l) => l.name === e.layer))).toBe(true);
  }
  expect(JSON.stringify(view)).not.toMatch(/null,null/);
}

describe('in every fixture', () => {
  it.each(CASES)('%s: the first row adds up to the wall, all sizes are written, no text on another, no line twice', (_name, make) => {
    const { input, wall } = make();
    checkAll(input, wall);
  });
  it('the DXF has no empty text', () => {
    for (const [, make] of CASES) {
      const { input, wall } = make(), lines = planDrawingToDxf(wallUnfolding(input, wall)).split('\n');
      let type = '', texts = 0;
      for (let i = 0; i + 1 < lines.length; i += 2) {
        const [code, value] = [lines[i]!.trim(), lines[i + 1]!.trim()];
        if (code === '0') type = value;
        if (code === '1' && type === 'TEXT') { texts += 1; expect(value).not.toBe(''); }
      }
      expect(texts).toBeGreaterThan(3);
    }
  });
  it('both kitchen walls fit on A3 at 1/20 and at 1/50 with legend and notes', () => {
    for (const wall of [0, 3]) for (const scale of [20, 50] as const) {
      const r = planSheet(wallUnfolding(unfoldingKitchen(), wall, { sheet: true, annotationScale: scale === 20 ? 0.4 : 1 }), { paper: 'A3', scale, fields: { project: 'P', client: '', sheetName: 'S', date: '', drawnBy: '', revision: '', pageNo: 1, pageCount: 1 } });
      expect(r.ok).toBe(true);
    }
  });
  it('the texts of the sheet are as large at 1/20 as at 1/50, and the scale bar is as long', () => {
    const sheetOf = (scale: 20 | 50) => { const r = planSheet(wallUnfolding(unfoldingKitchen(), 0, { sheet: true, annotationScale: scale === 20 ? 0.4 : 1 }), { paper: 'A3', scale, fields: { project: 'P', client: '', sheetName: 'S', date: '', drawnBy: '', revision: '', pageNo: 1, pageCount: 1 } }); if (!r.ok) throw new Error('refused'); return r.sheet; };
    const sizes = (scale: 20 | 50, layer: string) => [...new Set(sheetOf(scale).items.flatMap((i) => (i.kind === 'text' && i.layer === layer ? [Math.round(i.size * 100) / 100] : [])))];
    for (const layer of ['A-DIMS--T-', 'A-LEVL--T-', 'I-FURN--T-', 'A-ELEV--T-']) expect([layer, sizes(20, layer)]).toEqual([layer, sizes(50, layer)]);
    const bar = (scale: 20 | 50) => sheetOf(scale).items.flatMap((i) => (i.kind === 'text' && i.layer === 'SHEET-SCALE' ? [{ text: i.text, x: i.at[0] }] : [])).slice(1);
    expect(bar(20).map((t) => t.text)).toEqual(['0', '1', '2 m']);
    expect(bar(20)[2]!.x - bar(20)[0]!.x).toBeCloseTo(100, 6);
    expect(bar(50)[5]!.x - bar(50)[0]!.x).toBeCloseTo(100, 6);
  });
  it('a wall unit of the next wall that reaches past the end, in a corner that is not square: every place on the sheet is a number', () => {
    const t = (144 * Math.PI) / 180, room = roomOf([[4 * Math.cos(t), 4 * Math.sin(t)], [0, 0], [4, 0], [4, 4]] as Vec2[]), wallRun = { kind: 'WALL' } as const;
    const input = unfoldingInput(room, sceneOf([lineMember('a', 'q', 0.9, 'wall'), lineMember('n', 'p', 0, 'wall')], [run('q', 'w1', wallRun), run('p', 'w0', { ...wallRun, fixedEnd: 'END' })]));
    // The outline of the unit is wider than the wall there, and its width stands in the row over the wall.
    expect(Math.min(...unfoldingView(input, 1).subjects.map((s) => s.u[0]))).toBeLessThan(-0.1);
    for (const wall of [0, 1]) for (const sheet of [false, true]) expect(JSON.stringify(wallUnfolding(input, wall, { sheet }).entities)).not.toContain('null');
  });
  it('the same at the right end: the mirrored corner, and a module that is longer than its face', () => {
    const t = (144 * Math.PI) / 180, room = roomOf([[0, 4], [0, 0], [4, 0], [4 - 4 * Math.cos(t), 4 * Math.sin(t)]] as Vec2[]), wallRun = { kind: 'WALL' } as const;
    const corner = unfoldingInput(room, sceneOf([lineMember('a', 'q', 0.9, 'wall'), lineMember('n', 'p', 0, 'wall')], [run('q', 'w1', { ...wallRun, fixedEnd: 'END' }), run('p', 'w2', wallRun)]));
    const plain = partition(), face = { structureId: 'part', side: 'A' } as const;
    const long = unfoldingInput(plain.room, faced(plain.room, sceneOf([lineMember('a', 'a', 2.6, 'wall', { size: { width: 0.8 } })], [run('a', 'x', { ...wallRun, wall: face })])));
    for (const [input, wall, length] of [[corner, 1, 4], [long, face, 3]] as const) {
      expect(Math.max(...unfoldingView(input, wall).subjects.map((s) => s.u[1]))).toBeGreaterThan(length + 0.1);
      for (const sheet of [false, true]) expect(JSON.stringify(wallUnfolding(input, wall, { sheet }).entities)).not.toContain('null');
    }
  });
  it('the same input gives the same drawing', () => {
    expect(wallUnfolding(unfoldingKitchen(), 0)).toEqual(wallUnfolding(unfoldingKitchen(), 0));
  });
});

describe('random walls', () => {
  /** A wall of 2.4 to 6 m at any angle with runs from both ends, single modules between them, wall units and a free product. */
  function randomWall(seed: number): { input: WallUnfoldingInput; wall: UnfoldingWall } {
    const r = rng(seed), pick = <T,>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
    const length = 2.4 + Math.round(r() * 36) / 10, turn = Math.floor(r() * 24) * (Math.PI / 12);
    const at = (x: number, z: number): Vec2 => [x * Math.cos(turn) - z * Math.sin(turn), x * Math.sin(turn) + z * Math.cos(turn)];
    const room: RoomDocument = roomOf([at(0, 0), at(length, 0), at(length, 3.2), at(0, 3.2)], { ceilingHeight: 2.5 + Math.round(r() * 5) / 10 });
    room.openings = r() < 0.6 ? [opening('o', 0, 'WINDOW', 0.3 + r() * (length - 1.5), 0.6 + Math.round(r() * 6) / 10, 0.9, 1)] : [];
    const items = [], half = length / 2;
    for (const id of ['r', 's', 'u'] as const) {
      let t = Math.round(r() * 40) / 100;
      for (let i = 0; i < 7; i++) {
        const [product, width] = id === 'u' ? (['wall', pick([0.3, 0.45, 0.6, 0.8])] as const) : pick([['base', 0.6], ['base', 0.45], ['base', 0.8], ['filler', 0.03], ['filler', 0.05], ['endPanel', 0.018], ['tall', 0.6], ['base', 0.597]] as const);
        if (t + width > (id === 'u' ? length : half) - 0.01) break;
        items.push(lineMember(`${id}${i}`, id, t, product, { size: { width, ...(id === 'u' ? { height: pick([0.54, 0.72, 0.9]) } : {}) } }));
        t += width + (r() < 0.3 ? Math.round(r() * 30) / 100 : 0);
      }
    }
    const [x, z] = at(half, 0.05 + r() * 0.12 + 0.45);
    items.push(placed('sofa', 'sofa', x, z, { rotationY: -turn }));
    return { wall: 0, input: unfoldingInput(room, sceneOf(items, [run('r', 'w0'), run('s', 'w0', { fixedEnd: 'END' }), run('u', 'w0', { kind: 'WALL' })])) };
  }
  it.each(Array.from({ length: 60 }, (_, i) => i + 1))('seed %i', (seed) => {
    const { input, wall } = randomWall(seed);
    checkAll(input, wall);
  });
  /**
   * An L kitchen with a corner unit below and above and very many narrow parts, whose texts do not fit over the wall and reach past its ends. Doors,
   * windows, a cornice and wall units of other heights put many level marks near the ceiling, which move each other up to these texts.
   */
  function randomKitchen(seed: number): WallUnfoldingInput {
    const r = rng(seed), pick = <T,>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!, sizes = () => 1.6 + Math.round(r() * 14) / 10;
    const lengths = [sizes(), sizes()] as const, items = [lineMember('corner', 'q', 0, 'cornerL')], upper = r() < 0.8, wide = r() * 0.3, cornice = r() < 0.5 ? { cornice: { height: 0.06, finish: 'white-matt' as const } } : {};
    if (upper) items.push(lineMember('upper', 'qu', 0, 'wallCorner'));
    for (const [id, length, start] of [['q', lengths[0], 0.9], ['p', lengths[1], 0.9], ['qu', lengths[0], 0.6], ['pu', lengths[1], 0.6]] as const) {
      const above = id.length === 2;
      if (above && !upper) continue;
      for (let i = 0, t: number = start; i < 24; i++) {
        const [product, width] = r() < wide ? ([above ? 'wall' : 'base', pick([0.3, 0.6])] as const) : above ? (['wallFiller', pick([0.03, 0.05, 0.09])] as const) : pick([['filler', 0.03], ['filler', 0.05], ['filler', 0.09], ['endPanel', 0.018]] as const);
        if (t + width > length) break;
        items.push(lineMember(`${id}${i}`, id, t, product, { size: { width, ...(product === 'wall' ? { height: pick([0.54, 0.72]) } : {}) } }));
        t += width;
      }
    }
    const room = rectRoom(lengths[0], lengths[1], { ceilingHeight: 2.3 + Math.round(r() * 4) / 10 });
    room.openings = [0, 3].flatMap((wall) => [
      ...(r() < 0.7 ? [opening(`window${wall}`, wall, 'WINDOW', 0.1, 0.6, 1 + Math.round(r() * 20) / 100, 1)] : []), ...(r() < 0.7 ? [opening(`door${wall}`, wall, 'DOOR', 0.8, 0.7, 2 + Math.round(r() * 20) / 100)] : []),
    ]);
    return unfoldingInput(room, sceneOf(items, [
      run('q', 'w0', { corners: { start: 'p' } }), run('p', 'w3', { fixedEnd: 'END', corners: { end: 'q' } }),
      ...(upper ? [run('qu', 'w0', { kind: 'WALL' as const, corners: { start: 'pu' }, ...cornice }), run('pu', 'w3', { kind: 'WALL' as const, fixedEnd: 'END' as const, corners: { end: 'qu' }, ...cornice })] : []),
    ]));
  }
  // So many texts take seconds; before the levels gave way to them, more than half of these ten had one text on another.
  it.each(Array.from({ length: 10 }, (_, i) => i + 1))('L kitchen %i', { timeout: 60_000 }, (seed) => {
    const input = randomKitchen(seed);
    for (const wall of [0, 3]) checkAll(input, wall);
  });
  it('a room given with a rectangle and the same room turned give the same sheet', () => {
    const items = (turn: number) => [lineMember('a', 'r', 0.3, 'base'), placed('sofa', 'sofa', ...(((x, z) => [x * Math.cos(turn) - z * Math.sin(turn), x * Math.sin(turn) + z * Math.cos(turn)]) as (x: number, z: number) => [number, number])(3, 0.5), { rotationY: -turn })];
    const turned = (turn: number) => { const c = Math.cos(turn), s = Math.sin(turn); return roomOf(rectRoom(5, 3).floorPolygon.map(([x, z]) => [x * c - z * s, x * s + z * c] as Vec2)); };
    const of = (turn: number) => wallUnfolding(unfoldingInput(turned(turn), sceneOf(items(turn), [run('r', 'w0')])), 0).entities.map((e) => JSON.stringify(e, (_k, v: unknown) => (typeof v === 'number' ? Math.round(v) + 0 : v)));
    expect(of(0.7)).toEqual(of(0));
  });
});

import type { PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { opening, placed, SMALL_ROOMS, unfoldingInput, unfoldingKitchen, type SmallRoom } from './__fixtures__/unfoldingKitchen';
import { polygonsOverlapArea } from './geometry';
import { dimensionGeometry, planTextBox } from './planAnnotation';
import type { PlanDrawing, PlanPoint } from './planDrawing';
import { PLAN_SHEET, planSheet } from './planSheet';
import { PLAN_UNFOLDING_LAYER, wallUnfolding, type WallUnfoldingOptions } from './planUnfolding';
import { CATALOG, lineMember } from './runs/parts.testkit';
import { rectRoom, run, sceneOf } from './runs/runs.testkit';
import { storageCatalog, storageDims, storageMember } from './storage/storageRuns.testkit';
import { unfoldingView, type UnfoldingWall, type WallUnfoldingInput } from './wallUnfolding';

/** PRO-V2-13 §13.2: the opening marks. Millimetres of the drawing: x from the start of the wall, y the height, negative. */
const DOOR = PLAN_UNFOLDING_LAYER.opening;
const SMALL: WallUnfoldingOptions = { sheet: true, annotationScale: 0.4 };
const draw = (input: WallUnfoldingInput, wall = 0, options = SMALL) => wallUnfolding(input, wall, options);
type Line = [PlanPoint, PlanPoint];
const lines = (d: PlanDrawing): Line[] => d.entities.flatMap((e): Line[] => (e.kind === 'line' && e.layer === DOOR ? [[e.a, e.b]] : []));
const marks = (d: PlanDrawing): string[] => d.entities.flatMap((e) => (e.kind === 'text' && e.layer === DOOR ? [e.text] : []));
const has = (d: PlanDrawing, a: PlanPoint, b: PlanPoint): boolean => lines(d).some(([p, q]) => [[p, q], [q, p]].some(([x, y]) => Math.hypot(x![0] - a[0], x![1] - a[1]) < 1 && Math.hypot(y![0] - b[0], y![1] - b[1]) < 1));
const oneRun = (...items: PlacedItem[]) => unfoldingInput(rectRoom(4, 3), sceneOf(items, [run('r', 'w0')]));
const STORAGE = new Map([...CATALOG, ...storageCatalog()]);
/** A wardrobe on its own with its back to the wall. */
const wardrobe = (productId: string, extra: Parameters<typeof storageMember>[5], size: Parameters<typeof storageMember>[4], more: PlacedItem[] = []) => {
  const { runId: _r, runOffset: _o, ...item } = storageMember('w', 'x', 0, productId, size, extra);
  const { width, depth } = item.config!;
  return unfoldingInput(rectRoom(4, 3), sceneOf([{ ...item, position: { x: 1 + width / 2, y: 0, z: depth / 2 } }, ...more], []), { templates: STORAGE, dims: new Map([...unfoldingKitchen().dims, ...storageDims]) });
};

describe('the marks', () => {
  /** The front of a 60 cm base unit: 1.5 mm inside its sides, from 101.5 to 818.5 mm. */
  const [low, high, middle] = [-101.5, -818.5, -460];
  it('a side hinge: from the corners of the opening edge to the middle of the hinge edge', () => {
    const left = draw(oneRun(lineMember('a', 'r', 0.5)));
    expect(lines(left)).toHaveLength(2);
    for (const y of [low, high]) expect(has(left, [1098.5, y], [501.5, middle])).toBe(true);
    const right = draw(oneRun(lineMember('a', 'r', 0.5, 'base', { options: { hinge: 'R' } })));
    for (const y of [low, high]) expect(has(right, [501.5, y], [1098.5, middle])).toBe(true);
    expect(left.entities.filter((e) => e.layer === DOOR).every((e) => e.kind === 'line' && e.dashed)).toBe(true);
  });
  it('the dishwasher: to the middle of the lower edge', () => {
    const d = draw(oneRun(lineMember('a', 'r', 0.5, 'dishwasher')));
    expect(lines(d)).toHaveLength(2);
    for (const x of [501.5, 1098.5]) expect(has(d, [x, high], [800, low])).toBe(true);
  });
  it('drawers have none, and then the drawing has neither the layer nor the key', () => {
    const d = draw(oneRun(lineMember('a', 'r', 0.5, 'drawer')));
    expect(lines(d)).toEqual([]);
    expect([d.layers.some((l) => l.name === DOOR), d.openingKey]).toEqual([false, undefined]);
  });
  it('a glass door is one front', () => expect(lines(draw(oneRun(lineMember('a', 'r', 0.5, 'wall', { options: { glass: true } }))))).toHaveLength(2));
  it('the upper door of the tall oven unit has a question mark, on the door and on no other text', () => {
    const d = draw(oneRun(lineMember('a', 'r', 0.5, 'tallOven')));
    expect([lines(d), marks(d)]).toEqual([[], ['?']]);
    // The door is over the niche of the oven, up to 2.17 m; the number of the module stands in its middle, the mark well under it.
    const [mark, number] = [DOOR, 'I-FURN--T-'].map((layer) => d.entities.flatMap((e) => (e.kind === 'text' && e.layer === layer ? [e.at] : []))[0]!);
    expect([mark![0], number![0]]).toEqual([expect.closeTo(800, 6), expect.closeTo(800, 6)]);
    expect(mark![1] - number![1]).toBeGreaterThan(100);
    expect(mark![1]).toBeLessThan(-1400);
  });
  it('a corner unit has the mark of one leaf on each of its walls', () => {
    const input = unfoldingKitchen(), of = (wall: number, id: string) => unfoldingView(input, wall).fronts.filter((f) => f.id === id).map((f) => [f.key, f.opening]);
    expect(of(0, 'q-corner')).toEqual([['door-a', { kind: 'SIDE', side: 'L' }]]);
    expect(of(3, 'q-corner')).toEqual([['door-b', { kind: 'SIDE', side: 'L' }]]);
    // Wall 2 (index 3) is 3.00 m long and ends in the corner: the leaf ends at 3000 − 582 mm and is hinged at its outer end, 2100 mm.
    const [f] = unfoldingView(input, 3).fronts.filter((x) => x.id === 'q-corner');
    expect(f!.u[0]).toBeCloseTo(2.1015, 3);
    expect(f!.u[1]).toBeGreaterThan(2.38);
  });
  it('a module that is seen from the side has none', () => expect(unfoldingView(SMALL_ROOMS.linkedCorner().input, 0).fronts.map((f) => f.id)).toEqual(['a', 'b']));
  it('sliding panels: arrows in the lower quarter of each', () => {
    const d = draw(wardrobe('sliding', { options: { panels: 2 } }, { width: 1.7, height: 2.4, depth: 0.62 }));
    expect(marks(d)).toEqual([]);
    // A shaft and two strokes of the head for each panel, all on it.
    expect(lines(d)).toHaveLength(6);
    for (const [a, b] of lines(d)) for (const p of [a, b]) { expect(p[1]).toBeLessThan(-80); expect(p[1]).toBeGreaterThan(-680); expect(p[0]).toBeGreaterThan(1018); expect(p[0]).toBeLessThan(2682); }
    expect(d.notes.join('\n')).toContain('Ok: sürgülü panelin açıldığı yön.');
  });
  it('a wardrobe with the hinge on the right', () => {
    const d = draw(wardrobe('wardrobe', { interior: { bays: [{ hinge: 'R', zones: [{ kind: 'SHELVES', n: 4, front: 'DOOR' }] }] } }, { width: 0.5 }));
    expect(lines(d)).toHaveLength(2);
    expect(Math.max(...lines(d).flat().map((p) => p[0]))).toBeCloseTo(1498.5, 0);
    expect(lines(d).every(([a, b]) => Math.abs(Math.max(a[0], b[0]) - 1498.5) < 1 && lines(d)[0]!.some((p) => Math.abs(p[1] - (a[0] > b[0] ? a : b)[1]) < 1))).toBe(true);
  });
  it('a mark is cut where something stands in front of its door', () => {
    // A sofa 80 cm high in front of the lower part of a wardrobe door.
    const d = draw(wardrobe('wardrobe', { interior: { bays: [{ zones: [{ kind: 'SHELVES', n: 4, front: 'DOOR' }] }] } }, { width: 0.5 }, [placed('t', 'sofa', 1.25, 0.45)]));
    const view = lines(d);
    expect(view.length).toBeGreaterThan(0);
    expect(Math.max(...view.flat().map((p) => p[1]))).toBeCloseTo(-800, 0);
  });
});

describe('where they are drawn', () => {
  const kitchen = unfoldingKitchen();
  it('at 1/20 and in the DXF, not at 1/50 and 1/100', () => {
    expect(lines(draw(kitchen)).length).toBeGreaterThan(10);
    expect(lines(draw(kitchen, 0, {})).length).toBeGreaterThan(10);
    for (const annotationScale of [1, 2] as const) {
      const d = draw(kitchen, 0, { sheet: true, annotationScale });
      expect([lines(d), d.layers.some((l) => l.name === DOOR), d.openingKey]).toEqual([[], false, undefined]);
      expect(d.notes).toContain('Kulplar ve kapakların açılış yönleri gösterilmedi.');
    }
  });
  it('the notes say what the marks mean, and what has none', () => {
    const { notes } = draw(kitchen);
    expect(notes).toContain('Kulplar gösterilmedi.');
    expect(notes).toContain('Kesikli çizgiler modül kapağının menteşeli kenarında birleşir; ? : menteşe yönü belli değil. İşaretsiz modül yüzü çekmecedir ya da sabittir. Cihazların, hazır ürünlerin ve yalnız dış hattıyla çizilen modüllerin açılışı gösterilmedi.');
    expect(notes.join('\n')).not.toMatch(/açılış yönleri gösterilmedi|sürgülü/);
  });
  it('the key and the notes speak only of marks that are drawn', () => {
    const said = (input: WallUnfoldingInput) => { const d = draw(input), all = d.notes.join('\n'), dxf = draw(input, 0, {}); return { key: Boolean(d.openingKey), dxfKey: marks(dxf).includes('menteşe'), dashed: all.includes('Kesikli çizgiler'), unknown: all.includes('? : menteşe yönü belli değil.'), arrow: all.includes('Ok: '), rest: all.includes('İşaretsiz modül yüzü çekmecedir ya da sabittir. Cihazların') }; };
    const none = { key: false, dxfKey: false, dashed: false, unknown: false, arrow: false, rest: true };
    expect(said(oneRun(lineMember('a', 'r', 0.5, 'drawer')))).toEqual(none);
    expect(said(wardrobe('sliding', { options: { panels: 2 } }, { width: 1.7, height: 2.4, depth: 0.62 }))).toEqual({ ...none, arrow: true });
    expect(said(oneRun(lineMember('a', 'r', 0.5, 'tallOven')))).toEqual({ ...none, unknown: true });
    expect(said(oneRun(lineMember('a', 'r', 0.5)))).toEqual({ ...none, key: true, dxfKey: true, dashed: true, unknown: true });
  });
  it('scanned furniture is not taken for a mark', () => {
    const at = { id: 'c', category: 'cabinet', width: 0.8, depth: 0.5, height: 0.9, position: { x: 3, y: 0, z: 0.25 }, rotationY: 0, visible: true, userCorrected: false } as const;
    const input = unfoldingInput(rectRoom(4, 3, { capturedObjects: [at] }), sceneOf([lineMember('a', 'r', 0)], [run('r', 'w0')]));
    expect(draw(input).notes).toContain('M: taramadaki mevcut eşya; kesikli dış hattı kapak işareti değildir.');
    expect(draw(input, 0, { sheet: true }).notes).toContain('M: taramadaki mevcut eşya, kesikli çizgi.');
  });
  it('the key: a door hinged on the right, with the word at its right edge', () => {
    const key = draw(kitchen).openingKey!, word = key.find((e) => e.kind === 'text')!, dashed = key.filter((e) => e.kind === 'line');
    expect(word).toMatchObject({ text: 'menteşe', layer: DOOR });
    expect(dashed).toHaveLength(2);
    expect(dashed.every((e) => e.kind === 'line' && Math.max(e.a[0], e.b[0]) === 300)).toBe(true);
    expect((word as { at: PlanPoint }).at[0]).toBeGreaterThan(300);
    const dxf = draw(kitchen, 0, {});
    expect(marks(dxf)).toEqual(['menteşe']);
    expect(dxf.openingKey).toBeUndefined();
  });
});

describe('at 1/20', () => {
  it('a leader beside its object may be as long on paper as at 1/50, not as long on the wall', () => {
    const input = unfoldingInput(rectRoom(4, 3), sceneOf([placed('w1', 'wardrobe', 1, 0.3), placed('w2', 'wardrobe', 2.23, 0.3), lineMember('f', 'r', 1.6, 'filler', { size: { width: 0.03 } })], [run('r', 'w0')]));
    const label = (annotationScale: 0.4 | 1) => draw(input, 0, { sheet: true, annotationScale }).entities.flatMap((e) => (e.kind === 'text' && e.layer === 'I-FURN--T-' && e.text === '1' ? [e.at[1]] : []));
    // The slot opens at 2.10 m, 1.3 m over the filler: 26 mm on paper at 1/50, but 65 mm at 1/20. There the number goes into the row over the wall (2.60 m).
    expect(label(1)).toEqual([expect.closeTo(-2253, 0)]);
    expect(label(0.4)).toEqual([expect.closeTo(-2812, 0)]);
  });
  it('the kitchen walls need A3: 259 × 173 mm and 219 × 162 mm', () => {
    const need = (wall: number) => { const r = planSheet(draw(unfoldingKitchen(), wall), { paper: 'A4', scale: 20, fields: { project: '', client: '', sheetName: '', date: '', drawnBy: '', revision: '', pageNo: 1, pageCount: 1 } }); return r.ok ? null : [Math.round(r.need.w), Math.round(r.need.h)]; };
    expect([need(0), need(3)]).toEqual([[259, 173], [219, 162]]);
  });
  it('the key stands right of the level, over the scale bar, and on nothing', () => {
    const r = planSheet(draw(unfoldingKitchen()), { paper: 'A3', scale: 20, fields: { project: 'P', client: '', sheetName: 'S', date: '', drawnBy: '', revision: '', pageNo: 1, pageCount: 1 } });
    if (!r.ok) throw new Error('refused');
    const texts = r.sheet.items.flatMap((i) => (i.kind === 'text' ? [i] : [])), word = texts.find((t) => t.text === 'menteşe')!, scale = texts.find((t) => t.text === 'Ölçek 1/20')!;
    const box = (t: (typeof texts)[number]) => planTextBox({ at: t.at, size: t.size, text: t.text, anchor: t.anchor, rotation: t.rotation ?? 0 });
    expect(texts.filter((t) => t !== word && polygonsOverlapArea(box(t), box(word)) > 0.01)).toEqual([]);
    // The door of the key is 9 mm high and its word stands at its middle: 4.5 mm more to its foot, before the next text begins.
    expect(Math.min(...box(scale).map((p) => p[1])) - (word.at[1] - word.size / 2)).toBeGreaterThan(4.5);
    // Its top stays inside the frame like every other block.
    const ys = r.sheet.items.flatMap((i) => (i.kind === 'path' && i.layer === DOOR ? [...i.d.matchAll(/[ML] \S+ (\S+)/g)].map((m) => Number(m[1])) : [])).filter((y) => y < word.at[1] + 5);
    expect(Math.min(...ys)).toBeCloseTo(PLAN_SHEET.frameMargin + PLAN_SHEET.blockInset, 1);
  });
});

describe('the rest of the drawing', () => {
  const CASES: [string, () => { input: WallUnfoldingInput; wall: UnfoldingWall }][] = [
    ['kitchen wall 1', () => ({ input: unfoldingKitchen(), wall: 0 })], ['kitchen wall 2', () => ({ input: unfoldingKitchen(), wall: 3 })],
    ...(Object.keys(SMALL_ROOMS) as SmallRoom[]).map((n) => [n, SMALL_ROOMS[n]] as [string, () => { input: WallUnfoldingInput; wall: UnfoldingWall }]),
    ['tall oven', () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3, { openings: [opening('w', 0, 'WINDOW', 2, 1, 1, 1)] }), sceneOf([lineMember('a', 'r', 0.5, 'tallOven'), lineMember('b', 'r', 1.1, 'fridge')], [run('r', 'w0')])) })],
  ];
  it.each(CASES)('%s: the numbers do not move for the marks', (_name, make) => {
    const { input, wall } = make();
    const on = draw(input, wall), off = draw(input, wall, { ...SMALL, marks: false });
    expect(on.entities.filter((e) => e.layer !== DOOR)).toEqual(off.entities);
    // In the DXF only the block of the notes, which has more lines, may differ.
    const rest = (d: PlanDrawing) => d.entities.filter((e) => e.layer !== DOOR && e.kind !== 'mtext');
    const dxf = draw(input, wall, {}), plain = draw(input, wall, { marks: false });
    expect(rest(dxf)).toEqual(rest(plain));
    expect(dxf.layers.filter((l) => l.name !== DOOR)).toEqual(plain.layers);
  });
  it.each(CASES)('%s: no question mark on another text', (_name, make) => {
    const { input, wall } = make();
    for (const options of [SMALL, {}]) {
      const boxes = draw(input, wall, options).entities.flatMap((e) => (e.kind === 'dimension' ? [planTextBox(dimensionGeometry(e).text)] : e.kind === 'text' ? [planTextBox({ at: e.at, size: e.height, text: e.text, anchor: e.align === 'center' ? 'middle' : 'start', rotation: e.rotation ?? 0 })] : []));
      expect(boxes.some((a, i) => boxes.slice(i + 1).some((b) => polygonsOverlapArea(a, b) > 1))).toBe(false);
    }
  });
});

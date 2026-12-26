import type { SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { everything, on, partition, placed, SMALL_ROOMS, unfoldingInput, unfoldingKitchen, worktop, type SmallRoom } from './__fixtures__/unfoldingKitchen';
import { unfoldingNumbers } from './planUnfolding';
import { pageLeftOut, pageLeftOutNotes, UNFOLDING_LEFT_OUT, type UnfoldingLeftOutReason } from './planUnfoldingLeftOut';
import { unfoldingNotes, type UnfoldingFile } from './planUnfoldingNotes';
import { rectRoom, sceneOf } from './runs/runs.testkit';
import { unfoldingView, unfoldingWalls, type UnfoldingWall, type WallUnfoldingInput } from './wallUnfolding';

/** PRO-V2-13 §14.5: numbers, legend and notes of the walls of one page. */
const A: UnfoldingWall = { structureId: 'part', side: 'A' }, B: UnfoldingWall = { structureId: 'part', side: 'B' };
const viewsOf = (input: WallUnfoldingInput, walls: readonly UnfoldingWall[]) => walls.map((w) => unfoldingView(input, w));
const ofPage = (input: WallUnfoldingInput, walls: readonly UnfoldingWall[]) => viewsOf(input, walls).map((v) => ({ ...v, face: typeof v.wall !== 'number' }));
const allWalls = (input: WallUnfoldingInput): UnfoldingWall[] => unfoldingWalls(input.room, input.scene).map((w) => w.wall);
/** The ids of a page by reason. */
const idsOf = (input: WallUnfoldingInput, walls: readonly UnfoldingWall[]): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const l of pageLeftOut(ofPage(input, walls))) for (const [reason, list] of Object.entries(l)) out[reason] = [...new Set([...(out[reason] ?? []), ...list.map((x) => x.id)])].sort();
  return out;
};
const notesOf = (input: WallUnfoldingInput, walls: readonly UnfoldingWall[], file: Partial<UnfoldingFile> = {}, marks: Parameters<typeof unfoldingNotes>[4] = null): string[] => {
  const views = viewsOf(input, walls);
  return unfoldingNotes(input, views, unfoldingNumbers(input, views).numbers, 'cm', marks, { paged: false, neighbours: false, ...file });
};
const free = (...items: Parameters<typeof sceneOf>[0]) => sceneOf(items, []);

describe('what the walls of a page leave out', () => {
  const ROOMS: [string, () => WallUnfoldingInput][] = [['kitchen', unfoldingKitchen], ['everything', everything], ['partition', () => partition()], ...(Object.keys(SMALL_ROOMS) as SmallRoom[]).map((n) => [n, () => SMALL_ROOMS[n]().input] as [string, () => WallUnfoldingInput])];
  it.each(ROOMS)('%s: on every pair of walls and on all of them each item is shown, or has exactly one reason', (_name, make) => {
    const input = make(), all = allWalls(input), pages = [all, ...all.flatMap((a, i) => all.slice(i + 1).map((b) => [a, b]))];
    const views = new Map(all.map((w) => [w, unfoldingView(input, w)]));
    for (const page of pages) {
      const walls = page.map((w) => ({ ...views.get(w)!, face: typeof w !== 'number' })), left = pageLeftOut(walls), reasons = Object.keys(UNFOLDING_LEFT_OUT) as UnfoldingLeftOutReason[];
      const shown = new Set(walls.flatMap((v) => v.subjects.filter((s) => s.seen !== 'HIDDEN').map((s) => s.id)));
      for (const { id } of input.scene.items) {
        const found = reasons.filter((r) => left.some((l) => l[r]?.some((x) => x.id === `item:${id}`)));
        expect(found.length + (shown.has(id) ? 1 : 0), `${JSON.stringify(page)} ${id} ${found.join()}`).toBe(1);
      }
      for (const { id } of input.room.capturedObjects) expect(reasons.filter((r) => left.some((l) => l[r]?.some((x) => x.id === `scan:${id}`))).length + (walls.some((v) => v.existing.some((x) => x.id === id)) ? 1 : 0)).toBe(1);
    }
  });
  it('one that is drawn on another wall of the page is not left out, and the rest keeps its reason', () => {
    // The clock hangs on wall 2; the table and its vase are of no wall.
    const input = unfoldingKitchen();
    expect(idsOf(input, [3, 0])).toMatchObject({ OTHER_WALL: ['item:clock'], FREE: ['item:table'] });
    expect(idsOf(input, [3, 0, 1]).OTHER_WALL).toBeUndefined();
  });
  it('"on another wall" is not said of what has a reason at one of the walls', () => {
    // From wall 1 the sink stands on a product, from wall 4 as well: its depth is unknown at wall 1 only.
    const sink = worktop([on('s', 'bowl', 'bowl', 0.7)]);
    expect(unfoldingView(sink, 1).leftOut.ON_PRODUCT).toHaveLength(1);
    expect(idsOf(sink, [1, 0])).toEqual({ WORKTOP_DEPTH: ['item:bowl'] });
    const wardrobe = SMALL_ROOMS.wardrobe().input;
    expect(idsOf(wardrobe, [2, 0])).toEqual({ HIDDEN: ['item:behind'], CURTAIN: ['item:curtain'], CEILING_NEAR: ['item:lamp'] });
  });
  it('a stair, a lamp or a skirting at two walls is counted once', () => {
    const lamp = unfoldingInput(rectRoom(4, 3), free(placed('lamp', 'lamp', 0.16, 0.16)));
    expect(pageLeftOutNotes(ofPage(lamp, [3, 0]), false)).toEqual(['Tavan armatürü çizilmedi: 1.']);
    const skirting = { ...lamp, scene: { ...lamp.scene, items: [], baseboard: { height: 0.08, material: { key: 'baseboard/white' } } as unknown as SceneDocument['baseboard'] } };
    expect(pageLeftOutNotes(ofPage(skirting, allWalls(skirting)), false)).toEqual(['Süpürgelik çizilmedi.']);
  });
  it('an interior wall and its door are not missing when one of its faces is on the page', () => {
    // 5 cm in front of wall 1 and parallel to it.
    const input = SMALL_ROOMS.wallInFront().input, front: UnfoldingWall = { structureId: 'front', side: 'A' };
    expect(pageLeftOutNotes(ofPage(input, [0, 2]), false)).toEqual(['Duvar 1: önündeki iç duvarın açıklığı çizilmedi: kapı.']);
    expect(idsOf(input, [0, front])).toEqual({});
    expect(idsOf(input, [2, front])).toEqual({});
    expect(idsOf(input, [2, 1])).toEqual({ STRUCTURE_FAR: ['structure:front'] });
  });
});

describe('the notes of a page', () => {
  it('say what is away from all of its walls, in the words of the page', () => {
    const input = everything();
    const far = (walls: UnfoldingWall[], paged: boolean) => notesOf(input, walls, { paged }).filter((n) => /uzak|önünde olmayan|Başka duvarda|Ürün üstünde/.test(n));
    // Walls 1 and 3 have the box; the column is away from every wall.
    expect(far([0, 2], false)).toEqual([
      'Başka duvarda, çizilmedi: 1 ürün.', 'Odada duvardan uzak, çizilmedi: 1 ürün.', 'Ürün üstünde duran, çizilmeyen: 1 ürün.', 'Çizilen duvarlardan uzak mevcut eşya, çizilmedi: 1.', 'Çizilen duvarlardan uzak kolon ve iç duvar, çizilmedi: 1.',
    ]);
    expect(far([1, 0], true)).toEqual([
      'Odada duvardan uzak, bu sayfada çizilmedi: 1 ürün.', 'Ürün üstünde duran, bu sayfada çizilmeyen: 1 ürün.', 'Bu sayfadaki duvarlardan uzak mevcut eşya, bu sayfada çizilmedi: 1.',
      'Bu sayfadaki duvarlardan uzak kolon ve iç duvar, bu sayfada çizilmedi: 1.', 'Bu sayfadaki duvarlardan uzak sabit mobilya, bu sayfada çizilmedi: 1.',
    ]);
    expect(far([0], true)).toContain('Bu duvardan uzak mevcut eşya, bu sayfada çizilmedi: 1.');
  });
  it('with a face among the walls nothing is "away", only not in front of them', () => {
    const input = partition({}, { structures: [{ id: 'part', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 3, depth: 0.1, rotationY: 0 }, { id: 'c', kind: 'COLUMN', shape: 'RECT', x: 0.5, z: 1, width: 0.3, depth: 0.3, rotationY: 0 }] });
    expect(notesOf(input, [0, A])).toContain('Çizilen duvarların önünde olmayan kolon ve iç duvar, çizilmedi: 1.');
    expect(notesOf(input, [A, B], { paged: true })).toContain('Bu sayfadaki duvarların önünde olmayan kolon ve iç duvar, bu sayfada çizilmedi: 1.');
    expect(notesOf(input, [A], { paged: true })).toContain('Bu yüzün önünde olmayan kolon ve iç duvar, bu sayfada çizilmedi: 1.');
  });
  it('name the wall they are about', () => {
    const notes = notesOf(everything(), [0, 2]);
    expect(notes).toEqual(expect.arrayContaining(['Duvar 1: önünde merdiven var, çizilmedi.', 'Duvar 1: önündeki iç duvarın açıklığı çizilmedi: kapı.', 'Duvar 1: tamamen kapalı kaldığı için görünmeyen ürün: Vazo.', 'Duvar 1: tamamen kapalı kalan mevcut eşya: 1.']));
    const turned = SMALL_ROOMS.turned().input;
    expect(notesOf(turned, [0, 1]).filter((n) => n.includes('dönük'))).toEqual([expect.stringMatching(/^Duvar 1: dönük duran ürün, görünen genişliğiyle çizildi: \d, \d\.$/)]);
    const slanted = SMALL_ROOMS.slantedCorner().input;
    expect(notesOf(slanted, [0, 1]).some((n) => /^Duvar 2: dik olmayan köşedeki modül yalnız dış hattıyla/.test(n))).toBe(true);
    expect(notesOf(unfoldingKitchen(), [3, 0]).join(' ')).not.toMatch(/köşedeki modül|dönük/);
    const hidden = unfoldingInput(rectRoom(4, 3, { openings: [{ id: 'w', wallIndex: 0, type: 'WINDOW', offset: 1, width: 0.8, height: 1, sillHeight: 0.9, swing: 'NONE' }] }), free(placed('w', 'wardrobe', 1.4, 0.3)));
    expect(notesOf(hidden, [0, 2])).toContain('Duvar 1: tamamen kapalı kaldığı için görünmeyen açıklık: pencere 80/100.');
    const hanging = SMALL_ROOMS.hangingFace();
    expect(notesOf(hanging.input, [0, hanging.wall])).toContain('Bölme 1, B yüzü: tavandan sarkar; alt kenarının altı açıktır.');
  });
  it('a wall that goes on: "on another sheet" only when it is not on the page', () => {
    const { input } = SMALL_ROOMS.jog();
    expect(notesOf(input, [0, 1]).filter((n) => /^Duvar 1 .*sürüyor/.test(n))).toEqual(['Duvar 1 sağ uçta 30 cm geride sürüyor (Duvar 3); o parça ayrı paftadadır.']);
    expect(notesOf(input, [0, 2]).filter((n) => n.includes('sürüyor'))).toEqual(['Duvar 1 sağ uçta 30 cm geride sürüyor (Duvar 3).', 'Duvar 3 sol uçta 30 cm önde sürüyor (Duvar 1).']);
    expect(notesOf(SMALL_ROOMS.splitWall().input, [1, 2])).toContain('Duvar 2 sol uçta aynı hizada sürüyor (Duvar 1).');
  });
  it('the standing notes are there once, and each only where it is true', () => {
    const kitchen = notesOf(unfoldingKitchen(), [3, 0], { neighbours: true }, new Set(['HINGE', 'ARROW']));
    expect(new Set(kitchen).size).toBe(kitchen.length);
    for (const n of [
      'Duvarların karşıdan görünüşü. Ölçüler cm, kotlar metre; kotlar bu odanın bitmiş zemininden.', 'Duvar adının yanındaki ok, o uçtaki komşu duvarı gösterir.', 'Kapaktaki ok: sürgülü panelin açıldığı yön.',
      'Kaplama ve derzler adlandırılmadı. Oda duvarlarının arkasındaki odaların açıklıkları denetlenmedi.', 'Lejanttaki ölçüler tam santimetreye yuvarlanmıştır; numaralar bu dosyaya aittir, mobilya planındakilerden farklı olabilir.',
    ]) expect(kitchen).toContain(n);
    expect(kitchen.join(' ')).not.toMatch(/bütün sayfalarda|paftaya/);
    expect(notesOf(unfoldingKitchen(), [3], { paged: true })).toEqual(expect.arrayContaining(['Numaralar bütün sayfalarda aynıdır; birden çok sayfada görünen ürün her birinde sayılır.', expect.stringMatching(/^Duvarın içeriden görünüşü\./)]));
    // Without a wall of the room, and on a page without products.
    expect(notesOf(partition(), [A, B]).join(' ')).not.toContain('arkasındaki oda');
    expect(notesOf(partition(), [0, 1], { paged: true }).join(' ')).not.toMatch(/Lejant|Numaralar/);
    expect(notesOf(unfoldingKitchen(), [3, 0], {}, new Set(['ARROW']))).toContain('Ok: sürgülü panelin açıldığı yön.');
  });
  it('a refused zone is counted once, with those of all walls of the page', () => {
    const zone = (id: string, wallId: string, from: number, to: number, more = {}) => ({ id, kind: 'WALL_ZONE', wallId, from, to, ...more });
    const designZones = [zone('a', 'w0', 0.5, 2, { top: 2.2, protrusion: 0.15 }), zone('b', 'w0', 0.6, 1, { finish: { key: 'wall/white' } }), zone('c', 'w1', 0.5, 2, { top: 2.2, protrusion: 0.15 }), zone('d', 'w1', 0.6, 1, { finish: { key: 'wall/white' } }), { id: 'x', kind: 'FROM_THE_FUTURE' }];
    const input = unfoldingInput(rectRoom(4, 3), { ...free(), designZones: designZones as unknown as SceneDocument['designZones'] });
    expect(notesOf(input, [0, 1])).toContain('Tasarımda olup uygulanamayan, çizilmeyen: 2 duvar alanı, 1 türü bilinmeyen öğe.');
    expect(notesOf(input, [0, 2])).toContain('Tasarımda olup uygulanamayan, çizilmeyen: 1 duvar alanı, 1 türü bilinmeyen öğe.');
  });
});

describe('numbers and legend', () => {
  it('one number for a product on all walls, each item counted once on a page', () => {
    const input = unfoldingKitchen(), views = viewsOf(input, [3, 0]), { numbers, legendOf } = unfoldingNumbers(input, views);
    const rows = legendOf(views), count = (list: ReturnType<typeof legendOf>, name: string) => list.filter((r) => r.name === name).map((r) => r.count);
    // Both walls show the corner units.
    expect(views.map((v) => v.subjects.filter((s) => s.id === 'q-corner' && s.seen === 'DRAWN').length)).toEqual([1, 1]);
    expect([rows, legendOf([views[0]!]), legendOf([views[1]!])].map((l) => count(l, 'L köşe alt'))).toEqual([[1], [1], [1]]);
    expect(rows.map((r) => r.number)).toEqual(rows.map((_, i) => i + 1));
    expect(rows.reduce((n, r) => n + r.count, 0)).toBe(numbers.size);
    for (const v of views) for (const r of legendOf([v])) expect(rows.find((x) => x.number === r.number)).toMatchObject({ name: r.name, size: r.size });
    expect(legendOf([views[0]!]).length).toBeLessThan(rows.length);
  });
  it('what is drawn on one wall and built in on another is not "Ankastre", on any page of the file', () => {
    const input = unfoldingKitchen(), [first, second] = viewsOf(input, [3, 0]) as [ReturnType<typeof unfoldingView>, ReturnType<typeof unfoldingView>];
    const washer = second.subjects.find((s) => s.id === 'washer')!;
    expect(washer.seen).toBe('BUILT_IN');
    const seen = { ...first, subjects: [...first.subjects, { ...washer, seen: 'DRAWN' as const }] };
    const names = (views: (typeof first)[], page: (typeof first)[]) => unfoldingNumbers(input, views).legendOf(page).map((r) => r.name).filter((n) => n.includes('Bulaşık makinesi') && !n.includes('kapağı'));
    expect(names([first, second], [second])).toEqual(['Ankastre Bulaşık makinesi']);
    expect(names([seen, second], [second])).toEqual(['Bulaşık makinesi']);
    expect(names([second, seen], [seen, second])).toEqual(['Bulaşık makinesi']);
  });
});

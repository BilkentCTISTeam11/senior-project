import type { PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { on, placed, SMALL_ROOMS, worktop } from './__fixtures__/unfoldingKitchen';
import { wallUnfolding } from './planUnfolding';
import { unfoldingView, type UnfoldingView, type WallUnfoldingInput } from './wallUnfolding';

/** PRO-V2-13 §13.3: what stands on the worktop or is let into it. The worktop is at 86 cm; the sink is let in by 19.9 of 20 cm, the hob by 4.5 of 5 cm. */
const mm = (r: { u: readonly number[]; y: readonly number[] }) => [r.u, r.y].map((s) => s.map((x) => Math.round(x * 1000)));
const subject = (v: UnfoldingView, id: string) => v.subjects.find((s) => s.id === id);
const seen = (v: UnfoldingView, id: string) => { const s = subject(v, id); return s ? [s.seen, ...s.faces.map(mm)] : null; };
const legend = (input: WallUnfoldingInput) => wallUnfolding(input, 0).furnitureLegend.map((r) => `${r.name} ${r.count}`);
const notes = (input: WallUnfoldingInput) => wallUnfolding(input, 0, { sheet: true }).notes.join('\n');
const UNKNOWN = /Tezgâha ne kadar gömüldüğü belli olmayan evye ve ocak, çizilmedi: (\d)\./;
const count = (input: WallUnfoldingInput) => UNKNOWN.exec(notes(input))?.[1] ?? null;

describe('on the worktop', () => {
  const { input } = SMALL_ROOMS.worktop(), view = unfoldingView(input, 0);
  it('a tap is its box over the worktop, in front of the window', () => {
    // 6 cm wide in the middle of the 80 cm module, 32 cm high from 86 cm.
    expect(seen(view, 'tap')).toEqual(['DRAWN', [[370, 430], [860, 1180]]]);
    expect(view.lines.some((l) => l.layer === 'PRODUCT' && l.a[1] === 1.18 && l.b[1] === 1.18)).toBe(true);
    // It hides a piece of the lower edge of the window, which is at 95 cm.
    const sill = view.lines.filter((l) => l.layer === 'WALL' && l.a[1] === 0.95 && l.b[1] === 0.95).map((l) => [l.a[0], l.b[0]]).sort((a, b) => a[0]! - b[0]!);
    expect(sill).toEqual([[0.2, 0.37], [0.43, 1.2]]);
  });
  it('a hob is drawn by the 5 mm above the worktop, not by its whole height', () => expect(seen(view, 'hob')).toEqual(['DRAWN', [[850, 1350], [860, 865]]]));
  it('a flush sink is not seen: built in, with its number under that of its module', () => {
    expect(seen(view, 'bowl')).toEqual(['BUILT_IN']);
    const { furnitureLegend, entities } = wallUnfolding(input, 0), number = (name: string) => String(furnitureLegend.find((r) => r.name === name)!.number);
    const at = (text: string) => entities.flatMap((e) => (e.kind === 'text' && e.layer === 'I-FURN--T-' && e.text === text ? [e.at] : []))[0]!;
    const [module, sink] = [at(number('Evye altı')), at(number('Ankastre Evye'))];
    expect(sink[0]).toBeCloseTo(module[0], 6);
    expect(sink[1]).toBeGreaterThan(module[1]);
    // The tap has its own, over the worktop.
    expect(at(number('Batarya'))[1]).toBeLessThan(-860);
  });
  it('the legend has all three with their whole size, and no note is left', () => {
    expect(legend(input)).toEqual(expect.arrayContaining(['Batarya 1', 'Ocak 1', 'Ankastre Evye 1']));
    expect(wallUnfolding(input, 0).furnitureLegend.find((r) => r.name === 'Ankastre Evye')).toMatchObject({ size: '50×40×20' });
    expect(notes(input)).not.toMatch(/çizilmedi|çizilmeyen|kapalı/);
  });
  it('just under 5 mm above the worktop is flush', () => {
    const view = unfoldingView(worktop([on('h', 'hob', 'hob', 0.8145)], { hob: { resolvedRecessDepth: 0.0455 } }), 0);
    expect(seen(view, 'hob')).toEqual(['BUILT_IN']);
  });
});

describe('what is not known is not drawn', () => {
  it.each<[string, PlacedItem[], Parameters<typeof worktop>[1]]>([
    ['neither has a depth', [on('s', 'bowl', 'bowl', 0.86), on('h', 'hob', 'hob', 0.86)], { bowl: { resolvedRecessDepth: 0 }, hob: { resolvedRecessDepth: 0 } }],
    ['they were put on the worktop before', [on('s', 'bowl', 'bowl', 0.86), on('h', 'hob', 'hob', 0.86)], {}],
    ['the modules take none', [on('s', 'bowl', 'bowl', 0.661), on('h', 'hob', 'hob', 0.815)], { sink: { acceptsRecessed: false }, base: { acceptsRecessed: false } }],
    ['1 mm too high', [on('s', 'bowl', 'bowl', 0.662), on('h', 'hob', 'hob', 0.816)], {}],
    ['too near to the edge of the module', [on('s', 'bowl', 'bowl', 0.661, 0.13), on('h', 'hob', 'hob', 0.815, 0.03)], {}],
  ])('%s', (_name, items, sizes) => {
    const input = worktop(items, sizes), view = unfoldingView(input, 0);
    expect(view.subjects.map((s) => s.id)).toEqual(['s', 'h', 'p']);
    expect(count(input)).toBe('2');
    expect(notes(input)).not.toContain('Ürün üstünde duran');
  });
  it('a product in a slot for a sink is one of them', () => {
    const input = worktop([{ ...on('s', 'bowl', 'bowl', 0.661), parentItemId: undefined, slot: { hostItemId: 's', key: 'evye' } } as PlacedItem]);
    const entry = input.templates.get('sink')!, revisions = new Map([...entry.revisions].map(([n, r]) => [n, { ...r, slots: [{ key: 'evye', kind: 'SINK' }] }]));
    const withSlot = { ...input, templates: new Map([...input.templates, ['sink', { ...entry, revisions } as never]]) };
    expect(count(withSlot)).toBe('1');
    // Seen from another wall it is only on a product.
    expect(unfoldingView(withSlot, 1).leftOut).toMatchObject({ ON_PRODUCT: [{ id: 'item:bowl' }] });
    expect(unfoldingView(withSlot, 1).leftOut.WORKTOP_DEPTH).toBeUndefined();
  });
});

describe('the host', () => {
  it('its surface may be lower than its height: the hob is let into the surface, behind the edge of the box', () => {
    // A counter of 75 cm with its surface at 60 cm; from its full height the hob would be let in at 70.5 cm.
    const table = { width: 0.8, acceptsRecessed: true, heightMap: { n: 1, min: [0.6], max: [0.6] } };
    const input = worktop([{ ...on('counter', 'hob', 'hob', 0.555), position: { x: 2.5, y: 0.555, z: 0.4 } }], { table }, [placed('counter', 'table', 2.5, 0.4)]);
    const view = unfoldingView(input, 0);
    expect(seen(view, 'hob')).toEqual(['BUILT_IN']);
    expect(unfoldingView({ ...input, scene: { ...input.scene, items: input.scene.items.map((i) => (i.id === 'hob' ? { ...i, position: { ...i.position, y: 0.705 } } : i)) } }, 0).leftOut.WORKTOP_DEPTH).toHaveLength(1);
    expect(view.leftOut.WORKTOP_DEPTH).toBeUndefined();
  });
  it('on another wall, or a basin or a vase on this one: as before, on a product', () => {
    const input = worktop([on('s', 'basin', 'basin', 0.86), on('h', 'vase', 'vase', 0.86)]);
    expect(notes(input)).toContain('Ürün üstünde duran, çizilmeyen: 2 ürün.');
    expect(count(input)).toBeNull();
    const other = SMALL_ROOMS.worktop().input;
    expect(unfoldingView(other, 1).subjects).toEqual([]);
    expect(unfoldingView(other, 1).leftOut).toMatchObject({ ON_PRODUCT: ['bowl', 'hob', 'tap'].map((id) => ({ id: `item:${id}` })), OTHER_WALL: ['s', 'h', 'p'].map((id) => ({ id: `item:${id}` })) });
  });
  it('a tap behind a tall thing is named as hidden', () => {
    // 1.20 m wide, from 5 to 125 cm in front of the wall.
    const input = worktop([on('s', 'tap', 'tap', 0.86, 0, -0.24)], { wardrobe: { depth: 1.2 } }, [placed('front', 'wardrobe', 0.6, 0.65)]);
    expect(seen(unfoldingView(input, 0), 'tap')).toEqual(['HIDDEN']);
    expect(notes(input)).toMatch(/görünmeyen ürün: .*Batarya/);
  });
});

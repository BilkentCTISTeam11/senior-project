import type { StorageInterior } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { carcassLayout } from './carcass/parts';
import type { Part } from './carcass/partFormat';
import { moduleCarcassPlan } from './carcass/plan';
import { moduleFronts, type FrontOpening } from './moduleFronts';
import { CATALOG, lineMember } from './runs/parts.testkit';
import { extent } from './storage/storageLine.testkit';
import { storageCatalog } from './storage/storageRuns.testkit';
import type { TemplateCatalog } from './templateCatalog';

/** PRO-V2-13 §13.2: how the fronts of a module open. The sides are written by hand. */
const L: FrontOpening = { kind: 'SIDE', side: 'L' }, R: FrontOpening = { kind: 'SIDE', side: 'R' }, UNKNOWN: FrontOpening = { kind: 'UNKNOWN' };
type Config = NonNullable<ReturnType<typeof lineMember>['config']>;
function built(catalog: TemplateCatalog, productId: string, config: Config) {
  const plan = moduleCarcassPlan(catalog.get(productId), productId, config)!, layout = carcassLayout(plan.input);
  expect(layout.issues).toEqual([]);
  return { layout, fronts: moduleFronts(plan, layout) };
}
const openings = (b: ReturnType<typeof built>) => Object.fromEntries(b.fronts.map((f) => [f.key, f.opening]));

const kitchen = (productId: string, options: Config['options'] = {}, size: Partial<Pick<Config, 'width' | 'height' | 'depth'>> = {}) => {
  const base = lineMember('m', 'r', 0, productId).config!;
  return built(CATALOG, productId, { ...base, ...size, options: { ...base.options, ...options } });
};
const STORAGE = storageCatalog();
const SIZES = { wardrobe: [1.2, 2.4, 0.6], sliding: [2.4, 2.4, 0.62], corner: [1, 2.4, 1], tv: [1.6, 0.5, 0.4], filler: [0.1, 2.4, 0.6] } as const;
const storage = (productId: keyof typeof SIZES, interior?: StorageInterior, options: Config['options'] = {}, width?: number) => {
  const [w, height, depth] = SIZES[productId];
  return built(STORAGE, productId, { templateRev: 1, width: width ?? w, height, depth, options, ...(interior ? { interior } : {}) } as Config);
};
const doors = (hinge?: 'L' | 'R', front: 'DOOR' | 'GLASS' | 'OPEN' = 'DOOR'): StorageInterior => ({ bays: [{ ...(hinge ? { hinge } : {}), zones: [{ kind: 'SHELVES', n: 4, front }] }] });

describe('kitchen modules', () => {
  it('a single door has the side of its option, stored or the declared default', () => {
    for (const id of ['base', 'wall', 'blind']) {
      expect(openings(kitchen(id, {}, id === 'blind' ? {} : { width: 0.5 }))).toEqual({ 'door-1': L });
      expect(openings(kitchen(id, { hinge: 'R' }, id === 'blind' ? {} : { width: 0.5 }))).toEqual({ 'door-1': R });
    }
  });
  it('a pair opens from its middle, whatever the option says', () => {
    for (const hinge of ['L', 'R']) expect(openings(kitchen('base', { hinge }, { width: 0.9 }))).toEqual({ 'door-1': L, 'door-2': R });
  });
  it('a tall unit has two rows, a fridge unit three fronts with one side', () => {
    expect(openings(kitchen('tall', { hinge: 'R' }))).toEqual({ 'door-1': R, 'door-2': R });
    expect(openings(kitchen('fridge', { hinge: 'R' }))).toEqual({ 'door-1': R, 'door-2': R, 'door-3': R });
  });
  it('the upper door of the tall oven unit: its template has no such option', () => expect(openings(kitchen('tallOven'))).toEqual({ 'door-1': UNKNOWN }));
  it('the dishwasher opens downwards; both leaves of a corner have their hinge on the left', () => {
    expect(openings(kitchen('dishwasher'))).toEqual({ 'door-1': { kind: 'BELOW' } });
    for (const id of ['cornerL', 'wallCorner']) expect(openings(kitchen(id))).toEqual({ 'door-a': L, 'door-b': L });
  });
  it('drawers, fixed fronts, fillers, panels and open shelves have no opening', () => {
    for (const id of ['drawer', 'oven', 'shelf', 'wallFiller', 'filler', 'tallFiller', 'endPanel']) expect(openings(kitchen(id))).toEqual({});
  });
  it('a glass door is one front with its frame and pane', () => {
    const { fronts } = kitchen('wall', { glass: true }, { width: 0.5 });
    expect(fronts.map((f) => [f.key, f.parts.length, f.opening])).toEqual([['door-1', 5, L]]);
  });
  it('the hinge is opposite an upright handle', () => {
    const across = (parts: readonly Part[]) => { const at = parts.flatMap((p) => extent(p)[0]!); return (Math.min(...at) + Math.max(...at)) / 2; };
    let seen = 0;
    for (const id of CATALOG.keys()) for (const width of [undefined, 0.45, 0.8]) for (const hinge of ['L', 'R']) {
      const base = lineMember('m', 'r', 0, id).config!, declared = Object.hasOwn(CATALOG.get(id)!.revisions.get(1)!.options, 'hinge');
      const plan = moduleCarcassPlan(CATALOG.get(id), id, { ...base, ...(width ? { width } : {}), options: { ...base.options, ...(declared ? { hinge } : {}) } });
      const layout = plan && carcassLayout(plan.input);
      if (!layout || layout.issues.length > 0) continue;
      for (const f of moduleFronts(plan, layout)) {
        const n = f.key.replace('door-', ''), handle = layout.parts.find((p) => p.key === `handle-${n === 'a' ? 1 : n}`);
        if (!handle || f.opening.kind !== 'SIDE') continue;
        const [x, y] = extent(handle);
        // A low door has its handle across, like a drawer: it says nothing about the side.
        if (y![1] - y![0] <= x![1] - x![0]) continue;
        seen += 1;
        expect([id, f.key, across([handle]) > across(f.parts)]).toEqual([id, f.key, f.opening.side === 'L']);
      }
    }
    expect(seen).toBeGreaterThan(20);
  });
});

describe('storage modules', () => {
  it('the side of a single door is the choice of its bay; without one it is the side that the panel shows', () => {
    expect(openings(storage('wardrobe', doors('R'), {}, 0.5))).toEqual({ 'door-b1-1': R });
    expect(openings(storage('wardrobe', doors('L'), {}, 0.5))).toEqual({ 'door-b1-1': L });
    expect(openings(storage('wardrobe', doors(), {}, 0.5))).toEqual({ 'door-b1-1': L });
  });
  it('a top box goes with the doors under it', () => expect(openings(storage('wardrobe', doors('R'), { topBox: 300 }, 0.5))).toEqual({ 'door-b1-1': R, 'top-b1-1': R }));
  it('a top box over a bay without a door: nobody can choose the side of its single door', () => {
    expect(openings(storage('wardrobe', doors(undefined, 'OPEN'), { topBox: 300 }, 0.5))).toEqual({ 'top-b1-1': UNKNOWN });
    // Stored while the bay had a door.
    expect(openings(storage('wardrobe', doors('R', 'OPEN'), { topBox: 300 }, 0.5))).toEqual({ 'top-b1-1': R });
    // Three bays of the default interior, open behind the panels.
    expect(openings(storage('sliding', undefined, { topBox: 300 }, 1.8))).toMatchObject({ 'top-b1-1': UNKNOWN, 'top-b2-1': UNKNOWN, 'top-b3-1': UNKNOWN });
    const pair = storage('wardrobe', doors(undefined, 'OPEN'), { topBox: 300 }, 0.9);
    expect(openings(pair)).toEqual({ 'top-b1-1': L, 'top-b1-2': R });
  });
  it('a top box over a glass door goes with that door, also while nothing is stored', () => {
    expect(openings(storage('wardrobe', doors(undefined, 'GLASS'), { topBox: 300 }, 0.5))).toEqual({ 'door-b1-1': L, 'top-b1-1': L });
  });
  it('the top box of an open corner keeps the sides of the generator', () => {
    const open = doors(undefined, 'OPEN').bays[0]!;
    expect(openings(storage('corner', { bays: [open, open] }, { topBox: 300 }))).toEqual({ 'top-b1-1': R, 'top-b2-1': L });
  });
  it('drawers and open zones have no opening', () => {
    expect(openings(storage('tv'))).toEqual({});
    expect(openings(storage('filler'))).toEqual({});
  });
  it('sliding panels: where the track lets them go; what is left of the division is no way to open', () => {
    const slide = (left: boolean, right: boolean) => ({ kind: 'SLIDE', left, right });
    expect(openings(storage('sliding', undefined, { panels: 2 }, 1.7))).toEqual({ 'panel-1': slide(false, true), 'panel-2': slide(true, false) });
    for (let cm = 180; cm <= 300; cm += 7) {
      const three = openings(storage('sliding', undefined, { panels: 3 }, cm / 100));
      expect([cm, three['panel-1'], three['panel-3']]).toEqual([cm, slide(false, true), slide(true, false)]);
    }
  });
  it('the leaves of a corner have the sides of the generator, seen from in front of each', () => {
    const { fronts } = storage('corner', undefined, { topBox: 300 });
    expect(Object.fromEntries(fronts.map((f) => [f.key, f.opening]))).toEqual({ 'door-b1-1': R, 'door-b2-1': L, 'top-b1-1': R, 'top-b2-1': L });
    expect(fronts.map((f) => f.parts[0]!.thicknessAxis)).toEqual(['z', 'x', 'z', 'x']);
  });
});

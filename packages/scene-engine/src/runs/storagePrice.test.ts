/**
 * CV3-09j (spec §5, §7.7, architect review R16): the storage reference price, line by line, and the two sanity wardrobes.
 * Expected figures are derived from the card's rates in the test, never copied from the spec's prose.
 */
import { describe, expect, it } from 'vitest';
import {
  isDraftStorageCard,
  RateCardV1Schema,
  RENODA_REFERENCE_CARD_V1 as KITCHEN,
  RENODA_STORAGE_REFERENCE_CARD_V1 as CARD,
  StorageRateCardV1Schema,
  StorageFrontStyleSchema,
  type PlacedItem,
  type StorageInterior,
  type StorageRateCardV1,
} from '@keyif/scene-schema';
import { summarizeCost } from '../cost';
import { STORAGE_CATALOG, storageCatalog, storageMember } from '../storage/storageRuns.testkit';
import type { TemplateCatalog } from '../templateCatalog';
import { CATALOG as KITCHEN_CATALOG, lineMember } from './parts.testkit';
import { rectRoom, sceneOf } from './runs.testkit';
import { referencePrice, type ReferencePrice } from './referencePrice';
import { STORAGE_LED_PER_M_KURUS } from './storagePrice';
import type { RunCostLine } from './runCost';

const tl = (lira: number) => lira * 100;

/**
 * The test catalogue with the options a priced module may carry declared (decor, metal, glass tint), the handle finish kind and a
 * wider depth range, so the lines can be exercised at depths either side of 0.45 m.
 */
function widened(catalog: TemplateCatalog): TemplateCatalog {
  return new Map(
    [...catalog].map(([id, entry]) => {
      const revisions = new Map(
        [...entry.revisions].map(([rev, payload]) => {
          const hasInterior = 'interior' in payload;
          const extra: Record<string, unknown> = hasInterior
            ? {
                decor: { values: ['auto', 'none'], default: 'auto' },
                metal: { values: ['chrome', 'black', 'bronze'], default: 'chrome' },
                ...(entry.moduleType === 'STORAGE' || entry.moduleType === 'STORAGE_SLIDING' ? { glassTint: { values: ['clear', 'bronze', 'fume'], default: 'clear' } } : {}),
              }
            : {};
          return [
            rev,
            hasInterior
              ? ({ ...payload, options: { ...payload.options, ...extra }, finishKinds: ['frontFinish', 'carcass', 'handle'], params: id === 'wardrobe' ? { ...payload.params, depth: { ...payload.params.depth, min: 0.3, max: 0.7 } } : payload.params } as typeof payload)
              : payload,
          ] as const;
        }),
      );
      return [id, { ...entry, revisions }] as const;
    }),
  );
}
const CATALOG = widened(STORAGE_CATALOG);
const price = (items: PlacedItem[], runLines: RunCostLine[] = [], card: StorageRateCardV1 | null = CARD, catalog: TemplateCatalog = CATALOG): ReferencePrice =>
  referencePrice({ items }, catalog, runLines, KITCHEN, card ?? undefined);
const lineOf = (p: ReferencePrice, id: string) => p.lines.find((l) => l.itemId === id)!;
const parts = (items: PlacedItem[], id = items[0]!.id) => lineOf(price(items), id).parts!;
const wardrobe = (id = 'm', size: Partial<{ width: number; height: number; depth: number }> = {}, extra: Parameters<typeof storageMember>[5] = {}) =>
  storageMember(id, 'r', 0, 'wardrobe', { width: 0.9, height: 2.4, depth: 0.58, ...size }, extra);
const near = (value: number, expected: number, tolerance = 0.02) => expect(Math.abs(value - expected)).toBeLessThanOrEqual(Math.abs(expected) * tolerance);

type Zone = StorageInterior['bays'][number]['zones'][number];
const z = (zone: Zone): Zone => zone;

describe('StorageRateCardV1', () => {
  it('the proposed card parses, is a draft and carries the spec values in kuruş', () => {
    expect(StorageRateCardV1Schema.safeParse(CARD).success).toBe(true);
    expect(isDraftStorageCard(CARD)).toBe(true);
    expect(CARD).toMatchObject({ cardVersion: 'renoda-storage-ref-2026-11-23-draft', effectiveFrom: '2026-11-23', source: 'renoda', spreadBp: 2000 });
    expect([CARD.modules.STORAGE.baseKurus, CARD.modules.STORAGE_SLIDING.baseKurus, CARD.modules.STORAGE_CORNER.baseKurus]).toEqual([tl(1000), tl(1500), tl(2500)]);
    expect(CARD.carcassPerM2Kurus).toEqual({ 0: tl(2800), 1: tl(3400), 2: tl(4200) });
    expect(CARD.shallowFactorBp).toBe(8500);
    expect(CARD.frontStyleBp).toEqual({ flat: 10_000, shaker: 11_500, fluted: 13_000, cane: 14_000, arched: 14_000 });
    expect([CARD.glassPerM2Kurus, CARD.mirrorPerM2Kurus, CARD.slidingPerPanelKurus, CARD.slidingTrackPerMKurus]).toEqual([tl(5500), tl(3800), tl(3500), tl(900)]);
    expect([CARD.shelfPerMKurus, CARD.railPerMKurus, CARD.drawerKurus]).toEqual([tl(300), tl(350), tl(1200)]);
    expect([CARD.plinthPerMKurus, CARD.fillerPerMKurus, CARD.endPanelPerM2Kurus]).toEqual([tl(350), tl(500), tl(1800)]);
    expect(isDraftStorageCard({ cardVersion: 'x-2026-12-01' })).toBe(false);
  });
  it('its front finish and handle tiers are the kitchen tables', () => {
    expect(CARD.tiers.frontFinish).toEqual(KITCHEN.tiers.frontFinish);
    expect(CARD.tiers.handle).toEqual(KITCHEN.tiers.handle);
  });
  it('rejects malformed cards: a missing style, a fractional rate, an extra key, no tier 0, a bad date', () => {
    const bad = (patch: object) => StorageRateCardV1Schema.safeParse({ ...CARD, ...patch }).success;
    expect(bad({})).toBe(true);
    const { arched: _arched, ...styles } = CARD.frontStyleBp;
    expect(bad({ frontStyleBp: styles })).toBe(false);
    expect(bad({ drawerKurus: 1.5 })).toBe(false);
    expect(bad({ drawerKurus: -1 })).toBe(false);
    expect(bad({ extra: 1 })).toBe(false);
    expect(bad({ carcassPerM2Kurus: { 1: 1 } })).toBe(false);
    expect(bad({ spreadBp: 20_000 })).toBe(false);
    expect(bad({ effectiveFrom: '2026-02-30' })).toBe(false);
    const { STORAGE_CORNER: _corner, ...modules } = CARD.modules;
    expect(bad({ modules })).toBe(false);
    expect(StorageFrontStyleSchema.options).toEqual(['flat', 'shaker', 'fluted', 'cane', 'arched']);
  });
  it('the kitchen card and its parsing are unchanged by the storage card', () => {
    expect(RateCardV1Schema.safeParse(KITCHEN).success).toBe(true);
    expect(KITCHEN.cardVersion).toBe('renoda-ref-2026-11-07');
    expect(Object.keys(KITCHEN.modules)).toHaveLength(11);
  });
});

describe('hinged and shared lines (§5)', () => {
  it('carcass: elevation area x tier rate, then the shallow factor at D <= 0.45 m', () => {
    // 0.9 x 2.4 m, tier 0 (no carcass finish), deep.
    expect(parts([wardrobe()]).carcass).toBe(Math.round(tl(2800) * 0.9 * 2.4));
    const shallow = parts([wardrobe('m', { depth: 0.45 })]).carcass;
    expect(shallow).toBe(Math.round((Math.round(tl(2800) * 0.9 * 2.4) * 8500) / 10_000));
    expect(parts([wardrobe('m', { depth: 0.46 })]).carcass).toBe(Math.round(tl(2800) * 0.9 * 2.4));
    // A bookcase-deep module (0.35 m) is cheaper than a wardrobe-deep one of the same size.
    expect(parts([wardrobe('m', { depth: 0.35 })]).carcass!).toBeLessThan(parts([wardrobe('m', { depth: 0.5 })]).carcass!);
  });
  it('carcass tier: a carcass finish of tier 1 or 2 takes its own rate; an unknown tier prices at the highest tier', () => {
    const withCarcass = (carcass: string) => ({ ...wardrobe(), config: { ...wardrobe().config!, carcass } });
    expect(parts([withCarcass('oak-light')]).carcass).toBe(Math.round(tl(3400) * 0.9 * 2.4));
    expect(parts([withCarcass('black-matt')]).carcass).toBe(Math.round(tl(4200) * 0.9 * 2.4));
    expect(parts([withCarcass('white')]).carcass).toBe(Math.round(tl(2800) * 0.9 * 2.4));
  });
  it('module base by type', () => {
    expect(parts([wardrobe()]).base).toBe(tl(1000));
    expect(parts([storageMember('s', 'r', 0, 'sliding', { width: 1.8, height: 2.5, depth: 0.65 })]).base).toBe(tl(1500));
    expect(parts([storageMember('c', 'r', 0, 'corner')]).base).toBe(tl(2500));
  });
  it('fronts: area of the door set at the front finish tier; a dearer tier costs proportionally more', () => {
    const base = parts([wardrobe()]).fronts!;
    const withFinish = (frontFinish: string) => parts([{ ...wardrobe(), config: { ...wardrobe().config!, frontFinish } }]).fronts!;
    near(withFinish('oak-light'), (base * 2600) / 1400, 0.0001);
    near(withFinish('lake-green-deep'), (base * 8000) / 1400, 0.0001);
    // Doors cover most of the elevation: between 80 % and 100 % of W x H.
    const elevation = (tl(1400) * 0.9 * 2.4);
    expect(base).toBeGreaterThan(elevation * 0.8);
    expect(base).toBeLessThanOrEqual(elevation);
  });
  it('front style multiplies the finish rate by frontStyleBp (shaker 1.15, fluted 1.30, cane and arched 1.40)', () => {
    const fronts = (frontStyle: string) => parts([wardrobe('m', {}, { options: { frontStyle } })]).fronts!;
    const flat = fronts('flat');
    expect(fronts('shaker')).toBeGreaterThan(0);
    // Shaker is the same outer rectangles (frame members + panel), so the ratio is exactly the basis points.
    for (const [style, bp] of [['shaker', 11_500], ['fluted', 13_000], ['cane', 14_000], ['arched', 14_000]] as const) near(fronts(style), (flat * bp) / 10_000, 0.001);
  });
  it('glass fronts: a GLASS zone is priced at the glass rate instead of the finish rate', () => {
    const interior = (front: 'DOOR' | 'GLASS'): StorageInterior => ({ bays: [{ zones: [z({ kind: 'SHELVES', n: 3, front })] }] });
    const door = parts([wardrobe('m', { height: 2.2 }, { interior: interior('DOOR') })]);
    const glass = parts([wardrobe('m', { height: 2.2 }, { interior: interior('GLASS') })]);
    expect(door.glass).toBe(0);
    expect(glass.fronts).toBe(0);
    // The same door area, at 5.500 TL/m² instead of 1.400 TL/m².
    near(glass.glass!, (door.fronts! * 5500) / 1400, 0.001);
  });
  it('interior: shelves per metre of shelf, hanging rails per metre, drawers per drawer', () => {
    const interior: StorageInterior = { bays: [{ zones: [z({ kind: 'DRAWERS', n: 3, h: 450, front: 'OPEN' }), z({ kind: 'HANG', h: 1000, front: 'OPEN' }), z({ kind: 'SHELVES', n: 4, front: 'OPEN' })] }] };
    const p = parts([wardrobe('m', {}, { interior })]);
    const clear = 0.9 - 2 * 0.018;
    near(p.shelves!, 4 * clear * tl(300));
    near(p.rails!, clear * tl(350), 0.03);
    expect(p.drawers).toBe(3 * tl(1200));
    // An empty bay prices none of them.
    const empty = parts([wardrobe('m', {}, { interior: { bays: [{ zones: [z({ kind: 'SHELVES', n: 0, front: 'OPEN' })] }] } })]);
    expect([empty.shelves, empty.rails, empty.drawers]).toEqual([0, 0, 0]);
  });
  it('CV3-09r-6 LED option: a `led` line per metre of strip (one strip per shelf cell and hanging zone), absent without the option', () => {
    const interior: StorageInterior = { bays: [{ zones: [z({ kind: 'DRAWERS', n: 3, h: 450, front: 'OPEN' }), z({ kind: 'HANG', h: 1000, front: 'OPEN' }), z({ kind: 'SHELVES', n: 4, front: 'OPEN' })] }] };
    const off = lineOf(price([wardrobe('m', {}, { interior })]), 'm');
    expect(off.parts).not.toHaveProperty('led');
    const on = lineOf(price([wardrobe('m', {}, { interior: { ...interior, led: true } })]), 'm');
    // Six strips (one hanging, five shelf cells; none in the drawer zone), each the clear width less 10 mm a side.
    const strip = 0.9 - 2 * 0.018 - 0.02;
    near(on.parts!.led!, 6 * strip * STORAGE_LED_PER_M_KURUS, 0.01);
    expect(Number.isInteger(on.parts!.led)).toBe(true);
    expect(on.kurus - off.kurus).toBe(on.parts!.led);
    // A zone switched off on its own is not priced: only the hanging strip is left.
    const [drawers, hang, shelves] = interior.bays[0]!.zones;
    const one = lineOf(price([wardrobe('m', {}, { interior: { bays: [{ zones: [drawers!, hang!, { ...shelves!, led: false }] }], led: true } })]), 'm');
    near(one.parts!.led!, strip * STORAGE_LED_PER_M_KURUS, 0.01);
    // Single cells off are not priced either (top two of the five).
    const some = lineOf(price([wardrobe('m', {}, { interior: { bays: [{ zones: [drawers!, hang!, { ...shelves!, ledOff: 0b11 }] }], led: true } })]), 'm');
    near(some.parts!.led!, 4 * strip * STORAGE_LED_PER_M_KURUS, 0.01);
  });

  it('an internal drawer behind a door counts as a drawer, its set-back front is not front area; an external drawer front is', () => {
    const interior: StorageInterior = { bays: [{ zones: [z({ kind: 'DRAWERS', n: 2, h: 400, front: 'DOOR' }), z({ kind: 'HANG', front: 'DOOR' })] }] };
    const p = parts([wardrobe('m', {}, { interior })]);
    expect(p.drawers).toBe(2 * tl(1200));
    // Only the doors are front area: no more than W x H.
    expect(p.fronts!).toBeLessThanOrEqual(0.9 * 2.4 * tl(1400));
    // The same two drawers outside (OPEN) are fronts of their own and add front area over the doors' share.
    const external = parts([wardrobe('m', {}, { interior: { bays: [{ zones: [z({ kind: 'DRAWERS', n: 2, h: 400, front: 'OPEN' }), z({ kind: 'HANG', front: 'DOOR' })] }] } })]);
    expect(external.drawers).toBe(2 * tl(1200));
    expect(external.fronts!).toBeGreaterThan(p.fronts! * 0.9);
  });
  it('handles: pieces from the HANDLE parts at the handle tier (per piece), per metre of width for a per-metre tier', () => {
    const interior: StorageInterior = { bays: [{ zones: [z({ kind: 'SHELVES', n: 2, front: 'DOOR' })] }] };
    // 0.9 m clear 0.864: two leaves, one handle each.
    const p = parts([wardrobe('m', {}, { interior })]);
    expect(p.handles).toBe(2 * 15_000);
    const withHandle = (handle: string) => parts([{ ...wardrobe('m', {}, { interior }), config: { ...wardrobe('m', {}, { interior }).config!, handle } }]).handles;
    expect(withHandle('bar-bronze')).toBe(2 * 35_000);
    expect(withHandle('gola')).toBe(Math.round((110_000 * 0.9)));
    // OPEN zones have no door and no handle.
    expect(parts([wardrobe('m', {}, { interior: { bays: [{ zones: [z({ kind: 'SHELVES', n: 2, front: 'OPEN' })] }] } })]).handles).toBe(0);
  });
  it('top box: its door sets are fronts (more front area), the carcass line is unchanged (W x H is the whole envelope)', () => {
    const interior: StorageInterior = { bays: [{ zones: [z({ kind: 'SHELVES', n: 2, h: 1100, front: 'DOOR' }), z({ kind: 'SHELVES', n: 2, h: 500, front: 'OPEN' }), z({ kind: 'SHELVES', n: 2, front: 'DOOR' })] }] };
    const without = parts([wardrobe('m', { height: 2.6 }, { interior })]);
    const withBox = parts([wardrobe('m', { height: 2.6 }, { interior, options: { topBox: 400 } })]);
    expect(withBox.carcass).toBe(without.carcass);
    expect(withBox.handles!).toBeGreaterThan(without.handles!);
  });
  it('decorative fill, metal colour and glass tint do not change the price', () => {
    const interior: StorageInterior = { bays: [{ zones: [z({ kind: 'SHELVES', n: 2, front: 'GLASS' })] }] };
    const base = price([wardrobe('m', {}, { interior })]).mid;
    for (const options of [{ decor: 'none' }, { metal: 'black' }, { metal: 'bronze' }, { glassTint: 'bronze' }, { glassTint: 'fume' }])
      expect(price([wardrobe('m', {}, { interior, options })]).mid, JSON.stringify(options)).toBe(base);
  });
});

describe('sliding, corner, filler, end panel (§5)', () => {
  const slidingInterior: StorageInterior = {
    bays: [
      { zones: [z({ kind: 'SHELVES', n: 2, front: 'OPEN' })] },
      { zones: [z({ kind: 'HANG', front: 'OPEN' })] },
      { zones: [z({ kind: 'SHELVES', n: 2, front: 'OPEN' })] },
    ],
  };
  const sliding = (options: Record<string, string | number | boolean> = {}, size = { width: 1.8, height: 2.5, depth: 0.65 }) =>
    parts([storageMember('s', 'r', 0, 'sliding', size, { options, interior: slidingInterior })]);
  it('sliding system: per panel and per metre of track; the grips are part of the panel', () => {
    const two = sliding({ panels: 2 });
    expect(two.sliding).toBe(2 * tl(3500));
    expect(sliding({ panels: 3 }, { width: 2.4, height: 2.5, depth: 0.65 }).sliding).toBe(3 * tl(3500));
    near(two.track!, 1.8 * tl(900), 0.03);
    expect(two.handles).toBe(0);
    // Wider: more track.
    expect(sliding({ panels: 3 }, { width: 2.7, height: 2.5, depth: 0.65 }).track!).toBeGreaterThan(two.track!);
  });
  it('sliding fronts are priced from the panels, every panel as one front', () => {
    const p = sliding({ panels: 2 });
    // Two panels of ~0.9 m x ~2.3 m: more than 70 % of W x H at the finish rate.
    expect(p.fronts!).toBeGreaterThan(tl(1400) * 1.8 * 2.5 * 0.7);
    expect(p.glass).toBe(0);
    expect(p.mirror).toBe(0);
  });
  it('panelMix alt-mirror prices every second panel at the mirror rate; alt-glass at the glass rate', () => {
    const same = sliding({ panels: 4 }, { width: 3.2, height: 2.5, depth: 0.65 });
    const mirror = sliding({ panels: 4, panelMix: 'alt-mirror' }, { width: 3.2, height: 2.5, depth: 0.65 });
    const glass = sliding({ panels: 4, panelMix: 'alt-glass' }, { width: 3.2, height: 2.5, depth: 0.65 });
    expect(mirror.mirror!).toBeGreaterThan(0);
    expect(mirror.glass).toBe(0);
    expect(glass.glass!).toBeGreaterThan(0);
    expect(glass.mirror).toBe(0);
    // Two of four equal panels turn into mirror: half the finish area at 1.400, half at 3.800 TL/m².
    near(mirror.mirror! / 3800 + mirror.fronts! / 1400, same.fronts! / 1400, 0.001);
    near(glass.glass! / 5500 + glass.fronts! / 1400, same.fronts! / 1400, 0.001);
    expect(mirror.sliding).toBe(same.sliding);
  });
  it('corner: base 2.500 TL and a carcass of W x H; shelves and the rail of leg B run along leg B', () => {
    const p = parts([storageMember('c', 'r', 0, 'corner')]);
    expect(p.base).toBe(tl(2500));
    expect(p.carcass).toBe(Math.round(tl(2800) * 1.0 * 2.4));
    expect(p.handles).toBe(2 * 15_000);
    // CORNER_PRESET.door: leg A hangs (rail), leg B has 5 shelves of its clear width (leg B clear ~0.58 - sides).
    near(p.rails!, 0.96 * tl(350), 0.1);
    near(p.shelves!, 5 * 0.4 * tl(300), 0.25);
  });
  it('filler: per metre of height; end panel: per m² of the panel', () => {
    expect(parts([storageMember('f', 'r', 0, 'filler', { height: 2.4 })])).toEqual({ filler: Math.round(tl(500) * 2.4) });
    const end = parts([storageMember('e', 'r', 0, 'endPanel', { width: 0.018, height: 2.4, depth: 0.6 })]);
    expect(Object.keys(end)).toEqual(['endPanel']);
    expect(end.endPanel).toBe(Math.round(tl(1800) * 2.4 * 0.6));
    expect(parts([storageMember('f', 'r', 0, 'filler', { height: 2.0 })]).filler).toBe(tl(1000));
  });
});

describe('run plinth and bands', () => {
  const plinth = (lineId: string, lengthM: number): RunCostLine => ({ runId: 'r', kind: 'BASE', lineId, plinth: { finish: null, lengthM, returns: 0 } });
  it('a storage run plinth is priced per metre with the storage card and marked as storage', () => {
    const p = price([wardrobe()], [plinth('storage', 1.8)]);
    const line = p.lines.find((l) => l.kind === 'plinth')!;
    expect(line).toMatchObject({ kind: 'plinth', runId: 'r', storage: true, kurus: Math.round(tl(350) * 1.8) });
    const returns = price([wardrobe()], [{ ...plinth('storage', 1.8), plinth: { finish: null, lengthM: 1.8, returns: 1, returnsLengthM: 0.6 } }]).lines.find((l) => l.kind === 'plinth')!;
    expect(returns.kurus).toBe(Math.round(tl(350) * 2.4));
  });
  it('without a storage card a storage run plinth and a storage module are not priced (never at the kitchen rates)', () => {
    const p = price([wardrobe()], [plinth('storage', 1.8)], null);
    expect(p.lines).toEqual([]);
    expect([p.low, p.mid, p.high]).toEqual([0, 0, 0]);
    expect(p).not.toHaveProperty('storage');
  });
  it('the band is mid +- 20 % of the storage card, rounded once; every figure is an integer', () => {
    const p = price([wardrobe(), wardrobe('n')], [plinth('storage', 1.8)]);
    const mid = p.lines.reduce((sum, l) => sum + l.kurus, 0);
    expect(p.mid).toBe(mid);
    expect(p.storage).toEqual({ low: mid - Math.round(mid * 0.2), mid, high: mid + Math.round(mid * 0.2), cardVersion: CARD.cardVersion });
    expect([p.low, p.high]).toEqual([p.storage!.low, p.storage!.high]);
    for (const l of p.lines) expect(Number.isInteger(l.kurus) && Object.values(l.parts ?? {}).every(Number.isInteger)).toBe(true);
    expect(p.cardVersion).toBe(KITCHEN.cardVersion);
  });
  it('a scene with kitchen and storage keeps the kitchen band at the kitchen spread and adds the storage band at its own', () => {
    const catalog = new Map([...KITCHEN_CATALOG, ...CATALOG]);
    const kitchenItem = lineMember('k', 'k', 0, 'base', { size: { width: 0.6 } });
    const kitchenOnly = referencePrice({ items: [kitchenItem] }, catalog, [], KITCHEN);
    const mixed = referencePrice({ items: [kitchenItem, wardrobe()] }, catalog, [], KITCHEN, CARD);
    const storageOnly = referencePrice({ items: [wardrobe()] }, catalog, [], KITCHEN, CARD);
    expect(mixed.storage).toEqual(storageOnly.storage);
    expect(mixed.mid).toBe(kitchenOnly.mid + storageOnly.mid);
    expect(mixed.low).toBe(kitchenOnly.low + storageOnly.low);
    expect(mixed.high).toBe(kitchenOnly.high + storageOnly.high);
    expect(mixed.lines.filter((l) => !l.storage)).toEqual(kitchenOnly.lines);
    // A kitchen-only scene never gets a storage band, with or without the storage card.
    expect(referencePrice({ items: [kitchenItem] }, catalog, [], KITCHEN, CARD)).toEqual(kitchenOnly);
    expect(kitchenOnly).not.toHaveProperty('storage');
  });
  it('a kitchen run plinth keeps the kitchen rate when a storage card is passed', () => {
    const catalog = new Map([...KITCHEN_CATALOG, ...CATALOG]);
    const run: RunCostLine = { runId: 'k', kind: 'BASE', lineId: [...KITCHEN_CATALOG.values()][0]!.lineId, plinth: { finish: null, lengthM: 2, returns: 0 } };
    const kitchen = referencePrice({ items: [] }, catalog, [run], KITCHEN);
    expect(referencePrice({ items: [] }, catalog, [run], KITCHEN, CARD)).toEqual(kitchen);
    expect(kitchen.lines[0]).toMatchObject({ kind: 'plinth', kurus: Math.round(KITCHEN.plinthPerMKurus * 2) });
  });
  it('a module the plan refuses (a size outside its revision) is not priced, like a kitchen module without a catalogue entry', () => {
    expect(price([wardrobe('m', { width: 9 })]).lines).toEqual([]);
    expect(price([storageMember('x', 'r', 0, 'nope' as never)]).lines).toEqual([]);
  });
  it('non-finite sizes do not reach the band as NaN', () => {
    expect(() => price([wardrobe('m', { width: Number.NaN })])).not.toThrow();
    for (const l of price([wardrobe('m', { width: Number.NaN })]).lines) expect(Number.isFinite(l.kurus)).toBe(true);
  });
  it('summarizeCost carries the storage estimate only when both cards are passed', () => {
    const room = rectRoom();
    const scene = sceneOf([wardrobe()], []);
    const none = summarizeCost(scene, new Map(), room, CATALOG, undefined, { runLines: false });
    expect(none).not.toHaveProperty('estimate');
    const kitchenOnly = summarizeCost(scene, new Map(), room, CATALOG, undefined, { runLines: false, estimate: KITCHEN });
    expect(kitchenOnly.estimate!.lines).toEqual([]);
    const both = summarizeCost(scene, new Map(), room, CATALOG, undefined, { runLines: false, estimate: KITCHEN, estimateStorage: CARD });
    expect(both.estimate!.storage!.cardVersion).toBe(CARD.cardVersion);
    expect(both.estimate!.lines).toHaveLength(1);
  });
});

describe('§7.7 sanity examples (derived from the rates; review R16: about 26-27 k TL, not 24 k)', () => {
  // 1.80 x 2.40 x 0.58 m hinged wardrobe: 2 modules of 0.9 m with 6 shelves, 2 rails, 3 drawers in all, tier-0 flat fronts.
  const first: StorageInterior = { bays: [{ zones: [z({ kind: 'DRAWERS', n: 2, h: 400, front: 'DOOR' }), z({ kind: 'HANG', h: 1200, front: 'DOOR' }), z({ kind: 'SHELVES', n: 3, front: 'DOOR' })] }] };
  const second: StorageInterior = { bays: [{ zones: [z({ kind: 'DRAWERS', n: 1, h: 300, front: 'DOOR' }), z({ kind: 'HANG', h: 1300, front: 'DOOR' }), z({ kind: 'SHELVES', n: 3, front: 'DOOR' })] }] };
  const hinged = [
    storageMember('a', 'r', 0, 'wardrobe', { width: 0.9, height: 2.4, depth: 0.58 }, { interior: first }),
    storageMember('b', 'r', 0.9, 'wardrobe', { width: 0.9, height: 2.4, depth: 0.58 }, { interior: second }),
  ];
  const plinth: RunCostLine = { runId: 'r', kind: 'BASE', lineId: 'storage', plinth: { finish: null, lengthM: 1.8, returns: 0 } };

  it('hinged wardrobe: every line follows its rate, the total is about 26-27 k TL excl. KDV (about 32 k incl.)', () => {
    const p = price(hinged, [plinth]);
    const sum = (key: string) => p.lines.reduce((total, l) => total + (l.parts?.[key] ?? 0), 0);
    const clear = 0.9 - 2 * 0.018;
    expect(sum('carcass')).toBe(2 * Math.round(tl(2800) * 0.9 * 2.4));
    expect(sum('base')).toBe(tl(2000));
    expect(sum('drawers')).toBe(3 * tl(1200));
    expect(sum('handles')).toBe(4 * 15_000);
    near(sum('shelves'), 6 * clear * tl(300), 0.01);
    near(sum('rails'), 2 * clear * tl(350), 0.03);
    // Doors take the elevation less the plinth zone and the gaps: 85-100 % of 1.8 x 2.4 m at 1.400 TL/m².
    expect(sum('fronts')).toBeGreaterThan(0.85 * 1.8 * 2.4 * tl(1400));
    expect(sum('fronts')).toBeLessThanOrEqual(1.8 * 2.4 * tl(1400));
    expect(p.lines.find((l) => l.kind === 'plinth')!.kurus).toBe(Math.round(tl(350) * 1.8));
    expect(p.mid).toBeGreaterThan(tl(26_000));
    expect(p.mid).toBeLessThan(tl(27_500));
    // Incl. KDV 20 %: about 31.5-33 k, in the neighbourhood of the marketplace sample (33.500).
    expect((p.mid * 1.2) / 100).toBeGreaterThan(31_000);
    expect((p.mid * 1.2) / 100).toBeLessThan(33_500);
    expect(p.high - p.low).toBe(2 * Math.round(p.mid * 0.2));
    // The figure quoted in the spec (§7.7, 09j as-built); the line checks above are what derive it.
    expect(p.mid).toBe(2_684_486); // 26.844,86 TL ≈ 26.845
  });
  it('sliding wardrobe, 2 panels, 1.80 x 2.50 x 0.65 m: about 33-35 k TL excl. KDV (about 41 k incl.)', () => {
    const interior: StorageInterior = {
      bays: [
        { zones: [z({ kind: 'DRAWERS', n: 2, h: 400, front: 'OPEN' }), z({ kind: 'HANG', h: 1300, front: 'OPEN' }), z({ kind: 'SHELVES', n: 3, front: 'OPEN' })] },
        { zones: [z({ kind: 'DRAWERS', n: 1, h: 300, front: 'OPEN' }), z({ kind: 'HANG', h: 1300, front: 'OPEN' }), z({ kind: 'SHELVES', n: 3, front: 'OPEN' })] },
      ],
    };
    const item = storageMember('s', 'r', 0, 'sliding', { width: 1.8, height: 2.5, depth: 0.65 }, { options: { panels: 2 }, interior });
    const p = price([item], [plinth]);
    const q = p.lines.find((l) => l.itemId === 's')!.parts!;
    expect(q.carcass).toBe(Math.round(tl(2800) * 1.8 * 2.5));
    expect([q.base, q.sliding, q.drawers, q.handles]).toEqual([tl(1500), 2 * tl(3500), 3 * tl(1200), 0]);
    near(q.track!, 1.8 * tl(900), 0.03);
    expect(p.mid).toBeGreaterThan(tl(33_000));
    expect(p.mid).toBeLessThan(tl(36_000));
    expect((p.mid * 1.2) / 100).toBeGreaterThan(39_500);
    expect((p.mid * 1.2) / 100).toBeLessThan(43_000);
    // The sliding system costs more than the hinged one of the same width by the panel and track lines and the dearer carcass.
    const hingedMid = price(hinged, [plinth]).mid;
    expect(p.mid).toBeGreaterThan(hingedMid);
    // The figure quoted in the spec (§7.7, 09j as-built).
    expect(p.mid).toBe(3_493_603); // 34.936,03 TL ≈ 34.936
  });
});

describe('the catalogue helper stays usable', () => {
  it('a storage catalogue built with another line id still prices (the card is not keyed by line)', () => {
    expect(referencePrice({ items: [wardrobe()] }, widened(storageCatalog({ lineId: 'other' })), [], KITCHEN, CARD).mid).toBeGreaterThan(0);
  });
});

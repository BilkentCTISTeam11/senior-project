/** CV3-05a5a — reference price: integer contract, tiers, goldens of the three market sanity kitchens, opt-in estimate. */
import { describe, expect, it } from 'vitest';
import { lineOptionsPriceIssues, RateCardV1Schema, RENODA_REFERENCE_CARD_V1 as CARD, type PlacedItem, type RateCardV1 } from '@keyif/scene-schema';
import { summarizeCost } from '../cost';
import { CATALOG, LINE, lineMember } from './parts.testkit';
import { rectRoom, sceneOf } from './runs.testkit';
import { frontHeightMm, optionTier, priceDelta, referencePrice, tierRate, toMm } from './referencePrice';
import type { RunCostLine } from './runCost';
import { referencePrice as referencePricePre09j } from './referencePrice.pre09j.testkit';
import { RENODA_STORAGE_REFERENCE_CARD_V1 as STORAGE_CARD } from '@keyif/scene-schema';

interface Look { front?: string; handle?: string; carcass?: string }
/** A run member of `product` at `width` with the given finish ids. */
const mod = (id: string, product: string, width: number, look: Look = {}, options: Record<string, string | number | boolean> = {}): PlacedItem => {
  const base = lineMember(id, 'r', 0, product, { size: { width }, options });
  return { ...base, config: { ...base.config!, ...(look.front ? { frontFinish: look.front } : {}), ...(look.handle ? { handle: look.handle } : {}), ...(look.carcass ? { carcass: look.carcass } : {}) } };
};
const scene = (items: PlacedItem[]) => ({ items });
const worktopLine = (lengthM: number, finish: string | null, extra: Partial<RunCostLine> = {}): RunCostLine => ({
  runId: 'r', kind: 'BASE', lineId: 'renoda', worktop: { finish, lengthM, areaM2: 0, slabs: 1, joints: 0, cornerJoints: 0, cutouts: [] }, ...extra,
});
const price = (items: PlacedItem[], runLines: RunCostLine[] = [], card: RateCardV1 = CARD) => referencePrice(scene(items), CATALOG, runLines, card);
const one = (product: string, width: number, look: Look = {}) => price([mod('m', product, width, look)]).mid;
const TRY = (kurus: number) => kurus / 100;

describe('RateCardV1', () => {
  it('the Renoda card parses, carries its approval date and the approved spread', () => {
    expect(RateCardV1Schema.safeParse(CARD).success).toBe(true);
    expect(CARD).toMatchObject({ cardVersion: 'renoda-ref-2026-11-07', effectiveFrom: '2026-11-07', source: 'renoda', spreadBp: 1500 });
  });
  it('rejects malformed cards', () => {
    const bad = (patch: object) => RateCardV1Schema.safeParse({ ...CARD, ...patch }).success;
    expect(bad({ spreadBp: 1.5 })).toBe(false);
    expect(bad({ plinthPerMKurus: -1 })).toBe(false);
    expect(bad({ plinthPerMKurus: 3.5 })).toBe(false);
    expect(bad({ extra: 1 })).toBe(false);
    expect(bad({ tiers: { ...CARD.tiers, worktop: {} } })).toBe(false);
    expect(bad({ tiers: { ...CARD.tiers, carcass: { x: { perMetreKurus: 1 } } } })).toBe(false);
    // Tier "0" is required in every table (an untiered option prices as tier 0).
    const without0 = <K extends keyof RateCardV1['tiers']>(kind: K) => {
      const { '0': _zero, ...rest } = CARD.tiers[kind] as Record<string, unknown>;
      return { tiers: { ...CARD.tiers, [kind]: rest } };
    };
    for (const kind of ['frontFinish', 'handle', 'carcass', 'worktop'] as const) expect(bad(without0(kind))).toBe(false);
    expect(bad({ effectiveFrom: '2026-13-45' })).toBe(false);
    expect(bad({ effectiveFrom: '2026-02-30' })).toBe(false);
    expect(bad({ effectiveFrom: '2026-11-07' })).toBe(true);
    const { BASE: _dropped, ...fewer } = CARD.modules;
    expect(bad({ modules: fewer })).toBe(false);
  });
  it('stores the approved rates in kuruş (excl. KDV)', () => {
    expect(CARD.modules.BASE).toMatchObject({ baseKurus: 40_000, perMetreWidthKurus: 190_000 });
    expect(CARD.tiers.frontFinish['3']).toEqual({ perM2Kurus: 800_000 });
    expect(CARD.tiers.handle['1']).toEqual({ unit: 'metre', rateKurus: 110_000 });
    expect([CARD.plinthPerMKurus, CARD.cornicePerMKurus]).toEqual([35_000, 45_000]);
  });
});

describe('handle unit rule (review M-1)', () => {
  it('the Renoda line data meets it: gola is the only per-metre handle', () => {
    expect(lineOptionsPriceIssues(LINE.options, CARD)).toEqual([]);
    const metre = LINE.options.handle.filter((o) => tierRate(CARD.tiers.handle, o.tier).unit === 'metre').map((o) => o.id);
    expect(metre).toEqual(['gola']);
  });
  it('flags a piece handle at the per-metre tier and gola outside it', () => {
    const add = (o: object) => ({ ...LINE.options, handle: [...LINE.options.handle, { labelTr: 'x', labelEn: 'x', ...o } as never] });
    expect(lineOptionsPriceIssues(add({ id: 'knob-brass', materialKey: 'handle.knob-brass', tier: 1 }), CARD)).toEqual([{ path: 'handle.knob-brass', code: 'metre-tier-not-gola' }]);
    expect(lineOptionsPriceIssues(add({ id: 'gola-2', materialKey: 'handle.gola', tier: 0 }), CARD)).toEqual([{ path: 'handle.gola-2', code: 'gola-not-metre' }]);
    // an untiered handle is tier 0 (per piece); a tier above the table prices at the highest tier (piece)
    expect(lineOptionsPriceIssues(add({ id: 'plain' }), CARD)).toEqual([]);
    expect(lineOptionsPriceIssues(add({ id: 'far', tier: 9 }), CARD)).toEqual([]);
  });
});

describe('input bounds (review m-1, m-2)', () => {
  it('counts are whole numbers 0..100; anything else counts as 0', () => {
    const drawers = (n: number) => price([mod('d', 'drawer', 0.6, {}, { drawers: n })]).lines[0]!.parts!.handle;
    expect(drawers(3)).toBe(45_000);
    for (const bad of [2.5, -1, 101, 1e300, Number.NaN, Infinity]) expect(drawers(bad)).toBe(0);
    for (const line of price([mod('d', 'drawer', 0.6, {}, { drawers: 2.5 })]).lines) expect(Number.isInteger(line.kurus)).toBe(true);
  });
  it('a non-finite size or length throws instead of propagating NaN', () => {
    expect(() => price([], [worktopLine(Number.NaN, 'oak')])).toThrow(RangeError);
    expect(() => price([mod('m', 'base', Number.POSITIVE_INFINITY)])).toThrow(RangeError);
  });
  it('tierRate on an empty table throws a clear error; a non-finite tier is tier 0', () => {
    expect(() => tierRate({}, 0)).toThrow(/empty/);
    expect(tierRate({ '0': 1, '2': 5 }, Number.NaN)).toBe(1);
  });
});

describe('tier-0 defaults and hidden options (review m-8, m-9)', () => {
  it('the renderer slot defaults of the reference line are tier 0, so an unknown id prices as it renders', () => {
    const tierOf = (kind: 'frontFinish' | 'handle' | 'carcass' | 'worktop', id: string) => optionTier(LINE.options, kind, id);
    expect([tierOf('frontFinish', 'white-matt'), tierOf('handle', 'bar-steel'), tierOf('carcass', 'white'), tierOf('worktop', 'white-stone')]).toEqual([0, 0, 0, 0]);
  });
  it('a hidden option still prices at its tier, so hiding never changes an existing design', () => {
    const hide = (o: { id: string }) => (o.id === 'lake-green-deep' ? { ...o, hidden: true } : o);
    const lineOptions = { ...LINE.options, frontFinish: LINE.options.frontFinish.map(hide) };
    const catalog = new Map([...CATALOG].map(([k, e]) => [k, { ...e, lineOptions }] as const));
    const item = [mod('m', 'base', 0.6, { front: 'lake-green-deep' })];
    expect(referencePrice(scene(item), catalog, [], CARD).mid).toBe(price(item).mid);
  });
});

describe('integer contract', () => {
  it('converts metres to integer millimetres once', () => {
    expect(toMm(0.86)).toBe(860);
    expect(toMm(0.1 + 0.2)).toBe(300);
    expect(toMm(1.0005)).toBe(1001);
  });
  it('module price per width: BASE tier 0 at 0.6 / 0.8 / 0.9 / 1.2 m (market doc §3 module level)', () => {
    // The doc rounds each module to whole TL; here lines round to the kuruş, so the doc's figures are met within 1 TL.
    const near = (kurus: number, doc: number) => expect(Math.abs(kurus - doc * 100)).toBeLessThan(100);
    [0.6, 0.8, 0.9, 1.2].forEach((w, i) => near(one('base', w), [2655, 3356, 3857, 4910][i]!));
    expect([0.6, 0.8, 0.9, 1.2].map((w) => one('base', w))).toEqual([265_480, 335_640, 385_720, 490_960]);
    near(one('drawer', 0.6), 3695);
    near(one('wall', 0.6), 2195);
    // The doc's tall figure (4.894) assumed a 2.1 m front; the template is 2.17 m with a 0.10 m plinth, so 2.07 m.
    expect(one('tall', 0.6)).toBe(70_000 + 192_000 + Math.round((140_000 * 600 * 2070) / 1e6) + 15_000 + 36_000);
  });
  it('every line and every total is an integer; no float drift on odd widths', () => {
    const items = [0.33, 0.37, 0.41, 0.457, 0.613].map((w, i) => mod(`m${i}`, 'base', w));
    const result = price(items, [worktopLine(1.234, 'oak', { plinth: { finish: null, lengthM: 1.234, returns: 0, returnsLengthM: 0.0004 } })]);
    for (const line of result.lines) {
      expect(Number.isInteger(line.kurus)).toBe(true);
      for (const v of Object.values(line.parts ?? {})) expect(Number.isInteger(v)).toBe(true);
      if (line.parts) expect(Object.values(line.parts).reduce((s, v) => s + v, 0)).toBe(line.kurus);
    }
    expect(result.mid).toBe(result.lines.reduce((s, l) => s + l.kurus, 0));
    expect([result.low, result.high].every(Number.isInteger)).toBe(true);
  });
  it('rounds per line, not per total (width 0.457 m)', () => {
    const [line] = price([mod('m', 'base', 0.457)]).lines;
    expect(line!.parts).toEqual({
      base: 40_000,
      width: Math.round((190_000 * 457) / 1000),
      drawers: 0,
      shelves: 0,
      slot: 0,
      front: Math.round((140_000 * 457 * 720) / 1_000_000),
      handle: 15_000,
      carcass: Math.round((60_000 * 457) / 1000),
    });
  });
  it('the band is mid ± round(mid · spreadBp / 10000)', () => {
    const r = price([mod('m', 'base', 0.45)]);
    const spread = Math.round((r.mid * 1500) / 10_000);
    expect([r.low, r.high]).toEqual([r.mid - spread, r.mid + spread]);
    const none = referencePrice(scene([mod('m', 'base', 0.45)]), CATALOG, [], { ...CARD, spreadBp: 0 });
    expect([none.low, none.mid, none.high]).toEqual([r.mid, r.mid, r.mid]);
    expect(r.low).toBeLessThan(r.mid);
    expect(r.cardVersion).toBe(CARD.cardVersion);
  });
});

describe('tiers', () => {
  it('an option without a tier, an unknown id and no finish all price as tier 0', () => {
    const at0 = one('base', 0.6, { front: 'white-matt' });
    expect(optionTier(LINE.options, 'frontFinish', undefined)).toBeUndefined();
    expect(one('base', 0.6)).toBe(at0);
    expect(one('base', 0.6, { front: 'no-such-finish' })).toBe(at0);
    const untiered = { ...LINE.options, frontFinish: LINE.options.frontFinish.map(({ tier: _tier, ...rest }) => rest) };
    const catalog = new Map([...CATALOG].map(([k, e]) => [k, { ...e, lineOptions: untiered }] as const));
    const withTier = referencePrice(scene([mod('m', 'base', 0.6, { front: 'lake-green-deep' })]), catalog, [], CARD);
    expect(withTier.mid).toBe(at0);
  });
  it('a tier absent from the card prices at the highest defined tier, never at 0', () => {
    // carcass has no tier 3 in the card: black-matt is tier 2 and would equal tier 2; force a tier-3 carcass via a catalogue.
    const lineOptions = { ...LINE.options, carcass: [...LINE.options.carcass, { id: 'x3', labelTr: 'x', labelEn: 'x', tier: 3 }] };
    const catalog = new Map([...CATALOG].map(([k, e]) => [k, { ...e, lineOptions }] as const));
    const tier3 = referencePrice(scene([mod('m', 'base', 0.6, { carcass: 'x3' })]), catalog, [], CARD).mid;
    const tier2 = one('base', 0.6, { carcass: 'black-matt' });
    expect(tier3).toBe(tier2);
    expect(tier3).toBeGreaterThan(one('base', 0.6));
    expect(tierRate({ '0': 1, '2': 5 }, 7)).toBe(5);
    expect(tierRate({ '1': 4, '2': 5 }, undefined)).toBe(5); // unparsed table without tier 0 (a parsed card always has it)
    expect(tierRate({ '0': 1, '2': 5 }, 1)).toBe(5);
    expect(tierRate({ '0': 1, '2': 5 }, 0)).toBe(1);
    // a worktop tier above the card's last one
    const worktopOptions = { ...LINE.options, worktop: [...LINE.options.worktop, { id: 'w9', labelTr: 'x', labelEn: 'x', tier: 9 }] };
    const wc = new Map([...CATALOG].map(([k, e]) => [k, { ...e, lineOptions: worktopOptions }] as const));
    expect(referencePrice(scene([]), wc, [worktopLine(1, 'w9')], CARD).mid).toBe(1_300_000);
  });
  it('options keep their order of price: fronts 0 < 1 < 2 < 3 on the real line data', () => {
    const f = (id: string) => one('base', 0.6, { front: id });
    expect(f('white-matt')).toBeLessThan(f('oak-light'));
    expect(f('oak-light')).toBeLessThan(f('lake-white-silk'));
    expect(f('lake-white-silk')).toBeLessThan(f('lake-green-deep'));
  });
  it('gola is priced per metre of width, a piece handle per piece', () => {
    const gola = price([mod('m', 'base', 0.9, { handle: 'gola' })]).lines[0]!.parts!;
    expect(gola.handle).toBe(Math.round((110_000 * 900) / 1000));
    const bar = price([mod('m', 'base', 0.9, { handle: 'bar-gold' })]).lines[0]!.parts!;
    expect(bar.handle).toBe(35_000 * 2); // round(0.9 / 0.6) = 2 pieces
    const drawer = price([mod('m', 'drawer', 0.6, { handle: 'bar-gold' })]).lines[0]!.parts!;
    expect(drawer.handle).toBe(35_000 * 3); // drawers default 3
  });
});

describe('what is priced', () => {
  it('fillers and end panels by width only; open shelves have no front or handle; a panel-only wall filler no handle', () => {
    expect(price([mod('f', 'filler', 0.1)]).lines[0]!.parts).toEqual({ base: 0, width: 7000, drawers: 0, shelves: 0, slot: 0 });
    expect(price([mod('e', 'endPanel', 0.018)]).lines[0]!.parts).toMatchObject({ width: Math.round((80_000 * 18) / 1000) });
    expect(Object.keys(price([mod('s', 'shelf', 0.6)]).lines[0]!.parts!)).toEqual(['base', 'width', 'drawers', 'shelves', 'slot', 'carcass']);
    expect(Object.keys(price([mod('p', 'wallFiller', 0.1)]).lines[0]!.parts!)).toEqual(['base', 'width', 'drawers', 'shelves', 'slot', 'front', 'carcass']);
  });
  it('captured or unconfigured items and unknown templates are ignored', () => {
    const plain: PlacedItem = { ...mod('p', 'base', 0.6), config: undefined };
    const unknown = { ...mod('u', 'base', 0.6), productId: 'not-a-template' };
    expect(price([plain, unknown]).lines).toEqual([]);
  });
  it('slotted host: the slot fee applies per guest', () => {
    const card = { ...CARD, modules: { ...CARD.modules, BASE: { ...CARD.modules.BASE, slotFeeKurus: 5_000, perShelfKurus: 100, perDrawerKurus: 1 } } };
    const host = mod('h', 'oven', 0.6);
    const guest: PlacedItem = { ...mod('g', 'base', 0.6), config: undefined, slot: { hostItemId: 'h', key: 'firin' } };
    const r = referencePrice(scene([host, guest]), CATALOG, [], card);
    expect(r.lines[0]!.parts).toMatchObject({ slot: 5_000, drawers: 1, shelves: 0 });
  });
  it('run lines: worktop by finish tier, plinth and cornice with returns', () => {
    const r = price([], [
      worktopLine(2, 'oak', { plinth: { finish: null, lengthM: 2, returns: 1, returnsLengthM: 0.5 } }),
      { runId: 'w', kind: 'WALL', lineId: 'renoda', cornice: { finish: null, lengthM: 3, heightM: 0.06 } },
      worktopLine(2, 'white-quartz', { runId: 'q' }),
    ]);
    expect(r.lines.map((l) => [l.kind, l.runId, l.kurus])).toEqual([
      ['worktop', 'r', 480_000],
      ['plinth', 'r', 87_500],
      ['cornice', 'w', 135_000],
      ['worktop', 'q', 1_800_000],
    ]);
  });
  it('a worktop with no finish prices as tier 0', () => {
    expect(price([], [worktopLine(1, null)]).mid).toBe(240_000);
  });
});

describe('front height (the 0.72 m assumption of the market doc)', () => {
  const entry = CATALOG.get('base')!;
  it('equals the doc for base and wall modules and 2.07 m for a 2.17 m tall unit', () => {
    expect(frontHeightMm('BASE', 0.86, entry)).toBe(720); // 0.86 − plinthH 0.10 − worktopT 0.04
    expect(frontHeightMm('BASE_CORNER_L', 0.86, entry)).toBe(720);
    expect(frontHeightMm('WALL', 0.72, entry)).toBe(720);
    expect(frontHeightMm('TALL', 2.17, entry)).toBe(2070); // doc assumed 2.1
  });
});

describe('priceDelta', () => {
  it('equals price(after) − price(before) for a look change, all three figures', () => {
    const before = [mod('a', 'base', 0.6), mod('b', 'drawer', 0.8), mod('c', 'wall', 0.6)];
    const after = before.map((i) => ({ ...i, config: { ...i.config!, frontFinish: 'lake-green-deep', handle: 'gola' } }));
    const d = priceDelta(scene(before), scene(after), CATALOG, [], CARD);
    const a = price(before);
    const b = price(after);
    expect(d).toEqual({ low: b.low - a.low, mid: b.mid - a.mid, high: b.high - a.high, cardVersion: CARD.cardVersion });
    expect(d.mid).toBeGreaterThan(0);
    expect(Number.isInteger(d.mid)).toBe(true);
  });
  it('a worktop change moves through the run lines after the change', () => {
    const d = priceDelta(scene([]), scene([]), CATALOG, [worktopLine(3, 'white-stone')], CARD, [worktopLine(3, 'white-quartz')]);
    expect(d.mid).toBe(Math.round((900_000 * 3000) / 1000) - Math.round((240_000 * 3000) / 1000));
  });
  it('is zero without a change', () => {
    const s = scene([mod('a', 'base', 0.6)]);
    expect(priceDelta(s, s, CATALOG, [], CARD)).toMatchObject({ low: 0, mid: 0, high: 0 });
  });
});

// ───────────────────────────── goldens: the three sanity kitchens of the market doc §3 ─────────────────────────────

const row = (specs: [string, number][], look: Look) => specs.map(([product, width], i) => mod(`${product}${i}`, product, width, look));
const total = (items: PlacedItem[], runLines: RunCostLine[]) => price(items, runLines);

describe('golden kitchens (market doc §3; excl. KDV; before the ±15 % band)', () => {
  it('A: 3 m straight, entry — doc 33.588', () => {
    const items = [
      ...row([['base', 0.4], ['drawer', 0.6], ['sink', 0.8], ['base', 0.6], ['base', 0.6]], { front: 'white-matt', handle: 'bar-steel', carcass: 'white' }),
      ...row([['wall', 0.6], ['wall', 0.6], ['wall', 0.6], ['wall', 0.6], ['wall', 0.6]], { front: 'white-matt', handle: 'bar-steel', carcass: 'white' }),
    ];
    const r = total(items, [worktopLine(3, 'white-stone', { plinth: { finish: null, lengthM: 3, returns: 0 } })]);
    expect(TRY(r.mid)).toBe(33_588);
    expect([r.low, r.high]).toEqual([2_854_980, 3_862_620]);
  });
  it('B: 4.2 m L, mid — doc 67.707', () => {
    const look = { front: 'oak-light', handle: 'bar-black', carcass: 'anthracite' };
    const items = [
      ...row([['cornerL', 0.9], ['drawer', 0.6], ['sink', 0.8], ['base', 0.6], ['drawer', 0.6], ['base', 0.6], ['filler', 0.1]], look),
      ...row([['wallCorner', 0.6], ['wall', 0.6], ['wall', 0.6], ['wall', 0.6], ['wall', 0.6]], look),
      ...row([['fridge', 0.6]], look),
    ];
    const r = total(items, [worktopLine(4.2, 'black-compact', { plinth: { finish: null, lengthM: 4.2, returns: 0 } }), { runId: 'w', kind: 'WALL', lineId: 'renoda', cornice: { finish: null, lengthM: 4.2, heightM: 0.06 } }]);
    // Doc 67.707. The only difference is the fridge tower: the doc used a 2.1 m front, the template gives 2.07 m
    // (2.17 − plinth 0.10): tier 1 front 2.600 TL/m² × 0.6 m × 0.03 m = 46.8 TL less (the doc rounds to whole TL).
    expect(r.mid).toBe(6_766_040);
    expect(Math.abs(6_770_700 - r.mid - 4_680)).toBeLessThan(100);
  });
  it('C: U premium — doc 206.410', () => {
    const look = { front: 'lake-green-deep', handle: 'gola', carcass: 'black-matt' };
    const items = [
      ...row([['cornerL', 0.9], ['drawer', 0.8], ['sink', 0.8], ['drawer', 0.6], ['cornerL', 0.9], ['drawer', 0.8], ['base', 0.6]], look),
      ...row([['wallCorner', 0.6], ['wall', 0.6], ['wall', 0.6], ['wall', 0.6], ['wall', 0.6], ['wall', 0.6]], look),
      ...row([['tallOven', 0.6], ['fridge', 0.6]], look),
    ];
    const r = total(items, [worktopLine(5.4, 'porcelain-marble', { plinth: { finish: null, lengthM: 5.4, returns: 0 } }), { runId: 'w', kind: 'WALL', lineId: 'renoda', cornice: { finish: null, lengthM: 5.4, heightM: 0.06 } }]);
    // Doc 206.410. Two tall units at 2.07 m instead of 2.1 m: 8.000 TL/m² × 0.6 m × 0.03 m × 2 = 288 TL less.
    expect(r.mid).toBe(20_612_200);
    expect(20_641_000 - r.mid).toBe(2 * Math.round((800_000 * 600 * 30) / 1e6));
  });
});

// ───────────────────────────── summarizeCost: the estimate is opt-in ─────────────────────────────

describe('summarizeCost estimate', () => {
  const room = rectRoom(4, 3);
  const items = [mod('a', 'base', 0.6, { front: 'oak-light' }), mod('b', 'wall', 0.6)];
  const sc = sceneOf(items, []);
  const products = new Map();

  it('no card → no estimate key at all, even with templates', () => {
    const cost = summarizeCost(sc, products, room, CATALOG);
    expect('estimate' in cost).toBe(false);
  });
  it('total, vendors and every other field are byte-identical with and without an estimate', () => {
    const plain = summarizeCost(sc, products, room, CATALOG);
    const { estimate, ...rest } = summarizeCost(sc, products, room, CATALOG, undefined, { estimate: CARD });
    expect(JSON.stringify(rest)).toBe(JSON.stringify(plain));
    expect(estimate).toEqual(referencePrice(sc, CATALOG, plain.runLines ?? [], CARD));
    expect(estimate!.mid).toBeGreaterThan(0);
    expect(plain.total).toBe(0);
  });
  it('does not infer a card from the templates, and runLines:false leaves the run lines out of the estimate', () => {
    expect(summarizeCost(sc, products, room, CATALOG, undefined, { runLines: false }).estimate).toBeUndefined();
    const est = summarizeCost(sc, products, room, CATALOG, undefined, { runLines: false, estimate: CARD }).estimate!;
    expect(est.lines.every((l) => l.kind === 'module')).toBe(true);
  });
  it('without templates the estimate is empty (nothing to tier or size)', () => {
    expect(summarizeCost(sc, products, room, undefined, undefined, { estimate: CARD }).estimate).toMatchObject({ mid: 0, lines: [] });
  });
});

// ───────────────────────────── CV3-09j: kitchen output unchanged (differential against the pre-09j function) ─────────────────────────────

describe('kitchen-only scenes price byte-identically to the pre-09j referencePrice', () => {
  const golden: [string, PlacedItem[], RunCostLine[]][] = [
    ['A', row([['base', 0.4], ['drawer', 0.6], ['sink', 0.8], ['base', 0.6], ['wall', 0.6]], { front: 'white-matt', handle: 'bar-steel', carcass: 'white' }),
      [worktopLine(3, 'white-stone', { plinth: { finish: null, lengthM: 3, returns: 0 } })]],
    ['B', row([['cornerL', 0.9], ['drawer', 0.6], ['filler', 0.1], ['wallCorner', 0.6], ['fridge', 0.6]], { front: 'oak-light', handle: 'bar-black', carcass: 'anthracite' }),
      [worktopLine(4.2, 'black-compact', { plinth: { finish: null, lengthM: 4.2, returns: 0 } }), { runId: 'w', kind: 'WALL', lineId: 'renoda', cornice: { finish: null, lengthM: 4.2, heightM: 0.06 } }]],
    ['C', row([['cornerL', 0.9], ['drawer', 0.8], ['sink', 0.8], ['tallOven', 0.6], ['fridge', 0.6], ['wall', 0.6]], { front: 'lake-green-deep', handle: 'gola', carcass: 'black-matt' }),
      [worktopLine(5.4, 'porcelain-marble', { plinth: { finish: null, lengthM: 5.4, returns: 0 } }), { runId: 'w', kind: 'WALL', lineId: 'renoda', cornice: { finish: null, lengthM: 5.4, heightM: 0.06 } }]],
    ['odd widths, unknown finishes', [mod('x', 'base', 0.457, { front: 'nope', handle: 'nope' }), mod('y', 'drawer', 0.333)], [worktopLine(0.79, null)]],
    ['empty', [], []],
  ];
  for (const [name, items, runLines] of golden) {
    it(`${name}: identical with the kitchen card alone and with the storage card too`, () => {
      const before = JSON.stringify(referencePricePre09j(scene(items), CATALOG, runLines, CARD));
      expect(JSON.stringify(referencePrice(scene(items), CATALOG, runLines, CARD))).toBe(before);
      expect(JSON.stringify(referencePrice(scene(items), CATALOG, runLines, CARD, STORAGE_CARD))).toBe(before);
    });
  }
  it('summarizeCost: the kitchen-only estimate is identical with and without the storage card', () => {
    const sc = sceneOf(golden[0]![1], []);
    const a = summarizeCost(sc, new Map(), rectRoom(4, 3), CATALOG, undefined, { estimate: CARD });
    const b = summarizeCost(sc, new Map(), rectRoom(4, 3), CATALOG, undefined, { estimate: CARD, estimateStorage: STORAGE_CARD });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(a.estimate)).toBe(JSON.stringify(referencePricePre09j(sc, CATALOG, a.runLines ?? [], CARD)));
  });
});

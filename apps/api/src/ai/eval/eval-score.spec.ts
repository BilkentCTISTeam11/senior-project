import { emptyScene } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { ProposalCore } from '../propose/propose.types';
import { planSlots, type SlotPlan } from '../propose/slots';
import { World } from '../propose/__fixtures__/world';
import { categoryKey } from '../../../test/live/eval/catalogue';
import {
  budgetFit, cellRelations, cheapPicks, composite, compositeCandidates, coverageOf, e6Metrics, entersScore, expectMet, hardGates, histogram, isFailure, ledgerStats,
  rowsFromCandidates, rowsFromCore, unplacedStats, type ReEval,
} from '../../../test/live/eval/score';
import { briefOut } from './support';

const room = new World().room;
const plan = (): SlotPlan => planSlots({
  brief: briefOut({
    slots: [
      { category: 'kanepe', surfaceTarget: 'NONE', count: 1, priority: 5, mustHave: true },
      { category: 'sandalye', surfaceTarget: 'NONE', count: 4, priority: 3, mustHave: false },
      { category: 'hali', surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false },
      { category: 'bitki', surfaceTarget: 'NONE', count: 1, priority: 1, mustHave: false },
      { category: 'parke', surfaceTarget: 'FLOOR', count: 1, priority: 3, mustHave: false },
      { category: 'boya', surfaceTarget: 'WALL', count: 1, priority: 3, mustHave: false },
      { category: 'kapi', surfaceTarget: 'NONE', count: 1, priority: 2, mustHave: false, named: true },
    ],
  }) as never,
  room, pinnedCategories: new Set(), maxNewItems: 15,
});

type CoreSlot = ProposalCore['slots'][number];
const slotOf = (p: SlotPlan, category: string, over: Partial<CoreSlot> = {}): CoreSlot => {
  const s = p.slots.find((x) => x.category === category)!;
  return { slotId: s.slotId, layer: s.layer, category, status: 'UNPLACED', productId: null, variantId: null, itemIds: [], unitPrice: null, rationale: null, ...over };
};
const coreOf = (slots: CoreSlot[], extra: Partial<ProposalCore> = {}): ProposalCore => ({
  designId: 'd', baseVersion: 1, mode: 'FULL_ROOM', summary: { roomType: 'LIVING', style: [], title: 't' }, scene: emptyScene('r'), aiItemIds: slots.flatMap((s) => s.itemIds),
  cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, band: { min: 20_000, max: 80_000, proposalTotal: 50_000, withinMax: true, belowMin: false, downgrades: [] },
  slots, unplaced: [], warnings: [], unlitFixtureItemIds: [], ...extra,
});

describe('coverage by instance', () => {
  const p = plan();
  const rows = () => rowsFromCore(p, coreOf([
    slotOf(p, 'kanepe', { status: 'PLACED', itemIds: ['i1'] }),
    slotOf(p, 'sandalye', { status: 'PLACED', itemIds: ['i2'] }), // 1 of 4 chairs
    slotOf(p, 'hali'),
    slotOf(p, 'parke', { status: 'FINISH' }),
    slotOf(p, 'boya'),
  ]));

  it('places 1 of 4 chairs for 1/4 and counts a finish as 1 or 0', () => {
    const c = coverageOf(rows(), ['kanepe', 'sandalye', 'hali'], new Set());
    // kanepe 1/1, sandalye 1/4, hali 0/1, bitki 0/1, parke 1/1, boya 0/1, kapi 0/1 -> 3 of 10 instances... computed exactly below
    const requested = 1 + 4 + 1 + 1 + 1 + 1 + 1;
    expect(c.slotCoverage).toBeCloseTo((1 + 1 + 0 + 0 + 1 + 0 + 0) / requested, 10);
    expect(c.essentialCoverage).toBeCloseTo(2 / 3, 10);
    expect(c.requestedInstances).toBe(1 + 4 + 1 + 1); // object slots only (kanepe, sandalye, hali, bitki); finishes and openings are not counted
  });

  it('per layer and layerCoverage use requested layers only', () => {
    const c = coverageOf(rows(), ['kanepe'], new Set());
    expect(c.layers.FLOOR).toEqual({ placed: 1, requested: 1 });
    expect(c.layers.WALL).toEqual({ placed: 0, requested: 1 });
    expect(c.layers.CEILING).toEqual({ placed: 0, requested: 0 });
    expect(c.layers.FURNITURE!.requested).toBe(5);
    // requested layers: FLOOR, WALL, DOOR, TEXTILE, FURNITURE; placed >= 1 in FLOOR, FURNITURE
    expect(c.layerCoverage).toBeCloseTo(2 / 5, 10);
  });

  it('the Adj variants drop categories that have no eligible product at all (no room type involved)', () => {
    const empty = new Set([categoryKey('bitki', 'OBJECT')]);
    const plain = coverageOf(rows(), ['kanepe', 'bitki'], new Set());
    const adj = coverageOf(rows(), ['kanepe', 'bitki'], empty);
    expect(plain.essentialCoverage).toBe(0.5);
    expect(adj.essentialCoverageAdj).toBe(1);
    expect(adj.slotCoverageAdj).toBeGreaterThan(plain.slotCoverageAdj);
    expect(adj.slotCoverage).toBe(plain.slotCoverage);
    // A NO_MATCH whose category is non-empty stays in the denominator.
    expect(coverageOf(rows(), ['hali'], empty).essentialCoverageAdj).toBe(0);
  });

  it('dropped plan slots count as requested and never as placed', () => {
    const dropped: SlotPlan = { ...p, dropped: [{ slotId: 's9', category: 'perde', layer: 'TEXTILE', reason: 'NO_WINDOW' }] };
    const r = rowsFromCore(dropped, coreOf([]));
    expect(r.find((x) => x.slotId === 's9')).toMatchObject({ count: 1, placed: 0, finish: false });
    expect(coverageOf(r, ['kanepe'], new Set()).requestedInstances).toBe(coverageOf(rowsFromCore(p, coreOf([])), ['kanepe'], new Set()).requestedInstances + 1);
  });

  it('AI-07 E9e (owner decision 3): a ROOM_FULL instance counts as a missed slot instance, like any other unplaced one', () => {
    const chairs = p.slots.find((x) => x.category === 'sandalye')!;
    const unplaced = [3, 4].map((n) => ({ slotId: chairs.slotId, itemId: `i-${n}`, category: 'sandalye', reason: 'ROOM_FULL' as const, issueCodes: [] }));
    const two = rowsFromCore(p, coreOf([slotOf(p, 'kanepe', { status: 'PLACED', itemIds: ['i1'] }), slotOf(p, 'sandalye', { status: 'PLACED', itemIds: ['c1', 'c2'] })], { unplaced }));
    expect(two.find((x) => x.category === 'sandalye')).toMatchObject({ count: 4, placed: 2 });
    const full = rowsFromCore(p, coreOf([slotOf(p, 'kanepe', { status: 'PLACED', itemIds: ['i1'] }), slotOf(p, 'sandalye', { status: 'PLACED', itemIds: ['c1', 'c2', 'c3', 'c4'] })]));
    expect(coverageOf(two, ['kanepe'], new Set()).slotCoverage).toBeLessThan(coverageOf(full, ['kanepe'], new Set()).slotCoverage);
    expect(unplacedStats(unplaced).unplacedHistogram).toEqual({ ROOM_FULL: 2 });
  });

  it('AI-07 E9g (review finding 3): a BED_HAS_HEADBOARD instance counts as missed, for the slot and the essential term (c19/c35)', () => {
    const bedroom = planSlots({
      brief: briefOut({
        slots: [
          { category: 'yatak', surfaceTarget: 'NONE', count: 1, priority: 5, mustHave: true },
          { category: 'yatak-basligi', surfaceTarget: 'NONE', count: 1, priority: 4, mustHave: true },
          { category: 'komodin', surfaceTarget: 'NONE', count: 2, priority: 3, mustHave: false },
        ],
      }) as never,
      room, pinnedCategories: new Set(), maxNewItems: 15,
    });
    const head = bedroom.slots.find((x) => x.category === 'yatak-basligi')!;
    const unplaced = [{ slotId: head.slotId, itemId: 'i-h', category: 'yatak-basligi', reason: 'BED_HAS_HEADBOARD' as const, issueCodes: [] }];
    const placed = (headboard: boolean) => [
      slotOf(bedroom, 'yatak', { status: 'PLACED', itemIds: ['b1'] }),
      slotOf(bedroom, 'yatak-basligi', headboard ? { status: 'PLACED', itemIds: ['h1'] } : {}),
      slotOf(bedroom, 'komodin', { status: 'PLACED', itemIds: ['n1', 'n2'] }),
    ];
    const skipped = coverageOf(rowsFromCore(bedroom, coreOf(placed(false), { unplaced })), ['yatak', 'yatak-basligi'], new Set());
    const full = coverageOf(rowsFromCore(bedroom, coreOf(placed(true))), ['yatak', 'yatak-basligi'], new Set());
    expect(skipped.essentialCoverage).toBe(1 / 2);
    expect(full.essentialCoverage).toBe(1);
    expect(skipped.slotCoverage).toBeLessThan(full.slotCoverage);
    expect(unplacedStats(unplaced).unplacedHistogram).toEqual({ BED_HAS_HEADBOARD: 1 });
  });

  it('finishes-only OK cells count every object essential as unplaced', () => {
    const r = rowsFromCore(p, coreOf([slotOf(p, 'parke', { status: 'FINISH' }), slotOf(p, 'boya', { status: 'FINISH' })]));
    const c = coverageOf(r, ['kanepe', 'sandalye'], new Set());
    expect(c.essentialCoverage).toBe(0);
    expect(c.slotCoverage).toBeGreaterThan(0);
  });

  it('candidates mode: a slot with candidates is available for all its instances', () => {
    const eligible = new Set(p.slots.filter((s) => ['kanepe', 'sandalye', 'parke'].includes(s.category)).map((s) => s.slotId));
    const r = rowsFromCandidates(p, eligible);
    expect(r.find((x) => x.category === 'sandalye')).toMatchObject({ count: 4, placed: 4 });
    expect(coverageOf(r, ['kanepe', 'sandalye', 'hali'], new Set()).essentialCoverage).toBeCloseTo(2 / 3, 10);
  });
});

describe('composite score, budget fit and hard gates', () => {
  const goodReEval: ReEval = { blockIssues: 0, warnCodes: ['W'], unreachable: 0, total: 50_000, unpriced: [] };
  const core = coreOf([]);

  it('weights 0.40 / 0.30 / 0.15 / 0.15 and a failed gate scores 0', () => {
    expect(composite({ essential: 1, slot: 1, layer: 1, budgetFit: 1 }, true)).toBeCloseTo(1, 10);
    expect(composite({ essential: 0.5, slot: 0.5, layer: 0.5, budgetFit: 0.5 }, true)).toBeCloseTo(0.5, 10);
    expect(composite({ essential: 1, slot: 0, layer: 0, budgetFit: 0 }, true)).toBeCloseTo(0.4, 10);
    expect(composite({ essential: 1, slot: 1, layer: 1, budgetFit: 1 }, false)).toBe(0);
    expect(compositeCandidates({ essential: 1, slot: 1, layer: 1 }, true)).toBeCloseTo(1, 10);
    expect(compositeCandidates({ essential: 1, slot: 1, layer: 1 }, false)).toBe(0);
  });

  it('budgetFit: 1 inside the band, total/min below it, 0 for a failed cell', () => {
    const band = { min: 20_000, max: 80_000 };
    expect(budgetFit(50_000, band, true)).toEqual({ budgetFit: 1, utilisation: 0.625 });
    expect(budgetFit(10_000, band, true).budgetFit).toBe(0.5);
    expect(budgetFit(null, band, false)).toEqual({ budgetFit: 0, utilisation: null });
    expect(budgetFit(90_000, band, true).budgetFit).toBe(0);
  });

  it('all gates hold for a clean cell and each gate fails on its own', () => {
    const band = { max: 80_000 };
    expect(hardGates('OK', core, goodReEval, band).all).toBe(true);
    expect(hardGates('NO_CANDIDATES', null, null, band).all).toBe(false);
    expect(hardGates('OK', core, { ...goodReEval, blockIssues: 1 }, band)).toMatchObject({ noBlockIssues: false, all: false });
    expect(hardGates('OK', core, { ...goodReEval, unreachable: 1 }, band)).toMatchObject({ walkwayOk: false, all: false });
    expect(hardGates('OK', core, { ...goodReEval, total: 80_001 }, band)).toMatchObject({ withinMax: false, all: false });
    expect(hardGates('OK', core, { ...goodReEval, unpriced: ['opening:o1'] }, band)).toMatchObject({ allPriced: false, all: false });
    // core.band.withinMax is a literal true; the re-evaluated total is what counts, and the two totals must agree.
    expect(hardGates('OK', coreOf([], { band: { ...core.band!, proposalTotal: 50_100 } }), goodReEval, band)).toMatchObject({ totalsMatch: false, all: false });
    expect(hardGates('OK', coreOf([], { band: { ...core.band!, proposalTotal: 50_000.005 } }), goodReEval, band).totalsMatch).toBe(true);
  });
});

describe('expectations, failures and histograms', () => {
  it('BUDGET_TOO_LOW briefs are excluded from the score and met only by that failure', () => {
    expect(entersScore('BUDGET_TOO_LOW')).toBe(false);
    expect(entersScore('PLACED')).toBe(true);
    expect(entersScore('PARTIAL_OK')).toBe(true);
    expect(expectMet('BUDGET_TOO_LOW', 'BUDGET_TOO_LOW')).toBe(true);
    expect(expectMet('OK', 'BUDGET_TOO_LOW')).toBe(false);
    expect(expectMet('STOPPED_AT_SELECTION', 'BUDGET_TOO_LOW')).toBe(false);
    expect(expectMet('OK', 'PLACED')).toBeNull();
    expect(isFailure('BUDGET_TOO_LOW', 'BUDGET_TOO_LOW')).toBe(false);
    expect(isFailure('BUDGET_TOO_LOW', 'PLACED')).toBe(true);
    expect(isFailure('NOTHING_PLACED', 'PLACED')).toBe(true);
    expect(isFailure('OK', 'PLACED')).toBe(false);
    expect(isFailure('STOPPED_AT_SELECTION', 'PLACED')).toBe(false);
  });

  it('histograms of unplaced reasons, globally and per category, and the NO_MATCH rate inputs', () => {
    const stat = unplacedStats([
      { category: 'kanepe', reason: 'NO_MATCH' }, { category: 'kanepe', reason: 'NOT_SELECTED' }, { category: 'hali', reason: 'NO_MATCH' }, { category: 'lambader', reason: 'NO_FIT' },
    ]);
    expect(stat.unplacedHistogram).toEqual({ NO_MATCH: 2, NOT_SELECTED: 1, NO_FIT: 1 });
    expect(stat.noMatchSlots).toBe(2);
    expect(stat.noMatchByCategory).toEqual({ kanepe: 1, hali: 1 });
    expect(stat.unplacedByCategory.kanepe).toEqual({ NO_MATCH: 1, NOT_SELECTED: 1 });
    expect(histogram(['a', 'b', 'a'])).toEqual({ a: 2, b: 1 });
  });

  it('cheapPickRate counts object picks below a quarter of the unit budget', () => {
    const p = plan();
    const kanepe = slotOf(p, 'kanepe', { status: 'PLACED', itemIds: ['i1'], productId: 'p1', unitPrice: 1_000 });
    const hali = slotOf(p, 'hali', { status: 'PLACED', itemIds: ['i2'], productId: 'p2', unitPrice: 9_000 });
    const parke = slotOf(p, 'parke', { status: 'FINISH', productId: 'p3', unitPrice: 5 });
    const budgets = new Map([[kanepe.slotId, { unitBudget: 10_000 }], [hali.slotId, { unitBudget: 10_000 }], [parke.slotId, { unitBudget: 10_000 }]]);
    expect(cheapPicks(coreOf([kanepe, hali, parke]), p, budgets)).toEqual({ picks: 2, cheap: 1 });
  });

  it('the cache-neutral token cost ignores cache read and write prices', () => {
    const usage = { rows: [], calls: 2, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 4000, cacheWriteTokens: 2000, costMicroUsd: 321n, durationMs: 10 };
    const s = ledgerStats(usage, 'claude-haiku-5-5');
    expect(s.costUsd).toBeCloseTo(0.000321, 9);
    // (1000 + 4000 + 2000) x 0.1 + 500 x 0.5 = 950 micro-USD at the input and output rates, cache prices ignored
    expect(s.tokenCostUsd).toBeCloseTo(0.00095, 9);
    expect(ledgerStats(usage, 'unknown-model').tokenCostUsd).toBe(0);
  });

  it('AI-07 E10c: stageCosts carry the value-free issues of an invalid output, and only when there are some', () => {
    const row = { feature: 'relations', outcome: 'invalid_output', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 2_000n, durationMs: 5 };
    const usage = {
      rows: [{ ...row, issues: ['$:message:relations unusable', '$:relations:trim:above:UNKNOWN_REF'] }, { ...row, issues: [] }, { ...row, outcome: 'success' }],
      calls: 3, inputTokens: 3, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 6_000n, durationMs: 15,
    };
    const s = ledgerStats(usage, 'claude-haiku-5-5');
    expect(s.stageCosts[0]).toEqual({ feature: 'relations', outcome: 'invalid_output', costUsd: 0.002, durationMs: 5, inputTokens: 1, outputTokens: 1, issues: ['$:message:relations unusable', '$:relations:trim:above:UNKNOWN_REF'] });
    expect(s.stageCosts[1]).not.toHaveProperty('issues');
    expect(s.stageCosts[2]).not.toHaveProperty('issues');
  });
});

describe('AI-07 E6a cell fields', () => {
  const p = plan();
  it('reads unmet, surface wishes, resize suggestions and server causes from the core', () => {
    const parke = { ...slotOf(p, 'parke', { status: 'FINISH' }), wish: { colours: ['gri'], matched: true } };
    const boya = { ...slotOf(p, 'boya', { status: 'FINISH' }), wish: { colours: ['yeşil'], matched: false } };
    const core = coreOf([parke, boya, slotOf(p, 'kanepe')] as never, {
      unmet: ['piyano'], openingResizes: [{ slotId: 's7-o1' }],
      unplaced: [
        { slotId: 'a', itemId: null, category: 'fayans', reason: 'NO_MATCH', cause: 'CATEGORY_EMPTY', issueCodes: [] },
        { slotId: 'b', itemId: null, category: 'bitki', reason: 'NO_MATCH', cause: 'CATEGORY_EMPTY', issueCodes: [] },
        { slotId: 'c', itemId: null, category: 'pencere', reason: 'NO_FIT', issueCodes: [] },
      ],
    } as never);
    expect(e6Metrics(core)).toEqual({ unmetCount: 1, surfaceWish: { wished: 2, matched: 1 }, resizeSuggestions: 1, unplacedCauseHistogram: { CATEGORY_EMPTY: 2 } });
  });

  it('a core without the later E6 fields (or no core) gives zeros', () => {
    const zeros = { unmetCount: 0, surfaceWish: { wished: 0, matched: 0 }, resizeSuggestions: 0, unplacedCauseHistogram: {} };
    expect(e6Metrics(coreOf([slotOf(p, 'kanepe')]))).toEqual(zeros);
    expect(e6Metrics(null)).toEqual(zeros);
  });

  it('relations: the observed counts plus a truncated relations row and a feature with two rows', () => {
    const rows = (list: [string, string][]) => list.map(([feature, outcome]) => ({ feature, outcome, costUsd: 0, durationMs: 0 }));
    const stats = { a5Items: 10, dropped: 1, trimmed: 2, forgotten: 1, nullItemDrops: 1, bare: 2, belowFloor: 1 };
    expect(cellRelations(stats, rows([['brief', 'success'], ['selection', 'success'], ['relations', 'truncated'], ['relations', 'success']])))
      .toEqual({ ...stats, truncated: true, retried: true });
    expect(cellRelations(null, rows([['brief', 'success'], ['selection', 'success']])))
      .toEqual({ a5Items: 0, dropped: 0, trimmed: 0, forgotten: 0, nullItemDrops: 0, bare: 0, belowFloor: 0, truncated: false, retried: false });
  });
});

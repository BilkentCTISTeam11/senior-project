import type { AiLease } from '../ai-lease.service';
import { FakeAi, FakeUsage, World, uuid, type Responder } from '../propose/__fixtures__/world';
import { MemoryBriefCache } from '../../../test/live/eval/replay-ai';
import type { CellContext } from '../../../test/live/eval/run-cell';
import type { EvalBrief } from '../../../test/live/eval/briefs';
import type { CellResult } from '../../../test/live/eval/cell-types';

/** AI-07 E6d: every brief slot carries `colours`; a fixture slot without them gets `[]`. */
const withColours = <T extends { slots: unknown }>(brief: T): T => ({
  ...brief, slots: (brief.slots as Record<string, unknown>[]).map((slot) => ({ colours: [], named: false, ...slot })),
});

/** A brief the scripted model "wrote" for the living-room World. */
export const briefOut = (over: Record<string, unknown> = {}) => withColours({
  onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['gri'] }, lighting: 'WARM_EVENING', baseboard: true,
  budgetShare: { floor: 0.1, wall: 0.05, ceiling: 0.02, openings: 0.08, lighting: 0.1, furniture: 0.55, appliance: 0, textile: 0.1 },
  slots: [
    { category: 'kanepe', surfaceTarget: 'NONE', count: 1, priority: 5, mustHave: true },
    { category: 'tv-unitesi', surfaceTarget: 'NONE', count: 1, priority: 4, mustHave: true },
    { category: 'hali', surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false },
    { category: 'perde', surfaceTarget: 'NONE', count: 1, priority: 2, mustHave: false },
    { category: 'parke', surfaceTarget: 'FLOOR', count: 1, priority: 3, mustHave: false },
    // AI-07 E10e-w: the door stays in the plan only because it is named (an unnamed one is left out); named implies mustHave.
    { category: 'kapi', surfaceTarget: 'NONE', count: 1, priority: 2, mustHave: false, named: true },
  ],
  summary: 'Açık tonlarda sakin bir salon.', unmet: [], ...over,
});

export const selectionResponder: Responder = (request) => {
  const block2 = (request.messages[0]!.content[1] as { text: string }).text;
  const data = JSON.parse(block2.split('\n')[1]!) as { candidates: Record<string, { c: string; priceTry: number }[]> };
  return { picks: Object.entries(data.candidates).map(([slotId, rows]) => ({ slotId, choice: [...rows].sort((a, b) => b.priceTry - a.priceTry)[0]!.c, variant: 'base', reason: 'STYLE_MATCH', note: '' })) };
};

export const relationsResponder: Responder = (request) => {
  const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string; category: string }[] };
  const alias = (cat: string) => trusted.items.find((i) => i.category === cat)?.alias;
  return {
    relations: trusted.items.map((item) => {
      if (item.category === 'kanepe') return { item: item.alias, against: { wallIndex: 1 }, ...(alias('tv-unitesi') ? { facing: alias('tv-unitesi') } : {}) };
      if (item.category === 'tv-unitesi') return { item: item.alias, against: { wallIndex: 3 } };
      if (item.category === 'hali') return { item: item.alias, under: [alias('kanepe')!] };
      if (item.category === 'perde') return { item: item.alias, onWindow: 'o2' };
      return { item: item.alias };
    }),
  };
};

export const happy = (briefOverrides: Record<string, unknown> = {}): Partial<Record<string, Responder>> => ({
  brief: () => briefOut(briefOverrides), selection: selectionResponder, relations: relationsResponder,
});

export const lease: AiLease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };

export const testBrief = (over: Partial<EvalBrief> = {}): EvalBrief => ({
  id: 'b99', text: 'Sakin bir salon', roomHint: 'salon', styleHint: 'modern', bandTier: 'mid', band: { min: 30_000, max: 90_000 }, expect: 'PLACED',
  essentials: ['kanepe', 'tv-unitesi', 'hali'], split: 'train', ...over,
});

export interface UnitRig { ctx: CellContext; world: World; ai: FakeAi; usage: FakeUsage; cache: MemoryBriefCache; rigsMade: () => number }

/** A runCell context over the DB-free `World` with a scripted provider: no network, no database. */
export function unitRig(responders: Partial<Record<string, Responder>>, over: Partial<CellContext> = {}): UnitRig {
  const world = new World();
  const cache = new MemoryBriefCache();
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, responders);
  let made = 0;
  const ctx: CellContext = {
    mode: 'propose', reuseBrief: false, model: usage.model, configHash: 'cfg', catalogueHash: 'cat', emptyStatic: new Set(),
    rooms: new Map([['living-room', { roomId: uuid(1), room: world.room, name: 'Salon' }]]),
    candidates: world.candidates, products: world.productsPort as never, catalog: world.catalog, cache,
    newRig: async () => { made++; return { usage, ai, acquire: async () => lease }; },
    ...over,
  };
  return { ctx, world, ai, usage, cache, rigsMade: () => made };
}


/** A minimal valid CellResult for aggregation tests. */
export function fakeCell(over: Partial<CellResult> = {}): CellResult {
  const layers = Object.fromEntries(['FLOOR', 'WALL', 'CEILING', 'DOOR', 'WINDOW', 'LIGHTING', 'APPLIANCE', 'TEXTILE', 'FURNITURE'].map((l) => [l, { placed: 0, requested: 0 }]));
  return {
    cellKey: `k-${Math.random().toString(16).slice(2)}`, briefId: 'b01', templateKey: 'living-room', repeat: 1, split: 'train', tier: 'mid', roomHint: 'salon', expect: 'PLACED',
    mode: 'propose', outcome: 'OK', excluded: false, scored: true, expectMet: null, failure: false, score: 0.5, scoreAdj: 0.5, gates: null, hardGateViolation: false,
    coverage: { essentialCoverage: 0.5, essentialCoverageAdj: 0.5, slotCoverage: 0.5, slotCoverageAdj: 0.5, layerCoverage: 0.5, requestedInstances: 4, layers },
    budgetFit: 1, utilisation: 0.5, proposalTotal: 1000, unplacedHistogram: {}, unplacedByCategory: {},
    noMatch: { slots: 0, byCategory: {}, causes: [], causeHistogram: {} }, cheap: { picks: 2, cheap: 0 }, finishesOnly: false,
    costUsd: 0.004, tokenCostUsd: 0.003, calls: 3, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, stageCosts: [], latencyMs: 1000, downgrades: 0, repairUsed: false,
    warnCodes: {}, briefSource: null, finishedAt: '2026-10-29T00:00:00Z', ...over,
  };
}

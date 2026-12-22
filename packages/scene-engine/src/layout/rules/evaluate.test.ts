import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import type { LayoutContext, LayoutInput } from '../types';
import { evaluateRules } from './evaluate';
import { LEGACY_RULE_IDS, REGISTRY } from './registry';
import { ctxOf as geometryCtx, item as placed } from './servingTestKit';
import { createRuleCaches, type RuleContext, type RuleSpec } from './types';

const fake = (id: string, over: Partial<RuleSpec> = {}): RuleSpec => ({
  id, rooms: ['ANY'], needs: [], measure: () => ({ gap: 1 }), cost: () => 0, weight: 1, defaultMode: 'shadow', source: 'test', ...over,
});
const context = (over: Partial<LayoutContext> = {}): LayoutContext => ({ openings: [], servingSources: [], ...over });
const ctxOf = (ctx?: LayoutContext, items: PlacedItem[] = [], products: [string, { categorySlug: string }][] = []): RuleContext => ({
  input: { products: new Map(products), ...(ctx ? { context: ctx } : {}) } as unknown as LayoutInput, items, caches: createRuleCaches(),
});
const item = (productId: string) => ({ id: productId, productId }) as PlacedItem;

describe('registry', () => {
  it('has unique rule ids and legacy ids', () => {
    const ids = REGISTRY.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(Object.keys(LEGACY_RULE_IDS)).size).toBe(Object.keys(LEGACY_RULE_IDS).length);
  });
  it('no production id collides with a legacy dot id', () => {
    for (const r of REGISTRY) expect(Object.keys(LEGACY_RULE_IDS)).not.toContain(r.id);
  });
  it('maps the documented legacy terms', () => {
    expect(LEGACY_RULE_IDS['seating.tvDistance']).toBe('tvDistance');
    expect(LEGACY_RULE_IDS['dining.pullout']).toBe('pullout');
  });
});

describe('evaluateRules', () => {
  it('skips off, reports pass and penalty with mode, cost and metrics; missing from modes is off', () => {
    const rules = [fake('a.pass'), fake('a.pen', { measure: () => ({ gap: 0.2 }), cost: (m) => 5 * m.gap! }), fake('a.off'), fake('a.unlisted')];
    const out = evaluateRules(ctxOf(), { 'a.pass': 'shadow', 'a.pen': 'active', 'a.off': 'off' }, rules);
    expect(out).toEqual([
      { id: 'a.pass', mode: 'shadow', status: 'pass', cost: 0, metrics: { gap: 1 } },
      { id: 'a.pen', mode: 'active', status: 'penalty', cost: 1, metrics: { gap: 0.2 } },
    ]);
  });
  it('an empty registry gives no results', () => {
    expect(evaluateRules(ctxOf(), { anything: 'active' })).toEqual([]);
  });
  it('a rule with a missing need is skipped and names it; measure is not called', () => {
    let called = false;
    const rule = fake('s.need', { needs: ['servingSource', 'roomType'], measure: () => { called = true; return { x: 1 }; } });
    const [r] = evaluateRules(ctxOf(context({ roomType: 'DINING' })), { 's.need': 'shadow' }, [rule]);
    expect(r).toMatchObject({ status: 'skipped', missing: ['servingSource'] });
    expect(called).toBe(false);
  });
  it('needs are satisfied by context and layout (servingSource, tv, diningTable)', () => {
    const rule = fake('n.all', { needs: ['roomType', 'servingSource', 'tv', 'diningTable'] });
    const ctx = ctxOf(context({ roomType: 'LIVING', servingSources: [{ kind: 'kitchenDoor', point: [0, 0] }] }),
      [item('tvu'), item('tab')], [['tvu', { categorySlug: 'tv-unitesi' }], ['tab', { categorySlug: 'yemek-masasi' }]]);
    expect(evaluateRules(ctx, { 'n.all': 'shadow' }, [rule])[0]!.status).toBe('pass');
    expect(evaluateRules(ctxOf(context({ roomType: 'LIVING' })), { 'n.all': 'shadow' }, [rule])[0]!.missing).toEqual(['servingSource', 'tv', 'diningTable']);
  });
  it('a servingSource need is also met by a kitchen run found in the layout, and a missing one is named', () => {
    const rule = fake('n.serve', { needs: ['servingSource'] });
    const run = [placed('c1', 'cab', 0.3, 0.3), placed('c2', 'cab', 0.9, 0.3)];
    expect(evaluateRules(geometryCtx(run), { 'n.serve': 'shadow' }, [rule])[0]!.status).toBe('pass');
    expect(evaluateRules(geometryCtx([placed('i', 'cab', 2, 2)]), { 'n.serve': 'shadow' }, [rule])[0]).toMatchObject({ status: 'skipped', missing: ['servingSource'] });
  });
  it('measure null is n/a', () => {
    expect(evaluateRules(ctxOf(), { 'n.a': 'shadow' }, [fake('n.a', { measure: () => null })])[0]).toMatchObject({ status: 'n/a', cost: 0 });
  });
  it('a throwing rule is an error result and the next rule still runs; it never throws', () => {
    const rules = [fake('e.measure', { measure: () => { throw new Error('boom'); } }), fake('e.cost', { cost: () => { throw new Error('boom'); } }), fake('e.ok')];
    const out = evaluateRules(ctxOf(), { 'e.measure': 'shadow', 'e.cost': 'active', 'e.ok': 'shadow' }, rules);
    expect(out.map((r) => [r.id, r.status])).toEqual([['e.measure', 'error'], ['e.cost', 'error'], ['e.ok', 'pass']]);
    expect(out[1]!.mode).toBe('active');
  });
  it('a NaN or negative cost is an error, not a pass', () => {
    const rules = [fake('c.nan', { cost: () => Number.NaN }), fake('c.neg', { cost: () => -1 })];
    expect(evaluateRules(ctxOf(), { 'c.nan': 'shadow', 'c.neg': 'shadow' }, rules).map((r) => r.status)).toEqual(['error', 'error']);
  });
  it('filters by room type: listed or ANY applies, another type is left out, unknown type applies', () => {
    const rules = [fake('r.dining', { rooms: ['DINING'] }), fake('r.any'), fake('r.bed', { rooms: ['BEDROOM', 'KIDS'] })];
    const modes = { 'r.dining': 'shadow', 'r.any': 'shadow', 'r.bed': 'shadow' } as const;
    expect(evaluateRules(ctxOf(context({ roomType: 'DINING' })), modes, rules).map((r) => r.id)).toEqual(['r.dining', 'r.any']);
    expect(evaluateRules(ctxOf(context({ roomType: 'KIDS' })), modes, rules).map((r) => r.id)).toEqual(['r.any', 'r.bed']);
    expect(evaluateRules(ctxOf(context()), modes, rules).map((r) => r.id)).toEqual(['r.dining', 'r.any', 'r.bed']);
    expect(evaluateRules(ctxOf(), modes, rules)).toHaveLength(3);
  });
  it('a room-filtered rule with an unknown room type and a roomType need is skipped, not dropped', () => {
    const [r] = evaluateRules(ctxOf(), { 'r.need': 'shadow' }, [fake('r.need', { rooms: ['DINING'], needs: ['roomType'] })]);
    expect(r).toMatchObject({ status: 'skipped', missing: ['roomType'] });
  });
  it('explain only when the rule has one', () => {
    const rules = [fake('x.with', { explain: (m, l) => `${l}:${m.gap}` }), fake('x.without')];
    const out = evaluateRules(ctxOf(), { 'x.with': 'shadow', 'x.without': 'shadow' }, rules);
    expect(out[0]!.explain).toBe('en:1');
    expect('explain' in out[1]!).toBe(false);
  });
  it('is deterministic and keeps the rules order', () => {
    const rules = [fake('z.b'), fake('a.a'), fake('m.m')];
    const modes = { 'z.b': 'shadow', 'a.a': 'shadow', 'm.m': 'shadow' } as const;
    expect(evaluateRules(ctxOf(), modes, rules).map((r) => r.id)).toEqual(['z.b', 'a.a', 'm.m']);
    expect(evaluateRules(ctxOf(), modes, rules)).toEqual(evaluateRules(ctxOf(), modes, rules));
  });
  it('the cache builds once per key within an evaluation', () => {
    const ctx = ctxOf();
    let builds = 0;
    const rules = [fake('c.1', { measure: (c) => ({ v: c.caches.get('k', () => ++builds) }) }), fake('c.2', { measure: (c) => ({ v: c.caches.get('k', () => ++builds) }) })];
    const out = evaluateRules(ctx, { 'c.1': 'shadow', 'c.2': 'shadow' }, rules);
    expect(builds).toBe(1);
    expect(out.map((r) => r.metrics.v)).toEqual([1, 1]);
  });
});

import { REGISTRY } from './registry';
import { POPULATION_SETS } from '../graph/registry';
import { servingSourcesOf } from './servingSources';
import type { ContextNeed, RuleContext, RuleMode, RuleResult, RuleSpec } from './types';

const TV_SLUGS = POPULATION_SETS.tvAny; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)
// B2 kept (not a registry population): the dining rules need a yemek-masasi; POPULATIONS.diningTable also holds toplanti-masasi.
const DINING_TABLE_SLUG = 'yemek-masasi';

/** Does the layout/context hold what a rule needs? Cheap checks only; a rule with finer needs returns `null` from `measure`. */
function has(need: ContextNeed, ctx: RuleContext): boolean {
  const context = ctx.input.context;
  const slugOf = (productId: string) => ctx.input.products.get(productId)?.categorySlug ?? '';
  switch (need) {
    case 'roomType': return context?.roomType != null;
    case 'servingSource': return servingSourcesOf(ctx).length > 0;
    case 'tv': return ctx.items.some((i) => TV_SLUGS.has(slugOf(i.productId)));
    case 'diningTable': return ctx.items.some((i) => slugOf(i.productId) === DINING_TABLE_SLUG);
  }
}

/** A rule applies when it lists the room's type or 'ANY'. An unknown room type applies: the rule's `roomType` need decides then. */
function appliesToRoom(rule: RuleSpec, ctx: RuleContext): boolean {
  const type = ctx.input.context?.roomType;
  return type == null || rule.rooms.includes('ANY') || rule.rooms.includes(type);
}

/**
 * Evaluates the rules in registry order and returns one result per rule that applies and is not `off` (a rule missing from `modes`
 * is `off`). Never throws: a rule that throws is an `error` result and the next rule still runs. Pure: nothing here changes the
 * layout, a score or a candidate order; results travel in their own `rules` field. `locale` picks the language of every `explain`.
 */
export function evaluateRules(ctx: RuleContext, modes: Readonly<Record<string, RuleMode>>, rules: readonly RuleSpec[] = REGISTRY, locale: 'en' | 'tr' = 'en'): RuleResult[] {
  const out: RuleResult[] = [];
  for (const rule of rules) {
    const mode = modes[rule.id] ?? 'off';
    if (mode === 'off') continue;
    try {
      if (!appliesToRoom(rule, ctx)) continue;
      const missing = rule.needs.filter((need) => !has(need, ctx));
      if (missing.length > 0) { out.push({ id: rule.id, mode, status: 'skipped', cost: 0, metrics: {}, missing: [...missing] }); continue; }
      const m = rule.measure(ctx);
      if (m === null) { out.push({ id: rule.id, mode, status: 'n/a', cost: 0, metrics: {} }); continue; }
      const cost = rule.cost(m);
      if (!Number.isFinite(cost) || cost < 0) throw new Error(`rule ${rule.id}: invalid cost ${cost}`);
      const result: RuleResult = { id: rule.id, mode, status: cost > 0 ? 'penalty' : 'pass', cost, metrics: { ...m } };
      if (rule.explain) result.explain = rule.explain(m, locale);
      out.push(result);
    } catch {
      out.push({ id: rule.id, mode, status: 'error', cost: 0, metrics: {} });
    }
  }
  return out;
}

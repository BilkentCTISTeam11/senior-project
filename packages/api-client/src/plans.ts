import type { components } from './schema';

type Plan = components['schemas']['PlanResponse'];
type Catalogue = components['schemas']['PlanListResponse'];
type PlanPeriod = Plan['period'];

export const planModes = ['fast', 'auto', 'balanced', 'strong'] as const;
export const planJobs = ['room_design', 'product_suggestion', 'chat_message', 'realistic_image'] as const;

const catalogueCodes: Readonly<Record<string, string>> = {
  user_free: 'user_free',
  user_plus_monthly: 'user_plus', user_plus_annual: 'user_plus',
  user_pro_monthly: 'user_pro', user_pro_annual: 'user_pro',
  user_studio_monthly: 'user_studio', user_studio_annual: 'user_studio',
};

export function groupPlans<T extends Pick<Plan, 'code' | 'period' | 'sortOrder'>>(plans: readonly T[]) {
  const cards = new Map<string, { key: string; tier: string | null; periods: Partial<Record<PlanPeriod, T>> }>();
  for (const row of [...plans].sort((a, b) => a.sortOrder - b.sortOrder)) {
    const tier = Object.hasOwn(catalogueCodes, row.code) ? catalogueCodes[row.code]! : null;
    const key = tier ?? `plan:${row.code}`;
    const card = cards.get(key) ?? { key, tier, periods: {} };
    card.periods[row.period] = row;
    cards.set(key, card);
  }
  return Array.from(cards.values());
}

export function planCreditCost(catalogue: Catalogue, job: string, mode: (typeof planModes)[number]) {
  return catalogue.jobModes[job]?.includes(mode) ? catalogue.creditCosts[job]?.[mode] ?? null : null;
}

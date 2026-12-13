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

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function modes(value: unknown) {
  return Array.isArray(value) && value.every(mode => planModes.includes(mode));
}

// Older servers return a bare array. Validate before caching and before rendering cached data.
export function isPlanCatalogue(value: unknown): value is Catalogue {
  if (!record(value) || !record(value.addon) || !modes([value.defaultMode])) return false;
  const addon = value.addon;
  return [addon.blockCredits, addon.blockPriceTry, addon.blockPriceUsdCents, addon.webUsageCapUsdCents]
    .every(Number.isFinite) && Array.isArray(value.plans) && value.plans.every(plan =>
    record(plan) && typeof plan.code === 'string' && typeof plan.name === 'string' &&
    typeof plan.currency === 'string' && /^[a-z]{3}$/i.test(plan.currency) &&
    (plan.period === 'NONE' || plan.period === 'MONTHLY' || plan.period === 'ANNUAL') &&
    Number.isFinite(plan.price) && Number.isFinite(plan.sortOrder) && modes(plan.modes) &&
    typeof plan.isDefault === 'boolean' && typeof plan.captureEnabled === 'boolean' &&
    Number.isFinite(plan.monthlyCredits) && [plan.roomQuota, plan.placementQuota, plan.placementTotalQuota, plan.priceUsdCents]
      .every(n => n === null || Number.isFinite(n))
  ) && record(value.jobModes) && Object.values(value.jobModes).every(modes) &&
    record(value.creditCosts) && Object.values(value.creditCosts).every(costs =>
      record(costs) && Object.values(costs).every(Number.isFinite));
}

export function parsePlanCatalogue(value: unknown): Catalogue {
  if (!isPlanCatalogue(value)) throw new Error('Invalid plan catalogue');
  return value;
}

// Single-item creates report the projected count including the rejected item.
export function quotaParams(details: unknown): Record<string, string> {
  const reason = 'quota';
  if (!record(details)) return { reason };
  const { action, used, limit } = details;
  if (typeof used !== 'number' || typeof limit !== 'number' || !Number.isSafeInteger(used) ||
      !Number.isSafeInteger(limit) || used < 0 || limit < 0) return { reason };
  const current = action === 'room.create' || action === 'design.create' ? Math.max(0, used - 1) : used;
  return { reason, used: String(current), limit: String(limit) };
}

export function quotaUsage(params: unknown) {
  if (!record(params) || params.reason !== 'quota') return;
  const { used, limit } = params;
  if (typeof used === 'string' && typeof limit === 'string' && /^\d+$/.test(used) && /^\d+$/.test(limit)) {
    return { used, limit };
  }
}

import { type Prisma } from '../generated/prisma/client';

export const MIN_COMMISSION_BPS = 800;
export const DEFAULT_COMMISSION_BPS = 1200;
export const COMMERCE_COMMISSION_AUDIT_TARGET = 'commerce_commission_rule';

export function commissionScopeKey(vendorId: string | null, categoryId: string | null) {
  const vendor = vendorId === null ? null : `vendor:${vendorId}`;
  const category = categoryId === null ? null : `category:${categoryId}`;
  return [vendor, category].filter((part) => part !== null).join('/');
}

function scopeKeys({ vendorId, categoryId }: { vendorId: string; categoryId: string }, leafIds: ReadonlySet<string>) {
  if (!leafIds.has(categoryId)) return [commissionScopeKey(vendorId, null)];
  return [
    commissionScopeKey(vendorId, categoryId),
    commissionScopeKey(vendorId, null),
    commissionScopeKey(null, categoryId),
  ];
}

export async function commissionRates(db: Pick<Prisma.TransactionClient, 'commerceCommissionRule' | 'category'>, lines: { vendorId: string; categoryId: string }[]) {
  const leaves = await db.category.findMany({
    where: { id: { in: [...new Set(lines.map(({ categoryId }) => categoryId))] }, children: { none: {} } },
    select: { id: true },
  });
  const leafIds = new Set(leaves.map(({ id }) => id));
  const keys = [...new Set(lines.flatMap((line) => scopeKeys(line, leafIds)))];
  const rules = await db.commerceCommissionRule.findMany({
    where: { scopeKey: { in: keys }, rateBps: { not: null } },
    select: { id: true, revision: true, rateBps: true, scopeKey: true },
  });
  const byScope = new Map(rules.map((rule) => [rule.scopeKey, rule]));
  return (line: { vendorId: string; categoryId: string }, grossMinor: bigint) => {
    const rule = scopeKeys(line, leafIds).map((scope) => byScope.get(scope)).find((row) => row?.rateBps != null);
    const rateBps = rule?.rateBps ?? DEFAULT_COMMISSION_BPS;
    return {
      commissionRateBps: rateBps,
      commissionMinor: (grossMinor * BigInt(rateBps) + 5000n) / 10000n,
      commissionRuleId: rule?.id ?? null,
      commissionRuleRevision: rule?.revision ?? null,
    };
  };
}

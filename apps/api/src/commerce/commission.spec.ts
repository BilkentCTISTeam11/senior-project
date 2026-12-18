import { expect, it, vi } from 'vitest';
import { type Prisma } from '../generated/prisma/client';
import { commissionRates, commissionScopeKey } from './commission';

it('resolves exact scopes, falls through resets and rounds a half-kuruş upward', async () => {
  const rows = [
    { scopeKey: commissionScopeKey('vendor', 'pair'), id: 'pair', rateBps: 1000, revision: 2 },
    { scopeKey: commissionScopeKey('vendor', null), id: 'vendor', rateBps: 800, revision: 1 },
    { scopeKey: commissionScopeKey(null, 'category'), id: 'category', rateBps: 900, revision: 4 },
    { scopeKey: commissionScopeKey('vendor', 'category'), id: 'reset', rateBps: null, revision: 5 },
    { scopeKey: commissionScopeKey(null, 'former-leaf'), id: 'former-leaf', rateBps: 800, revision: 1 },
  ];
  const findMany = vi.fn().mockResolvedValue(rows);
  const db = {
    commerceCommissionRule: { findMany },
    category: { findMany: vi.fn().mockResolvedValue([{ id: 'pair' }, { id: 'category' }]) },
  } as unknown as Pick<Prisma.TransactionClient, 'commerceCommissionRule' | 'category'>;
  const rate = await commissionRates(db, [
    { vendorId: 'vendor', categoryId: 'pair' },
    { vendorId: 'vendor', categoryId: 'category' },
    { vendorId: 'other', categoryId: 'category' },
    { vendorId: 'other', categoryId: 'former-leaf' },
  ]);
  expect(findMany).toHaveBeenCalledOnce();
  expect(rate({ vendorId: 'vendor', categoryId: 'pair' }, 5n)).toEqual({
    commissionRateBps: 1000, commissionMinor: 1n, commissionRuleId: 'pair', commissionRuleRevision: 2,
  });
  expect(rate({ vendorId: 'vendor', categoryId: 'category' }, 10_000n)).toMatchObject({ commissionRateBps: 800, commissionMinor: 800n, commissionRuleId: 'vendor' });
  expect(rate({ vendorId: 'other', categoryId: 'category' }, 10_000n)).toMatchObject({ commissionRateBps: 900, commissionMinor: 900n, commissionRuleId: 'category' });
  expect(rate({ vendorId: 'other', categoryId: 'other' }, 1n)).toEqual({
    commissionRateBps: 1200, commissionMinor: 0n, commissionRuleId: null, commissionRuleRevision: null,
  });
  expect(rate({ vendorId: 'other', categoryId: 'former-leaf' }, 10000n)).toMatchObject({ commissionRateBps: 1200, commissionRuleId: null });
});

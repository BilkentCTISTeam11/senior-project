import { vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service';
import { CreditsService } from '../../billing/credits.service';
import { EntitlementsService } from '../entitlements.service';
import { matchesWhere } from './where';

/**
 * S6 test fixture: an in-memory Prisma double for EntitlementsService and CreditsService (subscriptions, receipts, the
 * credit ledger), with a serialising `$transaction` that rolls every table back on a throw. DB lock semantics are covered
 * by the e2e suites (test/ai-allowance.e2e.ts).
 */
export const month = new Date('2026-10-01T00:00:00Z');
let freeCredits = 20;
let designQuota = 1;
const paid = (code: string) => code !== 'user_free';
const plan = (code = 'user_free') => ({
  id: code, code, name: code, period: code.endsWith('annual') ? 'ANNUAL' : paid(code) ? 'MONTHLY' : 'NONE', audience: 'END_USER',
  roomQuota: 1, buildingQuota: paid(code) ? 3 : 0, designQuota, placementQuota: 15, placementTotalQuota: paid(code) ? 6000 : 30,
  captureEnabled: false, aiEnabled: true, variantsEnabled: true, isDefault: !paid(code),
  // S6: the catalogue's free (20 credits, fast+auto) and Pro (400, every mode) plans; the legacy allowance column is not read.
  monthlyCredits: paid(code) ? 400 : freeCredits, modes: paid(code) ? ['fast', 'auto', 'balanced', 'strong'] : ['fast', 'auto'],
  price: paid(code) ? 999 : 0, priceUsdCents: code.endsWith('annual') ? 19900 : paid(code) ? 1999 : null, aiAllowance: 999,
  aiDailyAttempts: paid(code) ? 30 : 10, aiMonthlyCostCapCents: paid(code) ? 200 : 50,
  chatEnabled: true, chatTiers: paid(code) ? ['fast', 'balanced', 'strong'] : ['fast', 'balanced'], chatDailyMessages: paid(code) ? 200 : 30,
});
type Receipt = { userId: string; requestKey: string; inputHash: string; createdAt: Date; proposalJson: unknown };
type Subscription = {
  id: string; userId: string; planId: string; status: string; plan: ReturnType<typeof plan>;
  startedAt: Date; expiresAt: Date | null;
};
type Operation = { id: string; userId: string; operationKey: string; job: string; mode: string; cost: number; status: string; createdAt: Date };
type Entry = { userId: string; operationId: string | null; bucket: string; delta: number; kind: string; periodStart: Date | null };

export function fixture(options: { legacy?: boolean; role?: string; code?: string; credits?: number; rooms?: number; placements?: number; buildings?: number; standalone?: number; sets?: number; designQuota?: number } = {}) {
  freeCredits = options.credits ?? 20;
  designQuota = options.designQuota ?? 1;
  const currentPlan = plan(options.code);
  let subs: Subscription[] = options.legacy ? [] : [{
    id: 's1', userId: 'u1', planId: currentPlan.id, status: 'ACTIVE', plan: currentPlan, startedAt: new Date(), expiresAt: null,
  }];
  let receipts: Receipt[] = [];
  let operations: Operation[] = [];
  let ledger: Entry[] = [];
  // S6 §4.5: `rooms.used` is a plain room count; the placements total is one raw SQL sum and the user lock the other raw query.
  const lock = vi.fn(async (_strings?: TemplateStringsArray, ..._values: unknown[]) => [{ id: 'u1' }]);
  const placements = vi.fn(async (_strings?: TemplateStringsArray, ..._values: unknown[]) => [{ n: options.placements ?? 0 }]);
  const rooms = vi.fn(async (_args?: unknown) => options.rooms ?? 0);
  const order: string[] = [];
  const sameTime = (a: Date | null, b: Date | null | undefined) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join('?').includes('FOR NO KEY UPDATE')) { order.push('lock'); return lock(strings, ...values); }
      order.push('sum'); return placements(strings, ...values);
    }),
    room: { count: vi.fn(async (args?: unknown) => { order.push('count'); return rooms(args); }) },
    user: { findUniqueOrThrow: vi.fn(async () => ({ role: options.role ?? 'END_USER' })) },
    design: { count: vi.fn(async (_args?: unknown) => options.standalone ?? 0) },
    homeDesign: { count: vi.fn(async (_args?: unknown) => options.sets ?? 0) },
    building: { count: vi.fn(async () => options.buildings ?? 0) },
    planDefinition: {
      findUnique: vi.fn(async ({ where }: { where: { code: string } }) => plan(where.code)),
      findFirstOrThrow: vi.fn(async () => (options.code && paid(options.code) ? plan('user_free') : currentPlan)),
    },
    userSubscription: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => subs.filter((s) => matchesWhere(s, where))
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime() || b.id.localeCompare(a.id))[0] ?? null),
      create: vi.fn(async ({ data }: { data: { userId: string; planId: string } }) => {
        const row = { ...data, id: `s${subs.length + 1}`, status: 'ACTIVE', plan: plan(data.planId), startedAt: new Date(), expiresAt: null };
        subs.unshift(row); return row;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { userId: string; status: string }; data: { status: string } }) => {
        const rows = subs.filter((s) => s.status === where.status);
        rows.forEach((s) => { s.status = data.status; });
        return { count: rows.length };
      }),
    },
    aiProposalReceipt: {
      findUnique: vi.fn(async ({ where }: { where: { userId_requestKey: { userId: string; requestKey: string } } }) =>
        receipts.find((r) => r.userId === where.userId_requestKey.userId && r.requestKey === where.userId_requestKey.requestKey) ?? null),
      create: vi.fn(async ({ data }: { data: Omit<Receipt, 'createdAt'> & { createdAt?: Date } }) => {
        const row = { ...data, createdAt: data.createdAt ?? new Date() }; receipts.push(row); return row;
      }),
    },
    // S6: an in-memory credit ledger with the query shapes CreditsService uses.
    creditOperation: {
      findUnique: vi.fn(async ({ where }: { where: { userId_operationKey: { userId: string; operationKey: string } } }) =>
        operations.find((o) => o.userId === where.userId_operationKey.userId && o.operationKey === where.userId_operationKey.operationKey) ?? null),
      create: vi.fn(async ({ data }: { data: Omit<Operation, 'id'> }) => {
        if (operations.some((o) => o.userId === data.userId && o.operationKey === data.operationKey)) throw new Error('unique violation');
        const row = { ...data, id: `op${operations.length + 1}` }; operations.push(row); return row;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: { status: string } }) => {
        const rows = operations.filter((o) => o.id === where.id && o.status === where.status);
        rows.forEach((o) => { o.status = data.status; });
        return { count: rows.length };
      }),
    },
    creditLedgerEntry: {
      aggregate: vi.fn(async ({ where }: { where: { userId: string; bucket: string; kind: { in: string[] }; periodStart: Date } }) => ({
        _sum: { delta: ledger.filter((e) => e.userId === where.userId && e.bucket === where.bucket && where.kind.in.includes(e.kind) && sameTime(e.periodStart, where.periodStart))
          .reduce((n, e) => n + e.delta, 0) || null },
      })),
      groupBy: vi.fn(async ({ where }: { where: { userId: string; bucket: { in: string[] } } }) => where.bucket.in.map((bucket) => ({
        bucket, _sum: { delta: ledger.filter((e) => e.userId === where.userId && e.bucket === bucket).reduce((n, e) => n + e.delta, 0) },
      })).filter((g) => ledger.some((e) => e.bucket === g.bucket))),
      createMany: vi.fn(async ({ data }: { data: Entry[] }) => { ledger.push(...data.map((e) => ({ ...e }))); return { count: data.length }; }),
      findMany: vi.fn(async ({ where }: { where: { operationId: string; kind: string } }) => ledger.filter((e) => e.operationId === where.operationId && e.kind === where.kind)),
    },
  };
  // A transaction mock can prove call ordering/rollback; DB lock semantics are covered by the e2e suite.
  let queue = Promise.resolve();
  const db = { ...tx, $transaction: vi.fn(<T>(action: (db: typeof tx) => Promise<T>) => {
    const task = queue.then(async () => {
      const saved = structuredClone({ subs, receipts, operations, ledger });
      try { return await action(tx); } catch (error) { ({ subs, receipts, operations, ledger } = saved); throw error; }
    });
    queue = task.then(() => undefined, () => undefined);
    return task;
  }) };
  const prisma = db as unknown as PrismaService;
  const credits = new CreditsService(prisma);
  return {
    service: new EntitlementsService(prisma, credits), credits, tx, db, lock, rooms, placements, order,
    subs: () => subs, receipts: () => receipts, operations: () => operations, ledger: () => ledger,
    grant: (bucket: 'PROMO' | 'ADDON', delta: number) => { ledger.push({ userId: 'u1', operationId: null, bucket, delta, kind: 'GRANT', periodStart: null }); },
  };
}
export const context = (key = 'request-1', hash = 'a'.repeat(64)) => ({ requestKey: key, inputHash: hash });
export const room = { job: 'room_design', mode: 'auto' } as const;

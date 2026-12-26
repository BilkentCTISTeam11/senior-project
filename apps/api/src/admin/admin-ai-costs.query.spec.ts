import { PATH_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { Prisma } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';
import { ADMIN_AREA_KEY } from './admin-access';
import { AiCostsQuery } from './admin-ai-costs.dto';
import { adminAiCosts, aiBudgetThreshold, aiCostMonth } from './admin-ai-costs.query';
import { AdminCostsController } from './admin-costs.controller';

const now = new Date('2026-11-09T00:30:00Z');
const outcomes = ['success', 'refusal', 'truncated', 'invalid_output', 'provider_error', 'aborted'] as const;
type Call = {
  id: string; createdAt: Date; feature: string; outcome: string; stopReason: string | null; durationMs: number;
  costMicroUsd: bigint | null; inputTokens: number | null; outputTokens: number | null;
  cacheReadTokens: number | null; cacheWriteTokens: number | null; userId: string | null; vendorId: string | null;
};
const call = (index: number, over: Partial<Call> = {}): Call => ({
  id: String(index).padStart(3, '0'), createdAt: new Date(`2026-11-02T12:00:00Z`), feature: 'room', outcome: 'success',
  stopReason: 'end_turn', durationMs: 100, costMicroUsd: 10_000n, inputTokens: 100, outputTokens: 20,
  cacheReadTokens: 30, cacheWriteTokens: 40, userId: 'u1', vendorId: 'v1', ...over,
});

/** Seeded fake query boundary: enforce the SQL's filters/grouping/limits without contacting PostgreSQL. */
function fixture(rows: Call[] = []) {
  const queries: Prisma.Sql[] = [];
  const cost = (items: Call[]) => items.reduce((n, row) => n + (row.costMicroUsd ?? 0n), 0n);
  const tokens = (items: Call[], key: 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens') => items.reduce((n, row) => n + (row[key] ?? 0), 0);
  const groups = (items: Call[], key: (row: Call) => string) => {
    const map = new Map<string, Call[]>();
    for (const row of items) { const k = key(row); map.set(k, [...(map.get(k) ?? []), row]); }
    return [...map];
  };
  const byCost = <T extends { costMicroUsd: bigint }>(items: T[]) => items.sort((a, b) => a.costMicroUsd > b.costMicroUsd ? -1 : a.costMicroUsd < b.costMicroUsd ? 1 : 0);
  const raw = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = Prisma.sql(strings, ...values);
    queries.push(query);
    // The production SQL must carry its UTC range as bind parameters, never string-interpolated dates.
    expect(query.values).toHaveLength(2);
    const [start, end] = query.values as [Date, Date];
    const items = rows.filter((row) => row.createdAt >= start && row.createdAt < end);
    const sql = query.sql;
    expect(sql).toContain('c.created_at >=');
    expect(sql).toContain('c.created_at <');
    expect(sql.match(/\?::timestamp(?!tz)/g)).toHaveLength(2);
    if (sql.includes('GROUP BY feature')) {
      expect(sql).toContain('ORDER BY "costMicroUsd" DESC, feature ASC');
      for (const outcome of outcomes) expect(sql).toContain(`FILTER (WHERE outcome = '${outcome}')`);
      expect(sql).toContain('avg(duration_ms)::float8');
      return byCost(groups(items, (row) => row.feature).map(([feature, calls]) => ({
        feature, calls: calls.length, costMicroUsd: cost(calls), inputTokens: tokens(calls, 'inputTokens'), outputTokens: tokens(calls, 'outputTokens'),
        avgDurationMs: calls.reduce((n, row) => n + row.durationMs, 0) / calls.length,
        ...Object.fromEntries(outcomes.map((outcome) => [outcome, calls.filter((row) => row.outcome === outcome).length])),
      })));
    }
    if (sql.includes('GROUP BY to_char')) {
      expect(sql).toContain("to_char(created_at, 'YYYY-MM-DD')");
      return groups(items, (row) => row.createdAt.toISOString().slice(0, 10)).map(([date, calls]) => ({ date, calls: calls.length, costMicroUsd: cost(calls) }));
    }
    if (sql.includes('JOIN users') || sql.includes('JOIN vendor_profiles')) {
      const vendor = sql.includes('JOIN vendor_profiles');
      const key = vendor ? 'vendorId' : 'userId';
      expect(sql).toContain(vendor ? 'v.company_name AS name' : 'u.name');
      expect(sql).toContain(vendor ? 'c.vendor_id IS NOT NULL' : 'c.user_id IS NOT NULL');
      expect(sql).toMatch(/ORDER BY "costMicroUsd" DESC, [uv]\.id ASC LIMIT 10/);
      return byCost(groups(items.filter((row) => row[key] !== null), (row) => row[key]!).map(([id, calls]) => ({
        id, name: `${vendor ? 'Company' : 'User'} ${id}`, calls: calls.length, costMicroUsd: cost(calls),
      }))).slice(0, 10);
    }
    expect(sql).toContain('COALESCE(sum(cost_micro_usd), 0)::bigint');
    return [{ calls: items.length, successfulCalls: items.filter((row) => row.outcome === 'success').length, costMicroUsd: cost(items),
      inputTokens: tokens(items, 'inputTokens'), outputTokens: tokens(items, 'outputTokens'), cacheReadTokens: tokens(items, 'cacheReadTokens'), cacheWriteTokens: tokens(items, 'cacheWriteTokens') }];
  });
  const findMany = vi.fn(async (query: { where: { createdAt: { gte: Date; lt: Date }; outcome: { not: string } }; take: number; select: Record<string, boolean>; orderBy: unknown }) => {
    expect(query.where.outcome).toEqual({ not: 'success' });
    expect(query.take).toBe(20);
    expect(query.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(Object.keys(query.select).sort()).toEqual(['createdAt', 'durationMs', 'feature', 'outcome', 'stopReason']);
    return rows.filter((row) => row.createdAt >= query.where.createdAt.gte && row.createdAt < query.where.createdAt.lt && row.outcome !== query.where.outcome.not)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id)).slice(0, query.take)
      .map(({ createdAt, feature, outcome, stopReason, durationMs }) => ({ createdAt, feature, outcome, stopReason, durationMs }));
  });
  const prisma = { $queryRaw: raw, aiCall: { findMany } } as unknown as PrismaService;
  return { prisma, raw, findMany, queries };
}

afterEach(() => vi.useRealTimers());

describe('AI usage report', () => {
  it('aggregates the requested month by feature/outcome, zero-fills UTC days and serializes BigInt costs', async () => {
    const r = fixture([
      call(1), call(2, { outcome: 'refusal', durationMs: 300, costMicroUsd: 20_000n }),
      call(3, { feature: 'notes', costMicroUsd: null, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, createdAt: new Date('2026-11-09T00:00:00Z') }),
      call(4, { createdAt: new Date('2026-10-31T23:59:59.999Z') }),
      call(5, { createdAt: new Date('2026-12-01T00:00:00Z') }),
    ]);
    const out = await adminAiCosts(r.prisma, undefined, 100_000n, now);
    expect(out.month).toBe('2026-11');
    expect(out.totals).toEqual({ calls: 3, successfulCalls: 2, costMicroUsd: '30000', inputTokens: 200, outputTokens: 40, cacheReadTokens: 60, cacheWriteTokens: 80, budgetMicroUsd: '100000', usedPercent: 30 });
    expect(out.byFeature.map((f) => f.feature)).toEqual(['room', 'notes']);
    expect(out.byFeature[0]).toEqual({ feature: 'room', calls: 2, inputTokens: 200, outputTokens: 40, costMicroUsd: '30000', avgDurationMs: 200,
      outcomes: { success: 1, refusal: 1, truncated: 0, invalid_output: 0, provider_error: 0, aborted: 0 } });
    expect(out.byDay).toHaveLength(9);
    expect(out.byDay[0]).toEqual({ date: '2026-11-01', calls: 0, costMicroUsd: '0' });
    expect(out.byDay[1]).toEqual({ date: '2026-11-02', calls: 2, costMicroUsd: '30000' });
    expect(out.byDay[8]).toEqual({ date: '2026-11-09', calls: 1, costMicroUsd: '0' });
    expect(r.raw).toHaveBeenCalledTimes(5);
    expect(r.findMany).toHaveBeenCalledTimes(1);
    expect(() => JSON.stringify(out)).not.toThrow();
  });

  it('caps each top list to 10, excludes null subjects, orders by cost and returns display names', async () => {
    const r = fixture([
      ...Array.from({ length: 12 }, (_, index) => call(index, { userId: `u${index}`, vendorId: `v${index}`, costMicroUsd: BigInt(index + 1) })),
      call(99, { userId: null, vendorId: null, costMicroUsd: 9_999_999n }),
    ]);
    const out = await adminAiCosts(r.prisma, '2026-11', 0n, now);
    expect(out.topUsers).toHaveLength(10); expect(out.topVendors).toHaveLength(10);
    expect(out.topUsers[0]).toEqual({ id: 'u11', name: 'User u11', calls: 1, costMicroUsd: '12' });
    expect(out.topVendors[9]).toEqual({ id: 'v2', name: 'Company v2', calls: 1, costMicroUsd: '3' });
    expect(out.topUsers.some((row) => row.id === null)).toBe(false);
  });

  it('returns only the last 20 failures in the month and only the specified safe fields', async () => {
    const r = fixture([
      ...Array.from({ length: 25 }, (_, i) => call(i, { outcome: outcomes[(i % 5) + 1]!, stopReason: null, createdAt: new Date(Date.UTC(2026, 10, 2, i % 24)) })),
      call(30), call(31, { outcome: 'aborted', createdAt: new Date('2026-10-31T23:59:59Z') }),
    ]);
    const out = await adminAiCosts(r.prisma, '2026-11', 0n, now);
    expect(out.recentFailures).toHaveLength(20);
    expect(out.recentFailures.every((row) => row.outcome !== 'success' && row.createdAt.startsWith('2026-11'))).toBe(true);
    expect(out.recentFailures[0]!.createdAt).toBe('2026-11-02T23:00:00.000Z');
    expect(Object.keys(out.recentFailures[0]!).sort()).toEqual(['createdAt', 'durationMs', 'feature', 'outcome', 'stopReason']);
  });

  it('returns a complete empty historical month and zero/null totals without a budget', async () => {
    const out = await adminAiCosts(fixture().prisma, '2026-10', 0n, now);
    expect(out.byDay).toHaveLength(31);
    expect(out.byDay.every((day) => day.calls === 0 && day.costMicroUsd === '0')).toBe(true);
    expect(out.totals).toMatchObject({ calls: 0, successfulCalls: 0, costMicroUsd: '0', budgetMicroUsd: '0', usedPercent: null });
    expect(out.threshold).toBe('ok');
    expect(out.byFeature).toEqual([]); expect(out.topUsers).toEqual([]); expect(out.topVendors).toEqual([]); expect(out.recentFailures).toEqual([]);
  });

  it('retains exact cost digits beyond the JavaScript safe integer boundary', async () => {
    const out = await adminAiCosts(fixture([call(1, { costMicroUsd: 9_007_199_254_740_993n })]).prisma, '2026-11', 0n, now);
    expect(out.totals.costMicroUsd).toBe('9007199254740993');
    expect(out.byFeature[0]!.costMicroUsd).toBe(out.totals.costMicroUsd);
  });

  it('inherits the existing admin role and area guards, and exposes GET /admin/costs/ai', async () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminCostsController)).toEqual(['ADMIN']);
    expect(Reflect.getMetadata(ADMIN_AREA_KEY, AdminCostsController)).toEqual(['settings', 'catalog']);
    expect(Reflect.getMetadata(PATH_METADATA, AdminCostsController)).toBe('admin/costs');
    expect(Reflect.getMetadata(PATH_METADATA, AdminCostsController.prototype.ai)).toBe('ai');
    const r = fixture(); vi.useFakeTimers(); vi.setSystemTime(now);
    const controller = new AdminCostsController(r.prisma, {} as never, {} as never, {} as never, {} as never, { ai: { monthlyBudgetMicroUsd: 100n } } as never);
    expect((await controller.ai({})).totals.budgetMicroUsd).toBe('100');
  });
});

describe('budget thresholds and month validation', () => {
  it.each([
    [79_900n, 100_000n, 'ok'], [79_999n, 100_000n, 'ok'], [80_000n, 100_000n, 'warning'],
    [99_999n, 100_000n, 'warning'], [100_000n, 100_000n, 'exceeded'], [101_000n, 100_000n, 'exceeded'], [100_000n, 0n, 'ok'],
  ] as const)('compares %s against budget %s exactly: %s', (cost, budget, expected) => expect(aiBudgetThreshold(cost, budget)).toBe(expected));

  it('accepts the current month through 11 months ago across the year boundary', () => {
    expect(aiCostMonth(undefined, now).month).toBe('2026-11');
    expect(aiCostMonth('2025-12', now)).toMatchObject({ days: 31, start: new Date('2025-12-01T00:00:00Z'), end: new Date('2026-01-01T00:00:00Z') });
    expect(aiCostMonth('2024-02', new Date('2024-03-01T00:00:00Z')).days).toBe(29);
  });

  it.each(['2026-12', '2025-11', '2026-00', '2026-13', '2026-1', '26-11', '2026-11-01', '2026-11 OR 1=1', ''])('rejects %j before any database query', async (month) => {
    const r = fixture();
    await expect(adminAiCosts(r.prisma, month, 0n, now)).rejects.toMatchObject({ status: 400, response: { code: 'INVALID_MONTH' } });
    expect(r.raw).not.toHaveBeenCalled(); expect(r.findMany).not.toHaveBeenCalled();
  });

  it('documents and validates the optional YYYY-MM query', async () => {
    expect(await validate(plainToInstance(AiCostsQuery, {}))).toEqual([]);
    expect(await validate(plainToInstance(AiCostsQuery, { month: '2026-11' }))).toEqual([]);
    expect(await validate(plainToInstance(AiCostsQuery, { month: '2026-13' }))).not.toHaveLength(0);
  });
});

import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';
import { type AiCostsResponseDto, type AiOutcomeCountsDto } from './admin-ai-costs.dto';

const monthOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
// ai_calls.created_at is a UTC timestamp without time zone, matching the admin insights queries.
const utc = (d: Date) => Prisma.sql`${d}::timestamptz AT TIME ZONE 'UTC'`;

export function aiCostMonth(month: string | undefined, now: Date) {
  const value = month ?? monthOf(now);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw invalidMonth();
  const [year, m] = value.split('-').map(Number) as [number, number];
  const age = now.getUTCFullYear() * 12 + now.getUTCMonth() - (year * 12 + m - 1);
  if (age < 0 || age > 11) throw invalidMonth();
  const start = new Date(Date.UTC(year, m - 1, 1));
  const end = new Date(Date.UTC(year, m, 1));
  return { month: value, start, end, days: age === 0 ? now.getUTCDate() : new Date(end.getTime() - 1).getUTCDate() };
}

const invalidMonth = () => new BadRequestException({ code: 'INVALID_MONTH', message: 'Choose a UTC month within the last 12 months.' });

/** Compare exact micro-USD values before rounding the display percentage. A zero budget has no threshold. */
export function aiBudgetThreshold(cost: bigint, budget: bigint): AiCostsResponseDto['threshold'] {
  return budget <= 0n ? 'ok' : cost >= budget ? 'exceeded' : cost * 100n >= budget * 80n ? 'warning' : 'ok';
}

type TotalsRow = {
  calls: number; successfulCalls: number; costMicroUsd: bigint;
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
};
type FeatureRow = AiOutcomeCountsDto & {
  feature: string; calls: number; inputTokens: number; outputTokens: number; costMicroUsd: bigint; avgDurationMs: number;
};
type DayRow = { date: string; calls: number; costMicroUsd: bigint };
type SubjectRow = { id: string; name: string; calls: number; costMicroUsd: bigint };

/** Bounded database aggregations only; never read all ledger calls into JavaScript. No provider calls or writes. */
export async function adminAiCosts(
  prisma: PrismaService, month: string | undefined, budget: bigint, now = new Date(),
): Promise<AiCostsResponseDto> {
  const period = aiCostMonth(month, now);
  const window = Prisma.sql`c.created_at >= ${utc(period.start)} AND c.created_at < ${utc(period.end)}`;
  const [totals, features, days, users, vendors, failures] = await Promise.all([
    prisma.$queryRaw<TotalsRow[]>`
      SELECT count(*)::int AS calls, count(*) FILTER (WHERE outcome = 'success')::int AS "successfulCalls",
        COALESCE(sum(cost_micro_usd), 0)::bigint AS "costMicroUsd",
        COALESCE(sum(input_tokens), 0)::float8 AS "inputTokens", COALESCE(sum(output_tokens), 0)::float8 AS "outputTokens",
        COALESCE(sum(cache_read_tokens), 0)::float8 AS "cacheReadTokens", COALESCE(sum(cache_write_tokens), 0)::float8 AS "cacheWriteTokens"
      FROM ai_calls c WHERE ${window}
    `,
    prisma.$queryRaw<FeatureRow[]>`
      SELECT feature, count(*)::int AS calls,
        count(*) FILTER (WHERE outcome = 'success')::int AS success,
        count(*) FILTER (WHERE outcome = 'refusal')::int AS refusal,
        count(*) FILTER (WHERE outcome = 'truncated')::int AS truncated,
        count(*) FILTER (WHERE outcome = 'invalid_output')::int AS invalid_output,
        count(*) FILTER (WHERE outcome = 'provider_error')::int AS provider_error,
        count(*) FILTER (WHERE outcome = 'aborted')::int AS aborted,
        COALESCE(sum(input_tokens), 0)::float8 AS "inputTokens", COALESCE(sum(output_tokens), 0)::float8 AS "outputTokens",
        COALESCE(sum(cost_micro_usd), 0)::bigint AS "costMicroUsd", avg(duration_ms)::float8 AS "avgDurationMs"
      FROM ai_calls c WHERE ${window} GROUP BY feature ORDER BY "costMicroUsd" DESC, feature ASC
    `,
    prisma.$queryRaw<DayRow[]>`
      SELECT to_char(created_at, 'YYYY-MM-DD') AS date, count(*)::int AS calls,
        COALESCE(sum(cost_micro_usd), 0)::bigint AS "costMicroUsd"
      FROM ai_calls c WHERE ${window} GROUP BY to_char(created_at, 'YYYY-MM-DD') ORDER BY date ASC
    `,
    prisma.$queryRaw<SubjectRow[]>`
      SELECT u.id, u.name, count(*)::int AS calls, COALESCE(sum(c.cost_micro_usd), 0)::bigint AS "costMicroUsd"
      FROM ai_calls c JOIN users u ON u.id = c.user_id
      WHERE ${window} AND c.user_id IS NOT NULL
      GROUP BY u.id, u.name ORDER BY "costMicroUsd" DESC, u.id ASC LIMIT 10
    `,
    prisma.$queryRaw<SubjectRow[]>`
      SELECT v.id, v.company_name AS name, count(*)::int AS calls, COALESCE(sum(c.cost_micro_usd), 0)::bigint AS "costMicroUsd"
      FROM ai_calls c JOIN vendor_profiles v ON v.id = c.vendor_id
      WHERE ${window} AND c.vendor_id IS NOT NULL
      GROUP BY v.id, v.company_name ORDER BY "costMicroUsd" DESC, v.id ASC LIMIT 10
    `,
    prisma.aiCall.findMany({
      where: { createdAt: { gte: period.start, lt: period.end }, outcome: { not: 'success' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,
      select: { createdAt: true, feature: true, outcome: true, stopReason: true, durationMs: true },
    }),
  ]);
  const sum = totals[0]!; // aggregate without GROUP BY always returns one row, including an empty month.
  const daily = new Map(days.map((day) => [day.date, day]));
  const subjects = (rows: SubjectRow[]) => rows.map((row) => ({ ...row, costMicroUsd: row.costMicroUsd.toString() }));
  return {
    month: period.month, threshold: aiBudgetThreshold(sum.costMicroUsd, budget),
    totals: { ...sum, costMicroUsd: sum.costMicroUsd.toString(), budgetMicroUsd: budget.toString(), usedPercent: budget > 0n ? Number((sum.costMicroUsd * 1000n) / budget) / 10 : null },
    byFeature: features.map(({ success, refusal, truncated, invalid_output, provider_error, aborted, ...row }) => ({
      ...row, costMicroUsd: row.costMicroUsd.toString(), outcomes: { success, refusal, truncated, invalid_output, provider_error, aborted },
    })),
    byDay: Array.from({ length: period.days }, (_, index) => {
      const date = `${period.month}-${String(index + 1).padStart(2, '0')}`;
      const day = daily.get(date);
      return { date, calls: day?.calls ?? 0, costMicroUsd: (day?.costMicroUsd ?? 0n).toString() };
    }),
    topUsers: subjects(users), topVendors: subjects(vendors),
    recentFailures: failures.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
  };
}

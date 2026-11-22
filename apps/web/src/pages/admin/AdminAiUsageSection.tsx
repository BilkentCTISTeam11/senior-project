import { useTranslation } from 'react-i18next';
import { AdminCard } from '../../admin/components/AdminCard';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { StatTile } from '../../admin/components/StatTile';
import { type AiCostsOverview, useAiCosts } from '../../admin/insights.api';
import { cn } from '../../lib/cn';

const OUTCOMES = ['success', 'refusal', 'truncated', 'invalid_output', 'provider_error', 'aborted'] as const;
const tableClass = 'w-full text-left text-[13px]';
const headingClass = 'pb-3 pr-4 text-[11px] font-semibold uppercase text-ink-500';
const cellClass = 'py-3 pr-4 align-top';

/** Format the integer ledger without first losing precision through Number(microUsd). */
export function formatAiUsd(microUsd: string, locale: string): string {
  const micros = BigInt(microUsd);
  const digits = micros < 1_000_000n ? 4 : 2;
  const unit = digits === 4 ? 100n : 10_000n;
  const rounded = (micros + unit / 2n) / unit;
  const divisor = 10n ** BigInt(digits);
  const whole = rounded / divisor;
  const fraction = (rounded % divisor).toString().padStart(digits, '0');
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits })
    .formatToParts(whole).map((part) => part.type === 'fraction' ? fraction : part.value).join('');
}

/** The page's UTC month picker controls both the existing infrastructure view and this ledger section. */
export function AdminAiUsageSection({ month }: { month: string }) {
  const { t } = useTranslation();
  const costs = useAiCosts(month);
  return (
    <AdminCard title={t('admin.costs.aiUsage.title')} subtitle={t('admin.costs.aiUsage.subtitle')}>
      {costs.isPending ? (
        <p className="text-sm text-ink-500" role="status">{t('common.loading')}</p>
      ) : costs.isError ? (
        <ErrorState error={costs.error} onRetry={() => void costs.refetch()} />
      ) : costs.data.totals.calls === 0 ? (
        <EmptyState title={t('admin.costs.aiUsage.empty')} />
      ) : (
        <UsageBody data={costs.data} />
      )}
    </AdminCard>
  );
}

function UsageBody({ data }: { data: AiCostsOverview }) {
  const { t, i18n } = useTranslation();
  const count = (value: number) => value.toLocaleString(i18n.language);
  const money = (value: string) => formatAiUsd(value, i18n.language);
  const percent = (value: number) => `${value.toLocaleString(i18n.language, { maximumFractionDigits: 1 })}%`;
  const totals = data.totals;
  const maxCost = data.byDay.reduce((max, day) => BigInt(day.costMicroUsd) > max ? BigInt(day.costMicroUsd) : max, 0n);
  const dateTime = (value: string) => new Date(value).toLocaleString(i18n.language, { timeZone: 'UTC' });
  return (
    <div className="space-y-6">
      {data.threshold !== 'ok' && (
        <p role={data.threshold === 'exceeded' ? 'alert' : 'status'} className={cn('rounded-lg border p-3 text-sm', data.threshold === 'exceeded' ? 'border-danger-200 bg-danger-50 text-danger-600' : 'border-copper-200 bg-copper-100 text-ink-950')}>
          {t(`admin.costs.aiUsage.${data.threshold}`)}
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t('admin.costs.aiUsage.calls')} value={count(totals.calls)} tone="neutral" />
        <StatTile label={t('admin.costs.aiUsage.successRate')} value={percent(totals.successfulCalls / totals.calls * 100)} tone="neutral" />
        <StatTile label={t('admin.costs.aiUsage.cost')} value={money(totals.costMicroUsd)} tone="neutral" />
        <StatTile label={t('admin.costs.aiUsage.budget')} value={totals.usedPercent === null ? t('admin.costs.aiUsage.noBudget') : money(totals.budgetMicroUsd)} tone="neutral" />
      </div>
      {totals.usedPercent !== null && (
        <div className="space-y-2">
          <p className="text-sm text-ink-700">{t('admin.costs.aiUsage.budgetUsed', { percent: percent(totals.usedPercent) })}</p>
          <div role="progressbar" aria-label={t('admin.costs.aiUsage.budget')} aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={Math.min(100, Math.max(0, totals.usedPercent))} aria-valuetext={percent(totals.usedPercent)} className="h-2 overflow-hidden rounded-full bg-ink-100">
            <div className={cn('h-full', data.threshold === 'exceeded' ? 'bg-danger-600' : 'bg-copper-500')} style={{ width: `${Math.min(100, Math.max(0, totals.usedPercent))}%` }} />
          </div>
        </div>
      )}
      <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
        {(['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const).map((key) => (
          <div key={key}><dt className="text-ink-500">{t(`admin.costs.aiUsage.${key}`)}</dt><dd className="font-semibold text-ink-950">{count(totals[key])}</dd></div>
        ))}
      </dl>
      <section aria-label={t('admin.costs.aiUsage.daily')}>
        <h3 className="mb-3 font-semibold text-ink-950">{t('admin.costs.aiUsage.daily')}</h3>
        <figure>
          <div className="flex h-40 items-end gap-1" aria-hidden>
            {data.byDay.map((day) => (
              <div key={day.date} className="flex h-full min-w-0 flex-1 items-end" title={`${day.date} · ${money(day.costMicroUsd)} · ${count(day.calls)}`}>
                <div className="w-full rounded-t bg-copper-500" style={{ height: BigInt(day.costMicroUsd) === 0n ? 0 : `${Math.max(1, Number(BigInt(day.costMicroUsd) * 10_000n / (maxCost || 1n)) / 100)}%` }} />
              </div>
            ))}
          </div>
          <div className="mt-2 flex justify-between text-xs text-ink-500" aria-hidden><span>{data.byDay[0]?.date}</span><span>{data.byDay.at(-1)?.date}</span></div>
          <figcaption className="mt-2 text-xs text-ink-500">{t('admin.costs.aiUsage.utc')}</figcaption>
          <div className="sr-only"><table><caption>{t('admin.costs.aiUsage.daily')}</caption><thead><tr><th>{t('admin.costs.aiUsage.date')}</th><th>{t('admin.costs.aiUsage.calls')}</th><th>{t('admin.costs.aiUsage.cost')}</th></tr></thead><tbody>
            {data.byDay.map((day) => <tr key={day.date}><th scope="row">{day.date}</th><td>{count(day.calls)}</td><td>{money(day.costMicroUsd)}</td></tr>)}
          </tbody></table></div>
        </figure>
      </section>
      <section aria-label={t('admin.costs.aiUsage.features')}>
        <h3 className="mb-3 font-semibold text-ink-950">{t('admin.costs.aiUsage.features')}</h3>
        <div className="overflow-x-auto">
          <table className={cn(tableClass, 'min-w-[1100px]')}>
            <caption className="sr-only">{t('admin.costs.aiUsage.features')}</caption>
            <thead><tr>{['feature', 'calls', ...OUTCOMES.map((outcome) => `outcomes.${outcome}`), 'inputTokens', 'outputTokens', 'cost', 'duration'].map((key) => <th scope="col" key={key} className={headingClass}>{t(`admin.costs.aiUsage.${key}`)}</th>)}</tr></thead>
            <tbody>{data.byFeature.map((feature) => (
              <tr key={feature.feature} className="border-t border-ink-200">
                <th scope="row" className={cn(cellClass, 'font-semibold text-ink-950')}>{feature.feature}</th>
                <td className={cellClass}>{count(feature.calls)}</td>
                {OUTCOMES.map((outcome) => <td key={outcome} className={cellClass}>{count(feature.outcomes[outcome])}</td>)}
                <td className={cellClass}>{count(feature.inputTokens)}</td><td className={cellClass}>{count(feature.outputTokens)}</td>
                <td className={cellClass}>{money(feature.costMicroUsd)}</td><td className={cellClass}>{t('admin.costs.aiUsage.milliseconds', { count: Math.round(feature.avgDurationMs) })}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>
      <div className="grid gap-6 xl:grid-cols-2">
        <TopSubjects title={t('admin.costs.aiUsage.topUsers')} rows={data.topUsers} />
        <TopSubjects title={t('admin.costs.aiUsage.topVendors')} rows={data.topVendors} />
      </div>
      <section aria-label={t('admin.costs.aiUsage.failures')}>
        <h3 className="mb-3 font-semibold text-ink-950">{t('admin.costs.aiUsage.failures')}</h3>
        {data.recentFailures.length === 0 ? <p className="text-sm text-ink-500">{t('admin.costs.aiUsage.noFailures')}</p> : (
          <div className="overflow-x-auto"><table className={cn(tableClass, 'min-w-[640px]')}>
            <caption className="sr-only">{t('admin.costs.aiUsage.failures')}</caption>
            <thead><tr>{['date', 'feature', 'outcome', 'stopReason', 'duration'].map((key) => <th scope="col" key={key} className={headingClass}>{t(`admin.costs.aiUsage.${key}`)}</th>)}</tr></thead>
            <tbody>{data.recentFailures.map((failure, index) => <tr key={`${failure.createdAt}-${index}`} className="border-t border-ink-200">
              <td className={cellClass}>{dateTime(failure.createdAt)}</td><td className={cellClass}>{failure.feature}</td>
              <td className={cellClass}>{OUTCOMES.some((outcome) => outcome === failure.outcome) ? t(`admin.costs.aiUsage.outcomes.${failure.outcome}`) : failure.outcome}</td>
              <td className={cellClass}>{failure.stopReason ?? '—'}</td><td className={cellClass}>{t('admin.costs.aiUsage.milliseconds', { count: failure.durationMs })}</td>
            </tr>)}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}

function TopSubjects({ title, rows }: { title: string; rows: AiCostsOverview['topUsers'] }) {
  const { t, i18n } = useTranslation();
  return (
    <section aria-label={title}>
      <h3 className="mb-3 font-semibold text-ink-950">{title}</h3>
      {rows.length === 0 ? <p className="text-sm text-ink-500">{t('admin.costs.aiUsage.noSubjects')}</p> : (
        <div className="overflow-x-auto"><table className={tableClass}><caption className="sr-only">{title}</caption>
          <thead><tr>{['name', 'calls', 'cost'].map((key) => <th scope="col" key={key} className={headingClass}>{t(`admin.costs.aiUsage.${key}`)}</th>)}</tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id} className="border-t border-ink-200"><th scope="row" className={cn(cellClass, 'font-semibold text-ink-950')}>{row.name}</th><td className={cellClass}>{row.calls.toLocaleString(i18n.language)}</td><td className={cellClass}>{formatAiUsd(row.costMicroUsd, i18n.language)}</td></tr>)}</tbody>
        </table></div>
      )}
    </section>
  );
}

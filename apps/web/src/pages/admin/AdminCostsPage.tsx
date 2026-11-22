import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { BarChart } from '../../admin/components/BarChart';
import { ErrorState } from '../../admin/components/StateViews';
import { StatTile } from '../../admin/components/StatTile';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { useSystemStatus } from '../../admin/content.api';
import { formatDayTime } from '../../admin/format';
import { type CostsOverview, type MonthUsage, useCosts, useRetryAsset } from '../../admin/insights.api';
import { settingsNav } from '../../admin/nav';
import { adminButton, adminControl, adminLinkButton } from '../../admin/styles';
import { formatPrice } from '../../catalog/catalog.api';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';
import { assetReasonText } from '../../lib/assetReason';
import { AdminAiUsageSection } from './AdminAiUsageSection';

const STATE_TONE: Record<string, ChipTone> = { ok: 'success', configured: 'info', degraded: 'warning', down: 'danger', not_configured: 'neutral' };

const lastMonths = (n: number) => {
  const now = new Date();
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
};

const total = (e: MonthUsage['estimate']) => (e.visualSearch ?? 0) + (e.ai ?? 0) + (e.models ?? 0);

/**
 * A26 Maliyet ve Altyapı [FR-ADM-05, CON-10]: real usage (visual searches, AI uses, 3D jobs), the 3D queue and its
 * failed jobs with "Yeniden dene", and a cost estimate only where unit prices were entered on A18. P95, API SLO
 * and uptime are not measured by the platform and are not shown (K7); the service card shows the live checks.
 */
export function AdminCostsPage() {
  const { t, i18n } = useTranslation();
  const months = lastMonths(12);
  const [month, setMonth] = useState(months[0]!);
  const costs = useCosts(month);
  const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(i18n.language, { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return (
    <AdminPage
      title={t('admin.costs.title')}
      description={t('admin.costs.subtitle')}
      subNav={<SubNav items={settingsNav} label={t('admin.nav.settings')} />}
      actions={
        <div className="w-[200px] space-y-[7px]">
          <label htmlFor="cost-month" className="sr-only">
            {t('admin.costs.period')}
          </label>
          <select id="cost-month" value={month} onChange={(e) => setMonth(e.target.value)} className={adminControl}>
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </div>
      }
    >
      {costs.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : costs.isError ? (
        <AdminCard>
          <ErrorState error={costs.error} onRetry={() => void costs.refetch()} />
        </AdminCard>
      ) : (
        <Body data={costs.data} monthLabel={monthLabel} />
      )}
      <AdminAiUsageSection month={month} />
    </AdminPage>
  );
}

function Body({ data, monthLabel }: { data: CostsOverview; monthLabel: (m: string) => string }) {
  const { t } = useTranslation();
  const status = useSystemStatus();
  const priced = data.units.visualSearchPer1000 > 0 || data.units.aiPer1000 > 0 || data.units.modelJob > 0;
  const ai = data.usage.vendorAi + data.usage.userAi;
  const money = (n: number | null) => (n === null ? null : formatPrice(n, 'TRY'));
  const bars = data.trend.map((m) => {
    const value = priced ? total(m.estimate) : m.visualSearches + m.vendorAi + m.userAi + m.modelJobs;
    return {
      key: m.month,
      label: monthLabel(m.month).split(' ')[0]!.slice(0, 3),
      value,
      details: [
        `${monthLabel(m.month)} · ${priced ? t('admin.costs.estimated', { amount: money(value) }) : t('admin.costs.operations', { count: value })}`,
        t('admin.costs.lineVisual', { count: m.visualSearches }),
        t('admin.costs.lineAi', { count: m.vendorAi + m.userAi }),
        t('admin.costs.lineModels', { count: m.modelJobs }),
      ],
    };
  });

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={t('admin.costs.cards.visual')}
          value={data.usage.visualSearches.toLocaleString('tr-TR')}
          tone="neutral"
          hint={data.estimate.visualSearch !== null ? t('admin.costs.estimated', { amount: money(data.estimate.visualSearch) }) : t('admin.costs.noUnit')}
        />
        <StatTile
          label={t('admin.costs.cards.ai')}
          value={ai.toLocaleString('tr-TR')}
          tone="neutral"
          hint={
            data.aiBudgetUsedPercent !== null
              ? t('admin.costs.budgetUsed', { percent: data.aiBudgetUsedPercent, budget: money(data.units.aiBudget) })
              : ai === 0
                ? t('admin.costs.noAiFlow')
                : t('admin.costs.noUnit')
          }
        />
        <div className={cn('rounded-xl', data.queue.failedThisMonth > 0 && 'ring-2 ring-copper-100')}>
          <StatTile
            label={t('admin.costs.cards.queue')}
            value={data.queue.waiting}
            tone="neutral"
            hint={t('admin.costs.failedThisMonth', { count: data.queue.failedThisMonth })}
          />
        </div>
        <StatTile
          label={t('admin.costs.cards.processing')}
          value={data.queue.avgProcessingMs === null ? '—' : t('admin.costs.seconds', { count: Math.round(data.queue.avgProcessingMs / 100) / 10 })}
          tone="neutral"
          hint={data.estimate.models !== null ? t('admin.costs.estimated', { amount: money(data.estimate.models) }) : t('admin.costs.jobs', { count: data.usage.modelJobs })}
        />
      </div>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[1.8fr_1fr]">
        <AdminCard title={priced ? t('admin.costs.trendCost') : t('admin.costs.trendUsage')} subtitle={priced ? t('admin.costs.trendCostHint') : t('admin.costs.trendUsageHint')}>
          <BarChart bars={bars} caption={priced ? t('admin.costs.trendCost') : t('admin.costs.trendUsage')} format={priced ? (n) => formatPrice(n, 'TRY') : undefined} emptyNote={t('admin.costs.emptyTrend')} />
          {!priced && (
            <Link to="/admin/settings" className={cn(adminLinkButton, 'mt-4')}>
              {t('admin.costs.setUnits')}
            </Link>
          )}
        </AdminCard>

        <AdminCard
          title={t('admin.costs.services')}
          actions={
            <Link to="/admin/settings" className="text-xs font-semibold text-copper-600 hover:underline">
              {t('admin.costs.allServices')}
            </Link>
          }
        >
          {status.isPending ? (
            <p className="text-sm text-ink-500" role="status">
              {t('common.loading')}
            </p>
          ) : status.isError ? (
            <ErrorState error={status.error} onRetry={() => void status.refetch()} />
          ) : (
            <dl className="divide-y divide-ink-100 text-[13px]">
              {status.data.services
                .filter((s) => ['api', 'database', 'worker', 'storage', 'search'].includes(s.key))
                .map((s) => (
                  <div key={s.key} className="grid grid-cols-[1fr_auto] items-center gap-2 py-3">
                    <dt className="font-semibold text-ink-950">{t(`admin.settings.services.${s.key}`)}</dt>
                    <dd>
                      <StatusChip tone={STATE_TONE[s.state] ?? 'neutral'}>{t(`admin.settings.states.${s.state}`)}</StatusChip>
                    </dd>
                  </div>
                ))}
            </dl>
          )}
          <p className="mt-2 text-xs text-ink-500">{t('admin.costs.servicesHint')}</p>
        </AdminCard>
      </div>

      <FailedJobs failed={data.failed} byStatus={data.queue.byStatus} />
    </>
  );
}

function FailedJobs({ failed, byStatus }: { failed: CostsOverview['failed']; byStatus: Record<string, number> }) {
  const { t } = useTranslation();
  const retry = useRetryAsset();
  return (
    <AdminCard title={t('admin.costs.queueTitle')} subtitle={t('admin.costs.queueStatus', { pending: byStatus.PENDING ?? 0, converting: byStatus.CONVERTING ?? 0, validating: byStatus.VALIDATING ?? 0, review: byStatus.ADMIN_REVIEW ?? 0 })}>
      {failed.length === 0 ? (
        <p className="text-[13px] text-ink-500">{t('admin.costs.noFailed')}</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {failed.map((f, i) => (
            <li key={f.id} className={cn('rounded-[10px] border p-4', i === 0 ? 'border-copper-100 bg-copper-100' : 'border-ink-200 bg-white')}>
              <p className="text-[13px] font-semibold text-danger-600">
                {t('admin.costs.job', { name: f.product.name, version: f.version })}
              </p>
              <p className="mt-1 text-xs text-ink-700">{f.rejectionReason ? assetReasonText(t, f.rejectionReason) : t('admin.costs.noReason')}</p>
              <p className="mt-1 text-xs text-ink-500">
                {f.product.vendor.companyName} · {formatDayTime(f.updatedAt)}
              </p>
              <div className="mt-3 flex gap-2">
                {f.retryable && (
                  <AdminWrite>
                    <Button variant="primary" size="sm" className={cn(adminButton.primary, 'h-9')} loading={retry.isPending && retry.variables === f.id} onClick={() => retry.mutate(f.id)}>
                      {t('admin.costs.retry')}
                    </Button>
                  </AdminWrite>
                )}
                <Link to={`/admin/products/models/${f.id}`} className={cn(adminLinkButton, 'h-9 text-[13px]')}>
                  {t('admin.costs.inspect')}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
      {retry.isError && (
        <p role="alert" className="mt-3 text-sm text-danger-600">
          {apiErrorMessage(t, retry.error)}
        </p>
      )}
      {retry.isSuccess && (
        <p role="status" className="mt-3 text-sm text-[#1a8552]">
          {t('admin.costs.retried')}
        </p>
      )}
    </AdminCard>
  );
}

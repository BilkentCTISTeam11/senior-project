import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { apiDownload } from '../../api/client';
import { useAdminMe } from '../../admin/access.api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { ErrorState } from '../../admin/components/StateViews';
import { StatTile } from '../../admin/components/StatTile';
import { StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDayTime } from '../../admin/format';
import { type Overview, useOverview } from '../../admin/insights.api';
import { type AdminArea, overviewNav } from '../../admin/nav';
import { adminButton, adminLinkButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';

const QUEUE_AREAS: Record<Overview['queues'][number]['key'], AdminArea[]> = {
  vendors: ['vendors'],
  products: ['catalog'],
  reports: ['moderation', 'vendors'],
  appeals: ['moderation', 'vendors'],
};

const hours = (n: number | null, t: (k: string, o?: Record<string, unknown>) => string) =>
  n === null ? '—' : n >= 48 ? t('admin.overview.days', { count: Math.round(n / 24) }) : t('admin.overview.hours', { count: n });

/**
 * A09 Admin Özeti [FR-ADM-05]: what waits for the team, how fast decisions were made against the A18 targets in
 * the last 7 days, and the state of the catalogue. Every figure is read from the platform's own records.
 */
export function AdminOverviewPage() {
  const { t } = useTranslation();
  const overview = useOverview();
  const me = useAdminMe();
  const can = (areas: AdminArea[]) => !me.data || areas.some((a) => me.data!.areas.includes(a));

  return (
    <AdminPage
      title={t('admin.overview.title')}
      description={t('admin.overview.subtitle')}
      subNav={<SubNav items={overviewNav} label={t('admin.nav.overview')} />}
      actions={
        <>
          <Button variant="secondary" className={adminButton.secondary} onClick={() => void apiDownload('/admin/overview/export.csv', 'renoda-admin-ozet.csv')}>
            {t('admin.overview.export')}
          </Button>
          {can(['moderation', 'vendors']) && (
            <Link to="/admin/moderation/queue" className={cn(adminLinkButton, 'border-copper-500 bg-copper-500 text-white hover:bg-copper-600')}>
              {t('admin.overview.allQueues')}
            </Link>
          )}
        </>
      }
    >
      {overview.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : overview.isError ? (
        <AdminCard>
          <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
        </AdminCard>
      ) : (
        <Body data={overview.data} can={can} />
      )}
    </AdminPage>
  );
}

function Body({ data, can }: { data: Overview; can: (areas: AdminArea[]) => boolean }) {
  const { t } = useTranslation();
  const { cards, responseTimes: rt, health } = data;
  const rows = [
    { key: 'vendor', actual: rt.actual.vendor, target: rt.target.vendor },
    { key: 'product', actual: rt.actual.product, target: rt.target.product },
    { key: 'report', actual: rt.actual.report, target: rt.target.report },
  ] as const;
  const measured = rows.filter((r) => r.actual !== null);
  const allWithin = measured.length > 0 && measured.every((r) => r.actual! <= r.target);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={t('admin.overview.cards.pendingVendors')}
          value={cards.pendingVendors.count}
          tone="neutral"
          hint={cards.pendingVendors.oldestHours !== null ? t('admin.overview.cards.oldest', { age: hours(cards.pendingVendors.oldestHours, t) }) : t('admin.overview.cards.none')}
        />
        <StatTile label={t('admin.overview.cards.productReview')} value={cards.productReview.count} tone="neutral" hint={t('admin.overview.cards.highRisk', { count: cards.productReview.highRisk })} />
        <StatTile
          label={t('admin.overview.cards.openReports')}
          value={cards.openReports.count}
          tone="neutral"
          hint={cards.openReports.withinTargetPercent !== null ? t('admin.overview.cards.withinTarget', { percent: cards.openReports.withinTargetPercent }) : t('admin.overview.cards.noDecided')}
        />
        <StatTile label={t('admin.overview.cards.activeVendors')} value={cards.activeVendors.count} tone="neutral" hint={t('admin.overview.cards.thisMonth', { count: cards.activeVendors.approvedThisMonth })} />
      </div>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[1.8fr_1fr]">
        <AdminCard title={t('admin.overview.queues')}>
          <ul className="divide-y divide-ink-100">
            {data.queues.map((q) => (
              <li key={q.key} className="flex flex-wrap items-center gap-3 py-4">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold text-ink-950">{t(`admin.overview.queue.${q.key}.title`)}</p>
                  <p className="text-[13px] text-copper-600">
                    {t(`admin.overview.queue.${q.key}.count`, { count: q.count })}
                    {q.oldestHours !== null && q.count > 0 && <span className="text-ink-500"> · {t('admin.overview.cards.oldest', { age: hours(q.oldestHours, t) })}</span>}
                  </p>
                  <p className="text-xs text-ink-500">{t(`admin.overview.queue.${q.key}.hint`)}</p>
                </div>
                <StatusChip tone={q.priority === 'HIGH' ? 'danger' : 'neutral'}>{t(`admin.overview.priority.${q.priority}`)}</StatusChip>
                {can(QUEUE_AREAS[q.key]) && (
                  <Link to={q.to} className={cn(adminLinkButton, 'h-9 min-w-[110px] text-[13px]')}>
                    {t(`admin.overview.queue.${q.key}.action`)}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </AdminCard>

        <div className="space-y-6">
          <AdminCard title={t('admin.overview.responseTimes')} actions={<span className="text-xs font-semibold text-copper-600">{t('admin.overview.lastDays', { count: rt.windowDays })}</span>}>
            <dl className="divide-y divide-ink-100 text-[13px]">
              {rows.map((r) => (
                <div key={r.key} className="grid grid-cols-[1fr_auto] items-center gap-2 py-3">
                  <dt className="font-semibold text-ink-950">{t(`admin.overview.rt.${r.key}`)}</dt>
                  <dd className={cn('text-right', r.actual !== null && r.actual > r.target ? 'font-semibold text-danger-600' : 'text-ink-700')}>
                    {r.actual === null ? t('admin.overview.noDecisions') : t('admin.overview.hours', { count: r.actual })}
                    <span className="block text-xs text-ink-500">{t('admin.overview.target', { count: r.target })}</span>
                  </dd>
                </div>
              ))}
            </dl>
            {measured.length > 0 && (
              <StatusChip tone={allWithin ? 'success' : 'warning'} className="mt-3">
                {allWithin ? t('admin.overview.withinTargets') : t('admin.overview.overTargets')}
              </StatusChip>
            )}
            <p className="mt-2 text-xs text-ink-500">{t('admin.overview.medianNote')}</p>
          </AdminCard>

          <AdminCard title={t('admin.overview.health')}>
            <dl className="divide-y divide-ink-100 text-[13px]">
              <div className="grid grid-cols-[1fr_auto] py-3">
                <dt className="font-semibold text-ink-950">{t('admin.overview.liveProducts')}</dt>
                <dd className="text-ink-700">{health.liveProducts.toLocaleString('tr-TR')}</dd>
              </div>
              <div className="grid grid-cols-[1fr_auto] py-3">
                <dt className="font-semibold text-ink-950">{t('admin.overview.incomplete')}</dt>
                <dd className="text-ink-700">{health.incompleteProducts.toLocaleString('tr-TR')}</dd>
              </div>
              <div className="grid grid-cols-[1fr_auto] py-3">
                <dt className="font-semibold text-ink-950">{t('admin.overview.idleVendors', { count: health.idleWindowDays })}</dt>
                <dd className="text-ink-700">{health.idleVendors}</dd>
              </div>
            </dl>
            <p className="mt-2 border-t border-ink-100 pt-3 text-xs text-ink-500">{t('admin.overview.checkedAt', { time: formatDayTime(health.checkedAt) })}</p>
          </AdminCard>
        </div>
      </div>
    </>
  );
}

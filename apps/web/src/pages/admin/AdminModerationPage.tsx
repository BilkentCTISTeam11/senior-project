import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { CONTENT_REASONS, type ListParams, useAdminList } from '../../admin/api';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { EmptyState } from '../../admin/components/StateViews';
import { FilterChips, StatTile } from '../../admin/components/StatTile';
import { SubNav } from '../../admin/components/SubNav';
import { formatDate } from '../../admin/format';
import { type ReportRow, reviewOf, useModerationCounts, useReportDecision } from '../../admin/moderation.api';
import { moderationNav } from '../../admin/nav';
import { adminButton, adminLinkButton } from '../../admin/styles';
import { AdminCard } from '../../admin/components/AdminCard';
import { Button } from '../../components/ui/Button';
import { AdminWrite } from '../../admin/components/AdminWrite';

type Filter = 'all' | 'product' | 'store' | 'customer' | 'ai' | 'high';

const excerpt = (text: string, max = 48) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);

/** A06 Moderasyon Kuyruğu [FR-REV-11]: store and customer reports on reviews, oldest first; "Gizle" upholds the report. */
export function AdminModerationPage() {
  const { t } = useTranslation();
  const counts = useModerationCounts();
  const [filter, setFilter] = useState<Filter>('all');
  const [target, setTarget] = useState<ReportRow | null>(null);
  const decide = useReportDecision();

  const params: ListParams =
    filter === 'product'
      ? { type: 'product' }
      : filter === 'store'
        ? { type: 'store' }
        : filter === 'customer'
          ? { source: 'USER' }
          : filter === 'high'
            ? { priority: 'high' }
            : {};
  const list = useAdminList<ReportRow>(['moderation', 'reports', filter], '/admin/reviews/reports', params);

  const columns: Column<ReportRow>[] = [
    {
      key: 'content',
      header: t('admin.moderation.columns.content'),
      className: 'w-[300px]',
      render: (r) => <span className="font-semibold text-ink-950">“{excerpt(reviewOf(r).review.body)}”</span>,
    },
    {
      key: 'source',
      header: t('admin.moderation.columns.source'),
      className: 'w-[220px]',
      render: (r) => {
        const { kind, subject } = reviewOf(r);
        return t(`admin.moderation.source.${kind}`, { name: subject });
      },
    },
    {
      key: 'reason',
      header: t('admin.moderation.columns.reason'),
      className: 'w-[240px]',
      render: (r) => (
        <>
          <span className="block text-[11px] font-semibold uppercase text-ink-500">{t(`admin.moderation.reporter.${r.source}`)}</span>
          {excerpt(r.reason, 60)}
        </>
      ),
    },
    { key: 'date', header: t('admin.moderation.columns.date'), className: 'w-[130px]', render: (r) => formatDate(r.createdAt) },
    {
      key: 'actions',
      header: t('admin.moderation.columns.actions'),
      render: (r) => (
        <div className="flex flex-wrap gap-2">
          <Link to={`/admin/moderation/reports/${r.id}`} className={adminLinkButton}>
            {t('admin.moderation.actions.review')}
          </Link>
          <AdminWrite>
            <Button variant="danger" className={adminButton.danger} onClick={() => setTarget(r)}>
              {t('admin.moderation.actions.hide')}
            </Button>
          </AdminWrite>
        </div>
      ),
    },
  ];

  const c = counts.data;
  return (
    <AdminPage
      title={t('admin.moderation.title')}
      description={t('admin.moderation.subtitle')}
      subNav={<SubNav items={moderationNav} label={t('admin.nav.moderation')} />}
    >
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label={t('admin.moderation.stats.open')} value={c?.openReports ?? '–'} />
        <StatTile label={t('admin.moderation.stats.reviews')} value={c ? c.productReports + c.storeReports : '–'} tone="danger" />
        <StatTile label={t('admin.moderation.stats.ai')} value="—" tone="neutral" hint={t('admin.moderation.aiOff')} />
        <StatTile label={t('admin.moderation.stats.resolvedToday')} value={c?.resolvedToday ?? '–'} />
      </div>

      <FilterChips
        label={t('admin.moderation.filters.label')}
        value={filter}
        onChange={setFilter}
        options={(['all', 'product', 'store', 'customer', 'ai', 'high'] as const).map((value) => ({
          value,
          label: value === 'high' ? t('admin.moderation.filters.high', { hours: c?.priorityHours ?? 24 }) : t(`admin.moderation.filters.${value}`),
        }))}
      />

      {filter === 'ai' ? (
        <AdminCard title={t('admin.moderation.listTitle')}>
          <EmptyState title={t('admin.moderation.aiEmpty')} hint={t('admin.moderation.aiEmptyHint')} />
        </AdminCard>
      ) : (
        <AdminTable
          title={t('admin.moderation.listTitle')}
          list={list}
          columns={columns}
          rowKey={(r) => r.id}
          actions={<span className="text-[13px] text-ink-500">{t('admin.moderation.oldestFirst')}</span>}
          empty={<EmptyState title={t('admin.moderation.empty')} hint={t('admin.moderation.emptyHint')} />}
        />
      )}

      {target && (
        <DecisionModal
          title={t('admin.moderation.hideModal.title')}
          description={t('admin.moderation.hideModal.body', { name: reviewOf(target).subject })}
          confirmLabel={t('admin.moderation.actions.hide')}
          reasons={CONTENT_REASONS}
          pending={decide.isPending}
          error={decide.error}
          onClose={() => setTarget(null)}
          onConfirm={(d) =>
            decide.mutate({ id: target.id, action: 'uphold', reasonCode: d.reasonCode, note: d.note }, { onSuccess: () => setTarget(null) })
          }
        />
      )}
    </AdminPage>
  );
}

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { apiDownload } from '../../api/client';
import { useAdminMe } from '../../admin/access.api';
import { type ListParams, useAdminList } from '../../admin/api';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { EmptyState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { VendorDecisionModal } from '../../admin/components/VendorDecision';
import { formatDate } from '../../admin/format';
import { vendorsNav } from '../../admin/nav';
import { adminButton, adminControl, adminLinkButton } from '../../admin/styles';
import {
  type AdminVendorRow,
  useVendorCounts,
  VENDOR_ACTIONS,
  type VendorAction,
  type VendorStatus,
} from '../../admin/vendors.api';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

type View = 'pending' | 'approved' | 'decided';
type DecidedKind = 'all' | 'REJECTED' | 'SUSPENDED';

const ACTIVE_DAYS = 30;
const DECIDED_WINDOW_DAYS = 90;

/** Midnight N days ago, so the query key stays the same for the whole day. */
const daysAgo = (days: number) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d.toISOString();
};

const isActive = (row: AdminVendorRow) => Date.now() - new Date(row.lastActivityAt).getTime() < ACTIVE_DAYS * 86_400_000;

const STATUS_TONE: Record<VendorStatus, ChipTone> = {
  PENDING: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
  SUSPENDED: 'neutral',
};

const STAT_TONE: Record<VendorStatus, string> = {
  PENDING: 'text-[#b86e14]',
  APPROVED: 'text-[#1a8552]',
  REJECTED: 'text-danger-600',
  SUSPENDED: 'text-ink-700',
};

const filterChip = (active: boolean) =>
  cn(
    'whitespace-nowrap rounded-full px-3 py-[7px] text-xs font-semibold transition-colors',
    active ? 'bg-[#fcf0cc] text-[#b86e14]' : 'bg-white text-ink-700 hover:bg-ink-100',
  );

/**
 * A01 Vendor Başvuruları · A03 Onaylı Vendorlar · A04 Reddedilen ve Askıya Alınanlar [FR-ADM-01].
 * One screen with three views chosen by the summary cards; filters, search, counts and paging run on the server.
 */
export function AdminVendorsPage() {
  const { t } = useTranslation();
  const me = useAdminMe();
  const [params, setParams] = useSearchParams();
  const view = (['pending', 'approved', 'decided'] as const).find((v) => v === params.get('view')) ?? 'pending';
  const decidedKind = (params.get('kind') as DecidedKind | null) ?? 'all';
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  const [activity, setActivity] = useState<'' | 'active' | 'idle'>('');
  const [recentOnly, setRecentOnly] = useState(true);
  const [target, setTarget] = useState<{ vendor: AdminVendorRow; action: VendorAction } | null>(null);
  const counts = useVendorCounts();
  const q = search.trim().length >= 2 ? search.trim() : undefined;

  const listParams: ListParams = useMemo(() => {
    if (view === 'pending') return { status: 'PENDING', q, sort };
    if (view === 'approved') return { status: 'APPROVED', q, activity: activity || undefined };
    return {
      status: decidedKind === 'all' ? 'REJECTED,SUSPENDED' : decidedKind,
      q,
      sort: 'decided',
      decidedSince: recentOnly ? daysAgo(DECIDED_WINDOW_DAYS) : undefined,
    };
  }, [view, q, sort, activity, decidedKind, recentOnly]);

  const list = useAdminList<AdminVendorRow>(['vendors', view], '/admin/vendors', listParams);

  const go = (next: View, kind?: DecidedKind) => {
    setParams(next === 'pending' ? {} : { view: next, ...(kind && kind !== 'all' ? { kind } : {}) }, { replace: true });
  };

  const exportCsv = () => {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(listParams)) if (value && key !== 'sort') qs.set(key, value);
    void apiDownload(`/admin/vendors/export.csv?${qs.toString()}`, 'renoda-vendorlar.csv');
  };

  const actionButton = (v: AdminVendorRow, action: VendorAction) => {
    const primary = action === 'approve' || action === 'reinstate';
    return (
      <AdminWrite key={action}>
        <Button
          variant={primary ? 'primary' : 'secondary'}
          className={primary ? adminButton.primary : adminButton.secondary}
          onClick={() => setTarget({ vendor: v, action })}
        >
          {t(`admin.vendors.actions.${action}`)}
        </Button>
      </AdminWrite>
    );
  };

  const openLabel = view === 'pending' ? 'review' : view === 'approved' ? 'view' : 'details';
  const columns: Column<AdminVendorRow>[] = [
    {
      key: 'store',
      header: t('admin.vendors.columns.store'),
      className: 'w-[250px]',
      render: (v) => (
        <Link to={`/admin/vendors/${v.id}`} className="font-semibold text-ink-950 hover:underline">
          {v.companyName}
        </Link>
      ),
    },
    {
      key: 'contact',
      header: t('admin.vendors.columns.contact'),
      className: 'w-[290px]',
      render: (v) => <span className="break-all">{v.user.email}</span>,
    },
    {
      key: 'date',
      header: t(`admin.vendors.columns.${view === 'pending' ? 'applied' : view === 'approved' ? 'approved' : 'decided'}`),
      className: 'w-[170px]',
      render: (v) => formatDate(view === 'pending' ? v.createdAt : v.decidedAt),
    },
    {
      key: 'status',
      header: t('admin.vendors.columns.status'),
      className: 'w-[180px]',
      render: (v) =>
        view === 'approved' ? (
          <StatusChip tone={isActive(v) ? 'success' : 'neutral'} className="cursor-help">
            <span title={t('admin.vendors.lastActivity', { date: formatDate(v.lastActivityAt) })}>
              {t(isActive(v) ? 'admin.vendors.activity.active' : 'admin.vendors.activity.idle')}
            </span>
          </StatusChip>
        ) : v.isPlatform ? (
          <StatusChip tone="info">{t('admin.vendors.status.platform')}</StatusChip>
        ) : v.status === 'PENDING' && v.documentsRequestedAt ? (
          <StatusChip tone="info">{t('admin.vendors.status.documentsRequested')}</StatusChip>
        ) : (
          <StatusChip tone={STATUS_TONE[v.status]}>{t(`admin.vendors.status.${v.status}`)}</StatusChip>
        ),
    },
    {
      key: 'actions',
      header: t('admin.vendors.columns.actions'),
      render: (v) => (
        <div className="flex flex-wrap gap-2">
          <Link to={`/admin/vendors/${v.id}`} className={adminLinkButton}>
            {t(`admin.vendors.actions.${openLabel}`)}
          </Link>
          {v.isPlatform ? null : VENDOR_ACTIONS[v.status].filter((a) => a !== 'reject').map((a) => actionButton(v, a))}
        </div>
      ),
    },
  ];

  const statuses: VendorStatus[] = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'];
  const statView = (s: VendorStatus): [View, DecidedKind] =>
    s === 'PENDING' ? ['pending', 'all'] : s === 'APPROVED' ? ['approved', 'all'] : ['decided', s];

  return (
    <AdminPage
      title={t(`admin.vendors.views.${view}.title`)}
      description={t(`admin.vendors.views.${view}.subtitle`)}
      subNav={me.data?.externalProductsEnabled ? <SubNav items={vendorsNav} label={t('admin.nav.vendors')} /> : undefined}
      actions={
        <Button variant="secondary" className={adminButton.secondary} onClick={exportCsv}>
          {t('admin.vendors.export')}
        </Button>
      }
    >
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" role="group" aria-label={t('admin.vendors.summary')}>
        {statuses.map((s) => {
          const [targetView, kind] = statView(s);
          const selected = view === targetView && (view !== 'decided' || decidedKind === kind || decidedKind === 'all');
          return (
            <button
              key={s}
              type="button"
              aria-pressed={selected}
              onClick={() => go(targetView, kind)}
              className={cn(
                'flex flex-col items-start gap-2 rounded-xl border bg-white p-[18px] text-left transition-colors hover:border-ink-300',
                selected ? 'border-copper-500' : 'border-ink-200',
              )}
            >
              <span className="text-xs font-semibold text-ink-500">{t(`admin.vendors.filters.${s}`)}</span>
              <span className={cn('text-[28px] font-bold leading-none', STAT_TONE[s])}>
                {counts.data ? counts.data[s] : '–'}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-2.5">
        <div className="w-full max-w-[520px] space-y-[7px]">
          <label htmlFor="admin-vendor-search" className="block text-xs font-semibold text-ink-700">
            {t('admin.vendors.searchLabel')}
          </label>
          <input
            id="admin-vendor-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('admin.vendors.searchPlaceholder')}
            className={adminControl}
          />
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('admin.vendors.filtersLabel')}>
          {view === 'pending' &&
            (['newest', 'oldest'] as const).map((s) => (
              <button key={s} type="button" aria-pressed={sort === s} onClick={() => setSort(s)} className={filterChip(sort === s)}>
                {t(`admin.vendors.sort.${s}`)}
              </button>
            ))}
          {view === 'approved' &&
            (['', 'active', 'idle'] as const).map((a) => (
              <button key={a || 'all'} type="button" aria-pressed={activity === a} onClick={() => setActivity(a)} className={filterChip(activity === a)}>
                {t(`admin.vendors.activityFilter.${a || 'all'}`)}
              </button>
            ))}
          {view === 'decided' && (
            <>
              {(['all', 'REJECTED', 'SUSPENDED'] as const).map((k) => (
                <button key={k} type="button" aria-pressed={decidedKind === k} onClick={() => go('decided', k)} className={filterChip(decidedKind === k)}>
                  {k === 'all'
                    ? t('admin.vendors.decidedFilter.all')
                    : t(`admin.vendors.decidedFilter.${k}`, { count: counts.data?.[k] ?? 0 })}
                </button>
              ))}
              <button type="button" aria-pressed={recentOnly} onClick={() => setRecentOnly((r) => !r)} className={filterChip(recentOnly)}>
                {t('admin.vendors.lastDays', { days: DECIDED_WINDOW_DAYS })}
              </button>
            </>
          )}
        </div>
      </div>

      <AdminTable
        title={t(`admin.vendors.views.${view}.listTitle`)}
        list={list}
        columns={columns}
        rowKey={(v) => v.id}
        empty={
          <EmptyState
            title={t('admin.vendors.empty')}
            hint={q || activity || view === 'decided' ? t('admin.vendors.emptyHint') : undefined}
            action={
              q ? (
                <Button variant="secondary" className={adminButton.secondary} onClick={() => setSearch('')}>
                  {t('admin.vendors.clearFilters')}
                </Button>
              ) : undefined
            }
          />
        }
      />

      {target && (
        <VendorDecisionModal vendor={target.vendor} action={target.action} onClose={() => setTarget(null)} />
      )}
    </AdminPage>
  );
}

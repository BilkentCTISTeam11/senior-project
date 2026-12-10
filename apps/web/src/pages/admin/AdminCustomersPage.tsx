import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type ListParams, type ReasonCode, useAdminList } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { FilterChips, StatTile } from '../../admin/components/StatTile';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDayTime, timeAgo } from '../../admin/format';
import { usersNav } from '../../admin/nav';
import { type CustomerRow, type Risk, useCustomer, useCustomerAction, useCustomerCounts } from '../../admin/people.api';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { ROW_PRIMARY } from '../../lib/rowLink';
import { AdminWrite } from '../../admin/components/AdminWrite';
import { PlanAssignment } from '../../admin/components/PlanAssignment';

const RISK_TONE: Record<Risk, ChipTone> = { HIGH: 'danger', MEDIUM: 'warning', LOW: 'neutral' };
type Filter = 'all' | 'high' | 'medium' | 'suspended';
const USER_REASONS: readonly ReasonCode[] = ['SPAM', 'ABUSIVE', 'MISLEADING', 'PERSONAL_DATA', 'POLICY_VIOLATION', 'OTHER'];
const DAYS = [1, 3, 7, 30] as const;

/**
 * A24 Son Kullanıcı Yönetimi [FR-MSG-06]: customers with status, last activity and risk signals computed from
 * their messages and reports. E-mail is masked; conversations open only through a report (A28, audited).
 * Actions: written warning, a suspension (1/3/7/30 days or until lifted), lifting it.
 */
export function AdminCustomersPage() {
  const { t, i18n } = useTranslation();
  const counts = useCustomerCounts();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [selectedId, setSelectedId] = useState<string>();
  const q = search.trim().length >= 2 ? search.trim() : undefined;
  const params: ListParams = useMemo(
    () => ({ q, risk: filter === 'high' || filter === 'medium' ? filter : undefined, status: filter === 'suspended' ? 'suspended' : undefined }),
    [q, filter],
  );
  const list = useAdminList<CustomerRow>(['users'], '/admin/users', params);
  const current = selectedId ?? list.items[0]?.id;

  const columns: Column<CustomerRow>[] = [
    {
      key: 'user',
      header: t('admin.customers.columns.user'),
      className: 'w-[260px]',
      render: (r) => (
        <button type="button" {...ROW_PRIMARY} onClick={() => setSelectedId(r.id)} className="text-left" aria-pressed={r.id === current}>
          <span className={cn('block font-semibold text-ink-950', r.id === current && 'text-copper-600')}>{r.name}</span>
          <span className="block text-xs text-ink-500">{r.email}</span>
        </button>
      ),
    },
    {
      key: 'status',
      header: t('admin.customers.columns.status'),
      className: 'w-[160px]',
      render: (r) => <StatusChip tone={r.status === 'SUSPENDED' ? 'danger' : 'success'}>{t(`admin.customers.status.${r.status}`)}</StatusChip>,
    },
    { key: 'active', header: t('admin.customers.columns.lastActive'), className: 'w-[160px]', render: (r) => timeAgo(r.lastActiveAt, i18n.language) },
    {
      key: 'risk',
      header: t('admin.customers.columns.risk'),
      render: (r) => <span className={cn('font-semibold', r.risk === 'HIGH' ? 'text-danger-600' : r.risk === 'MEDIUM' ? 'text-[#b86e14]' : 'text-ink-700')}>{t(`admin.customers.risk.${r.risk}`)}</span>,
    },
  ];

  return (
    <AdminPage title={t('admin.customers.title')} description={t('admin.customers.subtitle')} subNav={<SubNav items={usersNav} label={t('admin.nav.users')} />}>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t('admin.customers.cards.active')} value={counts.data?.active.toLocaleString('tr-TR') ?? '—'} tone="neutral" hint={counts.data ? t('admin.customers.cards.new', { count: counts.data.newLast30Days }) : undefined} />
        <StatTile label={t('admin.customers.cards.risky')} value={counts.data?.highRisk ?? '—'} tone="danger" />
        <StatTile label={t('admin.customers.cards.suspended')} value={counts.data?.suspended ?? '—'} tone="copper" />
        <StatTile label={t('admin.customers.cards.reports')} value={counts.data?.openMessageReports ?? '—'} tone="copper" hint={t('admin.customers.cards.reportsHint')} />
      </div>
      <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-2.5">
        <div className="w-full max-w-[420px] space-y-[7px]">
          <label htmlFor="cust-search" className="block text-xs font-semibold text-ink-700">
            {t('admin.customers.search')}
          </label>
          <input id="cust-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('admin.customers.searchPlaceholder')} className={adminControl} />
        </div>
        <FilterChips
          label={t('admin.customers.filterLabel')}
          value={filter}
          onChange={setFilter}
          options={(['all', 'high', 'medium', 'suspended'] as const).map((value) => ({ value, label: t(`admin.customers.filters.${value}`) }))}
        />
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[1.8fr_1fr]">
        <AdminTable
          title={t('admin.customers.listTitle')}
          list={list}
          columns={columns}
          rowKey={(r) => r.id}
          empty={<EmptyState title={t('admin.customers.empty')} hint={q || filter !== 'all' ? t('admin.vendors.emptyHint') : undefined} />}
        />
        {current ? <CustomerPanel key={current} id={current} thresholds={counts.data?.thresholds} /> : null}
      </div>
    </AdminPage>
  );
}

function CustomerPanel({ id, thresholds }: { id: string; thresholds?: { high: { repeated: number; vendors: number; reports: number } } }) {
  const { t } = useTranslation();
  const detail = useCustomer(id);
  const action = useCustomerAction();
  const [modal, setModal] = useState<'warn' | 'suspend' | 'unsuspend' | null>(null);
  const [days, setDays] = useState<number | 'open'>(7);

  if (detail.isPending) {
    return (
      <p className="text-ink-500" role="status">
        {t('common.loading')}
      </p>
    );
  }
  if (detail.isError) {
    return (
      <AdminCard>
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </AdminCard>
    );
  }
  const c = detail.data;
  const signal = (value: number, high: number | undefined, label: string) => (
    <li className={cn('border-t border-ink-100 py-2.5 text-[13px]', high !== undefined && value >= high ? 'font-semibold text-ink-950' : 'text-ink-700')}>{label}</li>
  );
  const close = () => setModal(null);
  return (
    <div className="space-y-6">
      <AdminCard title={c.name} actions={<StatusChip tone={RISK_TONE[c.risk]}>{t(`admin.customers.riskChip.${c.risk}`)}</StatusChip>}>
        <p className="text-xs text-ink-500">
          {c.email} · {t('admin.customers.memberSince', { date: formatDayTime(c.createdAt) })}
        </p>
        <h3 className="mt-4 text-xs font-semibold text-ink-500">{t('admin.customers.signals')}</h3>
        <ul className="mt-1">
          {signal(c.signals.repeatedMessage, thresholds?.high.repeated, t('admin.customers.signal.repeated', { count: c.signals.repeatedMessage }))}
          {signal(c.signals.vendorsTargeted, thresholds?.high.vendors, t('admin.customers.signal.vendors', { count: c.signals.vendorsTargeted }))}
          {signal(c.signals.reports, thresholds?.high.reports, t('admin.customers.signal.reports', { count: c.signals.reports }))}
        </ul>
        <p className="mt-2 text-xs text-ink-500">{t('admin.customers.activity', c.activity)}</p>

        {c.status === 'SUSPENDED' && (
          <p className="mt-4 rounded-[10px] bg-[#fde6e3] p-3 text-[13px] text-danger-600">
            {c.suspendedUntil ? t('admin.customers.suspendedUntil', { date: formatDayTime(c.suspendedUntil) }) : t('admin.customers.suspendedOpen')}
            {c.statusReason && <span className="block text-ink-700">{c.statusReason}</span>}
          </p>
        )}

        <h3 className="mt-5 text-xs font-semibold text-ink-500">{t('admin.customers.actions')}</h3>
        <div className="mt-2 flex flex-wrap gap-2.5">
          <AdminWrite>
            <Button variant="secondary" className={adminButton.secondary} onClick={() => setModal('warn')}>
              {t('admin.customers.warn')}
            </Button>
          </AdminWrite>
          {c.status === 'SUSPENDED' ? (
            <AdminWrite>
              <Button variant="primary" className={adminButton.primary} onClick={() => setModal('unsuspend')}>
                {t('admin.customers.unsuspend')}
              </Button>
            </AdminWrite>
          ) : (
            <AdminWrite>
              <Button variant="primary" className={adminButton.primary} onClick={() => setModal('suspend')}>
                {t('admin.customers.suspend')}
              </Button>
            </AdminWrite>
          )}
        </div>
      </AdminCard>

      {c.plan && <PlanAssignment id={id} audience="END_USER" current={c.plan} />}

      <AdminCard title={t('admin.customers.privacyTitle')}>
        <p className="text-[13px] text-ink-700">{t('admin.customers.privacyBody')}</p>
      </AdminCard>

      {c.history.length > 0 && (
        <AdminCard title={t('admin.customers.history')}>
          <ul className="divide-y divide-ink-100 text-[13px]">
            {c.history.map((h) => (
              <li key={h.id} className="py-2.5">
                <p className="font-semibold text-ink-950">{t(`admin.audit.actions.${h.action.replace(/\./g, '_')}`, { defaultValue: h.action })}</p>
                <p className="text-xs text-ink-500">
                  {formatDayTime(h.createdAt)} · {h.actor ?? '—'}
                  {h.note && ` · ${h.note}`}
                </p>
              </li>
            ))}
          </ul>
        </AdminCard>
      )}

      {modal === 'warn' && (
        <DecisionModal
          title={t('admin.customers.warnTitle', { name: c.name })}
          description={t('admin.customers.warnBody')}
          confirmLabel={t('admin.customers.warn')}
          tone="primary"
          reasons={USER_REASONS}
          noteLabel={t('admin.customers.noteToUser')}
          pending={action.isPending}
          error={action.error}
          onClose={close}
          onConfirm={(d) => action.mutate({ id, action: 'warn', reasonCode: d.reasonCode, note: d.note }, { onSuccess: close })}
        />
      )}
      {modal === 'suspend' && (
          <DecisionModal
            title={t('admin.customers.suspendTitle', { name: c.name })}
            description={t('admin.customers.suspendBody')}
            warning={t('admin.customers.suspendWarning')}
            confirmLabel={days === 'open' ? t('admin.customers.suspendOpen') : t('admin.customers.suspendDays', { count: days })}
            reasons={USER_REASONS}
            noteLabel={t('admin.customers.noteToUser')}
            pending={action.isPending}
            error={action.error}
            onClose={close}
            onConfirm={(d) => action.mutate({ id, action: 'suspend', reasonCode: d.reasonCode, note: d.note, days: days === 'open' ? undefined : days }, { onSuccess: close })}
            extra={
              <div className="space-y-[7px]">
                <label htmlFor="suspend-days" className="block text-xs font-semibold text-ink-700">
                  {t('admin.customers.duration')}
                </label>
                <select id="suspend-days" value={days} onChange={(e) => setDays(e.target.value === 'open' ? 'open' : Number(e.target.value))} className={adminControl}>
                  {DAYS.map((d) => (
                    <option key={d} value={d}>
                      {t('admin.customers.days', { count: d })}
                    </option>
                  ))}
                  <option value="open">{t('admin.customers.untilLifted')}</option>
                </select>
              </div>
            }
          />
      )}
      {modal === 'unsuspend' && (
        <DecisionModal
          title={t('admin.customers.unsuspendTitle', { name: c.name })}
          confirmLabel={t('admin.customers.unsuspend')}
          tone="primary"
          reasons={[]}
          optional
          pending={action.isPending}
          error={action.error}
          onClose={close}
          onConfirm={(d) => action.mutate({ id, action: 'unsuspend', note: d.note || t('admin.customers.liftedNote') }, { onSuccess: close })}
        />
      )}
    </div>
  );
}

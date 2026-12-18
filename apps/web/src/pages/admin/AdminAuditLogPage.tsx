import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { apiDownload } from '../../api/client';
import { type ListParams, useAdminList } from '../../admin/api';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { EmptyState } from '../../admin/components/StateViews';
import { formatDayTime } from '../../admin/format';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';

interface AuditRow {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  targetLabel: string | null;
  reasonCode: string | null;
  note: string | null;
  createdAt: string;
  actor: { id: string; name: string | null };
}

/** The actor id of a row the API wrote by itself (`SYSTEM_AUDIT_ACTOR`, `apps/api/src/photo-model/accept.sweep.ts`). */
export const SYSTEM_AUDIT_ACTOR = 'system';

/** Action groups for the "İşlem" filter; prefixes end with a dot (see GET /admin/audit-log). */
const GROUPS: Record<string, string> = {
  all: '',
  moderation: 'review.,review_report.,review_reply.,message_report.',
  products: 'product.,asset.,model_request.,proxy_mesh.,placement.',
  vendors: 'vendor.,appeal.',
  campaigns: 'campaign.',
  categories: 'category.',
  showcase: 'home.',
  platform: 'policy.,settings.,plan.',
  people: 'admin.,user.',
};

const PERIOD_DAYS = 30;

const thirtyDaysAgo = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - PERIOD_DAYS);
  return d.toISOString();
};

/**
 * A08 İşlem Geçmişi [FR-ADM-07]: who did what, when, on which record and why. Read-only; records cannot change.
 * `?group=` opens a group directly ("Kategori geçmişi", "Değişiklik geçmişi" on A12/A17/A18).
 */
export function AdminAuditLogPage() {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [searchParams] = useSearchParams();
  const initialGroup = searchParams.get('group');
  const [group, setGroup] = useState(initialGroup && initialGroup in GROUPS ? initialGroup : 'moderation');
  const [recent, setRecent] = useState(true);
  const q = search.trim().length >= 2 ? search.trim() : undefined;
  const params: ListParams = useMemo(
    () => ({ action: GROUPS[group] || undefined, q, from: recent ? thirtyDaysAgo() : undefined }),
    [group, q, recent],
  );
  const list = useAdminList<AuditRow>(['audit'], '/admin/audit-log', params);

  const exportCsv = () => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    void apiDownload(`/admin/audit-log/export.csv?${qs.toString()}`, 'renoda-islem-gecmisi.csv');
  };

  const columns: Column<AuditRow>[] = [
    {
      key: 'action',
      header: t('admin.audit.columns.action'),
      className: 'w-[200px]',
      render: (r) => (
        <span className="font-semibold text-ink-950">
          {t(`admin.audit.actions.${r.action.replace(/\./g, '_')}`, { defaultValue: r.action })}
        </span>
      ),
    },
    {
      key: 'target',
      header: t('admin.audit.columns.target'),
      className: 'w-[280px]',
      render: (r) => (
        <span>
          {r.targetLabel ?? r.targetId.slice(0, 8)}
          <span className="text-ink-500"> · {t(`admin.audit.types.${r.targetType}`, { defaultValue: r.targetType })}</span>
        </span>
      ),
    },
    {
      key: 'admin',
      header: t('admin.audit.columns.admin'),
      className: 'w-[180px]',
      // The API's own decisions (the accept sweep's `asset.reject_auto`) are written by `SYSTEM_AUDIT_ACTOR`, not by a person.
      render: (r) => (r.actor.id === SYSTEM_AUDIT_ACTOR ? t('admin.audit.systemActor') : r.actor.name ?? t('admin.vendorReview.notes.formerAdmin')),
    },
    { key: 'date', header: t('admin.audit.columns.date'), className: 'w-[150px]', render: (r) => formatDayTime(r.createdAt) },
    {
      key: 'reason',
      header: t('admin.audit.columns.reason'),
      render: (r) => (
        <span>
          {r.reasonCode && <span className="font-medium text-ink-950">{t(`admin.reasons.${r.reasonCode}`, { defaultValue: r.reasonCode })}</span>}
          {r.reasonCode && r.note && ' · '}
          {r.note}
        </span>
      ),
    },
  ];

  const chip = (active: boolean) =>
    cn('whitespace-nowrap rounded-full px-3 py-[7px] text-xs font-semibold transition-colors', active ? 'bg-copper-100 text-ink-900' : 'bg-white text-ink-700 hover:bg-ink-100');

  return (
    <AdminPage
      title={t('admin.audit.title')}
      description={t('admin.audit.subtitle')}
      actions={
        <Button variant="secondary" className={adminButton.secondary} onClick={exportCsv}>
          {t('admin.audit.export')}
        </Button>
      }
    >
      <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-2.5">
        <div className="w-full max-w-[520px] space-y-[7px]">
          <label htmlFor="audit-search" className="block text-xs font-semibold text-ink-700">
            {t('admin.vendors.searchLabel')}
          </label>
          <input id="audit-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('admin.audit.searchPlaceholder')} className={adminControl} />
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('admin.audit.groupLabel')}>
          {Object.keys(GROUPS).map((g) => (
            <button key={g} type="button" aria-pressed={group === g} onClick={() => setGroup(g)} className={chip(group === g)}>
              {t(`admin.audit.groups.${g}`)}
            </button>
          ))}
          <button type="button" aria-pressed={recent} onClick={() => setRecent((r) => !r)} className={chip(recent)}>
            {t('admin.vendors.lastDays', { days: PERIOD_DAYS })}
          </button>
        </div>
      </div>
      <AdminTable
        title={t('admin.audit.listTitle')}
        list={list}
        columns={columns}
        rowKey={(r) => r.id}
        actions={<span className="text-[13px] text-ink-500">{t('admin.audit.immutable')}</span>}
        empty={<EmptyState title={t('admin.audit.empty')} hint={q || recent ? t('admin.vendors.emptyHint') : undefined} />}
      />
    </AdminPage>
  );
}

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isApiError } from '../../api/client';
import { useAdminList, VENDOR_REASONS } from '../../admin/api';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { DecisionModal, type Decision } from '../../admin/components/DecisionModal';
import { EmptyState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';

type Status = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
type Action = 'approve' | 'reject' | 'suspend' | 'reinstate' | 'reopen';

interface AdminVendor {
  id: string;
  companyName: string;
  status: Status;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
  user: { email: string; name: string; emailVerified: boolean };
}

const STATUSES: Status[] = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'];

const STATUS_TONE: Record<Status, ChipTone> = {
  PENDING: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
  SUSPENDED: 'neutral',
};

/** Which decisions each status offers; the server enforces the same table (409 VENDOR_TRANSITION otherwise). */
const ACTIONS: Record<Status, Action[]> = {
  PENDING: ['reject', 'approve'],
  APPROVED: ['suspend'],
  REJECTED: ['reopen'],
  SUSPENDED: ['reinstate'],
};

const formatDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('tr-TR', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

/**
 * A01/A03/A04 [FR-ADM-01] — vendor applications and accounts by status, searched and paged on the server.
 * Every decision goes through the decision modal (reason + note) and lands in the audit log.
 * Faz 2 adds the status counters, the detail page (A02/A25/A27) and the CSV export.
 */
export function AdminVendorsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('PENDING');
  const [search, setSearch] = useState('');
  const [target, setTarget] = useState<{ vendor: AdminVendor; action: Action } | null>(null);
  const q = search.trim().length >= 2 ? search.trim() : undefined;

  const list = useAdminList<AdminVendor>(['vendors'], '/admin/vendors', { status, q });

  const decide = useMutation({
    mutationFn: ({ id, action, decision }: { id: string; action: Action; decision: Decision }) =>
      api(`/admin/vendors/${id}/${action}`, {
        method: 'POST',
        body: { reason: decision.note || undefined, reasonCode: decision.reasonCode },
      }),
    onSuccess: () => {
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ['admin', 'vendors'] });
    },
    // 409: another admin decided first; refresh so the row shows its current status.
    onError: (error) => {
      if (isApiError(error) && error.statusCode === 409) void qc.invalidateQueries({ queryKey: ['admin', 'vendors'] });
    },
  });

  const open = (vendor: AdminVendor, action: Action) => {
    decide.reset();
    setTarget({ vendor, action });
  };

  const columns: Column<AdminVendor>[] = [
    {
      key: 'store',
      header: t('admin.vendors.columns.store'),
      className: 'w-[250px]',
      render: (v) => <span className="font-semibold text-ink-950">{v.companyName}</span>,
    },
    {
      key: 'contact',
      header: t('admin.vendors.columns.contact'),
      className: 'w-[290px]',
      render: (v) => <span className="break-all">{v.user.email}</span>,
    },
    {
      key: 'date',
      header: t(status === 'PENDING' ? 'admin.vendors.columns.applied' : 'admin.vendors.columns.decided'),
      className: 'w-[170px]',
      render: (v) => formatDate(status === 'PENDING' ? v.createdAt : v.decidedAt),
    },
    {
      key: 'status',
      header: t('admin.vendors.columns.status'),
      className: 'w-[180px]',
      render: (v) => <StatusChip tone={STATUS_TONE[v.status]}>{t(`admin.vendors.status.${v.status}`)}</StatusChip>,
    },
    {
      key: 'actions',
      header: t('admin.vendors.columns.actions'),
      render: (v) => (
        <div className="flex flex-wrap gap-2">
          {ACTIONS[v.status].map((action) => (
            <Button
              key={action}
              variant={action === 'approve' || action === 'reinstate' ? 'primary' : 'secondary'}
              className={action === 'approve' || action === 'reinstate' ? adminButton.primary : adminButton.secondary}
              onClick={() => open(v, action)}
            >
              {t(`admin.vendors.actions.${action}`)}
            </Button>
          ))}
        </div>
      ),
    },
  ];

  const positive = target?.action === 'approve' || target?.action === 'reinstate';

  return (
    <AdminPage title={t('admin.vendors.title')} description={t('admin.vendors.subtitle')}>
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
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('admin.vendors.statusFilter')}>
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={s === status}
              onClick={() => setStatus(s)}
              className={cn(
                'rounded-full px-3 py-[7px] text-xs font-semibold transition-colors',
                s === status ? 'bg-[#fcf0cc] text-[#b86e14]' : 'bg-white text-ink-700 hover:bg-ink-100',
              )}
            >
              {t(`admin.vendors.filters.${s}`)}
            </button>
          ))}
        </div>
      </div>

      <AdminTable
        title={t(`admin.vendors.listTitle.${status}`)}
        list={list}
        columns={columns}
        rowKey={(v) => v.id}
        empty={
          <EmptyState
            title={t('admin.vendors.empty')}
            hint={q ? t('admin.vendors.emptyHint') : undefined}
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
        <DecisionModal
          title={t(`admin.vendors.modal.${target.action}.title`, { name: target.vendor.companyName })}
          description={t(`admin.vendors.modal.${target.action}.body`)}
          warning={
            target.action === 'suspend'
              ? t('admin.vendors.modal.suspend.warning', { name: target.vendor.companyName })
              : undefined
          }
          confirmLabel={t(`admin.vendors.actions.${target.action}`)}
          tone={positive ? 'primary' : 'danger'}
          optional={target.action === 'approve'}
          noteLabel={t('admin.vendors.modal.noteLabel')}
          reasons={VENDOR_REASONS}
          pending={decide.isPending}
          error={decide.error}
          onClose={() => setTarget(null)}
          onConfirm={(decision) =>
            decide.mutate({ id: target.vendor.id, action: target.action, decision })
          }
        />
      )}
    </AdminPage>
  );
}

import { FileText } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type ListParams, type ReasonCode, useAdminList } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { useAdminReadOnly, AdminWrite } from '../../admin/components/AdminWrite';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { FilterChips, StatTile } from '../../admin/components/StatTile';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDayTime } from '../../admin/format';
import { usersNav } from '../../admin/nav';
import {
  PROFESSIONAL_STATUSES,
  professionalDocumentLink,
  type ProfessionalRow,
  type ProfessionalStatus,
  useProfessional,
  useProfessionalCounts,
  useProfessionalDecision,
} from '../../admin/professionals.api';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { openLater } from '../../lib/openLater';
import { ROW_PRIMARY } from '../../lib/rowLink';

const STATUS_TONE: Record<ProfessionalStatus, ChipTone> = { PENDING: 'warning', APPROVED: 'success', REJECTED: 'danger', REVOKED: 'neutral' };
const REASONS: readonly ReasonCode[] = ['DOCUMENTS_MISSING', 'DOCUMENTS_INVALID', 'INFO_MISMATCH', 'FRAUD_SUSPECTED', 'POLICY_VIOLATION', 'OTHER'];

/**
 * PRO-V1-1: verified-professional applications. Only an approval here gives the badge (and later the professional inquiry
 * label); a Pro plan never does. Proof files are deleted at every decision (KVKK minimum); e-mail is masked.
 */
export function AdminProfessionalsPage() {
  const { t } = useTranslation();
  const counts = useProfessionalCounts();
  const [status, setStatus] = useState<ProfessionalStatus>('PENDING');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const q = search.trim().length >= 2 ? search.trim() : undefined;
  const params: ListParams = useMemo(() => ({ status, q }), [status, q]);
  const list = useAdminList<ProfessionalRow>(['professionals'], '/admin/professionals', params);
  const current = selectedId && list.items.some((r) => r.userId === selectedId) ? selectedId : list.items[0]?.userId;

  const columns: Column<ProfessionalRow>[] = [
    {
      key: 'user',
      header: t('admin.professionals.columns.user'),
      className: 'w-[240px]',
      render: (r) => (
        <button type="button" {...ROW_PRIMARY} onClick={() => setSelectedId(r.userId)} className="text-left" aria-pressed={r.userId === current}>
          <span className={cn('block font-semibold text-ink-950', r.userId === current && 'text-copper-600')}>{r.name}</span>
          <span className="block text-xs text-ink-500">{r.email}</span>
          {!r.emailVerified && (
            <StatusChip tone="warning" className="mt-1">
              {t('admin.professionals.emailUnverified')}
            </StatusChip>
          )}
        </button>
      ),
    },
    {
      key: 'title',
      header: t('admin.professionals.columns.title'),
      render: (r) => (
        <span className="text-ink-700">
          {t(`professional.titles.${r.title}`)}
          {r.officeName && <span className="block text-xs text-ink-500">{r.officeName}</span>}
        </span>
      ),
    },
    {
      key: 'date',
      header: t(status === 'PENDING' ? 'admin.professionals.columns.submitted' : 'admin.professionals.columns.decided'),
      className: 'w-[160px]',
      render: (r) => formatDayTime(status === 'PENDING' ? r.submittedAt : (r.decidedAt ?? r.submittedAt)),
    },
    { key: 'docs', header: t('admin.professionals.columns.documents'), className: 'w-[90px]', render: (r) => r.documentCount },
  ];

  return (
    <AdminPage
      title={t('admin.professionals.title')}
      description={t('admin.professionals.subtitle')}
      subNav={<SubNav items={usersNav} label={t('admin.nav.users')} />}
    >
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {PROFESSIONAL_STATUSES.map((s) => (
          <StatTile key={s} label={t(`admin.professionals.status.${s}`)} value={counts.data?.[s] ?? '—'} tone={s === 'PENDING' ? 'copper' : 'neutral'} />
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-2.5">
        <div className="w-full max-w-[420px] space-y-[7px]">
          <label htmlFor="pro-search" className="block text-xs font-semibold text-ink-700">
            {t('admin.professionals.search')}
          </label>
          <input id="pro-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} className={adminControl} />
        </div>
        <FilterChips
          label={t('admin.professionals.filterLabel')}
          value={status}
          onChange={(s) => {
            setStatus(s);
            setSelectedId(undefined);
          }}
          options={PROFESSIONAL_STATUSES.map((value) => ({ value, label: t(`admin.professionals.status.${value}`) }))}
        />
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[1.6fr_1fr]">
        <AdminTable
          title={t('admin.professionals.listTitle')}
          list={list}
          columns={columns}
          rowKey={(r) => r.userId}
          empty={<EmptyState title={t('admin.professionals.empty')} />}
        />
        {current ? <ProfessionalPanel key={current} userId={current} /> : null}
      </div>
    </AdminPage>
  );
}

function ProfessionalPanel({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const readOnly = useAdminReadOnly();
  const detail = useProfessional(userId);
  const decision = useProfessionalDecision();
  const [modal, setModal] = useState<'approve' | 'reject' | 'revoke' | null>(null);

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
  const p = detail.data;
  const close = () => setModal(null);
  const row = (label: string, value: string | null) => (
    <div className="flex justify-between gap-4 border-t border-ink-100 py-2 text-[13px]">
      <span className="text-ink-500">{label}</span>
      <span className="text-right font-semibold text-ink-950">{value || '—'}</span>
    </div>
  );

  return (
    <div className="space-y-6">
      <AdminCard title={p.name} actions={<StatusChip tone={STATUS_TONE[p.status]}>{t(`admin.professionals.status.${p.status}`)}</StatusChip>}>
        <p className="text-xs text-ink-500">
          {p.email} · {t('admin.professionals.submittedAt', { date: formatDayTime(p.submittedAt) })}
        </p>
        {!p.emailVerified && (
          <p className="mt-3 rounded-[10px] bg-[#fcf0cc] p-3 text-[13px] text-[#b86e14]">{t('admin.professionals.emailUnverifiedHint')}</p>
        )}
        <div className="mt-3">
          {row(t('professional.fields.title'), t(`professional.titles.${p.title}`))}
          {row(t('professional.fields.officeName'), p.officeName)}
          {row(t('professional.fields.city'), p.city)}
          {row(t('professional.fields.registrationNo'), p.registrationNo)}
          {row(t('professional.fields.websiteUrl'), p.websiteUrl)}
        </div>
        {p.websiteUrl && (
          <a href={p.websiteUrl} target="_blank" rel="noopener noreferrer nofollow" className="mt-2 inline-block text-xs font-semibold text-emerald-600 hover:underline">
            {t('admin.professionals.openWebsite')}
          </a>
        )}
        {p.decisionReason && (
          <p className="mt-3 rounded-[10px] bg-ink-50 p-3 text-[13px] text-ink-700">
            {t('professional.reason')}: {p.decisionReason}
          </p>
        )}

        <h3 className="mt-5 text-xs font-semibold text-ink-500">{t('admin.professionals.documents')}</h3>
        {p.documents.length === 0 ? (
          <p className="mt-1 text-[13px] text-ink-500">{t(p.status === 'PENDING' ? 'admin.professionals.noDocuments' : 'admin.professionals.documentsDeleted')}</p>
        ) : (
          <ul className="mt-1 space-y-1.5">
            {p.documents.map((doc) => (
              <li key={doc.id} className="flex items-center gap-2 text-[13px]">
                <FileText className="size-4 shrink-0 text-ink-500" aria-hidden />
                {readOnly ? (
                  <span className="truncate text-ink-700">{doc.name}</span>
                ) : (
                  <button type="button" className="truncate text-left font-semibold text-emerald-600 hover:underline" onClick={() => openLater(professionalDocumentLink(userId, doc.id))}>
                    {doc.name}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-ink-500">{t('admin.professionals.documentsAudited')}</p>

        <div className="mt-5 flex flex-wrap gap-2.5">
          {p.status === 'PENDING' && (
            <>
              <AdminWrite>
                <Button variant="primary" className={adminButton.primary} disabled={!p.emailVerified} onClick={() => setModal('approve')}>
                  {t('admin.professionals.approve')}
                </Button>
              </AdminWrite>
              <AdminWrite>
                <Button variant="secondary" className={adminButton.secondary} onClick={() => setModal('reject')}>
                  {t('admin.professionals.reject')}
                </Button>
              </AdminWrite>
            </>
          )}
          {p.status === 'APPROVED' && (
            <AdminWrite>
              <Button variant="secondary" className={adminButton.secondary} onClick={() => setModal('revoke')}>
                {t('admin.professionals.revoke')}
              </Button>
            </AdminWrite>
          )}
        </div>
      </AdminCard>

      <AdminCard title={t('admin.professionals.rulesTitle')}>
        <p className="text-[13px] text-ink-700">{t('admin.professionals.rulesBody')}</p>
      </AdminCard>

      {p.history.length > 0 && (
        <AdminCard title={t('admin.customers.history')}>
          <ul className="divide-y divide-ink-100 text-[13px]">
            {p.history.map((h) => (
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

      {modal === 'approve' && (
        <DecisionModal
          title={t('admin.professionals.approveTitle', { name: p.name })}
          description={t('admin.professionals.approveBody')}
          confirmLabel={t('admin.professionals.approve')}
          tone="primary"
          reasons={[]}
          optional
          noteLabel={t('admin.professionals.internalNote')}
          pending={decision.isPending}
          error={decision.error}
          onClose={close}
          onConfirm={(d) => decision.mutate({ userId, action: 'approve', updatedAt: p.updatedAt, note: d.note || undefined }, { onSuccess: close })}
        />
      )}
      {(modal === 'reject' || modal === 'revoke') && (
        <DecisionModal
          title={t(`admin.professionals.${modal}Title`, { name: p.name })}
          description={t(`admin.professionals.${modal}Body`)}
          confirmLabel={t(`admin.professionals.${modal}`)}
          reasons={REASONS}
          noteLabel={t('admin.professionals.reasonToUser')}
          pending={decision.isPending}
          error={decision.error}
          onClose={close}
          onConfirm={(d) =>
            decision.mutate(
              modal === 'reject'
                ? { userId, action: 'reject', updatedAt: p.updatedAt, reason: d.note, reasonCode: d.reasonCode }
                : { userId, action: 'revoke', reason: d.note, reasonCode: d.reasonCode },
              { onSuccess: close },
            )
          }
        />
      )}
    </div>
  );
}

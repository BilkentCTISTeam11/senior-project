import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { CONTENT_REASONS, type ListParams, type ReasonCode, useAdminList } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { ConfirmModal } from '../../admin/components/ConfirmModal';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { FilterChips } from '../../admin/components/StatTile';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDayTime } from '../../admin/format';
import { moderationNav } from '../../admin/nav';
import { type MessageReportDetail, type MessageReportRow, type MessageReportStatus, reportNumber, type Risk, useMessageReport, useMessageReportDecision } from '../../admin/people.api';
import { adminButton, adminControl } from '../../admin/styles';
import { formatPrice } from '../../catalog/catalog.api';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

const RISK_TONE: Record<Risk, ChipTone> = { HIGH: 'danger', MEDIUM: 'warning', LOW: 'neutral' };
const STATUS_TONE: Record<MessageReportStatus, ChipTone> = { OPEN: 'warning', NO_VIOLATION: 'neutral', WARNED: 'info', RESTRICTED: 'danger' };
const STATUSES: MessageReportStatus[] = ['OPEN', 'NO_VIOLATION', 'WARNED', 'RESTRICTED'];

/**
 * A28 Inquiry ve Mesaj Raporları [FR-MSG-06]: reports from either side of a conversation. The thread opens with
 * phone numbers and e-mail addresses masked, and every opening is written to the audit log. Decisions: no
 * violation, a warning e-mail to the reported side, or restricting the thread (both sides can still read it).
 */
export function AdminMessageReportsPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const [status, setStatus] = useState<MessageReportStatus>('OPEN');
  const [selectedId, setSelectedId] = useState<string | undefined>(searchParams.get('report') ?? undefined);
  const params: ListParams = useMemo(() => ({ status }), [status]);
  const list = useAdminList<MessageReportRow>(['message-reports'], '/admin/message-reports', params);
  const current = selectedId ?? list.items[0]?.id;

  return (
    <AdminPage title={t('admin.messageReports.title')} description={t('admin.messageReports.subtitle')} subNav={<SubNav items={moderationNav} label={t('admin.nav.moderation')} />}>
      <FilterChips
        label={t('admin.messageReports.statusLabel')}
        value={status}
        onChange={(s) => {
          setStatus(s);
          setSelectedId(undefined);
        }}
        options={STATUSES.map((value) => ({ value, label: t(`admin.messageReports.status.${value}`) }))}
      />
      {list.query.isError ? (
        <AdminCard>
          <ErrorState error={list.query.error} onRetry={() => void list.query.refetch()} />
        </AdminCard>
      ) : list.query.isSuccess && list.items.length === 0 && !selectedId ? (
        <AdminCard>
          <EmptyState title={t('admin.messageReports.empty')} hint={t('admin.messageReports.emptyHint')} />
        </AdminCard>
      ) : (
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(220px,0.8fr)_2fr_1.2fr]">
          <AdminCard title={t('admin.messageReports.queue', { count: list.total })}>
            {list.query.isPending ? (
              <p className="text-sm text-ink-500" role="status">
                {t('common.loading')}
              </p>
            ) : (
              <ul className="space-y-2" role="listbox" aria-label={t('admin.messageReports.queueLabel')}>
                {list.items.map((r) => {
                  const selected = r.id === current;
                  return (
                    <li key={r.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => setSelectedId(r.id)}
                        className={cn('w-full rounded-[10px] border p-3 text-left transition-colors', selected ? 'border-copper-100 bg-copper-100' : 'border-ink-200 bg-white hover:bg-ink-50')}
                      >
                        <p className="text-[13px] font-semibold text-ink-950">
                          {reportNumber('MSG', r.number)} · {t(`admin.messageReports.reasons.${r.reason}`)}
                        </p>
                        <p className="mt-1 truncate text-xs text-ink-500">
                          {r.thread.user} ↔ {r.thread.vendor}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-500">
                          {t(`admin.messageReports.side.${r.reporterSide}`)}
                          {r.thread.hasDesign && ` · ${t('admin.messageReports.hasDesign')}`}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {list.query.hasNextPage && (
              <Button variant="secondary" className={cn(adminButton.secondary, 'mt-3 w-full')} loading={list.query.isFetchingNextPage} onClick={() => void list.query.fetchNextPage()}>
                {t('admin.table.loadMore', { shown: list.items.length, total: list.total })}
              </Button>
            )}
          </AdminCard>
          {current ? <ReportPanels key={current} id={current} onDecided={() => setSelectedId(undefined)} /> : null}
        </div>
      )}
    </AdminPage>
  );
}

function ReportPanels({ id, onDecided }: { id: string; onDecided: () => void }) {
  const { t } = useTranslation();
  const detail = useMessageReport(id);
  if (detail.isPending) {
    return (
      <p className="text-ink-500" role="status">
        {t('common.loading')}
      </p>
    );
  }
  if (detail.isError) {
    return (
      <AdminCard className="xl:col-span-2">
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </AdminCard>
    );
  }
  return (
    <>
      <Thread report={detail.data} />
      <DecisionPanel report={detail.data} onDecided={onDecided} />
    </>
  );
}

function Thread({ report }: { report: MessageReportDetail }) {
  const { t } = useTranslation();
  return (
    <AdminCard
      title={t('admin.messageReports.thread', { number: reportNumber('MSG', report.number) })}
      subtitle={`${report.thread.user.name} ↔ ${report.thread.vendor.companyName}${report.thread.product ? ` · ${report.thread.product.name}` : ''}`}
      actions={report.contactsMasked ? <StatusChip tone="info">{t('admin.messageReports.masked')}</StatusChip> : undefined}
    >
      {report.thread.restrictedAt && (
        <p className="mb-3 rounded-[10px] bg-[#fde6e3] px-3 py-2 text-xs font-semibold text-danger-600">{t('admin.messageReports.restrictedSince', { time: formatDayTime(report.thread.restrictedAt) })}</p>
      )}
      <ol className="space-y-3">
        {report.messages.map((m) => (
          <li key={m.id} className={cn('flex', m.side === 'VENDOR' ? 'justify-end' : 'justify-start')}>
            <div
              className={cn(
                'max-w-[80%] rounded-[10px] px-4 py-3 text-[13px]',
                m.reported ? 'w-full max-w-none bg-copper-100' : m.side === 'VENDOR' ? 'bg-copper-100/70' : 'bg-ink-100',
              )}
            >
              {m.reported && <p className="mb-1 text-xs font-semibold text-danger-600">{t('admin.messageReports.reportedMessage')}</p>}
              <p className="whitespace-pre-line text-ink-950">{m.body}</p>
              {m.design && (
                <p className="mt-2 rounded-lg bg-white/70 px-3 py-2 text-xs text-ink-700">
                  {t('admin.messageReports.design', { name: m.design.name, count: m.design.lines })}
                  {m.design.total !== null && ` · ${formatPrice(m.design.total, m.design.currency)}`}
                </p>
              )}
              <p className="mt-1 text-[11px] text-ink-500">
                {t(`admin.messageReports.side.${m.side}`)} · {formatDayTime(m.sentAt)}
              </p>
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-xs text-ink-500">{t('admin.messageReports.auditNote')}</p>
    </AdminCard>
  );
}

function DecisionPanel({ report, onDecided }: { report: MessageReportDetail; onDecided: () => void }) {
  const { t } = useTranslation();
  const decide = useMessageReportDecision();
  const [reasonCode, setReasonCode] = useState<ReasonCode | ''>('');
  const [note, setNote] = useState('');
  const [confirmRestrict, setConfirmRestrict] = useState(false);
  const open = report.status === 'OPEN';
  const noteOk = note.trim().length >= 3;
  const submit = (decision: 'NO_VIOLATION' | 'WARN' | 'RESTRICT') =>
    decide.mutate({ id: report.id, decision, reasonCode: reasonCode || undefined, note: note.trim() }, { onSuccess: () => { setConfirmRestrict(false); onDecided(); } });

  return (
    <div className="space-y-6">
      <AdminCard title={t('admin.messageReports.decision')}>
        <dl className="divide-y divide-ink-100 text-[13px]">
          <div className="py-2.5">
            <dt className="sr-only">{t('admin.messageReports.reason')}</dt>
            <dd className="font-semibold text-ink-950">
              {t('admin.messageReports.reasonValue', { reason: t(`admin.messageReports.reasons.${report.reason}`) })}
            </dd>
            {report.note && <dd className="mt-1 text-ink-700">“{report.note}”</dd>}
          </div>
          <div className="flex items-center gap-2 py-2.5">
            <dt className="text-ink-700">{t('admin.messageReports.risk')}</dt>
            <dd>
              <StatusChip tone={RISK_TONE[report.risk]}>{t(`admin.customers.risk.${report.risk}`)}</StatusChip>
            </dd>
          </div>
          <div className="py-2.5 text-ink-700">
            {t('admin.messageReports.prior', { count: report.priorViolations, name: report.reported.name })}
          </div>
        </dl>

        {open ? (
          <div className="mt-3 space-y-3">
            <div className="space-y-[7px]">
              <label htmlFor="mr-reason" className="block text-xs font-semibold text-ink-700">
                {t('admin.decision.reasonLabel')}
                <span className="font-normal text-ink-500"> · {t('admin.messageReports.reasonForAction')}</span>
              </label>
              <select id="mr-reason" value={reasonCode} onChange={(e) => setReasonCode(e.target.value as ReasonCode | '')} className={adminControl}>
                <option value="">{t('admin.decision.reasonPlaceholder')}</option>
                {CONTENT_REASONS.map((code) => (
                  <option key={code} value={code}>
                    {t(`admin.reasons.${code}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-[7px]">
              <label htmlFor="mr-note" className="block text-xs font-semibold text-ink-700">
                {t('admin.messageReports.note')}
              </label>
              <textarea id="mr-note" value={note} maxLength={500} rows={4} onChange={(e) => setNote(e.target.value)} placeholder={t('admin.messageReports.notePlaceholder')} className={cn(adminControl, 'h-auto py-2.5')} />
            </div>
            {decide.isError && (
              <p role="alert" className="text-sm text-danger-600">
                {apiErrorMessage(t, decide.error)}
              </p>
            )}
            <div className="flex flex-wrap gap-2.5">
              <AdminWrite>
                <Button variant="secondary" className={adminButton.secondary} disabled={!noteOk} loading={decide.isPending && decide.variables?.decision === 'NO_VIOLATION'} onClick={() => submit('NO_VIOLATION')}>
                  {t('admin.messageReports.noViolation')}
                </Button>
              </AdminWrite>
              <AdminWrite>
                <Button variant="secondary" className={adminButton.secondary} disabled={!noteOk || !reasonCode} loading={decide.isPending && decide.variables?.decision === 'WARN'} onClick={() => submit('WARN')}>
                  {t('admin.messageReports.warn')}
                </Button>
              </AdminWrite>
              <AdminWrite>
                <Button variant="primary" className={adminButton.primary} disabled={!noteOk || !reasonCode} onClick={() => setConfirmRestrict(true)}>
                  {t('admin.messageReports.restrict')}
                </Button>
              </AdminWrite>
            </div>
            {(!noteOk || !reasonCode) && <p className="text-xs text-ink-500">{t('admin.messageReports.requirements')}</p>}
          </div>
        ) : (
          <p className="mt-3">
            <StatusChip tone={STATUS_TONE[report.status]}>{t(`admin.messageReports.status.${report.status}`)}</StatusChip>
            {report.decidedAt && <span className="ml-2 text-xs text-ink-500">{formatDayTime(report.decidedAt)}</span>}
          </p>
        )}
      </AdminCard>

      <AdminCard title={t('admin.messageReports.notifyTitle')}>
        <p className="text-[13px] text-ink-700">{t('admin.messageReports.notifyBody')}</p>
      </AdminCard>

      {confirmRestrict && (
        <ConfirmModal
          title={t('admin.messageReports.restrictTitle', { number: report.thread.number })}
          description={t('admin.messageReports.restrictBody')}
          confirmLabel={t('admin.messageReports.restrict')}
          tone="danger"
          pending={decide.isPending}
          error={decide.error}
          onClose={() => setConfirmRestrict(false)}
          onConfirm={() => submit('RESTRICT')}
        />
      )}
    </div>
  );
}

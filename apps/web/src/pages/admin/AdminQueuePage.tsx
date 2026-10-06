import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAdminMe } from '../../admin/access.api';
import { type ListParams, useAdminList, VENDOR_REASONS } from '../../admin/api';
import { AdminCard, Fact } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { EmptyState } from '../../admin/components/StateViews';
import { FilterChips } from '../../admin/components/StatTile';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDayTime, timeAgo } from '../../admin/format';
import { moderationNav } from '../../admin/nav';
import { appealDocumentLink, type QueueItem, type QueueKind, reportNumber, type Risk, useAppealDecision, useQueueCounts } from '../../admin/people.api';
import { adminButton, adminLinkButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { ROW_PRIMARY } from '../../lib/rowLink';
import { AdminWrite } from '../../admin/components/AdminWrite';

type Filter = 'all' | QueueKind | 'high';
const PRIORITY_TONE: Record<Risk, ChipTone> = { HIGH: 'danger', MEDIUM: 'warning', LOW: 'neutral' };
const PREFIX: Record<QueueKind, 'APL' | 'RPT' | 'MSG'> = { APPEAL: 'APL', REVIEW: 'RPT', MESSAGE: 'MSG' };

/**
 * A15 Raporlar ve İtirazlar [FR-ADM-07]: vendor account appeals (#APL), review reports (#RPT) and message reports
 * (#MSG) in one queue, oldest first, against the A18 target time. Appeals are decided here ("İlk kararı koru" =
 * reject, "Kararı değiştir" = accept); reports open their own screens (A07, A28). Only account decisions can be
 * appealed (K6).
 */
export function AdminQueuePage() {
  const { t, i18n } = useTranslation();
  const counts = useQueueCounts();
  // Roles without the moderation area (vendor operations) only get the appeals from the API; offer only those.
  const me = useAdminMe();
  const reportsVisible = me.data?.areas.includes('moderation') ?? true;
  const [filter, setFilter] = useState<Filter>('all');
  const [selectedId, setSelectedId] = useState<string>();
  const params: ListParams = useMemo(() => ({ kind: filter === 'all' || filter === 'high' ? undefined : filter, priority: filter === 'high' ? 'high' : undefined }), [filter]);
  const list = useAdminList<QueueItem>(['queue'], '/admin/queue', params);
  const index = list.items.findIndex((i) => i.id === selectedId);
  const current = index >= 0 ? list.items[index] : list.items[0];
  const next = () => {
    const at = current ? list.items.indexOf(current) : -1;
    const following = list.items[at + 1] ?? list.items[0];
    if (following) setSelectedId(following.id);
  };

  const columns: Column<QueueItem>[] = [
    {
      key: 'number',
      header: t('admin.queue.columns.number'),
      className: 'w-[120px]',
      render: (r) => (
        <button type="button" {...ROW_PRIMARY} onClick={() => setSelectedId(r.id)} aria-pressed={r.id === current?.id} className={cn('font-semibold', r.id === current?.id ? 'text-copper-600' : 'text-ink-950')}>
          {reportNumber(PREFIX[r.kind], r.number)}
        </button>
      ),
    },
    { key: 'subject', header: t('admin.queue.columns.subject'), className: 'w-[200px]', render: (r) => <span className="text-ink-950">{r.subject}</span> },
    { key: 'summary', header: t('admin.queue.columns.summary'), className: 'w-[260px]', render: (r) => <span className="line-clamp-2">{summaryOf(t, r)}</span> },
    { key: 'age', header: t('admin.queue.columns.age'), className: 'w-[140px]', render: (r) => timeAgo(r.openedAt, i18n.language) },
    { key: 'priority', header: t('admin.queue.columns.priority'), render: (r) => <StatusChip tone={PRIORITY_TONE[r.priority]}>{t(`admin.queue.priority.${r.priority}`)}</StatusChip> },
  ];

  return (
    <AdminPage
      title={t('admin.queue.title')}
      description={t('admin.queue.subtitle')}
      subNav={<SubNav items={moderationNav} label={t('admin.nav.moderation')} />}
      actions={
        <>
          <Link to="/admin/settings/policies" className={adminLinkButton}>
            {t('admin.queue.policies')}
          </Link>
          <Button variant="primary" className={adminButton.primary} disabled={list.items.length < 2} onClick={next}>
            {t('admin.queue.next')}
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <FilterChips
          label={t('admin.queue.filterLabel')}
          value={filter}
          onChange={(f) => {
            setFilter(f);
            setSelectedId(undefined);
          }}
          options={(['all', 'APPEAL', 'REVIEW', 'MESSAGE', 'high'] as const).filter((value) => reportsVisible || (value !== 'REVIEW' && value !== 'MESSAGE')).map((value) => ({
            value,
            label: t(`admin.queue.filters.${value}`, { count: counts.data ? { all: counts.data.total, APPEAL: counts.data.appeals, REVIEW: counts.data.reviews, MESSAGE: counts.data.messages, high: counts.data.high }[value] : 0 }),
          }))}
        />
        {counts.data && <span className="ml-auto text-xs font-semibold text-copper-600">{t('admin.queue.target', { hours: counts.data.targetHours })}</span>}
      </div>
      <div className="grid items-start gap-6 xl:grid-cols-[1.8fr_1fr]">
        <AdminTable
          title={t('admin.queue.listTitle')}
          list={list}
          columns={columns}
          rowKey={(r) => r.id}
          empty={<EmptyState title={t('admin.queue.empty')} hint={filter !== 'all' ? t('admin.vendors.emptyHint') : undefined} />}
        />
        {current ? <QueuePanel key={current.id} item={current} onDecided={() => setSelectedId(undefined)} /> : null}
      </div>
    </AdminPage>
  );
}

function summaryOf(t: (key: string, options?: Record<string, unknown>) => string, r: QueueItem): string {
  if (r.kind === 'APPEAL') return t(`admin.queue.appealOf.${r.detail.vendorStatus === 'SUSPENDED' ? 'SUSPENDED' : 'REJECTED'}`);
  if (r.kind === 'MESSAGE') return t(`admin.messageReports.reasons.${r.summary}`, { defaultValue: r.summary ?? '' });
  return r.summary ?? '';
}

function QueuePanel({ item, onDecided }: { item: QueueItem; onDecided: () => void }) {
  const { t } = useTranslation();
  const decide = useAppealDecision();
  const [modal, setModal] = useState<'keep' | 'change' | null>(null);
  const [docError, setDocError] = useState(false);
  const prefix = PREFIX[item.kind];
  const openDocument = async (index: number) => {
    setDocError(false);
    try {
      const { url } = await appealDocumentLink(item.id, index);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      setDocError(true);
    }
  };

  return (
    <div className="space-y-6">
      <AdminCard title={t(`admin.queue.selected.${item.kind}`)} actions={<span className="text-xs font-semibold text-copper-600">{reportNumber(prefix, item.number)}</span>}>
        <p className="text-[17px] font-semibold text-ink-950">{item.subject}</p>
        {item.kind === 'APPEAL' ? (
          <>
            <p className="mt-2 whitespace-pre-line text-[13px] text-ink-700">{item.detail.message || t('admin.queue.noMessage')}</p>
            <dl className="mt-4 grid gap-4 border-t border-ink-100 pt-4 sm:grid-cols-2">
              <Fact label={t('admin.queue.firstDecision')} value={`${t(`admin.queue.decisionOf.${item.detail.vendorStatus === 'SUSPENDED' ? 'SUSPENDED' : 'REJECTED'}`)}${item.detail.decisionReason ? ` · ${item.detail.decisionReason}` : ''}`} />
              <Fact label={t('admin.queue.appealDate')} value={formatDayTime(item.openedAt)} />
            </dl>
            {(item.detail.documents ?? 0) > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {Array.from({ length: item.detail.documents ?? 0 }, (_, i) => (
                  <button key={i} type="button" onClick={() => void openDocument(i)} className="rounded-full bg-copper-100 px-3 py-[7px] text-xs font-semibold text-ink-900 hover:bg-copper-100/70">
                    {t('admin.queue.document', { n: i + 1 })}
                  </button>
                ))}
              </div>
            )}
            {docError && <p className="mt-2 text-xs text-danger-600">{t('admin.decision.failed')}</p>}
          </>
        ) : (
          <dl className="mt-4 grid gap-4 border-t border-ink-100 pt-4 sm:grid-cols-2">
            <Fact label={t('admin.queue.reason')} value={summaryOf(t, item)} />
            <Fact label={t('admin.queue.reportedAt')} value={formatDayTime(item.openedAt)} />
            {item.kind === 'REVIEW' && <Fact label={t('admin.queue.reportedBy')} value={item.detail.reportedBy} />}
            {item.kind === 'MESSAGE' && <Fact label={t('admin.queue.reporter')} value={t(`admin.messageReports.side.${item.detail.reporterSide}`)} />}
          </dl>
        )}
      </AdminCard>

      <AdminCard title={t('admin.queue.review')}>
        {item.kind === 'APPEAL' ? (
          <>
            <p className="text-[13px] text-ink-700">{t('admin.queue.reviewHint')}</p>
            <div className="mt-4 flex flex-col items-start gap-2.5">
              <AdminWrite>
                <Button variant="secondary" className={adminButton.secondary} onClick={() => setModal('keep')}>
                  {t('admin.queue.keep')}
                </Button>
              </AdminWrite>
              <AdminWrite>
                <Button variant="primary" className={adminButton.primary} onClick={() => setModal('change')}>
                  {t('admin.queue.change')}
                </Button>
              </AdminWrite>
            </div>
          </>
        ) : (
          <>
            <p className="text-[13px] text-ink-700">{t(item.kind === 'REVIEW' ? 'admin.queue.reviewReportHint' : 'admin.queue.messageReportHint')}</p>
            <Link
              to={item.kind === 'REVIEW' ? `/admin/moderation/reports/${item.id}` : `/admin/moderation/messages?report=${item.id}`}
              className={cn(adminLinkButton, 'mt-4')}
            >
              {t('admin.queue.openReport')}
            </Link>
          </>
        )}
      </AdminCard>

      {modal && (
        <DecisionModal
          title={t(modal === 'keep' ? 'admin.queue.keepTitle' : 'admin.queue.changeTitle', { name: item.subject })}
          description={t(modal === 'keep' ? 'admin.queue.keepBody' : 'admin.queue.changeBody')}
          confirmLabel={t(modal === 'keep' ? 'admin.queue.keep' : 'admin.queue.change')}
          tone={modal === 'keep' ? 'danger' : 'primary'}
          reasons={VENDOR_REASONS}
          noteLabel={t('admin.queue.noteToVendor')}
          pending={decide.isPending}
          error={decide.error}
          onClose={() => setModal(null)}
          onConfirm={(d) =>
            decide.mutate(
              { id: item.id, action: modal === 'keep' ? 'reject' : 'accept', reasonCode: d.reasonCode, note: d.note },
              {
                onSuccess: () => {
                  setModal(null);
                  onDecided();
                },
              },
            )
          }
        />
      )}
    </div>
  );
}

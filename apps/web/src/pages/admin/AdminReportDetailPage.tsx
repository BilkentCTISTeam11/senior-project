import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { CONTENT_REASONS, type ReasonCode } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { ErrorState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDate } from '../../admin/format';
import { ReviewBody } from '../../admin/components/ReviewBody';
import { type ReportDetail, useReportDetail, useReportDecision, useReviewVisibility } from '../../admin/moderation.api';
import { moderationNav } from '../../admin/nav';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

const STATUS_TONE: Record<string, ChipTone> = { OPEN: 'warning', UPHELD: 'danger', DISMISSED: 'neutral' };

/** A07 Yorum Moderasyonu Detay [FR-ADM-07]: the reported review in context and the logged decision. */
export function AdminReportDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const report = useReportDetail(id);
  const nav = <SubNav items={moderationNav} label={t('admin.nav.moderation')} />;

  if (report.isPending || report.isError) {
    return (
      <AdminPage title={t('admin.moderation.detail.title')} subNav={nav}>
        {report.isPending ? (
          <p className="text-ink-500" role="status">
            {t('common.loading')}
          </p>
        ) : (
          <ErrorState error={report.error} onRetry={() => void report.refetch()} />
        )}
      </AdminPage>
    );
  }
  const r = report.data;
  return (
    <AdminPage title={t('admin.moderation.detail.title')} description={t('admin.moderation.detail.subtitle')} subNav={nav}>
      <div className="grid gap-6 lg:grid-cols-2">
        <ReviewCard report={r} />
        <DecisionCard report={r} />
      </div>
    </AdminPage>
  );
}

function ReviewCard({ report }: { report: ReportDetail }) {
  const { t } = useTranslation();
  const review = report.review;
  return (
    <AdminCard title={t('admin.moderation.detail.review')}>
      {!review ? (
        <p className="text-sm text-ink-500">{t('admin.moderation.detail.reviewGone')}</p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip tone="warning">{t('admin.moderation.detail.reportCount', { count: report.reports.length })}</StatusChip>
            <span className="text-[13px] text-ink-700" data-testid="report-reporter">
              {report.reporter
                ? t('admin.moderation.detail.reportedByUser', { name: report.reporter.name })
                : t('admin.moderation.detail.reportedByStore', { vendor: report.vendor?.companyName ?? '' })}
            </span>
          </div>
          <ReviewBody review={review} />
          {review.reply && (
            <div className="rounded-[10px] bg-ink-50 p-3 text-sm">
              <p className="text-xs font-semibold text-ink-500">
                {t('admin.moderation.detail.reply', { vendor: report.vendor?.companyName ?? '' })} · {t(`admin.moderation.replyStatus.${review.reply.status}`)}
              </p>
              <p className="mt-1 text-ink-950">{review.reply.body}</p>
            </div>
          )}
          <div className="border-t border-ink-200 pt-4">
            <h3 className="mb-2 text-[11px] font-semibold uppercase text-ink-500">{t('admin.moderation.detail.reasons')}</h3>
            <ul className="divide-y divide-ink-200 text-[13px]">
              {report.reports.map((x) => (
                <li key={x.id} className={cn('flex flex-wrap items-center gap-3 py-3', x.id === report.id && 'font-semibold')}>
                  <span className="min-w-0 flex-1 text-ink-950">{x.reason}</span>
                  <span className="text-ink-500">{t(`admin.moderation.reporter.${x.source}`)}</span>
                  <StatusChip tone={STATUS_TONE[x.status] ?? 'neutral'}>{t(`admin.moderation.reportStatus.${x.status}`)}</StatusChip>
                  <span className="text-ink-500">{formatDate(x.createdAt)}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </AdminCard>
  );
}

type Action = 'uphold' | 'dismiss' | 'hide' | 'restore' | 'remove';

function DecisionCard({ report }: { report: ReportDetail }) {
  const { t } = useTranslation();
  const decide = useReportDecision();
  const visibility = useReviewVisibility();
  const review = report.review;
  const open = report.status === 'OPEN';
  // Removing is final, so it is always the last choice and never offered for a removed review.
  const actions: Action[] =
    !review || review.status === 'REMOVED'
      ? open ? ['dismiss'] : []
      : open
        ? ['uphold', 'dismiss', 'remove']
        : review.status === 'HIDDEN'
          ? ['restore', 'remove']
          : ['hide', 'remove'];
  const [chosen, setAction] = useState<Action | ''>(actions[0] ?? '');
  // After a decision the record changes and so do the available actions.
  const action: Action | '' = chosen && actions.includes(chosen) ? chosen : (actions[0] ?? '');
  const [reasonCode, setReasonCode] = useState<ReasonCode | ''>('');
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const pending = decide.isPending || visibility.isPending;

  const apply = (d: { reasonCode?: ReasonCode; note: string }) => {
    // The next action starts from an empty note and reason, not the previous decision's.
    const done = { onSuccess: () => { setConfirming(false); setNote(''); setReasonCode(''); } };
    if (action === 'uphold' || action === 'dismiss') decide.mutate({ id: report.id, action, reasonCode: d.reasonCode, note: d.note }, done);
    else if (review && (action === 'hide' || action === 'restore' || action === 'remove')) visibility.mutate({ kind: review.kind, id: review.id, action, reasonCode: d.reasonCode, note: d.note }, done);
  };

  return (
    <AdminCard title={t('admin.moderation.detail.decision')} subtitle={t('admin.moderation.detail.logged')}>
      {!open && (
        <p className="mb-4 text-sm text-ink-700">
          {t('admin.moderation.detail.decided', { status: t(`admin.moderation.reportStatus.${report.status}`) })}
          {actions.length > 0 && ` ${t('admin.moderation.detail.followUp')}`}
        </p>
      )}
      {actions.length === 0 ? null : (
        <div className="space-y-4">
          <div className="space-y-[7px]">
            <label htmlFor="a07-action" className="block text-xs font-semibold text-ink-700">
              {t('admin.moderation.detail.action')}
            </label>
            <select id="a07-action" value={action} onChange={(e) => setAction(e.target.value as Action)} className={adminControl}>
              {actions.map((a) => (
                <option key={a} value={a}>
                  {t(`admin.moderation.detail.actions.${a}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-[7px]">
            <label htmlFor="a07-reason" className="block text-xs font-semibold text-ink-700">
              {t('admin.decision.reasonLabel')}
            </label>
            <select id="a07-reason" value={reasonCode} onChange={(e) => setReasonCode(e.target.value as ReasonCode | '')} className={adminControl}>
              <option value="">{t('admin.moderation.detail.rulePlaceholder')}</option>
              {CONTENT_REASONS.map((code) => (
                <option key={code} value={code}>
                  {t(`admin.reasons.${code}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-[7px]">
            <label htmlFor="a07-note" className="block text-xs font-semibold text-ink-700">
              {t('admin.decision.noteLabel')}
            </label>
            <textarea id="a07-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('admin.moderation.detail.notePlaceholder')} className={cn(adminControl, 'h-auto py-2.5')} />
          </div>
          <AdminWrite>
            <Button variant="danger" className={adminButton.danger} onClick={() => setConfirming(true)} disabled={!action}>
              {t('admin.moderation.detail.apply')}
            </Button>
          </AdminWrite>
        </div>
      )}
      {confirming && action && (
        <DecisionModal
          title={t(`admin.moderation.detail.actions.${action}`)}
          description={t(`admin.moderation.detail.confirm.${action}`)}
          confirmLabel={t('admin.moderation.detail.apply')}
          tone={action === 'dismiss' || action === 'restore' ? 'primary' : 'danger'}
          reasons={CONTENT_REASONS}
          optional={action === 'dismiss'}
          initial={{ reasonCode: reasonCode || undefined, note }}
          pending={pending}
          error={decide.error ?? visibility.error}
          onClose={() => setConfirming(false)}
          onConfirm={apply}
        />
      )}
    </AdminCard>
  );
}

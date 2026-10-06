import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CONTENT_REASONS, type ReasonCode, useAdminList } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { ReviewBody } from '../../admin/components/ReviewBody';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { SubNav } from '../../admin/components/SubNav';
import { type ReplyRow, reviewOf, useReplyDecision, useReplyDetail } from '../../admin/moderation.api';
import { moderationNav } from '../../admin/nav';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

/**
 * A21 Yorum ve Cevap Ön Onayı [FR-REV-11, FR-ADM-07] — decision K6: customer reviews go live at once; what waits
 * for approval is the vendor's public reply. Three panels: queue, the reply in its context, the decision.
 */
export function AdminReplyQueuePage() {
  const { t } = useTranslation();
  const list = useAdminList<ReplyRow>(['moderation', 'replies'], '/admin/reviews/replies');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const current = list.items.find((r) => r.id === selectedId) ?? list.items[0];

  return (
    <AdminPage
      title={t('admin.replies.title')}
      description={t('admin.replies.subtitle')}
      subNav={<SubNav items={moderationNav} label={t('admin.nav.moderation')} />}
    >
      {list.query.isError ? (
        <AdminCard>
          <ErrorState error={list.query.error} onRetry={() => void list.query.refetch()} />
        </AdminCard>
      ) : list.query.isSuccess && list.items.length === 0 ? (
        <AdminCard>
          <EmptyState title={t('admin.replies.empty')} hint={t('admin.replies.emptyHint')} />
        </AdminCard>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(240px,1fr)_2fr_1.4fr]">
          <AdminCard title={t('admin.replies.queue', { count: list.total })}>
            <ul className="space-y-2" role="listbox" aria-label={t('admin.replies.queueLabel')}>
              {list.items.map((r) => {
                const { subject } = reviewOf(r);
                const selected = current?.id === r.id;
                return (
                  <li key={r.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => setSelectedId(r.id)}
                      className={cn(
                        'w-full rounded-[10px] border p-3 text-left transition-colors',
                        selected ? 'border-copper-100 bg-copper-100' : 'border-ink-200 bg-white hover:bg-ink-50',
                      )}
                    >
                      <p className="truncate text-[13px] font-semibold text-ink-950">{subject}</p>
                      <p className="mt-1 line-clamp-2 text-xs text-ink-500">{r.body}</p>
                    </button>
                  </li>
                );
              })}
            </ul>
            {list.query.hasNextPage && (
              <Button variant="secondary" className={cn(adminButton.secondary, 'mt-3 w-full')} loading={list.query.isFetchingNextPage} onClick={() => void list.query.fetchNextPage()}>
                {t('admin.table.loadMore', { shown: list.items.length, total: list.total })}
              </Button>
            )}
          </AdminCard>
          {current ? <ReplyPanels key={current.id} id={current.id} /> : null}
        </div>
      )}
    </AdminPage>
  );
}

function ReplyPanels({ id }: { id: string }) {
  const { t } = useTranslation();
  const detail = useReplyDetail(id);
  const decide = useReplyDecision();
  const [reasonCode, setReasonCode] = useState<ReasonCode | ''>('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const r = detail.data;

  const reject = () => {
    setTouched(true);
    if (!reasonCode || note.trim().length < 3) return;
    decide.mutate({ id, action: 'reject', reasonCode, note: note.trim() });
  };

  return (
    <>
      <AdminCard title={t('admin.replies.preview')}>
        {detail.isPending ? (
          <p className="text-ink-500" role="status">
            {t('common.loading')}
          </p>
        ) : detail.isError || !r ? (
          <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
        ) : (
          <div className="space-y-5">
            {r.review && <ReviewBody review={r.review} />}
            <div className="rounded-[10px] bg-ink-100 p-4">
              <p className="text-xs font-semibold text-ink-500">{t('admin.replies.vendorReply', { vendor: r.vendor?.companyName ?? '' })}</p>
              <p className="mt-2 whitespace-pre-wrap text-[15px] text-ink-950">“{r.body}”</p>
            </div>
            <ul className="divide-y divide-ink-200 text-[13px] text-ink-700">
              <li className="pb-3 font-semibold text-ink-950">
                {t('admin.replies.previous', { count: r.previousRejections })}
              </li>
              <li className="py-3">
                {t('admin.replies.eligibility')} ·{' '}
                {r.review && (r.review.eligibility.placed || r.review.eligibility.inquired)
                  ? t('admin.replies.eligible')
                  : t('admin.replies.notEligible')}
              </li>
            </ul>
          </div>
        )}
      </AdminCard>

      <AdminCard title={t('admin.replies.decision')}>
        <div className="space-y-4">
          <div className="space-y-[7px]">
            <label htmlFor="a21-reason" className="block text-xs font-semibold text-ink-700">
              {t('admin.decision.reasonLabel')}
            </label>
            <select id="a21-reason" value={reasonCode} onChange={(e) => setReasonCode(e.target.value as ReasonCode | '')} className={cn(adminControl, touched && !reasonCode && 'border-danger-600')}>
              <option value="">{t('admin.decision.reasonPlaceholder')}</option>
              {CONTENT_REASONS.map((code) => (
                <option key={code} value={code}>
                  {t(`admin.reasons.${code}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-[7px]">
            <label htmlFor="a21-note" className="block text-xs font-semibold text-ink-700">
              {t('admin.replies.noteLabel')}
            </label>
            <textarea id="a21-note" rows={5} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('admin.replies.notePlaceholder')} className={cn(adminControl, 'h-auto py-2.5', touched && note.trim().length < 3 && 'border-danger-600')} />
            {touched && (note.trim().length < 3 || !reasonCode) && <p className="text-xs text-danger-600">{t('admin.replies.rejectNeeds')}</p>}
          </div>
          {decide.isError && <p role="alert" className="text-sm text-danger-600">{t('admin.decision.failed')}</p>}
          <div className="flex flex-wrap gap-2.5">
            <AdminWrite>
              <Button variant="primary" className={adminButton.primary} loading={decide.isPending && decide.variables?.action === 'approve'} onClick={() => decide.mutate({ id, action: 'approve', reasonCode: reasonCode || undefined, note: note.trim() || undefined })}>
                {t('admin.replies.approve')}
              </Button>
            </AdminWrite>
            <AdminWrite>
              <Button variant="secondary" className={adminButton.secondary} loading={decide.isPending && decide.variables?.action === 'reject'} onClick={reject}>
                {t('admin.replies.reject')}
              </Button>
            </AdminWrite>
          </div>
          <div className="rounded-[14px] bg-copper-100 p-4 text-[13px] text-ink-700">
            <p className="mb-2 font-semibold text-copper-600">{t('admin.replies.recordTitle')}</p>
            <ul className="divide-y divide-copper-500/20">
              <li className="py-2 font-semibold text-ink-950">{t('admin.replies.record1')}</li>
              <li className="py-2">{t('admin.replies.record2')}</li>
              <li className="py-2">{t('admin.replies.record3')}</li>
            </ul>
          </div>
        </div>
      </AdminCard>
    </>
  );
}

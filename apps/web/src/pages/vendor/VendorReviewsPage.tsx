import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { StatCard } from '../../components/ui/StatCard';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import {
  DistributionBars,
  Delta,
  Panel,
  ReplyBadge,
  Stars,
  oneDecimal,
} from '../../vendor/components/ReviewParts';
import {
  type QuestionItem,
  useAnswerQuestion,
  useQuestions,
  useReviewsOverview,
} from '../../vendor/reviews.api';

/**
 * V15 Yorumlar & Sorular [FR-REV-12]: how the vendor's reviews are doing, the latest ones with their reply
 * state, the rating split and the public questions waiting for an answer.
 */
export function VendorReviewsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const overview = useReviewsOverview('all', '', '');
  const [openQuestions, setOpenQuestions] = useState(false);
  const questions = useQuestions('unanswered');
  const data = overview.data;
  const date = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[28px] font-bold leading-[41px] tracking-tight text-ink-950">
            {t('vendorReviews.title')}
          </h1>
          <p className="text-[13px] text-ink-500">{t('vendorReviews.subtitle')}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => navigate('/vendor/reviews/products')}>
          {t('vendorReviews.editFilters')}
        </Button>
        <Button size="sm" onClick={() => navigate('/vendor/reviews/products?filter=awaiting')}>
          {t('vendorReviews.awaitingOnly')}
        </Button>
      </div>

      <nav
        className="flex flex-wrap gap-4 text-xs font-semibold text-emerald-600"
        aria-label={t('vendorReviews.title')}
      >
        <Link to="/vendor/reviews/products" className="hover:underline">
          {t('vendorReviews.nav.products')}
        </Link>
        <Link to="/vendor/reviews/analytics" className="hover:underline">
          {t('vendorReviews.nav.analytics')}
        </Link>
        <Link to="/vendor/store-rating" className="hover:underline">
          {t('vendorReviews.nav.store')}
        </Link>
      </nav>

      {overview.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">{t('common.error')}</Alert>
          <Button variant="secondary" size="sm" onClick={() => void overview.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label={t('vendorReviews.metrics.average')}
          value={
            data?.metrics.average === null || !data
              ? '–'
              : `${oneDecimal(data.metrics.average)} / 5`
          }
          hint={
            data ? (
              <>
                <Delta value={data.metrics.averageDelta} /> {t('vendorReviews.metrics.last30')}
              </>
            ) : undefined
          }
        />
        <StatCard
          label={t('vendorReviews.metrics.newReviews')}
          value={data?.metrics.new30 ?? '–'}
          hint={t('vendorReviews.metrics.awaitingCount', { count: data?.metrics.awaiting ?? 0 })}
        />
        <StatCard
          label={t('vendorReviews.metrics.questions')}
          value={data?.metrics.questions.unanswered ?? '–'}
          hint={t('vendorReviews.metrics.urgent', { count: data?.metrics.questions.urgent ?? 0 })}
        />
        <StatCard
          label={t('vendorReviews.metrics.responseRate')}
          value={data?.metrics.responseRate == null ? '–' : `${data.metrics.responseRate}%`}
        />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <Panel
          title={t('vendorReviews.latest')}
          action={
            <Link
              to="/vendor/reviews/products"
              className="text-xs font-semibold text-emerald-600 hover:underline"
            >
              {t('vendorReviews.viewAll')}
            </Link>
          }
        >
          {overview.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
          {data && data.items.length === 0 && (
            <p className="py-8 text-center text-sm text-ink-500">{t('vendorReviews.empty')}</p>
          )}
          <ul className="divide-y divide-ink-200">
            {data?.items.slice(0, 6).map((item) => (
              <li key={item.id} className="py-3.5 first:pt-0">
                <Link
                  to={`/vendor/reviews/${item.id}`}
                  className="block space-y-1 hover:opacity-90"
                >
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-[13px] font-semibold text-ink-950">
                      {item.customer.name} · <Stars rating={item.rating} />
                    </p>
                    <ReplyBadge item={item} />
                  </div>
                  <p className="text-[11px] font-semibold text-ink-500">
                    {item.product.name} · {date(item.createdAt)}
                  </p>
                  <p className="text-xs text-ink-700">{item.body}</p>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>

        <div className="space-y-4">
          <Panel title={t('vendorReviews.distribution')}>
            {data ? (
              <DistributionBars distribution={data.distribution} compact />
            ) : (
              <p className="text-sm text-ink-500">{t('common.loading')}</p>
            )}
          </Panel>
          <Panel
            title={t('vendorReviews.questionsTitle')}
            action={
              <span className="text-xs font-semibold text-emerald-600">
                {t('vendorReviews.questionCount', {
                  count: questions.data?.counts.unanswered ?? 0,
                })}
              </span>
            }
          >
            {questions.data && questions.data.items.length === 0 && (
              <p className="text-sm text-ink-500">{t('vendorReviews.noQuestions')}</p>
            )}
            <ul className="space-y-3">
              {questions.data?.items.slice(0, openQuestions ? 50 : 2).map((question) => (
                <QuestionRow key={question.id} question={question} expanded={openQuestions} />
              ))}
            </ul>
            {questions.data && questions.data.items.length > 0 && (
              <Button
                className="mt-4"
                size="sm"
                variant={openQuestions ? 'secondary' : 'primary'}
                onClick={() => setOpenQuestions((v) => !v)}
              >
                {openQuestions
                  ? t('vendorReviews.closeQuestions')
                  : t('vendorReviews.openQuestions')}
              </Button>
            )}
          </Panel>
        </div>
      </div>
    </section>
  );
}

function QuestionRow({ question, expanded }: { question: QuestionItem; expanded: boolean }) {
  const { t } = useTranslation();
  const { canPublish } = useVendorAccess();
  const answer = useAnswerQuestion();
  const [text, setText] = useState('');
  return (
    <li className="space-y-1.5 border-b border-ink-200 pb-3 text-xs text-ink-700 last:border-b-0">
      <p className="font-semibold text-ink-950">
        {question.product.name}
        {question.urgent && (
          <span className="ml-2 rounded-full bg-copper-100 px-2 py-0.5 text-[10px] text-copper-600">
            {t('vendorReviews.badge.urgent')}
          </span>
        )}
      </p>
      <p>“{question.body}”</p>
      {expanded && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim().length < 2) return;
            answer.mutate({ id: question.id, body: text }, { onSuccess: () => setText('') });
          }}
        >
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={2}
            maxLength={1000}
            disabled={!canPublish}
            aria-label={t('vendorReviews.answerPlaceholder')}
            placeholder={t('vendorReviews.answerPlaceholder')}
            className="w-full rounded-lg border border-ink-200 bg-white px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:opacity-60"
          />
          <div className="flex items-center gap-3">
            <Button
              type="submit"
              size="sm"
              disabled={!canPublish || text.trim().length < 2}
              loading={answer.isPending}
            >
              {t('vendorReviews.answer')}
            </Button>
            {answer.isError && (
              <span className={cn('text-xs text-danger-600')}>{t('common.error')}</span>
            )}
          </div>
        </form>
      )}
    </li>
  );
}

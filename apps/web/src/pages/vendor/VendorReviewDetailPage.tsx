import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useVendorAccess } from '../../vendor/access';
import { InfoRow } from '../../vendor/components/InquiryContextPanel';
import { Panel, ReplyComposer, Stars, oneDecimal } from '../../vendor/components/ReviewParts';
import { toErrorText } from '../../lib/errorText';
import {
  REPLY_MAX,
  useReplyToReview,
  useReportReview,
  useReviewDetail,
} from '../../vendor/reviews.api';

/**
 * V22 Ürün Yorumu · Detay ve Cevap [FR-REV-13]: the review, the single public reply (moderated), the product and
 * customer context and the report-to-admin action, with previous / next review navigation.
 */
export function VendorReviewDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { canPublish } = useVendorAccess();
  const detail = useReviewDetail(id);
  const reply = useReplyToReview();
  const report = useReportReview();
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState('');

  if (detail.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (detail.isError || !detail.data)
    return (
      <div className="space-y-3" role="alert">
        <Alert tone="danger">{t('common.error')}</Alert>
        <Button variant="secondary" size="sm" onClick={() => navigate('/vendor/reviews/products')}>
          {t('vendorReviews.products.title')}
        </Button>
      </div>
    );

  const { review, product, customer, previousId, nextId } = detail.data;
  const when = new Date(review.createdAt).toLocaleString(i18n.language, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const errorText = (e: unknown) =>
    isApiError(e)
      ? toErrorText(t, e, 'vendorReviews')
      : t('common.error');
  const navButton =
    'inline-flex h-[38px] items-center rounded-[9px] border px-4 text-sm font-semibold';

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <Link to="/vendor/reviews/products" className="text-xs text-ink-500 hover:text-ink-950">
            ← {t('vendorReviews.products.title')}
          </Link>
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorReviews.detail.title')}
          </h1>
          <p className="text-sm text-ink-500">
            {t('vendorReviews.detail.subtitle', {
              customer: review.customer.name,
              product: review.product.name,
            })}
          </p>
        </div>
        {previousId ? (
          <Link
            to={`/vendor/reviews/${previousId}`}
            className={`${navButton} border-ink-200 bg-white text-ink-950 hover:bg-ink-100`}
          >
            {t('vendorReviews.detail.previous')}
          </Link>
        ) : (
          <span aria-disabled className={`${navButton} border-ink-200 bg-white text-ink-300`}>
            {t('vendorReviews.detail.previous')}
          </span>
        )}
        {nextId ? (
          <Link
            to={`/vendor/reviews/${nextId}`}
            className={`${navButton} border-ink-200 bg-emerald-500 text-white hover:bg-emerald-600`}
          >
            {t('vendorReviews.detail.next')}
          </Link>
        ) : (
          <span aria-disabled className={`${navButton} border-ink-200 bg-ink-300 text-white`}>
            {t('vendorReviews.detail.next')}
          </span>
        )}
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-4">
          <Panel
            title={t('vendorReviews.detail.review')}
            action={<span className="text-xs font-medium text-emerald-500">{when}</span>}
          >
            <Stars rating={review.rating} className="text-2xl" />
            <p className="mt-3 text-sm text-ink-700">{review.body}</p>
            <p className="mt-4 border-t border-ink-100 pt-3 text-xs font-medium text-ink-500">
              {review.customer.name}
              {review.placedInDesign && ` · ${t('vendorReviews.detail.placed')}`}
            </p>
            {review.reported && (
              <p className="mt-2 text-xs font-semibold text-danger-600">
                {t('vendorReviews.detail.reportedNote')}
              </p>
            )}
          </Panel>
          <Panel title={t('vendorReviews.detail.yourReply')}>
            <ReplyComposer
              key={`${review.id}-${review.reply?.status ?? 'none'}`}
              customerName={review.customer.name}
              reply={review.reply}
              disabled={!canPublish}
              pending={reply.isPending}
              error={reply.isError ? errorText(reply.error) : null}
              max={REPLY_MAX}
              onSubmit={(body) => reply.mutate({ id: review.id, body })}
            />
          </Panel>
        </div>

        <div className="space-y-4">
          <Panel
            title={t('vendorReviews.detail.product')}
            action={
              <Link
                to={`/vendor/products/${product.id}`}
                className="text-xs font-medium text-emerald-500 hover:underline"
              >
                {t('vendorInbox.context.openProduct')}
              </Link>
            }
          >
            <div className="flex items-center gap-3.5">
              <div className="size-[82px] shrink-0 overflow-hidden rounded-[9px] bg-emerald-100">
                {product.thumbnailUrl && (
                  <img src={product.thumbnailUrl} alt="" className="size-full object-cover" />
                )}
              </div>
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-semibold text-ink-950">{product.name}</p>
                {product.sku && (
                  <p className="text-xs font-medium text-ink-500">SKU: {product.sku}</p>
                )}
                <p className="text-sm font-semibold text-emerald-500">
                  {oneDecimal(product.average)} ·{' '}
                  {t('vendorReviews.products.reviews', { count: product.reviewCount })}
                </p>
              </div>
            </div>
            <div className="mt-3">
              <InfoRow
                label={t('vendorReviews.detail.status')}
                value={t(
                  `vendorProducts.status.${product.status === 'DELETED' ? 'INACTIVE' : product.status}`,
                )}
              />
            </div>
          </Panel>
          <Panel title={t('vendorInbox.context.customer')}>
            <InfoRow label={t('vendorInbox.context.name')} value={customer.name} />
            <InfoRow
              label={t('vendorReviews.detail.customerReviews')}
              value={customer.reviewCount}
            />
            <InfoRow
              label={t('vendorReviews.detail.customerAverage')}
              value={oneDecimal(customer.average)}
            />
          </Panel>
          <Panel title={t('vendorReviews.detail.actions')}>
            <p className="mb-3 text-sm text-ink-700">{t('vendorReviews.detail.actionsHint')}</p>
            {review.reported ? (
              <p className="text-xs font-semibold text-warning-600">
                {t('vendorReviews.detail.reportedNote')}
              </p>
            ) : reporting ? (
              <form
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (reason.trim().length >= 5)
                    report.mutate(
                      { id: review.id, reason },
                      {
                        onSuccess: () => {
                          setReporting(false);
                          setReason('');
                        },
                      },
                    );
                }}
              >
                <textarea
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  rows={3}
                  maxLength={500}
                  aria-label={t('vendorReviews.detail.reason')}
                  placeholder={t('vendorReviews.detail.reason')}
                  className="w-full rounded-lg border border-ink-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
                <div className="flex gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={reason.trim().length < 5}
                    loading={report.isPending}
                  >
                    {t('vendorReviews.detail.sendReport')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setReporting(false)}
                  >
                    {t('common.cancel')}
                  </Button>
                </div>
                {report.isError && (
                  <p className="text-xs text-danger-600">{errorText(report.error)}</p>
                )}
              </form>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                disabled={!canPublish}
                onClick={() => setReporting(true)}
              >
                {t('vendorReviews.detail.report')}
              </Button>
            )}
          </Panel>
        </div>
      </div>
    </section>
  );
}

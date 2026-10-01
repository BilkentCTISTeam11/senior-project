import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { type Distribution, type ReplyStatus, type ReviewItem } from '../reviews.api';

/** 4 → "4,0": ratings always show one decimal, with the Turkish comma. */
export const oneDecimal = (value: number): string => value.toFixed(1).replace('.', ',');

/** ★★★★☆ — filled stars in the brand green, the rest as outlines; the number is announced to screen readers. */
export function Stars({ rating, className }: { rating: number; className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn('whitespace-nowrap font-semibold text-emerald-500', className)}
      role="img"
      aria-label={t('vendorReviews.stars', { count: rating })}
    >
      {'★'.repeat(rating)}
      {'☆'.repeat(5 - rating)}
    </span>
  );
}

export function Panel({
  title,
  action,
  children,
  className,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn('min-w-0 rounded-xl border border-ink-200 bg-white p-[18px]', className)}
    >
      <div className="mb-3 flex min-h-[30px] items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-ink-950">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const pill = 'inline-flex h-[26px] shrink-0 items-center rounded-full px-3 text-xs font-medium';

/** The state of the vendor's reply to one review, as a badge. */
export function ReplyBadge({
  item,
}: {
  item: Pick<ReviewItem, 'reply' | 'awaitingReply' | 'priority'>;
}) {
  const { t } = useTranslation();
  if (item.awaitingReply) {
    return item.priority ? (
      <span className={cn(pill, 'bg-copper-100 text-copper-600')}>
        {t('vendorReviews.badge.priority')}
      </span>
    ) : (
      <span className={cn(pill, 'bg-copper-100 text-warning-600')}>
        {t('vendorReviews.badge.awaiting')}
      </span>
    );
  }
  const status: ReplyStatus = item.reply?.status ?? 'PENDING';
  return (
    <span
      className={cn(
        pill,
        status === 'PUBLISHED' ? 'bg-emerald-100 text-emerald-500' : 'bg-ink-100 text-ink-700',
      )}
    >
      {t(`vendorReviews.reply.${status}`)}
    </span>
  );
}

/** Horizontal bars for the 5 → 1 star split (V21, V29). */
export function DistributionBars({
  distribution,
  compact,
}: {
  distribution: Distribution[];
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <ul className="space-y-3">
      {distribution.map((row) => (
        <li key={row.stars}>
          <div className="flex items-center justify-between text-[13px] font-semibold">
            <span className="text-ink-700">
              {t('vendorReviews.starsLabel', { count: row.stars })}
            </span>
            <span className="text-ink-950">{row.percent}%</span>
          </div>
          {!compact && (
            <div className="mt-1 h-2 overflow-hidden rounded bg-ink-100" aria-hidden>
              <div
                className="h-2 rounded bg-emerald-500"
                style={{ width: `${Math.max(row.count > 0 ? 2 : 0, row.percent)}%` }}
              />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** "+0.2" / "-1.2" with the brand colour when it moved in the good direction. */
export function Delta({
  value,
  unit = '',
  goodWhenDown,
}: {
  value: number | null;
  unit?: string;
  goodWhenDown?: boolean;
}) {
  if (value === null) return <span className="text-ink-500">—</span>;
  const good = goodWhenDown ? value <= 0 : value >= 0;
  return (
    <span className={cn('font-medium', good ? 'text-emerald-500' : 'text-danger-600')}>
      {value > 0 ? '+' : ''}
      {Number.isInteger(value) ? value : oneDecimal(value)}
      {unit}
    </span>
  );
}

const TEMPLATES = ['thanks', 'sorry', 'info'] as const;

/**
 * The single public reply to a review (V22, V29). A sent reply waits for admin moderation; a rejected one shows
 * the admin's note and can be rewritten; a published one is final.
 */
export function ReplyComposer({
  customerName,
  reply,
  disabled,
  pending,
  error,
  onSubmit,
  max,
}: {
  customerName: string;
  reply: ReviewItem['reply'];
  disabled: boolean;
  pending: boolean;
  error?: string | null;
  onSubmit: (body: string) => void;
  max: number;
}) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState(reply?.status === 'REJECTED' ? reply.body : '');
  const [preview, setPreview] = useState(false);
  const locked = reply !== null && reply.status !== 'REJECTED';
  const when = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });

  if (locked) {
    return (
      <div className="space-y-3">
        <div
          className={cn(
            'space-y-2 rounded-[10px] p-4',
            reply.status === 'PUBLISHED' ? 'bg-emerald-100' : 'bg-ink-50',
          )}
        >
          <p
            className={cn(
              'text-[15px] font-semibold',
              reply.status === 'PUBLISHED' ? 'text-emerald-600' : 'text-warning-600',
            )}
          >
            {t(`vendorReviews.composer.state.${reply.status}`)}
          </p>
          <p className="text-[13px] text-ink-700">{reply.body}</p>
          <p className="text-xs font-semibold text-ink-950">
            {t('vendorReviews.composer.sentAt', { when: when(reply.createdAt) })}
          </p>
          {reply.status === 'PENDING' && (
            <p className="text-xs text-ink-500">{t('vendorReviews.composer.pendingHint')}</p>
          )}
        </div>
        <p className="text-xs font-semibold text-ink-500">{t('vendorReviews.composer.onlyOne')}</p>
      </div>
    );
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim().length >= 10) onSubmit(text.trim());
      }}
    >
      {reply?.status === 'REJECTED' && (
        <Alert tone="danger">
          <p className="font-semibold">{t('vendorReviews.composer.state.REJECTED')}</p>
          {reply.moderationNote && <p className="mt-1">{reply.moderationNote}</p>}
        </Alert>
      )}
      <div className="flex items-center justify-between gap-3 text-xs">
        <p className="font-medium text-ink-500">{t('vendorReviews.composer.tip')}</p>
        <select
          aria-label={t('vendorReviews.composer.templates')}
          value=""
          disabled={disabled}
          onChange={(event) => {
            if (event.target.value)
              setText(
                t(`vendorReviews.composer.template.${event.target.value}`, {
                  name: customerName.split(' ')[0],
                }),
              );
          }}
          className="h-8 rounded-lg border border-ink-200 bg-white px-2 text-xs font-medium text-emerald-600"
        >
          <option value="">{t('vendorReviews.composer.templates')}</option>
          {TEMPLATES.map((key) => (
            <option key={key} value={key}>
              {t(`vendorReviews.composer.templateName.${key}`)}
            </option>
          ))}
        </select>
      </div>
      {preview ? (
        <div className="min-h-[160px] rounded-[10px] border border-ink-200 bg-ink-50 p-3.5 text-sm text-ink-700">
          <p className="mb-1 text-xs font-semibold text-ink-500">
            {t('vendorReviews.composer.previewTitle')}
          </p>
          {text || '—'}
        </div>
      ) : (
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value.slice(0, max))}
          rows={8}
          disabled={disabled}
          aria-label={t('vendorReviews.composer.label')}
          placeholder={t('vendorReviews.composer.placeholder', {
            name: customerName.split(' ')[0],
          })}
          className="min-h-[160px] w-full rounded-[10px] border border-ink-200 bg-ink-50 p-3.5 text-sm text-ink-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:opacity-60"
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs font-medium text-ink-500">
          {t('vendorReviews.composer.counter', { count: text.length, max })}
        </p>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!text.trim()}
            onClick={() => setPreview((v) => !v)}
          >
            {preview ? t('vendorReviews.composer.edit') : t('vendorReviews.composer.preview')}
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={disabled || text.trim().length < 10}
            loading={pending}
          >
            {t('vendorReviews.composer.submit')}
          </Button>
        </div>
      </div>
      <span className="inline-flex h-[26px] items-center rounded-full bg-emerald-100 px-3 text-xs font-medium text-emerald-500">
        {t('vendorReviews.composer.visibility')}
      </span>
      {error && <p className="text-xs text-danger-600">{error}</p>}
    </form>
  );
}

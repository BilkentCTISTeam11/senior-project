import { useTranslation } from 'react-i18next';
import { type ReviewInContext } from '../moderation.api';
import { Stars } from './StatTile';
import { StatusChip } from './StatusChip';

/** A review as the team reads it (A07/A21): subject, author, eligibility (CON-14), rating and text. */
export function ReviewBody({ review }: { review: ReviewInContext }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <p className="text-[13px] text-ink-500">
        {review.subject.name} · {review.author.name}
      </p>
      <div className="flex flex-wrap gap-2">
        {review.eligibility.placed && <StatusChip tone="info">{t('admin.moderation.eligibility.placed')}</StatusChip>}
        {review.eligibility.inquired && <StatusChip tone="info">{t('admin.moderation.eligibility.inquired')}</StatusChip>}
        {review.status === 'HIDDEN' && <StatusChip tone="danger">{t('admin.moderation.hidden')}</StatusChip>}
        {review.status === 'REMOVED' && <StatusChip tone="danger">{t('admin.moderation.removed')}</StatusChip>}
      </div>
      <Stars rating={review.rating} />
      <p className="whitespace-pre-wrap text-[15px] text-ink-950">{review.body}</p>
    </div>
  );
}

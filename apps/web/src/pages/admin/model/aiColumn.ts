import type { TFunction } from 'i18next';
import type { AdminAiReview } from '../../../admin/products.api';

/**
 * OC-09 W5c (owner answer 1): the "AI" cell of the admin model list, from the list's `aiReview` alone: the score as a
 * plain number when the newest judgement is done, else one state word (waiting, failed, not judged, none). An older result under a newer row is not shown here: the word says what the newest row is.
 *
 * It is text and nothing else. The list is not sorted, filtered or coloured by it (OC-00 rules 11 and 21); the number
 * is advisory and the detail page says so.
 */
export function aiColumnText(review: AdminAiReview | null | undefined, t: TFunction): string {
  if (!review) return t('admin.models.aiColumn.none');
  switch (review.status) {
    case 'DONE': {
      const score = review.result?.score;
      return typeof score === 'number' && Number.isFinite(score) ? String(score) : t('admin.models.aiColumn.noScore');
    }
    case 'PENDING':
      // "Waiting", whatever it waits for: the list does not carry `aiReviewInfo`, so it cannot know whether the row runs.
      return t('admin.models.aiColumn.waiting');
    case 'FAILED':
      return t('admin.models.aiColumn.failed');
    case 'SKIPPED':
      return t('admin.models.aiColumn.skipped');
    default:
      return t('admin.models.aiColumn.unknown');
  }
}

import { Star } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { usePrincipal } from '../../auth/auth.store';
import { goToProductReviews, PRODUCT_REVIEWS_ID } from './reviewsJump';

/** The product's average and review count next to its title, leading to the reviews further down. */
export function ProductRatingLink({ average, count = 0 }: { average: number; count?: number }) {
  const { t, i18n } = useTranslation();
  const principal = usePrincipal();
  // Without reviews the link is only worth it for someone who can write one (or sign in to).
  if (!count && principal && principal.role !== 'END_USER') return null;
  const score = count
    ? average.toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    : '';
  return (
    <a
      href={`#${PRODUCT_REVIEWS_ID}`}
      data-testid="product-rating"
      aria-label={count ? t('reviews.ratingLabel', { score, count }) : undefined}
      onClick={(event) => {
        event.preventDefault();
        goToProductReviews();
      }}
      className="mt-1 inline-flex min-h-11 items-center gap-1.5 rounded text-sm text-ink-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 md:min-h-0"
    >
      {count ? (
        <>
          <Star className="size-4 fill-current text-amber-500" aria-hidden />
          <span className="font-semibold text-ink-950">{score}</span>
          <span aria-hidden>·</span>
          <span>{t('reviews.ratingCount', { count })}</span>
        </>
      ) : (
        <span className="text-ink-500">{t('reviews.ratingNone')}</span>
      )}
    </a>
  );
}

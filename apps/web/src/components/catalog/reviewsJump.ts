/** The product reviews heading (ReviewsSection): the target of the rating link and of `/p/:slug#reviews-product`. */
export const PRODUCT_REVIEWS_ID = 'reviews-product';

export function goToProductReviews() {
  const heading = document.getElementById(PRODUCT_REVIEWS_ID);
  if (!heading) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
}

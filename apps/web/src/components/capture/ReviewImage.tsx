import { useHeldLink } from '../../lib/heldLink';
import { useCaptureText } from './captureText';

/** How long a signed review link is valid (`repairReviewMetadata` signs for 300 s). */
export const REVIEW_LINK_TTL_MS = 300_000;

/**
 * Where a review image comes from. `{ url }` is a signed link that the browser loads itself. (`{ apiPath }`, bytes
 * fetched through the API into a blob URL, comes with its first consumer, OC-09 W7.)
 */
export type ReviewImageSource = { url: string };

/**
 * One review image whose signed link is held by identity (OC-09 D3, `lib/heldLink.ts`): a refetch that brings a new
 * link for the same image does not load it again. After a load error it takes the link the next response brings, once;
 * it never asks for one by itself. After that, or while no newer link has come, it says that the image could not be
 * loaded and offers a retry, which is the caller's refetch.
 */
export function ReviewImage({
  identity,
  source,
  alt,
  width,
  height,
  hidden = false,
  onRetry,
}: {
  /** What the image is, not where it is: `asset.id + updatedAt + phase + view`. */
  identity: string;
  source: ReviewImageSource;
  alt: string;
  width?: number;
  height?: number;
  /** Kept mounted and loaded, but not shown (the other views of a pane). */
  hidden?: boolean;
  /** Refetches the response the links come from. */
  onRetry?: () => void;
}) {
  const text = useCaptureText();
  const { link, onLoadError, onLoaded, retry } = useHeldLink(identity, source.url, { ttlMs: REVIEW_LINK_TTL_MS });
  if (link.state !== 'ready' || !link.url) {
    const failed = text('captureReview.loadFailed');
    const again = text('captureReview.retry');
    return (
      <div hidden={hidden} data-review-image-failed className="flex min-h-32 flex-col items-center justify-center gap-2 rounded-[10px] bg-ink-100 p-4 text-center text-sm text-ink-700">
        {failed && <p role="alert">{failed}</p>}
        {onRetry && again && (
          <button
            type="button"
            className="min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100"
            onClick={() => {
              retry();
              onRetry();
            }}
          >
            {again}
          </button>
        )}
      </div>
    );
  }
  return (
    <img
      // A new element per attempt: the browser does not keep the broken state of the failed link.
      key={`${link.identity}:${link.attempt}`}
      src={link.url}
      alt={alt}
      width={width}
      height={height}
      hidden={hidden}
      decoding="async"
      draggable={false}
      onLoad={onLoaded}
      onError={onLoadError}
      className="h-auto w-full max-w-[512px] rounded-[10px] bg-ink-100"
    />
  );
}

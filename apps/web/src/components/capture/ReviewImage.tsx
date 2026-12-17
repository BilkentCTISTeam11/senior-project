import { useEffect, useState } from 'react';
import { isApiError } from '../../api/client';
import { useHeldBlob } from '../../lib/heldBlob';
import { useHeldLink } from '../../lib/heldLink';
import { useCaptureText } from './captureText';

/** How long a signed review link is valid (`repairReviewMetadata` signs for 300 s). */
export const REVIEW_LINK_TTL_MS = 300_000;

/**
 * Where a review image comes from. `{ url }` is a signed link that the browser loads itself. `{ apiPath }` is a private
 * file of the API (OC-10a's renders): its bytes are fetched with the bearer token into a blob URL held by identity
 * (`lib/heldBlob.ts`) and revoked when the image goes.
 */
export type ReviewImageSource = { url: string } | { apiPath: string };

interface ImageProps {
  /** What the image is, not where it is: `asset.id + updatedAt + phase + view`. */
  identity: string;
  alt: string;
  width?: number;
  height?: number;
  /** Kept mounted and loaded, but not shown (the other views of a pane). */
  hidden?: boolean;
  /** Refetches the response the links come from. */
  onRetry?: () => void;
}

/**
 * True while a 429 (or 503) asks to wait (`Retry-After`): the retry stays disabled until then (review minor: the blob
 * images honour the throttle as the vendor page's own images do).
 */
function useRetryAfter(error: unknown): boolean {
  const seconds = isApiError(error) && (error.statusCode === 429 || error.statusCode === 503) && typeof error.retryAfterSeconds === 'number' && error.retryAfterSeconds > 0 ? error.retryAfterSeconds : null;
  const [over, setOver] = useState<unknown>(null);
  useEffect(() => {
    if (seconds === null) return;
    const timer = setTimeout(() => setOver(error), seconds * 1000);
    return () => clearTimeout(timer);
  }, [error, seconds]);
  return seconds !== null && over !== error;
}

function Failed({ hidden, onRetry, retry, gone = false, limited = false, waiting = false }: { hidden: boolean; onRetry?: () => void; retry: () => void; gone?: boolean; limited?: boolean; waiting?: boolean }) {
  const text = useCaptureText();
  if (gone) {
    const sentence = text('captureReview.fileGone');
    return (
      <div hidden={hidden} data-review-image-gone className="flex min-h-32 items-center justify-center rounded-[10px] bg-ink-100 p-4 text-center text-sm text-ink-700">
        {sentence && <p role="status">{sentence}</p>}
      </div>
    );
  }
  const failed = (limited ? text('captureReview.rateLimited') : null) ?? text('captureReview.loadFailed');
  const again = text('captureReview.retry');
  return (
    <div hidden={hidden} data-review-image-failed data-rate-limited={limited || undefined} className="flex min-h-32 flex-col items-center justify-center gap-2 rounded-[10px] bg-ink-100 p-4 text-center text-sm text-ink-700">
      {failed && <p role="alert">{failed}</p>}
      {onRetry && again && (
        <button
          type="button"
          disabled={waiting}
          className="min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 disabled:cursor-not-allowed disabled:text-ink-300"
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

function LinkImage({ identity, url, alt, width, height, hidden = false, onRetry }: ImageProps & { url: string }) {
  const { link, onLoadError, onLoaded, retry } = useHeldLink(identity, url, { ttlMs: REVIEW_LINK_TTL_MS });
  if (link.state !== 'ready' || !link.url) return <Failed hidden={hidden} onRetry={onRetry} retry={retry} />;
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

function BlobImage({ identity, apiPath, alt, width, height, hidden = false }: ImageProps & { apiPath: string }) {
  const text = useCaptureText();
  const held = useHeldBlob(identity, apiPath);
  const waiting = useRetryAfter(held.state === 'failed' ? held.error : null);
  if (held.state === 'ready' && held.url) {
    return <img src={held.url} alt={alt} width={width} height={height} hidden={hidden} decoding="async" draggable={false} className="h-auto w-full max-w-[512px] rounded-[10px] bg-ink-100" />;
  }
  if (held.state === 'failed') {
    const limited = isApiError(held.error) && held.error.statusCode === 429;
    return <Failed hidden={hidden} retry={held.retry} onRetry={() => undefined} gone={isApiError(held.error) && held.error.statusCode === 404} limited={limited} waiting={waiting} />;
  }
  const loading = text('captureReview.loading');
  return (
    <div hidden={hidden} data-review-image-loading className="flex aspect-square w-full max-w-[512px] items-center justify-center rounded-[10px] bg-ink-100 p-4 text-center text-sm text-ink-700">
      {loading && <p role="status">{loading}</p>}
    </div>
  );
}

/**
 * One review image held by identity (OC-09 D3). A signed link (`lib/heldLink.ts`): a refetch that brings a new link for
 * the same image does not load it again; after a load error it takes the link the next response brings, once, and then
 * says that the image could not be loaded and offers the caller's refetch. An API file (`lib/heldBlob.ts`): fetched
 * once, a 404 says the file is no longer kept, any other failure offers a retry of the fetch itself.
 */
export function ReviewImage({ source, ...props }: ImageProps & { source: ReviewImageSource }) {
  return 'apiPath' in source ? <BlobImage {...props} apiPath={source.apiPath} /> : <LinkImage {...props} url={source.url} />;
}

import { CAPTURE_REVIEW_VIEWS, type CaptureReviewView } from '@keyif/scene-schema';
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { useCaptureText } from './captureText';
import { ReviewImage, type ReviewImageSource } from './ReviewImage';

export interface ReviewPaneImage<V extends string = CaptureReviewView> {
  view: V;
  source: ReviewImageSource;
  width?: number;
  height?: number;
}

export interface ReviewPane<V extends string = CaptureReviewView> {
  /** Stable within the viewer ("before", "after", "renders"); part of each image's identity. */
  id: string;
  /** Already translated, from a neutral namespace (`captureReview.pane.*`). */
  label: string;
  images: ReviewPaneImage<V>[];
}

/**
 * One or two panes of review renders, side by side from 640 px and stacked below, with one row of view buttons that
 * switches both panes (OC-09 D4; shared with OC-10a parts 12 and 13). Not a drag-to-compare slider: before and after
 * are rendered in different frames, so their pixels do not line up.
 *
 * Every view of a pane stays mounted, the unselected ones hidden, so switching the view loads nothing and each image
 * keeps the link it was first given (`ReviewImage`). All texts are neutral (`captureReview.*`): the viewer is used on
 * vendor pages as well. A view or text this build does not know is left out, never printed as a key.
 */
export function BeforeAfterViewer<V extends string = CaptureReviewView>({
  identity,
  panes,
  selectedView,
  onSelectView,
  onRetry,
  overlay,
  views: givenViews,
  axesNote = true,
  lazy = false,
  className,
}: {
  /**
   * Mount a view's images only once it has been shown (OC-10a: private API files fetched as blobs, up to 1.5 MB each),
   * so opening the viewer loads the shown view and not every view of every pane. Views shown stay mounted.
   */
  lazy?: boolean;
  /** What the renders belong to (`asset.id + updatedAt`); with pane and view it is the identity a link is held by. */
  identity: string;
  panes: ReviewPane<V>[];
  selectedView: V;
  onSelectView: (view: V) => void;
  /** Refetches the response the links come from; offered by an image that could not be loaded. */
  onRetry?: () => void;
  /** Drawn over the shown image of a pane (OC-10a part 12: the marking). */
  overlay?: (pane: ReviewPane<V>, view: V) => ReactNode;
  /**
   * The views in their order with their labels, already translated by the caller, for a viewer of other views than the
   * scan review's six (OC-10a's photo-model renders). Without it the scan review's views and `captureReview.view.*`.
   */
  views?: readonly { view: V; label: string }[];
  /** The note that views follow the file's axes: true for a scan's renders, false where the views are fixed cameras. */
  axesNote?: boolean;
  className?: string;
}) {
  const text = useCaptureText();
  const groupId = useId();
  const buttons = useRef(new Map<V, HTMLButtonElement>());
  const [visited, setVisited] = useState<readonly V[]>([]);
  const select = (view: V) => {
    // The view being left stays mounted too (the first one shown was never chosen), so going back loads nothing.
    if (lazy) setVisited((seen) => [...new Set([...seen, selectedView, view])]);
    onSelectView(view);
  };
  // The views any pane has, in the worker's order, each with its label; a view without a label has no button.
  const offered: readonly { view: V; label: string | null }[] =
    givenViews ?? (CAPTURE_REVIEW_VIEWS as readonly string[]).map((view) => ({ view: view as V, label: text(`captureReview.view.${view}`) }));
  const views = offered.flatMap(({ view, label }) => (label && panes.some((pane) => pane.images.some((image) => image.view === view)) ? [{ view, label }] : []));
  if (panes.length === 0 || views.length === 0) return null;
  // A selection no pane has (a flaw names a view without a render) falls to the first view; the buttons show which.
  const shown = views.some((entry) => entry.view === selectedView) ? selectedView : views[0]!.view;
  const groupLabel = text('captureReview.viewsLabel');
  const noView = text('captureReview.noView');
  const note = axesNote ? text('captureReview.axesNote') : null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = views.findIndex((entry) => entry.view === shown);
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1 : step !== 0 ? (index + step + views.length) % views.length : -1;
    if (target < 0) return;
    event.preventDefault();
    const next = views[target]!.view;
    select(next);
    buttons.current.get(next)?.focus();
  };

  return (
    <div className={cn('space-y-4', className)}>
      <div role="radiogroup" aria-label={groupLabel ?? undefined} onKeyDown={onKeyDown} className="flex flex-wrap gap-2">
        {views.map(({ view, label }) => {
          const checked = view === shown;
          return (
            <button
              key={view}
              ref={(element) => {
                if (element) buttons.current.set(view, element);
                else buttons.current.delete(view);
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              onClick={() => select(view)}
              className={cn(
                'min-h-11 min-w-11 rounded-full border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500',
                checked ? 'border-ink-950 bg-ink-950 text-white' : 'border-ink-200 bg-white text-ink-900 hover:bg-ink-100',
              )}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div className={cn('grid gap-4', panes.length > 1 && 'sm:grid-cols-2')}>
        {panes.map((pane) => {
          const has = pane.images.some((image) => image.view === shown);
          const mark = has ? overlay?.(pane, shown) : null;
          return (
            <figure key={pane.id} data-review-pane={pane.id} aria-labelledby={`${groupId}-${pane.id}`} className="min-w-0 space-y-2">
              <figcaption id={`${groupId}-${pane.id}`} className="text-sm font-semibold text-ink-950">
                {pane.label}
              </figcaption>
              <div className="relative w-full max-w-[512px]">
                {pane.images.map((image) => {
                  const label = views.find((entry) => entry.view === image.view)?.label;
                  if (!label || (lazy && image.view !== shown && !visited.includes(image.view))) return null;
                  return (
                    <ReviewImage
                      key={image.view}
                      identity={`${identity}:${pane.id}:${image.view}`}
                      source={image.source}
                      alt={text('captureReview.alt', { pane: pane.label, view: label }) ?? `${pane.label} · ${label}`}
                      width={image.width}
                      height={image.height}
                      hidden={image.view !== shown}
                      onRetry={onRetry}
                    />
                  );
                })}
                {!has && noView && <p className="flex min-h-32 items-center justify-center rounded-[10px] bg-ink-100 p-4 text-center text-sm text-ink-700">{noView}</p>}
                {mark ? <div className="pointer-events-none absolute inset-0">{mark}</div> : null}
              </div>
            </figure>
          );
        })}
      </div>
      {note && <p className="text-xs text-ink-500">{note}</p>}
    </div>
  );
}

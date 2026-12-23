import { capturePhotoSlotKey, type CapturePhotoSlot } from '@keyif/scene-schema';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiBlob, isApiError } from '../../../api/client';
import { cn } from '../../../lib/cn';
import { type HeldBlob, useHeldBlob } from '../../../lib/heldBlob';
import { type MarkRect, type PhotoModelVersion, type PhotoModelView } from '../../../vendor/photoModel.api';
import { MarkableImage } from './MarkableImage';
import { fileGone, photoModelErrorText, type PhotoModelText, usePhotoModelText, useRetryWait } from './photoModelText';

/** A photo of the run's set as the compare view knows it: its number, its view, and where its picture comes from. */
export interface ComparePhoto {
  index: number;
  slot: CapturePhotoSlot | null;
  /** An object URL of the file this page uploaded (what was stored); null when the page does not hold it. The first choice. */
  url: string | null;
  /**
   * The API route of the stored photo (`storedPhotoPath`), fetched as a blob only while the photo is shown and this page
   * does not hold its file; null when there is none to ask for.
   */
  storedPath?: string | null;
  /** What the stored photo is held by (`set id : index`): a poll that brings the same set loads nothing again. */
  identity?: string;
}

/**
 * Which render view shows the product from the side a photo's slot does (the worker's cameras, `PHOTO_MODEL_VIEWS`).
 * A close-up and a photo of the feet have no view of their own; the right side and the back take the nearest one; every pair can be changed by hand.
 */
export const SLOT_VIEW: Readonly<Record<CapturePhotoSlot, PhotoModelView | null>> = {
  FRONT: 'front',
  DIAGONAL_LEFT: 'front_left',
  DIAGONAL_RIGHT: 'front_right',
  SIDE: 'left',
  SIDE_LEFT: 'left',
  SIDE_RIGHT: 'front_right',
  BACK: 'back_left',
  BACK_DIAGONAL_LEFT: 'back_left',
  BACK_DIAGONAL_RIGHT: 'back_left',
  TOP: 'top_front',
  BOTTOM: null,
  CLOSEUP: null,
};

/** "Fotoğraf 2 · Ön" (numbers from 1), or "Fotoğraf 2" when the slot has no label. */
export function photoName(text: PhotoModelText, photo: Pick<ComparePhoto, 'index' | 'slot'>): string | null {
  const slot = photo.slot ? text(capturePhotoSlotKey(photo.slot)) : null;
  return slot ? text('compare.photoOption', { n: photo.index + 1, slot }) : text('compare.photoOptionBare', { n: photo.index + 1 });
}

export interface CompareMarks {
  photo: { index: number; rect: MarkRect } | null;
  render: { view: PhotoModelView; rect: MarkRect } | null;
}

function RenderSide({ version, view, label, mark, marking, onMark }: { version: PhotoModelVersion; view: PhotoModelView; label: string; mark: MarkRect | null; marking: boolean; onMark: (rect: MarkRect | null) => void }) {
  const text = usePhotoModelText();
  const { i18n } = useTranslation();
  const apiPath = version.renders.find((render) => render.view === view)?.apiPath ?? null;
  const held = useHeldBlob(`${version.id}:${view}`, apiPath);
  const waiting = useRetryWait(held.state === 'failed' ? held.error : null);
  const gone = held.state === 'failed' && fileGone(held.error);
  const placeholder =
    gone ? (
      <p role="status">{text('version.fileGone')}</p>
    ) : held.state === 'failed' ? (
      <div className="space-y-2">
        <p role="alert">{isApiError(held.error) && held.error.statusCode === 429 ? photoModelErrorText(text, i18n.language, held.error) : text('version.loadFailed')}</p>
        <button type="button" disabled={waiting} onClick={held.retry} className="pointer-events-auto relative z-10 min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 disabled:text-ink-300">
          {text('version.retry')}
        </button>
      </div>
    ) : (
      <p role="status">{text('version.loading')}</p>
    );
  return (
    <MarkableImage
      testId="compare-render"
      src={held.state === 'ready' ? held.url : null}
      alt={text('compare.renderAlt', { n: version.n, view: label }) ?? label}
      target={text('mark.targetRender') ?? label}
      mark={mark}
      enabled={marking}
      onChange={onMark}
      placeholder={placeholder}
    />
  );
}

/**
 * The stored photos this compare view has fetched, by `set : index`, while it is mounted (review of f25b24c6, m10): flipping
 * back to a photo shows it again without a request. Every URL is revoked when the view goes; a fetch that ends after that
 * is revoked at once.
 */
class PhotoCache {
  private readonly urls = new Map<string, string>();
  private closed = false;
  get(identity: string): string | null {
    return this.urls.get(identity) ?? null;
  }
  /** Keeps a fetched photo; one that arrives after the view went is revoked at once. */
  put(identity: string, url: string): void {
    if (this.closed) URL.revokeObjectURL(url);
    else this.urls.set(identity, url);
  }
  open(): void {
    this.closed = false;
  }
  close(): void {
    this.closed = true;
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
  }
}
function usePhotoCache(): PhotoCache {
  // One cache for the view's life.
  const [cache] = useState(() => new PhotoCache());
  useEffect(() => {
    cache.open();
    return () => cache.close();
  }, [cache]);
  return cache;
}

/** One stored photo through the cache: the cached URL when there is one, else one fetch (`retry` asks once more). */
function useStoredPhoto(cache: PhotoCache, identity: string, apiPath: string | null): HeldBlob {
  const [state, setState] = useState<{ identity: string; state: 'loading' | 'failed'; error: unknown } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const cached = apiPath ? cache.get(identity) : null;
  const [, setFetched] = useState(0);
  const path = useRef(apiPath);
  useEffect(() => {
    path.current = apiPath;
  });
  const wanted = apiPath !== null;
  useEffect(() => {
    if (!wanted || path.current === null || cache.get(identity) !== null) return;
    const controller = new AbortController();
    let live = true;
    setState({ identity, state: 'loading', error: null });
    apiBlob(path.current, { signal: controller.signal }).then(
      (blob) => {
        cache.put(identity, URL.createObjectURL(blob));
        if (live) {
          setState(null);
          setFetched((n) => n + 1);
        }
      },
      (error: unknown) => {
        if (live) setState({ identity, state: 'failed', error });
      },
    );
    return () => {
      live = false;
      controller.abort();
    };
  }, [cache, identity, wanted, attempt]);
  const current = state?.identity === identity ? state : null;
  return {
    url: cached,
    state: !wanted ? 'idle' : cached ? 'ready' : current?.state ?? 'loading',
    error: cached ? null : current?.error ?? null,
    retry: () => setAttempt((n) => n + 1),
  };
}

/**
 * The photo side of the compare view: the file this page uploaded when it still holds it, else the stored photo from
 * the API (`GET …/photo-set/photos/:index`, private bytes with the bearer token) held as a blob by `set : index` in the
 * view's cache (`usePhotoCache`): fetched only for the photo shown, never again on a poll or when it is shown again,
 * revoked when the view goes. A photo the API no longer keeps (404) says so; a fault offers a retry; a 429 waits for its
 * Retry-After.
 */
function PhotoSide({ photo, name, mark, marking, onMark, cache }: { photo: ComparePhoto; name: string; mark: MarkRect | null; marking: boolean; onMark: (rect: MarkRect | null) => void; cache: PhotoCache }) {
  const text = usePhotoModelText();
  const { i18n } = useTranslation();
  const held = useStoredPhoto(cache, photo.identity ?? `photo:${photo.index}`, photo.url ? null : photo.storedPath ?? null);
  const waiting = useRetryWait(held.state === 'failed' ? held.error : null);
  const src = photo.url ?? (held.state === 'ready' ? held.url : null);
  const gone = held.state === 'failed' && fileGone(held.error);
  const placeholder =
    photo.url || photo.storedPath ? (
      gone ? (
        <p role="status" data-photo-gone>{text('compare.photoGone')}</p>
      ) : held.state === 'failed' ? (
        <div className="space-y-2">
          <p role="alert">{isApiError(held.error) && held.error.statusCode === 429 ? photoModelErrorText(text, i18n.language, held.error) : text('compare.photoFailed')}</p>
          <button type="button" disabled={waiting} onClick={held.retry} className="pointer-events-auto relative z-10 min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 disabled:text-ink-300">
            {text('version.retry')}
          </button>
        </div>
      ) : (
        <p role="status">{text('compare.photoLoading')}</p>
      )
    ) : (
      <p data-photo-not-shown>{text('compare.notShown', { photo: name })}</p>
    );
  return (
    <>
      <MarkableImage
        testId="compare-photo"
        src={src}
        alt={text('compare.photoAlt', { photo: name }) ?? name}
        target={text('mark.targetPhoto') ?? name}
        mark={mark}
        enabled={marking}
        onChange={onMark}
        placeholder={placeholder}
      />
      {marking && !src && <p className="text-xs text-ink-500">{text('mark.notShown')}</p>}
    </>
  );
}

/**
 * OC-10a part 12: the vendor's photo beside the model's render, what the owner did by hand. A photo is chosen by its
 * number and view; choosing it shows the render of the same side (`SLOT_VIEW`), and the render's view can be chosen
 * freely after that. Side by side from 640 px, stacked below.
 *
 * The photo is the file this page uploaded when it still holds it, else the stored photo from the API (`PhotoSide`), so
 * a vendor who comes back sees and can mark their photos. Until a picture is there it cannot be marked.
 *
 * While `marking`, each picture takes one rectangle for the point being written (`MarkableImage`). A mark belongs to its
 * photo or view: when another is shown, a line says where the mark is and offers to show it.
 */
export function PhotoModelCompare({
  version,
  photos,
  marks,
  marking,
  onMarkPhoto,
  onMarkRender,
}: {
  version: PhotoModelVersion;
  photos: readonly ComparePhoto[];
  marks: CompareMarks;
  marking: boolean;
  onMarkPhoto: (index: number, rect: MarkRect | null) => void;
  onMarkRender: (view: PhotoModelView, rect: MarkRect | null) => void;
}) {
  const text = usePhotoModelText();
  const selectId = useId();
  const photoCache = usePhotoCache();
  const views = version.renders.flatMap((render) => {
    const label = text(`version.view.${render.view}`);
    return label ? [{ view: render.view, label }] : [];
  });
  const named = photos.flatMap((photo) => {
    const name = photoName(text, photo);
    return name ? [{ ...photo, name }] : [];
  });
  const [photoIndex, setPhotoIndex] = useState<number | null>(null);
  const [chosenView, setChosenView] = useState<PhotoModelView | null>(null);
  const buttons = useRef(new Map<PhotoModelView, HTMLButtonElement>());

  const photo = named.find((entry) => entry.index === photoIndex) ?? named[0] ?? null;
  const paired = photo?.slot ? SLOT_VIEW[photo.slot] : null;
  const view = views.find((entry) => entry.view === chosenView) ?? views.find((entry) => entry.view === paired) ?? views[0] ?? null;

  const choosePhoto = (index: number) => {
    setPhotoIndex(index);
    // A photo shows the render of its own side; a close-up keeps the view that is shown.
    const next = named.find((entry) => entry.index === index);
    const pair = next?.slot ? SLOT_VIEW[next.slot] : null;
    if (pair && views.some((entry) => entry.view === pair)) setChosenView(pair);
  };
  const onViewKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!view) return;
    const index = views.findIndex((entry) => entry.view === view.view);
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1 : step !== 0 ? (index + step + views.length) % views.length : -1;
    if (target < 0) return;
    event.preventDefault();
    const next = views[target]!.view;
    setChosenView(next);
    buttons.current.get(next)?.focus();
  };

  const photoMarkElsewhere = marks.photo && photo && marks.photo.index !== photo.index ? named.find((entry) => entry.index === marks.photo!.index) : null;
  const renderMarkElsewhere = marks.render && view && marks.render.view !== view.view ? views.find((entry) => entry.view === marks.render!.view) : null;
  const title = text('compare.title');

  return (
    <section aria-label={title ?? undefined} data-testid="photo-model-compare" className="space-y-3">
      {title && <h3 className="text-sm font-semibold text-ink-950">{title}</h3>}
      <p className="text-sm text-ink-700">{text('compare.intro')}</p>
      {marking && <p className="text-sm text-ink-900">{text('mark.hint')}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <figure className="min-w-0 space-y-2" data-compare-side="photo">
          {/* A label only when there is a choice to label (review m10); without photos the heading is plain text. */}
          {named.length > 0 && photo ? (
            <label htmlFor={selectId} className="block text-sm font-semibold text-ink-950">
              {text('compare.photo')}
            </label>
          ) : (
            <p className="text-sm font-semibold text-ink-950">{text('compare.photo')}</p>
          )}
          {named.length > 0 && photo ? (
            <>
              <select
                id={selectId}
                value={photo.index}
                onChange={(event) => choosePhoto(Number(event.target.value))}
                className="min-h-11 w-full rounded-[9px] border border-ink-200 bg-white px-3 text-sm text-ink-950"
              >
                {named.map((entry) => (
                  <option key={entry.index} value={entry.index}>
                    {entry.name}
                  </option>
                ))}
              </select>
              <PhotoSide
                key={photo.identity ?? photo.index}
                photo={photo}
                name={photo.name}
                mark={marks.photo && marks.photo.index === photo.index ? marks.photo.rect : null}
                marking={marking}
                onMark={(rect) => onMarkPhoto(photo.index, rect)}
                cache={photoCache}
              />
              {photoMarkElsewhere && (
                <p className="text-sm text-ink-900">
                  {text('mark.elsewhere', { where: photoMarkElsewhere.name })}{' '}
                  <button type="button" className="min-h-11 font-semibold text-emerald-700 underline" onClick={() => setPhotoIndex(photoMarkElsewhere.index)}>
                    {text('mark.show')}
                  </button>
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-ink-700">{text('compare.noPhotos')}</p>
          )}
        </figure>

        <figure className="min-w-0 space-y-2" data-compare-side="render">
          <p className="text-sm font-semibold text-ink-950">{text('compare.render')}</p>
          {view ? (
            <>
              <div role="radiogroup" aria-label={text('version.viewsLabel') ?? undefined} onKeyDown={onViewKey} className="flex flex-wrap gap-2">
                {views.map((entry) => {
                  const checked = entry.view === view.view;
                  return (
                    <button
                      key={entry.view}
                      ref={(element) => {
                        if (element) buttons.current.set(entry.view, element);
                        else buttons.current.delete(entry.view);
                      }}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      onClick={() => setChosenView(entry.view)}
                      className={cn(
                        'min-h-11 min-w-11 rounded-full border px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500',
                        checked ? 'border-ink-950 bg-ink-950 text-white' : 'border-ink-200 bg-white text-ink-900 hover:bg-ink-100',
                      )}
                    >
                      {entry.label}
                    </button>
                  );
                })}
              </div>
              <RenderSide
                key={`${version.id}:${view.view}`}
                version={version}
                view={view.view}
                label={view.label}
                mark={marks.render && marks.render.view === view.view ? marks.render.rect : null}
                marking={marking}
                onMark={(rect) => onMarkRender(view.view, rect)}
              />
              {renderMarkElsewhere && (
                <p className="text-sm text-ink-900">
                  {text('mark.elsewhere', { where: renderMarkElsewhere.label })}{' '}
                  <button type="button" className="min-h-11 font-semibold text-emerald-700 underline" onClick={() => setChosenView(renderMarkElsewhere.view)}>
                    {text('mark.show')}
                  </button>
                </p>
              )}
            </>
          ) : (
            <p className="rounded-[10px] bg-ink-100 p-4 text-sm text-ink-700" data-testid="compare-purged">
              {text('compare.purged')}
            </p>
          )}
        </figure>
      </div>
    </section>
  );
}

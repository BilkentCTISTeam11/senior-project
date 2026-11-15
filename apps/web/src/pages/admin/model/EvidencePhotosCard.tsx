import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminCard } from '../../../admin/components/AdminCard';
import { type AdminEvidenceSet, type AdminEvidenceView, evidenceFramePath, useAssetDecisionCount, useAssetEvidence, viewEvidence } from '../../../admin/evidence.api';
import { formatDateTime } from '../../../admin/format';
import { apiBlob, isApiError } from '../../../api/client';

/** Frames are the stored photos (at most 1280 px; there is no smaller rendition), so they load a few at a time. */
const FRAMES_AT_ONCE = 4;

type Notice = 'GONE' | 'VIEW_REQUIRED' | 'ROLE' | 'RATE' | 'STORAGE' | 'FAILED';

/** Which sentence an error of `POST …/view` or of a frame gets. A 404 means the set is not live any more. */
function noticeOf(error: unknown): Notice {
  if (!isApiError(error)) return 'FAILED';
  if (error.statusCode === 404) return 'GONE';
  if (error.code === 'EVIDENCE_VIEW_REQUIRED') return 'VIEW_REQUIRED';
  if (error.statusCode === 403) return 'ROLE';
  if (error.statusCode === 429) return 'RATE';
  if (error.code === 'EVIDENCE_STORAGE_UNAVAILABLE' || error.statusCode === 503) return 'STORAGE';
  return 'FAILED';
}

interface Opened {
  view: AdminEvidenceView;
  /** The number of decisions seen when the set was opened: a later one closes it. */
  decisions: number;
}

/**
 * OC-09 D5 (W7): the shoot photos of a scan, for the admin who reviews it (owner answer 2).
 *
 * Closed by default: the card shows what is kept (date, expiry, count, consent) and loads no photo. "Show photos"
 * records this admin's first look at the set in the audit log, which the card says before the click, and only then are
 * the frames fetched, as bytes through the API with the bearer token, a few at a time. A role that cannot decide on a
 * model sees the metadata and no button.
 *
 * The photos do not outlive the set: every object URL is revoked and the photos leave the page on unmount, on a
 * successful approve or reject (approval expires the set), when a refetch no longer lists the set, and when any frame
 * answers 404. There is no download control, and alt texts never describe what a photo shows.
 */
export function EvidencePhotosCard({ assetId }: { assetId: string }) {
  const { t, i18n } = useTranslation();
  const when = (iso: string | null | undefined) => formatDateTime(iso, i18n.language);
  const evidence = useAssetEvidence(assetId);
  const decisions = useAssetDecisionCount();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** Per frame index: its object URL, or that it failed. Absent while it loads or waits. */
  const [frames, setFrames] = useState<Record<number, { url: string } | { failed: true }>>({});
  const [large, setLarge] = useState<number | null>(null);
  const urls = useRef(new Set<string>());
  /** Grows whenever the photos are dropped: a fetch that returns after it is thrown away. */
  const session = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const sets = evidence.data?.sets ?? [];
  // The set is shown only while it is still listed and no decision has landed since it was opened.
  const listed = opened !== null && (!evidence.data || sets.some((set) => set.id === opened.view.evidenceId));
  const shown = opened !== null && listed && decisions === opened.decisions && evidence.data?.storage !== 'OFF' ? opened : null;

  /** Stops every pending fetch and revokes every object URL. */
  const drop = () => {
    session.current += 1;
    abort.current?.abort();
    abort.current = null;
    for (const url of urls.current) URL.revokeObjectURL(url);
    urls.current.clear();
  };
  // On unmount, and as soon as the photos stop being shown (a decision, a refetch without the set, storage off).
  const visible = shown !== null;
  useEffect(() => {
    if (!visible) drop();
  }, [visible]);
  useEffect(() => drop, []);

  const close = (next: Notice | null = null) => {
    drop();
    setOpened(null);
    setFrames({});
    setLarge(null);
    setNotice(next);
  };

  /** Loads the frames `indices` of the opened set, `FRAMES_AT_ONCE` at a time; stops at the first error that concerns the whole set. */
  const load = (view: AdminEvidenceView, indices: number[]) => {
    const run = session.current;
    const controller = new AbortController();
    abort.current = controller;
    const queue = [...indices];
    let stopped = false;
    const next = async (): Promise<void> => {
      const index = queue.shift();
      if (index === undefined || stopped || run !== session.current) return;
      try {
        const blob = await apiBlob(evidenceFramePath(assetId, view.evidenceId, index), { signal: controller.signal });
        if (run !== session.current) return;
        const url = URL.createObjectURL(blob);
        urls.current.add(url);
        setFrames((held) => ({ ...held, [index]: { url } }));
      } catch (error) {
        if (run !== session.current) return;
        const kind = noticeOf(error);
        if (kind === 'FAILED') setFrames((held) => ({ ...held, [index]: { failed: true } }));
        else {
          stopped = true;
          // The set is gone, or this admin's look is not on record: no photo of it stays on the page.
          if (kind === 'GONE' || kind === 'VIEW_REQUIRED' || kind === 'ROLE') {
            close(kind);
            if (kind === 'GONE') void evidence.refetch();
          } else setNotice(kind);
          return;
        }
      }
      return next();
    };
    for (let i = 0; i < FRAMES_AT_ONCE; i++) void next();
  };

  const show = async (set: AdminEvidenceSet) => {
    setNotice(null);
    setOpening(set.id);
    try {
      const view = await viewEvidence(assetId, set.id);
      setFrames({});
      setOpened({ view, decisions });
      load(view, view.frames.map((frame) => frame.index));
      // The metadata now says "opened by you".
      void evidence.refetch();
    } catch (error) {
      const kind = noticeOf(error);
      setNotice(kind);
      if (kind === 'GONE') void evidence.refetch();
    } finally {
      setOpening(null);
    }
  };

  // The large view is a native modal dialog: the browser traps the focus and closes it on Escape.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const showing = large !== null && visible;
    if (showing && !element.open) {
      if (typeof element.showModal === 'function') element.showModal();
      else element.setAttribute('open', '');
    } else if (!showing && element.open) {
      if (typeof element.close === 'function') element.close();
      else element.removeAttribute('open');
    }
  }, [large, visible]);

  const message = (key: Notice) => (
    <p role="alert" className="rounded-[10px] bg-[#fde6e3] p-3 text-[13px] font-semibold text-danger-600">
      {t(`admin.models.photos.errors.${key}`)}
    </p>
  );

  let body;
  if (evidence.isPending) body = <p role="status">{t('common.loading')}</p>;
  else if (evidence.isError && !evidence.data) {
    body = (
      <div role="alert" className="space-y-2">
        <p>{t('admin.models.photos.loadError')}</p>
        <button type="button" onClick={() => void evidence.refetch()} className="font-semibold text-ink-900 underline underline-offset-2">
          {t('common.retry')}
        </button>
      </div>
    );
  } else if (evidence.data.storage === 'OFF') body = <p>{t('admin.models.photos.storageOff')}</p>;
  else if (notice === 'GONE') body = <p>{t('admin.models.photos.gone')}</p>;
  else if (sets.length === 0) body = <p>{t('admin.models.photos.none')}</p>;
  else {
    const canView = evidence.data.canViewFrames;
    body = (
      <div className="space-y-4">
        {notice && message(notice)}
        {sets.map((set) => {
          const open = shown?.view.evidenceId === set.id ? shown : null;
          const count = open ? open.view.frames.length : set.frameCount;
          const missing = open ? open.view.frames.map((frame) => frame.index).filter((index) => !(index in frames)) : [];
          return (
            <div key={set.id} data-evidence-set={set.id} className="space-y-3">
              <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                <div>{t('admin.models.photos.taken', { date: when(set.createdAt) })}</div>
                <div>{t('admin.models.photos.expires', { date: when(open?.view.expiresAt ?? set.expiresAt) })}</div>
                <div>{t('admin.models.photos.frames', { count: set.frameCount })}</div>
                <div>{t('admin.models.photos.consent', { version: set.consentVersion })}</div>
                <div className="sm:col-span-2">{t(set.aiUsable ? 'admin.models.photos.aiUsable' : 'admin.models.photos.aiNotUsable')}</div>
                <div className="sm:col-span-2">
                  {set.viewedByMe || open ? t('admin.models.photos.viewed', { date: when(open?.view.viewedAt ?? set.viewedAt) }) : t('admin.models.photos.notViewed')}
                </div>
              </dl>
              {!canView ? (
                <p className="font-semibold text-ink-950">{t('admin.models.photos.roleCannot')}</p>
              ) : open ? (
                <div className="space-y-3">
                  {open.view.firstView && <p role="status">{t('admin.models.photos.recordedNow')}</p>}
                  <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {open.view.frames.map((frame, position) => {
                      const held = frames[frame.index];
                      const alt = t('admin.models.photos.alt', { index: position + 1, count });
                      return (
                        <li key={frame.index} className="aspect-square overflow-hidden rounded-[9px] bg-ink-100">
                          {held && 'url' in held ? (
                            <button type="button" onClick={() => setLarge(frame.index)} className="block size-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500">
                              <img src={held.url} alt={alt} draggable={false} className="size-full object-cover" />
                            </button>
                          ) : (
                            <p className="flex size-full items-center justify-center p-1 text-center text-[11px] text-ink-500" role={held ? 'alert' : undefined}>
                              {held ? t('admin.models.photos.frameFailed') : t('common.loading')}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  <div className="flex flex-wrap gap-3">
                    {(notice === 'RATE' || notice === 'STORAGE') && missing.length > 0 && (
                      <button
                        type="button"
                        className="font-semibold text-ink-900 underline underline-offset-2"
                        onClick={() => {
                          setNotice(null);
                          load(open.view, missing);
                        }}
                      >
                        {t('admin.models.photos.loadRest')}
                      </button>
                    )}
                    <button type="button" onClick={() => close()} className="font-semibold text-ink-900 underline underline-offset-2">
                      {t('admin.models.photos.hide')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  {/* Said before the click: the look is recorded. */}
                  <p id={`evidence-recorded-${set.id}`}>
                    {set.viewedByMe ? t('admin.models.photos.recordedAlready', { date: when(set.viewedAt) }) : t('admin.models.photos.recordedBefore')}
                  </p>
                  <button
                    type="button"
                    aria-describedby={`evidence-recorded-${set.id}`}
                    disabled={opening !== null}
                    aria-busy={opening === set.id || undefined}
                    onClick={() => void show(set)}
                    className="h-[42px] rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 disabled:text-ink-500"
                  >
                    {t('admin.models.photos.show')}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  const largeFrame = shown && large !== null ? frames[large] : undefined;
  const largePosition = shown && large !== null ? shown.view.frames.findIndex((frame) => frame.index === large) : -1;
  return (
    <AdminCard title={t('admin.models.photos.title')}>
      <div className="text-[13px] text-ink-700">{body}</div>
      <dialog ref={dialog} onClose={() => setLarge(null)} aria-label={largePosition >= 0 ? t('admin.models.photos.alt', { index: largePosition + 1, count: shown!.view.frames.length }) : undefined} className="max-h-[95vh] max-w-[95vw] rounded-[14px] p-3 backdrop:bg-ink-950/60">
        {largeFrame && 'url' in largeFrame && (
          <div className="space-y-3">
            <img src={largeFrame.url} alt={t('admin.models.photos.alt', { index: largePosition + 1, count: shown!.view.frames.length })} draggable={false} className="max-h-[80vh] max-w-full" />
            <div className="flex justify-end">
              <button type="button" autoFocus onClick={() => setLarge(null)} className="h-[42px] rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100">
                {t('common.close')}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </AdminCard>
  );
}

import { CAPTURE_PHOTO_REQUIRED, CAPTURE_PHOTO_SLOT_CHOICES, capturePhotoSlotHintKey, capturePhotoSlotKey, missingPhotoSlots, type CapturePhotoSlot } from '@keyif/scene-schema';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../../api/client';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED } from '../../../lib/unreadSentences';
import { consentTextUnreleased } from '../../../vendor/photoConsent';
import { encodeProductPhoto, PhotoEncodeError, photoThumbnail, type EncodedPhoto } from '../../../vendor/photoEncode';
import { PHOTO_SET_MAX_PHOTOS, PHOTO_SET_MIN_PHOTOS, photoSetOf, type PhotoSet, type PhotoUpload, uploadPhotoSet } from '../../../vendor/photoModel.api';
import { ConfirmBox } from './ConfirmBox';
import { dateText, missingGroupNames, photoModelErrorText, usePhotoModelText } from './photoModelText';

interface ChosenPhoto {
  key: number;
  slot: CapturePhotoSlot;
  file: File;
  /**
   * An object URL of the pick's thumbnail (a small JPEG made from the file where the browser can: review minor, phone
   * memory; else the file itself); null while it is being made. Revoked when the pick goes.
   */
  url: string | null;
}

type Phase = { kind: 'encoding'; done: number; total: number } | { kind: 'uploading'; sent: number | null };

/**
 * What adding photos means for the run that uses the set (part 9): nothing can be added while it works (`WORKING`); an
 * idle run takes them as a new round (`ROUND`: said before, asked again before the upload); an idle run that cannot take
 * a round now (a cap, its photos ending) takes none (`CLOSED`). `IN_REVIEW` (part 10): an accepted model built from the
 * set is in our team's review; the set is neither added to nor replaced until the review ends. Null: no run uses the set.
 */
export type PhotoSetUse = 'WORKING' | 'ROUND' | 'CLOSED' | 'IN_REVIEW' | null;

/** How a slot counts towards the required views: alone, as one of a group, or not at all. */
function requirementOf(slot: CapturePhotoSlot): 'required' | 'oneOf' | 'oneOfSides' | 'optional' {
  const group = CAPTURE_PHOTO_REQUIRED.find((slots) => slots.includes(slot));
  return !group ? 'optional' : group.length === 1 ? 'required' : group.includes('SIDE') ? 'oneOfSides' : 'oneOf';
}

/**
 * OC-10a part 11 (spec D2): the product's photos by view. Each slot says in one sentence what to shoot (the shared
 * slot texts), whether it is required and whether it is still missing. Chosen files are encoded again in the browser
 * (baseline JPEG, 2048 px, under 2 MB, no metadata: `photoEncode.ts`) and sent with progress.
 *
 * Three ways to send: create (no set yet: 3 to 12 photos with every required view), append (behind the last photo;
 * refused while a model run works; on an idle run it starts a new round, so it says so and asks first) and replace (a
 * whole new set; it ends the run, so it asks first).
 *
 * The stored photos are not shown here (the compare view shows them, one at a time, through the API's photo route). A
 * slot shows how many are stored; thumbnails are only of files chosen now, from the file itself. What was sent is handed
 * to `onSent`, so the compare view can show those files without fetching them while the page stays open.
 */
export function PhotoSlotsCard({
  productId,
  photoSet,
  consentGranted,
  use,
  appendHidden = false,
  hasRun,
  onUploaded,
  onConsentUnreleased,
  onPendingChange,
  onSent,
  onFailure,
  roundsLeft = null,
  encode = encodeProductPhoto,
  thumbnail = photoThumbnail,
  upload = uploadPhotoSet,
}: {
  /** The files that were stored, as encoded and sent, with the number of the first one in the set. */
  onSent?: (mode: 'create' | 'replace' | 'append', photos: readonly PhotoUpload[], firstIndex: number, setId: string | null) => void;
  /** A refused upload, for the page (a consent withdrawn elsewhere reads the account again). */
  onFailure?: (error: unknown) => void;
  /** `use` ROUND: the rounds the product has left, for the sentence before the upload. */
  roundsLeft?: number | null;
  productId: string;
  photoSet: PhotoSet | null;
  consentGranted: boolean;
  use: PhotoSetUse;
  /**
   * OC-17 (spec §9): the live run is a DETAILED one, which takes no added photos (the API answers 409
   * PHOTO_MODEL_ENGINE_NO_APPEND). The ways to add are not shown at all (no sentence of their own); replacing the set stays.
   */
  appendHidden?: boolean;
  /** The product has a live run: replacing the set ends it, and the warning says so. */
  hasRun: boolean;
  /** The set changed on the server (or may have): read it and the run again. */
  onUploaded: () => void;
  /** The server answered that the consent text is not released: the page shows the feature as not available yet. */
  onConsentUnreleased: () => void;
  /** True while files are chosen but not sent, or a send is under way: the start waits for it. */
  onPendingChange?: (pending: boolean) => void;
  encode?: (file: Blob) => Promise<EncodedPhoto>;
  /** A chosen file's small thumbnail (tests pass their own); used only where `createImageBitmap` exists. */
  thumbnail?: (file: Blob) => Promise<Blob | null>;
  upload?: (productId: string, mode: 'create' | 'replace' | 'append', photos: readonly PhotoUpload[], onProgress: (sent: number | null) => void) => Promise<unknown>;
}) {
  const { i18n } = useTranslation();
  const text = usePhotoModelText();
  const [picks, setPicks] = useState<ChosenPhoto[]>([]);
  const [replacing, setReplacing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // The question replaces the upload button: when it closes, the focus goes back to that button (review minor).
  const opener = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (wasConfirming.current && !confirming) opener.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);
  const [phase, setPhase] = useState<Phase | null>(null);
  // OC-37 §9: chosen files live only in this page; the browser asks (in its own words) before a reload or a close drops them.
  const unsent = picks.length > 0;
  useEffect(() => {
    if (!unsent) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsent]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const inputs = useRef(new Map<CapturePhotoSlot, HTMLInputElement>());
  const nextKey = useRef(0);
  const urls = useRef(new Set<string>());
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const held = urls.current;
    return () => {
      alive.current = false;
      for (const url of held) URL.revokeObjectURL(url);
      held.clear();
    };
  }, []);

  const pending = picks.length > 0 || phase !== null;
  useEffect(() => onPendingChange?.(pending), [pending, onPendingChange]);

  // The keys of the picks on screen, for a thumbnail that is ready after its pick was removed (its URL is never made).
  const liveKeys = useRef(new Set<number>());
  const release = (list: readonly ChosenPhoto[]) => {
    for (const pick of list) {
      liveKeys.current.delete(pick.key);
      if (!pick.url) continue;
      URL.revokeObjectURL(pick.url);
      urls.current.delete(pick.url);
    }
  };
  const clearPicks = () => {
    setPicks((current) => {
      release(current);
      return [];
    });
  };

  const mode: 'create' | 'replace' | 'append' = !photoSet ? 'create' : replacing ? 'replace' : 'append';
  const stored = mode === 'append' ? photoSet?.photos ?? [] : [];
  const max = photoSet?.maxPhotos ?? PHOTO_SET_MAX_PHOTOS;
  const total = stored.length + picks.length;
  const busy = phase !== null;
  // Part 10: while an accepted model is in our team's review the set is not changed at all (no append, no replace).
  const blocked = use === 'IN_REVIEW' ? use : mode === 'append' && (use === 'WORKING' || use === 'CLOSED') ? use : null;
  const noAppend = appendHidden && mode === 'append';
  const asRound = mode === 'append' && use === 'ROUND' && !noAppend;
  // What is still missing once the chosen files are sent: the set's views (when adding to it) with the chosen ones.
  const missing = missingPhotoSlots([...stored.map((photo) => photo.slot), ...picks.map((pick) => pick.slot)]);
  const missingNames = missingGroupNames(text, missing);
  // OC-40: a set stored with the older "side" (not said which) still shows how many it has; that view takes no new file.
  const slots: readonly CapturePhotoSlot[] = stored.some((photo) => photo.slot === 'SIDE') ? [...CAPTURE_PHOTO_SLOT_CHOICES, 'SIDE'] : CAPTURE_PHOTO_SLOT_CHOICES;

  const add = (slot: CapturePhotoSlot, files: File[]) => {
    setError(null);
    setDone(false);
    const room = Math.max(0, max - total);
    const taken = files.slice(0, room);
    if (taken.length < files.length) setError(text('slots.full', { max }));
    const small = typeof createImageBitmap === 'function';
    const added = taken.map((file): ChosenPhoto => {
      const url = small ? null : URL.createObjectURL(file);
      if (url) urls.current.add(url);
      const key = nextKey.current++;
      liveKeys.current.add(key);
      return { key, slot, file, url };
    });
    if (added.length > 0) setPicks((current) => [...current, ...added]);
    if (small) {
      for (const pick of added) {
        void thumbnail(pick.file).then((blob) => {
          if (!alive.current || !liveKeys.current.has(pick.key)) return;
          const url = URL.createObjectURL(blob ?? pick.file);
          urls.current.add(url);
          setPicks((current) => current.map((entry) => (entry.key === pick.key ? { ...entry, url } : entry)));
        });
      }
    }
  };
  const remove = (key: number) => {
    setPicks((current) => {
      release(current.filter((pick) => pick.key === key));
      return current.filter((pick) => pick.key !== key);
    });
  };

  /** Why the chosen files cannot be sent yet, as a sentence; null when they can. */
  const reason = ((): string | null => {
    if (blocked) return text(`slots.appendBlocked.${blocked}`);
    if (picks.length === 0) return mode === 'append' ? text('slots.reason.none') : text('slots.reason.min', { min: PHOTO_SET_MIN_PHOTOS });
    if (mode !== 'append' && picks.length < PHOTO_SET_MIN_PHOTOS) return text('slots.reason.min', { min: PHOTO_SET_MIN_PHOTOS });
    if (mode !== 'append' && missing.length > 0) return text('slots.reason.missing', { slots: missingNames });
    if (total > max) return text('slots.reason.max', { max, over: total - max });
    if (!consentGranted) return text('slots.reason.consent');
    return null;
  })();

  const send = async () => {
    setConfirming(false);
    setError(null);
    setDone(false);
    const list = picks;
    const encoded: PhotoUpload[] = [];
    setPhase({ kind: 'encoding', done: 0, total: list.length });
    for (const [index, pick] of list.entries()) {
      try {
        encoded.push({ blob: (await encode(pick.file)).blob, slot: pick.slot });
      } catch (failure) {
        if (!alive.current) return;
        const why = failure instanceof PhotoEncodeError ? failure.reason : 'UNREADABLE';
        setPhase(null);
        setError(text(`slots.encode.${why}`, { name: pick.file.name || text(capturePhotoSlotKey(pick.slot)) || '' }));
        return;
      }
      if (!alive.current) return;
      setPhase({ kind: 'encoding', done: index + 1, total: list.length });
    }
    setPhase({ kind: 'uploading', sent: 0 });
    try {
      const answer = await upload(productId, mode, encoded, (sent) => alive.current && setPhase({ kind: 'uploading', sent }));
      if (!alive.current) return;
      // The numbers of the sent photos come from the server's view of the set after the upload (review minor): the
      // page's copy may be old (another member added photos). An append's photos are the set's last ones.
      const after = photoSetOf(answer);
      const sentIndices = after ? [...after.photos].sort((a, b) => a.index - b.index).slice(-encoded.length).map((photo) => photo.index) : [];
      const firstIndex = mode !== 'append' ? 0 : sentIndices.length === encoded.length ? sentIndices[0]! : stored.length;
      // The set the answer names, and only that one (review of f25b24c6, m2): the files are not adopted by a set read later.
      onSent?.(mode, encoded, firstIndex, after?.id ?? null);
      clearPicks();
      setReplacing(false);
      setDone(true);
      onUploaded();
    } catch (failure) {
      if (!alive.current) return;
      if (consentTextUnreleased(failure)) onConsentUnreleased();
      // The consent was withdrawn elsewhere or the text renewed: the account is read again, so the consent step returns.
      onFailure?.(failure);
      setError(photoModelErrorText(text, i18n.language, failure, mode === 'append' ? 'append' : undefined));
      // The server's picture of the set differs from the page's (a set exists, or is gone): read it again.
      if (isApiError(failure) && failure.statusCode !== 400 && failure.statusCode !== 413) onUploaded();
    } finally {
      if (alive.current) setPhase(null);
    }
  };

  const title = text('slots.title');
  const expires = mode === 'append' ? dateText(i18n.language, photoSet?.expiresAt) : null;
  const percent = phase?.kind === 'uploading' && phase.sent !== null ? Math.round(phase.sent * 100) : null;

  return (
    <section aria-label={title ?? undefined} data-testid="photo-slots" data-photo-mode={mode} className="space-y-4 rounded-[14px] border border-ink-200 bg-white p-4 sm:p-5">
      <div className="space-y-1">
        {title && <h2 className="text-lg font-semibold text-ink-950">{title}</h2>}
        <p className="text-sm text-ink-700">
          {text('slots.intro', { min: PHOTO_SET_MIN_PHOTOS, max })}
          {VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED && ` ${text('journey.severalPhotos') ?? ''}`}
        </p>
        {mode === 'replace' && (
          <p data-testid="replace-mode" className="text-sm font-semibold text-ink-950">
            {text('slots.replaceMode')}
            {/* Said before anything is chosen, and asked again before the upload. */}
            {hasRun && ` ${text('slots.replaceModeRun') ?? ''}`}
          </p>
        )}
        {/* Said before anything is chosen, and asked again before the upload: added photos are a round of their own. */}
        {asRound && (
          <p data-testid="append-round" className="text-sm font-semibold text-ink-950">
            {roundsLeft !== null ? text('slots.appendRound', { count: roundsLeft }) : text('slots.appendRoundUnknown')}
          </p>
        )}
      </div>

      <ul className="space-y-3">
        {slots.map((slot) => {
          const label = text(capturePhotoSlotKey(slot));
          // A slot without a label cannot be offered: the vendor would not know what it is.
          if (!label) return null;
          const hint = text(capturePhotoSlotHintKey(slot));
          const requirement = requirementOf(slot);
          const isMissing = missing.some((group) => group.includes(slot));
          const storedHere = stored.filter((photo) => photo.slot === slot).length;
          const chosen = picks.filter((pick) => pick.slot === slot);
          return (
            <li key={slot} data-photo-slot={slot} data-missing={isMissing || undefined} className="space-y-2 rounded-[10px] border border-ink-200 p-3">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h3 className="text-sm font-semibold text-ink-950">{label}</h3>
                <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{text(`slots.${requirement}`)}</span>
                {isMissing && (
                  <span data-testid="slot-missing" className="rounded-full border border-ink-950 px-2 py-0.5 text-xs font-semibold text-ink-950">
                    {text('slots.missing')}
                  </span>
                )}
              </div>
              {hint && <p className="text-sm text-ink-700">{hint}</p>}
              {storedHere > 0 && <p className="text-xs text-ink-500">{text('slots.stored', { count: storedHere })}</p>}
              {chosen.length > 0 && (
                <ul className="flex flex-wrap gap-2">
                  {chosen.map((pick, index) => (
                    <li key={pick.key} className="relative">
                      {pick.url ? (
                        <img src={pick.url} alt={text('slots.previewAlt', { slot: label, n: index + 1 }) ?? ''} className="size-20 rounded-[8px] bg-ink-100 object-cover" />
                      ) : (
                        <span role="img" aria-label={text('slots.previewAlt', { slot: label, n: index + 1 }) ?? undefined} className="block size-20 rounded-[8px] bg-ink-100" />
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={text('slots.removeNamed', { slot: label, n: index + 1 }) ?? undefined}
                        onClick={() => remove(pick.key)}
                        className="mt-1 flex min-h-11 w-20 items-center justify-center rounded-[8px] border border-ink-200 bg-white text-xs font-semibold text-ink-950 hover:bg-ink-100 disabled:text-ink-300"
                      >
                        {text('slots.remove')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {/* OC-17: a DETAILED run takes no added photos; no way to choose them is shown. */}
              {!noAppend && CAPTURE_PHOTO_SLOT_CHOICES.includes(slot) && (
              <div>
                <button
                  type="button"
                  disabled={busy || blocked !== null || total >= max}
                  onClick={() => inputs.current.get(slot)?.click()}
                  aria-label={text('slots.chooseFor', { slot: label }) ?? undefined}
                  className="inline-flex min-h-11 items-center rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:cursor-not-allowed disabled:text-ink-300"
                >
                  {text('slots.choose')}
                </button>
                <input
                  ref={(element) => {
                    if (element) inputs.current.set(slot, element);
                    else inputs.current.delete(slot);
                  }}
                  type="file"
                  accept="image/*"
                  multiple
                  tabIndex={-1}
                  aria-hidden
                  className="sr-only"
                  data-testid={`photo-file-${slot}`}
                  onChange={(event) => {
                    const files = [...(event.target.files ?? [])];
                    event.target.value = '';
                    add(slot, files);
                  }}
                />
              </div>
              )}
            </li>
          );
        })}
      </ul>

      <p className="text-sm text-ink-700">{text('slots.total', { count: total, max })}</p>
      {expires && <p className="text-xs text-ink-500">{text('slots.expires', { date: expires })}</p>}

      {phase?.kind === 'encoding' && (
        <p role="status" data-testid="photo-progress" className="text-sm text-ink-950">
          {text('slots.preparing', { done: phase.done, total: phase.total })}
        </p>
      )}
      {phase?.kind === 'uploading' && (
        <div data-testid="photo-progress" className="space-y-1">
          <p role="status" className="text-sm text-ink-950">
            {percent === null ? text('slots.uploadingUnknown') : text('slots.uploading', { percent })}
          </p>
          <progress className="block h-2 w-full" max={100} value={percent ?? undefined} aria-label={text('slots.uploadingUnknown') ?? undefined} />
        </div>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {done && !error && <Alert tone="success">{text('slots.uploaded')}</Alert>}

      {confirming ? (
        <ConfirmBox
          testId={mode === 'append' ? 'append-confirm' : 'replace-confirm'}
          danger={mode !== 'append'}
          label={text(mode === 'append' ? 'slots.append' : 'slots.replaceStart')}
          message={text(mode === 'append' ? 'slots.appendRoundWarn' : hasRun ? 'slots.replaceWarnRun' : 'slots.replaceWarn')}
          confirm={text(mode === 'append' ? 'slots.appendRoundConfirm' : 'slots.replaceConfirm')}
          keep={text('slots.keep')}
          onConfirm={() => void send()}
          onKeep={() => setConfirming(false)}
        />
      ) : (
        <div className="space-y-2">
          {reason && !busy && (!noAppend || blocked === 'IN_REVIEW') && (
            <p data-testid="photo-upload-reason" className="text-sm text-ink-700">
              {reason}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!noAppend && (
              <Button ref={opener} className="min-h-11" disabled={reason !== null} loading={busy} onClick={() => (mode === 'replace' || asRound ? setConfirming(true) : void send())}>
                {text(mode === 'create' ? 'slots.upload' : mode === 'replace' ? 'slots.replaceUpload' : 'slots.append')}
              </Button>
            )}
            {mode === 'append' && (
              <Button
                variant="secondary"
                className="min-h-11"
                disabled={busy || use === 'IN_REVIEW'}
                onClick={() => {
                  clearPicks();
                  setError(null);
                  setDone(false);
                  setReplacing(true);
                }}
              >
                {text('slots.replaceStart')}
              </Button>
            )}
            {mode === 'replace' && (
              <Button
                variant="secondary"
                className="min-h-11"
                disabled={busy}
                onClick={() => {
                  clearPicks();
                  setError(null);
                  setReplacing(false);
                }}
              >
                {text('slots.replaceCancel')}
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

import { CAPTURE_PHOTO_SLOTS, capturePhotoSlotKey, type CapturePhotoSlot } from '@keyif/scene-schema';
import type { i18n as I18n, TOptions } from 'i18next';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../../api/client';
import { captureText } from '../../../components/capture/captureText';
import { PHOTO_SET_MAX_PHOTOS, PHOTO_SET_MIN_PHOTOS } from '../../../vendor/photoModel.api';

/** The namespace of every text of the vendor's photo-model page. Its keys never reach the screen. */
export const PHOTO_MODEL_NAMESPACE = 'vendorPhotoModel';

export type PhotoModelText = (key: string, options?: TOptions) => string | null;

/**
 * A text of the page, or null when no language holds it (OC-09 D7, as `captureText`): i18next would print the key, and
 * a key on a vendor's screen is worse than nothing. `key` is relative to `vendorPhotoModel`; a key that starts with
 * `captureAdvice.` is a shared text (a slot's label or hint).
 */
export function photoModelText(i18n: Pick<I18n, 'exists' | 't'>, key: string, options?: TOptions): string | null {
  const full = key.startsWith('captureAdvice.') ? key : `${PHOTO_MODEL_NAMESPACE}.${key}`;
  const found = captureText(i18n, full, options);
  return found === null || found.includes(`${PHOTO_MODEL_NAMESPACE}.`) ? null : found;
}

export function usePhotoModelText(): PhotoModelText {
  const { i18n } = useTranslation();
  const language = i18n.language;
  // `language` is a dependency on purpose: the instance is the same object in every language.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useCallback((key: string, options?: TOptions) => photoModelText(i18n, key, options), [i18n, language]);
}

const WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * The sentence a vendor reads for one check row (`version.checks.<level>.<code>`), or null when there is none: a pass says
 * nothing, and a code this build has no sentence for has none. The vendor's version card and history use it, and the admin's
 * photo-model card shows the same sentence beside the code (OC-00 rule 23 (b)).
 */
export function checkRowSentence(text: PhotoModelText, row: { level: string; code: string }): string | null {
  if (row.level === 'OK' || !WORD.test(row.level) || !WORD.test(row.code)) return null;
  return text(`version.checks.${row.level}.${row.code}`);
}

/** The labels of some slots, in the list's order, joined for a sentence. Slots without a label are left out. */
export function slotNames(text: PhotoModelText, slots: readonly CapturePhotoSlot[]): string {
  return CAPTURE_PHOTO_SLOTS.filter((slot) => slots.includes(slot)).flatMap((slot) => text(capturePhotoSlotKey(slot)) ?? []).join(', ');
}

/** Required groups (each satisfied by any one of its slots) as words: "Front; Left diagonal / Right diagonal". */
export function missingGroupNames(text: PhotoModelText, groups: readonly (readonly CapturePhotoSlot[])[]): string {
  return groups
    .map((group) => group.flatMap((slot) => text(capturePhotoSlotKey(slot)) ?? []).join(' / '))
    .filter((names) => names !== '')
    .join('; ');
}

const groupsOf = (value: unknown): CapturePhotoSlot[][] =>
  (Array.isArray(value) ? value : [])
    .map((group) => (Array.isArray(group) ? CAPTURE_PHOTO_SLOTS.filter((slot) => group.includes(slot)) : []))
    .filter((group) => group.length > 0);

/** A moment as the vendor reads it: day, month and time in the page's language. Null for an unreadable date. */
export function dateTimeText(language: string, value: string | null | undefined): string | null {
  const at = value ? new Date(value) : null;
  if (!at || !Number.isFinite(at.getTime())) return null;
  return at.toLocaleString(language, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}
export function dateText(language: string, value: string | null | undefined): string | null {
  const at = value ? new Date(value) : null;
  if (!at || !Number.isFinite(at.getTime())) return null;
  return at.toLocaleDateString(language, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** How long a failed request asks to be left alone: a 429's (or a 503's) `Retry-After`, in ms; null when it says nothing. */
export function retryAfterMs(error: unknown): number | null {
  if (!isApiError(error) || (error.statusCode !== 429 && error.statusCode !== 503)) return null;
  return typeof error.retryAfterSeconds === 'number' && error.retryAfterSeconds > 0 ? error.retryAfterSeconds * 1000 : null;
}

/**
 * True while the failure `error` asks to wait (`Retry-After`): the button that would ask again stays disabled until
 * then. A new failure starts its own wait; no failure, or one without the header, waits for nothing.
 */
export function useRetryWait(error: unknown): boolean {
  const ms = retryAfterMs(error);
  // The failure whose wait is over; compared by identity, so the same failure never waits twice.
  const [over, setOver] = useState<unknown>(null);
  useEffect(() => {
    if (ms === null) return;
    const timer = setTimeout(() => setOver(error), ms);
    return () => clearTimeout(timer);
  }, [error, ms]);
  return ms !== null && over !== error;
}

/** A file route that answered 404: the file is not kept any more (the purge, or storage lost it). */
export const fileGone = (error: unknown): boolean => isApiError(error) && error.statusCode === 404;

/**
 * A failed request as one sentence (OC-00 rule 19: nothing fails silently). Every code the photo-set, photo-model and
 * consent routes answer has its own sentence under `errors`; a code without one prints the neutral sentence with the
 * code, never nothing and never the server's English message. A request that never got an answer is the network's.
 */
/**
 * Where a request was sent from, when one code means different things on different routes (PHOTO_MODEL_WORKING on an
 * append is "no photos while it works", on a correction "no new round while it works"): `errors.<context>.<code>` is
 * read first, then `errors.<code>`.
 */
export type PhotoModelErrorContext = 'round' | 'answers' | 'size' | 'append' | 'accept' | 'cancel';

export function photoModelErrorText(text: PhotoModelText, language: string, error: unknown, context?: PhotoModelErrorContext): string {
  if (!isApiError(error)) return text('errors.network') ?? '';
  const code = WORD.test(error.code) && error.code !== 'ERROR' ? error.code : String(error.statusCode);
  const details = error.details !== null && typeof error.details === 'object' ? (error.details as Record<string, unknown>) : {};
  let own: string | null = null;
  const ownSentence = (name: string) => {
    if (!WORD.test(name)) return null;
    const options = { min: PHOTO_SET_MIN_PHOTOS, max: PHOTO_SET_MAX_PHOTOS };
    return (context ? text(`errors.${context}.${name}`, options) : null) ?? text(`errors.${name}`, options);
  };
  // The cap says which one was reached (rounds or the allowance), never an amount.
  if (code === 'PHOTO_MODEL_CAP_REACHED' && (details.reason === 'ROUNDS' || details.reason === 'SPEND')) own = ownSentence(`${code}_${details.reason}`);
  if (own) {
    // The cap's own sentence, above.
  } else if (error.statusCode === 429 && (code === 'RATE_LIMITED' || ownSentence(code) === null)) {
    // The throttle (per account): too many requests, with the wait the server asked for when it said one.
    const seconds = error.retryAfterSeconds;
    own = (typeof seconds === 'number' && seconds > 0 ? text('errors.RATE_LIMITED_in', { seconds }) : null) ?? text('errors.RATE_LIMITED');
  } else if (code === 'PHOTO_SLOTS_MISSING') {
    const names = missingGroupNames(text, groupsOf(details.missing));
    if (names) own = text('errors.PHOTO_SLOTS_MISSING_named', { slots: names });
  } else if (code === 'PHOTO_MODEL_PREVIOUS_RUN_ENDING') {
    const time = dateTimeText(language, typeof details.retryAt === 'string' ? details.retryAt : null);
    if (time) own = text('errors.PHOTO_MODEL_PREVIOUS_RUN_ENDING_at', { time });
  }
  own ??= ownSentence(code);
  return own ?? text('errors.unknown', { code }) ?? '';
}

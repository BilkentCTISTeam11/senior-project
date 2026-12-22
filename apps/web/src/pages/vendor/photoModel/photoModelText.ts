import { CAPTURE_PHOTO_SLOTS, capturePhotoSlotKey, offeredPhotoSlots, type CapturePhotoSlot } from '@keyif/scene-schema';
import type { i18n as I18n, TOptions } from 'i18next';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../../api/client';
import { captureText } from '../../../components/capture/captureText';
import { DETAILED_ENGINE_SENTENCES_RELEASED, PHOTO_FRAME_SENTENCES_RELEASED, PHOTO_ROUTE_SIZE_SENTENCE_RELEASED } from '../../../lib/unreadSentences';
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

/** What `checkRowSentence` reads of a row: its level and code, and (part 8 review) the frame reason and the sources it found. */
export interface SentenceRow {
  level: string;
  code: string;
  reason?: string | undefined;
  sources?: readonly string[] | undefined;
}

/**
 * FRAME_UNMEASURED (NOT_CHECKED) by its reason: three sentences (`version.checks.reason.FRAME_UNMEASURED.*`). Plan rule
 * 32(f): a scan is never the photo route's measurement, so the two sentences that suggested scanning the product (NO_SCAN,
 * SCAN_UNUSABLE) are gone; the API reads those stored reasons as NOT_MEASURED, and a server that still sent them would get
 * the "not measured" sentence here too.
 */
const FRAME_REASON_SENTENCE: Readonly<Record<string, string>> = {
  NO_SCAN: 'OTHER', SCAN_UNUSABLE: 'OTHER', NOT_THIN_FRAME: 'NOT_THIN_FRAME', FEET_UNMATCHED: 'FEET_UNMATCHED',
  FRAME_LAYER_FAILED: 'OTHER', BUDGET: 'OTHER', PRODUCT_LIMIT: 'OTHER', NOT_MEASURED: 'OTHER',
};
/**
 * PARTS_REMOVED: one sentence per source, in the API's order. FRAME_BARS_DRAFTED is the FLAG's own sentence. OC-10a part 8b:
 * since plan rule 32(f) a new frame is measured from the photos, never from a scan; its sentence says so once the owner has
 * read it (`PHOTO_FRAME_SENTENCES_RELEASED`, rule 29), else the part 8 sentence stays.
 */
const PARTS_REMOVED_SENTENCE: Readonly<Record<string, string>> = {
  PARTS: 'version.checks.FAIL.PARTS_REMOVED', FRAME_BARS: 'version.checks.source.PARTS_REMOVED.FRAME_BARS',
  FRAME_BARS_DRAFTED: PHOTO_FRAME_SENTENCES_RELEASED ? 'version.checks.FLAG.PARTS_REMOVED_PHOTOS' : 'version.checks.FLAG.PARTS_REMOVED',
};

/**
 * The sentence a vendor reads for one check row, or null when there is none: a pass says nothing, and a code this build has
 * no sentence for has none. The base sentence is `version.checks.<level>.<code>`, true for every cause of the row; part 8's
 * review refines three codes by what the row says (a missing refinement falls back to the base):
 *  - FRAME_UNMEASURED (NOT_CHECKED) by `reason`: the legs are not a thin metal frame, fewer legs than the scan's feet (a
 *    version made before plan rule 32(f)), or not measured (the rest). Without a reason, the base sentence, which is the
 *    "not measured" one (review of bee8df2b, m1: it suggests no scan, since it does not know the cause).
 *  - COUNT_DIFFERS (FAIL) by `sources`: the stated count alone, the scan alone; both, or none sent: the base, which says
 *    either may differ. COUNT_DIFFERS (FLAG): a scan foot nothing stands on (its base), or the stated count's sentence first
 *    when the row names STATED.
 *  - PARTS_REMOVED by `sources`: one sentence per source, joined (a part gone, fewer frame bars than the corrected version's,
 *    fewer than the frame first drawn). Without sources (none sent), the base of its level. Review of bee8df2b (m2): sources
 *    sent of which this build knows none (an empty list) read one neutral line, never "a part is missing" (the base of FAIL).
 * The vendor's version card, history and accept step use it, and the admin's photo-model card shows the same sentence beside
 * the code (OC-00 rule 23 (b)).
 */
export function checkRowSentence(text: PhotoModelText, row: SentenceRow): string | null {
  if (row.level === 'OK' || !WORD.test(row.level) || !WORD.test(row.code)) return null;
  // Plan rule 32(f), rule 29: the size row's rewritten sentence waits for the owner's reading.
  if (row.code === 'SIZE_UNCHECKED' && row.level === 'NOT_CHECKED' && !PHOTO_ROUTE_SIZE_SENTENCE_RELEASED) return null;
  const base = () => text(`version.checks.${row.level}.${row.code}`);
  const sources = row.sources ?? [];
  if (row.code === 'FRAME_UNMEASURED' && row.level === 'NOT_CHECKED' && row.reason && Object.hasOwn(FRAME_REASON_SENTENCE, row.reason)) {
    return text(`version.checks.reason.FRAME_UNMEASURED.${FRAME_REASON_SENTENCE[row.reason]}`) ?? base();
  }
  if (row.code === 'COUNT_DIFFERS' && row.level === 'FAIL' && sources.length === 1 && (sources[0] === 'STATED' || sources[0] === 'SCAN')) {
    return text(`version.checks.source.COUNT_DIFFERS.${sources[0]}`) ?? base();
  }
  // Second review of part 8: a COUNT_DIFFERS FLAG is a scan foot nothing of the model stands on (`withFrameRows`: a stated
  // mismatch makes the row a FAIL, so a FLAG carries SCAN or nothing). Its base says that. A FLAG that names STATED (never
  // written today) says the stated count's sentence, with the foot's when SCAN is named too, so no combination is untrue.
  if (row.code === 'COUNT_DIFFERS' && row.level === 'FLAG' && sources.includes('STATED')) {
    const lines = [text('version.checks.source.COUNT_DIFFERS.STATED'), sources.includes('SCAN') ? base() : null].flatMap((line) => line ?? []);
    return lines.length > 0 ? lines.join(' ') : null;
  }
  if (row.code === 'PARTS_REMOVED' && (row.level === 'FAIL' || row.level === 'FLAG') && row.sources !== undefined) {
    const lines = sources.flatMap((source) => (Object.hasOwn(PARTS_REMOVED_SENTENCE, source) ? text(PARTS_REMOVED_SENTENCE[source]!) ?? [] : []));
    return lines.length > 0 ? [...new Set(lines)].join(' ') : text('version.checks.source.PARTS_REMOVED.UNKNOWN');
  }
  return base();
}

/**
 * Part 8 review: a PARTS_REMOVED finding about the frame's bars only (no part gone) is corrected in the frame: its "ask for a
 * correction" leads to the frame layer (`layerOfCheck`), not to the parts.
 */
export function correctionCheckLayer(row: { code: string; layer: string; sources?: readonly string[] | undefined }): string {
  const sources = row.sources ?? [];
  return row.code === 'PARTS_REMOVED' && sources.length > 0 && sources.every((source) => source === 'FRAME_BARS' || source === 'FRAME_BARS_DRAFTED') ? 'frame' : row.layer;
}

/**
 * A version's origin and layer as one line, from the history's own words: "First model", or the round's origin and the
 * layer's title ("Correction · Thin metal frame"). Null when this build has no word for either.
 */
export function versionOriginLine(text: PhotoModelText, version: { origin: string | null; layer: string | null; parentVersionId: string | null }): string | null {
  if (version.origin === 'FIRST' || (version.origin === null && version.parentVersionId === null)) return text('history.first');
  const origin = version.origin && WORD.test(version.origin) ? text(`history.origin.${version.origin}`) : null;
  const layer = version.layer && WORD.test(version.layer) ? text(`round.layer.${version.layer}.title`) : null;
  return [origin, layer].filter(Boolean).join(' · ') || null;
}

/** Part 8 review: a frame correction that ran as a parts correction (`ranAs: 'PARTS'`) says so; null for any other version. */
export function versionRanAsLine(text: PhotoModelText, version: { layer: string | null; ranAs?: string | undefined }): string | null {
  return version.layer === 'FRAME' && version.ranAs === 'PARTS' ? text('version.ranAsParts') : null;
}

/**
 * Review of bee8df2b: a FRAME round of the history that ran as a parts correction, once per entry. The round's own `ranAs`
 * comes first (the API reads it from the version the round wrote, a failed one included); without it, the round's version.
 * A FAILED round says it was tried as one (it made no version), a DONE one that it was made as one.
 */
export function roundRanAsLine(
  text: PhotoModelText,
  round: { layer: string | null; state: string; ranAs?: string | undefined },
  version: { layer: string | null; ranAs?: string | undefined } | null,
): string | null {
  if (round.layer !== 'FRAME') return null;
  const ranAs = round.ranAs ?? (version?.layer === 'FRAME' ? version.ranAs : undefined);
  if (ranAs !== 'PARTS') return null;
  return round.state === 'FAILED' ? text('history.ranAsPartsFailed') : round.state === 'DONE' ? text('version.ranAsParts') : null;
}

/** The labels of some slots, in the list's order, joined for a sentence. Slots without a label are left out. */
export function slotNames(text: PhotoModelText, slots: readonly CapturePhotoSlot[]): string {
  return CAPTURE_PHOTO_SLOTS.filter((slot) => slots.includes(slot)).flatMap((slot) => text(capturePhotoSlotKey(slot)) ?? []).join(', ');
}

/** Required groups (each satisfied by any one of its slots) as words: "Front; Left diagonal / Right diagonal". */
export function missingGroupNames(text: PhotoModelText, groups: readonly (readonly CapturePhotoSlot[])[]): string {
  return groups
    .map((group) => offeredPhotoSlots(group).flatMap((slot) => text(capturePhotoSlotKey(slot)) ?? []).join(' / '))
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

/**
 * OC-17 part A6 (spec §9: the DETAILED engine's refusals get no sentence of their own): a code read with an existing line that
 * is true for it. CORRECTION_DETAILED_TEXT_ONLY (a DETAILED revision is one sentence, no mark or count) reads the correction's
 * "one sentence of at most 300 characters". PHOTO_MODEL_PAUSED already has its own line. PHOTO_MODEL_ENGINE_UNAVAILABLE and
 * VENDOR_SCAN_CREDITS_EXHAUSTED have their own sentences (owner, 2026-12-14), shown once `DETAILED_ENGINE_SENTENCES_RELEASED`;
 * PHOTO_MODEL_ENGINE_NO_ANSWERS and PHOTO_MODEL_ENGINE_NO_APPEND (never asked by this page) read the neutral line with the code.
 */
const DETAILED_ERROR_CODES: readonly string[] = ['PHOTO_MODEL_ENGINE_UNAVAILABLE', 'VENDOR_SCAN_CREDITS_EXHAUSTED'];
export const PHOTO_MODEL_ERROR_ALIASES: Readonly<Record<string, string>> = { CORRECTION_DETAILED_TEXT_ONLY: 'errors.round.TEXT_INVALID' };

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
  if (!own && Object.hasOwn(PHOTO_MODEL_ERROR_ALIASES, code)) own = text(PHOTO_MODEL_ERROR_ALIASES[code]!);
  if (!DETAILED_ENGINE_SENTENCES_RELEASED && DETAILED_ERROR_CODES.includes(code)) return text('errors.unknown', { code }) ?? '';
  own ??= ownSentence(code);
  return own ?? text('errors.unknown', { code }) ?? '';
}

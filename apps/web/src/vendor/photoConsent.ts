import { getLegalDocument } from '@keyif/legal';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, isApiError } from '../api/client';
import { type Me, meQueryKey } from '../auth/auth.api';

/**
 * OC-10a part 11 (spec D3): the OBJECT_CAPTURE consent as the photo route needs it. Product photos need a grant of
 * text version 2 or later (a scan needs 1); the grant is the person's own, made through the same route the phone uses
 * (`apps/mobile/src/legal/consents.api.ts`): the version, the sha256 of exactly the text that was shown, its locale.
 * The text is the legal package's and is rendered as it is (OC-00 rule 13); nothing here words a consent.
 */
export const PHOTO_CONSENT_TYPE = 'OBJECT_CAPTURE';
/** The oldest text version a grant must have for product photos (`PRODUCT_PHOTOS` in the API's evidence purposes). */
export const PHOTO_CONSENT_MIN_VERSION = 2;

export interface ConsentText {
  version: number;
  locale: 'tr' | 'en';
  sha256: string;
  markdown: string;
  /** Not approved by the lawyer yet; production refuses its grant. */
  draft: boolean;
}

/** One version of the consent text in the page's language, falling back to Turkish. Null when this build does not hold it. */
export function photoConsentText(version: number, language: string): ConsentText | null {
  const wanted = language.split(/[-_]/)[0] === 'en' ? 'en' : 'tr';
  const document = getLegalDocument(PHOTO_CONSENT_TYPE, version, wanted) ?? (wanted === 'tr' ? null : getLegalDocument(PHOTO_CONSENT_TYPE, version, 'tr'));
  if (!document || (document.locale !== 'tr' && document.locale !== 'en')) return null;
  return { version: document.version, locale: document.locale, sha256: document.sha256, markdown: document.markdown, draft: document.draft };
}

type ConsentMe = Pick<Me, 'consents' | 'objectCaptureConsent'>;

/**
 * The text version of the person's active OBJECT_CAPTURE grant, or null. A grant whose `grantedAt` is in `refused` does
 * not count: the server refused it on a write (OBJECT_CAPTURE_CONSENT_OUTDATED / _REQUIRED: not a grant of a text that can
 * be granted now), which the version alone in `GET /users/me` cannot show.
 */
export function activePhotoConsentVersion(me: ConsentMe | undefined, refused: readonly string[] = []): number | null {
  let newest: number | null = null;
  for (const consent of me?.consents ?? []) {
    if (consent.type !== PHOTO_CONSENT_TYPE || consent.withdrawnAt !== null || typeof consent.textVersion !== 'number') continue;
    if (refused.includes(consent.grantedAt)) continue;
    if (newest === null || consent.textVersion > newest) newest = consent.textVersion;
  }
  return newest;
}

/**
 * - `loading`: the account is not read yet.
 * - `granted`: a grant of version 2 or later is active and the server has not refused it; photos may be uploaded.
 * - `ask`: show the text with its checkbox and the two choices.
 * - `unreleased`: the text for product photos cannot be granted here yet (still at version 1, a draft in production,
 *   or this build does not hold the text). The feature is "not available yet": that is not an error.
 * - `off`: photos cannot be kept at all right now (evidence storage off, or a server older than this page).
 */
export type PhotoConsentState = 'loading' | 'granted' | 'ask' | 'unreleased' | 'off';

/**
 * Where the person's grant stands for product photos, as the server decides it at every use
 * (`objectCaptureConsent.productPhotos`: version, locale and the text's hash); null from a server that does not send it.
 */
export function serverPhotoConsent(me: ConsentMe | undefined): 'CURRENT' | 'OUTDATED' | 'NONE' | null {
  const value: unknown = (me?.objectCaptureConsent as { productPhotos?: unknown } | undefined)?.productPhotos;
  return value === 'CURRENT' || value === 'OUTDATED' || value === 'NONE' ? value : null;
}

/**
 * Whether the step says why it asks again: the server says the grant does not count any more (OUTDATED), or, from a
 * server without that state, a grant of this session was refused on a write.
 */
export function photoConsentAgain(me: ConsentMe | undefined, refused: readonly string[] = []): boolean {
  const server = serverPhotoConsent(me);
  return server !== null ? server === 'OUTDATED' : refused.length > 0;
}

export function photoConsentState(me: ConsentMe | undefined, hasText: boolean, refused: readonly string[] = []): PhotoConsentState {
  if (!me) return 'loading';
  // The server's state, when it sends one, replaces the version check and the session's refused grants.
  const server = serverPhotoConsent(me);
  if (server !== null ? server === 'CURRENT' : (activePhotoConsentVersion(me, refused) ?? 0) >= PHOTO_CONSENT_MIN_VERSION) return 'granted';
  const policy = me.objectCaptureConsent;
  if (!policy || !policy.enabled) return 'off';
  if (policy.latest < PHOTO_CONSENT_MIN_VERSION || !policy.grantable || !hasText) return 'unreleased';
  return 'ask';
}

/** The codes with which the server says "the text is not released here": shown as not available yet, never as an error. */
export function consentTextUnreleased(error: unknown): boolean {
  return isApiError(error) && (error.code === 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED' || error.code === 'CONSENT_TEXT_NOT_APPROVED');
}

export interface Granted {
  /** False: the server kept a grant it already held and wrote none (`ConsentsService.grant`). */
  created: boolean;
  grantedAt: string;
  textVersion: number;
}

/** Grants the consent for exactly the text that was shown. The account's cached copy carries the grant at once. */
export function useGrantPhotoConsent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (shown: Pick<ConsentText, 'version' | 'sha256' | 'locale'>) =>
      api<Granted>('/vendor/consents/object-capture/grant', {
        method: 'POST',
        body: { textVersion: shown.version, textSha256: shown.sha256, locale: shown.locale, client: 'web' },
      }),
    onSuccess: (granted, shown) => {
      const grantedAt = typeof granted?.grantedAt === 'string' ? granted.grantedAt : new Date().toISOString();
      const textVersion = typeof granted?.textVersion === 'number' ? granted.textVersion : shown.version;
      // A server that sends the state keeps a grant only when it counts now, and otherwise writes one of the text that was
      // shown (C1): either way the grant counts for product photos (version 2 or later) and scan frames.
      const counts = textVersion >= PHOTO_CONSENT_MIN_VERSION;
      queryClient.setQueryData<Me>(meQueryKey, (me) => me && {
        ...me,
        consents: [...me.consents.filter((consent) => consent.type !== PHOTO_CONSENT_TYPE || consent.withdrawnAt !== null), { type: PHOTO_CONSENT_TYPE, grantedAt, withdrawnAt: null, textVersion }],
        ...(counts && me.objectCaptureConsent && serverPhotoConsent(me) !== null ? { objectCaptureConsent: { ...me.objectCaptureConsent, productPhotos: 'CURRENT' as const, scanFrames: 'CURRENT' as const } } : {}),
      });
      void queryClient.invalidateQueries({ queryKey: meQueryKey });
    },
    // A refused grant often means the account's picture of the policy is old (a newer text, a release): read it again.
    onError: () => void queryClient.invalidateQueries({ queryKey: meQueryKey }),
  });
}

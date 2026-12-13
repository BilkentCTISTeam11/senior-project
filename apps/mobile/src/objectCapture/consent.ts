import AsyncStorage from '@react-native-async-storage/async-storage';
import { unwrap, type Me } from '@keyif/api-client';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { grantConsent, withdrawConsent, type ConsentRoute } from '../legal/consents.api';
import { legalText, type LegalText } from '../legal/documents';
import type { EvidenceRequest } from './objectCapture';

// OC-06 06b: the OBJECT_CAPTURE consent (reference photos kept beside a scan and sent to the AI check). One write path:
// M9's grant under `vendor/consents/object-capture`. The consent is the person's, not the vendor account's.
export const OBJECT_CAPTURE_CONSENT_ROUTE: ConsentRoute = 'vendor/consents/object-capture';
const CONSENT_TYPE = 'OBJECT_CAPTURE';

type ConsentMe = Pick<Me, 'consents' | 'objectCaptureConsent'>;

/** The newest active OBJECT_CAPTURE grant of this account, whatever its version. The More tab offers its withdrawal. */
export function activeObjectCaptureGrant(me: ConsentMe | undefined): { textVersion: number; grantedAt: string } | null {
  let newest: { textVersion: number; grantedAt: string } | null = null;
  for (const consent of me?.consents ?? []) {
    if (consent.type !== CONSENT_TYPE || consent.withdrawnAt !== null || consent.textVersion === null) continue;
    if (!newest || consent.textVersion > newest.textVersion) newest = { textVersion: consent.textVersion, grantedAt: consent.grantedAt };
  }
  return newest;
}

export type ObjectCaptureGrant = { textVersion: number; grantedAt: string };
/**
 * The grant the server accepts for a scan's frames today, or null. The server says where the grant stands
 * (`objectCaptureConsent.scanFrames`, decided as every upload decides it: version, locale and the text's hash): only
 * `CURRENT` counts, so a grant of an older wording or of a locale that is not released is asked again. A server older
 * than that field sends none; then the version alone decides, as before.
 */
export function currentObjectCaptureGrant(me: ConsentMe | undefined): ObjectCaptureGrant | null {
  const grant = activeObjectCaptureGrant(me);
  const policy = me?.objectCaptureConsent;
  if (!grant || !policy) return null;
  const standing: unknown = (policy as { scanFrames?: unknown }).scanFrames;
  if (standing === 'CURRENT' || standing === 'OUTDATED' || standing === 'NONE') return standing === 'CURRENT' ? grant : null;
  return grant.textVersion >= policy.required ? grant : null;
}
/** OC-15 P2 §3: the oldest text version a grant must have for product photos (as the web's `PHOTO_CONSENT_MIN_VERSION`). */
export const PHOTO_CONSENT_MIN_VERSION = 2;
/**
 * OC-15 P2 §3.1: the grant the server accepts for product photos today, or null: `objectCaptureConsent.productPhotos`
 * read as `currentObjectCaptureGrant` reads `scanFrames`. A server that sends no such field: a grant of version 2 or later
 * (the web's rule, `apps/web/src/vendor/photoConsent.ts`).
 */
export function currentPhotoGrant(me: ConsentMe | undefined): ObjectCaptureGrant | null {
  const grant = activeObjectCaptureGrant(me);
  const policy = me?.objectCaptureConsent;
  if (!grant || !policy) return null;
  const standing: unknown = (policy as { productPhotos?: unknown }).productPhotos;
  if (standing === 'CURRENT' || standing === 'OUTDATED' || standing === 'NONE') return standing === 'CURRENT' ? grant : null;
  return grant.textVersion >= PHOTO_CONSENT_MIN_VERSION ? grant : null;
}

/** OC-15 P2 §3.1: what the consent is for. `scanFrames` (default): a scan's frames; `productPhotos`: the photo model's stills. */
export type ObjectCaptureConsentPurpose = 'scanFrames' | 'productPhotos';
const grantFor = (purpose: ObjectCaptureConsentPurpose, me: ConsentMe | undefined): ObjectCaptureGrant | null =>
  (purpose === 'productPhotos' ? currentPhotoGrant(me) : currentObjectCaptureGrant(me));

/**
 * What is known about the grant. `unknown`: the account is not loaded, or its server sends no `objectCaptureConsent`
 * (older than this app). Frames are deleted only on a positive `none`, never on `unknown`.
 */
export type ObjectCaptureGrantKnowledge = 'unknown' | 'none' | ObjectCaptureGrant;
export function objectCaptureGrantKnowledge(me: ConsentMe | undefined, purpose: ObjectCaptureConsentPurpose = 'scanFrames'): ObjectCaptureGrantKnowledge {
  if (!me?.objectCaptureConsent) return 'unknown';
  return grantFor(purpose, me) ?? 'none';
}
/** Two grant moments are the same grant. */
export function sameGrant(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && Date.parse(a) === Date.parse(b);
}

/** The feature works end to end: evidence storage is on and this person's grant of the latest text would be accepted. */
export function objectCaptureFeatureOn(me: ConsentMe | undefined): boolean {
  // Optional chaining: an API older than this app sends no `objectCaptureConsent`; the feature is then off.
  return !!me?.objectCaptureConsent?.enabled && !!me.objectCaptureConsent.grantable;
}

/**
 * - `off`: the feature is dark (06 "Dark in production until"), or this build does not hold the latest text: no step, no frames.
 * - `ask`: show the consent step before the scan.
 * - `granted`: frames are selected and sent.
 * - `declined`: this user chose to go on without for this text version; a new version asks again.
 */
export type ObjectCaptureConsentState = 'loading' | 'off' | 'ask' | 'granted' | 'declined';
export function objectCaptureConsentState(me: ConsentMe | undefined, declinedVersion: number | null, hasText: boolean,
  purpose: ObjectCaptureConsentPurpose = 'scanFrames'): Exclude<ObjectCaptureConsentState, 'loading'> {
  if (!me || !objectCaptureFeatureOn(me)) return 'off';
  if (grantFor(purpose, me) !== null) return 'granted';
  if (!hasText) return 'off';
  // OC-15 P2 §3: a latest text older than version 2 cannot be granted for product photos (the web's "unreleased").
  if (purpose === 'productPhotos' && me.objectCaptureConsent.latest < PHOTO_CONSENT_MIN_VERSION) return 'off';
  return declinedVersion === me.objectCaptureConsent.latest ? 'declined' : 'ask';
}

/**
 * OC-15 P2 §3.3: the account says the consent cannot be given here now (the feature dark, the text not grantable or not
 * in this build, or for product photos a latest text before version 2): "İzin ver" would change nothing. False while the
 * account is not read (an `off` then may pass with a new read).
 */
export function objectCaptureConsentBlocked(me: ConsentMe | undefined, hasText: boolean, purpose: ObjectCaptureConsentPurpose = 'scanFrames'): boolean {
  if (!me?.objectCaptureConsent) return false;
  if (!objectCaptureFeatureOn(me) || !hasText) return true;
  return purpose === 'productPhotos' && me.objectCaptureConsent.latest < PHOTO_CONSENT_MIN_VERSION;
}

// A decline lives on the phone only: per user and text version.
const declineKey = (userId: string) => `keyif.object-capture.consent-declined.${userId}`;
export async function readObjectCaptureDecline(userId: string): Promise<number | null> {
  try {
    const value = Number(await AsyncStorage.getItem(declineKey(userId)));
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch { return null; }
}
export async function rememberObjectCaptureDecline(userId: string, version: number): Promise<void> {
  await AsyncStorage.setItem(declineKey(userId), String(version));
}
export async function forgetObjectCaptureDecline(userId: string): Promise<void> {
  await AsyncStorage.removeItem(declineKey(userId));
}

/** The account as the server sees it now (shares the `me` cache; at most 30 s old). */
export function loadConsentMe(): Promise<Me> {
  return queryClient.fetchQuery({ queryKey: ['me'], queryFn: () => unwrap<Me>(client.GET('/api/v1/users/me')), staleTime: 30_000 });
}

/** The latest consent text in the app's language, or null when the account or this build does not have it. */
export function objectCaptureConsentText(me: ConsentMe | undefined, language: string): LegalText | null {
  const latest = me?.objectCaptureConsent?.latest;
  return latest === undefined ? null : legalText(CONSENT_TYPE, latest, language);
}

export async function grantObjectCaptureConsent(text: LegalText): Promise<void> {
  const userId = useSession.getState().principal?.id;
  const granted = await grantConsent(OBJECT_CAPTURE_CONSENT_ROUTE, text);
  if (userId) await forgetObjectCaptureDecline(userId).catch(() => {});
  if (useSession.getState().principal?.id !== userId) return;
  // The grant is on the server. It goes into the cached account at once, so the flow goes on even when the refetch fails.
  // The grant just accepted is of the latest text, which covers scan frames: the server's state says so too once it is read.
  // OC-15 P2 §14.4: it covers product photos only from version 2 on (as the web, `photoConsent.ts`).
  const photos = granted.textVersion >= PHOTO_CONSENT_MIN_VERSION;
  queryClient.setQueryData<Me>(['me'], (me) => {
    if (!me) return me;
    const policy = me.objectCaptureConsent;
    const standing = {
      ...(policy && 'scanFrames' in policy ? { scanFrames: 'CURRENT' as const } : {}),
      ...(policy && photos && 'productPhotos' in policy ? { productPhotos: 'CURRENT' as const } : {}),
    };
    return {
      ...me,
      consents: [...me.consents.filter((consent) => consent.type !== CONSENT_TYPE || consent.withdrawnAt !== null),
        { type: CONSENT_TYPE, grantedAt: granted.grantedAt, withdrawnAt: null, textVersion: granted.textVersion }],
      ...(policy && Object.keys(standing).length > 0 ? { objectCaptureConsent: { ...policy, ...standing } } : {}),
    };
  });
  await queryClient.invalidateQueries({ queryKey: ['me'] }).catch(() => {});
}
export async function withdrawObjectCaptureConsent(): Promise<void> {
  await withdrawConsent(OBJECT_CAPTURE_CONSENT_ROUTE);
  await queryClient.invalidateQueries({ queryKey: ['me'] }).catch(() => {});
}

/** Without an answer about the consent after this long, a scan goes on as if the feature were off. */
export const CONSENT_WAIT_MS = 3_000;

/**
 * The consent as the scan flow needs it.
 * - `state` is `loading` for at most `CONSENT_WAIT_MS`; after that it is `off` until the account is read. One slow
 *   answer does not switch the consent off for as long as the screen stays open.
 * - `request` is set only while frames may be selected for this user.
 * - `grant` is what is known now, whatever `state` says: it decides whether existing frames may be deleted or sent.
 * - `undecline` forgets this user's decline and reads the account again (OC-15 P2 §3.3 "İzin ver"): the state goes back
 *   to `ask` when the text can be granted. `blocked`: the account says it cannot be (`objectCaptureConsentBlocked`).
 * - `purpose` (OC-15 P2 §3.1): whose grant counts, scan frames (default) or product photos (version 2 or later).
 */
export function useObjectCaptureConsent({ purpose = 'scanFrames' }: { purpose?: ObjectCaptureConsentPurpose } = {}): {
  state: ObjectCaptureConsentState;
  text: LegalText | null;
  userId: string | undefined;
  grant: ObjectCaptureGrantKnowledge;
  request: EvidenceRequest | null;
  give(): Promise<void>;
  decline(): Promise<void>;
  undecline(): Promise<void>;
  blocked: boolean;
  /** OC-15 P2 §14.5: the account's `objectCaptureConsent.grantable` (the text is released); false while unknown. */
  grantable: boolean;
} {
  const { i18n } = useTranslation();
  const me = useMe();
  const userId = useSession((state) => state.principal?.id);
  const [declined, setDeclined] = useState<{ userId: string; version: number | null } | null>(null);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    void readObjectCaptureDecline(userId).then((version) => { if (active) setDeclined({ userId, version }); });
    return () => { active = false; };
  }, [userId]);
  const latest = me.data?.objectCaptureConsent?.latest;
  const text = objectCaptureConsentText(me.data, i18n.language);
  const ready = !!userId && declined?.userId === userId && (!!me.data || me.isError);
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setGaveUp(true), CONSENT_WAIT_MS);
    // Leaving the wait (the account was read, or the screen closes) starts it afresh for the next one.
    return () => { clearTimeout(timer); setGaveUp(false); };
  }, [ready]);
  const state = ready ? objectCaptureConsentState(me.data, declined.version, !!text, purpose) : gaveUp ? 'off' : 'loading';
  const granted = state === 'granted' ? grantFor(purpose, me.data) : null;
  const give = useCallback(async () => { if (text) await grantObjectCaptureConsent(text); }, [text]);
  const decline = useCallback(async () => {
    if (!userId || latest === undefined) return;
    setDeclined({ userId, version: latest });
    await rememberObjectCaptureDecline(userId, latest).catch(() => {});
  }, [latest, userId]);
  const undecline = useCallback(async () => {
    if (!userId) return;
    setDeclined({ userId, version: null });
    await forgetObjectCaptureDecline(userId).catch(() => {});
    // An `off` from a slow or stale account read is read again.
    await queryClient.invalidateQueries({ queryKey: ['me'] }).catch(() => {});
  }, [userId]);
  return { state, text, userId, grant: objectCaptureGrantKnowledge(me.data, purpose), give, decline, undecline,
    blocked: objectCaptureConsentBlocked(me.data, !!text, purpose), grantable: me.data?.objectCaptureConsent?.grantable === true,
    request: userId && granted ? { userId, consentVersion: granted.textVersion, grantedAt: granted.grantedAt } : null };
}

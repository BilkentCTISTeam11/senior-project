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
/**
 * What is known about the grant. `unknown`: the account is not loaded, or its server sends no `objectCaptureConsent`
 * (older than this app). Frames are deleted only on a positive `none`, never on `unknown`.
 */
export type ObjectCaptureGrantKnowledge = 'unknown' | 'none' | ObjectCaptureGrant;
export function objectCaptureGrantKnowledge(me: ConsentMe | undefined): ObjectCaptureGrantKnowledge {
  if (!me?.objectCaptureConsent) return 'unknown';
  return currentObjectCaptureGrant(me) ?? 'none';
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
export function objectCaptureConsentState(me: ConsentMe | undefined, declinedVersion: number | null, hasText: boolean): Exclude<ObjectCaptureConsentState, 'loading'> {
  if (!me || !objectCaptureFeatureOn(me)) return 'off';
  if (currentObjectCaptureGrant(me) !== null) return 'granted';
  if (!hasText) return 'off';
  return declinedVersion === me.objectCaptureConsent.latest ? 'declined' : 'ask';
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
  queryClient.setQueryData<Me>(['me'], (me) => me && {
    ...me,
    consents: [...me.consents.filter((consent) => consent.type !== CONSENT_TYPE || consent.withdrawnAt !== null),
      { type: CONSENT_TYPE, grantedAt: granted.grantedAt, withdrawnAt: null, textVersion: granted.textVersion }],
    ...(me.objectCaptureConsent && 'scanFrames' in me.objectCaptureConsent ? { objectCaptureConsent: { ...me.objectCaptureConsent, scanFrames: 'CURRENT' as const } } : {}),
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
 */
export function useObjectCaptureConsent(): {
  state: ObjectCaptureConsentState;
  text: LegalText | null;
  userId: string | undefined;
  grant: ObjectCaptureGrantKnowledge;
  request: EvidenceRequest | null;
  give(): Promise<void>;
  decline(): Promise<void>;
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
  const state = ready ? objectCaptureConsentState(me.data, declined.version, !!text) : gaveUp ? 'off' : 'loading';
  const granted = state === 'granted' ? currentObjectCaptureGrant(me.data) : null;
  const give = useCallback(async () => { if (text) await grantObjectCaptureConsent(text); }, [text]);
  const decline = useCallback(async () => {
    if (!userId || latest === undefined) return;
    setDeclined({ userId, version: latest });
    await rememberObjectCaptureDecline(userId, latest).catch(() => {});
  }, [latest, userId]);
  return { state, text, userId, grant: objectCaptureGrantKnowledge(me.data), give, decline,
    request: userId && granted ? { userId, consentVersion: granted.textVersion, grantedAt: granted.grantedAt } : null };
}

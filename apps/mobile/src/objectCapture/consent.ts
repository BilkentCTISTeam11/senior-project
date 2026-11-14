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

/** The version of a grant the server accepts for an upload today (at least its required version), or null. */
export function currentObjectCaptureGrant(me: ConsentMe | undefined): number | null {
  const grant = activeObjectCaptureGrant(me);
  return grant && me?.objectCaptureConsent && grant.textVersion >= me.objectCaptureConsent.required ? grant.textVersion : null;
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

export async function grantObjectCaptureConsent(text: LegalText): Promise<void> {
  const userId = useSession.getState().principal?.id;
  await grantConsent(OBJECT_CAPTURE_CONSENT_ROUTE, text);
  if (userId) await forgetObjectCaptureDecline(userId).catch(() => {});
  await queryClient.invalidateQueries({ queryKey: ['me'] });
}
export async function withdrawObjectCaptureConsent(): Promise<void> {
  await withdrawConsent(OBJECT_CAPTURE_CONSENT_ROUTE);
  await queryClient.invalidateQueries({ queryKey: ['me'] });
}

/** The consent as the scan flow needs it. `request` is set only while frames may be selected and sent for this user. */
export function useObjectCaptureConsent(): {
  state: ObjectCaptureConsentState;
  text: LegalText | null;
  request: EvidenceRequest | null;
  grant(): Promise<void>;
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
  const text = latest === undefined ? null : legalText(CONSENT_TYPE, latest, i18n.language);
  const ready = !!userId && declined?.userId === userId && (!!me.data || me.isError);
  const state = ready ? objectCaptureConsentState(me.data, declined.version, !!text) : 'loading';
  const granted = state === 'granted' ? currentObjectCaptureGrant(me.data) : null;
  const grant = useCallback(async () => { if (text) await grantObjectCaptureConsent(text); }, [text]);
  const decline = useCallback(async () => {
    if (!userId || latest === undefined) return;
    setDeclined({ userId, version: latest });
    await rememberObjectCaptureDecline(userId, latest).catch(() => {});
  }, [latest, userId]);
  return { state, text, request: userId && granted !== null ? { userId, consentVersion: granted } : null, grant, decline };
}

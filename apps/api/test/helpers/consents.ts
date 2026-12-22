import { getLegalDocument } from '@keyif/legal';
import { DEFAULT_CONSENT_POLICY } from '../../src/users/consent';
import { bearer, type TestApp } from './app';

export type DetectorConsent = 'DETECTOR' | 'OBJECT_PHOTOS' | 'OBJECT_PHOTOS_GEN' | 'TRAINING';
export const ALL_PHOTO_CONSENTS: DetectorConsent[] = ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN'];

/** The grant body a client would send for the shipped (draft) text of `type`: its version, sha256 and locale. */
export function consentBody(type: DetectorConsent, version = 1, locale: 'tr' | 'en' = 'tr') {
  const doc = getLegalDocument(type, version, locale);
  if (!doc) throw new Error(`no ${type} v${version} ${locale} text in packages/legal`);
  return { textVersion: version, textSha256: doc.sha256, locale };
}

/** Grants through the real endpoint, in order (the account needs ROOM_DETECTOR first). */
export async function grantConsents(t: TestApp, token: string, types: DetectorConsent[] = ALL_PHOTO_CONSENTS): Promise<void> {
  for (const type of types) {
    await t.http().post(`/api/v1/users/me/consents/${type}`).set(bearer(token)).send(consentBody(type)).expect(200);
  }
}

export const OBJECT_CAPTURE_GRANT = '/api/v1/vendor/consents/object-capture/grant';
export const OBJECT_CAPTURE_WITHDRAW = '/api/v1/vendor/consents/object-capture/withdraw';

/** The OBJECT_CAPTURE text a client shows and grants: the policy's latest (version 2 since OC-10a part 2c, 3 since OC-28 §10). */
export const OBJECT_CAPTURE_LATEST = DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE;

/** OC-08 part 4: the grant body for the shipped (draft) OBJECT_CAPTURE text, as the phone sends it. */
export function objectCaptureBody(version = OBJECT_CAPTURE_LATEST, locale: 'tr' | 'en' = 'tr') {
  const doc = getLegalDocument('OBJECT_CAPTURE', version, locale);
  if (!doc) throw new Error(`no OBJECT_CAPTURE v${version} ${locale} text in packages/legal`);
  return { textVersion: version, textSha256: doc.sha256, locale, client: 'mobile' as const };
}

/** OC-08 part 4: the vendor user grants OBJECT_CAPTURE through the real route (the evidence upload needs it and never writes it). */
export async function grantObjectCapture(t: TestApp, token: string): Promise<void> {
  await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(token)).send(objectCaptureBody()).expect(200);
}

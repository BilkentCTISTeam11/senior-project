import { getLegalDocument } from '@keyif/legal';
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

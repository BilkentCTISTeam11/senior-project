import { getLegalDocument } from '@keyif/legal';

/**
 * OC-08d consent review: every OBJECT_CAPTURE use counts only a consent row whose version, locale and sha256 equal a text that
 * can be granted (`consentRowsMatching`). Fixtures that insert such a row directly (unit fakes, db checks) must therefore store
 * the sha256 of the shipped text of that version and locale, as a grant through the real route does. No app import here, so a
 * db check or a unit spec can use it without starting anything.
 */
export function objectCaptureTextSha(version: number, locale: 'tr' | 'en' = 'tr'): string {
  const doc = getLegalDocument('OBJECT_CAPTURE', version, locale);
  if (!doc) throw new Error(`no OBJECT_CAPTURE v${version} ${locale} text in packages/legal`);
  return doc.sha256;
}

/** A sha256 that is no shipped text's: stands for a grant of a draft whose wording changed at its release. */
export const DRAFT_ERA_SHA = 'd'.repeat(64);

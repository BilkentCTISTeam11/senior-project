import { LEGAL_BODIES, LEGAL_INDEX } from './documents.generated';
import type { LegalDocument, LegalDocumentEntry, LegalDocumentType } from './types';

export type { LegalDocument, LegalDocumentEntry, LegalDocumentType } from './types';
export { LEGAL_INDEX };

/** Every known version of a document in one locale, newest first. */
export function listLegalVersions(type: LegalDocumentType, locale: string): LegalDocumentEntry[] {
  return LEGAL_INDEX.filter((e) => e.type === type && e.locale === locale).sort(
    (a, b) => b.version - a.version,
  );
}

/** One document version with its Markdown, or null when that version or locale does not exist. */
export function getLegalDocument(
  type: LegalDocumentType,
  version: number,
  locale: string,
): LegalDocument | null {
  const entry = LEGAL_INDEX.find(
    (e) => e.type === type && e.version === version && e.locale === locale,
  );
  const markdown = LEGAL_BODIES[`${type}:v${version}:${locale}`];
  return entry && markdown !== undefined ? { ...entry, markdown } : null;
}

/** The newest version in a locale, or null when the locale has none. */
export function getCurrentLegalDocument(
  type: LegalDocumentType,
  locale: string,
): LegalDocument | null {
  const newest = listLegalVersions(type, locale)[0];
  return newest ? getLegalDocument(type, newest.version, locale) : null;
}

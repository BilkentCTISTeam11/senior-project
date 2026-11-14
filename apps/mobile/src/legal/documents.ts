import { getLegalDocument, type LegalDocumentType } from '@keyif/legal';

/**
 * OC-06 06b: one consent or notice text as the app shows it. `sha256` is the package index's hash of exactly this entry, so
 * a grant sends the hash of the text that was rendered; the app adds no hash library. `locale` is the entry's own locale,
 * which is `tr` when the wanted language has no document.
 */
export type LegalText = {
  type: LegalDocumentType;
  version: number;
  locale: 'tr' | 'en';
  sha256: string;
  markdown: string;
  /** A draft is not approved by the lawyer yet; production refuses its grant. */
  draft: boolean;
};

/** The text of one version in the app's language, falling back to Turkish. Null when this app build does not hold that version. */
export function legalText(type: LegalDocumentType, version: number, language: string): LegalText | null {
  const wanted = language.split(/[-_]/)[0] === 'en' ? 'en' : 'tr';
  const document = getLegalDocument(type, version, wanted) ?? (wanted === 'tr' ? null : getLegalDocument(type, version, 'tr'));
  if (!document || (document.locale !== 'tr' && document.locale !== 'en')) return null;
  return { type, version: document.version, locale: document.locale, sha256: document.sha256, markdown: document.markdown, draft: document.draft };
}

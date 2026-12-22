export type LegalDocumentType =
  | 'PRIVACY'
  | 'DETECTOR'
  | 'OBJECT_PHOTOS'
  | 'OBJECT_PHOTOS_GEN'
  | 'TRAINING'
  | 'OBJECT_CAPTURE'
  /** Terms of use (App Store 1.2): read at sign-up; not a consent type. */
  | 'TERMS'
  /** Published legal pages without a consent of their own (Ulas's Drive set, cleaned 2026-12-20). */
  | 'COMMUNITY'
  | 'AI'
  | 'LICENSES'
  | 'SELLER'
  | 'IMPRINT';

export interface LegalDocumentEntry {
  type: LegalDocumentType;
  version: number;
  locale: string;
  /** sha256 (hex) of the Markdown file's UTF-8 bytes. */
  sha256: string;
  /** ISO date the version took effect; null while it is still a draft awaiting lawyer approval. */
  effectiveAt: string | null;
  /** True while the text is a draft that the lawyer has not approved. The page shows a banner. */
  draft: boolean;
}

export interface LegalDocument extends LegalDocumentEntry {
  markdown: string;
}

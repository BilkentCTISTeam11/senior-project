/**
 * Reason categories an admin picks in the decision modal (A05, A07, A21…). The free-text note carries the
 * detail; the code makes decisions countable and filterable. Labels live in the web locales (admin.reasons.*).
 */
export const REASON_CODES = [
  // Vendor accounts
  'DOCUMENTS_MISSING',
  'DOCUMENTS_INVALID',
  'INFO_MISMATCH',
  'LOCATION_UNVERIFIED',
  'FRAUD_SUSPECTED',
  'CUSTOMER_COMPLAINTS',
  // Content (reviews, replies, products, 3D models)
  'MISLEADING',
  'SPAM',
  'ABUSIVE',
  'PERSONAL_DATA',
  'OFF_TOPIC',
  'COPYRIGHT',
  'QUALITY',
  // Either
  'POLICY_VIOLATION',
  'RESOLVED',
  'OTHER',
] as const;

export type ReasonCode = (typeof REASON_CODES)[number];

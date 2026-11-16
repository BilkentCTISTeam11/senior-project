/** OC-05: the settings of the private capture-evidence bucket, as parsed by the env schema. */
export interface EvidenceStorageEnv {
  S3_BUCKET: string;
  S3_ACCESS_KEY_ID: string;
  S3_EVIDENCE_BUCKET: string;
  S3_EVIDENCE_ACCESS_KEY_ID: string;
  S3_EVIDENCE_SECRET_ACCESS_KEY: string;
  S3_EVIDENCE_PROBE_URLS: string;
}

/** The extra public URL bases of S3_EVIDENCE_PROBE_URLS (comma-separated), trimmed, without a trailing slash. */
export function evidenceProbeUrlBases(raw: string): string[] {
  return raw.split(',').map((part) => part.trim().replace(/\/+$/, '')).filter(Boolean);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.search === '' && url.hash === '' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

const EVIDENCE_SETTINGS = ['S3_EVIDENCE_BUCKET', 'S3_EVIDENCE_ACCESS_KEY_ID', 'S3_EVIDENCE_SECRET_ACCESS_KEY'] as const;
/** S3 / R2 bucket naming: 3-63 lower-case letters, digits, dots and hyphens. */
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/**
 * Null when the evidence settings are coherent (all three empty = off, or all three set). Otherwise one line naming the
 * offending setting; it never contains a value. `reviewBucket` is the raw `S3_REVIEW_BUCKET` (read from process.env elsewhere).
 */
export function evidenceStorageError(env: EvidenceStorageEnv, reviewBucket: unknown): string | null {
  // Checked even while evidence is off: a typo here should not wait until the bucket is configured.
  if (!evidenceProbeUrlBases(env.S3_EVIDENCE_PROBE_URLS).every(isHttpUrl)) return 'S3_EVIDENCE_PROBE_URLS: every entry must be an http(s) URL without query, fragment or credentials';
  const set = EVIDENCE_SETTINGS.filter((name) => env[name] !== '');
  if (set.length === 0) return null;
  if (set.length !== EVIDENCE_SETTINGS.length) {
    const missing = EVIDENCE_SETTINGS.filter((name) => env[name] === '');
    return `${missing.join(', ')}: S3_EVIDENCE_BUCKET, S3_EVIDENCE_ACCESS_KEY_ID and S3_EVIDENCE_SECRET_ACCESS_KEY are given together or not at all`;
  }
  if (!BUCKET_NAME.test(env.S3_EVIDENCE_BUCKET)) return 'S3_EVIDENCE_BUCKET: not a valid bucket name';
  if (env.S3_EVIDENCE_BUCKET === env.S3_BUCKET) return 'S3_EVIDENCE_BUCKET: must differ from S3_BUCKET';
  const review = typeof reviewBucket === 'string' ? reviewBucket.trim() : '';
  if (review !== '' && env.S3_EVIDENCE_BUCKET === review) return 'S3_EVIDENCE_BUCKET: must differ from S3_REVIEW_BUCKET';
  if (env.S3_EVIDENCE_ACCESS_KEY_ID === env.S3_ACCESS_KEY_ID) return 'S3_EVIDENCE_ACCESS_KEY_ID: must differ from S3_ACCESS_KEY_ID (a key of its own)';
  return null;
}

/**
 * M9-1a §4: the optional private bucket (detector models now; user crops and generated GLBs in M9-1b). One rule set, shared
 * by the API's env validation (env.schema.ts), its config (AppConfigService.privateS3) and the register CLI
 * (src/scripts/detector-register.ts), which reads the raw process environment and never boots the API:
 *  - `S3_PRIVATE_BUCKET` unset (or empty) → the feature is off and nothing else is checked;
 *  - the bucket must be a valid S3 bucket name and differ from the public asset bucket `S3_BUCKET`;
 *  - `S3_PRIVATE_ACCESS_KEY_ID` and `S3_PRIVATE_SECRET_ACCESS_KEY` are set together or not at all;
 *  - `NODE_ENV=production`: the private token is required and its key id must differ from `S3_ACCESS_KEY_ID` (the same rule as
 *    the backup bucket, infra/docker-compose.prod.yml), so the asset token never reaches private objects;
 *  - elsewhere (dev, e2e) the private bucket falls back to the asset token.
 */

/** S3 / R2 bucket naming (lower-case letters, digits, dots and hyphens; 3–63 characters). */
export const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/** The raw settings these rules read; every value may be missing or empty. */
export interface PrivateStorageEnv {
  NODE_ENV?: string;
  S3_BUCKET?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  S3_PRIVATE_BUCKET?: string;
  S3_PRIVATE_ACCESS_KEY_ID?: string;
  S3_PRIVATE_SECRET_ACCESS_KEY?: string;
}

export interface PrivateStorageProblem {
  path: keyof PrivateStorageEnv;
  message: string;
}

/** Bucket and credentials of the private store; endpoint, region and path style are shared with the asset store. */
export interface PrivateBucketCredentials {
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Connection settings of PrivateStorageService. */
export interface PrivateS3Options extends PrivateBucketCredentials {
  endpoint: string;
  region: string;
  forcePathStyle: boolean;
  /** Production never creates the bucket; the owner provisions it (docs/ops/deploy-ai-server.md). */
  production: boolean;
}

const value = (raw: string | undefined): string | undefined => raw?.trim() || undefined;

export function privateStorageProblems(env: PrivateStorageEnv): PrivateStorageProblem[] {
  const bucket = value(env.S3_PRIVATE_BUCKET);
  if (!bucket) return [];
  const problems: PrivateStorageProblem[] = [];
  const keyId = value(env.S3_PRIVATE_ACCESS_KEY_ID);
  const secret = value(env.S3_PRIVATE_SECRET_ACCESS_KEY);
  if (!BUCKET_NAME.test(bucket)) {
    problems.push({ path: 'S3_PRIVATE_BUCKET', message: 'must be a bucket name (3-63 lower-case letters, digits, dots or hyphens)' });
  }
  if (bucket === value(env.S3_BUCKET)) {
    problems.push({ path: 'S3_PRIVATE_BUCKET', message: 'must not be the public asset bucket S3_BUCKET' });
  }
  if (Boolean(keyId) !== Boolean(secret)) {
    problems.push({ path: keyId ? 'S3_PRIVATE_SECRET_ACCESS_KEY' : 'S3_PRIVATE_ACCESS_KEY_ID', message: 'S3_PRIVATE_ACCESS_KEY_ID and S3_PRIVATE_SECRET_ACCESS_KEY are set together' });
  }
  if (env.NODE_ENV === 'production') {
    if (!keyId || !secret) {
      problems.push({ path: 'S3_PRIVATE_ACCESS_KEY_ID', message: 'the private bucket needs its own token in production' });
    } else if (keyId === value(env.S3_ACCESS_KEY_ID)) {
      problems.push({ path: 'S3_PRIVATE_ACCESS_KEY_ID', message: 'must not be the asset token S3_ACCESS_KEY_ID in production' });
    }
  } else if ((!keyId || !secret) && !(value(env.S3_ACCESS_KEY_ID) && value(env.S3_SECRET_ACCESS_KEY))) {
    problems.push({ path: 'S3_PRIVATE_ACCESS_KEY_ID', message: 'no private token and no asset token to fall back to' });
  }
  return problems;
}

/** null = the feature is off. Throws when the settings break a rule (callers validate first; this is the backstop). */
export function privateBucketCredentials(env: PrivateStorageEnv): PrivateBucketCredentials | null {
  const bucket = value(env.S3_PRIVATE_BUCKET);
  if (!bucket) return null;
  const problems = privateStorageProblems(env);
  if (problems.length) throw new Error(problems.map((p) => `${p.path}: ${p.message}`).join('; '));
  const keyId = value(env.S3_PRIVATE_ACCESS_KEY_ID);
  const secret = value(env.S3_PRIVATE_SECRET_ACCESS_KEY);
  return keyId && secret
    ? { bucket, accessKeyId: keyId, secretAccessKey: secret }
    : { bucket, accessKeyId: value(env.S3_ACCESS_KEY_ID)!, secretAccessKey: value(env.S3_SECRET_ACCESS_KEY)! };
}

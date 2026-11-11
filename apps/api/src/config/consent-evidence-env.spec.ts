import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.schema';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'r'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  ASSET_PUBLIC_URL: 'http://localhost:9000/b',
};

describe('CONSENT_EVIDENCE_HMAC_KEY (M9-3D)', () => {
  it('is optional outside production (a fixed dev key is used)', () => {
    expect(validateEnv({ ...base, NODE_ENV: 'development' }).CONSENT_EVIDENCE_HMAC_KEY).toBeUndefined();
    expect(validateEnv({ ...base, NODE_ENV: 'test', CONSENT_EVIDENCE_HMAC_KEY: '' }).CONSENT_EVIDENCE_HMAC_KEY).toBeUndefined();
  });

  it('is required in production and never falls back to another secret', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/CONSENT_EVIDENCE_HMAC_KEY/);
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'short' })).toThrow(/CONSENT_EVIDENCE_HMAC_KEY/);
    expect(validateEnv({ ...base, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32) }).CONSENT_EVIDENCE_HMAC_KEY).toBe('c'.repeat(32));
  });

  it('refuses a previous key equal to the current one', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32), CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS: 'c'.repeat(32) })).toThrow(/PREVIOUS/);
    expect(validateEnv({ ...base, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32), CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS: 'p'.repeat(32) }).CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS).toBe('p'.repeat(32));
  });
});

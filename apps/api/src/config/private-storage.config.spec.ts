import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { AppConfigService } from './app-config.service';
import { validateEnv, type Env } from './env.schema';
import { privateBucketCredentials, privateStorageProblems } from './private-storage.config';

/** M9-1a §4 / §10: the optional private bucket and its token rules. */
const BASE = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/x',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'assets',
  S3_ACCESS_KEY_ID: 'asset-key',
  S3_SECRET_ACCESS_KEY: 'asset-secret',
  ASSET_PUBLIC_URL: 'http://localhost:9000/assets',
};
const PROD = { ...BASE, NODE_ENV: 'production' };
const config = (raw: Record<string, unknown>) => new AppConfigService(new ConfigService<Env, true>(validateEnv(raw)));

describe('private bucket env (M9-1a §4)', () => {
  it('an unset or empty bucket leaves the feature off without failing startup, in every environment', () => {
    for (const env of [BASE, PROD, { ...BASE, S3_PRIVATE_BUCKET: '' }, { ...PROD, S3_PRIVATE_BUCKET: '  ' }]) {
      expect(config(env).privateS3).toBeNull();
    }
    // Keys without a bucket are inert.
    expect(config({ ...PROD, S3_PRIVATE_ACCESS_KEY_ID: 'x', S3_PRIVATE_SECRET_ACCESS_KEY: 'y' }).privateS3).toBeNull();
  });

  it('refuses the asset bucket and a malformed bucket name', () => {
    expect(() => validateEnv({ ...BASE, S3_PRIVATE_BUCKET: 'assets' })).toThrow(/S3_PRIVATE_BUCKET: must not be the public asset bucket/);
    expect(() => validateEnv({ ...BASE, S3_PRIVATE_BUCKET: 'Private_Bucket' })).toThrow(/S3_PRIVATE_BUCKET: must be a bucket name/);
  });

  it('dev and e2e fall back to the asset token; an own token is used when given', () => {
    expect(config({ ...BASE, S3_PRIVATE_BUCKET: 'keyif-m9-e2e-private' }).privateS3).toEqual({
      bucket: 'keyif-m9-e2e-private',
      accessKeyId: 'asset-key',
      secretAccessKey: 'asset-secret',
      endpoint: 'http://localhost:9000',
      region: 'auto',
      forcePathStyle: true,
      production: false,
    });
    expect(config({ ...BASE, NODE_ENV: 'test', S3_PRIVATE_BUCKET: 'p-1', S3_PRIVATE_ACCESS_KEY_ID: 'pk', S3_PRIVATE_SECRET_ACCESS_KEY: 'ps' }).privateS3).toMatchObject({
      accessKeyId: 'pk',
      secretAccessKey: 'ps',
    });
  });

  it('the private key id and secret are set together', () => {
    expect(() => validateEnv({ ...BASE, S3_PRIVATE_BUCKET: 'p-1', S3_PRIVATE_ACCESS_KEY_ID: 'pk' })).toThrow(/S3_PRIVATE_SECRET_ACCESS_KEY: .*set together/);
    expect(() => validateEnv({ ...BASE, S3_PRIVATE_BUCKET: 'p-1', S3_PRIVATE_SECRET_ACCESS_KEY: 'ps' })).toThrow(/S3_PRIVATE_ACCESS_KEY_ID: .*set together/);
  });

  it('production requires the private token and refuses the asset token', () => {
    expect(() => validateEnv({ ...PROD, S3_PRIVATE_BUCKET: 'renoda-private' })).toThrow(/S3_PRIVATE_ACCESS_KEY_ID: the private bucket needs its own token in production/);
    expect(() =>
      validateEnv({ ...PROD, S3_PRIVATE_BUCKET: 'renoda-private', S3_PRIVATE_ACCESS_KEY_ID: 'asset-key', S3_PRIVATE_SECRET_ACCESS_KEY: 'other' }),
    ).toThrow(/must not be the asset token S3_ACCESS_KEY_ID in production/);
    expect(config({ ...PROD, S3_PRIVATE_BUCKET: 'renoda-private', S3_PRIVATE_ACCESS_KEY_ID: 'pk', S3_PRIVATE_SECRET_ACCESS_KEY: 'ps' }).privateS3).toMatchObject({
      bucket: 'renoda-private',
      accessKeyId: 'pk',
      secretAccessKey: 'ps',
      production: true,
    });
  });

  it('the raw-environment helpers the register CLI uses apply the same rules', () => {
    expect(privateStorageProblems({ NODE_ENV: 'production', S3_PRIVATE_BUCKET: 'renoda-private' }).map((p) => p.path)).toEqual(['S3_PRIVATE_ACCESS_KEY_ID']);
    // Outside production, with neither an own nor an asset token there is nothing to fall back to.
    expect(privateStorageProblems({ S3_PRIVATE_BUCKET: 'p-1' })[0]?.message).toMatch(/no private token and no asset token/);
    expect(() => privateBucketCredentials({ S3_PRIVATE_BUCKET: 'p-1', S3_BUCKET: 'p-1', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' })).toThrow(/public asset bucket/);
    expect(privateBucketCredentials({})).toBeNull();
  });
});

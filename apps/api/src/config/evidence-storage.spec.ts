import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { AppConfigService } from './app-config.service';
import { type Env, validateEnv } from './env.schema';

const base = {
  DATABASE_URL: 'postgresql://x@localhost/x', JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'keyif-assets', S3_ACCESS_KEY_ID: 'main-key', S3_SECRET_ACCESS_KEY: 'main-secret',
  ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-assets',
};
const evidence = { S3_EVIDENCE_BUCKET: 'keyif-evidence', S3_EVIDENCE_ACCESS_KEY_ID: 'evidence-key', S3_EVIDENCE_SECRET_ACCESS_KEY: 'evidence-secret-value' };
const facade = (env: Env) => new AppConfigService({ get: (key: keyof Env) => env[key] } as unknown as ConfigService<Env, true>);
const refusal = (raw: Record<string, unknown>) => {
  try { validateEnv(raw); } catch (error) { return (error as Error).message; }
  throw new Error('expected a refusal');
};

describe('OC-05 evidence storage settings', () => {
  it('unset (or empty) means off', () => {
    expect(facade(validateEnv(base)).evidenceStorage).toBeNull();
    expect(facade(validateEnv({ ...base, S3_EVIDENCE_BUCKET: '', S3_EVIDENCE_ACCESS_KEY_ID: ' ', S3_EVIDENCE_SECRET_ACCESS_KEY: '' })).evidenceStorage).toBeNull();
  });

  it('all three set: the evidence bucket and its own key pair, with the shared endpoint and region, never the main key', () => {
    const settings = facade(validateEnv({ ...base, ...evidence })).evidenceStorage;
    expect(settings).toEqual({
      endpoint: 'http://localhost:9000', region: 'auto', forcePathStyle: true, bucket: 'keyif-evidence',
      accessKeyId: 'evidence-key', secretAccessKey: 'evidence-secret-value', publicUrl: 'http://localhost:9000/keyif-assets', probeUrlBases: [],
    });
    expect(JSON.stringify(settings)).not.toContain('main-');
  });

  it.each(Object.keys(evidence))('refuses a partial set (only %s missing), naming settings and never a value', (missing) => {
    const message = refusal({ ...base, ...evidence, [missing]: '' });
    expect(message).toContain(missing);
    expect(message).toContain('together or not at all');
    for (const value of [...Object.values(evidence), 'main-key', 'main-secret']) expect(message).not.toContain(value);
  });

  it('refuses one setting alone', () => {
    expect(refusal({ ...base, S3_EVIDENCE_BUCKET: 'keyif-evidence' })).toContain('together or not at all');
  });

  it('the bucket must differ from S3_BUCKET and S3_REVIEW_BUCKET', () => {
    expect(refusal({ ...base, ...evidence, S3_EVIDENCE_BUCKET: 'keyif-assets' })).toContain('S3_EVIDENCE_BUCKET: must differ from S3_BUCKET');
    expect(refusal({ ...base, ...evidence, S3_REVIEW_BUCKET: 'keyif-evidence' })).toContain('must differ from S3_REVIEW_BUCKET');
    expect(validateEnv({ ...base, ...evidence, S3_REVIEW_BUCKET: 'keyif-review' }).S3_EVIDENCE_BUCKET).toBe('keyif-evidence');
  });

  it('the key must differ from the main key', () => {
    const message = refusal({ ...base, ...evidence, S3_EVIDENCE_ACCESS_KEY_ID: 'main-key' });
    expect(message).toContain('S3_EVIDENCE_ACCESS_KEY_ID: must differ from S3_ACCESS_KEY_ID');
    expect(message).not.toContain('main-key');
  });

  it('refuses a name that is not a bucket name (e.g. a URL)', () => {
    const message = refusal({ ...base, ...evidence, S3_EVIDENCE_BUCKET: 'https://cdn.example/x' });
    expect(message).toContain('S3_EVIDENCE_BUCKET: not a valid bucket name');
    expect(message).not.toContain('cdn.example');
  });

  it('S3_EVIDENCE_PROBE_URLS: comma-separated http(s) bases, trimmed, trailing slash dropped', () => {
    const settings = facade(validateEnv({ ...base, ...evidence, S3_EVIDENCE_PROBE_URLS: ' https://pub-abc.r2.dev/ , https://photos.example/x ' })).evidenceStorage;
    expect(settings?.probeUrlBases).toEqual(['https://pub-abc.r2.dev', 'https://photos.example/x']);
  });

  it.each(['not a url', 'ftp://files.example', 'https://u:p@pub.r2.dev', 'https://pub.r2.dev/?a=1', 'https://ok.example,javascript:alert(1)'])('S3_EVIDENCE_PROBE_URLS refuses %s, naming the setting only', (value) => {
    const message = refusal({ ...base, ...evidence, S3_EVIDENCE_PROBE_URLS: value });
    expect(message).toContain('S3_EVIDENCE_PROBE_URLS');
    expect(message).not.toContain(value);
  });
});

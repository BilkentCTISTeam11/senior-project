import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.schema';

/** GENEL-13: a copy of infra/.env.production.example with only its `<...>` places filled in is a configuration the API starts with. */
describe('infra/.env.production.example', () => {
  const entries = readFileSync(join(__dirname, '../../../../infra/.env.production.example'), 'utf8')
    .matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm);
  const filled = Object.fromEntries(
    Array.from(entries, ([, key = '', value = '']) => {
      if (key === 'MAIL_FROM') return [key, value]; // `Name <address>` is not a place to fill in
      if (/^<.*>$/.test(value)) return [key, key.endsWith('_USD') ? '100' : `${key}-${'x'.repeat(32)}`];
      return [key, value.replace(/<[^>]*>/g, 'filled')];
    }),
  );

  it('passes the start-up check once the <...> places are filled in', () => {
    expect(() => validateEnv(filled)).not.toThrow();
    expect(validateEnv(filled).NODE_ENV).toBe('production');
  });

  it('names a private review bucket of its own, so scan repair previews are not skipped in silence', () => {
    const env = validateEnv(filled);
    expect(env.S3_REVIEW_BUCKET).toBeTruthy();
    expect([env.S3_BUCKET, env.S3_PRIVATE_BUCKET, env.S3_EVIDENCE_BUCKET]).not.toContain(env.S3_REVIEW_BUCKET);
  });
});

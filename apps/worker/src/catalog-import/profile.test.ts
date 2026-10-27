import { describe, expect, it } from 'vitest';
import { resolveProfile } from './profile.js';
import { run, cliFailure } from './cli.js';
const env = {
  DATABASE_URL: 'postgres://test:test@127.0.0.1:5432/keyif_catalog_e2e',
  S3_BUCKET: 'keyif-catalog',
  ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
};
describe('CV2-05b profile fail-closed guards', () => {
  it('accepts the exact local e2e target without loading ambient dotenv', () => {
    expect(resolveProfile(env, 'e2e')).toMatchObject({
      database: 'keyif_catalog_e2e',
      port: 5432,
      bucket: 'keyif-catalog',
    });
  });
  it.each(['keyif_mobile', 'keyif_mobile_e2e', 'keyif_editor', 'keyif_catalog', 'keyif'])(
    'refuses %s under e2e',
    (name) => {
      expect(() =>
        resolveProfile(
          { ...env, DATABASE_URL: env.DATABASE_URL.replace('keyif_catalog_e2e', name) },
          'e2e',
        ),
      ).toThrow('unexpected_target');
    },
  );
  it.each(['?host=remote', '?schema=private', '?options=-csearch_path%3Dprivate', '#fragment'])(
    'refuses connection override %s',
    (suffix) => {
      expect(() =>
        resolveProfile({ ...env, DATABASE_URL: env.DATABASE_URL + suffix }, 'e2e'),
      ).toThrow('unexpected_target');
    },
  );
  it.each([
    'postgres://test:test@remote:5432/keyif_catalog_e2e',
    'postgres://test:test@localhost:5433/keyif_catalog_e2e',
    'http://localhost/keyif_catalog_e2e',
  ])('refuses alternate connection %s', (url) => {
    expect(() => resolveProfile({ ...env, DATABASE_URL: url }, 'e2e')).toThrow('unexpected_target');
  });
  it('refuses live from laptop even with matching acknowledgement', () => {
    expect(() =>
      resolveProfile(
        {
          ...env,
          DATABASE_URL: 'postgres://test:test@localhost/keyif',
          S3_BUCKET: 'renoda-demo',
          ASSET_PUBLIC_URL: 'https://assets.renoda.app',
          CATALOG_IMPORT_LIVE: '1',
        },
        'live',
        { ack: 'a'.repeat(12), planSha: 'a'.repeat(64) },
      ),
    ).toThrow('unexpected_target');
  });
  it('accepts live configuration only for compose postgres and exact public base/ack (no connection made)', () => {
    const live = {
      ...env,
      DATABASE_URL: 'postgres://test:test@postgres/keyif',
      S3_BUCKET: 'renoda-demo',
      ASSET_PUBLIC_URL: 'https://assets.renoda.app',
      CATALOG_IMPORT_LIVE: '1',
    };
    expect(
      resolveProfile(live, 'live', { ack: 'a'.repeat(12), planSha: 'a'.repeat(64) }).database,
    ).toBe('keyif');
    expect(() =>
      resolveProfile({ ...live, S3_BUCKET: 'wrong' }, 'live', {
        ack: 'a'.repeat(12),
        planSha: 'a'.repeat(64),
      }),
    ).toThrow();
    expect(() =>
      resolveProfile({ ...live, ASSET_PUBLIC_URL: 'https://example.test' }, 'live', {
        ack: 'a'.repeat(12),
        planSha: 'a'.repeat(64),
      }),
    ).toThrow();
    expect(() =>
      resolveProfile(live, 'live', { ack: 'b'.repeat(12), planSha: 'a'.repeat(64) }),
    ).toThrow();
  });
  it('live read-only modes need no acknowledgement; mutating modes still do (m2)', () => {
    const live = {
      ...env,
      DATABASE_URL: 'postgres://test:test@postgres/keyif',
      S3_BUCKET: 'renoda-demo',
      ASSET_PUBLIC_URL: 'https://assets.renoda.app',
      CATALOG_IMPORT_LIVE: '1',
    };
    expect(resolveProfile(live, 'live', { mutating: false }).database).toBe('keyif');
    expect(() => resolveProfile(live, 'live')).toThrow('unexpected_target');
    expect(() => resolveProfile(live, 'live', { mutating: true })).toThrow('unexpected_target');
    // Everything else is still enforced for read-only: host, bucket, public URL, live switch.
    expect(() =>
      resolveProfile({ ...live, CATALOG_IMPORT_LIVE: '0' }, 'live', { mutating: false }),
    ).toThrow('unexpected_target');
    expect(() =>
      resolveProfile({ ...live, DATABASE_URL: 'postgres://t:t@localhost/keyif' }, 'live', {
        mutating: false,
      }),
    ).toThrow('unexpected_target');
  });
  it('CLI apply has no unavailable-public-verifier bypass and never opens a connection', async () => {
    await expect(run(['apply', '--profile', 'e2e', '--yes'], env)).rejects.toThrow(
      'public_object_preflight_unavailable',
    );
  });
  it('unknown and duplicate arguments refuse before connection', async () => {
    await expect(run(['snapshot', '--profile', 'e2e', '--profile', 'live'], env)).rejects.toThrow(
      'invalid_arguments',
    );
    await expect(run(['unknown'], env)).rejects.toThrow('invalid_mode');
  });
});

it('CLI maps safe failure codes without leaking connection or SQL text', () => {
  expect(cliFailure(new Error('unexpected_target'))).toEqual({
    code: 'unexpected_target',
    exitCode: 5,
  });
  expect(cliFailure(new Error('plan_stale'))).toEqual({ code: 'plan_stale', exitCode: 4 });
  expect(cliFailure(new Error('postgres://secret'))).toEqual({
    code: 'catalog_import_failed',
    exitCode: 2,
  });
});

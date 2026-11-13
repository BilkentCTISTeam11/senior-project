import { describe, expect, it } from 'vitest';
import {
  assertRehearsalInvocation,
  isLiveClass,
  REHEARSAL_MODES,
  resolveM9CatalogTarget,
  resolveProfile,
  type ImportProfile,
} from './profile.js';
import { assertPurgePreconditions } from './rollback.js';
import { publicVerifier } from './public-http.js';
import { connectStore } from './target.js';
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
  it('CLI apply is wired through stage/bundle inputs: no inputs, no connection (05b-3)', async () => {
    // The 05b-2 `public_object_preflight_unavailable` stop is gone; apply now needs its inputs first.
    await expect(run(['apply', '--profile', 'e2e', '--yes'], env)).rejects.toThrow(
      'scratch_required',
    );
    await expect(
      run(['apply', '--profile', 'e2e', '--yes', '--scratch', 'relative/dir'], env),
    ).rejects.toThrow('scratch_required');
  });
  it('local-seed refuses everything but local-catalog for the embedded (real) metadata', async () => {
    await expect(run(['local-seed', '--profile', 'e2e'], env)).rejects.toThrow('unexpected_target');
    await expect(run(['local-seed', '--profile', 'live'], env)).rejects.toThrow(
      'unexpected_target',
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

it('CLI keeps 05b-3 codes (with their model id) and still scrubs anything that is not a stable code', () => {
  for (const code of [
    'bundle_hash_mismatch',
    'facts_mismatch:B07ABC:primary.triangles',
    'mobile_derivation_failed:washer-front-white:mobile_origin',
    'object_exists_different',
    'mirror_http_status:404',
    'seed_metadata_unavailable',
    'unexpected_store',
  ])
    expect(cliFailure(new Error(code)).code).toBe(code);
  expect(cliFailure(new Error('unexpected_store')).exitCode).toBe(5);
  for (const leak of [
    'postgres:secret',
    'bundle_x /home/user/secret',
    'object_put_failed\nSecretAccessKey=abc',
    'ENOENT: no such file or directory',
    'something_else_entirely',
  ])
    expect(cliFailure(new Error(leak)).code).toBe('catalog_import_failed');
});

// ---- CV2-05f3 (B1, spec 4.11): the live-class predicate, the `live-rehearsal` profile, its mode/flag allowlist --------------------------------------------

describe('isLiveClass and the live-rehearsal profile', () => {
  const rehearsal = {
    DATABASE_URL: 'postgres://test:test@postgres:5432/keyif_restore_rehearsal',
    S3_BUCKET: 'renoda-demo',
    ASSET_PUBLIC_URL: 'https://assets.renoda.app',
    CATALOG_IMPORT_REHEARSAL: '1',
  };
  const ack = { ack: 'a'.repeat(12), planSha: 'a'.repeat(64) };

  it('is the one predicate: live and live-rehearsal only', () => {
    expect((['e2e', 'local-catalog', 'live', 'live-rehearsal'] as const).map(isLiveClass)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(isLiveClass('keyif')).toBe(false);
  });

  it('accepts exactly the restored copy on compose postgres with the rehearsal switch and the ack rule of live', () => {
    expect(resolveProfile(rehearsal, 'live-rehearsal', ack)).toMatchObject({
      profile: 'live-rehearsal',
      database: 'keyif_restore_rehearsal',
      bucket: 'renoda-demo',
      publicUrl: 'https://assets.renoda.app',
    });
    expect(resolveProfile(rehearsal, 'live-rehearsal', { mutating: false }).database).toBe(
      'keyif_restore_rehearsal',
    );
    // the ack rule is the live one
    expect(() => resolveProfile(rehearsal, 'live-rehearsal')).toThrow('unexpected_target');
    expect(() =>
      resolveProfile(rehearsal, 'live-rehearsal', { ack: 'b'.repeat(12), planSha: 'a'.repeat(64) }),
    ).toThrow('unexpected_target');
  });

  it.each([
    ['CATALOG_IMPORT_LIVE set next to the rehearsal switch', { CATALOG_IMPORT_LIVE: '1' }],
    ['CATALOG_IMPORT_LIVE alone', { CATALOG_IMPORT_LIVE: '1', CATALOG_IMPORT_REHEARSAL: '' }],
    ['no rehearsal switch', { CATALOG_IMPORT_REHEARSAL: '' }],
    ['a rehearsal switch of 0', { CATALOG_IMPORT_REHEARSAL: '0' }],
    ['the live database', { DATABASE_URL: 'postgres://t:t@postgres:5432/keyif' }],
    ['any other database', { DATABASE_URL: 'postgres://t:t@postgres:5432/keyif_catalog' }],
    [
      'loopback instead of postgres',
      { DATABASE_URL: 'postgres://t:t@localhost:5432/keyif_restore_rehearsal' },
    ],
    ['another bucket', { S3_BUCKET: 'keyif-catalog' }],
    ['another public URL', { ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog' }],
    ['a query override', { DATABASE_URL: `${rehearsal.DATABASE_URL}?schema=private` }],
  ])('refuses %s', (_name, over) => {
    expect(() => resolveProfile({ ...rehearsal, ...over }, 'live-rehearsal', ack)).toThrow(
      'unexpected_target',
    );
  });

  it('keeps the two switches apart: live refuses the rehearsal switch, and the rehearsal URL is no live URL', () => {
    const live = {
      DATABASE_URL: 'postgres://test:test@postgres:5432/keyif',
      S3_BUCKET: 'renoda-demo',
      ASSET_PUBLIC_URL: 'https://assets.renoda.app',
      CATALOG_IMPORT_LIVE: '1',
    };
    expect(resolveProfile(live, 'live', ack).database).toBe('keyif');
    expect(() => resolveProfile({ ...live, CATALOG_IMPORT_REHEARSAL: '1' }, 'live', ack)).toThrow(
      'unexpected_target',
    );
    expect(() =>
      resolveProfile({ ...live, DATABASE_URL: rehearsal.DATABASE_URL }, 'live', ack),
    ).toThrow('unexpected_target');
  });

  // The guard sites of fact 18, for the four profiles.
  const r2 = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com';
  const store = (profile: ImportProfile, endpoint: string, bucket: string) =>
    connectStore({ profile, bucket } as never, {
      S3_ENDPOINT: endpoint,
      S3_BUCKET: bucket,
      S3_ACCESS_KEY_ID: 'k',
      S3_SECRET_ACCESS_KEY: 's',
    });
  it('target.ts: the live-class profiles need the https R2 endpoint, the local ones a loopback endpoint', () => {
    for (const profile of ['live', 'live-rehearsal'] as const) {
      expect(() => store(profile, r2, 'renoda-demo')).not.toThrow();
      expect(() => store(profile, 'http://127.0.0.1:9000', 'renoda-demo')).toThrow(
        'unexpected_store',
      );
      expect(() => store(profile, r2.replace('https', 'http'), 'renoda-demo')).toThrow(
        'unexpected_store',
      );
    }
    for (const profile of ['e2e', 'local-catalog'] as const) {
      expect(() => store(profile, 'http://127.0.0.1:9000', 'keyif-catalog')).not.toThrow();
      expect(() => store(profile, r2, 'keyif-catalog')).toThrow('unexpected_store');
    }
  });

  it('rollback.ts: --purge-objects is refused for both live-class profiles (before the database is asked)', async () => {
    for (const profile of ['live', 'live-rehearsal'] as const)
      await expect(
        assertPurgePreconditions(
          undefined as never,
          { bucket: 'renoda-demo' } as never,
          { profile, bucket: 'renoda-demo' } as never,
          'b',
          [],
        ),
      ).rejects.toThrow('purge_local_only');
  });

  it('public-http.ts: the public verifier of both live-class profiles is the R2 HEAD (no loopback host)', async () => {
    const head = { url: 'http://127.0.0.1:1/x', key: 'x', bytes: 1 };
    for (const profile of ['live', 'live-rehearsal'] as const)
      await expect(publicVerifier(profile)(head)).rejects.toThrow('http_host_not_allowed');
    const noWait = { sleep: async () => {} };
    await expect(publicVerifier('e2e', false, noWait)(head)).rejects.not.toThrow(
      'http_host_not_allowed',
    );
  });

  it('the mode and flag allowlist: plan, report, apply, rollback, deactivate, reactivate and snapshot with --kind bulk or attach', () => {
    expect([...REHEARSAL_MODES]).toEqual([
      'plan',
      'report',
      'apply',
      'rollback',
      'deactivate',
      'reactivate',
      'snapshot',
      'revert',
    ]);
    for (const mode of REHEARSAL_MODES.filter((m) => m !== 'revert'))
      for (const kind of ['bulk', 'attach'])
        expect(() =>
          assertRehearsalInvocation('live-rehearsal', mode, kind, [
            '--profile',
            '--scratch',
            '--yes',
          ]),
        ).not.toThrow();
    for (const mode of [
      'upload',
      'probe',
      'local-seed',
      'generate',
      'stage',
      'verify',
      'cleanup-demo-objects',
    ])
      expect(() => assertRehearsalInvocation('live-rehearsal', mode, 'bulk', [])).toThrow(
        'unexpected_target',
      );
    for (const kind of ['seed', 'other'])
      expect(() => assertRehearsalInvocation('live-rehearsal', 'plan', kind, [])).toThrow(
        'unexpected_target',
      );
    for (const flag of ['--purge-objects', '--assets', '--metadata'])
      expect(() => assertRehearsalInvocation('live-rehearsal', 'rollback', 'bulk', [flag])).toThrow(
        'unexpected_target',
      );
    // other profiles are not restricted by it
    expect(() => assertRehearsalInvocation('live', 'upload', 'seed', ['--metadata'])).not.toThrow();
    expect(() => assertRehearsalInvocation(undefined, 'stage', 'seed', [])).not.toThrow();
  });

  it('CV2-17: slug-refold plan, apply and revert are allowed on live-rehearsal, pinned to the restored copy', async () => {
    for (const mode of ['plan', 'apply', 'revert'])
      expect(() =>
        assertRehearsalInvocation('live-rehearsal', mode, 'slug-refold', [
          '--profile',
          '--scope',
          '--yes',
        ]),
      ).not.toThrow();
    for (const mode of ['upload', 'snapshot-x', 'local-seed'])
      expect(() => assertRehearsalInvocation('live-rehearsal', mode, 'slug-refold', [])).toThrow(
        'unexpected_target',
      );
    // the CLI keeps `revert` to the slug-refold kind under live-rehearsal too
    await expect(
      run(['revert', '--kind', 'bulk', '--profile', 'live-rehearsal'], { ...rehearsal }),
    ).rejects.toThrow('invalid_arguments');
    const e = { ...rehearsal };
    const base = ['--kind', 'slug-refold', '--profile', 'live-rehearsal'];
    // never the live database: a rehearsal invocation whose URL names `keyif` is refused before any connection, in every mode
    const live = { ...e, DATABASE_URL: 'postgres://t:t@postgres:5432/keyif' };
    const ROWS = 'b'.repeat(64);
    const RUN = '33333333-3333-3333-3333-333333333333';
    for (const argv of [
      ['plan', ...base, '--scope', 'importer'],
      [
        'apply',
        ...base,
        '--scope',
        'importer',
        '--plan-sha256',
        'a'.repeat(64),
        '--ack',
        'a'.repeat(12),
        '--yes',
      ],
      [
        'revert',
        ...base,
        '--run',
        RUN,
        '--rows-sha256',
        ROWS,
        '--ack',
        `${RUN}:${ROWS.slice(0, 12)}`,
        '--yes',
      ],
    ])
      await expect(run(argv, live), argv[0]).rejects.toThrow('unexpected_target');
    // CATALOG_IMPORT_LIVE next to the rehearsal switch, and the ack gating of live, still refuse
    await expect(
      run(['plan', ...base, '--scope', 'importer'], { ...e, CATALOG_IMPORT_LIVE: '1' }),
    ).rejects.toThrow('unexpected_target');
    await expect(
      run(
        [
          'apply',
          ...base,
          '--scope',
          'importer',
          '--plan-sha256',
          'a'.repeat(64),
          '--ack',
          'b'.repeat(12),
          '--yes',
        ],
        e,
      ),
    ).rejects.toThrow('unexpected_target');
    await expect(
      run(
        [
          'revert',
          ...base,
          '--run',
          RUN,
          '--rows-sha256',
          ROWS,
          '--ack',
          `${RUN}:${'c'.repeat(12)}`,
          '--yes',
        ],
        e,
      ),
    ).rejects.toThrow('refold_ack_mismatch');
    // the rehearsal profile resolves to the restored copy only
    expect(resolveProfile(e, 'live-rehearsal', { mutating: false }).database).toBe(
      'keyif_restore_rehearsal',
    );
  });

  it('the CLI applies the allowlist before it reads any input or opens any connection', async () => {
    const e = { ...rehearsal };
    const base = ['--profile', 'live-rehearsal'];
    for (const argv of [
      ['upload', '--kind', 'bulk', ...base, '--scratch', '/nonexistent'],
      ['stage', '--kind', 'bulk', ...base, '--scratch', '/nonexistent'],
      ['plan', ...base, '--scratch', '/nonexistent'],
      ['plan', '--kind', 'seed', ...base, '--scratch', '/nonexistent'],
      [
        'rollback',
        '--kind',
        'bulk',
        ...base,
        '--purge-objects',
        '--batch',
        'x',
        '--plan-sha256',
        'a'.repeat(64),
      ],
      ['plan', '--kind', 'bulk', ...base, '--metadata', 'embedded'],
      ['local-seed', '--kind', 'bulk', ...base, '--assets', 'remote'],
      ['probe', '--kind', 'attach', ...base, '--yes'],
      ['cleanup-demo-objects', '--kind', 'bulk', ...base],
    ])
      await expect(run(argv, e), argv.join(' ')).rejects.toThrow('unexpected_target');
    // a rehearsal run with CATALOG_IMPORT_LIVE set, or against the live database, is refused by the profile (no connection made)
    await expect(
      run(['snapshot', '--kind', 'bulk', ...base], { ...e, CATALOG_IMPORT_LIVE: '1' }),
    ).rejects.toThrow('unexpected_target');
    await expect(
      run(['snapshot', '--kind', 'bulk', ...base], {
        ...e,
        DATABASE_URL: 'postgres://t:t@postgres:5432/keyif',
      }),
    ).rejects.toThrow('unexpected_target');
  });

  it('the bulk codes pass the failure filter and keep their exit codes', () => {
    for (const code of [
      'bulk_halted',
      'canary_required',
      'canary_unacknowledged',
      'canary_too_large',
      'slug_duplicate_in_plan',
      'asset_revision_sha_mismatch',
      'chunk_products_invalid',
      'plan_stage_unbound',
      'stage_image_format_mismatch',
      'bulk_roles_mismatch',
      'anchor_not_admitted',
    ])
      expect(cliFailure(new Error(code)).code).toBe(code);
  });
});

describe('M9-1b m9-catalog target', () => {
  it('builds the URL itself, ignoring DATABASE_URL, for the allowlisted database', () => {
    const t = resolveM9CatalogTarget({ DATABASE_URL: 'postgres://x@db.example.com/keyif' });
    expect(t).toMatchObject({
      profile: 'm9-catalog',
      database: 'keyif_m9_catalog',
      port: 5432,
      databaseUrl: 'postgresql://keyif:keyif@localhost:5432/keyif_m9_catalog',
      bucket: '',
      publicUrl: '',
    });
  });
  it('takes only credentials from M9_CATALOG_DATABASE_URL when it names the same database on loopback', () => {
    const t = resolveM9CatalogTarget({
      M9_CATALOG_DATABASE_URL: 'postgresql://dev:pw@127.0.0.1:5432/keyif_m9_catalog?schema=public',
    });
    expect(t.databaseUrl).toBe('postgresql://dev:pw@localhost:5432/keyif_m9_catalog');
  });
  it.each([
    'keyif',
    'keyif_catalog',
    'keyif_catalog_e2e',
    'keyif_mobile',
    'keyif_editor',
    'keyif_restore_rehearsal',
    'keyif_m9_catalog2',
    '',
  ])('refuses database %j', (database) => {
    expect(() => resolveM9CatalogTarget({}, { database })).toThrow('unexpected_target');
  });
  it('opens keyif_m9 only with the explicit second-step flag', () => {
    expect(() => resolveM9CatalogTarget({}, { database: 'keyif_m9' })).toThrow('unexpected_target');
    expect(() =>
      resolveM9CatalogTarget({}, { database: 'keyif_m9', allowRoomDb: 'keyif' }),
    ).toThrow('unexpected_target');
    expect(() => resolveM9CatalogTarget({}, { allowRoomDb: 'keyif_m9' })).toThrow(
      'unexpected_target',
    );
    expect(
      resolveM9CatalogTarget({}, { database: 'keyif_m9', allowRoomDb: 'keyif_m9' }).database,
    ).toBe('keyif_m9');
  });
  it.each([
    'postgresql://keyif:keyif@db.example.com:5432/keyif_m9_catalog',
    'postgresql://keyif:keyif@localhost:5433/keyif_m9_catalog',
    'postgresql://keyif:keyif@localhost:5432/keyif',
    'postgresql://keyif:keyif@localhost:5432/keyif_m9_catalog?options=-csearch_path%3Dx',
    'postgresql://keyif:keyif@localhost:5432/keyif_m9_catalog#x',
    'not a url',
  ])('refuses the override %s', (url) => {
    expect(() => resolveM9CatalogTarget({ M9_CATALOG_DATABASE_URL: url })).toThrow(
      'unexpected_target',
    );
  });
  it('refuses PGOPTIONS (session settings could be injected through it)', () => {
    expect(() =>
      resolveM9CatalogTarget({ PGOPTIONS: '-c default_transaction_read_only=off' }),
    ).toThrow('unexpected_target');
    expect(() => resolveM9CatalogTarget({ PGOPTIONS: '' })).toThrow('unexpected_target');
  });
  it('refuses production and is not reachable through resolveProfile', () => {
    expect(() => resolveM9CatalogTarget({ NODE_ENV: 'production' })).toThrow('unexpected_target');
    expect(() =>
      resolveProfile(
        { ...env, DATABASE_URL: 'postgres://k:k@localhost:5432/keyif_m9_catalog' },
        'm9-catalog',
      ),
    ).toThrow('unexpected_target');
  });
});

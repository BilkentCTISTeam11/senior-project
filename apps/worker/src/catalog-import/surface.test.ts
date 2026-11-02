import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { sha256 } from '@keyif/catalog-manifest';
import { cv216Sources } from '@keyif/catalog-manifest/cv216-overlays';
import {
  SURFACE_SOURCES,
  loadPaintPalette,
  loadSurfaceSet,
  serializeSurfaceSet,
  surfaceUploadPlan,
} from '@keyif/catalog-manifest/surface-import';
import { INSERT_COLUMNS, KIND_INSERT_COLUMNS, insert } from './apply.js';
import {
  BULK_LATCH,
  SURFACE_LATCH,
  assertBulkNotHalted,
  bulkHaltKey,
  haltKey,
} from './bulk-latch.js';
import { run } from './cli.js';
import {
  REHEARSAL_KINDS,
  SCRATCH_DATABASE_PATTERN,
  assertRehearsalInvocation,
  isLiveClass,
  resolveProfile,
} from './profile.js';
import { batch, SEED_BATCH_KINDS, SURFACE_BATCH_KINDS } from './rollback.js';
import {
  buildPaintSetWithThumbnails,
  readNormalMap,
  renderPaintThumbnail,
  sampleSheet,
  surfaceWaveOf,
} from './surface.js';

const repo = new URL('../../../../', import.meta.url).pathname;
const dirs: string[] = [];
const temp = (label: string) => {
  const d = mkdtempSync(join(tmpdir(), `cv216-surface-${label}-`));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
afterEach(() => vi.restoreAllMocks());
const normalBytes = () =>
  readFileSync(join(repo, 'apps/web/public/textures/paint/plaster-normal.png'));

/** A pg.Client stand-in recording every statement (no database). */
function fakeClient(rows: Record<string, unknown>[] = [], rowCount?: number) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const client = {
    calls,
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return { rows, rowCount: rowCount ?? rows.length };
    },
  };
  return client as unknown as pg.Client & { calls: typeof calls };
}

describe('CV2-16b1a thumbnails (§7)', () => {
  it('renders the same bytes twice on this machine (512 × 512 WebP)', async () => {
    const normal = await readNormalMap(normalBytes());
    const a = await renderPaintThumbnail('#3f7ba3', normal);
    const b = await renderPaintThumbnail('#3f7ba3', normal);
    expect(a.equals(b)).toBe(true);
    expect(a.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(a.subarray(8, 12).toString('latin1')).toBe('WEBP');
    const sharp = (await import('sharp')).default;
    const meta = await sharp(a).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([512, 512, 'webp']);
    // The relief only darkens (0.85 ≤ factor ≤ 1): the mean of every channel lies between 0.85 × and 1 × the hex (lossy WebP aside).
    const stats = await sharp(a).stats();
    [0x3f, 0x7b, 0xa3].forEach((v, i) => {
      expect(stats.channels[i]!.mean).toBeGreaterThan(v * 0.85 - 2);
      expect(stats.channels[i]!.mean).toBeLessThan(v + 2);
    });
  });
  it('generate twice gives the identical set (same machine); the shared map sha is checked', async () => {
    const palette = loadPaintPalette();
    const first = await buildPaintSetWithThumbnails(palette, normalBytes());
    const second = await buildPaintSetWithThumbnails(palette, normalBytes());
    expect(serializeSurfaceSet(second.set)).toBe(serializeSurfaceSet(first.set));
    expect([...second.files.keys()]).toEqual([...first.files.keys()]);
    await expect(
      buildPaintSetWithThumbnails(palette, Buffer.concat([normalBytes(), Buffer.from([0])])),
    ).rejects.toThrow('surface_map_mismatch');
  }, 60_000);
  it('the committed web maps are the palette pins', () => {
    const palette = loadPaintPalette();
    expect(sha256(normalBytes())).toBe(palette.sharedMap.normalSha256);
    expect(sha256(readFileSync(join(repo, palette.sharedMap.roughnessPath)))).toBe(
      palette.sharedMap.roughnessSha256,
    );
  });
  it('the sample sheet lists 60 swatches with code and price', () => {
    const loaded = loadSurfaceSet();
    const html = sampleSheet(loaded.set, loadPaintPalette());
    expect(html.match(/class="c"/g)).toHaveLength(60);
    expect(html).toContain('RS-060');
    expect(html).toContain('TL/L (tahmini)');
  });
});

describe('CV2-16b1a scratch profile (§6)', () => {
  const env = {
    DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/keyif_cv216_scratch_0a1b2c3d',
    CATALOG_IMPORT_SCRATCH_DB: 'keyif_cv216_scratch_0a1b2c3d',
    S3_BUCKET: 'keyif-catalog',
    ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
  };
  it('accepts exactly the named scratch database on loopback:5432 with the local bucket', () => {
    expect(resolveProfile(env, 'scratch')).toMatchObject({
      profile: 'scratch',
      database: 'keyif_cv216_scratch_0a1b2c3d',
      port: 5432,
      bucket: 'keyif-catalog',
    });
    expect(isLiveClass('scratch')).toBe(false);
  });
  it.each([
    'keyif',
    'keyif_catalog',
    'keyif_catalog_e2e',
    'keyif_mobile',
    'keyif_mobile_e2e',
    'keyif_mobile_m8',
    'keyif_editor',
    'keyif_restore_rehearsal',
    'cv216_0a1b2c3d',
    'keyif_cv216_scratch_0A1B2C3D',
    'keyif_cv216_scratch_0a1b2c3',
    'keyif_cv216_scratch_0a1b2c3d0',
    'keyif_cv216_scratch_',
    'xkeyif_cv216_scratch_0a1b2c3d',
  ])('the pinned pattern never accepts %s', (name) => {
    expect(SCRATCH_DATABASE_PATTERN.test(name)).toBe(false);
    expect(() =>
      resolveProfile(
        {
          ...env,
          CATALOG_IMPORT_SCRATCH_DB: name,
          DATABASE_URL: `postgres://u:p@127.0.0.1:5432/${name}`,
        },
        'scratch',
      ),
    ).toThrow('unexpected_target');
  });
  it.each([
    ['CATALOG_IMPORT_LIVE', '1'],
    ['CATALOG_IMPORT_LIVE', ''],
    ['CATALOG_IMPORT_REHEARSAL', '1'],
    ['NODE_ENV', 'production'],
  ])('refuses %s=%s', (key, value) => {
    expect(() => resolveProfile({ ...env, [key]: value }, 'scratch')).toThrow('unexpected_target');
  });
  it('refuses another database in the URL, a remote host, another port or bucket, remote assets, and a missing name', () => {
    const bad = [
      { DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/keyif_catalog' },
      { DATABASE_URL: 'postgres://u:p@db.example.com:5432/keyif_cv216_scratch_0a1b2c3d' },
      { DATABASE_URL: 'postgres://u:p@127.0.0.1:5433/keyif_cv216_scratch_0a1b2c3d' },
      { S3_BUCKET: 'renoda-demo' },
      { ASSET_PUBLIC_URL: 'https://assets.renoda.app' },
      { CATALOG_IMPORT_SCRATCH_DB: undefined },
    ];
    for (const over of bad)
      expect(() => resolveProfile({ ...env, ...over }, 'scratch'), JSON.stringify(over)).toThrow(
        'unexpected_target',
      );
    expect(() => resolveProfile(env, 'scratch', { remoteAssets: true })).toThrow(
      'unexpected_target',
    );
  });
  it('the rehearsal profile accepts the surface kind (its fixed modes only)', () => {
    expect(REHEARSAL_KINDS).toContain('surface');
    expect(() => assertRehearsalInvocation('live-rehearsal', 'plan', 'surface', [])).not.toThrow();
    for (const mode of ['generate', 'verify', 'upload'])
      expect(() => assertRehearsalInvocation('live-rehearsal', mode, 'surface', [])).toThrow(
        'unexpected_target',
      );
    expect(() =>
      assertRehearsalInvocation('live-rehearsal', 'rollback', 'surface', ['--purge-objects']),
    ).toThrow('unexpected_target');
  });
});

describe('CV2-16b1a insert contracts (§6)', () => {
  it('the global contract gains only the spec and texture tables; catalog_source_products has a per-kind contract', () => {
    expect(Object.keys(INSERT_COLUMNS)).toEqual([
      'users',
      'vendor_profiles',
      'products',
      'assets_3d',
      'product_images',
      'catalog_source_models',
      'product_families',
      'product_family_members',
      'product_surface_specs',
      'catalog_source_textures',
    ]);
    expect(KIND_INSERT_COLUMNS['catalog_source_products:surface']).toEqual([
      'id',
      'batch_id',
      'source',
      'product_key',
      'product_id',
      'record_sha256',
    ]);
  });
  it('seed/bulk/attach writes of catalog_source_products (no record_sha256) still pass', async () => {
    const client = fakeClient();
    await insert(client, 'catalog_source_products', {
      id: 's',
      batch_id: 'b',
      source: 'abo',
      product_key: 'abo:family:' + 'a'.repeat(32),
      product_id: 'p',
      family_original_key: null,
    });
    expect(client.calls[0]!.sql).toContain('INSERT INTO "catalog_source_products"');
  });
  it('the surface contract refuses a missing, extra or foreign column and a wrong table', async () => {
    const row = {
      id: 's',
      batch_id: 'b',
      source: 'renoda-paint',
      product_key: 'renoda-paint:x',
      product_id: 'p',
      record_sha256: 'a'.repeat(64),
    };
    const ok = fakeClient();
    await insert(ok, 'catalog_source_products', row, 'catalog_source_products:surface');
    expect(ok.calls).toHaveLength(1);
    const { record_sha256: _drop, ...missing } = row;
    void _drop;
    for (const [table, data] of [
      ['catalog_source_products', missing],
      ['catalog_source_products', { ...row, family_original_key: null }],
      ['products', row],
    ] as const) {
      const client = fakeClient();
      await expect(insert(client, table, data, 'catalog_source_products:surface')).rejects.toThrow(
        'insert_columns_changed',
      );
      expect(client.calls).toHaveLength(0);
    }
    await expect(insert(fakeClient(), 'catalog_source_textures', { id: 'x' })).rejects.toThrow(
      'insert_columns_changed',
    );
  });
});

describe('CV2-16b1a latch and batch kinds (§6)', () => {
  const wave = { selectionSha256: 'a'.repeat(64), reportSha256: 'b'.repeat(64) };
  it('the surface latch has its own prefix and code; the bulk key is unchanged', () => {
    expect(haltKey(wave, SURFACE_LATCH)).toBe(
      `catalog_import.surface_halted.${'a'.repeat(64)}.${'b'.repeat(64)}`,
    );
    expect(bulkHaltKey(wave)).toBe(
      `catalog_import.bulk_halted.${'a'.repeat(64)}.${'b'.repeat(64)}`,
    );
    expect(haltKey(wave)).toBe(haltKey(wave, BULK_LATCH));
  });
  it('a set surface latch throws surface_halted and reads the surface key', async () => {
    const client = fakeClient([{ '?column?': 1 }]);
    await expect(assertBulkNotHalted(client, wave, SURFACE_LATCH)).rejects.toThrow(
      'surface_halted',
    );
    expect(client.calls[0]!.values).toEqual([haltKey(wave, SURFACE_LATCH)]);
    await expect(assertBulkNotHalted(fakeClient([]), wave, SURFACE_LATCH)).resolves.toBeUndefined();
  });
  it('the wave identity is (frozen set sha, verify-report sha)', () => {
    const loaded = loadSurfaceSet();
    expect(surfaceWaveOf(loaded)).toEqual({
      selectionSha256: loaded.setSha256,
      reportSha256: loaded.verifyReportSha256,
    });
  });
  it('batch() honours the explicit kinds: a BULK_SURFACE row only with SURFACE_BATCH_KINDS and vice versa', async () => {
    const input = { batchId: 'x', planSha256: 'c'.repeat(64), yes: true, target: {} as never };
    const surfaceRow = { id: 'x', kind: 'BULK_SURFACE', plan_sha256: 'c'.repeat(64) };
    await expect(batch(fakeClient([surfaceRow]), input)).rejects.toThrow('batch_mismatch');
    await expect(batch(fakeClient([surfaceRow]), input, SEED_BATCH_KINDS)).rejects.toThrow(
      'batch_mismatch',
    );
    await expect(batch(fakeClient([surfaceRow]), input, SURFACE_BATCH_KINDS)).resolves.toBe(
      surfaceRow,
    );
    const seedRow = { ...surfaceRow, kind: 'SEED' };
    await expect(batch(fakeClient([seedRow]), input, SURFACE_BATCH_KINDS)).rejects.toThrow(
      'batch_mismatch',
    );
  });
});

describe('CV2-16b1a M4 source list (§5)', () => {
  const sql = readFileSync(
    join(
      repo,
      'apps/api/prisma/migrations/20261102130000_catalog_surface_provenance/migration.sql',
    ),
    'utf8',
  );
  const list = (re: RegExp) => [...re.exec(sql)![1]!.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]!);
  it('= legacy sources + the renoda-paint / ambientcg / polyhaven rows of sources-cv216.json', () => {
    const legacy = ['abo', 'renoda-fixture', 'renoda-sam3d'];
    const surface = cv216Sources()
      .map((s) => s.id)
      .filter((id) => ['renoda-paint', 'ambientcg', 'polyhaven'].includes(id));
    expect(surface).toEqual(['renoda-paint', 'ambientcg', 'polyhaven']);
    expect([...SURFACE_SOURCES]).toEqual(surface);
    expect(
      list(/ADD CONSTRAINT catalog_source_products_source_check\s+CHECK \(source IN \(([^)]*)\)\)/),
    ).toEqual([...legacy, ...surface]);
    expect(list(/catalog_source_textures_source_check CHECK \(source IN \(([^)]*)\)\)/)).toEqual(
      surface,
    );
    expect(sql).toContain("'BULK_SURFACE'");
    // The inverse is documented in `--|` lines and restores the 05b names.
    expect(sql).toMatch(
      /^--\| ALTER TABLE catalog_source_products ADD CONSTRAINT catalog_source_products_check /m,
    );
  });
});

describe('CV2-16b1a --kind surface CLI guards (§6)', () => {
  const fails = async (argv: string[], code: string, env: Record<string, string> = {}) => {
    await expect(run(argv, env)).rejects.toThrow(code);
  };
  it('refuses --purge-objects on every mode, and flags of other modes', async () => {
    for (const mode of ['rollback', 'deactivate', 'apply', 'plan'])
      await fails([mode, '--kind', 'surface', '--purge-objects', '--wave'], 'invalid_arguments');
    await fails(['plan', '--kind', 'surface', '--chunk-products', '5'], 'invalid_arguments');
    await fails(['plan', '--kind', 'surface', '--max-chunks', '1'], 'invalid_arguments');
    await fails(
      ['upload', '--kind', 'surface', '--after-canary', 'x'.repeat(36)],
      'invalid_arguments',
    );
    await fails(['rollback', '--kind', 'surface'], 'invalid_arguments');
    await fails(
      ['rollback', '--kind', 'surface', '--wave', '--batch', 'x'.repeat(36)],
      'invalid_arguments',
    );
    await fails(['stage', '--kind', 'surface'], 'invalid_arguments');
  });
  it('generate is offline, needs absolute paths and refuses any live or rehearsal switch', async () => {
    const scratch = temp('gen');
    await fails(
      [
        'generate',
        '--kind',
        'surface',
        '--scratch',
        scratch,
        '--repo',
        repo,
        '--profile',
        'scratch',
      ],
      'invalid_arguments',
    );
    await fails(
      ['generate', '--kind', 'surface', '--scratch', scratch, '--repo', repo, '--yes'],
      'invalid_arguments',
    );
    await fails(
      ['generate', '--kind', 'surface', '--scratch', 'rel', '--repo', repo],
      'scratch_required',
    );
    await fails(
      ['generate', '--kind', 'surface', '--scratch', scratch, '--repo', 'rel'],
      'invalid_arguments',
    );
    for (const env of [
      { CATALOG_IMPORT_LIVE: '1' },
      { CATALOG_IMPORT_REHEARSAL: '1' },
      { NODE_ENV: 'production' },
    ])
      await fails(
        ['generate', '--kind', 'surface', '--scratch', scratch, '--repo', repo],
        'unexpected_target',
        env,
      );
  });
  it('generate refuses to overwrite the committed set and leaves the source pin alone', async () => {
    const fake = temp('repo');
    const pkg = join(fake, 'packages/catalog-manifest');
    mkdirSync(join(pkg, 'src'), { recursive: true });
    mkdirSync(join(pkg, 'data'), { recursive: true });
    mkdirSync(join(fake, 'apps/web/public/textures/paint'), { recursive: true });
    for (const f of ['plaster-normal.png', 'plaster-roughness.png'])
      copyFileSync(
        join(repo, 'apps/web/public/textures/paint', f),
        join(fake, 'apps/web/public/textures/paint', f),
      );
    copyFileSync(
      join(repo, 'packages/catalog-manifest/src/surface-import.ts'),
      join(pkg, 'src/surface-import.ts'),
    );
    writeFileSync(join(pkg, 'data/surface-set-cv216-w1a.json'), 'existing\n');
    const before = readFileSync(join(pkg, 'src/surface-import.ts'), 'utf8');
    await fails(
      ['generate', '--kind', 'surface', '--scratch', temp('gs'), '--repo', fake],
      'generate_exists',
    );
    expect(readFileSync(join(pkg, 'src/surface-import.ts'), 'utf8')).toBe(before);
  }, 60_000);
  it('verify checks every object of the pinned set and writes the pinned verify report', async () => {
    const loaded = loadSurfaceSet();
    const scratch = temp('verify');
    await fails(['verify', '--kind', 'surface', '--scratch', scratch], 'ENOENT');
    // Objects rendered for real (same machine as the committed set: the bytes must match its pins).
    const { files } = await buildPaintSetWithThumbnails(loadPaintPalette(), normalBytes());
    mkdirSync(join(scratch, 'objects'));
    const objects = surfaceUploadPlan(loaded.set);
    const renderedHere = objects.every((o) => files.has(o.sha256));
    for (const o of objects)
      writeFileSync(
        join(scratch, 'objects', `${o.sha256}.webp`),
        files.get(o.sha256) ?? Buffer.from('x'),
      );
    if (!renderedHere) {
      // Another platform's libwebp: the pinned shas cannot be reproduced here (§7: no cross-architecture pin).
      await fails(['verify', '--kind', 'surface', '--scratch', scratch], 'surface_object_mismatch');
      return;
    }
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await run(['verify', '--kind', 'surface', '--scratch', scratch], {})).toBe(0);
    const out = JSON.parse(String(log.mock.calls[0]![0]));
    expect(out).toMatchObject({ ok: true, records: 60, objects: 60 });
    expect(sha256(readFileSync(join(scratch, 'out', 'verify.json')))).toBe(
      loaded.verifyReportSha256,
    );
    writeFileSync(join(scratch, 'objects', `${objects[0]!.sha256}.webp`), Buffer.from('tampered'));
    await fails(['verify', '--kind', 'surface', '--scratch', scratch], 'surface_object_mismatch');
  }, 60_000);
  it('upload needs the exact upload-plan sha and --yes', async () => {
    const env = {
      DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/keyif_cv216_scratch_0a1b2c3d',
      CATALOG_IMPORT_SCRATCH_DB: 'keyif_cv216_scratch_0a1b2c3d',
      S3_BUCKET: 'keyif-catalog',
      ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
    };
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const scratch = temp('up');
    await fails(
      [
        'upload',
        '--kind',
        'surface',
        '--profile',
        'scratch',
        '--scratch',
        scratch,
        '--upload-plan-sha256',
        'f'.repeat(64),
      ],
      'mutation_ack_required',
      env,
    );
    await fails(
      [
        'upload',
        '--kind',
        'surface',
        '--profile',
        'scratch',
        '--scratch',
        scratch,
        '--upload-plan-sha256',
        'f'.repeat(64),
        '--yes',
      ],
      'upload_plan_mismatch',
      env,
    );
  });
});

describe('CV2-16b1a review: scratch profile limits', () => {
  const env = {
    DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/keyif_cv216_scratch_0a1b2c3d',
    CATALOG_IMPORT_SCRATCH_DB: 'keyif_cv216_scratch_0a1b2c3d',
    S3_BUCKET: 'keyif-catalog',
    ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
  };
  it.each([
    ['plan'],
    ['plan', '--kind', 'seed'],
    ['plan', '--kind', 'bulk'],
    ['plan', '--kind', 'attach'],
    ['rollback', '--kind', 'bulk', '--wave', '--plan-sha256', 'a'.repeat(64), '--yes'],
  ])('refuses --profile scratch for %s %s %s', async (...argv) => {
    await expect(run([...argv, '--profile', 'scratch'], env)).rejects.toThrow('unexpected_target');
  });
  it('purge preconditions refuse the scratch profile for every kind', async () => {
    const { assertPurgePreconditions } = await import('./rollback.js');
    const target = resolveProfile(env, 'scratch');
    const client = fakeClient([{ upload_plan_sha256: 'x' }]);
    await expect(
      assertPurgePreconditions(client, { bucket: 'keyif-catalog' } as never, target, 'b', []),
    ).rejects.toThrow('purge_local_only');
    expect(client.calls).toHaveLength(0);
  });
});

describe('CV2-16b1a review: render --kind surface (verify-only)', () => {
  it('re-renders into the scratch dir and matches the pinned shas without touching the repository', async () => {
    const scratch = temp('render');
    const setBefore = readFileSync(
      join(repo, 'packages/catalog-manifest/data/surface-set-cv216-w1a.json'),
      'utf8',
    );
    const srcBefore = readFileSync(
      join(repo, 'packages/catalog-manifest/src/surface-import.ts'),
      'utf8',
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let code: number | string;
    try {
      code = await run(['render', '--kind', 'surface', '--scratch', scratch, '--repo', repo], {});
    } catch (error) {
      code = (error as Error).message;
    }
    if (code === 'surface_render_mismatch') return; // another platform's libwebp (no cross-architecture pin, §7)
    expect(code).toBe(0);
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toMatchObject({
      ok: true,
      objects: 60,
      matched: 60,
      written: 60,
    });
    expect(
      readFileSync(join(repo, 'packages/catalog-manifest/data/surface-set-cv216-w1a.json'), 'utf8'),
    ).toBe(setBefore);
    expect(
      readFileSync(join(repo, 'packages/catalog-manifest/src/surface-import.ts'), 'utf8'),
    ).toBe(srcBefore);
    // A rerun is idempotent; a tampered object is refused.
    expect(
      await run(['render', '--kind', 'surface', '--scratch', scratch, '--repo', repo], {}),
    ).toBe(0);
    const first = surfaceUploadPlan(loadSurfaceSet().set)[0]!;
    writeFileSync(join(scratch, 'objects', `${first.sha256}.webp`), 'x');
    await expect(
      run(['render', '--kind', 'surface', '--scratch', scratch, '--repo', repo], {}),
    ).rejects.toThrow('surface_object_exists_different');
  }, 60_000);
  it('is a surface mode only and refuses a profile', async () => {
    await expect(run(['render', '--kind', 'bulk', '--scratch', '/tmp'], {})).rejects.toThrow(
      'invalid_arguments',
    );
    await expect(run(['render', '--scratch', '/tmp'], {})).rejects.toThrow('invalid_arguments');
    await expect(
      run(
        [
          'render',
          '--kind',
          'surface',
          '--scratch',
          '/tmp',
          '--repo',
          repo,
          '--profile',
          'scratch',
        ],
        {},
      ),
    ).rejects.toThrow('invalid_arguments');
  });
});

describe('CV2-16b1a review: childReferenced ignores texture rows only for surface rollbacks', () => {
  it('a seed/bulk rollback still sees a texture row on an image; a surface rollback ignores it', async () => {
    const { childReferenced } = await import('./rollback.js');
    const refs = {
      product_images: [{ table: 'catalog_source_textures', column: 'product_image_id' }],
    };
    const client = {
      query: async (sql: string) =>
        sql.startsWith('SELECT id FROM')
          ? { rows: [{ id: 'i1' }], rowCount: 1 }
          : { rows: [{}], rowCount: 1 },
    } as unknown as pg.Client;
    expect(await childReferenced(client, refs, 'product_images', 'p1')).toBe(true);
    expect(await childReferenced(client, refs, 'product_images', 'p1', true)).toBe(false);
  });
});

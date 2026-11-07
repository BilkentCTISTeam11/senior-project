import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import {
  assetFactsViolations,
  boundsSize,
  DEFAULT_LIMITS,
  dimsMatch,
  sha256,
} from '@keyif/catalog-manifest';
import { inspectModelBuffer } from '../catalog/inspect-core.js';
import {
  DEFAULT_SPOT_PRODUCT_ID,
  OBJECT_GENERATOR_IMAGE_DIGEST,
  OBJECT_SIZE_TABLE,
  loadObjectSet,
  objectIds,
  objectUploadPlan,
} from '@keyif/catalog-manifest/object-import';
import { KIND_INSERT_COLUMNS, insert } from './apply.js';
import { OBJECT_LATCH, SURFACE_LATCH, assertBulkNotHalted, haltKey } from './bulk-latch.js';
import { run } from './cli.js';
import {
  GENERATOR_PARAMS_PATH,
  GENERATOR_SCRIPT_PATH,
  OBJECT_IMPORT_SOURCE_PATH,
  OBJECT_SET_PATH,
  freezeObject,
  glowFacts,
  objectWaveOf,
  verifyObject,
} from './object.js';
import { REHEARSAL_KINDS, assertRehearsalInvocation, resolveProfile } from './profile.js';
import {
  OBJECT_BATCH_KINDS,
  SURFACE_BATCH_KINDS,
  assertKindSet,
  changeStatus,
  rollback,
} from './rollback.js';
import {
  FIXTURE_IMAGE_DIGEST,
  FIXTURE_SPOTS,
  spotGlb,
  unpinnedObjectImportSource,
  writeGenOutput,
} from './testing/object-fixtures.js';
import { loadCommittedObjectSet } from './object-cli.js';
import { buildMobile, MOBILE_DERIVATION_BUDGET } from './derive-mobile.js';

const repo = new URL('../../../../', import.meta.url).pathname;
const dirs: string[] = [];
const temp = (label: string) => {
  const d = mkdtempSync(join(tmpdir(), `cv216-object-${label}-`));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
afterEach(() => vi.restoreAllMocks());

/** A minimal repository copy: the reviewed params, the script and `object-import.ts` (the pin line is rewritten there, never in the checkout). */
function repoCopy() {
  const root = temp('repo');
  for (const rel of [GENERATOR_PARAMS_PATH, GENERATOR_SCRIPT_PATH, OBJECT_IMPORT_SOURCE_PATH]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    copyFileSync(join(repo, rel), join(root, rel));
  }
  // The committed source is pinned (real set, 2026-11-03): a test copy starts from the null placeholder.
  const source = join(root, OBJECT_IMPORT_SOURCE_PATH);
  writeFileSync(source, unpinnedObjectImportSource(readFileSync(source, 'utf8')));
  mkdirSync(dirname(join(root, OBJECT_SET_PATH)), { recursive: true });
  return root;
}
/** Freezes the fixture spots; returns the loaded set (pinned by the rewritten line) and the scratch directory. */
async function frozen(assets = FIXTURE_SPOTS) {
  const root = repoCopy();
  const gen = temp('gen');
  const scratch = temp('scratch');
  await writeGenOutput(gen, root, assets);
  const result = await freezeObject({
    expectedImageDigest: FIXTURE_IMAGE_DIGEST,
    repoRoot: root,
    scratch,
    gen,
  });
  const source = readFileSync(join(root, OBJECT_IMPORT_SOURCE_PATH), 'utf8');
  const m = /c1: \{ setSha256: '([a-f0-9]{64})', verifyReportSha256: '([a-f0-9]{64})' \}/.exec(
    source,
  )!;
  const bytes = readFileSync(join(root, OBJECT_SET_PATH), 'utf8');
  const loaded = loadObjectSet(bytes, { setSha256: m[1]!, verifyReportSha256: m[2]! });
  return { root, gen, scratch, result, loaded, bytes };
}
const code = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};

describe('CV2-16c1 Glow facts', () => {
  it('finds the Glow node/mesh and its emissive; none without it', async () => {
    const shape = FIXTURE_SPOTS[0]!.shape;
    expect(await glowFacts(await spotGlb(shape))).toEqual({ node: true, maxEmissive: 1 });
    expect(await glowFacts(await spotGlb({ ...shape, noGlow: true }))).toEqual({
      node: false,
      maxEmissive: 0,
    });
  });
});

describe('CV2-16c1 freeze and verify (§4, §7 step 1)', () => {
  it('freezes the generator output: the set, the rewritten pin, the objects and the sample sheet; verify passes', async () => {
    const { result, loaded, scratch } = await frozen();
    expect(result.records).toBe(9);
    expect(result.objects).toBe(36);
    expect(loaded.set.families.map((f) => [f.familyKey, f.members.length])).toEqual([
      ['renoda-blender:spot-slim', 5],
      ['renoda-blender:spot-cyl', 4],
    ]);
    expect(loaded.setSha256).toBe(result.setSha256);
    const slim = loaded.set.records.find((r) => r.assetId === 'spot-slim-100')!;
    expect(slim).toMatchObject({
      productKey: 'renoda-blender:spot-slim-100',
      fixtureType: 'SPOT',
      anchorType: 'CEILING',
      dims: { width: 0.1, depth: 0.1, height: 0.035 },
    });
    expect(objectIds(slim!).productId).toBe(DEFAULT_SPOT_PRODUCT_ID);
    for (const o of objectUploadPlan(loaded.set))
      expect(existsSync(join(scratch, 'objects', `${o.sha256}.${o.key.split('.').pop()}`))).toBe(
        true,
      );
    expect(readFileSync(join(scratch, 'out/sample-sheet.html'), 'utf8')).toMatch(/tahmini/);
    const verified = await verifyObject(scratch, loaded);
    expect(verified).toMatchObject({ ok: true, records: 9, objects: 36 });
    const report = readFileSync(join(scratch, 'out/verify.json'), 'utf8');
    expect(sha256(report)).toBe(loaded.verifyReportSha256);
    // Idempotent verify; a tampered object is refused.
    await verifyObject(scratch, loaded);
    const primary = objectUploadPlan(loaded.set).find((o) => o.key.endsWith('.glb'))!;
    writeFileSync(join(scratch, 'objects', `${primary.sha256}.glb`), Buffer.from('x'));
    expect(await code(() => verifyObject(scratch, loaded))).toBe('object_bytes_mismatch');
  }, 60_000);
  it('refuses a second freeze (pin already set; with the pin reset, the set exists) and leaves both alone', async () => {
    const { root, gen } = await frozen();
    const sourcePath = join(root, OBJECT_IMPORT_SOURCE_PATH);
    const before = readFileSync(sourcePath, 'utf8');
    const again = () =>
      freezeObject({
        expectedImageDigest: FIXTURE_IMAGE_DIGEST,
        repoRoot: root,
        scratch: temp('s2'),
        gen,
      });
    expect(await code(again)).toBe('pin_already_set');
    expect(readFileSync(sourcePath, 'utf8')).toBe(before);
    const reset = unpinnedObjectImportSource(
      readFileSync(join(repo, OBJECT_IMPORT_SOURCE_PATH), 'utf8'),
    );
    writeFileSync(sourcePath, reset);
    expect(await code(again)).toBe('freeze_exists');
    expect(readFileSync(sourcePath, 'utf8')).toBe(reset);
  }, 60_000);
  it('refuses without a pinned image digest, with another digest, and with invalid params (before any path is built)', async () => {
    const root = repoCopy();
    const gen = temp('gen');
    await writeGenOutput(gen, root);
    // The committed digest (ai-server, 2026-11-03) is not the fixture receipts' one; an empty override means "unpinned".
    expect(OBJECT_GENERATOR_IMAGE_DIGEST).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(await code(() => freezeObject({ repoRoot: root, scratch: temp('s'), gen }))).toBe(
      'object_receipt_not_pinned_image',
    );
    expect(
      await code(() =>
        freezeObject({ expectedImageDigest: '', repoRoot: root, scratch: temp('s'), gen }),
      ),
    ).toBe('object_generator_digest_unpinned');
    expect(
      await code(() =>
        freezeObject({
          expectedImageDigest: `sha256:${'e'.repeat(64)}`,
          repoRoot: root,
          scratch: temp('s'),
          gen,
        }),
      ),
    ).toBe('object_receipt_not_pinned_image');
    const params = join(root, GENERATOR_PARAMS_PATH);
    const good = readFileSync(params, 'utf8');
    for (const bad of [
      good.replace('"assetId": "spot-slim-100"', '"assetId": "../../etc"'),
      good.replace('"assetId": "spot-cyl-90"', '"assetId": "spot-slim-100"'),
      good.replace('"blender": "4.2.3"', '"blender": "5.2.2"'),
    ]) {
      expect(bad).not.toBe(good);
      writeFileSync(params, bad);
      expect(
        await code(() =>
          freezeObject({
            expectedImageDigest: FIXTURE_IMAGE_DIGEST,
            repoRoot: root,
            scratch: temp('s'),
            gen,
          }),
        ),
      ).toBe('object_params_invalid');
    }
    writeFileSync(params, good);
    expect(existsSync(join(root, OBJECT_SET_PATH))).toBe(false);
  }, 60_000);
  it('refuses a different sample sheet already in out/ before any write', async () => {
    const root = repoCopy();
    const gen = temp('gen');
    const scratch = temp('s');
    await writeGenOutput(gen, root);
    mkdirSync(join(scratch, 'out'), { recursive: true });
    writeFileSync(join(scratch, 'out', 'sample-sheet.html'), 'an older sheet');
    const sourceBefore = readFileSync(join(root, OBJECT_IMPORT_SOURCE_PATH), 'utf8');
    expect(
      await code(() =>
        freezeObject({ expectedImageDigest: FIXTURE_IMAGE_DIGEST, repoRoot: root, scratch, gen }),
      ),
    ).toBe('freeze_exists_different');
    expect(readFileSync(join(root, OBJECT_IMPORT_SOURCE_PATH), 'utf8')).toBe(sourceBefore);
    expect(existsSync(join(root, OBJECT_SET_PATH))).toBe(false);
    expect(existsSync(join(scratch, 'objects'))).toBe(false);
  }, 60_000);
  it('restores the pin when the set cannot be written (pin and set never disagree)', async () => {
    const root = repoCopy();
    const gen = temp('gen');
    await writeGenOutput(gen, root);
    const dataDir = dirname(join(root, OBJECT_SET_PATH));
    const sourceBefore = readFileSync(join(root, OBJECT_IMPORT_SOURCE_PATH), 'utf8');
    chmodSync(dataDir, 0o500);
    try {
      expect(
        await code(() =>
          freezeObject({
            expectedImageDigest: FIXTURE_IMAGE_DIGEST,
            repoRoot: root,
            scratch: temp('s'),
            gen,
          }),
        ),
      ).toMatch(/EACCES|permission/i);
    } finally {
      chmodSync(dataDir, 0o700);
    }
    expect(readFileSync(join(root, OBJECT_IMPORT_SOURCE_PATH), 'utf8')).toBe(sourceBefore);
    expect(existsSync(join(root, OBJECT_SET_PATH))).toBe(false);
  }, 60_000);
  it('per size (all 9): primary and mobile are bottom-centre, carry Glow and match the table dims (rev 5 item 9)', async () => {
    for (const spot of FIXTURE_SPOTS) {
      const row = OBJECT_SIZE_TABLE.find((r) => r.assetId === spot.assetId)!;
      const primary = await spotGlb(spot.shape);
      const mobile = await buildMobile(primary, MOBILE_DERIVATION_BUDGET);
      for (const [role, buffer] of [
        ['primary', primary],
        ['mobile', mobile],
      ] as const) {
        const facts = await inspectModelBuffer(buffer, `${spot.assetId}.${role}.glb`);
        expect(
          assetFactsViolations(facts, role, 'bottom-centre', DEFAULT_LIMITS),
          spot.assetId,
        ).toEqual([]);
        expect(await glowFacts(buffer)).toEqual({ node: true, maxEmissive: 1 });
        expect(
          dimsMatch(
            boundsSize(facts),
            {
              width: row.diameterMm / 1000,
              depth: row.diameterMm / 1000,
              height: row.heightMm / 1000,
            },
            DEFAULT_LIMITS,
          ),
        ).toBe(true);
      }
    }
  }, 120_000);
  it('freeze refuses params that differ from the pinned size table', async () => {
    const root = repoCopy();
    const gen = temp('gen');
    await writeGenOutput(gen, root);
    const params = join(root, GENERATOR_PARAMS_PATH);
    const good = readFileSync(params, 'utf8');
    // Every column of gen_light.py's SIZE_TABLE counts: lumen, watts and profile.
    for (const bad of [
      good.replace('"lumen": 1000', '"lumen": 1100'),
      good.replace('"watts": 12', '"watts": 13'),
      good.replace('"profile": "slim"', '"profile": "cylinder"'),
    ]) {
      expect(bad).not.toBe(good);
      writeFileSync(params, bad);
      expect(
        await code(() =>
          freezeObject({
            expectedImageDigest: FIXTURE_IMAGE_DIGEST,
            repoRoot: root,
            scratch: temp('s'),
            gen,
          }),
        ),
      ).toBe('object_size_table_mismatch');
    }
    writeFileSync(params, good);
  }, 60_000);
  it('the real mobile derivation keeps the Glow node, mesh and emissive (finding 7)', async () => {
    for (const spot of FIXTURE_SPOTS) {
      const mobile = await buildMobile(await spotGlb(spot.shape), MOBILE_DERIVATION_BUDGET);
      expect(await glowFacts(mobile)).toEqual({ node: true, maxEmissive: 1 });
    }
  }, 60_000);
  it('refuses a local dry run (other Blender, no image digest), a changed output and a foreign params sha', async () => {
    const root = repoCopy();
    const dry = temp('dry');
    await writeGenOutput(dry, root, FIXTURE_SPOTS, {
      blender: '5.2.2',
      imageDigest: 'local-dry-run',
    });
    expect(
      await code(() =>
        freezeObject({
          expectedImageDigest: FIXTURE_IMAGE_DIGEST,
          repoRoot: root,
          scratch: temp('s'),
          gen: dry,
        }),
      ),
    ).toBe('object_receipt_not_pinned_image');
    const tampered = temp('tamper');
    await writeGenOutput(tampered, root);
    writeFileSync(join(tampered, 'spot-slim-100', 'lit.webp'), Buffer.from('changed'));
    expect(
      await code(() =>
        freezeObject({
          expectedImageDigest: FIXTURE_IMAGE_DIGEST,
          repoRoot: root,
          scratch: temp('s'),
          gen: tampered,
        }),
      ),
    ).toBe('object_receipt_output_mismatch');
    const foreign = temp('foreign');
    await writeGenOutput(foreign, root, FIXTURE_SPOTS, { paramsSha256: 'a'.repeat(64) });
    expect(
      await code(() =>
        freezeObject({
          expectedImageDigest: FIXTURE_IMAGE_DIGEST,
          repoRoot: root,
          scratch: temp('s'),
          gen: foreign,
        }),
      ),
    ).toBe('object_receipt_mismatch');
    expect(existsSync(join(root, OBJECT_SET_PATH))).toBe(false);
  }, 60_000);
  it('never freezes a model whose origin is off by more than 5 mm or that has no Glow', async () => {
    const root = repoCopy();
    const freezeWith = async (shape: object) => {
      const gen = temp('bad');
      await writeGenOutput(gen, root, [
        { ...FIXTURE_SPOTS[0]!, shape: { ...FIXTURE_SPOTS[0]!.shape, ...shape } },
        ...FIXTURE_SPOTS.slice(1),
      ]);
      try {
        await freezeObject({
          expectedImageDigest: FIXTURE_IMAGE_DIGEST,
          repoRoot: root,
          scratch: temp('s'),
          gen,
        });
      } catch (error) {
        return { message: (error as Error).message, cause: (error as Error).cause };
      }
      return null;
    };
    const off = await freezeWith({ offsetX: 0.006 });
    expect(off?.message).toBe('object_freeze_verify_failed');
    expect((off?.cause as { violations: string[] }).violations).toContain('primary_origin');
    const dark = await freezeWith({ noGlow: true });
    expect((dark?.cause as { violations: string[] }).violations).toContain('glow_missing');
    expect(existsSync(join(root, OBJECT_SET_PATH))).toBe(false);
  }, 60_000);
});

describe('CV2-16c1 CLI guards (§4)', () => {
  const quiet = () => vi.spyOn(console, 'log').mockImplementation(() => undefined);
  it('freeze is an object mode, offline, absolute paths, never next to a live/rehearsal switch or in production', async () => {
    quiet();
    const c = (argv: string[], env: Record<string, string> = {}) => code(() => run(argv, env));
    expect(await c(['freeze', '--kind', 'surface', '--scratch', '/tmp/x'])).toBe(
      'invalid_arguments',
    );
    expect(await c(['render', '--kind', 'object', '--scratch', '/tmp/x'])).toBe(
      'invalid_arguments',
    );
    expect(
      await c(['freeze', '--kind', 'object', '--scratch', 'rel', '--repo', '/r', '--gen', '/g']),
    ).toBe('scratch_required');
    expect(
      await c(['freeze', '--kind', 'object', '--scratch', '/s', '--repo', 'rel', '--gen', '/g']),
    ).toBe('invalid_arguments');
    for (const env of [
      { CATALOG_IMPORT_LIVE: '1' },
      { CATALOG_IMPORT_REHEARSAL: '1' },
      { NODE_ENV: 'production' },
    ])
      expect(
        await c(
          ['freeze', '--kind', 'object', '--scratch', '/s', '--repo', '/r', '--gen', '/g'],
          env,
        ),
      ).toBe('unexpected_target');
    expect(
      await c([
        'freeze',
        '--kind',
        'object',
        '--scratch',
        '/s',
        '--repo',
        '/r',
        '--gen',
        '/g',
        '--profile',
        'scratch',
      ]),
    ).toBe('invalid_arguments');
    expect(await c(['plan', '--kind', 'object', '--gen', '/g'])).toBe('invalid_arguments');
    expect(await c(['rollback', '--kind', 'object', '--purge-objects', '--wave'])).toBe(
      'invalid_arguments',
    );
  });
  it('the committed set loads (real freeze, 2026-11-03); connected modes still need a valid profile before any connection', async () => {
    quiet();
    const committed = loadCommittedObjectSet();
    expect(committed.set.records).toHaveLength(9);
    for (const mode of ['plan', 'snapshot', 'report', 'apply'])
      expect(await code(() => run([mode, '--kind', 'object', '--profile', 'scratch'], {}))).toBe(
        'unexpected_target',
      );
  });
  it('an unpinned view next to a pinned checkout source reports a stale build, otherwise plain object_set_unpinned', () => {
    const unpinned = () => {
      throw new Error('object_set_unpinned');
    };
    const pinnedSource = new URL(`file://${join(repo, OBJECT_IMPORT_SOURCE_PATH)}`);
    expect(() => loadCommittedObjectSet(pinnedSource, unpinned)).toThrow(
      'object_set_unpinned:stale_build',
    );
    const dir = temp('src');
    const nullSource = join(dir, 'object-import.ts');
    writeFileSync(
      nullSource,
      unpinnedObjectImportSource(readFileSync(join(repo, OBJECT_IMPORT_SOURCE_PATH), 'utf8')),
    );
    expect(() => loadCommittedObjectSet(new URL(`file://${nullSource}`), unpinned)).toThrow(
      /^object_set_unpinned$/,
    );
    expect(() =>
      loadCommittedObjectSet(new URL(`file://${join(dir, 'absent.ts')}`), unpinned),
    ).toThrow(/^object_set_unpinned$/);
  });
  it('the scratch profile and the rehearsal profile accept the object kind', () => {
    expect(REHEARSAL_KINDS).toContain('object');
    expect(() => assertRehearsalInvocation('live-rehearsal', 'plan', 'object', [])).not.toThrow();
    expect(() => assertRehearsalInvocation('live-rehearsal', 'freeze', 'object', [])).toThrow(
      'unexpected_target',
    );
    expect(() => assertRehearsalInvocation('live-rehearsal', 'upload', 'object', [])).toThrow(
      'unexpected_target',
    );
    const target = resolveProfile(
      {
        DATABASE_URL: 'postgres://u:p@localhost:5432/keyif_cv216_scratch_0a1b2c3d',
        CATALOG_IMPORT_SCRATCH_DB: 'keyif_cv216_scratch_0a1b2c3d',
        S3_BUCKET: 'keyif-catalog',
        ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
      },
      'scratch',
    );
    expect(target.database).toBe('keyif_cv216_scratch_0a1b2c3d');
  });
});

describe('CV2-16c1 contracts, latch and batch kinds (§4)', () => {
  const recorder = () => {
    const calls: { sql: string; values: unknown[] }[] = [];
    return {
      calls,
      client: {
        query: async (sql: string, values: unknown[] = []) => {
          calls.push({ sql, values });
          return { rows: [], rowCount: 0 };
        },
      } as unknown as pg.Client,
    };
  };
  it('catalog_source_products:object is a sibling of :surface with the same columns', async () => {
    expect(KIND_INSERT_COLUMNS['catalog_source_products:object']).toEqual(
      KIND_INSERT_COLUMNS['catalog_source_products:surface'],
    );
    const { client, calls } = recorder();
    const row = {
      id: 'a',
      batch_id: 'b',
      source: 'renoda-blender',
      product_key: 'k',
      product_id: 'p',
      record_sha256: 'r',
    };
    await insert(client, 'catalog_source_products', row, 'catalog_source_products:object');
    expect(calls[0]!.sql).toMatch(/INSERT INTO "catalog_source_products"/);
    await expect(
      insert(
        client,
        'catalog_source_products',
        { ...row, family_original_key: null },
        'catalog_source_products:object',
      ),
    ).rejects.toThrow('insert_columns_changed');
    await expect(insert(client, 'products', row, 'catalog_source_products:object')).rejects.toThrow(
      'insert_columns_changed',
    );
  });
  it('the object latch has its own prefix and code', async () => {
    const wave = { selectionSha256: 'a'.repeat(64), reportSha256: 'b'.repeat(64) };
    expect(haltKey(wave, OBJECT_LATCH)).toBe(
      `catalog_import.object_halted.${'a'.repeat(64)}.${'b'.repeat(64)}`,
    );
    expect(haltKey(wave, OBJECT_LATCH)).not.toBe(haltKey(wave, SURFACE_LATCH));
    const client = { query: async () => ({ rows: [{}], rowCount: 1 }) } as unknown as pg.Client;
    await expect(assertBulkNotHalted(client, wave, OBJECT_LATCH)).rejects.toThrow('object_halted');
    expect(objectWaveOf({ setSha256: 'a'.repeat(64), verifyReportSha256: 'b'.repeat(64) })).toEqual(
      wave,
    );
  });
  it('mixed BULK_OBJECT + BULK_SURFACE (or + SEED) kinds are refused before any query', async () => {
    expect(() => assertKindSet(OBJECT_BATCH_KINDS)).not.toThrow();
    expect(() => assertKindSet(SURFACE_BATCH_KINDS)).not.toThrow();
    expect(() => assertKindSet(['BULK_OBJECT', 'BULK_SURFACE'])).toThrow('invalid_arguments');
    expect(() => assertKindSet(['BULK_OBJECT', 'SEED'])).toThrow('invalid_arguments');
    const { client, calls } = recorder();
    const input = {
      batchId: 'b',
      planSha256: 'a'.repeat(64),
      yes: true,
      target: { database: 'x' } as never,
    };
    await expect(rollback(client, input, ['BULK_OBJECT', 'BULK_SURFACE'])).rejects.toThrow(
      'invalid_arguments',
    );
    await expect(
      changeStatus(client, input, 'DEACTIVATE', ['BULK_SURFACE', 'BULK_OBJECT']),
    ).rejects.toThrow('invalid_arguments');
    expect(calls).toHaveLength(0);
  });
  /** A pg stand-in for one BULK_OBJECT batch, answering by statement shape. */
  function batchClient() {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        if (/current_database/.test(sql)) return { rows: [{ db: 'db' }], rowCount: 1 };
        if (/FROM catalog_import_batches WHERE id=\$1 FOR UPDATE/.test(sql))
          return {
            rows: [
              {
                id: 'b',
                kind: 'BULK_OBJECT',
                plan_sha256: 'a'.repeat(64),
                status: 'APPLIED',
                counts: {},
              },
            ],
            rowCount: 1,
          };
        if (/FROM catalog_source_models WHERE batch_id/.test(sql))
          return { rows: [{ product_id: 'p1' }], rowCount: 1 };
        if (/FROM catalog_source_products p JOIN products t/.test(sql))
          return { rows: [{ id: 'sp1', product_id: 'p1' }], rowCount: 1 };
        if (/FROM pg_constraint/.test(sql))
          return {
            rows: [
              'product_variants',
              'favorites',
              'product_reviews',
              'inquiry_threads',
              'model_requests',
              'product_family_members',
              'catalog_source_models',
              'catalog_source_families',
              'product_surface_specs',
              'product_opening_specs',
              'catalog_source_images',
              'catalog_source_textures',
              'products',
              'vendor_members',
              'designs',
              'vendor_profiles',
            ].map((t) => ({ table_name: t, column_name: 'x', width: 1 })),
            rowCount: 1,
          };
        return { rows: [], rowCount: 0 };
      },
    } as unknown as pg.Client;
    const input = {
      batchId: 'b',
      planSha256: 'a'.repeat(64),
      yes: true,
      target: { database: 'db' } as never,
    };
    return { client, calls, input };
  }
  it('changeStatus with OBJECT_BATCH_KINDS binds through catalog_source_models', async () => {
    const { client, calls, input } = batchClient();
    await changeStatus(client, input, 'DEACTIVATE', OBJECT_BATCH_KINDS);
    expect(
      calls.some((s) => /SELECT product_id FROM catalog_source_models WHERE batch_id/.test(s)),
    ).toBe(true);
    expect(
      calls.some((s) => /SELECT product_id FROM catalog_source_products WHERE batch_id/.test(s)),
    ).toBe(false);
  });
  it('rollback with OBJECT_BATCH_KINDS takes the model delete order (source images → models → source product → images → assets → product)', async () => {
    const { client, calls, input } = batchClient();
    const result = await rollback(client, input, OBJECT_BATCH_KINDS);
    expect(result.removed).toEqual(['p1']);
    const deletes = calls
      .filter((s) => s.startsWith('DELETE'))
      .map((s) => /DELETE FROM (\w+)/.exec(s)![1]);
    expect(deletes).toEqual([
      'catalog_source_images',
      'catalog_source_models',
      'catalog_source_products',
      'product_images',
      'assets_3d',
      'products',
    ]);
    expect(calls.some((s) => /catalog_source_textures WHERE source_product_id/.test(s))).toBe(
      false,
    );
  });
});

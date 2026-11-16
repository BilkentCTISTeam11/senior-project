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
  OBJECT_SIZE_TABLE_REC,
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
  OBJECT_WAVE_FILES,
  cavityFacts,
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
  FIXTURE_REC_SPOTS,
  FIXTURE_SPOTS,
  recessedGlb,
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
              'product_curtain_specs',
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

/* ------------------------------------------------------------------------------- CV2-04g S3: the recessed wave */

const REC_PARAMS_PATH = OBJECT_WAVE_FILES.rec.params;
const REC_SET_PATH = OBJECT_WAVE_FILES.rec.set;
/** A repository copy for the `rec` wave: `params-04g.json`, the script and `object-import.ts` with BOTH pin lines at the null placeholder. */
function repoCopyRec() {
  const root = temp('repo-rec');
  for (const rel of [REC_PARAMS_PATH, GENERATOR_SCRIPT_PATH, OBJECT_IMPORT_SOURCE_PATH]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    copyFileSync(join(repo, rel), join(root, rel));
  }
  const source = join(root, OBJECT_IMPORT_SOURCE_PATH);
  writeFileSync(
    source,
    unpinnedObjectImportSource(
      unpinnedObjectImportSource(readFileSync(source, 'utf8'), 'rec'),
      'c1',
    ),
  );
  mkdirSync(dirname(join(root, REC_SET_PATH)), { recursive: true });
  return root;
}
async function frozenRec(assets = FIXTURE_REC_SPOTS, root = repoCopyRec()) {
  const gen = temp('gen-rec');
  const scratch = temp('scratch-rec');
  await writeGenOutput(gen, root, assets, {}, 'params-04g.json');
  const result = await freezeObject({
    expectedImageDigest: FIXTURE_IMAGE_DIGEST,
    repoRoot: root,
    scratch,
    gen,
    wave: 'rec',
  });
  const sourceText = readFileSync(join(root, OBJECT_IMPORT_SOURCE_PATH), 'utf8');
  const m = /rec: \{ setSha256: '([a-f0-9]{64})', verifyReportSha256: '([a-f0-9]{64})' \}/.exec(
    sourceText,
  )!;
  const bytes = readFileSync(join(root, REC_SET_PATH), 'utf8');
  const loaded = loadObjectSet(bytes, { setSha256: m[1]!, verifyReportSha256: m[2]! }, 'rec');
  return { root, gen, scratch, result, loaded, bytes, sourceText };
}

describe('CV2-04g S3 cavity facts (the closed-can measurement)', () => {
  const rec = FIXTURE_REC_SPOTS[1]!.recessed!;
  it('a closed can has a top cap of about the disc of the can radius; an open can has none', async () => {
    const closed = await cavityFacts(await recessedGlb(rec));
    expect(closed!.topRadius).toBeCloseTo(rec.canDiameter / 2, 6);
    // 24-gon inscribed in the circle: area = n/2 r² sin(2π/n) = 0.9886 of the disc.
    expect(closed!.topCapArea).toBeGreaterThan(0.98 * Math.PI * (rec.canDiameter / 2) ** 2);
    expect(closed!.topCapArea).toBeLessThanOrEqual(Math.PI * (rec.canDiameter / 2) ** 2);
    // The Glow lens height (mean y of its vertices) is the plane (flange) + the lens height above it.
    expect(closed!.lensY).toBeCloseTo(rec.flange + rec.glowAbove, 6);
    const deep = FIXTURE_REC_SPOTS.find((a) => a.assetId === 'spot-recd-75')!.recessed!;
    expect((await cavityFacts(await recessedGlb(deep)))!.lensY).toBeCloseTo(0.073, 6);
    const open = await cavityFacts(await recessedGlb({ ...rec, noCap: true }));
    expect(open).not.toBeNull();
    expect(open!.topCapArea).toBe(0);
  });
  it('the silhouette levels: ring Ø at the bottom, flange step, can wall; a cap without a wall or a wrong flange step is cavity_open at freeze', async () => {
    const f = await cavityFacts(await recessedGlb(rec));
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-5;
    expect(f!.levels.some((l) => near(l.y, 0) && near(l.radius, rec.ringDiameter / 2))).toBe(true);
    expect(
      f!.levels.some((l) => near(l.y, rec.flange) && near(l.radius, rec.canDiameter / 2)),
    ).toBe(true);
    const noWall = await cavityFacts(await recessedGlb({ ...rec, noWall: true }));
    expect(noWall!.topCapArea).toBeGreaterThan(0);
    expect(
      noWall!.levels.some((l) => near(l.y, rec.flange) && near(l.radius, rec.canDiameter / 2)),
    ).toBe(false);
    const step = await cavityFacts(await recessedGlb({ ...rec, stepY: rec.flange + 0.005 }));
    expect(step!.levels.some((l) => near(l.y, rec.flange))).toBe(false);
    for (const bad of [{ noWall: true }, { stepY: rec.flange + 0.005 }]) {
      const assets = FIXTURE_REC_SPOTS.map((a, i) =>
        i === 1 ? { ...a, recessed: { ...a.recessed!, ...bad } } : a,
      );
      const failure = await frozenRec(assets).then(
        () => null,
        (error: Error & { cause?: unknown }) => error,
      );
      expect(failure?.cause).toEqual({ assetId: 'spot-rec-100', violations: ['cavity_open'] });
    }
  }, 60_000);
  it('the primary of the fixture is bottom-centre with the recess depth below the model height', async () => {
    const facts = await inspectModelBuffer(await recessedGlb(rec), 'primary.glb', {
      hardReadCap: 16 * 1024 * 1024,
    });
    expect(facts.bounds.min[1]).toBeCloseTo(0, 9);
    expect(facts.bounds.max[1]).toBeCloseTo(rec.height, 6);
    expect(rec.height - rec.flange).toBeCloseTo(0.065, 9);
  });
});

describe('CV2-04g S3 freeze and verify of the rec wave', () => {
  it('freezes the nine recessed fixtures: record recess, two families, 36 objects, the rec pin line only, the sample sheet; verify passes', async () => {
    const { result, loaded, scratch, sourceText, bytes } = await frozenRec();
    expect(result.records).toBe(9);
    expect(result.objects).toBe(36);
    expect(loaded.set.setId).toBe('cv216-04g-spots');
    expect(loaded.set.records.map((r) => [r.assetId, r.price, r.recess])).toEqual([
      ['spot-rec-80', 200, { depth: 0.057, shape: 'CIRCLE' }],
      ['spot-rec-100', 250, { depth: 0.065, shape: 'CIRCLE' }],
      ['spot-rec-120', 350, { depth: 0.069, shape: 'CIRCLE' }],
      ['spot-rec-150', 550, { depth: 0.073, shape: 'CIRCLE' }],
      ['spot-rec-200', 800, { depth: 0.077, shape: 'CIRCLE' }],
      ['spot-recd-60', 100, { depth: 0.085, shape: 'CIRCLE' }],
      ['spot-recd-75', 150, { depth: 0.095, shape: 'CIRCLE' }],
      ['spot-recd-90', 200, { depth: 0.105, shape: 'CIRCLE' }],
      ['spot-recd-110', 300, { depth: 0.12, shape: 'CIRCLE' }],
    ]);
    expect(
      loaded.set.families.map((f) => [f.familyKey, f.anchorAssetId, f.members.length]),
    ).toEqual([
      ['renoda-blender:spot-rec', 'spot-rec-100', 5],
      ['renoda-blender:spot-rec-deep', 'spot-recd-75', 4],
    ]);
    // The c1 pin line is untouched (the null placeholder of the copy), only the rec line moved.
    expect(sourceText).toContain('c1: { setSha256: null, verifyReportSha256: null },');
    expect(sourceText).toContain(`rec: { setSha256: '${result.setSha256}'`);
    expect(sha256(bytes)).toBe(result.setSha256);
    expect(readFileSync(join(scratch, 'out/sample-sheet.html'), 'utf8')).toMatch(
      /gömme derinliği 65 mm/,
    );
    const verified = await verifyObject(scratch, loaded);
    expect(verified).toMatchObject({ ok: true, records: 9, objects: 36 });
    expect(sha256(readFileSync(join(scratch, 'out/verify.json'), 'utf8'))).toBe(
      loaded.verifyReportSha256,
    );
    expect(readFileSync(join(scratch, 'out/verify.json'), 'utf8')).toContain('recessRules');
  }, 120_000);
  it('a deep (Family B) lens outside 60-100 mm or under the top clearance is refused at freeze', async () => {
    const shallow = FIXTURE_REC_SPOTS.map((a) =>
      a.assetId === 'spot-recd-75' ? { ...a, recessed: { ...a.recessed!, glowAbove: 0.04 } } : a,
    );
    const failure = await frozenRec(shallow).then(
      () => null,
      (error: Error & { cause?: unknown }) => error,
    );
    expect(failure?.cause).toEqual({ assetId: 'spot-recd-75', violations: ['cavity_open'] });
  }, 120_000);
  it('an open can (no top cap) is refused at freeze as cavity_open; a wrong depth in the params as object_size_table_mismatch', async () => {
    const open = FIXTURE_REC_SPOTS.map((a, i) =>
      i === 1 ? { ...a, recessed: { ...a.recessed!, noCap: true } } : a,
    );
    const failure = await frozenRec(open).then(
      () => null,
      (error: Error & { cause?: unknown }) => error,
    );
    expect(failure?.message).toBe('object_freeze_verify_failed');
    expect(failure?.cause).toEqual({ assetId: 'spot-rec-100', violations: ['cavity_open'] });
    const root = repoCopyRec();
    const paramsPath = join(root, REC_PARAMS_PATH);
    const params = JSON.parse(readFileSync(paramsPath, 'utf8'));
    params.assets[1].build.recessDepth = 0.066;
    writeFileSync(paramsPath, JSON.stringify(params));
    expect(await code(() => frozenRec(FIXTURE_REC_SPOTS, root))).toBe('object_size_table_mismatch');
    // A second freeze of the same wave is refused (the pin is set), while the c1 wave is unaffected by it.
    const first = await frozenRec();
    const again = await code(() =>
      freezeObject({
        expectedImageDigest: FIXTURE_IMAGE_DIGEST,
        repoRoot: first.root,
        scratch: temp('s2'),
        gen: first.gen,
        wave: 'rec',
      }),
    );
    expect(again).toBe('pin_already_set');
  }, 60_000);
  it('verify fails a tampered recess depth: the record depth is not height − flange (recess_invalid) once frozen bytes are edited', async () => {
    const { loaded, scratch } = await frozenRec();
    const bad = structuredClone(loaded.set);
    bad.records[1]!.recess!.depth = 0.07;
    const failure = await verifyObject(scratch, { ...loaded, set: bad }).then(
      () => null,
      (error: Error & { cause?: { violations: string[] }[] }) => error,
    );
    expect(failure?.message).toBe('object_verify_failed');
    expect(JSON.stringify(failure?.cause)).toContain('recess_invalid');
  }, 60_000);
});

describe('CV2-04g S3 CLI wave selector and the recess insert contract', () => {
  const quiet = () => vi.spyOn(console, 'log').mockImplementation(() => undefined);
  it('--set rec loads the pinned rec set (frozen 2026-11-08; a scratch profile without a database target stops before any connection); --set elsewhere is invalid_arguments', async () => {
    quiet();
    const c = async (argv: string[]) => code(async () => run(argv, {}));
    expect(await c(['plan', '--kind', 'object', '--profile', 'scratch', '--set', 'rec'])).toBe(
      'unexpected_target',
    );
    expect(await c(['plan', '--kind', 'object', '--profile', 'scratch', '--set', 'rec2'])).toBe(
      'invalid_arguments',
    );
    expect(await c(['plan', '--kind', 'bulk', '--set', 'rec'])).toBe('invalid_arguments');
    // The default wave is c1: unchanged (a scratch profile without a database target stops before any connection).
    expect(await c(['plan', '--kind', 'object', '--profile', 'scratch', '--set', 'c1'])).toBe(
      'unexpected_target',
    );
  });
  it('a recessed assets_3d row goes through its own contract with the two recess columns; the base contract refuses them', async () => {
    const base = {
      id: 'a',
      product_id: 'p',
      tier: 'TIER1_TEAM',
      source_format: 'GLB',
      raw_object_key: 'k',
      glb_object_key: 'k',
      glb_url: 'u',
      mobile_glb_url: 'm',
      triangle_count: 1,
      file_size: 1,
      bounds_width: 1,
      bounds_height: 1,
      bounds_depth: 1,
      height_map: null,
      version: 1,
      status: 'VALIDATED',
      is_current: true,
      updated_at: 'x',
    };
    expect(KIND_INSERT_COLUMNS['assets_3d:object-recess']).toEqual([
      ...Object.keys(base),
      'recess_depth',
      'recess_shape',
    ]);
    const sql: string[] = [];
    const client = { query: async (q: string) => void sql.push(q) } as unknown as pg.Client;
    await insert(
      client,
      'assets_3d',
      { ...base, recess_depth: 0.065, recess_shape: 'CIRCLE' },
      'assets_3d:object-recess',
    );
    expect(sql[0]).toMatch(/INSERT INTO "assets_3d" .*"recess_depth","recess_shape"/);
    await expect(
      insert(client, 'assets_3d', { ...base, recess_depth: 0.065, recess_shape: 'CIRCLE' }),
    ).rejects.toThrow('insert_columns_changed');
    await expect(
      insert(client, 'assets_3d', { ...base, recess_depth: 0.065 }, 'assets_3d:object-recess'),
    ).rejects.toThrow('insert_columns_changed');
    // The base contract (every c1/bulk/seed write) is unchanged: it still takes exactly the 18 columns.
    await insert(client, 'assets_3d', base);
  });
  it('the pinned recessed sizes agree between the table and the fixture generator output', () => {
    expect(FIXTURE_REC_SPOTS.map((a) => a.assetId)).toEqual(
      OBJECT_SIZE_TABLE_REC.map((r) => r.assetId),
    );
    expect(OBJECT_SIZE_TABLE.length).toBe(9);
  });
});

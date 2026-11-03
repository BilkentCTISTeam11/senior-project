import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import {
  SURFACE_SET_PINS,
  surfaceIds,
  surfaceUploadPlan,
  type SurfaceSelection,
} from '@keyif/catalog-manifest/surface-import';
import { KIND_INSERT_COLUMNS, insert } from '../src/catalog-import/apply.js';
import { run } from '../src/catalog-import/cli.js';
import { ownSurfaceVariantIds } from '../src/catalog-import/rollback.js';
import { generateTexturedSurface } from '../src/catalog-import/surface.js';
import {
  FIXTURE_PROBE_KEY,
  buildSurfaceFixture,
  fixtureSelection,
  writeSurfaceFixtureDerive,
  type SurfaceFixture,
} from './support/surface-fixtures.js';

/**
 * CV2-16b1b worker units (spec §9.2): the fixture W1b set, the `product_variants:surface` contract, the DB-derived own variant ids of the
 * rollback, `generate --kind surface --set w1b` and the `--set` CLI guards. No database: the DB paths run in the scratch runner.
 */
const repo = new URL('../../../', import.meta.url).pathname;
const dirs: string[] = [];
const temp = (label: string) => {
  const d = mkdtempSync(join(tmpdir(), `cv216-w1b-${label}-`));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
let fixture: SurfaceFixture;
beforeAll(async () => {
  fixture = await buildSurfaceFixture();
}, 60_000);

describe('CV2-16b1b fixture set', () => {
  it('builds the same set twice on this machine; every object is a file; product and variant thumbnails never collide', async () => {
    const again = await buildSurfaceFixture();
    expect(again.text).toBe(fixture.text);
    expect(fixture.loaded.name).toBe('w1b');
    expect(fixture.loaded.set.records).toHaveLength(27);
    for (const o of surfaceUploadPlan(fixture.loaded.set))
      expect(sha256(fixture.files.get(o.sha256)!)).toBe(o.sha256);
    const images = fixture.loaded.set.records.flatMap((r) => r.images.map((i) => i.sha256));
    expect(new Set(images).size).toBe(images.length);
  });
});

describe('CV2-16b1b product_variants:surface contract', () => {
  const row = {
    id: 'v',
    product_id: 'p',
    name: 'Koyu',
    type: 'MATERIAL',
    value: 'https://x/y.webp',
    price_delta: 0,
    available: true,
    sort_order: 0,
    sku: 'RS-parke-1-koyu',
    stock: null,
    min_stock: null,
    lead_time_days: null,
  };
  const fake = () => {
    const calls: string[] = [];
    return Object.assign(
      { query: async (sql: string) => (calls.push(sql), { rows: [], rowCount: 0 }) },
      { calls },
    ) as unknown as pg.Client & { calls: string[] };
  };
  it('pins the columns and refuses a missing or extra column and another table', async () => {
    expect(KIND_INSERT_COLUMNS['product_variants:surface']).toEqual(Object.keys(row));
    const ok = fake();
    await insert(ok, 'product_variants', row, 'product_variants:surface');
    expect(ok.calls[0]).toContain('INSERT INTO "product_variants"');
    const { sku: _s, ...missing } = row;
    void _s;
    await expect(
      insert(fake(), 'product_variants', missing, 'product_variants:surface'),
    ).rejects.toThrow('insert_columns_changed');
    await expect(
      insert(fake(), 'product_variants', { ...row, x: 1 }, 'product_variants:surface'),
    ).rejects.toThrow('insert_columns_changed');
    await expect(
      insert(fake(), 'products', row as never, 'product_variants:surface'),
    ).rejects.toThrow('insert_columns_changed');
  });
});

describe('CV2-16b1b rollback: own variant ids come from the DB', () => {
  it('uuid5(surface:<product_key>:variant:<variant_key>) over the texture rows equals the set ids', async () => {
    const record = fixture.loaded.set.records.find((r) => r.assetId === FIXTURE_PROBE_KEY)!;
    const ids = surfaceIds(record);
    const seen: { sql: string; values: unknown[] }[] = [];
    // The rows the DISTINCT query returns for this source product (variant keys of its texture rows).
    const client = {
      query: async (sql: string, values: unknown[]) => {
        seen.push({ sql, values });
        return {
          rows: [...new Set(record.textures.flatMap((t) => (t.variantKey ? [t.variantKey] : [])))]
            .sort()
            .map((k) => ({ product_key: record.productKey, variant_key: k })),
        };
      },
    } as unknown as pg.Client;
    const own = await ownSurfaceVariantIds(client, ids.sourceProductId);
    expect([...own].sort()).toEqual(Object.values(ids.variantIds).sort());
    expect(seen[0]!.values).toEqual([ids.sourceProductId]);
    expect(seen[0]!.sql).toMatch(/variant_key IS NOT NULL AND sp\.id = \$1/);
  });
});

describe('CV2-16b1b generate --kind surface --set w1b', () => {
  const fakeRepo = () => {
    const root = temp('repo');
    const pkg = join(root, 'packages/catalog-manifest');
    mkdirSync(join(pkg, 'src'), { recursive: true });
    mkdirSync(join(pkg, 'data'), { recursive: true });
    writeFileSync(
      join(pkg, 'src/surface-import.ts'),
      readFileSync(join(repo, 'packages/catalog-manifest/src/surface-import.ts')),
    );
    return root;
  };
  it('writes the set, rewrites only the w1b pin, copies the objects, replaces an old sample sheet; refuses a second run', async () => {
    const root = fakeRepo();
    const input = temp('derive');
    writeSurfaceFixtureDerive(fixture, input);
    const scratch = temp('scratch');
    // Review item 2: an old sheet in the scratch dir is replaced, never kept.
    mkdirSync(join(scratch, 'out'), { recursive: true });
    writeFileSync(join(scratch, 'out/sample-sheet.html'), 'OLD SHEET');
    const selection = fixtureSelection() as unknown as SurfaceSelection;
    const result = await generateTexturedSurface({ repoRoot: root, scratch, input, selection });
    expect(result).toMatchObject({
      records: 27,
      setSha256: fixture.loaded.setSha256,
      verifyReportSha256: fixture.loaded.verifyReportSha256,
      aoSkipped: [],
      integrityGaps: [],
    });
    expect(
      readFileSync(join(root, 'packages/catalog-manifest/data/surface-set-cv216-w1b.json'), 'utf8'),
    ).toBe(fixture.text);
    const source = readFileSync(
      join(root, 'packages/catalog-manifest/src/surface-import.ts'),
      'utf8',
    );
    expect(source).toContain(`w1b: { setSha256: '${fixture.loaded.setSha256}'`);
    expect(source).toContain(`w1a: { setSha256: '${SURFACE_SET_PINS.w1a.setSha256}'`);
    for (const o of surfaceUploadPlan(fixture.loaded.set))
      expect(existsSync(join(scratch, 'objects', `${o.sha256}.webp`))).toBe(true);
    const sheet = readFileSync(join(scratch, 'out/sample-sheet.html'), 'utf8');
    expect(sheet).not.toContain('OLD SHEET');
    expect(sheet).toContain('Meşe Parke Plank');
    await expect(
      generateTexturedSurface({ repoRoot: root, scratch, input, selection }),
    ).rejects.toThrow('generate_exists');
  }, 60_000);
  it('review item 1: refuses without a clean prepare report of this selection, with a missing derive.json or a changed object', async () => {
    const selection = fixtureSelection() as unknown as SurfaceSelection;
    const refuses = async (
      report: Record<string, unknown> | null,
      code: string,
      edit?: (dir: string) => void,
    ) => {
      const input = temp('derive-r');
      writeSurfaceFixtureDerive(fixture, input, report ?? {});
      if (report === null) rmSync(join(input, 'report.json'));
      edit?.(input);
      const root = fakeRepo();
      await expect(
        generateTexturedSurface({ repoRoot: root, scratch: temp('s-r'), input, selection }),
      ).rejects.toThrow(code);
      expect(
        existsSync(join(root, 'packages/catalog-manifest/data/surface-set-cv216-w1b.json')),
      ).toBe(false);
    };
    await refuses(null, 'surface_prepare_report_missing');
    await refuses({ only: 'tiles-fixture-mozaik' }, 'surface_prepare_report_invalid');
    await refuses({ selectionSha256: 'a'.repeat(64) }, 'surface_prepare_report_stale');
    await refuses(
      {
        dropped: [{ key: 'bricks-fixture-beyaz', source: 'ambientcg', failures: ['not_tileable'] }],
      },
      'surface_prepare_dropped',
    );
    await refuses(
      { nearDuplicates: [['b', 'near_duplicate:a']] },
      'surface_prepare_near_duplicates',
    );
    await refuses({ setError: 'x' }, 'surface_prepare_set_error');
    await refuses({}, 'surface_derive_missing', (dir) =>
      rmSync(join(dir, 'ambientcg', 'bricks-fixture-beyaz', 'derive.json')),
    );
    const probe = fixture.loaded.set.records.find((r) => r.assetId === FIXTURE_PROBE_KEY)!;
    const color = probe.textures.find((t) => t.slot === 'color')!;
    await refuses({}, 'surface_object_mismatch', (dir) =>
      writeFileSync(join(dir, 'objects', `${color.sha256}.webp`), Buffer.from('changed')),
    );
  }, 60_000);
});

describe('CV2-16b1b --set CLI guards', () => {
  it('W1b loads from its committed pins and is still refused before any connection; --set is a surface flag with w1a|w1b only', async () => {
    const env = { DATABASE_URL: 'postgresql://u@127.0.0.1:1/keyif_cv216_scratch_00000000' };
    await expect(
      run(['plan', '--kind', 'surface', '--set', 'w1b', '--profile', 'scratch'], env),
    ).rejects.toThrow('unexpected_target'); // pinned set loads; the scratch profile refuses (no CATALOG_IMPORT_SCRATCH_DB)
    await expect(run(['plan', '--kind', 'surface', '--set', 'w1c'], env)).rejects.toThrow(
      'invalid_arguments',
    );
    await expect(run(['plan', '--kind', 'bulk', '--set', 'w1b'], env)).rejects.toThrow(
      'invalid_arguments',
    );
    await expect(run(['plan', '--kind', 'object', '--input', '/x'], env)).rejects.toThrow(
      'invalid_arguments',
    );
    // A seam set must be the named wave.
    await expect(
      run(['plan', '--kind', 'surface', '--profile', 'scratch'], env, {
        surfaceSet: fixture.loaded,
      }),
    ).rejects.toThrow('invalid_arguments');
    // generate --set w1b needs an absolute --input; w1a refuses one; with the committed pins it needs a clean prepare report of the
    // pinned selection before it writes anything.
    const scratch = temp('cli');
    await expect(
      run(
        ['generate', '--kind', 'surface', '--set', 'w1b', '--repo', repo, '--scratch', scratch],
        {},
      ),
    ).rejects.toThrow('invalid_arguments');
    await expect(
      run(
        ['generate', '--kind', 'surface', '--repo', repo, '--scratch', scratch, '--input', '/x'],
        {},
      ),
    ).rejects.toThrow('invalid_arguments');
    await expect(
      run(
        [
          'generate',
          '--kind',
          'surface',
          '--set',
          'w1b',
          '--repo',
          repo,
          '--scratch',
          scratch,
          '--input',
          scratch,
        ],
        {},
      ),
    ).rejects.toThrow('surface_prepare_report_missing');
    await expect(
      run(['verify', '--kind', 'surface', '--set', 'w1b', '--scratch', scratch], {}),
    ).rejects.toThrow('ENOENT'); // pinned: verify re-hashes every object and finds none in an empty scratch
  });
});

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { G3A_ASSET_IDS, stableJson } from '@keyif/catalog-manifest';
import {
  OPENING_DELTA_PINS,
  OPENING_DELTA_PINS_G3A,
  OPENING_SET_DEFAULTS_BYTES,
  OPENING_SETS,
  g1aExpectedSourcesBytes,
  g3aExpectedSourcesBytes,
  loadOpeningDefaults,
  verifyOpeningDelta,
} from '@keyif/catalog-manifest/opening-delta';
import { planSeedImport, SEED_IMPORT_PINS } from '@keyif/catalog-manifest/seed-import';
import { convertOpeningFixtures } from '../catalog/opening-descriptors.js';
import {
  buildOpeningGlb,
  deltaBytes,
  deltaPins,
  openingScenario,
  textileParts,
  verifiedOpeningScenario,
} from '../catalog/testing/opening-fixtures.js';

/** CV2-16g3a: the textile set (33 curtain pairs) through the same delta verifier, loader and planner as the g1a doors. */
const data = (name: string) =>
  readFileSync(new URL(`../../../../packages/catalog-manifest/data/${name}`, import.meta.url));
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};
const CANARY = 'perde-santuk-tul-ekru-200';

describe('g1a stays byte-identical beside the registry', () => {
  it('pins, sources, overlay and the role table are the frozen g1a values', () => {
    expect(OPENING_DELTA_PINS).toEqual({
      openingsSourcesSha256: 'd76738031fffb232fc933ce0d56ff727245adc9b6b179756bcb6cdb5aec72420',
      defaultsSha256: 'b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b',
      selectionSha256: 'c1fedef9d6ad45b0410076113cf25ed67e6bbd5189747098dd4bbebc58c9f6e9',
      manifestSha256: '9bf1b1d4e7bfefec9281e9314f3e505770f0df219ee9a8955032295c62a36507',
      freezeReportSha256: 'b4076145c50c89db55948093ee0253f62d0816ee2e40f169fa9c5b124ecb9590',
      fixReceiptsSha256: '8300eb50c2f2c5756313ae9a6c4dd646c56ed2e503f7641e66c16ee880859f0c',
      handoffSha256: 'e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea',
      uploadPlanSha256: '60110f7f522d9f228deb6767bb55e838e5e0b8469fe679ee743eac43e335a5db',
    });
    expect(sha(g1aExpectedSourcesBytes())).toBe(OPENING_DELTA_PINS.openingsSourcesSha256);
    expect(sha(data('selection-r2-sources/opening-sources-g1a.json'))).toBe(
      OPENING_DELTA_PINS.openingsSourcesSha256,
    );
    expect(sha(OPENING_SET_DEFAULTS_BYTES.g1a)).toBe(OPENING_DELTA_PINS.defaultsSha256);
    expect(sha(data('seed-import-defaults-openings.json'))).toBe(OPENING_DELTA_PINS.defaultsSha256);
    expect(sha(data('category-roles.json'))).toBe(SEED_IMPORT_PINS.categoryRolesSha256);
    expect(OPENING_SETS.g1a.kind).toBe('opening');
    expect(OPENING_SETS.g1a.objectCount).toBe(60);
    expect(OPENING_SETS.g1a.canaryModelIds).toEqual(['kapi-duz-mese-86']);
  });
});

describe('g3a registry', () => {
  it('is a textile set of 33 SIZE products: 33 primary + 33 mobile + 66 images = 132 objects', () => {
    const set = OPENING_SETS.g3a;
    expect(set.kind).toBe('textile');
    expect(set.category).toBe('perde');
    expect(set.familyAxis).toBe('SIZE');
    expect(set.widths).toEqual([1.4, 2.0, 2.8]);
    expect(set.assetIds).toHaveLength(33);
    expect(set.objectCount).toBe(132);
    expect(set.canaryModelIds).toEqual([CANARY]);
    expect(set.families()).toHaveLength(11);
  });
  it('has every pin filled (freeze commit), refuses non-frozen data, and an unknown set is refused', async () => {
    expect(Object.values(OPENING_DELTA_PINS_G3A).every((v) => /^[0-9a-f]{64}$/.test(v ?? ''))).toBe(
      true,
    );
    const { bytes } = await verifiedOpeningScenario({}, 'g3a');
    expect(code(() => verifyOpeningDelta(bytes, undefined, undefined, { set: 'g3a' }))).toMatch(
      /^input_pin_mismatch:/,
    );
    expect(
      code(() => verifyOpeningDelta(bytes, undefined, undefined, { set: 'g9' as 'g1a' })),
    ).toBe('opening_set_unknown');
  });
  it('the committed sources file is exactly the table recompute and pinned in the registry', () => {
    const file = data('selection-r2-sources/opening-sources-g3a.json');
    expect(file.toString('utf8')).toBe(g3aExpectedSourcesBytes());
    expect(sha(file)).toBe(OPENING_SETS.g3a.sourcesSha256);
  });
});

describe('g3a verifyOpeningDelta (synthetic receipts and GLBs)', () => {
  it('verifies 33 records, plans 33 CREATE with 132 pinned objects and 11 SIZE families of 3', async () => {
    const { delta } = await verifiedOpeningScenario({}, 'g3a');
    expect(delta.verified.selected).toHaveLength(33);
    const plan = planSeedImport({ verified: delta.verified, imageFormats: delta.imageFormats });
    expect(plan.records).toHaveLength(33);
    expect(plan.uploadPlan).toHaveLength(132);
    expect(plan.vendors.map((v) => v.slug)).toEqual(['renoda-studyo']);
    for (const record of plan.records) {
      expect(record.anchorType).toBe('WALL');
      expect(record.fixtureType).toBe('NONE');
      expect(record.opening).toBeUndefined();
    }
    for (const s of delta.verified.selected) {
      expect(s.record.opening).toBeUndefined();
      expect(s.record.categorySlug).toBe('perde');
      expect(s.record.role).toBe('opening');
      expect(s.record.source).toBe('renoda-fixture');
    }
    expect(delta.families).toHaveLength(11);
    for (const family of delta.families) {
      expect(family.axis).toBe('SIZE');
      expect(family.members.map((m) => m.label)).toEqual(['140 cm', '200 cm', '280 cm']);
      expect(family.members.filter((m) => m.isDefault)).toHaveLength(1);
      expect(family.anchorProductKey).toBe(family.members[1]!.productKey);
    }
    expect(new Set(delta.families.map((f) => f.familyKey)).size).toBe(11);
    const prices = Object.fromEntries(
      delta.verified.selected.map((s) => [
        s.record.modelId,
        plan.records.find((r) => r.productKey === s.productKey)!.price,
      ]),
    );
    expect(prices).toEqual(
      loadOpeningDefaults(OPENING_SET_DEFAULTS_BYTES.g3a, G3A_ASSET_IDS, OPENING_SETS.g3a)
        .productPrices,
    );
    expect(prices[CANARY]).toBe(1250);
    expect(prices['perde-kadife-fon-zumrut-280']).toBe(3600);
    // the reviewed copy
    const names = new Map(delta.verified.selected.map((s) => [s.record.modelId, s.record.nameTr]));
    expect(names.get(CANARY)).toBe('Şantuk Tül Perde, Ekru — 200 × 250 cm (çift kanat)');
    expect(names.get('perde-kadife-fon-zumrut-280')).toBe(
      'Kadife Fon Perde, Zümrüt — 280 × 250 cm (çift kanat)',
    );
    const canary = delta.verified.selected.find((s) => s.record.modelId === CANARY)!;
    const description = delta.descriptions[canary.modelKey]!;
    for (const part of [
      'tül',
      '1/2,5',
      'büzgü',
      'Çift kanat tek üründür; kanatlar ayrı konumlandırılamaz.',
      'Ray dahil değildir.',
    ])
      expect(description).toContain(part);
    expect(description.length).toBeLessThanOrEqual(600);
  });

  it('writes no shared pin and keeps the role table', () => {
    expect(sha(data('category-roles.json'))).toBe(SEED_IMPORT_PINS.categoryRolesSha256);
    expect(sha(data('seed-import-defaults.json'))).toBe(SEED_IMPORT_PINS.defaultsSha256);
  });

  it('the gate measures the origin against TEXTILE_ORIGIN_RULES: a curtain off the rod line is not admissible', async () => {
    const id = 'perde-keten-fon-bej-200';
    const input = await openingScenario(
      {
        [id]: [
          { material: 'Fabric', min: [-1, 0, 0], max: [1, 2.55, 0.12] }, // z centre 0.06, not 0
        ],
      },
      'g3a',
    );
    const out = await convertOpeningFixtures(input);
    expect(out.admissible).toBe(false);
    const gate = out.freezeReport.gate as {
      seedBlockers: string[];
      records: { id: string; reasons: string[] }[];
    };
    expect(gate.seedBlockers).toEqual([`renoda-fixture:${id}`]);
    expect(gate.records.find((r) => r.id === `renoda-fixture:${id}`)!.reasons).toContain(
      'primary_origin',
    );
  });

  it('refuses a glass-named material on a curtain (loader and gate-side guard)', async () => {
    const input = await openingScenario(
      { [CANARY]: textileParts(CANARY, { material: 'GlassTul' }) },
      'g3a',
    );
    await expect(convertOpeningFixtures(input)).rejects.toThrow('textile_glass_name');
  });

  it('refuses the g1a openings file under the g3a set, and a g3a file under g1a', async () => {
    const g1a = await openingScenario();
    await expect(convertOpeningFixtures({ ...g1a, set: 'g3a' })).rejects.toThrow(
      'opening_sources_pin_mismatch',
    );
    const g3a = await openingScenario({}, 'g3a');
    await expect(convertOpeningFixtures({ ...g3a, set: 'g1a' })).rejects.toThrow(
      'opening_sources_pin_mismatch',
    );
  });

  it('refuses a record whose manifest gained an opening block (re-pinned manifest)', async () => {
    const { bytes, pins, out } = await verifiedOpeningScenario({}, 'g3a');
    const manifest = JSON.parse(out.files.manifest) as { records: Record<string, unknown>[] }[];
    manifest[0]!.records[0]!.opening = {
      type: 'DOOR',
      operation: 'SINGLE_LEAF',
      nominal: { width: 1, height: 2 },
      glazed: false,
      glassMeshes: [],
      materialNames: ['Fabric'],
      sillHeight: 0,
    };
    const file = Buffer.from(stableJson(manifest));
    expect(
      code(() =>
        verifyOpeningDelta(
          { ...bytes, manifest: file },
          { ...pins, manifestSha256: sha(file) },
          undefined,
          { set: 'g3a' },
        ),
      ),
    ).toMatch(/opening_block_unexpected|gate_recompute_mismatch/);
  });

  it('refuses a changed input byte for every pinned file', async () => {
    const { bytes, pins } = await verifiedOpeningScenario({}, 'g3a');
    const tamper = (b: Uint8Array) => Buffer.concat([Buffer.from(b), Buffer.from('\n')]);
    for (const [key, name] of [
      ['manifest', 'manifest'],
      ['selection', 'selection'],
      ['freezeReport', 'freeze_report'],
      ['openingsSources', 'openings_sources'],
      ['fixReceipts', 'fix_receipts'],
    ] as const)
      expect(
        code(() =>
          verifyOpeningDelta({ ...bytes, [key]: tamper(bytes[key]) }, pins, undefined, {
            set: 'g3a',
          }),
        ),
      ).toBe(`input_pin_mismatch:${name}`);
  });

  it('refuses sources drift and row mutations (re-pinned file)', async () => {
    const { bytes, pins } = await verifiedOpeningScenario({}, 'g3a');
    const rows = JSON.parse(Buffer.from(bytes.openingsSources).toString('utf8')) as Record<
      string,
      unknown
    >[];
    const run = (file: Buffer) =>
      code(() =>
        verifyOpeningDelta(
          { ...bytes, openingsSources: file },
          { ...pins, openingsSourcesSha256: sha(file) },
          undefined,
          { set: 'g3a' },
        ),
      );
    expect(run(Buffer.from(JSON.stringify(rows.slice(1))))).toBe(
      'opening_fixture_selection_mismatch',
    );
    expect(
      run(Buffer.from(JSON.stringify(rows.map((r, i) => (i ? r : { ...r, exclusion: 'x' }))))),
    ).toBe('opening_fixture_selection_mismatch');
    expect(
      run(
        Buffer.from(
          JSON.stringify(
            rows.map((r, i) =>
              i ? r : { ...r, params: { ...(r.params as object), fullness: 3 } },
            ),
          ),
        ),
      ),
    ).toBe('opening_fixture_selection_mismatch');
    // a valid-looking file that is not the generated bytes
    expect(run(Buffer.from(JSON.stringify(rows, null, 4)))).toBe('opening_sources_drift');
  });

  it('validates the g3a price overlay: band, multiples of 50, missing/extra keys and strictly increasing widths', () => {
    const base = JSON.parse(OPENING_SET_DEFAULTS_BYTES.g3a) as {
      productPrices: Record<string, number>;
    };
    const run = (mutate: (d: typeof base) => void) => {
      const copy = structuredClone(base);
      mutate(copy);
      return code(() => loadOpeningDefaults(JSON.stringify(copy), G3A_ASSET_IDS, OPENING_SETS.g3a));
    };
    expect(run(() => undefined)).toBeNull();
    expect(run((d) => delete d.productPrices[CANARY])).toBe('opening_price_missing');
    expect(run((d) => (d.productPrices['curtain-extra'] = 900))).toBe('opening_price_unknown');
    expect(run((d) => (d.productPrices[CANARY] = 1275))).toBe('opening_price_invalid');
    expect(run((d) => (d.productPrices[CANARY] = 450))).toBe('opening_price_invalid');
    expect(run((d) => (d.productPrices[CANARY] = 5050))).toBe('opening_price_invalid');
    expect(run((d) => (d.productPrices['perde-santuk-tul-ekru-280'] = 1250))).toBe(
      'opening_price_not_increasing',
    );
    expect(run((d) => (d.productPrices['perde-santuk-tul-ekru-140'] = 1250))).toBe(
      'opening_price_not_increasing',
    );
    expect(Object.keys(base.productPrices).sort()).toEqual([...G3A_ASSET_IDS].sort());
    // the g1a overlay is not accepted for g3a, nor the reverse
    expect(
      code(() =>
        loadOpeningDefaults(OPENING_SET_DEFAULTS_BYTES.g1a, G3A_ASSET_IDS, OPENING_SETS.g3a),
      ),
    ).toBe('opening_defaults_invalid');
    expect(code(() => loadOpeningDefaults(OPENING_SET_DEFAULTS_BYTES.g3a))).toBe(
      'opening_defaults_invalid',
    );
  });
});

void buildOpeningGlb;
void deltaBytes;
void deltaPins;

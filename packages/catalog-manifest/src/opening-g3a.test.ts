import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AXIS_MAPPING,
  CategoryRolesSchema,
  DEFAULT_LIMITS,
  G3A_ASSET_IDS,
  G3A_CANARY_ASSET_IDS,
  G3A_FIXTURE_SET,
  G3A_LOOK_FACTS,
  OPENING_KIND_CATEGORY,
  TEXTILE_ORIGIN_RULES,
  createSelection,
  evaluateGate,
  g3aAssetId,
  g3aAssetParts,
  hasBrandToken,
  isTextileSetRecord,
  sha256,
  type CatalogManifest,
  type CatalogRecord,
} from './index';
import {
  g3aDescriptionTr,
  g3aExpectedSourcesBytes,
  g3aFamilies,
  g3aFamilyKey,
  g3aNameTr,
  g3aOpeningReceipts,
  g3aPriceViolations,
  g3aReviewedPrices,
  g3aSourceRow,
  g3aSourceRowsFromReceipts,
  g3aSourcesBytes,
  g3aSourcesDrift,
  validateTextileFixtureRows,
  G3A_PRICE_BAND,
  G3A_TUL_ALPHA,
  G3A_TUL_ALPHA_MAX,
  type G3aGeneratorReceipt,
} from './opening-g3a';
import { OPENING_SETS, openingSetOf, openingSetOfModel } from './opening-sets';
import { OPENING_FIXTURE_SOURCES_SHA256 } from './fixture-policy';
import { SEED_IMPORT_PINS } from './seed-import';

const data = (name: string) => readFileSync(new URL(`../data/${name}`, import.meta.url));
const rolesBytes = data('category-roles.json');
const roles = CategoryRolesSchema.parse(JSON.parse(rolesBytes.toString()));
const leaves = Object.keys(roles);
const hash = sha256('source');
const artifact = { path: 'CV2-03-assets-handoff.md', sha256: hash };
const scaleHash = sha256('generator-params');
const scaleArtifact = { path: 'scale.json', sha256: scaleHash, kind: 'generator_params' as const };
const licence = {
  id: 'CC0-1.0',
  termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  attribution: 'Renoda, CC0',
  changes: 'none',
  author: 'Renoda',
  sourceUrl: 'https://renoda.app/credits',
};
const CANARY = 'perde-santuk-tul-ekru-200';

type Tuple = [number, number, number];
/** A curtain pair record: 2.0 x 2.55 x 0.12, bottom-centre on the rod line (z centre 0), no opening block. */
function curtainRecord(overrides: Partial<CatalogRecord> = {}): CatalogRecord {
  const bounds = { min: [-1, 0, -0.06] as Tuple, max: [1, 2.55, 0.06] as Tuple };
  const asset = (path: string) => ({
    path,
    sha256: sha256(path),
    bytes: 100,
    triangles: 10,
    maxTexturePx: 0,
    unreadableTexture: false,
    pbr: { everyPrimitiveHasMaterial: true, unlit: false, materialCount: 1, primitiveCount: 1 },
    bounds,
    origin: 'measured_bounds' as const,
    front: { value: '+Z', artifactSha256: hash },
  });
  return {
    source: 'renoda-fixture',
    familyKey: `renoda-fixture:family:${'a'.repeat(32)}`,
    modelId: CANARY,
    selectedSeed: true,
    status: 'ok',
    categorySlug: 'perde',
    role: 'opening',
    mount: 'wall',
    privateSourceName: CANARY,
    facts: 'inspected',
    dimensions: { width: 2, height: 2.55, depth: 0.12 },
    axisMapping: AXIS_MAPPING,
    scaleBasis: {
      kind: 'generator_params',
      values: { width: 2, height: 2.55, depth: 0.12 },
      axisOrder: AXIS_MAPPING,
      evidenceSha256: scaleHash,
    },
    primary: asset('primary.glb'),
    mobile: asset('mobile.glb'),
    images: [1, 2].map((n) => ({
      path: `${n}.png`,
      bytes: 100,
      sha256: sha256(String(n)),
      width: 800,
      height: 900,
      role: n === 1 ? ('studio_render' as const) : ('room_render' as const),
      licence: structuredClone(licence),
    })),
    modelProvenance: {
      licence: structuredClone(licence),
      appearance: { value: 'handoff-described appearance', artifactSha256: hash },
      generator: {
        name: 'gen_textile.py',
        termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      },
    },
    ...overrides,
  };
}
function gate(input: CatalogRecord) {
  const record = { ...input, familyKey: `${input.source}:family:${'a'.repeat(32)}` };
  const m: CatalogManifest = {
    schemaVersion: 1,
    sourceSet: record.source,
    revision: 'r1',
    sourceArtifacts: [artifact, scaleArtifact],
    records: [record],
  };
  return evaluateGate(
    [m],
    createSelection([m], 'r1', [artifact, scaleArtifact]),
    DEFAULT_LIMITS,
    roles,
    leaves,
    hash,
  ).records[0]!;
}
const withBounds = (min: Tuple, max: Tuple) => {
  const base = curtainRecord();
  return curtainRecord({
    primary: { ...base.primary!, bounds: { min, max } },
    mobile: { ...(base.mobile as NonNullable<CatalogRecord['primary']>), bounds: { min, max } },
  });
};

describe('CV2-16g3a tables', () => {
  it('has 33 assets: 4 looks, 11 look x colour families, widths 140/200/280, length 250', () => {
    expect(G3A_ASSET_IDS).toHaveLength(33);
    expect(new Set(G3A_ASSET_IDS).size).toBe(33);
    expect(Object.keys(G3A_LOOK_FACTS)).toEqual([
      'santuk-tul',
      'kruse-tul',
      'keten-fon',
      'kadife-fon',
    ]);
    expect(g3aAssetId('kadife-fon', 'zumrut', 280)).toBe('perde-kadife-fon-zumrut-280');
    expect(g3aAssetParts('perde-keten-fon-acik-gri-140')).toEqual({
      look: 'keten-fon',
      colour: 'acik-gri',
      widthCm: 140,
    });
    expect(g3aAssetParts('perde-keten-fon-acik-gri-150')).toBeNull();
    expect(G3A_CANARY_ASSET_IDS).toEqual([CANARY]);
    for (const e of Object.values(G3A_FIXTURE_SET)) {
      expect(e.length).toBe(2.5);
      expect([1.4, 2, 2.8]).toContain(e.width);
      expect(e.category).toBe('perde');
    }
    const heading = (look: string) => G3A_LOOK_FACTS[look]!.heading;
    expect([
      heading('santuk-tul'),
      heading('kruse-tul'),
      heading('keten-fon'),
      heading('kadife-fon'),
    ]).toEqual(['buzgu', 'kruse', 'buzgu', 'dalga']);
  });

  it('builds 11 SIZE families of three with the shared key sha256("g3a:look:colour")[:32]', () => {
    const families = g3aFamilies();
    expect(families).toHaveLength(11);
    expect(new Set(families.map((f) => f.familyKey)).size).toBe(11);
    expect(g3aFamilyKey('santuk-tul', 'ekru')).toBe(
      `renoda-fixture:family:${createHash('sha256').update('g3a:santuk-tul:ekru').digest('hex').slice(0, 32)}`,
    );
    for (const family of families) {
      expect(family.members.map((m) => m.label)).toEqual(['140 cm', '200 cm', '280 cm']);
      expect(family.members.map((m) => m.isDefault)).toEqual([false, true, false]);
      expect(family.members.map((m) => m.sortOrder)).toEqual([0, 1, 2]);
    }
    expect(families.flatMap((f) => f.members.map((m) => m.modelId)).sort()).toEqual(
      [...G3A_ASSET_IDS].sort(),
    );
  });

  it('names and descriptions carry the reviewed Turkish copy and no brand token', () => {
    expect(g3aNameTr(CANARY)).toBe('Şantuk Tül Perde, Ekru — 200 × 250 cm (çift kanat)');
    expect(g3aNameTr('perde-kadife-fon-zumrut-280')).toBe(
      'Kadife Fon Perde, Zümrüt — 280 × 250 cm (çift kanat)',
    );
    expect(g3aNameTr('perde-keten-fon-acik-gri-140')).toBe(
      'Keten Fon Perde, Açık Gri — 140 × 250 cm (çift kanat)',
    );
    expect(() => g3aNameTr('perde-x-y-200')).toThrow('opening_name_unmapped');
    for (const id of G3A_ASSET_IDS) {
      expect(hasBrandToken(g3aNameTr(id))).toBe(false);
      const text = g3aDescriptionTr(id);
      expect(hasBrandToken(text)).toBe(false);
      expect(text.length).toBeLessThanOrEqual(600);
      expect(text).toContain('Çift kanat tek üründür; kanatlar ayrı konumlandırılamaz.');
      expect(text).toContain('Ray dahil değildir.');
      expect(text).toMatch(/Pile oranı 1\/2(,5)?, /);
    }
    expect(g3aDescriptionTr('perde-kadife-fon-gri-200')).toContain('dalga (wave) başlık');
    expect(g3aDescriptionTr('perde-kruse-tul-beyaz-200')).toContain('kruşe (halkalı) başlık');
  });

  it('prices follow the reviewed table and the verifier rules', () => {
    const prices = g3aReviewedPrices();
    expect(Object.keys(prices)).toHaveLength(33);
    expect(g3aPriceViolations(prices)).toEqual([]);
    const row = (look: string, colour: string) =>
      [140, 200, 280].map((w) => prices[g3aAssetId(look, colour, w)]);
    expect(row('santuk-tul', 'ekru')).toEqual([900, 1250, 1700]);
    expect(row('kruse-tul', 'beyaz')).toEqual([1000, 1400, 1900]);
    expect(row('keten-fon', 'bej')).toEqual([1800, 2200, 2900]);
    expect(row('kadife-fon', 'gri')).toEqual([2100, 2800, 3600]);
    expect(G3A_PRICE_BAND).toEqual({ min: 500, max: 5000 });
    const mutate = (fn: (p: Record<string, number>) => void) => {
      const copy = { ...prices };
      fn(copy);
      return g3aPriceViolations(copy);
    };
    expect(mutate((p) => delete p[CANARY])).toEqual(['opening_price_missing']);
    expect(mutate((p) => (p.extra = 900))).toEqual(['opening_price_unknown']);
    expect(mutate((p) => (p[CANARY] = 1275))).toEqual(['opening_price_invalid']);
    expect(mutate((p) => (p['perde-santuk-tul-ekru-280'] = 5050))).toEqual([
      'opening_price_invalid',
    ]);
    expect(mutate((p) => (p['perde-santuk-tul-ekru-280'] = 1250))).toEqual([
      'opening_price_not_increasing',
    ]);
  });

  it('every price sits inside the pair band derived from CV2-16g section 5 (tul per panel 250-1850, fon 900-2500, doubled for a pair)', () => {
    for (const [id, price] of Object.entries(g3aReviewedPrices())) {
      const layer = G3A_FIXTURE_SET[id]!.layer;
      expect(price).toBeGreaterThanOrEqual(G3A_PRICE_BAND.min);
      expect(price).toBeLessThanOrEqual(G3A_PRICE_BAND.max);
      if (layer === 'tul') {
        expect(price).toBeGreaterThanOrEqual(2 * 250);
        expect(price).toBeLessThanOrEqual(2 * 1850);
      } else {
        expect(price).toBeGreaterThanOrEqual(2 * 900);
        expect(price).toBeLessThanOrEqual(2 * 2500);
      }
    }
    expect(g3aReviewedPrices()['perde-keten-fon-bej-140']).toBe(1800);
  });
});

describe('CV2-16g3a sources and receipts', () => {
  const receipt = (id: string, over: Partial<G3aGeneratorReceipt['measured']> = {}) => {
    const widthCm = g3aAssetParts(id)!.widthCm;
    return {
      assetId: id,
      blender: '4.2.3',
      imageDigest: `sha256:${sha256('image')}`,
      paramsSha256: sha256('params-16g-g3a.json'),
      scriptSha256: sha256('gen_textile.py'),
      outputs: [{ path: `${id}.glb`, sha256: sha256(`glb:${id}`), bytes: 1000 }],
      measured: {
        width: widthCm / 100 + 0.02,
        height: 2.55,
        depth: 0.12,
        min: [-widthCm / 200, 0, -0.06] as Tuple,
        max: [widthCm / 200, 2.55, 0.06] as Tuple,
        rodOffsetZ: 0.01,
        headingTopToRingCentre: 0.02,
        triangles: 14000,
        ...over,
      },
    } satisfies G3aGeneratorReceipt;
  };
  const receipts = () => G3A_ASSET_IDS.map((id) => receipt(id));

  it('accepts the measured bounds in the generator shape (measured.outer)', () => {
    const rs = G3A_ASSET_IDS.map((id) => {
      const r = receipt(id);
      const { width, height, depth, ...rest } = r.measured;
      return {
        ...r,
        measured: { ...rest, outer: { width: width!, height: height!, depth: depth! } },
      };
    });
    expect(g3aSourcesBytes(g3aSourceRowsFromReceipts(rs))).toBe(g3aExpectedSourcesBytes());
    const bad = rs.map((r, i) =>
      i === 0
        ? { ...r, measured: { ...r.measured, outer: { width: 9, height: 2.55, depth: 0.1 } } }
        : r,
    );
    expect(() => g3aSourceRowsFromReceipts(bad)).toThrow('opening_receipt_mismatch');
  });

  it('the committed sources file is exactly the table recompute (drift refused)', () => {
    const file = data('selection-r2-sources/opening-sources-g3a.json').toString('utf8');
    expect(file).toBe(g3aExpectedSourcesBytes());
    expect(g3aSourcesDrift(file)).toBeNull();
    expect(g3aSourcesDrift(file.replace('"fullness": 2,', '"fullness": 3,'))).toBe(
      'opening_sources_drift',
    );
    expect(g3aSourcesDrift(file.trimEnd())).toBe('opening_sources_drift');
    expect(g3aSourceRow(CANARY).params).toEqual({
      colour: 'ekru',
      fullness: 2.5,
      heading: 'buzgu',
      length: 250,
      look: 'santuk-tul',
      width: 200,
    });
  });

  it('builds the rows from plausible receipts, refusing every disagreement', () => {
    expect(g3aSourcesBytes(g3aSourceRowsFromReceipts(receipts()))).toBe(g3aExpectedSourcesBytes());
    const bad = (fn: (r: G3aGeneratorReceipt[]) => void) => {
      const list = receipts();
      fn(list);
      return () => g3aSourceRowsFromReceipts(list);
    };
    expect(bad((r) => r.pop())).toThrow('opening_receipt_mismatch');
    expect(bad((r) => (r[0] = { ...r[0]!, assetId: 'perde-unknown-x-200' }))).toThrow(
      'opening_receipt_mismatch',
    );
    expect(bad((r) => (r[1] = receipt(r[1]!.assetId, { width: 3.5 })))).toThrow(
      'opening_receipt_mismatch',
    );
    expect(bad((r) => (r[1] = receipt(r[1]!.assetId, { height: 3.1 })))).toThrow(
      'opening_receipt_mismatch',
    );
    expect(bad((r) => (r[1] = receipt(r[1]!.assetId, { depth: 0.4 })))).toThrow(
      'opening_receipt_mismatch',
    );
    expect(bad((r) => (r[1] = receipt(r[1]!.assetId, { triangles: 30000 })))).toThrow(
      'opening_receipt_mismatch',
    );
    expect(bad((r) => (r[1] = receipt(r[1]!.assetId, { min: [-1, 0.2, -0.06] as Tuple })))).toThrow(
      'opening_receipt_mismatch',
    );
  });

  it('refuses a dry-run receipt when building the rows too (no --receipts-out needed)', () => {
    const dry = receipts();
    dry[3] = { ...dry[3]!, dryRun: true };
    expect(() => g3aSourceRowsFromReceipts(dry)).toThrow('opening_receipt_dry_run');
    const local = receipts();
    local[3] = { ...local[3]!, imageDigest: 'local-dry-run' };
    expect(() => g3aSourceRowsFromReceipts(local)).toThrow('opening_receipt_dry_run');
  });

  it('keeps the tul alpha below the web glass threshold (0.9)', () => {
    expect(G3A_TUL_ALPHA).toBe(0.85);
    expect(G3A_TUL_ALPHA).toBeLessThan(G3A_TUL_ALPHA_MAX);
    expect(G3A_TUL_ALPHA_MAX).toBe(0.9);
  });

  it('aggregates generated receipts (inputGlbSha256 null) and refuses a dry run', () => {
    const file = g3aOpeningReceipts(receipts());
    expect(file.receipts).toHaveLength(33);
    expect(file.receipts.every((r) => r.inputGlbSha256 === null)).toBe(true);
    expect(file.receipts.map((r) => r.assetId)).toEqual([...G3A_ASSET_IDS].sort());
    expect(file.receipts[0]!.transform).toContain('gen_textile.py');
    const dry = receipts();
    dry[0] = { ...dry[0]!, dryRun: true };
    expect(() => g3aOpeningReceipts(dry)).toThrow('opening_receipt_dry_run');
    const local = receipts();
    local[0] = { ...local[0]!, imageDigest: 'local-dry-run' };
    expect(() => g3aOpeningReceipts(local)).toThrow('opening_receipt_dry_run');
    const noGlb = receipts();
    noGlb[0] = { ...noGlb[0]!, outputs: [] };
    expect(() => g3aOpeningReceipts(noGlb)).toThrow('opening_receipt_mismatch');
  });

  it('validates the source rows (exactly the 33 reviewed rows)', () => {
    const rows = G3A_ASSET_IDS.map((id) => g3aSourceRow(id));
    expect(() => validateTextileFixtureRows(rows)).not.toThrow();
    for (const mutated of [
      rows.slice(1),
      [...rows, rows[0]!],
      rows.map((r, i) => (i ? r : { ...r, exclusion: 'x' })),
      rows.map((r, i) => (i ? r : { ...r, kind: 'door' })),
      rows.map((r, i) => (i ? r : { ...r, category: 'kapi' })),
      rows.map((r, i) => (i ? r : { ...r, params: { ...r.params, heading: 'kruse' } })),
    ])
      expect(() => validateTextileFixtureRows(mutated)).toThrow(
        'opening_fixture_selection_mismatch',
      );
  });
});

describe('CV2-16g3a registry', () => {
  it('registers g1a (opening) and g3a (textile); an unknown set is refused', () => {
    expect(openingSetOf(undefined).name).toBe('g1a');
    expect(openingSetOf('g3a')).toBe(OPENING_SETS.g3a);
    expect(() => openingSetOf('g2')).toThrow('opening_set_unknown');
    expect(() => openingSetOf('__proto__')).toThrow('opening_set_unknown');
    expect(OPENING_SETS.g3a).toMatchObject({
      kind: 'textile',
      category: 'perde',
      familyAxis: 'SIZE',
      widths: [1.4, 2.0, 2.8],
      objectCount: 132,
    });
    expect(OPENING_SETS.g1a).toMatchObject({ kind: 'opening', objectCount: 60 });
    expect(OPENING_SETS.g1a.sourcesSha256).toBe(OPENING_FIXTURE_SOURCES_SHA256);
    expect(openingSetOfModel(CANARY)?.name).toBe('g3a');
    expect(openingSetOfModel('kapi-duz-mese-86')?.name).toBe('g1a');
    expect(openingSetOfModel('nope')).toBeNull();
    expect(OPENING_KIND_CATEGORY.curtain).toBe('perde');
  });
});

describe('CV2-16g3a gate: textile-set records', () => {
  it('admits a bottom-centre curtain pair without an opening block (role_unsupported lifted for the set only)', () => {
    const row = gate(curtainRecord());
    expect(row.reasons).toEqual([]);
    expect(row.admitted).toBe(true);
    expect(isTextileSetRecord(curtainRecord())).toBe(true);
    expect(TEXTILE_ORIGIN_RULES).toEqual({ perde: { wall: 'bottom-centre' } });
  });

  it('does not lift anything for a perde record outside the registered set', () => {
    const row = gate(
      curtainRecord({ modelId: 'perde-santuk-tul-ekru-999', privateSourceName: 'x' }),
    );
    expect(row.admitted).toBe(false);
    expect(row.reasons).toContain('role_unsupported');
    // the pinned table row for perde (abo/renoda-fixture back-bottom) is NOT what decides a set record
    const abo = gate(curtainRecord({ source: 'abo' }));
    expect(abo.admitted).toBe(false);
    expect(abo.reasons).toContain('role_unsupported');
  });

  it('does not lift a set id placed in another category', () => {
    const row = gate(curtainRecord({ categorySlug: 'kapi' }));
    expect(row.admitted).toBe(false);
    // in kapi it is an opening fixture by the pinned table: it then needs (and lacks) the opening block
    expect(row.reasons).toContain('opening_block_missing');
  });

  it('measures the origin: a curtain off the rod line, or lifted, is refused', () => {
    expect(gate(withBounds([-1, 0, 0], [1, 2.55, 0.12])).reasons).toContain('primary_origin');
    expect(gate(withBounds([-1, 0.1, -0.06], [1, 2.65, 0.06])).reasons).toContain('primary_origin');
    expect(gate(withBounds([-0.9, 0, -0.06], [1.1, 2.55, 0.06])).reasons).toContain(
      'primary_origin',
    );
  });

  it('refuses a declared originPolicy on a textile record (origin_policy_unexpected)', () => {
    const row = gate(
      curtainRecord({
        originPolicy: { policy: 'editor_bbox_bottom_center', a04ReceiptSha256: sha256('a04') },
      }),
    );
    expect(row.reasons).toContain('origin_policy_unexpected');
    expect(row.admitted).toBe(false);
  });

  it('refuses an opening block on a textile record (opening_block_unexpected)', () => {
    const row = gate(
      curtainRecord({
        opening: {
          type: 'DOOR',
          operation: 'SINGLE_LEAF',
          nominal: { width: 1, height: 2 },
          glazed: false,
          glassMeshes: [],
          materialNames: ['Fabric'],
        },
      }),
    );
    expect(row.reasons).toContain('opening_block_unexpected');
  });

  it('edits no shared pin: category-roles.json is byte-identical to its pin', () => {
    expect(sha256(rolesBytes)).toBe(SEED_IMPORT_PINS.categoryRolesSha256);
    expect(roles.perde!.originRules.wall!['renoda-fixture']).toBe('back-bottom');
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CategoryRolesSchema,
  derivePublicName,
  hasBrandToken,
  ScaleEvidenceInputSchema,
  RecordSchema,
  SEED_SELECTION_POLICY,
  REVIEWED_ABO_CURTAIN_MODEL_IDS,
  adaptAbo,
  adaptFixtures,
  adaptSam,
  AXIS_MAPPING,
  createAboRegistry,
  createSelection,
  DEFAULT_LIMITS,
  evaluateGate,
  indexRegistry,
  ManifestSchema,
  normalizeStatus,
  SelectionSchema,
  sha256,
  stableJson,
  withinScale,
  type AdapterContext,
  type CatalogManifest,
  type CategoryRoles,
  type CatalogRecord,
} from './index';
const hash = sha256('source');
const artifact = { path: 'CV2-03-assets-handoff.md', sha256: hash };
const roles: CategoryRoles = {
  chair: {
    role: 'object',
    mounts: ['floor'],
    defaultMount: 'floor',
    originRules: {
      floor: {
        abo: 'bottom-centre',
        'renoda-fixture': 'bottom-centre',
        'renoda-sam3d': 'bottom-centre',
      },
    },
  },
};
const ctx: AdapterContext = {
  revision: 'r1',
  sourceArtifacts: [artifact],
  categoryRoles: roles,
  scaleEvidenceSha256: hash,
};
const licence = {
  id: 'CC-BY-4.0',
  termsUrl: 'https://creativecommons.org/licenses/by/4.0/',
  attribution: 'Amazon.com — CC BY 4.0, edited',
  changes: 'Edited',
  author: 'Amazon.com',
  sourceUrl: 'https://example.test/source',
};
export function validRecord(): CatalogRecord {
  const primary = {
    path: 'primary.glb',
    sha256: sha256('primary'),
    bytes: 100,
    triangles: 10,
    maxTexturePx: 0,
    unreadableTexture: false,
    pbr: { everyPrimitiveHasMaterial: true, unlit: false, materialCount: 1, primitiveCount: 1 },
    bounds: {
      min: [-0.5, 0, -0.5] as [number, number, number],
      max: [0.5, 1, 0.5] as [number, number, number],
    },
    origin: 'measured_bounds' as const,
    front: { value: '+Z', artifactSha256: hash },
  };
  return {
    source: 'abo',
    familyKey: `abo:family:${'a'.repeat(32)}`,
    modelId: 'm',
    upstreamItemId: 'different-item',
    categorySlug: 'chair',
    role: 'object',
    mount: 'floor',
    selectedSeed: true,
    status: 'ok',
    privateSourceName: 'private Amazon name',
    nameTr: 'Sandalye',
    descriptionTr: 'Ahşap sandalye.',
    facts: 'inspected',
    dimensions: { width: 1, height: 1, depth: 1 },
    axisMapping: AXIS_MAPPING,
    scaleBasis: {
      kind: 'source_model_extent',
      values: { width: 1, height: 1, depth: 1 },
      axisOrder: AXIS_MAPPING,
      evidenceSha256: hash,
    },
    primary,
    mobile: { ...structuredClone(primary), path: 'mobile.glb', sha256: sha256('mobile') },
    images: [1, 2].map((n) => ({
      path: `${n}.png`,
      bytes: 100,
      sha256: sha256(String(n)),
      width: 800,
      height: 900,
      role: 'catalogue_photo' as const,
      licence: structuredClone(licence),
    })),
    modelProvenance: {
      licence: structuredClone(licence),
      appearance: { value: 'handoff-described appearance', artifactSha256: hash },
    },
  };
}
function manifest(records = [validRecord()]): CatalogManifest {
  return {
    schemaVersion: 1,
    sourceSet: 'abo',
    revision: 'r1',
    sourceArtifacts: [artifact],
    records,
  };
}
function gate(row = validRecord(), table = roles, leaves = ['chair']) {
  const m = manifest([row]);
  return evaluateGate(
    [m],
    createSelection([m], 'r1', [artifact]),
    DEFAULT_LIMITS,
    table,
    leaves,
    hash,
  );
}
describe('manifest and admission contracts', () => {
  it('accepts a complete measured record and reports attestation limits', () => {
    const report = gate();
    expect(report.seedAdmissible).toBe(true);
    expect(report.admitted).toBe(1);
    expect(report.records[0]?.scaleEvidence).toBe('dataset-attested-not-real-world-size');
    expect(report.evidencePolicy.nearDuplicateImagesDetected).toBe(false);
  });
  it('rejects schema versions, source mismatches, duplicate identities and invalid metrics', () => {
    expect(ManifestSchema.safeParse({ ...manifest(), schemaVersion: 2 }).success).toBe(false);
    const m = manifest();
    m.records[0]!.source = 'renoda-sam3d';
    expect(ManifestSchema.safeParse(m).success).toBe(false);
    expect(ManifestSchema.safeParse(manifest([validRecord(), validRecord()])).success).toBe(false);
    const r = validRecord();
    r.primary!.bytes = Infinity;
    expect(ManifestSchema.safeParse(manifest([r])).success).toBe(false);
    expect(
      SelectionSchema.safeParse({
        ...createSelection([manifest()], 'r', [artifact]),
        records: [
          { source: 'abo', modelId: 'm' },
          { source: 'abo', modelId: 'm' },
        ],
      }).success,
    ).toBe(false);
  });
  it.each([
    [49999, true],
    [50000, true],
    [50001, false],
  ])('triangles %i accepted=%s', (value, accepted) => {
    const r = validRecord();
    r.primary!.triangles = value;
    expect(gate(r).seedAdmissible).toBe(accepted);
  });
  it.each([
    [5 * 1024 * 1024 - 1, true],
    [5 * 1024 * 1024, true],
    [5 * 1024 * 1024 + 1, false],
  ])('primary bytes %i accepted=%s', (value, accepted) => {
    const r = validRecord();
    r.primary!.bytes = value;
    expect(gate(r).seedAdmissible).toBe(accepted);
  });
  it.each([
    [799, false],
    [800, true],
  ])('image short edge %i accepted=%s', (value, accepted) => {
    const r = validRecord();
    r.images[0]!.width = value;
    expect(gate(r).seedAdmissible).toBe(accepted);
  });
  it.each([
    [1.049, true],
    [1.05, true],
    [1.051, false],
  ])('per-axis scale %f accepted=%s, no swaps', (value, accepted) => {
    const r = validRecord();
    r.primary!.bounds.max[1] = value;
    expect(gate(r).seedAdmissible).toBe(accepted);
  });
  it.each([
    [2048, true],
    [2049, false],
  ])('primary texture edge %i accepted=%s', (value, accepted) => {
    const r = validRecord();
    r.primary!.maxTexturePx = value;
    expect(gate(r).seedAdmissible).toBe(accepted);
  });
  it.each([
    [25000, 1024, true],
    [25001, 1024, false],
    [25000, 1025, false],
  ])('mobile boundaries %i/%i accepted=%s', (triangles, texture, accepted) => {
    const r = validRecord();
    r.mobile!.triangles = triangles;
    r.mobile!.maxTexturePx = texture;
    expect(gate(r).seedAdmissible).toBe(accepted);
  });
  it('does not swap width/depth axes to make a model pass', () => {
    const r = validRecord();
    r.dimensions!.depth = 2;
    r.scaleBasis!.values.depth = 2;
    for (const a of [r.primary!, r.mobile!]) a.bounds = { min: [-1, 0, -0.5], max: [1, 1, 0.5] };
    expect(gate(r).records[0]!.reasons).toContain('primary_scale_mismatch');
  });
  it('reports image bytes and requires appearance/front evidence from the handed-over artifact', () => {
    const r = validRecord();
    expect(gate(r).byteTotals).toEqual({
      primary: 100,
      mobile: 100,
      images: 200,
      aggregateUnique: 400,
    });
    r.modelProvenance!.appearance = undefined;
    expect(gate(r).records[0]!.reasons).toContain('appearance_attestation_missing');
    r.primary!.front!.artifactSha256 = sha256('unknown');
    expect(gate(r).records[0]!.reasons).toContain('front_attestation_missing');
  });
  it('uses the absolute floor for thin rugs while still rejecting excessive drift', () => {
    expect(withinScale(0.0064, 0.006, DEFAULT_LIMITS)).toBe(true);
    expect(withinScale(0.012, 0.006, DEFAULT_LIMITS)).toBe(false);
  });
  it.each([
    [
      'primary_triangles',
      (r: CatalogRecord) => {
        r.primary!.triangles = 50001;
      },
    ],
    [
      'primary_texture',
      (r: CatalogRecord) => {
        r.primary!.maxTexturePx = 2049;
      },
    ],
    [
      'mobile_triangles',
      (r: CatalogRecord) => {
        r.mobile!.triangles = 25001;
      },
    ],
    [
      'mobile_texture',
      (r: CatalogRecord) => {
        r.mobile!.maxTexturePx = 1025;
      },
    ],
    [
      'mobile_bounds_mismatch',
      (r: CatalogRecord) => {
        r.mobile!.bounds.max[1] = 1.2;
      },
    ],
    [
      'unreadable_texture',
      (r: CatalogRecord) => {
        r.primary!.unreadableTexture = true;
      },
    ],
    [
      'primary_pbr_missing',
      (r: CatalogRecord) => {
        r.primary!.pbr.unlit = true;
      },
    ],
    [
      'primary_pbr_missing',
      (r: CatalogRecord) => {
        r.primary!.pbr.everyPrimitiveHasMaterial = false;
      },
    ],
    [
      'primary_origin',
      (r: CatalogRecord) => {
        r.primary!.bounds.min[1] = 0.01;
        r.primary!.bounds.max[1] = 1.01;
      },
    ],
    [
      'front_attestation_missing',
      (r: CatalogRecord) => {
        r.primary!.front = undefined;
      },
    ],
    [
      'scale_basis_missing',
      (r: CatalogRecord) => {
        r.scaleBasis = undefined;
      },
    ],
    [
      'scale_basis_mismatch',
      (r: CatalogRecord) => {
        r.scaleBasis!.values.width = 2;
      },
    ],
    [
      'public_name_unusable',
      (r: CatalogRecord) => {
        r.nameTr = undefined;
        r.privateSourceName = 'Amazon Brand – Rivet';
      },
    ],
    [
      'images_not_distinct',
      (r: CatalogRecord) => {
        r.images[1]!.sha256 = r.images[0]!.sha256;
      },
    ],
    [
      'image_licence_invalid',
      (r: CatalogRecord) => {
        r.images[0]!.licence!.id = 'CC0-1.0';
      },
    ],
    [
      'image_licence_missing',
      (r: CatalogRecord) => {
        r.images[1]!.licence = undefined;
      },
    ],
    [
      'model_provenance_missing',
      (r: CatalogRecord) => {
        r.modelProvenance = undefined;
      },
    ],
    [
      'model_licence_invalid',
      (r: CatalogRecord) => {
        r.modelProvenance!.licence.id = 'CC0-1.0';
      },
    ],
    [
      'role_unsupported',
      (r: CatalogRecord) => {
        r.role = 'opening';
      },
    ],
    [
      'facts_missing',
      (r: CatalogRecord) => {
        r.facts = 'missing';
      },
    ],
    [
      'status_budget_failed',
      (r: CatalogRecord) => {
        r.status = 'budget_failed';
      },
    ],
    [
      'category_not_canonical_leaf',
      (r: CatalogRecord) => {
        r.categorySlug = 'kirlent';
      },
    ],
  ] as const)('blocks %s', (reason, mutate) => {
    const r = validRecord();
    mutate(r);
    expect(gate(r).records[0]!.reasons).toContain(reason);
  });
  it.each([
    '../secret',
    '/absolute',
    'http://x/file',
    'file:///a',
    'a/../b',
    'C:\\x',
    'a\\b',
    'a//b',
    './x',
  ])('blocks unsafe path %s', (path) => {
    const r = validRecord();
    r.primary!.path = path;
    expect(gate(r).records[0]!.reasons).toContain('unsafe_path');
  });
  it.each([
    'Amazon',
    'AMAZONBASICS',
    'Amazon Brand',
    'Rivet',
    'Stone & Beam',
    'Solimo',
    'Ravenna Home',
    'Movian',
  ])('debrands %s', (brand) => {
    const r = validRecord();
    r.nameTr = `${brand} sandalye`;
    expect(gate(r).records[0]!.reasons).toContain('brand_name');
  });
  it('keeps SAM endpoint terms and source-photo licences separate, and requires fixture generator parameters', () => {
    const r = validRecord();
    r.source = 'renoda-sam3d';
    r.familyKey = `renoda-sam3d:family:${'b'.repeat(32)}`;
    r.scaleBasis!.kind = 'approved_nominal';
    r.modelProvenance!.licence.id = 'Meta-SAM-License';
    r.modelProvenance!.generator = {
      name: 'SAM3D',
      endpoint: 'fal-ai/sam-3/3d-objects',
      termsUrl: 'https://example.test/model-terms',
    };
    r.sourcePhotos = [
      { sourceUrl: 'https://example.test/photo', licenceId: 'CC-BY-2.0', author: 'Artist' },
    ];
    r.images[0]!.role = 'source_photo';
    r.images[0]!.licence = {
      ...structuredClone(licence),
      id: 'CC-BY-2.0',
      author: 'Artist',
      sourceUrl: 'https://example.test/photo',
    };
    const run = (row: CatalogRecord) => {
      const dedicatedHash = sha256('dedicated scale evidence');
      row.scaleBasis!.evidenceSha256 = dedicatedHash;
      const m = {
        ...manifest([row]),
        sourceSet: row.source,
        sourceArtifacts: [
          artifact,
          {
            path: 'sizes.json',
            sha256: dedicatedHash,
            kind: row.scaleBasis!.kind as 'approved_nominal' | 'generator_params',
          },
        ],
      };
      return evaluateGate(
        [m],
        createSelection([m], 'r', [artifact]),
        DEFAULT_LIMITS,
        roles,
        ['chair'],
        hash,
      );
    };
    expect(run(r).seedAdmissible).toBe(true);
    r.images[0]!.licence.id = 'CC0-1.0';
    expect(run(r).records[0]!.reasons).toContain('source_photo_uninspected');
    r.source = 'renoda-fixture';
    r.familyKey = `renoda-fixture:family:${'c'.repeat(32)}`;
    r.sourcePhotos = [];
    r.modelProvenance!.licence.id = 'CC0-1.0';
    r.scaleBasis!.kind = 'generator_params';
    for (const i of r.images) i.licence!.id = 'CC0-1.0';
    expect(run(r).seedAdmissible).toBe(true);
    r.scaleBasis!.kind = 'approved_nominal';
    expect(run(r).records[0]!.reasons).toContain('scale_basis_invalid');
  });
  it('checks primary independently from mobile; a selected failure blocks entire bundle while unselected failures quarantine', () => {
    const good = validRecord();
    const bad = validRecord();
    bad.modelId = 'bad';
    bad.primary!.bytes = DEFAULT_LIMITS.maxFileBytes + 1;
    const m = manifest([good, bad]);
    const s = createSelection([m], 'r', [artifact]);
    const report = evaluateGate([m], s, DEFAULT_LIMITS, roles, ['chair'], hash);
    expect(report.seedAdmissible).toBe(false);
    expect(report.seedBlockers).toEqual(['abo:bad']);
    bad.selectedSeed = false;
    const report2 = evaluateGate(
      [m],
      createSelection([m], 'r', [artifact]),
      DEFAULT_LIMITS,
      roles,
      ['chair'],
      hash,
    );
    expect(report2.seedAdmissible).toBe(true);
    expect(report2.quarantine).toEqual(['abo:bad']);
    s.records.push({ source: 'abo', modelId: 'absent' });
    expect(evaluateGate([m], s, DEFAULT_LIMITS, roles, ['chair'], hash).seedBlockers).toContain(
      'abo:absent',
    );
  });
  it('does not silently shrink a selected bundle through contradictory flags or changed input artifacts', () => {
    const other = validRecord();
    other.modelId = 'other';
    const m = manifest([validRecord(), other]);
    const selection = createSelection([m], 'selection-r2', [artifact]);
    selection.records.pop();
    expect(
      evaluateGate([m], selection, DEFAULT_LIMITS, roles, ['chair'], hash).seedAdmissible,
    ).toBe(false);
    selection.sourceArtifacts[0]!.sha256 = sha256('different');
    expect(() => evaluateGate([m], selection, DEFAULT_LIMITS, roles, ['chair'], hash)).toThrow(
      'Selection artifact mismatch',
    );
  });
  it('blocks origins without a role rule and checks wall source conventions', () => {
    const table = structuredClone(roles);
    table.chair!.originRules.floor!.abo = null;
    expect(gate(validRecord(), table).records[0]!.reasons).toContain('origin_rule_missing');
    const r = validRecord();
    r.mount = 'wall';
    table.chair!.defaultMount = 'wall';
    table.chair!.mounts = ['wall'];
    table.chair!.originRules = {};
    table.chair!.originRules.wall = {
      abo: 'back-centre',
      'renoda-fixture': 'back-bottom',
      'renoda-sam3d': 'back-bottom',
    };
    for (const asset of [r.primary!, r.mobile!])
      asset.bounds = { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] };
    expect(gate(r, table).seedAdmissible).toBe(true);
  });
});
describe('pure deterministic adapters and identity planning', () => {
  const mapped = [{ id: 'm', item_id: 'upstream', slug: 'chair', name: 'Private', ext: [1, 2, 3] }];
  const registry = () => createAboRegistry({ 'chair|private': ['m'] }, 'r', artifact);
  it('preserves distinct upstream id and glTF axes; same inputs serialize identically and no facts stays blocked', () => {
    const r = adaptAbo(mapped, registry(), [{ id: 'm', family: 'chair|private' }], ctx);
    expect(r.records[0]!.dimensions).toEqual({ width: 1, height: 2, depth: 3 });
    expect(r.records[0]!.upstreamItemId).toBe('upstream');
    expect(stableJson(r)).toBe(
      stableJson(adaptAbo([...mapped], registry(), [{ id: 'm', family: 'chair|private' }], ctx)),
    );
    expect(
      evaluateGate(
        [r],
        createSelection([r], 'r', [artifact]),
        DEFAULT_LIMITS,
        roles,
        ['chair'],
        hash,
      ).blocked,
    ).toBe(1);
  });
  it('assigns opaque NFC-byte-exact family ids and detects member/key/registry conflicts', () => {
    const a = createAboRegistry({ 'chair|é': ['m'] }, 'r', artifact);
    const b = createAboRegistry({ 'chair|e\u0301': ['m'] }, 'r', artifact);
    expect(a.families[0]!.familyKey).toBe(b.families[0]!.familyKey);
    expect(() => createAboRegistry({ a: ['m'], b: ['m'] }, 'r', artifact)).toThrow();
    expect(() => createAboRegistry({ ['a'.repeat(129)]: ['m'] }, 'r', artifact)).toThrow();
    const collision = registry();
    collision.families.push(structuredClone(collision.families[0]!));
    expect(() => indexRegistry(collision)).toThrow();
  });
  it('rejects unknown family, curated association, duplicate models and unknown processed ids', () => {
    expect(() =>
      adaptAbo(mapped, createAboRegistry({ other: ['x'] }, 'r', artifact), [], ctx),
    ).toThrow();
    expect(() => adaptAbo(mapped, registry(), [{ id: 'm', family: 'unknown' }], ctx)).toThrow();
    expect(() => adaptAbo([...mapped, ...mapped], registry(), [], ctx)).toThrow();
    expect(() =>
      adaptAbo(mapped, registry(), [], {
        ...ctx,
        processedFacts: [{ modelId: 'x', status: 'ok', facts: {} }],
      }),
    ).toThrow();
  });
  it('applies fixture fixes once deterministically and rejects conflicting duplicates or unknown fixes', () => {
    const original = [{ name: 'f', category: 'chair', mount: 'floor', note: 'old' }];
    const fixed = [{ ...original[0]!, note: 'new' }];
    expect(
      adaptFixtures(original, [{ ...fixed[0]!, category: 'changed' }], ctx).records[0]!
        .categorySlug,
    ).toBe('changed');
    expect(stableJson(adaptFixtures(original, fixed, ctx))).toBe(
      stableJson(adaptFixtures(original, [...fixed, ...fixed], ctx)),
    );
    expect(() =>
      adaptFixtures(original, [fixed[0], { ...fixed[0], note: 'different' }], ctx),
    ).toThrow();
    expect(() =>
      adaptFixtures(original, [{ name: 'unknown', category: 'chair', mount: 'floor' }], ctx),
    ).toThrow();
  });
  it('takes status only from processed facts; SAM dims are not an independent basis', () => {
    const row = {
      name: 'sam',
      category: 'chair',
      mount: 'floor',
      source: 'source',
      status: 'ok',
      photo: 'https://example.test/photo',
      licence: 'CC-BY-2.0',
      author: 'Artist',
    };
    const m = adaptSam([row], ctx);
    expect(m.records[0]!.status).toBe('unknown');
    expect(m.records[0]!.scaleBasis).toBeUndefined();
    const processed = adaptSam([row], {
      ...ctx,
      processedFacts: [{ modelId: 'sam', status: 'surprise', facts: {} }],
    });
    expect(processed.records[0]!.status).toBe('unknown');
    expect(normalizeStatus('budget_failed')).toBe('budget_failed');
    expect(normalizeStatus('review')).toBe('review');
    expect(normalizeStatus('VALIDATED')).toBe('unknown');
  });
});

describe('review regression coverage', () => {
  it('maps exactly the actual canonical leaves and orchestrator mount decisions', () => {
    const table = CategoryRolesSchema.parse(
      JSON.parse(readFileSync(new URL('../data/category-roles.json', import.meta.url), 'utf8')),
    );
    const categories = JSON.parse(
      readFileSync(new URL('../../../seed/catalog.json', import.meta.url), 'utf8'),
    ).categories as { slug: string; parentSlug: string | null }[];
    const parents = new Set(categories.map((c) => c.parentSlug));
    expect(Object.keys(table).sort()).toEqual(
      categories
        .filter((c) => !parents.has(c.slug))
        .map((c) => c.slug)
        .sort(),
    );
    for (const [slug, mount] of [
      ['davlumbaz', 'wall'],
      ['guvenlik-dedektor', 'ceiling'],
      ['mutfak-dolabi', 'floor'],
      ['lavabo-dolabi', 'floor'],
      ['televizyon', 'floor'],
      ['semsiye-tente', 'floor'],
    ]) {
      expect(table[slug!]!.defaultMount).toBe(mount);
      expect(table[slug!]!.mounts).toContain('wall');
    }
    expect(table.davlumbaz!.mounts).toContain('ceiling');
  });
  it.each([
    'ok',
    'review',
    'budget_failed',
    'OK',
    'success',
    'validated',
    'failed',
    'budget-failed',
    '',
  ])('keeps only the confirmed status token %s', (value) => {
    expect(normalizeStatus(value)).toBe(
      ['ok', 'review', 'budget_failed'].includes(value) ? value : 'unknown',
    );
  });
  it('does not select SAM review candidates, and uses source/facts mounts before category default', () => {
    const row = {
      name: 'sam',
      category: 'chair',
      source: 'source',
      status: 'review',
      photo: 'https://example.test/p',
      licence: 'CC0-1.0',
      author: 'Artist',
    };
    const m = adaptSam([row], ctx);
    expect(createSelection([m], 'r', [artifact]).records).toEqual([]);
    expect(m.records[0]!.mount).toBe('floor');
    expect(adaptSam([{ ...row, mount: 'wall' }], ctx).records[0]!.mount).toBe('floor');
    const overridden = adaptSam([row], {
      ...ctx,
      processedFacts: [{ modelId: 'sam', status: 'ok', facts: { mount: 'wall' } }],
    }).records[0]!;
    expect(overridden.mount).toBe('floor');
    expect(overridden.information).toEqual([
      { code: 'mount_overridden', from: 'wall', to: 'floor' },
    ]);
    const bad = validRecord();
    bad.mount = 'wall';
    expect(gate(bad).records[0]!.reasons).toContain('category_role_mismatch');
  });
  it('blocks the entire selected opening bundle but allows missing description', () => {
    const r = validRecord();
    r.role = 'opening';
    expect(gate(r).seedBlockers).toEqual(['abo:m']);
    const noDescription = validRecord();
    noDescription.descriptionTr = undefined;
    expect(gate(noDescription).seedAdmissible).toBe(true);
  });
  it('debrands descriptions and permits small extra images without counting them', () => {
    const r = validRecord();
    r.descriptionTr = 'Amazon sandalye';
    expect(gate(r).records[0]!.reasons).toContain('brand_name');
    r.descriptionTr = 'Ahşap sandalye';
    r.images.push({ ...r.images[0]!, path: 'small.png', sha256: sha256('small'), width: 40 });
    expect(gate(r).seedAdmissible).toBe(true);
    r.images[1]!.width = 40;
    expect(gate(r).records[0]!.reasons).toContain('images_not_distinct');
  });
  it.each(['back-bottom', 'opening-bottom-centre'] as const)(
    'rejects invalid %s origin',
    (origin) => {
      const r = validRecord();
      const table = structuredClone(roles);
      table.chair!.originRules.floor!.abo = origin;
      for (const asset of [r.primary!, r.mobile!])
        asset.bounds = { min: [-0.5, 0.1, 0.1], max: [0.5, 1.1, 1.1] };
      expect(gate(r, table).records[0]!.reasons).toContain('primary_origin');
    },
  );
  it('requires dedicated scale evidence and explicit handoff identity regardless of filename', () => {
    const r = validRecord();
    r.scaleBasis!.evidenceSha256 = sha256('absent');
    expect(gate(r).records[0]!.reasons).toContain('scale_evidence_missing');
    r.scaleBasis!.evidenceSha256 = hash;
    r.scaleBasis!.kind = 'approved_nominal';
    expect(gate(r).records[0]!.reasons).toContain('scale_evidence_missing');
    const m = manifest();
    m.sourceArtifacts = [{ ...artifact, path: 'arbitrary.md' }];
    expect(
      evaluateGate(
        [m],
        createSelection([m], 'r', m.sourceArtifacts),
        DEFAULT_LIMITS,
        roles,
        ['chair'],
        hash,
      ).seedAdmissible,
    ).toBe(true);
    expect(
      evaluateGate(
        [m],
        createSelection([m], 'r', m.sourceArtifacts),
        DEFAULT_LIMITS,
        roles,
        ['chair'],
        sha256('wrong'),
      ).records[0]!.reasons,
    ).toContain('appearance_attestation_missing');
  });
  it('blocks captured inspection failures even with complete facts', () => {
    const r = validRecord();
    r.errors = [{ path: '1.png', error: 'file_missing' }];
    expect(gate(r).records[0]!.reasons).toContain('inspection_file_missing');
  });
  it('produces identical bytes with shuffled source/family/curated rows', () => {
    const rows = [
      { id: 'a', item_id: 'up-a', slug: 'chair', name: 'A', ext: [1, 1, 1] },
      { id: 'b', item_id: 'up-b', slug: 'chair', name: 'B', ext: [1, 1, 1] },
    ];
    const families = { one: ['a'], two: ['b'] };
    const curated = [
      { id: 'a', family: 'one' },
      { id: 'b', family: 'two' },
    ];
    const a = adaptAbo(rows, createAboRegistry(families, 'r', artifact), curated, ctx);
    const b = adaptAbo(
      [...rows].reverse(),
      createAboRegistry({ two: ['b'], one: ['a'] }, 'r', artifact),
      [...curated].reverse(),
      ctx,
    );
    expect(stableJson(a)).toBe(stableJson(b));
    expect(
      stableJson(
        evaluateGate(
          [a],
          createSelection([a], 'r', [artifact]),
          DEFAULT_LIMITS,
          roles,
          ['chair'],
          hash,
        ),
      ),
    ).toBe(
      stableJson(
        evaluateGate(
          [b],
          createSelection([b], 'r', [artifact]),
          DEFAULT_LIMITS,
          roles,
          ['chair'],
          hash,
        ),
      ),
    );
  });
});

describe('follow-up mount refinements', () => {
  it('rejects default/origin mounts outside allowed mounts, accepts allowed multi-mount rules', () => {
    const table = structuredClone(roles);
    table.chair!.defaultMount = 'wall';
    expect(CategoryRolesSchema.safeParse(table).success).toBe(false);
    table.chair!.defaultMount = 'floor';
    table.chair!.originRules.wall = table.chair!.originRules.floor;
    expect(CategoryRolesSchema.safeParse(table).success).toBe(false);
    table.chair!.mounts.push('wall');
    expect(CategoryRolesSchema.safeParse(table).success).toBe(true);
  });
  it('keeps ABO default mount and blocks wall geometry until a mount source exists', () => {
    const table = structuredClone(roles);
    table.chair!.mounts.push('wall');
    table.chair!.originRules.wall = {
      abo: 'back-centre',
      'renoda-fixture': 'back-bottom',
      'renoda-sam3d': 'back-bottom',
    };
    const asset = validRecord().primary!;
    asset.bounds = { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] };
    const m = adaptAbo(
      [{ id: 'm', item_id: 'upstream', slug: 'chair', name: 'Private', ext: [1, 1, 1] }],
      createAboRegistry({ family: ['m'] }, 'r', artifact),
      [{ id: 'm', family: 'family' }],
      {
        ...ctx,
        categoryRoles: table,
        processedFacts: [
          { modelId: 'm', status: 'ok', facts: { mount: 'wall', primary: asset, mobile: asset } },
        ],
      },
    );
    expect(m.records[0]!.mount).toBe('floor');
    expect(
      evaluateGate(
        [m],
        createSelection([m], 'r', [artifact]),
        DEFAULT_LIMITS,
        table,
        ['chair'],
        hash,
      ).records[0]!.reasons,
    ).toContain('primary_origin');
  });
});

describe('CV2-05a2 owner decisions A1-A7', () => {
  const actualRoles = () =>
    CategoryRolesSchema.parse(
      JSON.parse(readFileSync(new URL('../data/category-roles.json', import.meta.url), 'utf8')),
    );
  it('adds floor-default kirlent and defines all surface origins as bottom-centre', () => {
    const table = actualRoles();
    expect(table.kirlent).toMatchObject({
      role: 'object',
      mounts: ['floor', 'surface'],
      defaultMount: 'floor',
    });
    for (const row of Object.values(table))
      if (row.mounts.includes('surface'))
        expect(row.originRules.surface).toEqual({
          abo: 'bottom-centre',
          'renoda-fixture': 'bottom-centre',
          'renoda-sam3d': 'bottom-centre',
        });
  });
  it('aliases source eviye without changing family identity, original source or fixture taxonomy', () => {
    const table = actualRoles();
    const source = [{ id: 'sink', item_id: 'up', slug: 'eviye', name: 'Sink', ext: [1, 1, 1] }];
    const reg = createAboRegistry({ 'eviye|sink': ['sink'] }, 'r', artifact);
    const abo = adaptAbo(source, reg, [], { ...ctx, categoryRoles: table }).records[0]!;
    expect(abo.categorySlug).toBe('evye');
    expect(abo.familyKey).toBe(reg.families[0]!.familyKey);
    expect(source[0]!.slug).toBe('eviye');
    const sam = adaptSam(
      [
        {
          name: 'sink',
          category: 'eviye',
          mount: 'floor',
          status: 'review',
          source: 'source',
          photo: 'https://example.test/p',
          licence: 'CC0-1.0',
          author: 'A',
        },
      ],
      { ...ctx, categoryRoles: table },
    ).records[0]!;
    expect(sam.categorySlug).toBe('evye');
    expect(sam.mount).toBe('surface');
    expect(
      adaptFixtures([{ name: 'sink', category: 'eviye' }], [], { ...ctx, categoryRoles: table })
        .records[0]!.categorySlug,
    ).toBe('eviye');
  });
  it('reports default mount overrides as information, not admission failures, preserving allowed mounts', () => {
    const table = structuredClone(roles);
    table.chair = {
      ...table.chair!,
      mounts: ['surface'],
      defaultMount: 'surface',
      originRules: {
        surface: {
          abo: 'bottom-centre',
          'renoda-fixture': 'bottom-centre',
          'renoda-sam3d': 'bottom-centre',
        },
      },
    };
    const row = { name: 'fixture', category: 'chair', mount: 'floor' };
    const m = adaptFixtures([row], [], { ...ctx, categoryRoles: table });
    expect(row.mount).toBe('floor');
    expect(m.records[0]!.mount).toBe('surface');
    expect(m.records[0]!.information).toEqual([
      { code: 'mount_overridden', from: 'floor', to: 'surface' },
    ]);
    const r = validRecord();
    r.mount = 'surface';
    r.information = m.records[0]!.information;
    const report = gate(r, table);
    expect(report.seedAdmissible).toBe(true);
    expect(report.records[0]!.information).toEqual(r.information);
    expect(report.records[0]!.reasons).not.toContain('mount_overridden');
    const allowed = adaptFixtures([{ ...row, mount: 'surface' }], [], {
      ...ctx,
      categoryRoles: table,
    }).records[0]!;
    expect(allowed.information).toBeUndefined();
  });
  it('records revision 2 exclusions for only eligible curtains/roller-blind and keeps other opening failures', () => {
    const mapped = [...REVIEWED_ABO_CURTAIN_MODEL_IDS, 'd', 'unselected'].map((id) => ({
      id,
      item_id: id,
      slug: id === 'd' ? 'chair' : 'perde',
      name: id,
      ext: [1, 1, 1],
    }));
    const reg = createAboRegistry(
      Object.fromEntries(mapped.map((row) => [row.id, [row.id]])),
      'r',
      artifact,
    );
    const abo = adaptAbo(
      mapped,
      reg,
      mapped.filter((r) => r.id !== 'unselected').map((r) => ({ id: r.id, family: r.id })),
      ctx,
    );
    const sam = adaptSam(
      [
        {
          name: 'roller-blind',
          category: 'stor',
          status: 'ok',
          source: 'source',
          photo: 'https://example.test/p',
          licence: 'CC0-1.0',
          author: 'A',
        },
      ],
      ctx,
    );
    const fixture = adaptFixtures([{ name: 'opening', category: 'stor' }], [], ctx);
    const selection = createSelection([abo, sam, fixture], 'r2', [artifact]);
    expect(selection.policy).toEqual({
      ...SEED_SELECTION_POLICY,
      excluded: [
        { source: 'abo', modelId: 'B073P1RDKL' },
        { source: 'abo', modelId: 'B075HXBCKQ' },
        { source: 'abo', modelId: 'B075YLTF7Q' },
        { source: 'renoda-sam3d', modelId: 'roller-blind' },
      ],
    });
    expect(selection.records).toEqual([
      { source: 'abo', modelId: 'd' },
      { source: 'renoda-fixture', modelId: 'opening' },
    ]);
    expect(abo.records.find((r) => r.modelId === 'unselected')!.selectionExclusion).toBeUndefined();
    expect(
      evaluateGate([abo, sam, fixture], selection, DEFAULT_LIMITS, roles, ['chair'], hash)
        .seedAdmissible,
    ).toBe(false);
    expect(
      SelectionSchema.safeParse({
        ...selection,
        records: [...selection.records, { source: 'abo', modelId: 'B073P1RDKL' }],
      }).success,
    ).toBe(false);
    expect(stableJson(selection)).toBe(
      stableJson(createSelection([fixture, sam, abo], 'r2', [artifact])),
    );
  });
  it('parses independent nominal evidence with optional provenance and exactly 29 selected SAM names', () => {
    const evidence = ScaleEvidenceInputSchema.parse(
      JSON.parse(
        readFileSync(new URL('../data/sam3d-nominal-dimensions.json', import.meta.url), 'utf8'),
      ),
    );
    expect(evidence.records).toHaveLength(29);
    expect(evidence.provenance).toBe(
      'owner decision 2026-10-24: typical market average per product type',
    );
    expect(
      evidence.records.some((r) =>
        ['roller-blind', 'toaster-2-slot', 'fan-pedestal', 'sink-kitchen-steel'].includes(
          r.modelId,
        ),
      ),
    ).toBe(false);
    expect(evidence.records.find((r) => r.modelId === 'washer-front-white')!.values).toEqual({
      width: 0.6,
      depth: 0.58,
      height: 0.85,
    });
    const { provenance: _provenance, ...legacy } = evidence;
    expect(ScaleEvidenceInputSchema.safeParse(legacy).success).toBe(true);
    expect(evidence.records.every((r) => r.source === 'renoda-sam3d')).toBe(true);
  });
  it('compares measured bounds with approved nominal per axis without rescaling', () => {
    const bytes = readFileSync(new URL('../data/sam3d-nominal-dimensions.json', import.meta.url));
    const evidence = ScaleEvidenceInputSchema.parse(JSON.parse(bytes.toString('utf8')));
    const nominal = evidence.records.find((r) => r.modelId === 'washer-front-white')!;
    const values = nominal.values;
    const r = validRecord();
    r.source = 'renoda-sam3d';
    r.modelId = nominal.modelId;
    r.privateSourceName = nominal.modelId;
    r.nameTr = undefined;
    r.descriptionTr = '';
    r.familyKey = `renoda-sam3d:family:${'d'.repeat(32)}`;
    r.dimensions = values;
    r.scaleBasis = {
      kind: 'approved_nominal',
      values,
      axisOrder: AXIS_MAPPING,
      evidenceSha256: sha256(bytes),
    };
    r.modelProvenance!.generator = {
      name: 'SAM3D',
      endpoint: 'fal-ai/sam-3/3d-objects',
      termsUrl: 'https://example.test/terms',
    };
    for (const asset of [r.primary!, r.mobile!])
      asset.bounds = {
        min: [-values.width / 2, 0, -values.depth / 2],
        max: [values.width / 2, values.height, values.depth / 2],
      };
    const m = {
      ...manifest([r]),
      sourceSet: r.source,
      sourceArtifacts: [
        artifact,
        { path: 'nominal.json', sha256: sha256(bytes), kind: 'approved_nominal' as const },
      ],
    };
    const run = () =>
      evaluateGate(
        [m],
        createSelection([m], 'r', [artifact]),
        DEFAULT_LIMITS,
        roles,
        ['chair'],
        hash,
      );
    expect(run().seedAdmissible).toBe(true);
    r.primary!.bounds.max[1] *= 1.11;
    const prior = structuredClone(r.primary!.bounds);
    expect(run().records[0]!.reasons).toContain('primary_scale_mismatch');
    expect(r.primary!.bounds).toEqual(prior);
    expect(run().evidencePolicy.scaleRemediation).toContain('more than 10%');
  });
  it('derives public names from committed source samples without requiring A assets in CI', () => {
    const samples = JSON.parse(
      readFileSync(new URL('./fixtures/source-name-samples.json', import.meta.url), 'utf8'),
    ) as { sourceName: string; expected: string }[];
    for (const sample of samples) {
      expect(derivePublicName({ source: 'abo', privateSourceName: sample.sourceName })).toBe(
        sample.expected,
      );
      expect(hasBrandToken(sample.expected)).toBe(false);
    }
    expect(derivePublicName({ source: 'renoda-sam3d', privateSourceName: 'fridge-combi' })).toBe(
      'Fridge Combi',
    );
    expect(derivePublicName({ source: 'renoda-fixture', privateSourceName: 'wooden_table' })).toBe(
      'Wooden Table',
    );
    expect(
      derivePublicName({ source: 'abo', privateSourceName: ' - Amazon Brand – Rivet, - ' }),
    ).toBe('');
    expect(
      derivePublicName({ source: 'renoda-fixture', privateSourceName: 'amazon_brand_rivet_table' }),
    ).toBe('Table');
    expect(derivePublicName({ source: 'abo', privateSourceName: 'riveted steel chair' })).toBe(
      'riveted steel chair',
    );
    expect(hasBrandToken('riveted steel chair')).toBe(false);
    expect(hasBrandToken('preRivetpost')).toBe(false);
    expect(hasBrandToken('rIvEt')).toBe(true);
    expect(hasBrandToken('Stone & Beam')).toBe(true);
  });
  it('blocks present branded Turkish names without stripping, permits absent/empty descriptions and source fallback', () => {
    const r = validRecord();
    r.nameTr = 'Rivet sandalye';
    expect(gate(r).records[0]!.publicName).toBe('Rivet sandalye');
    expect(gate(r).records[0]!.reasons).toContain('brand_name');
    r.nameTr = undefined;
    r.privateSourceName = 'Amazon Brand – Rivet, Sandalye';
    r.descriptionTr = '';
    expect(RecordSchema.safeParse(r).success).toBe(true);
    expect(gate(r).seedAdmissible).toBe(true);
    expect(gate(r).records[0]!.publicName).toBe('Sandalye');
    r.privateSourceName = 'Amazon Brand –';
    expect(gate(r).records[0]!.reasons).toContain('public_name_unusable');
    r.privateSourceName = 'Sandalye';
    r.descriptionTr = 'Amazon';
    expect(gate(r).records[0]!.reasons).toContain('brand_name');
  });
});

describe('CV2-05a7 source photo references', () => {
  it.each(['https://example.test/source.jpg', 'http://example.test/source.jpg'])(
    'accepts a web source photo reference: %s',
    (sourceUrl) => {
      const r = validRecord();
      r.sourcePhotos = [{ sourceUrl, licenceId: 'CC-BY-4.0', author: 'Artist' }];
      expect(RecordSchema.safeParse(r).success).toBe(true);
    },
  );
  it.each([
    'file:///tmp/source.jpg',
    'ftp://example.test/source.jpg',
    'javascript:alert(1)',
    'data:image/png;base64,AA==',
  ])('rejects a non-web source photo reference: %s', (sourceUrl) => {
    const r = validRecord();
    r.sourcePhotos = [{ sourceUrl, licenceId: 'CC-BY-4.0', author: 'Artist' }];
    const parsed = RecordSchema.safeParse(r);
    expect(parsed.success).toBe(false);
    if (!parsed.success)
      expect(parsed.error.issues[0]?.path).toEqual(['sourcePhotos', 0, 'sourceUrl']);
  });
});

describe('CV2-05a2 review fixes F1-F6', () => {
  it('debrands all 215 curated ABO source names without separator runs', () => {
    const fixture = JSON.parse(
      readFileSync(new URL('./fixtures/curated-abo-names.json', import.meta.url), 'utf8'),
    ) as { modelId: string; sourceName: string }[];
    expect(fixture).toHaveLength(215);
    for (const row of fixture) {
      const name = derivePublicName({ source: 'abo', privateSourceName: row.sourceName });
      expect(name, row.modelId).not.toBe('');
      expect(hasBrandToken(name), row.modelId).toBe(false);
      expect(name, row.modelId).not.toMatch(/[,;:|–—-]\s*[,;:|–—-]|\s+,/u);
      expect(name, row.modelId).not.toMatch(
        /amazon\s*basics|(?:marque|marca|marchio|marke)\s+amazon|\b(?:rivet|solimo|movian)\b|stone\s*&\s*beam|ravenna\s+home/iu,
      );
    }
  });
  it.each(['Amazon Basics', 'MARQUE AMAZON', 'Marca Amazon', 'Marchio Amazon', 'Marke Amazon'])(
    'shares blocking/stripping for %s',
    (token) => {
      expect(hasBrandToken(token)).toBe(true);
      expect(
        derivePublicName({ source: 'abo', privateSourceName: `${token} - Movian - Chair, Gray` }),
      ).toBe('Chair, Gray');
      const r = validRecord();
      r.nameTr = `${token} Chair`;
      expect(gate(r).records[0]!.reasons).toContain('brand_name');
    },
  );
  it('rejects a fourth curated curtain and missing/retagged reviewed exclusions', () => {
    const ids = [...REVIEWED_ABO_CURTAIN_MODEL_IDS, 'fourth'];
    const mapped = ids.map((id) => ({
      id,
      item_id: id,
      slug: 'perde',
      name: 'Curtain',
      ext: [1, 1, 1],
    }));
    const reg = createAboRegistry(Object.fromEntries(ids.map((id) => [id, [id]])), 'r', artifact);
    const curated = REVIEWED_ABO_CURTAIN_MODEL_IDS.map((id) => ({ id, family: id }));
    const valid = adaptAbo(mapped, reg, curated, ctx);
    expect(
      valid.records
        .filter((r) => r.selectionExclusion)
        .map((r) => r.modelId)
        .sort(),
    ).toEqual([...REVIEWED_ABO_CURTAIN_MODEL_IDS]);
    expect(() =>
      adaptAbo(mapped, reg, [...curated, { id: 'fourth', family: 'fourth' }], ctx),
    ).toThrow('selection_exclusion_mismatch');
    expect(() => adaptAbo(mapped, reg, curated.slice(1), ctx)).toThrow(
      'selection_exclusion_mismatch',
    );
    expect(() => adaptAbo(mapped, reg, [], ctx)).toThrow('selection_exclusion_mismatch');
    expect(() =>
      adaptAbo(
        mapped.map((r, i) => (i === 0 ? { ...r, slug: 'chair' } : r)),
        reg,
        curated,
        ctx,
      ),
    ).toThrow('selection_exclusion_mismatch');
  });
  it('fails when an explicitly stored publicName diverges from recomputation', () => {
    const r = validRecord();
    r.publicName = 'Hand edited';
    expect(gate(r).records[0]!.reasons).toContain('public_name_mismatch');
    expect(gate(r).seedAdmissible).toBe(false);
    r.publicName = derivePublicName(r);
    expect(gate(r).seedAdmissible).toBe(true);
    r.nameTr = undefined;
    r.publicName = 'Old Turkish Copy';
    r.privateSourceName = 'Amazon Basics Chair';
    expect(gate(r).records[0]!.publicName).toBe('Chair');
    expect(gate(r).records[0]!.reasons).toContain('public_name_mismatch');
  });
  it('copies the real SAM input and identifies exactly the eight selected surface overrides', () => {
    const rows = JSON.parse(
      readFileSync(new URL('./fixtures/sam3d-sources.json', import.meta.url), 'utf8'),
    ) as { status: string; name: string }[];
    expect(rows).toHaveLength(33);
    const table = CategoryRolesSchema.parse(
      JSON.parse(readFileSync(new URL('../data/category-roles.json', import.meta.url), 'utf8')),
    );
    const m = adaptSam(rows, { ...ctx, categoryRoles: table });
    const actual = m.records.filter(
      (r) => r.selectedSeed && r.information?.some((i) => i.code === 'mount_overridden'),
    );
    expect(actual.map((r) => r.modelId).sort()).toEqual(
      [
        'microwave-solo-20l',
        'microwave-grill-25l',
        'toaster-oven',
        'coffee-maker-drip',
        'coffee-machine-espresso',
        'hob-induction-portable',
        'hob-ceramic-77',
        'faucet-basin',
      ].sort(),
    );
    for (const row of actual)
      expect(row.information).toEqual([{ code: 'mount_overridden', from: 'floor', to: 'surface' }]);
    expect(m.records.filter((r) => r.selectedSeed)).toHaveLength(29);
    expect(
      m.records
        .filter((r) => !r.selectedSeed && r.information?.length)
        .map((r) => r.modelId)
        .sort(),
    ).toEqual(['sink-kitchen-steel', 'toaster-2-slot']);
    const eligible = adaptSam(
      rows.filter((r) => r.status === 'ok'),
      { ...ctx, categoryRoles: table },
    );
    expect(eligible.records.filter((r) => r.information?.length)).toHaveLength(8);
    expect(() =>
      adaptSam(
        rows.map((r) => (r.name === 'roller-blind' ? { ...r, status: 'review' } : r)),
        { ...ctx, categoryRoles: table },
      ),
    ).toThrow('selection_exclusion_mismatch');
  });
});

describe('worker-planned mobile derivation (CV2-05a3 §6)', () => {
  function planned(source: 'renoda-fixture' | 'renoda-sam3d') {
    const row = validRecord();
    row.source = source;
    row.familyKey = `${source}:family:${'a'.repeat(32)}`;
    row.mobile = { derivation: 'worker' };
    row.scaleBasis!.kind = source === 'renoda-fixture' ? 'generator_params' : 'approved_nominal';
    row.modelProvenance!.generator = {
      name: source === 'renoda-fixture' ? 'gen_fixture.py' : 'SAM3D',
      termsUrl: 'https://example.test/terms',
      ...(source === 'renoda-sam3d' ? { endpoint: 'fal-ai/sam-3/3d-objects' } : {}),
    };
    if (source === 'renoda-fixture') {
      row.modelProvenance!.licence.id = 'CC0-1.0';
      for (const image of row.images) image.licence!.id = 'CC0-1.0';
    }
    return row;
  }
  const check = (row: CatalogRecord) => {
    const m: CatalogManifest = {
      ...manifest([row]),
      sourceSet: row.source,
      sourceArtifacts: [
        artifact,
        {
          path: 'scale.json',
          sha256: hash,
          kind:
            row.scaleBasis!.kind === 'generator_params' ? 'generator_params' : 'approved_nominal',
        },
      ],
    };
    return evaluateGate(
      [m],
      createSelection([m], 'r1', m.sourceArtifacts),
      DEFAULT_LIMITS,
      roles,
      ['chair'],
      hash,
    );
  };
  it.each(['renoda-fixture', 'renoda-sam3d'] as const)(
    'accepts a planned worker mobile role for %s',
    (source) => {
      expect(check(planned(source)).seedAdmissible).toBe(true);
      expect(check(planned(source)).byteTotals.mobile).toBe(0);
    },
  );
  it('counts pending worker derivations and reports declared-only scale axes (C1, C8)', () => {
    const row = planned('renoda-fixture');
    row.sourceMetadata = { scaleDeclaredAxes: ['width', 'depth'] };
    const report = check(row);
    expect(report.mobileDerivationPending).toBe(1);
    expect(report.scaleBasisDeclaredOnly).toBe(1);
    expect(report.seedAdmissible).toBe(true);
    expect(report.records[0]!.information).toEqual([
      { code: 'scale_basis_declared_only', axes: ['width', 'depth'] },
    ]);
    const plain = check(planned('renoda-sam3d'));
    expect(plain.scaleBasisDeclaredOnly).toBe(0);
    expect(plain.records[0]!.information).toEqual([]);
    expect(gate(validRecord()).mobileDerivationPending).toBe(0);
    expect(
      RecordSchema.safeParse({ ...row, sourceMetadata: { scaleDeclaredAxes: ['width', 'width'] } })
        .success,
    ).toBe(false);
  });
  it('never accepts a worker marker for ABO', () => {
    const row = validRecord();
    row.mobile = { derivation: 'worker' };
    expect(gate(row).records[0]!.reasons).toContain('mobile_derivation_not_allowed');
  });
  it.each([
    [
      'primary_missing',
      (row: CatalogRecord) => {
        row.primary = undefined;
      },
    ],
    [
      'primary_triangles',
      (row: CatalogRecord) => {
        row.primary!.triangles = 50001;
      },
    ],
    [
      'primary_bytes',
      (row: CatalogRecord) => {
        row.primary!.bytes = DEFAULT_LIMITS.maxFileBytes + 1;
      },
    ],
    [
      'primary_texture',
      (row: CatalogRecord) => {
        row.primary!.maxTexturePx = 2049;
      },
    ],
    [
      'primary_pbr_missing',
      (row: CatalogRecord) => {
        row.primary!.pbr.materialCount = 0;
      },
    ],
    [
      'primary_origin',
      (row: CatalogRecord) => {
        row.primary!.bounds.min[1] = 0.1;
      },
    ],
    [
      'primary_scale_mismatch',
      (row: CatalogRecord) => {
        row.primary!.bounds.max[0] += 0.5;
      },
    ],
    [
      'images_not_distinct',
      (row: CatalogRecord) => {
        row.images = [];
      },
    ],
    [
      'status_review',
      (row: CatalogRecord) => {
        row.status = 'review';
      },
    ],
  ] as const)('still enforces %s while a worker mobile is planned', (code, mutate) => {
    for (const source of ['renoda-fixture', 'renoda-sam3d'] as const) {
      const row = planned(source);
      mutate(row);
      const result = check(row);
      expect(result.seedAdmissible).toBe(false);
      expect(result.records[0]!.reasons).toContain(code);
    }
  });
  it('measures/gates a supplied mobile normally and rejects mixed marker/file objects', () => {
    const row = planned('renoda-fixture');
    row.mobile = { ...structuredClone(row.primary!), path: 'mobile.glb', triangles: 25001 };
    expect(check(row).records[0]!.reasons).toContain('mobile_triangles');
    expect(
      RecordSchema.safeParse({ ...row, mobile: { derivation: 'worker', path: 'fake.glb' } })
        .success,
    ).toBe(false);
  });
});

describe('CV2-05a7d owner-approved role widening', () => {
  const table = CategoryRolesSchema.parse(
    JSON.parse(readFileSync(new URL('../data/category-roles.json', import.meta.url), 'utf8')),
  );
  const cases = [
    ['B07B4SCPPX', 'yatak-basligi', 'floor'],
    ['B07B4YXNRL', 'yatak-basligi', 'floor'],
    ['B07DBCFNFR', 'yatak-basligi', 'floor'],
    ['B07QBQD99G', 'yatak-basligi', 'floor'],
    ['B07QFRSM5D', 'yatak-basligi', 'floor'],
    ['B07K7NYB8K', 'ayakkabilik-portmanto', 'wall'],
  ] as const;

  it.each(cases)(
    'admits the source mount of S blocker abo:%s (%s/%s)',
    (modelId, categorySlug, mount) => {
      // Synthetic complete facts isolate role/origin policy; no real assets or S report rewrite.
      const record = validRecord();
      record.modelId = modelId;
      record.categorySlug = categorySlug;
      record.mount = mount;
      if (mount === 'wall')
        for (const asset of [record.primary!, record.mobile!])
          asset.bounds = { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] };
      const before = structuredClone(table);
      before[categorySlug]!.mounts = mount === 'floor' ? ['wall'] : ['floor'];
      delete before[categorySlug]!.originRules[mount];
      expect(gate(record, before, [categorySlug]).records[0]!.reasons).toContain(
        'category_role_mismatch',
      );
      const after = gate(record, table, [categorySlug]);
      expect(after.records[0]!.reasons).not.toContain('category_role_mismatch');
      expect(after.seedAdmissible).toBe(true);
    },
  );

  it('keeps defaults and all original behavior while supplying the added per-source origins', () => {
    expect(table['yatak-basligi']).toMatchObject({
      mounts: ['wall', 'floor'],
      defaultMount: 'wall',
      carriesItems: false,
    });
    expect(table['ayakkabilik-portmanto']).toMatchObject({
      mounts: ['floor', 'wall'],
      defaultMount: 'floor',
      carriesItems: true,
    });
    expect(table['yatak-basligi']!.originRules.floor).toEqual({
      abo: 'bottom-centre',
      'renoda-fixture': 'bottom-centre',
      'renoda-sam3d': 'bottom-centre',
    });
    expect(table['ayakkabilik-portmanto']!.originRules.wall).toEqual({
      abo: 'back-centre',
      'renoda-fixture': 'back-bottom',
      'renoda-sam3d': 'back-bottom',
    });
    expect(table['yatak-basligi']!.mounts).not.toContain('ceiling');
    expect(table['ayakkabilik-portmanto']!.mounts).not.toContain('surface');
  });
});

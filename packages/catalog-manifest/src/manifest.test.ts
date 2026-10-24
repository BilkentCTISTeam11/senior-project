import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CategoryRolesSchema,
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
      'content_missing',
      (r: CatalogRecord) => {
        r.nameTr = undefined;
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
    expect(adaptSam([{ ...row, mount: 'wall' }], ctx).records[0]!.mount).toBe('wall');
    expect(
      adaptSam([row], {
        ...ctx,
        processedFacts: [{ modelId: 'sam', status: 'ok', facts: { mount: 'wall' } }],
      }).records[0]!.mount,
    ).toBe('wall');
    const bad = validRecord();
    bad.mount = 'wall';
    expect(gate(bad).records[0]!.reasons).toContain('category_role_mismatch');
  });
  it('blocks the entire selected opening bundle and missing description alone', () => {
    const r = validRecord();
    r.role = 'opening';
    expect(gate(r).seedBlockers).toEqual(['abo:m']);
    const noDescription = validRecord();
    noDescription.descriptionTr = undefined;
    expect(gate(noDescription).records[0]!.reasons).toEqual(['content_missing']);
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

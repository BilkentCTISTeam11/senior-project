import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AXIS_MAPPING,
  CategoryRolesSchema,
  DEFAULT_LIMITS,
  FIXTURE_SELECTION_EXPECTED,
  OPENING_FIXTURE_SET,
  OPENING_FIXTURE_SOURCES_SHA256,
  RecordSchema,
  createSelection,
  evaluateGate,
  fixtureExclusion,
  isLiftedOpeningFixture,
  openingSpecOf,
  sha256,
  validateFixtureSelection,
  validateOpeningFixtureRows,
  type CatalogManifest,
  type CatalogRecord,
} from './index';

const data = (name: string) => readFileSync(new URL(`../data/${name}`, import.meta.url));
const roles = CategoryRolesSchema.parse(JSON.parse(data('category-roles.json').toString()));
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

type Tuple = [number, number, number];
/** A door record: outer 1.04 x 2.17 x 0.13, model across the wall (z in [-0.1, 0.03]), one `GlassPane` mesh when glazed. */
function openingRecord(overrides: Partial<CatalogRecord> = {}): CatalogRecord {
  const bounds = { min: [-0.52, 0, -0.1] as Tuple, max: [0.52, 2.17, 0.03] as Tuple };
  const primary = {
    path: 'primary.glb',
    sha256: sha256('primary'),
    bytes: 100,
    triangles: 10,
    maxTexturePx: 0,
    unreadableTexture: false,
    pbr: { everyPrimitiveHasMaterial: true, unlit: false, materialCount: 2, primitiveCount: 2 },
    bounds,
    origin: 'measured_bounds' as const,
    front: { value: '+Z', artifactSha256: hash },
  };
  return {
    source: 'renoda-fixture',
    familyKey: `renoda-fixture:family:${'a'.repeat(32)}`,
    modelId: 'door-glazed-white-900x2100',
    selectedSeed: true,
    status: 'ok',
    categorySlug: 'kapi',
    role: 'opening',
    mount: 'wall',
    privateSourceName: 'door-glazed-white-900x2100',
    facts: 'inspected',
    dimensions: { width: 1.04, height: 2.17, depth: 0.13 },
    axisMapping: AXIS_MAPPING,
    scaleBasis: {
      kind: 'generator_params',
      values: { width: 1.04, height: 2.17, depth: 0.13 },
      axisOrder: AXIS_MAPPING,
      evidenceSha256: scaleHash,
    },
    primary,
    mobile: { derivation: 'worker' },
    images: [1, 2].map((n) => ({
      path: `${n}.png`,
      bytes: 100,
      sha256: sha256(String(n)),
      width: 800,
      height: 900,
      role: 'studio_render' as const,
      licence: structuredClone(licence),
    })),
    modelProvenance: {
      licence: structuredClone(licence),
      appearance: { value: 'handoff-described appearance', artifactSha256: hash },
      generator: {
        name: 'gen_fixture.py',
        termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      },
    },
    opening: {
      type: 'DOOR',
      operation: 'SINGLE_LEAF',
      nominal: { width: 0.9, height: 2.1 },
      glazed: true,
      glassMeshes: ['Glass'],
      materialNames: ['Leaf', 'Glass'],
    },
    ...overrides,
  };
}
function gate(input: CatalogRecord, table = roles) {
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
    table,
    leaves,
    hash,
  ).records[0]!;
}
const edit = (fn: (r: CatalogRecord) => void) => {
  const r = openingRecord();
  fn(r);
  return r;
};

describe('CV2-16d1-lite gate: the opening block', () => {
  it('admits a valid door and a valid window (role_unsupported lifted for renoda-fixture kapi/pencere)', () => {
    expect(RecordSchema.safeParse(openingRecord()).success).toBe(true);
    expect(gate(openingRecord()).reasons).toEqual([]);
    const window = edit((r) => {
      r.categorySlug = 'pencere';
      r.opening = {
        type: 'WINDOW',
        operation: 'DOUBLE_LEAF',
        nominal: { width: 1.2, height: 1.3 },
        glazed: true,
        glassMeshes: ['Glass', 'GlassFrosted'],
        materialNames: ['Frame', 'Glass', 'GlassFrosted'],
        sillHeight: 0.9,
      };
      r.dimensions = { width: 1.3, height: 1.3, depth: 0.22 };
      r.scaleBasis!.values = { width: 1.3, height: 1.3, depth: 0.22 };
      r.primary!.bounds = { min: [-0.65, 0, -0.1], max: [0.65, 1.3, 0.12] };
    });
    expect(gate(window).reasons).toEqual([]);
    // A window sill of 0 (that is a door) or above 1.5 m is refused.
    for (const sill of [0, 1.6]) {
      window.opening!.sillHeight = sill;
      expect(gate(window).reasons, String(sill)).toContain('opening_sill_invalid');
    }
    window.opening!.sillHeight = 1.5;
    expect(gate(window).reasons).toEqual([]);
    window.opening!.sillHeight = 0.9;
    // A window without a sill never reaches the DB as NULL.
    delete window.opening!.sillHeight;
    expect(gate(window).reasons).toContain('opening_sill_missing');
  });

  it('admits a sliding door with a slide depth and stack hint; the schema refuses a deeper one', () => {
    const sliding = (depth: number) =>
      edit((r) => {
        r.opening!.operation = 'SLIDING';
        r.opening!.slideDepth = depth;
        r.opening!.stackHint = 'RIGHT';
      });
    expect(gate(sliding(0.2)).reasons).toEqual([]);
    // The schema already refuses a slide depth above the DB limit of 0.30.
    expect(RecordSchema.safeParse(sliding(0.35)).success).toBe(false);
  });

  it('keeps role_unsupported for any other opening source or leaf', () => {
    expect(gate(openingRecord({ source: 'abo' })).reasons).toContain('role_unsupported');
    expect(gate(openingRecord({ source: 'renoda-sam3d' })).reasons).toContain('role_unsupported');
    // kornis/perde/stor are role `opening` too but carry no spec: still refused.
    expect(gate(openingRecord({ categorySlug: 'perde' })).reasons).toContain('role_unsupported');
    expect(gate(openingRecord({ categorySlug: 'kornis' })).reasons).toContain('role_unsupported');
  });

  it.each([
    ['opening_block_missing', (r: CatalogRecord) => delete r.opening],
    ['opening_type_mismatch', (r: CatalogRecord) => (r.opening!.type = 'WINDOW')],
    ['opening_operation_invalid', (r: CatalogRecord) => (r.opening!.operation = 'TILT_TURN')],
    ['opening_operation_invalid', (r: CatalogRecord) => (r.opening!.operation = 'FIXED')],
    ['opening_nominal_invalid', (r: CatalogRecord) => (r.opening!.nominal.width = 1.1)],
    ['opening_nominal_invalid', (r: CatalogRecord) => (r.opening!.nominal.height = 1.9)],
    ['opening_z_extent', (r: CatalogRecord) => (r.primary!.bounds.min[2] = -0.3)],
    ['opening_z_extent', (r: CatalogRecord) => (r.primary!.bounds.max[2] = 0.3)],
    ['opening_glass_missing', (r: CatalogRecord) => (r.opening!.glassMeshes = [])],
    ['opening_glass_unexpected', (r: CatalogRecord) => (r.opening!.glazed = false)],
    ['opening_glass_name', (r: CatalogRecord) => (r.opening!.glassMeshes = ['Pane'])],
    // CV2-16d1: the glass contract is by MATERIAL name, prefix `Glass`, case-sensitive.
    ['opening_glass_name', (r: CatalogRecord) => (r.opening!.glassMeshes = ['glass'])],
    ['opening_glass_not_material', (r: CatalogRecord) => (r.opening!.materialNames = ['Leaf'])],
    [
      'opening_glass_unlisted',
      (r: CatalogRecord) => (r.opening!.materialNames = ['Leaf', 'Glass', 'GlassFrosted']),
    ],
    ['opening_sill_invalid', (r: CatalogRecord) => (r.opening!.sillHeight = 0.3)],
    // CV2-16d1: the web renders as glass exactly what the prefix rule calls glass
    [
      'opening_glass_name_divergent',
      (r: CatalogRecord) => (r.opening!.materialNames = ['Leaf', 'Glass', 'WindowGlass']),
    ],
    [
      'opening_glass_name_divergent',
      (r: CatalogRecord) => (r.opening!.materialNames = ['Leaf', 'Glass', 'glass']),
    ],
    [
      'opening_glass_name_divergent',
      (r: CatalogRecord) => {
        r.opening!.glassMeshes = ['Glass', 'GlassFrame'];
        r.opening!.materialNames = ['Leaf', 'Glass', 'GlassFrame'];
      },
    ],
    ['opening_slide_only', (r: CatalogRecord) => (r.opening!.slideDepth = 0.2)],
    ['opening_slide_only', (r: CatalogRecord) => (r.opening!.stackHint = 'LEFT')],
    ['opening_sliding_incomplete', (r: CatalogRecord) => (r.opening!.operation = 'SLIDING')],
    ['opening_material_names_missing', (r: CatalogRecord) => (r.opening!.materialNames = [])],
    [
      'opening_origin_rule',
      (r: CatalogRecord) =>
        (r.originPolicy = { policy: 'editor_bbox_bottom_center', a04ReceiptSha256: hash }),
    ],
  ])('refuses %s', (code, mutate) => {
    expect(gate(edit(mutate)).reasons).toContain(code);
  });

  it('refuses an opening block on a record that is not a door/window fixture', () => {
    const r = openingRecord({
      source: 'abo',
      categorySlug: 'kanepe',
      role: 'object',
      mount: 'floor',
    });
    expect(gate(r).reasons).toContain('opening_block_unexpected');
  });

  it('admits all 8 declared rows at their declared depth and refuses an over-deep model', () => {
    const rows = JSON.parse(data('selection-r2-sources/fixture-sources-openings.json').toString());
    const build = (row: (typeof rows)[number], depth: number) =>
      edit((r) => {
        const { width, height } = row.declaredDimensions;
        r.modelId = row.name;
        r.categorySlug = row.category;
        r.opening = {
          type: row.kind === 'door' ? 'DOOR' : 'WINDOW',
          operation: row.operation,
          nominal: row.nominal,
          glazed: true,
          glassMeshes: ['Glass'],
          materialNames: ['Frame', 'Glass'],
          ...(row.kind === 'window' && row.category === 'pencere' ? { sillHeight: 0.9 } : {}),
        };
        r.dimensions = { width, height, depth };
        r.scaleBasis!.values = { width, height, depth };
        // flush against the room-side limit: z in [0.17 - depth, 0.17]
        r.primary!.bounds = { min: [-width / 2, 0, 0.17 - depth], max: [width / 2, height, 0.17] };
      });
    expect(rows).toHaveLength(8);
    for (const row of rows) {
      expect(gate(build(row, row.declaredDimensions.depth)).reasons, row.name).toEqual([]);
      expect(gate(build(row, 0.4)).reasons, row.name).toContain('opening_z_extent');
    }
  });

  it.each(['abo', 'renoda-sam3d'] as const)(
    'refuses a %s kapi record that carries an opening block',
    (source) => {
      const reasons = gate(openingRecord({ source })).reasons;
      expect(reasons).toContain('opening_block_unexpected');
      expect(reasons).toContain('role_unsupported');
    },
  );

  it('measures the opening origin on x centre and the sill only (z is the signed extent)', () => {
    expect(gate(openingRecord()).reasons).not.toContain('primary_origin');
    const off = edit((r) => (r.primary!.bounds = { min: [-0.3, 0, -0.1], max: [0.7, 2.17, 0.03] }));
    expect(gate(off).reasons).toContain('primary_origin');
    const lifted = edit(
      (r) => (r.primary!.bounds = { min: [-0.52, 0.1, -0.1], max: [0.52, 2.27, 0.03] }),
    );
    expect(gate(lifted).reasons).toContain('primary_origin');
  });

  it('requires the opening-bottom-centre rule in the role table', () => {
    const table = structuredClone(roles);
    table.kapi!.originRules.wall!['renoda-fixture'] = 'back-bottom';
    expect(gate(openingRecord(), table).reasons).toContain('opening_origin_rule');
  });
});

describe('CV2-16d1 opening spec writer rule', () => {
  const door = { categorySlug: 'kapi', mount: 'wall', anchorType: 'WALL' };
  const nominal = { width: 0.9, height: 2.1 };
  it('maps kapi/pencere to type, operation, clear size and the 16d0a columns on a WALL anchor', () => {
    expect(
      openingSpecOf({ ...door, opening: { type: 'DOOR', operation: 'SINGLE_LEAF', nominal } }),
    ).toEqual({
      openingType: 'DOOR',
      operation: 'SINGLE_LEAF',
      clearWidth: 0.9,
      clearHeight: 2.1,
      sillHeight: 0,
      slideDepth: null,
      stackHint: null,
    });
    expect(
      openingSpecOf({
        categorySlug: 'pencere',
        mount: 'wall',
        anchorType: 'WALL',
        opening: {
          type: 'WINDOW',
          operation: 'FIXED',
          nominal: { width: 1.2, height: 1.3 },
          sillHeight: 0.9,
        },
      }),
    ).toEqual({
      openingType: 'WINDOW',
      operation: 'FIXED',
      clearWidth: 1.2,
      clearHeight: 1.3,
      sillHeight: 0.9,
      slideDepth: null,
      stackHint: null,
    });
    expect(
      openingSpecOf({
        ...door,
        opening: {
          type: 'DOOR',
          operation: 'SLIDING',
          nominal,
          slideDepth: 0.2,
          stackHint: 'LEFT',
        },
      }),
    ).toMatchObject({ slideDepth: 0.2, stackHint: 'LEFT' });
  });
  it('never writes a NULL sill for a window', () => {
    expect(() =>
      openingSpecOf({
        categorySlug: 'pencere',
        mount: 'wall',
        anchorType: 'WALL',
        opening: { type: 'WINDOW', operation: 'FIXED', nominal },
      }),
    ).toThrow('opening_sill_missing');
  });
  it('refuses a wrong mapping: type, anchor, mount, missing block', () => {
    const opening = { type: 'DOOR', operation: 'SINGLE_LEAF', nominal } as const;
    expect(() => openingSpecOf({ ...door, categorySlug: 'pencere', opening })).toThrow(
      'opening_spec_type_mismatch',
    );
    expect(() => openingSpecOf({ ...door, anchorType: 'FLOOR', opening })).toThrow(
      'opening_spec_anchor_not_wall',
    );
    expect(() =>
      openingSpecOf({ ...door, anchorType: 'SURFACE', mount: 'surface', opening }),
    ).toThrow('opening_spec_anchor_not_wall');
    expect(() => openingSpecOf({ ...door, mount: 'floor', opening })).toThrow(
      'opening_spec_anchor_not_wall',
    );
    expect(() => openingSpecOf({ ...door })).toThrow('opening_spec_missing');
  });
  it('cam-bolme (and every other leaf) never gets a spec row; a block on it is refused', () => {
    const floor = { mount: 'floor', anchorType: 'FLOOR' };
    expect(openingSpecOf({ categorySlug: 'cam-bolme', ...floor })).toBeNull();
    expect(openingSpecOf({ categorySlug: 'perde', mount: 'wall', anchorType: 'WALL' })).toBeNull();
    expect(() =>
      openingSpecOf({
        categorySlug: 'cam-bolme',
        ...floor,
        opening: { type: 'DOOR', operation: 'SINGLE_LEAF', nominal },
      }),
    ).toThrow('opening_spec_category_unsupported');
  });
});

describe('CV2-16d1-lite admitted opening set (pinned, the 36-row set untouched)', () => {
  const rows = JSON.parse(data('selection-r2-sources/fixture-sources-openings.json').toString());
  it('pins the new file by its raw bytes', () => {
    expect(
      createHash('sha256')
        .update(data('selection-r2-sources/fixture-sources-openings.json'))
        .digest('hex'),
    ).toBe(OPENING_FIXTURE_SOURCES_SHA256);
  });
  it('holds exactly the eight reviewed rows, none excluded, the balcony as a door under kapi', () => {
    expect(() => validateOpeningFixtureRows(rows)).not.toThrow();
    const balcony = rows.find((r: { name: string }) => r.name === 'window-pvc-balcony-900x2200');
    expect(balcony).toMatchObject({ kind: 'door', category: 'kapi', originalKind: 'window' });
    expect(rows.filter((r: { category: string }) => r.category === 'kapi')).toHaveLength(6);
    expect(rows.filter((r: { category: string }) => r.category === 'pencere')).toHaveLength(2);
    for (const row of rows) expect(isLiftedOpeningFixture(row.name)).toBe(true);
    expect(Object.keys(OPENING_FIXTURE_SET)).toHaveLength(8);
  });
  it('fails closed on a missing, extra, excluded or altered row', () => {
    expect(() => validateOpeningFixtureRows(rows.slice(1))).toThrow(
      'opening_fixture_selection_mismatch',
    );
    expect(() => validateOpeningFixtureRows([...rows, rows[0]])).toThrow(
      'opening_fixture_selection_mismatch',
    );
    expect(() =>
      validateOpeningFixtureRows(
        rows.map((r: object, i: number) => (i ? r : { ...r, exclusion: 'opening_cv2_04' })),
      ),
    ).toThrow('opening_fixture_selection_mismatch');
    expect(() =>
      validateOpeningFixtureRows(
        rows.map((r: object, i: number) => (i ? r : { ...r, operation: 'FIXED' })),
      ),
    ).toThrow('opening_fixture_selection_mismatch');
  });
  it('keeps the pinned 36-row policy as it was (8 exclusions on the old file)', () => {
    const old = JSON.parse(data('selection-r2-sources/fixture-sources.json').toString());
    expect(old).toHaveLength(36);
    expect(() => validateFixtureSelection(old)).not.toThrow();
    expect(FIXTURE_SELECTION_EXPECTED.openings).toBe(8);
    expect(fixtureExclusion('door', 'door-flat-oak-900x2100')).toBe('opening_cv2_04');
  });
  it('the sizes in the file are the declared outer sizes of the old rows', () => {
    const old = JSON.parse(data('selection-r2-sources/fixture-sources.json').toString());
    for (const row of rows) {
      const was = old.find((o: { name: string }) => o.name === row.name);
      expect(was.declaredDimensions).toEqual(row.declaredDimensions);
      expect(was.exclusion).toBe('opening_cv2_04');
    }
  });
});

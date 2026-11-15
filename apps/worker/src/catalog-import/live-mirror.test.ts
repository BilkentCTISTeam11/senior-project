import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSnapshot, type SnapshotData } from './live-mirror-input.js';
import {
  ackOf,
  batchIdOf,
  batchRow,
  buildPlan,
  mirrorId,
  normaliseAssetBase,
  type MirrorPlan,
} from './live-mirror-plan.js';
import { buildSelectExisting, buildUpsert, differingColumns, SPECS } from './live-mirror-sql.js';
import {
  applyAck,
  applyPlan,
  applyRollback,
  assertLocalServer,
  concreteRows,
  dryRunReport,
  MIGRATIONS_DIR,
  rollbackPreview,
  verifyApplied,
} from './live-mirror-write.js';
import { resolveM9CatalogTarget } from './profile.js';
import { readdirSync, existsSync } from 'node:fs';
import { parseFlags, run } from './live-mirror.js';

// ---- a tiny hand-written snapshot (synthetic rows only) ---------------------------------------------------------------------
const ORIGIN = 'https://assets.renoda.app';
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VENDOR = {
  id: uid(900),
  slug: 'abo-vendor',
  companyName: 'ABO',
  description: 'd',
  contactPrefs: { inquiry: false },
};
const STUDIO = {
  id: uid(901),
  slug: 'studio',
  companyName: 'Studio',
  description: null,
  contactPrefs: null,
};
const cat = (n: number, slug: string, children: unknown[] = [], depth = 1) => ({
  id: uid(800 + n),
  name: slug,
  nameEn: null,
  slug,
  depth,
  roomTypes: ['LIVING'],
  productCount: 1,
  children,
});
const categories = [
  cat(1, 'oturma-grubu', [cat(2, 'kanepe'), cat(3, 'koltuk')], 0),
  cat(4, 'yuzey-malzemeleri', [cat(5, 'boya'), cat(6, 'parke')], 0),
];
const credit = (extra: Record<string, unknown> = {}) => ({
  licenceId: 'CC-BY-4.0',
  licenceName: 'CC BY 4.0',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
  author: 'Amazon.com',
  attribution: 'Amazon.com',
  changes: 'optimised',
  sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
  ...extra,
});
const image = (n: number, p: number) => ({
  id: uid(n),
  url: `${ORIGIN}/products/${uid(p)}/images/${uid(n)}.jpg`,
  width: 640,
  height: 480,
});
const objectDetail = (n: number, extra: Record<string, unknown> = {}) => ({
  kind: 'OBJECT',
  categorySlug: 'kanepe',
  surface: null,
  opening: null,
  id: uid(n),
  slug: `sofa-${n}`,
  name: `Sofa ${n}`,
  description: '',
  price: 1000.5,
  currency: 'TRY',
  priceIndicative: true,
  width: 2,
  depth: 1,
  height: 0.9,
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  materials: [],
  colours: [],
  styleTags: [],
  externalUrl: null,
  averageScore: 0,
  reviewCount: 0,
  isBundle: false,
  bundleMembers: [],
  images: [image(n + 100, n), image(n + 200, n)],
  variants: [],
  asset: {
    id: uid(n + 300),
    version: 1,
    tier: 'TIER1_TEAM',
    glbUrl: `${ORIGIN}/products/${uid(n)}/assets/${uid(n + 300)}.glb`,
    mobileGlbUrl: `${ORIGIN}/products/${uid(n)}/assets/${uid(n + 300)}.mobile.glb`,
    usdzUrl: null,
    thumbnailUrl: null,
    triangleCount: 1234,
    boundsWidth: 2,
    boundsDepth: 1,
    boundsHeight: 0.9,
    heightMap: null,
    recessDepth: null,
    recessShape: null,
  },
  vendor: VENDOR,
  family: null,
  otherFromVendor: [{ must: 'be stripped' }],
  ...extra,
});
const modelCredit = (images: number, extra: Record<string, unknown> = {}) =>
  credit({
    source: 'abo',
    generator: null,
    photo: null,
    images: Array.from({ length: images }, () => credit({ role: 'catalogue_photo' })),
    ...extra,
  });
const surfaceSpec = (extra: Record<string, unknown> = {}) => ({
  targets: ['FLOOR'],
  priceUnit: 'M2',
  repeatWidth: 1.9,
  repeatHeight: 1.9,
  colorMapUrl: `${ORIGIN}/catalog/surfaces/ambientcg/x/c.webp`,
  normalMapUrl: `${ORIGIN}/catalog/surfaces/ambientcg/x/n.webp`,
  roughnessMapUrl: `${ORIGIN}/catalog/surfaces/ambientcg/x/r.webp`,
  paintHex: null,
  paintCode: null,
  coverageM2PerLitre: null,
  coats: 2,
  wastePct: null,
  packM2: null,
  ...extra,
});
const surfaceDetail = (n: number, extra: Record<string, unknown> = {}) => ({
  ...objectDetail(n),
  kind: 'SURFACE',
  categorySlug: 'parke',
  slug: `parke-${n}`,
  name: `Parke ${n}`,
  asset: null,
  width: 1,
  depth: 1,
  height: 0.01,
  images: [image(n + 100, n)],
  surface: surfaceSpec(),
  ...extra,
});
const tex = (source: string, slot: string, id: string) =>
  credit({
    source,
    slot,
    licenceId: 'CC0-1.0',
    sourceUrl:
      source === 'polyhaven'
        ? `https://polyhaven.com/a/${id}`
        : `https://ambientcg.com/view?id=${id}`,
  });
const line = (detail: ReturnType<typeof objectDetail>, credits: unknown) => ({
  slug: detail.slug,
  detail,
  credits,
});
const emptyCredits = { models: [], textures: [] };

const o1 = objectDetail(1);
const o2 = objectDetail(2, {
  categorySlug: 'koltuk',
  vendor: STUDIO,
  fixtureType: 'SPOT',
  family: {
    id: uid(700),
    axis: 'SIZE',
    members: [
      { productId: uid(2), label: 'S', axis: 'SIZE', colourHex: null },
      { productId: uid(3), label: 'M', axis: 'SIZE', colourHex: null },
    ],
  },
});
const o3 = objectDetail(3, {
  categorySlug: 'koltuk',
  vendor: STUDIO,
  family: o2.family,
});
const sam = objectDetail(4);
const blender = objectDetail(5, {
  vendor: STUDIO,
  family: {
    id: uid(701),
    axis: 'SIZE',
    members: [
      { productId: uid(5), label: 'A', axis: 'SIZE', colourHex: null },
      { productId: uid(99), label: 'B', axis: 'SIZE', colourHex: null },
    ],
  },
});
const paint = surfaceDetail(6, {
  categorySlug: 'boya',
  slug: 'boya-6',
  surface: surfaceSpec({
    paintHex: '#ebd0cb',
    colorMapUrl: null,
    normalMapUrl: null,
    roughnessMapUrl: null,
    priceUnit: 'LITRE',
  }),
});
const textured = surfaceDetail(7, {
  variants: [
    {
      id: uid(707),
      name: 'Gri',
      type: 'MATERIAL',
      value: `${ORIGIN}/catalog/surfaces/ambientcg/x/v.webp`,
      priceDelta: 0,
      available: true,
      sortOrder: 0,
      sku: 'S-1',
      stock: null,
      minStock: null,
      leadTimeDays: null,
    },
  ],
});
const LINES = [
  line(o1, { models: [modelCredit(2)], textures: [] }),
  line(o2, { models: [modelCredit(2, { source: 'renoda-fixture' })], textures: [] }),
  line(o3, { models: [modelCredit(2)], textures: [] }),
  line(sam, {
    models: [
      modelCredit(2, {
        source: 'renoda-sam3d',
        licenceId: 'LicenseRef-Meta-SAM',
        generator: {
          name: 'fal-ai/sam-3/3d-objects',
          termsUrl: 'https://fal.ai/legal/terms-of-service',
        },
        photo: {
          author: 'Amazon.com',
          licenceId: 'CC-BY-4.0',
          sourceUrl: 'https://x/y.jpg',
          changes: 'logos painted out',
        },
      }),
    ],
    textures: [],
  }),
  line(blender, emptyCredits),
  line(paint, {
    models: [],
    textures: [tex('ambientcg', 'normal', 'Plaster1'), tex('ambientcg', 'roughness', 'Plaster1')],
  }),
  line(textured, {
    models: [],
    textures: [
      tex('ambientcg', 'color', 'Wood1'),
      tex('ambientcg', 'color', 'Wood2'),
      tex('ambientcg', 'normal', 'Wood1'),
      tex('polyhaven', 'roughness', 'wood_rough'),
    ],
  }),
];

let dir: string;
let data: SnapshotData;
const writeSnapshot = (target: string, lines: unknown[], tree: unknown = categories) => {
  mkdirSync(target, { recursive: true });
  writeFileSync(
    join(target, 'list.jsonl'),
    lines.map((l) => JSON.stringify({ slug: (l as { slug: string }).slug })).join('\n') + '\n',
  );
  writeFileSync(join(target, 'categories.json'), JSON.stringify(tree));
  writeFileSync(
    join(target, 'detail.jsonl'),
    lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
  );
  writeFileSync(join(target, 'list.done'), String(lines.length));
};
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'live-mirror-'));
  writeSnapshot(join(dir, 'ok'), LINES);
  data = await readSnapshot(join(dir, 'ok'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const plan = (options: Partial<{ database: string; assetBase: string }> = {}): MirrorPlan =>
  buildPlan(data, { database: 'keyif_m9_catalog', assetBase: ORIGIN, ...options });

describe('M9-1b snapshot reader and planner', () => {
  it('reads the snapshot, strips unused fields and plans the expected rows', () => {
    const p = plan();
    expect(p.errors).toEqual([]);
    expect(p.counts).toMatchObject({
      products: { total: 7, OBJECT: 5, SURFACE: 2 },
      product_images: 5 * 2 + 2,
      assets_3d: 5,
      product_variants: 1,
      product_surface_specs: 2,
      vendors: 2,
      categories: { inTree: 6, usedByProducts: 4 },
      families: { planned: 1, members: 2, skipped: 1 },
      provenance: {
        catalog_source_products: 6,
        catalog_source_models: 4,
        catalog_source_images: 8,
        catalog_source_textures: 6,
        productsWithoutProvenance: 1,
      },
    });
    expect(p.skippedFamilies).toEqual([{ id: uid(701), listedMembers: 2, presentMembers: 1 }]);
    expect(p.withoutProvenance).toEqual(['sofa-5']);
    expect(JSON.stringify(p)).not.toContain('be stripped');
  });
  it('is deterministic, and the digest depends on the target and the asset base', () => {
    expect(plan().digest).toBe(plan().digest);
    expect(plan({ database: 'keyif_m9' }).digest).not.toBe(plan().digest);
    expect(plan({ assetBase: 'http://localhost:9999' }).digest).not.toBe(plan().digest);
    expect(ackOf(plan().digest)).toMatch(/^[a-f0-9]{12}$/);
  });
  it('rewrites stored URLs to the asset base, keeps object keys, refuses foreign hosts', () => {
    const p = plan({ assetBase: 'http://localhost:9999' });
    const product = p.products.find((x) => x.slug === 'sofa-1')!;
    expect(product.images[0]!.url).toBe(
      `http://localhost:9999/products/${uid(1)}/images/${uid(101)}.jpg`,
    );
    expect(product.images[0]!.object_key).toBe(`products/${uid(1)}/images/${uid(101)}.jpg`);
    expect(product.asset!.glb_object_key).toBe(`products/${uid(1)}/assets/${uid(301)}.glb`);
    expect(String(product.asset!.mobile_glb_url).startsWith('http://localhost:9999/')).toBe(true);
    const spec = p.products.find((x) => x.slug === 'parke-7')!;
    expect(String(spec.variants[0]!.value).startsWith('http://localhost:9999/')).toBe(true);
    // provenance keeps the original source URLs
    expect(String(spec.provenance!.textures[0]!.source_url)).toContain('ambientcg.com');
    expect(() => normaliseAssetBase('https://x.test/path')).toThrow('asset_base_invalid');
    for (const bad of [
      'https://x.test',
      'http://assets.renoda.app',
      'https://assets.renoda.app/x',
      'http://localhost.evil.test',
      'http://my-mac.local:9000',
      'ftp://localhost',
    ])
      expect(() => normaliseAssetBase(bad), bad).toThrow('asset_base_invalid');
    for (const good of [
      'https://assets.renoda.app',
      'http://localhost:9999',
      'http://127.0.0.1:8080',
      'https://localhost',
    ])
      expect(normaliseAssetBase(good)).toBe(new URL(good).origin);
    const bad = buildPlan(
      {
        ...data,
        details: data.details.map((d, i) =>
          i === 0
            ? {
                ...d,
                detail: {
                  ...d.detail,
                  images: [
                    { ...d.detail.images[0]!, url: 'https://evil.test/a.jpg' },
                    d.detail.images[1]!,
                  ],
                },
              }
            : d,
        ),
      },
      { database: 'keyif_m9_catalog', assetBase: ORIGIN },
    );
    expect(bad.errors.join()).toContain('unexpected host evil.test');
  });
  it('maps provenance as specified (keys, sources, positional variant keys)', () => {
    const p = plan();
    const by = (slug: string) => p.products.find((x) => x.slug === slug)!;
    const abo = by('sofa-1').provenance!;
    expect(abo.sourceProduct.source).toBe('abo');
    expect(String(abo.sourceProduct.product_key)).toMatch(/^abo:family:[a-f0-9]{32}$/);
    expect(abo.model).toMatchObject({
      model_key: `live-mirror:${uid(1)}`,
      mount: 'floor',
      asset_id: uid(301),
      licence_id: 'CC-BY-4.0',
    });
    expect(abo.images).toHaveLength(2);
    expect(abo.images[0]).toMatchObject({ product_image_id: uid(101), role: 'catalogue_photo' });
    expect(by('sofa-4').provenance!.model).toMatchObject({
      photo_provenance: {
        author: 'Amazon.com',
        licenceId: 'CC-BY-4.0',
        sourceUrl: 'https://x/y.jpg',
        changes: 'logos painted out',
      },
      licence: { generator: { name: 'fal-ai/sam-3/3d-objects' } },
    });
    expect(by('boya-6').provenance!.sourceProduct.source).toBe('renoda-paint');
    expect(String(by('boya-6').provenance!.sourceProduct.product_key)).toMatch(
      /^renoda-paint:[a-f0-9]{32}$/,
    );
    const t = by('parke-7').provenance!;
    expect(t.sourceProduct.source).toBe('ambientcg');
    expect(t.textures.map((x) => [x.slot, x.variant_key, x.source, x.asset_id])).toEqual([
      ['color', null, 'ambientcg', 'Wood1'],
      ['color', 'v1', 'ambientcg', 'Wood2'],
      ['normal', null, 'ambientcg', 'Wood1'],
      ['roughness', null, 'polyhaven', 'wood_rough'],
    ]);
    expect(t.textures.every((x) => x.shared === true && x.object_key === null)).toBe(true);
    expect(by('sofa-5').provenance).toBeNull();
  });
  it('uses deterministic uuid5 ids and a batch id from the snapshot digest', () => {
    const p = plan();
    expect(batchIdOf(p)).toBe(`m9-live-mirror-${p.snapshotDigest.slice(0, 12)}`);
    expect(mirrorId('catalog_source_products', uid(1))).toBe(
      mirrorId('catalog_source_products', uid(1)),
    );
    const row = batchRow(p, 'abcdef1');
    for (const c of [
      'plan_sha256',
      'upload_plan_sha256',
      'manifests_sha256',
      'registry_sha256',
      'report_sha256',
      'selection_sha256',
    ])
      expect(String(row[c])).toMatch(/^[a-f0-9]{64}$/);
    expect(row).toMatchObject({
      kind: 'BULK_ABO',
      status: 'APPLIED',
      profile: 'm9-live-mirror',
      metadata_sha256: null,
    });
  });
  it('creates a family only when every member is present', () => {
    const p = plan();
    expect(p.families).toHaveLength(1);
    expect(p.families[0]!.members.map((m) => [m.product_id, m.is_default, m.sort_order])).toEqual([
      [uid(2), true, 0],
      [uid(3), false, 1],
    ]);
  });
  it('reports bad data instead of guessing', () => {
    const missingCategory = buildPlan(
      {
        ...data,
        details: [
          { ...data.details[0]!, detail: { ...data.details[0]!.detail, categorySlug: 'nope' } },
          ...data.details.slice(1),
        ],
      },
      { database: 'keyif_m9_catalog', assetBase: ORIGIN },
    );
    expect(missingCategory.errors.join()).toContain('category nope is not in the tree');
    const reserved = buildPlan(
      {
        ...data,
        categories: [
          ...data.categories,
          { ...data.categories[0]!, id: uid(950), slug: 'mutfak-modulu', children: [] },
        ],
        details: [
          {
            ...data.details[0]!,
            detail: { ...data.details[0]!.detail, categorySlug: 'mutfak-modulu' },
          },
          ...data.details.slice(1),
        ],
      },
      { database: 'keyif_m9_catalog', assetBase: ORIGIN },
    );
    expect(reserved.errors.join()).toContain('reserved');
    const imageCredits = buildPlan(
      {
        ...data,
        details: [
          {
            ...data.details[0]!,
            credits: {
              models: [{ ...data.details[0]!.credits.models[0]!, images: [] }],
              textures: [],
            },
          },
          ...data.details.slice(1),
        ],
      },
      { database: 'keyif_m9_catalog', assetBase: ORIGIN },
    );
    expect(imageCredits.errors.join()).toContain('0 image credits for 2 images');
  });
  it('validates family members: colour only on colour axes, hex shape, label length', async () => {
    const withMember = (patch: Record<string, unknown>) => {
      const family = {
        ...o2.family,
        members: [{ ...o2.family.members[0]!, ...patch }, o2.family.members[1]!],
      };
      return [
        line({ ...o2, family } as typeof o2, { models: [modelCredit(2)], textures: [] }),
        line({ ...o3, family } as typeof o3, { models: [modelCredit(2)], textures: [] }),
        ...LINES.filter((l) => ![o2.slug, o3.slug].includes(l.slug)),
      ];
    };
    writeSnapshot(join(dir, 'fam1'), withMember({ colourHex: '#aabbcc' }));
    const colourOnSize = buildPlan(await readSnapshot(join(dir, 'fam1')), {
      database: 'keyif_m9_catalog',
      assetBase: ORIGIN,
    });
    expect(colourOnSize.errors.join()).toContain('member label or colour is not valid');
    writeSnapshot(join(dir, 'fam2'), withMember({ colourHex: 'red', axis: 'COLOUR' }));
    await expect(readSnapshot(join(dir, 'fam2'))).rejects.toThrow('snapshot_invalid:detail');
    writeSnapshot(join(dir, 'fam3'), withMember({ axis: 'SHAPE' }));
    await expect(readSnapshot(join(dir, 'fam3'))).rejects.toThrow('snapshot_invalid:detail');
    writeSnapshot(join(dir, 'fam4'), withMember({ label: 'x'.repeat(41) }));
    const longLabel = buildPlan(await readSnapshot(join(dir, 'fam4')), {
      database: 'keyif_m9_catalog',
      assetBase: ORIGIN,
    });
    expect(longLabel.errors.join()).toContain('member label or colour is not valid');
  });
  it('rejects an invalid DTO with a line number and no row content', async () => {
    writeSnapshot(join(dir, 'bad'), [
      { ...LINES[0]!, detail: { ...o1, width: -1, name: 'SECRET-NAME' } },
      ...LINES.slice(1),
    ]);
    const failure = await readSnapshot(join(dir, 'bad')).catch((e: Error) => e);
    expect((failure as Error).message).toMatch(/^snapshot_invalid:detail:1:/);
    expect((failure as Error).message).not.toContain('SECRET');
    writeSnapshot(join(dir, 'bundle'), [
      { ...LINES[0]!, detail: { ...o1, opening: { type: 'DOOR' } } },
    ]);
    await expect(readSnapshot(join(dir, 'bundle'))).rejects.toThrow('snapshot_invalid');
    mkdirSync(join(dir, 'half'), { recursive: true });
    await expect(readSnapshot(join(dir, 'half'))).rejects.toThrow('snapshot_incomplete');
  });
});

describe('M9-1b SQL (idempotency and immutability)', () => {
  const rows = (table: keyof typeof SPECS, n = 2) =>
    Array.from({ length: n }, (_, i) => {
      const r: Record<string, unknown> = {};
      for (const c of SPECS[table].cols)
        r[c.name] = c.cast === 'jsonb' ? { a: i } : c.cast.endsWith('[]') ? [] : `v${i}`;
      return r;
    });
  it('never sets kind or vendor_id on conflict, and guards every update with IS DISTINCT FROM', () => {
    const { text, values } = buildUpsert(SPECS.products, rows('products'));
    const set = text.slice(text.indexOf('DO UPDATE SET'), text.indexOf('WHERE'));
    expect(set).not.toMatch(/"kind"|"vendor_id"|"id"=/);
    expect(set).toContain('"updated_at"=(now() AT TIME ZONE \'UTC\')');
    expect(text).toMatch(
      /WHERE \(.*\) IS DISTINCT FROM \(.*\) RETURNING "id" AS key, \(xmax = 0\) AS inserted$/,
    );
    expect(text).toContain('$1::text,$2::"ProductKind"');
    expect(values).toHaveLength(2 * 22);
  });
  it('uses no update for batch, vendor and category rows', () => {
    for (const t of [
      'catalog_import_batches',
      'users',
      'vendor_profiles',
      'catalog_import_vendors',
      'categories',
    ] as const)
      expect(buildUpsert(SPECS[t], rows(t, 1)).text).toMatch(/ON CONFLICT \("id"\) DO NOTHING$/);
  });
  it('leaves immutable provenance links out of the update set', () => {
    for (const t of [
      'catalog_source_products',
      'catalog_source_models',
      'catalog_source_images',
      'catalog_source_textures',
    ] as const) {
      const text = buildUpsert(SPECS[t], rows(t, 1)).text;
      const set = text.slice(text.indexOf('DO UPDATE SET'), text.indexOf(' WHERE'));
      expect(set).not.toMatch(/"(product_id|source_product_id|source_model_id)"=/);
    }
  });
  it('serialises jsonb, refuses missing columns and oversized statements', () => {
    const { values } = buildUpsert(SPECS.catalog_source_images, rows('catalog_source_images', 1));
    expect(values).toContain(JSON.stringify({ a: 0 }));
    expect(() => buildUpsert(SPECS.product_images, [{ id: 'x' }])).toThrow(
      'live_mirror_missing_column',
    );
    expect(() => buildUpsert(SPECS.product_images, [])).toThrow('live_mirror_empty_statement');
  });
  it('compares stored rows after normalisation (numeric scale, arrays, enums as text) and flags immutable differences', () => {
    const spec = SPECS.products;
    const planned: Record<string, unknown> = {
      ...rows('products', 1)[0],
      price: 28500,
      average_score: 0,
      materials: ['a'],
      width: 2,
    };
    const stored = { ...planned, price: 28500.0, average_score: 0.0 };
    expect(differingColumns(spec, planned, stored)).toEqual({ changed: [], immutableMismatch: [] });
    expect(
      differingColumns(spec, planned, { ...stored, name: 'other', materials: ['b'] }).changed,
    ).toEqual(['name', 'materials']);
    expect(
      differingColumns(spec, planned, { ...stored, kind: 'SURFACE', vendor_id: 'x' })
        .immutableMismatch,
    ).toEqual(['kind', 'vendor_id']);
    expect(buildSelectExisting(SPECS.product_surface_specs, ['a']).text).toContain(
      'targets::text[]',
    );
  });
  it('resolves category and vendor ids and skips foreign provenance without touching the plan', () => {
    const p = plan();
    const product = p.products.find((x) => x.slug === 'sofa-1')!;
    const resolve = {
      vendorIds: new Map([[VENDOR.id, 'local-vendor']]),
      categoryIds: new Map([['kanepe', 'local-kanepe']]),
      batchId: 'm9-live-mirror-x',
    };
    const c = concreteRows(product, resolve, new Set());
    expect(c.products).toMatchObject({ vendor_id: 'local-vendor', category_id: 'local-kanepe' });
    expect(c.products).not.toHaveProperty('category_slug');
    expect(c.catalog_source_products[0]).toMatchObject({ batch_id: 'm9-live-mirror-x' });
    expect(c.catalog_source_models).toHaveLength(1);
    const skipped = concreteRows(product, resolve, new Set([product.id]));
    expect([
      skipped.catalog_source_products,
      skipped.catalog_source_models,
      skipped.catalog_source_images,
    ]).toEqual([[], [], []]);
    expect(product.provenance).not.toBeNull();
  });
});

describe('M9-1b CLI guards (no database is ever reached)', () => {
  const lines: unknown[] = [];
  const out = { line: (v: unknown) => void lines.push(v) };
  const snapshot = () => join(dir, 'ok');
  it('parses flags strictly', () => {
    expect(parseFlags(['--snapshot', 'x', '--offline']).get('--offline')).toBe('1');
    expect(() => parseFlags(['--nope', 'x'])).toThrow('invalid_arguments');
    expect(() => parseFlags(['--snapshot'])).toThrow('invalid_arguments');
    expect(() => parseFlags(['--offline', '--offline'])).toThrow('invalid_arguments');
  });
  it('refuses a wrong database name before reading the snapshot', async () => {
    for (const name of [
      'keyif',
      'keyif_catalog',
      'keyif_mobile',
      'keyif_restore_rehearsal',
      'keyif_m9_catalog_x',
    ])
      await expect(
        run(['--snapshot', '/does/not/exist', '--target', name], {}, out),
      ).rejects.toThrow('unexpected_target');
  });
  it('allows keyif_m9 only with the explicit second-step flag', async () => {
    await expect(
      run(['--snapshot', '/does/not/exist', '--target', 'keyif_m9'], {}, out),
    ).rejects.toThrow('unexpected_target');
    await expect(
      run(['--snapshot', '/does/not/exist', '--allow-room-db', 'keyif_m9'], {}, out),
    ).rejects.toThrow('unexpected_target');
    await expect(
      run(
        [
          '--snapshot',
          snapshot(),
          '--target',
          'keyif_m9',
          '--allow-room-db',
          'keyif_m9',
          '--offline',
        ],
        {},
        out,
      ),
    ).resolves.toBe(0);
  });
  it('refuses a non-loopback or mismatching M9_CATALOG_DATABASE_URL and production', async () => {
    const base = ['--snapshot', snapshot(), '--offline'];
    for (const url of [
      'postgresql://keyif:keyif@db.example.com:5432/keyif_m9_catalog',
      'postgresql://keyif:keyif@localhost:5433/keyif_m9_catalog',
      'postgresql://keyif:keyif@localhost:5432/keyif',
      'postgresql://keyif:keyif@localhost:5432/keyif_m9',
    ])
      await expect(run(base, { M9_CATALOG_DATABASE_URL: url }, out)).rejects.toThrow(
        'unexpected_target',
      );
    await expect(run(base, { NODE_ENV: 'production' }, out)).rejects.toThrow('unexpected_target');
    // DATABASE_URL is ignored entirely
    await expect(
      run(base, { DATABASE_URL: 'postgresql://x@db.example.com/keyif' }, out),
    ).resolves.toBe(0);
  });
  it('requires a matching ack and a tool commit before any connection', async () => {
    const base = ['--snapshot', snapshot(), '--apply'];
    await expect(run(base, {}, out)).rejects.toThrow('mutation_ack_required');
    await expect(
      run([...base, '--ack', 'aaaaaaaaaaaa', '--tool-commit', 'abcdef1'], {}, out),
    ).rejects.toThrow('mutation_ack_required');
    const ack = ackOf(plan().digest);
    await expect(run([...base, '--ack', ack], {}, out)).rejects.toThrow('tool_commit_required');
    // on the room database the ack must be 12 hex (it is then checked against the dry-run diff inside the session)
    const room = [
      '--target',
      'keyif_m9',
      '--allow-room-db',
      'keyif_m9',
      '--tool-commit',
      'abcdef1',
    ];
    await expect(run([...base, ...room], {}, out)).rejects.toThrow('mutation_ack_required');
    await expect(run([...base, ...room, '--ack', 'xyz'], {}, out)).rejects.toThrow(
      'mutation_ack_required',
    );
  });
  it('rollback needs a batch id and an ack; offline excludes writes', async () => {
    await expect(run(['--snapshot', snapshot(), '--rollback'], {}, out)).rejects.toThrow(
      'batch_required',
    );
    await expect(
      run(['--snapshot', snapshot(), '--rollback', '--batch', 'bad'], {}, out),
    ).rejects.toThrow('batch_required');
    await expect(
      run(
        ['--snapshot', snapshot(), '--rollback', '--apply', '--batch', batchIdOf(plan())],
        {},
        out,
      ),
    ).rejects.toThrow('mutation_ack_required');
    // the batch must be the one of this snapshot
    await expect(
      run(
        ['--snapshot', snapshot(), '--rollback', '--batch', 'm9-live-mirror-aaaaaaaaaaaa'],
        {},
        out,
      ),
    ).rejects.toThrow('batch_mismatch');
    await expect(run(['--snapshot', snapshot(), '--offline', '--apply'], {}, out)).rejects.toThrow(
      'invalid_arguments',
    );
  });
  it('prints the offline plan summary with the ack', async () => {
    lines.length = 0;
    expect(await run(['--snapshot', snapshot(), '--offline'], {}, out)).toBe(0);
    expect(lines[0]).toMatchObject({
      mode: 'dry-run',
      database: 'keyif_m9_catalog',
      ack: ackOf(plan().digest),
      errors: [],
    });
    lines.length = 0;
    await run(
      [
        '--snapshot',
        snapshot(),
        '--offline',
        '--target',
        'keyif_m9',
        '--allow-room-db',
        'keyif_m9',
      ],
      {},
      out,
    );
    expect(lines[0]).toMatchObject({ database: 'keyif_m9', ack: null });
  });
});

describe('assertLocalServer (docker published port)', () => {
  const fake = (addr: string | null) =>
    ({ query: async () => ({ rows: [{ addr }] }) }) as unknown as pg.Client;
  it('accepts a socket, loopback, or exactly the expected container address', async () => {
    await expect(assertLocalServer(fake(null))).resolves.toBeUndefined();
    await expect(assertLocalServer(fake('127.0.0.1'))).resolves.toBeUndefined();
    await expect(assertLocalServer(fake('172.19.0.2'), '172.19.0.2')).resolves.toBeUndefined();
  });
  it('refuses any other address, a missing expectation, or a malformed one', async () => {
    await expect(assertLocalServer(fake('172.19.0.2'))).rejects.toThrow('unexpected_target');
    await expect(assertLocalServer(fake('172.19.0.3'), '172.19.0.2')).rejects.toThrow(
      'unexpected_target',
    );
    await expect(assertLocalServer(fake('10.0.0.5'), '10.0.0.5x')).rejects.toThrow(
      'unexpected_target',
    );
  });
});

// ---- fake-client tests: statements are recorded, no database is reached ------------------------------------------------------
type Handler = (text: string, values: unknown[]) => unknown[] | undefined;
function fakeDb(handler: Handler) {
  const calls: { text: string; values: unknown[] }[] = [];
  const client = {
    query: async (text: string, values: unknown[] = []) => {
      calls.push({ text, values });
      const rows = handler(text, values) ?? [];
      return { rows, rowCount: rows.length };
    },
  } as unknown as pg.Client;
  return { calls, client };
}
const migrationRows = () =>
  readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(MIGRATIONS_DIR, e.name, 'migration.sql')))
    .map((e) => ({ migration_name: e.name, done: true, rolled: false }));
interface World {
  plan: MirrorPlan;
  foreign?: string[];
  storedProductName?: { id: string; name: string };
  shadowAssets?: number;
  vendorsBound?: boolean;
  batchCounts?: Record<string, unknown>;
}
const world =
  (w: World): Handler =>
  (text, values) => {
    if (text.includes('to_regclass')) return [{ t: 'x' }];
    if (text.includes('FROM _prisma_migrations')) return migrationRows();
    if (text.includes('FROM plan_definitions')) return [{ id: 'plan-free' }];
    if (text.includes('host(inet_server_addr())')) return [{ addr: null }];
    if (text.includes('current_database()')) return [{ db: w.plan.database }];
    if (text.includes('FROM categories c LEFT JOIN'))
      return w.plan.categories.map((c) => ({
        id: `local-${c.slug}`,
        slug: c.slug,
        name: c.name,
        parent_slug: c.parentSlug,
      }));
    if (text.includes('FROM vendor_profiles v'))
      return w.plan.vendors.map((v) => ({
        id: `local-${v.slug}`,
        slug: v.slug,
        user_id: `u-${v.slug}`,
        bound: !!w.vendorsBound,
      }));
    if (text.includes('batch_id NOT LIKE'))
      return (w.foreign ?? []).map((product_id) => ({ product_id }));
    if (text.includes('FROM "products" WHERE "id" = ANY') && w.storedProductName) {
      const planned = w.plan.products.find((p) => p.id === w.storedProductName!.id)!;
      const resolve = {
        vendorIds: new Map(w.plan.vendors.map((v) => [v.id, `local-${v.slug}`])),
        categoryIds: new Map(w.plan.categories.map((c) => [c.slug, `local-${c.slug}`])),
        batchId: batchIdOf(w.plan),
      };
      return (values[0] as string[]).includes(planned.id)
        ? [
            {
              ...concreteRows(planned, resolve, new Set()).products,
              name: w.storedProductName.name,
            },
          ]
        : [];
    }
    if (text.includes('FROM products WHERE slug')) return [{ n: 0 }];
    if (text.includes('FROM assets_3d WHERE product_id')) return [{ n: w.shadowAssets ?? 0 }];
    if (text.includes('moderated_version IS DISTINCT') && text.startsWith('SELECT'))
      return [{ n: 0 }];
    if (text.startsWith('INSERT INTO "products"') && text.includes('RETURNING'))
      return w.plan.products.map((p) => ({ key: p.id, inserted: true }));
    if (text.includes('SELECT counts FROM catalog_import_batches'))
      return [{ counts: w.batchCounts ?? { createdTracking: true } }];
    return undefined;
  };
const roomTarget = () =>
  resolveM9CatalogTarget({}, { database: 'keyif_m9', allowRoomDb: 'keyif_m9' });
const catalogTarget = () => resolveM9CatalogTarget({});

describe('M9-1b room-database blockers and apply gating', () => {
  const room = () => plan({ database: 'keyif_m9' });
  it('blocks foreign provenance, planned updates and a second current asset on keyif_m9 only', async () => {
    const p = room();
    const victim = p.products.find((x) => x.slug === 'sofa-1')!;
    const { client } = fakeDb(
      world({
        plan: p,
        foreign: [victim.id],
        storedProductName: { id: victim.id, name: 'legacy' },
        shadowAssets: 1,
      }),
    );
    const report = await dryRunReport(client, p);
    expect(report.blockers).toEqual(
      expect.arrayContaining([
        'foreign_provenance:1',
        'room_db_would_update:products:1',
        'foreign_current_asset:1',
      ]),
    );
    const c = plan();
    const other = fakeDb(
      world({
        plan: c,
        foreign: [victim.id],
        storedProductName: { id: victim.id, name: 'legacy' },
        shadowAssets: 1,
      }),
    );
    expect((await dryRunReport(other.client, c)).blockers).toEqual([]);
  });
  it('apply on the room database refuses on a blocker, and on a wrong ack, before any write', async () => {
    const p = room();
    const blocked = fakeDb(world({ plan: p, shadowAssets: 2 }));
    await expect(
      applyPlan(blocked.client, roomTarget(), {
        plan: p,
        toolCommit: 'abcdef1',
        ack: 'aaaaaaaaaaaa',
      }),
    ).rejects.toThrow('blocked:foreign_current_asset:2');
    expect(blocked.calls.some((c) => /^(BEGIN|INSERT|UPDATE|DELETE)/.test(c.text))).toBe(false);
    const clean = fakeDb(world({ plan: p }));
    await expect(
      applyPlan(clean.client, roomTarget(), {
        plan: p,
        toolCommit: 'abcdef1',
        ack: 'aaaaaaaaaaaa',
      }),
    ).rejects.toThrow('mutation_ack_required');
    expect(clean.calls.some((c) => /^(BEGIN|INSERT|UPDATE|DELETE)/.test(c.text))).toBe(false);
  });
  it('the room ack covers the dry-run diff, the catalog ack is the plan digest', async () => {
    const p = room();
    const a = await dryRunReport(fakeDb(world({ plan: p })).client, p);
    const b = await dryRunReport(
      fakeDb(world({ plan: p, shadowAssets: 0, vendorsBound: true })).client,
      p,
    );
    expect(applyAck(p, a)).toMatch(/^[a-f0-9]{12}$/);
    expect(applyAck(p, a)).not.toBe(applyAck(p, b));
    expect(applyAck(p, a)).not.toBe(ackOf(p.digest));
    expect(applyAck(plan())).toBe(ackOf(plan().digest));
    expect(() => applyAck(p)).toThrow('dry_run_required');
  });
  it('moderation covers only products this batch created, never the rest of the chunk', async () => {
    const p = plan();
    const base = world({
      plan: p,
      batchCounts: { createdTracking: true, createdProductIds: [uid(1)] },
    });
    const db = fakeDb((text, values) => {
      // this call "creates" nothing: the upsert returns no inserted rows
      if (text.startsWith('INSERT INTO "products"')) return [];
      return base(text, values);
    });
    await applyPlan(db.client, catalogTarget(), { plan: p, toolCommit: 'abcdef1' });
    const moderation = db.calls.filter((c) => c.text.includes('moderated_version=content_version'));
    expect(moderation.map((c) => c.values[0])).toEqual([[uid(1)]]);
  });
  it('reads the vendors again inside the transaction, after the advisory lock', async () => {
    const p = plan();
    const db = fakeDb(world({ plan: p }));
    await applyPlan(db.client, catalogTarget(), { plan: p, toolCommit: 'abcdef1' });
    const t = db.calls.map((c) => c.text);
    const reads = t.flatMap((x, i) => (x.includes('FROM vendor_profiles v') ? [i] : []));
    const lock = t.findIndex((x) => x.includes('pg_advisory_xact_lock'));
    expect(reads.length).toBeGreaterThanOrEqual(2);
    // the last read sits between a BEGIN/lock and the following COMMIT
    const last = reads[reads.length - 1]!;
    expect(t.slice(0, last).lastIndexOf('BEGIN')).toBeGreaterThan(-1);
    expect(
      t
        .slice(t.slice(0, last).lastIndexOf('BEGIN'), last)
        .some((x) => x.includes('pg_advisory_xact_lock')),
    ).toBe(true);
    expect(lock).toBeGreaterThan(-1);
  });
  it('a family table with nothing to compare still reports what it inserted', () => {
    const { text } = buildUpsert(SPECS.product_families, [{ id: 'f', vendor_id: 'v' }]);
    expect(text).toMatch(
      /ON CONFLICT \("id"\) DO NOTHING RETURNING "id" AS key, true AS inserted$/,
    );
  });
  it('apply records the created ids, marks products moderated and binds reused vendors', async () => {
    const p = plan();
    const counts: Record<string, unknown>[] = [];
    const base = world({ plan: p, vendorsBound: false });
    const db = fakeDb((text, values) => {
      if (text.startsWith('UPDATE catalog_import_batches'))
        counts.push(JSON.parse(String(values[1])));
      return base(text, values);
    });
    const result = await applyPlan(db.client, catalogTarget(), { plan: p, toolCommit: 'abcdef1' });
    expect(result.boundVendors).toEqual(['abo-vendor', 'studio']);
    expect(result.createdVendors).toEqual([]);
    const insertedFor = (table: string) =>
      db.calls.filter((c) => c.text.startsWith(`INSERT INTO "${table}"`));
    expect(insertedFor('catalog_import_vendors')).toHaveLength(1);
    expect(insertedFor('users')).toHaveLength(0);
    const batch = insertedFor('catalog_import_batches')[0]!;
    expect(batch.values.map(String).join('|')).toContain('createdTracking');
    expect(db.calls.some((c) => c.text.includes('moderated_version=content_version'))).toBe(true);
    expect(
      counts.some(
        (c) =>
          Array.isArray(c.createdProductIds) &&
          (c.createdProductIds as string[]).length === p.products.length,
      ),
    ).toBe(true);
    // the moderation update runs after the image upsert of the same chunk
    const order = db.calls.map((c) => c.text);
    expect(order.findIndex((t) => t.startsWith('INSERT INTO "product_images"'))).toBeLessThan(
      order.findIndex((t) => t.includes('moderated_version=content_version')),
    );
  });
});

describe('M9-1b rollback scope', () => {
  const p = () => plan();
  const [a, b, c] = [uid(1), uid(2), uid(3)];
  const rollbackWorld =
    (counts: Record<string, unknown>): Handler =>
    (text, values) => {
      if (text.startsWith('SELECT rolled_back_at')) return [{ rolled: false, counts }];
      if (text.startsWith('SELECT product_id FROM catalog_source_products WHERE batch_id=$1'))
        return [{ product_id: a }, { product_id: b }, { product_id: c }];
      if (text.startsWith('SELECT id FROM products WHERE id = ANY'))
        return (values[0] as string[]).map((id) => ({ id }));
      if (text.includes('batch_id <> $2')) return [{ product_id: b }];
      if (text.includes('count(*)::int AS n')) return [{ n: 0 }];
      if (text.includes('FROM catalog_import_vendors WHERE batch_id'))
        return [
          { id: 'bind-1', slug: 'abo-vendor', user_id: 'u1', vendor_profile_id: 'v1' },
          { id: 'bind-2', slug: 'studio', user_id: 'u2', vendor_profile_id: 'v2' },
        ];
      if (text.includes('current_database()')) return [{ db: 'keyif_m9_catalog' }];
      if (text.includes('host(inet_server_addr())')) return [{ addr: null }];
      return undefined;
    };
  it('requires the batch of this snapshot', async () => {
    const db = fakeDb(rollbackWorld({}));
    await expect(
      rollbackPreview(db.client, catalogTarget(), p(), 'm9-live-mirror-aaaaaaaaaaaa'),
    ).rejects.toThrow('batch_mismatch');
  });
  it('a tracked batch deletes only the recorded creations, minus rows of other batches', async () => {
    const db = fakeDb(
      rollbackWorld({
        createdTracking: true,
        createdProductIds: [a, b],
        createdVendors: ['studio'],
        createdCategories: [{ slug: 'boya', id: 'cat-1' }],
      }),
    );
    const preview = await rollbackPreview(db.client, catalogTarget(), p(), batchIdOf(p()));
    expect(preview).toMatchObject({
      tracked: true,
      deletableProductIds: [a],
      createdVendors: ['studio'],
    });
    expect(preview.counts).toMatchObject({ products: 1, categories: 1 });
    const done = fakeDb(rollbackWorld({}));
    await applyRollback(done.client, catalogTarget(), preview);
    const del = done.calls.filter((x) => x.text.startsWith('DELETE FROM products'));
    expect(del.map((x) => x.values[0])).toEqual([[a]]);
    // the reused vendor keeps its profile and user; only the vendor this batch created is removed
    const sql = done.calls.map((x) => x.text);
    expect(sql.filter((t) => t.startsWith('DELETE FROM catalog_import_vendors'))).toHaveLength(2);
    expect(
      done.calls
        .filter((x) => x.text.startsWith('DELETE FROM vendor_profiles'))
        .map((x) => x.values[0]),
    ).toEqual(['v2']);
    expect(
      done.calls.filter((x) => x.text.startsWith('DELETE FROM users')).map((x) => x.values[0]),
    ).toEqual(['u2']);
    expect(sql.some((t) => t.includes('DELETE FROM categories c'))).toBe(true);
    // the rollback ack depends on the scope
    const other = fakeDb(
      rollbackWorld({
        createdTracking: true,
        createdProductIds: [a],
        createdVendors: [],
        createdCategories: [],
      }),
    );
    expect(
      (await rollbackPreview(other.client, catalogTarget(), p(), batchIdOf(p()))).ack,
    ).not.toBe(preview.ack);
  });
  it('an untracked (older) batch falls back to its provenance rows and treats bound vendors as created', async () => {
    const db = fakeDb(rollbackWorld({}));
    const preview = await rollbackPreview(db.client, catalogTarget(), p(), batchIdOf(p()));
    expect(preview).toMatchObject({
      tracked: false,
      deletableProductIds: [a, c],
      createdVendors: null,
    });
  });
});

describe('M9-1b door and window products (product_opening_specs)', () => {
  const opening = (n: number, extra: Record<string, unknown> = {}) => ({
    productId: uid(n),
    openingType: 'DOOR',
    operation: 'SINGLE_LEAF',
    clearWidth: 0.742,
    clearHeight: 2.019,
    sillHeight: 0,
    slideDepth: null,
    stackHint: null,
    ...extra,
  });
  const withDoors = [...categories, cat(7, 'kapi-pencere', [cat(8, 'kapi'), cat(9, 'pencere')], 0)];
  // Outer sizes follow the clear sizes (clear 0.742 x 2.019 inside 0.916 x 2.106), the anchor is WALL, the leaf is kapi/pencere.
  const wall = { anchorType: 'WALL', width: 0.916, height: 2.106 };
  const door = objectDetail(21, { ...wall, categorySlug: 'kapi', opening: opening(21) });
  const sliding = objectDetail(22, {
    ...wall,
    categorySlug: 'pencere',
    opening: opening(22, {
      openingType: 'WINDOW',
      operation: 'SLIDING',
      sillHeight: 0.9,
      slideDepth: 0.1,
      stackHint: 'LEFT',
    }),
  });
  const bare = objectDetail(23, {
    ...wall,
    categorySlug: 'kapi',
    opening: opening(23, { clearWidth: null, clearHeight: null, sillHeight: null }),
  });
  const lines = (...details: ReturnType<typeof objectDetail>[]) =>
    details.map((d) => line(d, { models: [modelCredit(2)], textures: [] }));
  const planOf = async (name: string, ...details: ReturnType<typeof objectDetail>[]) => {
    writeSnapshot(join(dir, name), lines(...details), withDoors);
    return buildPlan(await readSnapshot(join(dir, name)), {
      database: 'keyif_m9_catalog',
      assetBase: ORIGIN,
    });
  };

  it('plans one opening row per door or window and counts them', async () => {
    const p = await planOf('openings', door, sliding, bare, o1);
    expect(p.errors).toEqual([]);
    expect(p.counts.product_opening_specs).toBe(3);
    expect(p.counts.product_surface_specs).toBe(0);
    const by = (slug: string) => p.products.find((x) => x.slug === slug)!;
    expect(by('sofa-21').openingSpec).toEqual({
      product_id: uid(21),
      opening_type: 'DOOR',
      operation: 'SINGLE_LEAF',
      clear_width: 0.742,
      clear_height: 2.019,
      sill_height: 0,
      slide_depth: null,
      stack_hint: null,
    });
    expect(by('sofa-22').openingSpec).toMatchObject({
      opening_type: 'WINDOW',
      operation: 'SLIDING',
      slide_depth: 0.1,
      stack_hint: 'LEFT',
    });
    expect(by('sofa-1').openingSpec).toBeNull();
  });
  it('covers the opening rows in the plan digest', async () => {
    const a = await planOf('openings-a', door);
    const b = await planOf(
      'openings-b',
      objectDetail(21, { ...wall, categorySlug: 'kapi', opening: opening(21, { clearWidth: 0.8 }) }),
    );
    const c = await planOf('openings-c', objectDetail(21, { ...wall, categorySlug: 'kapi', opening: null }));
    expect(new Set([a.digest, b.digest, c.digest]).size).toBe(3);
  });
  it('rejects bad enum values and a missing or foreign productId in the DTO', async () => {
    for (const [name, extra] of [
      ['enum-type', { openingType: 'OPENING' }],
      ['enum-op', { operation: 'FLIP' }],
      ['enum-stack', { stackHint: 'UP' }],
      ['no-id', { productId: 'x' }],
    ] as const) {
      writeSnapshot(
        join(dir, name),
        lines(objectDetail(21, { ...wall, categorySlug: 'kapi', opening: opening(21, extra) })),
        withDoors,
      );
      await expect(readSnapshot(join(dir, name)), name).rejects.toThrow(
        /^snapshot_invalid:detail:1:detail\.opening/,
      );
    }
  });
  it('reports a productId of another product, an opening on a SURFACE and DB-check violations as plan errors', async () => {
    const errors = async (name: string, detail: ReturnType<typeof objectDetail>) =>
      (await planOf(name, detail)).errors.join();
    const door21 = (extra: Record<string, unknown>) =>
      objectDetail(21, { ...wall, categorySlug: 'kapi', ...extra });
    expect(await errors('e-id', door21({ opening: opening(99) }))).toContain(
      'opening.productId is not the product id',
    );
    expect(
      await errors('e-sill', door21({ opening: opening(21, { sillHeight: 0.2 }) })),
    ).toContain('door opening needs a sill height of 0 or null');
    expect(
      await errors('e-neg', door21({ opening: opening(21, { clearWidth: -1 }) })),
    ).toContain('opening dimension out of range');
    expect(
      await errors(
        'e-slide',
        door21({ opening: opening(21, { slideDepth: 0.5, operation: 'SLIDING' }) }),
      ),
    ).toContain('opening dimension out of range');
    expect(
      await errors('e-stack', door21({ opening: opening(21, { stackHint: 'LEFT' }) })),
    ).toContain('belong to a SLIDING opening');
    const surfaceWithOpening = surfaceDetail(24, { opening: opening(24) });
    expect(await errors('e-surface', surfaceWithOpening as never)).toContain(
      'an opening spec belongs to an OBJECT product',
    );
  });
  it('applies the seed gate: kapi <-> DOOR, pencere <-> WINDOW, WALL anchor, a spec for every kapi/pencere, clear <= outer', async () => {
    const door21 = (extra: Record<string, unknown>) =>
      objectDetail(21, { ...wall, categorySlug: 'kapi', ...extra });
    const errors = async (name: string, detail: ReturnType<typeof objectDetail>) =>
      (await planOf(name, detail)).errors.join();
    expect(await errors('g-ok', door21({ opening: opening(21) }))).toBe('');
    expect(await errors('g-missing', door21({ opening: null }))).toContain(
      'a kapi product needs an opening spec (DOOR)',
    );
    expect(
      await errors('g-missing-w', objectDetail(21, { ...wall, categorySlug: 'pencere', opening: null })),
    ).toContain('a pencere product needs an opening spec (WINDOW)');
    expect(
      await errors('g-type-door', door21({ opening: opening(21, { openingType: 'WINDOW', sillHeight: 0.9 }) })),
    ).toContain('opening type WINDOW does not match category kapi (DOOR)');
    expect(
      await errors(
        'g-type-win',
        objectDetail(21, { ...wall, categorySlug: 'pencere', opening: opening(21) }),
      ),
    ).toContain('opening type DOOR does not match category pencere (WINDOW)');
    expect(await errors('g-anchor', door21({ anchorType: 'FLOOR', opening: opening(21) }))).toContain(
      'an opening product must have a WALL anchor',
    );
    expect(
      await errors('g-category', objectDetail(21, { ...wall, opening: opening(21) })),
    ).toContain('category kanepe cannot carry an opening spec');
    expect(
      await errors('g-clear-w', door21({ opening: opening(21, { clearWidth: 0.95 }) })),
    ).toContain('opening clear size exceeds the outer size');
    expect(
      await errors('g-clear-h', door21({ opening: opening(21, { clearHeight: 2.2 }) })),
    ).toContain('opening clear size exceeds the outer size');
    // 1 mm of float noise is allowed, as in the vendor API
    expect(await errors('g-slack', door21({ opening: opening(21, { clearWidth: 0.9165 }) }))).toBe('');
  });
  it('verifyApplied counts door/window products without an opening spec row', async () => {
    const p = await planOf('openings-verify', door);
    const seen: string[] = [];
    const client = {
      query: async (text: string) => {
        seen.push(text);
        return { rows: [{ n: text.includes('product_opening_specs') ? 2 : 0 }] };
      },
    } as unknown as pg.Client;
    const out = await verifyApplied(client, p);
    expect(out.openingProductsWithoutSpec).toBe(2);
    expect(out.surfacesWithoutSpec).toBe(0);
    const text = seen.find((t) => t.includes('product_opening_specs'))!;
    expect(text).toContain(`c.slug IN ('kapi','pencere')`);
    expect(text).toContain('NOT EXISTS');
  });
  it('upserts the opening table idempotently and compares stored rows', async () => {
    const p = await planOf('openings-sql', door);
    const row = p.products[0]!.openingSpec!;
    const { text } = buildUpsert(SPECS.product_opening_specs, [row]);
    expect(text).toContain('INSERT INTO "product_opening_specs"');
    expect(text).toContain('IS DISTINCT FROM');
    expect(text).toContain('"OpeningProductType"');
    expect(buildSelectExisting(SPECS.product_opening_specs, ['a']).text).toContain(
      '"opening_type"::text',
    );
    expect(differingColumns(SPECS.product_opening_specs, row, { ...row })).toEqual({
      changed: [],
      immutableMismatch: [],
    });
    expect(
      differingColumns(SPECS.product_opening_specs, row, { ...row, clear_width: 0.9 }).changed,
    ).toEqual(['clear_width']);
    const resolve = {
      vendorIds: new Map<string, string>(),
      categoryIds: new Map<string, string>(),
      batchId: 'b',
    };
    expect(concreteRows(p.products[0]!, resolve, new Set()).product_opening_specs).toEqual([row]);
  });
  it('the dry run reports the opening rows as created, updated or unchanged', async () => {
    const p = await planOf('openings-dry', door, sliding);
    const base = world({ plan: p });
    const row = p.products.find((x) => x.slug === 'sofa-21')!.openingSpec!;
    const same = p.products.find((x) => x.slug === 'sofa-22')!.openingSpec!;
    const { client } = fakeDb((text, values) => {
      if (text.includes('FROM "product_opening_specs" WHERE "product_id" = ANY'))
        return [{ ...row, clear_width: 0.5 }, { ...same }].filter((r) =>
          (values[0] as string[]).includes(String(r.product_id)),
        );
      return base(text, values);
    });
    const report = await dryRunReport(client, p);
    expect(report.tables.product_opening_specs).toEqual({
      planned: 2,
      created: 0,
      updated: 1,
      unchanged: 1,
    });
    expect(report.blockers).toEqual([]);
    const emptyDb = fakeDb(world({ plan: p }));
    expect((await dryRunReport(emptyDb.client, p)).tables.product_opening_specs).toEqual({
      planned: 2,
      created: 2,
      updated: 0,
      unchanged: 0,
    });
  });
  it('apply writes the opening rows after their product, and a room-database update is a blocker', async () => {
    const p = await planOf('openings-apply', door);
    const { client, calls } = fakeDb(world({ plan: p }));
    await applyPlan(client, catalogTarget(), { plan: p, toolCommit: 'abc1234' });
    const writes = calls.map((c) => c.text).filter((t) => t.startsWith('INSERT INTO'));
    const at = (table: string) => writes.findIndex((t) => t.startsWith(`INSERT INTO "${table}"`));
    expect(at('product_opening_specs')).toBeGreaterThan(at('products'));
    expect(at('product_opening_specs')).toBeGreaterThan(-1);
    // rollback needs no extra statement: the opening row cascades with its product (FK ON DELETE CASCADE)
    const room = buildPlan(await readSnapshot(join(dir, 'openings-apply')), {
      database: 'keyif_m9',
      assetBase: ORIGIN,
    });
    const row = room.products[0]!.openingSpec!;
    const db = world({ plan: room });
    const roomDb = fakeDb((text, values) =>
      text.includes('FROM "product_opening_specs" WHERE "product_id" = ANY')
        ? [{ ...row, operation: 'FIXED' }]
        : db(text, values),
    );
    expect((await dryRunReport(roomDb.client, room)).blockers).toContain(
      'room_db_would_update:product_opening_specs:1',
    );
  });
});

describe('CV2-24 4c drape and fold in the live mirror', () => {
  const asset = (n: number, extra: Record<string, unknown>) => {
    const base = objectDetail(n).asset as Record<string, unknown>;
    return objectDetail(n, { asset: { ...base, ...extra } });
  };
  const DRAPE = { version: 1, side: 0.055, foot: 0.055, down: 0.26, refW: 1, refL: 2 };
  const fold = (n: number) => ({
    glbUrl: `${ORIGIN}/catalog/objects/x/${n}.fold.glb`,
    mobileGlbUrl: `${ORIGIN}/catalog/objects/x/${n}.fold.mobile.glb`,
    boundsWidth: 1.1,
    boundsDepth: 0.6,
    boundsHeight: 0.2,
    triangleCount: 3000,
    fileSize: 4321,
  });
  const planOf = async (name: string, ...details: ReturnType<typeof objectDetail>[]) => {
    writeSnapshot(
      join(dir, name),
      details.map((d) => line(d, { models: [modelCredit(2)], textures: [] })),
    );
    return buildPlan(await readSnapshot(join(dir, name)), {
      database: 'keyif_m9_catalog',
      assetBase: 'http://localhost:9999',
    });
  };

  it('mirrors the drape columns and the folded model, rewriting both fold urls to the asset base', async () => {
    const p = await planOf('drape-ok', asset(31, { drape: DRAPE, fold: fold(31) }));
    expect(p.errors).toEqual([]);
    const row = p.products.find((x) => x.slug === 'sofa-31')!.asset!;
    expect(row).toMatchObject({
      drape_version: 1,
      drape_side: 0.055,
      drape_foot: 0.055,
      drape_down: 0.26,
      drape_ref_w: 1,
      drape_ref_l: 2,
      fold_glb_url: 'http://localhost:9999/catalog/objects/x/31.fold.glb',
      fold_mobile_glb_url: 'http://localhost:9999/catalog/objects/x/31.fold.mobile.glb',
      fold_bounds_width: 1.1,
      fold_bounds_depth: 0.6,
      fold_bounds_height: 0.2,
      fold_triangle_count: 3000,
      fold_file_size: 4321,
    });
  });
  it('an old snapshot without the fields still parses, and every column plans as null', async () => {
    const p = await planOf('drape-none', objectDetail(32));
    expect(p.errors).toEqual([]);
    const row = p.products.find((x) => x.slug === 'sofa-32')!.asset!;
    for (const k of ['drape_version', 'drape_side', 'drape_foot', 'drape_down', 'drape_ref_w', 'drape_ref_l', 'fold_glb_url', 'fold_mobile_glb_url', 'fold_bounds_width', 'fold_bounds_depth', 'fold_bounds_height', 'fold_triangle_count', 'fold_file_size'])
      expect(row[k], k).toBeNull();
  });
  it('a drape without a fold keeps the fold columns null; a fold without a drape is refused', async () => {
    const p = await planOf('drape-only', asset(33, { drape: DRAPE, fold: null }));
    const row = p.products.find((x) => x.slug === 'sofa-33')!.asset!;
    expect(row.drape_down).toBe(0.26);
    expect(row.fold_glb_url).toBeNull();
    writeSnapshot(join(dir, 'fold-only'), [line(asset(34, { fold: fold(34) }), { models: [modelCredit(2)], textures: [] })]);
    await expect(readSnapshot(join(dir, 'fold-only'))).rejects.toThrow(/^snapshot_invalid:detail:1/);
  });
  it('refuses a fold url on a foreign host like every other asset url', async () => {
    const p = await planOf('drape-foreign', asset(35, { drape: DRAPE, fold: { ...fold(35), glbUrl: 'https://evil.test/x.glb' } }));
    expect(p.errors.length).toBeGreaterThan(0);
  });
  it('lists the drape and fold columns in the asset descriptor and the foreign host check', async () => {
    const names = SPECS.assets_3d.cols.map((c) => c.name);
    for (const k of ['drape_version', 'drape_side', 'drape_foot', 'drape_down', 'drape_ref_w', 'drape_ref_l', 'fold_glb_url', 'fold_mobile_glb_url', 'fold_bounds_width', 'fold_bounds_depth', 'fold_bounds_height', 'fold_triangle_count', 'fold_file_size'])
      expect(names, k).toContain(k);
    expect(SPECS.assets_3d.cols.find((c) => c.name === 'drape_version')!.cast).toBe('int2');
    const written: string[] = [];
    const client = {
      query: async (text: string) => {
        written.push(text);
        return { rows: [{ n: 0 }] };
      },
    } as unknown as pg.Client;
    await verifyApplied(client, { products: [], assetBase: 'http://localhost:9999' } as unknown as MirrorPlan);
    const foreign = written.find((t) => t.includes('a.fold_glb_url'));
    expect(foreign).toContain('a.fold_glb_url NOT LIKE');
    expect(foreign).toContain('a.fold_mobile_glb_url NOT LIKE');
  });
});

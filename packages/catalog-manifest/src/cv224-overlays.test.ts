import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CATALOG_GATED_SLUGS } from './catalog-gated';
import {
  CV216_OVERLAY_PINS,
  cv216Sources,
  mergedCanonicalLeaves as mergedCv216Leaves,
  mergedRoles as mergedCv216Roles,
} from './cv216-overlays';
import {
  CV222_GATED_SLUGS,
  CV222_OVERLAY_PINS,
  mergedCanonicalLeaves as mergedCv222Leaves,
  mergedRoles as mergedCv222Roles,
} from './cv222-overlays';
import * as cv216Data from './cv216-data';
import * as cv222Data from './cv222-data';
import * as cv224Data from './cv224-data';
import {
  CV224_GATED_SLUGS,
  CV224_LEAF_SLUGS,
  CV224_OVERLAY_PINS,
  mergedCanonicalLeaves,
  mergedRoles,
} from './cv224-overlays';
import { sha256, stableJson } from './identity';
import { planObjectImport, staticObjectBlock } from './object-import';
import { syntheticLoadedObjectSet, syntheticObjectRecords } from './testing/object-synthetic';
import { CategoryRolesSchema } from './schema';

const file = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const json = <T>(name: string) => JSON.parse(file(name)) as T;
const frozenCarsaf = () =>
  JSON.parse(
    readFileSync(
      new URL('../../../apps/api/prisma/seed/catalog-cv224-carsaf-v1.json', import.meta.url),
      'utf8',
    ),
  ) as { category: { slug: string; leaf: { anchors: string[]; originRules: object } } };

describe('CV2-24 4j carsaf overlay (spec CV2-24 rev 15, step 4j)', () => {
  it('leaves the CV2-16 and CV2-22 pins and data modules untouched', () => {
    expect(CV216_OVERLAY_PINS.categoryRolesSha256).toBe(
      '4c2278f7426850a0347406aa2f90bd54bc1f674e997e6940fcc1031629cfe1e6',
    );
    expect(CV222_OVERLAY_PINS).toEqual({
      categoryRolesSha256: '6586cad04cec3d00a6a6acbe7e92eac5262b130e91ac1a6ea6299df3e615ee31',
      canonicalLeavesSha256: 'ef82f8ee20c0919250879bd736258af95c09b7e0204b1f2e343a4cf5e8731c70',
      gatedSha256: '8a816041a71484a69ae14efca680d9e319645e7418c3acde1c761e55df5f0429',
    });
    expect(Object.keys(cv216Data).some((k) => /CV22[24]/.test(k))).toBe(false);
    expect(Object.keys(cv222Data).some((k) => k.startsWith('CV224'))).toBe(false);
    expect(Object.keys(cv224Data).sort()).toEqual([
      'CV224_CANONICAL_LEAVES_BYTES',
      'CV224_GATED_BYTES',
      'CV224_ROLES_BYTES',
    ]);
  });

  it('overlay shas match the files and the embedded bytes; every overlay file is canonical JSON', () => {
    const files = {
      categoryRolesSha256: ['data/category-roles-cv224.json', cv224Data.CV224_ROLES_BYTES],
      canonicalLeavesSha256: [
        'data/canonical-leaves-cv224.json',
        cv224Data.CV224_CANONICAL_LEAVES_BYTES,
      ],
      gatedSha256: ['data/catalog-gated-cv224.json', cv224Data.CV224_GATED_BYTES],
    } as const;
    for (const [pin, [name, embedded]] of Object.entries(files)) {
      const bytes = file(name);
      expect(embedded, name).toBe(bytes);
      expect(sha256(bytes), name).toBe(CV224_OVERLAY_PINS[pin as keyof typeof CV224_OVERLAY_PINS]);
      expect(stableJson(JSON.parse(bytes)), name).toBe(bytes);
    }
  });

  it('the roles row is generated from the frozen carsaf file: surface only, the three legacy sources, renoda-fixture bottom-centre', () => {
    const frozen = frozenCarsaf();
    const row = json<Record<string, unknown>>('data/category-roles-cv224.json');
    expect(Object.keys(row)).toEqual([frozen.category.slug]);
    expect(row.carsaf).toEqual({
      role: 'object',
      carriesItems: false,
      mounts: ['surface'],
      defaultMount: 'surface',
      originRules: {
        surface: { abo: null, 'renoda-fixture': 'bottom-centre', 'renoda-sam3d': null },
      },
    });
    expect(frozen.category.leaf.anchors).toEqual(['SURFACE']);
    expect(frozen.category.leaf.originRules).toEqual({
      surface: { 'renoda-fixture': 'bottom-centre' },
    });
    // the same row as the other bedding leaves of CV2-22
    expect(row.carsaf).toEqual(
      json<Record<string, unknown>>('data/category-roles-cv222.json').battaniye,
    );
  });

  it.each(['repository', 'bulk-r1'] as const)(
    'mergedRoles(%s) = pinned + cv216 + cv222 + cv224: every earlier row is untouched, the overlay adds exactly carsaf',
    (base) => {
      const before = mergedCv222Roles(base);
      const merged = mergedRoles(base);
      for (const slug of Object.keys(before)) expect(merged[slug], slug).toEqual(before[slug]);
      expect(Object.keys(merged).filter((slug) => !Object.hasOwn(before, slug))).toEqual([
        'carsaf',
      ]);
      expect(() => CategoryRolesSchema.parse(merged)).not.toThrow();
      // A copy: callers cannot mutate the cached tables.
      (merged.carsaf as { mounts: string[] }).mounts.push('wall');
      expect(mergedRoles(base).carsaf!.mounts).toEqual(['surface']);
    },
  );

  it('the overlay never redefines a pinned, CV2-16 or CV2-22 slug', () => {
    for (const base of ['repository', 'bulk-r1'] as const)
      for (const slug of Object.keys(json('data/category-roles-cv224.json')))
        expect(Object.hasOwn(mergedCv222Roles(base), slug), slug).toBe(false);
    for (const slug of json<string[]>('data/canonical-leaves-cv224.json'))
      expect(mergedCv222Leaves()).not.toContain(slug);
  });

  it('merged canonical leaves are the CV2-22 merge plus carsaf (97 + 14 + 20 + 1 = 132), sorted by byte order', () => {
    const before = mergedCv222Leaves();
    const merged = mergedCanonicalLeaves();
    expect(merged).toHaveLength(before.length + 1);
    expect(merged).toHaveLength(132);
    expect(merged).toContain('carsaf');
    expect(mergedCv216Leaves()).not.toContain('carsaf');
    expect([...merged]).toEqual([...merged].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect([...CV224_LEAF_SLUGS]).toEqual(['carsaf']);
  });

  it('gate list: carsaf joins the public gate list once (15 + 28 + 1 = 44); the CV2-22 list keeps its 28', () => {
    expect([...CV224_GATED_SLUGS]).toEqual(['carsaf']);
    expect(CV222_GATED_SLUGS.size).toBe(28);
    expect(CV222_GATED_SLUGS.has('carsaf')).toBe(false);
    expect(CATALOG_GATED_SLUGS.size).toBe(44);
    expect(CATALOG_GATED_SLUGS.has('carsaf')).toBe(true);
  });

  it("the importer's static gate refuses a carsaf record without the overlay and passes the role / leaf check with it", () => {
    const record = { ...syntheticObjectRecords()[0]!, categorySlug: 'carsaf' };
    const context = (
      leaves: readonly string[],
      roles: Parameters<typeof staticObjectBlock>[1]['roles'],
    ) => ({
      sources: cv216Sources(),
      leaves: new Set(leaves),
      roles,
      vendorSlug: 'renoda-studyo',
    });
    // without the CV2-24 overlay (the CV2-16 + CV2-22 merge): the leaf is unknown
    expect(
      staticObjectBlock(record, context(mergedCv222Leaves(), mergedCv222Roles('repository'))),
    ).toBe('category_not_object_leaf');
    // with it: the leaf and role pass; the record then stops at the mount (the object importer has no `surface` mount: the B2 import path is a later step)
    expect(
      staticObjectBlock(record, context(mergedCanonicalLeaves(), mergedRoles('repository'))),
    ).toBe('mount_not_allowed');
    // the importer itself is wired to the merge: the plan of a carsaf record stops at the mount, not at the leaf
    const records = structuredClone(syntheticObjectRecords());
    records[0]!.categorySlug = 'carsaf';
    const plan = planObjectImport(
      {
        vendor: { slug: 'renoda-studyo', state: 'bound', vendorProfileId: 'v1' },
        sourceProducts: {},
        productIds: [],
        slugs: {},
        categories: { carsaf: { id: 'c-carsaf', visible: true } },
        families: {},
        memberFamilies: {},
      },
      syntheticLoadedObjectSet(records, []),
    );
    expect(plan.records[0]).toMatchObject({ class: 'BLOCK', code: 'mount_not_allowed' });
  });

  it('is its own subpath entry that never reaches the seed data', () => {
    const pkg = JSON.parse(file('package.json'));
    expect(pkg.exports['./cv224-overlays']).toMatchObject({
      import: './dist/cv224-overlays.js',
      require: './dist/cv224-overlays.cjs',
      types: './dist/cv224-overlays.d.ts',
    });
    expect(pkg.typesVersions['*']['cv224-overlays']).toEqual(['./dist/cv224-overlays.d.ts']);
    expect(file('tsup.config.ts')).toContain("'src/cv224-overlays.ts'");
    expect(file('src/cv224-overlays.ts')).not.toMatch(
      /from '\.\/(seed-data|seed-import|bulk-import|family-attach|r4-freeze)'/,
    );
    const dist = new URL('../dist/cv224-overlays.js', import.meta.url);
    if (existsSync(dist)) {
      const text = readFileSync(dist, 'utf8');
      expect(text).not.toContain('SEED_IMPORT_PINS');
      expect(text.length).toBeLessThan(500_000);
    }
    expect(file('src/index.ts')).not.toMatch(/cv224/);
  });
});

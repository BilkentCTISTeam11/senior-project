import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CATALOG_GATED_SLUGS, CATALOG_MIN_VISIBLE } from './catalog-gated';
import {
  CV216_BASE_PINS,
  CV216_GATED_SLUGS,
  CV216_MIN_VISIBLE,
  CV216_OVERLAY_PINS,
  mergedCanonicalLeaves as mergedCv216Leaves,
  mergedRoles as mergedCv216Roles,
} from './cv216-overlays';
import {
  CV222_GATED_SLUGS,
  CV222_OVERLAY_PINS,
  CV222_ROOT_SLUGS,
  mergedCanonicalLeaves,
  mergedRoles,
} from './cv222-overlays';
import * as cv216Data from './cv216-data';
import * as cv222Data from './cv222-data';
import { sha256, stableJson } from './identity';
import { CategoryRolesSchema } from './schema';

const file = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const json = <T>(name: string) => JSON.parse(file(name)) as T;
const tree = () =>
  JSON.parse(
    readFileSync(
      new URL('../../../apps/api/prisma/seed/catalog-cv222-tree-v1.json', import.meta.url),
      'utf8',
    ),
  ) as {
    categories: { slug: string; parentSlug: string | null; leaf: object | null }[];
  };

describe('CV2-22 overlays (spec section 4.4)', () => {
  it('leaves the CV2-16 overlay pins, the CV2-16 base pins and cv216-data.ts untouched', () => {
    expect(CV216_OVERLAY_PINS).toEqual({
      categoryRolesSha256: '4c2278f7426850a0347406aa2f90bd54bc1f674e997e6940fcc1031629cfe1e6',
      canonicalLeavesSha256: '3dd99c2871e71b453055c921ce627bdc383d50b61d854fed335fc7d0d2ff0f30',
      defaultsSha256: '79a2ab2671bff20535e39251c3fb5c839f77da1847fd3feba85659f1610d7d21',
      sourcesSha256: '04ed6a1a14213e9060bd9a00af862746a73b5f6c0c2143c628636465be279c20',
    });
    expect(CV216_BASE_PINS.categoryRolesSha256).toBe(
      '2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9',
    );
    // cv216-data.ts has no CV222 export (the CV2-22 bytes live in their own module).
    expect(Object.keys(cv216Data).some((k) => k.startsWith('CV222'))).toBe(false);
    expect(Object.keys(cv222Data).sort()).toEqual([
      'CV222_CANONICAL_LEAVES_BYTES',
      'CV222_GATED_BYTES',
      'CV222_ROLES_BYTES',
    ]);
  });

  it('overlay shas match the files and the embedded bytes; every overlay file is canonical JSON', () => {
    const files = {
      categoryRolesSha256: ['data/category-roles-cv222.json', cv222Data.CV222_ROLES_BYTES],
      canonicalLeavesSha256: [
        'data/canonical-leaves-cv222.json',
        cv222Data.CV222_CANONICAL_LEAVES_BYTES,
      ],
      gatedSha256: ['data/catalog-gated-cv222.json', cv222Data.CV222_GATED_BYTES],
    } as const;
    for (const [pin, [name, embedded]] of Object.entries(files)) {
      const bytes = file(name);
      expect(embedded, name).toBe(bytes);
      expect(sha256(bytes), name).toBe(CV222_OVERLAY_PINS[pin as keyof typeof CV222_OVERLAY_PINS]);
      expect(stableJson(JSON.parse(bytes)), name).toBe(bytes);
    }
  });

  it.each(['repository', 'bulk-r1'] as const)(
    'mergedRoles(%s) = pinned + cv216 + cv222: pinned and cv216 rows are untouched, the overlay adds exactly the 20 new leaves',
    (base) => {
      const before = mergedCv216Roles(base);
      const merged = mergedRoles(base);
      for (const slug of Object.keys(before)) expect(merged[slug], slug).toEqual(before[slug]);
      const added = Object.keys(merged).filter((slug) => !Object.hasOwn(before, slug));
      expect(added.sort()).toEqual(json<string[]>('data/canonical-leaves-cv222.json'));
      expect(Object.keys(merged)).toHaveLength(Object.keys(before).length + 20);
      expect(() => CategoryRolesSchema.parse(merged)).not.toThrow();
      // A copy: callers cannot mutate the cached tables.
      (merged['banko-kasa'] as { mounts: string[] }).mounts.push('wall');
      expect(mergedRoles(base)['banko-kasa']!.mounts).toEqual(['floor']);
    },
  );

  it('the overlay never redefines a pinned or CV2-16 slug (overlay_redefines_pinned guards a repeat)', () => {
    const overlay = json<Record<string, unknown>>('data/category-roles-cv222.json');
    for (const base of ['repository', 'bulk-r1'] as const) {
      const merged = mergedCv216Roles(base);
      for (const slug of Object.keys(overlay))
        expect(Object.hasOwn(merged, slug), slug).toBe(false);
    }
    const leaves = mergedCv216Leaves();
    for (const slug of json<string[]>('data/canonical-leaves-cv222.json'))
      expect(leaves).not.toContain(slug);
  });

  it('overlay roles: every leaf is an object with every mount carrying the three legacy sources; the bedding leaves pin renoda-fixture', () => {
    const overlay = json<
      Record<
        string,
        {
          role: string;
          carriesItems: boolean;
          mounts: string[];
          defaultMount: string;
          originRules: Record<string, Record<string, string | null>>;
        }
      >
    >('data/category-roles-cv222.json');
    const bedding = ['yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye'];
    for (const [slug, row] of Object.entries(overlay)) {
      expect(row.role, slug).toBe('object');
      expect(row.mounts, slug).toContain(row.defaultMount);
      expect(Object.keys(row.originRules).sort(), slug).toEqual([...row.mounts].sort());
      for (const [mount, rule] of Object.entries(row.originRules))
        expect(rule, slug).toEqual({
          abo: null,
          'renoda-fixture': bedding.includes(slug) && mount === 'surface' ? 'bottom-centre' : null,
          'renoda-sam3d': null,
        });
    }
    for (const slug of bedding) {
      expect(overlay[slug]).toMatchObject({
        mounts: ['surface'],
        defaultMount: 'surface',
        carriesItems: false,
      });
    }
    // carries_items follows the frozen leaves (banko-kasa, magaza-rafi, piyano, evrak-dolabi carry).
    expect(
      Object.entries(overlay)
        .filter(([, r]) => r.carriesItems)
        .map(([s]) => s)
        .sort(),
    ).toEqual(['banko-kasa', 'evrak-dolabi', 'magaza-rafi', 'piyano']);
  });

  it('merged canonical leaves are the CV2-16 merge plus the 20 new leaves (97 + 14 + 20 = 131)', () => {
    const before = mergedCv216Leaves();
    const merged = mergedCanonicalLeaves();
    for (const slug of before) expect(merged).toContain(slug);
    expect(merged).toHaveLength(before.length + 20);
    expect(merged).toHaveLength(131);
    expect([...merged]).toEqual([...merged].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  it('gated slugs: 28 CV2-22 (2 roots, 6 groups, 20 leaves) + 15 CV2-16a (+ 1 CV2-24, see cv224-overlays.test.ts) = 44; CV216_GATED_SLUGS stays 15', () => {
    const frozen = tree().categories;
    expect([...CV222_GATED_SLUGS].sort()).toEqual(frozen.map((c) => c.slug).sort());
    expect(CV222_GATED_SLUGS.size).toBe(28);
    expect([...CV222_ROOT_SLUGS].sort()).toEqual(
      frozen
        .filter((c) => c.parentSlug === null)
        .map((c) => c.slug)
        .sort(),
    );
    expect(CV216_GATED_SLUGS.size).toBe(15);
    expect(CATALOG_GATED_SLUGS.size).toBe(44);
    for (const slug of [...CV216_GATED_SLUGS, ...CV222_GATED_SLUGS])
      expect(CATALOG_GATED_SLUGS.has(slug), slug).toBe(true);
    // `dekorasyon` and the other existing parents are not gated.
    for (const slug of ['dekorasyon', 'yapi-elemanlari', 'ofis', 'depolama', 'aydinlatma'])
      expect(CATALOG_GATED_SLUGS.has(slug), slug).toBe(false);
    expect(CATALOG_MIN_VISIBLE).toBe(CV216_MIN_VISIBLE);
    expect(CATALOG_MIN_VISIBLE).toBe(2);
  });

  it('are their own subpath entries that never reach the seed data', () => {
    const pkg = JSON.parse(file('package.json'));
    for (const name of ['cv222-overlays', 'catalog-gated']) {
      expect(pkg.exports[`./${name}`]).toMatchObject({
        import: `./dist/${name}.js`,
        require: `./dist/${name}.cjs`,
        types: `./dist/${name}.d.ts`,
      });
      expect(pkg.typesVersions['*'][name]).toEqual([`./dist/${name}.d.ts`]);
      expect(file('tsup.config.ts')).toContain(`'src/${name}.ts'`);
      expect(file(`src/${name}.ts`)).not.toMatch(
        /from '\.\/(seed-data|seed-import|bulk-import|family-attach|r4-freeze)'/,
      );
      const dist = new URL(`../dist/${name}.js`, import.meta.url);
      if (existsSync(dist)) {
        const text = readFileSync(dist, 'utf8');
        expect(text).not.toContain('SEED_IMPORT_PINS');
        expect(text.length).toBeLessThan(500_000);
      }
    }
    expect(file('src/index.ts')).not.toMatch(/cv222|catalog-gated/);
  });
});

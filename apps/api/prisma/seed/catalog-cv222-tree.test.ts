import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CV222_PARENT_ROOTS,
  CV222_TREE_MIGRATION,
  checkCv222Tree,
  cv222Depths,
  cv222GatedPath,
  cv222LeavesPath,
  cv222RolesPath,
  cv222Tree,
  generateCatalogCv222Tree,
  generateCv222Gated,
  generateCv222Leaves,
  generateCv222Roles,
  Cv222FrozenSchema,
  type Cv222Frozen,
} from '../scripts/genCatalogCv222Tree';
import {
  CV222_WIDENING_MIGRATION,
  checkCv222Widening,
  cv222Widening,
  generateCatalogCv222Widening,
} from '../scripts/genCatalogCv222Widening';

const migrations = resolve(__dirname, '../migrations');
const v2Tree = () =>
  JSON.parse(readFileSync(resolve(__dirname, 'catalog-v2-tree.json'), 'utf8')) as {
    slug: string;
    parentSlug: string | null;
    sortOrder: number;
  }[];
const cv216 = () =>
  (
    JSON.parse(readFileSync(resolve(__dirname, 'catalog-cv216-tree-v1.json'), 'utf8')) as {
      categories: { slug: string; parentSlug: string | null; sortOrder: number }[];
    }
  ).categories;
const clone = (): Cv222Frozen => structuredClone(cv222Tree());
const row = (f: Cv222Frozen, slug: string) => f.categories.find((c) => c.slug === slug)!;

describe('CV2-22 frozen tree and generators, releases W0a + W0b (no database)', () => {
  it('regenerates the three data files and the M2/M3 migration SQL byte for byte from the frozen JSON', () => {
    expect(generateCv222Roles()).toBe(readFileSync(cv222RolesPath, 'utf8'));
    expect(generateCv222Leaves()).toBe(readFileSync(cv222LeavesPath, 'utf8'));
    expect(generateCv222Gated()).toBe(readFileSync(cv222GatedPath, 'utf8'));
    // W0b: the committed migrations are exactly what the generators emit (the W0a "absent" assertions are gone).
    expect(generateCatalogCv222Tree()).toBe(
      readFileSync(resolve(migrations, CV222_TREE_MIGRATION, 'migration.sql'), 'utf8'),
    );
    expect(generateCatalogCv222Widening()).toBe(
      readFileSync(resolve(migrations, CV222_WIDENING_MIGRATION, 'migration.sql'), 'utf8'),
    );
    expect(CV222_TREE_MIGRATION).toBe('20261110120100_catalog_cv222_tree');
    expect(CV222_WIDENING_MIGRATION).toBe('20261110120200_catalog_cv222_widening');
  });

  it('freezes 28 categories (2 roots, 6 sector groups, 20 leaves) with depth <= 2', () => {
    const frozen = cv222Tree();
    expect(frozen.categories).toHaveLength(28);
    const depths = cv222Depths(frozen);
    const roots = frozen.categories.filter((c) => c.parentSlug === null);
    expect(roots.map((c) => c.slug)).toEqual(['ticari-mekan', 'muzik']);
    const groups = frozen.categories.filter((c) => c.parentSlug !== null && c.leaf === null);
    expect(groups.map((c) => c.slug)).toEqual([
      'karsilama-banko',
      'kafe-restoran',
      'magaza-perakende',
      'spor-salonu',
      'klinik-bakim',
      'depo-lojistik',
    ]);
    for (const g of groups) expect(g.parentSlug).toBe('ticari-mekan');
    const leaves = frozen.categories.filter((c) => c.leaf);
    expect(leaves).toHaveLength(20);
    // 9 leaves in the groups (depth 2), 2 under muzik, 9 in existing roots (5 detector + 4 bedding, depth 1).
    expect(leaves.filter((c) => depths.get(c.slug) === 2)).toHaveLength(9);
    expect(leaves.filter((c) => c.parentSlug === 'muzik').map((c) => c.slug)).toEqual([
      'piyano',
      'muzik-aletleri',
    ]);
    expect(
      leaves.filter((c) => (CV222_PARENT_ROOTS as readonly string[]).includes(c.parentSlug!)),
    ).toHaveLength(9);
    for (const c of frozen.categories) expect(depths.get(c.slug)!).toBeLessThanOrEqual(2);
    for (const r of roots) expect(depths.get(r.slug)).toBe(0);
    for (const g of groups) expect(depths.get(g.slug)).toBe(1);
  });

  it('leaves: default anchor is the first allowed one, rooms are non-empty, groups and roots carry none', () => {
    const frozen = cv222Tree();
    for (const c of frozen.categories) {
      if (!c.leaf) {
        expect(c.roomTypes, c.slug).toEqual([]);
        continue;
      }
      expect(c.roomTypes.length, c.slug).toBeGreaterThan(0);
      expect(new Set(c.leaf.anchors).size).toBe(c.leaf.anchors.length);
    }
    // The four CV2-24 bedding leaves: SURFACE only, carries false, no soft host, flat under dekorasyon (sort 10-13).
    for (const [i, slug] of ['yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye'].entries()) {
      const c = row(frozen, slug);
      expect(c.parentSlug).toBe('dekorasyon');
      expect(c.sortOrder).toBe(10 + i);
      expect(c.leaf).toMatchObject({
        anchors: ['SURFACE'],
        carriesItems: false,
        softHost: null,
        originRules: { surface: { 'renoda-fixture': 'bottom-centre' } },
      });
    }
    expect(row(frozen, 'banket').leaf).toMatchObject({
      softHost: { guests: ['kirlent'], seatFraction: 0.45 },
    });
    expect(row(frozen, 'yuksek-tavan-armaturu').leaf).toMatchObject({
      defaultFixture: 'PENDANT',
      anchors: ['CEILING'],
    });
    expect(
      frozen.categories
        .filter((c) => c.leaf?.carriesItems)
        .map((c) => c.slug)
        .sort(),
    ).toEqual(['banko-kasa', 'evrak-dolabi', 'magaza-rafi', 'piyano']);
    expect(row(frozen, 'priz-anahtar').roomTypes).toHaveLength(18);
  });

  it('fits the live tree: no slug collides, parents exist, sort orders continue after the existing siblings', () => {
    const frozen = cv222Tree();
    const live = new Map<string, { parent: string | null; sort: number }>();
    for (const c of v2Tree()) live.set(c.slug, { parent: c.parentSlug, sort: c.sortOrder });
    for (const c of cv216()) live.set(c.slug, { parent: c.parentSlug, sort: c.sortOrder });
    // `kirlent` (migration 20261024090000) is under dekorasyon at sort 9 and is not in the JSON tree.
    live.set('kirlent', { parent: 'dekorasyon', sort: 9 });
    for (const c of frozen.categories) expect(live.has(c.slug), c.slug).toBe(false);
    for (const root of CV222_PARENT_ROOTS) expect(live.get(root)!.parent).toBeNull();
    const maxSort = (parent: string) =>
      Math.max(...[...live.values()].filter((x) => x.parent === parent).map((x) => x.sort));
    for (const root of ['yapi-elemanlari', 'ofis', 'depolama', 'aydinlatma', 'dekorasyon'])
      for (const c of frozen.categories.filter((x) => x.parentSlug === root))
        expect(c.sortOrder, c.slug).toBeGreaterThan(maxSort(root));
    // The two new roots sort after the last existing root (tasarim-uygulamalari, 17).
    const rootSorts = [...live.values()].filter((x) => x.parent === null).map((x) => x.sort);
    for (const c of frozen.categories.filter((x) => x.parentSlug === null))
      expect(c.sortOrder).toBeGreaterThan(Math.max(...rootSorts));
  });

  it('generator checks reject broken trees', () => {
    const fails = (mutate: (f: Cv222Frozen) => void, code: RegExp) => {
      const f = clone();
      mutate(f);
      expect(() => checkCv222Tree(f)).toThrow(code);
    };
    fails((f) => f.categories.push({ ...row(f, 'banket') }), /cv222_duplicate_slug/);
    fails((f) => (row(f, 'banket').parentSlug = 'no-such-parent'), /cv222_unknown_parent:banket/);
    // A leaf is never a parent.
    fails((f) => (row(f, 'manken').parentSlug = 'banket'), /cv222_leaf_is_parent:banket/);
    // A group is a frozen row with leaf: null whose parent is a frozen root; a group under a group would be depth 3.
    fails((f) => (row(f, 'depo-lojistik').parentSlug = 'karsilama-banko'), /cv222_unknown_parent/);
    // A group needs a leaf, a root needs a child.
    fails(
      (f) => (f.categories = f.categories.filter((c) => c.slug !== 'palet-rafi')),
      /cv222_empty_group:depo-lojistik/,
    );
    fails(
      (f) =>
        f.categories.unshift({
          slug: 'leer',
          parentSlug: null,
          name: 'x',
          nameEn: 'x',
          sortOrder: 30,
          roomTypes: [],
          leaf: null,
        }),
      /cv222_empty_group:leer/,
    );
    // A leaf without room types; rule data on a root.
    fails((f) => (row(f, 'piyano').roomTypes = []), /cv222_leaf_without_room_types:piyano/);
    fails((f) => (row(f, 'muzik').roomTypes = ['LIVING']), /cv222_group_with_room_types:muzik/);
    fails(
      (f) => (row(f, 'muzik').leaf = structuredClone(row(f, 'piyano').leaf)),
      /cv222_root_with_leaf_data:muzik/,
    );
    // Sibling sort order unique; soft-host guests must be leaves.
    fails(
      (f) => (row(f, 'muzik-aletleri').sortOrder = 0),
      /cv222_duplicate_sort_order:muzik-aletleri/,
    );
    fails(
      (f) => (row(f, 'banket').leaf!.softHost!.guests = ['dekorasyon']),
      /cv222_unknown_guest:banket:dekorasyon/,
    );
    // An existing parent root cannot be redefined as a frozen row.
    fails(
      (f) =>
        f.categories.push({
          slug: 'ofis',
          parentSlug: null,
          name: 'x',
          nameEn: 'x',
          sortOrder: 40,
          roomTypes: [],
          leaf: null,
        }),
      /cv222_frozen_slug_is_existing_parent:ofis/,
    );
  });

  it('accepts SURFACE anchors, bedding guests of a soft host and the five existing roots as parents', () => {
    const f = clone();
    row(f, 'banket').leaf!.softHost!.guests = ['kirlent', 'yastik', 'battaniye'];
    expect(() => checkCv222Tree(f)).not.toThrow();
    expect(CV222_PARENT_ROOTS).toEqual([
      'yapi-elemanlari',
      'ofis',
      'depolama',
      'aydinlatma',
      'dekorasyon',
    ]);
    expect(cv222Tree().categories.some((c) => c.leaf?.anchors.includes('SURFACE'))).toBe(true);
    // Origin rules only on an allowed mount.
    const g = clone();
    row(g, 'yastik').leaf!.originRules = { floor: { 'renoda-fixture': 'bottom-centre' } };
    expect(() => Cv222FrozenSchema.parse(g)).toThrow();
  });

  it('M2 SQL (W0b): guarded, idempotent and documented', () => {
    const sql = generateCatalogCv222Tree();
    expect(sql).toMatch(
      /^-- Generated by prisma\/scripts\/genCatalogCv222Tree\.ts from frozen catalog-cv222-tree-v1\.json\. Do not edit\./,
    );
    expect(sql).toContain("SET LOCAL lock_timeout = '10s';");
    // Preflight: the five parents at depth 0, the five RoomType values, no foreign slug parent, no foreign child.
    expect(sql).toContain(
      "slug IN ('yapi-elemanlari', 'ofis', 'depolama', 'aydinlatma', 'dekorasyon') AND parent_id IS NULL AND depth = 0) <> 5",
    );
    expect(sql).toContain("label::text IN ('HOSPITALITY', 'GYM', 'CLINIC', 'SCHOOL', 'WAREHOUSE')");
    expect(sql).toContain('a frozen slug already exists under another parent');
    expect(sql).toContain('a frozen category has children outside the frozen set');
    expect(sql).toContain('(ordering only)');
    // Inserts: roots, groups, leaves; never rewritten.
    expect(sql.match(/INSERT INTO categories/g)).toHaveLength(28);
    const code = sql
      .split('\n')
      .filter((l) => !l.startsWith('--'))
      .join('\n');
    expect(code.match(/ON CONFLICT \(slug\) DO NOTHING/g)).toHaveLength(28);
    const inserts = sql.slice(sql.indexOf('-- 2. Categories'));
    const at = (needle: string) => inserts.indexOf(needle);
    expect(at("'ticari-mekan', 0, 18")).toBeGreaterThan(-1);
    expect(at("'ticari-mekan', 0, 18")).toBeLessThan(at("'karsilama-banko', p.depth + 1"));
    expect(at("'kafe-restoran', p.depth + 1, 1,")).toBeLessThan(at("'banket', p.depth + 1"));
    // Rules: ON CONFLICT DO NOTHING; carries_items and soft host columns.
    expect(sql).toContain('ON CONFLICT (category_id) DO NOTHING');
    expect(sql).toContain('carries_items, soft_host_guests, soft_host_seat_fraction');
    expect(sql).toContain("ARRAY['kirlent']::text[], 0.45::float8");
    expect(sql).toContain('\'PENDANT\'::"FixtureType"');
    expect(sql).toContain(
      '\'SURFACE\'::"AnchorType", \'NONE\'::"FixtureType", ARRAY[\'SURFACE\']::"AnchorType"[], false',
    );
    // Postcondition and counts.
    expect(sql).toContain(
      'postcondition failed (a frozen category is missing, under another parent or at another depth)',
    );
    expect(sql).toContain('a root or group has a placement rule');
    expect(sql).toContain('<> 20 THEN');
    expect(sql).toContain('inserted % of 28 categories and % of 20 rules');
    // Inverse: four guarded deletes in order, mentions CV2-24 soft host inverse first.
    const inverse = sql.split('\n').filter((l) => l.startsWith('--| '));
    expect(inverse).toHaveLength(4);
    expect(inverse[0]).toContain('DELETE FROM category_placement_rules');
    for (const line of inverse) expect(line).toContain('NOT EXISTS (SELECT 1 FROM products p');
    expect(inverse.join('\n')).toContain('modular_systems');
    expect(sql).toContain('catalog_soft_host_v2');
    // No product, field, template, room or design row is written.
    expect(sql).not.toMatch(
      /\b(UPDATE|DELETE FROM) (products|rooms|designs|category_fields|proxy_mesh_templates)\b(?!.*--\|)/,
    );
    expect(
      sql.split('\n').filter((l) => !l.startsWith('--') && /^\s*(UPDATE|DELETE)/.test(l)),
    ).toEqual([]);
  });

  it('M3 widening: frozen rows, append-only SQL with a state guard and a mirrored inverse (W0b)', () => {
    const frozen = cv222Widening();
    expect(frozen.rows).toEqual([
      {
        slug: 'bilgisayar-yazici',
        pre: { allowed: ['SURFACE'], default: 'SURFACE' },
        append: 'FLOOR',
      },
      { slug: 'lavabo', pre: { allowed: ['SURFACE'], default: 'SURFACE' }, append: 'WALL' },
    ]);
    const sql = generateCatalogCv222Widening();
    expect(sql).toContain('array_append(r.allowed_anchors, frozen.added_anchor)');
    expect(sql).toContain(
      'r.allowed_anchors @> frozen.pre_anchors AND r.allowed_anchors <@ frozen.pre_anchors',
    );
    expect(sql).toContain('AND r.default_anchor = frozen.default_anchor');
    expect(sql).toContain(
      "('bilgisayar-yazici', 'SURFACE'::\"AnchorType\", ARRAY['SURFACE']::\"AnchorType\"[], 'FLOOR'::\"AnchorType\")",
    );
    expect(sql).toContain(
      "('lavabo', 'SURFACE'::\"AnchorType\", ARRAY['SURFACE']::\"AnchorType\"[], 'WALL'::\"AnchorType\")",
    );
    const inverse = sql.split('\n').filter((l) => l.startsWith('--| UPDATE'));
    expect(inverse).toHaveLength(2);
    expect(sql).toContain('array_remove(r.allowed_anchors, \'FLOOR\'::"AnchorType")');
    expect(sql).toContain(
      "r.allowed_anchors @> ARRAY['SURFACE', 'WALL']::\"AnchorType\"[] AND r.allowed_anchors <@ ARRAY['SURFACE', 'WALL']::\"AnchorType\"[]",
    );
    // Only allowed_anchors and updated_at are written; defaults, fixtures and flags never.
    const body = sql
      .split('\n')
      .filter((l) => !l.startsWith('--'))
      .join('\n');
    expect(body.match(/\bSET\b/g)).toHaveLength(2); // SET LOCAL lock_timeout and the one UPDATE ... SET
    expect(body).toContain(
      'SET allowed_anchors = array_append(r.allowed_anchors, frozen.added_anchor), updated_at = CURRENT_TIMESTAMP',
    );
    expect(body).not.toContain('default_fixture');
    expect(body).not.toContain('carries_items');
  });

  it('M3 frozen checks reject a duplicate slug, a default outside the allowed set and an already allowed anchor', () => {
    const base = () => structuredClone(cv222Widening());
    const fails = (mutate: (f: ReturnType<typeof base>) => void, code: RegExp) => {
      const f = base();
      mutate(f);
      expect(() => checkCv222Widening(f)).toThrow(code);
    };
    fails((f) => f.rows.push({ ...f.rows[0]! }), /cv222_widening_duplicate_slug/);
    fails(
      (f) => (f.rows[0]!.pre.default = 'WALL'),
      /cv222_widening_default_not_allowed:bilgisayar-yazici/,
    );
    fails((f) => (f.rows[1]!.append = 'SURFACE'), /cv222_widening_anchor_already_allowed:lavabo/);
    fails(
      (f) => (f.rows[0]!.pre.allowed = ['SURFACE', 'SURFACE']),
      /cv222_widening_duplicate_anchor/,
    );
  });

  it('M1 adds the five RoomType values after RETAIL in order and nothing else; the Prisma enum matches', () => {
    const sql = readFileSync(
      resolve(migrations, '20261110120000_catalog_cv222_room_types/migration.sql'),
      'utf8',
    );
    const body = sql.split('\n').filter((l) => !l.startsWith('--') && l.trim());
    expect(body).toEqual([
      "SET LOCAL lock_timeout = '10s';",
      `ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'HOSPITALITY';`,
      `ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'GYM';`,
      `ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'CLINIC';`,
      `ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'SCHOOL';`,
      `ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'WAREHOUSE';`,
    ]);
    const schema = readFileSync(resolve(__dirname, '../schema.prisma'), 'utf8');
    const values = schema
      .match(/enum RoomType \{([^}]*)\}/)![1]!
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    expect(values).toEqual([
      'LIVING',
      'DINING',
      'KITCHEN',
      'BEDROOM',
      'KIDS',
      'BATHROOM',
      'WC',
      'HALLWAY',
      'STUDY',
      'LAUNDRY',
      'OUTDOOR',
      'OFFICE',
      'RETAIL',
      'HOSPITALITY',
      'GYM',
      'CLINIC',
      'SCHOOL',
      'WAREHOUSE',
      // P3-2m (20261121120000_area_types) appends three after M1; M1's own migration is unchanged.
      'ENTRANCE',
      'TERRACE',
      'GARDEN',
    ]);
    // Every frozen room type of the generator is one of them.
    for (const c of cv222Tree().categories)
      for (const r of c.roomTypes) expect(values).toContain(r);
  });

  it('M1 sorts before M2 and M3 and after the newest base migration', () => {
    expect('20261110120000_catalog_cv222_room_types' < CV222_TREE_MIGRATION).toBe(true);
    expect(CV222_TREE_MIGRATION < CV222_WIDENING_MIGRATION).toBe(true);
    expect('20261109120000_opening_slide_mode' < '20261110120000_catalog_cv222_room_types').toBe(
      true,
    );
  });
});

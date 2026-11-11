import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CAPTURE_CATEGORY_SLUG,
  CAPTURE_CATEGORY_SLUGS,
  CAPTURE_REGISTRY,
  MATCH_ONLY_CATEGORY_SLUG,
  getCaptureKeyDef,
} from '@keyif/scene-schema';
import {
  EXPECTED_CAPTURE_CATEGORIES,
  EXPECTED_CAPTURE_RULES,
} from '../../test/helpers/capture-categories';
import {
  assertTreeShape,
  loadSlugParents,
  replayRuleChain,
} from '../../test/helpers/placement-rule-chain';

const catalog = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8'),
) as {
  categories: { slug: string; name: string; parentSlug: string | null; sortOrder: number }[];
};
const migration = readFileSync(
  resolve(__dirname, '../../prisma/migrations/20261013150000_capture_categories/migration.sql'),
  'utf8',
);
const sqlString = (s: string) => `'${s.replaceAll("'", "''")}'`;

describe('capture category seed/migration parity', () => {
  // The canonical seed is the catalogue v2 tree: every capture-mapped slug must exist in it, parents first.
  it('includes all mapped slugs with ordered parents in the canonical seed', () => {
    const slugs = new Set<string>();
    for (const c of catalog.categories) {
      if (c.parentSlug) expect(slugs.has(c.parentSlug), c.slug).toBe(true);
      slugs.add(c.slug);
    }
    for (const slug of CAPTURE_CATEGORY_SLUGS) expect(slugs.has(slug), slug).toBe(true);
  });

  it('writes exactly the spec category/rule rows in SQL', () => {
    const inserts = migration.split(/;\s*/).filter((s) => s.includes('INSERT INTO "categories"'));
    expect(inserts).toHaveLength(EXPECTED_CAPTURE_CATEGORIES.length);
    for (const c of EXPECTED_CAPTURE_CATEGORIES) {
      const statement = inserts.find((s) =>
        s.includes(`${sqlString(c.name)}, ${sqlString(c.nameEn)}, ${sqlString(c.slug)}`),
      );
      expect(statement, c.slug).toBeDefined();
      expect(statement).toContain(`, ${c.sortOrder}, 'ACTIVE'`);
      expect(statement).toContain('ON CONFLICT ("slug") DO NOTHING');
      if (c.parentSlug) {
        expect(statement).toContain(`p.slug = ${sqlString(c.parentSlug)} AND p.depth < 2`);
        expect(statement).toContain(
          'NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)',
        );
      } else {
        expect(statement).toContain('VALUES (gen_random_uuid()::text, NULL,');
      }
    }
    const ruleInserts = migration
      .split(/;\s*/)
      .filter((s) => s.includes('INSERT INTO "category_placement_rules"'));
    expect(ruleInserts).toHaveLength(EXPECTED_CAPTURE_RULES.length);
    for (const r of EXPECTED_CAPTURE_RULES) {
      expect(r.allowedAnchors).toContain(r.defaultAnchor);
      const statement = ruleInserts.find((s) => s.includes(`c.slug = ${sqlString(r.slug)}`));
      expect(statement).toContain(
        `${sqlString(r.defaultAnchor)}::"AnchorType", ${sqlString(r.defaultFixture)}::"FixtureType"`,
      );
      expect(statement).toContain(
        `ARRAY[${r.allowedAnchors.map(sqlString).join(', ')}]::"AnchorType"[]`,
      );
      expect(statement).toContain(
        'NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)',
      );
      expect(statement).toContain(
        'NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id)',
      );
    }
  });

  it('fills exactly the spec English names only where null', () => {
    const update = migration.split(/;\s*/).find((s) => s.includes('UPDATE "categories"'))!;
    const values = update.match(/FROM \(VALUES([\s\S]*?)\) AS v\(slug, name_en\)/)![1]!;
    const entries = [...values.matchAll(/\('((?:''|[^'])*)', '((?:''|[^'])*)'\)/g)].map(
      ([, slug, nameEn]) => ({
        slug: slug!.replaceAll("''", "'"),
        nameEn: nameEn!.replaceAll("''", "'"),
      }),
    );
    expect(entries).toEqual(
      EXPECTED_CAPTURE_CATEGORIES.map(({ slug, nameEn }) => ({ slug, nameEn })),
    );
    expect(update).toContain('WHERE c.slug = v.slug AND c.name_en IS NULL');
  });
});

// CV2-22 section 6.4: a remap must never empty a replace list. The key's default anchor has to be among the
// allowed anchors of the leaf it points at, where the leaf rule is built by replaying the frozen rule files in
// migration order (not a union), so a later narrowing is not undone by an earlier file.
describe('capture key / leaf anchor parity (CV2-22 6.4)', () => {
  const chain = replayRuleChain();
  const parents = loadSlugParents();
  const parentSlugs = new Set([...parents.values()].filter((p): p is string => p !== null));
  const isLeaf = (slug: string) => parents.has(slug) && !parentSlugs.has(slug);

  // Existing mismatches, unchanged by CV2-22 (editor table). Each is asserted to still be a mismatch below,
  // so a stale exception fails the test instead of hiding a regression.
  const EDITOR_EXCEPTIONS: Record<string, string> = {
    // WALL key (headboard), yatak is FLOOR-only.
    'beds.headboard': 'yatak',
    // WALL key (shower set), batarya allows SURFACE only.
    'bathroom.shower_set': 'batarya',
    // CEILING key (roof window), pencere allows WALL only.
    'openings.roof_window': 'pencere',
  };
  // Match table: the editor keeps yatak for the headboard (above); M9 matches yatak-basligi (FLOOR-only after
  // narrowing, key is WALL), and kitchen.countertop is SURFACE while tezgah is FLOOR.
  const MATCH_EXCEPTIONS: Record<string, string> = {
    'beds.headboard': 'yatak-basligi',
    'kitchen.countertop': 'tezgah',
  };

  function mismatches(table: Readonly<Record<string, string | null>>) {
    const bad: Record<string, string> = {};
    for (const [key, slug] of Object.entries(table)) {
      if (slug === null || !isLeaf(slug)) continue;
      const def = getCaptureKeyDef(key);
      if (!def) throw new Error(`capture table maps unknown registry key: ${key}`);
      const rule = chain.get(slug);
      // A leaf without a replayed rule (reserved mutfak-modulu has none) is not a valid target either.
      if (!rule || !rule.allowed.includes(def.defaultAnchor)) bad[key] = slug;
    }
    return bad;
  }

  it('replays the frozen chain to the known post-migration rules', () => {
    const rule = (slug: string) => chain.get(slug);
    // Narrowing v2 is not undone by the earlier widening v1.
    expect(rule('yatak-basligi')).toEqual({ defaultAnchor: 'FLOOR', allowed: ['FLOOR'] });
    expect(rule('televizyon')).toEqual({ defaultAnchor: 'SURFACE', allowed: ['WALL', 'SURFACE'] });
    expect(rule('ayakkabilik-portmanto')).toEqual({
      defaultAnchor: 'FLOOR',
      allowed: ['FLOOR', 'WALL'],
    });
    expect(rule('klima')).toEqual({ defaultAnchor: 'WALL', allowed: ['WALL', 'FLOOR'] });
    expect(rule('dolap')).toEqual({ defaultAnchor: 'FLOOR', allowed: ['FLOOR', 'WALL'] });
    expect(rule('vantilator')).toEqual({ defaultAnchor: 'FLOOR', allowed: ['FLOOR', 'SURFACE'] });
    expect(rule('vazo-obje')).toEqual({
      defaultAnchor: 'SURFACE',
      allowed: ['SURFACE', 'FLOOR', 'WALL'],
    });
    expect(rule('cam-bolme')).toEqual({ defaultAnchor: 'FLOOR', allowed: ['FLOOR'] });
    expect(rule('duvar-kagidi')).toEqual({ defaultAnchor: 'WALL', allowed: ['WALL'] });
    // CV2-22 M3 (frozen catalog-cv222-widening-v1.json): a wall-hung basin and a PC tower on the floor; defaults unchanged.
    expect(rule('lavabo')).toEqual({ defaultAnchor: 'SURFACE', allowed: ['SURFACE', 'WALL'] });
    expect(rule('bilgisayar-yazici')).toEqual({
      defaultAnchor: 'SURFACE',
      allowed: ['SURFACE', 'FLOOR'],
    });
    // CV2-22 M2 (frozen catalog-cv222-tree-v1.json): 20 new leaf rules, default anchor = first allowed.
    expect(rule('yastik')).toEqual({ defaultAnchor: 'SURFACE', allowed: ['SURFACE'] });
    expect(rule('magaza-rafi')).toEqual({ defaultAnchor: 'FLOOR', allowed: ['FLOOR', 'WALL'] });
    expect(rule('yuksek-tavan-armaturu')).toEqual({
      defaultAnchor: 'CEILING',
      allowed: ['CEILING'],
    });
    expect(rule('ticari-mekan')).toBeUndefined();
    expect(rule('mutfak-modulu')).toBeUndefined();
    for (const r of chain.values()) expect(r.allowed).toContain(r.defaultAnchor);
  });

  it('fails loudly on a tree file whose shape the replay does not know', () => {
    expect(() => assertTreeShape('x.json', { categories: 'nope' } as never)).toThrow(
      /expected shape/,
    );
    expect(() =>
      assertTreeShape('x.json', {
        categories: [{ slug: 'a', parentSlug: null, leaf: { anchors: [] } }],
      }),
    ).toThrow(/expected shape/);
    expect(() =>
      assertTreeShape('x.json', { categories: [{ slug: 'a', parentSlug: null, leaf: null }] }),
    ).not.toThrow();
  });

  it('keeps every editor mapping inside its leaf anchors except the listed exceptions', () => {
    expect(mismatches(CAPTURE_CATEGORY_SLUG)).toEqual(EDITOR_EXCEPTIONS);
  });

  it('keeps every match-only mapping inside its leaf anchors except the listed exceptions', () => {
    expect(mismatches(MATCH_ONLY_CATEGORY_SLUG)).toEqual(MATCH_EXCEPTIONS);
  });

  it('only maps slugs that exist in the canonical seed or a frozen tree file, and never mutfak-modulu', () => {
    for (const slug of [...CAPTURE_CATEGORY_SLUGS, ...Object.values(MATCH_ONLY_CATEGORY_SLUG)])
      expect(parents.has(slug), slug).toBe(true);
    expect(Object.values(MATCH_ONLY_CATEGORY_SLUG)).not.toContain('mutfak-modulu');
    expect(CAPTURE_CATEGORY_SLUGS).not.toContain('mutfak-modulu');
  });

  it('only keys that exist in the registry appear in either table', () => {
    const keys = new Set(CAPTURE_REGISTRY.map((d) => d.key));
    for (const key of [
      ...Object.keys(CAPTURE_CATEGORY_SLUG),
      ...Object.keys(MATCH_ONLY_CATEGORY_SLUG),
    ])
      expect(keys.has(key), key).toBe(true);
  });
});

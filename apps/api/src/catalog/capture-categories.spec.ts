import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CAPTURE_CATEGORY_SLUGS } from '@keyif/scene-schema';
import {
  EXPECTED_CAPTURE_CATEGORIES,
  EXPECTED_CAPTURE_RULES,
} from '../../test/helpers/capture-categories';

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

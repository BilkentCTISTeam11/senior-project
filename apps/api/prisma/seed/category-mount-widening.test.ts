import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CategoryRolesSchema } from '@keyif/catalog-manifest';
import {
  generateCategoryMountWidening,
  mountWideningMigrationPath,
  mountWideningRows,
  mountWideningSnapshotPath,
} from '../scripts/genCategoryMountWidening';
import { seedPlacementRules } from './catalog';

const currentRoles = () =>
  CategoryRolesSchema.parse(
    JSON.parse(
      readFileSync(
        resolve(__dirname, '../../../../packages/catalog-manifest/data/category-roles.json'),
        'utf8',
      ),
    ),
  );

describe('CV2-05a7d targeted mount widening (no database)', () => {
  it('freezes exactly the owner-approved roles, defaults, origins and support flags', () => {
    const snapshot = CategoryRolesSchema.parse(
      JSON.parse(readFileSync(mountWideningSnapshotPath, 'utf8')).roles,
    );
    const current = currentRoles();
    expect(Object.keys(snapshot)).toEqual(['yatak-basligi', 'ayakkabilik-portmanto']);
    for (const slug of Object.keys(snapshot)) expect(snapshot[slug]).toEqual(current[slug]);
    expect(mountWideningRows()).toEqual([
      {
        slug: 'yatak-basligi',
        defaultAnchor: 'WALL',
        allowedAnchors: ['WALL', 'FLOOR'],
        addedAnchor: 'FLOOR',
        carriesItems: false,
      },
      {
        slug: 'ayakkabilik-portmanto',
        defaultAnchor: 'FLOOR',
        allowedAnchors: ['FLOOR', 'WALL'],
        addedAnchor: 'WALL',
        carriesItems: true,
      },
    ]);
  });

  it('regenerates new SQL without rewriting either historical placement/support snapshot', () => {
    expect(generateCategoryMountWidening()).toBe(readFileSync(mountWideningMigrationPath, 'utf8'));
    for (const name of ['category-placement-v1.json', 'category-support-v1.json']) {
      const old = JSON.parse(readFileSync(resolve(__dirname, name), 'utf8')).roles;
      expect(old['yatak-basligi'].mounts).toEqual(['wall']);
      expect(old['ayakkabilik-portmanto'].mounts).toEqual(['floor']);
      expect(old['yatak-basligi'].originRules.floor).toBeUndefined();
      expect(old['ayakkabilik-portmanto'].originRules.wall).toBeUndefined();
    }
  });

  it('only appends a missing added anchor on conflict, retaining every other admin field', () => {
    const sql = generateCategoryMountWidening();
    expect(sql.match(/^ {6}\('/gm)).toHaveLength(2);
    expect(sql).toContain(
      "RAISE NOTICE 'catalog_mount_widening: skipped missing or non-leaf category %'",
    );
    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = c.id)',
    );
    const conflict = sql.split('ON CONFLICT (category_id) DO UPDATE')[1]!;
    expect(conflict.trim()).toBe(
      `SET allowed_anchors = array_append(category_placement_rules.allowed_anchors, frozen.added_anchor),
          updated_at = CURRENT_TIMESTAMP
      WHERE NOT (frozen.added_anchor = ANY(category_placement_rules.allowed_anchors));
  END LOOP;
END $$;`,
    );
    // Existing FLOOR/WALL/CEILING/SURFACE entries remain in the column; no default/capability reset.
    for (const field of [
      'default_anchor',
      'default_fixture',
      'carries_items',
      'accepts_recessed',
      'default_recess_depth',
    ])
      expect(conflict).not.toContain(field);
    // The WHERE skips rows already containing the added anchor, including timestamp on repeat.
    expect(conflict).not.toMatch(/\b(?:DELETE|DROP|ALTER|TRUNCATE)\b/);
  });

  it('new rules use the live widened anchors while existing rules stay create-only', async () => {
    const createMany = vi.fn();
    const categories = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8'),
    ).categories;
    const ids = new Map<string, string>(
      categories.map((c: { slug: string }) => [c.slug, `id-${c.slug}`]),
    );
    await seedPlacementRules({ categoryPlacementRule: { createMany } } as never, categories, ids);
    expect(createMany).toHaveBeenCalledTimes(1);
    const { data, skipDuplicates } = createMany.mock.calls[0]![0];
    expect(skipDuplicates).toBe(true);
    for (const row of mountWideningRows())
      expect(
        data.find((value: { categoryId: string }) => value.categoryId === `id-${row.slug}`),
      ).toMatchObject({
        defaultAnchor: row.defaultAnchor,
        allowedAnchors: row.allowedAnchors,
        carriesItems: row.carriesItems,
      });
  });
});

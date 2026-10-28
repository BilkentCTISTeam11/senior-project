import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CategoryRolesSchema } from '@keyif/catalog-manifest';
import { effectiveAnchors, isMountable } from '@keyif/scene-engine';
import type { AnchorType } from '@keyif/scene-schema';
import {
  generateCategoryMountNarrowing,
  mountNarrowing,
  mountNarrowingMigrationPath,
  mountNarrowingSnapshotPath,
} from '../scripts/genCategoryMountNarrowing';

const dataDir = resolve(__dirname, '../../../../packages/catalog-manifest/data');
const metadata = (): {
  records: {
    ids: { productId: string };
    categorySlug: string;
    anchorType: AnchorType;
    dimensions: { depth: number };
  }[];
} => JSON.parse(readFileSync(resolve(dataDir, 'seed-v2-metadata.json'), 'utf8'));
const roles = () =>
  CategoryRolesSchema.parse(
    JSON.parse(readFileSync(resolve(dataDir, 'category-roles.json'), 'utf8')),
  );

describe('CV2-12a mount narrowing v2 (no database)', () => {
  it('freezes the owner decision: headboard rule FLOOR only, TV rule WALL + SURFACE, five beds to yatak', () => {
    const { rules, move } = mountNarrowing();
    expect(rules).toEqual([
      {
        slug: 'yatak-basligi',
        from: { allowed: ['WALL', 'FLOOR'], default: 'WALL' },
        to: { allowed: ['FLOOR'], default: 'FLOOR' },
      },
      {
        slug: 'televizyon',
        from: { allowed: ['FLOOR', 'WALL', 'SURFACE'], default: 'FLOOR' },
        to: { allowed: ['WALL', 'SURFACE'], default: 'SURFACE' },
      },
    ]);
    expect(move).toMatchObject({ from: 'yatak-basligi', to: 'yatak', minDepth: 1.5 });
    expect(move.productIds).toHaveLength(5);
    // The headboard rule must never grant a wall again, and the TV never the floor.
    expect(rules.find((rule) => rule.slug === 'yatak-basligi')!.to.allowed).not.toContain('WALL');
    expect(rules.find((rule) => rule.slug === 'televizyon')!.to.allowed).not.toContain('FLOOR');
    for (const rule of rules) expect(rule.to.allowed).toContain(rule.to.default);
  });

  it('regenerates the committed migration byte for byte and leaves the frozen v1 files alone', () => {
    expect(generateCategoryMountNarrowing()).toBe(
      readFileSync(mountNarrowingMigrationPath, 'utf8'),
    );
    const widening = JSON.parse(
      readFileSync(resolve(__dirname, 'category-mount-widening-v1.json'), 'utf8'),
    );
    expect(widening.roles['yatak-basligi'].mounts).toEqual(['wall', 'floor']);
    expect(widening.roles['yatak-basligi'].defaultMount).toBe('wall');
    expect(JSON.parse(readFileSync(mountNarrowingSnapshotPath, 'utf8')).schemaVersion).toBe(2);
  });

  it('is a state-guarded, set-compared data migration with the inverse documented', () => {
    const sql = generateCategoryMountNarrowing();
    // Set comparison in both directions plus the default, per rule; one UPDATE changes both columns.
    expect(sql).toContain(
      'r.allowed_anchors @> frozen.from_allowed AND r.allowed_anchors <@ frozen.from_allowed',
    );
    expect(sql).toContain('AND r.default_anchor = frozen.from_default');
    expect(sql).toContain(
      'SET allowed_anchors = frozen.to_allowed, default_anchor = frozen.to_default',
    );
    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = c.id)',
    );
    // The product move is guarded by the category it is in and by its depth, and by id.
    expect(sql).toContain('AND p.category_id = from_id');
    expect(sql).toContain('AND p.depth > 1.5');
    // F5: moderated beds stay moderated on the trigger-bumped content_version (one bump per row), in the move and in its inverse.
    const keep =
      'moderated_version = CASE WHEN p.moderated_version = p.content_version THEN p.content_version + 1 ELSE p.moderated_version END';
    expect(sql.split(keep).length - 1).toBe(2);
    for (const id of mountNarrowing().move.productIds) expect(sql).toContain(`'${id}'`);
    expect(sql).not.toMatch(/^\s*(DELETE|DROP|ALTER|TRUNCATE|INSERT)\b/m);
    expect(sql).toMatch(/INVERSE/);
    expect((sql.match(/^--\| UPDATE/gm) ?? []).length).toBe(3);
    // Timestamp: after the latest migration that existed when this one was written.
    const migrations = readdirSync(resolve(__dirname, '../migrations')).filter((name) =>
      /^\d/.test(name),
    );
    expect('20261028150000_catalog_mount_narrowing' > '20261028120000_product_families').toBe(true);
    expect(migrations).toContain('20261028150000_catalog_mount_narrowing');
  });

  it('stays consistent with the byte-pinned seed metadata and the 05b admission rule', () => {
    const { rules, move } = mountNarrowing();
    const records = metadata().records;
    // The importer refuses a record whose anchor the DB rule of its category does not allow
    // (no longer produced since CV2-12 F4: effective anchors = rule UNION own anchor): every pinned record still passes the narrowed rules.
    for (const rule of rules)
      for (const record of records.filter((r) => r.categorySlug === rule.slug))
        expect(rule.to.allowed, `${record.ids.productId} (${rule.slug})`).toContain(
          record.anchorType,
        );
    // CV2-14 14a: the pinned metadata already carries the five whole beds in the destination category (categoryRemap in
    // seed-import-defaults.json), so a fresh import needs no move; the migration's move only serves databases imported
    // before. No pinned record is left in the headboard category, and the moved ids are exactly the deep beds there.
    expect(records.filter((r) => r.categorySlug === move.from)).toEqual([]);
    const inDestination = records.filter((r) => move.productIds.includes(r.ids.productId));
    expect(inDestination.map((r) => r.ids.productId).sort()).toEqual([...move.productIds].sort());
    for (const record of inDestination) {
      expect(record.categorySlug).toBe(move.to);
      expect(record.dimensions.depth).toBeGreaterThan(move.minDepth);
    }
    // The destination exists as a floor-only leaf in the role table that the seed gate pins.
    const table = roles();
    expect(table[move.to]!.mounts).toEqual(['floor']);
    // Every moved product is a FLOOR product, so it needs only FLOOR in its new category.
    for (const record of records.filter((r) => move.productIds.includes(r.ids.productId)))
      expect(table[move.to]!.mounts).toContain(record.anchorType.toLowerCase());
  });

  it('no bed-category seed product has WALL in its effective set after the fix, and none is mountable', () => {
    const { rules, move } = mountNarrowing();
    const table = roles();
    const ruleOf = (slug: string) => {
      const narrowed = rules.find((rule) => rule.slug === slug);
      if (narrowed) return { allowedAnchors: narrowed.to.allowed as AnchorType[] };
      return { allowedAnchors: table[slug]!.mounts.map((m) => m.toUpperCase()) as AnchorType[] };
    };
    const beds = metadata().records.filter((r) =>
      ['yatak', 'yatak-basligi', 'ranza'].includes(r.categorySlug),
    );
    expect(beds.length).toBeGreaterThanOrEqual(16);
    for (const record of beds) {
      const slug = move.productIds.includes(record.ids.productId) ? move.to : record.categorySlug;
      const rule = ruleOf(slug);
      const product = { kind: 'OBJECT', anchorType: record.anchorType };
      expect(effectiveAnchors(product, rule), `${record.ids.productId} in ${slug}`).not.toContain(
        'WALL',
      );
      expect(isMountable(product, rule)).toBe(false);
    }
  });
});

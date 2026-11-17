import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SOFT_SEAT_MAX_FRACTION, SOFT_SEAT_MIN_FRACTION } from '@keyif/scene-engine';
import { z } from 'zod';
import { defaultAnchorOf, stableJson } from './genCatalogCv222Tree';
import { softHostRulesV2To } from './genCategorySoftHostV2';

/**
 * CV2-24 step 4i0: the fitted-sheet leaf `carsaf`, generated from the frozen `catalog-cv224-carsaf-v1.json`. One migration creates the category (HIDDEN),
 * its placement rule and widens the two bed soft hosts by the new guest. It sorts after every other migration, and the CV2-22 tree, the soft-host v1/v2
 * snapshots, generators and migrations stay byte-identical (versioned sibling, never an edit). `slotKinds` and `guestRules` are data for the later engine
 * and drape-rules steps; no database column carries them. No Prisma, environment or database access.
 */
export const carsafPath = resolve(__dirname, '../seed/catalog-cv224-carsaf-v1.json');
export const CARSAF_MIGRATION = '20261119120000_catalog_carsaf_leaf';
export const carsafMigrationPath = resolve(__dirname, `../migrations/${CARSAF_MIGRATION}/migration.sql`);

const Slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const Rule = z.strictObject({
  guests: z.array(Slug).min(1).max(8),
  seatFraction: z.number().min(SOFT_SEAT_MIN_FRACTION).max(SOFT_SEAT_MAX_FRACTION),
});
const Anchor = z.enum(['FLOOR', 'WALL', 'CEILING', 'SURFACE']);
const CarsafSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.literal('cv224-carsaf-1'),
  note: z.string().min(1),
  category: z.strictObject({
    slug: Slug,
    parentSlug: Slug,
    name: z.string().min(1),
    nameEn: z.string().min(1),
    sortOrder: z.number().int().nonnegative(),
    roomTypes: z.array(z.enum(['BEDROOM', 'KIDS', 'HOSPITALITY'])).min(1),
    status: z.enum(['ACTIVE', 'HIDDEN']),
    leaf: z.strictObject({
      role: z.literal('object'),
      anchors: z.array(Anchor).min(1),
      defaultFixture: z.enum(['NONE', 'PENDANT', 'LED_STRIP', 'PANEL', 'LINEAR']),
      carriesItems: z.boolean(),
      softHost: z.null(),
      originRules: z.record(z.string(), z.record(z.string(), z.string())),
    }),
  }),
  softHosts: z.record(Slug, z.strictObject({ from: Rule, to: Rule })),
  slotKinds: z.record(Slug, z.enum(['pillow', 'sheet', 'top', 'throw'])),
  guestRules: z.record(
    Slug,
    z.strictObject({
      slotKind: z.enum(['pillow', 'sheet', 'top', 'throw']),
      layer: z.number().int().min(0),
      lift: z.boolean(),
      skinM: z.number().positive(),
      headOffsetM: z.number().min(0),
      drape: z.strictObject({ side: z.number().min(0), foot: z.number().min(0), down: z.string() }),
      supportMarginM: z.strictObject({ w: z.number().min(0), l: z.number().min(0) }),
      builtForMattressM: z.number().positive(),
      colourways: z.array(Slug).min(1),
    }),
  ),
});
export type CarsafFrozen = z.infer<typeof CarsafSchema>;
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const textArray = (guests: readonly string[]) => `ARRAY[${guests.map(quote).join(', ')}]::text[]`;
const anchorArray = (anchors: readonly string[]) => `ARRAY[${anchors.map(quote).join(', ')}]::"AnchorType"[]`;
const roomArray = (rooms: readonly string[]) => `ARRAY[${rooms.map(quote).join(', ')}]::"RoomType"[]`;

/** Parses and checks the frozen file: each host `from` is the v2 `to` row (what a migrated database holds), `to` = `from` + the new guest, unique guests. */
export function carsafFrozen(
  snapshot: unknown = JSON.parse(readFileSync(carsafPath, 'utf8')),
  v2To = softHostRulesV2To(),
): CarsafFrozen {
  const frozen = CarsafSchema.parse(snapshot);
  const slug = frozen.category.slug;
  if (!Object.keys(frozen.softHosts).length) throw new Error('carsaf_no_hosts');
  for (const [host, h] of Object.entries(frozen.softHosts)) {
    for (const rule of [h.from, h.to])
      if (new Set(rule.guests).size !== rule.guests.length) throw new Error(`carsaf_duplicate_guest:${host}`);
    const base = v2To[host];
    if (!base || base.guests.join() !== h.from.guests.join() || base.seatFraction !== h.from.seatFraction)
      throw new Error(`carsaf_from_not_v2:${host}`);
    if (h.to.guests.join() !== [...h.from.guests, slug].join() || h.to.seatFraction !== h.from.seatFraction)
      throw new Error(`carsaf_to_not_from_plus_guest:${host}`);
  }
  if (frozen.guestRules[slug]?.slotKind !== frozen.slotKinds[slug]) throw new Error('carsaf_slot_kind_mismatch');
  const leaf = frozen.category.leaf;
  if (leaf.anchors.length !== 1 || leaf.anchors[0] !== 'SURFACE') throw new Error('carsaf_anchor_not_surface');
  for (const mount of Object.keys(leaf.originRules))
    if (!leaf.anchors.some((a) => a.toLowerCase() === mount)) throw new Error('carsaf_origin_rule_mount_not_allowed');
  return frozen;
}

/** The dev-seed rows of the two hosts after this step: the frozen `to` rules (overrides the v2 rows in `softHostRulesMerged`). */
export function carsafSoftHostTo(frozen: CarsafFrozen = carsafFrozen()) {
  return Object.fromEntries(
    Object.entries(frozen.softHosts).map(([slug, h]) => [slug, { guests: [...h.to.guests], seatFraction: h.to.seatFraction }]),
  );
}

export function generateCatalogCarsaf(frozen: CarsafFrozen = carsafFrozen()): string {
  const c = frozen.category;
  const l = c.leaf;
  const anchor = l.anchors[0]!;
  const hosts = Object.entries(frozen.softHosts);
  const hostValues = hosts.map(
    ([slug, h]) => `      (${quote(slug)}, ${textArray(h.from.guests)}, ${h.from.seatFraction}::float8, ${textArray(h.to.guests)}, ${h.to.seatFraction}::float8)`,
  );
  const unused = (alias: string) =>
    `NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM category_fields f WHERE f.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM proxy_mesh_templates t WHERE t.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM modular_systems ms WHERE ms.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = ${alias}.id)`;
  const inverse = [
    ...hosts.map(
      ([slug, h]) =>
        `--| UPDATE category_placement_rules r SET soft_host_guests = ${textArray(h.from.guests)}, soft_host_seat_fraction = ${h.from.seatFraction}::float8, updated_at = CURRENT_TIMESTAMP FROM categories c WHERE c.id = r.category_id AND c.slug = ${quote(slug)} AND r.soft_host_guests = ${textArray(h.to.guests)} AND r.soft_host_seat_fraction = ${h.to.seatFraction}::float8;`,
    ),
    `--| DELETE FROM category_placement_rules r USING categories c WHERE r.category_id = c.id AND c.slug = ${quote(c.slug)} AND ${unused('c')};`,
    `--| DELETE FROM categories c WHERE c.slug = ${quote(c.slug)} AND ${unused('c')};`,
  ];
  return `-- Generated by prisma/scripts/genCatalogCarsaf.ts from frozen catalog-cv224-carsaf-v1.json. Do not edit.
-- CV2-24 step 4i0: the fitted-sheet leaf ${c.slug} (${c.name}, under ${c.parentSlug}, sort ${c.sortOrder}, status ${c.status}), its placement rule (${anchor} only, carries_items false, no soft host of its own) and
-- the widening of ${hosts.map(([slug]) => slug).join(' and ')} by the new guest. The category is created ${c.status}: it leaves the public tree (A12), so this release has no visible effect before the
-- engine step 4k. Data only; no product row is touched. Sorts after every other migration (CV2-22 W0b and CV2-24 soft-host v2 come first).
-- 1. Preflight, fail closed: the parent ${c.parentSlug} exists and is a root; each host exists as a leaf with a placement rule; ${c.slug} is absent or sits under ${c.parentSlug} and has no children.
--    A live sibling with the same sort order only raises a NOTICE (ordering only).
-- 2. Insert the category and its rule (create-only, ON CONFLICT DO NOTHING: an admin-edited row is never overwritten).
-- 3. Each host rule is written only while it still equals the frozen pre value (the soft-host v2 post value) exactly; a rule that already holds the new value is left
--    alone; any other value is an admin edit, is kept and reported with a NOTICE. A second run changes nothing.
-- Prisma migrations are forward-only here. INVERSE (the lines marked --|; run in ONE transaction, only if the owner reverses the decision, host rules first; the
-- category and rule go only while no product, field, proxy mesh template, modular system or child uses it).
-- Inverse ORDER: this inverse runs BEFORE the soft-host v2 inverse (that one is guarded by the v2 post value, which the two bed hosts no longer hold until this inverse restores it),
-- and both before the CV2-22 M2 inverse. After the v2 migration alone the two bed hosts hold the v2 rules; after this one they hold the frozen "to" rules, so a re-run of the v2 body
-- reports them as "edited since the frozen pre state, kept" (it cannot tell a later migration from an admin edit).
${inverse.join('\n')}
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE
  frozen record;
  parent_id_v text;
  leaf_id text;
  changed integer;
  n integer;
  added_category integer := 0;
  added_rule integer := 0;
  wrote integer := 0;
  already integer := 0;
  kept integer := 0;
BEGIN
  SELECT id INTO parent_id_v FROM categories WHERE slug = ${quote(c.parentSlug)} AND parent_id IS NULL AND depth = 0;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'catalog_carsaf: parent root ${c.parentSlug} missing';
  END IF;
  FOR frozen IN
    SELECT * FROM (VALUES
${hostValues.join(',\n')}
    ) AS v(slug, from_guests, from_fraction, to_guests, to_fraction)
  LOOP
    SELECT cat.id INTO leaf_id FROM categories cat
    WHERE cat.slug = frozen.slug AND NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = cat.id);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_carsaf: host leaf % missing', frozen.slug;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = leaf_id) THEN
      RAISE EXCEPTION 'catalog_carsaf: host % has no placement rule', frozen.slug;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM categories cat WHERE cat.slug = ${quote(c.slug)} AND (cat.parent_id IS DISTINCT FROM parent_id_v OR EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = cat.id))) THEN
    RAISE EXCEPTION 'catalog_carsaf: ${c.slug} exists under another parent or has children';
  END IF;
  IF EXISTS (SELECT 1 FROM categories s WHERE s.parent_id = parent_id_v AND s.sort_order = ${c.sortOrder} AND s.slug <> ${quote(c.slug)}) THEN
    RAISE NOTICE 'catalog_carsaf: % has a live sibling with sort order ${c.sortOrder} under ${c.parentSlug} (ordering only)', ${quote(c.slug)};
  END IF;
  INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types, status)
  SELECT gen_random_uuid()::text, p.id, ${quote(c.name)}, ${quote(c.nameEn)}, ${quote(c.slug)}, p.depth + 1, ${c.sortOrder}, ${roomArray(c.roomTypes)}, ${quote(c.status)}::"CategoryStatus"
  FROM categories p WHERE p.id = parent_id_v
  ON CONFLICT (slug) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  added_category := n;
  SELECT cat.id INTO leaf_id FROM categories cat WHERE cat.slug = ${quote(c.slug)};
  INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, carries_items, soft_host_guests, soft_host_seat_fraction, updated_at)
  VALUES (leaf_id, ${quote(anchor)}::"AnchorType", ${quote(l.defaultFixture)}::"FixtureType", ${anchorArray(l.anchors)}, ${l.carriesItems ? 'true' : 'false'}, '{}'::text[], NULL::float8, CURRENT_TIMESTAMP)
  ON CONFLICT (category_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  added_rule := n;
  FOR frozen IN
    SELECT * FROM (VALUES
${hostValues.join(',\n')}
    ) AS v(slug, from_guests, from_fraction, to_guests, to_fraction)
  LOOP
    SELECT cat.id INTO leaf_id FROM categories cat WHERE cat.slug = frozen.slug;
    UPDATE category_placement_rules r
    SET soft_host_guests = frozen.to_guests, soft_host_seat_fraction = frozen.to_fraction, updated_at = CURRENT_TIMESTAMP
    WHERE r.category_id = leaf_id AND r.soft_host_guests = frozen.from_guests AND r.soft_host_seat_fraction IS NOT DISTINCT FROM frozen.from_fraction;
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed > 0 THEN
      wrote := wrote + 1;
    ELSIF EXISTS (
      SELECT 1 FROM category_placement_rules r
      WHERE r.category_id = leaf_id AND r.soft_host_guests = frozen.to_guests AND r.soft_host_seat_fraction = frozen.to_fraction
    ) THEN
      already := already + 1;
      RAISE NOTICE 'catalog_carsaf: % already', frozen.slug;
    ELSE
      kept := kept + 1;
      RAISE NOTICE 'catalog_carsaf: rule for % was edited since the frozen pre state, kept', frozen.slug;
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM categories cat JOIN categories p ON p.id = cat.parent_id JOIN category_placement_rules r ON r.category_id = cat.id
    WHERE cat.slug = ${quote(c.slug)} AND p.slug = ${quote(c.parentSlug)} AND cat.depth = p.depth + 1
  ) THEN
    RAISE EXCEPTION 'catalog_carsaf: postcondition failed (the category, its parent or its rule is missing)';
  END IF;
  RAISE NOTICE 'catalog_carsaf: category %, rule %, hosts written %, already %, kept %', added_category, added_rule, wrote, already, kept;
END $$;
`;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  mkdirSync(resolve(carsafMigrationPath, '..'), { recursive: true });
  writeFileSync(carsafMigrationPath, generateCatalogCarsaf());
}

/* ------------------------------------------------------------------ overlay data (CV2-24 4j) */

/**
 * CV2-24 step 4j: the three `@keyif/catalog-manifest` overlay files of the `carsaf` leaf (roles row, canonical leaf, public gate list), generated from the same frozen
 * file as the migration. The CV2-22 files (`*-cv222.json`) and their generator stay byte-identical; the new files have their own sha pins (`cv224-overlays.ts`).
 * The row follows the CV2-22 convention: every mount carries the three legacy sources as `null`, the frozen `originRules` override single entries.
 */
const manifestData = resolve(__dirname, '../../../../packages/catalog-manifest/data');
export const cv224RolesPath = resolve(manifestData, 'category-roles-cv224.json');
export const cv224LeavesPath = resolve(manifestData, 'canonical-leaves-cv224.json');
export const cv224GatedPath = resolve(manifestData, 'catalog-gated-cv224.json');
const LEGACY_SOURCES = ['abo', 'renoda-fixture', 'renoda-sam3d'] as const;

export function generateCv224Roles(frozen: CarsafFrozen = carsafFrozen()): string {
  const c = frozen.category;
  const mounts = c.leaf.anchors.map((a) => a.toLowerCase());
  return stableJson({
    [c.slug]: {
      role: c.leaf.role,
      carriesItems: c.leaf.carriesItems,
      mounts,
      defaultMount: defaultAnchorOf(c.leaf.anchors).toLowerCase(),
      originRules: Object.fromEntries(
        mounts.map((m) => [m, { ...Object.fromEntries(LEGACY_SOURCES.map((s) => [s, null])), ...(c.leaf.originRules[m] ?? {}) }]),
      ),
    },
  });
}
/** `canonical-leaves-cv224.json`: the one new leaf. */
export function generateCv224Leaves(frozen: CarsafFrozen = carsafFrozen()): string {
  return stableJson([frozen.category.slug]);
}
/** `catalog-gated-cv224.json`: the public gate list entry (a gated category shows only from `CATALOG_MIN_VISIBLE` cards). */
export function generateCv224Gated(frozen: CarsafFrozen = carsafFrozen()): string {
  return stableJson([frozen.category.slug]);
}

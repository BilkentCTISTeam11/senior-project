import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * CV2-16a M2 (release W0a): the new categories and placement rules, generated from the frozen
 * `catalog-cv216-tree-v1.json`, which is the single source of the slugs, parents, names, room types, roles, anchors and
 * importer defaults. The same file generates the two CV2-16 overlay data files of `@keyif/catalog-manifest`
 * (`category-roles-cv216.json`, `canonical-leaves-cv216.json`); their tests compare the bytes. No Prisma, environment or
 * database access.
 */
export const cv216TreePath = resolve(__dirname, '../seed/catalog-cv216-tree-v1.json');
export const cv216TreeMigrationPath = resolve(
  __dirname,
  '../migrations/20261102120100_catalog_cv216_tree/migration.sql',
);
const manifestData = resolve(__dirname, '../../../../packages/catalog-manifest/data');
export const cv216RolesPath = resolve(manifestData, 'category-roles-cv216.json');
export const cv216LeavesPath = resolve(manifestData, 'canonical-leaves-cv216.json');

/** The three roots the new leaves hang under (created by 20261022101000_catalog_v2_tree). */
export const CV216_PARENT_ROOTS = ['aydinlatma', 'yapi-elemanlari', 'yuzey-malzemeleri'] as const;

const Anchor = z.enum(['FLOOR', 'WALL', 'CEILING']);
const RoomTypeSchema = z.enum([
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
]);
const Slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const LeafSchema = z
  .strictObject({
    role: z.enum(['object', 'material']),
    anchors: z.array(Anchor).min(1),
    defaultFixture: z.enum(['NONE', 'LED_STRIP', 'PANEL', 'LINEAR']),
    priceUnit: z.enum(['PIECE', 'METRE', 'M2', 'LITRE']),
    priceTry: z
      .strictObject({
        min: z.number().int().positive().multipleOf(50),
        max: z.number().int().positive().multipleOf(50),
      })
      .refine((p) => p.min <= p.max, 'cv216_price_range_inverted'),
  })
  .refine((l) => new Set(l.anchors).size === l.anchors.length, 'cv216_duplicate_anchor');
const FrozenSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.literal('cv2-16a-tree-1'),
  note: z.string().min(1),
  categories: z.array(
    z.strictObject({
      slug: Slug,
      parentSlug: Slug.nullable(),
      name: z.string().min(1),
      nameEn: z.string().min(1),
      sortOrder: z.number().int().nonnegative(),
      roomTypes: z.array(RoomTypeSchema),
      leaf: LeafSchema.nullable(),
    }),
  ),
  existingLeafRules: z.array(z.strictObject({ slug: Slug, anchors: z.array(Anchor).min(1) })),
  devSeedNames: z.record(Slug, z.strictObject({ name: z.string(), nameEn: z.string() })),
});
export type Cv216Frozen = z.infer<typeof FrozenSchema>;
export type Cv216Category = Cv216Frozen['categories'][number];

/** Parses and checks the frozen file (the generator check of spec §2: the default anchor is the first allowed one by construction). */
export function cv216Tree(): Cv216Frozen {
  const frozen = FrozenSchema.parse(JSON.parse(readFileSync(cv216TreePath, 'utf8')));
  const slugs = frozen.categories.map((c) => c.slug);
  if (new Set(slugs).size !== slugs.length) throw new Error('cv216_duplicate_slug');
  const roots = frozen.categories.filter((c) => c.parentSlug === null);
  for (const root of roots)
    if (root.leaf !== null) throw new Error(`cv216_root_with_leaf_data:${root.slug}`);
  const allowedParents = new Set<string>([...CV216_PARENT_ROOTS, ...roots.map((r) => r.slug)]);
  for (const c of frozen.categories) {
    if (c.parentSlug === null) continue;
    if (!allowedParents.has(c.parentSlug)) throw new Error(`cv216_unknown_parent:${c.slug}`);
    if (c.leaf === null) throw new Error(`cv216_leaf_without_rule:${c.slug}`);
    if (c.roomTypes.length === 0) throw new Error(`cv216_leaf_without_room_types:${c.slug}`);
  }
  // Every frozen root must be a parent of at least one frozen leaf; a leaf is never a parent.
  for (const root of roots)
    if (!frozen.categories.some((c) => c.parentSlug === root.slug))
      throw new Error(`cv216_empty_root:${root.slug}`);
  for (const rule of frozen.existingLeafRules)
    if (slugs.includes(rule.slug)) throw new Error(`cv216_existing_rule_is_new:${rule.slug}`);
  for (const slug of Object.keys(frozen.devSeedNames))
    if (!slugs.includes(slug)) throw new Error(`cv216_dev_seed_unknown:${slug}`);
  return frozen;
}

/** Default anchor = the first allowed anchor (a generator check refuses a row whose default is not allowed). */
export function defaultAnchorOf(anchors: readonly string[]): string {
  const first = anchors[0];
  if (!first || !anchors.includes(first)) throw new Error('cv216_default_anchor_not_allowed');
  return first;
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const anchorArray = (anchors: readonly string[]) =>
  `ARRAY[${anchors.map(quote).join(', ')}]::"AnchorType"[]`;
const roomArray = (rooms: readonly string[]) =>
  rooms.length ? `ARRAY[${rooms.map(quote).join(', ')}]::"RoomType"[]` : `'{}'::"RoomType"[]`;

/* ------------------------------------------------------------------ overlays */

const byteCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** The `stableJson` of `@keyif/catalog-manifest` (sorted keys by byte order, 2 spaces, trailing newline); its overlay test checks the bytes. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => byteCompare(a, b))
              .map(([k, x]) => [k, sort(x)]),
          )
        : v;
  return JSON.stringify(sort(value), null, 2) + '\n';
}

const LEGACY_SOURCES = ['abo', 'renoda-fixture', 'renoda-sam3d'] as const;
/** `category-roles-cv216.json`: the 14 new leaves. Objects carry every mount with the three legacy sources `null`; materials none. */
export function generateCv216Roles(frozen: Cv216Frozen = cv216Tree()): string {
  const rows: Record<string, unknown> = {};
  for (const c of frozen.categories) {
    if (!c.leaf) continue;
    const mounts = c.leaf.anchors.map((a) => a.toLowerCase());
    rows[c.slug] = {
      role: c.leaf.role,
      carriesItems: false,
      mounts,
      defaultMount: defaultAnchorOf(c.leaf.anchors).toLowerCase(),
      originRules:
        c.leaf.role === 'material'
          ? {}
          : Object.fromEntries(
              mounts.map((m) => [m, Object.fromEntries(LEGACY_SOURCES.map((s) => [s, null]))]),
            ),
    };
  }
  return stableJson(rows);
}

/** `canonical-leaves-cv216.json`: the 14 new leaf slugs, sorted by byte order. */
export function generateCv216Leaves(frozen: Cv216Frozen = cv216Tree()): string {
  return stableJson(
    frozen.categories
      .filter((c) => c.leaf)
      .map((c) => c.slug)
      .sort(byteCompare),
  );
}

/* ------------------------------------------------------------------ M2 SQL */

export function generateCatalogCv216Tree(frozen: Cv216Frozen = cv216Tree()): string {
  const roots = frozen.categories.filter((c) => c.parentSlug === null);
  const leaves = frozen.categories.filter((c) => c.parentSlug !== null);
  const newLeafSlugs = leaves.map((c) => c.slug);
  const ruleRows = [
    ...leaves.map((c) => ({ slug: c.slug, anchors: c.leaf!.anchors })),
    ...frozen.existingLeafRules,
  ];
  const parentRows = frozen.categories.map(
    (c) => `(${quote(c.slug)}, ${c.parentSlug === null ? 'NULL' : quote(c.parentSlug)})`,
  );
  const allSlugs = frozen.categories.map((c) => quote(c.slug)).join(', ');
  const leafList = newLeafSlugs.map(quote).join(', ');
  const rootList = roots.map((r) => quote(r.slug)).join(', ');
  const ruleSlugs = ruleRows.map((r) => quote(r.slug)).join(', ');
  const insertRoot = (c: Cv216Category) =>
    `  INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types, status)
  VALUES (gen_random_uuid()::text, NULL, ${quote(c.name)}, ${quote(c.nameEn)}, ${quote(c.slug)}, 0, ${c.sortOrder}, ${roomArray(c.roomTypes)}, 'ACTIVE')
  ON CONFLICT (slug) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  added_categories := added_categories + n;`;
  const insertLeaf = (c: Cv216Category) =>
    `  INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types, status)
  SELECT gen_random_uuid()::text, p.id, ${quote(c.name)}, ${quote(c.nameEn)}, ${quote(c.slug)}, p.depth + 1, ${c.sortOrder}, ${roomArray(c.roomTypes)}, 'ACTIVE'
  FROM categories p WHERE p.slug = ${quote(c.parentSlug!)}
  ON CONFLICT (slug) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  added_categories := added_categories + n;`;
  const devSeed = Object.entries(frozen.devSeedNames).map(([slug, names]) => {
    const row = frozen.categories.find((c) => c.slug === slug)!;
    return `  -- ${slug}: dev-seed row (apps/api/prisma/seed/surfaces.ts before CV2-16a) without room types; nothing else is updated.
  IF ${quote(slug)} = ANY(preexisting) THEN
    UPDATE categories SET room_types = ${roomArray(row.roomTypes)}
    WHERE slug = ${quote(slug)} AND room_types = '{}'::"RoomType"[] AND name = ${quote(names.name)} AND name_en IS NOT DISTINCT FROM ${quote(names.nameEn)};
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 0 AND EXISTS (SELECT 1 FROM categories WHERE slug = ${quote(slug)} AND room_types IS DISTINCT FROM ${roomArray(row.roomTypes)}) THEN
      RAISE NOTICE 'catalog_cv216_tree: kept the existing % row (room types set or names edited)', ${quote(slug)};
    END IF;
  END IF;`;
  });
  const existingRuleValues = frozen.existingLeafRules
    .map(
      (r) =>
        `(${quote(r.slug)}, ${quote(defaultAnchorOf(r.anchors))}::"AnchorType", ${anchorArray(r.anchors)})`,
    )
    .join(', ');
  // A category that a product, field, proxy template or child still uses is kept by the inverse, and so is its rule.
  const unused = (alias: string) =>
    `NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM category_fields f WHERE f.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM proxy_mesh_templates t WHERE t.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = ${alias}.id)`;
  const inverse = [
    `--| DELETE FROM category_placement_rules r USING categories c WHERE r.category_id = c.id AND c.slug IN (${leafList}) AND ${unused('c')};`,
    // The four surface-leaf rules exist only from M2 on live; a rule that differs from the M2 values (an admin edit) is kept.
    `--| DELETE FROM category_placement_rules r USING categories c, (VALUES ${existingRuleValues}) AS v(slug, default_anchor, allowed_anchors) WHERE r.category_id = c.id AND c.slug = v.slug AND r.default_anchor = v.default_anchor AND r.allowed_anchors = v.allowed_anchors AND r.default_fixture = 'NONE' AND NOT r.carries_items AND NOT r.accepts_recessed AND r.default_recess_depth IS NULL;`,
    `--| DELETE FROM categories c WHERE c.slug IN (${leafList}) AND NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id) AND NOT EXISTS (SELECT 1 FROM category_fields f WHERE f.category_id = c.id) AND NOT EXISTS (SELECT 1 FROM proxy_mesh_templates t WHERE t.category_id = c.id) AND NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id);`,
    `--| DELETE FROM categories c WHERE c.slug IN (${rootList}) AND NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id) AND NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id) AND NOT EXISTS (SELECT 1 FROM category_fields f WHERE f.category_id = c.id) AND NOT EXISTS (SELECT 1 FROM proxy_mesh_templates t WHERE t.category_id = c.id);`,
  ];
  return `-- Generated by prisma/scripts/genCatalogCv216Tree.ts from frozen catalog-cv216-tree-v1.json. Do not edit.
-- CV2-16a M2 (release W0a): ${roots.length} new root and ${leaves.length} new leaves (lighting, glass partitions, design features, surface finishes)
-- and ${ruleRows.length} placement rules (the ${leaves.length} new leaves plus ${frozen.existingLeafRules.map((r) => r.slug).join(', ')}, whose rules existed only in the dev seed).
-- The rows are created ACTIVE (surface publication and the importers need an ACTIVE leaf); the public tree hides each of these
-- categories until it holds at least 2 cards (CategoriesController, CV216_GATED_SLUGS / CV216_MIN_VISIBLE), so a thin leaf is
-- invisible without a status change.
-- 1. Preflight, fail closed: the three parent roots exist and are roots; a new slug is absent or sits under exactly its frozen
--    parent; a new leaf has no children; a new root has no child outside its frozen leaves.
-- 2. Insert the root, then the leaves (ON CONFLICT (slug) DO NOTHING): an existing row is never rewritten.
-- 3. Dev-seed rows only (hali-kaplama, tas): room types are set when the row has none AND still carries the dev-seed names;
--    otherwise a NOTICE and the row is left. No other UPDATE.
-- 4. Placement rules ON CONFLICT (category_id) DO NOTHING; an existing (admin) rule that differs in anchors, fixture, carries_items,
--    accepts_recessed or default_recess_depth is kept with a NOTICE.
-- 5. Postcondition: every frozen slug under its frozen parent and every rule present, else the migration fails.
-- Idempotent: a second run changes nothing. No product, field, design or other row is touched.
--
-- Prisma migrations are forward-only here. INVERSE (the lines marked --|; an operator runs them in one transaction): the 14 new
-- rules, the ${frozen.existingLeafRules.length} surface-leaf rules while they still hold the M2 values (on live M2 created them; on a dev database seeded
-- before CV2-16a the identical dev-seed rules go too), then the leaves and the root; a category that a product, field, proxy
-- template or child still references is kept, and so is its rule. Preferred live undo: none (thin leaves are invisible), or set
-- status HIDDEN.
${inverse.join('\n')}
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE
  n integer;
  added_categories integer := 0;
  added_rules integer := 0;
  preexisting text[];
  frozen record;
  leaf_id text;
BEGIN
  -- 1. Preflight
  IF (SELECT count(*) FROM categories WHERE slug IN (${CV216_PARENT_ROOTS.map(quote).join(', ')}) AND parent_id IS NULL) <> ${CV216_PARENT_ROOTS.length} THEN
    RAISE EXCEPTION 'catalog_cv216_tree: a parent root (${CV216_PARENT_ROOTS.join(', ')}) is missing or not a root';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ${parentRows.join(',\n      ')}
    ) AS expected(slug, parent_slug)
    JOIN categories c ON c.slug = expected.slug
    LEFT JOIN categories p ON p.id = c.parent_id
    WHERE p.slug IS DISTINCT FROM expected.parent_slug
  ) THEN
    RAISE EXCEPTION 'catalog_cv216_tree: a new slug already exists under another parent';
  END IF;
  IF EXISTS (
    SELECT 1 FROM categories c JOIN categories child ON child.parent_id = c.id
    WHERE c.slug IN (${leafList})
       OR (c.slug IN (${rootList}) AND child.slug NOT IN (${allSlugs}))
  ) THEN
    RAISE EXCEPTION 'catalog_cv216_tree: a new category already has children outside the frozen tree';
  END IF;
  SELECT coalesce(array_agg(slug), '{}') INTO preexisting FROM categories WHERE slug IN (${Object.keys(frozen.devSeedNames).map(quote).join(', ')});

  -- 2. Categories (root first, then leaves in frozen order)
${roots.map(insertRoot).join('\n')}
${leaves.map(insertLeaf).join('\n')}

  -- 3. Dev-seed rows
${devSeed.join('\n')}

  -- 4. Placement rules
  FOR frozen IN
    SELECT * FROM (VALUES
      ${ruleRows.map((r) => `(${quote(r.slug)}, ${quote(defaultAnchorOf(r.anchors))}::"AnchorType", ${anchorArray(r.anchors)})`).join(',\n      ')}
    ) AS v(slug, default_anchor, allowed_anchors)
  LOOP
    SELECT c.id INTO leaf_id FROM categories c WHERE c.slug = frozen.slug;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_cv216_tree: category % missing for its rule', frozen.slug;
    END IF;
    IF EXISTS (
      SELECT 1 FROM category_placement_rules r
      WHERE r.category_id = leaf_id
        AND (r.default_anchor IS DISTINCT FROM frozen.default_anchor
          OR r.default_fixture IS DISTINCT FROM 'NONE'::"FixtureType"
          OR r.allowed_anchors IS DISTINCT FROM frozen.allowed_anchors
          OR r.carries_items OR r.accepts_recessed OR r.default_recess_depth IS NOT NULL)
    ) THEN
      RAISE NOTICE 'catalog_cv216_tree: kept the differing existing rule of %', frozen.slug;
    END IF;
    INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, updated_at)
    VALUES (leaf_id, frozen.default_anchor, 'NONE'::"FixtureType", frozen.allowed_anchors, CURRENT_TIMESTAMP)
    ON CONFLICT (category_id) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    added_rules := added_rules + n;
  END LOOP;

  -- 5. Postcondition
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ${parentRows.join(',\n      ')}
    ) AS expected(slug, parent_slug)
    LEFT JOIN categories c ON c.slug = expected.slug
    LEFT JOIN categories p ON p.id = c.parent_id
    WHERE c.id IS NULL OR p.slug IS DISTINCT FROM expected.parent_slug
  ) THEN
    RAISE EXCEPTION 'catalog_cv216_tree: postcondition failed (a frozen category is missing or under another parent)';
  END IF;
  IF (SELECT count(*) FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug IN (${ruleSlugs})) <> ${ruleRows.length} THEN
    RAISE EXCEPTION 'catalog_cv216_tree: postcondition failed (a placement rule is missing)';
  END IF;
  RAISE NOTICE 'catalog_cv216_tree: inserted % of ${frozen.categories.length} categories and % of ${ruleRows.length} rules', added_categories, added_rules;
END $$;
`;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  const frozen = cv216Tree();
  writeFileSync(cv216TreeMigrationPath, generateCatalogCv216Tree(frozen));
  writeFileSync(cv216RolesPath, generateCv216Roles(frozen));
  writeFileSync(cv216LeavesPath, generateCv216Leaves(frozen));
}

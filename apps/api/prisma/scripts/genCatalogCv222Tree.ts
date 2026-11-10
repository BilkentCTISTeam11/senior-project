import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * CV2-22 M2 (release W0b): the new roots, sector groups, leaves and their placement rules, generated from the frozen
 * `catalog-cv222-tree-v1.json`, which is the single source of the slugs, parents, names, room types, roles, anchors, carries_items,
 * soft hosts and the optional origin rules. The same file generates the three CV2-22 overlay data files of
 * `@keyif/catalog-manifest` (`category-roles-cv222.json`, `canonical-leaves-cv222.json`, `catalog-gated-cv222.json`); their tests
 * compare the bytes. Copied from `genCatalogCv216Tree.ts` (which is not touched) with these differences: anchors may also be
 * SURFACE; the existing parents are the five roots `yapi-elemanlari`, `ofis`, `depolama`, `aydinlatma`, `dekorasyon`; a parent may
 * be a frozen root or a frozen group (a row with `leaf: null` whose parent is a frozen root), depth <= 2; rule columns include
 * `carries_items` and the soft host; the RoomType list has 18 values; no price fields; no existing-leaf rules. No Prisma,
 * environment or database access.
 *
 * Release split (spec 4 and 9): the frozen files, this generator and the three data files land in W0a; the M2 SQL is generated
 * (and its migration directory committed) only in W0b. `main()` therefore writes the SQL only with `--with-sql`.
 */
export const cv222TreePath = resolve(__dirname, '../seed/catalog-cv222-tree-v1.json');
export const CV222_TREE_MIGRATION = '20261110120100_catalog_cv222_tree';
export const cv222TreeMigrationPath = resolve(
  __dirname,
  `../migrations/${CV222_TREE_MIGRATION}/migration.sql`,
);
const manifestData = resolve(__dirname, '../../../../packages/catalog-manifest/data');
export const cv222RolesPath = resolve(manifestData, 'category-roles-cv222.json');
export const cv222LeavesPath = resolve(manifestData, 'canonical-leaves-cv222.json');
export const cv222GatedPath = resolve(manifestData, 'catalog-gated-cv222.json');
const catalogV2TreePath = resolve(__dirname, '../seed/catalog-v2-tree.json');

/** The five existing roots the new rows hang under (all created by migrations before CV2-22; asserted at depth 0 by M2). */
export const CV222_PARENT_ROOTS = [
  'yapi-elemanlari',
  'ofis',
  'depolama',
  'aydinlatma',
  'dekorasyon',
] as const;
/** `kirlent` was created by migration 20261024090000, so it is not in `catalog-v2-tree.json`; a soft host may name it. */
const EXTRA_GUEST_LEAVES = ['kirlent'] as const;

const Anchor = z.enum(['FLOOR', 'WALL', 'CEILING', 'SURFACE']);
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
  'HOSPITALITY',
  'GYM',
  'CLINIC',
  'SCHOOL',
  'WAREHOUSE',
]);
const Slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const Mount = z.enum(['floor', 'wall', 'ceiling', 'surface']);
const OriginRule = z.enum(['bottom-centre', 'back-centre', 'back-bottom']);
const LEGACY_SOURCES = ['abo', 'renoda-fixture', 'renoda-sam3d'] as const;
const LeafSchema = z
  .strictObject({
    role: z.literal('object'),
    anchors: z.array(Anchor).min(1),
    defaultFixture: z.enum(['NONE', 'PENDANT', 'LED_STRIP', 'PANEL', 'LINEAR']),
    carriesItems: z.boolean(),
    softHost: z
      .strictObject({
        guests: z.array(Slug).min(1),
        seatFraction: z.number().min(0.05).max(0.95),
      })
      .nullable(),
    originRules: z
      .partialRecord(Mount, z.partialRecord(z.enum(LEGACY_SOURCES), OriginRule))
      .optional(),
  })
  .refine((l) => new Set(l.anchors).size === l.anchors.length, 'cv222_duplicate_anchor')
  .refine(
    (l) =>
      Object.keys(l.originRules ?? {}).every((m) => l.anchors.some((a) => a.toLowerCase() === m)),
    'cv222_origin_rule_mount_not_allowed',
  );
const FrozenSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.literal('cv2-22-tree-1'),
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
});
export const Cv222FrozenSchema = FrozenSchema;
export type Cv222Frozen = z.infer<typeof FrozenSchema>;
export type Cv222Category = Cv222Frozen['categories'][number];

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

/** Leaf slugs of the canonical v2 tree (rows that are nobody's parent), the guest source for soft hosts. */
function v2LeafSlugs(): Set<string> {
  const rows = readJson(catalogV2TreePath) as { slug: string; parentSlug: string | null }[];
  const parents = new Set(rows.map((r) => r.parentSlug).filter((p): p is string => p !== null));
  return new Set(rows.filter((r) => !parents.has(r.slug)).map((r) => r.slug));
}

/** Parses and checks the frozen file (the generator checks of spec 4.1; each has a unit test). */
export function cv222Tree(): Cv222Frozen {
  return checkCv222Tree(FrozenSchema.parse(readJson(cv222TreePath)));
}

/** The generator checks on an already parsed tree (exported so a test can feed it broken trees). */
export function checkCv222Tree(frozen: Cv222Frozen): Cv222Frozen {
  const rows = frozen.categories;
  const slugs = rows.map((c) => c.slug);
  if (new Set(slugs).size !== slugs.length) throw new Error('cv222_duplicate_slug');
  const bySlug = new Map(rows.map((c) => [c.slug, c]));
  const roots = rows.filter((c) => c.parentSlug === null);
  for (const root of roots)
    if (root.leaf !== null) throw new Error(`cv222_root_with_leaf_data:${root.slug}`);
  const frozenRoots = new Set(roots.map((r) => r.slug));
  const existing = new Set<string>(CV222_PARENT_ROOTS);
  for (const slug of CV222_PARENT_ROOTS)
    if (bySlug.has(slug)) throw new Error(`cv222_frozen_slug_is_existing_parent:${slug}`);
  for (const c of rows) {
    if (c.parentSlug === null) continue;
    const parent = bySlug.get(c.parentSlug);
    if (parent && parent.leaf !== null) throw new Error(`cv222_leaf_is_parent:${c.parentSlug}`);
    // An existing root, a frozen root, or a frozen group (leaf: null whose own parent is a frozen root).
    const isGroup =
      parent !== undefined && parent.leaf === null && frozenRoots.has(parent.parentSlug ?? '');
    if (!existing.has(c.parentSlug) && !frozenRoots.has(c.parentSlug) && !isGroup)
      throw new Error(`cv222_unknown_parent:${c.slug}`);
    if (depthOf(c, bySlug) > 2) throw new Error(`cv222_too_deep:${c.slug}`);
  }
  for (const c of rows) {
    const isParent = rows.some((x) => x.parentSlug === c.slug);
    if (c.leaf !== null) {
      if (c.roomTypes.length === 0) throw new Error(`cv222_leaf_without_room_types:${c.slug}`);
    } else {
      // A root or a group: no rule data, needs at least one child, carries no room types of its own.
      if (!isParent) throw new Error(`cv222_empty_group:${c.slug}`);
      if (c.roomTypes.length !== 0) throw new Error(`cv222_group_with_room_types:${c.slug}`);
    }
    if (c.parentSlug !== null && c.leaf === null && !frozenRoots.has(c.parentSlug))
      throw new Error(`cv222_group_parent_not_frozen_root:${c.slug}`);
  }
  // Sibling sortOrder is unique among the frozen rows (the W0b preflight checks it against live siblings).
  const seen = new Set<string>();
  for (const c of rows) {
    const key = `${c.parentSlug}:${c.sortOrder}`;
    if (seen.has(key)) throw new Error(`cv222_duplicate_sort_order:${c.slug}`);
    seen.add(key);
  }
  // Soft-host guests must be leaves: the v2 tree leaves, `kirlent`, or a frozen leaf (the bedding leaves).
  const guestLeaves = new Set<string>([
    ...v2LeafSlugs(),
    ...EXTRA_GUEST_LEAVES,
    ...rows.filter((c) => c.leaf).map((c) => c.slug),
  ]);
  for (const c of rows)
    for (const guest of c.leaf?.softHost?.guests ?? [])
      if (!guestLeaves.has(guest)) throw new Error(`cv222_unknown_guest:${c.slug}:${guest}`);
  return frozen;
}

function depthOf(c: Cv222Category, bySlug: Map<string, Cv222Category>): number {
  let depth = 0;
  // An existing root parent (not in the frozen file) counts as depth 0, so its child has depth 1.
  for (let cur: Cv222Category | undefined = c; cur && cur.parentSlug !== null;) {
    depth += 1;
    cur = bySlug.get(cur.parentSlug);
    if (depth > 8) throw new Error('cv222_cycle');
  }
  return depth;
}

/** Depth of every frozen row (0 for a root, parent + 1 otherwise; an existing parent root is depth 0). */
export function cv222Depths(frozen: Cv222Frozen = cv222Tree()): Map<string, number> {
  const bySlug = new Map(frozen.categories.map((c) => [c.slug, c]));
  return new Map(frozen.categories.map((c) => [c.slug, depthOf(c, bySlug)]));
}

/** Default anchor = the first allowed anchor (a generator check refuses a row whose default is not allowed). */
export function defaultAnchorOf(anchors: readonly string[]): string {
  const first = anchors[0];
  if (!first || !anchors.includes(first)) throw new Error('cv222_default_anchor_not_allowed');
  return first;
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const anchorArray = (anchors: readonly string[]) =>
  `ARRAY[${anchors.map(quote).join(', ')}]::"AnchorType"[]`;
const roomArray = (rooms: readonly string[]) =>
  rooms.length ? `ARRAY[${rooms.map(quote).join(', ')}]::"RoomType"[]` : `'{}'::"RoomType"[]`;
const textArray = (values: readonly string[]) =>
  values.length ? `ARRAY[${values.map(quote).join(', ')}]::text[]` : `'{}'::text[]`;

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

/**
 * `category-roles-cv222.json`: the 20 new leaves. Every mount carries the three legacy sources as `null`; a leaf's frozen
 * `originRules` override individual entries (the bedding leaves set `surface['renoda-fixture'] = 'bottom-centre'`).
 */
export function generateCv222Roles(frozen: Cv222Frozen = cv222Tree()): string {
  const rows: Record<string, unknown> = {};
  for (const c of frozen.categories) {
    if (!c.leaf) continue;
    const mounts = c.leaf.anchors.map((a) => a.toLowerCase());
    rows[c.slug] = {
      role: c.leaf.role,
      carriesItems: c.leaf.carriesItems,
      mounts,
      defaultMount: defaultAnchorOf(c.leaf.anchors).toLowerCase(),
      originRules: Object.fromEntries(
        mounts.map((m) => [
          m,
          {
            ...Object.fromEntries(LEGACY_SOURCES.map((s) => [s, null])),
            ...((c.leaf!.originRules as Record<string, Record<string, string>> | undefined)?.[m] ??
              {}),
          },
        ]),
      ),
    };
  }
  return stableJson(rows);
}

/** `canonical-leaves-cv222.json`: the 20 new leaf slugs, sorted by byte order. */
export function generateCv222Leaves(frozen: Cv222Frozen = cv222Tree()): string {
  return stableJson(
    frozen.categories
      .filter((c) => c.leaf)
      .map((c) => c.slug)
      .sort(byteCompare),
  );
}

/** `catalog-gated-cv222.json`: all 28 new slugs (2 roots, 6 groups, 20 leaves), sorted by byte order. */
export function generateCv222Gated(frozen: Cv222Frozen = cv222Tree()): string {
  return stableJson(frozen.categories.map((c) => c.slug).sort(byteCompare));
}

/* ------------------------------------------------------------------ M2 SQL */

/** M2 body (release W0b). Generated on demand; the migration directory is only committed with the W0b PR. */
export function generateCatalogCv222Tree(frozen: Cv222Frozen = cv222Tree()): string {
  const depths = cv222Depths(frozen);
  const rows = frozen.categories;
  const roots = rows.filter((c) => c.parentSlug === null);
  const groups = rows.filter((c) => c.parentSlug !== null && c.leaf === null);
  const leaves = rows.filter((c) => c.leaf !== null);
  const newRoomTypes = ['HOSPITALITY', 'GYM', 'CLINIC', 'SCHOOL', 'WAREHOUSE'];
  const allSlugs = rows.map((c) => quote(c.slug)).join(', ');
  const leafList = leaves.map((c) => quote(c.slug)).join(', ');
  const groupedParents = [...roots, ...groups].map((c) => quote(c.slug)).join(', ');
  const leafSlugList = leaves.map((c) => quote(c.slug)).join(', ');
  const parentRows = rows.map(
    (c) =>
      `(${quote(c.slug)}, ${c.parentSlug === null ? 'NULL' : quote(c.parentSlug)}, ${depths.get(c.slug)})`,
  );
  const insertRoot = (c: Cv222Category) =>
    `  INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types, status)
  VALUES (gen_random_uuid()::text, NULL, ${quote(c.name)}, ${quote(c.nameEn)}, ${quote(c.slug)}, 0, ${c.sortOrder}, ${roomArray(c.roomTypes)}, 'ACTIVE')
  ON CONFLICT (slug) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  added_categories := added_categories + n;`;
  const insertChild = (c: Cv222Category) =>
    `  INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types, status)
  SELECT gen_random_uuid()::text, p.id, ${quote(c.name)}, ${quote(c.nameEn)}, ${quote(c.slug)}, p.depth + 1, ${c.sortOrder}, ${roomArray(c.roomTypes)}, 'ACTIVE'
  FROM categories p WHERE p.slug = ${quote(c.parentSlug!)}
  ON CONFLICT (slug) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  added_categories := added_categories + n;`;
  const ruleValue = (c: Cv222Category) => {
    const l = c.leaf!;
    return `(${quote(c.slug)}, ${quote(defaultAnchorOf(l.anchors))}::"AnchorType", ${quote(l.defaultFixture)}::"FixtureType", ${anchorArray(l.anchors)}, ${l.carriesItems ? 'true' : 'false'}, ${textArray(l.softHost?.guests ?? [])}, ${l.softHost ? `${l.softHost.seatFraction}::float8` : 'NULL::float8'})`;
  };
  const unused = (alias: string) =>
    `NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM category_fields f WHERE f.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM proxy_mesh_templates t WHERE t.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM modular_systems ms WHERE ms.category_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = ${alias}.id)`;
  const inverse = [
    `--| DELETE FROM category_placement_rules r USING categories c WHERE r.category_id = c.id AND c.slug IN (${leafList}) AND ${unused('c')};`,
    `--| DELETE FROM categories c WHERE c.slug IN (${leafList}) AND ${unused('c')};`,
    `--| DELETE FROM categories c WHERE c.slug IN (${groups.map((g) => quote(g.slug)).join(', ')}) AND ${unused('c')};`,
    `--| DELETE FROM categories c WHERE c.slug IN (${roots.map((r) => quote(r.slug)).join(', ')}) AND ${unused('c')};`,
  ];
  const liveSortChecks = leaves
    .filter((c) => (CV222_PARENT_ROOTS as readonly string[]).includes(c.parentSlug!))
    .map(
      (c) =>
        `  IF EXISTS (SELECT 1 FROM categories s JOIN categories p ON p.id = s.parent_id WHERE p.slug = ${quote(c.parentSlug!)} AND s.sort_order = ${c.sortOrder} AND s.slug <> ${quote(c.slug)}) THEN
    RAISE NOTICE 'catalog_cv222_tree: % has a live sibling with sort order ${c.sortOrder} under ${c.parentSlug} (ordering only)', ${quote(c.slug)};
  END IF;`,
    );
  return `-- Generated by prisma/scripts/genCatalogCv222Tree.ts from frozen catalog-cv222-tree-v1.json. Do not edit.
-- CV2-22 M2 (release W0b): ${roots.length} new roots, ${groups.length} sector groups and ${leaves.length} new leaves (Ticari Mekan, Muzik, detector leaves, CV2-24 bedding leaves)
-- and ${leaves.length} placement rules (default anchor = first allowed anchor, carries_items and soft host from the frozen file).
-- The rows are created ACTIVE; the public tree hides each of them until it holds at least 2 cards (CATALOG_GATED_SLUGS, CATALOG_MIN_VISIBLE),
-- so a thin category is invisible without a status change. Room types sit on the leaves only; roots and groups report the union.
-- 1. Preflight, fail closed: the ${CV222_PARENT_ROOTS.length} existing parent roots exist, are roots and have depth 0; RoomType holds the five new values; a frozen slug is absent or sits
--    under exactly its frozen parent; no frozen root or group has a child outside the frozen set; no frozen leaf has children.
--    A bedding leaf whose sort order collides with a live sibling only raises a NOTICE (ordering only).
-- 2. Insert roots, groups, leaves in that order (ON CONFLICT (slug) DO NOTHING): an existing row is never rewritten.
-- 3. Placement rules ON CONFLICT (category_id) DO NOTHING; an existing rule that differs in any column is kept with a NOTICE.
-- 4. Postcondition: every frozen slug under its frozen parent at its frozen depth (status is not checked), every leaf has a rule, no root or
--    group has one, else the migration fails.
-- Idempotent: a second run changes nothing. No product, field, proxy template, design or room row is touched.
--
-- Prisma migrations are forward-only here. INVERSE (the lines marked --|; an operator runs them in one transaction): the ${leaves.length} rules,
-- then leaves, groups and roots, each only while no product, category field, proxy template, modular system or child references it; a kept category
-- keeps its rule and its ancestors. If CV2-24's catalog_soft_host_v2 is applied, ITS inverse runs first (it names the bedding leaves as
-- guests). Preferred live undo: none (thin = invisible) or status HIDDEN.
${inverse.join('\n')}
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE
  n integer;
  added_categories integer := 0;
  added_rules integer := 0;
  frozen record;
  leaf_id text;
BEGIN
  -- 1. Preflight
  IF (SELECT count(*) FROM categories WHERE slug IN (${CV222_PARENT_ROOTS.map(quote).join(', ')}) AND parent_id IS NULL AND depth = 0) <> ${CV222_PARENT_ROOTS.length} THEN
    RAISE EXCEPTION 'catalog_cv222_tree: a parent root (${CV222_PARENT_ROOTS.join(', ')}) is missing, not a root, or not at depth 0';
  END IF;
  IF (SELECT count(*) FROM unnest(enum_range(NULL::"RoomType")) AS label WHERE label::text IN (${newRoomTypes.map(quote).join(', ')})) <> ${newRoomTypes.length} THEN
    RAISE EXCEPTION 'catalog_cv222_tree: RoomType lacks the five CV2-22 values (release W0a / migration 20261110120000 is not applied)';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ${parentRows.join(',\n      ')}
    ) AS expected(slug, parent_slug, depth)
    JOIN categories c ON c.slug = expected.slug
    LEFT JOIN categories p ON p.id = c.parent_id
    WHERE p.slug IS DISTINCT FROM expected.parent_slug
  ) THEN
    RAISE EXCEPTION 'catalog_cv222_tree: a frozen slug already exists under another parent';
  END IF;
  IF EXISTS (
    SELECT 1 FROM categories c JOIN categories child ON child.parent_id = c.id
    WHERE c.slug IN (${leafSlugList})
       OR (c.slug IN (${groupedParents}) AND child.slug NOT IN (${allSlugs}))
  ) THEN
    RAISE EXCEPTION 'catalog_cv222_tree: a frozen category has children outside the frozen set';
  END IF;
${liveSortChecks.join('\n')}

  -- 2. Categories (roots, then groups, then leaves, each in frozen order)
${roots.map(insertRoot).join('\n')}
${groups.map(insertChild).join('\n')}
${leaves.map(insertChild).join('\n')}

  -- 3. Placement rules
  FOR frozen IN
    SELECT * FROM (VALUES
      ${leaves.map(ruleValue).join(',\n      ')}
    ) AS v(slug, default_anchor, default_fixture, allowed_anchors, carries_items, soft_host_guests, soft_host_seat_fraction)
  LOOP
    SELECT c.id INTO leaf_id FROM categories c WHERE c.slug = frozen.slug;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog_cv222_tree: category % missing for its rule', frozen.slug;
    END IF;
    IF EXISTS (
      SELECT 1 FROM category_placement_rules r
      WHERE r.category_id = leaf_id
        AND (r.default_anchor IS DISTINCT FROM frozen.default_anchor
          OR r.default_fixture IS DISTINCT FROM frozen.default_fixture
          OR r.allowed_anchors IS DISTINCT FROM frozen.allowed_anchors
          OR r.carries_items IS DISTINCT FROM frozen.carries_items
          OR r.soft_host_guests IS DISTINCT FROM frozen.soft_host_guests
          OR r.soft_host_seat_fraction IS DISTINCT FROM frozen.soft_host_seat_fraction
          OR r.accepts_recessed OR r.default_recess_depth IS NOT NULL)
    ) THEN
      RAISE NOTICE 'catalog_cv222_tree: kept the differing existing rule of %', frozen.slug;
    END IF;
    INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, carries_items, soft_host_guests, soft_host_seat_fraction, updated_at)
    VALUES (leaf_id, frozen.default_anchor, frozen.default_fixture, frozen.allowed_anchors, frozen.carries_items, frozen.soft_host_guests, frozen.soft_host_seat_fraction, CURRENT_TIMESTAMP)
    ON CONFLICT (category_id) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    added_rules := added_rules + n;
  END LOOP;

  -- 4. Postcondition
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ${parentRows.join(',\n      ')}
    ) AS expected(slug, parent_slug, depth)
    LEFT JOIN categories c ON c.slug = expected.slug
    LEFT JOIN categories p ON p.id = c.parent_id
    WHERE c.id IS NULL OR p.slug IS DISTINCT FROM expected.parent_slug OR c.depth <> expected.depth
  ) THEN
    RAISE EXCEPTION 'catalog_cv222_tree: postcondition failed (a frozen category is missing, under another parent or at another depth)';
  END IF;
  IF (SELECT count(*) FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug IN (${leafSlugList})) <> ${leaves.length} THEN
    RAISE EXCEPTION 'catalog_cv222_tree: postcondition failed (a placement rule is missing)';
  END IF;
  IF EXISTS (SELECT 1 FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug IN (${groupedParents})) THEN
    RAISE EXCEPTION 'catalog_cv222_tree: postcondition failed (a root or group has a placement rule)';
  END IF;
  RAISE NOTICE 'catalog_cv222_tree: inserted % of ${rows.length} categories and % of ${leaves.length} rules', added_categories, added_rules;
END $$;
`;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  const frozen = cv222Tree();
  writeFileSync(cv222RolesPath, generateCv222Roles(frozen));
  writeFileSync(cv222LeavesPath, generateCv222Leaves(frozen));
  writeFileSync(cv222GatedPath, generateCv222Gated(frozen));
  // The SQL is generated only for the W0b PR (spec 8: the W0a regeneration test asserts the M2/M3 directories absent).
  if (process.argv.includes('--with-sql'))
    writeFileSync(cv222TreeMigrationPath, generateCatalogCv222Tree(frozen));
}

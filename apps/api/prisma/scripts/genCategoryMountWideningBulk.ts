import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import {
  BULK_ROLES_SHA256,
  CategoryRolesSchema,
  type CategoryRoles,
} from '@keyif/catalog-manifest';
import { z } from 'zod';

/**
 * CV2-05f3a: third mount-rule revision (after widening v1 and narrowing v2), the owner-approved bulk widening of
 * klima, dolap, vantilator and vazo-obje. No Prisma, environment or database access. The widened role table is
 * committed (`packages/catalog-manifest/data/category-roles-bulk-r1.json`, produced once by the reviewed Python
 * tool and pinned); this script only DIFFS it against the frozen repository table, freezes the four changed rows
 * as a snapshot and generates the migration. There is deliberately no port of `widen_roles` here.
 */
const dataDir = resolve(__dirname, '../../../../packages/catalog-manifest/data');
export const repositoryRolesPath = resolve(dataDir, 'category-roles.json');
export const bulkRolesPath = resolve(dataDir, 'category-roles-bulk-r1.json');
export const mountWideningBulkSnapshotPath = resolve(
  __dirname,
  '../seed/category-mount-widening-v3.json',
);
export const MOUNT_WIDENING_BULK_MIGRATION = '20261031090000_catalog_mount_widening_bulk';
export const mountWideningBulkMigrationPath = resolve(
  __dirname,
  `../migrations/${MOUNT_WIDENING_BULK_MIGRATION}/migration.sql`,
);
export const toolsWideningPath = resolve(
  __dirname,
  '../../../../tools/catalog-cv2/category-mount-widening.json',
);

/** `category-roles.json`, frozen: pinned by `SEED_IMPORT_PINS.categoryRolesSha256` and the seed report. */
export const REPOSITORY_ROLES_SHA256 =
  '2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9';
/**
 * `tools/catalog-cv2/category-mount-widening.json` (listed in cv2-05f-tools.sha256). A PROVENANCE pin only: it is written into the migration header and
 * asserted by the unit test, but nothing is derived from the file here (the widened rows come from the committed, pinned bulk table).
 */
export const TOOLS_WIDENING_SHA256 =
  '93e323259f00d685dda87fe3aa5addb7e50e5df3348dc8b1e508ba8cd64a3b54';

/** Exactly the four rows the widening may change, with the mounts it may append (in order). */
const TARGETS = [
  { slug: 'klima', added: ['floor'] },
  { slug: 'dolap', added: ['wall'] },
  { slug: 'vantilator', added: ['surface'] },
  { slug: 'vazo-obje', added: ['floor', 'wall'] },
] as const;

type Anchor = 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
const anchor = (mount: string) => mount.toUpperCase() as Anchor;
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const anchors = (values: readonly string[]) =>
  `ARRAY[${values.map(quote).join(', ')}]::"AnchorType"[]`;
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const fail = (detail: string): never => {
  throw new Error(`bulk_roles_diff_unexpected: ${detail}`);
};

export type BulkWideningRow = {
  slug: string;
  defaultAnchor: Anchor;
  /** The full widened allowed set, in the widened table order. */
  allowedAnchors: Anchor[];
  /** The repository (pre-migration) set, the prefix of `allowedAnchors`. */
  preAnchors: Anchor[];
  addedAnchor: Anchor;
  carriesItems: boolean;
};

/**
 * Diffs the committed widened table against the repository table and returns one row per (category, added anchor).
 * Anything other than "the four rows differ, only in `mounts` (repository mounts a prefix, the expected mounts appended)
 * and `originRules` (repository rules kept, one rule per added mount)" is `bulk_roles_diff_unexpected`.
 */
export function bulkRolesDiff(repository: CategoryRoles, bulk: CategoryRoles): BulkWideningRow[] {
  const repoKeys = Object.keys(repository).sort();
  const bulkKeys = Object.keys(bulk).sort();
  if (!isDeepStrictEqual(repoKeys, bulkKeys)) fail('category key sets differ');
  const targetSlugs = new Set<string>(TARGETS.map((target) => target.slug));
  for (const slug of repoKeys) {
    if (!targetSlugs.has(slug) && !isDeepStrictEqual(repository[slug], bulk[slug]))
      fail(`row ${slug} differs but is not a widening target`);
  }
  const rows: BulkWideningRow[] = [];
  for (const { slug, added } of TARGETS) {
    const before = repository[slug];
    const after = bulk[slug];
    if (!before || !after) return fail(`row ${slug} missing`);
    if (
      before.role !== 'object' ||
      after.role !== 'object' ||
      before.defaultMount !== after.defaultMount ||
      before.carriesItems !== after.carriesItems
    )
      fail(`row ${slug} changes role, default or carriesItems`);
    const expectedMounts = [...before.mounts, ...added];
    if (!isDeepStrictEqual(after.mounts, expectedMounts))
      fail(`row ${slug} mounts are not the repository mounts plus ${added.join(',')}`);
    const expectedRuleKeys = [...Object.keys(before.originRules), ...added].sort();
    if (!isDeepStrictEqual(Object.keys(after.originRules).sort(), expectedRuleKeys))
      fail(`row ${slug} originRules keys changed`);
    for (const [mount, rule] of Object.entries(before.originRules)) {
      if (!isDeepStrictEqual(after.originRules[mount as keyof typeof after.originRules], rule))
        fail(`row ${slug} changes the repository origin rule of ${mount}`);
    }
    for (const mount of added) {
      if (!after.originRules[mount]) fail(`row ${slug} has no origin rule for ${mount}`);
    }
    for (const mount of added) {
      rows.push({
        slug,
        defaultAnchor: anchor(after.defaultMount),
        allowedAnchors: after.mounts.map(anchor),
        preAnchors: before.mounts.map(anchor),
        addedAnchor: anchor(mount),
        carriesItems: after.carriesItems ?? false,
      });
    }
  }
  return rows;
}

function readPinned(path: string, pin: string, label: string): CategoryRoles {
  const raw = readFileSync(path);
  if (sha256(raw) !== pin) throw new Error(`${label}_sha_mismatch`);
  return CategoryRolesSchema.parse(JSON.parse(raw.toString('utf8')));
}

/** Both tables, sha-asserted and schema-parsed. */
export function bulkRolesInputs() {
  return {
    repository: readPinned(repositoryRolesPath, REPOSITORY_ROLES_SHA256, 'repository_roles'),
    bulk: readPinned(bulkRolesPath, BULK_ROLES_SHA256, 'bulk_roles'),
  };
}

const SnapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  derivedFrom: z.strictObject({
    categoryRolesSha256: z.literal(REPOSITORY_ROLES_SHA256),
    bulkRolesSha256: z.literal(BULK_ROLES_SHA256),
  }),
  roles: CategoryRolesSchema,
});

/** The four widened rows exactly as in the committed table (snapshot content; written by the CLI below). */
export function mountWideningBulkSnapshotContent() {
  const { repository, bulk } = bulkRolesInputs();
  bulkRolesDiff(repository, bulk);
  return {
    schemaVersion: 1 as const,
    derivedFrom: {
      categoryRolesSha256: REPOSITORY_ROLES_SHA256,
      bulkRolesSha256: BULK_ROLES_SHA256,
    },
    roles: Object.fromEntries(TARGETS.map(({ slug }) => [slug, bulk[slug]!])),
  };
}

/** The five (category, added anchor) rows: re-derived from the two committed tables, and cross-checked against the snapshot. */
export function mountWideningBulkRows(): BulkWideningRow[] {
  const snapshot = SnapshotSchema.parse(
    JSON.parse(readFileSync(mountWideningBulkSnapshotPath, 'utf8')),
  );
  const { repository, bulk } = bulkRolesInputs();
  const rows = bulkRolesDiff(repository, bulk);
  const frozen = Object.keys(snapshot.roles);
  if (
    !isDeepStrictEqual(
      frozen,
      TARGETS.map((t) => t.slug),
    ) ||
    TARGETS.some(({ slug }) => !isDeepStrictEqual(snapshot.roles[slug], bulk[slug]))
  )
    fail('snapshot rows differ from the committed bulk table');
  return rows;
}

export function generateCategoryMountWideningBulk(): string {
  const rows = mountWideningBulkRows();
  const values = rows.map(
    (row) =>
      `(${quote(row.slug)}, ${quote(row.defaultAnchor)}::"AnchorType", ${anchors(row.allowedAnchors)}, ${quote(row.addedAnchor)}::"AnchorType", ${row.carriesItems}, ${anchors(row.preAnchors)})`,
  );
  const preStates = TARGETS.map(({ slug }) => {
    const first = rows.find((row) => row.slug === slug)!;
    return `${slug} allowed ${first.preAnchors.join(',')} default ${first.defaultAnchor}`;
  }).join('; ');
  const inverse = TARGETS.map(({ slug }) => {
    const slugRows = rows.filter((row) => row.slug === slug);
    const first = slugRows[0]!;
    const removed = slugRows.reduce(
      (expr, row) => `array_remove(${expr}, ${quote(row.addedAnchor)}::"AnchorType")`,
      'r.allowed_anchors',
    );
    return `--| UPDATE category_placement_rules r SET allowed_anchors = ${removed}, updated_at = CURRENT_TIMESTAMP
--|   FROM categories c WHERE c.id = r.category_id AND c.slug = ${quote(slug)}
--|     AND r.allowed_anchors @> ${anchors(first.allowedAnchors)} AND r.allowed_anchors <@ ${anchors(first.allowedAnchors)} AND r.default_anchor = ${quote(first.defaultAnchor)}::"AnchorType";`;
  });
  return `-- Generated by prisma/scripts/genCategoryMountWideningBulk.ts from frozen category-mount-widening-v3.json. Do not edit.
-- CV2-05f3a (owner decisions 2026-10-29/30): the bulk ABO anchors need the category-level mounts of the reviewed role table the bulk run was gated with.
--   klima +FLOOR (portable air conditioners), dolap +WALL (wall-mounted storage), vantilator +SURFACE (table and industrial fans),
--   vazo-obje +FLOOR +WALL (ladders on the floor, signs on the wall). Source cards: tools/catalog-cv2/category-mount-widening.json.
-- Pins: repository role table category-roles.json sha256 ${REPOSITORY_ROLES_SHA256} (frozen, NOT edited),
--   widened table category-roles-bulk-r1.json sha256 ${BULK_ROLES_SHA256}, widening tool file sha256 ${TOOLS_WIDENING_SHA256}.
-- Append only: an existing rule keeps its default, fixture, carries/recess flags and any extra anchor an admin added; a rule that already has the anchor is
-- not touched (not even updated_at); a missing rule is inserted with the full widened set. Data only, no schema change, no product row touched.
-- This body is ONE DO block, i.e. one statement: PostgreSQL executes it atomically, an exception inside it rolls back every row it changed.
--
-- Prisma migrations are forward-only here. INVERSE (the lines marked --|; an operator runs them in ONE transaction, only if the owner reverses the decision).
-- Each statement removes the added anchors only while the rule still equals the post-migration value exactly (set compare, unchanged default).
-- SCOPE: the inverse restores the pre-migration rule only for a slug whose BEFORE F2c fingerprint line (before.txt of the rehearsal, kept as the evidence)
-- showed exactly the spec 3.5 pre-state: ${preStates}.
-- For any other slug SKIP its statement: that rule held something else before this migration (an admin edit, or the anchor already present) and removing
-- anchors would not restore it.
${inverse.join('\n')}
DO $$
DECLARE
  frozen record;
  leaf_id text;
  current_rule record;
  was_inserted boolean;
  appended integer := 0;
  inserted integer := 0;
  noticed text[] := ARRAY[]::text[];
BEGIN
  FOR frozen IN
    SELECT * FROM (VALUES
      ${values.join(',\n      ')}
    ) AS v(slug, default_anchor, allowed_anchors, added_anchor, carries_items, pre_anchors)
  LOOP
    SELECT c.id INTO leaf_id FROM categories c
    WHERE c.slug = frozen.slug AND NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = c.id);
    IF NOT FOUND THEN
      RAISE NOTICE 'catalog_mount_widening_bulk: skipped missing or non-leaf category %', frozen.slug;
      CONTINUE;
    END IF;
    SELECT r.default_anchor, r.allowed_anchors INTO current_rule FROM category_placement_rules r WHERE r.category_id = leaf_id;
    IF FOUND AND NOT (frozen.slug = ANY(noticed)) AND (
      current_rule.default_anchor <> frozen.default_anchor
      OR NOT (frozen.pre_anchors <@ coalesce(current_rule.allowed_anchors, ARRAY[]::"AnchorType"[]))
      OR NOT (coalesce(current_rule.allowed_anchors, ARRAY[]::"AnchorType"[]) <@ frozen.allowed_anchors)
    ) THEN
      noticed := array_append(noticed, frozen.slug);
      RAISE NOTICE 'catalog_mount_widening_bulk: kept the differing admin rule of % (allowed %, default %)', frozen.slug, current_rule.allowed_anchors, current_rule.default_anchor;
    END IF;
    was_inserted := NULL;
    INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, carries_items, updated_at)
    VALUES (leaf_id, frozen.default_anchor, 'NONE'::"FixtureType", frozen.allowed_anchors, frozen.carries_items, CURRENT_TIMESTAMP)
    ON CONFLICT (category_id) DO UPDATE
      SET allowed_anchors = array_append(category_placement_rules.allowed_anchors, frozen.added_anchor),
          updated_at = CURRENT_TIMESTAMP
      WHERE NOT (frozen.added_anchor = ANY(category_placement_rules.allowed_anchors))
    RETURNING (xmax = 0) INTO was_inserted;
    IF was_inserted IS TRUE THEN
      inserted := inserted + 1;
    ELSIF was_inserted IS FALSE THEN
      appended := appended + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'catalog_mount_widening_bulk: % anchor(s) appended, % rule(s) inserted', appended, inserted;
END $$;
`;
}

/**
 * `tsx prisma/scripts/genCategoryMountWideningBulk.ts --snapshot` writes the snapshot (then run prettier on it);
 * `... --migration` writes the migration from the committed snapshot. They are separate steps so regenerating the SQL never rewrites the frozen snapshot.
 */
if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  if (process.argv.includes('--snapshot'))
    writeFileSync(
      mountWideningBulkSnapshotPath,
      `${JSON.stringify(mountWideningBulkSnapshotContent(), null, 2)}\n`,
    );
  if (process.argv.includes('--migration'))
    writeFileSync(mountWideningBulkMigrationPath, generateCategoryMountWideningBulk());
}

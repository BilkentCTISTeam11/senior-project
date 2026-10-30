import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  BULK_ROLES_SHA256,
  CategoryRolesSchema,
  expectedLiveRules,
  LIVE_RULE_NARROWINGS,
  type CategoryRoles,
} from '@keyif/catalog-manifest';
import {
  bulkRolesDiff,
  bulkRolesInputs,
  bulkRolesPath,
  generateCategoryMountWideningBulk,
  mountWideningBulkMigrationPath,
  mountWideningBulkRows,
  mountWideningBulkSnapshotPath,
  repositoryRolesPath,
  REPOSITORY_ROLES_SHA256,
  toolsWideningPath,
  TOOLS_WIDENING_SHA256,
} from '../scripts/genCategoryMountWideningBulk';

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const here = (...parts: string[]) => resolve(__dirname, ...parts);
const fileSha = (path: string) => sha256(readFileSync(path));
const clone = <T>(value: T): T => structuredClone(value);
type Edit = (bulk: CategoryRoles) => void;
const tampered = (edit: Edit): (() => unknown) => {
  const { repository, bulk } = bulkRolesInputs();
  const copy = clone(bulk);
  edit(copy);
  return () => bulkRolesDiff(repository, copy);
};

describe('CV2-05f3a bulk mount widening (no database)', () => {
  it('pins both role tables and diffs to exactly the four widened rows', () => {
    expect(fileSha(bulkRolesPath)).toBe(BULK_ROLES_SHA256);
    expect(BULK_ROLES_SHA256).toBe(
      '4adf8758c9bf4598471f80da20c5c4302bb80523ccaacd55f13a14964149bb54',
    );
    expect(fileSha(repositoryRolesPath)).toBe(REPOSITORY_ROLES_SHA256);
    expect(REPOSITORY_ROLES_SHA256).toBe(
      '2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9',
    );
    expect(fileSha(toolsWideningPath)).toBe(TOOLS_WIDENING_SHA256);
    expect(mountWideningBulkRows()).toEqual([
      row('klima', 'WALL', ['WALL', 'FLOOR'], ['WALL'], 'FLOOR', false),
      row('dolap', 'FLOOR', ['FLOOR', 'WALL'], ['FLOOR'], 'WALL', true),
      row('vantilator', 'FLOOR', ['FLOOR', 'SURFACE'], ['FLOOR'], 'SURFACE', false),
      row('vazo-obje', 'SURFACE', ['SURFACE', 'FLOOR', 'WALL'], ['SURFACE'], 'FLOOR', false),
      row('vazo-obje', 'SURFACE', ['SURFACE', 'FLOOR', 'WALL'], ['SURFACE'], 'WALL', false),
    ]);
  });

  it('every other row of the 97 is deep-equal between the two tables', () => {
    const { repository, bulk } = bulkRolesInputs();
    expect(Object.keys(repository)).toHaveLength(97);
    const differing = Object.keys(repository).filter(
      (slug) => !isDeepStrictEqual(repository[slug], bulk[slug]),
    );
    expect(differing.sort()).toEqual(['dolap', 'klima', 'vantilator', 'vazo-obje']);
    for (const slug of differing) {
      const { mounts, originRules, ...rest } = repository[slug]!;
      const { mounts: m2, originRules: o2, ...rest2 } = bulk[slug]!;
      expect(rest2).toEqual(rest);
      expect(m2.slice(0, mounts.length)).toEqual(mounts);
      expect(m2.length).toBeGreaterThan(mounts.length);
      for (const [mount, rule] of Object.entries(originRules))
        expect(o2[mount as keyof typeof o2]).toEqual(rule);
    }
  });

  const TAMPER: [string, Edit][] = [
    ['a fifth row differs', (b) => void (b['sehpa']!.carriesItems = !b['sehpa']!.carriesItems)],
    ['a row is added', (b) => void (b['yeni-kategori'] = clone(b['sehpa']!))],
    ['a row is removed', (b) => void delete b['sehpa']],
    ['a changed default', (b) => void (b['klima']!.defaultMount = 'floor')],
    ['a changed carriesItems', (b) => void (b['dolap']!.carriesItems = false)],
    ['a changed role', (b) => void (b['klima']!.role = 'opening')],
    ['a reordered repository prefix', (b) => void (b['dolap']!.mounts = ['wall', 'floor'])],
    ['an unexpected added mount', (b) => void b['klima']!.mounts.push('ceiling')],
    ['a missing added mount', (b) => void (b['vazo-obje']!.mounts = ['surface', 'floor'])],
    [
      'a changed repository origin rule',
      (b) => void (b['klima']!.originRules.wall!.abo = 'bottom-centre'),
    ],
    ['a dropped added origin rule', (b) => void delete b['vantilator']!.originRules.surface],
  ];
  it.each(TAMPER)('refuses %s with bulk_roles_diff_unexpected', (_label, edit) => {
    expect(tampered(edit)).toThrow(/^bulk_roles_diff_unexpected/);
  });

  it('refuses a widening that does not change a target row', () => {
    const { repository } = bulkRolesInputs();
    expect(() => bulkRolesDiff(repository, repository)).toThrow(/^bulk_roles_diff_unexpected/);
  });

  it('freezes the four committed rows as the snapshot', () => {
    const snapshot = JSON.parse(readFileSync(mountWideningBulkSnapshotPath, 'utf8'));
    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.derivedFrom).toEqual({
      categoryRolesSha256: REPOSITORY_ROLES_SHA256,
      bulkRolesSha256: BULK_ROLES_SHA256,
    });
    const { bulk } = bulkRolesInputs();
    const roles = CategoryRolesSchema.parse(snapshot.roles);
    expect(Object.keys(roles)).toEqual(['klima', 'dolap', 'vantilator', 'vazo-obje']);
    for (const slug of Object.keys(roles)) expect(roles[slug]).toEqual(bulk[slug]);
  });

  it('regenerates the committed migration byte for byte, with five VALUES rows', () => {
    const sql = generateCategoryMountWideningBulk();
    expect(sql).toBe(readFileSync(mountWideningBulkMigrationPath, 'utf8'));
    expect(sql.match(/^ {6}\('/gm)).toHaveLength(5);
    expect(sql).toContain(
      "RAISE NOTICE 'catalog_mount_widening_bulk: skipped missing or non-leaf category %'",
    );
    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = c.id)',
    );
    expect(sql).toContain(
      "RAISE NOTICE 'catalog_mount_widening_bulk: % anchor(s) appended, % rule(s) inserted'",
    );
    expect(sql).toContain('kept the differing admin rule of %');
    expect(sql.match(/^DO \$\$$/gm)).toHaveLength(1);
  });

  it('only appends the added anchor on conflict (no default, fixture, carries or recess change, nothing destructive)', () => {
    const sql = generateCategoryMountWideningBulk();
    const conflict = sql.split('ON CONFLICT (category_id) DO UPDATE')[1]!.split('RETURNING')[0]!;
    expect(conflict.trim()).toBe(
      `SET allowed_anchors = array_append(category_placement_rules.allowed_anchors, frozen.added_anchor),
          updated_at = CURRENT_TIMESTAMP
      WHERE NOT (frozen.added_anchor = ANY(category_placement_rules.allowed_anchors))`,
    );
    for (const field of [
      'default_anchor',
      'default_fixture',
      'carries_items',
      'accepts_recessed',
      'default_recess_depth',
    ])
      expect(conflict).not.toContain(field);
    // Executable body: no data-destroying statement (the header's --| inverse lines are comments).
    const body = sql
      .split('\n')
      .filter((line) => !line.startsWith('--'))
      .join('\n');
    expect(body).not.toMatch(/\b(?:DELETE|DROP|ALTER|TRUNCATE)\b/);
    expect(body).not.toMatch(/\bUPDATE\s+(?:category_placement_rules|products|categories)\b/);
  });

  it('documents a guarded inverse per category, one transaction, set-compared against the widened value', () => {
    const inverse = generateCategoryMountWideningBulk()
      .split('\n')
      .filter((line) => line.startsWith('--| '))
      .map((line) => line.slice(4))
      .join('\n');
    expect(inverse.match(/^UPDATE category_placement_rules r SET/gm)).toHaveLength(4);
    expect(inverse.match(/r\.allowed_anchors @> /g)).toHaveLength(4);
    expect(inverse.match(/r\.allowed_anchors <@ /g)).toHaveLength(4);
    expect(inverse.match(/r\.default_anchor = /g)).toHaveLength(4);
    expect(inverse).toContain(
      `array_remove(array_remove(r.allowed_anchors, 'FLOOR'::"AnchorType"), 'WALL'::"AnchorType")`,
    );
    expect(inverse).not.toMatch(/\b(?:DELETE|DROP|ALTER|TRUNCATE|INSERT)\b/);
  });

  it('the pure post-05f3a rule table (spec 7.0) is the widened table with the CV2-12a narrowings of the frozen v2 snapshot', () => {
    const narrowing = JSON.parse(
      readFileSync(here('category-mount-narrowing-v2.json'), 'utf8'),
    ) as { rules: { slug: string; to: { allowed: string[]; default: string } }[] };
    expect(Object.keys(LIVE_RULE_NARROWINGS).sort()).toEqual(
      narrowing.rules.map((r) => r.slug).sort(),
    );
    for (const rule of narrowing.rules)
      expect(LIVE_RULE_NARROWINGS[rule.slug], rule.slug).toEqual({
        allowed: rule.to.allowed,
        default: rule.to.default,
      });
    const { bulk } = bulkRolesInputs();
    const live = expectedLiveRules(bulk);
    for (const row of mountWideningBulkRows())
      expect([...live.get(row.slug)!.allowed], row.slug).toEqual(row.allowedAnchors);
  });

  it('leaves every historical snapshot and migration byte-unchanged and the seed pins untouched', () => {
    const pinned: Record<string, string> = {
      'category-placement-v1.json':
        '2e70f144925cf2bc066e78ca9190953e281ed820d92b1f6791c539eeaec01bf0',
      'category-support-v1.json':
        'a7d5c2f63830c99a317cb6a8534e7d75b58f623e24930b9401bc7b4314f0541c',
      'category-mount-widening-v1.json':
        'cc5ec6a4bdf76c98339735dcbf8e2f2f708fa40a229b9fab77c6831eda7e545f',
      'category-mount-narrowing-v2.json':
        'adfcfecb74d3abe63c7da839bd12eed6b867e5a75228e3e08287e375dc7a476a',
    };
    for (const [name, digest] of Object.entries(pinned))
      expect(fileSha(here(name)), name).toBe(digest);
    const migrations: Record<string, string> = {
      '20261024100000_catalog_placement_rules':
        'a0faca5959dfdddce7ac15993d0e9429d429878cb59ae1eee314a89cb7aa99af',
      '20261025190000_catalog_support_capability':
        '5c0208b0b69e373da833281a0ae901d8c1017c6fcdfa8a3600aa02be2b2b4b67',
      '20261027200000_catalog_mount_widening':
        'aac9e272af965e4922cf4cef32615153bab68512501e2dde90315a69d0e796a4',
      '20261028150000_catalog_mount_narrowing':
        '778ace7204d14319ca3838f6b39f276e4290241bdc01ce2aff8e8e30b3468322',
    };
    for (const [name, digest] of Object.entries(migrations))
      expect(fileSha(here('../migrations', name, 'migration.sql')), name).toBe(digest);
    expect(fileSha(repositoryRolesPath)).toBe(
      '2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9',
    );
  });
});

function row(
  slug: string,
  defaultAnchor: string,
  allowedAnchors: string[],
  preAnchors: string[],
  addedAnchor: string,
  carriesItems: boolean,
) {
  return { slug, defaultAnchor, allowedAnchors, preAnchors, addedAnchor, carriesItems };
}

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CARSAF_MIGRATION,
  carsafFrozen,
  carsafMigrationPath,
  carsafPath,
  carsafSoftHostTo,
  cv224GatedPath,
  cv224LeavesPath,
  cv224RolesPath,
  generateCatalogCarsaf,
  generateCv224Gated,
  generateCv224Leaves,
  generateCv224Roles,
} from '../scripts/genCatalogCarsaf';
import { SOFT_HOST_V2_MIGRATION, softHostRulesV2To } from '../scripts/genCategorySoftHostV2';
import { cv222Tree } from '../scripts/genCatalogCv222Tree';

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const sql = () => readFileSync(carsafMigrationPath, 'utf8');
const code = () => sql().replace(/^--.*$/gm, '');
const BEDDING = ['yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye'];
const sheetParams = JSON.parse(readFileSync(resolve(__dirname, '../../../../tools/catalog-cv216/blender/params-24i.json'), 'utf8')) as {
  colourways: string[];
  builtForMattressM: number;
  supportMarginM: number;
  sheetOffsetM: number;
  sheetThickM: number;
  leaf: string;
  titleTr: string;
};

describe('CV2-24 4i0 carsaf leaf migration (pure, no database)', () => {
  it('regenerates the committed SQL byte for byte from its frozen file', () => {
    expect(generateCatalogCarsaf()).toBe(sql());
  });
  it('leaves CV2-22 and soft-host v1/v2 byte-identical (sha256 pins)', () => {
    expect(sha(resolve(__dirname, 'category-soft-host-v2.json'))).toBe('9b904ede64cf2c809286f75b8d34aae48988b7603500cb35ca4f6636e272e1b7');
    expect(sha(resolve(__dirname, '../migrations', SOFT_HOST_V2_MIGRATION, 'migration.sql'))).toBe('529f84671ee365a3db6b952309a2d583e4d208644252f05b44cfcdde378f4376');
    expect(sha(resolve(__dirname, '../scripts/genCategorySoftHostV2.ts'))).toBe('f7d42b1d2a1d6ceb5c196252eb18ab8200e173b5b2572edbbb6314216ea42827');
    expect(sha(resolve(__dirname, 'catalog-cv222-tree-v1.json'))).toBe('bbeffbe2e34a769d5798b2cb44f8c0db60766f29ce61bc016fba55a2fdc906a2');
    expect(sha(resolve(__dirname, '../migrations/20261110120100_catalog_cv222_tree/migration.sql'))).toBe('3d1bcbd1d638bec971cb8eb10c6b8fcd3ccfe15477fc8c02aed91dc751c385c8');
  });
  it('sorts after the soft-host v2 migration and every CV2-22 migration, and the directory name is the frozen one', () => {
    const names = readdirSync(resolve(__dirname, '../migrations'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    expect(CARSAF_MIGRATION).toBe('20261119120000_catalog_carsaf_leaf');
    const at = names.indexOf(CARSAF_MIGRATION);
    expect(at).toBeGreaterThan(names.indexOf(SOFT_HOST_V2_MIGRATION));
    expect(at).toBeGreaterThan(names.indexOf('20261110120200_catalog_cv222_widening'));
    expect(names.indexOf(SOFT_HOST_V2_MIGRATION)).toBeGreaterThanOrEqual(0);
  });
  it('has the guard SQL: lock timeout, create-only inserts, equals-from UPDATE only, no other DDL/DML', () => {
    const c = code();
    expect(c).toContain("SET LOCAL lock_timeout = '10s';");
    expect(c).toContain('r.soft_host_guests = frozen.from_guests AND r.soft_host_seat_fraction IS NOT DISTINCT FROM frozen.from_fraction');
    expect(c.match(/\bUPDATE category_placement_rules\b/g)).toHaveLength(1);
    expect(c.match(/\bINSERT INTO categories\b/g)).toHaveLength(1);
    expect(c.match(/\bINSERT INTO category_placement_rules\b/g)).toHaveLength(1);
    expect(c.match(/ON CONFLICT \((?:slug|category_id)\) DO NOTHING;/g)).toHaveLength(2);
    expect(c).not.toMatch(/\b(?:DELETE|TRUNCATE|ALTER|DROP|CREATE)\b|\bproducts\b|asset|catalog_source/);
  });
  it('creates the category HIDDEN, SURFACE only, with no soft host of its own', () => {
    const c = code();
    expect(c).toContain("'Çarşaf', 'Fitted Sheets', 'carsaf', p.depth + 1, 14, ARRAY['BEDROOM', 'KIDS', 'HOSPITALITY']::\"RoomType\"[], 'HIDDEN'::\"CategoryStatus\"");
    expect(c).toContain("VALUES (leaf_id, 'SURFACE'::\"AnchorType\", 'NONE'::\"FixtureType\", ARRAY['SURFACE']::\"AnchorType\"[], false, '{}'::text[], NULL::float8, CURRENT_TIMESTAMP)");
  });
  it('fails closed: preflight strings for a missing parent, a missing host leaf, a missing rule row and a misplaced carsaf', () => {
    const c = code();
    expect(c).toContain("RAISE EXCEPTION 'catalog_carsaf: parent root dekorasyon missing';");
    expect(c).toContain("RAISE EXCEPTION 'catalog_carsaf: host leaf % missing', frozen.slug;");
    expect(c).toContain("RAISE EXCEPTION 'catalog_carsaf: host % has no placement rule', frozen.slug;");
    expect(c).toContain("RAISE EXCEPTION 'catalog_carsaf: carsaf exists under another parent or has children';");
    expect(c).toContain("RAISE EXCEPTION 'catalog_carsaf: postcondition failed (the category, its parent or its rule is missing)';");
    expect(c).toContain("RAISE NOTICE 'catalog_carsaf: % already', frozen.slug;");
    expect(c).toContain("RAISE NOTICE 'catalog_carsaf: rule for % was edited since the frozen pre state, kept', frozen.slug;");
    expect(c).toContain('ELSE\n      kept := kept + 1;');
  });
  it('has one inverse line per host (guarded by the post value) and the two guarded deletes', () => {
    const inv = sql().split('\n').filter((l) => l.startsWith('--| '));
    expect(inv).toHaveLength(4);
    for (const l of inv.slice(0, 2)) expect(l).toMatch(/AND r\.soft_host_guests = ARRAY\[.*, 'carsaf'\]::text\[\] AND r\.soft_host_seat_fraction = 0\.45::float8;$/);
    expect(inv[2]).toContain("DELETE FROM category_placement_rules r USING categories c WHERE r.category_id = c.id AND c.slug = 'carsaf' AND NOT EXISTS (SELECT 1 FROM products p");
    expect(inv[3]).toContain("DELETE FROM categories c WHERE c.slug = 'carsaf' AND NOT EXISTS (SELECT 1 FROM products p");
  });
});

describe('CV2-24 4j carsaf overlay data (roles row, canonical leaf, public gate list)', () => {
  it('regenerates the three @keyif/catalog-manifest overlay files byte for byte from the frozen file', () => {
    expect(readFileSync(cv224RolesPath, 'utf8')).toBe(generateCv224Roles());
    expect(readFileSync(cv224LeavesPath, 'utf8')).toBe(generateCv224Leaves());
    expect(readFileSync(cv224GatedPath, 'utf8')).toBe(generateCv224Gated());
  });
  it('leaves the CV2-22 overlay files byte-identical (their own sha pins)', () => {
    const dir = resolve(__dirname, '../../../../packages/catalog-manifest/data');
    expect(sha(resolve(dir, 'category-roles-cv222.json'))).toBe('6586cad04cec3d00a6a6acbe7e92eac5262b130e91ac1a6ea6299df3e615ee31');
    expect(sha(resolve(dir, 'canonical-leaves-cv222.json'))).toBe('ef82f8ee20c0919250879bd736258af95c09b7e0204b1f2e343a4cf5e8731c70');
    expect(sha(resolve(dir, 'catalog-gated-cv222.json'))).toBe('8a816041a71484a69ae14efca680d9e319645e7418c3acde1c761e55df5f0429');
  });
});

describe('CV2-24 4i0 frozen file', () => {
  const frozen = carsafFrozen();
  const cv222 = cv222Tree().categories;
  const yorgan = cv222.find((c) => c.slug === 'yorgan-nevresim')!;
  it('is the fitted-sheet leaf: Çarşaf, slug carsaf, under dekorasyon, sort 14 (10-13 are taken), HIDDEN', () => {
    const c = frozen.category;
    expect([c.slug, c.name, c.parentSlug, c.sortOrder, c.status]).toEqual(['carsaf', 'Çarşaf', 'dekorasyon', 14, 'HIDDEN']);
    expect(sheetParams.leaf).toBe(c.slug);
    expect(sheetParams.titleTr).toBe(c.name);
    const taken = cv222.filter((x) => x.parentSlug === 'dekorasyon').map((x) => x.sortOrder);
    expect(taken).not.toContain(c.sortOrder);
  });
  it('has the leaf rule of the other bedding leaves (SURFACE only, carries false, no soft host, bottom-centre origin) and their room types', () => {
    expect(frozen.category.leaf).toEqual(yorgan.leaf);
    expect(frozen.category.roomTypes).toEqual(yorgan.roomTypes);
  });
  it('widens exactly yatak and cocuk-karyolasi: from = the v2 `to` row, to = from + carsaf, fractions unchanged', () => {
    const v2 = softHostRulesV2To();
    expect(Object.keys(frozen.softHosts).sort()).toEqual(['cocuk-karyolasi', 'yatak']);
    for (const [slug, h] of Object.entries(frozen.softHosts)) {
      expect(h.from).toEqual(v2[slug]);
      expect(h.to.guests).toEqual(['kirlent', ...BEDDING, 'carsaf']);
      expect(h.to.seatFraction).toBe(v2[slug]!.seatFraction);
      expect(h.to.guests.length).toBeLessThanOrEqual(8);
    }
    expect(carsafSoftHostTo()).toEqual({ yatak: frozen.softHosts.yatak!.to, 'cocuk-karyolasi': frozen.softHosts['cocuk-karyolasi']!.to });
  });
  it('the slot kinds follow D22: pillow (yastik, kirlent), sheet, top (duvet, bedspread: exclusive), throw (battaniye)', () => {
    expect(frozen.slotKinds).toEqual({ yastik: 'pillow', kirlent: 'pillow', carsaf: 'sheet', 'yorgan-nevresim': 'top', 'yatak-ortusu': 'top', battaniye: 'throw' });
    expect(frozen.guestRules.carsaf!.slotKind).toBe('sheet');
  });
  it('the sheet guest rules equal the generator params (params-24i.json): colourways, skin, support margin, built-for mattress', () => {
    const g = frozen.guestRules.carsaf!;
    expect(g.colourways).toEqual(sheetParams.colourways);
    expect(g.colourways).toHaveLength(8);
    expect(g.skinM).toBeCloseTo(sheetParams.sheetOffsetM + sheetParams.sheetThickM, 9);
    expect(g.supportMarginM).toEqual({ w: sheetParams.supportMarginM, l: sheetParams.supportMarginM });
    expect(g.builtForMattressM).toBe(sheetParams.builtForMattressM);
    expect([g.layer, g.lift, g.headOffsetM, g.drape.side, g.drape.foot]).toEqual([0, false, 0, 0, 0]);
  });
  it('rejects malformed frozen files', () => {
    const ok = structuredClone(frozen);
    const bad = (mutate: (f: typeof ok) => void) => {
      const c = structuredClone(ok);
      mutate(c);
      return () => carsafFrozen(c);
    };
    expect(bad((f) => (f.softHosts.yatak!.to.guests = ['kirlent', 'carsaf']))).toThrow('to_not_from_plus_guest');
    expect(bad((f) => (f.softHosts.yatak!.from.seatFraction = 0.4))).toThrow('from_not_v2');
    expect(bad((f) => (f.softHosts.yatak!.from.guests = ['kirlent']))).toThrow('from_not_v2');
    expect(bad((f) => (f.softHosts.kanepe = structuredClone(f.softHosts.yatak!)))).toThrow('from_not_v2');
    expect(bad((f) => (f.softHosts.yatak!.to.guests = ['kirlent', ...BEDDING, 'carsaf', 'carsaf']))).toThrow();
    expect(bad((f) => (f.category.leaf.anchors = ['FLOOR']))).toThrow('anchor_not_surface');
    expect(bad((f) => (f.guestRules.carsaf!.slotKind = 'top'))).toThrow('slot_kind_mismatch');
    expect(bad((f) => (f.softHosts = {}))).toThrow('no_hosts');
    expect(() => carsafFrozen({ ...ok, schemaVersion: 2 })).toThrow();
    expect(() => carsafFrozen({ ...ok, extra: true })).toThrow();
  });
  it('the frozen file path is the committed one', () => {
    expect(carsafPath.endsWith('catalog-cv224-carsaf-v1.json')).toBe(true);
  });
});

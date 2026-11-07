import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BULK_ROLES_SHA256 } from './a09-additions';
import {
  CV216_BASE_PINS,
  CV216_GATED_SLUGS,
  CV216_MIN_VISIBLE,
  CV216_OVERLAY_PINS,
  CV216_ROOT_SLUGS,
  cv216Defaults,
  cv216FixtureTypeOverrides,
  cv216Sources,
  mergedCanonicalLeaves,
  mergedRoles,
} from './cv216-overlays';
import * as cv216Data from './cv216-data';
import { sha256, stableJson } from './identity';
import { BULK_ROLES_BYTES, SEED_DATA } from './seed-data';
import { FIXTURE_TYPES, SEED_IMPORT_PINS, SeedImportDefaultsSchema } from './seed-import';

const file = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const json = <T>(name: string) => JSON.parse(file(name)) as T;

/** The values these pins had before CV2-16a; the overlays must never move them. */
const PINNED_BEFORE_CV216 = {
  categoryRolesSha256: '2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9',
  categoryRolesStableSha256: '1972e8eafcfe00bcf485d264de3f998cb65dfb032161732161237a92336b6ca7',
  canonicalLeavesSha256: '4ff6a88e6b0604266650a49e953209ffabb488ef1dac58cba7b0473e1dbbcf6c',
  defaultsSha256: 'e0b074d6e5a1bd67bb0522a773cb920f0c657c086ba4a2bdd26a118dc3ba591c',
  bulkRolesSha256: '4adf8758c9bf4598471f80da20c5c4302bb80523ccaacd55f13a14964149bb54',
};

describe('CV2-16a overlays (spec §5)', () => {
  it('leaves SEED_IMPORT_PINS and BULK_ROLES_SHA256 unchanged, and the pinned files still match them', () => {
    expect(SEED_IMPORT_PINS.categoryRolesSha256).toBe(PINNED_BEFORE_CV216.categoryRolesSha256);
    expect(SEED_IMPORT_PINS.categoryRolesStableSha256).toBe(
      PINNED_BEFORE_CV216.categoryRolesStableSha256,
    );
    expect(SEED_IMPORT_PINS.canonicalLeavesSha256).toBe(PINNED_BEFORE_CV216.canonicalLeavesSha256);
    expect(SEED_IMPORT_PINS.defaultsSha256).toBe(PINNED_BEFORE_CV216.defaultsSha256);
    expect(BULK_ROLES_SHA256).toBe(PINNED_BEFORE_CV216.bulkRolesSha256);
    expect(sha256(file('data/category-roles.json'))).toBe(SEED_IMPORT_PINS.categoryRolesSha256);
    expect(sha256(file('data/canonical-leaves.json'))).toBe(SEED_IMPORT_PINS.canonicalLeavesSha256);
    expect(sha256(file('data/seed-import-defaults.json'))).toBe(SEED_IMPORT_PINS.defaultsSha256);
    expect(sha256(file('data/category-roles-bulk-r1.json'))).toBe(BULK_ROLES_SHA256);
  });

  it('the embedded base copies are the pinned files byte for byte, under the same pins', () => {
    expect(cv216Data.CV216_BASE_ROLES_BYTES).toBe(SEED_DATA.categoryRoles);
    expect(cv216Data.CV216_BASE_CANONICAL_LEAVES_BYTES).toBe(SEED_DATA.canonicalLeaves);
    expect(cv216Data.CV216_BASE_DEFAULTS_BYTES).toBe(SEED_DATA.seedImportDefaults);
    expect(cv216Data.CV216_BASE_BULK_ROLES_BYTES).toBe(BULK_ROLES_BYTES);
    expect(CV216_BASE_PINS).toEqual({
      categoryRolesSha256: SEED_IMPORT_PINS.categoryRolesSha256,
      canonicalLeavesSha256: SEED_IMPORT_PINS.canonicalLeavesSha256,
      defaultsSha256: SEED_IMPORT_PINS.defaultsSha256,
      bulkRolesSha256: BULK_ROLES_SHA256,
    });
  });

  it('overlay shas match the files and the embedded bytes; every overlay file is canonical JSON', () => {
    const files = {
      categoryRolesSha256: ['data/category-roles-cv216.json', cv216Data.CV216_ROLES_BYTES],
      canonicalLeavesSha256: [
        'data/canonical-leaves-cv216.json',
        cv216Data.CV216_CANONICAL_LEAVES_BYTES,
      ],
      defaultsSha256: ['data/seed-import-defaults-cv216.json', cv216Data.CV216_DEFAULTS_BYTES],
      sourcesSha256: ['data/sources-cv216.json', cv216Data.CV216_SOURCES_BYTES],
    } as const;
    for (const [pin, [name, embedded]] of Object.entries(files)) {
      const bytes = file(name);
      expect(embedded, name).toBe(bytes);
      expect(sha256(bytes), name).toBe(CV216_OVERLAY_PINS[pin as keyof typeof CV216_OVERLAY_PINS]);
      expect(stableJson(JSON.parse(bytes)), name).toBe(bytes);
    }
  });

  it.each(['repository', 'bulk-r1'] as const)(
    'mergedRoles(%s): every pinned slug deep-equals its pinned row; the overlay adds exactly the 14 new leaves',
    (base) => {
      const pinned = json<Record<string, unknown>>(
        base === 'repository' ? 'data/category-roles.json' : 'data/category-roles-bulk-r1.json',
      );
      const merged = mergedRoles(base);
      for (const slug of Object.keys(pinned)) expect(merged[slug], slug).toEqual(pinned[slug]);
      const added = Object.keys(merged).filter((slug) => !Object.hasOwn(pinned, slug));
      expect(added.sort()).toEqual(json<string[]>('data/canonical-leaves-cv216.json'));
      expect(Object.keys(merged)).toHaveLength(Object.keys(pinned).length + 14);
      // A copy: callers cannot mutate the cached tables.
      (merged.kanepe as { mounts: string[] }).mounts.push('wall');
      expect(mergedRoles(base).kanepe).toEqual(pinned.kanepe);
    },
  );

  it('the overlay never redefines a pinned slug of either base', () => {
    const overlay = json<Record<string, unknown>>('data/category-roles-cv216.json');
    for (const name of ['data/category-roles.json', 'data/category-roles-bulk-r1.json']) {
      const pinned = json<Record<string, unknown>>(name);
      for (const slug of Object.keys(overlay))
        expect(Object.hasOwn(pinned, slug), slug).toBe(false);
    }
    expect(() => mergedRoles('other' as 'repository')).toThrow('cv216_unknown_base');
  });

  it('overlay roles: materials have no origin rules; objects carry every mount with the three legacy sources null', () => {
    const overlay = json<
      Record<
        string,
        {
          role: string;
          mounts: string[];
          defaultMount: string;
          originRules: Record<string, unknown>;
        }
      >
    >('data/category-roles-cv216.json');
    for (const [slug, row] of Object.entries(overlay)) {
      expect(row.mounts, slug).toContain(row.defaultMount);
      if (row.role === 'material') expect(row.originRules, slug).toEqual({});
      else {
        expect(row.role, slug).toBe('object');
        expect(Object.keys(row.originRules).sort(), slug).toEqual([...row.mounts].sort());
        for (const rule of Object.values(row.originRules))
          expect(rule).toEqual({ abo: null, 'renoda-fixture': null, 'renoda-sam3d': null });
      }
    }
  });

  it('merged canonical leaves are a superset of the pinned leaves (97 + 14 = 111)', () => {
    const pinned = json<string[]>('data/canonical-leaves.json');
    const merged = mergedCanonicalLeaves();
    for (const slug of pinned) expect(merged).toContain(slug);
    expect(merged).toHaveLength(pinned.length + 14);
    expect(merged).toHaveLength(111);
  });

  it('cv216Defaults: overlay leaf, then unit band, then the pinned row with the fixture override', () => {
    expect(cv216Defaults('lineer-armatur')).toEqual({
      fixtureType: 'LINEAR',
      priceUnit: 'PIECE',
      priceTry: { min: 800, max: 6000 },
    });
    expect(cv216Defaults('led-profil')).toEqual({
      fixtureType: 'LINEAR',
      priceUnit: 'METRE',
      priceTry: { min: 400, max: 2000 },
    });
    expect(cv216Defaults('gizli-aydinlatma').fixtureType).toBe('LED_STRIP');
    expect(cv216Defaults('zemin-kaplama')).toEqual({
      fixtureType: 'NONE',
      priceUnit: 'M2',
      priceTry: { min: 400, max: 1500 },
    });
    expect(cv216Defaults('boya')).toEqual({
      fixtureType: 'NONE',
      priceUnit: 'LITRE',
      priceTry: { min: 250, max: 550 },
    });
    expect(cv216Defaults('parke').priceTry).toEqual({ min: 900, max: 3500 });
    const pinnedDefaults = SeedImportDefaultsSchema.parse(json('data/seed-import-defaults.json'));
    expect(pinnedDefaults.leaves['panel-armatur']!.fixtureType).toBe('NONE');
    expect(cv216Defaults('panel-armatur')).toEqual({
      fixtureType: 'PANEL',
      priceUnit: 'PIECE',
      priceTry: pinnedDefaults.leaves['panel-armatur']!.priceTry,
    });
    expect(cv216Defaults('spot')).toEqual({
      fixtureType: 'SPOT',
      priceUnit: 'PIECE',
      priceTry: pinnedDefaults.leaves.spot!.priceTry,
    });
    expect(cv216FixtureTypeOverrides()).toEqual({ 'panel-armatur': 'PANEL' });
    expect(() => cv216Defaults('no-such-leaf')).toThrow('defaults_category_missing');
  });

  it('the overlay fixture types are the seed fixture types; the pinned defaults still parse', () => {
    expect(FIXTURE_TYPES).toContain('PANEL');
    expect(FIXTURE_TYPES).toContain('LINEAR');
    const overlay = json<{ leaves: Record<string, { fixtureType: string }> }>(
      'data/seed-import-defaults-cv216.json',
    );
    for (const row of Object.values(overlay.leaves))
      expect(FIXTURE_TYPES).toContain(row.fixtureType);
    expect(() =>
      SeedImportDefaultsSchema.parse(json('data/seed-import-defaults.json')),
    ).not.toThrow();
  });

  it('gated slugs: the root and the 14 overlay leaves, threshold 2', () => {
    expect(CV216_MIN_VISIBLE).toBe(2);
    expect([...CV216_GATED_SLUGS].sort()).toEqual(
      [...CV216_ROOT_SLUGS, ...json<string[]>('data/canonical-leaves-cv216.json')].sort(),
    );
    expect(CV216_GATED_SLUGS.size).toBe(15);
  });

  it('sources: the five CV2-16 sources, all published by renoda-studyo, none forbidden (plan Appendix A)', () => {
    const sources = cv216Sources();
    expect(sources.map((s) => s.id)).toEqual([
      'renoda-paint',
      'renoda-blender',
      'ambientcg',
      'polyhaven',
      'nvidia-simready',
    ]);
    expect(new Set(sources.map((s) => s.vendorSlug))).toEqual(new Set(['renoda-studyo']));
    expect(sources.find((s) => s.id === 'nvidia-simready')).toMatchObject({
      kind: 'cc-by',
      licenceId: 'CC-BY-4.0',
    });
    for (const s of sources.filter((x) => x.kind === 'cc0')) expect(s.licenceId).toBe('CC0-1.0');
    const forbidden =
      /archibase|blenderkit|sharetextures|sketchfab|bimobject|legrand|rehau|kreon|imagine|yootta|omniverse|isaac|codepawl|kenney/i;
    for (const s of sources) expect(JSON.stringify(s)).not.toMatch(forbidden);
    // The legacy sources keep their binding in the pinned defaults.
    for (const legacy of ['abo', 'renoda-fixture', 'renoda-sam3d'])
      expect(sources.map((s) => s.id)).not.toContain(legacy);
  });

  it('is its own subpath entry that never reaches the seed data', () => {
    expect(JSON.parse(file('package.json')).exports['./cv216-overlays']).toMatchObject({
      import: './dist/cv216-overlays.js',
      require: './dist/cv216-overlays.cjs',
      types: './dist/cv216-overlays.d.ts',
    });
    expect(file('tsup.config.ts')).toContain("'src/cv216-overlays.ts'");
    const source = file('src/cv216-overlays.ts');
    expect(source).not.toMatch(
      /from '\.\/(seed-data|seed-import|bulk-import|family-attach|r4-freeze)'/,
    );
    expect(file('src/index.ts')).not.toMatch(/cv216/);
    const dist = new URL('../dist/cv216-overlays.js', import.meta.url);
    if (existsSync(dist)) {
      const text = readFileSync(dist, 'utf8');
      expect(text).not.toContain('SEED_IMPORT_PINS');
      expect(text.length).toBeLessThan(400_000);
    }
  });
});

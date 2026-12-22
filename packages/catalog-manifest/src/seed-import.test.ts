import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { credentialKeyPaths, SEED_CATALOG_SHA256 } from './testing/seed-catalog-pin';
import {
  assetFactsViolations,
  canonicalLeaves,
  DEFAULT_LIMITS,
  dimsMatch,
  evaluateGate,
  sha256,
  stableJson,
} from './index';
import {
  assertEmbeddedSeedData,
  assertMetadataDerivations,
  assertStageBoundToMetadata,
  buildSeedHeightMaps,
  serializeHeightMaps,
  buildSeedMetadataFile,
  deriveSeedMetadata,
  HeightMapSchema,
  loadSeedMetadata,
  manifestPartOf,
  pinSeedMetadataSource,
  planSourceOf,
  SEED_METADATA_MAX_BYTES,
  serializeSeedMetadata,
  StageSchema,
  type Stage,
  imageFormatFromMagic,
  planSeedImport,
  seedIds,
  seedObjectKeys,
  seedProductDefaults,
  seedSlug,
  SeedImportDefaultsSchema,
  SeedImportPlanSchema,
  SeedMetadataFileSchema,
  SeedMetadataSchema,
  SEED_IMPORT_PINS,
  uuid5,
  verifySeedInputs,
  type SeedImportPins,
} from './seed-import';
import { SEED_DATA, SEED_HEIGHTMAPS_BYTES, SEED_METADATA_BYTES } from './seed-data';
import { aboRecord, fixtureRecord, LEAVES, ROLES, samRecord } from './testing/a09-synthetic';
import { openSnapshot, seedScenario } from './testing/seed-synthetic';

const file = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const verify = (s = seedScenario()) => verifySeedInputs(s.bytes, s.pins, s.data);
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};
const flip = (bytes: Uint8Array) => {
  const copy = Buffer.from(bytes);
  copy[copy.length >> 1] ^= 1;
  return copy;
};

describe('embedded data and pins', () => {
  it('seed-data.ts equals data/* byte for byte', () => {
    expect(SEED_DATA.selectionR3).toBe(file('data/selection-r3.json'));
    expect(SEED_DATA.selectionR2).toBe(file('data/selection-r2.json'));
    expect(SEED_DATA.categoryRoles).toBe(file('data/category-roles.json'));
    expect(SEED_DATA.canonicalLeaves).toBe(file('data/canonical-leaves.json'));
    expect(SEED_DATA.seedImportDefaults).toBe(file('data/seed-import-defaults.json'));
    expect(() =>
      execFileSync('node', ['scripts/generate-seed-data.mjs', '--check'], {
        cwd: new URL('..', import.meta.url),
      }),
    ).not.toThrow();
  });
  it('the real embedded bytes match the real pins (verify --self-check)', () => {
    expect(() => assertEmbeddedSeedData()).not.toThrow();
    expect(sha256(file('data/category-overrides-r3.json'))).toBe(
      SEED_IMPORT_PINS.categoryOverridesSha256,
    );
    expect(sha256(file('../../docs/tasks/catalog/CV2-05a6-sam-equivalents.json'))).toBe(
      SEED_IMPORT_PINS.samEquivalentsSha256,
    );
  });
  it('canonical-leaves.json equals canonicalLeaves(seed/catalog.json, roles)', () => {
    const catalog = JSON.parse(file('../../seed/catalog.json'));
    const roles = JSON.parse(SEED_DATA.categoryRoles);
    const leaves = canonicalLeaves(catalog, roles);
    expect(JSON.parse(SEED_DATA.canonicalLeaves)).toEqual([...leaves].sort());
    expect(sha256(file('../../seed/catalog.json'))).toBe(SEED_CATALOG_SHA256);
    expect(credentialKeyPaths(catalog)).toEqual([]);
  });
  it('tamper per embedded artifact is reported by name', () => {
    const names: [keyof typeof SEED_DATA, string][] = [
      ['selectionR3', 'selection'],
      ['selectionR2', 'selection_base'],
      ['categoryRoles', 'category_roles'],
      ['canonicalLeaves', 'canonical_leaves'],
      ['seedImportDefaults', 'defaults'],
    ];
    for (const [key, name] of names)
      expect(
        code(() => assertEmbeddedSeedData({ ...SEED_DATA, [key]: SEED_DATA[key] + ' ' })),
      ).toBe(`input_pin_mismatch:${name}`);
  });
  it('pins every artifact the spec lists', () => {
    expect(SEED_IMPORT_PINS.reportSha256).toBe(
      '7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9',
    );
    expect(SEED_IMPORT_PINS.selection.total).toBe(267);
    expect(Object.isFrozen(SEED_IMPORT_PINS)).toBe(true);
    expect(SEED_IMPORT_PINS.mobileDerivationPendingIds).toHaveLength(3);
  });
  it('the defaults file covers every object leaf, light fixtures are typed (CV2-14), prices are step-50', () => {
    const defaults = SeedImportDefaultsSchema.parse(JSON.parse(SEED_DATA.seedImportDefaults));
    const objects = Object.entries(ROLES)
      .filter(([, v]) => v.role === 'object')
      .map(([k]) => k)
      .sort();
    expect(Object.keys(defaults.leaves).sort()).toEqual(objects);
    expect(defaults.revision).toBe('cv2-14-defaults-2');
    // CV2-14 14a (owner answers 2026-10-28): flush mounts and fans emit light as PENDANT; spots and strips are pinned types.
    expect(defaults.leaves['plafonyer']!.fixtureType).toBe('PENDANT');
    expect(defaults.leaves['tavan-vantilatoru']!.fixtureType).toBe('PENDANT');
    expect(defaults.leaves['spot']!.fixtureType).toBe('SPOT');
    expect(defaults.leaves['ray-spot']!.fixtureType).toBe('SPOT');
    expect(defaults.leaves['led-serit']!.fixtureType).toBe('LED_STRIP');
    expect(defaults.leaves['avize-sarkit']!.fixtureType).toBe('CHANDELIER');
    expect(defaults.leaves['lambader']!.fixtureType).toBe('FLOOR_LAMP');
    expect(defaults.leaves['masa-lambasi']!.fixtureType).toBe('TABLE_LAMP');
    expect(defaults.leaves['duvar-aplik']!.fixtureType).toBe('SCONCE');
    expect(
      Object.entries(defaults.leaves).filter(([, v]) => v.fixtureType !== 'NONE'),
    ).toHaveLength(9);
    expect(defaults.vendors.map((v) => v.slug)).toEqual(['renoda-acik-katalog', 'renoda-studyo']);
  });
});

describe('verifySeedInputs', () => {
  it('accepts the synthetic S-shaped set and recomputes the gate equal to the report', () => {
    const s = seedScenario();
    expect(s.gate.seedAdmissible).toBe(true);
    const v = verify(s);
    expect(v.selected.map((r) => r.record.modelId).sort()).toEqual(
      ['B000000001', 'panel-radiator-600', 'washer-front-white'].sort(),
    );
    expect(v.hashes.gate).toBe(sha256(stableJson(s.gate)));
  });
  it('defaultsSha256 is the raw defaults-file pin everywhere (G-A1 text, metadata, plan)', () => {
    const s = seedScenario();
    const v = verify(s);
    const rawPin = sha256(SEED_DATA.seedImportDefaults);
    expect(rawPin).toBe(SEED_IMPORT_PINS.defaultsSha256);
    expect(s.pins.defaultsSha256).toBe(rawPin);
    expect(v.hashes.defaults).toBe(rawPin);
    expect(deriveSeedMetadata(v, s.imageFormats).derivedFrom.defaultsSha256).toBe(rawPin);
    const plan = planSeedImport({ verified: v, imageFormats: s.imageFormats });
    expect(plan.inputs.defaultsSha256).toBe(rawPin);
    // The canonical-content digest differs and must not leak into a field with this name.
    expect(sha256(stableJson(v.defaults))).not.toBe(rawPin);
  });
  it('pin tamper per artifact', () => {
    const s = seedScenario();
    expect(
      code(() =>
        verifySeedInputs({ ...s.bytes, manifests: flip(s.bytes.manifests) }, s.pins, s.data),
      ),
    ).toBe('input_pin_mismatch:manifests');
    expect(
      code(() =>
        verifySeedInputs({ ...s.bytes, registry: flip(s.bytes.registry) }, s.pins, s.data),
      ),
    ).toBe('input_pin_mismatch:registry');
    expect(
      code(() => verifySeedInputs({ ...s.bytes, report: flip(s.bytes.report) }, s.pins, s.data)),
    ).toBe('input_pin_mismatch:report');
    for (const [key, name] of [
      ['selectionR3', 'selection'],
      ['selectionR2', 'selection_base'],
      ['categoryRoles', 'category_roles'],
      ['canonicalLeaves', 'canonical_leaves'],
      ['seedImportDefaults', 'defaults'],
    ] as const)
      expect(
        code(() => verifySeedInputs(s.bytes, s.pins, { ...s.data, [key]: s.data[key] + ' ' })),
      ).toBe(`input_pin_mismatch:${name}`);
    // The report must name the pinned upstream artifacts (final, overrides, equivalents, supplement).
    const pinTamper = (patch: Partial<SeedImportPins>) =>
      code(() => verifySeedInputs(s.bytes, { ...s.pins, ...patch }, s.data));
    expect(pinTamper({ finalManifestSha256: 'a'.repeat(64) })).toBe(
      'input_pin_mismatch:final_manifest',
    );
    expect(pinTamper({ finalCompletedSha256: 'a'.repeat(64) })).toBe(
      'input_pin_mismatch:final_completed',
    );
    expect(pinTamper({ categoryOverridesSha256: 'a'.repeat(64) })).toBe(
      'input_pin_mismatch:category_overrides',
    );
    expect(pinTamper({ samEquivalentsSha256: 'a'.repeat(64) })).toBe(
      'input_pin_mismatch:sam_equivalents',
    );
    expect(pinTamper({ supplementManifestSha256: 'a'.repeat(64) })).toBe(
      'input_pin_mismatch:supplement_manifest',
    );
    expect(pinTamper({ supplementCompletedSha256: 'a'.repeat(64) })).toBe(
      'input_pin_mismatch:supplement_completed',
    );
    expect(pinTamper({ categoryRolesStableSha256: 'a'.repeat(64) })).toBe(
      'input_pin_mismatch:category_roles_stable',
    );
  });
  it('gate recompute differs when one record changes (hashes re-pinned)', () => {
    // Change a measured fact in the manifests but keep the report, then re-pin the manifests file.
    const s = seedScenario({
      mutateManifests: (manifests) => {
        const record = manifests.flatMap((m) => m.records).find((r) => r.source === 'abo')!;
        record.privateSourceName = 'Changed Source Name';
        record.publicName = 'Changed Source Name';
      },
    });
    // Report built from the mutated manifests is self-consistent: the recompute holds.
    expect(code(() => verify(s))).toBe('no error');
    // A report whose gate was produced from the unmutated manifests no longer matches.
    const clean = seedScenario();
    const forged = {
      ...clean.bytes,
      manifests: s.bytes.manifests,
    };
    const pins = { ...clean.pins, manifestsSha256: sha256(forged.manifests) };
    expect(code(() => verifySeedInputs(forged, pins, clean.data))).toBe('gate_recompute_mismatch');
  });
  it('requires the gate to stay admissible with no blockers and the pinned selected count', () => {
    const s = seedScenario();
    expect(
      code(() =>
        verifySeedInputs(
          s.bytes,
          { ...s.pins, selection: { ...s.pins.selection, total: 99 } },
          s.data,
        ),
      ),
    ).toBe('selection_count_mismatch');
    const pending = seedScenario({
      mutateSelectionPins: (p) => ({ ...p, mobileDerivationPendingIds: [] }),
    });
    expect(code(() => verify(pending))).toBe('mobile_pending_mismatch');
  });
  it('F1: ABO member missing, wrong member, fixture/SAM formula, registry row with a fixture source', () => {
    const missing = seedScenario({
      mutateRegistry: (registry) => {
        const family = registry.families.find((f) => f.members.includes('B000000001'))!;
        family.members = ['B999999999'];
      },
    });
    expect(code(() => verify(missing))).toBe('registry_member_missing');
    const wrong = seedScenario({
      mutateRegistry: (registry) => {
        const [a, b] = registry.families;
        // Swap the members: each id sits in the other's family.
        [a!.members, b!.members] = [b!.members, a!.members];
      },
    });
    expect(code(() => verify(wrong))).toBe('registry_member_missing');
    const nonAbo = seedScenario({
      mutateRegistry: (registry) => {
        const extra = structuredClone(registry.families[0]!);
        const key = `renoda-fixture:family:${'a'.repeat(32)}`;
        registry.families.push({
          ...extra,
          source: 'renoda-fixture',
          familyKey: key,
          originalKey: 'x',
          members: ['zzz'],
          aliases: [],
        });
      },
    });
    expect(code(() => verify(nonAbo))).toBe('registry_non_abo_source');
    // Fixture/SAM family key must equal source:family:sha256(modelId)[0..32]. The manifest
    // schema only checks the shape, so a mutated key passes parsing but fails the formula.
    const formula = seedScenario({
      mutateManifests: (manifests) => {
        const record = manifests
          .flatMap((m) => m.records)
          .find((r) => r.source === 'renoda-fixture')!;
        record.familyKey = `renoda-fixture:family:${'b'.repeat(32)}`;
      },
    });
    expect(code(() => verify(formula))).toBe('family_key_formula_mismatch');
    // ABO family key mismatch: the record names a family that is not in the registry.
    const family = seedScenario({
      mutateManifests: (manifests) => {
        const record = manifests.flatMap((m) => m.records).find((r) => r.source === 'abo')!;
        record.familyKey = `abo:family:${'c'.repeat(32)}`;
      },
    });
    expect(code(() => verify(family))).toBe('registry_member_missing');
  });
  it('refuses a family with more than one selected model', () => {
    const s = seedScenario({
      records: [aboRecord(), aboRecord('B000000002'), fixtureRecord(), samRecord()],
      changes: [
        { source: 'renoda-sam3d', modelId: 'basin-pedestal', change: 'drop' },
        { source: 'abo', modelId: 'B000000002', change: 'add' },
      ],
      mutateManifests: (manifests) => {
        const records = manifests.flatMap((m) => m.records).filter((r) => r.source === 'abo');
        records[1]!.familyKey = records[0]!.familyKey;
      },
      mutateRegistry: (registry) => {
        const [a, b] = registry.families;
        a!.members = [...a!.members, ...b!.members];
        registry.families = registry.families.filter((f) => f !== b);
      },
    });
    expect(code(() => verify(s))).toBe('multi_model_family_unsupported');
  });
  it('requires exactly two distinct images per selected record', () => {
    // A third distinct image still passes the gate (minImages is a floor) but not the seed plan.
    const three = seedScenario({
      mutateManifests: (manifests) => {
        const record = manifests.flatMap((m) => m.records).find((r) => r.source === 'abo')!;
        record.images.push({ ...record.images[0]!, sha256: 'a'.repeat(64) });
      },
    });
    expect(three.gate.seedAdmissible).toBe(true);
    expect(code(() => verify(three))).toBe('image_set_invalid');
    // Two records of one image make the gate itself fail, so the recompute guard stops it first.
    const same = seedScenario({
      mutateManifests: (manifests) => {
        const record = manifests.flatMap((m) => m.records).find((r) => r.source === 'abo')!;
        record.images = record.images.map((image) => ({
          ...image,
          sha256: record.images[0]!.sha256,
        }));
      },
    });
    expect(code(() => verify(same))).toBe('seed_not_admissible');
  });
});

describe('ids, keys, slugs, prices', () => {
  it('uuid5 is RFC 4122 (known vector) and deterministic', () => {
    // RFC 4122 DNS namespace vector for "www.example.com".
    expect(uuid5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe(
      '2ed6657d-e927-568b-95e1-2665a8aea6a2',
    );
    expect(uuid5('x')).toBe(uuid5('x'));
    expect(uuid5('x')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
  it('golden ids, keys, slug, price and fixture for three records', () => {
    const v = verify();
    const by = Object.fromEntries(v.selected.map((r) => [r.record.source, r]));
    const abo = by['abo']!;
    const ids = seedIds(abo.record);
    expect(ids.productKey).toBe(abo.record.familyKey);
    expect(ids.productId).toBe(uuid5(abo.record.familyKey));
    expect(ids.assetId).toBe(uuid5('abo:model:B000000001:asset:1'));
    expect(ids.imageIds[0]).toBe(
      uuid5(`abo:model:B000000001:image:${abo.record.images[0]!.sha256}`),
    );
    const keys = seedObjectKeys(ids, ['jpg', 'jpg']);
    expect(keys.primary).toBe(`products/${ids.productId}/assets/${ids.assetId}.glb`);
    expect(keys.mobile).toBe(`products/${ids.productId}/assets/${ids.assetId}.mobile.glb`);
    expect(keys.images[1]).toBe(`products/${ids.productId}/images/${ids.imageIds[1]}.jpg`);
    // Frozen goldens: a change of the namespace, the formula or the slug rule must be deliberate.
    expect(ids.productId).toMatchInlineSnapshot(`"5ae854a7-79e8-5f21-a677-fed4f4c4ae18"`);
    expect(seedSlug('Synthetic Side Table', abo.productKey)).toMatchInlineSnapshot(
      `"synthetic-side-table-f474899d"`,
    );
    expect(seedProductDefaults(abo.productKey, 'sehpa', v.defaults)).toMatchInlineSnapshot(`
      {
        "fixtureType": "NONE",
        "price": 8650,
      }
    `);
    const sam = by['renoda-sam3d']!;
    expect(seedProductDefaults(sam.productKey, 'camasir-makinesi', v.defaults))
      .toMatchInlineSnapshot(`
      {
        "fixtureType": "NONE",
        "price": 20700,
      }
    `);
    const fixture = by['renoda-fixture']!;
    expect(seedIds(fixture.record).productId).toMatchInlineSnapshot(
      `"87e62fab-e839-52e7-8b09-a0f44a2039ac"`,
    );
  });
  it('slug: ascii, lower, at most 60 + 9, never empty', () => {
    const slug = seedSlug(
      'Çok Güzel  Şık Kanepe — ' + 'x'.repeat(100),
      'abo:family:' + 'a'.repeat(32),
    );
    expect(slug).toMatch(/^[a-z0-9-]+$/);
    expect(slug.length).toBeLessThanOrEqual(69);
    expect(seedSlug('!!!', 'k')).toMatch(/^product-[0-9a-f]{8}$/);
  });
  it('prices: deterministic, step 50, inside the leaf range; flush mounts, spots and strips typed', () => {
    const defaults = SeedImportDefaultsSchema.parse(JSON.parse(SEED_DATA.seedImportDefaults));
    for (const [slug, row] of Object.entries(defaults.leaves))
      for (let i = 0; i < 40; i++) {
        const a = seedProductDefaults(`abo:family:${String(i).padStart(32, '0')}`, slug, defaults);
        expect(a).toEqual(
          seedProductDefaults(`abo:family:${String(i).padStart(32, '0')}`, slug, defaults),
        );
        expect(a.price % 50).toBe(0);
        expect(a.price).toBeGreaterThanOrEqual(row.priceTry.min);
        expect(a.price).toBeLessThanOrEqual(row.priceTry.max);
      }
    expect(seedProductDefaults('k', 'plafonyer', defaults).fixtureType).toBe('PENDANT');
    expect(seedProductDefaults('k', 'tavan-vantilatoru', defaults).fixtureType).toBe('PENDANT');
    expect(seedProductDefaults('k', 'spot', defaults).fixtureType).toBe('SPOT');
    expect(seedProductDefaults('k', 'led-serit', defaults).fixtureType).toBe('LED_STRIP');
    expect(code(() => seedProductDefaults('k', 'perde', defaults))).toBe(
      'defaults_category_missing',
    );
  });
});

describe('image formats', () => {
  it('derives jpeg/png/webp from magic bytes, never from a path', () => {
    expect(imageFormatFromMagic(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe('jpeg');
    expect(
      imageFormatFromMagic(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])),
    ).toBe('png');
    expect(imageFormatFromMagic(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp');
    expect(imageFormatFromMagic(Buffer.from('GIF89a......'))).toBeNull();
    expect(imageFormatFromMagic(Buffer.alloc(0))).toBeNull();
  });
  it('image_format_unsupported when the export index reports anything else or nothing', () => {
    const s = seedScenario();
    const v = verify(s);
    const gif = Object.fromEntries(Object.keys(s.imageFormats).map((k) => [k, 'gif']));
    expect(code(() => deriveSeedMetadata(v, gif))).toBe('image_format_unsupported');
    expect(code(() => planSeedImport({ verified: v, imageFormats: {} }))).toBe(
      'image_format_unsupported',
    );
    expect(code(() => seedObjectKeys(seedIds(v.selected[0]!.record), ['jpg']))).toBe(
      'image_format_unsupported',
    );
  });
});

describe('planSeedImport', () => {
  const plan = (overrides = {}, derived = {}) => {
    const s = seedScenario();
    const v = verify(s);
    return {
      s,
      v,
      plan: planSeedImport({
        verified: v,
        imageFormats: s.imageFormats,
        snapshot: openSnapshot(s, overrides),
        derivedMobile: derived,
      }),
    };
  };
  const derivedFor = (v: ReturnType<typeof verify>) =>
    Object.fromEntries(
      v.selected
        .filter((r) => r.mobilePending)
        .map((r) => [r.modelKey, { sha256: 'd'.repeat(64), bytes: 1234 }]),
    );
  it('is keys-only, URL-free and byte-stable', () => {
    const { s, v, plan: p } = plan({}, {});
    const text = stableJson(p);
    expect(text).not.toMatch(/https?:\/\//);
    expect(text).not.toMatch(/localhost|assets\.renoda\.app|ASSET_PUBLIC_URL/);
    const again = planSeedImport({
      verified: verify(seedScenario()),
      imageFormats: s.imageFormats,
      snapshot: openSnapshot(s),
    });
    expect(again.planSha256).toBe(p.planSha256);
    expect(SeedImportPlanSchema.parse(p)).toEqual(p);
    expect(p.planSha256).toBe(
      sha256(stableJson({ ...(({ planSha256: _x, ...rest }) => rest)(p) })),
    );
    expect(p.uploadPlanSha256).toBe(sha256(stableJson(p.uploadPlan)));
    // Upload plan entries are exactly {key, sha256, bytes, contentType}.
    for (const entry of p.uploadPlan)
      expect(Object.keys(entry).sort()).toEqual(['bytes', 'contentType', 'key', 'sha256']);
    void v;
  });
  it('classifies CREATE once the pending mobile derivative is staged; BLOCK before', () => {
    const { v, plan: before } = plan();
    const pendingBefore = before.records.filter((r) => r.code === 'mobile_derivation_pending');
    expect(pendingBefore.map((r) => r.class)).toEqual(['BLOCK']);
    const staged = plan({}, derivedFor(v));
    expect(staged.plan.counts).toEqual({ CREATE: 3, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    // 3 records x (primary + mobile + 2 images) = 12 objects, all keys unique and under products/.
    expect(staged.plan.uploadPlan).toHaveLength(12);
    expect(new Set(staged.plan.uploadPlan.map((o) => o.key)).size).toBe(12);
    expect(staged.plan.uploadPlan.every((o) => o.key.startsWith('products/'))).toBe(true);
    const contentTypes = new Set(staged.plan.uploadPlan.map((o) => o.contentType));
    expect([...contentTypes].sort()).toEqual(['image/jpeg', 'image/png', 'model/gltf-binary']);
  });
  it('every section 2.7 class', () => {
    const { s, v } = plan();
    const derived = derivedFor(v);
    const base = openSnapshot(s);
    const run = (patch: Parameters<typeof openSnapshot>[1]) =>
      planSeedImport({
        verified: v,
        imageFormats: s.imageFormats,
        derivedMobile: derived,
        snapshot: openSnapshot(s, patch),
      });
    const one = planSeedImport({
      verified: v,
      imageFormats: s.imageFormats,
      derivedMobile: derived,
      snapshot: base,
    });
    const target = one.records[0]!;
    const row = (p: ReturnType<typeof run>, key = target.productKey) =>
      p.records.find((r) => r.productKey === key)!;
    // NOOP: bound, same record_sha256.
    const bound = {
      boundProducts: { [target.productKey]: { productId: target.productId } },
      boundModels: {
        [target.modelKey]: { productKey: target.productKey, recordSha256: target.recordSha256 },
      },
    };
    expect(row(run(bound))).toMatchObject({ class: 'NOOP', code: null });
    // Inconsistent bindings never certify a NOOP and are never adopted: vary one identity at a time.
    const otherProductId = {
      ...bound,
      boundProducts: { [target.productKey]: { productId: uuid5('some-other-product') } },
    };
    expect(row(run(otherProductId))).toMatchObject({
      class: 'CONFLICT',
      code: 'binding_inconsistent',
    });
    const otherFamily = {
      ...bound,
      boundModels: {
        [target.modelKey]: {
          productKey: 'abo:family:' + 'd'.repeat(32),
          recordSha256: target.recordSha256,
        },
      },
    };
    expect(row(run(otherFamily))).toMatchObject({
      class: 'CONFLICT',
      code: 'binding_inconsistent',
    });
    expect(run(otherFamily).planSha256).not.toBe(run(bound).planSha256);
    // Manual edits and status changes stay NOOP: the snapshot lists the product among existing ids.
    expect(row(run({ ...bound, productIds: [target.productId] })).class).toBe('NOOP');
    // CONFLICT source_revision_changed.
    const changed = {
      ...bound,
      boundModels: {
        [target.modelKey]: { productKey: target.productKey, recordSha256: 'e'.repeat(64) },
      },
    };
    expect(row(run(changed))).toMatchObject({ class: 'CONFLICT', code: 'source_revision_changed' });
    // CONFLICT family_has_unseen_child: bound family with a model the plan does not select.
    const unseen = {
      ...bound,
      boundModels: {
        ...bound.boundModels,
        'abo:model:OTHER': { productKey: target.productKey, recordSha256: 'f'.repeat(64) },
      },
    };
    expect(row(run(unseen))).toMatchObject({ class: 'CONFLICT', code: 'family_has_unseen_child' });
    // CONFLICT: family bound, model unbound.
    expect(row(run({ boundProducts: bound.boundProducts }))).toMatchObject({
      class: 'CONFLICT',
      code: 'family_has_unseen_child',
    });
    // CONFLICT id_taken / slug_taken (rows without provenance).
    expect(row(run({ productIds: [target.productId] }))).toMatchObject({
      class: 'CONFLICT',
      code: 'id_taken',
    });
    expect(row(run({ productSlugs: [target.slug] }))).toMatchObject({
      class: 'CONFLICT',
      code: 'slug_taken',
    });
    // CONFLICT vendor_unbound; a bound vendor is fine.
    expect(row(run({ vendors: { [target.vendorSlug]: 'unbound' } }))).toMatchObject({
      class: 'CONFLICT',
      code: 'vendor_unbound',
    });
    expect(row(run({ vendors: { [target.vendorSlug]: 'bound' } })).class).toBe('CREATE');
    // BLOCK: category absent / not leaf / inactive, plan missing, rule missing, anchor not allowed.
    const slug = v.selected.find((r) => r.productKey === target.productKey)!.record.categorySlug;
    expect(
      row(run({ categories: { ...base.categories, [slug]: { leaf: false, active: true } } })),
    ).toMatchObject({ class: 'BLOCK', code: 'category_unusable' });
    expect(
      row(run({ categories: { ...base.categories, [slug]: { leaf: true, active: false } } })),
    ).toMatchObject({ class: 'BLOCK', code: 'category_unusable' });
    const { [slug]: _gone, ...rest } = base.categories;
    expect(row(run({ categories: rest }))).toMatchObject({
      class: 'BLOCK',
      code: 'category_unusable',
    });
    expect(row(run({ vendorFreePlan: false }))).toMatchObject({
      class: 'BLOCK',
      code: 'plan_vendor_free_missing',
    });
    const { [slug]: _rule, ...rules } = base.placementRules;
    expect(row(run({ placementRules: rules }))).toMatchObject({
      class: 'BLOCK',
      code: 'placement_rule_missing',
    });
    // CV2-12 F4: an empty rule row still admits a record whose mount the reviewed role table allows for its category;
    // the refusing case (neither rule nor role) is `CV2-12 F4: admits by the rule, or by the role table ...` below.
    expect(row(run({ placementRules: { ...base.placementRules, [slug]: [] } })).class).toBe(
      'CREATE',
    );
  });
  it('CV2-12 F4: admits by the rule, or by the role table for the record mount; refuses everything else', () => {
    const s = seedScenario();
    const v = verify(s);
    const derived = Object.fromEntries(
      v.selected
        .filter((r) => r.mobilePending)
        .map((r) => [r.modelKey, { sha256: 'd'.repeat(64), bytes: 1234 }]),
    );
    const first = v.selected[0]!;
    const slug = first.record.categorySlug;
    const classify = (
      mount: 'floor' | 'wall',
      anchorType: 'FLOOR' | 'WALL',
      roleMounts: ('floor' | 'wall')[],
      rule: ('FLOOR' | 'WALL')[],
    ) => {
      const verified = {
        ...v,
        roles: { ...v.roles, [slug]: { ...v.roles[slug]!, mounts: roleMounts } },
        selected: v.selected.map((r, i) =>
          i === 0 ? { ...r, record: { ...r.record, mount, anchorType } } : r,
        ),
      };
      const plan = planSeedImport({
        verified,
        imageFormats: s.imageFormats,
        derivedMobile: derived,
        snapshot: openSnapshot(s, {
          placementRules: { ...openSnapshot(s).placementRules, [slug]: rule },
        }),
      });
      return plan.records.find((r) => r.productKey === first.productKey)!;
    };
    // A wall headboard under a narrowed rule {FLOOR}: the role table allows wall for the category -> admitted.
    expect(classify('wall', 'WALL', ['floor', 'wall'], ['FLOOR']).class).toBe('CREATE');
    // A sofa with WALL: the rule has no WALL and the role allows floor only -> refused.
    expect(classify('wall', 'WALL', ['floor'], ['FLOOR'])).toMatchObject({
      class: 'BLOCK',
      code: 'placement_anchor_not_allowed',
    });
    // The rule alone admits (no role entry needed for that mount): the floor record under {FLOOR}.
    expect(classify('floor', 'FLOOR', [], ['FLOOR']).class).toBe('CREATE');
  });
  it('CONFLICT in one record does not change the other records classification', () => {
    const { s, v } = plan();
    const derived = derivedFor(v);
    const all = planSeedImport({
      verified: v,
      imageFormats: s.imageFormats,
      derivedMobile: derived,
      snapshot: openSnapshot(s),
    });
    const first = all.records[0]!;
    const some = planSeedImport({
      verified: v,
      imageFormats: s.imageFormats,
      derivedMobile: derived,
      snapshot: openSnapshot(s, { productSlugs: [first.slug] }),
    });
    expect(some.counts).toEqual({ CREATE: 2, NOOP: 0, CONFLICT: 1, BLOCK: 0 });
    expect(some.planSha256).not.toBe(all.planSha256);
  });
  it('the plan carries the two vendors and the registry original key for ABO only', () => {
    const { plan: p } = plan();
    expect(p.vendors.map((x) => x.slug)).toEqual(['renoda-acik-katalog', 'renoda-studyo']);
    expect(p.vendors[0]!.id).toBe(uuid5('vendor:renoda-acik-katalog'));
    for (const r of p.records)
      expect(r.familyOriginalKey === null).toBe(!r.productKey.startsWith('abo:'));
  });
});

describe('deriveSeedMetadata (pure manifest-derived part)', () => {
  it('is deterministic, schema-valid and omits height_map, derived mobile, private names and paths', () => {
    const s = seedScenario();
    const v = verify(s);
    const a = deriveSeedMetadata(v, s.imageFormats);
    const b = deriveSeedMetadata(verify(seedScenario()), s.imageFormats);
    expect(stableJson(a)).toBe(stableJson(b));
    expect(SeedMetadataSchema.parse(a)).toEqual(a);
    expect(a.derivedFrom.manifestPartSha256).toBe(sha256(stableJson(a.records)));
    const text = stableJson(a);
    expect(text).not.toMatch(/height_?map/i);
    expect(text).not.toMatch(/private/i);
    expect(text).not.toMatch(/receipt|sourceArtifacts|a09\/|\/home\/|renoda-veri/);
    expect(text).not.toMatch(
      /https?:\/\/(?!.*(creativecommons|amazon|github|fal\.ai|example\.test))/,
    );
    // No private source name leaks: the synthetic ABO name carries a brand token.
    expect(text).not.toContain('Rivet');
    for (const r of v.selected.filter((x) => x.record.source === 'abo'))
      expect(text).not.toContain(r.record.privateSourceName);
    // The record hash covers the full record (private name included) and differs from the public part.
    const abo = a.records.find((r) => r.source === 'abo')!;
    expect(abo.recordSha256).toBe(
      sha256(stableJson(v.selected.find((r) => r.record.source === 'abo')!.record)),
    );
    // Worker-derived mobiles stay marked, to be filled by 05b-3 generate.
    expect(a.records.find((r) => r.source === 'renoda-sam3d')!.mobile).toMatchObject({
      derivation: 'worker',
    });
  });
  it('a record change changes recordSha256 and the manifest-part hash', () => {
    const s = seedScenario();
    const a = deriveSeedMetadata(verify(s), s.imageFormats);
    const t = seedScenario({
      mutateManifests: (manifests) => {
        manifests.flatMap((m) => m.records).find((r) => r.source === 'abo')!.primary!.triangles +=
          1;
      },
    });
    const b = deriveSeedMetadata(verify(t), t.imageFormats);
    expect(b.derivedFrom.manifestPartSha256).not.toBe(a.derivedFrom.manifestPartSha256);
  });
});

describe('categoryRemap (CV2-14 14a, CV2-12a F1)', () => {
  /** A synthetic scenario whose defaults carry `remap`; the defaults pin follows the new raw bytes. */
  const withRemap = (remap: Record<string, string> | undefined) => {
    const s = seedScenario();
    const defaults = JSON.parse(s.data.seedImportDefaults) as Record<string, unknown>;
    delete defaults['categoryRemap'];
    if (remap) defaults['categoryRemap'] = remap;
    const text = `${JSON.stringify(defaults, null, 2)}\n`;
    const data = { ...s.data, seedImportDefaults: text };
    const pins = { ...s.pins, defaultsSha256: sha256(text) };
    const verified = verifySeedInputs(s.bytes, pins, data);
    return { s, data, pins, verified, text };
  };
  const aboKey = (v: ReturnType<typeof verify>) =>
    v.selected.find((r) => r.record.source === 'abo')!.productKey;

  it('the schema stays strict and the field is optional', () => {
    const real = JSON.parse(SEED_DATA.seedImportDefaults) as Record<string, unknown>;
    expect(SeedImportDefaultsSchema.safeParse(real).success).toBe(true);
    const without = { ...real };
    delete without['categoryRemap'];
    expect(SeedImportDefaultsSchema.safeParse(without).success).toBe(true);
    expect(SeedImportDefaultsSchema.safeParse({ ...real, categoryRemap: { a: 1 } }).success).toBe(
      false,
    );
    expect(SeedImportDefaultsSchema.safeParse({ ...real, categoryRemaps: {} }).success).toBe(false);
  });
  it('moves the derived category and price only; recordSha256 keeps hashing the unmodified manifest record', () => {
    const plain = withRemap(undefined);
    const key = aboKey(plain.verified);
    const moved = withRemap({ [key]: 'yatak' });
    const a = deriveSeedMetadata(plain.verified, plain.s.imageFormats);
    const b = deriveSeedMetadata(moved.verified, moved.s.imageFormats);
    const ra = a.records.find((r) => r.productKey === key)!;
    const rb = b.records.find((r) => r.productKey === key)!;
    expect(ra.categorySlug).toBe('sehpa');
    expect(rb.categorySlug).toBe('yatak');
    const band = JSON.parse(moved.text).leaves.yatak.priceTry as { min: number; max: number };
    expect(rb.price).toBeGreaterThanOrEqual(band.min);
    expect(rb.price).toBeLessThanOrEqual(band.max);
    expect(rb.recordSha256).toBe(ra.recordSha256);
    expect(rb.recordSha256).toBe(
      sha256(stableJson(moved.verified.selected.find((r) => r.productKey === key)!.record)),
    );
    // The manifest record itself still says `sehpa`; only the other fields of this record and the manifest part move.
    expect(moved.verified.selected.find((r) => r.productKey === key)!.record.categorySlug).toBe(
      'sehpa',
    );
    expect({ ...rb, categorySlug: ra.categorySlug, price: ra.price }).toEqual(ra);
    expect(b.derivedFrom.manifestPartSha256).not.toBe(a.derivedFrom.manifestPartSha256);
    // The other records are untouched and the derivations of the moved record are self-consistent.
    expect(b.records.filter((r) => r.productKey !== key)).toEqual(
      a.records.filter((r) => r.productKey !== key),
    );
    const defaults = SeedImportDefaultsSchema.parse(JSON.parse(moved.text));
    expect(() =>
      assertMetadataDerivations(
        buildSeedMetadataFile(b, syntheticStage(moved.s, moved.verified)),
        defaults,
      ),
    ).not.toThrow();
  });
  it('refuses a leaf outside the defaults or the role table, and a leaf that does not allow the record mount', () => {
    const key = aboKey(withRemap(undefined).verified);
    const bad = (leaf: string) => {
      try {
        withRemap({ [key]: leaf });
      } catch (error) {
        return (error as Error).message;
      }
      return 'no error';
    };
    expect(bad('no-such-leaf')).toBe('category_remap_leaf_missing');
    expect(bad('perde')).toBe('category_remap_leaf_missing'); // not an object leaf of the defaults
    expect(bad('duvar-aplik')).toBe('category_remap_mount_mismatch'); // wall only, the record is a floor item
    expect(() => withRemap({ 'abo:family:unselected': 'yatak' })).not.toThrow(); // inert here, asserted on real data below
  });
  it('is applied to the committed metadata: every remapped key is there under its new leaf, inside that leaf band', () => {
    const defaults = SeedImportDefaultsSchema.parse(JSON.parse(SEED_DATA.seedImportDefaults));
    const remap = Object.entries(defaults.categoryRemap ?? {});
    expect(remap).toHaveLength(5);
    const loaded = loadSeedMetadata();
    for (const [key, leaf] of remap) {
      const record = loaded.file.records.find((r) => r.productKey === key);
      expect(record, key).toBeDefined();
      expect(record!.categorySlug).toBe(leaf);
      expect(record!.price).toBeGreaterThanOrEqual(defaults.leaves[leaf]!.priceTry.min);
      expect(record!.price).toBeLessThanOrEqual(defaults.leaves[leaf]!.priceTry.max);
    }
    // Nothing else sits in the headboard leaf, and the light fixtures carry their reviewed types.
    expect(loaded.file.records.filter((r) => r.categorySlug === 'yatak-basligi')).toHaveLength(0);
    const typed = (leaf: string) =>
      loaded.file.records.filter((r) => r.categorySlug === leaf).map((r) => r.fixtureType);
    for (const leaf of ['plafonyer', 'tavan-vantilatoru'])
      expect(new Set(typed(leaf)), leaf).toEqual(new Set(['PENDANT']));
    expect(typed('plafonyer')).toHaveLength(3);
    expect(typed('tavan-vantilatoru')).toHaveLength(2);
  });
});

describe('assetFactsViolations extraction', () => {
  it('equals the gate reasons for the gate fixtures and keeps dimsMatch behaviour', () => {
    const s = seedScenario();
    const record = s.manifests.flatMap((m) => m.records).find((r) => r.source === 'abo')!;
    const origin = ROLES['sehpa']!.originRules.floor!.abo;
    expect(assetFactsViolations(record.primary!, 'primary', origin, DEFAULT_LIMITS)).toEqual([]);
    expect(
      assetFactsViolations(
        record.mobile as never,
        'mobile',
        origin,
        DEFAULT_LIMITS,
        record.primary,
      ),
    ).toEqual([]);
    const bad = {
      ...record.primary!,
      bytes: DEFAULT_LIMITS.maxFileBytes + 1,
      triangles: DEFAULT_LIMITS.maxTriangles + 1,
      maxTexturePx: DEFAULT_LIMITS.maxTexturePx + 1,
      unreadableTexture: true,
      pbr: { everyPrimitiveHasMaterial: false, unlit: false, materialCount: 0, primitiveCount: 0 },
      bounds: {
        min: [0.2, 0.2, 0.2] as [number, number, number],
        max: [1, 1, 1] as [number, number, number],
      },
    };
    expect(assetFactsViolations(bad, 'primary', origin, DEFAULT_LIMITS)).toEqual([
      'primary_bytes',
      'primary_triangles',
      'unreadable_texture',
      'primary_texture',
      'primary_pbr_missing',
      'primary_origin',
    ]);
    expect(
      assetFactsViolations({ ...bad, triangles: 0 }, 'mobile', origin, DEFAULT_LIMITS),
    ).toContain('mobile_no_geometry');
    // Mobile bounds are compared with the primary through dimsMatch.
    const wider = {
      ...(record.mobile as never),
      bounds: { min: [-1, 0, -1], max: [1, 1, 1] },
    } as never;
    expect(assetFactsViolations(wider, 'mobile', null, DEFAULT_LIMITS, record.primary)).toContain(
      'mobile_bounds_mismatch',
    );
    expect(
      dimsMatch(
        { width: 1, depth: 1, height: 1 },
        { width: 1.04, depth: 1, height: 1 },
        DEFAULT_LIMITS,
      ),
    ).toBe(true);
    expect(
      dimsMatch(
        { width: 1, depth: 1, height: 1 },
        { width: 1.2, depth: 1, height: 1 },
        DEFAULT_LIMITS,
      ),
    ).toBe(false);
  });
  it('every violation code the helper emits is a reason the gate emits for the same asset', () => {
    const s = seedScenario();
    const manifests = structuredClone(s.manifests);
    const record = manifests.flatMap((m) => m.records).find((r) => r.source === 'abo')!;
    record.primary!.triangles = DEFAULT_LIMITS.maxTriangles + 1;
    record.primary!.pbr.unlit = true;
    (record.mobile as { maxTexturePx: number }).maxTexturePx = 4096;
    const gate = evaluateGate(
      manifests,
      s.selection,
      DEFAULT_LIMITS,
      ROLES,
      LEAVES,
      s.pins.finalManifestSha256,
    );
    const reasons = gate.records.find((r) => r.id === `abo:${record.modelId}`)!.reasons;
    const origin = ROLES['sehpa']!.originRules.floor!.abo;
    const direct = [
      ...assetFactsViolations(record.primary!, 'primary', origin, DEFAULT_LIMITS),
      ...assetFactsViolations(
        record.mobile as never,
        'mobile',
        origin,
        DEFAULT_LIMITS,
        record.primary,
      ),
    ];
    expect(direct.length).toBeGreaterThan(0);
    for (const code of direct) expect(reasons).toContain(code);
  });
});

describe('package entries and sizes (R2-3)', () => {
  const dist = (name: string) =>
    new URL(`../${process.env.CATALOG_MANIFEST_DIST ?? 'dist'}/${name}`, import.meta.url);
  const built = existsSync(dist('seed-import.js'));
  // Strings only the embedded data holds (a selected model id of r3, the defaults revision, a role key).
  const r3 = JSON.parse(SEED_DATA.selectionR3) as { records: { modelId: string }[] };
  const embeddedMarkers = [
    r3.records[100]!.modelId,
    'cv2-14-defaults-2',
    '"ayakkabilik-portmanto"',
  ];
  // Run after `pnpm build`; the verification step builds first.
  it.skipIf(!built)(
    'dist/index.* contain none of the embedded constants and stay under their cap',
    () => {
      for (const name of ['index.js', 'index.cjs']) {
        const text = readFileSync(dist(name), 'utf8');
        for (const marker of embeddedMarkers) expect(text).not.toContain(marker);
        expect(text).not.toContain('SEED_IMPORT_PINS');
        expect(statSync(dist(name)).size).toBeLessThan(195_000); // CV2-16g3a: +~5 KB in index.cjs (G3a curtain tables, textile origin rule and set test used by the gate), 186 -> 191.8 KB; CV2-16d1: +2.7 KB (glass contract, 16d0a columns, kind map), 179.1 -> 181.8 KB; CV2-05f1b/05f3: code growth (gate profile, additions, r4 loaders, families universe), not embedded data; CV2-16d1-lite: +7.4 KB (opening rules, pinned opening fixture set), 171.5 -> 179.1 KB
      }
    },
  );
  it.skipIf(!built)(
    'no module reachable from dist/index.* carries embedded data (graph level)',
    () => {
      const local = /(?:from\s*|require\()\s*["']\.\/([^"']+\.c?js)["']/g;
      for (const entry of ['index.js', 'index.cjs']) {
        const seen = new Set<string>();
        const queue = [entry];
        while (queue.length) {
          const name = queue.pop()!;
          if (seen.has(name)) continue;
          seen.add(name);
          expect(name).not.toMatch(/^seed-import/);
          const text = readFileSync(dist(name), 'utf8');
          for (const marker of embeddedMarkers) expect(text).not.toContain(marker);
          for (const match of text.matchAll(local)) queue.push(match[1]!);
        }
        expect(seen.size).toBeGreaterThanOrEqual(1);
      }
    },
  );
  // CV2-05b-3 (CV2-05b-1-validation Q-d): the cap is 400 KB without the committed metadata and is raised by
  // the metadata size (hard cap 1.5 MB, escaped twice in js/cjs sources) in the commit that embeds it.
  const metadataBytes =
    (SEED_METADATA_BYTES === null ? 0 : Buffer.byteLength(SEED_METADATA_BYTES)) +
    (SEED_HEIGHTMAPS_BYTES === null ? 0 : Buffer.byteLength(SEED_HEIGHTMAPS_BYTES));
  const entryCap = 400_000 + (metadataBytes ? 2 * metadataBytes + 50_000 : 0);
  it.skipIf(!built)('the seed-import entry carries the data and stays under its cap', () => {
    for (const name of ['seed-import.js', 'seed-import.cjs']) {
      const text = readFileSync(dist(name), 'utf8');
      for (const marker of embeddedMarkers) expect(text).toContain(marker);
      expect(statSync(dist(name)).size).toBeLessThan(entryCap);
    }
  });
  it('the raised cap applies only when the metadata is embedded', () => {
    expect(entryCap).toBe(metadataBytes ? 400_000 + 2 * metadataBytes + 50_000 : 400_000);
  });
  it('the subpath export and tsup entry exist and index.ts does not re-export the importer', () => {
    const pkg = JSON.parse(file('package.json'));
    expect(pkg.exports['./seed-import']).toMatchObject({
      import: './dist/seed-import.js',
      require: './dist/seed-import.cjs',
      types: './dist/seed-import.d.ts',
    });
    expect(file('tsup.config.ts')).toContain("'src/seed-import.ts'");
    const index = file('src/index.ts');
    expect(index).not.toMatch(/seed-import|seed-data/);
    // The inspector bundle entry never reaches the embedded data.
    expect(
      readFileSync(
        new URL('../../../apps/worker/src/catalog/bundle-entry.ts', import.meta.url),
        'utf8',
      ),
    ).not.toMatch(/seed-import|seed-data/);
  });
});

describe('type-level guard', () => {
  it('SeedImportPins can be injected (synthetic pins)', () => {
    const s = seedScenario();
    const pins: SeedImportPins = s.pins;
    expect(pins.selection.total).toBe(3);
  });
});

/** Synthetic stage output for a scenario: valid height maps, a derived mobile for each pending record. */
function syntheticStage(
  s: ReturnType<typeof seedScenario>,
  v: ReturnType<typeof verify>,
  overrides: Partial<Stage> = {},
): Stage {
  const cell = { n: 2, min: [0, 0, null, null], max: [0.5, 0.6, null, null] };
  const records: Stage['records'] = {};
  const derived: Stage['derived'] = {};
  for (const r of v.selected) {
    const rec = r.record;
    if (r.mobilePending) {
      derived[r.modelKey] = {
        sha256: 'd'.repeat(64),
        bytes: 4321,
        triangles: 900,
        maxTexturePx: 512,
        bounds: { min: [-0.3, 0, -0.29], max: [0.3, 0.85, 0.29] },
      };
      records[r.modelKey] = { heightMap: cell, mobile: { sha256: 'd'.repeat(64), bytes: 4321 } };
    } else {
      const mobile = rec.mobile as { sha256: string; bytes: number };
      records[r.modelKey] = {
        heightMap: cell,
        mobile: { sha256: mobile.sha256, bytes: mobile.bytes },
      };
    }
  }
  return StageSchema.parse({
    schemaVersion: 1,
    inputs: {
      manifestsSha256: v.hashes.manifests,
      registrySha256: v.hashes.registry,
      reportSha256: v.hashes.report,
      defaultsSha256: v.hashes.defaults,
      bundleSha256: 'b'.repeat(64),
    },
    records,
    derived,
    imageFormats: s.imageFormats,
    ...overrides,
  });
}

describe('seed metadata file (05b-3 generate, R2-2)', () => {
  const build = () => {
    const s = seedScenario();
    const v = verify(s);
    const pure = deriveSeedMetadata(v, s.imageFormats);
    const stage = syntheticStage(s, v);
    const file = buildSeedMetadataFile(pure, stage);
    const maps = buildSeedHeightMaps(pure, stage);
    const bytes = serializeSeedMetadata(file);
    const mapBytes = serializeHeightMaps(maps);
    const pins: SeedImportPins = {
      ...s.pins,
      seedMetadataSha256: sha256(bytes),
      seedHeightMapsSha256: sha256(mapBytes),
    };
    return { s, v, pure, stage, file, maps, bytes, mapBytes, pins };
  };
  it('is deterministic and carries the derived mobile (height maps are the sibling file), and nothing private', () => {
    const a = build();
    const b = build();
    expect(a.bytes).toBe(b.bytes);
    expect(a.bytes.endsWith('}\n')).toBe(true);
    // Round-trips through JSON.parse to the same value; height maps stay on one line each.
    expect(JSON.parse(a.bytes)).toEqual(JSON.parse(JSON.stringify(a.file)));
    expect(a.mapBytes).toContain('"max": [0.5,0.6,null,null]');
    expect(a.bytes).not.toMatch(/heightMap|height_map/i);
    const sam = a.file.records.find((r) => r.source === 'renoda-sam3d')!;
    expect(sam.mobile).toMatchObject({ sha256: 'd'.repeat(64), bytes: 4321 });
    expect(sam.mobile.derived).toMatchObject({ triangles: 900, maxTexturePx: 512 });
    expect(Object.values(a.maps.maps).every((m) => m.n === 2)).toBe(true);
    expect(a.maps.manifestPartSha256).toBe(a.file.derivedFrom.manifestPartSha256);
    expect(a.mapBytes).toBe(build().mapBytes);
    expect(a.bytes).not.toMatch(/private/i);
    expect(a.bytes).not.toMatch(/receipt|sourceArtifacts|a09\/|\/home\/|renoda-veri/);
    expect(a.bytes).not.toContain('Rivet');
    expect(Buffer.byteLength(a.bytes)).toBeLessThan(SEED_METADATA_MAX_BYTES);
  });
  it('its manifest part is exactly the pure derivation (the live re-derivation sub-hash)', () => {
    const { pure, file } = build();
    expect(stableJson(manifestPartOf(file))).toBe(stableJson(pure));
    expect(file.derivedFrom.manifestPartSha256).toBe(pure.derivedFrom.manifestPartSha256);
  });
  it('merge refuses missing, extra and inconsistent stage records by stable code', () => {
    const { s, v, pure, stage } = build();
    const without = structuredClone(stage);
    delete without.records[Object.keys(without.records)[0]!];
    expect(code(() => buildSeedMetadataFile(pure, without))).toBe('stage_record_missing');
    const extra = structuredClone(stage);
    extra.records['abo:model:nope'] = Object.values(stage.records)[0]!;
    expect(code(() => buildSeedMetadataFile(pure, extra))).toBe('stage_record_extra');
    const noDerived = syntheticStage(s, v, { derived: {} });
    expect(code(() => buildSeedMetadataFile(pure, noDerived))).toBe('stage_derived_missing');
    const wrongDerived = structuredClone(stage);
    const pendingKey = Object.keys(wrongDerived.derived)[0]!;
    wrongDerived.records[pendingKey]!.mobile.bytes += 1;
    expect(code(() => buildSeedMetadataFile(pure, wrongDerived))).toBe('stage_mobile_mismatch');
    const extraDerived = structuredClone(stage);
    extraDerived.derived[Object.keys(stage.records).find((k) => !stage.derived[k])!] =
      Object.values(stage.derived)[0]!;
    expect(code(() => buildSeedMetadataFile(pure, extraDerived))).toBe('stage_derived_extra');
    // An A mobile whose facts differ from the manifest (a swapped file) is refused too.
    const swapped = structuredClone(stage);
    const aboKey = Object.keys(swapped.records).find((k) => !swapped.derived[k])!;
    swapped.records[aboKey]!.mobile.sha256 = 'e'.repeat(64);
    expect(code(() => buildSeedMetadataFile(pure, swapped))).toBe('stage_mobile_mismatch');
  });
  it('height map shape is validated (m6)', () => {
    const ok = { n: 2, min: [0, 0, null, null], max: [1, 1, null, null] };
    expect(HeightMapSchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      { ...ok, n: 3 },
      { ...ok, min: [0, 0, null] },
      { ...ok, max: [1, 1, 1, null] },
      { ...ok, min: [2, 0, null, null] },
      { ...ok, min: [0, 0, null, Number.NaN] },
      { n: 0, min: [], max: [] },
      { ...ok, extra: 1 },
    ])
      expect(HeightMapSchema.safeParse(bad).success).toBe(false);
  });
  it('loadSeedMetadata checks pin, size, schema, manifest part and input binding', () => {
    const { s, file, maps, bytes, mapBytes, pins } = build();
    expect(loadSeedMetadata(bytes, pins, s.data, mapBytes).file).toEqual(file);
    expect(code(() => loadSeedMetadata(null, pins, s.data, mapBytes))).toBe(
      'seed_metadata_unavailable',
    );
    expect(code(() => loadSeedMetadata(bytes, pins, s.data, null))).toBe(
      'seed_metadata_unavailable',
    );
    expect(code(() => loadSeedMetadata(bytes, s.pins, s.data, mapBytes))).toBe(
      'seed_metadata_unpinned',
    );
    expect(code(() => loadSeedMetadata(bytes + ' ', pins, s.data, mapBytes))).toBe(
      'input_pin_mismatch:seed_metadata',
    );
    const huge = 'x'.repeat(SEED_METADATA_MAX_BYTES + 1);
    expect(
      code(() =>
        loadSeedMetadata(huge, { ...pins, seedMetadataSha256: sha256(huge) }, s.data, mapBytes),
      ),
    ).toBe('seed_metadata_too_large');
    // Re-pinned tampering is still caught by the structural checks.
    const tamper = (mutate: (f: typeof file) => void) => {
      const copy = structuredClone(file);
      mutate(copy);
      const text = serializeSeedMetadata(copy);
      return code(() =>
        loadSeedMetadata(text, { ...pins, seedMetadataSha256: sha256(text) }, s.data, mapBytes),
      );
    };
    expect(tamper((f) => (f.records[0]!.price += 50))).toBe('metadata_manifest_part_mismatch');
    expect(tamper((f) => (f.derivedFrom.manifestsSha256 = 'f'.repeat(64)))).toBe(
      'metadata_inputs_mismatch',
    );
    expect(tamper((f) => f.records.pop())).toBe('metadata_manifest_part_mismatch');
    expect(
      tamper((f) => {
        f.records.pop();
        f.derivedFrom.manifestPartSha256 = sha256(stableJson(manifestPartOf(f).records));
      }),
    ).toBe('selected_count_mismatch');
    expect(
      code(() =>
        loadSeedMetadata(
          bytes,
          { ...pins, selection: { ...pins.selection, total: 99 } },
          s.data,
          mapBytes,
        ),
      ),
    ).toBe('selected_count_mismatch');
    // A height map change is a different pin of the sibling file, so it cannot ride along; a map for another
    // manifest part, or with a missing model, is refused even when re-pinned.
    const hm = structuredClone(maps);
    hm.maps[Object.keys(hm.maps)[0]!]!.max[0] = 9;
    expect(sha256(serializeHeightMaps(hm))).not.toBe(pins.seedHeightMapsSha256);
    expect(code(() => loadSeedMetadata(bytes, pins, s.data, serializeHeightMaps(hm)))).toBe(
      'input_pin_mismatch:seed_heightmaps',
    );
    const rePin = (m: typeof maps) => {
      const t = serializeHeightMaps(m);
      return code(() =>
        loadSeedMetadata(bytes, { ...pins, seedHeightMapsSha256: sha256(t) }, s.data, t),
      );
    };
    const foreign = structuredClone(maps);
    foreign.manifestPartSha256 = 'f'.repeat(64);
    expect(rePin(foreign)).toBe('metadata_heightmaps_mismatch');
    const missing = structuredClone(maps);
    delete missing.maps[Object.keys(missing.maps)[0]!];
    expect(rePin(missing)).toBe('metadata_heightmaps_mismatch');
  });
  it('re-derives every id, key, slug, anchor, fixture type, price and vendor (m6), and the key shape is enforced', () => {
    const { s, file, maps, mapBytes, pins } = build();
    const defaults = loadSeedMetadata(serializeSeedMetadata(file), pins, s.data, mapBytes).defaults;
    // Each tamper is re-stamped (manifest-part hash in both files, both pins), so only the structural checks can catch it.
    const tamper = (mutate: (f: typeof file) => void) => {
      const copy = structuredClone(file);
      mutate(copy);
      copy.derivedFrom.manifestPartSha256 = sha256(stableJson(manifestPartOf(copy).records));
      const text = serializeSeedMetadata(copy);
      const restamped = { ...maps, manifestPartSha256: copy.derivedFrom.manifestPartSha256 };
      const mapsText = serializeHeightMaps(restamped);
      return code(() =>
        loadSeedMetadata(
          text,
          { ...pins, seedMetadataSha256: sha256(text), seedHeightMapsSha256: sha256(mapsText) },
          s.data,
          mapsText,
        ),
      );
    };
    const otherUuid = 'aaaaaaaa-aaaa-5aaa-8aaa-aaaaaaaaaaaa';
    expect(tamper((f) => (f.records[0]!.price += 50))).toBe('metadata_derivation_mismatch');
    expect(tamper((f) => (f.records[0]!.slug = 'other-slug-12345678'))).toBe(
      'metadata_derivation_mismatch',
    );
    expect(tamper((f) => (f.records[0]!.anchorType = 'WALL'))).toBe('metadata_derivation_mismatch');
    expect(tamper((f) => (f.records[0]!.vendorSlug = 'renoda-studyo'))).toBe(
      'metadata_derivation_mismatch',
    );
    expect(tamper((f) => (f.records[0]!.fixtureType = 'SPOT'))).toBe(
      'metadata_derivation_mismatch',
    );
    expect(tamper((f) => (f.records[0]!.ids.productId = otherUuid))).toBe(
      'metadata_derivation_mismatch',
    );
    expect(
      tamper((f) => (f.records[0]!.primary.key = `products/${otherUuid}/assets/${otherUuid}.glb`)),
    ).toBe('metadata_derivation_mismatch');
    // A key outside the committed shape is refused by the schema itself.
    for (const bad of [
      'products/../../etc/passwd',
      'other/x.glb',
      `products/${otherUuid}/assets/../x.glb`,
    ]) {
      const copy = structuredClone(file);
      copy.records[0]!.images[0]!.key = bad;
      expect(SeedMetadataFileSchema.safeParse(copy).success, bad).toBe(false);
    }
    expect(() => assertMetadataDerivations(file, defaults)).not.toThrow();
  });
  it('binds the bundle-path stage output to the committed pin (M1): tampered derived sha, height map, nothing before the pin exists', () => {
    const { s, v, stage, bytes, mapBytes, pins } = build();
    expect(() => assertStageBoundToMetadata(v, stage, bytes, pins, s.data, mapBytes)).not.toThrow();
    // Before the metadata exists (pin null) there is nothing to bind.
    expect(() => assertStageBoundToMetadata(v, stage, null, s.pins, s.data)).not.toThrow();
    const pendingKey = Object.keys(stage.derived)[0]!;
    const derived = structuredClone(stage);
    derived.derived[pendingKey]!.sha256 = 'e'.repeat(64);
    derived.records[pendingKey]!.mobile.sha256 = 'e'.repeat(64);
    expect(code(() => assertStageBoundToMetadata(v, derived, bytes, pins, s.data, mapBytes))).toBe(
      'stage_metadata_mismatch',
    );
    const heights = structuredClone(stage);
    heights.records[Object.keys(heights.records)[0]!]!.heightMap.max[0] = 0.9;
    expect(code(() => assertStageBoundToMetadata(v, heights, bytes, pins, s.data, mapBytes))).toBe(
      'stage_metadata_mismatch',
    );
    // A pin with missing bytes is not silently skipped.
    expect(code(() => assertStageBoundToMetadata(v, stage, null, pins, s.data, mapBytes))).toBe(
      'seed_metadata_unavailable',
    );
  });
  it('plans from the metadata equal the plan from verified inputs (classes, keys, upload plan)', () => {
    const { s, v, file, bytes, mapBytes, pins } = build();
    const metadata = loadSeedMetadata(bytes, pins, s.data, mapBytes);
    const snapshot = openSnapshot(s);
    const fromVerified = planSeedImport({
      verified: v,
      imageFormats: s.imageFormats,
      snapshot,
      derivedMobile: Object.fromEntries(
        Object.entries(syntheticStage(s, v).derived).map(([k, d]) => [
          k,
          { sha256: d.sha256, bytes: d.bytes },
        ]),
      ),
    });
    const fromMetadata = planSeedImport({ metadata, imageFormats: {}, snapshot });
    expect(fromMetadata.counts).toEqual({ CREATE: 3, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(fromMetadata.uploadPlanSha256).toBe(fromVerified.uploadPlanSha256);
    expect(fromMetadata.inputs).toEqual(fromVerified.inputs);
    const strip = (p: typeof fromVerified) =>
      p.records.map(({ familyOriginalKey: _f, ...rest }) => rest);
    expect(strip(fromMetadata)).toEqual(strip(fromVerified));
    // Same record hash local and live; the original ABO key is never in the committed file.
    expect(fromMetadata.records.every((r) => r.familyOriginalKey === null)).toBe(true);
    expect(planSourceOf({ metadata, imageFormats: {} }).staged).not.toBeNull();
    expect(file.records).toHaveLength(3);
    expect(() => planSeedImport({ imageFormats: {} })).toThrow('plan_input_invalid');
    expect(() => planSeedImport({ verified: v, metadata, imageFormats: {} })).toThrow(
      'plan_input_invalid',
    );
  });
  it('CV2-16d1-lite: a door record plans CREATE, then NOOP with record_sha256 unchanged on re-apply; opening_spec_* guards hold', () => {
    const { s, bytes, mapBytes, pins } = build();
    const loaded = loadSeedMetadata(bytes, pins, s.data, mapBytes);
    const door = (patch: Record<string, unknown>) => {
      const file = structuredClone(loaded.file);
      Object.assign(file.records[0]!, {
        categorySlug: 'kapi',
        mount: 'wall',
        anchorType: 'WALL',
        opening: { type: 'DOOR', operation: 'SINGLE_LEAF', nominal: { width: 0.9, height: 2.1 } },
        ...patch,
      });
      return { ...loaded, file };
    };
    const open = openSnapshot(s);
    const key = loaded.file.records[0]!;
    const first = planSeedImport({ metadata: door({}), imageFormats: {}, snapshot: open });
    const created = first.records.find((r) => r.productKey === key.productKey)!;
    expect(created).toMatchObject({ class: 'CREATE', anchorType: 'WALL' });
    const bound = openSnapshot(s, {
      boundProducts: { [created.productKey]: { productId: created.productId } },
      boundModels: {
        [created.modelKey]: { productKey: created.productKey, recordSha256: created.recordSha256 },
      },
    });
    const again = planSeedImport({ metadata: door({}), imageFormats: {}, snapshot: bound });
    const noop = again.records.find((r) => r.productKey === key.productKey)!;
    expect(noop).toMatchObject({ class: 'NOOP', code: null });
    expect(noop.recordSha256).toBe(created.recordSha256);
    // The committed row must still match its category and wall anchor.
    const check = (patch: Record<string, unknown>) =>
      assertMetadataDerivations(door(patch).file, loaded.defaults);
    expect(() => check({ anchorType: 'FLOOR', mount: 'floor' })).toThrow(
      'metadata_derivation_mismatch',
    );
    expect(() => check({ categorySlug: 'pencere' })).toThrow('metadata_derivation_mismatch');
    expect(() => check({ opening: undefined })).toThrow('metadata_derivation_mismatch');
  });
  it('pinSeedMetadataSource rewrites exactly the marked line and refuses anything else', () => {
    const source = readFileSync(new URL('./seed-import.ts', import.meta.url), 'utf8');
    const sha = 'a'.repeat(64);
    const maps = 'c'.repeat(64);
    const pinned = pinSeedMetadataSource(source, sha, maps);
    expect(pinned).toContain(`seedMetadataSha256: '${sha}',`);
    expect(pinned).toContain(`seedHeightMapsSha256: '${maps}',`);
    expect(pinSeedMetadataSource(pinned, 'b'.repeat(64), maps)).toContain(`'${'b'.repeat(64)}'`);
    expect(pinned.split('\n').length).toBe(source.split('\n').length);
    expect(code(() => pinSeedMetadataSource('no marker', sha, maps))).toBe('pin_marker_missing');
    expect(code(() => pinSeedMetadataSource(source, 'xyz', maps))).toBe('invalid_pin');
  });
  it('the committed files, when present, equal the embedded bytes and their pins (no half-committed state)', () => {
    const metaPath = new URL('../data/seed-v2-metadata.json', import.meta.url);
    const mapsPath = new URL('../data/seed-v2-heightmaps.json', import.meta.url);
    if (!existsSync(metaPath) && !existsSync(mapsPath)) {
      expect(SEED_METADATA_BYTES).toBeNull();
      expect(SEED_HEIGHTMAPS_BYTES).toBeNull();
      expect(SEED_IMPORT_PINS.seedMetadataSha256).toBeNull();
      expect(SEED_IMPORT_PINS.seedHeightMapsSha256).toBeNull();
      return;
    }
    const text = readFileSync(metaPath, 'utf8');
    const maps = readFileSync(mapsPath, 'utf8');
    expect(SEED_METADATA_BYTES).toBe(text);
    expect(SEED_HEIGHTMAPS_BYTES).toBe(maps);
    expect(SEED_IMPORT_PINS.seedMetadataSha256).toBe(sha256(text));
    expect(SEED_IMPORT_PINS.seedHeightMapsSha256).toBe(sha256(maps));
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(SEED_METADATA_MAX_BYTES);
    expect(Buffer.byteLength(maps)).toBeLessThanOrEqual(SEED_METADATA_MAX_BYTES);
    expect(text).not.toMatch(/"private_?name"|receipt|a09\/|\/home\/|renoda-veri/i);
    expect(loadSeedMetadata().file.records).toHaveLength(SEED_IMPORT_PINS.selection.total);
  });
});

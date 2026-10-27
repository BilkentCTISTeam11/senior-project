import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
  deriveSeedMetadata,
  imageFormatFromMagic,
  planSeedImport,
  seedIds,
  seedObjectKeys,
  seedProductDefaults,
  seedSlug,
  SeedImportDefaultsSchema,
  SeedImportPlanSchema,
  SeedMetadataSchema,
  SEED_IMPORT_PINS,
  uuid5,
  verifySeedInputs,
  type SeedImportPins,
} from './seed-import';
import { SEED_DATA } from './seed-data';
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
    expect(sha256(file('../../seed/catalog.json'))).toBe(
      '462385fdc50af587a824499572eb18b575832ea20f4f2082a0c13158f8d30cc3',
    );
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
  it('the defaults file covers every object leaf, plafonyer is NONE, prices are step-50', () => {
    const defaults = SeedImportDefaultsSchema.parse(JSON.parse(SEED_DATA.seedImportDefaults));
    const objects = Object.entries(ROLES)
      .filter(([, v]) => v.role === 'object')
      .map(([k]) => k)
      .sort();
    expect(Object.keys(defaults.leaves).sort()).toEqual(objects);
    expect(defaults.leaves['plafonyer']!.fixtureType).toBe('NONE');
    expect(defaults.leaves['avize-sarkit']!.fixtureType).toBe('CHANDELIER');
    expect(defaults.leaves['lambader']!.fixtureType).toBe('FLOOR_LAMP');
    expect(defaults.leaves['masa-lambasi']!.fixtureType).toBe('TABLE_LAMP');
    expect(defaults.leaves['duvar-aplik']!.fixtureType).toBe('SCONCE');
    expect(
      Object.entries(defaults.leaves).filter(([, v]) => v.fixtureType !== 'NONE'),
    ).toHaveLength(4);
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
  it('prices: deterministic, step 50, inside the leaf range; plafonyer NONE and lamps typed', () => {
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
    expect(seedProductDefaults('k', 'plafonyer', defaults).fixtureType).toBe('NONE');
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
    expect(row(run({ placementRules: { ...base.placementRules, [slug]: [] } }))).toMatchObject({
      class: 'BLOCK',
      code: 'placement_anchor_not_allowed',
    });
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
  const dist = (name: string) => new URL(`../dist/${name}`, import.meta.url);
  const built = existsSync(dist('seed-import.js'));
  // Strings only the embedded data holds (a selected model id of r3, the defaults revision, a role key).
  const r3 = JSON.parse(SEED_DATA.selectionR3) as { records: { modelId: string }[] };
  const embeddedMarkers = [
    r3.records[100]!.modelId,
    'cv2-05b-defaults-1',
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
        expect(statSync(dist(name)).size).toBeLessThan(160_000);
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
  it.skipIf(!built)('the seed-import entry carries the data and stays under its cap', () => {
    for (const name of ['seed-import.js', 'seed-import.cjs']) {
      const text = readFileSync(dist(name), 'utf8');
      for (const marker of embeddedMarkers) expect(text).toContain(marker);
      expect(statSync(dist(name)).size).toBeLessThan(400_000);
    }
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

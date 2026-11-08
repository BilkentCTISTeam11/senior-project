import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OPENING_FIXTURE_SET, stableJson } from '@keyif/catalog-manifest';
import {
  OPENING_DELTA_PINS,
  OPENING_DELTA_OBJECT_COUNT,
  loadOpeningDefaults,
  verifyOpeningDelta,
} from '@keyif/catalog-manifest/opening-delta';
import { planSeedImport, SEED_IMPORT_PINS } from '@keyif/catalog-manifest/seed-import';
import { deltaPins, verifiedOpeningScenario } from '../catalog/testing/opening-fixtures.js';

const data = (name: string) =>
  readFileSync(new URL(`../../../../packages/catalog-manifest/data/${name}`, import.meta.url));
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};

describe('CV2-16g1a verifyOpeningDelta (spike: shared pins untouched)', () => {
  it('fails closed while the pin slots are unfilled (the default pins)', async () => {
    const { bytes } = await verifiedOpeningScenario();
    expect(code(() => verifyOpeningDelta(bytes))).toBe('opening_delta_unpinned');
    expect(
      Object.entries(OPENING_DELTA_PINS)
        .filter(([, v]) => v === null)
        .map(([k]) => k),
    ).toEqual([
      'openingsSourcesSha256',
      'selectionSha256',
      'manifestSha256',
      'freezeReportSha256',
      'fixReceiptsSha256',
      'handoffSha256',
      'uploadPlanSha256',
    ]);
  });

  it('verifies the 15 synthetic records and plans 15 CREATE with 60 pinned objects, no shared pin involved', async () => {
    const { delta } = await verifiedOpeningScenario();
    expect(delta.verified.selected).toHaveLength(15);
    const plan = planSeedImport({ verified: delta.verified, imageFormats: delta.imageFormats });
    // No snapshot: every record BLOCKs on the missing category, but the plan is fully derived.
    expect(plan.records).toHaveLength(15);
    expect(plan.uploadPlan).toHaveLength(OPENING_DELTA_OBJECT_COUNT);
    expect(plan.vendors.map((v) => v.slug)).toEqual(['renoda-studyo']);
    expect(plan.inputs.defaultsSha256).toBe(OPENING_DELTA_PINS.defaultsSha256);
    for (const record of plan.records) {
      expect(record.anchorType).toBe('WALL');
      expect(record.fixtureType).toBe('NONE');
      expect(record.productKey).toMatch(/^renoda-fixture:family:[a-f0-9]{32}$/);
      expect(record.price % 50).toBe(0);
    }
    const prices = Object.fromEntries(
      delta.verified.selected.map((s) => [
        s.record.modelId,
        plan.records.find((r) => r.productKey === s.productKey)!.price,
      ]),
    );
    expect(prices).toEqual(loadOpeningDefaults().productPrices);
    // 5 looks x (76 + 86 + 96): the 15 prices of spec section 3.5 add to 95,500
    expect(Object.values(prices).reduce((a, b) => a + b, 0)).toBe(95_500);
  });

  it('edits no shared pin: the shared data files still hash to their pins', () => {
    expect(sha(data('seed-import-defaults.json'))).toBe(SEED_IMPORT_PINS.defaultsSha256);
    expect(sha(data('category-roles.json'))).toBe(SEED_IMPORT_PINS.categoryRolesSha256);
    expect(sha(data('canonical-leaves.json'))).toBe(SEED_IMPORT_PINS.canonicalLeavesSha256);
    expect(sha(data('seed-import-defaults-cv216.json'))).toBe(
      '79a2ab2671bff20535e39251c3fb5c839f77da1847fd3feba85659f1610d7d21',
    );
    expect(sha(data('selection-r2-sources/fixture-sources.json'))).toBe(
      '071f4d4d80edd5f21b6d0cb1bef63865baaa6093d07aa01b0874089664c22e3e',
    );
    // the overlay is its own pinned file
    expect(sha(data('seed-import-defaults-openings.json'))).toBe(OPENING_DELTA_PINS.defaultsSha256);
  });

  it('refuses a changed input byte for every pinned file', async () => {
    const { bytes, pins } = await verifiedOpeningScenario();
    const tamper = (b: Uint8Array) => Buffer.concat([Buffer.from(b), Buffer.from('\n')]);
    for (const [key, name] of [
      ['manifest', 'manifest'],
      ['selection', 'selection'],
      ['freezeReport', 'freeze_report'],
      ['openingsSources', 'openings_sources'],
      ['fixReceipts', 'fix_receipts'],
    ] as const)
      expect(code(() => verifyOpeningDelta({ ...bytes, [key]: tamper(bytes[key]) }, pins))).toBe(
        `input_pin_mismatch:${name}`,
      );
    expect(
      code(() => verifyOpeningDelta(bytes, { ...pins, uploadPlanSha256: 'a'.repeat(64) })),
    ).toBe('input_pin_mismatch:upload_plan');
  });

  it('enforces validateOpeningFixtureRows on the openings file (re-pinned mutations)', async () => {
    const { bytes, pins } = await verifiedOpeningScenario();
    const rows = JSON.parse(Buffer.from(bytes.openingsSources).toString('utf8')) as Record<
      string,
      unknown
    >[];
    const run = (mutated: unknown[]) => {
      const file = Buffer.from(JSON.stringify(mutated));
      return code(() =>
        verifyOpeningDelta(
          { ...bytes, openingsSources: file },
          { ...pins, openingsSourcesSha256: sha(file) },
        ),
      );
    };
    expect(run(rows.slice(1))).toBe('opening_fixture_selection_mismatch');
    expect(run([...rows, rows[0]])).toBe('opening_fixture_selection_mismatch');
    expect(run(rows.map((r, i) => (i ? r : { ...r, exclusion: 'opening_cv2_04' })))).toBe(
      'opening_fixture_selection_mismatch',
    );
    expect(run(rows.map((r, i) => (i ? r : { ...r, kind: 'window' })))).toBe(
      'opening_fixture_selection_mismatch',
    );
  });

  it('refuses a record whose measured glass disagrees with the reviewed expectation (re-pinned manifest)', async () => {
    const { bytes, pins, out } = await verifiedOpeningScenario();
    const manifest = JSON.parse(out.files.manifest) as {
      records: { modelId: string; opening: { glazed: boolean; glassMeshes: string[] } }[];
    }[];
    const door = manifest[0]!.records.find((r) => r.modelId === 'kapi-yarimcam-beyaz-86')!;
    door.opening.glazed = false;
    door.opening.glassMeshes = [];
    const file = Buffer.from(stableJson(manifest));
    const reason = code(() =>
      verifyOpeningDelta({ ...bytes, manifest: file }, { ...pins, manifestSha256: sha(file) }),
    );
    // the gate (glass material present but unlisted) or the expectation check stops it; either way it never verifies
    expect(['gate_recompute_mismatch', 'opening_glass_expectation']).toContain(reason);
  });

  it('refuses a mobile file that lost the primary glass (re-pinned manifest)', async () => {
    const { bytes, pins, out } = await verifiedOpeningScenario();
    const manifest = JSON.parse(out.files.manifest) as {
      records: {
        modelId: string;
        mobile: { primitiveMaterialNames: string[]; glassPrimitiveCount: number };
      }[];
    }[];
    const door = manifest[0]!.records.find((r) => r.modelId === 'kapi-yarimcam-beyaz-86')!;
    door.mobile.primitiveMaterialNames = ['Leaf'];
    door.mobile.glassPrimitiveCount = 0;
    const file = Buffer.from(stableJson(manifest));
    expect(
      code(() =>
        verifyOpeningDelta({ ...bytes, manifest: file }, { ...pins, manifestSha256: sha(file) }),
      ),
    ).toBe('opening_mobile_glass_mismatch');
  });

  it('image formats are an enum (jpeg|png|webp)', async () => {
    const { bytes, pins, out } = await verifiedOpeningScenario();
    const report = JSON.parse(out.files.freezeReport) as { imageFormats: Record<string, string> };
    const first = Object.keys(report.imageFormats)[0]!;
    report.imageFormats[first] = 'gif';
    const file = Buffer.from(stableJson(report));
    expect(() =>
      verifyOpeningDelta(
        { ...bytes, freezeReport: file },
        { ...pins, freezeReportSha256: sha(file) },
      ),
    ).toThrow();
  });

  it('validates the price overlay: band, multiples of 50, missing and extra keys', () => {
    const base = JSON.parse(data('seed-import-defaults-openings.json').toString()) as {
      productPrices: Record<string, number>;
    };
    const run = (mutate: (d: typeof base) => void) => {
      const copy = structuredClone(base);
      mutate(copy);
      return code(() => loadOpeningDefaults(JSON.stringify(copy)));
    };
    expect(run(() => undefined)).toBeNull();
    expect(run((d) => delete d.productPrices['kapi-duz-mese-86'])).toBe(
      'opening_price_missing',
    );
    expect(run((d) => (d.productPrices['door-extra'] = 5000))).toBe('opening_price_unknown');
    expect(run((d) => (d.productPrices['kapi-duz-mese-86'] = 5525))).toBe(
      'opening_price_invalid',
    );
    expect(run((d) => (d.productPrices['kapi-duz-mese-86'] = 3950))).toBe(
      'opening_price_invalid',
    );
    expect(run((d) => (d.productPrices['kapi-duz-mese-86'] = 12050))).toBe(
      'opening_price_invalid',
    );
    // within a look the prices must strictly increase with the leaf width
    expect(run((d) => (d.productPrices['kapi-duz-mese-96'] = 4500))).toBe(
      'opening_price_not_increasing',
    );
    expect(run((d) => (d.productPrices['kapi-amerikan6-beyaz-76'] = 6000))).toBe(
      'opening_price_not_increasing',
    );
    expect(Object.keys(base.productPrices).sort()).toEqual(Object.keys(OPENING_FIXTURE_SET).sort());
    void deltaPins;
  });
});

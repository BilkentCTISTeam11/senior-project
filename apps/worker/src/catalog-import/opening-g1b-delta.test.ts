import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { openingBlockViolations, openingSpecOf, stableJson } from '@keyif/catalog-manifest';
import {
  G1B_ASSET_IDS,
  OPENING_DELTA_PINS,
  OPENING_DELTA_PINS_G1B,
  OPENING_DELTA_PINS_G2A,
  OPENING_DELTA_PINS_G3A,
  OPENING_SET_DEFAULTS_BYTES,
  OPENING_SETS,
  g1bExpectedSourcesBytes,
  g1bReviewedPrices,
  loadOpeningDefaults,
  verifyOpeningDelta,
} from '@keyif/catalog-manifest/opening-delta';
import { OPENING_SETS as LOADER_SETS } from '@keyif/catalog-manifest/opening-sets';
import { planSeedImport } from '@keyif/catalog-manifest/seed-import';
import { readGlb } from '../glb.js';
import { convertOpeningFixtures } from '../catalog/opening-descriptors.js';
import {
  buildOpeningGlb,
  deltaBytes,
  deltaPins,
  openingScenario,
  slidingParts,
  verifiedOpeningScenario,
} from '../catalog/testing/opening-fixtures.js';

/** CV2-16g1b: the sliding door set (21 products, kind opening, SLIDING) through the same delta verifier, loader and planner as g1a and g2a. */
const data = (name: string) =>
  readFileSync(new URL(`../../../../packages/catalog-manifest/data/${name}`, import.meta.url));
const output = (name: string) =>
  readFileSync(new URL(`../catalog/testing/g1b-generator-output/${name}`, import.meta.url));
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};
vi.setConfig({ testTimeout: 60_000 });
const CANARY = 'kapi-barn-lake-90';
const POCKET = 'kapi-cep-lake-90';
const SURME = 'kapi-surme-antrasit-180x220';
interface NodeFact {
  name: string;
  mesh: string | null;
  identity: boolean;
  min: number[];
  max: number[];
}
const BARN_GLASS = 'kapi-barn-camli-90';

/** The loader and the verifier are separate bundles of the registry: the loader's record check can be switched off alone (as the g2a test does). */
async function convertWithoutRecordCheck(input: Parameters<typeof convertOpeningFixtures>[0]) {
  const set = LOADER_SETS.g1b as { recordCheck?: unknown };
  const check = set.recordCheck;
  expect(check).toBeTypeOf('function');
  try {
    set.recordCheck = undefined;
    return await convertOpeningFixtures(input);
  } finally {
    set.recordCheck = check;
  }
}

describe('g1a, g2a and g3a stay byte-identical beside g1b', () => {
  it('their frozen pins and upload plans are unchanged', () => {
    expect(OPENING_DELTA_PINS.uploadPlanSha256).toBe(
      '60110f7f522d9f228deb6767bb55e838e5e0b8469fe679ee743eac43e335a5db',
    );
    expect(OPENING_DELTA_PINS.defaultsSha256).toBe(
      'b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b',
    );
    expect(OPENING_DELTA_PINS_G2A.uploadPlanSha256).toBe(
      '0bdbbe1e03e3e1ccd574a2aa957aaa0eaddd86d08f31a6ad332c9cd1c607fbe0',
    );
    expect(OPENING_DELTA_PINS_G3A.uploadPlanSha256).toBe(
      '2a9e09f36289986d535425103b6ca3c6888f8bc81ba29606e2df78d64e4933be',
    );
    expect(sha(data('seed-import-defaults-openings.json'))).toBe(OPENING_DELTA_PINS.defaultsSha256);
    expect(sha(data('seed-import-defaults-openings-g2a.json'))).toBe(
      OPENING_DELTA_PINS_G2A.defaultsSha256,
    );
    expect(sha(data('seed-import-defaults-curtains-g3a.json'))).toBe(
      OPENING_DELTA_PINS_G3A.defaultsSha256,
    );
  });
  it('g1a, g2a and g3a still verify from synthetic data with their own mobile glass modes', async () => {
    for (const set of ['g1a', 'g2a', 'g3a'] as const) {
      const { delta } = await verifiedOpeningScenario({}, set);
      expect(delta.verified.selected).toHaveLength(OPENING_SETS[set].assetIds.length);
    }
  });
});

describe('g1b registry and pins', () => {
  it('is an opening set of 21 SIZE products: 21 primary + 21 mobile + 42 images = 84 objects, 7 families, merged mobile glass per node', () => {
    const set = OPENING_SETS.g1b;
    expect(set.kind).toBe('opening');
    expect(set.familyAxis).toBe('SIZE');
    expect(set.assetIds).toHaveLength(21);
    expect(set.objectCount).toBe(84);
    expect(set.canaryModelIds).toEqual([CANARY]);
    expect(set.families()).toHaveLength(7);
    expect(set.mobileGlass).toBe('merged');
    expect(set.mobileGlassPerNode).toBe(true);
  });
  it('pins the sources and the overlay; every freeze slot is null, so verify fails closed until the freeze', async () => {
    expect(OPENING_DELTA_PINS_G1B.openingsSourcesSha256).toBe(sha(g1bExpectedSourcesBytes()));
    expect(OPENING_DELTA_PINS_G1B.defaultsSha256).toBe(
      sha(data('seed-import-defaults-openings-g1b.json')),
    );
    expect(OPENING_DELTA_PINS_G1B.defaultsSha256).toBe(OPENING_SETS.g1b.defaultsSha256);
    for (const key of [
      'selectionSha256',
      'manifestSha256',
      'freezeReportSha256',
      'fixReceiptsSha256',
      'handoffSha256',
      'uploadPlanSha256',
    ] as const)
      expect(OPENING_DELTA_PINS_G1B[key], key).toBeNull();
    const input = await openingScenario({}, 'g1b');
    const out = await convertOpeningFixtures(input);
    const bytes = deltaBytes(out, input);
    expect(code(() => verifyOpeningDelta(bytes, undefined, undefined, { set: 'g1b' }))).toBe(
      'opening_delta_unpinned',
    );
    expect(
      code(() => verifyOpeningDelta(bytes, undefined, undefined, { set: 'g1b', freeze: true })),
    ).toBe('opening_delta_unpinned');
  });
});

describe('g1b verifyOpeningDelta (synthetic receipts and GLBs with Body and Slide_* nodes)', () => {
  it('verifies 21 records, plans 21 CREATE with 84 pinned objects and 7 SIZE families ordered by width', async () => {
    const { delta } = await verifiedOpeningScenario({}, 'g1b');
    expect(delta.verified.selected).toHaveLength(21);
    const plan = planSeedImport({ verified: delta.verified, imageFormats: delta.imageFormats });
    expect(plan.records).toHaveLength(21);
    expect(plan.uploadPlan).toHaveLength(84);
    expect(plan.vendors.map((v) => v.slug)).toEqual(['renoda-studyo']);
    for (const record of plan.records) {
      expect(record.anchorType).toBe('WALL');
      expect(record.fixtureType).toBe('NONE');
      expect(record.price % 50).toBe(0);
    }
    const byId = (id: string) => {
      const s = delta.verified.selected.find((x) => x.record.modelId === id)!;
      return { s, planned: plan.records.find((r) => r.productKey === s.productKey)! };
    };
    // the spec rows (`product_opening_specs`): DOOR / SLIDING, slide_mode, slide_depth and stack_hint; sill 0; clear = the HOLE for the barn, the outer size otherwise
    const spec = (id: string) => {
      const { record } = byId(id).s;
      return openingSpecOf({
        categorySlug: record.categorySlug,
        mount: record.mount,
        anchorType: 'WALL',
        opening: record.opening,
      });
    };
    expect(spec(CANARY)).toEqual({
      openingType: 'DOOR',
      operation: 'SLIDING',
      clearWidth: 0.9,
      clearHeight: 2.1,
      sillHeight: 0,
      slideDepth: 0.095,
      stackHint: 'LEFT',
      slideMode: 'SURFACE',
    });
    expect(spec(POCKET)).toMatchObject({ slideMode: 'POCKET', clearWidth: 0.9, slideDepth: 0.01 });
    expect(spec(SURME)).toMatchObject({
      slideMode: 'IN_FRAME',
      clearWidth: 1.8,
      clearHeight: 2.2,
      slideDepth: 0.025,
      stackHint: 'LEFT',
    });
    const modes = new Map<string, number>();
    for (const s of delta.verified.selected) {
      const r = s.record;
      expect(r.categorySlug).toBe('kapi');
      expect(r.role).toBe('opening');
      expect(r.opening).toMatchObject({ type: 'DOOR', operation: 'SLIDING', sillHeight: 0 });
      expect(r.opening!.glazed).toBe(r.modelId.includes('surme') || r.modelId.includes('camli'));
      modes.set(r.opening!.slideMode!, (modes.get(r.opening!.slideMode!) ?? 0) + 1);
      // the measured outer size is the table's: the barn leaf is 0.10 wider and 2.20 high, the others equal the hole
      const hole = r.opening!.nominal;
      if (r.opening!.slideMode === 'SURFACE') {
        expect(r.dimensions!.width).toBeCloseTo(hole.width + 0.1, 6);
        expect(r.dimensions!.height).toBeCloseTo(2.2, 6);
      } else {
        expect(r.dimensions!.width).toBeCloseTo(hole.width, 6);
        expect(r.dimensions!.height).toBeCloseTo(hole.height, 6);
      }
    }
    expect(Object.fromEntries(modes)).toEqual({ SURFACE: 9, POCKET: 3, IN_FRAME: 9 });
    expect(delta.families).toHaveLength(7);
    for (const family of delta.families) {
      expect(family.axis).toBe('SIZE');
      expect(family.members).toHaveLength(3);
      expect(family.members.filter((m) => m.isDefault)).toHaveLength(1);
      expect(family.anchorProductKey).toBe(family.members.find((m) => m.isDefault)!.productKey);
    }
    expect(new Set(delta.families.map((f) => f.familyKey)).size).toBe(7);
    const barn = delta.families.find((f) =>
      f.members.some((m) => m.modelKey === byId(CANARY).s.modelKey),
    )!;
    expect(barn.members.map((m) => m.label)).toEqual([
      '80 cm açıklık (kanat 90 cm)',
      '90 cm açıklık (kanat 100 cm)',
      '100 cm açıklık (kanat 110 cm)',
    ]);
    expect(barn.anchorProductKey).toBe(byId(CANARY).s.productKey);
    // prices and the reviewed copy
    const prices = Object.fromEntries(
      delta.verified.selected.map((s) => [s.record.modelId, byId(s.record.modelId).planned.price]),
    );
    expect(prices).toEqual(
      loadOpeningDefaults(OPENING_SET_DEFAULTS_BYTES.g1b, G1B_ASSET_IDS, OPENING_SETS.g1b)
        .productPrices,
    );
    expect(prices).toEqual(g1bReviewedPrices());
    expect(prices[CANARY]).toBe(11000);
    expect(prices['kapi-surme-altin-mese-210x220']).toBe(33600);
    expect(byId(CANARY).s.record.nameTr).toBe(
      'Barn Sürgülü Kapı, Beyaz Lake — 90 cm açıklık (kanat 100 cm)',
    );
    expect(byId(POCKET).s.record.nameTr).toBe('Cep Kapı, Beyaz Lake — 90 cm');
    const pocket = delta.descriptions[byId(POCKET).s.modelKey]!;
    expect(pocket).toContain('Kaset dahil');
    expect(pocket).toContain('yalnız en az 12,5 cm iç duvar');
    expect(delta.descriptions[byId(CANARY).s.modelKey]).toContain('Siyah ray ve montaj seti dahil');
  });

  it('keeps the Body and Slide_* nodes (real node names) in the mobile GLB and keeps the sürme glass in both nodes, no Spacer', async () => {
    const input = await openingScenario({}, 'g1b');
    const out = await convertOpeningFixtures(input);
    expect(out.admissible).toBe(true);
    for (const record of out.manifest.records) {
      const primary = record.primary as { nodeFacts: NodeFact[]; glassPrimitiveCount: number };
      const mobile = record.mobile as {
        nodeFacts: NodeFact[];
        primitiveMaterialNames: string[];
        glassPrimitiveCount: number;
      };
      const slide = record.modelId.includes('surme') ? 'Slide_Panel' : 'Slide_Leaf';
      expect(primary.nodeFacts.map((n) => n.name)).toEqual(['Body', slide]);
      expect(mobile.nodeFacts.map((n) => n.name)).toEqual(['Body', slide]);
      // the primary's nodes are scene roots with the identity transform; the quantised mobile ones carry a scale and a translation
      expect(primary.nodeFacts.every((n) => n.identity && n.mesh === n.name)).toBe(true);
      expect(mobile.nodeFacts.some((n) => !n.identity)).toBe(true);
      expect(mobile.primitiveMaterialNames).not.toContain('Spacer');
      expect(mobile.glassPrimitiveCount).toBe(primary.glassPrimitiveCount);
      expect(primary.glassPrimitiveCount).toBe(
        record.modelId.includes('surme') ? 2 : record.modelId.includes('camli') ? 1 : 0,
      );
    }
  });

  it('refuses a mobile GLB that lost one node of its glass (opening_mobile_glass_mismatch in the loader and the verifier)', async () => {
    const input = await openingScenario({}, 'g1b');
    // a frozen mobile derivative (--mobile-dir) whose moving panel lost its pane
    const parts = slidingParts(SURME).filter(
      (p) => !(p.node === 'Slide_Panel' && /^Glass|Spacer/.test(p.material)),
    );
    const mobileGlbs = new Map<string, Buffer>();
    for (const name of input.glbs.keys())
      mobileGlbs.set(name, await buildOpeningGlb(name === SURME ? parts : slidingParts(name)));
    await expect(convertOpeningFixtures({ ...input, mobileGlbs })).rejects.toThrow(
      'opening_mobile_glass_mismatch',
    );
    const { bytes, pins, out } = await verifiedOpeningScenario({}, 'g1b');
    const manifest = JSON.parse(out.files.manifest) as {
      records: { modelId: string; mobile: { glassPrimitiveCount: number } }[];
    }[];
    manifest[0]!.records.find((r) => r.modelId === SURME)!.mobile.glassPrimitiveCount = 1;
    const file = Buffer.from(stableJson(manifest));
    expect(
      code(() =>
        verifyOpeningDelta(
          { ...bytes, manifest: file },
          { ...pins, manifestSha256: sha(file) },
          undefined,
          { set: 'g1b' },
        ),
      ),
    ).toBe('opening_mobile_glass_mismatch');
  });

  it('refuses a model that is not the table (a 6 cm wider pocket door, a barn shifted 6 cm into the room) in the loader and the verifier', async () => {
    const wide = { [POCKET]: slidingParts(POCKET, { widthExtra: 0.06 }) };
    await expect(convertOpeningFixtures(await openingScenario(wide, 'g1b'))).rejects.toThrow(
      'opening_dimensions_mismatch',
    );
    // verifier: build the frozen data with the loader's check switched off, then verify it with the check on
    const input = await openingScenario(wide, 'g1b');
    const out = await convertWithoutRecordCheck(input);
    expect(out.admissible).toBe(true); // the gate alone does not see a 6 cm wider leaf
    const bytes = deltaBytes(out, input);
    expect(
      code(() =>
        verifyOpeningDelta(bytes, deltaPins(bytes, null, 'g1b'), undefined, {
          freeze: true,
          set: 'g1b',
        }),
      ),
    ).toBe('opening_dimensions_mismatch');
    // the gate's own rules still stand behind the record check
    const shifted = await openingScenario(
      { [CANARY]: slidingParts(CANARY, { zShift: 0.06 }) },
      'g1b',
    );
    await expect(convertOpeningFixtures(shifted)).rejects.toThrow('opening_dimensions_mismatch');
    const bad = await convertWithoutRecordCheck(shifted);
    expect(bad.admissible).toBe(false);
    const gate = bad.freezeReport.gate as { records: { id: string; reasons: string[] }[] };
    expect(gate.records.find((r) => r.id === `renoda-fixture:${CANARY}`)!.reasons).toEqual(
      expect.arrayContaining(['opening_z_extent', 'opening_slide_depth_mismatch']),
    );
  });

  it('refuses a GLB whose moving NODE is not named Slide_* (opening_slide_nodes_mismatch): the engine would never slide it', async () => {
    const renamed = await openingScenario(
      { [POCKET]: slidingParts(POCKET, { slideNode: 'Leaf' }) },
      'g1b',
    );
    await expect(convertOpeningFixtures(renamed)).rejects.toThrow('opening_slide_nodes_mismatch');
    const out = await convertWithoutRecordCheck(renamed);
    const record = out.manifest.records.find((r) => r.modelId === POCKET)!;
    expect((record.primary as { nodeFacts: NodeFact[] }).nodeFacts.map((n) => n.name)).toEqual([
      'Body',
      'Leaf',
    ]);
    // a single-node GLB (the g1a/g2a shape) is refused too
    const flat = slidingParts(CANARY).map(({ node: _node, ...part }) => (void _node, part));
    await expect(
      convertOpeningFixtures(await openingScenario({ [CANARY]: flat }, 'g1b')),
    ).rejects.toThrow('opening_slide_nodes_mismatch');
    // the NODE name counts, not the mesh name: a node "Cube" holding a mesh "Slide_Leaf" is refused
    const cube = slidingParts(CANARY).map((p) =>
      p.node === 'Slide_Leaf' ? { ...p, node: 'Cube', mesh: 'Slide_Leaf' } : p,
    );
    const cubed = await openingScenario({ [CANARY]: cube }, 'g1b');
    await expect(convertOpeningFixtures(cubed)).rejects.toThrow('opening_slide_nodes_mismatch');
    const measured = await convertWithoutRecordCheck(cubed);
    const facts = (
      measured.manifest.records.find((r) => r.modelId === CANARY)!.primary as {
        nodeFacts: NodeFact[];
      }
    ).nodeFacts;
    expect(facts.map((n) => [n.name, n.mesh])).toEqual([
      ['Body', 'Body'],
      ['Cube', 'Slide_Leaf'],
    ]);
  });

  it('refuses a mobile GLB that lost the Slide_* node or renamed it (frozen --mobile-dir derivative, and a re-pinned manifest in the verifier)', async () => {
    const input = await openingScenario({}, 'g1b');
    const mobileGlbs = new Map<string, Buffer>();
    for (const name of input.glbs.keys())
      mobileGlbs.set(
        name,
        await buildOpeningGlb(
          // the pocket door's leaf folded into the Body node: same materials and bounds, no Slide_* node
          slidingParts(name)
            .filter((p) => !p.material.startsWith('Spacer'))
            .map((p) => (name === POCKET ? { ...p, node: 'Body' } : p)),
        ),
      );
    await expect(convertOpeningFixtures({ ...input, mobileGlbs })).rejects.toThrow(
      'opening_slide_nodes_mismatch',
    );
    const renamed = new Map(mobileGlbs);
    renamed.set(POCKET, await buildOpeningGlb(slidingParts(POCKET, { slideNode: 'Leaf' })));
    await expect(convertOpeningFixtures({ ...input, mobileGlbs: renamed })).rejects.toThrow(
      'opening_slide_nodes_mismatch',
    );
    // the verifier: a re-pinned manifest whose mobile facts lost the Slide_* node
    const { bytes, pins, out } = await verifiedOpeningScenario({}, 'g1b');
    const manifest = JSON.parse(out.files.manifest) as {
      records: { modelId: string; mobile: { nodeFacts: NodeFact[] } }[];
    }[];
    const mobile = manifest[0]!.records.find((r) => r.modelId === CANARY)!.mobile;
    mobile.nodeFacts = mobile.nodeFacts.filter((n) => n.name !== 'Slide_Leaf');
    const file = Buffer.from(stableJson(manifest));
    expect(
      code(() =>
        verifyOpeningDelta(
          { ...bytes, manifest: file },
          { ...pins, manifestSha256: sha(file) },
          undefined,
          {
            set: 'g1b',
          },
        ),
      ),
    ).toBe('opening_slide_nodes_mismatch');
  });

  it('measures the nodes per node: a node with a transform, a narrower moving leaf and a wrong glass count are refused (loader and verifier)', async () => {
    // a non-identity node transform (the engine and the travel measurement assume identity)
    const moved = await openingScenario({}, 'g1b', {
      [POCKET]: await buildOpeningGlb(slidingParts(POCKET), 'Cube', {
        translations: { Slide_Leaf: [0.001, 0, 0] }, // inside every size tolerance: only the identity rule sees it
      }),
    });
    await expect(convertOpeningFixtures(moved)).rejects.toThrow('opening_slide_nodes_mismatch');
    const measuredMoved = await convertWithoutRecordCheck(moved);
    expect(
      (
        measuredMoved.manifest.records.find((r) => r.modelId === POCKET)!.primary as {
          nodeFacts: NodeFact[];
        }
      ).nodeFacts.map((n) => [n.name, n.identity]),
    ).toEqual([
      ['Body', true],
      ['Slide_Leaf', false],
    ]);
    // the moving leaf 10 cm narrower than the outer size: the model bounds (the static strip) stay the table's, only the node says so
    const narrow = await openingScenario(
      { [POCKET]: slidingParts(POCKET, { leafNarrow: 0.1 }) },
      'g1b',
    );
    await expect(convertOpeningFixtures(narrow)).rejects.toThrow('opening_slide_nodes_mismatch');
    const measuredNarrow = await convertWithoutRecordCheck(narrow);
    expect(measuredNarrow.admissible).toBe(true); // the gate alone does not see it
    const bytes = deltaBytes(measuredNarrow, narrow);
    expect(
      code(() =>
        verifyOpeningDelta(bytes, deltaPins(bytes, null, 'g1b'), undefined, {
          freeze: true,
          set: 'g1b',
        }),
      ),
    ).toBe('opening_slide_nodes_mismatch');
    // a sürme with one pane only (the fixed panel's glass gone): glazed still, but the table says two glass primitives
    const oneGlass = await openingScenario(
      {
        [SURME]: slidingParts(SURME).filter(
          (p) => !(p.node === 'Body' && /^Glass|^Spacer/.test(p.material)),
        ),
      },
      'g1b',
    );
    await expect(convertOpeningFixtures(oneGlass)).rejects.toThrow('opening_dimensions_mismatch');
  });

  it('refuses the g1a openings file under g1b and a g1b file under any other set', async () => {
    const g1a = await openingScenario();
    await expect(convertOpeningFixtures({ ...g1a, set: 'g1b' })).rejects.toThrow(
      'opening_sources_pin_mismatch',
    );
    const g1b = await openingScenario({}, 'g1b');
    for (const set of ['g1a', 'g2a', 'g3a'] as const)
      await expect(convertOpeningFixtures({ ...g1b, set })).rejects.toThrow(
        'opening_sources_pin_mismatch',
      );
  });

  it('refuses a changed input byte for every pinned file and sources drift', async () => {
    const { bytes, pins } = await verifiedOpeningScenario({}, 'g1b');
    const tamper = (b: Uint8Array) => Buffer.concat([Buffer.from(b), Buffer.from('\n')]);
    for (const [key, name] of [
      ['manifest', 'manifest'],
      ['selection', 'selection'],
      ['freezeReport', 'freeze_report'],
      ['openingsSources', 'openings_sources'],
      ['fixReceipts', 'fix_receipts'],
    ] as const)
      expect(
        code(() =>
          verifyOpeningDelta({ ...bytes, [key]: tamper(bytes[key]) }, pins, undefined, {
            set: 'g1b',
          }),
        ),
      ).toBe(`input_pin_mismatch:${name}`);
    const rows = JSON.parse(Buffer.from(bytes.openingsSources).toString('utf8')) as Record<
      string,
      unknown
    >[];
    const reformatted = Buffer.from(JSON.stringify(rows, null, 4));
    expect(
      code(() =>
        verifyOpeningDelta(
          { ...bytes, openingsSources: reformatted },
          { ...pins, openingsSourcesSha256: sha(reformatted) },
          undefined,
          { set: 'g1b' },
        ),
      ),
    ).toBe('opening_sources_drift');
  });

  it('validates the g1b price overlay (band 9,000-35,000, rounding 50, increasing with the width)', () => {
    const base = JSON.parse(OPENING_SET_DEFAULTS_BYTES.g1b) as {
      productPrices: Record<string, number>;
    };
    const run = (mutate: (d: typeof base) => void) => {
      const copy = structuredClone(base);
      mutate(copy);
      return code(() => loadOpeningDefaults(JSON.stringify(copy), G1B_ASSET_IDS, OPENING_SETS.g1b));
    };
    expect(run(() => undefined)).toBeNull();
    expect(run((d) => delete d.productPrices[CANARY])).toBe('opening_price_missing');
    expect(run((d) => (d.productPrices.extra = 12000))).toBe('opening_price_unknown');
    expect(run((d) => (d.productPrices[CANARY] = 11025))).toBe('opening_price_invalid');
    expect(run((d) => (d.productPrices[CANARY] = 35050))).toBe('opening_price_invalid');
    expect(run((d) => (d.productPrices['kapi-barn-lake-100'] = 11000))).toBe(
      'opening_price_not_increasing',
    );
    expect(
      code(() =>
        loadOpeningDefaults(OPENING_SET_DEFAULTS_BYTES.g3a, G1B_ASSET_IDS, OPENING_SETS.g1b),
      ),
    ).toBe('opening_defaults_invalid');
  });
});

describe('g1b on real generator output (the real gate, the real record check and the real mobile derivative)', () => {
  const REAL = [CANARY, BARN_GLASS, POCKET, 'kapi-surme-beyaz-180x220'] as const;
  const overrides = () => Object.fromEntries(REAL.map((id) => [id, output(`${id}.glb`)]));

  it('the loader admits a barn, a glazed barn, a pocket door and a sürme exactly as the generator wrote them (Blender 5.2.2 preview output, dry-run receipts)', async () => {
    const input = await openingScenario({}, 'g1b', overrides());
    const out = await convertOpeningFixtures(input);
    expect(out.admissible).toBe(true);
    const gate = out.freezeReport.gate as { records: { id: string; reasons: string[] }[] };
    for (const id of REAL) {
      const record = out.manifest.records.find((r) => r.modelId === id)!;
      expect(gate.records.find((r) => r.id === `renoda-fixture:${id}`)!.reasons, id).toEqual([]);
      // the real gate function, over the record the loader built from the measured GLB
      expect(openingBlockViolations(record, 'opening-bottom-centre'), id).toEqual([]);
      const receipt = JSON.parse(output(`${id}.receipt.json`).toString('utf8')) as {
        slideDepth: number;
        measured: { min: number[]; max: number[]; triangles: number };
      };
      // measured by the worker from the bytes = measured by the generator
      expect(record.opening!.slideDepth).toBeCloseTo(receipt.slideDepth, 4);
      for (let i = 0; i < 3; i++) {
        expect(record.primary!.bounds.min[i]!, id).toBeCloseTo(receipt.measured.min[i]!, 4);
        expect(record.primary!.bounds.max[i]!, id).toBeCloseTo(receipt.measured.max[i]!, 4);
      }
      expect(record.primary!.triangles).toBe(receipt.measured.triangles);
      // the node contract survives the mobile derivative
      const slide = id.includes('surme') ? 'Slide_Panel' : 'Slide_Leaf';
      const primaryNodes = (record.primary as { nodeFacts: NodeFact[] }).nodeFacts;
      expect(primaryNodes.map((n) => n.name)).toEqual(['Body', slide]);
      expect((record.mobile as { nodeFacts: NodeFact[] }).nodeFacts.map((n) => n.name)).toEqual([
        'Body',
        slide,
      ]);
      // the per-node bounds the loader measured from the bytes equal the ones the generator wrote into its receipt
      const nodes = (
        JSON.parse(output(`${id}.receipt.json`).toString('utf8')) as {
          measured: { nodes: Record<string, { min: number[]; max: number[] }> };
        }
      ).measured.nodes;
      for (const node of primaryNodes) {
        expect(node.identity, `${id} ${node.name}`).toBe(true);
        for (let i = 0; i < 3; i++) {
          expect(node.min[i]!, `${id} ${node.name} min${i}`).toBeCloseTo(
            nodes[node.name]!.min[i]!,
            4,
          );
          expect(node.max[i]!, `${id} ${node.name} max${i}`).toBeCloseTo(
            nodes[node.name]!.max[i]!,
            4,
          );
        }
      }
    }
    // the sürme: Glass in both nodes of the real GLB, kept per node in the mobile one
    const surme = out.manifest.records.find((r) => r.modelId === 'kapi-surme-beyaz-180x220')!;
    expect(surme.primary!.glassPrimitiveCount).toBe(2);
    expect((surme.mobile as { glassPrimitiveCount: number }).glassPrimitiveCount).toBe(2);
    expect(
      (surme.mobile as { primitiveMaterialNames: string[] }).primitiveMaterialNames,
    ).not.toContain('Spacer');
    // the full chain verifies (freeze mode, then pinned) with the real GLBs among the synthetic ones
    const bytes = deltaBytes(out, input);
    const frozen = verifyOpeningDelta(bytes, deltaPins(bytes, null, 'g1b'), undefined, {
      freeze: true,
      set: 'g1b',
    });
    expect(frozen.verified.selected).toHaveLength(21);
  });

  it('the real GLBs hold identity-transform nodes named Body and Slide_*', async () => {
    for (const id of REAL) {
      const doc = await readGlb(output(`${id}.glb`));
      const nodes = doc.getRoot().listNodes();
      expect(nodes.map((n) => n.getName()).sort(), id).toEqual(
        ['Body', id.includes('surme') ? 'Slide_Panel' : 'Slide_Leaf'].sort(),
      );
      for (const node of nodes) {
        expect(node.getTranslation(), id).toEqual([0, 0, 0]);
        expect(node.getScale(), id).toEqual([1, 1, 1]);
        expect(node.getParentNode(), id).toBeNull();
      }
    }
  });
});

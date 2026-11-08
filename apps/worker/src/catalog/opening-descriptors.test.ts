import { describe, expect, it } from 'vitest';
import {
  OPENING_FIXTURE_SET,
  OPENING_FIXTURE_SOURCES_SHA256,
  sha256,
  stableJson,
} from '@keyif/catalog-manifest';
import { inspectModelBuffer } from './inspect-core.js';
import { convertOpeningFixtures } from './opening-descriptors.js';
import {
  buildOpeningGlb,
  openingParts,
  openingScenario,
  receiptsBytes,
  testRoles,
} from './testing/opening-fixtures.js';

describe('CV2-16d1 convertOpeningFixtures (synthetic GLBs)', () => {
  it('builds an admissible delta for the eight reviewed rows from measured facts', async () => {
    const out = await convertOpeningFixtures(await openingScenario());
    expect(out.admissible).toBe(true);
    expect(out.manifest.records).toHaveLength(8);
    expect(out.freezeReport.gate).toMatchObject({ seedAdmissible: true, selectedCount: 8 });
    // Identical synthetic geometry shares a sha; the real 32 are checked through the upload plan in the delta test.
    expect(out.objects.size).toBeGreaterThan(8);
    for (const record of out.manifest.records) {
      const expected = OPENING_FIXTURE_SET[record.modelId]!;
      expect(record.categorySlug).toBe(expected.category);
      expect(record.role).toBe('opening');
      expect(record.mount).toBe('wall');
      // Glass = a primitive whose MATERIAL name starts with Glass; the mesh is `Cube`.
      expect(record.primary!.meshNames).toEqual(['Cube']);
      expect(record.opening!.glazed).toBe(expected.glazed);
      expect(record.opening!.glassMeshes).toEqual(expected.glazed ? ['Glass'] : []);
      expect(record.primary!.glassPrimitiveCount).toBe(expected.glazed ? 1 : 0);
      expect(record.opening!.sillHeight).toBe(expected.sillHeight);
      // The outer size is the measured bounds, never the file's declaredDimensions.
      const b = record.primary!.bounds;
      expect(record.dimensions).toEqual({
        width: Math.round((b.max[0] - b.min[0]) * 1e4) / 1e4,
        height: Math.round((b.max[1] - b.min[1]) * 1e4) / 1e4,
        depth: Math.round((b.max[2] - b.min[2]) * 1e4) / 1e4,
      });
      expect(record.modifications?.[0]).toMatchObject({ kind: 'reorigin_trim' });
      expect(record.nameTr).toMatch(/\d+x\d+$/);
    }
    // Hand-checked Turkish names (nominal in the name, no brands).
    const names = Object.fromEntries(out.manifest.records.map((r) => [r.modelId, r.nameTr]));
    expect(names['door-panel2-white-900x2100']).toBe('Beyaz Lake 2 Panel Oda Kapısı 90x210');
    expect(names['window-pvc-balcony-900x2200']).toBe('PVC Balkon Kapısı 90x220');
    expect(out.freezeReport.measured.every((m) => Math.abs(m.xCentre) < 1e-6 && m.yMin === 0)).toBe(
      true,
    );
  });

  it('pins the openings file and runs validateOpeningFixtureRows first', async () => {
    const scenario = await openingScenario();
    expect(sha256(scenario.openingsBytes)).toBe(OPENING_FIXTURE_SOURCES_SHA256);
    await expect(
      convertOpeningFixtures({ ...scenario, openingsBytes: Buffer.from('[]') }),
    ).rejects.toThrow('opening_sources_pin_mismatch');
    const rows = JSON.parse(Buffer.from(scenario.openingsBytes).toString('utf8')) as Record<
      string,
      unknown
    >[];
    const loader = (mutated: unknown[]) => {
      const bytes = Buffer.from(JSON.stringify(mutated));
      return convertOpeningFixtures({
        ...scenario,
        openingsBytes: bytes,
        expectedOpeningsSha256: sha256(bytes),
      });
    };
    await expect(loader(rows.slice(1))).rejects.toThrow('opening_fixture_selection_mismatch');
    await expect(loader([...rows, rows[0]])).rejects.toThrow('opening_fixture_selection_mismatch');
    await expect(
      loader(rows.map((r, i) => (i ? r : { ...r, exclusion: 'opening_cv2_04' }))),
    ).rejects.toThrow('opening_fixture_selection_mismatch');
    await expect(loader(rows.map((r, i) => (i ? r : { ...r, kind: 'window' })))).rejects.toThrow(
      'opening_fixture_selection_mismatch',
    );
    await expect(
      loader(rows.map((r, i) => (i ? r : { ...r, operation: 'FIXED' }))),
    ).rejects.toThrow('opening_fixture_selection_mismatch');
  });

  it('refuses a role row that is not opening / opening-bottom-centre', async () => {
    const scenario = await openingScenario();
    const roles = structuredClone(testRoles());
    roles.kapi!.originRules.wall!['renoda-fixture'] = 'back-bottom';
    await expect(convertOpeningFixtures({ ...scenario, roles })).rejects.toThrow(
      'fixture_opening_role_mismatch',
    );
    const objectRole = structuredClone(testRoles());
    objectRole.pencere!.role = 'object';
    await expect(convertOpeningFixtures({ ...scenario, roles: objectRole })).rejects.toThrow(
      'fixture_opening_role_mismatch',
    );
  });

  it('fails the glazed expectation from measured material names (no glass primitive on a glazed model)', async () => {
    const name = 'door-glazed-white-900x2100';
    const scenario = await openingScenario({ [name]: openingParts(name, { glass: false }) });
    await expect(convertOpeningFixtures(scenario)).rejects.toThrow('opening_glass_expectation');
    // and the reverse: glass on a model that must not have any
    const flat = 'door-flat-oak-900x2100';
    const reverse = await openingScenario({ [flat]: openingParts(flat, { glass: true }) });
    await expect(convertOpeningFixtures(reverse)).rejects.toThrow('opening_glass_expectation');
  });

  it('is case-sensitive: a material called "glass" is not glass', async () => {
    const name = 'door-glazed-white-900x2100';
    const parts = openingParts(name).map((p) =>
      p.material === 'Glass' ? { ...p, material: 'glass' } : p,
    );
    await expect(convertOpeningFixtures(await openingScenario({ [name]: parts }))).rejects.toThrow(
      'opening_glass_expectation',
    );
  });

  it('reports z-extent failures of the old geometry: origin at the outer face, sill reaching +0.265', async () => {
    const win = 'window-pvc-double-1200x1300';
    const outerFace = await convertOpeningFixtures(
      await openingScenario({ [win]: openingParts(win, { zShift: 0.05, sillReach: 0.27 }) }),
    );
    expect(outerFace.admissible).toBe(false);
    const row = outerFace.freezeReport.gate as { records: { id: string; reasons: string[] }[] };
    expect(row.records.find((r) => r.id === `renoda-fixture:${win}`)!.reasons).toContain(
      'opening_z_extent',
    );
    const long = await convertOpeningFixtures(
      await openingScenario({ [win]: openingParts(win, { sillReach: 0.265 }) }),
    );
    expect(long.admissible).toBe(false);
    // trimmed: reach 0.16 passes (the default parts)
    expect((await convertOpeningFixtures(await openingScenario())).admissible).toBe(true);
  });

  it('refuses a receipt that does not bind the GLB, and an input set that is not the eight rows', async () => {
    const scenario = await openingScenario();
    const other = new Map(scenario.glbs);
    other.set(
      'door-flat-oak-900x2100',
      await buildOpeningGlb(openingParts('door-flat-oak-900x2100', { zShift: 0.01 })),
    );
    await expect(convertOpeningFixtures({ ...scenario, glbs: other })).rejects.toThrow(
      'opening_receipt_mismatch',
    );
    const fewer = new Map(scenario.glbs);
    fewer.delete('door-flat-oak-900x2100');
    await expect(
      convertOpeningFixtures({ ...scenario, glbs: fewer, receiptsBytes: receiptsBytes(fewer) }),
    ).rejects.toThrow('opening_input_set_mismatch');
  });
});

describe('CV2-16d1 mobile glass and name gating', () => {
  it('refuses a mobile derivative that lost its glass primitive', async () => {
    const name = 'door-glazed-white-900x2100';
    const scenario = await openingScenario();
    const mobileGlbs = new Map<string, Buffer>();
    for (const [n] of scenario.glbs)
      mobileGlbs.set(
        n,
        n === name
          ? await buildOpeningGlb(openingParts(name, { glass: false }))
          : scenario.glbs.get(n)!,
      );
    await expect(convertOpeningFixtures({ ...scenario, mobileGlbs })).rejects.toThrow(
      'opening_mobile_glass_mismatch',
    );
    // the same glass in the mobile file passes
    const ok = await convertOpeningFixtures({ ...scenario, mobileGlbs: scenario.glbs });
    expect(ok.admissible).toBe(true);
  });

  it('mesh/material names are measured only on request: other sources keep byte-identical facts', async () => {
    const glb = await buildOpeningGlb(openingParts('door-glazed-white-900x2100'));
    const plain = await inspectModelBuffer(glb, 'x.glb');
    expect(Object.keys(plain).sort()).toEqual(
      [
        'path',
        'sha256',
        'bytes',
        'triangles',
        'maxTexturePx',
        'unreadableTexture',
        'pbr',
        'bounds',
        'origin',
      ].sort(),
    );
    const named = await inspectModelBuffer(glb, 'x.glb', { names: true });
    const { meshNames, materialNames, primitiveMaterialNames, glassPrimitiveCount, ...rest } =
      named;
    expect(meshNames).toEqual(['Cube']);
    expect(materialNames).toEqual(['Glass', 'Leaf']);
    expect(primitiveMaterialNames).toEqual(['Glass', 'Leaf']);
    expect(glassPrimitiveCount).toBe(1);
    expect(stableJson(rest)).toBe(stableJson(plain));
  });
});

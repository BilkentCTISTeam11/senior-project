import { describe, expect, it, vi } from 'vitest';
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
  slidingParts,
  textileParts,
  windowParts,
} from './testing/opening-fixtures.js';

// every test builds up to 33 synthetic GLBs and converts them; give them room when the whole package runs in parallel
vi.setConfig({ testTimeout: 60_000 });

describe('CV2-16g1a convertOpeningFixtures (synthetic GLBs)', () => {
  it('builds an admissible delta for the 15 reviewed G1a doors from measured facts', async () => {
    const out = await convertOpeningFixtures(await openingScenario());
    expect(out.admissible).toBe(true);
    expect(out.manifest.records).toHaveLength(15);
    expect(out.freezeReport.gate).toMatchObject({ seedAdmissible: true, selectedCount: 15 });
    // Identical synthetic geometry shares a sha; the real 60 are checked through the upload plan in the delta test.
    expect(out.objects.size).toBeGreaterThan(15);
    for (const record of out.manifest.records) {
      const expected = OPENING_FIXTURE_SET[record.modelId]!;
      expect(record.categorySlug).toBe(expected.category);
      expect(record.role).toBe('opening');
      expect(record.mount).toBe('wall');
      // Glass = a primitive whose MATERIAL name starts with Glass; the mesh is `Cube`.
      expect(record.primary!.meshNames).toEqual(['Cube']);
      expect(record.opening!.glazed).toBe(expected.glazed);
      expect(record.opening!.glassMeshes).toEqual(expected.glazed ? ['GlassFrosted'] : []);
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
      expect(record.nameTr).toMatch(/— \d+ cm$/);
      expect(record.nameTr).not.toMatch(/\b(Sol|Sağ)\b/);
    }
    // Hand-checked Turkish names (leaf in the name, no hand, no brands).
    const names = Object.fromEntries(out.manifest.records.map((r) => [r.modelId, r.nameTr]));
    expect(names['kapi-amerikan6-beyaz-86']).toBe(
      'Amerikan Panel Kapı 6 Panel, Beyaz Saten — 86 cm',
    );
    expect(names['kapi-yarimcam-beyaz-96']).toBe(
      'Yarım Camlı Amerikan Panel Kapı, Beyaz Saten — 96 cm',
    );
    expect(
      out.manifest.records.every(
        (r) => r.familyKey === `renoda-fixture:family:${sha256(r.modelId).slice(0, 32)}`,
      ),
    ).toBe(true);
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
    objectRole.kapi!.role = 'object';
    await expect(convertOpeningFixtures({ ...scenario, roles: objectRole })).rejects.toThrow(
      'fixture_opening_role_mismatch',
    );
  });

  it('fails the glazed expectation from measured material names (no glass primitive on a glazed model)', async () => {
    const name = 'kapi-yarimcam-beyaz-86';
    const scenario = await openingScenario({ [name]: openingParts(name, { glass: false }) });
    await expect(convertOpeningFixtures(scenario)).rejects.toThrow('opening_glass_expectation');
    // and the reverse: glass on a model that must not have any
    const flat = 'kapi-duz-mese-86';
    const reverse = await openingScenario({ [flat]: openingParts(flat, { glass: true }) });
    await expect(convertOpeningFixtures(reverse)).rejects.toThrow('opening_glass_expectation');
  });

  it('is case-sensitive: a material called "glass" is not glass', async () => {
    const name = 'kapi-yarimcam-beyaz-86';
    const parts = openingParts(name).map((p) =>
      p.material === 'GlassFrosted' ? { ...p, material: 'glass' } : p,
    );
    await expect(convertOpeningFixtures(await openingScenario({ [name]: parts }))).rejects.toThrow(
      'opening_glass_expectation',
    );
  });

  it('reports z-extent failures: a door whose origin sits at the outer face fails the gate', async () => {
    const door = 'kapi-duz-mese-86';
    const outerFace = await convertOpeningFixtures(
      await openingScenario({ [door]: openingParts(door, { zShift: 0.3 }) }),
    );
    expect(outerFace.admissible).toBe(false);
    const row = outerFace.freezeReport.gate as { records: { id: string; reasons: string[] }[] };
    expect(row.records.find((r) => r.id === `renoda-fixture:${door}`)!.reasons).toContain(
      'opening_z_extent',
    );
    // centred on the wall (the default parts) passes
    expect((await convertOpeningFixtures(await openingScenario())).admissible).toBe(true);
  });

  it('refuses a receipt that does not bind the GLB, and an input set that is not the 15 rows', async () => {
    const scenario = await openingScenario();
    const other = new Map(scenario.glbs);
    other.set(
      'kapi-duz-mese-86',
      await buildOpeningGlb(openingParts('kapi-duz-mese-86', { zShift: 0.01 })),
    );
    await expect(convertOpeningFixtures({ ...scenario, glbs: other })).rejects.toThrow(
      'opening_receipt_mismatch',
    );
    const fewer = new Map(scenario.glbs);
    fewer.delete('kapi-duz-mese-86');
    await expect(
      convertOpeningFixtures({ ...scenario, glbs: fewer, receiptsBytes: receiptsBytes(fewer) }),
    ).rejects.toThrow('opening_input_set_mismatch');
  });
});

describe('CV2-16g1a mobile glass and name gating', () => {
  it('refuses a mobile derivative that lost its glass primitive', async () => {
    const name = 'kapi-yarimcam-beyaz-86';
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
    const glb = await buildOpeningGlb(openingParts('kapi-yarimcam-beyaz-86'));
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
    expect(materialNames).toEqual(['GlassFrosted', 'Leaf']);
    expect(primitiveMaterialNames).toEqual(['GlassFrosted', 'Leaf']);
    expect(glassPrimitiveCount).toBe(1);
    expect(stableJson(rest)).toBe(stableJson(plain));
  });
});

describe('CV2-16g3a convertOpeningFixtures: the textile set (g3a)', () => {
  it('builds an admissible delta of 33 curtain pairs without any opening block', async () => {
    const out = await convertOpeningFixtures(await openingScenario({}, 'g3a'));
    expect(out.admissible).toBe(true);
    expect(out.manifest.records).toHaveLength(33);
    expect(out.freezeReport.gate).toMatchObject({ seedAdmissible: true, selectedCount: 33 });
    for (const record of out.manifest.records) {
      expect(record.categorySlug).toBe('perde');
      expect(record.role).toBe('opening');
      expect(record.mount).toBe('wall');
      expect(record.opening).toBeUndefined();
      expect(record.primary!.glassPrimitiveCount).toBe(0);
      expect(record.sourceMetadata).toMatchObject({ mount: 'wall', fixtureKind: 'curtain' });
      expect(record.modifications?.[0]).toMatchObject({ kind: 'reorigin_trim' });
      expect(record.modifications?.[0]?.receipt.path).toBe(
        `out-16g3a/${record.modelId}/receipt.json`,
      );
      expect(record.nameTr).toMatch(/ — \d+ × 250 cm \(çift kanat\)$/);
      const b = record.primary!.bounds;
      expect(record.dimensions!.width).toBeCloseTo(b.max[0] - b.min[0], 4);
    }
    expect(Object.keys(out.freezeReport.stage)).toHaveLength(33);
    expect(out.freezeReport.measured).toHaveLength(33);
    expect(out.descriptors).toHaveLength(33);
    expect(out.descriptors[0]!.metadata).toMatchObject({
      mount: 'wall',
      sourceMetadata: { mount: 'wall', fixtureKind: 'curtain' },
    });
  });

  it('never takes the door/window branch: a perde role of another kind fails as a textile role mismatch', async () => {
    const input = await openingScenario({}, 'g3a');
    const roles = structuredClone(testRoles());
    roles.perde = { ...roles.perde!, role: 'object' };
    await expect(convertOpeningFixtures({ ...input, roles })).rejects.toThrow(
      'fixture_textile_role_mismatch',
    );
    const noWall = structuredClone(testRoles());
    noWall.perde = { ...noWall.perde!, mounts: ['floor'] };
    await expect(convertOpeningFixtures({ ...input, roles: noWall })).rejects.toThrow(
      'fixture_textile_role_mismatch',
    );
  });

  it('refuses a glass-named material, a wrong sources pin and a missing input', async () => {
    const id = 'perde-kruse-tul-beyaz-200';
    await expect(
      convertOpeningFixtures(
        await openingScenario({ [id]: textileParts(id, { material: 'Glass' }) }, 'g3a'),
      ),
    ).rejects.toThrow('textile_glass_name');
    await expect(
      convertOpeningFixtures({
        ...(await openingScenario({}, 'g3a')),
        expectedOpeningsSha256: sha256('other'),
      }),
    ).rejects.toThrow('opening_sources_pin_mismatch');
    const input = await openingScenario({}, 'g3a');
    const glbs = new Map(input.glbs);
    glbs.delete(id);
    await expect(convertOpeningFixtures({ ...input, glbs })).rejects.toThrow(
      'opening_input_set_mismatch',
    );
  });

  it('a curtain whose bounds sit off the rod line is not admissible (TEXTILE_ORIGIN_RULES)', async () => {
    const id = 'perde-keten-fon-bej-140';
    const out = await convertOpeningFixtures(
      await openingScenario(
        { [id]: [{ material: 'Fabric', min: [-0.7, 0.05, -0.06], max: [0.7, 2.6, 0.06] }] },
        'g3a',
      ),
    );
    expect(out.admissible).toBe(false);
  });
});

describe('CV2-16g2a convertOpeningFixtures: PVC windows and balcony doors (g2a)', () => {
  it('builds an admissible delta of 33 products with the measured outer size, the opening block and the merged mobile glass', async () => {
    const out = await convertOpeningFixtures(await openingScenario({}, 'g2a'));
    expect(out.admissible).toBe(true);
    expect(out.manifest.records).toHaveLength(33);
    expect(out.freezeReport.gate).toMatchObject({ seedAdmissible: true, selectedCount: 33 });
    const windows = out.manifest.records.filter((r) => r.categorySlug === 'pencere');
    const doors = out.manifest.records.filter((r) => r.categorySlug === 'kapi');
    expect([windows.length, doors.length]).toEqual([27, 6]);
    for (const record of out.manifest.records) {
      expect(record.role).toBe('opening');
      expect(record.mount).toBe('wall');
      expect(record.sourceMetadata).toMatchObject({ mount: 'opening' });
      expect(record.modifications?.[0]?.receipt.path).toBe(
        `out-16g2a/${record.modelId}/receipt.json`,
      );
      expect(record.nameTr).toMatch(/^PVC (Pencere|Balkon Kapısı), /);
      // outer width = nominal, outer height = nominal + 0.02, the denizlik reaches z = -0.08 / +0.08
      const nominal = record.opening!.nominal;
      expect(record.dimensions!.width).toBeCloseTo(nominal.width, 4);
      expect(record.dimensions!.height).toBeCloseTo(nominal.height + 0.02, 4);
      expect(record.primary!.bounds.min[2]).toBeCloseTo(-0.08, 5);
      expect(record.primary!.bounds.max[2]).toBeCloseTo(0.08, 5);
      expect(record.primary!.bounds.min[1]).toBeCloseTo(0, 5);
      // glass: two panes in the primary, one merged pane and no spacer in the mobile GLB
      expect(record.opening!.glassMeshes).toEqual(['Glass']);
      expect(record.primary!.glassPrimitiveCount).toBe(2);
      const mobile = record.mobile as {
        primitiveMaterialNames: string[];
        glassPrimitiveCount: number;
      };
      expect(mobile.glassPrimitiveCount).toBe(1);
      expect(mobile.primitiveMaterialNames).not.toContain('Spacer');
    }
    expect(
      windows.every((r) => r.opening!.type === 'WINDOW' && r.opening!.sillHeight === 0.9),
    ).toBe(true);
    expect(doors.every((r) => r.opening!.type === 'DOOR' && r.opening!.sillHeight === 0)).toBe(
      true,
    );
    expect(new Set(windows.map((r) => r.opening!.operation))).toEqual(
      new Set(['FIXED', 'TILT_TURN', 'DOUBLE_LEAF']),
    );
    expect(Object.keys(out.freezeReport.stage)).toHaveLength(33);
  });

  it('refuses the same opening data when the pane count or the glass flag differs from the table', async () => {
    const id = 'pencere-sabit-beyaz-90x120';
    // no pane at all: the table says every g2a model is glazed
    await expect(
      convertOpeningFixtures(
        await openingScenario(
          { [id]: windowParts(id).filter((p) => !p.material.startsWith('Glass')) },
          'g2a',
        ),
      ),
    ).rejects.toThrow('opening_glass_expectation');
  });
});

describe('CV2-16g1b convertOpeningFixtures: sliding doors (g1b)', () => {
  it('builds an admissible delta of 21 products with the measured outer size, the sliding opening block and the per-node mobile glass', async () => {
    const out = await convertOpeningFixtures(await openingScenario({}, 'g1b'));
    expect(out.admissible).toBe(true);
    expect(out.manifest.records).toHaveLength(21);
    expect(out.freezeReport.gate).toMatchObject({ seedAdmissible: true, selectedCount: 21 });
    for (const record of out.manifest.records) {
      expect(record.categorySlug).toBe('kapi');
      expect(record.role).toBe('opening');
      expect(record.mount).toBe('wall');
      expect(record.sourceMetadata).toMatchObject({ mount: 'opening' });
      expect(record.modifications?.[0]?.receipt.path).toBe(
        `out-16g1b/${record.modelId}/receipt.json`,
      );
      expect(record.opening).toMatchObject({
        type: 'DOOR',
        operation: 'SLIDING',
        sillHeight: 0,
        stackHint: 'LEFT',
      });
      expect(['SURFACE', 'POCKET', 'IN_FRAME']).toContain(record.opening!.slideMode);
      expect(record.opening!.slideDepth).toBe(
        { SURFACE: 0.095, POCKET: 0.01, IN_FRAME: 0.025 }[record.opening!.slideMode!],
      );
      expect(Object.keys(out.freezeReport.stage)).toHaveLength(21);
    }
    // the hinged and window sets carry no sliding columns
    const g1a = await convertOpeningFixtures(await openingScenario());
    for (const record of g1a.manifest.records) {
      expect(record.opening!.slideMode).toBeUndefined();
      expect(record.opening!.slideDepth).toBeUndefined();
      expect(record.opening!.stackHint).toBeUndefined();
    }
  });

  it('refuses a glazed expectation without a pane and a pane where the table says none', async () => {
    const camli = 'kapi-barn-camli-90';
    await expect(
      convertOpeningFixtures(
        await openingScenario(
          { [camli]: slidingParts(camli).filter((p) => !p.material.startsWith('Glass')) },
          'g1b',
        ),
      ),
    ).rejects.toThrow('opening_glass_expectation');
    const lake = 'kapi-barn-lake-90';
    await expect(
      convertOpeningFixtures(
        await openingScenario(
          {
            [lake]: [
              ...slidingParts(lake),
              {
                node: 'Slide_Leaf',
                material: 'GlassFrosted',
                min: [-0.1, 1, 0.09],
                max: [0.1, 1.5, 0.1],
              },
            ],
          },
          'g1b',
        ),
      ),
    ).rejects.toThrow('opening_glass_expectation');
  });
});

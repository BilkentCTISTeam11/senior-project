import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  adaptA09Final,
  BULK_ANCHOR_RULE_TEXT,
  BULK_FAMILIES_INPUT_KIND,
  BULK_REVIEWED_PINS,
  BULK_ROLES_SHA256,
  BULK_RUN2_PINS,
  CategoryRolesSchema,
  bulkGateOptions,
  DEFAULT_LIMITS,
  evaluateGate,
  sha256,
  stableJson,
  type CategoryRoles,
  type Selection,
  type SelectionR4Families,
} from './index';
import { BULK_ROLES_BYTES } from './seed-data';
import {
  assertAttachPinsSet,
  attachMemberSources,
  buildVariantLabelsFile,
  embeddedAttachData,
  FAMILY_ATTACH_PINS,
  familySortOrder,
  loadVariantLabels,
  planFamilyAttach,
  serializeVariantLabels,
  verifyAttachInputs,
  VariantLabelsFileSchema,
  type AttachInputBytes,
  type AttachReviewedData,
  type FamilyAttachPins,
  type VariantLabelsFile,
} from './family-attach';
import {
  ABO_MAPPED_ARTIFACT,
  LEAVES,
  ROLES,
  SELECTION_ARTIFACT,
  selectionR2,
  standardRecords,
} from './testing/a09-synthetic';
import {
  BULK_CANDIDATES_SHA,
  bulkRecord,
  bulkScenario,
  siblingBytes,
  unselectedBaseAboRecord,
} from './testing/bulk-synthetic';
import { SYN_DEFAULTS, synthAttach } from './testing/attach-synthetic';
import { deriveFamilyOptionSet, type FamilyMemberSource } from './variant-labels';

const sorted = <T extends { source: string; modelId: string }>(rows: T[]) =>
  [...rows].sort((a, b) => (`${a.source}:${a.modelId}` < `${b.source}:${b.modelId}` ? -1 : 1));

/** A complete, clean wave-2 input: a seeded family with one sibling, two new single-model anchors and one quarantined model. */
function scenario(options: { quarantineSibling?: boolean; roles?: CategoryRoles } = {}) {
  const roles = options.roles ?? ROLES;
  const r3 = selectionR2();
  const r3Sha = sha256(stableJson(r3));
  const r3Artifact = { path: 'selection-r3.json', sha256: r3Sha, kind: 'selection' as const };
  const bulkSelection: Selection = {
    schemaVersion: 1,
    revision: 'r4-synthetic',
    sourceArtifacts: [r3Artifact],
    records: sorted([
      ...r3.records,
      { source: 'abo' as const, modelId: 'B0000000A1' },
      { source: 'abo' as const, modelId: 'B0000000A3' },
    ]),
  };
  // CV2-05f3-0c: the run used the amended families file; the bundle pins it and the report names it.
  const amendedFamilies = Buffer.from('{"synthetic":"amended abo-families"}\n');
  const familiesInput = {
    root: 'catalog' as const,
    path: 'cv2-05f/control-v1/abo-families-amended.json',
    sha256: sha256(amendedFamilies),
    bytes: amendedFamilies.length,
    kind: BULK_FAMILIES_INPUT_KIND,
  };
  const s = bulkScenario({
    base: [...standardRecords(), unselectedBaseAboRecord()],
    extraInputs: [familiesInput],
    pins: { familiesSha256: sha256(amendedFamilies) },
    additions: [
      bulkRecord('B0000000A1'),
      bulkRecord('B0000000A3'),
      options.quarantineSibling
        ? bulkRecord('B0000000A4', { status: 'quarantined', reasons: ['scale_outlier'] })
        : bulkRecord('B0000000A4'),
      bulkRecord('B0000000A2', { status: 'quarantined', reasons: ['scale_outlier'] }),
    ],
    siblingModelIds: ['B0000000A4'],
    overrides: {
      selection: bulkSelection,
      sourceArtifacts: [ABO_MAPPED_ARTIFACT, SELECTION_ARTIFACT, r3Artifact],
    },
  });
  const result = adaptA09Final(s.baseBundle, s.ctx);
  const gate = evaluateGate(
    result.manifests,
    bulkSelection,
    DEFAULT_LIMITS,
    roles,
    LEAVES,
    s.baseBundle.manifestSha256,
    bulkGateOptions(result.report.bulk!),
  );
  const keyOf = (modelId: string) =>
    result.manifests.flatMap((m) => m.records).find((r) => r.modelId === modelId)!.familyKey;
  const mk = (id: string) => `abo:model:${id}`;
  const families: SelectionR4Families = {
    schemaVersion: 1,
    revision: 'r4-families-synthetic',
    rule: { text: BULK_ANCHOR_RULE_TEXT },
    derivation: {
      dryRunReportSha256: sha256('run-1 report'),
      candidatesSha256: BULK_CANDIDATES_SHA,
      familiesSha256: sha256(amendedFamilies),
    },
    families: [
      { productKey: keyOf('B0000000A1'), anchor: mk('B0000000A1'), members: [mk('B0000000A1')] },
      { productKey: keyOf('B0000000A3'), anchor: mk('B0000000A3'), members: [mk('B0000000A3')] },
      ...(options.quarantineSibling
        ? [
            {
              productKey: keyOf('B000000001'),
              anchor: mk('B000000001'),
              members: [mk('B000000001')],
            },
          ]
        : [
            {
              productKey: keyOf('B000000001'),
              anchor: mk('B000000001'),
              members: [mk('B000000001'), mk('B0000000A4')],
            },
          ]),
    ].sort((a, b) => (a.productKey < b.productKey ? -1 : 1)),
    staged: [
      { modelKey: mk('B0000000A2'), reasons: ['scale_outlier'] },
      ...(options.quarantineSibling
        ? [{ modelKey: mk('B0000000A4'), reasons: ['scale_outlier'] }]
        : []),
    ].sort((a, b) => (a.modelKey < b.modelKey ? -1 : 1)),
  };
  const familiesBytes = Buffer.from(stableJson(families));
  const familiesSha = sha256(familiesBytes);
  // labels: derived by the 05v-5 engine from the manifest records, then written and pinned as a file
  const recordOf = (modelKey: string) =>
    result.manifests.flatMap((m) => m.records).find((r) => `abo:model:${r.modelId}` === modelKey)!;
  const labelsFile = buildVariantLabelsFile({
    revision: 'labels-synthetic',
    familiesSha256: familiesSha,
    families: families.families.map((f) => {
      const sources: FamilyMemberSource[] = f.members.map((modelKey) => {
        const r = recordOf(modelKey);
        return {
          modelId: r.modelId,
          privateName: r.privateSourceName,
          listing: {},
          dims: r.dimensions!,
          mount: r.mount,
          firstImageSha256: r.images[0]!.sha256,
        };
      });
      return {
        productKey: f.productKey,
        options: deriveFamilyOptionSet(sources, f.anchor.slice('abo:model:'.length)).options,
      };
    }),
  });
  const labelsBytes = Buffer.from(serializeVariantLabels(labelsFile));
  const bytes: AttachInputBytes = {
    manifests: Buffer.from(stableJson(result.manifests)),
    registry: Buffer.from(stableJson(s.ctx.registry)),
    report: Buffer.from(stableJson({ gate, adapter: result.report })),
    siblingOfSeeded: siblingBytes(['B0000000A4']),
    selectionR4Bulk: Buffer.from(stableJson(bulkSelection)),
    selectionR4Families: familiesBytes,
    variantLabels: labelsBytes,
  };
  const pinsOf = (b: AttachInputBytes): FamilyAttachPins => ({
    manifestsSha256: sha256(b.manifests),
    registrySha256: sha256(b.registry),
    reportSha256: sha256(b.report),
    siblingOfSeededSha256: sha256(b.siblingOfSeeded),
    selectionR4BulkSha256: sha256(b.selectionR4Bulk),
    selectionR4FamiliesSha256: sha256(b.selectionR4Families),
    variantLabelsSha256: sha256(b.variantLabels),
    dryRunReportSha256: sha256('run-1 report'),
  });
  const data: AttachReviewedData = {
    r3,
    r3FileSha256: r3Sha,
    roles,
    // the placement fallback of the planner is the repository table, whatever table the gate was computed with
    placementRoles: ROLES,
    leaves: LEAVES,
    defaults: SYN_DEFAULTS,
    defaultsSha256: sha256('defaults'),
  };
  return {
    bytes,
    pins: pinsOf(bytes),
    pinsOf,
    data,
    /** The reviewed bulk pins of this scenario (only the amended families file is consulted). */
    bulkPins: s.input.pins!,
    families,
    labelsFile,
    familiesSha,
    result,
    gate,
    keyOf,
  };
}

describe('pins fail closed', () => {
  it('ships with the r4, sibling and run-2 pins set (P1, P2) and only the variant labels unset, so it still refuses to verify (bulk_pins_unset)', () => {
    // After P2 only the variant labels (a wave-2 deliverable) are null.
    expect(
      Object.entries(FAMILY_ATTACH_PINS)
        .filter(([, v]) => v === null)
        .map(([k]) => k)
        .sort(),
    ).toEqual(['variantLabelsSha256']);
    expect(FAMILY_ATTACH_PINS.selectionR4BulkSha256).toBe(BULK_REVIEWED_PINS.selectionR4BulkSha256);
    expect(FAMILY_ATTACH_PINS.selectionR4FamiliesSha256).toBe(
      BULK_REVIEWED_PINS.selectionR4FamiliesSha256,
    );
    expect(FAMILY_ATTACH_PINS.siblingOfSeededSha256).toBe(BULK_REVIEWED_PINS.siblingOfSeededSha256);
    expect(() => assertAttachPinsSet()).toThrow('bulk_pins_unset');
    const s = scenario();
    expect(() => verifyAttachInputs(s.bytes, FAMILY_ATTACH_PINS, s.data, s.bulkPins)).toThrow(
      'bulk_pins_unset',
    );
    for (const key of Object.keys(s.pins) as Array<keyof FamilyAttachPins>)
      expect(
        () => verifyAttachInputs(s.bytes, { ...s.pins, [key]: null }, s.data, s.bulkPins),
        key,
      ).toThrow('bulk_pins_unset');
    expect(() => assertAttachPinsSet(s.pins)).not.toThrow();
  });

  it('embeds the reviewed seed data it needs (r3 selection, roles, leaves, defaults) with matching pins', () => {
    const data = embeddedAttachData();
    expect(data.r3.records.filter((r) => r.source === 'abo').length).toBeGreaterThan(200);
    expect(Object.keys(data.roles)).toEqual(expect.arrayContaining(data.leaves.slice(0, 3)));
    expect(data.defaultsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(data.r3FileSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('embeds the widened bulk role table, not the repository table (CV2-05f3-0a)', () => {
    const bulkFile = readFileSync(new URL('../data/category-roles-bulk-r1.json', import.meta.url));
    expect(BULK_ROLES_BYTES).toBe(bulkFile.toString('utf8'));
    expect(sha256(BULK_ROLES_BYTES)).toBe(BULK_ROLES_SHA256);
    const roles = embeddedAttachData().roles;
    expect(roles).toEqual(CategoryRolesSchema.parse(JSON.parse(bulkFile.toString('utf8'))));
    expect(roles['klima']!.mounts).toEqual(['wall', 'floor']);
    expect(roles['klima']!.mounts).not.toEqual(ROLES['klima']!.mounts);
  });

  it('shares the run-2 pins with the wave-1 importer (Q8); they are the accepted run 2', () => {
    expect(BULK_RUN2_PINS).toEqual({
      manifestsSha256: 'ef6fc552ed358143fddbc20ecb5ea7f094ec988b1e9263b84950ee8a71365d11',
      registrySha256: '5ea3f077aa06fc6519b7e7e5227e3835036f6eb2db150c60ec3e654f2041a12d',
      reportSha256: '81a4c038193e9ce314cb1d0435a207d62a54384995b591dde6522883407193ca',
      dryRunReportSha256: '85d37310fe71c8da9f610ad0b96e9d1901d1719031997da981551c8c2eb6d4f8',
    });
    expect(Object.isFrozen(BULK_RUN2_PINS)).toBe(true);
    for (const key of [
      'manifestsSha256',
      'registrySha256',
      'reportSha256',
      'dryRunReportSha256',
    ] as const)
      expect(FAMILY_ATTACH_PINS[key]).toBe(BULK_RUN2_PINS[key]);
  });
});

describe('verifyAttachInputs', () => {
  const s = scenario();
  const verified = verifyAttachInputs(s.bytes, s.pins, s.data, s.bulkPins);

  it('verifies a clean input and returns the plain struct the planner consumes', () => {
    expect(verified.families.map((f) => [f.members.length, f.wave])).toEqual(
      s.families.families
        .map((f) => [f.members.length, f.anchor === 'abo:model:B000000001' ? 'seeded' : 'new'])
        .sort(),
    );
    expect(verified.families.find((f) => f.members.length === 2)).toMatchObject({
      anchor: 'abo:model:B000000001',
      members: ['abo:model:B000000001', 'abo:model:B0000000A4'],
      wave: 'seeded',
    });
    expect(verified.staged).toEqual(s.families.staged);
    expect(verified.hashes.manifests).toBe(s.pins.manifestsSha256);
    expect(verified.hashes.gate).toBe(sha256(stableJson(s.gate)));
    expect(verified.records.size).toBe(4);
    expect(verified.labels).toEqual(VariantLabelsFileSchema.parse(s.labelsFile));
  });

  it('flows through member sources into a plan: the seeded family gets its sibling created', () => {
    const members = attachMemberSources(
      verified,
      Object.fromEntries(
        [...verified.records.values()].flatMap((e) =>
          e.record.images.map((i) => [i.sha256, 'jpeg']),
        ),
      ),
    );
    expect(members.map((m) => m.modelKey)).toEqual([
      'abo:model:B000000001',
      'abo:model:B0000000A4',
    ]);
    const sibling = members[1]!;
    expect(sibling).toMatchObject({
      mount: 'floor',
      categorySlug: 'sehpa',
      productKey: s.keyOf('B000000001'),
    });
    expect(sibling.recordSha256).toBe(
      sha256(stableJson(verified.records.get('abo:model:B0000000A4')!.record)),
    );
    expect(sibling.images.map((i) => i.ext)).toEqual(['jpg', 'jpg']);
    expect(JSON.stringify(sibling)).not.toMatch(/Synthetic Side Table|privateSourceName/);
    const pk = s.keyOf('B000000001');
    const anchorId = 'anchor-product-0001';
    const plan = planFamilyAttach({
      inputs: {
        manifestsSha256: verified.hashes.manifests,
        registrySha256: verified.hashes.registry,
        reportSha256: verified.hashes.report,
        gateSha256: verified.hashes.gate,
        selectionR4BulkSha256: verified.hashes.selectionR4Bulk,
        selectionR4FamiliesSha256: verified.hashes.selectionR4Families,
        variantLabelsSha256: verified.hashes.variantLabels,
        defaultsSha256: verified.hashes.defaults,
        categoryRolesSha256: verified.hashes.categoryRoles,
      },
      families: verified.families,
      members,
      labels: verified.labels,
      defaults: verified.defaults,
      roles: verified.roles,
      snapshot: {
        categories: { sehpa: { leaf: true, active: true } },
        placementRules: { sehpa: ['FLOOR'] },
        vendorFreePlan: true,
        families: {
          [pk]: {
            sourceProductId: 'src-1',
            anchorModelKeys: ['abo:model:B000000001'],
            anchor: {
              productId: anchorId,
              status: 'ACTIVE',
              deleted: false,
              takenDown: false,
              vendorId: 'v1',
              vendorStatus: 'APPROVED',
              kind: 'OBJECT',
              isBundle: false,
              categorySlug: 'sehpa',
              name: 'Synthetic Side Table',
            },
            family: null,
          },
        },
        boundModels: {},
        productIds: [],
        productSlugs: [],
        familyIds: [],
      },
    });
    expect(plan.counts.families.ATTACH).toBe(1);
    expect(plan.counts.skippedSingleModelFamilies).toBe(2);
    const created = plan.families[0]!.members[0]!;
    expect(created).toMatchObject({ class: 'CREATE', modelKey: 'abo:model:B0000000A4' });
    expect(created.desired!.name).toMatch(/^Synthetic Side Table, /);
    expect(plan.chunks).toEqual([expect.objectContaining({ wave: 'seeded', canary: true })]);
  });

  it('refuses an unsupported image format', () => {
    expect(() => attachMemberSources(verified, {})).toThrow('image_format_unsupported');
  });

  it('refuses every pin mismatch', () => {
    const tamper = (key: keyof AttachInputBytes) => ({
      ...s.bytes,
      [key]: Buffer.concat([Buffer.from(s.bytes[key]), Buffer.from(' ')]),
    });
    for (const [key, code] of [
      ['manifests', 'input_pin_mismatch:manifests'],
      ['registry', 'input_pin_mismatch:registry'],
      ['report', 'input_pin_mismatch:report'],
      ['siblingOfSeeded', 'additions_sibling_pin_mismatch'],
      ['selectionR4Bulk', 'selection_r4_pin_mismatch'],
      ['selectionR4Families', 'selection_r4_families_pin_mismatch'],
      ['variantLabels', 'labels_pin_mismatch'],
    ] as const)
      expect(() => verifyAttachInputs(tamper(key), s.pins, s.data, s.bulkPins), key).toThrow(code);
  });

  it('rejects a report without the bulk block (05f1b review) and a gate that does not recompute', () => {
    const report = JSON.parse(s.bytes.report.toString());
    const noBulk = { ...report, adapter: { ...report.adapter } };
    delete noBulk.adapter.bulk;
    const noBulkBytes = { ...s.bytes, report: Buffer.from(stableJson(noBulk)) };
    expect(() =>
      verifyAttachInputs(noBulkBytes, s.pinsOf(noBulkBytes), s.data, s.bulkPins),
    ).toThrow('attach_report_bulk_missing');
    const forged = { ...report, gate: { ...report.gate, admitted: report.gate.admitted + 1 } };
    const forgedBytes = { ...s.bytes, report: Buffer.from(stableJson(forged)) };
    expect(() =>
      verifyAttachInputs(forgedBytes, s.pinsOf(forgedBytes), s.data, s.bulkPins),
    ).toThrow('gate_recompute_mismatch');
  });

  // CV2-05f3-0a, fact 11: run 2 is gated with the widened bulk roles, so the recompute must use them and nothing else.
  it('recomputes the gate with the widened bulk roles the report was made with, and names the cause otherwise', () => {
    const bulkRoles = CategoryRolesSchema.parse(JSON.parse(BULK_ROLES_BYTES));
    const w = scenario({ roles: bulkRoles });
    expect(w.gate.categoryRolesSha256).toBe(sha256(stableJson(bulkRoles)));
    expect(w.gate.categoryRolesSha256).not.toBe(s.gate.categoryRolesSha256);
    expect(() => verifyAttachInputs(w.bytes, w.pins, w.data, w.bulkPins)).not.toThrow();
    // the frozen repository table (what the importer embedded before 05f3-0) can never reproduce it
    expect(() =>
      verifyAttachInputs(w.bytes, w.pins, { ...w.data, roles: ROLES }, w.bulkPins),
    ).toThrow('bulk_roles_mismatch');
    // and a report made with the repository table is refused against the bulk table
    expect(() =>
      verifyAttachInputs(s.bytes, s.pins, { ...s.data, roles: bulkRoles }, s.bulkPins),
    ).toThrow('bulk_roles_mismatch');
  });

  // CV2-05f3-0c: the report names the amended families file; a report without it or naming another one is refused.
  it('requires report.adapter.bulk.familiesSha256 to be the pinned amended families file', () => {
    const report = JSON.parse(s.bytes.report.toString());
    const withFamilies = (familiesSha256: string | undefined) => {
      const copy = structuredClone(report);
      if (familiesSha256 === undefined) delete copy.adapter.bulk.familiesSha256;
      else copy.adapter.bulk.familiesSha256 = familiesSha256;
      const bytes = { ...s.bytes, report: Buffer.from(stableJson(copy)) };
      return () => verifyAttachInputs(bytes, s.pinsOf(bytes), s.data, s.bulkPins);
    };
    expect(report.adapter.bulk.familiesSha256).toBe(s.bulkPins.familiesSha256);
    expect(withFamilies(undefined)).toThrow('attach_families_pin_mismatch');
    expect(withFamilies(sha256('original families'))).toThrow('attach_families_pin_mismatch');
    expect(() =>
      verifyAttachInputs(s.bytes, s.pins, s.data, { ...s.bulkPins, familiesSha256: null }),
    ).toThrow('bulk_pins_unset');
    expect(() =>
      verifyAttachInputs(s.bytes, s.pins, s.data, {
        ...s.bulkPins,
        familiesSha256: sha256('original families'),
      }),
    ).toThrow('attach_families_pin_mismatch');
    // the families file the r4 file was derived from must be the same one
    const files = JSON.parse(s.bytes.selectionR4Families.toString()) as SelectionR4Families;
    files.derivation.familiesSha256 = sha256('original families');
    const tampered = { ...s.bytes, selectionR4Families: Buffer.from(stableJson(files)) };
    expect(() => verifyAttachInputs(tampered, s.pinsOf(tampered), s.data, s.bulkPins)).toThrow(
      'selection_r4_families_source_mismatch',
    );
  });

  // CV2-05f3-0 decision: the gate is recomputed with the widened table, the placement fallback stays the repository table.
  it('keeps the repository table as the placement fallback: a klima floor sibling against a live rule [WALL] is not admitted', () => {
    const embedded = embeddedAttachData();
    expect(embedded.roles['klima']!.mounts).toContain('floor'); // the widened table (gate recompute)
    expect(embedded.placementRoles['klima']!.mounts).toEqual(['wall']); // the repository table (placement fallback)
    expect(embedded.placementRoles).toEqual(
      CategoryRolesSchema.parse(
        JSON.parse(readFileSync(new URL('../data/category-roles.json', import.meta.url), 'utf8')),
      ),
    );
    const synth = synthAttach(
      [{ members: 2, category: 'klima', anchorMount: 'wall', siblingMounts: ['floor'] }],
      {
        snapshot: {
          categories: { klima: { leaf: true, active: true } },
          placementRules: { klima: ['WALL'] },
        },
      },
    );
    const sibling = (roles: CategoryRoles) =>
      planFamilyAttach({
        ...synth.input,
        roles,
        defaults: {
          ...SYN_DEFAULTS,
          leaves: { klima: { fixtureType: 'NONE', priceTry: { min: 500, max: 5000 } } },
        },
      }).families[0]!.members[0]!;
    // the fallback the importer uses (repository table): refused, as the live rule refuses it
    expect(sibling(embedded.placementRoles)).toMatchObject({
      class: 'BLOCK',
      code: 'placement_anchor_not_allowed',
    });
    // had the widened table been the fallback, the same sibling would have been admitted against a live rule that refuses it
    expect(sibling(embedded.roles).code).not.toBe('placement_anchor_not_allowed');
  });

  it('rejects a sibling that failed a gate (it can never CREATE) through the families file coverage', () => {
    const q = scenario({ quarantineSibling: true });
    // the staged sibling is a staged row, not a member: the quarantined model is simply not a family member
    const v = verifyAttachInputs(q.bytes, q.pins, q.data, q.bulkPins);
    expect(v.families.every((f) => f.members.length === 1)).toBe(true);
    expect(v.staged.map((x) => x.modelKey)).toContain('abo:model:B0000000A4');
    // naming it as a member of the family anyway is refused
    const files = JSON.parse(q.bytes.selectionR4Families.toString()) as SelectionR4Families;
    const seeded = files.families.find((f) => f.anchor === 'abo:model:B000000001')!;
    seeded.members = ['abo:model:B000000001', 'abo:model:B0000000A4'];
    files.staged = files.staged.filter((x) => x.modelKey !== 'abo:model:B0000000A4');
    const tampered = { ...q.bytes, selectionR4Families: Buffer.from(stableJson(files)) };
    expect(() => verifyAttachInputs(tampered, q.pinsOf(tampered), q.data, q.bulkPins)).toThrow(
      'selection_r4_member_not_admitted',
    );
  });

  it('rejects a labels file derived from another families file', () => {
    const labels = { ...s.labelsFile, derivation: { familiesSha256: sha256('another') } };
    const bytes = { ...s.bytes, variantLabels: Buffer.from(stableJson(labels)) };
    expect(() => verifyAttachInputs(bytes, s.pinsOf(bytes), s.data, s.bulkPins)).toThrow(
      'labels_derivation_mismatch',
    );
  });

  it('rejects a category that has no defaults leaf', () => {
    expect(() =>
      verifyAttachInputs(
        s.bytes,
        s.pins,
        {
          ...s.data,
          defaults: {
            ...SYN_DEFAULTS,
            leaves: { 'duvar-rafi': SYN_DEFAULTS.leaves['duvar-rafi']! },
          },
        },
        s.bulkPins,
      ),
    ).toThrow('defaults_category_missing');
  });
});

describe('the labels file', () => {
  const pk = (c: string) => `abo:family:${c.repeat(32)}`;
  const mk = (i: number) => `abo:model:M${String(i).padStart(2, '0')}`;
  const familiesFile = (): SelectionR4Families => ({
    schemaVersion: 1,
    revision: 'x',
    rule: { text: BULK_ANCHOR_RULE_TEXT },
    derivation: {
      dryRunReportSha256: sha256('a'),
      candidatesSha256: sha256('b'),
      familiesSha256: sha256('c'),
    },
    families: [{ productKey: pk('1'), anchor: mk(3), members: [mk(1), mk(2), mk(3), mk(4)] }],
    staged: [],
  });
  const fam = familiesFile();
  const famSha = sha256(stableJson(fam));
  const source = (i: number, over: Partial<FamilyMemberSource> = {}): FamilyMemberSource => ({
    modelId: `M${String(i).padStart(2, '0')}`,
    privateName: `Article, ${['Black', 'White', 'Grey', 'Red'][i - 1]}`,
    listing: {},
    dims: { width: 1, depth: 0.5, height: 0.8 },
    mount: 'floor',
    firstImageSha256: sha256(`img${i}`),
    ...over,
  });
  const build = (over: Partial<Record<number, Partial<FamilyMemberSource>>> = {}) => {
    const sources = [1, 2, 3, 4].map((i) => source(i, over[i]));
    const set = deriveFamilyOptionSet(sources, 'M03');
    return buildVariantLabelsFile({
      revision: 'r',
      familiesSha256: famSha,
      families: [{ productKey: pk('1'), options: set.options }],
    });
  };
  const load = (file: VariantLabelsFile | object, pin?: string) => {
    const bytes = Buffer.from(stableJson(file));
    return loadVariantLabels(bytes, pin ?? sha256(bytes), fam, famSha);
  };

  it('numbers members over the whole frozen family: anchor 0, the others by model key', () => {
    expect([...familySortOrder(mk(3), fam.families[0]!.members)]).toEqual([
      [mk(3), 0],
      [mk(1), 1],
      [mk(2), 2],
      [mk(4), 3],
    ]);
  });

  it('round-trips a built file through the loader', () => {
    const file = build();
    expect(file.families[0]!.members.map((m) => [m.modelKey, m.sortOrder, m.label])).toEqual([
      [mk(3), 0, 'Gri'],
      [mk(1), 1, 'Siyah'],
      [mk(2), 2, 'Beyaz'],
      [mk(4), 3, 'Kırmızı'],
    ]);
    expect(load(file)).toEqual(file);
    expect(serializeVariantLabels(file)).toBe(stableJson(file));
  });

  it('round-trips photo chips with and without a mount phrase, and a held member', () => {
    const same = { privateName: 'Article' };
    const file = build({
      1: { ...same, mount: 'wall', firstImageSha256: 'a'.repeat(64) },
      2: { ...same, mount: 'wall', firstImageSha256: 'a'.repeat(64) },
      3: same,
      4: { ...same, firstImageSha256: 'd'.repeat(64) },
    });
    const members = file.families[0]!.members;
    expect(members.map((m) => m.label)).toEqual([
      'Standart',
      'Seçenek 1 · Duvara monte',
      'Seçenek 2 · Duvara monte',
      'Seçenek 3',
    ]);
    expect(members.map((m) => [m.photoChip, m.held])).toEqual([
      [false, false],
      [true, false],
      [true, true],
      [true, false],
    ]);
    expect(load(file)).toEqual(file);
  });

  it('refuses a missing pin, a pin mismatch and a bad shape', () => {
    const file = build();
    const bytes = Buffer.from(stableJson(file));
    expect(() => loadVariantLabels(bytes, null, fam, famSha)).toThrow('bulk_pins_unset');
    expect(() => loadVariantLabels(bytes, sha256('x'), fam, famSha)).toThrow('labels_pin_mismatch');
    expect(() => load({ ...file, extra: 1 })).toThrow('labels_invalid');
  });

  it('refuses a derivation from another families file, partial coverage and a wrong sort order', () => {
    const file = build();
    expect(() => load({ ...file, derivation: { familiesSha256: sha256('x') } })).toThrow(
      'labels_derivation_mismatch',
    );
    expect(() => load({ ...file, families: [] })).toThrow('labels_coverage_mismatch');
    const drop = {
      ...file,
      families: [{ ...file.families[0]!, members: file.families[0]!.members.slice(1) }],
    };
    expect(() => load(drop)).toThrow('labels_coverage_mismatch');
    const swapped = structuredClone(file);
    swapped.families[0]!.members[1]!.sortOrder = 2;
    swapped.families[0]!.members[2]!.sortOrder = 1;
    expect(() => load(swapped)).toThrow('labels_coverage_mismatch');
  });

  it('refuses inconsistent member rows', () => {
    const file = build();
    const mutate = (fn: (members: VariantLabelsFile['families'][number]['members']) => void) => {
      const copy = structuredClone(file);
      fn(copy.families[0]!.members);
      return copy;
    };
    const cases: Array<[string, (m: VariantLabelsFile['families'][number]['members']) => void]> = [
      ['duplicate label', (m) => (m[2]!.label = m[1]!.label)],
      [
        'chip number that only starts like the sort order',
        (m) => {
          m[1]!.label = 'Seçenek 12';
          m[1]!.photoChip = true;
          m[1]!.axis = 'OTHER';
          m[1]!.colourHex = null;
        },
      ],
      [
        'chip number with a mount phrase that only starts like the sort order',
        (m) => {
          m[1]!.label = 'Seçenek 10 · Zemin';
          m[1]!.photoChip = true;
          m[1]!.axis = 'OTHER';
          m[1]!.colourHex = null;
        },
      ],
      ['chip flag without an ordinal label', (m) => (m[1]!.photoChip = true)],
      ['ordinal label without the chip flag', (m) => (m[1]!.label = 'Seçenek 1')],
      [
        'chip with another ordinal',
        (m) => {
          m[1]!.label = 'Seçenek 2';
          m[1]!.photoChip = true;
          m[1]!.axis = 'OTHER';
          m[1]!.colourHex = null;
        },
      ],
      [
        'chip on a colour axis',
        (m) => {
          m[1]!.label = 'Seçenek 1';
          m[1]!.photoChip = true;
        },
      ],
      ['held without a chip', (m) => (m[1]!.held = true)],
      [
        'anchor held',
        (m) => {
          m[0]!.held = true;
        },
      ],
      [
        'colour on a size axis',
        (m) => {
          m[1]!.axis = 'SIZE';
          m[2]!.axis = 'SIZE';
          m[3]!.axis = 'SIZE';
          m[0]!.axis = 'SIZE';
        },
      ],
      ['two word axes', (m) => (m[1]!.axis = 'COLOUR_SIZE')],
      ['unknown facet token', (m) => (m[1]!.facetToken = 'mor-turuncu')],
      ['unknown material key', (m) => (m[1]!.materialKeys = ['unobtainium'])],
      ['invisible character', (m) => (m[1]!.label = 'Si​yah')],
      ['label too long', (m) => (m[1]!.label = 'x'.repeat(41))],
    ];
    for (const [name, fn] of cases) expect(() => load(mutate(fn)), name).toThrow('labels_invalid');
  });
});

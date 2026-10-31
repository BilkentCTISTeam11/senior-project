/**
 * Test-only synthetic input of the CV2-05f3-1 bulk importer planner. Every identity, digest and size is invented. Two builders:
 *  - `bulkImportScenario`: a real adapter run (base + bulk additions) with the gate, the r4 files and the pins, so `verifyBulkImportInputs` is
 *    exercised end to end on bytes (same pattern as the wave-2 attach scenario);
 *  - `syntheticVerified`: a `VerifiedBulkImport` of any size built directly (planner, canary, chunks and scale tests), over the REAL widened role
 *    table and the REAL seed defaults.
 */
import { readFileSync } from 'node:fs';
import type { z } from 'zod';
import { adaptA09Final } from '../a09-adapter';
import { createSelectionRevision3 } from '../selection-r3';
import { BULK_FAMILIES_INPUT_KIND } from '../a09-additions';
import {
  R4_BULK_REVISION,
  R4_FAMILIES_REVISION,
  R4_RUN1B_REVISION,
  R4_RUN2_PATHS,
  R4_RUN2_REVISION,
  type R4FreezePins,
} from '../r4-freeze';
import {
  BULK_CHANGE_NOTICE,
  BULK_VENDOR_SLUG,
  BULK_WIDENED_MOUNTS,
  serializeBulkStage,
  type BoundBulkStage,
  type BulkImportPins,
  type BulkStage,
  type BulkInputBytes,
  type BulkReviewedData,
  type VerifiedBulkAnchor,
  type VerifiedBulkImport,
} from '../bulk-import';
import { DEFAULT_LIMITS, evaluateGate } from '../gate';
import { createAboRegistry, sha256, stableJson } from '../identity';
import {
  CategoryRolesSchema,
  type ArtifactSchema,
  type CatalogRecord,
  type CategoryRoles,
  type Selection,
} from '../schema';
import { BULK_ANCHOR_RULE_TEXT, bulkGateOptions, type SelectionR4Families } from '../selection-r4';
import { SeedImportDefaultsSchema, seedSlug, uuid5, type SeedImportDefaults } from '../seed-import';
import { SYN_DEFAULTS } from './attach-synthetic';
import {
  ABO_MAPPED_ARTIFACT,
  fixtureRecord,
  LEAVES,
  ROLES,
  SELECTION_ARTIFACT,
  selectionR2,
  standardRecords,
} from './a09-synthetic';
import {
  BULK_CANDIDATES_SHA,
  BULK_POLICY_SHA,
  bulkRecord,
  BULK_FAMILIES,
  bulkScenario,
  siblingBytes,
  unselectedBaseAboRecord,
  type BulkRecordOptions,
} from './bulk-synthetic';

type Artifact = z.infer<typeof ArtifactSchema>;
const dataFile = (name: string) =>
  readFileSync(new URL(`../../data/${name}`, import.meta.url), 'utf8');
/** The committed widened role table (`BULK_ROLES_SHA256`) and the committed seed defaults. */
export const REAL_BULK_ROLES: CategoryRoles = CategoryRolesSchema.parse(
  JSON.parse(dataFile('category-roles-bulk-r1.json')),
);
export const REAL_REPOSITORY_ROLES: CategoryRoles = CategoryRolesSchema.parse(
  JSON.parse(dataFile('category-roles.json')),
);
export const REAL_DEFAULTS: SeedImportDefaults = SeedImportDefaultsSchema.parse(
  JSON.parse(dataFile('seed-import-defaults.json')),
);

/** Synthetic defaults whose one ABO vendor is the bulk vendor (the importer refuses any other). */
export const BULK_SYN_DEFAULTS: SeedImportDefaults = {
  ...SYN_DEFAULTS,
  vendors: [
    {
      slug: BULK_VENDOR_SLUG,
      name: 'Renoda Açık Katalog',
      email: 'renoda-acik-katalog@renoda.invalid',
      sources: ['abo'],
      description: 'synthetic',
    },
    SYN_DEFAULTS.vendors[1]!,
  ],
};

const sorted = <T extends { source: string; modelId: string }>(rows: T[]) =>
  [...rows].sort((a, b) => (`${a.source}:${a.modelId}` < `${b.source}:${b.modelId}` ? -1 : 1));
export const BULK_SYN_HASHES = {
  names: sha256('public-name-overrides'),
  bulkOverrides: sha256('category-overrides-bulk'),
  k1Overrides: sha256('category-overrides-k1'),
  amendedFamilies: Buffer.from('{"synthetic":"amended abo-families"}\n'),
};

export interface BulkImportScenarioOptions {
  /** Role table the gate is computed with (default `ROLES`); `data.roles` follows unless `dataRoles` is given. */
  roles?: CategoryRoles;
  dataRoles?: CategoryRoles;
  /** Per-anchor record options (`B0000000A1`, `B0000000A3`). */
  records?: Record<string, BulkRecordOptions>;
  /** Asset revisions file content (default: none). */
  assetRevisions?: Array<{
    modelKey: string;
    rev: number;
    primarySha256: string;
    mobileSha256: string;
  }>;
  defaults?: SeedImportDefaults;
  /** `false`: r3 keeps the blocked synthetic basin, so the recomputed gate is not seed-admissible. */
  admissibleSeed?: boolean;
  /**
   * The selected fixture (`panel-radiator-600`) is filed under `sehpa` (reviewed K1 override) with dimensions far from its generator parameters, so it is
   * gross-deviant: the adapter then lists the accepted selected `sehpa` rows as its `equivalents`, which grow when run 2 selects the new anchors.
   */
  grossDeviantSeed?: boolean;
}
/**
 * A complete, clean wave-1 input: a seeded family with one sibling (A4, never an anchor), two new single-model anchors (A1, A3) and one quarantined
 * model (A2). Every record carries the real `BULK_CHANGE_NOTICE` as its licence change.
 */
export function bulkImportScenario(options: BulkImportScenarioOptions = {}) {
  const roles = options.roles ?? ROLES;
  // The admissible revision 3 (the blocked synthetic basin dropped), as the a09 CLI tests build it.
  const base = selectionR2();
  const r3 =
    options.admissibleSeed === false
      ? base
      : createSelectionRevision3({
          base,
          revision: 'r3-synthetic-basin',
          reason: 'synthetic',
          changes: [
            {
              source: 'renoda-sam3d',
              modelId: 'basin-pedestal',
              change: 'drop',
              reason: 'synthetic',
            },
          ],
          sourceArtifacts: base.sourceArtifacts,
        });
  const r3Sha = sha256(stableJson(r3));
  const r3Artifact = { path: 'selection-r3.json', sha256: r3Sha, kind: 'selection' as const };
  const bulkSelection: Selection = {
    schemaVersion: 1,
    revision: R4_BULK_REVISION,
    sourceArtifacts: [r3Artifact],
    records: sorted([
      ...r3.records,
      { source: 'abo' as const, modelId: 'B0000000A1' },
      { source: 'abo' as const, modelId: 'B0000000A3' },
    ]),
  };
  const common = { changes: BULK_CHANGE_NOTICE };
  const familiesInput = {
    root: 'catalog' as const,
    path: 'cv2-05f/control-v1/abo-families-amended.json',
    sha256: sha256(BULK_SYN_HASHES.amendedFamilies),
    bytes: BULK_SYN_HASHES.amendedFamilies.length,
    kind: BULK_FAMILIES_INPUT_KIND,
  };
  const overrides = (selection: Selection, revisionArtifacts: Artifact[], revision: string) => ({
    selection,
    sourceArtifacts: [ABO_MAPPED_ARTIFACT, SELECTION_ARTIFACT, r3Artifact, ...revisionArtifacts],
    // As the real run: the registry names the amended families file it was built from (the freeze binds it to the families pin).
    registry: createAboRegistry(BULK_FAMILIES, revision, {
      path: familiesInput.path,
      sha256: sha256(BULK_SYN_HASHES.amendedFamilies),
    }),
    categoryOverrides: {
      sha256: BULK_SYN_HASHES.k1Overrides,
      revision: 'k1',
      bySourceId: new Map(
        options.grossDeviantSeed
          ? [
              [
                'fixture-panel-radiator-600',
                { categorySlug: 'sehpa', winner: 'a' as const, reason: 'synthetic K1' },
              ],
            ]
          : [],
      ),
    },
    bulkCategoryOverrides: {
      sha256: BULK_SYN_HASHES.bulkOverrides,
      revision: 'bulk-r1',
      bySourceId: new Map(),
    },
    publicNameOverrides: {
      sha256: BULK_SYN_HASHES.names,
      revision: 'names',
      bySourceId: new Map(),
    },
  });
  const buildRun = (selection: Selection, revision: string, extraArtifacts: Artifact[]) => {
    const s = bulkScenario({
      base: [
        ...standardRecords().map((r) =>
          options.grossDeviantSeed && r.sourceId === 'fixture-panel-radiator-600'
            ? fixtureRecord('panel-radiator-600', {
                categorySlug: 'sehpa',
                mount: 'floor',
                dims: { width: 1.2, depth: 0.5, height: 0.6 },
              })
            : r,
        ),
        unselectedBaseAboRecord(),
      ],
      extraInputs: [familiesInput],
      pins: { familiesSha256: sha256(BULK_SYN_HASHES.amendedFamilies) },
      additions: [
        bulkRecord('B0000000A1', { ...common, ...options.records?.['B0000000A1'] }),
        bulkRecord('B0000000A3', { ...common, ...options.records?.['B0000000A3'] }),
        bulkRecord('B0000000A4', common),
        bulkRecord('B0000000A2', { ...common, status: 'quarantined', reasons: ['scale_outlier'] }),
      ],
      siblingModelIds: ['B0000000A4'],
      overrides: {
        ...overrides(selection, extraArtifacts, revision),
        revision,
      },
    });
    const result = adaptA09Final(s.baseBundle, s.ctx);
    const gate = evaluateGate(
      result.manifests,
      selection,
      DEFAULT_LIMITS,
      roles,
      LEAVES,
      s.baseBundle.manifestSha256,
      bulkGateOptions(result.report.bulk!),
    );
    return { s, result, gate };
  };

  // Run 1b: the same bundle gated with r3 (`--revision a09-bulk-r4-run1b`), the input of the freeze.
  const one = buildRun(r3, R4_RUN1B_REVISION, []);
  const run1Bytes = {
    manifests: Buffer.from(stableJson(one.result.manifests)),
    registry: Buffer.from(stableJson(one.s.ctx.registry)),
    report: Buffer.from(stableJson({ gate: one.gate, adapter: one.result.report })),
  };
  const runOneSha = sha256(run1Bytes.report);

  const keyOf = (modelId: string) =>
    one.result.manifests.flatMap((m) => m.records).find((r) => r.modelId === modelId)!.familyKey;
  const mk = (id: string) => `abo:model:${id}`;
  // Hand-built (not derived): the expected r4 families file of this scenario.
  const families: SelectionR4Families = {
    schemaVersion: 1,
    revision: R4_FAMILIES_REVISION,
    rule: { text: BULK_ANCHOR_RULE_TEXT },
    derivation: {
      dryRunReportSha256: runOneSha,
      candidatesSha256: BULK_CANDIDATES_SHA,
      familiesSha256: sha256(BULK_SYN_HASHES.amendedFamilies),
    },
    families: [
      { productKey: keyOf('B0000000A1'), anchor: mk('B0000000A1'), members: [mk('B0000000A1')] },
      { productKey: keyOf('B0000000A3'), anchor: mk('B0000000A3'), members: [mk('B0000000A3')] },
      {
        productKey: keyOf('B000000001'),
        anchor: mk('B000000001'),
        members: [mk('B000000001'), mk('B0000000A4')],
      },
    ].sort((a, b) => (a.productKey < b.productKey ? -1 : 1)),
    staged: [{ modelKey: mk('B0000000A2'), reasons: ['status_review'] }],
  };
  const selectionR4BulkBytes = Buffer.from(stableJson(bulkSelection));
  const selectionR4FamiliesBytes = Buffer.from(stableJson(families));
  // Run 2: r4 selection, the three extra inputs among its source artifacts (`--revision a09-bulk-r4-run2`).
  const two = buildRun(bulkSelection, R4_RUN2_REVISION, [
    { path: R4_RUN2_PATHS.bulk, sha256: sha256(selectionR4BulkBytes), kind: 'selection' },
    { path: R4_RUN2_PATHS.families, sha256: sha256(selectionR4FamiliesBytes), kind: 'selection' },
    { path: R4_RUN2_PATHS.dryRunReport, sha256: runOneSha, kind: 'source_list' },
  ]);
  const { s, result, gate } = two;
  const revisionsBytes = Buffer.from(
    stableJson({
      schemaVersion: 1,
      revision: 'synthetic',
      assets: [...(options.assetRevisions ?? [])]
        .sort((a, b) => (a.modelKey < b.modelKey ? -1 : 1))
        .map((a) => ({ ...a, reason: 'synthetic bad glb' })),
    }),
  );
  const bytes: BulkInputBytes = {
    manifests: Buffer.from(stableJson(result.manifests)),
    registry: Buffer.from(stableJson(s.ctx.registry)),
    report: Buffer.from(
      stableJson({
        gate,
        adapter: result.report,
        selectionR4: {
          bulkSha256: sha256(selectionR4BulkBytes),
          familiesSha256: sha256(selectionR4FamiliesBytes),
          families: families.families.length,
          staged: families.staged.length,
        },
      }),
    ),
    siblingOfSeeded: siblingBytes(['B0000000A4']),
    selectionR4Bulk: selectionR4BulkBytes,
    selectionR4Families: selectionR4FamiliesBytes,
  };
  const pinsOf = (b: BulkInputBytes, anchorCount = 2): BulkImportPins => ({
    manifestsSha256: sha256(b.manifests),
    registrySha256: sha256(b.registry),
    reportSha256: sha256(b.report),
    dryRunReportSha256: runOneSha,
    selectionR4BulkSha256: sha256(b.selectionR4Bulk),
    selectionR4FamiliesSha256: sha256(b.selectionR4Families),
    siblingOfSeededSha256: sha256(b.siblingOfSeeded),
    policySha256: BULK_POLICY_SHA,
    candidatesSha256: BULK_CANDIDATES_SHA,
    familiesSha256: sha256(BULK_SYN_HASHES.amendedFamilies),
    publicNameOverridesSha256: BULK_SYN_HASHES.names,
    categoryOverridesBulkSha256: BULK_SYN_HASHES.bulkOverrides,
    categoryOverridesSha256: BULK_SYN_HASHES.k1Overrides,
    assetRevisionsSha256: sha256(revisionsBytes),
    anchorCount,
  });
  const data: BulkReviewedData = {
    r3,
    r3FileSha256: r3Sha,
    roles: options.dataRoles ?? roles,
    leaves: LEAVES,
    defaults: options.defaults ?? BULK_SYN_DEFAULTS,
    defaultsSha256: sha256('defaults'),
    assetRevisions: revisionsBytes,
  };
  // The reviewed pins the r4 freeze binds run 1b to (all derived from this scenario's bytes).
  const freezePins: R4FreezePins = {
    base: {
      manifestSha256: one.result.report.manifestSha256,
      completedSha256: one.result.report.completedSha256,
      samEquivalentsSha256: null,
      supplement: null,
    },
    selectionR3Sha256: r3Sha,
    categoryOverridesSha256: BULK_SYN_HASHES.k1Overrides,
    bulkCompletedSha256: one.result.report.bulk!.completedSha256,
    bulk: {
      ...s.input.pins!,
      familiesSha256: sha256(BULK_SYN_HASHES.amendedFamilies),
      publicNameOverridesSha256: BULK_SYN_HASHES.names,
      categoryOverridesBulkSha256: BULK_SYN_HASHES.bulkOverrides,
    },
  };
  return {
    bytes,
    pins: pinsOf(bytes),
    pinsOf,
    data,
    gate,
    result,
    families,
    keyOf,
    revisionsBytes,
    /** Run 1b (selection r3, `--revision a09-bulk-r4-run1b`): the bytes the freeze starts from, and their pins. */
    run1: { bytes: run1Bytes, gate: one.gate, result: one.result, sha256: runOneSha },
    freezePins,
    r3Path: r3Artifact.path,
  };
}

/* --------------------------------------------------- direct (sized) builder */

const hex32 = (seed: string) => sha256(seed).slice(0, 32);
export interface SyntheticOptions {
  /** `images` of anchor `i` (default: 4 when `i % 5 === 0`, 3 when `i % 7 === 0`, else 2). */
  images?: (i: number) => number;
  frontUnscreened?: (i: number) => boolean;
  /** Replace the product key of anchor `i` (slug-collision tests). */
  productKey?: (i: number) => string | undefined;
  publicName?: (i: number) => string;
  categories?: readonly string[];
  /** Prefix of model ids, product keys and names: two synthetic sets with different tags never share an identity (database checks). */
  tag?: string;
}
/**
 * 44 object categories of the real defaults (the real run has 44 anchor categories), the four categories 05f3a widened first so that even a small
 * synthetic set reaches their widened mounts.
 */
export const REAL_OBJECT_CATEGORIES: readonly string[] = (() => {
  const widened = Object.keys(BULK_WIDENED_MOUNTS);
  const others = Object.keys(REAL_DEFAULTS.leaves)
    .filter((slug) => REAL_BULK_ROLES[slug]?.role === 'object' && !widened.includes(slug))
    .sort();
  return [...widened, ...others].slice(0, 44);
})();

/**
 * `n` anchors across the categories (cycling), every mount of a category in turn (so the widened mounts of 05f3a occur), over the REAL widened
 * roles and REAL defaults. Plain objects shaped like the manifest records the planner reads.
 */
export function syntheticVerified(n: number, options: SyntheticOptions = {}): VerifiedBulkImport {
  const categories = options.categories ?? REAL_OBJECT_CATEGORIES;
  const anchors: VerifiedBulkAnchor[] = [];
  for (let i = 0; i < n; i++) {
    const category = categories[i % categories.length]!;
    const mounts = REAL_BULK_ROLES[category]!.mounts;
    const mount = mounts[Math.floor(i / categories.length) % mounts.length]!;
    const tag = options.tag ?? '';
    const modelId = `S${tag}${String(i).padStart(6, '0')}`;
    const modelKey = `abo:model:${modelId}`;
    const productKey =
      options.productKey?.(i) ?? `abo:family:${hex32(`syn-bulk-family-${tag}${i}`)}`;
    const imageCount = options.images?.(i) ?? (i % 5 === 0 ? 4 : i % 7 === 0 ? 3 : 2);
    const licence = {
      id: 'CC-BY-4.0',
      termsUrl: 'https://creativecommons.org/licenses/by/4.0/',
      attribution: 'Amazon.com — CC-BY-4.0',
      changes: BULK_CHANGE_NOTICE,
      author: 'Amazon.com',
      sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
    };
    const images = Array.from({ length: imageCount }, (_, k) => ({
      path: `img/${modelId}-${k}.jpg`,
      sha256: sha256(`${modelKey}:image:${k}`),
      bytes: 100_000 + k,
      width: 1200,
      height: 1200,
      role: 'catalogue_photo',
      licence,
    }));
    const record = {
      source: 'abo',
      modelId,
      upstreamItemId: modelId,
      familyKey: productKey,
      categorySlug: category,
      mount,
      dimensions: { width: 0.8, depth: 0.5, height: 0.6 },
      primary: {
        sha256: sha256(`${modelKey}:primary`),
        bytes: 400_000 + i,
        triangles: 12_000,
        bounds: { min: [-0.4, 0, -0.25], max: [0.4, 0.6, 0.25] },
      },
      mobile: {
        sha256: sha256(`${modelKey}:mobile`),
        bytes: 150_000 + i,
        triangles: 6_000,
        bounds: { min: [-0.4, 0, -0.25], max: [0.4, 0.6, 0.25] },
      },
      images,
      modelProvenance: { licence },
    } as unknown as CatalogRecord;
    anchors.push({
      record,
      productKey,
      modelKey,
      publicName: options.publicName?.(i) ?? `Synthetic Article ${tag}${i}`,
      scaleEvidence: 'dataset-attested-not-real-world-size',
      familyOriginalKey: `${category}|synthetic ${i}`,
      frontUnscreened: options.frontUnscreened?.(i) ?? i % 17 === 0,
      images: images.slice(0, 4) as unknown as CatalogRecord['images'],
    });
  }
  anchors.sort((a, b) => (a.productKey < b.productKey ? -1 : a.productKey > b.productKey ? 1 : 0));
  return {
    hashes: {
      manifests: sha256('manifests'),
      registry: sha256('registry'),
      report: sha256('report'),
      dryRunReport: sha256('run-1 report'),
      gate: sha256('gate'),
      selectionR4Bulk: sha256('selection-r4-bulk'),
      selectionR4Families: sha256('selection-r4-families'),
      siblingOfSeeded: sha256('sibling'),
      policy: BULK_POLICY_SHA,
      defaults: sha256('defaults'),
      categoryRoles: sha256('roles'),
      assetRevisions: sha256('asset revisions'),
    },
    roles: REAL_BULK_ROLES,
    defaults: REAL_DEFAULTS,
    anchors,
    assetRevisions: new Map(),
    seeded: [],
  };
}

/**
 * A stage for the anchors of `verified`, bound to its hashes and a synthetic export index: empty height maps (all cells null), the manifest's own
 * measured facts, every kept image jpeg. Built directly (not parsed), so a 5,000-anchor set stays cheap.
 */
export function syntheticStage(
  verified: Pick<VerifiedBulkImport, 'anchors' | 'hashes'>,
  exportIndexSha256 = sha256('export index'),
  over: (stage: BulkStage) => void = () => undefined,
): BoundBulkStage {
  const empty = { n: 16, min: Array(256).fill(null), max: Array(256).fill(null) };
  const measured = (m: { sha256: string; bytes: number; triangles: number; bounds: unknown }) => ({
    sha256: m.sha256,
    bytes: m.bytes,
    triangles: m.triangles,
    bounds: structuredClone(m.bounds) as BulkStage['records'][string]['primary']['bounds'],
  });
  const stage: BulkStage = {
    schemaVersion: 1,
    inputs: {
      manifestsSha256: verified.hashes.manifests,
      registrySha256: verified.hashes.registry,
      reportSha256: verified.hashes.report,
      defaultsSha256: verified.hashes.defaults,
      exportIndexSha256,
    },
    records: Object.fromEntries(
      verified.anchors.map((a) => [
        a.modelKey,
        {
          heightMap: structuredClone(empty),
          primary: measured(a.record.primary!),
          mobile: measured(a.record.mobile as never),
        },
      ]),
    ),
    imageFormats: Object.fromEntries(
      verified.anchors.flatMap((a) => a.images.map((i) => [i.sha256, 'jpeg'] as const)),
    ),
  };
  over(stage);
  return { sha256: sha256(serializeBulkStage(stage)), exportIndexSha256, stage };
}

/** Image formats for every image of the anchors (all jpeg). */
export const jpegFormats = (verified: Pick<VerifiedBulkImport, 'anchors'>) =>
  Object.fromEntries(
    verified.anchors.flatMap((a) => a.record.images.map((i) => [i.sha256, 'jpeg'] as const)),
  );
export const slugOf = (anchor: VerifiedBulkAnchor) =>
  seedSlug(anchor.publicName, anchor.productKey);
export const productIdOf = (anchor: VerifiedBulkAnchor) => uuid5(anchor.productKey);

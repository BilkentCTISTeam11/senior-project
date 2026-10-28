/**
 * Test-only synthetic S-shaped input set for the seed importer (CV2-05b-1). Never exported from a
 * package entry; every identity, digest and size is invented. Real role/leaf/defaults data is used.
 */
import { adaptA09Final } from '../a09-adapter';
import { DEFAULT_LIMITS, evaluateGate } from '../gate';
import { sha256, stableJson, type FamilyRegistry } from '../identity';
import { createSelectionRevision3, selectionCounts } from '../selection-r3';
import type { CatalogManifest } from '../schema';
import { SEED_DATA, type SeedDataBytes } from '../seed-data';
import type { SeedImportPins, SeedInputBytes, SeedSnapshot } from '../seed-import';
import {
  aboRecord,
  context,
  fixtureRecord,
  LEAVES,
  ROLES,
  samRecord,
  scenario,
  selectionR2,
  SELECTION_ARTIFACT,
} from './a09-synthetic';
import type { A09Record } from '../a09-final';

export interface SeedScenarioOptions {
  records?: A09Record[];
  /** Selection changes over the synthetic revision 2 (default: drop the basin, which A did not produce). */
  changes?: {
    source: 'abo' | 'renoda-fixture' | 'renoda-sam3d';
    modelId: string;
    change: 'add' | 'drop';
  }[];
  mutateManifests?: (manifests: CatalogManifest[]) => void;
  mutateRegistry?: (registry: FamilyRegistry) => void;
  mutateSelectionPins?: (pins: SeedImportPins) => SeedImportPins;
}
export const BASIN_DROP = {
  source: 'renoda-sam3d' as const,
  modelId: 'basin-pedestal',
  change: 'drop' as const,
};

/** Image formats by sha256 as the export index would report them (jpeg for ABO, png for renders). */
export function imageFormatsOf(manifests: CatalogManifest[]): Record<string, string> {
  const formats: Record<string, string> = {};
  for (const record of manifests.flatMap((m) => m.records))
    for (const image of record.images)
      formats[image.sha256] = record.source === 'abo' ? 'jpeg' : 'png';
  return formats;
}

export function seedScenario(options: SeedScenarioOptions = {}) {
  const records = options.records ?? [aboRecord(), fixtureRecord(), samRecord()];
  const base = selectionR2();
  const r3 = createSelectionRevision3({
    base,
    revision: 'r3-synthetic',
    reason: 'synthetic seed selection',
    changes: (options.changes ?? [BASIN_DROP]).map((c) => ({ ...c, reason: 'synthetic' })),
    sourceArtifacts: [SELECTION_ARTIFACT],
  });
  const s = scenario(records, { selection: r3 });
  const result = adaptA09Final(s.bundle, s.ctx);
  options.mutateManifests?.(result.manifests);
  const registry = structuredClone(s.ctx.registry);
  options.mutateRegistry?.(registry);
  const gate = evaluateGate(
    result.manifests,
    r3,
    DEFAULT_LIMITS,
    ROLES,
    LEAVES,
    s.bundle.manifestSha256,
  );
  const bytes: SeedInputBytes = {
    manifests: Buffer.from(stableJson(result.manifests)),
    registry: Buffer.from(stableJson(registry)),
    report: Buffer.from(
      stableJson({
        gate,
        adapter: result.report,
        inputPins: { categoryRolesMatchesA: false },
        processedFacts: [],
      }),
    ),
  };
  const r3Bytes = stableJson(r3);
  const r2Bytes = stableJson(base);
  const data: SeedDataBytes = { ...SEED_DATA, selectionR3: r3Bytes, selectionR2: r2Bytes };
  const counts = selectionCounts(r3);
  const pending = result.manifests
    .flatMap((m) => m.records)
    .filter((r) => r.selectedSeed && r.mobile && 'derivation' in r.mobile)
    .map((r) => `${r.source}:${r.modelId}`)
    .sort();
  const rawPins: SeedImportPins = {
    reportSha256: sha256(bytes.report),
    manifestsSha256: sha256(bytes.manifests),
    registrySha256: sha256(bytes.registry),
    selection: {
      sha256: sha256(r3Bytes),
      base: { revision: base.revision, sha256: sha256(r2Bytes) },
      expectedCounts: counts,
      total: r3.records.length,
    },
    categoryOverridesSha256: null,
    samEquivalentsSha256: null,
    categoryRolesSha256: sha256(SEED_DATA.categoryRoles),
    categoryRolesStableSha256: gate.categoryRolesSha256,
    canonicalLeavesSha256: sha256(SEED_DATA.canonicalLeaves),
    defaultsSha256: sha256(SEED_DATA.seedImportDefaults),
    finalManifestSha256: result.report.manifestSha256,
    finalCompletedSha256: result.report.completedSha256,
    supplementManifestSha256: null,
    supplementCompletedSha256: null,
    mobileDerivationPendingIds: pending,
    seedMetadataSha256: null,
    seedHeightMapsSha256: null,
  };
  const pins = options.mutateSelectionPins ? options.mutateSelectionPins(rawPins) : rawPins;
  return {
    bytes,
    data,
    pins,
    gate,
    manifests: result.manifests,
    registry,
    selection: r3,
    imageFormats: imageFormatsOf(result.manifests),
    ctx: context,
  };
}
export type SeedScenario = ReturnType<typeof seedScenario>;

/** A snapshot every synthetic record can be created against. */
export function openSnapshot(
  scenarioResult: Pick<SeedScenario, 'manifests'>,
  overrides: Partial<SeedSnapshot> = {},
): SeedSnapshot {
  const categories: Record<string, { leaf: boolean; active: boolean }> = {};
  const placementRules: Record<string, ('FLOOR' | 'WALL' | 'CEILING' | 'SURFACE')[]> = {};
  for (const slug of LEAVES) {
    categories[slug] = { leaf: true, active: true };
    placementRules[slug] = ['FLOOR', 'WALL', 'CEILING', 'SURFACE'];
  }
  void scenarioResult;
  return {
    categories,
    placementRules,
    vendorFreePlan: true,
    boundProducts: {},
    boundModels: {},
    productIds: [],
    productSlugs: [],
    vendors: {},
    ...overrides,
  };
}

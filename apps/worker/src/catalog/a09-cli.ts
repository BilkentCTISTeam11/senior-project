/** CV2-05a5 CLI modes: `a09-descriptors` (verify + descriptors) and `a09-dry-run` (adapter + gate). */
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  A09_REVIEWED_PINS,
  a09ExpectedRefs,
  adaptA09Final,
  dictionary,
  CategoryRolesSchema,
  createAboRegistry,
  DEFAULT_LIMITS,
  effectiveFixtureKinds,
  evaluateGate,
  loadCategoryOverrides,
  loadSamEquivalents,
  loadPinnedSelectionRevision3,
  parseStrictJson,
  ProcessedFactsSchema,
  SelectionSchema,
  sha256,
  SourceSchema,
  stableJson,
  validateA09Aliases,
  type ArtifactSchema,
  type A09ReviewedPins,
  type CategoryRoles,
} from '@keyif/catalog-manifest';
import { normalizedPath, writeOutputs } from './inspect.js';
import { descriptorJsonl } from './descriptors.js';
import {
  a09Descriptors,
  a09InputSha256,
  parseA09FinalDir,
  readA09Input,
  verificationReport,
  verifyA09Final,
} from './a09-io.js';

type Artifact = z.infer<typeof ArtifactSchema>;
export interface A09CliContext {
  root: string;
  take: (key: string, optional?: boolean) => string;
  finishFlags: () => void;
  load: (path: string, kind?: Artifact['kind']) => Promise<{ bytes: Buffer; artifact: Artifact }>;
}

/** Leaves of the canonical tree; the role table must cover exactly these slugs. */
export function canonicalLeaves(categories: unknown, roles: CategoryRoles): string[] {
  const rows = z
    .object({
      categories: z.array(z.object({ slug: z.string(), parentSlug: z.string().nullable() })),
    })
    .parse(categories).categories;
  const parents = new Set(rows.flatMap((c) => (c.parentSlug ? [c.parentSlug] : [])));
  const leaves = rows.filter((c) => !parents.has(c.slug)).map((c) => c.slug);
  if (
    leaves.some((slug) => !Object.hasOwn(roles, slug)) ||
    Object.keys(roles).some((slug) => !leaves.includes(slug))
  )
    throw new Error('category_role_keys_mismatch');
  return leaves;
}

/** K5: inspector output; its input artifact must be the descriptor file B regenerates now. */
const FactsFile = z.object({
  schemaVersion: z.literal(1),
  inputArtifact: z.object({ path: z.string(), sha256: z.string() }),
  records: z.array(ProcessedFactsSchema.extend({ source: SourceSchema })),
});
const SOURCES = ['abo', 'renoda-fixture', 'renoda-sam3d'] as const;
const sourceFile = { abo: 'abo', 'renoda-fixture': 'fixtures', 'renoda-sam3d': 'sam3d' } as const;
const factsFlag = {
  abo: '--facts-abo',
  'renoda-fixture': '--facts-fixtures',
  'renoda-sam3d': '--facts-sam',
} as const;
const strict = (bytes: Uint8Array) => parseStrictJson(Buffer.from(bytes).toString('utf8'));

export async function runA09Mode(
  mode: 'a09-parse' | 'a09-descriptors' | 'a09-dry-run',
  cli: A09CliContext,
  /** Reviewed pins; only tests pass another set. cli.ts never does and no flag can change it. */
  pins: A09ReviewedPins = A09_REVIEWED_PINS,
): Promise<number> {
  const { root, take } = cli;
  const finalDir = normalizedPath(root, take('--final'));
  const manifestSha256 = take('--manifest-sha256');
  const completedSha256 = take('--completed-sha256');
  // CV2-05a7b: optional supplement bundle; all four of its flags or none.
  const supplementDir = take('--supplement', true);
  const supplement = supplementDir
    ? {
        finalDir: normalizedPath(root, supplementDir),
        manifestSha256: take('--supplement-manifest-sha256'),
        completedSha256: take('--supplement-completed-sha256'),
        expectations: take('--supplement-expectations'),
      }
    : undefined;
  const bundleOptions = {
    root,
    finalDir,
    manifestSha256,
    completedSha256,
    ...(supplement ? { supplement } : {}),
  };
  if (mode === 'a09-parse') {
    // K9: read-only structural check of the real final directory; no alias, asset or output.
    cli.finishFlags();
    const { parsed } = await parseA09FinalDir(bundleOptions);
    const sources = dictionary<number>();
    const statuses = dictionary<number>();
    const flags = dictionary<number>();
    const reasons = dictionary<number>();
    for (const record of parsed.records) {
      sources[record.source] = (sources[record.source] ?? 0) + 1;
      statuses[record.status] = (statuses[record.status] ?? 0) + 1;
      for (const flag of record.flags) flags[flag.code] = (flags[flag.code] ?? 0) + 1;
      for (const code of record.reasons) reasons[code] = (reasons[code] ?? 0) + 1;
    }
    console.info(
      stableJson({
        mode,
        manifestSha256: parsed.hashes.files['final-manifest-v1.jsonl'],
        completedSha256: parsed.hashes.completed,
        records: parsed.records.length,
        sources,
        statuses,
        supplement: parsed.supplement,
        flags,
        reasons,
        inputPins: parsed.inputs.length,
        references: a09ExpectedRefs(parsed.records).size,
      }).trim(),
    );
    return 0;
  }
  // C8/S7: fixed alias allowlist mapped by explicit configuration, validated before any read.
  const aliasInput = {
    catalog: take('--alias-catalog'),
    abo: take('--alias-abo'),
    fixtures: take('--alias-fixtures'),
    sam: take('--alias-sam'),
  };
  const aliases = validateA09Aliases(aliasInput, { finalDir });
  if (supplement) validateA09Aliases(aliasInput, { finalDir: supplement.finalDir });
  const verifyOptions = { ...bundleOptions, aliases };
  if (mode === 'a09-descriptors') {
    const outDir = take('--out-dir');
    cli.finishFlags();
    const verified = await verifyA09Final(verifyOptions);
    const descriptors = a09Descriptors(verified.parsed.records, aliases);
    await writeOutputs([
      ...SOURCES.map((source) => ({
        path: resolve(outDir, `a09-${sourceFile[source]}-descriptors.jsonl`),
        content: descriptorJsonl(descriptors.filter((row) => row.source === source)),
      })),
      { path: resolve(outDir, 'a09-verification.json'), content: verificationReport(verified) },
    ]);
    const failed = verified.rows.filter((row) => row.error).length;
    // Counts of the merged view (base SUMMARY counts would be stale with a supplement).
    const sources = dictionary<number>();
    const statuses = dictionary<number>();
    for (const record of verified.parsed.records) {
      sources[record.source] = (sources[record.source] ?? 0) + 1;
      statuses[record.status] = (statuses[record.status] ?? 0) + 1;
    }
    console.info(
      stableJson({
        mode,
        manifestSha256: verified.parsed.hashes.files['final-manifest-v1.jsonl'],
        completedSha256: verified.parsed.hashes.completed,
        records: verified.parsed.records.length,
        sources,
        statuses,
        supplement: verified.parsed.supplement,
        references: verified.rows.length,
        failedReferences: failed,
      }).trim(),
    );
    return failed ? 2 : 0;
  }
  const mappedPath = take('--mapped');
  const familiesPath = take('--families');
  const samPath = take('--sam');
  const rolesPath = take('--roles');
  const categoriesPath = take('--categories');
  const selectionPath = take('--selection');
  const selectionSha256 = take('--selection-sha256');
  const baseSelectionPath = take('--base-selection');
  const factsPaths = SOURCES.map((source) => [source, take(factsFlag[source], true)] as const);
  const retiredPath = take('--retired-nominal', true);
  const overridesPath = take('--category-overrides');
  const overridesSha256 = take('--category-overrides-sha256');
  const equivalentsPath = take('--equivalents');
  const equivalentsSha256 = take('--equivalents-sha256');
  const ratio = take('--reference-deviation-ratio', true);
  const revision = take('--revision');
  const manifestOut = take('--manifest-out');
  const reportOut = take('--report-out');
  const registryOut = take('--registry-out');
  cli.finishFlags();
  // CV2-05a7d F1: every reviewed input is pinned in code; a flag value must equal its pin.
  if (selectionSha256 !== pins.selection.sha256) throw new Error('selection_pin_mismatch');
  if (overridesSha256 !== pins.categoryOverridesSha256)
    throw new Error('category_overrides_pin_mismatch');
  if (equivalentsSha256 !== pins.samEquivalentsSha256)
    throw new Error('sam_equivalents_pin_mismatch');
  const loaded = new Map<string, { bytes: Buffer; artifact: Artifact }>();
  const load = async (path: string, kind?: Artifact['kind']) => {
    const file = await cli.load(path, kind);
    const old = loaded.get(file.artifact.path);
    if (old && old.artifact.sha256 !== file.artifact.sha256) throw new Error('file_changed');
    if (!old) loaded.set(file.artifact.path, file);
    return file;
  };
  const mapped = await load(mappedPath);
  const families = await load(familiesPath);
  const sam = await load(samPath);
  const rolesFile = await load(rolesPath, 'taxonomy');
  const categoriesFile = await load(categoriesPath, 'taxonomy');
  const selectionFile = await load(selectionPath, 'selection');
  const baseFile = await load(baseSelectionPath, 'selection');
  const retired = retiredPath ? await load(retiredPath, 'approved_nominal') : undefined;
  const overridesFile = await load(overridesPath, 'taxonomy');
  const equivalentsFile = await load(equivalentsPath, 'source_list');
  const roles = CategoryRolesSchema.parse(strict(rolesFile.bytes));
  const leaves = canonicalLeaves(strict(categoriesFile.bytes), roles);
  // C2: the selection in use is the pinned revision 3 and must follow from its pinned revision-2 base.
  if (selectionFile.artifact.sha256 !== selectionSha256) throw new Error('selection_pin_mismatch');
  const selection = loadPinnedSelectionRevision3(
    selectionFile.bytes,
    SelectionSchema.parse(strict(baseFile.bytes)),
    pins.selection,
  );
  // K4: every artifact the selection cites is read in this run and must match its digest.
  for (const artifact of selection.sourceArtifacts) {
    const file = await load(artifact.path, artifact.kind);
    if (file.artifact.sha256 !== artifact.sha256) throw new Error('selection_artifact_mismatch');
  }
  const verified = await verifyA09Final(verifyOptions);
  // A must have built from exactly B's identity inputs; the role table is B's current authority.
  for (const [kind, file] of [
    ['abo_mapped', mapped],
    ['abo_families', families],
    ['sam_sources', sam],
  ] as const)
    if (a09InputSha256(verified.parsed, kind) !== file.artifact.sha256)
      throw new Error('a09_input_pin_mismatch');
  // S6: the three pinned fixture manifests are evidence of this run.
  const fixtureInputs = [];
  for (const kind of ['fixtures_base', 'fixtures_fix', 'fixtures_fix2'] as const) {
    const input = await readA09Input(root, verified.parsed, aliases, kind);
    fixtureInputs.push(input);
  }
  const fixtureKinds = effectiveFixtureKinds(
    fixtureInputs[0]!.bytes,
    fixtureInputs[1]!.bytes,
    fixtureInputs[2]!.bytes,
  );
  // K5/S6: facts must come from inspecting exactly the descriptors B derives from this manifest.
  const descriptors = a09Descriptors(verified.parsed.records, aliases);
  const facts = [];
  const factsArtifacts: Artifact[] = [];
  for (const [source, path] of factsPaths) {
    if (!path) continue;
    const file = await load(path, 'processed_facts');
    const parsed = FactsFile.parse(strict(file.bytes));
    const expected = sha256(descriptorJsonl(descriptors.filter((row) => row.source === source)));
    if (parsed.inputArtifact.sha256 !== expected) throw new Error('facts_descriptor_mismatch');
    if (parsed.records.some((row) => row.source !== source))
      throw new Error('facts_source_mismatch');
    facts.push(...parsed.records);
    factsArtifacts.push(file.artifact);
  }
  const registry = createAboRegistry(
    z.record(z.string(), z.array(z.string())).parse(strict(families.bytes)),
    revision,
    families.artifact,
  );
  const sourceArtifacts = [
    ...[...loaded.values()].map((file) => file.artifact),
    ...fixtureInputs.map((input) => input.artifact),
  ];
  const { manifests, report } = adaptA09Final(verified.bundle, {
    ...(verified.supplement ? { supplement: verified.supplement } : {}),
    revision,
    sourceArtifacts,
    categoryRoles: roles,
    canonicalLeaves: leaves,
    registry,
    selection,
    aboMapped: strict(mapped.bytes),
    aboMappedSha256: mapped.artifact.sha256,
    samSources: strict(sam.bytes),
    fixtureKinds,
    aliases,
    verification: verified.verification,
    processedFacts: facts,
    ...(retired ? { retiredNominal: strict(retired.bytes) } : {}),
    ...(ratio ? { referenceDeviationGrossRatio: Number(ratio) } : {}),
    categoryOverrides: loadCategoryOverrides(overridesFile.bytes, pins.categoryOverridesSha256),
    samEquivalents: loadSamEquivalents(equivalentsFile.bytes, pins.samEquivalentsSha256),
  });
  const gate = evaluateGate(
    manifests,
    selection,
    DEFAULT_LIMITS,
    roles,
    leaves,
    verified.parsed.hashes.files['final-manifest-v1.jsonl'],
  );
  const output = {
    gate,
    adapter: report,
    inputPins: {
      categoryRolesMatchesA:
        a09InputSha256(verified.parsed, 'category_roles') === rolesFile.artifact.sha256,
    },
    processedFacts: factsArtifacts,
  };
  await writeOutputs([
    { path: registryOut, content: stableJson(registry) },
    { path: manifestOut, content: stableJson(manifests) },
    { path: reportOut, content: stableJson(output) },
  ]);
  console.info(
    stableJson({
      mode,
      manifestSha256: report.manifestSha256,
      completedSha256: report.completedSha256,
      selection: report.selection.revision,
      selectionSha256: sha256(stableJson(selection)),
      totalRecords: gate.totalRecords,
      admitted: gate.admitted,
      blocked: gate.blocked,
      selectedCount: gate.selectedCount,
      seedAdmissible: gate.seedAdmissible,
    }).trim(),
  );
  return gate.seedAdmissible ? 0 : 2;
}

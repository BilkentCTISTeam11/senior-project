/** CV2-05a5 CLI modes: `a09-descriptors` (verify + descriptors) and `a09-dry-run` (adapter + gate). */
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  A09_REVIEWED_PINS,
  a09ExpectedRefs,
  adaptA09Final,
  anchorRows,
  assertBulkPinsSet,
  assertFamilyAmendment,
  BULK_GATE_PROFILE,
  BULK_REVIEWED_PINS,
  bulkGateOptions,
  canonicalLeaves,
  dictionary,
  CategoryRolesSchema,
  createAboRegistry,
  DEFAULT_LIMITS,
  effectiveFixtureKinds,
  evaluateGate,
  loadCategoryOverrides,
  loadPublicNameOverrides,
  loadSamEquivalents,
  loadPinnedSelectionRevision3,
  loadSelectionR4Bulk,
  loadSelectionR4Families,
  parseStrictJson,
  ProcessedFactsSchema,
  SelectionSchema,
  sha256,
  SourceSchema,
  stableJson,
  validateA09Aliases,
  type ArtifactSchema,
  type A09ReviewedPins,
  type BulkReviewedPins,
} from '@keyif/catalog-manifest';
import { normalizedPath, writeOutputs } from './inspect.js';
import { descriptorJsonl } from './descriptors.js';
import {
  a09Descriptors,
  a09InputSha256,
  A09_LARGE_READ_CAP,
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
  /** `readCap` defaults to 32 MiB; the run-1 report and the facts of ~7,300 records need `A09_LARGE_READ_CAP`. */
  load: (
    path: string,
    kind?: Artifact['kind'],
    readCap?: number,
  ) => Promise<{ bytes: Buffer; artifact: Artifact }>;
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
const additionsSummary = (info: {
  manifestSha256: string;
  completedSha256: string;
  policySha256: string;
  candidatesSha256: string;
  count: number;
  statuses: Record<string, number>;
  siblingModelIds: string[];
}) => ({
  manifestSha256: info.manifestSha256,
  completedSha256: info.completedSha256,
  policySha256: info.policySha256,
  candidatesSha256: info.candidatesSha256,
  count: info.count,
  statuses: info.statuses,
  siblingsOfSeeded: info.siblingModelIds.length,
});
const strict = (bytes: Uint8Array) => parseStrictJson(Buffer.from(bytes).toString('utf8'));

export async function runA09Mode(
  mode: 'a09-parse' | 'a09-descriptors' | 'a09-dry-run',
  cli: A09CliContext,
  /** Reviewed pins; only tests pass another set. cli.ts never does and no flag can change it. */
  pins: A09ReviewedPins = A09_REVIEWED_PINS,
  /** CV2-05f1b: reviewed bulk pins (all unset until a reviewed commit fills them); tests inject synthetic ones. */
  bulkPins: BulkReviewedPins = BULK_REVIEWED_PINS,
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
  // CV2-05f1b: the bulk additions bundle; `--profile bulk-abo-1` is required with it and forbidden without
  // it (strict stays the default, an unknown profile fails closed).
  const additionsDir = take('--additions', true);
  const profile = take('--profile', true);
  if (additionsDir) {
    if (!profile) throw new Error('profile_required');
    if (profile !== BULK_GATE_PROFILE) throw new Error('gate_profile_unknown');
  } else if (profile === BULK_GATE_PROFILE) throw new Error('profile_requires_additions');
  else if (profile && profile !== 'strict') throw new Error('gate_profile_unknown');
  // Fail closed before a single file of the bundle is read.
  if (additionsDir) assertBulkPinsSet(bulkPins);
  const additions = additionsDir
    ? {
        finalDir: normalizedPath(root, additionsDir),
        manifestSha256: take('--additions-manifest-sha256'),
        completedSha256: take('--additions-completed-sha256'),
        siblingOfSeeded: take('--additions-sibling-of-seeded'),
        pins: bulkPins,
      }
    : undefined;
  const bundleOptions = {
    root,
    finalDir,
    manifestSha256,
    completedSha256,
    ...(supplement ? { supplement } : {}),
    ...(additions ? { additions } : {}),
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
        ...(parsed.additions ? { additions: additionsSummary(parsed.additions) } : {}),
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
  if (additions) validateA09Aliases(aliasInput, { finalDir: additions.finalDir });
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
        ...(verified.parsed.additions
          ? { additions: additionsSummary(verified.parsed.additions) }
          : {}),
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
  // CV2-05f1b: the frozen revision-4 selection (run 2); both files, their pins and run 1's report.
  const r4Path = take('--selection-r4', true);
  const r4Sha256 = take('--selection-r4-sha256', true);
  const r4FamiliesPath = take('--selection-r4-families', true);
  const r4FamiliesSha256 = take('--selection-r4-families-sha256', true);
  const dryRunReportPath = take('--dry-run-report', true);
  const r4Flags = [r4Path, r4Sha256, r4FamiliesPath, r4FamiliesSha256, dryRunReportPath];
  if (r4Flags.some(Boolean) && (!r4Flags.every(Boolean) || !additions))
    throw new Error('selection_r4_flags_invalid');
  // CV2-05f: reviewed public-name overrides of the bulk additions (pinned in code; the flag value must equal the pin, and the flags are refused without a pin or without additions).
  // CV2-05f: the reviewed category corrections of the bulk additions (a list of its own, pinned in `BULK_REVIEWED_PINS`; the frozen K1 list and the seed pins stay as they are).
  const bulkOverridesPath = take('--category-overrides-bulk', true);
  const bulkOverridesSha256 = take('--category-overrides-bulk-sha256', true);
  const namesPath = take('--public-name-overrides', true);
  const namesSha256 = take('--public-name-overrides-sha256', true);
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
  const bulkOverridesPin = bulkPins.categoryOverridesBulkSha256 ?? null;
  if (bulkOverridesPath || bulkOverridesSha256) {
    if (!additions || !bulkOverridesPath || !bulkOverridesSha256)
      throw new Error('category_overrides_bulk_flags_invalid');
    if (!bulkOverridesPin || bulkOverridesSha256 !== bulkOverridesPin)
      throw new Error('category_overrides_bulk_pin_mismatch');
  } else if (additions && bulkOverridesPin) throw new Error('category_overrides_bulk_missing');
  const namesPin = bulkPins.publicNameOverridesSha256 ?? null;
  if (namesPath || namesSha256) {
    if (!additions || !namesPath || !namesSha256)
      throw new Error('public_name_overrides_flags_invalid');
    if (!namesPin || namesSha256 !== namesPin)
      throw new Error('public_name_overrides_pin_mismatch');
  } else if (additions && namesPin) throw new Error('public_name_overrides_missing');
  const loaded = new Map<string, { bytes: Buffer; artifact: Artifact }>();
  const load = async (path: string, kind?: Artifact['kind'], readCap?: number) => {
    const file = await cli.load(path, kind, readCap);
    const old = loaded.get(file.artifact.path);
    if (old && old.artifact.sha256 !== file.artifact.sha256) throw new Error('file_changed');
    if (!old) loaded.set(file.artifact.path, file);
    return file;
  };
  const mapped = await load(mappedPath);
  const families = await load(familiesPath);
  const sam = await load(samPath);
  const rolesFile = await load(rolesPath, 'taxonomy');
  // CV2-05f3-0a: a bulk run is gated with the one reviewed widened role table (raw bytes pinned in code); a run without the pin or with another file is refused.
  if (
    additions &&
    (!bulkPins.bulkRolesSha256 || rolesFile.artifact.sha256 !== bulkPins.bulkRolesSha256)
  )
    throw new Error('bulk_roles_pin_mismatch');
  const categoriesFile = await load(categoriesPath, 'taxonomy');
  const selectionFile = await load(selectionPath, 'selection');
  const baseFile = await load(baseSelectionPath, 'selection');
  const retired = retiredPath ? await load(retiredPath, 'approved_nominal') : undefined;
  const overridesFile = await load(overridesPath, 'taxonomy');
  const equivalentsFile = await load(equivalentsPath, 'source_list');
  const namesFile = namesPath ? await load(namesPath) : undefined;
  const bulkOverridesFile = bulkOverridesPath
    ? await load(bulkOverridesPath, 'taxonomy')
    : undefined;
  const roles = CategoryRolesSchema.parse(strict(rolesFile.bytes));
  const leaves = canonicalLeaves(strict(categoriesFile.bytes), roles);
  // C2: the selection in use is the pinned revision 3 and must follow from its pinned revision-2 base.
  if (selectionFile.artifact.sha256 !== selectionSha256) throw new Error('selection_pin_mismatch');
  const selectionR3 = loadPinnedSelectionRevision3(
    selectionFile.bytes,
    SelectionSchema.parse(strict(baseFile.bytes)),
    pins.selection,
  );
  // K4: every artifact the selection cites is read in this run and must match its digest.
  const loadCited = async (cited: typeof selectionR3) => {
    for (const artifact of cited.sourceArtifacts) {
      const file = await load(artifact.path, artifact.kind);
      if (file.artifact.sha256 !== artifact.sha256) throw new Error('selection_artifact_mismatch');
    }
  };
  await loadCited(selectionR3);
  const verified = await verifyA09Final(verifyOptions);
  // CV2-05f1b: with `--selection-r4` the frozen r4 bulk selection (pinned, over the pinned r3) is the
  // selection in use; run 1 (no r4 flags) keeps r3 so per-record admission is independent of r4.
  let selection = selectionR3;
  let r4Files: { families: Buffer; dryRunReportSha256: string; familiesSha256: string } | undefined;
  if (r4Path && verified.parsed.additions) {
    if (r4Sha256 !== bulkPins.selectionR4BulkSha256 || !bulkPins.selectionR4BulkSha256)
      throw new Error('selection_r4_pin_mismatch');
    if (
      r4FamiliesSha256 !== bulkPins.selectionR4FamiliesSha256 ||
      !bulkPins.selectionR4FamiliesSha256
    )
      throw new Error('selection_r4_families_pin_mismatch');
    const r4File = await load(r4Path, 'selection');
    selection = loadSelectionR4Bulk(
      r4File.bytes,
      bulkPins.selectionR4BulkSha256,
      selectionR3,
      selectionFile.artifact.sha256,
      new Set(verified.parsed.additions.siblingModelIds),
    );
    await loadCited(selection);
    const familiesFile = await load(r4FamiliesPath, 'selection');
    // The run-1 report (about 30 MB at 7.3k synthetic records) is bound by content: it must be this
    // bundle's report (same additions manifest and policy), not a stale one.
    const reportFile = await load(dryRunReportPath, undefined, A09_LARGE_READ_CAP);
    const run1 = (strict(reportFile.bytes) as { adapter?: { bulk?: Record<string, unknown> } })
      .adapter?.bulk;
    if (
      !run1 ||
      run1.manifestSha256 !== verified.parsed.additions.manifestSha256 ||
      run1.policySha256 !== verified.parsed.additions.policySha256
    )
      throw new Error('selection_r4_report_mismatch');
    // CV2-05f3-0c: run 1 must have been made with the amended families file this run uses (a report without the field, or with the original, is refused).
    if (!bulkPins.familiesSha256 || run1.familiesSha256 !== bulkPins.familiesSha256)
      throw new Error('selection_r4_families_source_mismatch');
    r4Files = {
      families: familiesFile.bytes,
      dryRunReportSha256: reportFile.artifact.sha256,
      familiesSha256: bulkPins.familiesSha256,
    };
  }
  // A must have built from exactly B's identity inputs; the role table is B's current authority.
  // CV2-05f: a run with reviewed family detachments passes the AMENDED families file; its sha is pinned in code (`familiesSha256`) and is the bundle's `bulk_families` input,
  // while A's own `abo_families` pin stays the original file, from which the amended one may differ only in ids of the additions bundle.
  const familiesAmended = verified.parsed.additions?.familiesSha256;
  for (const [kind, file] of [
    ['abo_mapped', mapped],
    ['abo_families', families],
    ['sam_sources', sam],
  ] as const)
    if (
      (kind === 'abo_families' && familiesAmended
        ? familiesAmended
        : a09InputSha256(verified.parsed, kind)) !== file.artifact.sha256
    )
      throw new Error('a09_input_pin_mismatch');
  if (familiesAmended) {
    const original = await readA09Input(root, verified.parsed, aliases, 'abo_families');
    const familiesShape = z.record(z.string(), z.array(z.string()));
    assertFamilyAmendment(
      familiesShape.parse(strict(Buffer.from(original.bytes))),
      familiesShape.parse(strict(families.bytes)),
      new Set([...(verified.parsed.additions?.gateIds ?? [])].map((id) => id.replace(/^abo:/, ''))),
      new Set(verified.parsed.additions?.siblingModelIds ?? []),
    );
  }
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
    const file = await load(path, 'processed_facts', A09_LARGE_READ_CAP);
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
    ...(verified.additions ? { additions: verified.additions } : {}),
    processedFacts: facts,
    ...(retired ? { retiredNominal: strict(retired.bytes) } : {}),
    ...(ratio ? { referenceDeviationGrossRatio: Number(ratio) } : {}),
    categoryOverrides: loadCategoryOverrides(overridesFile.bytes, pins.categoryOverridesSha256),
    ...(bulkOverridesFile
      ? { bulkCategoryOverrides: loadCategoryOverrides(bulkOverridesFile.bytes, bulkOverridesPin!) }
      : {}),
    ...(namesFile
      ? { publicNameOverrides: loadPublicNameOverrides(namesFile.bytes, namesPin!) }
      : {}),
    samEquivalents: loadSamEquivalents(equivalentsFile.bytes, pins.samEquivalentsSha256),
  });
  const gate = evaluateGate(
    manifests,
    selection,
    DEFAULT_LIMITS,
    roles,
    leaves,
    verified.parsed.hashes.files['final-manifest-v1.jsonl'],
    // The profile belongs to the additions bundle: only its ids are evaluated `bulk-abo-1`.
    report.bulk ? bulkGateOptions(report.bulk) : undefined,
  );
  // CV2-05f1b: the families side file must reconcile with this run's gate verdicts and the pinned rule.
  const additionIds = new Set(verified.parsed.additions?.gateIds ?? []);
  const r3AboIds = new Set(
    selectionR3.records.filter((r) => r.source === 'abo').map((r) => r.modelId),
  );
  const selectionFamilies =
    r4Files && verified.parsed.additions
      ? loadSelectionR4Families(r4Files.families, bulkPins.selectionR4FamiliesSha256!, {
          bulk: selection,
          r3: selectionR3,
          siblingModelIds: new Set(verified.parsed.additions.siblingModelIds),
          candidatesSha256: verified.parsed.additions.candidatesSha256,
          dryRunReportSha256: r4Files.dryRunReportSha256,
          familiesSha256: bulkPins.familiesSha256!,
          reportFamiliesSha256: r4Files.familiesSha256,
          // Universe of the families file: every additions model plus the selected r3 ABO models.
          rows: anchorRows(manifests, gate).filter(
            (row) => additionIds.has(`abo:${row.modelId}`) || r3AboIds.has(row.modelId),
          ),
        })
      : undefined;
  const output = {
    gate,
    adapter: report,
    inputPins: {
      categoryRolesMatchesA:
        a09InputSha256(verified.parsed, 'category_roles') === rolesFile.artifact.sha256,
    },
    processedFacts: factsArtifacts,
    ...(selectionFamilies
      ? {
          selectionR4: {
            bulkSha256: sha256(stableJson(selection)),
            familiesSha256: bulkPins.selectionR4FamiliesSha256,
            families: selectionFamilies.families.length,
            staged: selectionFamilies.staged.length,
          },
        }
      : {}),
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
      ...(report.bulk
        ? { profile: BULK_GATE_PROFILE, bulkRecords: report.bulk.numericGateOnly.records }
        : {}),
    }).trim(),
  );
  return gate.seedAdmissible ? 0 : 2;
}

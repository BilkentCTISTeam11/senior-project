/** Explicit local inputs/outputs only. Never imports the worker runtime environment. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  adaptAbo,
  adaptFixtures,
  adaptSam,
  ArtifactSchema,
  CategoryRolesSchema,
  createAboRegistry,
  createSelection,
  DEFAULT_LIMITS,
  evaluateGate,
  HashSchema,
  ManifestSchema,
  ProcessedFactsSchema,
  RecordSchema,
  ScaleEvidenceInputSchema,
  SelectionSchema,
  sha256,
  SourceSchema,
  stableJson,
} from '@keyif/catalog-manifest';
import {
  inspectImage,
  inspectModel,
  normalizedPath,
  readUnderRoot,
  writeOutputs,
  type InspectionOptions,
} from './inspect.js';
import { inspectionCode, inspectionError, parseJson } from './errors.js';
import { IS_INSPECTOR_BUNDLE } from './runtime.js';
const Descriptor = z.strictObject({
  source: SourceSchema,
  modelId: ProcessedFactsSchema.shape.modelId,
  status: z.string(),
  metadata: RecordSchema.pick({
    mount: true,
    dimensions: true,
    axisMapping: true,
    scaleBasis: true,
    modelProvenance: true,
    nameTr: true,
    descriptionTr: true,
    indicativePrice: true,
  }).partial(),
  primary: z.strictObject({
    path: z.string(),
    front: z
      .strictObject({ value: z.string().min(1).max(4096), artifactSha256: HashSchema })
      .optional(),
  }),
  mobile: z.strictObject({
    path: z.string(),
    front: z
      .strictObject({ value: z.string().min(1).max(4096), artifactSha256: HashSchema })
      .optional(),
  }),
  images: z.array(
    z.strictObject({
      path: z.string(),
      role: z.enum(['source_photo', 'catalogue_photo', 'studio_render', 'room_render']),
      licence: RecordSchema.shape.images.element.shape.licence,
    }),
  ),
});
async function execute(argv: string[]): Promise<number> {
  const mode = argv[0];
  const flags = new Map<string, string>();
  for (let i = 1; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || !value || value.startsWith('--') || flags.has(key))
      throw new Error('invalid_cli_flag');
    flags.set(key, value);
  }
  const take = (key: string, optional = false): string => {
    const value = flags.get(key);
    flags.delete(key);
    if (!value && !optional) throw new Error('missing_cli_flag');
    return value ?? '';
  };
  const root = resolve(take('--root'));
  const load = async (
    argument: string,
    kind: z.infer<typeof ArtifactSchema>['kind'] = 'source_list',
  ) => {
    const path = normalizedPath(root, argument);
    const bytes = await readUnderRoot(root, path, { hardReadCap: 32 * 1024 * 1024 });
    return { bytes, artifact: ArtifactSchema.parse({ path, sha256: sha256(bytes), kind }) };
  };
  if (mode === 'inspect') {
    const input = take('--input');
    const out = take('--out');
    const cap = take('--hard-read-cap', true);
    const pixels = take('--max-input-pixels', true);
    if (flags.size) throw new Error('unknown_cli_flags');
    const options: InspectionOptions = {
      ...(cap ? { hardReadCap: Number(cap) } : {}),
      ...(pixels ? { maxInputPixels: Number(pixels) } : {}),
    };
    if (
      options.maxInputPixels !== undefined &&
      (!Number.isSafeInteger(options.maxInputPixels) ||
        options.maxInputPixels < 1 ||
        options.maxInputPixels > 40000000)
    )
      throw new Error('invalid_pixel_limit');
    const source = await load(input);
    const records = [];
    const descriptorErrors: { lineIndex: number; error: string }[] = [];
    for (const [lineIndex, line] of source.bytes.toString('utf8').split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      let row: z.infer<typeof Descriptor>;
      try {
        row = Descriptor.parse(parseJson(line));
      } catch (error) {
        descriptorErrors.push({
          lineIndex,
          error: error instanceof z.ZodError ? 'invalid_descriptor' : inspectionCode(error),
        });
        continue;
      }
      const errors: { path: string; error: string }[] = [];
      const attempt = async <T>(
        raw: string,
        action: (path: string) => Promise<T>,
      ): Promise<T | undefined> => {
        let path = '<invalid-path>';
        try {
          path = normalizedPath(root, raw);
          return await action(path);
        } catch (error) {
          errors.push({ path, error: inspectionCode(error) });
          return undefined;
        }
      };
      const primary = await attempt(row.primary.path, async (path) => ({
        ...(await inspectModel(root, path, options)),
        ...(row.primary.front ? { front: row.primary.front } : {}),
      }));
      const mobile = await attempt(row.mobile.path, async (path) => ({
        ...(await inspectModel(root, path, options)),
        ...(row.mobile.front ? { front: row.mobile.front } : {}),
      }));
      const images = [];
      for (const image of row.images) {
        const result = await attempt(image.path, async (path) => ({
          ...(await inspectImage(root, path, image.role, options)),
          ...(image.licence ? { licence: image.licence } : {}),
        }));
        if (result) images.push(result);
      }
      records.push({
        source: row.source,
        ...ProcessedFactsSchema.parse({
          modelId: row.modelId,
          status: row.status,
          facts: {
            ...row.metadata,
            ...(primary ? { primary } : {}),
            ...(mobile ? { mobile } : {}),
            images,
            errors,
          },
        }),
      });
    }
    await writeOutputs([
      {
        path: out,
        content: stableJson({
          schemaVersion: 1,
          inputArtifact: source.artifact,
          records,
          descriptorErrors,
        }),
      },
    ]);
    return descriptorErrors.length || records.some((r) => r.facts.errors?.length) ? 2 : 0;
  }
  if (mode !== 'dry-run' && mode !== 'emit-selection') throw new Error('invalid_cli_mode');
  const mappedPath = take('--mapped');
  const familiesPath = take('--families');
  const curatedPath = take('--curated');
  const samPath = take('--sam');
  const categoriesPath = take('--categories');
  const rolesPath = take('--roles');
  const handoffPath = take('--handoff');
  const factsPath = take('--facts', true);
  const fixturesPath = take('--fixtures', true);
  const fixesPath = take('--fixture-fixes', true);
  const nominalPath = take('--nominal-evidence', true);
  const generatorPath = take('--generator-evidence', true);
  const selectionPath = mode === 'dry-run' ? take('--selection') : '';
  const selectionOut = mode === 'emit-selection' ? take('--selection-out') : '';
  const manifestOut = mode === 'dry-run' ? take('--manifest-out') : '';
  const reportOut = mode === 'dry-run' ? take('--report-out') : '';
  const registryOut = mode === 'dry-run' ? take('--registry-out') : '';
  const revision = take('--revision');
  if (flags.size) throw new Error('unknown_cli_flags');
  const inputs: (readonly [string, z.infer<typeof ArtifactSchema>['kind']])[] = [
    [mappedPath, 'source_list'],
    [familiesPath, 'source_list'],
    [curatedPath, 'source_list'],
    [samPath, 'source_list'],
    [categoriesPath, 'taxonomy'],
    [rolesPath, 'taxonomy'],
    [handoffPath, 'handoff'],
    ...(factsPath ? [[factsPath, 'processed_facts'] as const] : []),
    ...(fixturesPath ? [[fixturesPath, 'source_list'] as const] : []),
    ...(fixesPath ? [[fixesPath, 'source_list'] as const] : []),
    ...(nominalPath ? [[nominalPath, 'approved_nominal'] as const] : []),
    ...(generatorPath ? [[generatorPath, 'generator_params'] as const] : []),
    ...(selectionPath ? [[selectionPath, 'selection'] as const] : []),
  ];
  const loaded = await Promise.all(inputs.map(([path, kind]) => load(path, kind)));
  const at = (path: string) => loaded[inputs.findIndex(([p]) => p === path)]!;
  const json = (path: string): unknown => parseJson(at(path).bytes.toString('utf8'));
  const sourceArtifacts = loaded.map((r) => r.artifact);
  const roles = CategoryRolesSchema.parse(json(rolesPath));
  const categories = z
    .object({
      categories: z.array(z.object({ slug: z.string(), parentSlug: z.string().nullable() })),
    })
    .parse(json(categoriesPath)).categories;
  const parents = new Set(categories.flatMap((c) => (c.parentSlug ? [c.parentSlug] : [])));
  const leaves = categories.filter((c) => !parents.has(c.slug)).map((c) => c.slug);
  if (
    leaves.some((slug) => !Object.hasOwn(roles, slug)) ||
    Object.keys(roles).some((slug) => !leaves.includes(slug))
  )
    throw new Error('category_role_keys_mismatch');
  const evidence = [nominalPath, generatorPath].filter(Boolean).map((path) => {
    const parsed = ScaleEvidenceInputSchema.parse(json(path));
    if (parsed.kind !== at(path).artifact.kind) throw new Error('scale_evidence_kind_mismatch');
    return { ...parsed, sha256: at(path).artifact.sha256 };
  });
  const facts = factsPath
    ? z
        .object({
          schemaVersion: z.literal(1),
          records: z.array(ProcessedFactsSchema.extend({ source: SourceSchema })),
        })
        .parse(json(factsPath)).records
    : [];
  for (const f of facts) {
    const basis = f.facts.scaleBasis;
    if (basis && basis.kind !== 'source_model_extent') {
      const dedicated = evidence.find(
        (e) => e.sha256 === basis.evidenceSha256 && e.kind === basis.kind,
      );
      if (
        !dedicated?.records.some(
          (r) =>
            r.source === f.source &&
            r.modelId === f.modelId &&
            stableJson(r.values) === stableJson(basis.values),
        )
      )
        throw new Error('scale_evidence_record_mismatch');
    }
  }
  const context = { revision, sourceArtifacts, categoryRoles: roles };
  const mapped = json(mappedPath);
  const families = z.record(z.string(), z.array(z.string())).parse(json(familiesPath));
  const curated = json(curatedPath);
  const sam = json(samPath);
  const registry = createAboRegistry(families, revision, at(familiesPath).artifact);
  const manifests = [
    adaptAbo(mapped, registry, curated, {
      ...context,
      scaleEvidenceSha256: at(mappedPath).artifact.sha256,
      processedFacts: facts.filter((f) => f.source === 'abo').map(({ source: _source, ...f }) => f),
    }),
    adaptSam(sam, {
      ...context,
      processedFacts: facts
        .filter((f) => f.source === 'renoda-sam3d')
        .map(({ source: _source, ...f }) => f),
    }),
  ];
  if (fixturesPath)
    manifests.push(
      adaptFixtures(json(fixturesPath), fixesPath ? json(fixesPath) : [], {
        ...context,
        processedFacts: facts
          .filter((f) => f.source === 'renoda-fixture')
          .map(({ source: _source, ...f }) => f),
      }),
    );
  else if (facts.some((f) => f.source === 'renoda-fixture') || fixesPath)
    throw new Error('fixture_input_missing');
  manifests.forEach((m) => ManifestSchema.parse(m));
  if (mode === 'emit-selection') {
    const selection = createSelection(
      manifests,
      revision,
      sourceArtifacts.filter((a) => a.kind === 'source_list' || a.kind === 'taxonomy'),
    );
    await writeOutputs([{ path: selectionOut, content: stableJson(selection) }]);
    console.info(
      stableJson({
        mode,
        selectedCount: selection.records.length,
        selectionSha256: sha256(stableJson(selection)),
        sourceArtifacts: selection.sourceArtifacts,
      }).trim(),
    );
    return 0;
  }
  const selection = SelectionSchema.parse(json(selectionPath));
  const report = {
    ...evaluateGate(
      manifests,
      selection,
      DEFAULT_LIMITS,
      roles,
      leaves,
      at(handoffPath).artifact.sha256,
    ),
    inputCounts: {
      mapped: z.array(z.unknown()).parse(mapped).length,
      families: Object.keys(families).length,
      curated: z.array(z.unknown()).parse(curated).length,
      sam: z.array(z.unknown()).parse(sam).length,
    },
    taxonomyBlockers: manifests
      .flatMap((m) => m.records)
      .filter((r) => r.selectedSeed && (!leaves.includes(r.categorySlug) || r.role !== 'object'))
      .reduce<Record<string, { total: number; selected: number }>>((acc, r) => {
        const row = (acc[r.categorySlug] ??= { total: 0, selected: 0 });
        row.total++;
        row.selected++;
        return acc;
      }, Object.create(null)),
    taxonomyQuarantine: manifests
      .flatMap((m) => m.records)
      .filter((r) => !r.selectedSeed && (!leaves.includes(r.categorySlug) || r.role !== 'object'))
      .reduce<Record<string, { total: number; selected: number }>>((acc, r) => {
        const row = (acc[r.categorySlug] ??= { total: 0, selected: 0 });
        row.total++;
        return acc;
      }, Object.create(null)),
  };
  await writeOutputs([
    { path: registryOut, content: stableJson(registry) },
    { path: manifestOut, content: stableJson(manifests) },
    { path: reportOut, content: stableJson(report) },
  ]);
  console.info(
    stableJson({
      inputCounts: report.inputCounts,
      totalRecords: report.totalRecords,
      blocked: report.blocked,
      selectedCount: report.selectedCount,
      seedAdmissible: report.seedAdmissible,
      sourceArtifacts,
      taxonomyBlockers: report.taxonomyBlockers,
      taxonomyQuarantine: report.taxonomyQuarantine,
    }).trim(),
  );
  return report.seedAdmissible ? 0 : 2;
}
export async function runCli(argv: string[]): Promise<number> {
  try {
    return await execute(argv);
  } catch (error) {
    throw inspectionError(error);
  }
}
if (
  !IS_INSPECTOR_BUNDLE &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(inspectionCode(error));
      process.exitCode = 1;
    });

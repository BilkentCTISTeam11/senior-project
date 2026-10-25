import { derivePublicName } from './names';
import {
  FIXTURE_EXCLUSION_REASONS,
  FIXTURE_EXCLUSIONS,
  FIXTURE_KIND_CATEGORY,
  fixtureExclusion,
  validateFixtureSelection,
} from './fixture-policy';
import {
  applySelectionPolicy,
  SEED_SELECTION_POLICY,
  validateSelectionPolicyCandidates,
} from './selection-policy';
import { z } from 'zod';
import {
  AXIS_MAPPING,
  type ArtifactSchema,
  ManifestSchema,
  MountSchema,
  ProcessedFactsSchema,
  SelectionSchema,
  type CatalogManifest,
  type CatalogRecord,
  type CategoryRoles,
  type ProcessedFacts,
  type Selection,
  type Source,
} from './schema';
import {
  byteCompare,
  createAboRegistry,
  indexRegistry,
  sha256,
  stableJson,
  type FamilyRegistry,
} from './identity';

/** Reviewed source alias; A's original lists and registry keys are never changed. */
export const CATEGORY_SLUG_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  eviye: 'evye',
});
function sourceCategory(source: Source, slug: string): string {
  return source !== 'renoda-fixture' && Object.hasOwn(CATEGORY_SLUG_ALIASES, slug)
    ? CATEGORY_SLUG_ALIASES[slug]!
    : slug;
}
function finalizeRecord(record: CatalogRecord, ctx: AdapterContext): CatalogRecord {
  const mapping = Object.hasOwn(ctx.categoryRoles, record.categorySlug)
    ? ctx.categoryRoles[record.categorySlug]
    : undefined;
  // A converter may already have applied the role default or a reviewed kind rule (island hood ->
  // ceiling). Whenever the raw source mount differs from the converted one (openings excepted), the
  // change is audited as mount_overridden; the raw mount is never re-applied over the reviewed choice.
  const rawMount = record.sourceMetadata?.mount;
  const auditedRaw =
    rawMount && rawMount !== 'opening' && rawMount !== record.mount ? rawMount : undefined;
  const result =
    mapping &&
    !mapping.mounts.includes(record.mount) &&
    mapping.mounts.includes(mapping.defaultMount)
      ? {
          ...record,
          mount: mapping.defaultMount,
          information: [
            { code: 'mount_overridden' as const, from: record.mount, to: mapping.defaultMount },
          ],
        }
      : auditedRaw
        ? {
            ...record,
            information: [
              { code: 'mount_overridden' as const, from: auditedRaw, to: record.mount },
            ],
          }
        : record;
  return applySelectionPolicy({ ...result, publicName: derivePublicName(result) });
}
const AboRows = z.array(
  z.object({
    id: z.string().min(1),
    item_id: z.string().min(1),
    slug: z.string(),
    name: z.string(),
    ext: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
  }),
);
const CuratedRows = z.array(z.object({ id: z.string().min(1), family: z.string().min(1) }));
const SamRows = z.array(
  z.object({
    name: z.string().min(1),
    category: z.string(),
    mount: MountSchema.optional(),
    source: z.string(),
    status: z.string(),
    photo: z.string(),
    licence: z.string(),
    author: z.string(),
    note: z.string().optional(),
  }),
);
const FixtureRows = z.array(
  z
    .object({
      name: z.string().min(1),
      category: z.string(),
      mount: MountSchema.optional(),
      kind: z.string().optional(),
      exclusion: z.enum(FIXTURE_EXCLUSIONS).optional(),
    })
    .passthrough(),
);
export interface AdapterContext {
  revision: string;
  sourceArtifacts: z.infer<typeof ArtifactSchema>[];
  categoryRoles: CategoryRoles;
  processedFacts?: ProcessedFacts[];
  scaleEvidenceSha256?: string;
}
function unique<T>(rows: T[], id: (row: T) => string): Map<string, T> {
  const result = new Map<string, T>();
  for (const row of rows) {
    const key = id(row);
    if (result.has(key)) throw new Error(`Duplicate identity: ${key}`);
    result.set(key, row);
  }
  return result;
}
function enrich(record: CatalogRecord, facts: Map<string, ProcessedFacts>): CatalogRecord {
  const supplied = facts.get(record.modelId);
  if (!supplied) return record;
  // Source extents for ABO cannot be replaced by same-bounds processed metadata.
  return {
    ...record,
    ...supplied.facts,
    ...(record.source === 'abo' ? { scaleBasis: record.scaleBasis, mount: record.mount } : {}),
    facts: 'inspected',
    status: normalizeStatus(supplied.status),
  };
}
function factsIndex(ctx: AdapterContext, ids: Set<string>): Map<string, ProcessedFacts> {
  const rows = z.array(ProcessedFactsSchema).parse(ctx.processedFacts ?? []);
  const result = unique(rows, (row) => row.modelId);
  for (const id of result.keys())
    if (!ids.has(id)) throw new Error(`Unknown processed identity: ${id}`);
  return result;
}
/** Explicit source vocabulary only; no fallback from source list claims or hardcoded failed ids. */
export function normalizeStatus(status: string): CatalogRecord['status'] {
  const vocabulary: Record<string, CatalogRecord['status']> = {
    ok: 'ok',
    review: 'review',
    budget_failed: 'budget_failed',
  };
  return Object.hasOwn(vocabulary, status) ? vocabulary[status]! : 'unknown';
}
function base(
  source: Source,
  modelId: string,
  categorySlug: string,
  name: string,
  ctx: AdapterContext,
): CatalogRecord {
  categorySlug = sourceCategory(source, categorySlug);
  const mapping = Object.hasOwn(ctx.categoryRoles, categorySlug)
    ? ctx.categoryRoles[categorySlug]
    : undefined;
  return {
    source,
    familyKey: `${source}:family:${sha256(modelId).slice(0, 32)}`,
    modelId,
    selectedSeed: false,
    status: 'unknown',
    categorySlug,
    role: mapping?.role ?? 'other',
    mount: mapping?.defaultMount ?? 'floor',
    privateSourceName: name,
    facts: 'missing',
    images: [],
  };
}
function manifest(
  sourceSet: Source,
  records: CatalogRecord[],
  ctx: AdapterContext,
): CatalogManifest {
  validateSelectionPolicyCandidates(sourceSet, records);
  return ManifestSchema.parse({
    schemaVersion: 1,
    sourceSet,
    revision: ctx.revision,
    sourceArtifacts: [...ctx.sourceArtifacts].sort((a, b) => byteCompare(a.path, b.path)),
    records: records
      .map((record) => finalizeRecord(record, ctx))
      .sort((a, b) =>
        byteCompare(
          `${a.source}\0${a.familyKey}\0${a.modelId}`,
          `${b.source}\0${b.familyKey}\0${b.modelId}`,
        ),
      ),
  });
}
export function adaptAbo(
  mapped: unknown,
  registry: FamilyRegistry,
  curated: unknown,
  ctx: AdapterContext,
): CatalogManifest {
  const scaleEvidence = ctx.scaleEvidenceSha256;
  if (!scaleEvidence || !ctx.sourceArtifacts.some((a) => a.sha256 === scaleEvidence))
    throw new Error('Mapped extent evidence hash missing');
  const rows = AboRows.parse(mapped);
  const index = unique(rows, (row) => row.id);
  const familyIndex = indexRegistry(registry);
  for (const key of familyIndex.keys())
    if (key.startsWith('abo:') && !index.has(key.slice(4)))
      throw new Error('Unknown registry model');
  const choices = unique(CuratedRows.parse(curated), (row) => row.id);
  for (const row of choices.values()) {
    const family = registry.families.find(
      (f) => f.originalKey === row.family || f.aliases.includes(row.family),
    );
    if (!index.has(row.id) || !family || family.familyKey !== familyIndex.get(`abo:${row.id}`))
      throw new Error('Unknown curated model/family');
  }
  const facts = factsIndex(ctx, new Set(index.keys()));
  return manifest(
    'abo',
    rows.map((row) => {
      const familyKey = familyIndex.get(`abo:${row.id}`);
      if (!familyKey) throw new Error('Unknown family for model');
      const dimensions = { width: row.ext[0], depth: row.ext[2], height: row.ext[1] };
      const record: CatalogRecord = {
        ...base('abo', row.id, row.slug, row.name, ctx),
        familyKey,
        upstreamItemId: row.item_id,
        selectedSeed: choices.has(row.id),
        dimensions,
        axisMapping: AXIS_MAPPING,
        scaleBasis: {
          kind: 'source_model_extent',
          values: dimensions,
          axisOrder: AXIS_MAPPING,
          evidenceSha256: scaleEvidence,
        },
      };
      return enrich(record, facts);
    }),
    ctx,
  );
}
export function adaptSam(sources: unknown, ctx: AdapterContext): CatalogManifest {
  const rows = SamRows.parse(sources);
  const indexed = unique(rows, (row) => row.name);
  const facts = factsIndex(ctx, new Set(indexed.keys()));
  return manifest(
    'renoda-sam3d',
    rows.map((row) =>
      enrich(
        {
          ...base('renoda-sam3d', row.name, row.category, row.name, ctx),
          ...(row.mount ? { mount: row.mount } : {}),
          sourcePhotos: [
            {
              sourceUrl: row.photo,
              licenceId: row.licence,
              author: row.author,
              ...(row.note ? { changes: row.note } : {}),
            },
          ],
          selectedSeed: row.status === 'ok',
        },
        facts,
      ),
    ),
    ctx,
  );
}
/** Fix rows replace a name once; two distinct rows for one name in either layer are ambiguous. */
export function adaptFixtures(
  input: unknown,
  overrides: unknown,
  ctx: AdapterContext,
): CatalogManifest {
  const dedupe = (rows: z.infer<typeof FixtureRows>) => {
    const index = new Map<string, z.infer<typeof FixtureRows>[number]>();
    for (const row of rows) {
      const old = index.get(row.name);
      if (old && stableJson(old) !== stableJson(row))
        throw new Error('Conflicting fixture duplicate');
      index.set(row.name, row);
    }
    return index;
  };
  const rows = dedupe(FixtureRows.parse(input));
  for (const [key, row] of dedupe(FixtureRows.parse(overrides))) {
    if (!rows.has(key)) throw new Error('Unknown fixture override');
    rows.set(key, row);
  }
  const facts = factsIndex(ctx, new Set(rows.keys()));
  const kindRows = [...rows.values()].filter((row) => row.kind !== undefined);
  if (kindRows.length) {
    if (kindRows.length !== rows.size) throw new Error('fixture_selection_mismatch');
    validateFixtureSelection(kindRows.map((row) => ({ name: row.name, kind: row.kind! })));
    for (const row of kindRows) {
      if (
        !Object.hasOwn(FIXTURE_KIND_CATEGORY, row.kind!) ||
        FIXTURE_KIND_CATEGORY[row.kind!] !== row.category ||
        row.exclusion !== fixtureExclusion(row.kind!, row.name)
      )
        throw new Error('fixture_selection_mismatch');
      const supplied = facts.get(row.name);
      if (
        supplied &&
        (supplied.facts.sourceMetadata?.fixtureKind !== row.kind ||
          supplied.facts.sourceMetadata?.fixtureExclusion !== row.exclusion)
      )
        throw new Error('fixture_selection_mismatch');
    }
  }
  return manifest(
    'renoda-fixture',
    [...rows.values()].map((row) => {
      const record = enrich(
        {
          ...base('renoda-fixture', row.name, row.category, row.name, ctx),
          ...(row.mount ? { mount: row.mount } : {}),
          selectedSeed: true,
        },
        facts,
      );
      return row.exclusion
        ? {
            ...record,
            selectedSeed: false,
            selectionExclusion: {
              revision: 2 as const,
              reason: FIXTURE_EXCLUSION_REASONS[row.exclusion],
            },
          }
        : record;
    }),
    ctx,
  );
}
export function createSelection(
  manifests: CatalogManifest[],
  revision: string,
  sourceArtifacts: z.infer<typeof ArtifactSchema>[],
): Selection {
  return SelectionSchema.parse({
    schemaVersion: 1,
    revision,
    sourceArtifacts,
    policy: {
      ...SEED_SELECTION_POLICY,
      excluded: manifests
        .flatMap((m) =>
          m.records
            .filter((r) => r.selectionExclusion)
            .map((r) => ({
              source: r.source,
              modelId: r.modelId,
              ...(r.source === 'renoda-fixture' ? { reason: r.selectionExclusion!.reason } : {}),
            })),
        )
        .sort((a, b) => byteCompare(`${a.source}:${a.modelId}`, `${b.source}:${b.modelId}`)),
    },
    records: manifests
      .flatMap((m) =>
        m.records
          .filter((r) => r.selectedSeed)
          .map((r) => ({ source: r.source, modelId: r.modelId })),
      )
      .sort((a, b) => byteCompare(`${a.source}:${a.modelId}`, `${b.source}:${b.modelId}`)),
  });
}
export { createAboRegistry };

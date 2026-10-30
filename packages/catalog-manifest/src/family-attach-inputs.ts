/**
 * CV2-05v-6b: the verified-input side of the family-attach planner (wave 2 spec 9.2) and the labels file (section 8 "Output").
 *
 * Pure: callers supply bytes and the pinned digests, nothing here reads a file. `verifyAttachInputs` re-runs the whole wave-1
 * verification chain (pins, strict parses, bulk gate recompute, selection r4 loaders with exact coverage and the anchor rule) and
 * returns a plain struct the planner consumes. `attachMemberSources` turns the verified manifest records of the multi-model
 * families into the content facts the planner needs.
 */
import { z } from 'zod';
import { BULK_REVIEWED_PINS, BULK_ROLES_SHA256, parseSiblingOfSeeded } from './a09-additions';
import type { BulkReviewedPins } from './a09-additions';
import { DEFAULT_LIMITS, evaluateGate } from './gate';
import {
  byteCompare,
  indexRegistry,
  planIdentity,
  RegistrySchema,
  sha256,
  stableJson,
} from './identity';
import {
  bulkGateOptions,
  familiesUniverseRows,
  loadSelectionR4Bulk,
  loadSelectionR4Families,
  type SelectionR4Families,
} from './selection-r4';
import {
  CategoryRolesSchema,
  HashSchema,
  ManifestSchema,
  SelectionSchema,
  type CatalogManifest,
  type CatalogRecord,
  type CategoryRoles,
  type Selection,
} from './schema';
import { loadPinnedSelectionRevision3 } from './selection-r3';
import { BULK_ROLES_BYTES, SEED_DATA } from './seed-data';
import {
  assertEmbeddedSeedData,
  IMAGE_FORMATS,
  SEED_IMPORT_PINS,
  SeedImportDefaultsSchema,
  seedCategorySlug,
  type ImageFormat,
  type SeedImportDefaults,
} from './seed-import';
import { parseStrictJson } from './strict-json';
import {
  AttachMemberSourceSchema,
  assertAttachPinsSet,
  FAMILY_ATTACH_MAX_MEMBERS,
  FAMILY_ATTACH_PINS,
  VariantLabelsFileSchema,
  type AttachFamilyInput,
  type AttachMemberSource,
  type FamilyAttachPins,
  type VariantLabelsFile,
} from './family-attach-types';
import {
  COLOUR_FACET_TOKENS,
  isOrdinalOptionLabel,
  isValidOptionLabel,
  MOUNT_PHRASE_TR,
  materialLabel,
  ordinalLabel,
  variantAxisFlags,
  type FamilyOption,
  type VariantAxis,
} from './variant-labels';

const need = (ok: boolean, code: string) => {
  if (!ok) throw new Error(code);
};
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8');
const strict = (bytes: Uint8Array) => parseStrictJson(text(bytes));
const modelKeyOf = (modelId: string) => `abo:model:${modelId}`;

/* ------------------------------------------------------------ sort order */

/**
 * `sort_order` of every member of a family, computed over the WHOLE frozen family (anchor 0, the others by `byteCompare` of the
 * model key, which orders like `byteCompare(modelId)` because every key shares the `abo:model:` prefix), never over "the members of
 * this run". A later partial attach therefore yields the same order and the same ordinal labels.
 */
export function familySortOrder(anchor: string, members: readonly string[]): Map<string, number> {
  const ordered = [anchor, ...members.filter((m) => m !== anchor).sort(byteCompare)];
  return new Map(ordered.map((key, index) => [key, index]));
}

/* ------------------------------------------------------------ labels file */

/**
 * `variant-labels-r1.json` as a file: families sorted by productKey, members by sortOrder, from `deriveFamilyOptionSet` results.
 * `options` is keyed by the bare model id (what `FamilyMemberSource.modelId` carries). Contains no source text.
 */
export function buildVariantLabelsFile(input: {
  revision: string;
  familiesSha256: string;
  families: ReadonlyArray<{ productKey: string; options: ReadonlyMap<string, FamilyOption> }>;
}): VariantLabelsFile {
  return VariantLabelsFileSchema.parse({
    schemaVersion: 1,
    revision: input.revision,
    derivation: { familiesSha256: input.familiesSha256 },
    families: [...input.families]
      .sort((a, b) => byteCompare(a.productKey, b.productKey))
      .map((family) => ({
        productKey: family.productKey,
        members: [...family.options.values()]
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((o) => ({
            modelKey: modelKeyOf(o.modelId),
            label: o.label,
            axis: o.axis,
            colourHex: o.colourHex,
            facetToken: o.facetToken,
            materialKeys: o.materialKeys,
            sortOrder: o.sortOrder,
            photoChip: o.photoChip,
            held: o.held,
          })),
      })),
  });
}
/** Canonical bytes of the labels file (the committed, sha-pinned form). */
export const serializeVariantLabels = (file: VariantLabelsFile): string =>
  stableJson(VariantLabelsFileSchema.parse(file));

const FACET_TOKENS: ReadonlySet<string> = new Set(COLOUR_FACET_TOKENS);
/**
 * Loads and checks the pinned labels file against the frozen families file: exact family and member coverage, `sortOrder` as in
 * `familySortOrder`, labels valid and unique, `photoChip` exactly for ordinal labels (`Seçenek n` with n = sortOrder, optionally
 * `· <mount phrase>`), chips are axis `OTHER` without a colour, `held` only for a chip, the anchor neither chip nor held, one axis
 * for all word-label members, a swatch colour only on a colour axis, known facet tokens and material keys.
 */
export function loadVariantLabels(
  bytes: Uint8Array,
  expectedSha256: string | null,
  families: SelectionR4Families,
  familiesSha256: string,
): VariantLabelsFile {
  need(HashSchema.safeParse(expectedSha256).success, 'bulk_pins_unset');
  need(sha256(bytes) === expectedSha256, 'labels_pin_mismatch');
  const parsed = VariantLabelsFileSchema.safeParse(strict(bytes));
  need(parsed.success, 'labels_invalid');
  const file = parsed.data!;
  need(file.derivation.familiesSha256 === familiesSha256, 'labels_derivation_mismatch');
  need(
    file.families.length === families.families.length &&
      file.families.every((f, i) => f.productKey === families.families[i]!.productKey),
    'labels_coverage_mismatch',
  );
  file.families.forEach((family, index) => {
    const source = families.families[index]!;
    const order = familySortOrder(source.anchor, source.members);
    need(
      family.members.length === source.members.length &&
        family.members.every(
          (m, i) =>
            m.sortOrder === i && order.get(m.modelKey) === i && source.members.includes(m.modelKey),
        ),
      'labels_coverage_mismatch',
    );
    need(
      new Set(family.members.map((m) => m.label)).size === family.members.length,
      'labels_invalid',
    );
    const wordAxes = new Set(family.members.filter((m) => !m.photoChip).map((m) => m.axis));
    need(wordAxes.size <= 1, 'labels_invalid');
    for (const m of family.members) {
      const ordinal = isOrdinalOptionLabel(m.label);
      need(isValidOptionLabel(m.label) && ordinal === m.photoChip, 'labels_invalid');
      if (m.photoChip) {
        need(
          // exactly `Seçenek <sortOrder>`, optionally followed by ` · <mount phrase>` (the tail is restricted by `isOrdinalOptionLabel`)
          (m.label === ordinalLabel(m.sortOrder) ||
            m.label.startsWith(`${ordinalLabel(m.sortOrder)} · `)) &&
            m.axis === 'OTHER' &&
            m.colourHex === null &&
            m.sortOrder > 0,
          'labels_invalid',
        );
      }
      need(!m.held || m.photoChip, 'labels_invalid');
      need(m.colourHex === null || variantAxisFlags(m.axis).colour, 'labels_invalid');
      need(m.facetToken === null || FACET_TOKENS.has(m.facetToken), 'labels_invalid');
      need(
        m.materialKeys.every((key) => {
          try {
            materialLabel(key);
            return true;
          } catch {
            return false;
          }
        }),
        'labels_invalid',
      );
      if (m.modelKey === source.anchor) need(!m.photoChip && !m.held, 'labels_invalid');
    }
  });
  return file;
}

/* ---------------------------------------------------------------- verify */

export interface AttachInputBytes {
  /** Run-2 `manifests.json`, `registry.json`, `report.json`. */
  manifests: Uint8Array;
  registry: Uint8Array;
  report: Uint8Array;
  /** `sibling_of_seeded.json`. */
  siblingOfSeeded: Uint8Array;
  selectionR4Bulk: Uint8Array;
  selectionR4Families: Uint8Array;
  variantLabels: Uint8Array;
}
/**
 * The reviewed repo data the verification needs, passed in so `verifyAttachInputs` has no hidden I/O: the pinned r3 selection (and the
 * sha256 of its RAW bytes, which the r4 bulk file must cite), the category role table, the canonical leaves and the seed defaults.
 */
export interface AttachReviewedData {
  r3: Selection;
  r3FileSha256: string;
  /**
   * The widened role table the bulk run (run 2) was gated with, NOT the frozen repository table (CV2-05f3-0a): the gate recompute uses it, so a report made
   * with another table can never verify (`bulk_roles_mismatch`). The embedded copy is pinned by `BULK_ROLES_SHA256`. It is NOT the placement
   * fallback of the planner (`placementRoles`).
   */
  roles: CategoryRoles;
  /**
   * The placement fallback of the wave-2 planner (a sibling whose mount differs from the anchor's is admitted when the live rule lists it OR this
   * table lists the mount): the frozen REPOSITORY table `category-roles.json`, exactly as before 05f3-0. The widened table must not be used here: the
   * planner would admit a sibling on a mount that only the widened table lists while the live rule still refuses it. Returned as `VerifiedAttachInputs.roles`.
   */
  placementRoles: CategoryRoles;
  leaves: readonly string[];
  defaults: SeedImportDefaults;
  /** sha256 of the raw defaults bytes (quoted in the plan inputs). */
  defaultsSha256: string;
}
/** The reviewed data embedded in the image (the same bytes the seed importer pins). */
export function embeddedAttachData(): AttachReviewedData {
  assertEmbeddedSeedData();
  need(sha256(BULK_ROLES_BYTES) === BULK_ROLES_SHA256, 'input_pin_mismatch:bulk_roles');
  const base = SelectionSchema.parse(strict(Buffer.from(SEED_DATA.selectionR2)));
  return {
    r3: loadPinnedSelectionRevision3(
      Buffer.from(SEED_DATA.selectionR3),
      base,
      SEED_IMPORT_PINS.selection,
    ),
    // the r4 bulk file cites the r3 file by the sha256 of its RAW bytes
    r3FileSha256: sha256(SEED_DATA.selectionR3),
    roles: CategoryRolesSchema.parse(strict(Buffer.from(BULK_ROLES_BYTES))),
    placementRoles: CategoryRolesSchema.parse(strict(Buffer.from(SEED_DATA.categoryRoles))),
    leaves: z.array(z.string()).parse(strict(Buffer.from(SEED_DATA.canonicalLeaves))),
    defaults: SeedImportDefaultsSchema.parse(strict(Buffer.from(SEED_DATA.seedImportDefaults))),
    defaultsSha256: sha256(SEED_DATA.seedImportDefaults),
  };
}

const ReportShape = z.object({
  gate: z.object({ categoryRolesSha256: HashSchema }).passthrough(),
  adapter: z
    .object({
      manifestSha256: HashSchema,
      bulk: z
        .object({
          policySha256: HashSchema,
          candidatesSha256: HashSchema,
          siblingOfSeededSha256: HashSchema,
          familiesSha256: HashSchema.optional(),
          gateIds: z.array(z.string()),
        })
        .passthrough()
        .optional(),
    })
    .passthrough(),
});
type GateReport = ReturnType<typeof evaluateGate>;
export interface VerifiedAttachInputs {
  hashes: {
    manifests: string;
    registry: string;
    report: string;
    gate: string;
    selectionR4Bulk: string;
    selectionR4Families: string;
    variantLabels: string;
    defaults: string;
    categoryRoles: string;
  };
  manifests: CatalogManifest[];
  /** Every ABO record the families name, by model key, with the gate's scale evidence. */
  records: ReadonlyMap<string, { record: CatalogRecord; scaleEvidence: string }>;
  /** All families of the frozen file, sorted by productKey, with their wave. */
  families: AttachFamilyInput[];
  staged: SelectionR4Families['staged'];
  labels: VariantLabelsFile;
  defaults: SeedImportDefaults;
  /** The placement fallback roles (the repository table), what `planFamilyAttach` consumes; NOT the gate-recompute table. */
  roles: CategoryRoles;
  gate: GateReport;
}

/**
 * CV2-05v 9.2: pin checks (fail closed `bulk_pins_unset`), strict parses, the bulk gate recompute (`gate_recompute_mismatch`; a
 * report without a `bulk` block is rejected, per the 05f1b review), `loadSelectionR4Bulk` and `loadSelectionR4Families` with the
 * anchor-rule rows (exact coverage), the labels file, and per member: admitted, `identity.productKey` equals the family's, registry
 * membership, complete content facts and licence. A sibling's MOUNT is deliberately not rejected here: the planner turns a mount that
 * the role table forbids into the member BLOCK `placement_anchor_not_allowed` (owner Q9: a mount-differing sibling is a normal CREATE).
 * Throws an `Error` whose message is a stable code.
 */
export function verifyAttachInputs(
  input: AttachInputBytes,
  pins: FamilyAttachPins = FAMILY_ATTACH_PINS,
  data: AttachReviewedData = embeddedAttachData(),
  /** The reviewed bulk pins (the amended families file); tests inject synthetic ones. */
  bulkPins: BulkReviewedPins = BULK_REVIEWED_PINS,
): VerifiedAttachInputs {
  assertAttachPinsSet(pins);
  need(HashSchema.safeParse(bulkPins.familiesSha256).success, 'bulk_pins_unset');
  need(sha256(input.manifests) === pins.manifestsSha256, 'input_pin_mismatch:manifests');
  need(sha256(input.registry) === pins.registrySha256, 'input_pin_mismatch:registry');
  need(sha256(input.report) === pins.reportSha256, 'input_pin_mismatch:report');

  const manifests = z.array(ManifestSchema).parse(strict(input.manifests));
  const registry = RegistrySchema.parse(strict(input.registry));
  const report = ReportShape.parse(strict(input.report));
  const bulk = report.adapter.bulk;
  need(bulk !== undefined, 'attach_report_bulk_missing');
  need(
    bulk!.siblingOfSeededSha256 === pins.siblingOfSeededSha256,
    'input_pin_mismatch:sibling_of_seeded',
  );
  // CV2-05f3-0c: the run was made with the amended families file (a report without the field, or naming the original, is refused).
  need(bulk!.familiesSha256 === bulkPins.familiesSha256, 'attach_families_pin_mismatch');
  const siblingModelIds = new Set(
    parseSiblingOfSeeded(input.siblingOfSeeded, pins.siblingOfSeededSha256!),
  );
  const roles = CategoryRolesSchema.parse(data.roles);
  const defaults = SeedImportDefaultsSchema.parse(data.defaults);
  need(
    data.leaves.length === Object.keys(roles).length &&
      data.leaves.every((slug) => Object.hasOwn(roles, slug)),
    'category_role_keys_mismatch',
  );
  // CV2-05f3-0a: the recompute below uses the widened bulk roles; name the cause when the report was made with another table.
  need(report.gate.categoryRolesSha256 === sha256(stableJson(roles)), 'bulk_roles_mismatch');
  const r3 = SelectionSchema.parse(data.r3);

  const selection = loadSelectionR4Bulk(
    input.selectionR4Bulk,
    pins.selectionR4BulkSha256!,
    r3,
    data.r3FileSha256,
    siblingModelIds,
  );
  const gate: GateReport = evaluateGate(
    manifests,
    selection,
    DEFAULT_LIMITS,
    roles,
    data.leaves,
    report.adapter.manifestSha256,
    bulkGateOptions(bulk!),
  );
  need(stableJson(gate) === stableJson(report.gate), 'gate_recompute_mismatch');

  // The families universe is the one the a09 CLI built the file from: additions plus the selected r3 ABO records.
  const rows = familiesUniverseRows(manifests, gate, bulk!.gateIds, r3);
  const families = loadSelectionR4Families(
    input.selectionR4Families,
    pins.selectionR4FamiliesSha256!,
    {
      bulk: selection,
      r3,
      siblingModelIds,
      candidatesSha256: bulk!.candidatesSha256,
      dryRunReportSha256: pins.dryRunReportSha256!,
      familiesSha256: bulkPins.familiesSha256!,
      reportFamiliesSha256: bulk!.familiesSha256,
      rows,
    },
  );
  const labels = loadVariantLabels(
    input.variantLabels,
    pins.variantLabelsSha256,
    families,
    pins.selectionR4FamiliesSha256!,
  );

  const byModel = new Map(
    manifests.flatMap((m) => m.records).map((r) => [modelKeyOf(r.modelId), r] as const),
  );
  const gateRows = new Map(gate.records.map((row) => [row.id, row]));
  const members = indexRegistry(registry);
  const seededAnchors = new Set(
    r3.records.filter((r) => r.source === 'abo').map((r) => modelKeyOf(r.modelId)),
  );
  const records = new Map<string, { record: CatalogRecord; scaleEvidence: string }>();
  for (const family of families.families) {
    need(family.members.length <= FAMILY_ATTACH_MAX_MEMBERS, 'family_too_large');
    for (const modelKey of family.members) {
      const record = byModel.get(modelKey);
      need(record !== undefined && record.source === 'abo', 'attach_member_record_missing');
      const row = gateRows.get(`abo:${record!.modelId}`);
      need(
        !!row &&
          row.admitted &&
          row.identity?.productKey === family.productKey &&
          planIdentity(record!).modelKey === modelKey &&
          record!.familyKey === family.productKey,
        'attach_member_not_admitted',
      );
      need(
        members.get(`abo:${record!.modelId}`) === family.productKey,
        'registry_member_wrong_family',
      );
      need(
        !!record!.primary &&
          !!record!.dimensions &&
          record!.images.length >= 1 &&
          record!.images.length <= 8,
        'record_incomplete',
      );
      need(
        new Set(record!.images.map((i) => i.sha256)).size === record!.images.length,
        'image_set_invalid',
      );
      const licence = record!.modelProvenance?.licence;
      need(
        !!licence && !!licence.id && !!licence.termsUrl && !!licence.attribution,
        'licence_incomplete',
      );
      need(
        record!.images.every(
          (i) => !!i.licence?.id && !!i.licence.termsUrl && !!i.licence.attribution,
        ),
        'licence_incomplete',
      );
      records.set(modelKey, { record: record!, scaleEvidence: row!.scaleEvidence });
    }
    // The family's category must be a defaults leaf (the anchor's category, after the reviewed remap).
    const anchor = records.get(family.anchor)!.record;
    need(
      Object.hasOwn(
        defaults.leaves,
        seedCategorySlug(family.productKey, anchor.categorySlug, defaults),
      ),
      'defaults_category_missing',
    );
  }
  return {
    hashes: {
      manifests: pins.manifestsSha256!,
      registry: pins.registrySha256!,
      report: pins.reportSha256!,
      gate: sha256(stableJson(gate)),
      selectionR4Bulk: pins.selectionR4BulkSha256!,
      selectionR4Families: pins.selectionR4FamiliesSha256!,
      variantLabels: pins.variantLabelsSha256!,
      defaults: data.defaultsSha256,
      categoryRoles: gate.categoryRolesSha256,
    },
    manifests,
    records,
    families: families.families.map((f) => ({
      productKey: f.productKey,
      anchor: f.anchor,
      members: f.members,
      wave: seededAnchors.has(f.anchor) ? ('seeded' as const) : ('new' as const),
    })),
    staged: families.staged,
    labels,
    defaults,
    roles: CategoryRolesSchema.parse(data.placementRoles),
    gate,
  };
}

/* --------------------------------------------------------- member sources */

/**
 * Content facts of every model of the families that have at least two members (anchors included), in family then sort order.
 * `imageFormats` (sha256 -> `jpeg|png|webp`) comes from the export tool's index; anything else is `image_format_unsupported`.
 * The sha of the record is the seed's `recordSha256` (`sha256(stableJson(record))`).
 */
export function attachMemberSources(
  verified: VerifiedAttachInputs,
  imageFormats: Readonly<Record<string, string>>,
): AttachMemberSource[] {
  const out: AttachMemberSource[] = [];
  for (const family of verified.families) {
    if (family.members.length < 2) continue;
    const order = familySortOrder(family.anchor, family.members);
    const keys = [...family.members].sort((a, b) => order.get(a)! - order.get(b)!);
    for (const modelKey of keys) {
      const entry = verified.records.get(modelKey)!;
      const r = entry.record;
      const licence = r.modelProvenance!.licence;
      const mobile = r.mobile && !('derivation' in r.mobile) ? r.mobile : null;
      out.push(
        AttachMemberSourceSchema.parse({
          modelKey,
          modelId: r.modelId,
          productKey: family.productKey,
          upstreamItemId: r.upstreamItemId ?? null,
          categorySlug: r.categorySlug,
          mount: r.mount,
          dimensions: r.dimensions,
          scaleEvidence: entry.scaleEvidence,
          primary: {
            sha256: r.primary!.sha256,
            bytes: r.primary!.bytes,
            triangles: r.primary!.triangles,
            bounds: r.primary!.bounds,
          },
          mobile: mobile ? { sha256: mobile.sha256, bytes: mobile.bytes } : null,
          images: r.images.map((image) => {
            const format = Object.hasOwn(imageFormats, image.sha256)
              ? imageFormats[image.sha256]
              : undefined;
            if (!format || !Object.hasOwn(IMAGE_FORMATS, format))
              throw new Error('image_format_unsupported');
            const f = IMAGE_FORMATS[format as ImageFormat];
            return {
              sha256: image.sha256,
              bytes: image.bytes,
              width: image.width,
              height: image.height,
              role: image.role,
              ext: f.ext,
              contentType: f.contentType,
              licence: image.licence!,
            };
          }),
          licence: {
            model: licence,
            generator: r.modelProvenance!.generator ?? null,
            appearance: r.modelProvenance!.appearance?.value ?? null,
            photoProvenance: r.photoProvenance ?? null,
          },
          recordSha256: sha256(stableJson(r)),
        }),
      );
    }
  }
  return out;
}

/** Used by the tests and the planner: the mount phrase a mount-differing member's label must carry. */
export const mountPhraseOf = (mount: AttachMemberSource['mount']): string => MOUNT_PHRASE_TR[mount];
export type { VariantAxis };

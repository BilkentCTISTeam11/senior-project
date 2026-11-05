/**
 * CV2-05a5: pure adapter from A's final manifest to the three per-source CatalogManifest v1
 * manifests plus a report. B's inspector facts are the only measured facts; A's numbers stay
 * expectations. No I/O: digests of every A reference come from the worker CLI's re-hash.
 */
import { z } from 'zod';
import { additionsArtifacts, bulkReportBlock, type A09AdditionsInput } from './a09-additions';
import {
  A09_FINAL_FILES,
  A09_OUTPUT_ROOT,
  A09_SOURCES,
  a09InspectorPath,
  a09RecordRefs,
  a09RefKey,
  dictionary,
  type A09Aliases,
  type A09FinalBundle,
  type A09Record,
  type A09Ref,
  type A09Verification,
} from './a09-final';
import { CATEGORY_SLUG_ALIASES } from './adapters';
import type { CategoryOverrides, PublicNameOverrides, SamEquivalents } from './a09-inputs';
import {
  parseA09Bundles,
  supplementArtifacts,
  type A09SupplementInput,
  type MergedA09Final,
} from './a09-supplement';
import { FIXTURE_GENERATOR, FIXTURE_KIND_CATEGORY } from './fixture-policy';
import { boundsSize, BULK_GATE_PROFILE, SAM_ENDPOINT, WORKER_MOBILE_SOURCES } from './gate';
import { byteCompare, indexRegistry, sha256, stableJson, type FamilyRegistry } from './identity';
import { derivePublicName, hasBrandToken } from './names';
import { generatorParamAxes, referenceDeviation, roundDimensionsMm } from './reference-dimensions';
import { jsonDepth, parseStrictJson } from './strict-json';
import {
  AXIS_MAPPING,
  DimensionsSchema,
  FRONT_SCREEN_BASIS,
  FRONT_SCREEN_RECEIPT_KIND,
  ManifestSchema,
  ProcessedFactsSchema,
  ScaleEvidenceInputSchema,
  SelectionSchema,
  SourceSchema,
  type ArtifactSchema,
  type AssetFacts,
  type CatalogManifest,
  type CatalogRecord,
  type CategoryRoles,
  type Dimensions,
  type ImageFacts,
  type RecordInformation,
  type Selection,
  type Source,
} from './schema';

type Artifact = z.infer<typeof ArtifactSchema>;
type BStatus = CatalogRecord['status'];

/** C9: quarantine reasons A uses for a reviewable decision (take precedence over evidence gaps). */
export const A09_REVIEW_REASONS: readonly string[] = Object.freeze([
  'a02_fit_failed',
  'a09c_receipt_missing',
  'abo_mapping_missing',
  'cv2_05a7_g2_decision_missing',
  'excluded_binding',
  'exact_hash_render_missing',
  'family_missing_or_ambiguous',
  'glass_invisible',
  'image_licence_missing',
  'image_set_insufficient',
  'legacy_asset_failure',
  'mobile_bounds_drift',
  'mobile_equals_primary',
  'model_licence_missing',
  'origin_residual',
  'owner_drop_visual_hold',
  'render_licence_invalid',
  'render_role_invalid',
  'replaced_predecessor',
  'sam_provenance_missing',
  'scale_outside_tolerance',
  'visible_brand_mark',
  'visual_asset_failure',
  // CV2-05f1b: numeric screens of the bulk run (a reviewable, reversible decision, never a fault of the evidence).
  'category_cap_exceeded',
  'category_not_canonical_leaf',
  'front_suspect_flipped',
  'images_near_duplicate',
  'mount_default_conflict',
  'mount_geometry_suspect',
  'owner_drop_family',
  'role_unsupported',
  'scale_basis_mismatch',
  'scale_outlier',
]);
/** C9: numeric budget failures. */
export const A09_BUDGET_REASONS: readonly string[] = Object.freeze([
  // CV2-05f1b: the importer's own budget quarantine of the processed set (CV2-05f §1.2).
  'budget_failed',
  'mobile_texture',
  'mobile_triangles',
  'primary_texture',
  'primary_triangles',
]);
/** C9: incomplete or corrupt evidence; maps to `unknown` unless a review/budget reason exists. */
export const A09_EVIDENCE_REASONS: readonly string[] = Object.freeze([
  'a01_lineage_broken',
  'a04_lineage_broken',
  'a09c_receipt_invalid',
  'asset_bytes_mismatch',
  'asset_validation_failed',
  'bounds_invalid',
  'clock_lineage_missing',
  'clock_mobile_not_new',
  'clock_v2_manifest_invalid',
  'clock_v2_review_pin',
  'cv2_05a7_scale_lineage_broken',
  'conflicting_hash_pin',
  'dimensions_mismatch',
  'duplicate_json_key',
  'evidence_invalid',
  'file_missing',
  'file_missing_or_too_large',
  'final_a01_missing',
  'final_numeric_failed',
  'final_receipt_mismatch',
  'glass_lineage_missing',
  'glass_marker_invalid',
  'glass_mobile_not_blend',
  'glass_patch_invalid',
  'glass_promotion_hash',
  'glb_invalid',
  'hash_mismatch',
  'hash_pin_missing',
  'image_format_invalid',
  'image_metadata_mismatch',
  'image_pixels_invalid',
  'image_size_missing',
  'jpeg_invalid',
  'jpeg_size_missing',
  'mobile_missing',
  'nonfinite_json',
  'override_not_new',
  'override_numeric_failed',
  'path_invalid',
  'path_outside_roots',
  'path_root',
  'primary_missing',
  'receipt_identity_mismatch',
  'render_hash_mismatch',
  'scale_basis_invalid',
  'scale_basis_missing',
  'symlink_forbidden',
  'texture_modification_lineage_broken',
  'texture_modification_lineage_missing',
  'texture_modification_receipt_invalid',
]);
/**
 * C9 status mapping. Accepted → ok; rejected → review (plus the `owner_drop` blocker);
 * quarantined → unknown for any code outside the vocabulary, else budget_failed, else review when a
 * reviewable decision is present, else unknown (evidence gaps only).
 */
export function mapA09Status(record: Pick<A09Record, 'status' | 'reasons'>): {
  status: BStatus;
  unrecognised: string[];
} {
  if (record.status === 'accepted') return { status: 'ok', unrecognised: [] };
  if (record.status === 'rejected') return { status: 'review', unrecognised: [] };
  const known = (list: readonly string[]) => record.reasons.some((code) => list.includes(code));
  const unrecognised = record.reasons.filter(
    (code) =>
      !A09_REVIEW_REASONS.includes(code) &&
      !A09_BUDGET_REASONS.includes(code) &&
      !A09_EVIDENCE_REASONS.includes(code),
  );
  const status: BStatus = unrecognised.length
    ? 'unknown'
    : known(A09_BUDGET_REASONS)
      ? 'budget_failed'
      : known(A09_REVIEW_REASONS)
        ? 'review'
        : 'unknown';
  return { status, unrecognised };
}

export type A09FlagDisposition =
  | { disposition: 'information' }
  | { disposition: 'block'; reason: string }
  /** Information for a derivable declared reason; `NOT_PRODUCED`/no reason block via the mobile rule. */
  | { disposition: 'mobile_reason' };
/** C3: every A flag has a tested disposition; an unlisted flag blocks (`source_flag_unknown`). */
export const A09_FLAG_DISPOSITION: Readonly<Record<string, A09FlagDisposition>> = Object.freeze({
  b_curtain_exclusion_conflict: { disposition: 'information' },
  b_mapped_category_difference: { disposition: 'information' },
  b_photo_crosswalk_incomplete: { disposition: 'information' },
  category_missing_from_b: { disposition: 'information' },
  category_review_vs_sparse_metadata_conflict: { disposition: 'information' },
  front_not_attested: { disposition: 'block', reason: 'front_not_attested' },
  image_set_pending: { disposition: 'block', reason: 'images_not_distinct' },
  mobile_missing: { disposition: 'mobile_reason' },
  // B's role table decides; a missing A-04 anchor blocks separately (`mount_anchor_missing`).
  mount_policy_conflict: { disposition: 'information' },
  sam_room_render_pending: { disposition: 'block', reason: 'images_not_distinct' },
  // The frozen selection file decides; A's proposal is reported, never applied.
  selection_difference: { disposition: 'information' },
  visual_not_checked: { disposition: 'block', reason: 'visual_not_checked' },
});
/**
 * CV2-05f1b: dispositions that differ under the `bulk-abo-1` profile (additions bundle only). Every
 * other flag keeps its strict disposition; an unlisted flag still blocks (`source_flag_unknown`).
 * `numeric_gate_only` is the marker flag of the numeric-gate-only run (detail = profile + policy
 * digest); `front_unscreened` and `category_pt_conflict` are information, never quarantine.
 */
export const A09_BULK_FLAG_DISPOSITION: Readonly<Record<string, A09FlagDisposition>> =
  Object.freeze({
    ...A09_FLAG_DISPOSITION,
    category_pt_conflict: { disposition: 'information' },
    front_unscreened: { disposition: 'information' },
    numeric_gate_only: { disposition: 'information' },
    visual_not_checked: { disposition: 'information' },
  });
/** C1 (owner 2026-10-26): reported deviation threshold; never blocks admission. */
export const REFERENCE_DEVIATION_GROSS_RATIO = 0.25;
const CC0_TERMS = 'https://creativecommons.org/publicdomain/zero/1.0/';
const UNCATEGORISED = 'a09-uncategorised';

export interface A09AdapterContext {
  revision: string;
  /** B's own hashed control inputs (mapped list, families, roles, categories, selection, ...). */
  sourceArtifacts: Artifact[];
  categoryRoles: CategoryRoles;
  canonicalLeaves: readonly string[];
  registry: FamilyRegistry;
  selection: Selection;
  aboMapped: unknown;
  aboMappedSha256: string;
  samSources: unknown;
  /** Effective fixture name → kind (fix2 > fix > base) from A's hash-pinned fixture manifests. */
  fixtureKinds: Readonly<Record<string, string>>;
  aliases: A09Aliases;
  /** Re-hash results of every A reference (worker CLI); absent → every reference unverified. */
  verification?: A09Verification;
  /** Inspector facts (`{ source, modelId, status, facts }`); absent → `facts: missing`. */
  processedFacts?: unknown;
  /** Retired market-average nominal sizes (CV2-05a2), reference information only. */
  retiredNominal?: unknown;
  referenceDeviationGrossRatio?: number;
  /** K1: frozen, hash-pinned category override list; absent → no A leaf may differ from B. */
  categoryOverrides?: CategoryOverrides;
  /** K8: owner-approved SAM equivalents (CV2-05a6), hash-pinned B input. */
  samEquivalents?: SamEquivalents;
  /**
   * CV2-05f: the reviewed category corrections of the bulk additions (hash-pinned `BulkReviewedPins.categoryOverridesBulkSha256`), kept apart from the frozen K1 list so
   * that the seed pins stay as they are. Every row must name a record of the additions bundle (a base or seed id is refused) and none may repeat a K1 row.
   */
  bulkCategoryOverrides?: CategoryOverrides;
  /** CV2-05f: reviewed display names of bulk additions (hash-pinned); each id must be a record of the additions bundle, the name must carry no brand token. */
  publicNameOverrides?: PublicNameOverrides;
  /** CV2-05a7b: the supplement bundle replacing the 15 allowlisted records (parsed on its own). */
  supplement?: A09SupplementInput;
  /** CV2-05f1b: the bulk additions bundle (profile `bulk-abo-1`); absent → strict-only run. */
  additions?: A09AdditionsInput;
}
/** S8: output-schema caps; a record over them is blocked (`a09_record_too_large`), never aborted. */
export const A09_RECORD_CAPS = Object.freeze({
  images: 100,
  information: 64,
  reasons: 64,
  modifications: 32,
  a03: 32,
  sourceArtifacts: 1024,
});
/** S8: nesting bound for A's free-form JSON fields (flag details, reference dimensions). */
export const A09_FIELD_MAX_DEPTH = 8;

const AboMappedRows = z.array(
  z.object({
    id: z.string().min(1),
    item_id: z.string().min(1),
    slug: z.string(),
    name: z.string(),
    ext: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
  }),
);
const SamSourceRows = z.array(z.object({ name: z.string().min(1), category: z.string() }));
const FactsRows = z.array(ProcessedFactsSchema.extend({ source: SourceSchema }));
const FixtureKindRow = z.object({ name: z.string().min(1), kind: z.string().min(1) });

/** Effective fixture kinds from A's pinned fixture manifests (fix2 > fix > base). */
export function effectiveFixtureKinds(
  base: Uint8Array,
  fix: Uint8Array,
  fix2: Uint8Array,
): Record<string, string> {
  const result = dictionary<string>();
  for (const layer of [base, fix, fix2]) {
    const seen = new Map<string, string>();
    for (const line of Buffer.from(layer).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      const row = FixtureKindRow.parse(parseStrictJson(line));
      if (seen.has(row.name) && seen.get(row.name) !== row.kind)
        throw new Error('conflicting_manifest_duplicate');
      seen.set(row.name, row.kind);
      result[row.name] = row.kind;
    }
  }
  const sorted = dictionary<string>();
  for (const name of Object.keys(result).sort(byteCompare)) sorted[name] = result[name]!;
  return sorted;
}

export interface A09ReferenceDeviation {
  kind: 'a02_target' | 'generator_params' | 'equivalent_product' | 'retired_market_average';
  maxRatio: number;
  axes: Partial<Dimensions>;
  gross: boolean;
}
export interface A09ReportRow {
  id: string;
  sourceId: string;
  source: Source;
  modelId: string;
  aStatus: A09Record['status'];
  bStatus: BStatus;
  aReasons: string[];
  aSelected: boolean;
  selected: boolean;
  category: { a: string | null; b: string | null; used: 'a' | 'b' | 'none'; slug: string };
  mount: CatalogRecord['mount'];
  flags: { code: string; disposition: string; detail: unknown }[];
  blockers: string[];
  information: RecordInformation[];
  referenceDeviation: A09ReferenceDeviation[];
  referenceUnparseable: string[];
  grossDeviation: boolean;
  /** Accepted, selected records in the same canonical leaf that are not gross-deviant (C1). */
  equivalents: string[];
}

const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
const idOf = (source: string, modelId: string) => `${source}:${modelId}`;
function aliasSlug(slug: string): string {
  return Object.hasOwn(CATEGORY_SLUG_ALIASES, slug) ? CATEGORY_SLUG_ALIASES[slug]! : slug;
}

/**
 * Adapts A's final manifest. Structural problems (bundle, schema, identity, registry) throw;
 * record-level problems become blockers or information so every record stays in the report.
 */
export function adaptA09Final(bundle: A09FinalBundle, ctx: A09AdapterContext) {
  const parsed: MergedA09Final = parseA09Bundles(
    bundle,
    ctx.supplement,
    ctx.additions
      ? {
          ...ctx.additions,
          seeded: new Set(
            SelectionSchema.parse(ctx.selection).records.map((r) => idOf(r.source, r.modelId)),
          ),
        }
      : undefined,
  );
  // CV2-05f1b: the profile belongs to the additions bundle; every other record is evaluated strict.
  const bulkSourceIds = new Set(parsed.additions?.sourceIds ?? []);
  const selection = SelectionSchema.parse(ctx.selection);
  // K4: the selection's own provenance must be among the artifacts this run actually loaded.
  for (const artifact of selection.sourceArtifacts)
    if (!ctx.sourceArtifacts.some((a) => a.path === artifact.path && a.sha256 === artifact.sha256))
      throw new Error('selection_artifact_unloaded');
  const ratio = ctx.referenceDeviationGrossRatio ?? REFERENCE_DEVIATION_GROSS_RATIO;
  if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('invalid_deviation_ratio');
  const leaves = new Set(ctx.canonicalLeaves);
  const roles = ctx.categoryRoles;
  const selected = new Set(selection.records.map((r) => idOf(r.source, r.modelId)));
  const mapped = new Map<string, z.infer<typeof AboMappedRows>[number]>();
  for (const row of AboMappedRows.parse(ctx.aboMapped)) {
    if (mapped.has(row.id)) throw new Error('duplicate_mapped_identity');
    mapped.set(row.id, row);
  }
  const samSources = new Map<string, string>();
  for (const row of SamSourceRows.parse(ctx.samSources)) {
    if (samSources.has(row.name)) throw new Error('duplicate_sam_source_identity');
    samSources.set(row.name, row.category);
  }
  const familyIndex = indexRegistry(ctx.registry);
  const familyKeys = new Map<string, string>();
  for (const row of ctx.registry.families)
    for (const key of [row.originalKey, ...row.aliases])
      familyKeys.set(`${row.source}:${key.normalize('NFC')}`, row.familyKey);
  const facts = new Map<string, z.infer<typeof FactsRows>[number]>();
  const recordIds = new Set(parsed.records.map((r) => idOf(r.source, r.modelId)));
  for (const row of FactsRows.parse(ctx.processedFacts ?? [])) {
    const id = idOf(row.source, row.modelId);
    if (facts.has(id)) throw new Error('duplicate_processed_identity');
    if (!recordIds.has(id)) throw new Error('unknown_processed_identity');
    facts.set(id, row);
  }
  const retired = new Map<string, Dimensions>();
  if (ctx.retiredNominal !== undefined) {
    const evidence = ScaleEvidenceInputSchema.parse(ctx.retiredNominal);
    if (evidence.kind !== 'approved_nominal') throw new Error('scale_evidence_kind_mismatch');
    for (const row of evidence.records) retired.set(idOf(row.source, row.modelId), row.values);
  }
  const verification = ctx.verification ?? new Map();
  const overrides = new Map(ctx.categoryOverrides?.bySourceId ?? []);
  const sourceIds = new Set(parsed.records.map((r) => r.sourceId));
  for (const sourceId of overrides.keys())
    if (!sourceIds.has(sourceId)) throw new Error('category_override_unknown');
  for (const [sourceId, row] of ctx.bulkCategoryOverrides?.bySourceId ?? []) {
    if (!sourceIds.has(sourceId)) throw new Error('category_override_unknown');
    if (!bulkSourceIds.has(sourceId)) throw new Error('category_override_bulk_not_bulk');
    if (overrides.has(sourceId)) throw new Error('category_override_duplicate');
    overrides.set(sourceId, row);
  }
  const nameOverrides = ctx.publicNameOverrides?.bySourceId ?? new Map();
  for (const [sourceId, { publicName }] of nameOverrides) {
    if (!sourceIds.has(sourceId)) throw new Error('public_name_override_unknown');
    if (!bulkSourceIds.has(sourceId)) throw new Error('public_name_override_not_bulk');
    if (hasBrandToken(publicName)) throw new Error('public_name_override_branded');
  }
  const equivalents = ctx.samEquivalents?.byModelId ?? new Map();
  for (const modelId of equivalents.keys())
    if (!recordIds.has(idOf('renoda-sam3d', modelId))) throw new Error('equivalent_unknown_model');
  const finalArtifacts: Artifact[] = [
    {
      path: `${A09_OUTPUT_ROOT}:COMPLETED.json`,
      sha256: parsed.hashes.completed,
      kind: 'a09_final',
    },
    ...A09_FINAL_FILES.map((name) => ({
      path: `${A09_OUTPUT_ROOT}:${name}`,
      sha256: parsed.hashes.files[name],
      kind: 'a09_final' as const,
    })),
    // §7.5: the supplement's own bound files, next to `output:<file>`.
    ...(parsed.supplement ? supplementArtifacts(parsed.supplement) : []),
    ...(parsed.additions ? additionsArtifacts(parsed.additions) : []),
  ];
  const bySource = new Map<Source, CatalogRecord[]>(A09_SOURCES.map((s) => [s, []]));
  const evidenceBySource = new Map<Source, Map<string, Artifact>>(
    A09_SOURCES.map((s) => [s, new Map()]),
  );
  const rows: A09ReportRow[] = [];
  const unrecognisedReasons = dictionary<string[]>();
  const excluded: { id: string; aStatus: A09Record['status']; reason: string }[] = [];

  for (const r of parsed.records) {
    const id = idOf(r.source, r.modelId);
    // K3: an ABO model outside the frozen registry is structural only when A accepted it.
    const registered = r.source === 'abo' ? familyIndex.get(`abo:${r.modelId}`) : undefined;
    if (r.source === 'abo' && !registered) {
      if (r.status === 'accepted') throw new Error('family_unknown');
      excluded.push({ id, aStatus: r.status, reason: 'family_unknown' });
      continue;
    }
    const blockers = new Set<string>();
    const information: RecordInformation[] = [];
    const errors = new Map<string, { path: string; error: string }>();
    const verified = new Map<string, Artifact>();
    const key = (ref: A09Ref) => a09RefKey(ref);
    // C8: A's digest is an expectation; only references B re-hashed become manifest evidence.
    for (const ref of a09RecordRefs(r)) {
      const result = verification.get(key(ref));
      if (!result) blockers.add('evidence_unverified');
      else if ('error' in result) {
        if (result.error === 'hash_mismatch') blockers.add('hash_mismatch');
        else errors.set(`${key(ref)}\0${result.error}`, { path: key(ref), error: result.error });
      } else if (result.sha256 !== ref.sha256) blockers.add('hash_mismatch');
      else if (!verified.has(key(ref)))
        verified.set(key(ref), { path: key(ref), sha256: ref.sha256, kind: 'a09_evidence' });
    }
    const verifiedKinds = new Map<string, string>();
    for (const ref of a09RecordRefs(r))
      if (verified.has(key(ref)) && !verifiedKinds.has(key(ref)))
        verifiedKinds.set(key(ref), ref.kind);
    const ref = (value: A09Ref | null) =>
      value ? { path: key(value), sha256: value.sha256 } : undefined;

    // C9 status.
    const { status, unrecognised } = mapA09Status(r);
    for (const code of unrecognised) (unrecognisedReasons[code] ??= []).push(r.sourceId);
    if (r.status === 'rejected') blockers.add('owner_drop');

    // CV2-05f1b: numeric-gate-only evidence exists only in the additions bundle and only there.
    const bulk = bulkSourceIds.has(r.sourceId);
    if (bulk) {
      const numeric = r.flags.filter((f) => f.code === 'numeric_gate_only');
      if (
        numeric.length !== 1 ||
        stableJson(numeric[0]!.detail) !==
          stableJson({ profile: BULK_GATE_PROFILE, policySha256: parsed.additions!.policySha256 })
      )
        blockers.add('numeric_gate_flag_invalid');
      else
        information.push({
          code: 'numeric_gate_only',
          profile: BULK_GATE_PROFILE,
          policySha256: parsed.additions!.policySha256,
        });
      if (
        r.visual.state !== 'not_checked' ||
        r.visual.ledger ||
        r.attestations.appearance ||
        r.receipts.a03.length ||
        r.sourceArtifacts.some((a) => a.kind === 'render_receipt' || a.kind === 'visual_ledger')
      )
        blockers.add('profile_evidence_mixed');
    } else if (
      r.attestations.front?.basis !== undefined ||
      r.sourceArtifacts.some((a) => a.kind === FRONT_SCREEN_RECEIPT_KIND)
    )
      blockers.add('profile_evidence_mixed');
    const dispositions = bulk ? A09_BULK_FLAG_DISPOSITION : A09_FLAG_DISPOSITION;

    // C3 flag dispositions.
    const flagRows: A09ReportRow['flags'] = [];
    const informed = new Set<string>();
    for (const flag of r.flags) {
      const rule = Object.hasOwn(dispositions, flag.code) ? dispositions[flag.code]! : undefined;
      flagRows.push({
        code: flag.code,
        disposition: rule?.disposition ?? 'block',
        detail: jsonDepth(flag.detail) > A09_FIELD_MAX_DEPTH ? null : flag.detail,
      });
      if (jsonDepth(flag.detail) > A09_FIELD_MAX_DEPTH) blockers.add('a09_json_too_deep');
      if (!rule) blockers.add('source_flag_unknown');
      else if (rule.disposition === 'block') blockers.add(rule.reason);
      else {
        if (rule.disposition === 'mobile_reason' && flag.detail !== r.mobileMissingReason)
          blockers.add('mobile_reason_mismatch');
        if (!informed.has(flag.code)) information.push({ code: 'source_flag', flag: flag.code });
        informed.add(flag.code);
      }
    }
    const isSelected = selected.has(id);
    if (r.selectedSeed !== isSelected)
      information.push({
        code: 'selection_difference',
        aSelected: r.selectedSeed,
        bSelected: isSelected,
      });

    // §1.5 / C6 category precedence: A's reviewed leaf wins, else B's mapping.
    const kind = Object.hasOwn(ctx.fixtureKinds, r.modelId)
      ? ctx.fixtureKinds[r.modelId]
      : undefined;
    const sam = samSources.get(r.modelId);
    const aboRow = mapped.get(r.modelId);
    const bSlug =
      r.source === 'abo'
        ? aboRow
          ? aliasSlug(aboRow.slug)
          : null
        : r.source === 'renoda-fixture'
          ? kind && Object.hasOwn(FIXTURE_KIND_CATEGORY, kind)
            ? FIXTURE_KIND_CATEGORY[kind]!
            : null
          : sam !== undefined
            ? aliasSlug(sam)
            : null;
    const aSlug = r.categorySlug;
    const aLeaf = !!aSlug && leaves.has(aSlug);
    const bLeaf = !!bSlug && leaves.has(bSlug);
    // K1 / C6: a difference between A's leaf and B's mapping is admitted only when the frozen
    // override list names it; its `winner` picks A's slug (default) or keeps B's.
    const override = overrides.get(r.sourceId);
    const winner = override?.winner ?? 'a';
    if (override && (override.categorySlug !== aSlug || !aLeaf || (winner === 'b' && !bLeaf)))
      blockers.add('category_override_mismatch');
    const reviewed = !!override && override.categorySlug === aSlug;
    if (aLeaf && bSlug !== aSlug && !reviewed) blockers.add('category_override_unreviewed');
    const used: 'a' | 'b' | 'none' =
      reviewed && winner === 'b' && bLeaf
        ? 'b'
        : aLeaf && (aSlug === bSlug || reviewed || !bLeaf)
          ? 'a'
          : bLeaf
            ? 'b'
            : aLeaf
              ? 'a'
              : 'none';
    const categorySlug =
      used === 'a' ? aSlug! : used === 'b' ? bSlug! : (aSlug ?? bSlug ?? UNCATEGORISED);
    if (aSlug !== bSlug)
      information.push({ code: 'category_precedence', a: aSlug, b: bSlug, used });
    const roleRow = Object.hasOwn(roles, categorySlug) ? roles[categorySlug] : undefined;
    // Mount: A's A-04 anchor; B's mapped leaf falls back to its role default (mount_overridden).
    let mount: CatalogRecord['mount'];
    if (!r.mount) {
      blockers.add('mount_anchor_missing');
      mount = roleRow?.defaultMount ?? 'floor';
    } else if (used === 'b' && roleRow && !roleRow.mounts.includes(r.mount)) {
      mount = roleRow.defaultMount;
      information.push({ code: 'mount_overridden', from: r.mount, to: mount });
    } else mount = r.mount;

    // §1.8 family identity: the opaque registry key; A's raw key must name the same family.
    let familyKey: string;
    if (registered) {
      if (r.familyKey === null) {
        if (r.status === 'accepted') throw new Error('family_key_missing');
      } else if (familyKeys.get(`abo:${r.familyKey.normalize('NFC')}`) !== registered)
        throw new Error('family_key_mismatch');
      familyKey = registered;
    } else {
      if (r.familyKey !== null) throw new Error('family_key_unexpected');
      familyKey = `${r.source}:family:${sha256(r.modelId).slice(0, 32)}`;
    }

    // C4 mobile: worker derivation only for A's declared derivable reasons on fixtures/SAM.
    let mobile: CatalogRecord['mobile'];
    if (!r.mobile) {
      const reason = r.mobileMissingReason;
      if (reason === 'BOUNDS_DRIFT' || reason === 'MOBILE_DERIVATIVE_FAILED') {
        // ABO stays excluded (owner 2026-10-26); the gate then reports `mobile_missing`.
        if (WORKER_MOBILE_SOURCES.includes(r.source)) {
          mobile = { derivation: 'worker', reason };
          information.push({ code: 'mobile_worker_derivation', reason });
        }
      } else if (reason === 'NOT_PRODUCED') blockers.add('mobile_not_produced');
      else blockers.add('mobile_reason_missing');
    }

    // Attestations bound to the A-04 receipt and visual ledger (C3).
    const a04 = r.receipts.a04;
    // S2: the front evidence must be one of this record's own re-hashed render receipts.
    const frontInput = r.attestations.front;
    // CV2-05f1b: bulk front evidence is a numeric screen receipt, never a render receipt.
    const frontCandidates = bulk
      ? frontInput?.basis === FRONT_SCREEN_BASIS
        ? r.sourceArtifacts.filter((a) => a.kind === FRONT_SCREEN_RECEIPT_KIND)
        : []
      : [...r.receipts.a03, ...r.sourceArtifacts.filter((a) => a.kind === 'render_receipt')];
    const frontView = frontInput
      ? frontCandidates.find(
          (value) =>
            value.root !== A09_OUTPUT_ROOT &&
            value.sha256 === frontInput.evidenceSha256 &&
            verified.has(key(value as A09Ref)),
        )
      : undefined;
    if (frontInput && !frontView) blockers.add('front_evidence_unbound');
    const front =
      frontInput &&
      frontView &&
      r.primary &&
      a04 &&
      frontInput.finalPrimarySha256 === r.primary.sha256 &&
      frontInput.lineageSha256 === a04.sha256
        ? {
            value: '+Z',
            artifactSha256: frontInput.evidenceSha256,
            lineageSha256: a04.sha256,
            ...(bulk ? ({ basis: FRONT_SCREEN_BASIS } as const) : {}),
          }
        : undefined;
    // A bulk record never carries visual evidence, even if it was (wrongly) supplied.
    const ledger = bulk ? null : r.visual.ledger;
    const appearanceInput = bulk ? undefined : r.attestations.appearance;
    const appearance =
      appearanceInput &&
      r.visual.state === 'pass' &&
      ledger &&
      r.primary &&
      appearanceInput.evidenceSha256 === ledger.sha256 &&
      appearanceInput.primarySha256 === r.primary.sha256
        ? {
            value: `A-09 visual review pass at final primary ${appearanceInput.primarySha256}`,
            artifactSha256: ledger.sha256,
          }
        : undefined;

    // B's measured facts; A's numbers are only compared.
    const fact = facts.get(id);
    let primary: AssetFacts | undefined;
    const images: ImageFacts[] = [];
    if (fact) {
      for (const error of fact.facts.errors ?? [])
        errors.set(`${error.path}\0${error.error}`, error);
      const measure = (
        expected: A09Record['primary'],
        actual: AssetFacts | { derivation: 'worker' } | undefined,
        role: 'primary' | 'mobile',
      ): AssetFacts | undefined => {
        if (!expected || !actual || 'derivation' in actual) return undefined;
        if (actual.path !== a09InspectorPath(expected, ctx.aliases)) {
          blockers.add('source_fact_path_mismatch');
          return undefined;
        }
        if (actual.sha256 !== expected.sha256 || actual.bytes !== expected.bytes)
          blockers.add('hash_mismatch');
        const fields: ('triangles' | 'maxTexturePx' | 'bounds')[] = [];
        if (actual.triangles !== expected.triangles) fields.push('triangles');
        if (actual.maxTexturePx !== expected.maxTexturePx) fields.push('maxTexturePx');
        if (
          (['min', 'max'] as const).some((side) =>
            actual.bounds[side].some((v, i) => Math.abs(v - expected.bounds[side][i]!) > 1e-6),
          )
        )
          fields.push('bounds');
        if (fields.length) information.push({ code: 'source_fact_difference', role, fields });
        return { ...actual, ...(front ? { front } : {}) };
      };
      primary = measure(r.primary, fact.facts.primary, 'primary');
      if (r.mobile) mobile = measure(r.mobile, fact.facts.mobile, 'mobile');
      for (const image of r.images) {
        const path = a09InspectorPath(image, ctx.aliases);
        const found = fact.facts.images?.find((i) => i.path === path);
        if (!found) continue;
        if (found.sha256 !== image.sha256 || found.bytes !== image.bytes)
          blockers.add('hash_mismatch');
        images.push({ ...found, role: image.role, licence: image.licence });
      }
    }

    // §1.2 / C1 scale.
    const measuredSize = (() => {
      if (!primary) return undefined;
      const size = DimensionsSchema.safeParse(boundsSize(primary));
      return size.success ? size.data : undefined;
    })();
    let dimensions: Dimensions | undefined;
    let scaleBasis: CatalogRecord['scaleBasis'];
    const basis = r.scaleBasis;
    if (basis?.kind === 'approved_nominal') {
      const values = DimensionsSchema.safeParse(basis.values);
      const exported = r.source === 'abo' ? undefined : parsed.nominal[r.source].get(r.modelId);
      if (
        !values.success ||
        !same(r.dimensions, basis.values) ||
        !same(exported, basis.values) ||
        basis.evidenceSha256 !== r.receipts.a06?.sha256
      )
        blockers.add('scale_evidence_record_mismatch');
      if (values.success)
        scaleBasis = {
          kind: 'approved_nominal',
          values: values.data,
          axisOrder: AXIS_MAPPING,
          evidenceSha256: basis.evidenceSha256,
          basisNote: basis.basisNote,
        };
      if (measuredSize) {
        // B recomputes A's 1 mm half-up rounding from its own bounds; equality is required.
        let rounded: Dimensions | undefined;
        try {
          rounded = roundDimensionsMm(measuredSize);
        } catch {
          rounded = undefined;
        }
        if (!rounded || !same(rounded, r.dimensions)) blockers.add('scale_rounding_mismatch');
        dimensions = rounded;
      }
      const a06 = r.receipts.a06;
      if (a06 && verified.has(key(a06)))
        verified.set(key(a06), { path: key(a06), sha256: a06.sha256, kind: 'approved_nominal' });
    } else if (basis?.kind === 'source_model_extent') {
      const values = aboRow
        ? { width: aboRow.ext[0], depth: aboRow.ext[2], height: aboRow.ext[1] }
        : undefined;
      if (
        r.source !== 'abo' ||
        !values ||
        !same(values, basis.values) ||
        basis.evidenceSha256 !== ctx.aboMappedSha256
      )
        blockers.add('scale_evidence_record_mismatch');
      if (values)
        scaleBasis = {
          kind: 'source_model_extent',
          values,
          axisOrder: AXIS_MAPPING,
          evidenceSha256: ctx.aboMappedSha256,
        };
      dimensions = measuredSize;
    }

    // C1 reference deviation (information; owner 2026-10-26).
    const references: NonNullable<CatalogRecord['referenceDimensions']>['references'] = [];
    const referenceUnparseable: string[] = [];
    if (jsonDepth(r.referenceDimensions ?? null) > A09_FIELD_MAX_DEPTH)
      blockers.add('a09_json_too_deep');
    if (r.referenceDimensions?.a02Target !== undefined) {
      const target = DimensionsSchema.safeParse(r.referenceDimensions.a02Target);
      if (target.success) references.push({ kind: 'a02_target', values: target.data });
      else referenceUnparseable.push('a02_target');
    }
    if (r.referenceDimensions?.generatorParams !== undefined) {
      try {
        const axes = generatorParamAxes(r.referenceDimensions.generatorParams);
        if (Object.keys(axes).length) references.push({ kind: 'generator_params', values: axes });
      } catch {
        referenceUnparseable.push('generator_params');
      }
    }
    // K8: the owner-approved equivalent comes from B's hash-pinned CV2-05a6 input, never from A.
    const equivalent = r.source === 'renoda-sam3d' ? equivalents.get(r.modelId) : undefined;
    const equivalentProduct = equivalent
      ? {
          name: equivalent.name,
          url: equivalent.url,
          sourceKind: equivalent.sourceKind,
          dimensions: equivalent.dimensions,
          evidenceSha256: ctx.samEquivalents!.sha256,
        }
      : undefined;
    if (equivalent)
      references.push({
        kind: 'equivalent_product',
        values: equivalent.dimensions,
        name: equivalent.name,
        url: equivalent.url,
        sourceKind: equivalent.sourceKind,
      });
    const retiredValues = retired.get(id);
    if (retiredValues) references.push({ kind: 'retired_market_average', values: retiredValues });
    const deviations: A09ReferenceDeviation[] =
      scaleBasis && r.source !== 'abo'
        ? references.map((reference) => {
            const deviation = referenceDeviation(scaleBasis!.values, reference.values);
            return {
              kind: reference.kind,
              ...deviation,
              // Retired market averages are history only. An equivalent product means the
              // owner-approved uniform scale (owner 2026-10-26): it suppresses "gross" for every
              // reference of that record, not only its own.
              gross:
                !equivalentProduct &&
                reference.kind !== 'retired_market_average' &&
                deviation.maxRatio > ratio,
            };
          })
        : [];
    for (const deviation of deviations)
      information.push({
        code: deviation.gross ? 'reference_deviation_gross' : 'reference_deviation',
        kind: deviation.kind,
        maxRatio: deviation.maxRatio,
      });

    // Licences and provenance (§1.4, §1.9, C5).
    let photoProvenance: CatalogRecord['photoProvenance'];
    if (r.source === 'renoda-sam3d' && r.photoProvenance) {
      const p = r.photoProvenance;
      // K10: the photo credit link is https only.
      const url = z.url({ protocol: /^https$/ }).safeParse(p.sourceUrl);
      if (url.success && p.licence && p.author)
        photoProvenance = {
          sourceUrl: url.data,
          licenceId: p.licence,
          author: p.author,
          changes: p.changes || 'unmodified',
          paintedInputRetained: false,
        };
    }
    const termsUrl = z.url({ protocol: /^https?$/ }).safeParse(r.generator?.falTermsUrl);
    const generator =
      r.source === 'renoda-fixture'
        ? { name: FIXTURE_GENERATOR, termsUrl: CC0_TERMS }
        : r.source === 'renoda-sam3d' && r.generator?.endpoint === SAM_ENDPOINT && termsUrl.success
          ? { name: SAM_ENDPOINT, endpoint: SAM_ENDPOINT, termsUrl: termsUrl.data }
          : undefined;
    const evidence = evidenceBySource.get(r.source)!;
    for (const artifact of verified.values()) {
      const old = evidence.get(artifact.path);
      if (!old || artifact.kind === 'approved_nominal') evidence.set(artifact.path, artifact);
    }
    const privateSourceName = r.source === 'abo' ? (aboRow?.name ?? r.modelId) : r.modelId;
    // K7: A's upstream item must be B's mapped item for that model (ids may differ).
    if (r.source === 'abo' && aboRow && r.upstreamItemId !== aboRow.item_id)
      blockers.add('upstream_item_mismatch');
    // S8: output-size caps block the record (and bound what is copied) instead of aborting.
    const capped = <T>(values: T[], max: number): T[] => {
      if (values.length > max) blockers.add('a09_record_too_large');
      return values.slice(0, max);
    };
    const ownArtifacts = capped(
      [...verified.values()].map((a) => ({
        path: a.path,
        sha256: a.sha256,
        kind: verifiedKinds.get(a.path) ?? 'a09_evidence',
      })),
      A09_RECORD_CAPS.sourceArtifacts,
    ).sort((a, b) => byteCompare(a.path, b.path));
    const recordImages = capped(images, A09_RECORD_CAPS.images);
    const modifications = capped(r.modifications, A09_RECORD_CAPS.modifications);
    const a03 = capped(r.receipts.a03, A09_RECORD_CAPS.a03);
    const sourceReasons = capped(r.reasons, A09_RECORD_CAPS.reasons);
    const recordInformation = capped(information, A09_RECORD_CAPS.information);
    const record: CatalogRecord = {
      source: r.source,
      familyKey,
      modelId: r.modelId,
      ...(r.upstreamItemId ? { upstreamItemId: r.upstreamItemId } : {}),
      selectedSeed: isSelected,
      status,
      categorySlug,
      role: roleRow?.role ?? 'other',
      mount,
      privateSourceName,
      ...(nameOverrides.has(r.sourceId)
        ? { publicNameOverride: nameOverrides.get(r.sourceId)!.publicName }
        : {}),
      publicName: derivePublicName({
        source: r.source,
        privateSourceName,
        ...(nameOverrides.has(r.sourceId)
          ? { publicNameOverride: nameOverrides.get(r.sourceId)!.publicName }
          : {}),
      }),
      ...(recordInformation.length ? { information: recordInformation } : {}),
      ...(dimensions ? { dimensions, axisMapping: AXIS_MAPPING } : {}),
      ...(scaleBasis ? { scaleBasis } : {}),
      ...(errors.size
        ? {
            errors: [...errors.values()].sort((a, b) =>
              byteCompare(a.path + a.error, b.path + b.error),
            ),
          }
        : {}),
      facts: fact ? 'inspected' : 'missing',
      ...(primary ? { primary } : {}),
      ...(mobile ? { mobile } : {}),
      images: recordImages,
      ...(r.licence
        ? {
            modelProvenance: {
              licence: r.licence,
              ...(appearance ? { appearance } : {}),
              ...(generator ? { generator } : {}),
            },
          }
        : {}),
      ...(a04 ? { originPolicy: { policy: r.originPolicy, a04ReceiptSha256: a04.sha256 } } : {}),
      ...(r.referenceDimensions || references.length
        ? {
            referenceDimensions: {
              ...(r.referenceDimensions?.a02Target !== undefined &&
              !blockers.has('a09_json_too_deep')
                ? { a02Target: r.referenceDimensions.a02Target }
                : {}),
              ...(r.referenceDimensions?.generatorParams !== undefined &&
              !blockers.has('a09_json_too_deep')
                ? { generatorParams: r.referenceDimensions.generatorParams }
                : {}),
              ...(equivalentProduct ? { equivalentProduct } : {}),
              references,
            },
          }
        : {}),
      modifications: modifications.map((m) => ({
        kind: m.kind,
        receipt: ref(m.receipt)!,
        note: m.note || 'unspecified',
      })),
      receipts: {
        ...(r.receipts.a01 ? { a01: ref(r.receipts.a01) } : {}),
        a03: a03.map((value) => ref(value)!),
        ...(a04 ? { a04: ref(a04) } : {}),
        ...(r.receipts.a06 ? { a06: ref(r.receipts.a06) } : {}),
        ...(ledger ? { visualLedger: ref(ledger) } : {}),
        ...(frontView ? { frontView: ref(frontView as A09Ref) } : {}),
      },
      // S2: only references B re-hashed for this record; gate bindings must name one of these.
      sourceArtifacts: ownArtifacts,
      ...(photoProvenance ? { photoProvenance } : {}),
      ...(r.mobileMissingReason ? { mobileMissingReason: r.mobileMissingReason } : {}),
      sourceReasons,
      ...(blockers.size ? { blockers: [...blockers].sort(byteCompare) } : {}),
    };
    bySource.get(r.source)!.push(record);
    rows.push({
      id,
      sourceId: r.sourceId,
      source: r.source,
      modelId: r.modelId,
      aStatus: r.status,
      bStatus: status,
      aReasons: r.reasons,
      aSelected: r.selectedSeed,
      selected: isSelected,
      category: { a: aSlug, b: bSlug, used, slug: categorySlug },
      mount,
      flags: flagRows,
      blockers: [...blockers].sort(byteCompare),
      information,
      referenceDeviation: deviations,
      referenceUnparseable,
      grossDeviation: deviations.some((d) => d.gross),
      equivalents: [],
    });
  }
  rows.sort((a, b) => byteCompare(a.id, b.id));
  assignEquivalents(rows, leaves);

  const manifests: CatalogManifest[] = A09_SOURCES.map((source) => {
    const artifacts = new Map<string, Artifact>();
    for (const artifact of [
      ...ctx.sourceArtifacts,
      ...finalArtifacts,
      ...evidenceBySource.get(source)!.values(),
    ]) {
      const old = artifacts.get(artifact.path);
      if (old && old.sha256 !== artifact.sha256) throw new Error('conflicting_artifact_hash');
      if (!old || artifact.kind === 'approved_nominal') artifacts.set(artifact.path, artifact);
    }
    return ManifestSchema.parse({
      schemaVersion: 1,
      sourceSet: source,
      revision: ctx.revision,
      sourceArtifacts: [...artifacts.values()].sort((a, b) => byteCompare(a.path, b.path)),
      records: bySource
        .get(source)!
        .sort((a, b) =>
          byteCompare(`${a.familyKey}\0${a.modelId}`, `${b.familyKey}\0${b.modelId}`),
        ),
    });
  });
  const tally = (values: string[]) => {
    const result = dictionary<number>();
    for (const value of values) result[value] = (result[value] ?? 0) + 1;
    return result;
  };
  const dispositions = dictionary<{ disposition: string; count: number }>();
  for (const row of rows)
    for (const flag of row.flags)
      (dispositions[flag.code] ??= { disposition: flag.disposition, count: 0 }).count++;
  const report = {
    schema: 'keyif.a09-adapter-report/1' as const,
    manifestSha256: parsed.hashes.files['final-manifest-v1.jsonl'],
    completedSha256: parsed.hashes.completed,
    finalFiles: parsed.hashes.files,
    selection: {
      revision: selection.revision,
      policyRevision: selection.policy?.revision ?? null,
      sha256: sha256(stableJson(selection)),
      aOnly: rows.filter((r) => r.aSelected && !r.selected).map((r) => r.id),
      bOnly: rows.filter((r) => !r.aSelected && r.selected).map((r) => r.id),
      missingFromA: [...selected].filter((id) => !recordIds.has(id)).sort(byteCompare),
    },
    referenceDeviationGrossRatio: ratio,
    scaleEvidence: 'owner-approved-measured-not-independent' as const,
    counts: {
      records: rows.length,
      source: tally(rows.map((r) => r.source)),
      aStatus: tally(rows.map((r) => r.aStatus)),
      bStatus: tally(rows.map((r) => r.bStatus)),
      inspected: [...facts.keys()].length,
    },
    unrecognisedReasons,
    flagDispositions: dispositions,
    /** K3: non-accepted ABO records outside the frozen registry, kept out of the manifests. */
    excluded,
    categoryOverrides: ctx.categoryOverrides
      ? { revision: ctx.categoryOverrides.revision, sha256: ctx.categoryOverrides.sha256 }
      : null,
    /** CV2-05f: the reviewed bulk category corrections used by this run; the key is absent when no bulk list was given (seed and strict reports are unchanged). */
    ...(ctx.bulkCategoryOverrides
      ? {
          bulkCategoryOverrides: {
            revision: ctx.bulkCategoryOverrides.revision,
            sha256: ctx.bulkCategoryOverrides.sha256,
          },
        }
      : {}),
    samEquivalentsSha256: ctx.samEquivalents?.sha256 ?? null,
    /** CV2-05f1b §4.1.3: present only when the bulk additions bundle was merged. */
    ...(parsed.additions
      ? { bulk: bulkReportBlock(parsed.additions, parsed.records, ctx.publicNameOverrides?.sha256) }
      : {}),
    /** CV2-05a7b §7.5: which records the supplement replaced and its pins. */
    supplement: parsed.supplement
      ? {
          manifestSha256: parsed.supplement.manifestSha256,
          completedSha256: parsed.supplement.completedSha256,
          replaced: parsed.supplement.replaced,
          statuses: parsed.supplement.statuses,
        }
      : null,
    records: rows,
  };
  return { manifests, report };
}
export type A09AdapterReport = ReturnType<typeof adaptA09Final>['report'];

/**
 * C1 selection consequence (owner 2026-10-26), only for building the committed revision-3 file: a
 * selected gross-deviant record is dropped when it has at least one equivalent, else kept with the
 * information flag. Never applied at seed time.
 */
/**
 * C1: for each gross-deviant row, the accepted, selected, non-deviant rows in the same canonical leaf.
 * The single implementation shared by the adapter and the revision-3 freeze check.
 */
export function assignEquivalents(
  rows: (DeviationRow & Pick<A09ReportRow, 'aStatus' | 'category'>)[],
  leaves: ReadonlySet<string>,
): void {
  for (const row of rows)
    if (row.grossDeviation)
      row.equivalents = rows
        .filter(
          (other) =>
            other.id !== row.id &&
            other.aStatus === 'accepted' &&
            other.selected &&
            other.category.slug === row.category.slug &&
            leaves.has(other.category.slug) &&
            !other.grossDeviation,
        )
        .map((other) => other.id);
}
export type DeviationRow = Pick<
  A09ReportRow,
  'id' | 'source' | 'modelId' | 'selected' | 'grossDeviation' | 'referenceDeviation' | 'equivalents'
>;
export function proposeDeviationDrops(report: {
  records: readonly DeviationRow[];
  referenceDeviationGrossRatio: number;
}) {
  const drops: { source: Source; modelId: string; change: 'drop'; reason: string }[] = [];
  const kept: { id: string; maxRatio: number; reason: string }[] = [];
  for (const row of report.records) {
    // Equivalent-product references are owner-approved uniform scaling: never dropped.
    if (
      !row.grossDeviation ||
      !row.selected ||
      row.referenceDeviation.some((d) => d.kind === 'equivalent_product')
    )
      continue;
    const maxRatio = Math.max(
      ...row.referenceDeviation.filter((d) => d.gross).map((d) => d.maxRatio),
    );
    const basis = `reference deviation ${maxRatio} > ${report.referenceDeviationGrossRatio}`;
    if (row.equivalents.length)
      drops.push({
        source: row.source,
        modelId: row.modelId,
        change: 'drop',
        reason: `owner 2026-10-26 (CV2-05a5 C1): ${basis}; equivalents ${row.equivalents.join(', ')}`,
      });
    else
      kept.push({
        id: row.id,
        maxRatio,
        reason: `owner 2026-10-26 (CV2-05a5 C1): ${basis}; no equivalent, kept with reference_deviation_gross`,
      });
  }
  return { drops, kept };
}

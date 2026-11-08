import { derivePublicName, hasBrandToken } from './names';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { z } from 'zod';
import {
  FRONT_SCREEN_BASIS,
  FRONT_SCREEN_RECEIPT_KIND,
  HashSchema,
  ManifestSchema,
  SelectionSchema,
  CategoryRolesSchema,
  type AssetFacts,
  type CatalogRecord,
  type CatalogManifest,
  type CategoryRoles,
  type Dimensions,
  type OriginRule,
  type Selection,
  type Source,
} from './schema';
import { byteCompare, planIdentity, sha256, stableJson } from './identity';
import { isOpeningFixture, openingBlockViolations } from './opening';
import { isTextileSetRecord, TEXTILE_ORIGIN_RULES } from './opening-g3a-core';

export const SCALE_TOLERANCE = 0.05;
export const SCALE_ABS_FLOOR_M = 0.005;
export const ORIGIN_EPSILON_M = 0.005;
export const MOBILE_BUDGET = { maxTriangles: 25_000, maxTexturePx: 1024 } as const;
export const LimitsSchema = z.strictObject({
  maxTriangles: z.number().int().positive(),
  maxFileBytes: z.number().int().positive(),
  maxTexturePx: z.number().int().positive(),
  mobileMaxTriangles: z.number().int().positive(),
  mobileMaxTexturePx: z.number().int().positive(),
  minImages: z.number().int().min(2),
  minImageShortEdge: z.number().int().positive(),
  scaleTolerance: z.number().nonnegative().finite(),
  scaleAbsoluteFloorM: z.number().nonnegative().finite(),
  originEpsilonM: z.number().nonnegative().finite(),
});
export const DEFAULT_LIMITS = Object.freeze({
  ...DEFAULT_ASSET_BUDGET,
  mobileMaxTriangles: MOBILE_BUDGET.maxTriangles,
  mobileMaxTexturePx: MOBILE_BUDGET.maxTexturePx,
  minImages: 2,
  minImageShortEdge: 800,
  scaleTolerance: SCALE_TOLERANCE,
  scaleAbsoluteFloorM: SCALE_ABS_FLOOR_M,
  originEpsilonM: ORIGIN_EPSILON_M,
});
export type Limits = z.infer<typeof LimitsSchema>;
/** Portable, relative POSIX file paths; URL schemes, drive letters, traversal and ambiguous separators rejected. */
export function safeRelativePath(path: string): boolean {
  return (
    !!path &&
    !/[\\:#?]/.test(path) &&
    ![...path].some((c) => c.charCodeAt(0) < 32) &&
    !path.startsWith('/') &&
    path.split('/').every((p) => p !== '' && p !== '.' && p !== '..')
  );
}
export function withinScale(measured: number, basis: number, limits: Limits): boolean {
  return (
    Math.abs(measured - basis) <=
    Math.max(limits.scaleTolerance * basis, limits.scaleAbsoluteFloorM) + 1e-12
  );
}
export function boundsSize(asset: AssetFacts): Dimensions {
  return {
    width: asset.bounds.max[0] - asset.bounds.min[0],
    height: asset.bounds.max[1] - asset.bounds.min[1],
    depth: asset.bounds.max[2] - asset.bounds.min[2],
  };
}
export const dimsMatch = (a: Dimensions, b: Dimensions, limits: Limits) =>
  (['width', 'depth', 'height'] as const).every((axis) => withinScale(a[axis], b[axis], limits));

/**
 * CV2-05b F8: the measured-fact checks of one asset role, shared by the gate and by the importer's
 * mobile-derivation stage. Pure; returns each failing code once, in check order. `primary` is only
 * passed for the mobile role, whose bounds must match the primary (`mobile_bounds_mismatch`).
 * Record-bound checks (path safety, front attestation, declared dimensions/scale) stay in the gate.
 */
export function assetFactsViolations(
  asset: AssetFacts,
  role: 'primary' | 'mobile',
  originRule: OriginRule | null | undefined,
  limits: Limits,
  primary?: AssetFacts,
): string[] {
  const codes: string[] = [];
  const fail = (code: string) => {
    if (!codes.includes(code)) codes.push(code);
  };
  if (asset.bytes > limits.maxFileBytes) fail(`${role}_bytes`);
  if (!asset.triangles) fail(`${role}_no_geometry`);
  if (asset.triangles > (role === 'primary' ? limits.maxTriangles : limits.mobileMaxTriangles))
    fail(`${role}_triangles`);
  if (asset.unreadableTexture) fail('unreadable_texture');
  if (asset.maxTexturePx > (role === 'primary' ? limits.maxTexturePx : limits.mobileMaxTexturePx))
    fail(`${role}_texture`);
  if (
    !asset.pbr.everyPrimitiveHasMaterial ||
    asset.pbr.unlit ||
    !asset.pbr.materialCount ||
    !asset.pbr.primitiveCount
  )
    fail(`${role}_pbr_missing`);
  if (originRule) {
    const [x, y, z] = asset.bounds.min;
    const [xx, yy, zz] = asset.bounds.max;
    const zero = (n: number) => Math.abs(n) <= limits.originEpsilonM;
    const valid =
      originRule === 'bottom-centre'
        ? zero((x + xx) / 2) && zero(y) && zero((z + zz) / 2)
        : originRule === 'opening-bottom-centre'
          ? // CV2-16d1-lite: bottom centre on the sill, centred across the opening; depth is the signed z extent
            // checked by `openingBlockViolations` (the model sits across the wall thickness).
            zero((x + xx) / 2) && zero(y)
          : originRule === 'back-centre'
            ? zero((x + xx) / 2) && zero((y + yy) / 2) && zero(z)
            : originRule === 'back-bottom'
              ? zero((x + xx) / 2) && zero(y) && zero(z)
              : zero((x + xx) / 2) && zero(y) && zero((z + zz) / 2);
    if (!valid) fail(`${role}_origin`);
  }
  if (role === 'mobile' && primary && !dimsMatch(boundsSize(asset), boundsSize(primary), limits))
    fail('mobile_bounds_mismatch');
  return codes;
}

/** Informational, non-blocking report entries. */
export type ReportInformation =
  | NonNullable<CatalogRecord['information']>[number]
  | { code: 'scale_basis_declared_only'; axes: ('width' | 'depth' | 'height')[] };
/**
 * CV2-05a3 §6 / CV2-05a5 C4 (owner 2026-10-26): the only sources whose missing mobile the worker may
 * derive. ABO is excluded (its mobile files exist; abo-B0857JPHNF was dropped instead).
 */
export const WORKER_MOBILE_SOURCES: readonly Source[] = Object.freeze([
  'renoda-fixture',
  'renoda-sam3d',
] as const);
/** Input photo licences accepted for SAM models (observed sources use only these two). */
export const SAM_PHOTO_LICENCES: readonly string[] = Object.freeze(['CC-BY-4.0', 'CC-BY-2.0']);
/** CV2-05a5 C5: SAM 3D Objects model terms, separate from photo rights and render CC0. */
export const SAM_MODEL_LICENCE_ID = 'LicenseRef-Meta-SAM';
export const SAM_ENDPOINT = 'fal-ai/sam-3/3d-objects';

/**
 * CV2-05f1b: gate profiles. `strict` is the only default and the only profile of the seed; `bulk-abo-1`
 * is a property of the additions bundle (never of a record) and applies only to the ids named in
 * `GateOptions.bulkIds`. Anything else fails closed.
 */
export const GATE_PROFILES = ['strict', 'bulk-abo-1'] as const;
export type GateProfile = (typeof GATE_PROFILES)[number];
export const BULK_GATE_PROFILE = 'bulk-abo-1' as const satisfies GateProfile;
export interface GateOptions {
  /** Default `'strict'`. An unknown string throws `gate_profile_unknown`. */
  profile?: string;
  /** `source:modelId` of every record of the additions bundle (required, non-empty, ABO only, for bulk). */
  bulkIds?: Iterable<string>;
  /** Digest of the pinned bulk policy; every bulk record's `numeric_gate_only` marker must carry it. */
  policySha256?: string;
}
/** Evidence the gate's `evidencePolicy` reports for the bulk profile's records (CV2-05f §4.1.3). */
export const BULK_ATTESTED: readonly string[] = Object.freeze([
  'front: numeric screen, not viewed',
  'appearance: not reviewed',
  'source scale basis',
]);

export function evaluateGate(
  input: CatalogManifest[],
  inputSelection: Selection,
  inputLimits: Limits,
  inputRoles: CategoryRoles,
  canonicalLeaves: readonly string[],
  handoffSha256: string,
  options: GateOptions = {},
) {
  const profile = options.profile ?? 'strict';
  if (!(GATE_PROFILES as readonly string[]).includes(profile))
    throw new Error('gate_profile_unknown');
  const bulkIds = new Set(options.bulkIds ?? []);
  const policySha256 = options.policySha256;
  if (profile === 'strict' ? bulkIds.size > 0 || policySha256 !== undefined : !bulkIds.size)
    throw new Error('gate_profile_options_invalid');
  if (profile !== 'strict') {
    if (!HashSchema.safeParse(policySha256).success)
      throw new Error('gate_profile_options_invalid');
    if ([...bulkIds].some((id) => !id.startsWith('abo:')))
      throw new Error('gate_bulk_source_invalid');
  }
  const manifests = input.map((m) => ManifestSchema.parse(m));
  const selection = SelectionSchema.parse(inputSelection);
  const limits = LimitsSchema.parse(inputLimits);
  const roles = CategoryRolesSchema.parse(inputRoles);
  const leaves = new Set(canonicalLeaves);
  const selected = new Set(selection.records.map((r) => `${r.source}:${r.modelId}`));
  const seen = new Set<string>();
  const artifactsByPath = new Map<string, CatalogManifest['sourceArtifacts'][number]>();
  for (const artifact of manifests.flatMap((m) => m.sourceArtifacts)) {
    const old = artifactsByPath.get(artifact.path);
    if (old && old.sha256 !== artifact.sha256) throw new Error('Conflicting artifact hashes');
    artifactsByPath.set(artifact.path, artifact);
  }
  const artifacts = [...artifactsByPath.values()].sort((a, b) => byteCompare(a.path, b.path));
  for (const artifact of selection.sourceArtifacts)
    if (artifactsByPath.get(artifact.path)?.sha256 !== artifact.sha256)
      throw new Error('Selection artifact mismatch');
  const artifactHashes = new Set(artifacts.map((a) => a.sha256));
  const handoffHashes = new Set(
    artifacts.filter((a) => a.sha256 === handoffSha256).map((a) => a.sha256),
  );
  const counts: {
    source: Record<string, number>;
    category: Record<string, number>;
    status: Record<string, number>;
  } = { source: Object.create(null), category: Object.create(null), status: Object.create(null) };
  const results: {
    id: string;
    selected: boolean;
    admitted: boolean;
    reasons: string[];
    scaleEvidence: string;
    publicName: string;
    information: ReportInformation[];
    identity: ReturnType<typeof planIdentity> | null;
  }[] = [];
  const bytes = { primary: 0, mobile: 0, images: 0, aggregateUnique: 0 };
  const fileHashes = new Set<string>();
  const roleHashes = new Set<string>();
  const addBytes = (role: 'primary' | 'mobile' | 'images', hash: string, count: number) => {
    if (!roleHashes.has(`${role}:${hash}`)) {
      bytes[role] += count;
      roleHashes.add(`${role}:${hash}`);
    }
    if (!fileHashes.has(hash)) {
      bytes.aggregateUnique += count;
      fileHashes.add(hash);
    }
  };
  let mobileDerivationPending = 0;
  for (const manifest of manifests)
    for (const record of manifest.records) {
      const id = `${record.source}:${record.modelId}`;
      if (seen.has(id)) throw new Error(`Duplicate manifest identity: ${id}`);
      seen.add(id);
      for (const [kind, key] of [
        ['source', record.source],
        ['category', record.categorySlug],
        ['status', record.status],
      ] as const)
        counts[kind][key] = (counts[kind][key] ?? 0) + 1;
      const reasons = new Set<string>();
      const fail = (code: string) => {
        reasons.add(code);
      };
      // CV2-05a5: records adapted from A's final manifest carry their own re-hashed receipts; their
      // attestations bind to those receipts instead of the CV2-03 handoff.
      const a09 = record.receipts !== undefined;
      // CV2-05f1b: only ids of the additions bundle are evaluated under the bulk profile.
      const bulk = bulkIds.has(id);
      const frontView = record.receipts?.frontView;
      const frontKind = frontView
        ? record.sourceArtifacts?.find(
            (a) => a.path === frontView.path && a.sha256 === frontView.sha256,
          )?.kind
        : undefined;
      // S2: a binding must name one of this record's own re-hashed references (its
      // `sourceArtifacts` hold only what B verified), not any digest elsewhere in the run.
      const bound = (ref: { path: string; sha256: string } | undefined, hash: string | undefined) =>
        !!ref &&
        ref.sha256 === hash &&
        artifactHashes.has(ref.sha256) &&
        !!record.sourceArtifacts?.some((a) => a.path === ref.path && a.sha256 === ref.sha256);
      for (const code of record.blockers ?? []) fail(code);
      if (record.selectedSeed !== selected.has(id)) fail('selection_mismatch');
      if (record.facts !== 'inspected') fail('facts_missing');
      for (const error of record.errors ?? []) fail(`inspection_${error.error}`);
      if (record.status !== 'ok') fail(`status_${record.status}`);
      const mapping = Object.hasOwn(roles, record.categorySlug)
        ? roles[record.categorySlug]
        : undefined;
      if (!leaves.has(record.categorySlug)) fail('category_not_canonical_leaf');
      if (!mapping) fail('category_role_missing');
      // CV2-16d1-lite: `role_unsupported` is lifted only for `renoda-fixture` doors/windows (kapi, pencere; role `opening`
      // in the table AND on the record); they must then pass the `opening` block below. Every other non-object stays refused.
      const openingFixture = isOpeningFixture(record) && mapping?.role === 'opening';
      // CV2-16g3a: and for records of a registered textile set (G3a curtains) in category `perde` only (an allowlist of one); they carry
      // NO opening block (`opening_block_unexpected` refuses one) and are measured against `TEXTILE_ORIGIN_RULES`.
      const textileSetRecord = isTextileSetRecord(record) && mapping?.role === 'opening';
      if (
        !openingFixture &&
        !textileSetRecord &&
        (record.role !== 'object' || mapping?.role !== 'object')
      )
        fail('role_unsupported');
      if (mapping && (!mapping.mounts.includes(record.mount) || mapping.role !== record.role))
        fail('category_role_mismatch');
      const publicName = derivePublicName(record);
      if (record.publicName !== undefined && record.publicName !== publicName)
        fail('public_name_mismatch');
      if (!publicName || hasBrandToken(publicName)) fail('public_name_unusable');
      if (
        (record.nameTr !== undefined && hasBrandToken(record.nameTr)) ||
        hasBrandToken(record.descriptionTr ?? '')
      )
        fail('brand_name');
      if (!record.dimensions || !record.axisMapping) fail('dimensions_missing');
      if (!record.scaleBasis) fail('scale_basis_missing');
      else {
        if (!artifactHashes.has(record.scaleBasis.evidenceSha256)) fail('scale_evidence_missing');
        if (
          record.scaleBasis.kind !== 'source_model_extent' &&
          !artifacts.some(
            (a) =>
              a.sha256 === record.scaleBasis!.evidenceSha256 && a.kind === record.scaleBasis!.kind,
          )
        )
          fail('scale_evidence_missing');
        if (record.source === 'abo' && record.scaleBasis.kind !== 'source_model_extent')
          fail('scale_basis_invalid');
        // CV2-05a5 C1: fixtures may use A's owner-approved measured basis (never another nominal).
        if (
          record.source === 'renoda-fixture' &&
          record.scaleBasis.kind !== 'generator_params' &&
          !(record.scaleBasis.kind === 'approved_nominal' && record.scaleBasis.basisNote)
        )
          fail('scale_basis_invalid');
        if (record.source === 'renoda-sam3d' && record.scaleBasis.kind !== 'approved_nominal')
          fail('scale_basis_invalid');
        if (record.dimensions && !dimsMatch(record.dimensions, record.scaleBasis.values, limits))
          fail('scale_basis_mismatch');
      }
      const provenance = record.modelProvenance;
      if (!provenance) fail('model_provenance_missing');
      if (bulk) {
        // CV2-05f1b: bulk records carry no visual evidence at all, only the numeric-gate marker.
        if (!a09) fail('profile_bulk_record_not_a09');
        if (
          provenance?.appearance ||
          record.receipts?.visualLedger ||
          record.receipts?.a03.length ||
          record.sourceArtifacts?.some((a) => a.kind === 'render_receipt')
        )
          fail('profile_evidence_mixed');
        if (
          !record.information?.some(
            (i) =>
              i.code === 'numeric_gate_only' &&
              i.profile === BULK_GATE_PROFILE &&
              i.policySha256 === policySha256,
          )
        )
          fail('numeric_gate_marker_missing');
      } else {
        if (
          !provenance?.appearance ||
          (a09
            ? !bound(record.receipts?.visualLedger, provenance.appearance.artifactSha256)
            : !handoffHashes.has(provenance.appearance.artifactSha256))
        )
          fail('appearance_attestation_missing');
        // Numeric-gate evidence is never valid outside the bulk profile.
        if (
          record.information?.some((i) => i.code === 'numeric_gate_only') ||
          record.sourceArtifacts?.some((a) => a.kind === FRONT_SCREEN_RECEIPT_KIND)
        )
          fail('profile_evidence_mixed');
      }
      if (
        provenance &&
        record.source === 'abo' &&
        (provenance.licence.id !== 'CC-BY-4.0' ||
          !provenance.licence.attribution.includes('Amazon.com'))
      )
        fail('model_licence_invalid');
      if (
        provenance &&
        record.source === 'renoda-fixture' &&
        (provenance.licence.id !== 'CC0-1.0' || !provenance.generator)
      )
        fail('model_licence_invalid');
      if (
        provenance &&
        record.source === 'renoda-sam3d' &&
        provenance.generator?.endpoint !== SAM_ENDPOINT
      )
        fail('model_generator_missing');
      // CV2-05a5 C5: A-09 SAM models carry the Meta SAM terms; the input photo is credit only.
      if (a09 && record.source === 'renoda-sam3d') {
        // K2: exactly one studio and one room render; a source photo is never published.
        const roles = record.images.map((i) => i.role);
        if (roles.includes('source_photo')) fail('source_photo_published');
        if (
          roles.length !== 2 ||
          roles.filter((r) => r === 'studio_render').length !== 1 ||
          roles.filter((r) => r === 'room_render').length !== 1
        )
          fail('sam_image_set_invalid');
        if (provenance && provenance.licence.id !== SAM_MODEL_LICENCE_ID)
          fail('model_licence_invalid');
        if (
          !record.photoProvenance ||
          !SAM_PHOTO_LICENCES.includes(record.photoProvenance.licenceId)
        )
          fail('photo_provenance_invalid');
      }
      // CV2-05a5 C7: a declared, receipt-bound policy selects bottom-centre for every mount.
      const policyBound =
        !!record.originPolicy && bound(record.receipts?.a04, record.originPolicy.a04ReceiptSha256);
      if (record.originPolicy && !policyBound) fail('origin_policy_unbound');
      // CV2-16g3a: a textile-set record is measured against TEXTILE_ORIGIN_RULES only; a declared policy would bypass it.
      if (textileSetRecord && record.originPolicy) fail('origin_policy_unexpected');
      const originRule = record.originPolicy
        ? policyBound
          ? ('bottom-centre' as const)
          : undefined
        : textileSetRecord
          ? TEXTILE_ORIGIN_RULES[record.categorySlug]?.[record.mount]
          : mapping?.originRules[record.mount]?.[record.source];
      if (!originRule && !record.originPolicy) fail('origin_rule_missing');
      for (const code of openingBlockViolations(
        record,
        mapping?.originRules[record.mount]?.[record.source],
      ))
        fail(code);
      const inspectAsset = (asset: AssetFacts | undefined, role: 'primary' | 'mobile') => {
        if (!asset) {
          fail(`${role}_missing`);
          return;
        }
        if (!safeRelativePath(asset.path)) fail('unsafe_path');
        addBytes(role, asset.sha256, asset.bytes);
        for (const code of assetFactsViolations(
          asset,
          role,
          originRule,
          limits,
          role === 'mobile' ? record.primary : undefined,
        ))
          fail(code);
        if (
          !asset.front ||
          asset.front.value !== '+Z' ||
          (bulk
            ? asset.front.basis !== FRONT_SCREEN_BASIS ||
              frontKind !== FRONT_SCREEN_RECEIPT_KIND ||
              !bound(record.receipts?.frontView, asset.front.artifactSha256) ||
              !bound(record.receipts?.a04, asset.front.lineageSha256)
            : a09
              ? !bound(record.receipts?.frontView, asset.front.artifactSha256) ||
                !bound(record.receipts?.a04, asset.front.lineageSha256)
              : !handoffHashes.has(asset.front.artifactSha256))
        )
          fail('front_attestation_missing');
        if (!bulk && asset.front?.basis !== undefined) fail('profile_evidence_mixed');
        const size = boundsSize(asset);
        if (record.dimensions && !dimsMatch(size, record.dimensions, limits))
          fail(`${role}_dimensions_mismatch`);
        if (record.scaleBasis && !dimsMatch(size, record.scaleBasis.values, limits))
          fail(`${role}_scale_mismatch`);
      };
      inspectAsset(record.primary, 'primary');
      const mobile = record.mobile;
      if (mobile && 'derivation' in mobile) {
        mobileDerivationPending++;
        if (!WORKER_MOBILE_SOURCES.includes(record.source)) fail('mobile_derivation_not_allowed');
        // CV2-05a5 C4: A-09 records defer the mobile only for A's declared derivable reason.
        if (a09 && !mobile.reason) fail('mobile_derivation_reason_missing');
      } else inspectAsset(mobile, 'mobile');
      if (
        new Set(
          record.images
            .filter((i) => Math.min(i.width, i.height) >= limits.minImageShortEdge)
            .map((i) => i.sha256),
        ).size < limits.minImages
      )
        fail('images_not_distinct');
      for (const source of record.sourcePhotos ?? [])
        if (
          !record.images.some(
            (i) =>
              i.role === 'source_photo' &&
              i.licence?.sourceUrl === source.sourceUrl &&
              i.licence.id === source.licenceId &&
              i.licence.author === source.author,
          )
        )
          fail('source_photo_uninspected');
      for (const image of record.images) {
        addBytes('images', image.sha256, image.bytes);
        if (!safeRelativePath(image.path)) fail('unsafe_path');
        if (!image.licence) fail('image_licence_missing');
        if (
          image.licence &&
          record.source === 'abo' &&
          (image.licence.id !== 'CC-BY-4.0' || !image.licence.attribution.includes('Amazon.com'))
        )
          fail('image_licence_invalid');
        if (image.licence && record.source === 'renoda-fixture' && image.licence.id !== 'CC0-1.0')
          fail('image_licence_invalid');
        // Generated renders are Renoda CC0 for every source (CV2-05a5 C5).
        if (
          image.licence &&
          (image.role === 'studio_render' || image.role === 'room_render') &&
          image.licence.id !== 'CC0-1.0'
        )
          fail('image_licence_invalid');
      }
      results.push({
        id,
        selected: selected.has(id),
        admitted: reasons.size === 0,
        publicName,
        information: [
          ...(record.information ?? []),
          // The scale basis on these axes is A's declared size, so only the measured-vs-declared
          // comparison is independent there.
          ...(record.sourceMetadata?.scaleDeclaredAxes
            ? [
                {
                  code: 'scale_basis_declared_only' as const,
                  axes: record.sourceMetadata.scaleDeclaredAxes,
                },
              ]
            : []),
        ],
        reasons: [...reasons].sort(byteCompare),
        scaleEvidence:
          record.scaleBasis?.kind === 'source_model_extent'
            ? 'dataset-attested-not-real-world-size'
            : record.scaleBasis?.basisNote
              ? 'owner-approved-measured-not-independent'
              : (record.scaleBasis?.kind ?? 'missing'),
        identity: planIdentity(record),
      });
    }
  for (const id of bulkIds) if (!seen.has(id)) throw new Error('gate_bulk_record_missing');
  for (const id of selected)
    if (!seen.has(id))
      results.push({
        id,
        selected: true,
        admitted: false,
        reasons: ['selected_record_missing'],
        publicName: '',
        information: [],
        scaleEvidence: 'missing',
        identity: null,
      });
  results.sort((a, b) => byteCompare(a.id, b.id));
  return {
    schemaVersion: 1 as const,
    seedAdmissible:
      selected.size > 0 &&
      !results.some((r) => (r.selected && !r.admitted) || r.reasons.includes('selection_mismatch')),
    counts,
    totalRecords: results.length,
    /** Records whose mobile derivative 05d must still build, measure and gate (CV2-05a3 §6). */
    mobileDerivationPending,
    scaleBasisDeclaredOnly: results.filter((r) =>
      r.information.some((info) => info.code === 'scale_basis_declared_only'),
    ).length,
    admitted: results.filter((r) => r.admitted).length,
    blocked: results.filter((r) => !r.admitted).length,
    selectedCount: selected.size,
    seedBlockers: results
      .filter((r) => (r.selected && !r.admitted) || r.reasons.includes('selection_mismatch'))
      .map((r) => r.id),
    quarantine: results.filter((r) => !r.selected && !r.admitted).map((r) => r.id),
    limits,
    byteTotals: bytes,
    sourceArtifacts: artifacts,
    selectionSha256: sha256(stableJson(selection)),
    categoryRolesSha256: sha256(stableJson(roles)),
    digestPolicy: {
      inputArtifacts: 'sha256 of exact input bytes',
      selection: 'sha256 of stableJson(selection)',
      categoryRoles: 'sha256 of stableJson(parsed role table)',
    },
    evidencePolicy: {
      measured: [
        'sha256',
        'bytes',
        'triangles',
        'textureSize',
        'pbr',
        'bounds',
        'origin',
        'imageDimensions',
      ],
      attested: ['front +Z', 'source scale basis', 'appearance not independently verified'],
      ...(bulkIds.size
        ? {
            bulkProfile: {
              profile,
              policySha256: policySha256!,
              records: bulkIds.size,
              attested: BULK_ATTESTED,
            },
          }
        : {}),
      nearDuplicateImagesDetected: false,
      scaleRemediation:
        'A should scale uniformly; regenerate rather than stretch when proportions differ by more than 10%. Importer never rescales geometry.',
    },
    records: results,
  };
}

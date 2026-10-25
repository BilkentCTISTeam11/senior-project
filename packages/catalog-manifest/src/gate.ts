import { derivePublicName, hasBrandToken } from './names';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { z } from 'zod';
import {
  ManifestSchema,
  SelectionSchema,
  CategoryRolesSchema,
  type AssetFacts,
  type CatalogRecord,
  type CatalogManifest,
  type CategoryRoles,
  type Dimensions,
  type Selection,
} from './schema';
import { byteCompare, planIdentity, sha256, stableJson } from './identity';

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
const dimsMatch = (a: Dimensions, b: Dimensions, limits: Limits) =>
  (['width', 'depth', 'height'] as const).every((axis) => withinScale(a[axis], b[axis], limits));

/** Informational, non-blocking report entries. */
export type ReportInformation =
  | NonNullable<CatalogRecord['information']>[number]
  | { code: 'scale_basis_declared_only'; axes: ('width' | 'depth' | 'height')[] };

export function evaluateGate(
  input: CatalogManifest[],
  inputSelection: Selection,
  inputLimits: Limits,
  inputRoles: CategoryRoles,
  canonicalLeaves: readonly string[],
  handoffSha256: string,
) {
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
      if (record.selectedSeed !== selected.has(id)) fail('selection_mismatch');
      if (record.facts !== 'inspected') fail('facts_missing');
      for (const error of record.errors ?? []) fail(`inspection_${error.error}`);
      if (record.status !== 'ok') fail(`status_${record.status}`);
      const mapping = Object.hasOwn(roles, record.categorySlug)
        ? roles[record.categorySlug]
        : undefined;
      if (!leaves.has(record.categorySlug)) fail('category_not_canonical_leaf');
      if (!mapping) fail('category_role_missing');
      if (record.role !== 'object' || mapping?.role !== 'object') fail('role_unsupported');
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
        if (record.source === 'renoda-fixture' && record.scaleBasis.kind !== 'generator_params')
          fail('scale_basis_invalid');
        if (record.source === 'renoda-sam3d' && record.scaleBasis.kind !== 'approved_nominal')
          fail('scale_basis_invalid');
        if (record.dimensions && !dimsMatch(record.dimensions, record.scaleBasis.values, limits))
          fail('scale_basis_mismatch');
      }
      const provenance = record.modelProvenance;
      if (!provenance) fail('model_provenance_missing');
      if (!provenance?.appearance || !handoffHashes.has(provenance.appearance.artifactSha256))
        fail('appearance_attestation_missing');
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
        provenance.generator?.endpoint !== 'fal-ai/sam-3/3d-objects'
      )
        fail('model_generator_missing');
      const originRule = mapping?.originRules[record.mount]?.[record.source];
      if (!originRule) fail('origin_rule_missing');
      const inspectAsset = (asset: AssetFacts | undefined, role: 'primary' | 'mobile') => {
        if (!asset) {
          fail(`${role}_missing`);
          return;
        }
        if (!safeRelativePath(asset.path)) fail('unsafe_path');
        addBytes(role, asset.sha256, asset.bytes);
        if (asset.bytes > limits.maxFileBytes) fail(`${role}_bytes`);
        if (!asset.triangles) fail(`${role}_no_geometry`);
        if (
          asset.triangles > (role === 'primary' ? limits.maxTriangles : limits.mobileMaxTriangles)
        )
          fail(`${role}_triangles`);
        if (asset.unreadableTexture) fail('unreadable_texture');
        if (
          asset.maxTexturePx >
          (role === 'primary' ? limits.maxTexturePx : limits.mobileMaxTexturePx)
        )
          fail(`${role}_texture`);
        if (
          !asset.pbr.everyPrimitiveHasMaterial ||
          asset.pbr.unlit ||
          !asset.pbr.materialCount ||
          !asset.pbr.primitiveCount
        )
          fail(`${role}_pbr_missing`);
        if (
          !asset.front ||
          asset.front.value !== '+Z' ||
          !handoffHashes.has(asset.front.artifactSha256)
        )
          fail('front_attestation_missing');
        const size = boundsSize(asset);
        if (record.dimensions && !dimsMatch(size, record.dimensions, limits))
          fail(`${role}_dimensions_mismatch`);
        if (record.scaleBasis && !dimsMatch(size, record.scaleBasis.values, limits))
          fail(`${role}_scale_mismatch`);
        if (originRule) {
          const [x, y, z] = asset.bounds.min;
          const [xx, yy, zz] = asset.bounds.max;
          const zero = (n: number) => Math.abs(n) <= limits.originEpsilonM;
          const valid =
            originRule === 'bottom-centre'
              ? zero((x + xx) / 2) && zero(y) && zero((z + zz) / 2)
              : originRule === 'back-centre'
                ? zero((x + xx) / 2) && zero((y + yy) / 2) && zero(z)
                : originRule === 'back-bottom'
                  ? zero((x + xx) / 2) && zero(y) && zero(z)
                  : zero((x + xx) / 2) && zero(y) && zero((z + zz) / 2);
          if (!valid) fail(`${role}_origin`);
        }
      };
      inspectAsset(record.primary, 'primary');
      const mobile = record.mobile;
      if (mobile && 'derivation' in mobile) {
        mobileDerivationPending++;
        if (record.source !== 'renoda-fixture' && record.source !== 'renoda-sam3d')
          fail('mobile_derivation_not_allowed');
      } else inspectAsset(mobile, 'mobile');
      if (
        record.primary &&
        mobile &&
        !('derivation' in mobile) &&
        !dimsMatch(boundsSize(mobile), boundsSize(record.primary), limits)
      )
        fail('mobile_bounds_mismatch');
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
            : (record.scaleBasis?.kind ?? 'missing'),
        identity: planIdentity(record),
      });
    }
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
      nearDuplicateImagesDetected: false,
      scaleRemediation:
        'A should scale uniformly; regenerate rather than stretch when proportions differ by more than 10%. Importer never rescales geometry.',
    },
    records: results,
  };
}

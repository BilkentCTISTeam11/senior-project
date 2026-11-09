/**
 * CV2-16d1 (spec section 2.1): the `renoda-fixture` opening loader. Turns the pinned openings file plus the (regenerated) GLBs
 * and renders into a delta manifest, selection, scale evidence, freeze report and descriptors. Modelled on `convertFixtures`
 * (`descriptors.ts`) for openings only (CV2-16g1a: the 15 G1a doors), and reusable: the later G1/G2 waves feed the same function a different openings file
 * and expectation set.
 *
 * What it enforces, in order:
 *  1. sha256(openings bytes) equals the pinned `OPENING_FIXTURE_SOURCES_SHA256` (`opening_sources_pin_mismatch`), strict parse;
 *  2. `validateOpeningFixtureRows(rows)` (`opening_fixture_selection_mismatch`) - the shared check, not a copy;
 *  3. kind -> category through `OPENING_KIND_CATEGORY`; the role row must be `opening` with `renoda-fixture:
 *     opening-bottom-centre` (`fixture_opening_role_mismatch`);
 *  4. every number about the model comes from the measured GLB (bounds, material names), never from `declaredDimensions`.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  byteCompare,
  createSelection,
  DEFAULT_LIMITS,
  evaluateGate,
  ManifestSchema,
  OPENING_KIND_CATEGORY,
  OPENING_ORIGIN_RULE,
  type OpeningFixtureExpectation,
  type TextileFixtureExpectation,
  OpeningFreezeReportSchema,
  openingReceiptSha256,
  OpeningReceiptsSchema,
  type OpeningFreezeReport,
  type OpeningReceipt,
  parseStrictJson,
  ScaleEvidenceInputSchema,
  sha256,
  stableJson,
  type CatalogManifest,
  type CategoryRoles,
} from '@keyif/catalog-manifest';
import {
  openingMobileGlassMismatch,
  openingSetOf,
  type OpeningSetName,
} from '@keyif/catalog-manifest/opening-sets';
import { computeHeightMap, readGlb } from '../glb.js';
import { Descriptor, type InspectionDescriptor } from './descriptor.js';
import { assertSafeMetadata, FileToken } from './descriptor-input.js';
import {
  fixtureProvenance,
  RENDER_LICENCE,
  type HandoffAttestations,
} from './descriptor-provenance.js';
import { inspectImageBuffer, inspectModelBuffer } from './inspect-core.js';
import {
  buildOpeningRecord,
  buildTextileRecord,
  measuredOpeningFacts,
  measuredOuterSize,
} from './opening-record.js';
import { buildOpeningMobileGlb } from './opening-mobile.js';

/** Rows of the openings file: the manifest-row shape of `convertFixtures` plus `nominal`, `operation` and `originalKind`. */
export const OpeningSourceRow = z
  .object({
    name: FileToken,
    kind: z.string(),
    category: z.string(),
    params: z.record(z.string(), z.json()),
    mount: z.enum(['floor', 'wall', 'ceiling', 'surface', 'opening']),
    originalMount: z.string().optional(),
    originalKind: z.string().optional(),
    operation: z.string().optional(),
    nominal: z.strictObject({ width: z.number(), height: z.number() }).optional(),
    declaredDimensions: z
      .strictObject({ width: z.number(), height: z.number(), depth: z.number() })
      .optional(),
    licence: z.string(),
    directory: z.string().optional(),
  })
  .passthrough();

export interface OpeningLoaderInput {
  openingsBytes: Uint8Array;
  /** Fixed primary GLBs by model name. */
  glbs: ReadonlyMap<string, Buffer>;
  /** Frozen mobile derivatives by model name; a model without one gets a derivative built (and measured) here. */
  mobileGlbs?: ReadonlyMap<string, Buffer>;
  images: ReadonlyMap<string, { studio: Buffer; room: Buffer }>;
  /** The `fix_openings.py` receipts file (`OpeningReceiptsSchema`). */
  receiptsBytes: Uint8Array;
  handoff: HandoffAttestations;
  roles: CategoryRoles;
  leaves: readonly string[];
  revision: string;
  /** Default: the set's pinned `sourcesSha256`; the freeze commit re-pins both together. */
  expectedOpeningsSha256?: string;
  /** CV2-16g3a: the registered set (`OPENING_SETS`); default `g1a`. A `textile` set (g3a) builds records without an opening block. */
  set?: OpeningSetName;
}
export interface OpeningLoaderOutput {
  manifest: CatalogManifest;
  descriptors: InspectionDescriptor[];
  selection: ReturnType<typeof createSelection>;
  evidenceContent: string;
  freezeReport: OpeningFreezeReport;
  /** The exact bytes to write (and later pin). */
  files: {
    manifest: string;
    selection: string;
    evidence: string;
    freezeReport: string;
  };
  /** Every object of the 32: sha256 -> bytes. */
  objects: Map<string, Buffer>;
  admissible: boolean;
}

const pathOf = (name: string, ext: string) => `openings/${name}${ext}`;
const sniff = (bytes: Buffer): 'jpeg' | 'png' | 'webp' | null =>
  bytes[0] === 0xff && bytes[1] === 0xd8
    ? 'jpeg'
    : bytes.subarray(1, 4).toString('latin1') === 'PNG'
      ? 'png'
      : bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
          bytes.subarray(8, 12).toString('latin1') === 'WEBP'
        ? 'webp'
        : null;

export async function convertOpeningFixtures(
  input: OpeningLoaderInput,
): Promise<OpeningLoaderOutput> {
  const set = openingSetOf(input.set);
  // 1. pin + strict parse.
  if (sha256(input.openingsBytes) !== (input.expectedOpeningsSha256 ?? set.sourcesSha256))
    throw new Error('opening_sources_pin_mismatch');
  const rows = z
    .array(OpeningSourceRow)
    .parse(parseStrictJson(Buffer.from(input.openingsBytes).toString('utf8')))
    .sort((a, b) => byteCompare(a.name, b.name));
  // 2. the shared selection check, first.
  set.validateRows(rows);
  const receipts = OpeningReceiptsSchema.parse(
    JSON.parse(Buffer.from(input.receiptsBytes).toString('utf8')),
  );
  const receiptByAsset = new Map<string, OpeningReceipt>(
    receipts.receipts.map((r) => [r.assetId, r]),
  );
  if (receiptByAsset.size !== receipts.receipts.length)
    throw new Error('opening_receipt_duplicate');
  for (const { receiptSha256, ...body } of receipts.receipts)
    if (receiptSha256 !== openingReceiptSha256(body)) throw new Error('opening_receipt_mismatch');

  // 3. kind -> category and the role row.
  const normalized = rows.map((row) => {
    assertSafeMetadata(row.params);
    const category = Object.hasOwn(OPENING_KIND_CATEGORY, row.kind)
      ? OPENING_KIND_CATEGORY[row.kind]
      : undefined;
    const rule = category ? input.roles[category] : undefined;
    // CV2-16g3a: a textile row (curtain) has its own branch; it must never take the door/window one below.
    if (set.kind === 'textile') {
      if (
        !category ||
        category !== row.category ||
        category !== set.category ||
        row.mount !== 'wall' ||
        rule?.role !== 'opening' ||
        !rule.mounts.includes('wall')
      )
        throw new Error('fixture_textile_role_mismatch');
      return {
        row,
        category,
        expected: set.fixtureSet[row.name]! as
          OpeningFixtureExpectation | TextileFixtureExpectation,
      };
    }
    if (
      !category ||
      category !== row.category ||
      row.mount !== 'wall' ||
      row.originalMount !== 'opening' ||
      rule?.role !== 'opening' ||
      rule.originRules.wall?.['renoda-fixture'] !== OPENING_ORIGIN_RULE
    )
      throw new Error('fixture_opening_role_mismatch');
    return {
      row,
      category,
      expected: set.fixtureSet[row.name]! as OpeningFixtureExpectation | TextileFixtureExpectation,
    };
  });
  const names = normalized.map((n) => n.row.name);
  for (const map of [input.glbs, input.images, receiptByAsset] as ReadonlyMap<string, unknown>[])
    if (map.size !== names.length || names.some((n) => !map.has(n)))
      throw new Error('opening_input_set_mismatch');

  // 4. measure everything from the bytes.
  const objects = new Map<string, Buffer>();
  const keep = (bytes: Buffer) => {
    const sha = sha256(bytes);
    objects.set(sha, bytes);
    return sha;
  };
  const measured: ReturnType<typeof measuredOpeningFacts>[] = [];
  const stage: OpeningFreezeReport['stage'] = {};
  const imageFormats: Record<string, string> = {};
  const evidenceRecords: z.infer<typeof ScaleEvidenceInputSchema>['records'] = [];
  const staged = [];
  for (const { row, category, expected } of normalized) {
    const glb = input.glbs.get(row.name)!;
    const receipt = receiptByAsset.get(row.name)!;
    if (receipt.outputGlbSha256 !== sha256(glb)) throw new Error('opening_receipt_mismatch');
    const { front, modelProvenance } = fixtureProvenance(input.handoff, row.licence);
    // CV2-16g1b: a set with a node contract (g1b) also measures the glTF nodes (real names, identity, world bounds) of both GLBs.
    const nodes = set.kind === 'opening' && set.nodeContract === true;
    const primary = {
      ...(await inspectModelBuffer(glb, pathOf(row.name, '.glb'), { names: true, nodes })),
      front,
    };
    keep(glb);
    // CV2-16g2a: the g2a set merges the glass panes and drops the spacer in the derivative (`opening-mobile.ts`); g1a and g3a use the generic one.
    const mobileBytes =
      input.mobileGlbs?.get(row.name) ??
      (await buildOpeningMobileGlb(glb, set.mobileGlass, {
        perNode: set.mobileGlassPerNode === true,
      }));
    const mobile = {
      ...(await inspectModelBuffer(mobileBytes, pathOf(row.name, '.mobile.glb'), {
        names: true,
        nodes,
      })),
      front,
    };
    // The mobile derivative must keep the primary's glass: identical names and glass count (g1a, g3a), or the merged panes of a glass
    // material without the spacer (g2a, `openingMobileGlassMismatch`).
    if (
      openingMobileGlassMismatch(set.mobileGlass, primary, mobile, set.mobileGlassPerNode === true)
    )
      throw new Error('opening_mobile_glass_mismatch');
    keep(mobileBytes);
    const images = [] as Awaited<ReturnType<typeof inspectImageBuffer>>[];
    for (const [role, bytes] of [
      ['studio_render', input.images.get(row.name)!.studio],
      ['room_render', input.images.get(row.name)!.room],
    ] as const) {
      const facts = await inspectImageBuffer(bytes, pathOf(row.name, `-${role}`), role);
      if (facts.format !== sniff(bytes)) throw new Error('image_format_unsupported');
      imageFormats[facts.sha256] = facts.format;
      keep(bytes);
      images.push(facts);
    }
    const outer = measuredOuterSize(primary.bounds);
    stage[row.name] = {
      heightMap: computeHeightMap(await readGlb(glb)),
      mobile: { sha256: mobile.sha256, bytes: mobile.bytes },
    };
    if (set.kind === 'textile' && primary.glassPrimitiveCount !== 0)
      throw new Error('textile_glass_name');
    measured.push(measuredOpeningFacts(row.name, primary.bounds));
    evidenceRecords.push({
      source: 'renoda-fixture',
      modelId: row.name,
      values: outer,
      params: row.params,
      ...(row.declaredDimensions ? { declaredDimensions: row.declaredDimensions } : {}),
    });
    staged.push({
      row,
      category,
      expected,
      primary,
      mobile,
      images,
      modelProvenance,
      receipt,
    });
  }
  const evidence = ScaleEvidenceInputSchema.parse({
    schemaVersion: 1,
    kind: 'generator_params',
    provenance:
      set.kind === 'textile'
        ? 'gen_textile.py measured bounds of the generated GLBs (outer size on all axes); the receipts bind each file'
        : 'fix_openings.py measured bounds of the regenerated GLBs (outer size on all axes); the receipts bind each file',
    records: evidenceRecords,
  });
  const evidenceContent = stableJson(evidence);
  const evidenceSha = sha256(evidenceContent);

  const records = staged.map((s) => {
    const common = {
      modelId: s.row.name,
      familyKey: `renoda-fixture:family:${createHash('sha256').update(s.row.name).digest('hex').slice(0, 32)}`,
      fixtureKind: s.row.kind,
      role: 'opening' as const,
      primary: s.primary,
      mobile: s.mobile,
      images: s.images.map((image) => {
        const { format: _format, ...facts } = image;
        void _format;
        return { ...facts, licence: RENDER_LICENCE };
      }),
      modelProvenance: s.modelProvenance,
      scaleEvidenceSha256: evidenceSha,
      receipt: {
        path: `out-16${set.name}/${s.row.name}/receipt.json`,
        sha256: s.receipt.receiptSha256,
        note: `${set.kind === 'textile' ? 'gen_textile.py' : 'fix_openings.py'} transform: ${s.receipt.transform}`,
      },
    };
    return set.kind === 'textile'
      ? buildTextileRecord({
          ...common,
          expected: s.expected as TextileFixtureExpectation,
          nameTr: set.nameTr(s.row.name),
        })
      : buildOpeningRecord({
          ...common,
          expected: s.expected as OpeningFixtureExpectation,
          nameTr: set.nameTr(s.row.name),
        });
  });
  // CV2-16g2a: a set may pin the measured outer size of its models (g2a, section 8.1); the verifier applies the same check to the frozen record.
  if (set.kind === 'opening' && set.recordCheck)
    for (const record of records) {
      const violation = set.recordCheck(record.modelId, record);
      if (violation) throw new Error(violation);
    }
  const sourceArtifacts = [
    {
      path: set.sourcesFile,
      sha256: sha256(input.openingsBytes),
      kind: 'source_list' as const,
    },
    { path: 'CV2-03-assets-handoff.md', sha256: input.handoff.sha256, kind: 'handoff' as const },
    {
      path: 'openings-scale-evidence.json',
      sha256: evidenceSha,
      kind: 'generator_params' as const,
    },
    {
      path: 'fix-openings-receipts.json',
      sha256: sha256(input.receiptsBytes),
      kind: 'source_list' as const,
    },
  ];
  const manifest = ManifestSchema.parse({
    schemaVersion: 1,
    sourceSet: 'renoda-fixture',
    revision: input.revision,
    sourceArtifacts: [...sourceArtifacts].sort((a, b) => byteCompare(a.path, b.path)),
    records: [...records].sort((a, b) => byteCompare(a.modelId, b.modelId)),
  });
  const selection = createSelection(
    [manifest],
    input.revision,
    manifest.sourceArtifacts.filter((a) => a.kind === 'source_list' || a.kind === 'taxonomy'),
  );
  const gate = evaluateGate(
    [manifest],
    selection,
    DEFAULT_LIMITS,
    input.roles,
    input.leaves,
    input.handoff.sha256,
  );
  const uploadBytes = manifest.records.reduce(
    (sum, r) =>
      sum +
      r.primary!.bytes +
      (r.mobile as { bytes: number }).bytes +
      r.images.reduce((n, i) => n + i.bytes, 0),
    0,
  );
  const freezeReport = OpeningFreezeReportSchema.parse({
    schemaVersion: 1,
    gate,
    imageFormats,
    stage,
    measured: measured.sort((a, b) => byteCompare(a.modelId, b.modelId)),
    uploadBytes,
  });
  const descriptors = staged.map((s) =>
    Descriptor.parse({
      source: 'renoda-fixture',
      modelId: s.row.name,
      status: 'ok',
      metadata: {
        mount: 'wall',
        dimensions: measuredOuterSize(s.primary.bounds),
        sourceMetadata: {
          mount: set.kind === 'textile' ? 'wall' : 'opening',
          fixtureKind: s.row.kind,
        },
        modelProvenance: s.modelProvenance,
      },
      primary: { path: pathOf(s.row.name, '.glb'), front: s.primary.front },
      mobile: { path: pathOf(s.row.name, '.mobile.glb'), front: s.mobile.front },
      images: s.images.map((image) => ({
        path: image.path,
        role: image.role,
        licence: RENDER_LICENCE,
      })),
    }),
  );
  return {
    manifest,
    descriptors,
    selection,
    evidenceContent,
    freezeReport,
    files: {
      manifest: stableJson([manifest]),
      selection: stableJson(selection),
      evidence: evidenceContent,
      freezeReport: stableJson(freezeReport),
    },
    objects,
    admissible: gate.seedAdmissible,
  };
}

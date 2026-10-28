/**
 * CV2-05a5: strict contract for A's final manifest (`keyif.a09-final/1`) and its bound outputs.
 * Pure: callers supply bytes; nothing here reads files. Structural problems throw a code; A's
 * per-record numbers are kept as expectations for B's own measurement.
 */
import { z } from 'zod';
import { safeRelativePath } from './gate';
import { byteCompare, sha256, stableJson } from './identity';
import { parseStrictJson } from './strict-json';
import {
  FRONT_SCREEN_BASIS,
  HashSchema,
  LicenceSchema,
  ScaleEvidenceInputSchema,
  SourceSchema,
  type Source,
} from './schema';

export const A09_SCHEMA = 'keyif.a09-final/1';
export const A09_MEASURED_BASIS_NOTE =
  'owner-approved 2026-10-26: product dimensions = final model measured size';
/** Fixed allowlist of A's declared input roots (C8); `output` is the bound final directory. */
export const A09_ROOTS = ['catalog', 'abo', 'fixtures', 'sam'] as const;
export type A09Root = (typeof A09_ROOTS)[number];
export const A09_OUTPUT_ROOT = 'output';
/** CV2-05f §2.2: the only reviewer string numeric evidence may carry (12 hex of the S1f receipt). */
export const NUMERIC_GATE_REVIEWER_PATTERN = /^numeric-gate:cv2-05f-front-features-[0-9a-f]{12}$/;
/** Every file A's builder writes; COMPLETED.json must bind exactly this set. */
export const A09_FINAL_FILES = [
  'A-09-final-manifest-report.md',
  'INPUTS.json',
  'SUMMARY.json',
  'final-manifest-v1.jsonl',
  'fixture-approved-nominal.json',
  'sam-approved-nominal.json',
] as const;
export type A09FinalFile = (typeof A09_FINAL_FILES)[number];
const SOURCE_ORDER = ['abo', 'renoda-fixture', 'renoda-sam3d'] as const;
const FIXTURE_INPUT_KINDS = ['fixtures_base', 'fixtures_fix', 'fixtures_fix2'] as const;

const Token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/);
const Code = z.string().regex(/^[a-z][a-z0-9_]{0,79}$/);
const Count = z.number().int().nonnegative().safe();
/** S9: ASCII allowlist `[A-Za-z0-9._/-]` plus the shared relative-path screen. */
export const A09_PATH_PATTERN = /^[A-Za-z0-9._/-]+$/;
const PathSchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(A09_PATH_PATTERN, 'unsafe_path')
  .refine(safeRelativePath, 'unsafe_path');
/** Structural bound on any array (memory); output-size caps block the record in the adapter (S8). */
const MAX_ITEMS = 10_000;
const list = <T extends z.ZodType>(item: T) => z.array(item).max(MAX_ITEMS);
const RootSchema = z.enum(A09_ROOTS);
export const A09RefSchema = z.strictObject({
  root: RootSchema,
  path: PathSchema,
  sha256: HashSchema,
});
export type A09Ref = z.infer<typeof A09RefSchema>;
const Vector = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const AxesSchema = z.strictObject({
  width: z.number().finite(),
  depth: z.number().finite(),
  height: z.number().finite(),
});
const AssetSchema = A09RefSchema.extend({
  bytes: Count,
  triangles: Count,
  maxTexturePx: Count,
  bounds: z.strictObject({ min: Vector, max: Vector }),
});
const ImageSchema = A09RefSchema.extend({
  bytes: Count,
  width: Count,
  height: Count,
  role: z.enum(['catalogue_photo', 'source_photo', 'studio_render', 'room_render']),
  licence: LicenceSchema,
  author: z.string(),
  sourceUrl: z.string(),
  changes: z.string(),
});
const ArtifactRefSchema = z.strictObject({
  root: z.enum([...A09_ROOTS, A09_OUTPUT_ROOT]),
  path: PathSchema,
  sha256: HashSchema,
  bytes: Count.optional(),
  kind: Code,
});
const CrosswalkSchema = z.strictObject({
  aPaths: z.array(z.string()),
  bFiles: z.array(z.string()),
  bRehearsalFailure: z.boolean(),
  bPhotos: z.array(
    z.strictObject({ file: z.string(), sha256: HashSchema, width: Count, height: Count }),
  ),
  bDistinctEligible: Count,
  samePhotoList: z.boolean(),
});
export const A09RecordSchema = z
  .strictObject({
    schema: z.literal(A09_SCHEMA),
    sourceId: Token,
    source: SourceSchema,
    modelId: Token,
    upstreamItemId: z.string().min(1).nullable(),
    familyKey: z.string().min(1).nullable(),
    status: z.enum(['accepted', 'quarantined', 'rejected']),
    reasons: list(Code),
    flags: list(z.strictObject({ code: Code, detail: z.json() })),
    selectedSeed: z.boolean(),
    categorySlug: z.string().min(1).nullable(),
    mount: z.enum(['floor', 'wall', 'ceiling', 'surface']).nullable(),
    role: z.literal('object'),
    originPolicy: z.literal('editor_bbox_bottom_center'),
    primary: AssetSchema.nullable(),
    mobile: AssetSchema.nullable(),
    mobileMissingReason: z
      .enum(['BOUNDS_DRIFT', 'MOBILE_DERIVATIVE_FAILED', 'NOT_PRODUCED'])
      .nullable(),
    images: list(ImageSchema),
    dimensions: AxesSchema.nullable(),
    scaleBasis: z
      .discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('source_model_extent'),
          values: AxesSchema,
          evidenceSha256: HashSchema,
        }),
        z.strictObject({
          kind: z.literal('approved_nominal'),
          values: AxesSchema,
          evidenceSha256: HashSchema,
          basisNote: z.literal(A09_MEASURED_BASIS_NOTE),
        }),
      ])
      .nullable(),
    licence: LicenceSchema.nullable(),
    modifications: list(z.strictObject({ kind: Code, receipt: A09RefSchema, note: z.string() })),
    receipts: z.strictObject({
      a01: A09RefSchema.nullable(),
      a03: list(A09RefSchema),
      a04: A09RefSchema.nullable(),
      a06: A09RefSchema.nullable(),
    }),
    visual: z.strictObject({
      state: z.enum(['not_checked', 'pass', 'fail']),
      ledger: A09RefSchema.nullable(),
    }),
    attestations: z.strictObject({
      front: z
        .strictObject({
          value: z.literal('+Z'),
          evidenceSha256: HashSchema,
          sourceSha256: HashSchema,
          finalPrimarySha256: HashSchema,
          lineageSha256: HashSchema,
          /** CV2-05f1b: both or neither; see `superRefine`. Absent in A's own records. */
          basis: z.literal(FRONT_SCREEN_BASIS).optional(),
          reviewer: z.string().max(256).optional(),
        })
        .optional(),
      appearance: z
        .strictObject({
          value: z.literal('pass'),
          evidenceSha256: HashSchema,
          primarySha256: HashSchema,
        })
        .optional(),
    }),
    sourceArtifacts: list(ArtifactRefSchema),
    distinctEligibleImages: Count,
    referenceDimensions: z
      .strictObject({
        a02Target: z.json().optional(),
        generatorParams: z.record(z.string(), z.json()).optional(),
      })
      .optional(),
    photoProvenance: z
      .strictObject({
        sourceUrl: z.string().nullable(),
        licence: z.string().nullable(),
        author: z.string().nullable(),
        changes: z.string(),
        paintedInputRetained: z.literal(false),
      })
      .optional(),
    generator: z
      .strictObject({
        endpoint: z.string(),
        metaLicenceUrl: z.string().nullable(),
        falTermsUrl: z.string().nullable(),
      })
      .optional(),
    photoCrosswalk: CrosswalkSchema.optional(),
  })
  .superRefine((r, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    const expectedId =
      r.source === 'abo'
        ? `abo-${r.modelId}`
        : r.source === 'renoda-fixture'
          ? `fixture-${r.modelId}`
          : r.modelId;
    if (r.sourceId !== expectedId) issue('a09_source_identity_mismatch');
    const passed = r.flags.length ? 'gates_passed_with_flags' : 'gates_passed';
    if (r.status === 'accepted' && (r.reasons.length !== 1 || r.reasons[0] !== passed))
      issue('a09_accepted_reasons_invalid');
    if (
      r.status !== 'accepted' &&
      (!r.reasons.length || r.reasons.some((x) => x.startsWith('gates_passed')))
    )
      issue('a09_reasons_invalid');
    if (
      r.status === 'rejected' &&
      (r.selectedSeed || !r.reasons.includes('owner_drop_visual_hold'))
    )
      issue('a09_rejected_invalid');
    if (r.mobile && r.mobileMissingReason !== null) issue('a09_mobile_reason_invalid');
    // CV2-05f1b: numeric front evidence names its basis and a numeric-gate reviewer, and nothing
    // else may ever carry the `numeric-gate:` reviewer (so no human-looking reviewer can appear).
    const front = r.attestations.front;
    if (
      front &&
      ((front.basis === undefined) !== (front.reviewer === undefined) ||
        (front.reviewer !== undefined && !NUMERIC_GATE_REVIEWER_PATTERN.test(front.reviewer)))
    )
      issue('a09_front_basis_invalid');
  });
export type A09Record = z.infer<typeof A09RecordSchema>;

const IdList = z.array(Token);
const SummarySchema = z.strictObject({
  schema: z.literal(A09_SCHEMA),
  records: Count,
  expectedVisualNotCheckedBaseline: Count,
  observedA08aVisualNotChecked: Count.nullable(),
  declaredRoots: z.array(z.string()),
  sources: z.record(z.string(), Count),
  statuses: z.record(z.string(), Count),
  sourceStatusCounts: z.record(z.string(), z.record(z.string(), Count)),
  quarantinesAndRejections: z.record(z.string(), IdList),
  flags: z.record(z.string(), IdList),
  categoryConflictIds: IdList,
  selectionDiff: z.strictObject({ aOnly: IdList, bOnly: IdList }),
  bPhotoFailureListCount: Count,
  bPhotoFailuresAbsentFromUniverse: IdList,
  photoCrosswalk: z.array(
    CrosswalkSchema.extend({ sourceId: Token, distinctEligible: Count }).strict(),
  ),
  information: z.strictObject({
    ownerApprovedMeasuredScaleBasis: z.strictObject({
      basisNote: z.literal(A09_MEASURED_BASIS_NOTE),
      sources: z.strictObject({ 'renoda-sam3d': IdList, 'renoda-fixture': IdList }),
    }),
  }),
  inputHashes: z.array(ArtifactRefSchema),
  importReady: z.literal(false),
  manifestSha256: HashSchema,
});
export type A09Summary = z.infer<typeof SummarySchema>;
const CompletedSchema = z.strictObject({
  schema: z.literal(A09_SCHEMA),
  files: z.record(z.string(), HashSchema),
});
const InputsSchema = z.strictObject({
  schema: z.literal('keyif.a09-input-pins/1'),
  artifacts: z.array(ArtifactRefSchema),
});
export type A09InputArtifact = z.infer<typeof InputsSchema>['artifacts'][number];

export interface A09FinalBundle {
  completed: Uint8Array;
  /** Reviewed literal digest of COMPLETED.json (S1), never computed here. */
  completedSha256: string;
  files: Readonly<Record<A09FinalFile, Uint8Array>>;
  /** Reviewed literal digest of `final-manifest-v1.jsonl` (A's HASHES.txt), never computed here. */
  manifestSha256: string;
}
export interface ParsedA09Final {
  records: A09Record[];
  summary: A09Summary;
  inputs: A09InputArtifact[];
  /** modelId → A's approved nominal values per export (C1: compared, never trusted alone). */
  nominal: Record<'renoda-fixture' | 'renoda-sam3d', Map<string, z.infer<typeof AxesSchema>>>;
  hashes: { completed: string; files: Record<A09FinalFile, string> };
}

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8');
/** Duplicate keys, invalid JSON and excessive nesting are structural errors (S5, S8). */
const json = (bytes: Uint8Array): unknown => parseStrictJson(text(bytes));
function check(ok: boolean, code: string): void {
  if (!ok) throw new Error(code);
}
const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
export const a09RefKey = (ref: { root: string; path: string }) => `${ref.root}:${ref.path}`;
/** Null-prototype accumulators: A's codes are data, never property names of Object (S4). */
export const dictionary = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const count = <T>(rows: T[], key: (row: T) => string) => {
  const result = dictionary<number>();
  for (const row of rows) result[key(row)] = (result[key(row)] ?? 0) + 1;
  return result;
};

function parseRecords(bytes: Uint8Array): A09Record[] {
  const records: A09Record[] = [];
  for (const line of text(bytes).split('\n')) {
    if (!line.trim()) continue;
    const value = parseStrictJson(line);
    // Unknown schema versions stop before field validation (C10).
    check(
      !!value && typeof value === 'object' && (value as { schema?: unknown }).schema === A09_SCHEMA,
      'a09_schema_unknown',
    );
    const parsed = A09RecordSchema.safeParse(value);
    if (!parsed.success) {
      const custom = parsed.error.issues.find((i) => /^a09_[a-z_]+$/.test(i.message));
      throw new Error(custom?.message ?? 'a09_record_invalid');
    }
    records.push(parsed.data);
  }
  const ids = records.map((r) => r.sourceId);
  check(new Set(ids).size === ids.length, 'a09_duplicate_source_id');
  check(
    ids.every((id, i) => i === 0 || byteCompare(ids[i - 1]!, id) < 0),
    'a09_record_order',
  );
  const models = records.map((r) => `${r.source}:${r.modelId}`);
  check(new Set(models).size === models.length, 'a09_duplicate_model_id');
  return records;
}

/** Every file reference a record makes, with its expected digest (output-root files excluded). */
export function a09RecordRefs(record: A09Record): (A09Ref & { kind: string })[] {
  const refs: (A09Ref & { kind: string })[] = [];
  const add = (ref: A09Ref | null, kind: string) => {
    if (ref) refs.push({ root: ref.root, path: ref.path, sha256: ref.sha256, kind });
  };
  add(record.primary, 'primary');
  add(record.mobile, 'mobile');
  for (const image of record.images) add(image, 'image');
  add(record.receipts.a01, 'a01_receipt');
  for (const ref of record.receipts.a03) add(ref, 'render_receipt');
  add(record.receipts.a04, 'a04_receipt');
  add(record.receipts.a06, 'final_a01_receipt');
  add(record.visual.ledger, 'visual_ledger');
  for (const mod of record.modifications) add(mod.receipt, 'modification_receipt');
  for (const artifact of record.sourceArtifacts)
    if (artifact.root !== A09_OUTPUT_ROOT)
      add({ root: artifact.root, path: artifact.path, sha256: artifact.sha256 }, artifact.kind);
  return refs;
}

/** All distinct record references; one path pinned to two digests is a structural error. */
export function a09ExpectedRefs(records: A09Record[]): Map<string, A09Ref> {
  const result = new Map<string, A09Ref>();
  for (const record of records)
    for (const ref of a09RecordRefs(record)) {
      const key = a09RefKey(ref);
      const old = result.get(key);
      check(!old || old.sha256 === ref.sha256, 'conflicting_hash_pin');
      result.set(key, { root: ref.root, path: ref.path, sha256: ref.sha256 });
    }
  return new Map([...result].sort(([a], [b]) => byteCompare(a, b)));
}

function checkSummary(summary: A09Summary, records: A09Record[], inputs: A09InputArtifact[]) {
  check(summary.records === records.length, 'a09_summary_records_mismatch');
  check(
    same(summary.declaredRoots, [...A09_ROOTS, A09_OUTPUT_ROOT].sort(byteCompare)),
    'a09_summary_roots_mismatch',
  );
  check(
    same(
      summary.sources,
      count(records, (r) => r.source),
    ),
    'a09_summary_sources_mismatch',
  );
  check(
    same(
      summary.statuses,
      count(records, (r) => r.status),
    ),
    'a09_summary_statuses_mismatch',
  );
  check(
    same(
      summary.sourceStatusCounts,
      Object.fromEntries(
        SOURCE_ORDER.map((source) => [
          source,
          count(
            records.filter((r) => r.source === source),
            (r) => r.status,
          ),
        ]),
      ),
    ),
    'a09_summary_source_statuses_mismatch',
  );
  const reasons = dictionary<string[]>();
  const flags = dictionary<string[]>();
  for (const r of records) {
    if (r.status !== 'accepted')
      for (const code of r.reasons) (reasons[code] ??= []).push(r.sourceId);
    for (const flag of r.flags) (flags[flag.code] ??= []).push(r.sourceId);
  }
  check(same(summary.quarantinesAndRejections, reasons), 'a09_summary_reasons_mismatch');
  check(same(summary.flags, flags), 'a09_summary_flags_mismatch');
  check(
    same(
      summary.categoryConflictIds,
      records
        .filter((r) =>
          r.flags.some((f) => f.code === 'category_review_vs_sparse_metadata_conflict'),
        )
        .map((r) => r.sourceId),
    ),
    'a09_summary_category_conflicts_mismatch',
  );
  // Selection difference: A's own list must agree with its per-record flags.
  const diff = (a: boolean, b: boolean) =>
    records
      .filter((r) =>
        r.flags.some(
          (f) =>
            f.code === 'selection_difference' &&
            same(f.detail, { aSelected: a, bSelected: b }) &&
            r.selectedSeed === a,
        ),
      )
      .map((r) => r.sourceId);
  const universe = new Set(records.map((r) => r.sourceId));
  check(
    same(summary.selectionDiff.aOnly, diff(true, false)) &&
      same(
        summary.selectionDiff.bOnly.filter((id) => universe.has(id)),
        diff(false, true),
      ),
    'a09_summary_selection_mismatch',
  );
  check(
    same(
      summary.photoCrosswalk,
      records
        .filter((r) => r.photoCrosswalk)
        .map((r) => ({
          sourceId: r.sourceId,
          ...r.photoCrosswalk,
          distinctEligible: r.distinctEligibleImages,
        })),
    ),
    'a09_summary_crosswalk_mismatch',
  );
  check(
    same(summary.information.ownerApprovedMeasuredScaleBasis.sources, {
      'renoda-sam3d': records
        .filter((r) => r.source === 'renoda-sam3d' && r.scaleBasis)
        .map((r) => r.sourceId),
      'renoda-fixture': records
        .filter((r) => r.source === 'renoda-fixture' && r.scaleBasis)
        .map((r) => r.sourceId),
    }),
    'a09_summary_scale_information_mismatch',
  );
  check(same(summary.inputHashes, inputs), 'a09_summary_inputs_mismatch');
}

/**
 * Verifies COMPLETED.json binds exactly A's output set with matching digests, the manifest digest
 * equals the reviewed pin, and SUMMARY/INPUTS/scale exports agree with the records.
 */
export function parseA09Final(bundle: A09FinalBundle): ParsedA09Final {
  check(HashSchema.safeParse(bundle.completedSha256).success, 'a09_completed_pin_missing');
  check(sha256(bundle.completed) === bundle.completedSha256, 'a09_completed_pin_mismatch');
  const completed = CompletedSchema.safeParse(json(bundle.completed));
  check(completed.success, 'a09_completed_invalid');
  const bound = completed.data!.files;
  check(
    same(Object.keys(bound).sort(byteCompare), [...A09_FINAL_FILES]),
    'a09_completed_binding_mismatch',
  );
  const files = {} as Record<A09FinalFile, string>;
  for (const name of A09_FINAL_FILES) {
    const bytes = bundle.files[name];
    check(!!bytes, 'a09_completed_binding_mismatch');
    files[name] = sha256(bytes);
    check(files[name] === bound[name], 'hash_mismatch');
  }
  check(HashSchema.safeParse(bundle.manifestSha256).success, 'a09_manifest_pin_missing');
  check(files['final-manifest-v1.jsonl'] === bundle.manifestSha256, 'a09_manifest_pin_mismatch');
  const records = parseRecords(bundle.files['final-manifest-v1.jsonl']);
  const summaryResult = SummarySchema.safeParse(json(bundle.files['SUMMARY.json']));
  check(summaryResult.success, 'a09_summary_invalid');
  const summary = summaryResult.data!;
  check(summary.manifestSha256 === bundle.manifestSha256, 'a09_summary_manifest_mismatch');
  const inputsResult = InputsSchema.safeParse(json(bundle.files['INPUTS.json']));
  check(inputsResult.success, 'a09_inputs_invalid');
  const inputs = inputsResult.data!.artifacts;
  checkSummary(summary, records, inputs);
  const pins = new Map(inputs.map((a) => [a09RefKey(a), a]));
  check(pins.size === inputs.length, 'a09_inputs_invalid');
  // S1: the three fixture manifests are pinned once each and cited by every fixture record.
  const fixturePins = FIXTURE_INPUT_KINDS.map((kind) => {
    const matches = inputs.filter((a) => a.kind === kind);
    check(matches.length === 1 && matches[0]!.root !== A09_OUTPUT_ROOT, 'a09_input_pin_missing');
    return matches[0]!;
  });
  for (const record of records) {
    for (const artifact of record.sourceArtifacts) {
      if (artifact.root === A09_OUTPUT_ROOT) {
        // Output-root references must name a bound file with its bound digest.
        check(
          (A09_FINAL_FILES as readonly string[]).includes(artifact.path) &&
            files[artifact.path as A09FinalFile] === artifact.sha256,
          'hash_mismatch',
        );
        continue;
      }
      const pin = pins.get(a09RefKey(artifact));
      // S1: same root, path, digest and kind (and size when both carry it). A's builder re-labels
      // only the record's own final A-01 receipt as its `approved_nominal` evidence.
      const relabelled =
        artifact.kind === 'approved_nominal' &&
        !!record.receipts.a06 &&
        a09RefKey(record.receipts.a06) === a09RefKey(artifact) &&
        record.receipts.a06.sha256 === artifact.sha256;
      check(
        !!pin &&
          pin.sha256 === artifact.sha256 &&
          (pin.kind === artifact.kind || relabelled) &&
          (pin.bytes === undefined || artifact.bytes === undefined || pin.bytes === artifact.bytes),
        'a09_input_pin_missing',
      );
    }
    if (record.source === 'renoda-fixture')
      for (const pin of fixturePins)
        check(
          record.sourceArtifacts.some(
            (a) =>
              a09RefKey(a) === a09RefKey(pin) && a.sha256 === pin.sha256 && a.kind === pin.kind,
          ),
          'a09_input_pin_missing',
        );
  }
  a09ExpectedRefs(records);
  const nominal = {} as ParsedA09Final['nominal'];
  for (const [source, name] of [
    ['renoda-sam3d', 'sam-approved-nominal.json'],
    ['renoda-fixture', 'fixture-approved-nominal.json'],
  ] as const) {
    const parsed = ScaleEvidenceInputSchema.safeParse(json(bundle.files[name]));
    check(
      parsed.success &&
        parsed.data.kind === 'approved_nominal' &&
        parsed.data.provenance === A09_MEASURED_BASIS_NOTE &&
        parsed.data.records.every((row) => row.source === source),
      'a09_scale_export_invalid',
    );
    const models = new Set(records.filter((r) => r.source === source).map((r) => r.modelId));
    check(
      parsed.data!.records.every((row) => models.has(row.modelId)),
      'a09_scale_export_unknown_model',
    );
    nominal[source] = new Map(parsed.data!.records.map((row) => [row.modelId, row.values]));
  }
  return {
    records,
    summary,
    inputs,
    nominal,
    hashes: { completed: sha256(bundle.completed), files },
  };
}

/** Explicit, fixed alias → inspector-root directory configuration (C8). */
export type A09Aliases = Readonly<Record<A09Root, string>>;
/** Reserved inspector-root prefix for deliberately missing roles; never an alias target. */
export const A09_MISSING_PREFIX = 'a09-missing';
/**
 * S7: inspector-root directories already used by B (CV2-05a runbook: `abo`, `fixtures`, `sam3d`,
 * `control`) and the missing-role prefix; an alias may not equal or nest with any of them.
 */
export const A09_RESERVED_PREFIXES: readonly string[] = Object.freeze([
  'abo',
  'control',
  'fixtures',
  'sam3d',
  A09_MISSING_PREFIX,
]);
const components = (path: string) => path.split('/');
const nestedPath = (a: string[], b: string[]) =>
  a.length <= b.length && a.every((part, i) => part === b[i]);
/** True when `inner` equals `outer` or lies beneath it, by path component. */
export const pathWithin = (inner: string, outer: string) =>
  nestedPath(components(outer), components(inner));
/**
 * Exactly the four allowlisted aliases, each a safe ASCII relative directory; no two may be equal or
 * nested by path component (so `sam` and `sam3d` are distinct, `a/sam` and `a/sam/x` overlap), none
 * may touch a reserved B prefix, and none may equal or lie inside the final directory (which itself
 * may sit inside the `catalog` alias, as A publishes it).
 */
export function validateA09Aliases(
  input: Readonly<Record<string, string>>,
  options: { finalDir?: string } = {},
): A09Aliases {
  check(
    same(Object.keys(input).sort(byteCompare), [...A09_ROOTS].sort(byteCompare)),
    'a09_alias_set_invalid',
  );
  const parts = A09_ROOTS.map((root) => {
    const value = input[root]!;
    check(safeRelativePath(value) && A09_PATH_PATTERN.test(value), 'a09_alias_unsafe');
    return components(value);
  });
  for (const [i, a] of parts.entries()) {
    for (const [j, b] of parts.entries())
      if (i !== j) check(!nestedPath(a, b) && !nestedPath(b, a), 'a09_alias_overlap');
    for (const reserved of A09_RESERVED_PREFIXES.map(components))
      check(!nestedPath(a, reserved) && !nestedPath(reserved, a), 'a09_alias_reserved');
    if (options.finalDir !== undefined)
      check(!nestedPath(components(options.finalDir), a), 'a09_alias_final_dir');
  }
  return Object.freeze(
    Object.fromEntries(A09_ROOTS.map((root) => [root, input[root]!])),
  ) as A09Aliases;
}
/** Inspector-root relative path of an A reference, joined by component (never string prefixes). */
export function a09InspectorPath(
  ref: { root: A09Root; path: string },
  aliases: A09Aliases,
): string {
  const path = `${aliases[ref.root]}/${ref.path}`;
  check(safeRelativePath(path), 'unsafe_path');
  return path;
}

/** Result of the worker CLI's re-hash of every reference: digest, or an error code. */
export type A09Verification = ReadonlyMap<string, { sha256: string } | { error: string }>;
export const A09_SOURCES: readonly Source[] = SOURCE_ORDER;

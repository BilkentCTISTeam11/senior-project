/**
 * Test-only synthetic CV2-05f additions bundle (CV2-05f1b). Every identity, digest and size is invented;
 * nothing is derived from A's or the server's real data. The golden 3-record fixture committed under
 * `src/fixtures/bulk-golden-v1/` is generated from this file (see `bulk.test.ts`).
 */
import type { A09FinalBundle, A09Record } from '../a09-final';
import { A09_SCHEMA, a09RefKey } from '../a09-final';
import type { A09AdditionsInput, BulkReviewedPins } from '../a09-additions';
import { BULK_INPUT_KINDS } from '../a09-additions';
import type { A09AdapterContext } from '../a09-adapter';
import { createAboRegistry, sha256 } from '../identity';
import { FRONT_SCREEN_BASIS, FRONT_SCREEN_RECEIPT_KIND } from '../schema';
import {
  ABO_FAMILIES,
  ABO_MAPPED,
  aboRecord,
  ALIASES,
  bundleFor,
  content,
  context,
  factsFor,
  INPUT_FILES,
  ref,
  R2_IDS,
  ROLES,
  standardRecords,
  verifyAll,
} from './a09-synthetic';

export const BULK_POLICY_BYTES = Buffer.from('{"synthetic":"cv2-05f-policy"}\n');
export const BULK_CANDIDATES_BYTES = Buffer.from('{"synthetic":"candidates-v1"}\n');
export const BULK_POLICY_SHA = sha256(BULK_POLICY_BYTES);
export const BULK_CANDIDATES_SHA = sha256(BULK_CANDIDATES_BYTES);
export const BULK_CHANGES =
  'origin translation (A-04), mobile derivative (A-01) and texture re-encoding only; no manual edits';
/** The 12-hex tail of the numeric-gate reviewer (the S1f tool + calibration receipt, synthetic). */
export const BULK_REVIEWER = `numeric-gate:cv2-05f-front-features-${sha256('synthetic s1f receipt').slice(0, 12)}`;
/** The new numeric-screen reason classes of CV2-05f §2 / §6 05f1b. */
export const NEW_BULK_REASONS = [
  'category_cap_exceeded',
  'file_missing',
  'front_suspect_flipped',
  'images_near_duplicate',
  'mount_default_conflict',
  'mount_geometry_suspect',
  'owner_drop_family',
  'scale_outlier',
] as const;

export const BULK_ABO_ROWS = [
  {
    id: 'B0000000A1',
    item_id: 'B0000000A1',
    slug: 'sehpa',
    name: 'Synthetic Bulk Table A',
    ext: [0.7, 0.5, 0.45],
  },
  {
    id: 'B0000000A2',
    item_id: 'B0000000A2',
    slug: 'sehpa',
    name: 'Synthetic Bulk Table B',
    ext: [0.8, 0.45, 0.5],
  },
  {
    id: 'B0000000A3',
    item_id: 'B0000000A3',
    slug: 'sehpa',
    name: 'Synthetic Bulk Table C',
    ext: [0.6, 0.55, 0.4],
  },
  // A sibling (another colour) of the seeded family `sehpa|synthetic side table`.
  {
    id: 'B0000000A4',
    item_id: 'B0000000A4',
    slug: 'sehpa',
    name: 'Synthetic Side Table Blue',
    ext: [0.5, 0.6, 0.4],
  },
] as const;
export const BULK_FAMILIES: Record<string, string[]> = {
  ...ABO_FAMILIES,
  'sehpa|synthetic side table': ['B000000001', 'B0000000A4'],
  'sehpa|synthetic bulk table a': ['B0000000A1'],
  'sehpa|synthetic bulk table b': ['B0000000A2'],
  'sehpa|synthetic bulk table c': ['B0000000A3'],
};
const FAMILY_OF = (modelId: string) =>
  Object.entries(BULK_FAMILIES).find(([, ids]) => ids.includes(modelId))![0];

const LICENCE = {
  id: 'CC-BY-4.0',
  termsUrl: 'https://creativecommons.org/licenses/by/4.0/',
  author: 'Amazon.com',
  sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
  changes: BULK_CHANGES,
  attribution: 'Amazon.com — CC-BY-4.0',
};
const box = (w: number, h: number, d: number) => ({
  min: [-w / 2, 0, -d / 2] as [number, number, number],
  max: [w / 2, h, d / 2] as [number, number, number],
});
const asset = (path: string, bounds: ReturnType<typeof box>, triangles: number) => ({
  ...ref('catalog', path),
  bytes: content('catalog', path).length,
  triangles,
  maxTexturePx: 1024,
  bounds,
});

export interface BulkRecordOptions {
  status?: A09Record['status'];
  reasons?: string[];
  /** Extra A flags besides the two every bulk record carries. */
  flags?: A09Record['flags'];
  policySha256?: string;
  /** Replaces the family key (raw A key). */
  familyKey?: string;
  /** A's category leaf when it differs from the mapped one (reviewed corrections); default `sehpa`. */
  categorySlug?: string;
  /** glTF extent [x, y, z] when the id is not one of `BULK_ABO_ROWS` (scale tests). */
  ext?: [number, number, number];
  /** Licence change notice of the model and its images (default `BULK_CHANGES`; the importer tests pass the real `BULK_CHANGE_NOTICE`). */
  changes?: string;
  /** Number of catalogue photos (default 2; the importer keeps up to 4). */
  imageCount?: number;
}
/** One bulk record: numeric evidence only (no ledger, no render receipt, no appearance). */
export function bulkRecord(modelId: string, options: BulkRecordOptions = {}): A09Record {
  const licence = { ...LICENCE, changes: options.changes ?? LICENCE.changes };
  const imageCount = options.imageCount ?? 2;
  const row = BULK_ABO_ROWS.find((r) => r.id === modelId);
  const [w, h, d] = options.ext ?? (row!.ext as unknown as [number, number, number]);
  const sourceId = `abo-${modelId}`;
  const base = `cv2-05f/s4-v1/${sourceId}`;
  const a04 = ref('catalog', `cv2-05f/s3-v1/${sourceId}/receipt.json`);
  const a01 = ref('catalog', `cv2-05f/s1-v1/${sourceId}/receipt.json`);
  const a06 = ref('catalog', `${base}/receipt.json`);
  const frontReceipt = ref('catalog', `cv2-05f/s1f-v1/${sourceId}.front-features.json`);
  const primary = asset(`${base}/primary.glb`, box(w, h, d), 1200);
  const mobile = asset(`${base}/mobile.glb`, box(w, h, d), 600);
  const accepted = (options.status ?? 'accepted') === 'accepted';
  const flags: A09Record['flags'] = [
    {
      code: 'numeric_gate_only',
      detail: { profile: 'bulk-abo-1', policySha256: options.policySha256 ?? BULK_POLICY_SHA },
    },
    { code: 'visual_not_checked', detail: null },
    ...(options.flags ?? []),
  ].sort((a, b) => (a.code < b.code ? -1 : 1));
  const record: A09Record = {
    schema: A09_SCHEMA,
    sourceId,
    source: 'abo',
    modelId,
    upstreamItemId: modelId,
    familyKey: (options.familyKey ?? FAMILY_OF(modelId)).normalize('NFC'),
    status: options.status ?? 'accepted',
    reasons: accepted ? ['gates_passed_with_flags'] : (options.reasons ?? ['scale_outlier']),
    flags,
    selectedSeed: false,
    categorySlug: options.categorySlug ?? 'sehpa',
    mount: 'floor',
    role: 'object',
    originPolicy: 'editor_bbox_bottom_center',
    primary,
    mobile,
    mobileMissingReason: null,
    images: Array.from({ length: imageCount }, (_, i) => i + 1).map((n) => ({
      ...ref('abo', `out/img/${modelId}-${n}.jpg`),
      bytes: content('abo', `out/img/${modelId}-${n}.jpg`).length,
      width: 1200,
      height: 1200,
      role: 'catalogue_photo' as const,
      licence,
      author: licence.author,
      sourceUrl: licence.sourceUrl,
      changes: licence.changes,
    })),
    dimensions: { width: w, depth: d, height: h },
    scaleBasis: {
      kind: 'source_model_extent',
      values: { width: w, depth: d, height: h },
      evidenceSha256: sha256(INPUT_FILES.abo_mapped!.bytes),
    },
    licence,
    modifications: [{ kind: 'a04_translation', receipt: a04, note: 'translate to bottom centre' }],
    receipts: { a01, a03: [], a04, a06 },
    visual: { state: 'not_checked', ledger: null },
    attestations: {
      front: {
        value: '+Z',
        evidenceSha256: frontReceipt.sha256,
        sourceSha256: sha256(`${sourceId}:pre-a04`),
        finalPrimarySha256: primary.sha256,
        lineageSha256: a04.sha256,
        basis: FRONT_SCREEN_BASIS,
        reviewer: BULK_REVIEWER,
      },
    },
    sourceArtifacts: [
      { ...a06, kind: 'final_a01_receipt' },
      { ...a04, kind: 'a04_receipt' },
      { ...a01, kind: 'original_a01' },
      { ...frontReceipt, kind: FRONT_SCREEN_RECEIPT_KIND },
    ],
    distinctEligibleImages: imageCount,
  };
  return record;
}
/** The golden 3 records (CV2-05f F16): one accepted, one quarantined with every new reason, one with flags. */
export function goldenRecords(): A09Record[] {
  return [
    bulkRecord('B0000000A1'),
    bulkRecord('B0000000A2', {
      status: 'quarantined',
      reasons: [...NEW_BULK_REASONS],
    }),
    bulkRecord('B0000000A3', {
      flags: [
        { code: 'category_pt_conflict', detail: { pt: 'CHAIR', slug: 'sehpa' } },
        { code: 'front_unscreened', detail: 'no consensus sign for the category' },
      ],
    }),
  ];
}

export const siblingBytes = (modelIds: string[]) =>
  Buffer.from(
    JSON.stringify({
      schema: 'keyif.cv2-05f-sibling-of-seeded/1',
      modelIds: [...modelIds].sort(),
    }) + '\n',
  );
export function pinsFor(
  bundle: A09FinalBundle,
  count: number,
  siblings: Buffer,
  overrides: Partial<BulkReviewedPins> = {},
): BulkReviewedPins {
  return {
    policySha256: BULK_POLICY_SHA,
    candidatesSha256: BULK_CANDIDATES_SHA,
    siblingOfSeededSha256: sha256(siblings),
    additionsManifestSha256: bundle.manifestSha256,
    candidateCount: count,
    selectionR4BulkSha256: null,
    selectionR4FamiliesSha256: null,
    // CV2-05f3-0a: the synthetic role table (`control/roles.json` of the worker CLI tests is `JSON.stringify(ROLES)`).
    bulkRolesSha256: sha256(JSON.stringify(ROLES)),
    ...overrides,
  };
}
/** The three bulk INPUTS pins (added to the additions bundle's INPUTS.json). */
export function bulkInputPins(siblings: Buffer): A09Record['sourceArtifacts'] {
  return [
    ['policy', 'cv2-05f/control-v1/cv2-05f-policy.json', BULK_POLICY_BYTES],
    ['candidates', 'cv2-05f/control-v1/candidates-v1.jsonl', BULK_CANDIDATES_BYTES],
    ['siblingOfSeeded', 'cv2-05f/control-v1/sibling_of_seeded.json', siblings],
  ].map(([kind, path, bytes]) => ({
    root: 'catalog' as const,
    path: path as string,
    sha256: sha256(bytes as Buffer),
    bytes: (bytes as Buffer).length,
    kind: BULK_INPUT_KINDS[kind as keyof typeof BULK_INPUT_KINDS],
  }));
}
export function additionsBundle(
  records: A09Record[],
  siblings: Buffer,
  /** CV2-05f: further INPUTS pins of the additions bundle (e.g. the amended families file, kind `bulk_families`). */
  extraInputs: A09Record['sourceArtifacts'] = [],
): A09FinalBundle {
  return bundleFor(records, [], {
    inputs: (artifacts) => {
      for (const pin of [...bulkInputPins(siblings), ...extraInputs])
        if (!artifacts.some((a) => a09RefKey(a) === a09RefKey(pin))) artifacts.push(pin);
    },
  });
}
export const BULK_ABO_MAPPED = [...ABO_MAPPED, ...BULK_ABO_ROWS];

/**
 * An unselected, blocked base (strict) ABO record whose family is in the registry: it is in the manifests and the gate but belongs neither to the additions
 * nor to the selected r3 records, so it is not part of the r4 families universe (the real base has 4 of them: 216 base ABO records against 212 selected). The attach and bulk-import scenarios add it through `base`.
 */
export function unselectedBaseAboRecord(): A09Record {
  return {
    ...aboRecord('B000000002'),
    status: 'quarantined',
    reasons: ['scale_outlier'],
    flags: [],
    selectedSeed: false,
  };
}

export interface BulkScenarioOptions {
  additions?: A09Record[];
  siblingModelIds?: string[];
  base?: A09Record[];
  pins?: Partial<BulkReviewedPins>;
  /** Further INPUTS pins of the additions bundle (e.g. `bulk_families`, which `pins.familiesSha256` must then name). */
  extraInputs?: A09Record['sourceArtifacts'];
  overrides?: Partial<A09AdapterContext>;
}
/** Base (strict) + additions (bulk) with clean verification and facts over the merged records. */
export function bulkScenario(options: BulkScenarioOptions = {}) {
  const base = options.base ?? standardRecords();
  const additions = options.additions ?? goldenRecords();
  const siblings = siblingBytes(options.siblingModelIds ?? []);
  const baseBundle = bundleFor(base, R2_IDS);
  const bundle = additionsBundle(additions, siblings, options.extraInputs);
  const merged = [...base, ...additions];
  const input: A09AdditionsInput = {
    bundle,
    siblingOfSeeded: siblings,
    pins: pinsFor(bundle, additions.length, siblings, options.pins),
  };
  return {
    base,
    additions,
    baseBundle,
    additionsBundle: bundle,
    merged,
    input,
    ctx: context({
      verification: verifyAll(baseBundle, merged),
      processedFacts: factsFor(merged),
      aboMapped: BULK_ABO_MAPPED,
      registry: createAboRegistry(BULK_FAMILIES, 'r1', {
        path: 'control/abo-families.json',
        sha256: sha256(INPUT_FILES.abo_families!.bytes),
      }),
      additions: input,
      ...options.overrides,
    }),
  };
}
export { ALIASES };

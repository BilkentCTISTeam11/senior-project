/**
 * CV2-05f1b §4.2: B's view of the bulk additions bundle (the ~7,300 numeric-gate-only ABO records of
 * CV2-05f). The bundle is parsed on its own with `parseA09Final`, then merged after the supplement.
 * Pure and structural; the pinned values come from `BULK_REVIEWED_PINS` (tests inject synthetic pins).
 */
import { z } from 'zod';
import {
  A09_FINAL_FILES,
  a09ExpectedRefs,
  a09RefKey,
  dictionary,
  type A09FinalBundle,
  type A09FinalFile,
  type A09InputArtifact,
  type A09Record,
  type ParsedA09Final,
} from './a09-final';
import { BULK_GATE_PROFILE } from './gate';
import { byteCompare, sha256 } from './identity';
import { HashSchema } from './schema';
import { parseStrictJson } from './strict-json';
import type { MergedA09Final } from './a09-supplement';

/** INPUTS.json kinds of the additions bundle (one entry each, never in the `output` root). */
export const BULK_INPUT_KINDS = Object.freeze({
  policy: 'bulk_profile',
  candidates: 'bulk_candidates',
  siblingOfSeeded: 'bulk_sibling_of_seeded',
} as const);
/** CV2-05f: INPUTS.json kind of the amended families file of a run with reviewed family detachments (present only then; not one of the three required kinds). */
export const BULK_FAMILIES_INPUT_KIND = 'bulk_families';
/** A09 reason for the siblings of owner-dropped families (CV2-05f F10); may share a base family. */
export const OWNER_DROP_FAMILY_REASON = 'owner_drop_family';

export interface BulkReviewedPins {
  /** `cv2-05f-policy.json` sha256 (the bundle's `bulk_profile` input). */
  policySha256: string | null;
  /** `candidates-v1.jsonl` sha256 (the bundle's `bulk_candidates` input). */
  candidatesSha256: string | null;
  /** `sibling_of_seeded.json` sha256. */
  siblingOfSeededSha256: string | null;
  /** `final-manifest-v1.jsonl` sha256 of the additions bundle. */
  additionsManifestSha256: string | null;
  /** Number of additions records (7,299 for the real candidate set; tripwire pinned with the sha). */
  candidateCount: number | null;
  /** `selection-r4-bulk.json` / `selection-r4-families.json` sha256 (frozen after run 1). */
  selectionR4BulkSha256: string | null;
  selectionR4FamiliesSha256: string | null;
  /**
   * CV2-05f: sha256 of the amended `abo-families` file (reviewed family detachments, e.g. the Dalton sofa models). Absent or null: the run has no detachment and the bundle
   * must not carry a `bulk_families` input; set: the bundle's `bulk_families` input and the gate's `--families` file are this file.
   */
  familiesSha256?: string | null;
  /**
   * CV2-05f: sha256 of `category-overrides-bulk-r1.json`, the reviewed category corrections of the additions bundle (a separate list: the frozen K1 list and the seed pins are not
   * touched). Set: the dry run needs `--category-overrides-bulk` with exactly this file and applies it to additions records only.
   */
  categoryOverridesBulkSha256?: string | null;
  /** CV2-05f: sha256 of `public-name-overrides.json` (reviewed display names); absent or null: no overrides and the CLI refuses the flag. */
  publicNameOverridesSha256?: string | null;
  /**
   * CV2-05f3-0: raw-bytes sha256 of the widened role table (`BULK_ROLES_SHA256`) the bulk run is gated with. A bulk dry run whose `--roles` file differs is refused
   * (`bulk_roles_pin_mismatch`); a run without a pin is refused too.
   */
  bulkRolesSha256?: string | null;
}
/**
 * CV2-05f3a: sha256 of `data/category-roles-bulk-r1.json`, the repository role table plus the owner-approved mount widening, byte-identical to the
 * `control-v1/category-roles-widened.json` the bulk run was gated with. The repository table `data/category-roles.json` stays frozen (it is pinned by
 * `SEED_IMPORT_PINS.categoryRolesSha256`); the bulk importer and the wave-2 attach recompute their gate with this file. 05f3-0 exposes the value as
 * `BULK_REVIEWED_PINS.bulkRolesSha256`.
 */
export const BULK_ROLES_SHA256 = '4adf8758c9bf4598471f80da20c5c4302bb80523ccaacd55f13a14964149bb54';
/**
 * The reviewed pins of the bulk run as values (policy, candidates, sibling list, additions bundle, amended families, public names, bulk category
 * corrections, widened roles). The CLI refuses to merge additions (`bulk_pins_unset`) while the five run-1 pins are null. No CLI flag can set them.
 * The two r4 shas are `null` until the r4 freeze (CV2-05f2d, `r4-freeze.ts`) has produced the files and the owner has released them; the
 * pin-filling commit P1 sets them together with `BULK_IMPORT_PINS.anchorCount`.
 */
export const BULK_REVIEWED_PINS: Readonly<BulkReviewedPins> = Object.freeze({
  // CV2-05f2 run 2026-10-30, round 2 (docs/tasks/catalog/CV2-05f2-server-run.md): policy cv2-05f-policy-v3.json (kirlent caps widened), candidates-v3 (category rules v2, 545 category
  // changes, the Dalton family detachment), sibling_of_seeded (unchanged), the amended families file, the reviewed public names and the additions bundle `bundle-v3` over them (6,840 accepted,
  // 459 quarantined, 7,299 records). Earlier pins: bundle-v2 03fbd6d3 (policy dcc6a348, candidates 7c84ca47), bundle-v1 ded67635. The r4 shas are the 05f2d freeze (P1).
  policySha256: '974ce569e9d13931bc51afa2f070efb39b3624a3fd726272d13ded4decb09cbb',
  candidatesSha256: '5264511dd38b378d3124cf95acda4d25a73336d5288705287cbf5e9708011793',
  siblingOfSeededSha256: '3fc9c2ff8784f85727f4b3a9e537a5232d13f01868b7275b317608abefb5e3ef',
  additionsManifestSha256: '6a3f7b8271d91c06d458f568015ec284b8a388b83bb037ae1e6bfe54c08f8958',
  candidateCount: 7299,
  // CV2-05f2d-4/P1: the frozen revision-4 files (raw bytes = canonical bytes), released by the owner 2026-10-31; derived from the run-1b report `85d37310...`.
  selectionR4BulkSha256: '260d3589fd1527f57202e08c5b4ab5952fd91896d3974cd7069ae1d2a8761e79',
  selectionR4FamiliesSha256: '8919a4738fc5024d1e47ecaaa09f7631444d517363a5e4b194d67847e8d62bad',
  familiesSha256: 'bb3419e5ebd2a715784296e16b05bf3cba286467384d1385c0ed8cd6c3435c6c',
  publicNameOverridesSha256: '6bd8f5ed671c3941246b84ad94df9ffbfab9b22355e6b824bd9c4dd7ade05115',
  categoryOverridesBulkSha256: '08c23558acfd79ba01d56449f0af65db8391bf3e590fd73a7f911ae67eb6264c',
  bulkRolesSha256: BULK_ROLES_SHA256,
});

/**
 * CV2-05f3-0 (Q8): the shas of the run-2 dry run of the bulk bundle, one constant for the wave-1 importer (`BULK_IMPORT_PINS`) and the wave-2 attach
 * (`FAMILY_ATTACH_PINS`). `dryRunReportSha256` is the run-1 report (re-run at G-0 with this code) the r4 families file was derived from. Filled in by P2
 * (CV2-05f2d-6) from the accepted run 2 (`a09-bulk-r4-run2`, `freeze-r4 verify-run2` exit 0); a mismatching file fails closed in both consumers.
 */
export interface BulkRun2Pins {
  /** Run-2 `manifests.json`, `registry.json` and `report.json`. */
  manifestsSha256: string | null;
  registrySha256: string | null;
  reportSha256: string | null;
  /** sha256 of the run-1 `report.json` (`selection-r4-families.json` `derivation.dryRunReportSha256`). */
  dryRunReportSha256: string | null;
}
export const BULK_RUN2_PINS: Readonly<BulkRun2Pins> = Object.freeze({
  manifestsSha256: 'ef6fc552ed358143fddbc20ecb5ea7f094ec988b1e9263b84950ee8a71365d11',
  registrySha256: '5ea3f077aa06fc6519b7e7e5227e3835036f6eb2db150c60ec3e654f2041a12d',
  reportSha256: '81a4c038193e9ce314cb1d0435a207d62a54384995b591dde6522883407193ca',
  // The run-1b report (`derivation.dryRunReportSha256` of the committed families file).
  dryRunReportSha256: '85d37310fe71c8da9f610ad0b96e9d1901d1719031997da981551c8c2eb6d4f8',
});

/** Additions bundle plus the pinned side file; `pins` defaults to `BULK_REVIEWED_PINS`. */
export interface A09AdditionsInput {
  bundle: A09FinalBundle;
  /** Bytes of `sibling_of_seeded.json`; must hash to `pins.siblingOfSeededSha256`. */
  siblingOfSeeded: Uint8Array;
  pins?: BulkReviewedPins;
  /**
   * `source:modelId` of the selection in use. The adapter passes it so that "seeded family" means a base
   * record of B's selection (not A's own `selectedSeed` proposal). Absent in parse-only modes, which then
   * cannot tell seeded from other base families and apply the weaker "any base family" rule.
   */
  seeded?: ReadonlySet<string>;
}
export interface A09AdditionsInfo {
  manifestSha256: string;
  completedSha256: string;
  files: Record<A09FinalFile, string>;
  policySha256: string;
  candidatesSha256: string;
  siblingOfSeededSha256: string;
  count: number;
  /** A's `sourceId` of every additions record, sorted. */
  sourceIds: string[];
  /** `abo:<modelId>` of every additions record, sorted: the ids the gate evaluates under the bulk profile. */
  gateIds: string[];
  /** CV2-05f: sha256 of the pinned amended families file; present only for a run with reviewed family detachments. */
  familiesSha256?: string;
  /** `modelId` of the siblings of seeded families (never anchors), sorted. */
  siblingModelIds: string[];
  /** Quarantined `owner_drop_family` additions that share a (non-seeded) base family, sorted. */
  ownerDropFamilyModelIds: string[];
  /** The single numeric-gate reviewer string every record of the bundle carries (one S1f receipt). */
  frontReviewer: string | null;
  statuses: Record<string, number>;
}

const Token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/);
/** The pinned `sibling_of_seeded.json` (CV2-05f §1.2): models whose family contains a seeded model. */
export const SiblingOfSeededSchema = z
  .strictObject({
    schema: z.literal('keyif.cv2-05f-sibling-of-seeded/1'),
    modelIds: z.array(Token),
  })
  .refine(
    (v) => v.modelIds.every((id, i) => i === 0 || byteCompare(v.modelIds[i - 1]!, id) < 0),
    'sibling_of_seeded_unsorted',
  );
export function parseSiblingOfSeeded(bytes: Uint8Array, expectedSha256: string): string[] {
  check(HashSchema.safeParse(expectedSha256).success, 'bulk_pins_unset');
  check(sha256(bytes) === expectedSha256, 'additions_sibling_pin_mismatch');
  const parsed = SiblingOfSeededSchema.safeParse(
    parseStrictJson(Buffer.from(bytes).toString('utf8')),
  );
  check(parsed.success, 'additions_sibling_invalid');
  return parsed.data!.modelIds;
}

function check(ok: boolean, code: string): void {
  if (!ok) throw new Error(code);
}
const sha = (value: string | null): string => {
  check(value !== null && HashSchema.safeParse(value).success, 'bulk_pins_unset');
  return value!;
};

/**
 * Merges the additions after the base (final-v1 plus supplement). Replaces the supplement's
 * `input_pack` equality with: INPUTS pins unioned (one path, two digests → `conflicting_hash_pin`),
 * ids disjoint from the base, base families touched only by pinned siblings of seeded families (or by
 * quarantined `owner_drop_family` siblings, which can never be anchors), the three bulk pins equal to
 * the reviewed pins and the record count equal to the pinned candidate count.
 */
export function mergeA09Additions(
  base: MergedA09Final,
  additions: ParsedA09Final,
  siblingBytes: Uint8Array,
  pins: BulkReviewedPins = BULK_REVIEWED_PINS,
  seeded?: ReadonlySet<string>,
): MergedA09Final {
  const policySha256 = sha(pins.policySha256);
  const candidatesSha256 = sha(pins.candidatesSha256);
  const siblingSha256 = sha(pins.siblingOfSeededSha256);
  check(
    pins.additionsManifestSha256 === additions.hashes.files['final-manifest-v1.jsonl'] &&
      HashSchema.safeParse(pins.additionsManifestSha256).success,
    'additions_manifest_pin_mismatch',
  );
  const siblings = parseSiblingOfSeeded(siblingBytes, siblingSha256);
  const siblingSet = new Set(siblings);
  const input = (kind: string, expected: string, code: string) => {
    const matches = additions.inputs.filter((a) => a.kind === kind);
    check(matches.length === 1 && matches[0]!.root !== 'output', 'additions_profile_input_missing');
    check(matches[0]!.sha256 === expected, code);
  };
  input(BULK_INPUT_KINDS.policy, policySha256, 'additions_policy_pin_mismatch');
  input(BULK_INPUT_KINDS.candidates, candidatesSha256, 'additions_candidates_pin_mismatch');
  input(BULK_INPUT_KINDS.siblingOfSeeded, siblingSha256, 'additions_sibling_pin_mismatch');
  const familyPins = additions.inputs.filter((a) => a.kind === BULK_FAMILIES_INPUT_KIND);
  if (pins.familiesSha256) {
    check(
      HashSchema.safeParse(pins.familiesSha256).success &&
        familyPins.length === 1 &&
        familyPins[0]!.root !== 'output' &&
        familyPins[0]!.sha256 === pins.familiesSha256,
      'additions_families_pin_mismatch',
    );
  } else check(familyPins.length === 0, 'additions_families_unexpected');
  check(
    Number.isSafeInteger(pins.candidateCount) && additions.records.length === pins.candidateCount,
    'additions_count_mismatch',
  );
  // Additions are ABO candidates only: never selected by A, never an owner drop (`rejected`).
  for (const r of additions.records)
    check(
      r.source === 'abo' && r.selectedSeed === false && r.status !== 'rejected',
      'additions_record_invalid',
    );
  const baseIds = new Set(base.records.map((r) => r.sourceId));
  const baseModels = new Set(base.records.map((r) => `${r.source}:${r.modelId}`));
  for (const r of additions.records)
    check(
      !baseIds.has(r.sourceId) && !baseModels.has(`${r.source}:${r.modelId}`),
      'additions_id_collision',
    );
  const baseFamilies = new Set(
    base.records.flatMap((r) => (r.familyKey === null ? [] : [r.familyKey.normalize('NFC')])),
  );
  // Families of seeded base records (B's selection); without it every base family counts as seeded.
  const seededFamilies = seeded
    ? new Set(
        base.records.flatMap((r) =>
          r.familyKey !== null && seeded.has(`${r.source}:${r.modelId}`)
            ? [r.familyKey.normalize('NFC')]
            : [],
        ),
      )
    : baseFamilies;
  const additionIds = new Set(additions.records.map((r) => r.modelId));
  for (const id of siblings) check(additionIds.has(id), 'additions_sibling_unknown');
  const ownerDrop: string[] = [];
  for (const r of additions.records) {
    const family = r.familyKey === null ? null : r.familyKey.normalize('NFC');
    const collides = family !== null && baseFamilies.has(family);
    const sibling = siblingSet.has(r.modelId);
    const dropped = r.status !== 'accepted' && r.reasons.includes(OWNER_DROP_FAMILY_REASON);
    // The owner-drop exemption is for non-seeded base families only (CV2-05f F10).
    // Without a selection (parse-only modes) any base family is allowed for the drop reason.
    const droppedOk = dropped && family !== null && (!seeded || !seededFamilies.has(family));
    check(!collides || sibling || droppedOk, 'additions_family_collision');
    // A pinned sibling must belong to a family that contains a seeded model.
    check(
      !sibling || (family !== null && seededFamilies.has(family)),
      'additions_sibling_not_of_seeded',
    );
    if (collides && droppedOk && !sibling) ownerDrop.push(r.modelId);
  }
  // One tool + calibration receipt per bundle: the reviewer string is identical on every record.
  const reviewers = new Set(
    additions.records.flatMap((r) =>
      r.attestations.front?.reviewer ? [r.attestations.front.reviewer] : [],
    ),
  );
  check(reviewers.size <= 1, 'additions_reviewer_inconsistent');
  const nominalSizes = ['renoda-fixture', 'renoda-sam3d'] as const;
  for (const source of nominalSizes)
    check(additions.nominal[source].size === 0, 'additions_nominal_unexpected');
  const records = [...base.records, ...additions.records].sort((a, b) =>
    byteCompare(a.sourceId, b.sourceId),
  );
  // One path pinned to two digests anywhere in the merged view is structural.
  a09ExpectedRefs(records);
  const inputs = new Map<string, A09InputArtifact>();
  const digests = new Map<string, string>();
  for (const artifact of [...base.inputs, ...additions.inputs]) {
    const key = a09RefKey(artifact);
    check(!digests.has(key) || digests.get(key) === artifact.sha256, 'conflicting_hash_pin');
    digests.set(key, artifact.sha256);
    inputs.set(`${key}\0${artifact.kind}`, artifact);
  }
  const statuses = dictionary<number>();
  for (const r of additions.records) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  const info: A09AdditionsInfo = {
    manifestSha256: additions.hashes.files['final-manifest-v1.jsonl'],
    completedSha256: additions.hashes.completed,
    files: additions.hashes.files,
    policySha256,
    candidatesSha256,
    siblingOfSeededSha256: siblingSha256,
    count: additions.records.length,
    sourceIds: additions.records.map((r) => r.sourceId).sort(byteCompare),
    gateIds: additions.records.map((r) => `${r.source}:${r.modelId}`).sort(byteCompare),
    ...(pins.familiesSha256 ? { familiesSha256: pins.familiesSha256 } : {}),
    siblingModelIds: siblings,
    ownerDropFamilyModelIds: ownerDrop.sort(byteCompare),
    frontReviewer: [...reviewers][0] ?? null,
    statuses,
  };
  return {
    ...base,
    records,
    inputs: [...inputs.values()].sort((a, b) =>
      byteCompare(`${a09RefKey(a)}\0${a.kind}`, `${a09RefKey(b)}\0${b.kind}`),
    ),
    additions: info,
  };
}

export const ADDITIONS_ROOT = 'additions';
/** Manifest artifacts for the additions' bound files (`additions:<file>`). */
export function additionsArtifacts(info: A09AdditionsInfo) {
  return [
    {
      path: `${ADDITIONS_ROOT}:COMPLETED.json`,
      sha256: info.completedSha256,
      kind: 'a09_final' as const,
    },
    ...A09_FINAL_FILES.map((name) => ({
      path: `${ADDITIONS_ROOT}:${name}`,
      sha256: info.files[name],
      kind: 'a09_final' as const,
    })),
  ];
}
/** The report block carried by an adapter run that merged additions (absent in strict-only runs). */
export function bulkReportBlock(
  info: A09AdditionsInfo,
  records: readonly A09Record[],
  /** sha256 of the reviewed public-name overrides of this run (absent: none were used). */
  publicNameOverridesSha256?: string,
) {
  const additionIds = new Set(info.sourceIds);
  return {
    profile: BULK_GATE_PROFILE,
    /** CV2-05f §4.1.3: every record of this bundle was admitted on numeric gates only. */
    numericGateOnly: {
      profile: BULK_GATE_PROFILE,
      policySha256: info.policySha256,
      records: info.count,
      front: 'numeric_front_screen_v1' as const,
      appearance: 'not_reviewed' as const,
    },
    policySha256: info.policySha256,
    manifestSha256: info.manifestSha256,
    completedSha256: info.completedSha256,
    candidatesSha256: info.candidatesSha256,
    siblingOfSeededSha256: info.siblingOfSeededSha256,
    // CV2-05f3-0: the reviewed side files a run used are named by the report so r4 freeze, attach and the bulk importer can check them. Absent without them:
    // a report of a run without detachments or name overrides keeps its earlier bytes.
    ...(info.familiesSha256 ? { familiesSha256: info.familiesSha256 } : {}),
    ...(publicNameOverridesSha256 ? { publicNameOverridesSha256 } : {}),
    statuses: info.statuses,
    siblingsOfSeeded: info.siblingModelIds.length,
    ownerDropFamilyCollisions: {
      count: info.ownerDropFamilyModelIds.length,
      modelIds: info.ownerDropFamilyModelIds,
    },
    frontReviewer: info.frontReviewer,
    baseRecords: records.filter((r) => !additionIds.has(r.sourceId)).length,
    gateIds: info.gateIds,
  };
}

/**
 * Pin shape: the five run-1 pins (policy, candidates, sibling file, bundle manifest, count) are either all
 * set (sha256 hex / safe integer) or all `null`; the two r4 shas are hex or `null` and may be set only
 * once the first five are. Throws `bulk_pins_invalid`. Used by the CLI before any bundle is read and by a
 * test that guards every future pin commit.
 */
export function assertBulkPinShape(pins: BulkReviewedPins): void {
  const hash = (v: string | null) => v === null || HashSchema.safeParse(v).success;
  const first = [
    pins.policySha256,
    pins.candidatesSha256,
    pins.siblingOfSeededSha256,
    pins.additionsManifestSha256,
    pins.candidateCount,
  ];
  const set = first.filter((v) => v !== null).length;
  check(
    hash(pins.policySha256) &&
      hash(pins.candidatesSha256) &&
      hash(pins.siblingOfSeededSha256) &&
      hash(pins.additionsManifestSha256) &&
      hash(pins.selectionR4BulkSha256) &&
      hash(pins.selectionR4FamiliesSha256) &&
      hash(pins.familiesSha256 ?? null) &&
      hash(pins.publicNameOverridesSha256 ?? null) &&
      hash(pins.categoryOverridesBulkSha256 ?? null) &&
      hash(pins.bulkRolesSha256 ?? null) &&
      (set === first.length || (pins.familiesSha256 ?? null) === null) &&
      (pins.candidateCount === null ||
        (Number.isSafeInteger(pins.candidateCount) && pins.candidateCount > 0)) &&
      (set === 0 || set === first.length) &&
      (set === first.length ||
        (pins.selectionR4BulkSha256 === null && pins.selectionR4FamiliesSha256 === null)) &&
      (pins.selectionR4BulkSha256 === null) === (pins.selectionR4FamiliesSha256 === null),
    'bulk_pins_invalid',
  );
}
/**
 * Run-2 pin shape (CV2-05f2d P2, spec 8): the four shas of `BULK_RUN2_PINS` (the three run-2 files and the run-1b report) are either all `null` (before
 * P2) or all sha256 hex (after it); a partial set or a malformed value is `bulk_pins_invalid`, as for `assertBulkPinShape`. Both consumers run it on the
 * shipped constant before they judge their own pins.
 */
export function assertBulkRun2PinShape(pins: BulkRun2Pins = BULK_RUN2_PINS): void {
  const values = [
    pins.manifestsSha256,
    pins.registrySha256,
    pins.reportSha256,
    pins.dryRunReportSha256,
  ];
  const allNull = values.every((v) => v === null);
  const allHex = values.every((v) => HashSchema.safeParse(v).success);
  check(allNull || allHex, 'bulk_pins_invalid');
}
/** Throws `bulk_pins_unset` unless the five run-1 pins are set (fail closed before reading a bundle). */
export function assertBulkPinsSet(pins: BulkReviewedPins): void {
  assertBulkPinShape(pins);
  check(pins.policySha256 !== null, 'bulk_pins_unset');
}

/**
 * CV2-05f: the amended families file of a run with reviewed family detachments is the base families file in which only ids of the additions bundle changed family.
 * Both are `{ family key: [model ids] }`; the same ids, every id outside `additionIds` in the same family, every moved id in a key that the base file does not have,
 * no emptied key left behind. (The file itself is pinned by `BulkReviewedPins.familiesSha256`; this proves it cannot touch the 267 seed records or any other base family.)
 */
export function assertFamilyAmendment(
  original: Record<string, string[]>,
  amended: Record<string, string[]>,
  additionModelIds: ReadonlySet<string>,
  /** `sibling_of_seeded` model ids: members of a seeded family, whose family a detachment may never change (`families_amendment_touches_seeded`). */
  siblingModelIds: ReadonlySet<string> = new Set(),
): void {
  const owner = (families: Record<string, string[]>) => {
    const out = new Map<string, string>();
    for (const [key, ids] of Object.entries(families))
      for (const id of ids) {
        check(!out.has(id), 'families_amendment_invalid');
        out.set(id, key);
      }
    return out;
  };
  const before = owner(original);
  const after = owner(amended);
  check(
    before.size === after.size && [...before.keys()].every((id) => after.has(id)),
    'families_amendment_invalid',
  );
  for (const [id, key] of before) {
    const now = after.get(id)!;
    if (now === key) continue;
    check(additionModelIds.has(id), 'families_amendment_touches_base');
    check(!siblingModelIds.has(id), 'families_amendment_touches_seeded');
    check(!Object.hasOwn(original, now), 'families_amendment_invalid');
  }
  for (const key of Object.keys(amended))
    check(amended[key]!.length > 0, 'families_amendment_invalid');
}

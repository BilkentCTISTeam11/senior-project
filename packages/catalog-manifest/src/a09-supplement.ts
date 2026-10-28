/**
 * CV2-05a7b: B's view of A's final-v1 plus the CV2-05a7 supplement bundle. Each bundle is parsed
 * on its own with `parseA09Final` (both pins, COMPLETED binding, SUMMARY/INPUTS checks); the merge is
 * pure and structural and replaces exactly the 15 allowlisted records.
 */
import { z } from 'zod';
import {
  A09_FINAL_FILES,
  a09ExpectedRefs,
  a09RefKey,
  dictionary,
  parseA09Final,
  type A09FinalBundle,
  type A09FinalFile,
  type A09InputArtifact,
  type ParsedA09Final,
} from './a09-final';
import { byteCompare, sha256, stableJson } from './identity';
import { HashSchema, TextSchema } from './schema';
import {
  mergeA09Additions,
  parseSiblingOfSeeded,
  BULK_REVIEWED_PINS,
  assertBulkPinsSet,
  type A09AdditionsInfo,
  type A09AdditionsInput,
} from './a09-additions';
import { parseStrictJson } from './strict-json';

/** C4: digest of the committed `tools/catalog-cv2/cv2-05a7-base-expectations.json` (8b04fce). */
export const CV2_05A7_BASE_EXPECTATIONS_SHA256 =
  '67fe5ed4ead0395e795963f38a638310b1b5eb66bd5a3aaa3d13afa70eb974fc';
/** The 13 SAM items quarantined for `a02_fit_failed` and the two fixture hobs (CV2-05a7 §0). */
export const CV2_05A7_IDS: readonly string[] = Object.freeze([
  'basin-countertop-rect',
  'basin-pedestal',
  'bin-steel-50l',
  'coffee-machine-espresso',
  'coffee-maker-drip',
  'fan-tower',
  'faucet-basin',
  'fixture-hob-ceramic-60',
  'fixture-hob-gas-60',
  'hob-ceramic-77',
  'hob-induction-portable',
  'split-ac-indoor',
  'toaster-oven',
  'tv-40-stand',
  'water-heater-instant-3l',
]);
const Code = z.string().regex(/^[a-z][a-z0-9_]{0,79}$/);
const ExpectationsSchema = z.strictObject({
  schema: z.literal('keyif.cv2-05a7-base-expectations/1'),
  source: TextSchema,
  items: z.record(
    z.string(),
    z.strictObject({
      status: z.enum(['accepted', 'quarantined', 'rejected']),
      reasons: z.array(Code).max(64),
      flags: z.array(Code).max(64),
    }),
  ),
});

export interface A09SupplementInput {
  bundle: A09FinalBundle;
  /** Bytes of the committed base expectations; must hash to the literal pin. */
  expectations: Uint8Array;
}
export interface A09SupplementInfo {
  manifestSha256: string;
  completedSha256: string;
  files: Record<A09FinalFile, string>;
  replaced: string[];
  statuses: Record<string, number>;
}
export type MergedA09Final = ParsedA09Final & {
  supplement: A09SupplementInfo | null;
  /** CV2-05f1b: present only when the bulk additions bundle was merged (strict-only runs omit it). */
  additions?: A09AdditionsInfo;
};

function check(ok: boolean, code: string): void {
  if (!ok) throw new Error(code);
}
const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

/**
 * C4/§7.3: the supplement holds exactly the 15 ids; every base record for them must still match
 * its committed expectation (status, exact reasons, flag codes); the supplement record then
 * replaces it by `sourceId`, whatever its status. Nominal exports must be disjoint; INPUTS pins
 * are unioned (one path, two digests → `conflicting_hash_pin`).
 */
export function mergeA09Supplement(
  base: ParsedA09Final,
  supplement: ParsedA09Final,
  expectationsBytes: Uint8Array,
): MergedA09Final {
  check(
    sha256(expectationsBytes) === CV2_05A7_BASE_EXPECTATIONS_SHA256,
    'cv2_05a7_expectations_pin_mismatch',
  );
  const expectations = ExpectationsSchema.parse(
    parseStrictJson(Buffer.from(expectationsBytes).toString('utf8')),
  );
  const allowed = [...CV2_05A7_IDS].sort(byteCompare);
  check(
    same(Object.keys(expectations.items).sort(byteCompare), allowed),
    'cv2_05a7_expectations_invalid',
  );
  check(
    same(supplement.records.map((r) => r.sourceId).sort(byteCompare), allowed),
    'cv2_05a7_supplement_ids_invalid',
  );
  const byId = new Map(base.records.map((r) => [r.sourceId, r]));
  const replacements = new Map(supplement.records.map((r) => [r.sourceId, r]));
  for (const id of allowed) {
    const old = byId.get(id);
    const expected = expectations.items[id]!;
    const next = replacements.get(id)!;
    check(
      !!old &&
        old.status === expected.status &&
        same(old.reasons, expected.reasons) &&
        same(old.flags.map((f) => f.code).sort(byteCompare), [...expected.flags].sort(byteCompare)),
      'cv2_05a7_base_expectation_mismatch',
    );
    check(
      old!.source === next.source && old!.modelId === next.modelId,
      'cv2_05a7_identity_mismatch',
    );
  }
  const records = base.records.map((r) => replacements.get(r.sourceId) ?? r);
  // One path pinned to two digests anywhere in the merged view is structural.
  a09ExpectedRefs(records);
  // The supplement was built from A's own pinned input pack (CV2-05a7 S7/U6).
  const packs = base.inputs.filter((a) => a.kind === 'input_pack');
  check(
    packs.length === 1 &&
      supplement.inputs.some(
        (a) =>
          a.kind === 'input_pack' &&
          a09RefKey(a) === a09RefKey(packs[0]!) &&
          a.sha256 === packs[0]!.sha256,
      ),
    'cv2_05a7_input_pack_mismatch',
  );
  const inputs = new Map<string, A09InputArtifact>();
  const digests = new Map<string, string>();
  for (const artifact of [...base.inputs, ...supplement.inputs]) {
    const key = a09RefKey(artifact);
    check(!digests.has(key) || digests.get(key) === artifact.sha256, 'conflicting_hash_pin');
    digests.set(key, artifact.sha256);
    inputs.set(`${key}\0${artifact.kind}`, artifact);
  }
  const nominal = {} as ParsedA09Final['nominal'];
  for (const source of ['renoda-fixture', 'renoda-sam3d'] as const) {
    const union = new Map(base.nominal[source]);
    for (const [modelId, values] of supplement.nominal[source]) {
      check(!union.has(modelId), 'cv2_05a7_nominal_conflict');
      union.set(modelId, values);
    }
    nominal[source] = union;
  }
  const statuses = dictionary<number>();
  for (const r of supplement.records) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  return {
    ...base,
    records,
    inputs: [...inputs.values()].sort((a, b) =>
      byteCompare(`${a09RefKey(a)}\0${a.kind}`, `${a09RefKey(b)}\0${b.kind}`),
    ),
    nominal,
    supplement: {
      manifestSha256: supplement.hashes.files['final-manifest-v1.jsonl'],
      completedSha256: supplement.hashes.completed,
      files: supplement.hashes.files,
      replaced: allowed,
      statuses,
    },
  };
}

/**
 * Parses final-v1 and, when given, the supplement (each bundle on its own), then merges; the CV2-05f
 * additions bundle, when given, is parsed on its own and merged last (`mergeA09Additions`).
 */
export function parseA09Bundles(
  bundle: A09FinalBundle,
  supplement?: A09SupplementInput,
  additions?: A09AdditionsInput,
): MergedA09Final {
  const base = parseA09Final(bundle);
  let merged: MergedA09Final = { ...base, supplement: null };
  if (supplement) {
    check(
      HashSchema.safeParse(supplement.bundle.manifestSha256).success,
      'a09_manifest_pin_missing',
    );
    merged = mergeA09Supplement(base, parseA09Final(supplement.bundle), supplement.expectations);
  }
  if (!additions) return merged;
  const pins = additions.pins ?? BULK_REVIEWED_PINS;
  check(HashSchema.safeParse(additions.bundle.manifestSha256).success, 'a09_manifest_pin_missing');
  // Fails closed before reading further when the reviewed pins are not filled in.
  assertBulkPinsSet(pins);
  parseSiblingOfSeeded(additions.siblingOfSeeded, pins.siblingOfSeededSha256 ?? '');
  return mergeA09Additions(
    merged,
    parseA09Final(additions.bundle),
    additions.siblingOfSeeded,
    pins,
    additions.seeded,
  );
}
export const A09_SUPPLEMENT_ROOT = 'supplement';
/** Manifest artifacts for the supplement's bound files (`supplement:<file>`). */
export function supplementArtifacts(info: A09SupplementInfo) {
  return [
    {
      path: `${A09_SUPPLEMENT_ROOT}:COMPLETED.json`,
      sha256: info.completedSha256,
      kind: 'a09_final' as const,
    },
    ...A09_FINAL_FILES.map((name) => ({
      path: `${A09_SUPPLEMENT_ROOT}:${name}`,
      sha256: info.files[name],
      kind: 'a09_final' as const,
    })),
  ];
}

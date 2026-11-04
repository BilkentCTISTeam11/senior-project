/**
 * CV2-05f1b §4.4 / CV2-05v §7.1: loaders for the frozen revision-4 bulk selection. Two committed,
 * sha-pinned files and no new `SelectionSchema` policy revision:
 *  - `selection-r4-bulk.json`: plain `SelectionSchema` (no `policy`), records = the unchanged r3 267 +
 *    the admitted new anchors, citing the pinned r3 file as a `selection` source artifact;
 *  - `selection-r4-families.json`: `families[{productKey, anchor, members}]`, `staged`, the pinned anchor
 *    rule text and its derivation (run-1 report and candidates digests).
 * Pure: callers supply bytes and the pinned digests; nothing here reads files.
 */
import { z } from 'zod';
import { DEFAULT_LIMITS, type GateOptions } from './gate';
import { byteCompare, sha256, stableJson } from './identity';
import {
  HashSchema,
  SelectionSchema,
  TextSchema,
  type CatalogManifest,
  type Selection,
} from './schema';
import { parseStrictJson } from './strict-json';

/** The anchor rule of CV2-05f §4.4.2, pinned verbatim in the families file. */
export const BULK_ANCHOR_RULE_TEXT =
  'anchor = (admitted desc, no front flag/information first, distinct images desc, triangles desc within limits, id asc)';
/** CV2-05v §7.4: at most 40 members per family. */
export const MAX_FAMILY_MEMBERS = 40;
const ModelKey = z.string().regex(/^abo:model:[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/);
const ProductKey = z.string().regex(/^abo:family:[a-f0-9]{32}$/);
const Code = z.string().regex(/^[a-z][a-z0-9_]{0,79}$/);
export const SelectionR4FamiliesSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: TextSchema,
  rule: z.strictObject({ text: z.literal(BULK_ANCHOR_RULE_TEXT) }),
  /**
   * `familiesSha256` (CV2-05f3-0c): the amended `abo-families` file the run-1 report names (`adapter.bulk.familiesSha256`). The freeze groups by the report's
   * `familyKey`, which follows that file; without the binding a freeze from a report made with the original families would put the detached models back.
   */
  derivation: z.strictObject({
    dryRunReportSha256: HashSchema,
    candidatesSha256: HashSchema,
    familiesSha256: HashSchema,
  }),
  families: z.array(
    z.strictObject({
      productKey: ProductKey,
      anchor: ModelKey,
      members: z.array(ModelKey).min(1).max(MAX_FAMILY_MEMBERS),
    }),
  ),
  /** Models that failed a gate; they can never CREATE in wave 2 (CV2-05v §7.1). */
  staged: z.array(z.strictObject({ modelKey: ModelKey, reasons: z.array(Code).min(1).max(64) })),
});
export type SelectionR4Families = z.infer<typeof SelectionR4FamiliesSchema>;

const key = (row: { source: string; modelId: string }) => `${row.source}:${row.modelId}`;
const modelKeyOf = (modelId: string) => `abo:model:${modelId}`;
function check(ok: boolean, code: string): void {
  if (!ok) throw new Error(code);
}
const parseJson = (bytes: Uint8Array) => parseStrictJson(Buffer.from(bytes).toString('utf8'));

/**
 * `selection-r4-bulk.json`: pinned bytes, plain `SelectionSchema` shape, the r3 file as cited base,
 * the r3 records unchanged, every added record an ABO model that is neither in r3 nor a sibling of a
 * seeded family (siblings are never anchors).
 */
export function loadSelectionR4Bulk(
  bytes: Uint8Array,
  expectedSha256: string,
  r3: Selection,
  /** sha256 of the r3 file's raw bytes (the pinned value); the file must be cited with exactly this digest. */
  r3FileSha256: string,
  siblingModelIds: ReadonlySet<string>,
): Selection {
  check(HashSchema.safeParse(expectedSha256).success, 'bulk_pins_unset');
  check(sha256(bytes) === expectedSha256, 'selection_r4_pin_mismatch');
  const selection = SelectionSchema.parse(parseJson(bytes));
  check(selection.policy === undefined, 'selection_r4_policy_unexpected');
  const base = SelectionSchema.parse(r3);
  check(
    selection.sourceArtifacts.some((a) => a.kind === 'selection' && a.sha256 === r3FileSha256),
    'selection_r4_base_mismatch',
  );
  const sorted = [...selection.records].sort((a, b) => byteCompare(key(a), key(b)));
  check(stableJson(sorted) === stableJson(selection.records), 'selection_r4_records_unsorted');
  const ids = new Set(selection.records.map(key));
  for (const row of base.records) check(ids.has(key(row)), 'selection_r4_base_changed');
  const baseIds = new Set(base.records.map(key));
  for (const row of selection.records)
    if (!baseIds.has(key(row)))
      check(
        row.source === 'abo' && !siblingModelIds.has(row.modelId),
        'selection_r4_anchor_invalid',
      );
  return selection;
}

/** A gate-reported model as the anchor rule sees it. */
export interface AnchorRow {
  modelId: string;
  productKey: string;
  admitted: boolean;
  /** Carries a front flag or information (`front_unscreened`, `front_not_attested`, ...). */
  frontFlagged: boolean;
  distinctImages: number;
  triangles: number;
}
/** CV2-05f §4.4.2 ordering: the best anchor sorts first. */
export function compareAnchorRows(a: AnchorRow, b: AnchorRow): number {
  return (
    Number(b.admitted) - Number(a.admitted) ||
    Number(a.frontFlagged) - Number(b.frontFlagged) ||
    b.distinctImages - a.distinctImages ||
    b.triangles - a.triangles ||
    byteCompare(a.modelId, b.modelId)
  );
}
export function deriveBulkAnchor(rows: readonly AnchorRow[]): AnchorRow | undefined {
  const best = [...rows].sort(compareAnchorRows)[0];
  return best?.admitted ? best : undefined;
}
/** Only `front_unscreened` occurs on an admitted bulk record (`front_not_attested` blocks under strict rules). */
const FRONT_FLAGS = ['front_unscreened', 'front_not_attested'];
/** Anchor-rule rows for every ABO record of a run: gate verdicts joined with the manifest facts. */
export function anchorRows(
  manifests: readonly CatalogManifest[],
  gate: { records: readonly { id: string; admitted: boolean }[] },
  minImageShortEdge: number = DEFAULT_LIMITS.minImageShortEdge,
): AnchorRow[] {
  const admitted = new Map(gate.records.map((r) => [r.id, r.admitted]));
  return manifests
    .flatMap((m) => m.records)
    .filter((r) => r.source === 'abo')
    .map((r) => ({
      modelId: r.modelId,
      productKey: r.familyKey,
      admitted: admitted.get(key(r)) === true,
      frontFlagged: !!r.information?.some(
        (i) => i.code === 'source_flag' && FRONT_FLAGS.includes(i.flag),
      ),
      distinctImages: new Set(
        r.images
          .filter((i) => Math.min(i.width, i.height) >= minImageShortEdge)
          .map((i) => i.sha256),
      ).size,
      triangles: r.primary?.triangles ?? 0,
    }));
}

/**
 * The families universe of a bulk run (CV2-05f): every additions model plus the selected r3 ABO models. Base ABO records that are neither (for example
 * unselected, blocked ones) are not part of `selection-r4-families.json`, so the exact-coverage check of `loadSelectionR4Families` must not see them.
 * One helper for every site that checks the file: the a09 CLI run 2, the wave-2 attach verification and the wave-1 bulk importer.
 */
export function familiesUniverseRows(
  manifests: readonly CatalogManifest[],
  gate: { records: readonly { id: string; admitted: boolean }[] },
  /** `abo:<modelId>` of the additions bundle (`adapter.bulk.gateIds`). */
  additionsGateIds: ReadonlySet<string> | readonly string[],
  r3: Selection,
): AnchorRow[] {
  const additions = new Set(additionsGateIds);
  const r3Abo = new Set(
    SelectionSchema.parse(r3)
      .records.filter((r) => r.source === 'abo')
      .map((r) => r.modelId),
  );
  return anchorRows(manifests, gate).filter(
    (row) => additions.has(`abo:${row.modelId}`) || r3Abo.has(row.modelId),
  );
}

export interface SelectionR4FamiliesContext {
  /** The loaded `selection-r4-bulk.json`. */
  bulk: Selection;
  /** The pinned r3 selection (its models stay the anchors of their families). */
  r3: Selection;
  siblingModelIds: ReadonlySet<string>;
  candidatesSha256: string;
  /** sha256 of the run-1 `report.json` the file was derived from. */
  dryRunReportSha256: string;
  /** `BULK_REVIEWED_PINS.familiesSha256`: the amended families file; the derivation must name exactly it. */
  familiesSha256: string;
  /** `adapter.bulk.familiesSha256` of the report the caller holds (run 1, or run 2 which names the same file); `undefined` when it names none. */
  reportFamiliesSha256: string | undefined;
  /**
   * When given (all ABO rows of the families universe: the additions plus the selected r3 models), the file
   * must cover them exactly: `members` = the admitted models, `staged` = the blocked ones, and every new
   * anchor is re-derived with the pinned rule.
   */
  rows?: readonly AnchorRow[];
}
/**
 * `selection-r4-families.json`: pinned bytes; derivation digests equal the pinned/provided ones;
 * unique, sorted families and models; every anchor is selected, every selected ABO model is the anchor
 * of exactly one family, siblings are never selected and never anchors; with `rows`, the gate verdicts
 * and the pinned anchor rule are re-checked.
 */
export function loadSelectionR4Families(
  bytes: Uint8Array,
  expectedSha256: string,
  ctx: SelectionR4FamiliesContext,
): SelectionR4Families {
  check(HashSchema.safeParse(expectedSha256).success, 'bulk_pins_unset');
  check(sha256(bytes) === expectedSha256, 'selection_r4_families_pin_mismatch');
  const parsed = SelectionR4FamiliesSchema.safeParse(parseJson(bytes));
  check(parsed.success, 'selection_r4_families_invalid');
  const file = parsed.data!;
  check(
    file.derivation.candidatesSha256 === ctx.candidatesSha256 &&
      file.derivation.dryRunReportSha256 === ctx.dryRunReportSha256,
    'selection_r4_derivation_mismatch',
  );
  // CV2-05f3-0c: the file, the pin and the report all name the one amended families file (the original would split the Dalton sofas off the kanepe family).
  check(
    HashSchema.safeParse(ctx.familiesSha256).success &&
      file.derivation.familiesSha256 === ctx.familiesSha256 &&
      ctx.reportFamiliesSha256 === ctx.familiesSha256,
    'selection_r4_families_source_mismatch',
  );
  const keys = file.families.map((f) => f.productKey);
  check(
    keys.every((k, i) => i === 0 || byteCompare(keys[i - 1]!, k) < 0),
    'selection_r4_families_unsorted',
  );
  const seen = new Set<string>();
  const anchors = new Set<string>();
  const members = new Set<string>();
  for (const family of file.families) {
    const sorted = [...family.members].sort(byteCompare);
    check(stableJson(sorted) === stableJson(family.members), 'selection_r4_families_unsorted');
    check(family.members.includes(family.anchor), 'selection_r4_anchor_not_member');
    for (const member of family.members) {
      check(!seen.has(member), 'selection_r4_model_duplicate');
      seen.add(member);
      members.add(member);
    }
    anchors.add(family.anchor);
  }
  for (const row of file.staged) {
    check(!seen.has(row.modelKey), 'selection_r4_model_duplicate');
    seen.add(row.modelKey);
  }
  // Anchors and the bulk selection reconcile exactly (ABO records only; fixtures/SAM are not families).
  const selectedAbo = new Set(
    SelectionSchema.parse(ctx.bulk)
      .records.filter((r) => r.source === 'abo')
      .map((r) => modelKeyOf(r.modelId)),
  );
  check(
    selectedAbo.size === anchors.size && [...selectedAbo].every((k) => anchors.has(k)),
    'selection_r4_anchor_mismatch',
  );
  const siblingKeys = new Set([...ctx.siblingModelIds].map(modelKeyOf));
  for (const anchor of anchors) check(!siblingKeys.has(anchor), 'selection_r4_anchor_invalid');
  const r3Abo = new Set(
    SelectionSchema.parse(ctx.r3)
      .records.filter((r) => r.source === 'abo')
      .map((r) => modelKeyOf(r.modelId)),
  );
  for (const k of r3Abo) check(anchors.has(k), 'selection_r4_anchor_mismatch');
  if (ctx.rows) {
    const byModel = new Map(ctx.rows.map((r) => [modelKeyOf(r.modelId), r]));
    for (const family of file.families) {
      const rows = family.members.map((m) => byModel.get(m));
      check(
        rows.every((r) => r?.admitted === true && r.productKey === family.productKey),
        'selection_r4_member_not_admitted',
      );
      // Seeded families keep the r3 model (CV2-05v §7.1); new families follow the pinned rule.
      const anchor = r3Abo.has(family.anchor)
        ? family.anchor
        : modelKeyOf(deriveBulkAnchor(rows as AnchorRow[])!.modelId);
      check(anchor === family.anchor, 'selection_r4_anchor_rule_mismatch');
    }
    for (const row of file.staged) {
      const found = byModel.get(row.modelKey);
      check(!!found && !found.admitted, 'selection_r4_staged_invalid');
    }
    // Exact coverage: nothing admitted or blocked may be missing from the file.
    for (const [modelKey, row] of byModel)
      check(
        row.admitted ? members.has(modelKey) : seen.has(modelKey),
        'selection_r4_coverage_incomplete',
      );
  }
  return file;
}
/** The gate options of the merged run (bulk profile over the additions' ids). */
export function bulkGateOptions(info: {
  gateIds: readonly string[];
  policySha256: string;
}): GateOptions {
  return { profile: 'bulk-abo-1', bulkIds: info.gateIds, policySha256: info.policySha256 };
}

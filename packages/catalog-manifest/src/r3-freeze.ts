/**
 * CV2-05a7d step F: pure derivation rules for the frozen revision-3 selection and its K1 category
 * overrides. The local-only wrapper `apps/worker/src/catalog/freeze-r3.ts` reads the files; every
 * rule that can be wrong lives here and is unit-tested with a synthetic report.
 */
import { CategoryOverridesSchema } from './a09-inputs';
import { CV2_05A7_IDS } from './a09-supplement';
import {
  assignEquivalents,
  proposeDeviationDrops,
  type A09ReportRow,
  type DeviationRow,
} from './a09-adapter';
import { byteCompare } from './identity';
import type { Selection, Source } from './schema';
import { A09_REVIEWED_PINS, selectionCounts, type SelectionPin } from './selection-r3';

type Revision3 = Extract<NonNullable<Selection['policy']>, { revision: 3 }>;
export type R3Change = Revision3['changes'][number];
export interface R3OverrideRow {
  sourceId: string;
  categorySlug: string;
  winner: 'a';
  reason: string;
}
/** The report fields the freeze reads (a subset of `A09ReportRow`). */
export type R3ReportRow = DeviationRow &
  Pick<A09ReportRow, 'sourceId' | 'aStatus' | 'category' | 'blockers'>;

const idOf = (row: { source: Source; modelId: string }) => `${row.source}:${row.modelId}`;
/** A's id form for override rows: `abo-` + modelId, `fixture-` + modelId, bare SAM modelId (F3). */
export function a09SourceId(source: Source, modelId: string): string {
  return source === 'abo'
    ? `abo-${modelId}`
    : source === 'renoda-fixture'
      ? `fixture-${modelId}`
      : modelId;
}

/** The one hand-written K1 row (CV2-05a7 §1, D3); every other row is mechanical. */
export const R3_BASIN_OVERRIDE: Readonly<R3OverrideRow> = Object.freeze({
  sourceId: 'basin-countertop-rect',
  categorySlug: 'lavabo',
  winner: 'a' as const,
  reason: 'owner/orchestrator 2026-10-26 D3 (CV2-05a7 §1): countertop basin; B maps lavabo-dolabi',
});

/**
 * Pass-P K1 rule (CV2-05a7d §1.5): one row per report row that carries
 * `category_override_unreviewed` and whose `source:modelId` is in the revision-3 id set; A's leaf
 * wins for every mechanical row. `basinRow` replaces its mechanical twin (same slug required).
 */
export function deriveR3Overrides(
  report: { records: readonly R3ReportRow[] },
  r3Ids: ReadonlySet<string>,
  basinRow: R3OverrideRow = R3_BASIN_OVERRIDE,
): R3OverrideRow[] {
  const rows = new Map<string, R3OverrideRow>();
  for (const row of report.records) {
    if (!row.blockers.includes('category_override_unreviewed') || !r3Ids.has(row.id)) continue;
    if (row.id !== idOf(row) || row.sourceId !== a09SourceId(row.source, row.modelId))
      throw new Error('r3_id_convention_mismatch');
    const a = row.category.a;
    if (!a) throw new Error('r3_override_category_missing');
    rows.set(row.sourceId, {
      sourceId: row.sourceId,
      categorySlug: a,
      winner: 'a',
      reason: `A-09 reviewed category ${a}; B maps ${row.category.b ?? 'none'} (CV2-05a5 C6)`,
    });
  }
  if (!r3Ids.has(`renoda-sam3d:${basinRow.sourceId}`)) throw new Error('r3_basin_not_selected');
  const mechanical = rows.get(basinRow.sourceId);
  if (mechanical && mechanical.categorySlug !== basinRow.categorySlug)
    throw new Error('r3_basin_category_mismatch');
  rows.set(basinRow.sourceId, { ...basinRow });
  const overrides = [...rows.values()].sort((a, b) => byteCompare(a.sourceId, b.sourceId));
  // Strict schema (unique identities, text limits) is the same one the adapter loads with.
  CategoryOverridesSchema.parse({ schemaVersion: 1, revision: 'derived', overrides });
  return overrides;
}

/**
 * C1 deviation check on the revision-3 set: `selected` and the equivalents lists are recomputed
 * from `r3Ids` (the report was built with another selection) by the adapter's own
 * `assignEquivalents`, then `proposeDeviationDrops` runs. The pass-P report has no K1 file, so an
 * overridden row still carries B's slug there; `overrideIds` (A's `sourceId`s of the K1 rows) makes
 * those rows use A's slug, as step S will. With the real P report this is vacuous (0 gross rows), so
 * the S fixed-point check `proposeDeviationDrops(S.adapter).drops == []` stays mandatory.
 */
export function r3DeviationDrops(
  report: {
    records: readonly (DeviationRow &
      Pick<A09ReportRow, 'aStatus' | 'category'> & {
        sourceId: string;
      })[];
    referenceDeviationGrossRatio: number;
  },
  r3Ids: ReadonlySet<string>,
  leaves: ReadonlySet<string>,
  overrideIds: ReadonlySet<string> = new Set(),
) {
  const rows = report.records.map((row) => ({
    ...row,
    selected: r3Ids.has(row.id),
    category:
      overrideIds.has(row.sourceId) && row.category.a
        ? { ...row.category, slug: row.category.a, used: 'a' as const }
        : row.category,
    equivalents: [] as string[],
  }));
  assignEquivalents(rows, leaves);
  return proposeDeviationDrops({
    records: rows,
    referenceDeviationGrossRatio: report.referenceDeviationGrossRatio,
  });
}

/** Owner-only changes that A's selection difference cannot show (CV2-05a7d §1.3 item 4). */
export const R3_OWNER_ONLY_CHANGES: readonly string[] = Object.freeze([
  'abo:B0857JPHNF',
  'renoda-sam3d:toaster-oven',
]);

/**
 * Difference check: P.aOnly must equal the adds, every P.bOnly id must be a drop, and every change
 * outside P's difference set must be a listed owner-only change. Anything else stops the freeze.
 */
export function checkR3Difference(
  difference: { aOnly: readonly string[]; bOnly: readonly string[] },
  changes: readonly R3Change[],
  ownerOnly: readonly string[] = R3_OWNER_ONLY_CHANGES,
) {
  const adds = changes
    .filter((c) => c.change === 'add')
    .map(idOf)
    .sort(byteCompare);
  const drops = new Set(changes.filter((c) => c.change === 'drop').map(idOf));
  const aOnly = [...difference.aOnly].sort(byteCompare);
  const bOnly = [...difference.bOnly].sort(byteCompare);
  if (aOnly.length !== adds.length || aOnly.some((id, i) => id !== adds[i]))
    throw new Error('r3_difference_a_only_mismatch');
  if (bOnly.some((id) => !drops.has(id))) throw new Error('r3_difference_b_only_mismatch');
  const seen = new Set([...aOnly, ...bOnly]);
  const ownerOnlyUsed = changes
    .map(idOf)
    .filter((id) => !seen.has(id))
    .sort(byteCompare);
  if (ownerOnlyUsed.some((id) => !ownerOnly.includes(id)))
    throw new Error('r3_difference_unlisted_change');
  return { aOnly, bOnly, ownerOnlyUsed };
}

/** Pins of the pass-P inputs; the report must have been built from exactly these (F6). */
export const R3_REPORT_PINS = Object.freeze({
  manifestSha256: '0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f',
  completedSha256: 'acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b',
  supplementManifestSha256: 'd9395105692e775d785671fd2a57dd9c60773100041810987cdd8ff675a81f6f',
  supplementCompletedSha256: '4484829456ba153dbe70f625d0f70fe31b85f43e7262560e83791d7992eae6d9',
  samEquivalentsSha256: 'bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2',
  baseSelectionSha256: '036484754440a8826fe5ac442d4b50b7e6a0d5481b6bc2f057f012bbae779c2f',
});
export interface R3ReportIdentity {
  manifestSha256: string;
  completedSha256: string;
  samEquivalentsSha256: string | null;
  selection: { sha256: string };
  supplement: { manifestSha256: string; completedSha256: string; replaced: string[] } | null;
  unrecognisedReasons: Record<string, unknown>;
}
/** Throws `r3_report_<field>_mismatch` unless the report belongs to the pinned inputs. */
export function verifyR3ReportIdentity(
  adapter: R3ReportIdentity,
  pins: typeof R3_REPORT_PINS = R3_REPORT_PINS,
): void {
  const check = (field: string, ok: boolean) => {
    if (!ok) throw new Error(`r3_report_${field}_mismatch`);
  };
  check('manifest', adapter.manifestSha256 === pins.manifestSha256);
  check('completed', adapter.completedSha256 === pins.completedSha256);
  check('selection', adapter.selection.sha256 === pins.baseSelectionSha256);
  check('equivalents', adapter.samEquivalentsSha256 === pins.samEquivalentsSha256);
  check(
    'supplement_manifest',
    adapter.supplement?.manifestSha256 === pins.supplementManifestSha256,
  );
  check(
    'supplement_completed',
    adapter.supplement?.completedSha256 === pins.supplementCompletedSha256,
  );
  const replaced = [...(adapter.supplement?.replaced ?? [])].sort(byteCompare);
  const expected = [...CV2_05A7_IDS].sort(byteCompare);
  check(
    'supplement_replaced',
    replaced.length === expected.length && replaced.every((id, i) => id === expected[i]),
  );
  check('unrecognised_reasons', Object.keys(adapter.unrecognisedReasons).length === 0);
}

/** CV2-05a7d 1.2: what the pass-P report must show for the K9 closure to hold (architect R5). */
export const R3_P_NUMBERS = Object.freeze({
  accepted: 268,
  acceptedInR2: 263,
  acceptedNotInR2: 5,
  ownerDropped: 'abo:B0857JPHNF',
});
/**
 * Identity and arithmetic guards of the freeze: id conventions on every report row, r3 counts
 * against the pin, every r3 identity accepted by A, and the P numbers (268 accepted, 263 of them in
 * r2, 5 not, the owner drop accepted and in r2, nothing missing from A).
 */
export function verifyR3PNumbers(
  report: { records: readonly R3ReportRow[]; selection: { missingFromA: readonly string[] } },
  r2: Selection,
  r3: Selection,
  pin: Pick<SelectionPin, 'expectedCounts' | 'total'> = A09_REVIEWED_PINS.selection,
  numbers: typeof R3_P_NUMBERS = R3_P_NUMBERS,
) {
  for (const row of report.records)
    if (row.id !== idOf(row) || row.sourceId !== a09SourceId(row.source, row.modelId))
      throw new Error('r3_id_convention_mismatch');
  const counts = selectionCounts(r3);
  if (
    (Object.keys(pin.expectedCounts) as Source[]).some(
      (s) => counts[s] !== pin.expectedCounts[s],
    ) ||
    r3.records.length !== pin.total
  )
    throw new Error('r3_count_mismatch');
  const byId = new Map(report.records.map((row) => [row.id, row]));
  for (const record of r3.records)
    if (byId.get(idOf(record))?.aStatus !== 'accepted') throw new Error('r3_selected_not_accepted');
  const inR2 = new Set(r2.records.map(idOf));
  const accepted = report.records.filter((row) => row.aStatus === 'accepted');
  const acceptedInR2 = accepted.filter((row) => inR2.has(row.id)).length;
  const acceptedNotInR2 = accepted.length - acceptedInR2;
  if (
    accepted.length !== numbers.accepted ||
    acceptedInR2 !== numbers.acceptedInR2 ||
    acceptedNotInR2 !== numbers.acceptedNotInR2 ||
    byId.get(numbers.ownerDropped)?.aStatus !== 'accepted' ||
    !inR2.has(numbers.ownerDropped) ||
    report.selection.missingFromA.length !== 0
  )
    throw new Error('r3_p_numbers_mismatch');
  return { accepted: accepted.length, acceptedInR2, acceptedNotInR2 };
}

import type { CatalogRecord, Source } from './schema';
// A-09 dry-run authority is the pinned revision-3 selection (`selection-r3.ts`, `A09_REVIEWED_PINS`); this policy serves the 05a3 converter only.
export const SEED_SELECTION_POLICY = Object.freeze({
  revision: 2 as const,
  reason: 'owner 2026-10-24: openings (CV2-04)',
});
export const REVIEWED_ABO_CURTAIN_MODEL_IDS: readonly string[] = Object.freeze([
  'B073P1RDKL',
  'B075HXBCKQ',
  'B075YLTF7Q',
]);
const REVIEWED_SAM_OPENING_MODEL_IDS: readonly string[] = Object.freeze(['roller-blind']);
/** When a dataset includes the policy's candidates, its matched set must stay exactly reviewed.
 * Unrelated partial/synthetic datasets without any policy candidates remain usable. */
export function validateSelectionPolicyCandidates(source: Source, records: CatalogRecord[]): void {
  if (source === 'renoda-fixture') return;
  const expected =
    source === 'abo' ? REVIEWED_ABO_CURTAIN_MODEL_IDS : REVIEWED_SAM_OPENING_MODEL_IDS;
  const matched = records
    .filter(
      (r) =>
        r.selectedSeed &&
        (source === 'abo' ? r.categorySlug === 'perde' : expected.includes(r.modelId)),
    )
    .map((r) => r.modelId)
    .sort();
  const policyInScope = matched.length > 0 || records.some((r) => expected.includes(r.modelId));
  if (
    policyInScope &&
    (matched.length !== expected.length || matched.some((id, i) => id !== expected[i]))
  )
    throw new Error('selection_exclusion_mismatch');
}
/** Explicit owner-approved exclusions only. Other invalid selected records still block admission. */
export function applySelectionPolicy(record: CatalogRecord): CatalogRecord {
  if (
    record.source === 'abo' &&
    record.selectedSeed &&
    record.categorySlug === 'perde' &&
    !REVIEWED_ABO_CURTAIN_MODEL_IDS.includes(record.modelId)
  )
    throw new Error('selection_exclusion_mismatch');
  const excluded =
    (record.source === 'abo' && REVIEWED_ABO_CURTAIN_MODEL_IDS.includes(record.modelId)) ||
    (record.source === 'renoda-sam3d' && REVIEWED_SAM_OPENING_MODEL_IDS.includes(record.modelId));
  return excluded && record.selectedSeed
    ? { ...record, selectedSeed: false, selectionExclusion: { ...SEED_SELECTION_POLICY } }
    : record;
}

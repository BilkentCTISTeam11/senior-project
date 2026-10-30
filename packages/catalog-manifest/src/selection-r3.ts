/**
 * CV2-05a5 C2: committed, hash-pinned revision-3 selection — explicit identities and a reason per
 * change over a hash-pinned revision-2 base. Never computed from A's data at seed time.
 */
import { byteCompare, sha256, stableJson } from './identity';
import { SelectionSchema, type Selection, type Source } from './schema';
import { parseStrictJson } from './strict-json';

type Revision3 = Extract<NonNullable<Selection['policy']>, { revision: 3 }>;
type Change = Revision3['changes'][number];
const key = (row: { source: Source; modelId: string }) => `${row.source}:${row.modelId}`;
const SOURCES = ['abo', 'renoda-fixture', 'renoda-sam3d'] as const;

/** Per-source selected counts; expected counts come from the selection file, not constants. */
export function selectionCounts(selection: Selection): Record<Source, number> {
  const counts = { abo: 0, 'renoda-fixture': 0, 'renoda-sam3d': 0 };
  for (const row of SelectionSchema.parse(selection).records) counts[row.source]++;
  return counts;
}

function expectedRecords(base: Selection, changes: Change[]) {
  const baseIds = new Set(base.records.map(key));
  const ids = new Set<string>();
  for (const change of changes) {
    if (ids.has(key(change))) throw new Error('selection_change_invalid');
    ids.add(key(change));
    if ((change.change === 'drop') !== baseIds.has(key(change)))
      throw new Error('selection_change_invalid');
  }
  const dropped = new Set(changes.filter((c) => c.change === 'drop').map(key));
  return [
    ...base.records.filter((row) => !dropped.has(key(row))),
    ...changes
      .filter((c) => c.change === 'add')
      .map(({ source, modelId }) => ({ source, modelId })),
  ].sort((a, b) => byteCompare(key(a), key(b)));
}

/** Builds the revision-3 file for review (the orchestrator commits and pins the result). */
export function createSelectionRevision3(input: {
  base: Selection;
  revision: string;
  reason: string;
  changes: Change[];
  sourceArtifacts: Selection['sourceArtifacts'];
}): Selection {
  const base = SelectionSchema.parse(input.base);
  if (base.policy?.revision !== 2) throw new Error('selection_base_revision');
  const changes = [...input.changes].sort((a, b) => byteCompare(key(a), key(b)));
  const records = expectedRecords(base, changes);
  const expectedCounts = { abo: 0, 'renoda-fixture': 0, 'renoda-sam3d': 0 };
  for (const row of records) expectedCounts[row.source]++;
  return SelectionSchema.parse({
    schemaVersion: 1,
    revision: input.revision,
    sourceArtifacts: input.sourceArtifacts,
    records,
    policy: {
      revision: 3,
      reason: input.reason,
      base: { revision: base.revision, sha256: sha256(stableJson(base)) },
      expectedCounts,
      changes,
      // Revision-2 exclusions stay recorded unless revision 3 re-adds them explicitly.
      excluded: base.policy.excluded.filter(
        (row) => !changes.some((c) => c.change === 'add' && key(c) === key(row)),
      ),
    },
  });
}

/**
 * Loads a committed revision-3 file: its bytes must match the reviewed pin, its base must be the
 * hash-pinned revision-2 selection, and records/counts must follow exactly from the changes.
 */
export function loadSelectionRevision3(
  bytes: Uint8Array,
  expectedSha256: string,
  base: Selection,
): Selection {
  if (sha256(bytes) !== expectedSha256) throw new Error('selection_pin_mismatch');
  const value = parseStrictJson(Buffer.from(bytes).toString('utf8'));
  const selection = SelectionSchema.parse(value);
  const policy = selection.policy;
  if (policy?.revision !== 3) throw new Error('selection_revision_invalid');
  const parsedBase = SelectionSchema.parse(base);
  if (
    parsedBase.policy?.revision !== 2 ||
    parsedBase.revision !== policy.base.revision ||
    sha256(stableJson(parsedBase)) !== policy.base.sha256
  )
    throw new Error('selection_base_mismatch');
  const expected = expectedRecords(parsedBase, policy.changes);
  if (
    stableJson(expected) !==
    stableJson([...selection.records].sort((a, b) => byteCompare(key(a), key(b))))
  )
    throw new Error('selection_records_mismatch');
  const counts = selectionCounts(selection);
  if (SOURCES.some((source) => counts[source] !== policy.expectedCounts[source]))
    throw new Error('selection_count_mismatch');
  return selection;
}

export interface SelectionPin {
  sha256: string;
  base: { revision: string; sha256: string };
  expectedCounts: Record<Source, number>;
  total: number;
}
export interface A09ReviewedPins {
  selection: SelectionPin;
  categoryOverridesSha256: string;
  samEquivalentsSha256: string;
}
/**
 * CV2-05a7d F1: the reviewed pins of the A-09 dry-run as values. The CLI never passes another set
 * and no flag can change it; tests inject synthetic pins through the defaulted parameters.
 */
export const A09_REVIEWED_PINS: Readonly<A09ReviewedPins> = Object.freeze({
  selection: Object.freeze({
    sha256: '7e78ed6c3c40a8099bcc819c6781084a37376637a0f4fd3210faaa17b05dc9fc',
    base: Object.freeze({
      revision: 'owner-inspection-20261025T052407Z',
      sha256: '036484754440a8826fe5ac442d4b50b7e6a0d5481b6bc2f057f012bbae779c2f',
    }),
    // Tripwire only: the sha already pins the counts transitively (the bytes hold expectedCounts).
    expectedCounts: Object.freeze({ abo: 212, 'renoda-fixture': 27, 'renoda-sam3d': 28 }),
    total: 267,
  }),
  // CV2-05f round 3 (2026-10-30): `category-overrides-r4.json` = the 30 frozen r3 K1 rows plus the 545 bulk category corrections (owner-reviewed rules, candidates-v3); r3 file sha 7729cfe7...
  categoryOverridesSha256: '4ecbcdd67d506c13e90d00a13f013af2b9bc3fbaab20426b61d1b7c69a5f14e9',
  samEquivalentsSha256: 'bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2',
});

/** `loadSelectionRevision3` against the reviewed pin, plus a deep check of base, counts and total. */
export function loadPinnedSelectionRevision3(
  bytes: Uint8Array,
  base: Selection,
  pin: SelectionPin = A09_REVIEWED_PINS.selection,
): Selection {
  const selection = loadSelectionRevision3(bytes, pin.sha256, base);
  const policy = selection.policy as Revision3;
  if (policy.base.revision !== pin.base.revision || policy.base.sha256 !== pin.base.sha256)
    throw new Error('selection_base_mismatch');
  if (
    SOURCES.some((source) => policy.expectedCounts[source] !== pin.expectedCounts[source]) ||
    selection.records.length !== pin.total
  )
    throw new Error('selection_count_mismatch');
  return selection;
}

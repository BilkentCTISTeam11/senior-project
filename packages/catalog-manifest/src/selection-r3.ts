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

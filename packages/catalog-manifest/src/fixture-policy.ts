/** Generator image named in the CV2-03 handoff (shared by the 05a3 converter and the A-09 adapter). */
export const FIXTURE_GENERATOR = 'gen_fixture.py (renoda/blender:4.2.3)';
/** CV2-05a3 §5: reviewed kind taxonomy; exact names remain bound to source artifacts. */
export const FIXTURE_KIND_CATEGORY: Readonly<Record<string, string>> = Object.freeze({
  panel_radiator: 'petek',
  towel_radiator: 'havlupan',
  combi_boiler: 'kombi',
  water_heater: 'termosifon',
  shower: 'dusakabin',
  range_hood: 'davlumbaz',
  hob: 'ocak',
  kitchen_unit: 'mutfak-dolabi',
  door: 'kapi',
  window: 'pencere',
  oven: 'firin',
});

export const FIXTURE_EXCLUSIONS = [
  'opening_cv2_04',
  'front_builtin_cv2_09c',
  'ceiling_origin_unattested',
] as const;
export type FixtureExclusion = (typeof FIXTURE_EXCLUSIONS)[number];
/** Selection reasons recorded for every excluded fixture name. */
export const FIXTURE_EXCLUSION_REASONS: Readonly<Record<FixtureExclusion, string>> = Object.freeze({
  opening_cv2_04: 'owner 2026-10-25: openings (CV2-04)',
  front_builtin_cv2_09c: 'owner 2026-10-25: front built-in (CV2-09c)',
  ceiling_origin_unattested:
    "orchestrator 2026-10-25: ceiling origin convention not attested in A's handoff; revisit when confirmed",
});
/** Exact names excluded by name; each must appear with its kind or the selection fails. */
export const FIXTURE_NAMED_EXCLUSIONS: Readonly<
  Record<string, { kind: string; exclusion: FixtureExclusion }>
> = Object.freeze({
  'builtin-oven-60': { kind: 'oven', exclusion: 'front_builtin_cv2_09c' },
  'range-hood-island-steel-900': { kind: 'range_hood', exclusion: 'ceiling_origin_unattested' },
});

export function fixtureExclusion(kind: string, name: string): FixtureExclusion | undefined {
  if (kind === 'door' || kind === 'window') {
    if (Object.hasOwn(FIXTURE_NAMED_EXCLUSIONS, name))
      throw new Error('fixture_selection_mismatch');
    return 'opening_cv2_04';
  }
  if (Object.hasOwn(FIXTURE_NAMED_EXCLUSIONS, name)) {
    const named = FIXTURE_NAMED_EXCLUSIONS[name]!;
    if (named.kind !== kind) throw new Error('fixture_selection_mismatch');
    return named.exclusion;
  }
  // Every oven must be the named front built-in.
  if (kind === 'oven') throw new Error('fixture_selection_mismatch');
  return undefined;
}

/**
 * Observed effective fixture set (CV2-05a3 §5): 36 rows, 8 openings, the front built-in oven and the
 * island hood excluded by name, 26 selected. True for the 05a3 path only: the A-09 authority is the
 * pinned revision-3 selection (`selection-r3.ts`, `A09_REVIEWED_PINS`), which selects 27 fixtures.
 */
export const FIXTURE_SELECTION_EXPECTED = Object.freeze({
  effective: 36,
  openings: 8,
  named: Object.keys(FIXTURE_NAMED_EXCLUSIONS).length,
  selected: 26,
});

/**
 * The converter always requires the observed set (`requireObservedSet`); adapters also enforce it
 * whenever exclusion-bearing kinds are present, so small unrelated synthetic inputs remain usable.
 */
export function validateFixtureSelection(
  rows: { name: string; kind: string }[],
  options: { requireObservedSet?: boolean } = {},
): void {
  const hasPolicy = rows.some((row) => fixtureExclusion(row.kind, row.name));
  if (!hasPolicy && !options.requireObservedSet) return;
  const exclusions = rows.map((row) => fixtureExclusion(row.kind, row.name));
  const openings = exclusions.filter((value) => value === 'opening_cv2_04').length;
  const names = new Set(rows.map((row) => row.name));
  const expected = FIXTURE_SELECTION_EXPECTED;
  if (
    rows.length !== expected.effective ||
    names.size !== rows.length ||
    openings !== expected.openings ||
    exclusions.filter((value) => value !== undefined && value !== 'opening_cv2_04').length !==
      expected.named ||
    Object.keys(FIXTURE_NAMED_EXCLUSIONS).some((name) => !names.has(name)) ||
    exclusions.filter((value) => value === undefined).length !== expected.selected
  )
    throw new Error('fixture_selection_mismatch');
}

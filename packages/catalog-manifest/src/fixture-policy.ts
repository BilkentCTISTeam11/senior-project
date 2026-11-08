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

/**
 * CV2-16d1-lite (CV2-16d0 §4.1): the eight CC0 doors and windows that `opening_cv2_04` excludes from the pinned 36-row set
 * are admitted by a NEW pinned source file instead of editing that set (`fixture-sources.json` and its pins stay byte-identical,
 * so `FIXTURE_SELECTION_EXPECTED` and the r3 freeze are untouched). The balcony model is reclassified from kind `window` to
 * `door` (owner question 3: balcony doors sit under Kapı). Sizes stay OUTER (the 50-A fit); `nominal` is the clear opening
 * the public name advertises ("90x210"). `operation` feeds `product_opening_specs.operation`.
 */
export const OPENING_FIXTURE_SOURCES_FILE = 'fixture-sources-openings.json';
/** Raw-bytes sha256 of `data/selection-r2-sources/fixture-sources-openings.json` (prettier-stable; a test recomputes it). */
export const OPENING_FIXTURE_SOURCES_SHA256 =
  '769b6a3a82a6708827db2fc8a9e599ca19548352c49f86323c8b294084afb72e';
export interface OpeningFixtureExpectation {
  kind: 'door' | 'window';
  category: 'kapi' | 'pencere';
  operation: 'SINGLE_LEAF' | 'DOUBLE_LEAF';
  nominal: { width: number; height: number };
  /**
   * CV2-16d1: whether the measured GLB must carry a glass primitive (material name starting `Glass`); a mismatch is
   * `opening_glass_expectation`. The four glazed models are the ones the architect measured (spec section 1).
   */
  glazed: boolean;
  /** `product_opening_specs.sill_height`: 0 for doors and the balcony door, 0.90 for windows (CV2-16d0 section 2.1). */
  sillHeight: number;
}
const door = (width: number, height: number, glazed = false): OpeningFixtureExpectation => ({
  kind: 'door',
  category: 'kapi',
  operation: 'SINGLE_LEAF',
  nominal: { width, height },
  glazed,
  sillHeight: 0,
});
export const OPENING_FIXTURE_SET: Readonly<Record<string, OpeningFixtureExpectation>> =
  Object.freeze({
    'door-flat-anthracite-900x2100': door(0.9, 2.1),
    'door-flat-oak-900x2100': door(0.9, 2.1),
    'door-glazed-white-900x2100': door(0.9, 2.1, true),
    'door-panel2-white-900x2100': door(0.9, 2.1),
    'door-panel6-white-900x2100': door(0.9, 2.1),
    'window-pvc-balcony-900x2200': door(0.9, 2.2, true),
    'window-pvc-double-1200x1300': {
      kind: 'window',
      category: 'pencere',
      operation: 'DOUBLE_LEAF',
      nominal: { width: 1.2, height: 1.3 },
      glazed: true,
      sillHeight: 0.9,
    },
    'window-pvc-single-600x1300': {
      kind: 'window',
      category: 'pencere',
      operation: 'SINGLE_LEAF',
      nominal: { width: 0.6, height: 1.3 },
      glazed: true,
      sillHeight: 0.9,
    },
  });

/**
 * CV2-16d1: the opening kinds the loader accepts and the leaf each one lands in. The balcony arrives as `kind: door` (its
 * `originalKind: window` is kept as source metadata).
 */
export const OPENING_KIND_CATEGORY: Readonly<Record<string, string>> = Object.freeze({
  door: 'kapi',
  window: 'pencere',
});

/** True for a name whose legacy `opening_cv2_04` exclusion is lifted by the openings file. */
export const isLiftedOpeningFixture = (name: string): boolean =>
  Object.hasOwn(OPENING_FIXTURE_SET, name);

/** The openings file must hold exactly the eight reviewed rows, none excluded; anything else fails closed. */
export function validateOpeningFixtureRows(
  rows: {
    name: string;
    kind: string;
    category: string;
    operation?: string;
    nominal?: { width: number; height: number };
    exclusion?: string;
  }[],
): void {
  const names = new Set(rows.map((row) => row.name));
  if (
    rows.length !== Object.keys(OPENING_FIXTURE_SET).length ||
    names.size !== rows.length ||
    rows.some((row) => {
      const expected = Object.hasOwn(OPENING_FIXTURE_SET, row.name)
        ? OPENING_FIXTURE_SET[row.name]
        : undefined;
      return (
        !expected ||
        row.exclusion !== undefined ||
        row.kind !== expected.kind ||
        row.category !== expected.category ||
        row.operation !== expected.operation ||
        row.nominal?.width !== expected.nominal.width ||
        row.nominal?.height !== expected.nominal.height
      );
    })
  )
    throw new Error('opening_fixture_selection_mismatch');
}

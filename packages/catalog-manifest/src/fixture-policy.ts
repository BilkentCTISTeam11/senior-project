import type { OpeningSlideMode } from './schema';
import { G1A_ASSET_IDS, G1A_LEAF_DIMS, G1A_LOOK_FACTS, g1aAssetParts } from './opening-g1a-core';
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
 * CV2-16g1a (spec rev 2 section 7.3): the opening delta is the 15 G1a doors (5 looks x leaf 76/86/96, hand L; the right-hand swing is the
 * same model mirrored at render). The legacy eight-row file is gone; the pinned `opening-sources-g1a.json` is GENERATED from the generator
 * receipts (`scripts/generate-opening-sources-g1a.mjs`) and `g1aSourcesDrift` recomputes it. Sizes stay OUTER (the 50-A fit); `nominal` is the
 * clear opening between the stops. `operation` feeds `product_opening_specs.operation`.
 */
export const OPENING_FIXTURE_SOURCES_FILE = 'opening-sources-g1a.json';
/** Raw-bytes sha256 of `data/selection-r2-sources/opening-sources-g1a.json` (a test recomputes it; it equals the sha of `g1aExpectedSourcesBytes()`). */
export const OPENING_FIXTURE_SOURCES_SHA256 =
  'd76738031fffb232fc933ce0d56ff727245adc9b6b179756bcb6cdb5aec72420';
/**
 * CV2-16g2a (spec rev 2 section 4): the expectation types cover every `OpeningOperation` that is valid for the kind (the gate in
 * `opening.ts` is unchanged: doors refuse FIXED and TILT_TURN, `opening_operation_invalid`).
 */
export type DoorFixtureOperation = 'SINGLE_LEAF' | 'DOUBLE_LEAF' | 'SLIDING';
export type WindowFixtureOperation = DoorFixtureOperation | 'FIXED' | 'TILT_TURN';
/**
 * CV2-16g1b (spec section 9.7): the sliding facts of an expectation. They are set exactly when `operation` is `SLIDING` (the gate refuses the columns on
 * any other operation and demands them on a SLIDING one: `opening_slide_mode_*`, `opening_sliding_incomplete`) and feed `opening.slideMode`,
 * `opening.slideDepth` and `opening.stackHint` of the record. For `SURFACE` `nominal` is the HOLE the leaf overhangs, otherwise the outer size.
 */
export interface SlidingFixtureFacts {
  slideMode?: OpeningSlideMode;
  slideDepth?: number;
  stackHint?: 'LEFT' | 'RIGHT';
}
interface OpeningFixtureExpectationBase extends SlidingFixtureFacts {
  nominal: { width: number; height: number };
  /**
   * CV2-16d1: whether the measured GLB must carry a glass primitive (material name starting `Glass`); a mismatch is
   * `opening_glass_expectation`. G1a: only the `yarimcam` look is glazed; G2a: every PVC window and balcony door is.
   */
  glazed: boolean;
  /** `product_opening_specs.sill_height`: 0 for doors, 0.90 for windows (CV2-16d0 section 2.1). */
  sillHeight: number;
}
export type OpeningFixtureExpectation =
  | (OpeningFixtureExpectationBase & {
      kind: 'door';
      category: 'kapi';
      operation: DoorFixtureOperation;
    })
  | (OpeningFixtureExpectationBase & {
      kind: 'window';
      category: 'pencere';
      operation: WindowFixtureOperation;
    });
export const OPENING_FIXTURE_SET: Readonly<Record<string, OpeningFixtureExpectation>> =
  Object.freeze(
    Object.fromEntries(
      G1A_ASSET_IDS.map((id): [string, OpeningFixtureExpectation] => {
        const { look, leaf } = g1aAssetParts(id)!;
        return [
          id,
          {
            kind: 'door',
            category: 'kapi',
            operation: 'SINGLE_LEAF',
            nominal: { ...G1A_LEAF_DIMS[leaf].nominal },
            glazed: G1A_LOOK_FACTS[look]!.glazed,
            sillHeight: 0,
          },
        ];
      }),
    ),
  );

/**
 * CV2-16d1: the opening kinds the loader accepts and the leaf each one lands in. The balcony arrives as `kind: door` (its
 * `originalKind: window` is kept as source metadata).
 */
export const OPENING_KIND_CATEGORY: Readonly<Record<string, string>> = Object.freeze({
  door: 'kapi',
  window: 'pencere',
  // CV2-16g3a: a curtain row of a textile set lands in `perde` (no opening block; `opening-descriptors.ts` has its own branch).
  curtain: 'perde',
});

/**
 * The openings file must hold exactly the 15 reviewed rows, none excluded, each with the reviewed look, finish, leaf and hand `L`,
 * kind/category/operation/nominal and its glazed flag; anything else fails closed. (The byte-level drift check is `g1aSourcesDrift`.)
 */
export function validateOpeningFixtureRows(
  rows: {
    name: string;
    kind: string;
    category: string;
    operation?: string;
    nominal?: { width: number; height: number };
    exclusion?: string;
    glazed?: unknown;
    params?: unknown;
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
      const parts = g1aAssetParts(row.name);
      const params = (row.params ?? {}) as Record<string, unknown>;
      return (
        !expected ||
        !parts ||
        row.exclusion !== undefined ||
        row.kind !== expected.kind ||
        row.category !== expected.category ||
        row.operation !== expected.operation ||
        row.nominal?.width !== expected.nominal.width ||
        row.nominal?.height !== expected.nominal.height ||
        row.glazed !== expected.glazed ||
        params.look !== parts.look ||
        params.leaf !== parts.leaf ||
        params.hand !== 'L' ||
        params.finish !== G1A_LOOK_FACTS[parts.look]!.finish
      );
    })
  )
    throw new Error('opening_fixture_selection_mismatch');
}

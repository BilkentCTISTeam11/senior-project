/**
 * CV2-16g3a (docs/tasks/catalog/CV2-16g3a-curtains.md rev 2, section 9.1): the SET REGISTRY of the opening delta. `verifyOpeningDelta`, the
 * inspector-side loader and the importer CLI/wrapper all select the reviewed tables of one set through it (`--delta openings --set g1a|g3a`).
 *
 *  - `g1a`: kind `opening`, the 15 G1a doors (category `kapi`; the opening spec rows are written).
 *  - `g3a`: kind `textile`, the 33 G3a curtain pairs (category `perde`, SIZE families look x colour, NO opening block and no spec row).
 *
 * Pure (no data embed): the pins and price overlays live with the importer in `opening-delta.ts`. The g1a entry only re-points at the
 * existing g1a tables; none of them changes, so every g1a pin, source, overlay and verify output stays byte-identical.
 */
import { createHash } from 'node:crypto';
import {
  OPENING_FIXTURE_SET,
  OPENING_FIXTURE_SOURCES_FILE,
  OPENING_FIXTURE_SOURCES_SHA256,
  validateOpeningFixtureRows,
  type OpeningFixtureExpectation,
} from './fixture-policy';
import {
  G1A_ASSET_IDS,
  G1A_PRICE_BAND,
  g1aAssetParts,
  g1aDescriptionTr,
  g1aFamilies,
  g1aNameTr,
  g1aPriceViolations,
  g1aSourcesDrift,
} from './opening-g1a';
import {
  G3A_ASSET_IDS,
  G3A_CANARY_ASSET_IDS,
  G3A_FIXTURE_SET,
  G3A_PRICE_BAND,
  G3A_WIDTHS_M,
  g3aDescriptionTr,
  g3aExpectedSourcesBytes,
  g3aFamilies,
  g3aNameTr,
  g3aPriceViolations,
  g3aSourcesDrift,
  validateTextileFixtureRows,
  type TextileFixtureExpectation,
} from './opening-g3a';

export type OpeningSetName = 'g1a' | 'g3a';
export const OPENING_SET_NAMES: readonly OpeningSetName[] = Object.freeze(['g1a', 'g3a']);
/** Objects per asset: primary GLB, mobile GLB and two renders. */
export const OPENING_OBJECTS_PER_ASSET = 4;

/** The size family of a set in the shape `verifyOpeningDelta` needs (ordered by width). */
export interface OpeningSetFamily {
  familyKey: string;
  members: { modelId: string; label: string; sortOrder: number; isDefault: boolean }[];
}
interface OpeningSetBase {
  name: OpeningSetName;
  /** Raw file name of the sources file inside the delta directory and `data/selection-r2-sources/`. */
  sourcesFile: string;
  /** Raw-bytes sha256 of that file (a test recomputes it from the tables). */
  sourcesSha256: string;
  familyAxis: 'SIZE';
  assetIds: readonly string[];
  canaryModelIds: readonly string[];
  /** Primary + mobile GLB + two renders per asset. */
  objectCount: number;
  priceBand: Readonly<{ min: number; max: number }>;
  validateRows: (rows: Parameters<typeof validateOpeningFixtureRows>[0]) => void;
  sourcesDrift: (bytes: string | Uint8Array) => string | null;
  nameTr: (assetId: string) => string;
  descriptionTr: (assetId: string) => string;
  families: () => OpeningSetFamily[];
  priceViolations: (prices: Readonly<Record<string, number>>) => string[];
}
export interface OpeningKindSet extends OpeningSetBase {
  kind: 'opening';
  fixtureSet: Readonly<Record<string, OpeningFixtureExpectation>>;
}
export interface TextileKindSet extends OpeningSetBase {
  kind: 'textile';
  category: 'perde';
  /** Hung widths of a family in metres. */
  widths: readonly number[];
  fixtureSet: Readonly<Record<string, TextileFixtureExpectation>>;
}
export type OpeningSet = OpeningKindSet | TextileKindSet;

export const OPENING_SETS: Readonly<{ g1a: OpeningKindSet; g3a: TextileKindSet }> = Object.freeze({
  g1a: {
    name: 'g1a',
    kind: 'opening',
    sourcesFile: OPENING_FIXTURE_SOURCES_FILE,
    sourcesSha256: OPENING_FIXTURE_SOURCES_SHA256,
    familyAxis: 'SIZE',
    assetIds: G1A_ASSET_IDS,
    canaryModelIds: Object.freeze(['kapi-duz-mese-86']),
    objectCount: G1A_ASSET_IDS.length * OPENING_OBJECTS_PER_ASSET,
    priceBand: G1A_PRICE_BAND,
    fixtureSet: OPENING_FIXTURE_SET,
    validateRows: validateOpeningFixtureRows,
    sourcesDrift: g1aSourcesDrift,
    nameTr: (id) => {
      const parts = g1aAssetParts(id);
      if (!parts) throw new Error('opening_name_unmapped');
      return g1aNameTr(parts.look, parts.leaf);
    },
    descriptionTr: (id) => {
      const parts = g1aAssetParts(id);
      if (!parts) throw new Error('opening_name_unmapped');
      return g1aDescriptionTr(parts.look, parts.leaf);
    },
    families: () => g1aFamilies(),
    priceViolations: g1aPriceViolations,
  },
  g3a: {
    name: 'g3a',
    kind: 'textile',
    category: 'perde',
    sourcesFile: 'opening-sources-g3a.json',
    sourcesSha256: createHash('sha256').update(g3aExpectedSourcesBytes()).digest('hex'),
    familyAxis: 'SIZE',
    widths: G3A_WIDTHS_M,
    assetIds: G3A_ASSET_IDS,
    canaryModelIds: G3A_CANARY_ASSET_IDS,
    objectCount: G3A_ASSET_IDS.length * OPENING_OBJECTS_PER_ASSET,
    priceBand: G3A_PRICE_BAND,
    fixtureSet: G3A_FIXTURE_SET,
    validateRows: validateTextileFixtureRows,
    sourcesDrift: g3aSourcesDrift,
    nameTr: g3aNameTr,
    descriptionTr: g3aDescriptionTr,
    families: () => g3aFamilies(),
    priceViolations: g3aPriceViolations,
  },
});
/** Looks a set up by name; an unknown name is refused (`opening_set_unknown`). */
export function openingSetOf(name: string | undefined): OpeningSet {
  if (name === undefined) return OPENING_SETS.g1a;
  if (!Object.hasOwn(OPENING_SETS, name)) throw new Error('opening_set_unknown');
  return OPENING_SETS[name as OpeningSetName];
}
/** The set a model id belongs to, `null` for an unknown id. */
export function openingSetOfModel(modelId: string): OpeningSet | null {
  return (
    OPENING_SET_NAMES.map((n) => OPENING_SETS[n]).find((s) =>
      Object.hasOwn(s.fixtureSet, modelId),
    ) ?? null
  );
}

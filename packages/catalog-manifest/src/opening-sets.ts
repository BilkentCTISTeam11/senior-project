/**
 * CV2-16g3a (docs/tasks/catalog/CV2-16g3a-curtains.md rev 2, section 9.1): the SET REGISTRY of the opening delta. `verifyOpeningDelta`, the
 * inspector-side loader and the importer CLI/wrapper all select the reviewed tables of one set through it (`--delta openings --set g1a|g2a|g3a`).
 *
 *  - `g1a`: kind `opening`, the 15 G1a doors (category `kapi`; the opening spec rows are written).
 *  - `g2a`: kind `opening`, the 33 G2a PVC windows and balcony doors (categories `pencere` and `kapi`, 12 SIZE families type x colour; CV2-16g2a).
 *  - `g3a`: kind `textile`, the 33 G3a curtain pairs (category `perde`, SIZE families look x colour, NO opening block and no spec row).
 *
 *  - `g1b`: kind `opening`, the 21 G1b sliding doors (category `kapi`, barn / pocket / sürme, 7 SIZE families; CV2-16g1b; the spec rows carry `slide_mode`).
 *
 * CV2-16g2a (spec rev 2 section 8.3): every set names its own price overlay (`defaultsFile`, `defaultsSha256`); the delta pins carry the same sha.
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
  G1B_ASSET_IDS,
  G1B_CANARY_ASSET_IDS,
  G1B_PRICE_BAND,
  g1bDescriptionTr,
  g1bExpectedSourcesBytes,
  g1bFamilies,
  g1bNameTr,
  g1bPriceViolations,
  g1bRecordViolation,
  g1bSourcesDrift,
  G1B_FIXTURE_SET,
  validateG1bFixtureRows,
} from './opening-g1b';
import {
  G2A_ASSET_IDS,
  G2A_CANARY_ASSET_IDS,
  G2A_FIXTURE_SET,
  G2A_PRICE_BAND,
  g2aDescriptionTr,
  g2aExpectedSourcesBytes,
  g2aFamilies,
  g2aNameTr,
  g2aPriceViolations,
  g2aRecordViolation,
  g2aSourcesDrift,
  validateG2aFixtureRows,
} from './opening-g2a';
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

export type OpeningMobileGlassMode = 'identical' | 'merged';
export type OpeningSetName = 'g1a' | 'g1b' | 'g2a' | 'g3a';
export const OPENING_SET_NAMES: readonly OpeningSetName[] = Object.freeze([
  'g1a',
  'g1b',
  'g2a',
  'g3a',
]);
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
  /** Raw file name of the set's price overlay inside `data/` (CV2-16g2a: one file per set; the g1a file name and pin did not move). */
  defaultsFile: string;
  /** Raw-bytes sha256 of that file (equal to the set's `OpeningDeltaPins.defaultsSha256`; a test recomputes it from the file). */
  defaultsSha256: string;
  /**
   * How the mobile GLB relates to the primary's glass (`openingMobileGlassMismatch`): `identical` (g1a, g3a) keeps every material name and glass
   * primitive; `merged` (g2a, spec rev 2 section 8.6) merges the panes of a glass material into ONE primitive and drops `Spacer`.
   */
  mobileGlass: OpeningMobileGlassMode;
  /**
   * CV2-16g1b (spec section 4.4): the GLB has separate nodes (`Body`, `Slide_*`) and a glass material may sit in more than one of them (the sürme's fixed and
   * moving panes). The derivative then merges panes within a mesh only and never across nodes (moving parts must survive), so the mobile GLB keeps exactly
   * the primary's glass primitive count. Only meaningful with `mobileGlass: 'merged'`; absent = false (g1a, g2a, g3a).
   */
  mobileGlassPerNode?: boolean;
  /**
   * CV2-16g1b: the set's record check reads the glTF NODES of the primary and the mobile GLB (`nodeFacts`); the loader then asks the inspector for them. Absent
   * = false (g1a, g2a, g3a keep their facts byte-identical).
   */
  nodeContract?: boolean;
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
/** A measured glTF node (`AssetFacts.nodeFacts`). */
export interface OpeningRecordNode {
  name: string;
  mesh?: string | null;
  identity?: boolean;
  min: readonly number[];
  max: readonly number[];
}
/** The measured facts a set's record check reads (a `CatalogRecord` satisfies it). */
export interface OpeningRecordFacts {
  dimensions?: { width: number; height: number; depth: number };
  primary?: {
    bounds: { min: readonly number[]; max: readonly number[] };
    triangles?: number;
    glassPrimitiveCount?: number;
    nodeFacts?: readonly OpeningRecordNode[];
  };
  /** CV2-16g1b: the mobile GLB's measured nodes (a set with a node contract compares them with the primary's). */
  mobile?: { nodeFacts?: readonly OpeningRecordNode[] } | object;
  /** CV2-16g1b: the record's opening block (the sliding columns a set may pin). */
  opening?: {
    nominal?: { width: number; height: number };
    slideDepth?: number;
    stackHint?: string;
    slideMode?: string;
  };
}
export interface OpeningKindSet extends OpeningSetBase {
  kind: 'opening';
  /**
   * CV2-16g2a: a set-specific check of the measured record (its outer size, bounds and triangles against the reviewed table), run by
   * `verifyOpeningDelta` and by the loader; returns a stable error code or `null`. g1a has none (its dimensions are the pinned leaf table).
   */
  recordCheck?: (modelId: string, record: OpeningRecordFacts) => string | null;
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

export const OPENING_SETS: Readonly<{
  g1a: OpeningKindSet;
  g1b: OpeningKindSet;
  g2a: OpeningKindSet;
  g3a: TextileKindSet;
}> = Object.freeze({
  g1a: {
    name: 'g1a',
    kind: 'opening',
    sourcesFile: OPENING_FIXTURE_SOURCES_FILE,
    sourcesSha256: OPENING_FIXTURE_SOURCES_SHA256,
    defaultsFile: 'seed-import-defaults-openings.json',
    defaultsSha256: 'b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b',
    mobileGlass: 'identical',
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
  g1b: {
    name: 'g1b',
    kind: 'opening',
    sourcesFile: 'opening-sources-g1b.json',
    sourcesSha256: createHash('sha256').update(g1bExpectedSourcesBytes()).digest('hex'),
    defaultsFile: 'seed-import-defaults-openings-g1b.json',
    defaultsSha256: '8e88ca6ebcc4762364a90871f3a88bb0aa729dc16b8fdf7e706bc1f3ffde34c3',
    mobileGlass: 'merged',
    mobileGlassPerNode: true,
    nodeContract: true,
    familyAxis: 'SIZE',
    assetIds: G1B_ASSET_IDS,
    canaryModelIds: G1B_CANARY_ASSET_IDS,
    objectCount: G1B_ASSET_IDS.length * OPENING_OBJECTS_PER_ASSET,
    priceBand: G1B_PRICE_BAND,
    fixtureSet: G1B_FIXTURE_SET,
    validateRows: validateG1bFixtureRows,
    recordCheck: g1bRecordViolation,
    sourcesDrift: g1bSourcesDrift,
    nameTr: g1bNameTr,
    descriptionTr: g1bDescriptionTr,
    families: () => g1bFamilies(),
    priceViolations: g1bPriceViolations,
  },
  g2a: {
    name: 'g2a',
    kind: 'opening',
    sourcesFile: 'opening-sources-g2a.json',
    sourcesSha256: createHash('sha256').update(g2aExpectedSourcesBytes()).digest('hex'),
    defaultsFile: 'seed-import-defaults-openings-g2a.json',
    defaultsSha256: 'dc3f9907f8c6bf8916836268de6bd71c2e895791e2405be0b1a5784332cb3ad8',
    mobileGlass: 'merged',
    familyAxis: 'SIZE',
    assetIds: G2A_ASSET_IDS,
    canaryModelIds: G2A_CANARY_ASSET_IDS,
    objectCount: G2A_ASSET_IDS.length * OPENING_OBJECTS_PER_ASSET,
    priceBand: G2A_PRICE_BAND,
    fixtureSet: G2A_FIXTURE_SET,
    validateRows: validateG2aFixtureRows,
    recordCheck: g2aRecordViolation,
    sourcesDrift: g2aSourcesDrift,
    nameTr: g2aNameTr,
    descriptionTr: g2aDescriptionTr,
    families: () => g2aFamilies(),
    priceViolations: g2aPriceViolations,
  },
  g3a: {
    name: 'g3a',
    kind: 'textile',
    category: 'perde',
    sourcesFile: 'opening-sources-g3a.json',
    sourcesSha256: createHash('sha256').update(g3aExpectedSourcesBytes()).digest('hex'),
    defaultsFile: 'seed-import-defaults-curtains-g3a.json',
    defaultsSha256: 'b0ada0d15cfc9410454d9fe5e6bc83c199bd1e364b108a3eaafaacd7868832ec',
    mobileGlass: 'identical',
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

/** The material the `merged` mobile derivative drops: `Spacer` and its Blender duplicates (`Spacer.001`). */
export const isMobileDroppedMaterial = (name: string): boolean => /^Spacer(\.\d+)?$/.test(name);

/**
 * CV2-16g2a (spec rev 2 section 8.6): the glass contract between the primary GLB and its mobile derivative, over the measured facts of both.
 *
 *  - `identical` (g1a, g3a): every primitive material name and the glass primitive count are equal (a derivative that lost its pane would render opaque).
 *  - `merged` (g2a): the mobile GLB merges the panes of each glass material into ONE primitive and drops `Spacer`, so one transmissive material draws
 *    one primitive per window. The glass NAMES stay: the mobile glass names equal the primary's, the mobile glass primitive count equals the number
 *    of glass names, and the non-glass names are exactly the primary's without `Spacer` (a dropped `Handle` or `Frame` is refused).
 *
 * `perNode` (g1b, `mobileGlassPerNode`): the glass material may sit in several nodes of the GLB; the derivative keeps one glass primitive per node and the
 * mobile count must equal the primary's.
 *
 * Returns whether the pair is a mismatch (`opening_mobile_glass_mismatch`).
 */
export function openingMobileGlassMismatch(
  mode: OpeningMobileGlassMode,
  primary: { primitiveMaterialNames?: readonly string[]; glassPrimitiveCount?: number },
  mobile: { primitiveMaterialNames?: readonly string[]; glassPrimitiveCount?: number },
  perNode = false,
): boolean {
  const p = primary.primitiveMaterialNames;
  const m = mobile.primitiveMaterialNames;
  if (
    !p ||
    !m ||
    primary.glassPrimitiveCount === undefined ||
    mobile.glassPrimitiveCount === undefined
  )
    return true;
  if (mode === 'identical')
    return (
      JSON.stringify(p) !== JSON.stringify(m) ||
      primary.glassPrimitiveCount !== mobile.glassPrimitiveCount
    );
  const glass = (names: readonly string[]) => names.filter((n) => n.startsWith('Glass'));
  const pGlass = glass(p);
  const mGlass = glass(m);
  return (
    JSON.stringify([...pGlass].sort()) !== JSON.stringify([...mGlass].sort()) ||
    // one primitive per glass material; per-node sets (g1b) keep one per node and material, so exactly the primary's count (a lost pane is refused)
    (perNode
      ? mobile.glassPrimitiveCount !== primary.glassPrimitiveCount
      : mobile.glassPrimitiveCount !== mGlass.length) ||
    mobile.glassPrimitiveCount > primary.glassPrimitiveCount ||
    // the other materials are the primary's without the dropped spacer: nothing else is lost (Frame, Handle) and nothing is added
    JSON.stringify(m.filter((n) => !n.startsWith('Glass')).sort()) !==
      JSON.stringify(p.filter((n) => !n.startsWith('Glass') && !isMobileDroppedMaterial(n)).sort())
  );
}

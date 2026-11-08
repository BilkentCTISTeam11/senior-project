/**
 * CV2-16g3a (docs/tasks/catalog/CV2-16g3a-curtains.md rev 2, section 9): the reviewed tables of the G3a curtain wave that the shared gate and
 * the fixture policy need. Import-free (like `opening-g1a-core.ts`) so `gate` can use it without a cycle and `dist/index.*` stays small. A
 * curtain pair is ONE product (no per-panel placement, no open/close); the textile set is a registered set of kind `textile`
 * (`opening-sets.ts`). Copy, prices, families and the sources builder live in `opening-g3a.ts`.
 */
export type G3aWidthCm = 140 | 200 | 280;
/** Hung width of the pair on the rail, centimetres (the registry's `widths` in metres are 1.4 / 2.0 / 2.8). */
export const G3A_WIDTHS_CM: readonly G3aWidthCm[] = Object.freeze([140, 200, 280]);
export const G3A_WIDTHS_M: readonly number[] = Object.freeze([1.4, 2.0, 2.8]);
/** The default (anchor) member of every size family. */
export const G3A_DEFAULT_WIDTH_CM: G3aWidthCm = 200;
/** Floor length of every G3a curtain in metres (lengths 260/270 and stretch come later). */
export const G3A_LENGTH_M = 2.5;
export const G3A_CATEGORY = 'perde';

export interface G3aLookFacts {
  /** `tul` (sheer) or `fon` (opaque). */
  layer: 'tul' | 'fon';
  heading: 'buzgu' | 'kruse' | 'dalga';
  /** Fabric length over hung width (1/2, 1/2.5). */
  fullness: number;
  colours: readonly string[];
}
/** Look key (= `params-16g-g3a.json` `looks`) -> reviewed facts. Insertion order is the set order. */
export const G3A_LOOK_FACTS: Readonly<Record<string, G3aLookFacts>> = Object.freeze({
  'santuk-tul': {
    layer: 'tul',
    heading: 'buzgu',
    fullness: 2.5,
    colours: Object.freeze(['ekru', 'beyaz', 'krem']),
  },
  'kruse-tul': {
    layer: 'tul',
    heading: 'kruse',
    fullness: 2,
    colours: Object.freeze(['beyaz', 'ekru']),
  },
  'keten-fon': {
    layer: 'fon',
    heading: 'buzgu',
    fullness: 2.5,
    colours: Object.freeze(['bej', 'acik-gri', 'antrasit']),
  },
  'kadife-fon': {
    layer: 'fon',
    heading: 'dalga',
    fullness: 2,
    colours: Object.freeze(['gri', 'bordo', 'zumrut']),
  },
});
export const G3A_LOOK_KEYS: readonly string[] = Object.freeze(Object.keys(G3A_LOOK_FACTS));

export const g3aAssetId = (look: string, colour: string, widthCm: number): string =>
  `perde-${look}-${colour}-${widthCm}`;
export const G3A_ASSET_IDS: readonly string[] = Object.freeze(
  G3A_LOOK_KEYS.flatMap((look) =>
    G3A_LOOK_FACTS[look]!.colours.flatMap((colour) =>
      G3A_WIDTHS_CM.map((w) => g3aAssetId(look, colour, w)),
    ),
  ),
);
/** The set's canary: the 2.0 m santuk tul in ekru. */
export const G3A_CANARY_ASSET_IDS: readonly string[] = Object.freeze(['perde-santuk-tul-ekru-200']);
export interface G3aAssetParts {
  look: string;
  colour: string;
  widthCm: G3aWidthCm;
}
/** Tolerant parse of an asset id back into look, colour and width; `null` when it is not one of the 33. */
export function g3aAssetParts(assetId: string): G3aAssetParts | null {
  for (const look of G3A_LOOK_KEYS)
    for (const colour of G3A_LOOK_FACTS[look]!.colours)
      for (const widthCm of G3A_WIDTHS_CM)
        if (assetId === g3aAssetId(look, colour, widthCm)) return { look, colour, widthCm };
  return null;
}

/** The reviewed expectation of one curtain asset (the textile counterpart of `OpeningFixtureExpectation`). */
export interface TextileFixtureExpectation {
  kind: 'curtain';
  category: 'perde';
  look: string;
  colour: string;
  /** Hung width in metres. */
  width: number;
  /** Floor length in metres. */
  length: number;
  heading: G3aLookFacts['heading'];
  fullness: number;
  layer: G3aLookFacts['layer'];
}
export const G3A_FIXTURE_SET: Readonly<Record<string, TextileFixtureExpectation>> = Object.freeze(
  Object.fromEntries(
    G3A_ASSET_IDS.map((id): [string, TextileFixtureExpectation] => {
      const { look, colour, widthCm } = g3aAssetParts(id)!;
      const facts = G3A_LOOK_FACTS[look]!;
      return [
        id,
        {
          kind: 'curtain',
          category: 'perde',
          look,
          colour,
          width: widthCm / 100,
          length: G3A_LENGTH_M,
          heading: facts.heading,
          fullness: facts.fullness,
          layer: facts.layer,
        },
      ];
    }),
  ),
);

/**
 * CV2-16g3a section 9.2: the reviewed origin rule of a textile set record, `category -> mount -> rule`, modelled on `OBJECT_ORIGIN_RULES`. A
 * curtain's origin is bottom-centre with the rod line at z = 0 (the engine puts it `CURTAIN_RAIL_STANDOFF` off the wall). The pinned
 * `category-roles.json` row for `perde` (`back-bottom`) is NOT edited; the gate consults this table only for records of a registered
 * textile set.
 */
export const TEXTILE_ORIGIN_RULES: Readonly<
  Record<string, Readonly<Partial<Record<string, 'bottom-centre'>>>>
> = Object.freeze({
  perde: Object.freeze({ wall: 'bottom-centre' as const }),
});
/** Categories whose records may be textile-set records (the allowlist of the `role_unsupported` lift: one entry). */
export const TEXTILE_CATEGORIES: readonly string[] = Object.freeze(['perde']);

/** Whether a record belongs to a registered textile set: a `renoda-fixture` model of the G3a ids in category `perde`. */
export function isTextileSetRecord(record: {
  source: string;
  categorySlug: string;
  modelId: string;
}): boolean {
  return (
    record.source === 'renoda-fixture' &&
    TEXTILE_CATEGORIES.includes(record.categorySlug) &&
    Object.hasOwn(G3A_FIXTURE_SET, record.modelId)
  );
}

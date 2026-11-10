/**
 * CV2-16g1a (docs/tasks/catalog/CV2-16g1a-door-import.md rev 2 section 7): the small reviewed tables of the G1a door wave that the
 * shared fixture policy needs (asset ids, leaf dimensions, finish and glass per look). Kept minimal and import-free so `fixture-policy`
 * (which `schema` imports) can use it without a cycle and `dist/index.*` stays small; copy, prices, families and the sources builder live
 * in `opening-g1a.ts` (importer-only, exported through the `opening-delta` entry).
 */
export type G1aLeaf = 76 | 86 | 96;
export const G1A_LEAVES: readonly G1aLeaf[] = Object.freeze([76, 86, 96]);
/** The default (anchor) member of every family. */
export const G1A_DEFAULT_LEAF: G1aLeaf = 86;
/** Measured by the generator (receipts): outer = kasa + pervaz, nominal = clear between the stops. Metres. */
export const G1A_LEAF_DIMS: Readonly<
  Record<
    G1aLeaf,
    {
      outer: { width: number; height: number; depth: number };
      nominal: { width: number; height: number };
    }
  >
> = Object.freeze({
  76: {
    outer: { width: 0.916, height: 2.106, depth: 0.1537 },
    nominal: { width: 0.742, height: 2.019 },
  },
  86: {
    outer: { width: 1.016, height: 2.106, depth: 0.1537 },
    nominal: { width: 0.842, height: 2.019 },
  },
  96: {
    outer: { width: 1.116, height: 2.106, depth: 0.1537 },
    nominal: { width: 0.942, height: 2.019 },
  },
});

/** Look key (= `params-16g-g1a.json` `looks`) -> the generator finish key (part of the family key) and whether the model carries glass. */
export const G1A_LOOK_FACTS: Readonly<Record<string, { finish: string; glazed: boolean }>> =
  Object.freeze({
    'amerikan6-beyaz': { finish: 'paint-white-satin', glazed: false },
    'duz-mese': { finish: 'oak-melamine', glazed: false },
    'fugali3-antrasit': { finish: 'antrasit-melamine', glazed: false },
    'lake-shaker-beyaz': { finish: 'lake-white', glazed: false },
    'yarimcam-beyaz': { finish: 'paint-white-satin', glazed: true },
  });
export const G1A_LOOK_KEYS: readonly string[] = Object.freeze(Object.keys(G1A_LOOK_FACTS));

export const g1aAssetId = (look: string, leaf: number): string => `kapi-${look}-${leaf}`;
export const G1A_ASSET_IDS: readonly string[] = Object.freeze(
  G1A_LOOK_KEYS.flatMap((look) => G1A_LEAVES.map((leaf) => g1aAssetId(look, leaf))),
);
/** Tolerant parse of an asset id back into its look and leaf, `null` when it is not one of the 15. */
export function g1aAssetParts(assetId: string): { look: string; leaf: G1aLeaf } | null {
  for (const look of G1A_LOOK_KEYS)
    for (const leaf of G1A_LEAVES) if (assetId === g1aAssetId(look, leaf)) return { look, leaf };
  return null;
}

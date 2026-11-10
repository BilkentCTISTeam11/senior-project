import { type PlacedItem, type SceneDocument } from '@keyif/scene-schema';

/**
 * CV2-16c2 §2.3: the product id of the default ceiling spot (CV2-16c1 `spot-slim-100`, "Sıva Üstü İnce LED Spot Ø100").
 *
 * The canonical constant is `DEFAULT_SPOT_PRODUCT_ID` in `@keyif/catalog-manifest/object-import`
 * (`uuid5("object:renoda-blender:spot-slim-100:product")` in the seed namespace `5b8e2c4a-7d31-4f96-a0c5-3e1b9d6f8a24`). The web app does
 * not depend on `@keyif/catalog-manifest`, so this literal mirrors it; an API unit test (the API depends on both) asserts equality.
 * Computed with node:crypto (the manifest's `uuid5`) and cross-checked with Python's `uuid.uuid5`: both give this value.
 */
export const DEFAULT_SPOT_PRODUCT_ID = '9b0a658e-f766-579a-9ce0-09fc8bfebf02';

/**
 * A default spot: its id is listed in `lighting.defaultSpotIds` AND it still shows the default product. The switch, the
 * "remove default spots" shortcut and the placement-quota exemption all apply only to these (CV2-16c2 §2.4/§2.5).
 */
export function isDefaultSpot(
  scene: Pick<SceneDocument, 'lighting'>,
  item: Pick<PlacedItem, 'id' | 'productId'>,
): boolean {
  return (
    item.productId === DEFAULT_SPOT_PRODUCT_ID &&
    (scene.lighting.defaultSpotIds ?? []).includes(item.id)
  );
}

/**
 * Whether a placed fixture emits light (and glows) now: its own switch (`override.on`, default on) and, for a default spot, the
 * design-wide "Varsayılan spotlar" switch (`lighting.defaultSpotsOn`, absent = on). Read by `resolveFixtureLights`, the emission
 * state, the Lamps list and the low-light estimate, so "off" removes both the light and the glow.
 */
export function fixtureOn(
  scene: Pick<SceneDocument, 'lighting'>,
  item: Pick<PlacedItem, 'id' | 'productId'>,
): boolean {
  if (scene.lighting.fixtures?.find((fixture) => fixture.itemId === item.id)?.on === false)
    return false;
  return !(scene.lighting.defaultSpotsOn === false && isDefaultSpot(scene, item));
}

/**
 * CV2-16c2 §11 (owner O5): the internal lumen of each CV2-16c1 spot size, keyed by product id
 * (`uuid5("object:renoda-blender:<assetId>:product")`, the same derivation as `DEFAULT_SPOT_PRODUCT_ID`; CV2-04g adds the nine recessed sizes). Mirrors the canonical
 * `OBJECT_LUMEN_BY_ASSET` of `@keyif/catalog-manifest/object-import` (the web cannot import it); an API test pins the equality.
 */
export const SPOT_LUMEN_BY_PRODUCT_ID: Readonly<Record<string, number>> = Object.freeze({
  'e7adf2f0-225a-5aa4-bd86-5cafb49776d9': 700, // spot-slim-80
  '9b0a658e-f766-579a-9ce0-09fc8bfebf02': 1000, // spot-slim-100 (the default)
  'a9fa4b82-31d5-5053-8fa1-4d52f72fe8ea': 1400, // spot-slim-120
  'c101725d-c8b0-55d3-a28d-8bb02b5b756a': 2000, // spot-slim-150
  'db583ed9-dc35-5cbe-9d34-e1e1e2e68952': 3000, // spot-slim-200
  '51e3d502-1188-5284-9d92-4c668ebf7bfd': 400, // spot-cyl-60
  'ee4935e8-e438-54b5-8c79-6219357664f0': 600, // spot-cyl-75
  'de949bd5-8ccc-5ac6-a279-f5405b304d73': 800, // spot-cyl-90
  '8cbf4764-787f-51b9-af11-44db4391d002': 1200, // spot-cyl-110
  // CV2-04g S3 (rev 6): Family A, the fixed round recessed downlights (equal to the surface slim: lumenScale 0.7 / 1.0 / 1.4 / 2.0 / 3.0).
  'f6bf72f6-c7d7-5a8f-863a-49c53a7a206b': 700, // spot-rec-80
  'b1e8c47c-3d84-5252-8890-28d966ba3ac8': 1000, // spot-rec-100
  'a6eda650-e269-5beb-ac79-0c7e61f1d691': 1400, // spot-rec-120
  '17ee5c16-13d9-5fa2-b8aa-0d90d3290956': 2000, // spot-rec-150
  'ff2cdf60-adf4-5050-a699-a70c05db554a': 3000, // spot-rec-200
  // Family B (deep anti-glare, nominal = cut-out): as the surface cylinder 0.4 / 0.6 / 0.8 / 1.2.
  '7bbe0a7d-39a6-55af-abfa-39fa4c74e3fc': 400, // spot-recd-60
  '211d287c-39a3-5b4d-9dcf-cbc8606c157b': 600, // spot-recd-75
  '6d0f442b-7ec5-558b-9376-d2777b4b347d': 800, // spot-recd-90
  '42d9e841-4345-5723-93be-1f438183b115': 1200, // spot-recd-110
});
/** The asset id behind each mapped product id (for the equality test against the canonical asset-keyed map). */
export const SPOT_ASSET_BY_PRODUCT_ID: Readonly<Record<string, string>> = Object.freeze({
  'e7adf2f0-225a-5aa4-bd86-5cafb49776d9': 'spot-slim-80',
  '9b0a658e-f766-579a-9ce0-09fc8bfebf02': 'spot-slim-100',
  'a9fa4b82-31d5-5053-8fa1-4d52f72fe8ea': 'spot-slim-120',
  'c101725d-c8b0-55d3-a28d-8bb02b5b756a': 'spot-slim-150',
  'db583ed9-dc35-5cbe-9d34-e1e1e2e68952': 'spot-slim-200',
  '51e3d502-1188-5284-9d92-4c668ebf7bfd': 'spot-cyl-60',
  'ee4935e8-e438-54b5-8c79-6219357664f0': 'spot-cyl-75',
  'de949bd5-8ccc-5ac6-a279-f5405b304d73': 'spot-cyl-90',
  '8cbf4764-787f-51b9-af11-44db4391d002': 'spot-cyl-110',
  'f6bf72f6-c7d7-5a8f-863a-49c53a7a206b': 'spot-rec-80',
  'b1e8c47c-3d84-5252-8890-28d966ba3ac8': 'spot-rec-100',
  'a6eda650-e269-5beb-ac79-0c7e61f1d691': 'spot-rec-120',
  '17ee5c16-13d9-5fa2-b8aa-0d90d3290956': 'spot-rec-150',
  'ff2cdf60-adf4-5050-a699-a70c05db554a': 'spot-rec-200',
  '7bbe0a7d-39a6-55af-abfa-39fa4c74e3fc': 'spot-recd-60',
  '211d287c-39a3-5b4d-9dcf-cbc8606c157b': 'spot-recd-75',
  '6d0f442b-7ec5-558b-9376-d2777b4b347d': 'spot-recd-90',
  '42d9e841-4345-5723-93be-1f438183b115': 'spot-recd-110',
});
/** The lumen each fixture type's render profile stands for (the default Ø100 spot keeps today's brightness). */
export const RENDER_REFERENCE_LUMEN: Readonly<Record<string, number>> = Object.freeze({
  SPOT: 1000,
});
export const LUMEN_SCALE_MIN = 0.4;
export const LUMEN_SCALE_MAX = 3;

/**
 * §11: the render brightness factor of a product: `clamp(lumen / reference, 0.4, 3)` for a mapped product of a type with a reference,
 * exactly 1 for everything else (unknown products keep today's brightness).
 */
export function lumenScale(productId: string, fixtureType: string): number {
  const lumen = SPOT_LUMEN_BY_PRODUCT_ID[productId];
  const reference = RENDER_REFERENCE_LUMEN[fixtureType];
  if (lumen === undefined || reference === undefined) return 1;
  return Math.min(LUMEN_SCALE_MAX, Math.max(LUMEN_SCALE_MIN, lumen / reference));
}

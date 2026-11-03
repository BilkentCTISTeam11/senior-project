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

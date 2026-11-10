import { type CatalogRecord } from './schema';
import { planIdentity, sha256 } from './identity';
import { uuid5 } from './uuid5';

/**
 * CV2-19 C: the catalogue products a new room starts with (owner answers 2026-11-08): the wall paint, the floor and the door.
 * Canonical derivations; `@keyif/scene-engine` mirrors the three ids as literals (the web app cannot import this package) and an API
 * spec (`new-room-defaults.spec.ts`) pins each mirror to the value derived here.
 */
export const NEW_ROOM_WALL_PRODUCT_KEY = 'renoda-paint:kar-beyazi'; // w1a
export const NEW_ROOM_FLOOR_PRODUCT_KEY = 'polyhaven:laminate-floor-02'; // w1b
export const NEW_ROOM_DOOR_MODEL_ID = 'kapi-amerikan6-beyaz-86'; // g1a, look amerikan6-beyaz, leaf 86

/** surface-import `surfaceIds`: `productId = uuid5("surface:<productKey>:product")`. */
export const surfaceProductIdOf = (productKey: string): string => uuid5(`surface:${productKey}:product`);

/**
 * opening-delta (g1a): the record's product identity key is `renoda-fixture:family:<sha256(modelId)[:32]>` (`planIdentity(record).productKey`)
 * and `productId = uuid5(productKey)` (`seedIds`).
 */
export function openingProductIdOf(modelId: string): string {
  const familyKey = `renoda-fixture:family:${sha256(modelId).slice(0, 32)}`;
  const identity = planIdentity({ source: 'renoda-fixture', modelId, familyKey, images: [] } as unknown as CatalogRecord);
  return uuid5(identity.productKey);
}

export const DEFAULT_WALL_SURFACE_PRODUCT_ID = surfaceProductIdOf(NEW_ROOM_WALL_PRODUCT_KEY);
export const DEFAULT_FLOOR_SURFACE_PRODUCT_ID = surfaceProductIdOf(NEW_ROOM_FLOOR_PRODUCT_KEY);
export const DEFAULT_DOOR_PRODUCT_ID = openingProductIdOf(NEW_ROOM_DOOR_MODEL_ID);
export const DEFAULT_DOOR_76_PRODUCT_ID = openingProductIdOf('kapi-amerikan6-beyaz-76');
export const DEFAULT_DOOR_96_PRODUCT_ID = openingProductIdOf('kapi-amerikan6-beyaz-96');

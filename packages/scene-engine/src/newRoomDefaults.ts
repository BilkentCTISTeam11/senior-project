/**
 * CV2-19 C: the catalogue products a new room starts with (owner answers 2026-11-08). The canonical derivations live in
 * `@keyif/catalog-manifest/new-room-defaults` (the web app does not depend on it), so these literals mirror them; the API spec
 * `apps/api/src/catalog/new-room-defaults.spec.ts` pins each one to its derivation and to the seed data.
 *
 * Each surface also carries the built-in library `key` a MaterialRef needs next to its `productId`: the key is the fallback the
 * editor draws when the product is unavailable (and what the autosave fallback restores), exactly as a picker pick keeps the
 * previous key (`productSurfaceRef`).
 */
export interface NewRoomSurfaceDefault {
  readonly productId: string;
  /** The catalogue `productKey` (`<source>:<assetId>`) the id derives from. */
  readonly productKey: string;
  /** The built-in material key stored in the MaterialRef (`floor/oak-light`, `wall/paint-white`). */
  readonly key: string;
}

/** İç Cephe Boyası – Kar Beyazı (w1a, 250 TRY/L), `uuid5("surface:renoda-paint:kar-beyazi:product")`. */
export const DEFAULT_WALL_SURFACE_PRODUCT_ID = 'c51ed28f-2b14-50e0-998b-78704c18e4e9';
/** Lamine Görünüm Parke – Açık Meşe Tonu (w1b, 1150 TRY/m²), `uuid5("surface:polyhaven:laminate-floor-02:product")`. */
export const DEFAULT_FLOOR_SURFACE_PRODUCT_ID = 'cf98bd48-181e-5328-85e8-e6d207f7cbc8';
/** Amerikan Panel Kapı 6 Panel, Beyaz Saten, 86 cm (g1a model `kapi-amerikan6-beyaz-86`, 5500 TRY). */
export const DEFAULT_DOOR_PRODUCT_ID = '96f4bae6-0b43-584c-a91e-ff899b3ddc14';

/** The other two leaf widths of the default door's size family (g1a `amerikan6-beyaz`), for scan rooms (see `doorChoice`). */
export const DEFAULT_DOOR_76_PRODUCT_ID = '81009dab-c850-51aa-b4e6-6437aa0ca740';
export const DEFAULT_DOOR_96_PRODUCT_ID = '5aad5b21-5fb1-597c-bc7b-52adafacd20a';
/** The three members by leaf width (cm); the 86 is the default. Ordered by width. */
export const DEFAULT_DOOR_FAMILY_PRODUCT_IDS: readonly string[] = Object.freeze([
  DEFAULT_DOOR_76_PRODUCT_ID,
  DEFAULT_DOOR_PRODUCT_ID,
  DEFAULT_DOOR_96_PRODUCT_ID,
]);

/** The scene's built-in keys (the `SceneDocumentSchema` defaults), restored when a default product is refused on save. */
export const BUILTIN_FLOOR_KEY = 'floor/oak-light';
export const BUILTIN_WALL_KEY = 'wall/paint-white';

export const DEFAULT_WALL_SURFACE: NewRoomSurfaceDefault = Object.freeze({
  productId: DEFAULT_WALL_SURFACE_PRODUCT_ID,
  productKey: 'renoda-paint:kar-beyazi',
  key: BUILTIN_WALL_KEY,
});
export const DEFAULT_FLOOR_SURFACE: NewRoomSurfaceDefault = Object.freeze({
  productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
  productKey: 'polyhaven:laminate-floor-02',
  key: BUILTIN_FLOOR_KEY,
});

/** The default product ids a scene may carry that autosave can swap back to the built-ins (CV2-19 C step 3). */
export const NEW_ROOM_SURFACE_PRODUCT_IDS: readonly string[] = Object.freeze([
  DEFAULT_WALL_SURFACE_PRODUCT_ID,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
]);

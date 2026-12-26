/**
 * CV3-01a Part D — scene capabilities. A key names a scene feature an older client cannot round-trip: it would drop
 * the fields on its next save. Clients declare what they support in the `X-Scene-Capabilities` request header
 * (absent = none); the API refuses a design write with 409 `SCENE_CAPABILITY_REQUIRED` when the stored or the
 * submitted scene needs a key the client did not declare. CV2-04 and CV2-10 add their keys here.
 */
import { designZoneFamilies, designZoneFinish, hasUnknownDesignZone, sceneUsesLightLines, sceneUsesWallTreatments } from './designZones';
import { isEmptyElectrical } from './electrical';
import { isExternalProductId } from './externalItems';
import { isLegacyBaseboard, type SceneDocument } from './index';

/** LV-8 ADR-1 §4.3: true when any material-like value of the scene carries a free `colorHex`. */
export function sceneUsesColorHex(
  scene: Partial<Pick<SceneDocument, 'floor' | 'defaultWall' | 'walls' | 'ceiling' | 'structureFinishes' | 'designZones'>>,
): boolean {
  const has = (value: { colorHex?: string } | undefined): boolean => value?.colorHex !== undefined;
  return (
    (scene.designZones ?? []).some((zone) => has(designZoneFinish(zone))) ||
    has(scene.floor) ||
    has(scene.defaultWall) ||
    has(scene.ceiling) ||
    (scene.walls ?? []).some((wall) => has(wall.material)) ||
    (scene.structureFinishes ?? []).some((finish) => has(finish.material))
  );
}

export const SCENE_CAPABILITIES = ['custom-furniture-v1', 'custom-furniture-v2', 'custom-furniture-v3', 'modular-v1', 'modular-v2', 'recess-ceiling-v1', 'item-params-v1', 'item-host-v1', 'curtain-layers-v1', 'skirting-v1', 'material-color-v1', 'design-zones-v1', 'design-walls-v1', 'design-openings-v1', 'design-wall-openings-v1', 'match-origin-v1', 'storage-shelf-v1', 'wall-treatments-v1', 'saved-cameras-v1', 'light-profiles-v1', 'light-lines-v1', 'bedding-fold-v1', 'bedding-drape-v1', 'saved-cameras-v2', 'external-products-v1', 'electrical-points-v1'] as const;
export type SceneCapability = (typeof SCENE_CAPABILITIES)[number];

/**
 * ADR §5.5: a layer entry of a kind this build does not know. Not a `SceneCapability` (no client can declare a future key):
 * the API answers 409 `SCENE_CAPABILITY_REQUIRED {missing: ['design-zones-future']}` on save and check, the share copy is
 * refused, and the web opens such a design read-only.
 */
export const DESIGN_ZONES_FUTURE = 'design-zones-future' as const;
export const undeclarableSceneCapabilities = (scene: Partial<Pick<SceneDocument, 'designZones'>>): (typeof DESIGN_ZONES_FUTURE)[] =>
  hasUnknownDesignZone(scene) ? [DESIGN_ZONES_FUTURE] : [];

/** The server and web feature flags that gate new or changed scene content, one per feature (MOD-1a §2.3). */
export type FeatureFlagKey = 'CUSTOM_FURNITURE_ENABLED' | 'CUSTOM_STORAGE_ENABLED' | 'MODULAR_ENABLED' | 'RECESS_ENABLED' | 'ITEM_PARAMS_ENABLED' | 'CURTAIN_LAYERS_ENABLED' | 'SKIRTING_ENABLED' | 'MATERIAL_COLOR_ENABLED' | 'DESIGN_ZONES_ENABLED' | 'DESIGN_WALLS_ENABLED' | 'DESIGN_OPENINGS_ENABLED' | 'DESIGN_WALL_OPENINGS_ENABLED' | 'ROOM_MATCH_ENABLED' | 'WALL_TREATMENTS_ENABLED' | 'SAVED_CAMERAS_ENABLED' | 'LIGHT_PROFILES_ENABLED' | 'LIGHT_LINES_ENABLED' | 'BEDDING_DRAPE_ENABLED' | 'EXTERNAL_PRODUCTS_ENABLED' | 'ELECTRICAL_PLAN_ENABLED';

/** The flag each capability's content is gated by; every capability has one (a test asserts it). */
export const SCENE_CAPABILITY_FLAGS: Readonly<Record<SceneCapability, FeatureFlagKey>> = {
  'custom-furniture-v1': 'CUSTOM_FURNITURE_ENABLED',
  'custom-furniture-v2': 'CUSTOM_FURNITURE_ENABLED',
  'custom-furniture-v3': 'CUSTOM_STORAGE_ENABLED',
  'modular-v1': 'MODULAR_ENABLED',
  'modular-v2': 'MODULAR_ENABLED',
  'recess-ceiling-v1': 'RECESS_ENABLED',
  'item-params-v1': 'ITEM_PARAMS_ENABLED',
  'item-host-v1': 'ITEM_PARAMS_ENABLED',
  'curtain-layers-v1': 'CURTAIN_LAYERS_ENABLED',
  'skirting-v1': 'SKIRTING_ENABLED',
  'match-origin-v1': 'ROOM_MATCH_ENABLED',
  'material-color-v1': 'MATERIAL_COLOR_ENABLED',
  'design-zones-v1': 'DESIGN_ZONES_ENABLED',
  'design-walls-v1': 'DESIGN_WALLS_ENABLED',
  'design-openings-v1': 'DESIGN_OPENINGS_ENABLED',
  'design-wall-openings-v1': 'DESIGN_WALL_OPENINGS_ENABLED',
  'storage-shelf-v1': 'CUSTOM_STORAGE_ENABLED',
  'wall-treatments-v1': 'WALL_TREATMENTS_ENABLED',
  'saved-cameras-v1': 'SAVED_CAMERAS_ENABLED',
  'light-profiles-v1': 'LIGHT_PROFILES_ENABLED',
  'light-lines-v1': 'LIGHT_LINES_ENABLED',
  'bedding-fold-v1': 'BEDDING_DRAPE_ENABLED',
  'bedding-drape-v1': 'BEDDING_DRAPE_ENABLED',
  'saved-cameras-v2': 'SAVED_CAMERAS_ENABLED',
  'external-products-v1': 'EXTERNAL_PRODUCTS_ENABLED',
  'electrical-points-v1': 'ELECTRICAL_PLAN_ENABLED',
};

/** Request header carrying the client's comma-separated capability keys. */
export const SCENE_CAPABILITIES_HEADER = 'X-Scene-Capabilities';

/**
 * The capabilities a scene needs to be saved without loss, in `SCENE_CAPABILITIES` order. CV3-03 (ADR-03-1):
 * `custom-furniture-v1` means "round-trips the CV3 scene fields as of 03" (runs in the frame-independent shape,
 * `runOffset`); any later CV3 field gets a new key. CV3-04 (ADR-04-1): `custom-furniture-v2` adds `KitchenRun.worktop`;
 * a scene with a run that has one needs both keys. CV3-09 (§3.5): `custom-furniture-v3` when an item's `config` carries a
 * storage `interior`; such a scene needs `v1` and `v3`. MOD-1a: `modular-v1` when the scene has a composition record or
 * an item with `compositionId`. CV2-04g: `recess-ceiling-v1` when the scene holds a recessed ceiling spot; the scene alone cannot
 * know products, so the caller (server `catalogFor`, web `productDimsOf`) passes the ids of its eligible CIRCLE ceiling
 * guests as `recessedCeilingItemIds`. The argument defaults to empty, so every existing caller is unchanged.
 * CV2-16e0a: `item-params-v1` when an item has `params`, `item-host-v1` when one has `host`.
 * CV2-21: `curtain-layers-v1` when a curtain rail has `layers` (an older client would strip the key on save).
 * CV2-25a1: `skirting-v1` when the baseboard has any of `profile`, `productId`, `variantId`, `matchFloor`, `wallOverrides`
 * (an older client strips them; a plain `{key, height, thickness}` baseboard needs nothing).
 * MOD-7 7b: `modular-v2` when a composition module has a `pose` (a free member such as an ottoman); such a scene needs both
 * modular keys.
 * M9-4 P1c: `match-origin-v1` when an item has `origin: 'MATCH'` (placed by the scan-to-editor matcher; an older client's schema refuses the value).
 * 66-E E1: `bedding-fold-v1` when an item has `fold` (an older client would strip it and turn a folded duvet into a draped one);
 * `bedding-drape-v1` when the scene holds a draped duvet or bedspread, which the scene alone cannot know: the caller passes the ids
 * (`drapedBeddingItemIds`) as `drapedBeddingItemIds`, exactly like the recess ids. Both are gated by `BEDDING_DRAPE_ENABLED`.
 * LV-8 ADR-1 stage 1a: `material-color-v1` when any material-like value carries `colorHex` (`sceneUsesColorHex`): floor,
 * defaultWall, walls, ceiling, structureFinishes. The baseboard colour is stage 1a.2 (after CV2-25 sign-off).
 * LV-8 ADR-1 stage 1b: one key per content family of `designZones` (§5.1): `design-zones-v1` (FLOOR_ZONE, CEILING_PRESET),
 * `design-walls-v1` (WALL_ZONE, NEW_WALL, JOINERY), `design-openings-v1` (CEILING_OPENING or a DesignOpening anywhere), LV-8f-4 `design-wall-openings-v1` (WALL_OPENING). A zone
 * colour (`finish.colorHex`) also needs `material-color-v1`. A kind this build does not know cannot be a key: see
 * `DESIGN_ZONES_FUTURE` (`hasUnknownDesignZone`).
 * CV3-09s: `storage-shelf-v1` when an item has `shelf` (a guest on a lower shelf of a storage module; an older client strips the key and the
 * guest would fail `base-height`).
 * CV3-10: `wall-treatments-v1` when a wall zone has `panel` or `recesses`, or `lighting.builtInLedOn` is set (an older client strips them). Such a
 * zone is a WALL_ZONE, so it needs `design-walls-v1` too.
 * S1-01: `saved-cameras-v1` when `cameras` is non-empty (an older client strips the key on save). v1-7a: `saved-cameras-v2` too when one of
 * them has `verticalShift` (an older client would keep the camera and strip its shift).
 * CV3-11: `light-lines-v1` when the layer holds a LIGHT_LINE or STAIR_LIGHT, or a recess with `ledSides` / `ledShelves` / `backGlow` (`sceneUsesLightLines`);
 * a recess extra also needs `design-walls-v1` and `wall-treatments-v1` (it is a WALL_ZONE recess). A light line alone needs only this key.
 * PRO-V1-8: `external-products-v1` when an item has an `external:` product id or an `external` block (an older client strips the block).
 * PRO-V2-12: `electrical-points-v1` when `electrical` holds a point, a control or a `notLights` entry (an older client strips the field).
 */
export function requiredSceneCapabilities(
  scene: Pick<SceneDocument, 'items' | 'kitchenRuns' | 'compositions' | 'curtainRails' | 'baseboard'> &
    Partial<Pick<SceneDocument, 'floor' | 'defaultWall' | 'walls' | 'ceiling' | 'structureFinishes' | 'designZones' | 'lighting' | 'cameras' | 'electrical'>>,
  recessedCeilingItemIds: ReadonlySet<string> = new Set(),
  drapedBeddingItemIds: ReadonlySet<string> = new Set(),
): SceneCapability[] {
  const custom =
    (scene.kitchenRuns?.length ?? 0) > 0 ||
    scene.items.some(
      (item) => item.config !== undefined || item.runId !== undefined || item.slot !== undefined || item.runOffset !== undefined,
    );
  const modular = (scene.compositions?.length ?? 0) > 0 || scene.items.some((item) => item.compositionId !== undefined);
  const posed = modular && (scene.compositions?.some((c) => c.modules.some((m) => m.pose !== undefined)) ?? false);
  const recessCeiling = scene.items.some((item) => recessedCeilingItemIds.has(item.id));
  const params = scene.items.some((item) => item.params !== undefined);
  const host = scene.items.some((item) => item.host !== undefined);
  const curtainLayers = scene.curtainRails?.some((rail) => rail.layers !== undefined) ?? false;
  const skirting = !isLegacyBaseboard(scene.baseboard);
  const materialColor = sceneUsesColorHex(scene);
  const layer = designZoneFamilies(scene);
  const interior = scene.items.some((item) => item.config?.interior !== undefined);
  const worktop = custom && (scene.kitchenRuns?.some((run) => run.worktop !== undefined) ?? false);
  const matched = scene.items.some((item) => item.origin === 'MATCH');
  const shelf = scene.items.some((item) => item.shelf !== undefined);
  const wallTreatments = sceneUsesWallTreatments(scene);
  const cameras = (scene.cameras?.length ?? 0) > 0;
  const shiftedCamera = scene.cameras?.some((camera) => camera.verticalShift !== undefined) ?? false;
  const lightProfiles = scene.lighting?.fixtures?.some((fixture) => fixture.profileId !== undefined) ?? false;
  const lightLines = sceneUsesLightLines(scene);
  const fold = scene.items.some((item) => item.fold !== undefined);
  const draped = scene.items.some((item) => drapedBeddingItemIds.has(item.id));
  const external = scene.items.some((item) => item.external !== undefined || isExternalProductId(item.productId));
  const electrical = scene.electrical !== undefined && !isEmptyElectrical(scene.electrical);
  const needed = new Set<SceneCapability>([
    ...(custom ? (['custom-furniture-v1'] as const) : []),
    ...(worktop ? (['custom-furniture-v2'] as const) : []),
    ...(interior ? (['custom-furniture-v3'] as const) : []),
    ...(modular ? (['modular-v1'] as const) : []),
    ...(posed ? (['modular-v2'] as const) : []),
    ...(recessCeiling ? (['recess-ceiling-v1'] as const) : []),
    ...(params ? (['item-params-v1'] as const) : []),
    ...(host ? (['item-host-v1'] as const) : []),
    ...(curtainLayers ? (['curtain-layers-v1'] as const) : []),
    ...(skirting ? (['skirting-v1'] as const) : []),
    ...(matched ? (['match-origin-v1'] as const) : []),
    ...(materialColor ? (['material-color-v1'] as const) : []),
    ...(layer.zones ? (['design-zones-v1'] as const) : []),
    ...(layer.walls ? (['design-walls-v1'] as const) : []),
    ...(layer.openings ? (['design-openings-v1'] as const) : []),
    ...(layer.wallOpenings ? (['design-wall-openings-v1'] as const) : []),
    ...(shelf ? (['storage-shelf-v1'] as const) : []),
    ...(wallTreatments ? (['wall-treatments-v1'] as const) : []),
    ...(cameras ? (['saved-cameras-v1'] as const) : []),
    ...(shiftedCamera ? (['saved-cameras-v2'] as const) : []),
    ...(lightProfiles ? (['light-profiles-v1'] as const) : []),
    ...(lightLines ? (['light-lines-v1'] as const) : []),
    ...(fold ? (['bedding-fold-v1'] as const) : []),
    ...(draped ? (['bedding-drape-v1'] as const) : []),
    ...(external ? (['external-products-v1'] as const) : []),
    ...(electrical ? (['electrical-points-v1'] as const) : []),
  ]);
  return SCENE_CAPABILITIES.filter((key) => needed.has(key));
}

/** The keys of an `X-Scene-Capabilities` header value; absent or empty is none, unknown keys are kept (and ignored). */
export function parseSceneCapabilities(header: string | string[] | undefined): Set<string> {
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  return new Set(value.split(',').map((key) => key.trim()).filter(Boolean));
}

import { lightSpecOf, SPOT_DEFAULT_ANGLE_DEG, washGeometry, type LightSpec } from '@keyif/scene-engine';
import { type FixtureLight, type LightOptic, type RoomDocument } from '@keyif/scene-schema';

/**
 * CV2-20 20d: what the editor offers for a spot. Light data is never shown in the product list or on cards (owner rule 1): it lives only in
 * the selection toolbar and the Lighting sheet of a placed spot, and only for what THIS product accepts (`LIGHT_SPEC_BY_PRODUCT_ID`).
 */

/**
 * The render capability flag (spec 14.11, 14.16.6): OVAL and WASH draw as the bare spot until 20b mounts their cookies, so their chips
 * stay hidden while it is `false`. 20b turned it on once the cookie render, the K budget and the link guard were in.
 *
 * (Review L3) A constant of the build and the session, not a toggle: the chips, `resolveLights` (its cache key) and the viewport's arming read it
 * when they render, and nothing re-renders them when it changes. Only the tests flip it, before they mount.
 */
export const renderCapabilities: { cookieOptics: boolean } = { cookieOptics: true };

export type AccessoryOptic = Exclude<LightOptic, 'CLEAR'>;
/** The chips' order in the Lighting sheet. */
export const OPTIC_ORDER: readonly AccessoryOptic[] = ['OPAL', 'SPREAD', 'HONEYCOMB', 'OVAL', 'WASH'];
const COOKIE_OPTICS: ReadonlySet<AccessoryOptic> = new Set<AccessoryOptic>(['OVAL', 'WASH']);

/** The accessory optics the editor offers for a product: what it accepts, without the cookie ones while the render cannot draw them. */
export function offeredOptics(productId: string, spec: LightSpec | undefined = lightSpecOf(productId)): AccessoryOptic[] {
  if (!spec) return [];
  return OPTIC_ORDER.filter(
    (optic) => spec.accepts.includes(optic) && (renderCapabilities.cookieOptics || !COOKIE_OPTICS.has(optic)),
  );
}

/**
 * The beam (FULL angle, degrees) an entry shows: its `beam`, else twice the legacy half-angle (an item at 50 shows 100), capped at 150.
 * A display migration only: nothing is written until the user edits.
 */
export function displayBeam(entry: Pick<FixtureLight, 'beam' | 'angle'> | undefined): number {
  if (entry?.beam !== undefined) return entry.beam;
  return Math.min(150, Math.round(2 * (entry?.angle ?? SPOT_DEFAULT_ANGLE_DEG) * 10) / 10);
}

/** Whether a spot at the item's place can take the wall-washer now (within reach of an outer wall); only meaningful for a ceiling item. */
export function washAvailable(
  room: Pick<RoomDocument, 'floorPolygon'> | null | undefined,
  item: { anchor: string; position: { x: number; y: number; z: number } },
): boolean {
  return !!room && washGeometry(room, item, [item.position.x, item.position.y, item.position.z]) !== null;
}

/** The i18n key of a beam chip: narrow (24 or less), medium (60), wide (100 or more) carry a word, the rest only the angle. */
export function beamLabelKey(deg: number): 'editor.beamNarrow' | 'editor.beamMedium' | 'editor.beamWide' | 'editor.beamPlain' {
  if (deg <= 24) return 'editor.beamNarrow';
  if (deg === 60) return 'editor.beamMedium';
  if (deg >= 100) return 'editor.beamWide';
  return 'editor.beamPlain';
}

/** The CCT chip label key for a Kelvin value of a product's list (2700, 4000, 5500 and 6500 carry a word, 3000 only the value). */
export function cctLabelKey(kelvin: number): string | null {
  const keys: Record<number, string> = {
    2700: 'editor.warm',
    3000: 'editor.cct3000',
    4000: 'editor.neutral',
    5500: 'editor.cool',
    6500: 'editor.cct6500',
  };
  return keys[kelvin] ?? null;
}

/**
 * Whether the scene has a spot that can wear a cookie (its product accepts OVAL or WASH) and the renderer can draw them. Cookie maps are
 * mounted from the first frame of such a scene, so picking an optic never adds a map to an unmapped light (spec 14.16.1 item 4).
 */
export function sceneCanWearCookie(
  scene: { items: readonly { productId: string }[] } | null | undefined,
  products: Record<string, { fixtureType: string }>,
): boolean {
  if (!renderCapabilities.cookieOptics || !scene) return false;
  return scene.items.some((item) => {
    if (products[item.productId]?.fixtureType !== 'SPOT') return false;
    const spec = lightSpecOf(item.productId);
    return !!spec && (spec.accepts.includes('OVAL') || spec.accepts.includes('WASH'));
  });
}

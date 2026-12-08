import { useMemo } from 'react';
import {
  DEFAULT_FIXTURE_COLOR,
  DEFAULT_FIXTURE_INTENSITY,
  type DeviceTier,
  type FixtureDims,
  fixtureEmission,
  lightBudget,
  litIdsOf,
  productDimsOf,
  type ResolvedFixtureLight,
  resolveFixtureLights,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { deviceTier } from '../../lib/device';
import { type EditorProduct } from '../editor.api';
import { renderCapabilities } from '../lightOptics';

/**
 * The fixture-relevant facts of every product, the input `resolveFixtureLights` / `litFixtureIds` read. CV2-16e0b: derived
 * from the shared `productDimsOf` (the same size as the editor's dims, geometric bounds included), carrying the stretch
 * axes and kit, so a stretched LINEAR strip reaches the light count through `itemDims`.
 */
export function fixtureDimsOf(products: Record<string, EditorProduct>): Map<string, FixtureDims> {
  return new Map(
    Object.values(products).map((product) => {
      const dims = productDimsOf(product);
      return [
        product.id,
        {
          productId: product.id,
          fixtureType: product.fixtureType as FixtureDims['fixtureType'],
          width: dims.width,
          depth: dims.depth,
          height: dims.height,
          anchorType: product.anchorType,
          ...(dims.paramAxes ? { paramAxes: dims.paramAxes, kit: dims.kit ?? null, paramMeta: dims.paramMeta } : {}),
        },
      ];
    }),
  );
}

interface ResolvedLights {
  resolved: ResolvedFixtureLight[];
  litIds: ReadonlySet<string>;
}

let cacheKey: readonly unknown[] | null = null;
let cacheValue: ResolvedLights = { resolved: [], litIds: new Set() };

/**
 * The resolved lights and the lit set of a scene (at most `interiorSlots`; both tiers use the same count). One single-entry cache
 * shared by the viewport lights, the per-item `lit` flag, the toolbar marker and the Lamps list: a scene change resolves ONCE,
 * however many components ask (CV2-14 review 7).
 */
export function resolveLights(
  room: RoomDocument | null | undefined,
  scene: SceneDocument | null | undefined,
  products: Record<string, EditorProduct>,
  tier: DeviceTier,
): ResolvedLights {
  if (!room || !scene) return { resolved: [], litIds: new Set() };
  const cookieOptics = renderCapabilities.cookieOptics;
  const key = [room, scene, products, tier, cookieOptics];
  if (cacheKey && cacheKey.every((value, index) => value === key[index])) return cacheValue;
  const resolved = resolveFixtureLights({
    room,
    scene,
    fixtures: fixtureDimsOf(products),
    defaults: { color: DEFAULT_FIXTURE_COLOR, intensity: DEFAULT_FIXTURE_INTENSITY },
    budget: lightBudget(tier),
    // CV2-20 20b: OVAL / WASH resolve into cookie lights only while the renderer can draw them.
    ...(cookieOptics ? { cookieOptics } : {}),
  });
  cacheKey = key;
  // CV2-16a: a merged spot light is lit for all its members.
  cacheValue = { resolved, litIds: litIdsOf(resolved) };
  return cacheValue;
}

/** The real device tier of this session (read once, like `Lights`). */
export const sessionTier = (): DeviceTier =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? deviceTier() : 'desktop';

export function useResolvedLights(
  room: RoomDocument | null | undefined,
  scene: SceneDocument | null | undefined,
  products: Record<string, EditorProduct>,
  tier: DeviceTier = sessionTier(),
): ResolvedLights {
  return useMemo(
    () => resolveLights(room, scene, products, tier),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the cookie flag is module state the resolution reads
    [room, scene, products, tier, renderCapabilities.cookieOptics],
  );
}

/**
 * The `PlacedItemMesh` props a fixture needs: on (glow) and the glow strength/colour. S1-03b: there is no "lit" any more (no fixture is a
 * light object in the live view); every switched-on fixture glows the same way.
 */
export function fixtureProps(
  product: Pick<EditorProduct, 'fixtureType' | 'categorySlug'>,
  override: { on?: boolean; intensity?: number; colorTemp?: number } | undefined,
) {
  const emission = fixtureEmission(product.fixtureType, product.categorySlug, override);
  return {
    emitsLight: emission.on,
    glowStrength: emission.strength,
    glowColor: emission.color,
    glowBrightness: emission.brightness,
  };
}

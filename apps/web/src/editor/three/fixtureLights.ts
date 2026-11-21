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

/** The ids of the fixtures that really cast light: the single source for the viewport (`lit`), the list badge and the toolbar. */
export function useLitFixtureIds(
  room: RoomDocument | null | undefined,
  scene: SceneDocument | null | undefined,
  products: Record<string, EditorProduct>,
  tier?: DeviceTier,
): ReadonlySet<string> {
  return useResolvedLights(room, scene, products, tier).litIds;
}

/** The `PlacedItemMesh` props a fixture needs: on (glow), lit (a real light slot: no own shadow) and the glow strength/colour. */
export function fixtureProps(
  product: Pick<EditorProduct, 'fixtureType' | 'categorySlug'>,
  override: { on?: boolean; intensity?: number; colorTemp?: number } | undefined,
  lit: boolean,
) {
  const emission = fixtureEmission(product.fixtureType, product.categorySlug, override);
  return {
    emitsLight: emission.on,
    lit: emission.on && lit,
    glowStrength: emission.strength,
    glowColor: emission.color,
    glowBrightness: emission.brightness,
  };
}

/**
 * The slots whose point/spot light casts a shadow. `standard`: the engine's choice (the first `interiorShadows` slots). `high`: an
 * area light never casts, so its shadow goes to the next real (point/spot) light instead of being wasted. Only slots with a real
 * light get one: such a light renders its map every frame on desktop, so a newly assigned caster never draws from an unrendered map.
 */
export function shadowSlotsOf(
  resolved: ResolvedFixtureLight[],
  areaLights: boolean,
  interiorShadows: number,
): ReadonlySet<number> {
  // Captured lights (M9-1c2-c) sit at slots >= interiorShadows, so they never change this set.
  if (!areaLights) return new Set(Array.from({ length: interiorShadows }, (_, slot) => slot));
  return new Set(
    resolved
      .filter((light) => !drawnAsArea(light, true) && light.captured !== true)
      .slice(0, interiorShadows)
      .map((light) => light.slot),
  );
}

/** True when a resolved light is drawn by its area light (desktop `high`): a PANEL/LINEAR light with an emitting face. */
export const drawnAsArea = (light: ResolvedFixtureLight | undefined, areaLights: boolean) =>
  areaLights && light?.area !== undefined;

/** The resolved light that drives a slot (slots can skip numbers: captured lights start after the shadow slots). */
export const lightAtSlot = (resolved: readonly ResolvedFixtureLight[], slot: number) =>
  resolved.find((light) => light.slot === slot);

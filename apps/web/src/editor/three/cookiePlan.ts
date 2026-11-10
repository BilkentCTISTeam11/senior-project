import {
  INTERIOR_SLOTS,
  type ResolvedFixtureLight,
  WASH_FALLBACK_PENUMBRA,
} from '@keyif/scene-engine';

/**
 * CV2-20 20b (spec 14.3, 14.16.1): which of the `INTERIOR_SLOTS` spot-light elements carry a map, and which light each one draws.
 *
 * Every viewport mounts the same SIX pointLight/spotLight element pairs (`FixtureSlot`). While cookies are armed exactly `k` of the spot elements
 * carry a map (a padded white one unless a cookie light stands there), always the LAST `k` elements: they sit past the shadow casters (the first
 * `interiorShadows`), so `numSpotLightMaps` and `numSpotLightShadowsWithMaps`, both part of three's program key, never change when the user picks
 * an optic: picking only swaps a texture on a map that already exists (no recompile, spec 14.16.1 item 4).
 *
 * A cookie light is moved onto a map element by swapping it with the light that stood there (its `slot` becomes the element index, so the
 * shadow casters follow the elements). Cookie lights beyond `k` degrade to a plain cone. With no cookie light the plan is the identity.
 */
export type CookieMap =
  | { kind: 'pad' }
  | { kind: 'oval' }
  | { kind: 'wash'; distance: number; height: number; halfAngle: number };

export interface CookiePlan {
  /** What each element draws (`undefined` = parked). `slot` is the element index. */
  lights: (ResolvedFixtureLight | undefined)[];
  /** The map of each element, `undefined` where the element carries none. */
  maps: (CookieMap | undefined)[];
}

export function planCookieElements(
  resolved: readonly ResolvedFixtureLight[],
  k: number,
  slots = INTERIOR_SLOTS,
): CookiePlan {
  const count = Math.max(0, Math.min(slots, Math.floor(k)));
  const lights: (ResolvedFixtureLight | undefined)[] = Array.from(
    { length: slots },
    (_, slot) => resolved[slot],
  );
  const maps: (CookieMap | undefined)[] = Array.from({ length: slots }, () => undefined);
  if (count === 0) {
    // Not armed: a cookie light draws as the plain cone it falls back to.
    return { lights: lights.map((l) => (l ? plain(l) : l)), maps };
  }
  const first = slots - count;
  // The cookie lights that get a map: the first `count` in slot order; the others degrade.
  let granted = 0;
  const wears = new Set<number>();
  lights.forEach((light, index) => {
    if (light?.cookie && granted < count) {
      granted += 1;
      wears.add(index);
    }
  });
  const result = lights.map((light, index) =>
    light && light.cookie && !wears.has(index) ? plain(light) : light,
  );
  // Swap each map-less cookie light onto a free map element.
  const holders = new Set([...wears].filter((index) => index >= first));
  for (const index of [...wears].filter((i) => i < first)) {
    let target = -1;
    for (let j = slots - 1; j >= first; j -= 1)
      if (!holders.has(j)) {
        target = j;
        break;
      }
    [result[index], result[target]] = [result[target], result[index]];
    holders.add(target);
  }
  const placed = result.map((light, index) =>
    light ? ({ ...light, slot: index } as ResolvedFixtureLight) : light,
  );
  for (let index = first; index < slots; index += 1) {
    const light = placed[index];
    maps[index] =
      light?.cookie === 'oval'
        ? { kind: 'oval' }
        : light?.cookie === 'wash' && light.cookieWash
          ? { kind: 'wash', ...light.cookieWash }
          : { kind: 'pad' };
  }
  return { lights: placed, maps };
}

/** A cookie light without its map: a plain cone (an oval is its cone of the half-angle; a wash keeps its aim and soft edge, without the gradient). */
function plain(light: ResolvedFixtureLight): ResolvedFixtureLight {
  const { cookie, cookieWash: _wash, ...rest } = light;
  // A wash without its gradient is the aimed cone with the soft edge of spec 14.3 (the near-hard edge needs the cookie's side fade).
  return (
    cookie === 'wash' ? { ...rest, penumbra: WASH_FALLBACK_PENUMBRA } : rest
  ) as ResolvedFixtureLight;
}

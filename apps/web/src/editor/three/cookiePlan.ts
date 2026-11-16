import {
  INTERIOR_SLOTS,
  type ResolvedFixtureLight,
  WASH_FALLBACK_PENUMBRA,
} from '@keyif/scene-engine';

/**
 * Which elements cast a shadow, and as what: a spot or a point light. Computed from the IDENTITY plan (the lights as resolved, before any
 * cookie light is swapped onto a map element), so picking an optic never changes which of an element's two lights casts, and so never changes
 * three's program key (`numPointLightShadows`, `numSpotLightShadows`, which count `castShadow` whatever the intensity). The map elements never
 * cast (a cookie light never casts shadows; `numSpotLightShadowsWithMaps` stays 0). Without cookies this is the legacy assignment.
 *
 * `standard`: the first `interiorShadows` elements; `high` (area lights): the first `interiorShadows` real (non-area) lights, never on a map
 * element. An element whose identity light is a spot casts as a spot; any other (a point light, or empty) as a point light.
 */
export function planShadows(
  resolved: readonly ResolvedFixtureLight[],
  options: { cookieSlots: number; areaLights: boolean; interiorShadows: number },
  slots = INTERIOR_SLOTS,
): { spot: boolean[]; point: boolean[] } {
  const k = Math.max(0, Math.min(slots, Math.floor(options.cookieSlots)));
  const firstMap = slots - k;
  const casters = new Set<number>();
  if (options.areaLights) {
    for (const light of resolved) {
      if (casters.size >= options.interiorShadows) break;
      // M9-1c2-c: a captured light never casts (it never takes a shadow slot).
      if (light.area !== undefined || light.captured === true || light.slot >= firstMap) continue;
      casters.add(light.slot);
    }
  } else {
    for (let slot = 0; slot < firstMap && casters.size < options.interiorShadows; slot += 1)
      casters.add(slot);
  }
  const spot = Array.from({ length: slots }, () => false);
  const point = Array.from({ length: slots }, () => false);
  for (const slot of casters) {
    const identity = atSlot(resolved, slot);
    const drawnAsArea = options.areaLights && identity?.area !== undefined;
    if (!drawnAsArea && identity?.angle !== undefined) spot[slot] = true;
    else point[slot] = true;
  }
  return { spot, point };
}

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
    (_, slot) => atSlot(resolved, slot),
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
  // Swap each map-less cookie light onto a free map element. A captured light (M9-1c2-c) is never swapped down: it could land on a
  // shadow-casting element; without a free element the cookie light degrades to its plain cone.
  const holders = new Set([...wears].filter((index) => index >= first));
  for (const index of [...wears].filter((i) => i < first)) {
    let target = -1;
    for (let j = slots - 1; j >= first; j -= 1)
      if (!holders.has(j) && result[j]?.captured !== true) {
        target = j;
        break;
      }
    if (target < 0) {
      result[index] = plain(result[index]!);
      continue;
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

/** A cookie light without its map: a plain cone (an oval is its cone of the half-angle with the ordinary penumbra; a wash keeps its aim, with the 0.5 soft edge, without the gradient). */
function plain(light: ResolvedFixtureLight): ResolvedFixtureLight {
  if (!light.cookie) return light;
  const { cookie, cookieWash: _wash, ...rest } = light;
  if (cookie === 'wash') {
    // A wash without its gradient is the aimed cone with the soft edge of spec 14.3 (the near-hard edge needs the cookie's side fade).
    return { ...rest, penumbra: WASH_FALLBACK_PENUMBRA } as ResolvedFixtureLight;
  }
  // An oval without its cookie is the plain cone of its half-angle with the ordinary soft edge (the near-hard edge needs the cookie's).
  const { penumbra: _penumbra, ...cone } = rest;
  return cone as ResolvedFixtureLight;
}

/**
 * The light drawn by element `slot`. Merge with M9-1c2-c: `resolved` may skip slot numbers (captured lights start at
 * max(item lights, interiorShadows)), so a slot is looked up by its `slot` field, never by array index.
 */
function atSlot(resolved: readonly ResolvedFixtureLight[], slot: number): ResolvedFixtureLight | undefined {
  return resolved.find((light) => light.slot === slot);
}

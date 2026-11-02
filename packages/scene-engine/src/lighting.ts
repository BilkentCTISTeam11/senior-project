import { type AnchorType, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { railAt } from './curtainRails';
import { wallsOf } from './polygon';

export type FixtureType =
  'NONE' | 'CHANDELIER' | 'PENDANT' | 'SPOT' | 'LED_STRIP' | 'FLOOR_LAMP' | 'TABLE_LAMP' | 'SCONCE';
export type DeviceTier = 'desktop' | 'touch';

export interface FixtureDims {
  productId: string;
  fixtureType: FixtureType;
  width: number;
  depth: number;
  height: number;
  anchorType: AnchorType;
}

export interface FixtureProfile {
  heightFactor: number;
  offsetY: number;
  offsetOut: number;
  gain: number;
  distance: number;
  shadowRank: number;
  /**
   * CV2-14b: strength of the fixture body's own glow (`emissiveIntensity` of the base-colour map) while it is switched on.
   * Daylight hides a real lamp's light, so the body itself has to say "on". Tuned from screenshots.
   */
  glow: number;
}

export const FIXTURE_PROFILES: Record<FixtureType, FixtureProfile> = {
  NONE: { heightFactor: 0, offsetY: 0, offsetOut: 0, gain: 0, distance: 0, shadowRank: Infinity, glow: 0 },
  CHANDELIER: {
    heightFactor: 0,
    offsetY: -0.06,
    offsetOut: 0,
    gain: 1,
    distance: 10,
    shadowRank: 0,
    glow: 0.4,
  },
  PENDANT: {
    heightFactor: 0,
    offsetY: -0.05,
    offsetOut: 0,
    gain: 0.8,
    distance: 8,
    shadowRank: 1,
    glow: 0.4,
  },
  // gain 0.5 → 0.9 (task 41): at 0.5 the pool under a 2.6–3 m ceiling was a faint smudge.
  SPOT: {
    heightFactor: 0,
    offsetY: -0.02,
    offsetOut: 0,
    gain: 0.9,
    distance: 6,
    shadowRank: 2,
    glow: 0.3,
  },
  LED_STRIP: {
    heightFactor: 0.5,
    offsetY: 0,
    offsetOut: 0,
    gain: 0.25,
    distance: 3,
    shadowRank: 6,
    glow: 0.3,
  },
  FLOOR_LAMP: {
    heightFactor: 1,
    offsetY: -0.12,
    offsetOut: 0,
    gain: 0.55,
    distance: 6,
    shadowRank: 3,
    glow: 0.4,
  },
  TABLE_LAMP: {
    heightFactor: 1,
    offsetY: -0.08,
    offsetOut: 0,
    gain: 0.35,
    distance: 4,
    shadowRank: 4,
    glow: 0.4,
  },
  SCONCE: {
    heightFactor: 0.6,
    offsetY: 0,
    offsetOut: 0.12,
    gain: 0.3,
    distance: 4,
    shadowRank: 5,
    glow: 0.35,
  },
};

/**
 * CV2-14b: categories whose glow is lower than their fixture type's. Ceiling fans are PENDANT (CV2-14 Q1/Q2) but their
 * blades must not glow like a lampshade. A product without a category slug uses its type's glow.
 */
export const FIXTURE_GLOW_BY_CATEGORY: Readonly<Record<string, number>> = {
  'tavan-vantilatoru': 0.12,
};

/** Ceiling-hung types: the only ones that get the bulb / disc light proxy (CV2-14b). Lamps' bulbs sit inside their shades. */
export const CEILING_PROXY_TYPES: ReadonlySet<FixtureType> = new Set<FixtureType>([
  'CHANDELIER',
  'PENDANT',
  'SPOT',
]);

// Raised from 4 to 6 (task 11, decision: (b)) — most rooms carry more than 4 spots at once. Each
// non-shadow-casting slot is still a real, cheap point/spot light; `LightBudget.interiorShadows`
// (unchanged) is what actually bounds the expensive part (shadow maps).
export const INTERIOR_SLOTS = 6;
/**
 * SPOT fixtures only: default cone half-angle when no per-item override is set. 40° → 50° (task 41):
 * under a 2.8 m ceiling the floor pool grows from ~2.3 m to ~3.3 m radius.
 */
export const SPOT_DEFAULT_ANGLE_DEG = 50;
/**
 * SPOT fixtures only: fixed soft-edge fraction (not user-editable, task 11 decision). 0.4 → 0.25
 * (task 41) so the fully lit core covers more of the cone and the pool has a visible edge.
 */
export const SPOT_PENUMBRA = 0.25;
export const POINT_DECAY = 2;
export const EXTERIOR_DAYLIGHT_INTENSITY = 1.6;
export const DAYLIGHT_WHITE = '#fff6e6';
export const DEFAULT_FIXTURE_COLOR = '#fff2d6';
export const DEFAULT_FIXTURE_INTENSITY = 6;
export const SCENE_BACKGROUND = '#eef0f2';
export const SCENE_BACKGROUND_NIGHT = '#bfc0c0';

/** The canvas outside the room follows the saved exterior mode, including legacy designs. */
export function sceneBackground(lighting: SceneDocument['lighting']): string {
  return resolveExterior(lighting).mode === 'MOON' ? SCENE_BACKGROUND_NIGHT : SCENE_BACKGROUND;
}

/** Orbit used by the draggable sun and moon handle, measured from the room's centre. */
export function sunHandleRadius(span: number): number {
  return Math.max(1.1 * span, 4.5);
}

const LEGACY_PRESETS = {
  DAYLIGHT: {
    sun: EXTERIOR_DAYLIGHT_INTENSITY,
    sunColor: DAYLIGHT_WHITE,
    sunDirection: [0.45, 0.82, 0.35] as [number, number, number],
  },
  WARM_EVENING: {
    sun: 0.4,
    sunColor: '#ffd9a8',
    sunDirection: [0.78, 0.3, 0.55] as [number, number, number],
  },
  COOL_WHITE: {
    sun: 1.1,
    sunColor: '#e8f0ff',
    sunDirection: [0.35, 0.88, -0.3] as [number, number, number],
  },
  DIM: {
    sun: 0.15,
    sunColor: '#c9c9d8',
    sunDirection: [-0.4, 0.55, -0.7] as [number, number, number],
  },
} as const;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const degrees = (radians: number) => (radians * 180) / Math.PI;
const radians = (degreesValue: number) => (degreesValue * Math.PI) / 180;

/** Unit vector from the room centre toward the sun. See ExteriorLightSchema for axis conventions. */
export function sunVector(azimuth: number, elevation: number): [number, number, number] {
  const az = radians(azimuth);
  const el = radians(elevation);
  return [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
}

/** Compass angles for a room-to-sun vector. Azimuth wraps to 0…360 and elevation stays draggable. */
export function sunAngles(vector: readonly [number, number, number]): {
  azimuth: number;
  elevation: number;
} {
  const length = Math.hypot(...vector) || 1;
  const x = vector[0] / length;
  const y = vector[1] / length;
  const z = vector[2] / length;
  const azimuth = ((degrees(Math.atan2(x, -z)) % 360) + 360) % 360;
  return { azimuth, elevation: clamp(degrees(Math.asin(clamp(y, -1, 1))), 5, 90) };
}

/** The legacy DAYLIGHT direction expressed in the editable exterior-light coordinate system. */
export const DEFAULT_EXTERIOR = {
  ...sunAngles(LEGACY_PRESETS.DAYLIGHT.sunDirection),
  intensity: 1,
  mode: 'SUN',
} as const;

/** Gündüz/Gece preset values the "mode" segmented control writes (task 12). */
export const DAY_PRESET = { intensity: DEFAULT_EXTERIOR.intensity, colorTemp: null } as const;
export const NIGHT_PRESET = { intensity: 0.1, colorTemp: 6500 } as const;

export type ExteriorMode = 'SUN' | 'MOON';

export interface ResolvedExterior {
  azimuth: number;
  elevation: number;
  /** User scale where 1 is the original DAYLIGHT directional-light intensity. */
  intensity: number;
  color: string;
  direction: [number, number, number];
  sunIntensity: number;
  /** Which preset the sun handle's look (and the fill-light level) should follow. */
  mode: ExteriorMode;
}

/**
 * Resolves editable exterior settings, while retaining the exact directional-light appearance of
 * documents that still only carry one of the retired lighting presets.
 */
export function resolveExterior(lighting: SceneDocument['lighting']): ResolvedExterior {
  const exterior = lighting.exterior;
  if (exterior) {
    const azimuth = clamp(exterior.azimuth, 0, 360);
    const elevation = clamp(exterior.elevation, 5, 90);
    const intensity = clamp(exterior.intensity, 0, 3);
    return {
      azimuth,
      elevation,
      intensity,
      color: exterior.colorTemp === undefined ? DAYLIGHT_WHITE : kelvinToHex(exterior.colorTemp),
      direction: sunVector(azimuth, elevation),
      sunIntensity: intensity * EXTERIOR_DAYLIGHT_INTENSITY,
      mode: exterior.mode ?? 'SUN',
    };
  }
  const legacy = LEGACY_PRESETS[lighting.preset];
  const angles = sunAngles(legacy.sunDirection);
  return {
    ...angles,
    intensity: legacy.sun / EXTERIOR_DAYLIGHT_INTENSITY,
    color: legacy.sunColor,
    direction: legacy.sunDirection,
    sunIntensity: legacy.sun,
    mode: 'SUN',
  };
}

export interface LightBudget {
  interiorSlots: number;
  interiorShadows: number;
  exteriorShadows: 1;
  shadowMapSize: number;
  /** Task 17: the sun's own map, sized separately from `shadowMapSize` above. One directional
   *  light, one pass per frame — a different cost profile from the interior lamps' cube maps (six
   *  passes each), so the 512 cap those needed does not have to apply here. */
  exteriorShadowMapSize: number;
}

export function lightBudget(tier: DeviceTier): LightBudget {
  return {
    interiorSlots: INTERIOR_SLOTS,
    interiorShadows: tier === 'desktop' ? 2 : 1,
    exteriorShadows: 1,
    // 512 on every tier: each lamp's cube map is redrawn every frame on desktop (six passes), and at
    // 1024 two lamps held an integrated GPU at about 60 fps, dropping frames while a panel scrolled.
    shadowMapSize: 512,
    // Task 17: now that the shell casts real shadows, the sun's single-pass map can afford to be
    // sharper on desktop (10 cm walls need it to avoid acne/leaking at corners); touch stays 512.
    exteriorShadowMapSize: tier === 'desktop' ? 2048 : 512,
  };
}

export interface RoomBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
  height: number;
  radius: number;
}

export function roomBounds(room: RoomDocument): RoomBounds {
  const xs = room.floorPolygon.map((point) => point[0]);
  const zs = room.floorPolygon.map((point) => point[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    cx,
    cz,
    height: room.ceilingHeight,
    radius: Math.hypot(maxX - minX, maxZ - minZ) / 2,
  };
}

export interface ResolvedFixtureLight {
  itemId: string;
  slot: number;
  fixtureType: FixtureType;
  position: [number, number, number];
  color: string;
  intensity: number;
  distance: number;
  decay: number;
  castShadow: boolean;
  /** SPOT only: cone half-angle in radians (three.js SpotLight.angle). */
  angle?: number;
  /** SPOT only: a point on the floor straight below the fixture, for the cone to aim at. */
  target?: [number, number, number];
}

export function resolveFixtureLights(input: {
  room: RoomDocument;
  scene: SceneDocument;
  fixtures: ReadonlyMap<string, FixtureDims>;
  defaults?: { color?: string; intensity?: number };
  budget: LightBudget;
}): ResolvedFixtureLight[] {
  const bounds = roomBounds(input.room);
  const fixtureOverrides = new Map(
    input.scene.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]),
  );
  const candidates = input.scene.items.flatMap((item) => {
    const dims = input.fixtures.get(item.productId);
    if (!dims || !isFixtureType(dims.fixtureType) || dims.fixtureType === 'NONE') return [];
    const override = fixtureOverrides.get(item.id);
    if (override?.on === false) return [];
    const profile = FIXTURE_PROFILES[dims.fixtureType];
    const wall =
      item.wallIndex === undefined ? undefined : wallsOf(input.room.floorPolygon)[item.wallIndex];
    const position: [number, number, number] = [
      item.position.x + (wall?.inwardNormal[0] ?? 0) * profile.offsetOut,
      item.position.y + dims.height * profile.heightFactor + profile.offsetY,
      item.position.z + (wall?.inwardNormal[1] ?? 0) * profile.offsetOut,
    ];
    return [{ item, dims, override, profile, position }];
  });
  candidates.sort((a, b) => {
    const legacy = input.scene.lighting.fixtureItemId;
    const aPriority = a.item.id === legacy ? -1 : a.profile.shadowRank;
    const bPriority = b.item.id === legacy ? -1 : b.profile.shadowRank;
    if (aPriority !== bPriority) return aPriority - bPriority;
    const aDistance = (a.position[0] - bounds.cx) ** 2 + (a.position[2] - bounds.cz) ** 2;
    const bDistance = (b.position[0] - bounds.cx) ** 2 + (b.position[2] - bounds.cz) ** 2;
    if (aDistance !== bDistance) return aDistance - bDistance;
    return a.item.id.localeCompare(b.item.id);
  });
  return candidates.slice(0, input.budget.interiorSlots).map((candidate, slot) => ({
    itemId: candidate.item.id,
    slot,
    fixtureType: candidate.dims.fixtureType,
    position: candidate.position,
    color:
      candidate.override?.colorTemp === undefined
        ? (input.defaults?.color ?? DEFAULT_FIXTURE_COLOR)
        : kelvinToHex(candidate.override.colorTemp),
    intensity:
      (input.defaults?.intensity ?? DEFAULT_FIXTURE_INTENSITY) *
      candidate.profile.gain *
      (candidate.override?.intensity ?? 1),
    distance: candidate.profile.distance,
    decay: POINT_DECAY,
    castShadow: slot < input.budget.interiorShadows,
    ...(candidate.dims.fixtureType === 'SPOT'
      ? {
          angle: radians(clamp(candidate.override?.angle ?? SPOT_DEFAULT_ANGLE_DEG, 10, 90)),
          target: [candidate.position[0], 0, candidate.position[2]] as [number, number, number],
        }
      : {}),
  }));
}

/** The items that really cast light now (at most `budget.interiorSlots`); the rest of the `on` fixtures only glow (CV2-14b/d). */
export function litFixtureIds(input: Parameters<typeof resolveFixtureLights>[0]): Set<string> {
  return new Set(resolveFixtureLights(input).map((light) => light.itemId));
}

/** A fixture type's body glow, lowered by its category when listed in `FIXTURE_GLOW_BY_CATEGORY` (CV2-14b). */
export function fixtureGlow(fixtureType: string, categorySlug?: string): number {
  if (!isFixtureType(fixtureType)) return 0;
  const byCategory = categorySlug === undefined ? undefined : FIXTURE_GLOW_BY_CATEGORY[categorySlug];
  return Math.min(FIXTURE_PROFILES[fixtureType].glow, byCategory ?? Infinity);
}

export interface FixtureEmission {
  on: boolean;
  /** Light colour the body glows in (multiplied with the material's own colour). */
  color: string;
  /** `emissiveIntensity` while on: the type/category glow scaled by the brightness override, clamped to 0…1. */
  strength: number;
  /** The per-item brightness override clamped to 0..1 (the light proxy fades with it); 0 while off. */
  brightness: number;
}

/** Emission of one placed fixture from its type, category and per-item override; `on` follows the override (default on). */
export function fixtureEmission(
  fixtureType: string,
  categorySlug: string | undefined,
  override?: { on?: boolean; intensity?: number; colorTemp?: number },
): FixtureEmission {
  const on = fixtureType !== 'NONE' && isFixtureType(fixtureType) && override?.on !== false;
  return {
    on,
    color: override?.colorTemp === undefined ? DEFAULT_FIXTURE_COLOR : kelvinToHex(override.colorTemp),
    strength: on ? clamp(fixtureGlow(fixtureType, categorySlug) * (override?.intensity ?? 1), 0, 1) : 0,
    brightness: on ? clamp(override?.intensity ?? 1, 0, 1) : 0,
  };
}

function isFixtureType(value: string): value is FixtureType {
  return value in FIXTURE_PROFILES;
}

export interface ExteriorLightParams {
  direction: readonly [number, number, number];
  intensity: number;
  color: string;
}

export function exteriorLight(
  room: RoomDocument,
  params: ExteriorLightParams,
  budget: LightBudget,
) {
  const bounds = roomBounds(room);
  const length = Math.hypot(...params.direction) || 1;
  const direction = params.direction.map((value) => value / length) as [number, number, number];
  const distance = Math.max(6, bounds.radius * 3 + bounds.height);
  const target: [number, number, number] = [bounds.cx, bounds.height / 2, bounds.cz];
  const extent = bounds.radius * 1.25 + 0.5;
  return {
    position: [
      target[0] + direction[0] * distance,
      target[1] + direction[1] * distance,
      target[2] + direction[2] * distance,
    ] as [number, number, number],
    target,
    intensity: params.intensity,
    color: params.color,
    shadow: {
      left: -extent,
      right: extent,
      top: extent,
      bottom: -extent,
      near: 0.5,
      far: distance + bounds.radius * 2 + bounds.height,
      mapSize: budget.exteriorShadowMapSize,
      bias: -0.0005,
      normalBias: 0.03,
    },
  };
}

/** Approximate black-body colour in sRGB, clamped to the supported fixture range. */
export function kelvinToHex(kelvin: number): string {
  const temperature = Math.max(2000, Math.min(6500, kelvin)) / 100;
  let red: number;
  let green: number;
  let blue: number;
  if (temperature <= 66) {
    red = 255;
    green = 99.4708025861 * Math.log(temperature) - 161.1195681661;
    blue = temperature <= 19 ? 0 : 138.5177312231 * Math.log(temperature - 10) - 305.0447927307;
  } else {
    red = 329.698727446 * (temperature - 60) ** -0.1332047592;
    green = 288.1221695283 * (temperature - 60) ** -0.0755148492;
    blue = 255;
  }
  const channel = (value: number) =>
    Math.round(Math.max(0, Math.min(255, value)))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(red)}${channel(green)}${channel(blue)}`;
}

/**
 * Task 57-A: the room's own non-directional base light, in place of the old sky-white hemisphere fill
 * that lit a sealed room's floor as if the ceiling were not there (0.9 by day). Neutral and the same
 * in every camera mode (owner decision 2026-11-02): a room without openings reads dark, and daylight
 * enters only through its windows, glazed doors and open passages (`windowFillLights`). Tuned with the
 * task 57 evidence probe so a sealed 8×6 room's floor stays under 35/255 by day and 15/255 at night
 * while placed products stay readable.
 */
export const INTERIOR_BASE_DAY = 0.15;
export const INTERIOR_BASE_NIGHT = 0.07;
export const INTERIOR_BASE_COLOR = '#ffffff';

/** The base light's intensity for the exterior mode (day or night). */
export function interiorBaseIntensity(mode: ExteriorMode): number {
  return mode === 'MOON' ? INTERIOR_BASE_NIGHT : INTERIOR_BASE_DAY;
}

/** Window fill strength per unit of exterior (sun/moon) intensity, before the facing factor. */
export const WINDOW_FILL_GAIN = 3;
/** The facing factor's floor: the shaded side still sees the sky. Also used for a sun near the zenith. */
export const WINDOW_FILL_MIN_FACING = 0.25;
/** A window with a curtain hanging over it lets this share of its fill through. */
export const WINDOW_FILL_CURTAIN_FACTOR = 0.35;
/** The fill sits this far inside the inner wall face, so it does not light the wall it is on. */
export const WINDOW_FILL_INSET = 0.02;
/** Colour of a fill on the side away from the sun: neutral sky light, not the sun's colour. */
export const SKY_FILL_COLOR = '#e6edf5';

/**
 * Most window fills lit at once. Every RectAreaLight is costly in each lit fragment (desktop 4,
 * touch 2); the largest area × facing win.
 */
export function maxWindowFills(tier: DeviceTier): number {
  return tier === 'desktop' ? 4 : 2;
}

/**
 * Fill slots mounted: `needed` (capped at `max`) rounded up to a bucket of 0, 2 or 4. The number of
 * area lights is part of every lit material's shader, so it only changes (and recompiles them) when
 * a room crosses a bucket; slots left over in the bucket stay at intensity 0.
 */
export const WINDOW_FILL_BUCKETS = [0, 2, 4] as const;
export function windowFillSlots(needed: number, max: number): number {
  const n = Math.max(0, Math.min(needed, max));
  const bucket = WINDOW_FILL_BUCKETS.find((b) => b >= n) ?? 4;
  return Math.min(bucket, Math.max(max, 0));
}

/** A shut glazed door product's fill never drops below this share of a full opening's. */
export const GLAZED_DOOR_MIN_FILL = 0.15;

export interface WindowFillLight {
  openingId: string;
  /** Centre of the light, `WINDOW_FILL_INSET` inside the opening's inner face. */
  position: [number, number, number];
  /** Unit direction the light shines in: the wall's inward normal. */
  direction: [number, number, number];
  /** Rotation about y that turns a light's local −z (its emitting side) to `direction`. */
  rotationY: number;
  width: number;
  height: number;
  intensity: number;
  color: string;
  /** clamp(dot(sun direction in XZ, outward normal), MIN_FACING, 1). */
  facing: number;
}

export interface WindowFillOptions {
  /** Fill slots available (`maxWindowFills`); the largest area × facing win. */
  max: number;
  /** Openings with a fitted door/window product (procedural doors decide glazing from their style). */
  fittedOpeningIds?: ReadonlySet<string>;
  /**
   * Fitted door products whose model has glass, with the glass's share of the opening's area
   * (0..1, from the loaded model's glass bounds). A shut one's fill is scaled by that share,
   * floored at `GLAZED_DOOR_MIN_FILL`; an open one gets the full fill.
   */
  glazedOpenings?: ReadonlyMap<string, number>;
  /** Doors currently standing open (the editor's `openDoors`). */
  openDoors?: Readonly<Record<string, boolean | undefined>>;
  /** Curtain items: item id → width along the wall. A curtain over a window dims its fill. */
  curtains?: ReadonlyMap<string, number>;
  gain?: number;
}

/**
 * Task 57-A: one area-light description per opening that admits daylight, so a window lights the
 * room around it while the shell keeps out the rest: a WINDOW or OPENING always, a procedural DOOR
 * only in its GLAZED style, a fitted door product only when its model has glass (a shut one scaled
 * by its glass share), and any open door.
 * Only the room's own outer-wall openings count (interior-wall openings lead to the same room).
 * Intensity is `gain × exterior intensity × facing`, colour the exterior light's on the sunny side
 * and a neutral sky tint on the other. Empty when the exterior light is off.
 */
export function windowFillLights(
  room: RoomDocument,
  scene: Pick<SceneDocument, 'openings' | 'items' | 'curtainRails'>,
  exterior: Pick<ResolvedExterior, 'direction' | 'sunIntensity' | 'color'>,
  options: WindowFillOptions,
): WindowFillLight[] {
  if (!(exterior.sunIntensity > 0) || options.max <= 0) return [];
  const walls = wallsOf(room.floorPolygon);
  const sunXZ = Math.hypot(exterior.direction[0], exterior.direction[2]);
  const gain = options.gain ?? WINDOW_FILL_GAIN;
  const fills = room.openings.flatMap((opening) => {
    const wall = walls[opening.wallIndex];
    if (!wall) return [];
    if (!admitsDaylight(opening, scene, options)) return [];
    const outward = -(
      sunXZ < 1e-3
        ? 0
        : (exterior.direction[0] * wall.inwardNormal[0] + exterior.direction[2] * wall.inwardNormal[1]) / sunXZ
    );
    const facing = sunXZ < 1e-3 ? WINDOW_FILL_MIN_FACING : clamp(outward, WINDOW_FILL_MIN_FACING, 1);
    const sunny = sunXZ >= 1e-3 && outward > 0;
    const curtained = opening.type === 'WINDOW' && curtainCovers(opening, wall, scene, options.curtains);
    const glassShare = opening.type === 'DOOR' && !options.openDoors?.[opening.id]
      ? options.glazedOpenings?.get(opening.id)
      : undefined;
    const doorFactor = glassShare === undefined ? 1 : clamp(glassShare, GLAZED_DOOR_MIN_FILL, 1);
    const along = opening.offset + opening.width / 2;
    const position: [number, number, number] = [
      wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * WINDOW_FILL_INSET,
      opening.sillHeight + opening.height / 2,
      wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * WINDOW_FILL_INSET,
    ];
    return [
      {
        openingId: opening.id,
        position,
        direction: [wall.inwardNormal[0], 0, wall.inwardNormal[1]] as [number, number, number],
        rotationY: Math.atan2(-wall.inwardNormal[0], -wall.inwardNormal[1]),
        width: opening.width,
        height: opening.height,
        intensity:
          gain * exterior.sunIntensity * facing * doorFactor * (curtained ? WINDOW_FILL_CURTAIN_FACTOR : 1),
        color: sunny ? exterior.color : SKY_FILL_COLOR,
        facing,
      },
    ];
  });
  fills.sort(
    (a, b) =>
      b.width * b.height * b.facing - a.width * a.height * a.facing ||
      a.openingId.localeCompare(b.openingId),
  );
  return fills.slice(0, options.max);
}

function admitsDaylight(
  opening: RoomDocument['openings'][number],
  scene: Pick<SceneDocument, 'openings'>,
  options: WindowFillOptions,
): boolean {
  if (opening.type !== 'DOOR') return true;
  if (options.openDoors?.[opening.id]) return true;
  const finish = (scene.openings ?? []).find((o) => o.openingId === opening.id);
  const fitted = options.fittedOpeningIds
    ? options.fittedOpeningIds.has(opening.id)
    : Boolean(finish?.productId);
  if (fitted) return options.glazedOpenings?.has(opening.id) ?? false;
  return finish?.style === 'GLAZED';
}

/** True when a curtain hangs from a rail on the opening's wall across any part of it. */
function curtainCovers(
  opening: RoomDocument['openings'][number],
  wall: ReturnType<typeof wallsOf>[number],
  scene: Pick<SceneDocument, 'items' | 'curtainRails'>,
  curtains: ReadonlyMap<string, number> | undefined,
): boolean {
  if (!curtains?.size) return false;
  return scene.items.some((item) => {
    const width = curtains.get(item.id);
    if (width === undefined || item.wallIndex !== opening.wallIndex) return false;
    const along =
      (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
    if (!railAt(scene.curtainRails, item.wallIndex, along)) return false;
    return along + width / 2 > opening.offset && along - width / 2 < opening.offset + opening.width;
  });
}

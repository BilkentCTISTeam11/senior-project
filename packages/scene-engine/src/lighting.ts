import {
  type AnchorType,
  type CapturedObject,
  type FixtureLight,
  type LightOptic,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  toCaptureKey,
} from '@keyif/scene-schema';
import type { CurtainLayerRole } from './curtainLayers';
import { layerOfCurtain, openingOfRail, openingTakesCurtainRail, railAt } from './curtainRails';
import { effectiveCapturedObjects } from './capturedEdits';
import { fixtureOn, isDefaultSpot, lumenScale } from './defaultSpotProduct';
import {
  effectiveLook,
  legacyHalfAngleDeg,
  SPOT_MAX_HALF_ANGLE_DEG,
  spotOptics,
  storedLookKey,
  type StoredLook,
} from './spotOptics';
import { placedItemRotationY } from './geometry';
import { ovalAim, washGeometry, type WashGeometry } from './washOptics';
import { wallsOf } from './polygon';
import { itemDims } from './itemDims';
import type { ParamDims } from './paramQuant';
import type { ProductLightSpecData } from './lightProfiles';

export type FixtureType =
  | 'NONE'
  | 'CHANDELIER'
  | 'PENDANT'
  | 'SPOT'
  | 'LED_STRIP'
  | 'FLOOR_LAMP'
  | 'TABLE_LAMP'
  | 'SCONCE'
  | 'PANEL'
  | 'LINEAR';
export type DeviceTier = 'desktop' | 'touch';

export interface FixtureDims extends ParamDims {
  productId: string;
  fixtureType: FixtureType;
  width: number;
  depth: number;
  height: number;
  anchorType: AnchorType;
  categorySlug?: string | null;
  recessShape?: string | null;
  lightSpec?: ProductLightSpecData | null;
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
  // CV2-16a: a flat panel / troffer: one wide, soft downward cone (PANEL_ANGLE_DEG, PANEL_PENUMBRA).
  PANEL: {
    heightFactor: 0,
    offsetY: -0.02,
    offsetOut: 0,
    gain: 0.8,
    distance: 7,
    shadowRank: 2,
    glow: 0.6,
  },
  // CV2-16a: a batten, slot or LED profile: one downward cone, or two along a body of LINEAR_SPLIT_LENGTH or more.
  LINEAR: {
    heightFactor: 0,
    offsetY: -0.02,
    offsetOut: 0,
    gain: 0.6,
    distance: 5,
    shadowRank: 3,
    glow: 0.5,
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
  'PANEL',
  'LINEAR',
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
/** CV2-16a: PANEL and LINEAR lights are downward cones with this fixed half-angle and a softer edge than a spot. */
export const PANEL_ANGLE_DEG = 60;
export const PANEL_PENUMBRA = 0.6;
/** CV2-16a: a LINEAR body this long (metres, its longer side) or longer gets two lights at ±¼ of its length, each half as bright. */
export const LINEAR_SPLIT_LENGTH = 1.2;
/** CV2-16a (owner 0b): over-budget spots within this XZ distance and Y difference (metres) of a cluster's centroid merge into one light. */
export const SPOT_MERGE_RADIUS_XZ = 1.5;
export const SPOT_MERGE_DELTA_Y = 0.3;
/** A merged spot's cone widens by this many degrees (capped at 90°) so the pool covers its members. */
export const SPOT_MERGE_WIDEN_DEG = 10;
/** CV2-20 (14.6): the slot rank of a user-chosen OVAL / WASH spot, between PENDANT (1) and SPOT (2). */
export const SPOT_CHOSEN_COOKIE_RANK = 1.5;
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

export function roomBounds(room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>): RoomBounds {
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
  /** M9-1c2-c: true on a light from a captured object (never casts a shadow, never in a shadow slot); absent on every item light. */
  captured?: true;
  slot: number;
  fixtureType: FixtureType;
  position: [number, number, number];
  color: string;
  intensity: number;
  distance: number;
  decay: number;
  castShadow: boolean;
  /**
   * A cone (three.js SpotLight): its half-angle in radians. Present exactly when the light is drawn as a spot (SPOT, PANEL,
   * LINEAR, merged spots), together with `target`; every other light is a point light.
   */
  angle?: number;
  /** A cone only: a point on the floor straight below the light, for the cone to aim at. */
  target?: [number, number, number];
  /** CV2-16a: the cone's soft edge when it is not the SPOT default (`SPOT_PENUMBRA`); PANEL/LINEAR use `PANEL_PENUMBRA`. */
  penumbra?: number;
  /** CV2-16a: the items a merged spot light stands for (it is lit for all of them); absent on an ordinary light. */
  members?: string[];
  /**
   * CV2-16a: the emitting face of a PANEL/LINEAR light (a LINEAR half has half the body's length): the desktop `high` light quality
   * drives a RectAreaLight of this size instead of the cone. `down` (a ceiling fixture): `width` along the item's local X, `height`
   * along its local Z. `room` (on a wall, the floor or a surface): the face is the item's width × height, facing along the item's
   * front (on a wall: the wall's inward normal). `rotationY` is the placed yaw (`placedItemRotationY`).
   */
  area?: { width: number; height: number; rotationY: number; facing: 'down' | 'room' };
  /**
   * CV2-20 20b: this spot wears a cookie (a `SpotLight.map`): `oval` (an elliptical pool, long axis along the item's yaw) or `wash` (a
   * gradient that evens out the wall it is aimed at). Present only when `resolveFixtureLights` ran with `cookieOptics` and the stored optic is
   * OVAL, or WASH on a spot within reach of a wall. The renderer draws it only while it has a map to spend (`COOKIE_SLOTS`); otherwise a plain cone.
   */
  cookie?: 'oval' | 'wash';
  /** `wash` only: what the cookie texture is made from (the wall distance and the light height, metres, and the cone's half-angle, radians). */
  cookieWash?: { distance: number; height: number; halfAngle: number };
}

interface LightDraft {
  itemId: string;
  fixtureType: FixtureType;
  position: [number, number, number];
  color: string;
  intensity: number;
  distance: number;
  angle?: number;
  target?: [number, number, number];
  penumbra?: number;
  members?: string[];
  area?: ResolvedFixtureLight['area'];
  /** M9-1c2-c: the light comes from a captured object (`itemId` is `cap:<objectId>`). */
  captured?: true;
  cookie?: 'oval' | 'wash';
  cookieWash?: ResolvedFixtureLight['cookieWash'];
  /** CV2-20: what the SPOT's stored fields say (merge key, optic); never part of the resolved output. */
  look?: SpotLook;
}

/**
 * CV2-20 (spec 14.6): the stored `beam` / `optic` of a SPOT, as saved (never the product-constrained values, so the lit set and the
 * slot order do not depend on what a product accepts, 14.5). `explicit` is false for a legacy entry: it merges exactly as before.
 */
interface SpotLook {
  explicit: boolean;
  /** `(angle, penumbra, cookie, colour)` of the stored values; two units with an explicit member merge only when these are equal. */
  key: string;
  optic?: string;
}

/** LV-8i-0: an emitting fixture type (not `NONE`). */
export type RenderFixtureType = Exclude<FixtureType, 'NONE'>;

/** LV-8i-0: stage-2 inputs of a draft (live mapping only, not for renderers); a captured light has no item or dims. */
export interface FixtureDraftSource {
  item?: PlacedItem;
  dims?: FixtureDims;
  override: FixtureLight | undefined;
  profile: FixtureProfile;
  /** The live view's light position (a room-facing PANEL/LINEAR draws its cone elsewhere than `FixtureDraft.position`). */
  position?: [number, number, number];
}

/**
 * LV-8i-0 stage 1: one lit source in physical terms, before the live-only mapping (gain, budget, merge, cap). Read by
 * `resolveFixtureLights` (stage 2) and `renderLights`. Only sources lit by today's rules have a draft (an off one has none).
 */
export interface FixtureDraft {
  /** Item id, or `cap:<objectId>`. */
  itemId: string;
  captured: boolean;
  /** `isDefaultSpot`; never for a captured light. */
  defaultSpot: boolean;
  fixtureType: RenderFixtureType;
  /** Absent for a captured light. */
  productId?: string;
  /** Metres, room frame: the live light position (a room-facing PANEL/LINEAR: its body's mid-height). */
  position: [number, number, number];
  /** Unit direction it shines in (a spot: its aim, OVAL/WASH included). */
  aim: [number, number, number];
  /** `placedItemRotationY`; a captured object's own. */
  rotationY: number;
  anchor: AnchorType | undefined;
  /** Body size (m). */
  size: { width: number; depth: number; height: number };
  /** SPOT: full beam angle (deg) after the product constraint and the optic. */
  beamDeg?: number;
  /** SPOT: effective optic, `CLEAR` when none (a WASH out of reach of a wall is `CLEAR`). */
  optic?: LightOptic;
  /** LV-8i: SPOT soft-edge hint 0..1 from `spotOptics`, only for a spot with an explicit beam/optic (a legacy spot has none). A live-fake value. */
  penumbra?: number;
  /** User colour temperature (K); absent = default. */
  colorTempK?: number;
  /** User multiplier (`FixtureLight.intensity`, default 1). */
  intensityMul: number;
  source: FixtureDraftSource;
}

/** LV-8i-0: a draft of a placed item (item and dims present). */
export type ItemFixtureDraft = FixtureDraft & {
  source: FixtureDraftSource & { item: PlacedItem; dims: FixtureDims; position: [number, number, number] };
};

const AIM_DOWN: [number, number, number] = [0, -1, 0];
const AIM_UP: [number, number, number] = [0, 1, 0];

/** LV-8i-0: aim. Spot, chandelier, pendant, ceiling: down (as live); PANEL/LINEAR/SCONCE, wall: along the front; the rest: up. */
function aimOf(type: FixtureType, anchor: AnchorType | undefined, rotationY: number): [number, number, number] {
  if (type === 'SPOT' || type === 'CHANDELIER' || type === 'PENDANT' || anchor === 'CEILING') return AIM_DOWN;
  if (type === 'PANEL' || type === 'LINEAR' || type === 'SCONCE' || anchor === 'WALL') return [Math.sin(rotationY), 0, Math.cos(rotationY)];
  return AIM_UP;
}

const unitFrom = (from: readonly number[], to: readonly number[]): [number, number, number] => {
  const d = [to[0]! - from[0]!, to[1]! - from[1]!, to[2]! - from[2]!];
  const length = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
  return [d[0]! / length, d[1]! / length, d[2]! / length];
};

/** LV-8i-0: a SPOT's beam, optic and aim; mirrors the live cone choice but always resolves OVAL/WASH (`cookieOptics` is a renderer capability). */
function spotPhysics(
  room: RoomDocument,
  item: PlacedItem,
  position: [number, number, number],
  rotationY: number,
  angle: number | undefined,
  effective: StoredLook,
): { beamDeg: number; optic: LightOptic; aim: [number, number, number]; penumbra?: number } {
  if (effective.beam === undefined && effective.optic === undefined)
    return { beamDeg: 2 * legacyHalfAngleDeg(angle), optic: 'CLEAR', aim: AIM_DOWN };
  const beamDeg = effective.beam ?? 2 * legacyHalfAngleDeg(angle);
  let optic: LightOptic = effective.optic ?? 'CLEAR';
  let aim = AIM_DOWN;
  let wash: { halfAngleDeg: number } | undefined;
  if (optic === 'OVAL') aim = unitFrom(position, ovalAim(position, rotationY).target);
  else if (optic === 'WASH') {
    const geometry = washGeometry(room, item, position);
    if (geometry) {
      aim = unitFrom(position, geometry.target);
      wash = { halfAngleDeg: geometry.halfAngleDeg };
    } else optic = 'CLEAR';
  }
  const optics = spotOptics({ beamDeg, optic, ...(wash ? { wash } : {}) });
  return { beamDeg: 2 * degrees(optics.angle), optic, aim, penumbra: optics.penumbra };
}

/** LV-8i-0 stage 1 (items): lit placed fixtures in item order (type not `NONE`, own switch, default-spots switch); no merge, budget or sort. */
export function itemFixtureDrafts(input: {
  room: RoomDocument;
  scene: SceneDocument;
  fixtures: ReadonlyMap<string, FixtureDims>;
}): ItemFixtureDraft[] {
  const fixtureOverrides = new Map(
    input.scene.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]),
  );
  return input.scene.items.flatMap((item): ItemFixtureDraft[] => {
    const dims = itemDims(item, input.fixtures);
    if (!dims || !isFixtureType(dims.fixtureType) || dims.fixtureType === 'NONE') return [];
    const override = fixtureOverrides.get(item.id);
    // CV2-16c2: the item's own switch and, for a default spot, the design-wide default-spots switch.
    if (!fixtureOn(input.scene, item)) return [];
    const type: RenderFixtureType = dims.fixtureType;
    const profile = FIXTURE_PROFILES[type];
    const wall =
      item.wallIndex === undefined ? undefined : wallsOf(input.room.floorPolygon)[item.wallIndex];
    const position: [number, number, number] = [
      item.position.x + (wall?.inwardNormal[0] ?? 0) * profile.offsetOut,
      item.position.y + dims.height * profile.heightFactor + profile.offsetY,
      item.position.z + (wall?.inwardNormal[1] ?? 0) * profile.offsetOut,
    ];
    const rotationY = placedItemRotationY(item, input.room.floorPolygon);
    let aim = aimOf(type, item.anchor, rotationY);
    let spot: { beamDeg: number; optic: LightOptic; penumbra?: number } | undefined;
    if (type === 'SPOT') {
      const effective = effectiveLook(item.productId, { beam: override?.beam, optic: override?.optic });
      const physics = spotPhysics(input.room, item, position, rotationY, override?.angle, effective);
      aim = physics.aim;
      spot = { beamDeg: physics.beamDeg, optic: physics.optic, ...(physics.penumbra === undefined ? {} : { penumbra: physics.penumbra }) };
    }
    // LV-8i: a room-facing PANEL/LINEAR emits from its mid-height (item.position.y is its bottom).
    const roomFacing = (type === 'PANEL' || type === 'LINEAR') && item.anchor !== 'CEILING';
    return [
      {
        itemId: item.id,
        captured: false,
        defaultSpot: isDefaultSpot(input.scene, item),
        fixtureType: type,
        productId: item.productId,
        position: roomFacing ? [position[0], item.position.y + dims.height / 2, position[2]] : position,
        aim,
        rotationY,
        anchor: item.anchor,
        size: { width: dims.width, depth: dims.depth, height: dims.height },
        ...(spot ?? {}),
        ...(override?.colorTemp === undefined ? {} : { colorTempK: override.colorTemp }),
        intensityMul: override?.intensity ?? 1,
        source: { item, dims, override, profile, position },
      },
    ];
  });
}

/** LV-8i-0 stage 1: every lit fixture (items, then captured unless `capturedLights` is false); no cap, budget or merge. */
export function fixtureDrafts(input: {
  room: RoomDocument;
  scene: SceneDocument;
  fixtures: ReadonlyMap<string, FixtureDims>;
  capturedLights?: boolean;
}): FixtureDraft[] {
  return [...itemFixtureDrafts(input), ...(input.capturedLights === false ? [] : capturedFixtureDrafts(input))];
}

const below = (position: readonly [number, number, number]): [number, number, number] => [
  position[0],
  0,
  position[2],
];

/** M9-1c2-c: resolved-light / override-map id prefix of a light that comes from a captured object (`cap:<objectId>`). */
export const CAPTURED_LIGHT_PREFIX = 'cap:';
/** At most this many captured lights, nearest the room centre first. */
export const MAX_CAPTURED_LIGHTS = 6;
// (A hard cap only: the slots left after the shadow slots (4 on desktop, 5 on touch) are reached first.)
/** A captured spot within this XZ distance of an enabled default spot is skipped (same light twice). */
export const CAPTURED_SPOT_DEDUPE_XZ = 0.3;
/** Tolerance (ARKit box noise) when comparing a scanned box top with the ceiling height. */
const CAPTURED_CEILING_TOLERANCE = 0.15;

/** Capture keys whose objects emit light, and the fixture profile each one uses. Never the RECESS_ENABLED path. */
const CAPTURED_LIGHT_TYPES: Readonly<Record<string, FixtureType>> = {
  'lighting.chandelier': 'CHANDELIER',
  'lighting.pendant': 'PENDANT',
  'lighting.spotlight': 'SPOT',
  'lighting.wall_sconce': 'SCONCE',
  'lighting.floor_lamp': 'FLOOR_LAMP',
  'lighting.table_lamp': 'TABLE_LAMP',
};

export const capturedLightId = (objectId: string): string => `${CAPTURED_LIGHT_PREFIX}${objectId}`;

/** The fixture type a captured object lights as, or undefined when it is not a light we emit from. */
export function capturedLightType(object: Pick<CapturedObject, 'category' | 'rawCategory'>): FixtureType | undefined {
  const key = toCaptureKey(object.category, undefined, object.rawCategory);
  return CAPTURED_LIGHT_TYPES[key];
}

/**
 * Whether a captured light shines now: the design-wide `capturedLightsOn` (absent = on) and the object's own override
 * (`lighting.fixtures[]` entry keyed `cap:<objectId>`, absent = on). The default-spots switch never reads here.
 */
export function capturedFixtureOn(scene: Pick<SceneDocument, 'lighting'>, objectId: string): boolean {
  if (scene.lighting.capturedLightsOn === false) return false;
  const id = capturedLightId(objectId);
  return scene.lighting.fixtures?.find((fixture) => fixture.itemId === id)?.on !== false;
}

/**
 * Roomplan beam guard: a ceiling light is valid only when its top is at or below `ceilingHeight - drop`; never emit from inside a
 * hanging wall (beam). TODO(M9-roomplan): this branch has no WALL `drop` data yet, so callers pass 0 and only the ceiling height
 * is checked. When the field lands, pass `drop` only for a beam whose footprint contains the object (not the room's largest drop).
 */
export function capturedLightInsideBeam(room: Pick<RoomDocument, 'ceilingHeight'>, object: CapturedObject, drop = 0): boolean {
  return object.position.y + object.height > room.ceilingHeight - drop + CAPTURED_CEILING_TOLERANCE;
}

type CapturedLightRoom = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'capturedObjects'>;
type CapturedLightScene = Pick<SceneDocument, 'items' | 'lighting' | 'capturedEdits'>;

/**
 * The captured lights that really emit (beam guard, de-dupe and the cap applied) and the fixture type each lights as: for the UI
 * count (switches ignored, so the control stays visible when off) and the illuminance estimate (`respectSwitches`). `freeSlots` is
 * the room left after the item lights and the shadow slots; omitted = the hard cap.
 */
export function emittingCapturedLights(
  input: { room: CapturedLightRoom; scene: CapturedLightScene },
  options: { freeSlots?: number; respectSwitches?: boolean } = {},
): { id: string; fixtureType: FixtureType }[] {
  return capturedLightDrafts(
    input,
    roomBounds(input.room),
    options.freeSlots ?? MAX_CAPTURED_LIGHTS,
    options.respectSwitches !== true,
  ).map((draft) => ({ id: draft.itemId, fixtureType: draft.fixtureType }));
}

/** `emittingCapturedLights` ids with the real free slots of a budget (items resolved without captured lights). */
export function emittingCapturedLightIds(input: {
  room: RoomDocument;
  scene: SceneDocument;
  fixtures: ReadonlyMap<string, FixtureDims>;
  budget: LightBudget;
}): string[] {
  const items = resolveFixtureLights({ ...input, capturedLights: false }).length;
  const freeSlots = input.budget.interiorSlots - Math.max(items, input.budget.interiorShadows);
  return emittingCapturedLights(input, { freeSlots }).map((light) => light.id);
}

/**
 * LV-8i-0 stage 1 (captured): lit sources by the physical rules only (visible, light category, beam guard, default-spot de-dupe, the
 * two switches), in object order; no cap, count or sort (stage 2). `ignoreSwitches` skips the switches (UI count).
 */
export function capturedFixtureDrafts(
  input: { room: CapturedLightRoom; scene: CapturedLightScene },
  ignoreSwitches = false,
): FixtureDraft[] {
  if (!ignoreSwitches && input.scene.lighting.capturedLightsOn === false) return [];
  const objects = effectiveCapturedObjects(input.room, input.scene);
  if (!objects.length) return [];
  const overrides = new Map(input.scene.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]));
  // Enabled default spots are placed items (not captured): a scanned spot at the same place is the same light.
  const defaultSpots = input.scene.items.filter((item) => isDefaultSpot(input.scene, item) && fixtureOn(input.scene, item));
  const drafts: FixtureDraft[] = [];
  for (const object of objects) {
    const type = object.visible === false ? undefined : capturedLightType(object);
    if (!type || (!ignoreSwitches && !capturedFixtureOn(input.scene, object.id))) continue;
    if ((type === 'CHANDELIER' || type === 'PENDANT' || type === 'SPOT') && capturedLightInsideBeam(input.room, object)) continue;
    const profile = FIXTURE_PROFILES[type];
    const { x, y, z } = object.position;
    // Chandelier / pendant emit from the box bottom centre (the measured box, not the ceiling anchor point). A spot emits from the
    // box TOP (= the ceiling), unlike the item SPOT profile, which sits `offsetY` below its item's origin.
    const position: [number, number, number] = [
      x,
      type === 'SPOT' ? y + object.height : y + object.height * profile.heightFactor + profile.offsetY,
      z,
    ];
    if (type === 'SPOT' && defaultSpots.some((spot) => Math.hypot(spot.position.x - x, spot.position.z - z) <= CAPTURED_SPOT_DEDUPE_XZ))
      continue;
    const override = overrides.get(capturedLightId(object.id));
    drafts.push({
      itemId: capturedLightId(object.id),
      captured: true,
      defaultSpot: false,
      fixtureType: type as RenderFixtureType,
      position,
      aim: aimOf(type, object.anchor, object.rotationY),
      rotationY: object.rotationY,
      anchor: object.anchor,
      size: { width: object.width, depth: object.depth, height: object.height },
      ...(type === 'SPOT' ? { beamDeg: 2 * legacyHalfAngleDeg(override?.angle), optic: 'CLEAR' as const } : {}),
      ...(override?.colorTemp === undefined ? {} : { colorTempK: override.colorTemp }),
      intensityMul: override?.intensity ?? 1,
      source: { override, profile },
    });
  }
  return drafts;
}

/** LV-8i-0 stage 2 (captured, live only): drafts as live lights: non-physical gain, nearest the centre first, capped by the free slots. */
function capturedLightDrafts(
  input: { room: CapturedLightRoom; scene: CapturedLightScene; defaults?: { color?: string; intensity?: number } },
  bounds: RoomBounds,
  freeSlots: number,
  ignoreSwitches = false,
): LightDraft[] {
  const limit = Math.min(MAX_CAPTURED_LIGHTS, freeSlots);
  if (limit <= 0) return [];
  const drafts: LightDraft[] = capturedFixtureDrafts(input, ignoreSwitches).map((fixture) => {
    const { override, profile } = fixture.source;
    const draft: LightDraft = {
      itemId: fixture.itemId,
      fixtureType: fixture.fixtureType,
      position: fixture.position,
      color: override?.colorTemp === undefined ? (input.defaults?.color ?? DEFAULT_FIXTURE_COLOR) : kelvinToHex(override.colorTemp),
      intensity: (input.defaults?.intensity ?? DEFAULT_FIXTURE_INTENSITY) * profile.gain * (override?.intensity ?? 1),
      distance: profile.distance,
      captured: true,
    };
    return fixture.fixtureType === 'SPOT'
      ? { ...draft, angle: radians(clamp(override?.angle ?? SPOT_DEFAULT_ANGLE_DEG, 10, 90)), target: below(fixture.position) }
      : draft;
  });
  const d2 = (draft: LightDraft) => (draft.position[0] - bounds.cx) ** 2 + (draft.position[2] - bounds.cz) ** 2;
  return drafts.sort((a, b) => d2(a) - d2(b) || a.itemId.localeCompare(b.itemId)).slice(0, limit);
}

export function resolveFixtureLights(input: {
  room: RoomDocument;
  scene: SceneDocument;
  fixtures: ReadonlyMap<string, FixtureDims>;
  defaults?: { color?: string; intensity?: number };
  budget: LightBudget;
  /** M9-1c2-c: false leaves the lights of captured objects out (layout and default-spot simulations); default true. */
  capturedLights?: boolean;
  /**
   * CV2-20 20b: resolve a stored OVAL / WASH into its cookie light (aim, cone, gain, `cookie`). Off (the default) keeps the 20a behaviour:
   * they draw as the bare spot. The editor turns it on once its renderer can draw cookies (`renderCapabilities.cookieOptics`).
   */
  cookieOptics?: boolean;
}): ResolvedFixtureLight[] {
  const bounds = roomBounds(input.room);
  const legacy = input.scene.lighting.fixtureItemId;
  // LV-8i-0 stage 1: the lit placed fixtures; stage 2 below is the live-only mapping (rank, gain, budget, merge).
  const candidates = itemFixtureDrafts(input).map((draft) => draft.source);
  // CV2-20 (14.6): a user-chosen OVAL / WASH spot ranks 1.5 (after CHANDELIER 0 and PENDANT 1, before SPOT 2); a default spot never does (14.14.6).
  const rank = (c: (typeof candidates)[number]) =>
    c.item.id === legacy
      ? -1
      : c.dims.fixtureType === 'SPOT' &&
          (c.override?.optic === 'OVAL' || c.override?.optic === 'WASH') &&
          !isDefaultSpot(input.scene, c.item)
        ? SPOT_CHOSEN_COOKIE_RANK
        : c.profile.shadowRank;
  candidates.sort((a, b) => {
    const aPriority = rank(a);
    const bPriority = rank(b);
    if (aPriority !== bPriority) return aPriority - bPriority;
    const aDistance = (a.position[0] - bounds.cx) ** 2 + (a.position[2] - bounds.cz) ** 2;
    const bDistance = (b.position[0] - bounds.cx) ** 2 + (b.position[2] - bounds.cz) ** 2;
    if (aDistance !== bDistance) return aDistance - bDistance;
    return a.item.id.localeCompare(b.item.id);
  });
  // Expand every candidate into its lights (a long LINEAR body gives two), in priority order.
  const drafts: LightDraft[] = candidates.flatMap((candidate) => {
    const type = candidate.dims.fixtureType;
    const base: LightDraft = {
      itemId: candidate.item.id,
      fixtureType: type,
      position: candidate.position,
      color:
        candidate.override?.colorTemp === undefined
          ? (input.defaults?.color ?? DEFAULT_FIXTURE_COLOR)
          : kelvinToHex(candidate.override.colorTemp),
      // CV2-16c2 §11: a mapped spot size scales with its lumen (Ø100 = ×1); every other product is exactly as before.
      intensity:
        (input.defaults?.intensity ?? DEFAULT_FIXTURE_INTENSITY) *
        candidate.profile.gain *
        (candidate.override?.intensity ?? 1) *
        lumenScale(candidate.item.productId, type),
      distance: candidate.profile.distance,
    };
    if (type === 'SPOT') {
      const override = candidate.override;
      const look = spotLookOf(override, base.color);
      // CV2-20 (6.5): the product-constrained values. No `beam` and no `optic` (or both ignored) is the legacy look, byte for byte.
      const effective = effectiveLook(candidate.item.productId, { beam: override?.beam, optic: override?.optic });
      if (effective.beam === undefined && effective.optic === undefined)
        return [
          {
            ...base,
            angle: radians(clamp(override?.angle ?? SPOT_DEFAULT_ANGLE_DEG, 10, 90)),
            target: below(candidate.position),
            look,
          },
        ];
      const beamDeg = effective.beam ?? 2 * legacyHalfAngleDeg(override?.angle);
      // OVAL and WASH draw as the bare spot (CLEAR) unless the renderer can draw cookies (`cookieOptics`); a WASH out of reach of a wall
      // falls back to CLEAR as well (the stored choice stays, so moving the spot back brings it back).
      if (input.cookieOptics && (effective.optic === 'OVAL' || effective.optic === 'WASH')) {
        if (effective.optic === 'OVAL') {
          const optics = spotOptics({ beamDeg, optic: 'OVAL' });
          const aim = ovalAim(candidate.position, placedItemRotationY(candidate.item, input.room.floorPolygon));
          return [
            {
              ...base,
              intensity: base.intensity * optics.gain,
              angle: optics.angle,
              ...(optics.penumbra === SPOT_PENUMBRA ? {} : { penumbra: optics.penumbra }),
              target: aim.target,
              cookie: 'oval' as const,
              look,
            },
          ];
        }
        const wash: WashGeometry | null = washGeometry(input.room, candidate.item, candidate.position);
        if (wash) {
          const optics = spotOptics({ beamDeg, optic: 'WASH', wash: { halfAngleDeg: wash.halfAngleDeg } });
          return [
            {
              ...base,
              intensity: base.intensity * optics.gain,
              angle: optics.angle,
              penumbra: optics.penumbra,
              target: wash.target,
              cookie: 'wash' as const,
              cookieWash: { distance: wash.distance, height: candidate.position[1], halfAngle: optics.angle },
              look,
            },
          ];
        }
      }
      const drawn = effective.optic === 'OVAL' || effective.optic === 'WASH' ? undefined : effective.optic;
      const optics = spotOptics({ beamDeg, optic: drawn ?? 'CLEAR' });
      return [
        {
          ...base,
          intensity: base.intensity * optics.gain,
          angle: optics.angle,
          ...(optics.penumbra === SPOT_PENUMBRA ? {} : { penumbra: optics.penumbra }),
          target: below(candidate.position),
          look,
        },
      ];
    }
    if (type !== 'PANEL' && type !== 'LINEAR') return [base];
    const { width, depth, height } = candidate.dims;
    // The placed yaw: a wall item faces the wall's inward normal whatever its stored rotation (as the editor draws it).
    const rotationY = placedItemRotationY(candidate.item, input.room.floorPolygon);
    const down = candidate.item.anchor === 'CEILING';
    // A room-facing face sits at the body's mid-height (item.position.y is its bottom), without the ceiling offsetY.
    const centre: [number, number, number] = down
      ? candidate.position
      : [candidate.position[0], candidate.item.position.y + height / 2, candidate.position[2]];
    // Local +Z of the placed item in world space: the facing of a wall/floor fixture (on a wall, the inward normal).
    const front: [number, number] = [Math.sin(rotationY), Math.cos(rotationY)];
    const aim = (position: [number, number, number]): [number, number, number] =>
      down ? below(position) : [position[0] + front[0] * 2, position[1], position[2] + front[1] * 2];
    const cone = (position: [number, number, number], area: NonNullable<ResolvedFixtureLight['area']>) => ({
      ...base,
      position,
      angle: radians(PANEL_ANGLE_DEG),
      target: aim(position),
      penumbra: PANEL_PENUMBRA,
      area,
    });
    // The emitting face: width × depth seen from below, or width × height seen from the front.
    const faceWidth = width;
    const faceHeight = down ? depth : height;
    const facing = down ? ('down' as const) : ('room' as const);
    const length = Math.max(faceWidth, faceHeight);
    if (type === 'PANEL' || length < LINEAR_SPLIT_LENGTH)
      return [cone(centre, { width: faceWidth, height: faceHeight, rotationY, facing })];
    // The long axis in world space: the item's local X (width), or its local Z (ceiling depth) / the vertical (wall height).
    const alongWidth = faceWidth >= faceHeight;
    const axis: [number, number, number] = alongWidth
      ? [Math.cos(rotationY), 0, -Math.sin(rotationY)]
      : down
        ? [Math.sin(rotationY), 0, Math.cos(rotationY)]
        : [0, 1, 0];
    const half = (sign: 1 | -1) => {
      const [x, y, z] = centre;
      const shift = (sign * length) / 4;
      return {
        ...cone([x + axis[0] * shift, y + axis[1] * shift, z + axis[2] * shift], {
          width: alongWidth ? faceWidth / 2 : faceWidth,
          height: alongWidth ? faceHeight : faceHeight / 2,
          rotationY,
          facing,
        }),
        intensity: base.intensity / 2,
      };
    };
    return [half(-1), half(1)];
  });
  const itemLights = (
    drafts.length > input.budget.interiorSlots ? mergeSpots(drafts, legacy, input.budget.interiorSlots) : drafts
  ).slice(0, input.budget.interiorSlots);
  // M9-1c2-c: captured lights sort after every item light and start at slot max(items, interiorShadows), so they never occupy a
  // shadow slot (the shadow-caster set, hence the shader programs, is the same with captured lights on or off). `slot` is explicit;
  // the array may therefore skip slot numbers, and consumers look a slot up by its `slot` field.
  const capturedStart = Math.max(itemLights.length, input.budget.interiorShadows);
  const lights = [
    ...itemLights.map((light, slot) => ({ light, slot })),
    ...(input.capturedLights === false
      ? []
      : capturedLightDrafts(input, bounds, Math.max(0, input.budget.interiorSlots - capturedStart))
    ).map((light, n) => ({
      light,
      slot: capturedStart + n,
    })),
  ];
  return lights.map(({ light, slot }) => ({
    itemId: light.itemId,
    slot,
    fixtureType: light.fixtureType,
    position: light.position,
    color: light.color,
    intensity: light.intensity,
    distance: light.distance,
    decay: POINT_DECAY,
    castShadow: light.captured !== true && slot < input.budget.interiorShadows,
    ...(light.angle !== undefined ? { angle: light.angle, target: light.target! } : {}),
    ...(light.penumbra !== undefined ? { penumbra: light.penumbra } : {}),
    ...(light.members ? { members: light.members } : {}),
    ...(light.area ? { area: light.area } : {}),
    ...(light.captured ? { captured: true as const } : {}),
    ...(light.cookie ? { cookie: light.cookie } : {}),
    ...(light.cookieWash ? { cookieWash: light.cookieWash } : {}),
  }));
}

/** The stored look of a SPOT entry (spec 14.6): `explicit` when it carries a `beam` or an `optic`; the key is over the STORED values. */
function spotLookOf(
  override: (StoredLook & { angle?: number }) | undefined,
  color: string,
): SpotLook {
  const explicit = override?.beam !== undefined || override?.optic !== undefined;
  return {
    explicit,
    key: storedLookKey(override, color),
    ...(override?.optic === undefined ? {} : { optic: override.optic }),
  };
}

/**
 * CV2-16a (owner 0b, minimal merge): only while there are more lights than slots, the NEAREST mergeable pair of spot units (a spot or a
 * merged spot) merges, then the next nearest, until the lights fit (or nothing can merge; the cut then applies). Two units may merge
 * when their centroids are within `SPOT_MERGE_RADIUS_XZ` in XZ and `SPOT_MERGE_DELTA_Y` in Y and every member stays within those limits
 * of the new centroid. A merged unit is one light at the centroid of its members, √n times their mean intensity, its widest cone plus
 * `SPOT_MERGE_WIDEN_DEG` (≤ 90°), `members` = the item ids, in the place of its earliest member. The legacy fixture item never merges;
 * other types never merge. Lights that fit are never clustered.
 */
function mergeSpots(drafts: readonly LightDraft[], legacy: string | null | undefined, slots: number): LightDraft[] {
  type Unit = { light: LightDraft; members: LightDraft[] };
  const units: Unit[] = drafts.map((light) => ({ light, members: [light] }));
  // OVAL and WASH never merge (orientation / wall-bound, 14.6).
  const cookieOptic = (m: LightDraft) => m.look?.optic === 'OVAL' || m.look?.optic === 'WASH';
  const mergeable = (u: Unit) =>
    u.light.fixtureType === 'SPOT' && !u.members.some((m) => m.itemId === legacy || cookieOptic(m));
  const centroidOf = (members: readonly LightDraft[]) =>
    [0, 1, 2].map((axis) => members.reduce((sum, m) => sum + m.position[axis]!, 0) / members.length) as [
      number,
      number,
      number,
    ];
  const within = (a: readonly number[], b: readonly number[]) =>
    Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!) <= SPOT_MERGE_RADIUS_XZ && Math.abs(a[1]! - b[1]!) <= SPOT_MERGE_DELTA_Y;
  while (units.length > slots) {
    let best: { i: number; j: number; distance: number; members: LightDraft[]; centroid: [number, number, number] } | null = null;
    for (let i = 0; i < units.length; i += 1) {
      if (!mergeable(units[i]!)) continue;
      for (let j = i + 1; j < units.length; j += 1) {
        if (!mergeable(units[j]!)) continue;
        const a = units[i]!.light.position;
        const b = units[j]!.light.position;
        if (!within(a, b)) continue;
        const distance = Math.hypot(a[0] - b[0], a[2] - b[2]);
        if (best && distance >= best.distance) continue;
        const members = [...units[i]!.members, ...units[j]!.members];
        // CV2-20 (14.6): a pair with an explicit member merges only when every member has the same resolved look; legacy pairs as before.
        if (members.some((m) => m.look?.explicit) && new Set(members.map((m) => m.look?.key)).size > 1) continue;
        const centroid = centroidOf(members);
        if (!members.every((m) => within(m.position, centroid))) continue;
        best = { i, j, distance, members, centroid };
      }
    }
    if (!best) break;
    const { members, centroid } = best;
    const first = members[0]!;
    const meanIntensity = members.reduce((sum, m) => sum + m.intensity, 0) / members.length;
    const widest = Math.max(...members.map((m) => m.angle ?? 0));
    // CV2-20 (7.3): with an explicit member the widening is capped at 75° and skipped for a honeycomb (hard edge); legacy keeps +10°, 90°.
    const explicit = members.some((m) => m.look?.explicit);
    const widened = explicit
      ? members.some((m) => m.look?.optic === 'HONEYCOMB')
        ? widest
        : Math.min(widest + radians(SPOT_MERGE_WIDEN_DEG), radians(SPOT_MAX_HALF_ANGLE_DEG))
      : Math.min(widest + radians(SPOT_MERGE_WIDEN_DEG), Math.PI / 2);
    units[best.i] = {
      members,
      light: {
        ...first,
        position: centroid,
        intensity: meanIntensity * Math.sqrt(members.length),
        distance: Math.max(...members.map((m) => m.distance)),
        angle: widened,
        target: below(centroid),
        members: members.map((m) => m.itemId),
      },
    };
    units.splice(best.j, 1);
  }
  return units.map((u) => u.light);
}

/** The items that really cast light now (a merged spot lights all its members); the rest of the `on` fixtures only glow (CV2-14b/d). */
export function litFixtureIds(input: Parameters<typeof resolveFixtureLights>[0]): Set<string> {
  return litIdsOf(resolveFixtureLights(input));
}

/** The lit item ids of resolved lights: each light's item and, for a merged spot, every member. */
export function litIdsOf(lights: readonly ResolvedFixtureLight[]): Set<string> {
  return new Set(lights.flatMap((light) => light.members ?? [light.itemId]));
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
/** A window (or, CV2-16g1b-3, a glazed or open door; `admitsDaylight` filters) with a curtain hanging over it lets this share of its fill through. */
export const WINDOW_FILL_CURTAIN_FACTOR = 0.35;
/**
 * CV2-21 R4: the share of a window's light one closed layer of a layered rail lets through, by role (SHEER 0.75, DRAPE 0.35 as the
 * legacy factor, BLACKOUT 0.08). A rail without `layers` keeps `WINDOW_FILL_CURTAIN_FACTOR` whatever its curtains.
 */
export const CURTAIN_LAYER_TRANSMISSION: Readonly<Record<CurtainLayerRole, number>> = { SHEER: 0.75, DRAPE: 0.35, BLACKOUT: 0.08 };
/** CV2-21: an open layer (`open` = 1) covers `1 - 0.75` of the window; the product over layers never goes below this share. */
export const CURTAIN_OPEN_UNCOVER = 0.75;
export const CURTAIN_LAYERED_MIN_FACTOR = 0.05;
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
  /**
   * CV2-16g1b-1b-render: for a sliding door that keeps glass while open (a sürme's fixed pane), the share of the opening still glazed when it is
   * open (0..1; `openGlazedShare`: the clear strip the moving pane leaves counts as full light). An open door listed here is scaled by that share
   * (floored at `GLAZED_DOOR_MIN_FILL`, never below its shut share, so opening never lowers the fill); every other open door gets the full fill.
   */
  openGlazedOpenings?: ReadonlyMap<string, number>;
  /** Doors currently standing open (the editor's `openDoors`). */
  openDoors?: Readonly<Record<string, boolean | undefined>>;
  /** Curtain items: item id → width along the wall. A curtain over a window dims its fill. */
  curtains?: ReadonlyMap<string, number>;
  /** CV2-21: the role of each curtain item (`curtainLayerRole`), read only on layered rails; absent = DRAPE. */
  curtainRoles?: ReadonlyMap<string, CurtainLayerRole>;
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
    const curtained = openingTakesCurtainRail(opening)
      ? curtainFactor(opening, wall, scene, options.curtains, options.curtainRoles, room.openings)
      : 1;
    // An open door admits full daylight, except a sliding one that keeps a fixed glazed part (`openGlazedOpenings`).
    const shutShare = opening.type === 'DOOR' ? options.glazedOpenings?.get(opening.id) : undefined;
    const openShare = options.openDoors?.[opening.id] ? options.openGlazedOpenings?.get(opening.id) : undefined;
    // Opening never lowers the fill: an open share below the shut one (a caller's rounding) is lifted to it.
    const glassShare = opening.type !== 'DOOR'
      ? undefined
      : options.openDoors?.[opening.id]
        ? openShare === undefined ? undefined : Math.max(openShare, shutShare ?? 0)
        : shutShare;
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
          gain * exterior.sunIntensity * facing * doorFactor * curtained,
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

/**
 * The share of daylight the curtains over an opening let through (1 = none cover it). A curtain covers the opening when it hangs from a
 * rail on its wall across any part of it (for a door: from a rail over that door). CV2-21 R4:
 * - legacy rails (no `layers`): any covering curtain gives exactly `WINDOW_FILL_CURTAIN_FACTOR`, whatever its type and however many;
 * - layered rails: the product over layers of `1 - cover_k * (1 - t_k)`, `cover_k = 1 - open_k * 0.75` (closed = 1), `t_k` the role's
 *   transmission. Within one layer (a curtain beside another, or an unassigned one on layer 0) the curtains combine by coverage, never
 *   multiplied: the layer takes the most blocking one. Clamped at `CURTAIN_LAYERED_MIN_FACTOR`.
 */
function curtainFactor(
  opening: RoomDocument['openings'][number],
  wall: ReturnType<typeof wallsOf>[number],
  scene: Pick<SceneDocument, 'items' | 'curtainRails'>,
  curtains: ReadonlyMap<string, number> | undefined,
  roles: ReadonlyMap<string, CurtainLayerRole> | undefined,
  openings: readonly RoomDocument['openings'][number][],
): number {
  if (!curtains?.size) return 1;
  let legacy = false;
  const layers = new Map<string, number>();
  for (const item of scene.items) {
    const width = curtains.get(item.id);
    if (width === undefined || item.wallIndex !== opening.wallIndex) continue;
    const along =
      (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
    const rail = railAt(scene.curtainRails, item.wallIndex, along);
    if (!rail) continue;
    // CV2-16g1b-3: a door is dimmed only by a curtain on a rail over that door; a window's rail beside it never dims it.
    if (opening.type === 'DOOR' && openingOfRail(rail, openings)?.id !== opening.id) continue;
    if (!(along + width / 2 > opening.offset && along - width / 2 < opening.offset + opening.width)) continue;
    if (!rail.layers) {
      legacy = true;
      continue;
    }
    const k = layerOfCurtain(scene, rail.id, item.id) ?? 0;
    const cover = 1 - (rail.layers[k]?.open ?? 0) * CURTAIN_OPEN_UNCOVER;
    const factor = 1 - cover * (1 - CURTAIN_LAYER_TRANSMISSION[roles?.get(item.id) ?? 'DRAPE']);
    const key = `${rail.id}#${k}`;
    layers.set(key, Math.min(layers.get(key) ?? 1, factor));
  }
  if (layers.size === 0) return legacy ? WINDOW_FILL_CURTAIN_FACTOR : 1;
  let product = legacy ? WINDOW_FILL_CURTAIN_FACTOR : 1;
  for (const factor of layers.values()) product *= factor;
  return Math.max(CURTAIN_LAYERED_MIN_FACTOR, product);
}

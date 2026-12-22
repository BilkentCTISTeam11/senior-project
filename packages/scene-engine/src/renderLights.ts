/**
 * LV-8i-0a: the render light inventory, a pure function over the stage-1 fixture drafts (`lighting.ts`): every lit fixture in physical
 * terms (kind, lumens, CCT, beam, size, pose). Shared by preview, bake, Render and the workplane. Never merged, budgeted or capped. Free of
 * every live-only fudge (profile gains, lumenScale, flux boost, LINEAR halving, merge sqrt). Daylight: `renderDaylight.ts`.
 * The spec's section 2 "exposure suggestion" is intentionally NOT implemented: exposure is image-based (section 9).
 */
import { type FixtureLight, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { SPOT_LUMEN_BY_PRODUCT_ID } from './defaultSpotProduct';
import { MF, UF } from './defaultSpots';
import { effectiveRoom } from './effectiveRoom';
import {
  fixtureDrafts,
  type FixtureDims,
  type FixtureDraft,
  type RenderFixtureType,
} from './lighting';
import {
  LIGHT_PROFILE_BY_ID,
  photometricProfileId,
  resolveFixtureProfile,
  spotFallbackFromProfileId,
} from './lightProfiles';
import { DEFAULT_LAMP_CCT_K, type RenderVec3 } from './photometry';
import { renderDaylight, type RenderDaylight, type RenderWebFacts } from './renderDaylight';
import { OPTIC_TRANSMISSION } from './spotOptics';
import { washGeometry } from './washOptics';

export type RenderEmitterKind = 'POINT' | 'SPOT' | 'AREA_RECT' | 'AREA_DISC' | 'LINE' | 'STRIP';

/** LV-8i: emitter kind per fixture type; lamps with shades are one point (the renderer makes the shade translucent), a pendant a disc. */
export const RENDER_EMITTER_KIND: Readonly<Record<RenderFixtureType, RenderEmitterKind>> = Object.freeze({
  CHANDELIER: 'POINT',
  PENDANT: 'AREA_DISC',
  SPOT: 'SPOT',
  LED_STRIP: 'STRIP',
  FLOOR_LAMP: 'POINT',
  TABLE_LAMP: 'POINT',
  SCONCE: 'POINT',
  PANEL: 'AREA_RECT',
  LINEAR: 'LINE',
});

/**
 * LV-8i: central-estimate lumens per type when no product data exists. CHOSEN, NOT MEASURED; deliberately not `FIXTURE_LUMEN_BY_TYPE`
 * (low on purpose for the live fake). LINEAR and LED_STRIP are per METRE of body length.
 */
export const RENDER_LUMENS_BY_TYPE: Readonly<Record<RenderFixtureType, number>> = Object.freeze({
  SPOT: 500,
  PENDANT: 800,
  CHANDELIER: 2400,
  FLOOR_LAMP: 1000,
  TABLE_LAMP: 450,
  SCONCE: 400,
  PANEL: 3600,
  LINEAR: 1800,
  LED_STRIP: 600,
});
export const RENDER_LUMENS_PER_METRE_TYPES: ReadonlySet<RenderFixtureType> = new Set<RenderFixtureType>(['LINEAR', 'LED_STRIP']);
/** LV-8i: a per-metre type's body length is clamped to this range (m) before multiplying. */
export const RENDER_LENGTH_MIN_M = 0.1;
export const RENDER_LENGTH_MAX_M = 8;

/**
 * LV-8i: what surrounds the emitter, i.e. what the renderer must do with the body so it does not shadow its own light.
 * - FLUSH: a recessed/flush emitter placed just outside its housing; nothing to do (the housing is behind the emitter).
 * - SHADE: the emitter is INSIDE a shade or body of the product (chandelier, floor/table lamp, pendant, sconce): the renderer must make
 *   that product's body non-occluding for this light (exclude it from shadow rays of this emitter) or translucent.
 * - PROXY: a captured light inside its proxy box: the renderer must exclude the proxy box from occluding this emitter.
 * - OPEN: nothing around the emitter (reserved for future product data, e.g. a bare bulb; no current type uses it).
 */
export type RenderHousing = 'FLUSH' | 'SHADE' | 'PROXY' | 'OPEN';
/** LV-8i: housing per fixture type for placed items; any captured light is PROXY regardless of type. */
export const RENDER_HOUSING_BY_TYPE: Readonly<Record<RenderFixtureType, RenderHousing>> = Object.freeze({
  SPOT: 'FLUSH',
  PANEL: 'FLUSH',
  LINEAR: 'FLUSH',
  LED_STRIP: 'FLUSH',
  CHANDELIER: 'SHADE',
  PENDANT: 'SHADE',
  FLOOR_LAMP: 'SHADE',
  TABLE_LAMP: 'SHADE',
  SCONCE: 'SHADE',
});

/**
 * LV-8i (spec 9, lamp bodies): clearance (m) of the emitter along the aim from its reference point. CHOSEN. The reference is the draft
 * position, which for a ceiling SPOT/PANEL/LINEAR is already the lens plane plus the live profile's 2 cm below it (so the SPOT clearance is
 * 0: emitter = lens + 2 cm). Where the draft position sits at the body's centre or back (LED_STRIP, wall-facing PANEL/LINEAR) the body's
 * extent along the aim is added first (`needsExtent`).
 */
export const RENDER_EMITTER_OFFSET_M: Readonly<Record<RenderFixtureType, number>> = Object.freeze({
  SPOT: 0,
  PANEL: 0.01,
  LINEAR: 0.01,
  LED_STRIP: 0.005,
  PENDANT: 0.02,
  CHANDELIER: 0,
  FLOOR_LAMP: 0,
  TABLE_LAMP: 0,
  SCONCE: 0.03,
});

/** LV-8i: whether the draft position is inside the body along the aim, so the full extent must be added. Captured lights: never (PROXY). */
function needsExtent(draft: FixtureDraft): boolean {
  if (draft.captured) return false;
  if (draft.fixtureType === 'LED_STRIP') return true;
  return (draft.fixtureType === 'PANEL' || draft.fixtureType === 'LINEAR') && draft.anchor !== 'CEILING';
}

/** LV-8i: emitter sizes (m), CHOSEN: spot lens, pendant disc, LINE thickness, STRIP width, clamped from the body size. */
export const RENDER_SPOT_LENS_M = { min: 0.02, max: 0.25, fallback: 0.08 } as const;
export const RENDER_DISC_M = { min: 0.1, max: 1.2, fallback: 0.3 } as const;
export const RENDER_LINE_THICKNESS_M = 0.02;
export const RENDER_STRIP_WIDTH_M = { min: 0.005, max: 0.05 } as const;
export const RENDER_RECT_MIN_M = 0.01;

/** LV-8i: stored CCT range (schema); anything else is clamped into it. */
export const RENDER_CCT_RANGE_K = { min: 2000, max: 6500 } as const;
/** LV-8i: user multiplier range (schema); anything else is clamped into it. */
export const RENDER_INTENSITY_RANGE = { min: 0, max: 3 } as const;

export interface RenderLight {
  /** Item id, or `cap:<objectId>` for a captured light. */
  id: string;
  fixtureType: RenderFixtureType;
  kind: RenderEmitterKind;
  captured: boolean;
  defaultSpot: boolean;
  productId?: string;
  /** LV-8i: what surrounds the emitter and what the renderer must do about it (see `RenderHousing`). */
  housing: RenderHousing;
  /** LV-8i: emitter centre (m, room frame): the draft position moved out of the housing along `direction`. */
  position: RenderVec3;
  /** Unit facing (spot aim, area normal). */
  direction: RenderVec3;
  /** Optional photometric polar axis. An uplight file with a backward lobe uses nadir as 0°, independent of mounting. */
  iesDirection?: RenderVec3;
  /** Unit direction of `size.width` (rect width, LINE/STRIP length), perpendicular to `direction`. */
  axis: RenderVec3;
  /** Lumens: product or type estimate x user multiplier x optic transmission (<= 1). */
  lumens: number;
  /** Kelvin; `DEFAULT_LAMP_CCT_K` when unset. */
  cctK: number;
  /** SPOT: full beam angle (deg), optic included. */
  beamDeg?: number;
  /** SPOT: soft-edge hint 0..1 (the live view's `spotOptics` penumbra), present only for a spot with an explicit beam or optic; a renderer may ignore it. */
  penumbra?: number;
  /** Metres: width along `axis`, height across; a disc's width is its diameter; a point is 0 x 0. */
  size: { width: number; height: number };
  /** True unless the lumens come from product data (`productLightSpec.lumens` or `SPOT_LUMEN_BY_PRODUCT_ID`): drives the "tahmini ışık" note. */
  estimated: boolean;
  /** S7-02 (Işık-2): resolved built-in light profile id (absent when using a custom manufacturer IES). */
  profileId?: string;
  /** S7-02 (Işık-2): product's custom manufacturer IES URL when active. */
  customIesUrl?: string;
  /**
   * LV-9 1b: a multi-bulb fixture (CHANDELIER) emits from these points (m, room frame), `lumens` split evenly. RING is the engine's
   * fallback ring; a renderer that finds bulb nodes in the model (`bulb_NN`) replaces them and sets GLB. Absent: one emitter at `position`.
   */
  bulbs?: RenderVec3[];
  /** GLB = authored anchors, SURFACE = model geometry estimate, RING = bounding dimensions only. */
  bulbSource?: 'GLB' | 'SURFACE' | 'RING';
}

/** LV-9 1b: fallback bulb count of a chandelier without bulb nodes, and the cap on any fixture's bulbs (the tracer loops over every light). CHOSEN. */
export const RENDER_CHANDELIER_BULBS_DEFAULT = 5;
export const RENDER_BULBS_MAX = 8;
/** LV-9 1b: the fallback ring's radii are this share of the body's width / depth, clamped (m). CHOSEN. */
export const RENDER_BULB_RING_FRACTION = 0.35;
export const RENDER_BULB_RING_M = { min: 0.08, max: 0.5 } as const;

/** LV-9 1b: N points on an ellipse around `centre` (radii from the body), turned by `rotationY`; the first point lies on the body's local +X. */
export function bulbRing(centre: RenderVec3, size: { width: number; depth: number }, rotationY: number, count = RENDER_CHANDELIER_BULBS_DEFAULT): RenderVec3[] {
  const n = Math.max(1, Math.min(RENDER_BULBS_MAX, Math.round(count)));
  const rx = clamp(RENDER_BULB_RING_FRACTION * size.width, RENDER_BULB_RING_M.min, RENDER_BULB_RING_M.max);
  const rz = clamp(RENDER_BULB_RING_FRACTION * size.depth, RENDER_BULB_RING_M.min, RENDER_BULB_RING_M.max);
  const x = localX(rotationY);
  const z = localZ(rotationY);
  return Array.from({ length: n }, (_, i) => {
    const t = (2 * Math.PI * i) / n;
    const a = Math.cos(t) * rx;
    const b = Math.sin(t) * rz;
    return [centre[0] + x[0] * a + z[0] * b, centre[1], centre[2] + x[2] * a + z[2] * b];
  });
}

export interface RenderLightsInput {
  room: RoomDocument;
  scene: SceneDocument;
  /** As for `resolveFixtureLights` (the web builds it with `fixtureDimsOf`). */
  fixtures: ReadonlyMap<string, FixtureDims>;
  /** False leaves captured lights out (default true). */
  capturedLights?: boolean;
}

export interface RenderLighting {
  lights: RenderLight[];
  daylight: RenderDaylight;
}

const finite = (value: number, fallback: number): number => (Number.isFinite(value) ? value : fallback);
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** LV-8i: a product's own lumens or undefined (own-property read: "constructor" is not a product). */
function productLumens(id: string | undefined): number | undefined {
  if (id === undefined || !Object.hasOwn(SPOT_LUMEN_BY_PRODUCT_ID, id)) return undefined;
  const lumens = SPOT_LUMEN_BY_PRODUCT_ID[id];
  return Number.isFinite(lumens) ? lumens : undefined;
}

function unit(vector: readonly number[], fallback: RenderVec3): RenderVec3 {
  const length = Math.hypot(vector[0]!, vector[1]!, vector[2]!);
  if (!Number.isFinite(length) || length < 1e-9) return fallback;
  return [vector[0]! / length, vector[1]! / length, vector[2]! / length];
}

const cross = (a: RenderVec3, b: RenderVec3): RenderVec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** LV-8i: the item's local X / Z in world space (width axis / front). */
const localX = (rotationY: number): RenderVec3 => [Math.cos(rotationY), 0, -Math.sin(rotationY)];
const localZ = (rotationY: number): RenderVec3 => [Math.sin(rotationY), 0, Math.cos(rotationY)];

/** LV-8i: the emitting face as the live view reads it (ceiling: width x depth; else width x height); `axis` runs along the longer side. */
function bodyFace(draft: FixtureDraft): { length: number; across: number; axis: RenderVec3 } {
  const { width, depth, height } = draft.size;
  const down = draft.anchor === 'CEILING';
  const faceHeight = down ? depth : height;
  const alongWidth = width >= faceHeight;
  const axis: RenderVec3 = alongWidth ? localX(draft.rotationY) : down ? localZ(draft.rotationY) : [0, 1, 0];
  return { length: Math.max(width, faceHeight), across: Math.min(width, faceHeight), axis };
}

/** LV-8i: a LED strip runs along its longest size (the live view has no area for it). */
function stripFace(draft: FixtureDraft): { length: number; across: number; axis: RenderVec3 } {
  const { width, depth, height } = draft.size;
  const sorted = [width, depth, height].sort((a, b) => b - a);
  const axis: RenderVec3 = height >= width && height >= depth ? [0, 1, 0] : depth > width ? localZ(draft.rotationY) : localX(draft.rotationY);
  return { length: sorted[0]!, across: sorted[1]!, axis };
}

/** LV-8i: the body box's full extent (m) projected on `direction`; the box axes are the item's local X, up and local Z. */
function extentAlong(draft: FixtureDraft, direction: RenderVec3): number {
  const x = localX(draft.rotationY);
  const z = localZ(draft.rotationY);
  const { width, depth, height } = draft.size;
  return Math.abs(direction[0] * x[0] + direction[2] * x[2]) * width + Math.abs(direction[1]) * height + Math.abs(direction[0] * z[0] + direction[2] * z[2]) * depth;
}

function renderLightOf(
  draft: FixtureDraft,
  context?: { room: RoomDocument; item?: PlacedItem; dims?: FixtureDims; override?: FixtureLight },
): RenderLight | undefined {
  const type = draft.fixtureType;
  const kind = RENDER_EMITTER_KIND[type];
  const position = draft.position;
  if (!position.every(Number.isFinite)) return undefined;

  const resolvedProfile = draft.captured
    ? null
    : resolveFixtureProfile({
        fixtureType: type,
        categorySlug: context?.dims?.categorySlug,
        recessShape: context?.dims?.recessShape,
        productId: draft.productId,
        productLightSpec: context?.dims?.lightSpec,
        override: context?.override,
      });

  const profileId = resolvedProfile && photometricProfileId(resolvedProfile, context?.override);
  const spotFallback = type === 'SPOT' ? spotFallbackFromProfileId(profileId) : null;
  let effectiveAim = draft.aim;
  if (spotFallback?.isWallWash && context?.item) {
    const wash = washGeometry(context.room, context.item, position);
    if (wash) {
      effectiveAim = [
        wash.target[0] - position[0],
        wash.target[1] - position[1],
        wash.target[2] - position[2],
      ];
    }
  }

  const direction = unit(effectiveAim, [0, -1, 0]);
  const width = Math.max(0, finite(draft.size.width, 0));
  const depth = Math.max(0, finite(draft.size.depth, 0));
  const height = Math.max(0, finite(draft.size.height, 0));
  const sized: FixtureDraft = { ...draft, size: { width, depth, height }, rotationY: finite(draft.rotationY, 0) };

  let size = { width: 0, height: 0 };
  let axis: RenderVec3 = localX(sized.rotationY);
  let length = 1;
  if (kind === 'SPOT') {
    const lens = clamp(Math.min(width, depth) || RENDER_SPOT_LENS_M.fallback, RENDER_SPOT_LENS_M.min, RENDER_SPOT_LENS_M.max);
    size = { width: lens, height: lens };
  } else if (kind === 'AREA_DISC') {
    const diameter = clamp(Math.min(width, depth) || RENDER_DISC_M.fallback, RENDER_DISC_M.min, RENDER_DISC_M.max);
    size = { width: diameter, height: diameter };
  } else if (kind === 'AREA_RECT') {
    // The rect's width runs along the item's local X (a wall panel's width too); height across it.
    size = { width: Math.max(RENDER_RECT_MIN_M, width), height: Math.max(RENDER_RECT_MIN_M, sized.anchor === 'CEILING' ? depth : height) };
  } else if (kind === 'LINE' || kind === 'STRIP') {
    const face = kind === 'LINE' ? bodyFace(sized) : stripFace(sized);
    length = clamp(face.length || RENDER_LENGTH_MIN_M, RENDER_LENGTH_MIN_M, RENDER_LENGTH_MAX_M);
    axis = face.axis;
    size =
      kind === 'LINE'
        ? { width: length, height: RENDER_LINE_THICKNESS_M }
        : { width: length, height: clamp(face.across, RENDER_STRIP_WIDTH_M.min, RENDER_STRIP_WIDTH_M.max) };
  }
  // LV-8i: the axis must lie across the direction (projected out).
  const dot = axis[0] * direction[0] + axis[1] * direction[1] + axis[2] * direction[2];
  axis = unit([axis[0] - dot * direction[0], axis[1] - dot * direction[1], axis[2] - dot * direction[2]], unit(cross(direction, [0, 0, 1]), [1, 0, 0]));

  const specLumens = context?.dims?.lightSpec?.lumens;
  const validSpecLumens = typeof specLumens === 'number' && Number.isFinite(specLumens) && specLumens > 0 ? specLumens : undefined;
  const productLumen = validSpecLumens ?? productLumens(draft.productId);
  const base = productLumen ?? RENDER_LUMENS_BY_TYPE[type];
  const perMetre = productLumen === undefined && RENDER_LUMENS_PER_METRE_TYPES.has(type);
  // LV-8i: an optic only loses light; WASH's x2 is a live-view lift, not photometry, so it counts as 1.
  const transmission = type === 'SPOT' && draft.optic !== undefined ? Math.min(1, OPTIC_TRANSMISSION[draft.optic]) : 1;
  const multiplier = clamp(finite(draft.intensityMul, 1), RENDER_INTENSITY_RANGE.min, RENDER_INTENSITY_RANGE.max);
  const lumens = base * (perMetre ? length : 1) * multiplier * transmission;
  const offset = RENDER_EMITTER_OFFSET_M[type] + (needsExtent(draft) ? extentAlong(sized, direction) : 0);

  const specCct = context?.dims?.lightSpec?.cct;
  const profileCct = profileId ? LIGHT_PROFILE_BY_ID[profileId]?.cct : undefined;
  const rawCct =
    draft.colorTempK ??
    (typeof specCct === 'number' && Number.isFinite(specCct) ? specCct : undefined) ??
    profileCct ??
    DEFAULT_LAMP_CCT_K;
  const beamDeg = spotFallback ? spotFallback.beamDeg : finite(draft.beamDeg ?? 100, 100);
  const emitterAt: RenderVec3 = [position[0] + direction[0] * offset, position[1] + direction[1] * offset, position[2] + direction[2] * offset];
  // LV-10: without bulb anchors estimate the cups inside the lower part of the fitting, clear of the suspension.
  // The draft is a legacy presentation offset and can be below the physical body.
  if (type === 'CHANDELIER' && context?.item && !draft.captured && height > 0) {
    const bottom = Math.min(context.item.position.y, context.room.ceilingHeight - height);
    emitterAt[1] = bottom + Math.min(height * 0.24, 0.18);
  }
  // A vertical type-C profile's polar zero points down, even when its main lobe points up.
  const nadir = profileId === 'sconce-up' || profileId === 'sconce-updown' ||
    profileId === 'uplight-floor' || profileId === 'lamp-shade';
  const bulbs = type === 'CHANDELIER' && !draft.captured ? bulbRing(emitterAt, sized.size, sized.rotationY) : undefined;

  return {
    id: draft.itemId,
    fixtureType: type,
    kind,
    captured: draft.captured,
    defaultSpot: draft.defaultSpot,
    ...(draft.productId === undefined ? {} : { productId: draft.productId }),
    housing: draft.captured ? 'PROXY' : RENDER_HOUSING_BY_TYPE[type],
    position: emitterAt,
    direction,
    axis,
    lumens,
    cctK: clamp(finite(rawCct, DEFAULT_LAMP_CCT_K), RENDER_CCT_RANGE_K.min, RENDER_CCT_RANGE_K.max),
    ...(type === 'SPOT' ? { beamDeg } : {}),
    ...(type === 'SPOT' && draft.penumbra !== undefined && Number.isFinite(draft.penumbra) ? { penumbra: clamp(draft.penumbra, 0, 1) } : {}),
    size,
    estimated: productLumen === undefined,
    ...(profileId ? { profileId } : {}),
    ...(nadir ? { iesDirection: [0, -1, 0] as RenderVec3 } : {}),
    ...(resolvedProfile?.usesCustomIes && context?.dims?.lightSpec?.customIesUrl
      ? { customIesUrl: context.dims.lightSpec.customIesUrl }
      : {}),
    ...(bulbs ? { bulbs, bulbSource: 'RING' as const } : {}),
  };
}

/** A single lumen-method estimate for the actual, unbudgeted inventory (including dimmers and per-metre strips). */
export function estimatedFixtureLux(lights: readonly Pick<RenderLight, 'lumens'>[], area: number): number {
  if (!(area > 1e-6) || !Number.isFinite(area)) return 0;
  return lights.reduce((sum, light) => sum + Math.max(0, finite(light.lumens, 0)), 0) * UF * MF / area;
}

/**
 * LV-8i-0a: every lit fixture as a physical emitter (items, then captured lights), under the live switches; never merged or budgeted.
 * A source with a non-finite position is left out; never throws on stored garbage. `room` is read as `effectiveRoom(room, scene)`
 * (fixtures use only the floor polygon, ceiling height and captured objects, which the design layer does not change).
 */
export function renderLights(input: RenderLightsInput): RenderLight[] {
  const room = effectiveRoom(input.room, input.scene);
  const itemsById = new Map(input.scene.items.map((item) => [item.id, item]));
  const overridesById = new Map(input.scene.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]));
  return fixtureDrafts({ ...input, room }).flatMap((draft) => {
    try {
      const item = draft.captured ? undefined : itemsById.get(draft.itemId);
      const dims = item ? input.fixtures.get(item.productId) : undefined;
      const override = draft.captured ? undefined : overridesById.get(draft.itemId);
      const light = renderLightOf(draft, { room, item, dims, override });
      return light ? [light] : [];
    } catch {
      // LV-8i: stored garbage must not take the inventory down.
      return [];
    }
  });
}

export interface RenderLightingInput extends RenderLightsInput {
  /** LV-8i: facts only the web layer knows (see `RenderWebFacts`); absent = none known. */
  webFacts?: RenderWebFacts;
}

/** LV-8i-0: fixture lights plus daylight in one call. */
export function renderLighting(input: RenderLightingInput): RenderLighting {
  return {
    lights: renderLights(input),
    daylight: renderDaylight({ room: input.room, scene: input.scene, ...(input.webFacts ? { webFacts: input.webFacts } : {}) }),
  };
}

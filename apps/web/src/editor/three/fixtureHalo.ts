import { DataTexture, LinearFilter, NoColorSpace, RGBAFormat, UnsignedByteType } from 'three';
import {
  DEFAULT_FIXTURE_COLOR,
  type ExteriorMode,
  FIXTURE_PROFILES,
  type FixtureDraft,
  fixtureDrafts,
  fixtureGlow,
  kelvinToHex,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { fixtureDimsOf } from './fixtureLights';

/**
 * S1-03b (spec §3 "Fixtures", L3): the live view adds no light object for a lamp. A switched-on fixture keeps its emissive body and gets a
 * glow halo: a camera-facing additive quad drawn by ONE InstancedMesh for every fixture of the scene (`FixtureHalos`), so neither the light
 * count, the shadow casters nor the shader programs depend on how many lamps are on. Pure data here (sources, sizes, strengths, the
 * gradient), the component only places the quads.
 */

/**
 * Halo strength (the material's opacity, kept in `userData.base`). By day the halo is what says "on" over the bright display base (03a walls
 * ≈ 190-200/255, so an additive quad has ≈ 55-65 levels of headroom); at night (walls ≈ 135) it is stronger. Tuned on the S1-03b
 * Playwright room (validation §7).
 */
export const HALO_OPACITY = { day: 0.55, night: 0.85 } as const;
export const haloOpacity = (mode: ExteriorMode): number => (mode === 'MOON' ? HALO_OPACITY.night : HALO_OPACITY.day);

/** How far (m) a halo is pulled toward the camera from its light point, so the fixture's own body does not hide it. */
export const HALO_CAMERA_OFFSET = 0.15;
/** Spacing (m) of the halos along a long LINEAR / LED_STRIP body, and their diameter. */
export const HALO_STRIP_STEP = 0.4;
/** Halo quads of the gradient texture. */
export const HALO_TEXELS = 64;

/** One halo quad: world position of its light point, diameter (m), linear colour weight already scaled by brightness and type. */
export interface HaloSource {
  /** Unique per quad: the item id (or `cap:<objectId>`), `#k` for the k-th quad of a long strip. */
  id: string;
  /** The item (or `cap:` light) the quad fades with: precomputed, nothing is allocated per frame. */
  itemId: string;
  /** The `itemFadeAlpha` argument of that item (its anchor and wall), precomputed for the same reason. */
  fade: { anchor: string; wallIndex?: number };
  position: [number, number, number];
  diameter: number;
  /** sRGB hex of the light colour (the colour temperature override, else the fixture default). */
  color: string;
  /** Brightness factor ≥ 0: the dimmer (1 = 100 %), lowered for a category that glows less (a ceiling fan). */
  strength: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The dimmer as a halo factor: linear up to 100 %, then a gentle rise to 200 % (an additive quad saturates quickly). */
export function haloBrightness(intensityMul: number): number {
  const mul = clamp(intensityMul, 0, 2);
  return mul <= 1 ? mul : 1 + 0.3 * (mul - 1);
}

/** Diameter (m) of a fixture's halo from its type and body size. */
export function haloDiameter(type: FixtureDraft['fixtureType'], size: FixtureDraft['size']): number {
  const across = Math.max(size.width, size.depth);
  switch (type) {
    case 'SPOT':
      // A bigger downlight glows wider (a Ø200 reads brighter than a Ø100, owner O5 of CV2-16c2).
      return clamp(4 * across, 0.35, 0.9);
    case 'PENDANT':
    case 'CHANDELIER':
      return clamp(1.8 * across, 0.5, 1.4);
    case 'FLOOR_LAMP':
    case 'TABLE_LAMP':
      return clamp(1.8 * across, 0.45, 1.1);
    case 'SCONCE':
      return clamp(2 * Math.max(size.width, size.height), 0.4, 0.9);
    case 'PANEL':
      return clamp(1.3 * across, 0.5, 1.4);
    case 'LINEAR':
    case 'LED_STRIP':
      return HALO_STRIP_STEP;
  }
}

/** The light points of one draft: one, or several along a LINEAR / LED_STRIP body (its width runs along the item's local x). */
function pointsOf(draft: FixtureDraft): [number, number, number][] {
  if (draft.fixtureType !== 'LINEAR' && draft.fixtureType !== 'LED_STRIP') return [draft.position];
  const length = draft.size.width;
  const n = Math.max(1, Math.round(length / HALO_STRIP_STEP));
  // Local +x after the item's yaw: (cos θ, 0, -sin θ).
  const dx = Math.cos(draft.rotationY);
  const dz = -Math.sin(draft.rotationY);
  return Array.from({ length: n }, (_, k) => {
    const t = (k + 0.5) / n - 0.5;
    return [draft.position[0] + dx * t * length, draft.position[1], draft.position[2] + dz * t * length];
  });
}

/**
 * Every halo of the scene: every switched-on fixture (placed items, default spots, captured lights; the engine's stage-1 `fixtureDrafts`:
 * the own switch, the default-spots and scanned-lights switches, no budget, no merge, no cap: captured lights are NOT limited to the live
 * light budget's `MAX_CAPTURED_LIGHTS`, which applies only in the engine's stage 2), in a stable order.
 */
export function haloSources(
  room: RoomDocument | null | undefined,
  scene: SceneDocument | null | undefined,
  products: Record<string, EditorProduct>,
): HaloSource[] {
  if (!room || !scene) return [];
  const drafts = fixtureDrafts({ room, scene, fixtures: fixtureDimsOf(products) });
  return drafts.flatMap((draft) => {
    const brightness = haloBrightness(draft.intensityMul);
    if (brightness <= 0) return [];
    const categorySlug = draft.productId === undefined ? undefined : products[draft.productId]?.categorySlug;
    // A category that glows less than its type (a ceiling fan) gets a weaker halo too.
    const typeGlow = FIXTURE_PROFILES[draft.fixtureType].glow;
    const category = typeGlow > 0 ? fixtureGlow(draft.fixtureType, categorySlug) / typeGlow : 1;
    const color = draft.colorTempK === undefined ? DEFAULT_FIXTURE_COLOR : kelvinToHex(draft.colorTempK);
    const diameter = haloDiameter(draft.fixtureType, draft.size);
    const item = draft.source.item;
    const wallIndex = item?.wallIndex;
    const fade = { anchor: item?.anchor ?? draft.anchor ?? '', ...(wallIndex === undefined ? {} : { wallIndex }) };
    return pointsOf(draft).map((position, k) => ({
      id: k === 0 ? draft.itemId : `${draft.itemId}#${k}`,
      itemId: draft.itemId,
      fade,
      position,
      diameter,
      color,
      strength: brightness * category,
    }));
  });
}

let gradient: DataTexture | null = null;

/**
 * The shared radial halo gradient (procedural, cached for the session; additive, so black adds nothing). Linear weights (NoColorSpace): a
 * bright core falling smoothly to exactly 0 at the quad's inscribed circle, so no square edge shows.
 */
export function haloGradient(): DataTexture {
  if (gradient) return gradient;
  const data = new Uint8Array(HALO_TEXELS * HALO_TEXELS * 4);
  const half = (HALO_TEXELS - 1) / 2;
  for (let j = 0; j < HALO_TEXELS; j++)
    for (let i = 0; i < HALO_TEXELS; i++) {
      const r = Math.min(1, Math.hypot(i - half, j - half) / half);
      // A soft core (gaussian) times a smooth edge window that reaches 0 at r = 1, as it should LOOK: the weight is linear and the
      // output is sRGB-encoded before the additive blend (`toneMapped: false` skips the tone map, not the encode), so the profile is
      // stored to the power 2.2 and comes out of the encode as drawn here (else the tail would be lifted into a flat, wide disc).
      const edge = 1 - r * r;
      const value = Math.round(255 * (Math.exp(-4.5 * r * r) * edge * edge) ** 2.2);
      data.set([value, value, value, 255], (j * HALO_TEXELS + i) * 4);
    }
  const texture = new DataTexture(data, HALO_TEXELS, HALO_TEXELS, RGBAFormat, UnsignedByteType);
  texture.colorSpace = NoColorSpace;
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  gradient = texture;
  return texture;
}

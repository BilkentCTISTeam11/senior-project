/**
 * LV-8i-0b: daylight of the render inventory. ONE model (spec 9, B3): the OPENINGS are the emitters; `sun` and `sky` are descriptive
 * (they feed the openings, the view through a window and reflections) and are NOT interior lights; no environment light. Which openings
 * admit daylight, and the glass/door/curtain factors, are `windowFillLights` itself (unit sun, no slot cut), so live and inventory agree
 * on on/off. What the engine cannot know enters as `RenderWebFacts`. All preset numbers are CHOSEN, NOT MEASURED.
 * Known limit: `RoomOpening` has no inside/outside field, so an open INTERIOR door (or a passage) currently emits full daylight exactly like
 * the live fills do; each opening carries `exposure` ('UNKNOWN' for doors and passages) and the owner decision for 8i-1 is pending.
 * LV-9 Faz 1a: the web Render/bake rig now turns the direct sun into a real DirectionalLight when a glazed opening faces it
 * (`openingSunLux`); the opening rect then carries only the sky plus the sun share a curtain diffuses (`openingSkyEmission`).
 * `openingEmission` (sun + sky in the rect) stays the model of the live fills and of the night/no-sun cases.
 */
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { type CeilingExposure, ceilingOpeningWell } from './ceilingOpenings';
import type { CurtainLayerRole } from './curtainLayers';
import { designOf, effectiveRoom } from './effectiveRoom';
import { CEILING_EDGE_THICKNESS } from './extrude';
import {
  NIGHT_PRESET,
  resolveExterior,
  WINDOW_FILL_MIN_FACING,
  windowFillLights,
  type ExteriorMode,
  type WindowFillLight,
} from './lighting';
import { kelvinToLinearRgb, type RenderRgb, type RenderVec3 } from './photometry';


/**
 * LV-8i: facts only the web layer knows, filled as `WindowFills` (apps/web/src/editor/three/Lights.tsx) does; absent = none known.
 * - `fittedOpeningIds`: openings with a fitted product whose model has LOADED (`fittedOpeningIds(...)` filtered by `useOpeningGlass`);
 *   the draft opening (`draftOpeningId`) enters by being left out of it. Absent: a procedural door glazes by its finish style.
 * - `glazedOpenings` / `openGlazedOpenings`: glass share of a fitted door, shut / (sliding) open (`glassShare`, `openGlazedShare`).
 * - `openDoors`: doors open now (`doorIsOpen`). `curtains` / `curtainRoles`: curtain item id -> width / layer role.
 * - `ceilingExposure`: `COVERED` blocks skylights. `skylightCutFailed`: a failed slab cut blocks them too.
 */
export interface RenderWebFacts {
  fittedOpeningIds?: ReadonlySet<string>;
  glazedOpenings?: ReadonlyMap<string, number>;
  openGlazedOpenings?: ReadonlyMap<string, number>;
  openDoors?: Readonly<Record<string, boolean | undefined>>;
  curtains?: ReadonlyMap<string, number>;
  curtainRoles?: ReadonlyMap<string, CurtainLayerRole>;
  ceilingExposure?: CeilingExposure | null;
  skylightCutFailed?: boolean;
}

/**
 * LV-8i: sun and sky in physical units: a CHOSEN model, NOT MEASURED. Sun: illuminance PERPENDICULAR to the rays,
 * `PEAK * 0.7^((1 / sin el)^0.678 - 1) * multiplier` (a Meinel air-mass fit normalised to the zenith; el clamped to >= 1 degree).
 * Sky: horizontal diffuse lux `SKY * (0.2 + 0.8 sin el) * multiplier`. The multiplier is the user's 0..3 value (linear).
 * MOON: 0.2 lux / 0.02 lux at the night preset's multiplier (0.1), linear in the multiplier.
 */
export const RENDER_SUN_PEAK_LUX = 100_000;
export const RENDER_AIR_MASS_TRANSMITTANCE = 0.7;
export const RENDER_AIR_MASS_EXPONENT = 0.678;
export const RENDER_ELEVATION_MIN_DEG = 1;
export const RENDER_SKY_LUX = 15_000;
export const RENDER_SKY_MIN_FRACTION = 0.2;
export const RENDER_SKY_ELEVATION_FRACTION = 0.8;
export const RENDER_MOON_LUX = 0.2;
export const RENDER_MOON_SKY_LUX = 0.02;
/** LV-8i: CCTs (K), CHOSEN: sun by legacy preset (and when `colorTemp` is absent), sky, moon. */
export const RENDER_SUN_CCT_BY_PRESET: Readonly<Record<'DAYLIGHT' | 'WARM_EVENING' | 'COOL_WHITE' | 'DIM', number>> = Object.freeze({
  DAYLIGHT: 5500,
  WARM_EVENING: 3200,
  COOL_WHITE: 6500,
  DIM: 6000,
});
export const RENDER_SUN_CCT_K = RENDER_SUN_CCT_BY_PRESET.DAYLIGHT;
export const RENDER_SKY_CCT_K = 7500;
export const RENDER_MOON_CCT_K = 4100;
/** LV-8i: skylight emitters sit this far under the glass (m), as the live skylight fill. */
export const RENDER_SKYLIGHT_INSET_M = 0.02;

export interface RenderSun {
  /** Unit vector from the room toward the sun. */
  toSun: RenderVec3;
  /** Unit travel direction (`-toSun`). */
  direction: RenderVec3;
  azimuthDeg: number;
  elevationDeg: number;
  /** Lux perpendicular to the rays. */
  illuminanceLux: number;
  cctK: number;
  colour: RenderRgb;
}

export interface RenderSky {
  /** Diffuse lux on a horizontal surface. */
  illuminanceLux: number;
  cctK: number;
  colour: RenderRgb;
}

export type RenderOpeningKind = 'WINDOW' | 'DOOR' | 'OPENING' | 'SKYLIGHT';
/**
 * LV-8i: what the engine knows of the far side: OUTSIDE for windows and skylights, UNKNOWN for doors and passages (`RoomOpening` has no
 * inside/outside field, so an interior door cannot be told from an exterior one).
 */
export type RenderOpeningExposure = 'OUTSIDE' | 'UNKNOWN';

/** LV-8i: one opening that admits daylight, as a rect emitter facing into the room. */
export interface RenderDaylightOpening {
  /** Room opening id, or the skylight's zone id. */
  id: string;
  kind: RenderOpeningKind;
  /** Just inside the inner face (`WINDOW_FILL_INSET`) or under the glass. */
  center: RenderVec3;
  /** Unit normal INTO the room (window: wall inward normal; skylight: down). */
  normal: RenderVec3;
  /** Unit direction of `width` (horizontal). */
  axis: RenderVec3;
  width: number;
  height: number;
  /** Corners: (-axis,-v), (+axis,-v), (+axis,+v), (-axis,+v); v = vertical (window) or footprint depth (skylight). */
  corners: [RenderVec3, RenderVec3, RenderVec3, RenderVec3];
  /** LV-8i: see `RenderOpeningExposure`. No behaviour change: an UNKNOWN opening emits like the live fills. */
  exposure: RenderOpeningExposure;
  /**
   * Share (0..1) of incident daylight passed; ALREADY includes the curtain and the door-glass factors (`transmission = curtainFactor *
   * glassFactor`) and the emitter sits `WINDOW_FILL_INSET` (2 cm) inside the wall. A renderer must therefore NOT also let curtain or door
   * meshes dim this emitter: either render the curtains in front of an opening but exclude them from occluding that emitter, or place the
   * emitter room-side of them and use `glassFactor` only (the choice is 8i-1's). Never apply both.
   */
  transmission: number;
  /** Share (0..1) the curtains hanging over the opening let through (1 = none). */
  curtainFactor: number;
  /** Share (0..1) of the opening that is glass (a fitted door product's glass share, floored; 1 for a window, a procedural glazed door, an open door, a skylight). */
  glassFactor: number;
}

export interface RenderDaylight {
  /** False when `resolveExterior(...).sunIntensity <= 0`: nothing emits, as live. */
  on: boolean;
  mode: ExteriorMode;
  /** User 0..3 multiplier (`resolveExterior().intensity`; a legacy preset is `sun / 1.6`). */
  multiplier: number;
  /** LV-8i: descriptive, NOT an interior light (file header). */
  sun: RenderSun;
  /** LV-8i: descriptive, NOT an interior light. */
  sky: RenderSky;
  openings: RenderDaylightOpening[];
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const scale = (v: RenderVec3, k: number): RenderVec3 => [v[0] * k, v[1] * k, v[2] * k];
const add = (a: RenderVec3, b: RenderVec3): RenderVec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/**
 * LV-8i: the physical exterior. Mode, multiplier, direction and the on/off gate come from `resolveExterior` (live's own); lux and CCT
 * from the tables above. A legacy preset keeps `sun / 1.6` and gets its table CCT; a stored exterior without `colorTemp` is DAYLIGHT;
 * a MOON whose `colorTemp` is the night preset's own write (a live-fake tint) renders at `RENDER_MOON_CCT_K`.
 */
export function renderExterior(lighting: SceneDocument['lighting']): { on: boolean; sun: RenderSun; sky: RenderSky; mode: ExteriorMode; multiplier: number } {
  const exterior = resolveExterior(lighting);
  const stored = lighting.exterior;
  const moon = exterior.mode === 'MOON';
  const sunCct = moon
    ? stored?.colorTemp !== undefined && stored.colorTemp !== NIGHT_PRESET.colorTemp
      ? stored.colorTemp
      : RENDER_MOON_CCT_K
    : stored
      ? (stored.colorTemp ?? RENDER_SUN_CCT_K)
      : RENDER_SUN_CCT_BY_PRESET[lighting.preset];
  // LV-8i: the moon's multiplier is relative to the night preset, so the preset is exactly RENDER_MOON_LUX.
  const moonRelative = exterior.intensity / NIGHT_PRESET.intensity;
  const sinEl = Math.sin((Math.max(RENDER_ELEVATION_MIN_DEG, exterior.elevation) * Math.PI) / 180);
  const airMass = 1 / sinEl;
  const sunLux = moon
    ? RENDER_MOON_LUX * moonRelative
    : RENDER_SUN_PEAK_LUX * RENDER_AIR_MASS_TRANSMITTANCE ** (airMass ** RENDER_AIR_MASS_EXPONENT - 1) * exterior.intensity;
  const skyLux = moon
    ? RENDER_MOON_SKY_LUX * moonRelative
    : RENDER_SKY_LUX * (RENDER_SKY_MIN_FRACTION + RENDER_SKY_ELEVATION_FRACTION * sinEl) * exterior.intensity;
  const toSun = exterior.direction;
  const length = Math.hypot(toSun[0], toSun[1], toSun[2]) || 1;
  const toSunUnit: RenderVec3 = [toSun[0] / length, toSun[1] / length, toSun[2] / length];
  return {
    on: exterior.sunIntensity > 0,
    mode: exterior.mode,
    multiplier: exterior.intensity,
    sun: {
      toSun: toSunUnit,
      direction: scale(toSunUnit, -1),
      azimuthDeg: exterior.azimuth,
      elevationDeg: exterior.elevation,
      illuminanceLux: sunLux,
      cctK: sunCct,
      colour: kelvinToLinearRgb(sunCct),
    },
    sky: { illuminanceLux: skyLux, cctK: moon ? RENDER_MOON_CCT_K : RENDER_SKY_CCT_K, colour: kelvinToLinearRgb(moon ? RENDER_MOON_CCT_K : RENDER_SKY_CCT_K) },
  };
}

/** LV-8i: what unreadable `lighting` gets: no exterior light (dark, never a throw). */
const EXTERIOR_OFF: ReturnType<typeof renderExterior> = {
  on: false,
  mode: 'SUN',
  multiplier: 0,
  sun: { toSun: [0, 1, 0], direction: [0, -1, 0], azimuthDeg: 0, elevationDeg: 90, illuminanceLux: 0, cctK: RENDER_SUN_CCT_K, colour: kelvinToLinearRgb(RENDER_SUN_CCT_K) },
  sky: { illuminanceLux: 0, cctK: RENDER_SKY_CCT_K, colour: kelvinToLinearRgb(RENDER_SKY_CCT_K) },
};

function cornersOf(center: RenderVec3, axis: RenderVec3, across: RenderVec3, width: number, height: number): [RenderVec3, RenderVec3, RenderVec3, RenderVec3] {
  const a = scale(axis, width / 2);
  const b = scale(across, height / 2);
  const corner = (sa: 1 | -1, sb: 1 | -1): RenderVec3 => add(add(center, scale(a, sa)), scale(b, sb));
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}

/** LV-8i: the unit sun the fills are asked for: straight up, so every facing is the floor 0.25 and the factors stay exact. */
const UNIT_EXTERIOR = { direction: [0, 1, 0] as RenderVec3, sunIntensity: 1, color: '#ffffff' } as const;

/**
 * LV-8i-0b: the daylight of a design. `room` is read as `effectiveRoom(room, scene)` (skylights and, LV-8f-4, designed wall openings come from its design layer; the live view's `Lights` reads the
 * same effective room, so windows match it). Never throws on stored garbage.
 */
export function renderDaylight(input: { room: RoomDocument; scene: SceneDocument; webFacts?: RenderWebFacts }): RenderDaylight {
  let exterior: ReturnType<typeof renderExterior>;
  try {
    exterior = renderExterior(input.scene.lighting);
  } catch {
    exterior = EXTERIOR_OFF;
  }
  const base = { on: exterior.on, mode: exterior.mode, multiplier: exterior.multiplier, sun: exterior.sun, sky: exterior.sky };
  if (!exterior.on) return { ...base, openings: [] };
  const facts = input.webFacts ?? {};
  const room = effectiveRoom(input.room, input.scene);
  const openings: RenderDaylightOpening[] = [];
  try {
    // LV-8i: unit-strength fills; intensity / 0.25 is exactly the door glass share x the curtain factor.
    const fillOptions = {
      max: Number.MAX_SAFE_INTEGER,
      gain: 1,
      ...(facts.fittedOpeningIds ? { fittedOpeningIds: facts.fittedOpeningIds } : {}),
      ...(facts.glazedOpenings ? { glazedOpenings: facts.glazedOpenings } : {}),
      ...(facts.openGlazedOpenings ? { openGlazedOpenings: facts.openGlazedOpenings } : {}),
      ...(facts.openDoors ? { openDoors: facts.openDoors } : {}),
      ...(facts.curtains ? { curtains: facts.curtains } : {}),
      ...(facts.curtainRoles ? { curtainRoles: facts.curtainRoles } : {}),
    };
    const fills = windowFillLights(room, input.scene, UNIT_EXTERIOR, fillOptions);
    // LV-8i: the same fills without curtains give the glass factor alone; the curtain factor is what remains of the transmission.
    const bare = windowFillLights(room, input.scene, UNIT_EXTERIOR, { ...fillOptions, curtains: new Map() });
    const glassOf = new Map<string, number>(bare.map((fill) => [fill.openingId, fill.intensity / WINDOW_FILL_MIN_FACING]));
    const byId = new Map<string, WindowFillLight>(fills.map((fill) => [fill.openingId, fill]));
    for (const opening of room.openings) {
      const fill = byId.get(opening.id);
      if (!fill) continue;
      // LV-8i: a light's local x turned by rotationY is the wall's horizontal axis.
      const axis: RenderVec3 = [Math.cos(fill.rotationY), 0, -Math.sin(fill.rotationY)];
      const center = fill.position;
      const transmission = clamp(fill.intensity / WINDOW_FILL_MIN_FACING, 0, 1);
      const glassFactor = clamp(glassOf.get(opening.id) ?? transmission, 0, 1);
      openings.push({
        id: opening.id,
        kind: opening.type,
        center,
        normal: fill.direction,
        axis,
        width: fill.width,
        height: fill.height,
        corners: cornersOf(center, axis, [0, 1, 0], fill.width, fill.height),
        exposure: opening.type === 'WINDOW' ? 'OUTSIDE' : 'UNKNOWN',
        transmission,
        curtainFactor: glassFactor > 0 ? clamp(transmission / glassFactor, 0, 1) : 1,
        glassFactor,
      });
    }
    // LV-8i: the Lights.tsx skylight gate: a CEILING_OPENING zone, exposure not COVERED, slab cut not failed.
    if (facts.ceilingExposure !== 'COVERED' && facts.skylightCutFailed !== true && input.scene.designZones?.some((zone) => zone.kind === 'CEILING_OPENING')) {
      const sky = designOf(room).ceilingOpenings
        .map((o): RenderDaylightOpening => {
          const well = ceilingOpeningWell(room, o, CEILING_EDGE_THICKNESS);
          // LV-8i: width axis (cos r, -sin r), depth axis (sin r, cos r) in (x, z).
          const axis: RenderVec3 = [Math.cos(o.rotationY), 0, -Math.sin(o.rotationY)];
          const across: RenderVec3 = [Math.sin(o.rotationY), 0, Math.cos(o.rotationY)];
          const center: RenderVec3 = [o.x, well.glassY - RENDER_SKYLIGHT_INSET_M, o.z];
          return { id: o.id, kind: 'SKYLIGHT', center, normal: [0, -1, 0], axis, width: o.width, height: o.depth, corners: cornersOf(center, axis, across, o.width, o.depth), exposure: 'OUTSIDE', transmission: 1, curtainFactor: 1, glassFactor: 1 };
        })
        .sort((a, b) => a.id.localeCompare(b.id));
      openings.push(...sky);
    }
  } catch {
    // LV-8i: unreadable openings mean none, not a throw.
    return { ...base, openings: [] };
  }
  return { ...base, openings };
}

/** LV-8i: lux on the OUTSIDE of an opening: sky dome share `(1 + outward.y) / 2` plus direct sun `lux * max(0, toSun . outward)`; outward = -normal. */
export function openingIlluminanceLux(daylight: Pick<RenderDaylight, 'sun' | 'sky'>, opening: Pick<RenderDaylightOpening, 'normal'>): number {
  const outward = scale(opening.normal, -1);
  const toSun = daylight.sun.toSun;
  const direct = Math.max(0, toSun[0] * outward[0] + toSun[1] * outward[1] + toSun[2] * outward[2]);
  const skyShare = (1 + outward[1]) / 2;
  return daylight.sky.illuminanceLux * skyShare + daylight.sun.illuminanceLux * direct;
}

/**
 * LV-8i: the opening as a Lambertian rect emitter (the tracer's unit): L = transmission * E / pi nits, colour mixed from sun and sky
 * by lux share (Y = 1). The ONLY daylight a renderer adds to the interior.
 */
export function openingEmission(daylight: Pick<RenderDaylight, 'sun' | 'sky'>, opening: Pick<RenderDaylightOpening, 'normal' | 'transmission'>): { nits: number; colour: RenderRgb } {
  const outward = scale(opening.normal, -1);
  const toSun = daylight.sun.toSun;
  const direct = daylight.sun.illuminanceLux * Math.max(0, toSun[0] * outward[0] + toSun[1] * outward[1] + toSun[2] * outward[2]);
  const diffuse = daylight.sky.illuminanceLux * ((1 + outward[1]) / 2);
  const total = direct + diffuse;
  if (!(total > 0) || !Number.isFinite(total)) return { nits: 0, colour: daylight.sky.colour };
  const mix = (i: 0 | 1 | 2) => (daylight.sun.colour[i] * direct + daylight.sky.colour[i] * diffuse) / total;
  return { nits: (clamp(opening.transmission, 0, 1) * total) / Math.PI, colour: [mix(0), mix(1), mix(2)] };
}

/** LV-9 1a: direct sun lux on the OUTSIDE of an opening (`lux * max(0, toSun . outward)`); the renderer brings it in as a directional sun. */
export function openingSunLux(daylight: Pick<RenderDaylight, 'sun'>, opening: Pick<RenderDaylightOpening, 'normal'>): number {
  const outward = scale(opening.normal, -1);
  const toSun = daylight.sun.toSun;
  const lux = daylight.sun.illuminanceLux * Math.max(0, toSun[0] * outward[0] + toSun[1] * outward[1] + toSun[2] * outward[2]);
  return Number.isFinite(lux) ? lux : 0;
}

/**
 * LV-9 1a: the opening's rect emitter once the sun is its own directional light: the SKY share only (`transmission * E_sky / pi`), plus
 * `diffusedSunShare` (0..1) of the direct sun when a curtain in front of the opening scatters it (the curtain meshes then block the sharp
 * sun). `openingEmission` stays the total (white point, tests); never add both.
 */
export function openingSkyEmission(
  daylight: Pick<RenderDaylight, 'sun' | 'sky'>,
  opening: Pick<RenderDaylightOpening, 'normal' | 'transmission'>,
  diffusedSunShare = 0,
): { nits: number; colour: RenderRgb } {
  const outward = scale(opening.normal, -1);
  const diffuse = daylight.sky.illuminanceLux * ((1 + outward[1]) / 2) * clamp(opening.transmission, 0, 1);
  const sun = openingSunLux(daylight, opening) * clamp(diffusedSunShare, 0, 1);
  const total = diffuse + sun;
  if (!(total > 0) || !Number.isFinite(total)) return { nits: 0, colour: daylight.sky.colour };
  const mix = (i: 0 | 1 | 2) => (daylight.sun.colour[i] * sun + daylight.sky.colour[i] * diffuse) / total;
  return { nits: total / Math.PI, colour: [mix(0), mix(1), mix(2)] };
}

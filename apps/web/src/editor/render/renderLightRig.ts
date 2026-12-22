import {
  Box3,
  Color,
  DataTexture,
  DataUtils,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  Matrix4,
  NoColorSpace,
  type Object3D,
  PointLight,
  RectAreaLight,
  RGBAFormat,
  type Scene,
  SpotLight,
  Vector3,
} from 'three';
import {
  openingEmission,
  openingSkyEmission,
  renderEmission,
  softSpotCandela,
  type RenderDaylight,
  type RenderDaylightOpening,
  type RenderLight,
  type RenderLighting,
  type RenderRgb,
  type RenderVec3,
} from '@keyif/scene-engine';
import { iesSpotIntensityCandela, type ParsedIesProfile } from './iesTexture';
import { emitterCells, nativePanel } from './emitterCells';
import { GLASS_SUN_TRANSMISSION } from './renderSun';

/**
 * LV-8i-1b: the physical light rig of the render scene, from the inventory (`renderLights` + `renderDaylight`). Units as calibrated by
 * the 8i-1a spike: PointLight / SpotLight `intensity` = candela (spot: uniform-cone value, never three's `power`), RectAreaLight
 * `intensity` = nits (`lm / (pi A)`); colours are LINEAR (`setRGB(..., LinearSRGBColorSpace)`, never a hex); a rect emits towards its
 * local -Z, built from a basis (X = width axis, Z = -normal). No environment light at all: daylight = rect emitters at the openings, and
 * NOTHING ELSE. The sky is a background colour (the view through a window); the ground plane is a plain albedo-0.2 surface lit by nothing,
 * so it neither emits nor adds light through a window.
 */

/** LV-8i: the engine's default spot beam (full angle, degrees; `renderLights`). */
export const DEFAULT_RENDER_BEAM_DEG = 100;
/** LV-8i: a spot's soft edge when the inventory has no hint (the spike's reference room used 0.25). */
export const DEFAULT_SPOT_PENUMBRA = 0.25;
/** LV-8i: three's SpotLight half angle is at most 90 degrees; the cone maths already clamped the full angle to 180. */
const MAX_SPOT_HALF_ANGLE = Math.PI / 2 - 1e-3;
/** LV-8i: a curtain's emitter sits this far (m) room-side of the curtain's nearest point. */
export const CURTAIN_EMITTER_CLEARANCE_M = 0.01;
const MIN_NITS = 1e-6;

const linear = (rgb: RenderRgb): Color => new Color().setRGB(rgb[0], rgb[1], rgb[2], LinearSRGBColorSpace);
const vec = (v: RenderVec3): Vector3 => new Vector3(v[0], v[1], v[2]);

/** LV-8i: orients a rect light so it emits along `normal` with its width along `axis` (the tracer emits towards local -Z). */
export function orientRect(light: Object3D, axis: RenderVec3, normal: RenderVec3): void {
  const z = vec(normal).multiplyScalar(-1).normalize();
  const x = vec(axis);
  x.addScaledVector(z, -x.dot(z)); // across the normal
  if (x.lengthSq() < 1e-12) x.set(1, 0, 0).addScaledVector(z, -z.x);
  x.normalize();
  const y = new Vector3().crossVectors(z, x);
  light.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

function rectLight(colour: RenderRgb, nits: number, width: number, height: number, centre: RenderVec3, axis: RenderVec3, normal: RenderVec3): RectAreaLight {
  const light = new RectAreaLight(linear(colour), nits, width, height);
  light.position.copy(vec(centre));
  orientRect(light, axis, normal);
  return light;
}

export interface RigReport {
  point: number;
  spot: number;
  rect: number;
  disc: number;
  daylightEmitters: number;
  estimated: number;
  /** Openings whose emitter moved room-side of a curtain: id and the push-out (m). */
  curtainPushed: { openingId: string; by: number }[];
}

/** LV-8i + S7-03: one fixture as a tracer light; attaches `iesMap` when an IES profile texture is supplied. LV-9 1b: a fixture with `bulbs`
 * becomes one light per bulb, each with 1/N of the lumens (the total flux is unchanged). */
export function fixtureLight(source: RenderLight, ies?: ParsedIesProfile): Object3D[] {
  const bulbs = source.bulbs && source.bulbs.length >= 1 && source.kind === 'POINT' ? source.bulbs : null;
  if (bulbs) {
    const share = source.lumens / bulbs.length;
    return bulbs.flatMap((at, i) => {
      const one: RenderLight = { ...source, position: at, lumens: share };
      delete one.bulbs;
      const parts = singleLight(one, ies);
      for (const o of parts) o.userData = { renderLight: source.id, bulb: i };
      return parts;
    });
  }
  if (ies && nativePanel(source)) {
    // The seeded Lambert panel is exactly the distribution of a native rectangle. Keep its actual footprint.
    return singleLight(source);
  }
  if (ies && (source.kind === 'AREA_RECT' || source.kind === 'LINE' || source.kind === 'STRIP')) {
    // The WebGPU IES sampler supports a finite disk. Cover elongated emitters with a row of cells
    // along their real long axis. Each has the same distribution and receives just its share of flux.
    const cells = emitterCells(source);
    return cells.flatMap(({ position, radius }) =>
      singleLight({ ...source, position, lumens: source.lumens / cells.length }, ies, radius));
  }
  return singleLight(source, ies);
}

function singleLight(source: RenderLight, ies?: ParsedIesProfile, radius?: number): Object3D[] {
  // LV-8i: the engine always gives a spot its beam (default 100 degrees); the web default is explicit so a hand-built light cannot fall to the
  // photometry module's own 180 degree fallback.
  const light: RenderLight = source.kind === 'SPOT' && source.beamDeg === undefined ? { ...source, beamDeg: DEFAULT_RENDER_BEAM_DEG } : source;
  const e = renderEmission(light);
  const out: Object3D[] = [];
  if (ies && light.lumens > 0) {
    // S7-03 (B-2): IES SpotLight covers full 0..180° tilt in three-gpu-pathtracer LightsInfoNode.js.
    const candela = iesSpotIntensityCandela(ies, light.lumens);
    const l = new SpotLight(linear(e.colour), candela, 0, MAX_SPOT_HALF_ANGLE, 0, 2);
    const extent = radius ?? (light.kind === 'POINT' ? 0.025 : light.size.width / 2);
    Object.assign(l, { iesMap: ies.texture, radius: Math.max(0, extent) });
    l.position.copy(vec(light.position));
    l.target.position.copy(vec(light.position)).add(vec(light.iesDirection ?? light.direction));
    out.push(l, l.target);
  } else if ('candela' in e && e.kind === 'POINT') {
    const l = new PointLight(linear(e.colour), e.candela, 0, 2);
    l.position.copy(vec(light.position));
    out.push(l);
  } else if ('candela' in e) {
    const half = Math.min(MAX_SPOT_HALF_ANGLE, ((light.beamDeg ?? DEFAULT_RENDER_BEAM_DEG) / 2) * (Math.PI / 180));
    const penumbra = light.penumbra ?? DEFAULT_SPOT_PENUMBRA;
    const peak = softSpotCandela(light.lumens, half * 360 / Math.PI, penumbra);
    const l = new SpotLight(linear(e.colour), peak, 0, half, penumbra, 2);
    l.position.copy(vec(light.position));
    l.target.position.copy(vec(light.position)).add(vec(light.direction));
    // The tracer reads target.matrixWorld, so the target lives in the graph.
    out.push(l, l.target);
  } else if ('nits' in e) {
    // LV-8i: a disc is the tracer's circular area light, so its nits (lm / (pi * disc area)) stay physically right; the other kinds are rects.
    const l = rectLight(e.colour, e.nits, light.size.width, light.size.height, light.position, light.axis, light.direction);
    if (light.kind === 'AREA_DISC') (l as RectAreaLight & { isCircular?: boolean }).isCircular = true;
    out.push(l);
  }
  for (const o of out) o.userData = { renderLight: light.id };
  return out;
}

/** LV-8i: the largest distance (m) the emitter may move room-side of the opening plane to clear a curtain. */
export const MAX_CURTAIN_PUSH_M = 0.35;

export interface CurtainBody {
  id: string;
  /** World corner points of its meshes' bounding boxes (`worldCornerPoints`). */
  points: readonly Vector3[];
  meshes: readonly Object3D[];
}

/** LV-8i: how far (m) a curtain reaches room-side of an opening's emitter plane, or null when it does not cover the opening's footprint. */
export function curtainReach(opening: RenderDaylightOpening, points: readonly Vector3[]): number | null {
  if (points.length === 0) return null;
  const centre = vec(opening.center);
  const normal = vec(opening.normal);
  const axis = vec(opening.axis);
  let uMin = Infinity;
  let uMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  let nMax = -Infinity;
  for (const p of points) {
    const d = p.clone().sub(centre);
    const u = d.dot(axis);
    uMin = Math.min(uMin, u);
    uMax = Math.max(uMax, u);
    nMax = Math.max(nMax, d.dot(normal));
    yMin = Math.min(yMin, p.y);
    yMax = Math.max(yMax, p.y);
  }
  const overlapsU = uMax > -opening.width / 2 && uMin < opening.width / 2;
  const overlapsY = yMax > centre.y - opening.height / 2 && yMin < centre.y + opening.height / 2;
  return overlapsU && overlapsY && nMax > 0 ? nMax : null;
}

/** LV-8i: whether the emitter rectangle (at `centre`) meets any of the boxes (other items' bounds). */
function rectMeetsBoxes(opening: RenderDaylightOpening, centre: RenderVec3, boxes: readonly Box3[]): boolean {
  const shift = new Vector3(centre[0] - opening.center[0], centre[1] - opening.center[1], centre[2] - opening.center[2]);
  const rect = new Box3().setFromPoints(opening.corners.map((c) => vec(c).add(shift)));
  return boxes.some((box) => box.intersectsBox(rect));
}

/**
 * LV-9 1a: the share (0..1) of an opening's area the curtains cover (sum of the curtains' rectangles in the opening plane, clamped).
 * Curtains block the directional sun fully (the tracer's shadow rays stop at any non-zero opacity), so what passes THROUGH the fabric
 * is `curtainFactor - (1 - coverage)` of the opening's light; the uncovered rest comes in as the directional sun itself.
 */
export function curtainCoverage(opening: RenderDaylightOpening, bodies: readonly CurtainBody[]): number {
  const centre = vec(opening.center);
  const axis = vec(opening.axis);
  let covered = 0;
  for (const body of bodies) {
    if (body.points.length === 0) continue;
    let uMin = Infinity;
    let uMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const p of body.points) {
      const u = p.clone().sub(centre).dot(axis);
      uMin = Math.min(uMin, u);
      uMax = Math.max(uMax, u);
      yMin = Math.min(yMin, p.y);
      yMax = Math.max(yMax, p.y);
    }
    const du = Math.max(0, Math.min(uMax, opening.width / 2) - Math.max(uMin, -opening.width / 2));
    const dy = Math.max(0, Math.min(yMax, centre.y + opening.height / 2) - Math.max(yMin, centre.y - opening.height / 2));
    covered += (du * dy) / Math.max(1e-9, opening.width * opening.height);
  }
  return Math.min(1, Math.max(0, covered));
}

export interface DaylightOptions {
  /**
   * LV-9 1a: the direct sun comes in as its own `DirectionalLight` (`sunLight`), so the rect emitters carry the sky only (plus, behind a
   * curtain the emitter clears, the sun the fabric scatters). Off: the pre-LV-9 total (sun + sky) in every rect.
   */
  directionalSun?: boolean;
}

export interface DaylightExtras {
  /** Openings (ids) that emit although the engine cannot tell inside from outside (interior doors, passages). */
  unknownExposure: string[];
  /** Curtains left where they are because the emitter could not clear them: the curtain meshes stop shadowing instead. */
  curtainFallback: { openingId: string; reason: 'MAX_PUSH' | 'BLOCKED' }[];
  /** LV-9 1a: openings whose curtains stopped shadowing (fallback) while the directional sun is on: the sun passes those curtains unblocked. */
  curtainUnoccluded: string[];
}

/** LV-8i: the daylight openings as rect emitters; `curtains` and `blockers` (other items' boxes) decide the curtain placement. */
export function daylightLights(
  daylight: RenderDaylight,
  curtains: readonly CurtainBody[],
  blockers: readonly Box3[],
  report: RigReport & DaylightExtras,
  options: DaylightOptions = {},
): Object3D[] {
  if (!daylight.on) return [];
  const directional = options.directionalSun === true && daylight.mode !== 'MOON';
  const out: Object3D[] = [];
  for (const opening of daylight.openings) {
    // LV-9 1a: the total decides whether the opening emits at all; the sky-only emission is chosen once the curtain placement is known.
    if (!(openingEmission(daylight, opening).nits > MIN_NITS)) continue;
    // LV-8i: `transmission` already includes the curtain and glass shares, so no curtain may also dim this emitter. Preferred: the emitter
    // sits room-side of every curtain covering the opening (nothing between emitter and room). When that needs more than MAX_CURTAIN_PUSH_M, or
    // the moved emitter would meet another item, it stays at the opening plane and the curtain meshes stop shadowing it instead.
    let push = 0;
    const covering: CurtainBody[] = [];
    if (opening.kind !== 'SKYLIGHT' && opening.curtainFactor < 1)
      for (const curtain of curtains) {
        const reach = curtainReach(opening, curtain.points);
        if (reach === null) continue;
        covering.push(curtain);
        push = Math.max(push, reach + CURTAIN_EMITTER_CLEARANCE_M);
      }
    let centre: RenderVec3 = opening.center;
    let fabricShare = 0;
    if (covering.length > 0) {
      const moved: RenderVec3 = [opening.center[0] + opening.normal[0] * push, opening.center[1] + opening.normal[1] * push, opening.center[2] + opening.normal[2] * push];
      const reason = push > MAX_CURTAIN_PUSH_M ? 'MAX_PUSH' : rectMeetsBoxes(opening, moved, blockers) ? 'BLOCKED' : null;
      if (reason === null) {
        centre = moved;
        report.curtainPushed.push({ openingId: opening.id, by: push });
        fabricShare = Math.max(0, opening.curtainFactor - (1 - curtainCoverage(opening, covering))) * opening.glassFactor * GLASS_SUN_TRANSMISSION;
      } else {
        for (const curtain of covering) for (const mesh of curtain.meshes) (mesh as Object3D & { visibleToShadowRays?: boolean }).visibleToShadowRays = false;
        report.curtainFallback.push({ openingId: opening.id, reason });
        if (directional) report.curtainUnoccluded.push(opening.id);
      }
    }
    if (opening.exposure === 'UNKNOWN') report.unknownExposure.push(opening.id);
    const e = directional ? openingSkyEmission(daylight, opening, fabricShare) : openingEmission(daylight, opening);
    if (!(e.nits > MIN_NITS)) continue;
    const light = rectLight(e.colour, e.nits, opening.width, opening.height, centre, opening.axis, opening.normal);
    light.userData = { renderDaylight: opening.id };
    out.push(light);
    report.daylightEmitters++;
  }
  return out;
}

const luminance = (c: RenderRgb): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** LV-8i: what the camera sees below the horizon (through a window): a neutral grey-green ground of this albedo, lit like the sky. */
export const GROUND_TONE_ALBEDO = 0.18;
/** Grey-green tint of that ground (luminance-normalised, so the albedo above is its real reflectance). */
export const GROUND_TONE_TINT: RenderRgb = [0.9, 1.05, 0.8];
/** Half width (degrees) of the soft band that blends the sky into the ground tone at the horizon. */
export const HORIZON_BAND_DEG = 6;
export const BACKGROUND_ROWS = 64;
export const BACKGROUND_COLUMNS = 8;

/**
 * LV-8i: RGB (nits) of the background rows of an equirect picture from the nadir (first row) to the zenith (last row): the ground tone
 * below the horizon, the sky above, a smoothstep band of `HORIZON_BAND_DEG` either side of it. Pure.
 */
export function backgroundRows(skyNits: RenderRgb, groundNits: RenderRgb, rows = BACKGROUND_ROWS, bandDeg = HORIZON_BAND_DEG): RenderRgb[] {
  return Array.from({ length: rows }, (_, row) => {
    const elevation = ((row + 0.5) / rows) * 180 - 90; // degrees, -90 nadir .. +90 zenith
    const x = Math.min(1, Math.max(0, (elevation + bandDeg) / (2 * bandDeg)));
    const t = x * x * (3 - 2 * x);
    return [0, 1, 2].map((c) => groundNits[c]! + (skyNits[c]! - groundNits[c]!) * t) as RenderRgb;
  });
}

/**
 * LV-8i: the environment. Light from the environment is ZERO (`environment = null`, intensity 0): the openings are the only daylight.
 * What a window shows is a background only: a two-tone equirect gradient in nits (sky above the horizon at `E_sky / pi`, a neutral ground
 * tone below it at `albedo * E_sky / pi`, so it follows SUN / MOON / DIM through the sky illuminance), `backgroundIntensity` 1. There is no
 * ground geometry: nothing outside is a surface the tracer could light the room from. Night / no daylight: a black background.
 */
export function applyEnvironment(scene: Scene, daylight: RenderDaylight): { skyNits: number; background: DataTexture | null } {
  scene.environment = null;
  scene.environmentIntensity = 0;
  const sky = daylight.sky;
  const skyNits = daylight.on ? sky.illuminanceLux / Math.PI : 0;
  if (!daylight.on) {
    scene.background = new Color(0, 0, 0);
    scene.backgroundIntensity = 0;
    return { skyNits, background: null };
  }
  const max = Math.max(sky.colour[0], sky.colour[1], sky.colour[2], 1e-6);
  const unit: RenderRgb = [sky.colour[0] / max, sky.colour[1] / max, sky.colour[2] / max];
  const skyRgb = unit.map((v) => (v * skyNits) / Math.max(luminance(unit), 1e-6)) as RenderRgb;
  const tint = GROUND_TONE_TINT.map((v) => v / luminance(GROUND_TONE_TINT)) as RenderRgb;
  const groundRgb = tint.map((v) => v * GROUND_TONE_ALBEDO * skyNits) as RenderRgb;
  const rows = backgroundRows(skyRgb, groundRgb);
  const data = new Uint16Array(BACKGROUND_COLUMNS * rows.length * 4);
  rows.forEach((rgb, row) => {
    for (let column = 0; column < BACKGROUND_COLUMNS; column++) {
      const i = (row * BACKGROUND_COLUMNS + column) * 4;
      data[i] = DataUtils.toHalfFloat(rgb[0]);
      data[i + 1] = DataUtils.toHalfFloat(rgb[1]);
      data[i + 2] = DataUtils.toHalfFloat(rgb[2]);
      data[i + 3] = DataUtils.toHalfFloat(1);
    }
  });
  // A DataTexture's first row is v = 0 (the nadir of an equirect picture), the last is the zenith.
  const texture = new DataTexture(data, BACKGROUND_COLUMNS, rows.length, RGBAFormat, HalfFloatType);
  texture.mapping = EquirectangularReflectionMapping;
  texture.colorSpace = NoColorSpace;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  scene.background = texture;
  scene.backgroundIntensity = 1;
  return { skyNits, background: texture };
}

export const newRigReport = (): RigReport & DaylightExtras => ({ point: 0, spot: 0, rect: 0, disc: 0, daylightEmitters: 0, estimated: 0, curtainPushed: [], unknownExposure: [], curtainFallback: [], curtainUnoccluded: [] });

export function fixtureLights(
  lighting: RenderLighting,
  report: RigReport,
  iesByLightId?: ReadonlyMap<string, ParsedIesProfile>,
): Object3D[] {
  const out: Object3D[] = [];
  for (const light of lighting.lights) {
    // LV-8i: a light with no lumens is off (and the room is dark when nothing else shines).
    if (!(light.lumens > 0)) continue;
    const ies = iesByLightId?.get(light.id);
    const made = fixtureLight(light, ies);
    out.push(...made);
    // LV-9 1b: a multi-bulb fixture counts each of its bulbs.
    const emitters = Math.max(1, made.filter((o) => (o as { isLight?: boolean }).isLight).length);
    if (made.some((o) => o instanceof SpotLight)) report.spot += emitters;
    else if (light.kind === 'POINT') report.point += emitters;
    else if (light.kind === 'AREA_DISC') report.disc++;
    else report.rect++;
    if (light.estimated) report.estimated++;
  }
  return out;
}

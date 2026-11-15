import {
  Box3,
  Color,
  LinearSRGBColorSpace,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  PlaneGeometry,
  PointLight,
  RectAreaLight,
  type Scene,
  SpotLight,
  Vector3,
} from 'three';
import {
  openingEmission,
  renderEmission,
  type RenderDaylight,
  type RenderDaylightOpening,
  type RenderLight,
  type RenderLighting,
  type RenderRgb,
  type RenderVec3,
} from '@keyif/scene-engine';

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
export const GROUND_ALBEDO = 0.2;
export const GROUND_SIZE_M = 400;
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

/** LV-8i: one fixture as a tracer light; the light's `userData.renderLight` is the inventory id. */
export function fixtureLight(source: RenderLight): Object3D[] {
  // LV-8i: the engine always gives a spot its beam (default 100 degrees); the web default is explicit so a hand-built light cannot fall to the
  // photometry module's own 180 degree fallback.
  const light: RenderLight = source.kind === 'SPOT' && source.beamDeg === undefined ? { ...source, beamDeg: DEFAULT_RENDER_BEAM_DEG } : source;
  const e = renderEmission(light);
  const out: Object3D[] = [];
  if ('candela' in e && e.kind === 'POINT') {
    const l = new PointLight(linear(e.colour), e.candela, 0, 2);
    l.position.copy(vec(light.position));
    out.push(l);
  } else if ('candela' in e) {
    const half = Math.min(MAX_SPOT_HALF_ANGLE, ((light.beamDeg ?? DEFAULT_RENDER_BEAM_DEG) / 2) * (Math.PI / 180));
    const l = new SpotLight(linear(e.colour), e.candela, 0, half, light.penumbra ?? DEFAULT_SPOT_PENUMBRA, 2);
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

export interface DaylightExtras {
  /** Openings (ids) that emit although the engine cannot tell inside from outside (interior doors, passages). */
  unknownExposure: string[];
  /** Curtains left where they are because the emitter could not clear them: the curtain meshes stop shadowing instead. */
  curtainFallback: { openingId: string; reason: 'MAX_PUSH' | 'BLOCKED' }[];
}

/** LV-8i: the daylight openings as rect emitters; `curtains` and `blockers` (other items' boxes) decide the curtain placement. */
export function daylightLights(
  daylight: RenderDaylight,
  curtains: readonly CurtainBody[],
  blockers: readonly Box3[],
  report: RigReport & DaylightExtras,
): Object3D[] {
  if (!daylight.on) return [];
  const out: Object3D[] = [];
  for (const opening of daylight.openings) {
    const e = openingEmission(daylight, opening);
    if (!(e.nits > MIN_NITS)) continue;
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
    if (covering.length > 0) {
      const moved: RenderVec3 = [opening.center[0] + opening.normal[0] * push, opening.center[1] + opening.normal[1] * push, opening.center[2] + opening.normal[2] * push];
      const reason = push > MAX_CURTAIN_PUSH_M ? 'MAX_PUSH' : rectMeetsBoxes(opening, moved, blockers) ? 'BLOCKED' : null;
      if (reason === null) {
        centre = moved;
        report.curtainPushed.push({ openingId: opening.id, by: push });
      } else {
        for (const curtain of covering) for (const mesh of curtain.meshes) (mesh as Object3D & { visibleToShadowRays?: boolean }).visibleToShadowRays = false;
        report.curtainFallback.push({ openingId: opening.id, reason });
      }
    }
    if (opening.exposure === 'UNKNOWN') report.unknownExposure.push(opening.id);
    const light = rectLight(e.colour, e.nits, opening.width, opening.height, centre, opening.axis, opening.normal);
    light.userData = { renderDaylight: opening.id };
    out.push(light);
    report.daylightEmitters++;
  }
  return out;
}

const luminance = (c: RenderRgb): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/**
 * LV-8i: the environment. Light from the environment is ZERO (`environment = null`, intensity 0): the openings are the only daylight.
 * The sky is background only (the view through a window): a colour in 0..1 and `backgroundIntensity` = sky radiance `E_sky / pi` over the
 * colour's luminance, because the tracer stores a colour background as 8-bit. A ground plane (albedo 0.2) under the lowest geometry shows
 * outside; it is a plain surface lit by nothing (no emissive), so it adds no light.
 */
export function applyEnvironment(scene: Scene, daylight: RenderDaylight, groundY: number): { ground: Mesh | null; skyNits: number } {
  scene.environment = null;
  scene.environmentIntensity = 0;
  const sky = daylight.sky;
  const max = Math.max(sky.colour[0], sky.colour[1], sky.colour[2], 1e-6);
  const unit: RenderRgb = [sky.colour[0] / max, sky.colour[1] / max, sky.colour[2] / max];
  const skyNits = daylight.on ? sky.illuminanceLux / Math.PI : 0;
  scene.background = linear(unit);
  scene.backgroundIntensity = skyNits / Math.max(luminance(unit), 1e-6);
  if (!daylight.on) return { ground: null, skyNits };
  const ground = new Mesh(
    new PlaneGeometry(GROUND_SIZE_M, GROUND_SIZE_M),
    new MeshStandardMaterial({ color: new Color().setRGB(GROUND_ALBEDO, GROUND_ALBEDO, GROUND_ALBEDO, LinearSRGBColorSpace), roughness: 1, metalness: 0 }),
  );
  ground.name = 'render-ground';
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, groundY, 0);
  ground.userData = { renderGenerated: 'ground' };
  return { ground, skyNits };
}

export const newRigReport = (): RigReport & DaylightExtras => ({ point: 0, spot: 0, rect: 0, disc: 0, daylightEmitters: 0, estimated: 0, curtainPushed: [], unknownExposure: [], curtainFallback: [] });

export function fixtureLights(lighting: RenderLighting, report: RigReport): Object3D[] {
  const out: Object3D[] = [];
  for (const light of lighting.lights) {
    // LV-8i: a light with no lumens is off (and the room is dark when nothing else shines).
    if (!(light.lumens > 0)) continue;
    out.push(...fixtureLight(light));
    if (light.kind === 'POINT') report.point++;
    else if (light.kind === 'SPOT') report.spot++;
    else if (light.kind === 'AREA_DISC') report.disc++;
    else report.rect++;
    if (light.estimated) report.estimated++;
  }
  return out;
}

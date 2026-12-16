import { Box3, Color, DirectionalLight, LinearSRGBColorSpace, type Mesh, type MeshPhysicalMaterial, type Material, type Object3D, Vector3 } from 'three';
import { openingSunLux, type RenderDaylight, type RenderDaylightOpening } from '@keyif/scene-engine';

/**
 * LV-9 Faz 1a (docs/tasks/LV-9-lighting-faz1.md): the sun as a real directional light. Before LV-9 the direct sun was folded into each
 * window's rect emitter, so a sunny window lit the room like a big soft panel and there was no sun patch on the floor. Now:
 * - the rect emitter at an opening carries the SKY only (`openingSkyEmission`);
 * - one `DirectionalLight` (intensity = lux, the tracer's unit) comes in through the window geometry and draws the sharp patch;
 * - the window glass passes it: the glass meshes in an opening stop shadowing (`visibleToShadowRays = false`, the tracer treats any
 *   transmissive surface as opaque for shadow rays), and the sun is dimmed by `GLASS_SUN_TRANSMISSION` instead.
 * Walls and the ceiling are closed solids in the render scene, so the sun reaches the room only through openings.
 */

/** Share of direct sun a clear double-glazed window passes (normal incidence, typical 0.75 … 0.85; tinted glass is not modelled). */
export const GLASS_SUN_TRANSMISSION = 0.85;
/** Below this elevation (degrees) the sun adds nothing worth a light (and its shadows would be endless). */
export const SUN_MIN_ELEVATION_DEG = 0.5;
/** The light sits this far (m) from the room along the sun direction; a directional light only uses its direction. */
const SUN_DISTANCE_M = 10;
/** A glass mesh belongs to an opening when its bounds centre is this close (m) to the opening rectangle in plane … */
const GLASS_IN_PLANE_SLACK_M = 0.05;
/** … and at most this far (m) from it along the normal (a window frame is 5–25 cm deep). */
const GLASS_ALONG_NORMAL_M = 0.25;

export interface SunReport {
  on: boolean;
  lux: number;
  elevationDeg: number;
  /** Glass meshes in openings that let the sun through. */
  glassMeshes: number;
}

/** The directional sun of a daylight scene, or null when there is none: daylight off, night (MOON), sun too low or no opening faces it. */
export function sunLight(daylight: RenderDaylight): DirectionalLight | null {
  if (!daylight.on || daylight.mode === 'MOON') return null;
  const { sun } = daylight;
  if (!(sun.illuminanceLux > 0) || sun.elevationDeg < SUN_MIN_ELEVATION_DEG) return null;
  if (!daylight.openings.some((o) => openingSunLux(daylight, o) > 0)) return null;
  const colour = new Color().setRGB(sun.colour[0], sun.colour[1], sun.colour[2], LinearSRGBColorSpace);
  const light = new DirectionalLight(colour, sun.illuminanceLux * GLASS_SUN_TRANSMISSION);
  const toSun = new Vector3(sun.toSun[0], sun.toSun[1], sun.toSun[2]).normalize();
  light.position.copy(toSun.multiplyScalar(SUN_DISTANCE_M));
  light.target.position.set(0, 0, 0);
  light.userData = { renderDaylight: 'sun' };
  light.target.userData = { renderDaylight: 'sun-target' };
  return light;
}

const materials = (mesh: Mesh): Material[] => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]);
const isGlass = (m: Material): boolean => ((m as Partial<MeshPhysicalMaterial>).transmission ?? 0) > 0.5 && m.userData.renderShade !== true;

/** Whether a world point lies on the opening rectangle (in-plane slack, depth along the normal). */
export function pointInOpening(opening: Pick<RenderDaylightOpening, 'center' | 'normal' | 'axis' | 'width' | 'height' | 'kind'>, p: Vector3): boolean {
  const c = new Vector3(...opening.center);
  const n = new Vector3(...opening.normal);
  const u = new Vector3(...opening.axis);
  const v = new Vector3().crossVectors(n, u).normalize();
  const d = p.clone().sub(c);
  return (
    Math.abs(d.dot(n)) <= GLASS_ALONG_NORMAL_M &&
    Math.abs(d.dot(u)) <= opening.width / 2 + GLASS_IN_PLANE_SLACK_M &&
    Math.abs(d.dot(v)) <= opening.height / 2 + GLASS_IN_PLANE_SLACK_M
  );
}

/**
 * The glass panes of the scene's openings stop shadowing (they still refract and reflect for the camera), so the directional sun and
 * the sky come through. Returns how many meshes changed. Lamp shades and curtains are never glass here (`renderShade`, curtains keep
 * their opacity).
 */
export function apertureGlass(scene: Object3D, openings: readonly RenderDaylightOpening[]): number {
  if (openings.length === 0) return 0;
  let changed = 0;
  const box = new Box3();
  const centre = new Vector3();
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || !materials(mesh).some(isGlass)) return;
    box.setFromObject(mesh);
    if (box.isEmpty()) return;
    box.getCenter(centre);
    if (!openings.some((opening) => pointInOpening(opening, centre))) return;
    (mesh as Object3D & { visibleToShadowRays?: boolean }).visibleToShadowRays = false;
    changed++;
  });
  return changed;
}

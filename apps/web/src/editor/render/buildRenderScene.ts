import {
  type Camera,
  Color,
  Matrix3,
  type MeshPhysicalMaterial,
  type MeshStandardMaterial,
  type Material,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  Scene,
  type Texture,
  Vector3,
} from 'three';
import { kelvinToLinearRgb, type RenderLight, type RenderLighting } from '@keyif/scene-engine';
import { BUILT_IN_LED_KELVIN } from '@keyif/scene-schema';
import { boxOfPoints, insidePolygon, worldCornerPoints } from './renderBounds';
import { applyEnvironment, type CurtainBody, daylightLights, fixtureLights, newRigReport, type RigReport } from './renderLightRig';
import { type ParsedIesProfile } from './iesTexture';
import { apertureGlass, sunLight } from './renderSun';
import { withGlbBulbs } from './renderBulbs';
import { pairProbeMaterial } from '../bake/probeMaterials';
import { hasHousingMask, luminairePart, recordLuminairePart } from '../three/fixtureParts';
import { analyticLumensWithGlow, glowNits, type MaterialContext, type RenderUnsupported, toRenderMaterial, toTranslucentShade, withGlow } from './renderMaterials';
import { sceneIlluminant } from './renderIlluminant';
import { renderSceneLint, type RenderLintViolation } from './renderSceneLint';
import { isGlassName } from '../three/glassMaterial';
import { capturedIdOf, placedItemIdOf, renderReasonOf, renderTagOf } from './renderTags';
import type { RenderWebFacts } from '@keyif/scene-engine';

/**
 * S7-03 (B1): Estimates the mean linear RGB colour of an opaque albedo `Texture` so flattening
 * `material.map = null` during lightmap baking preserves realistic diffuse bounce reflectance.
 */
function meanLinearColorOfMap(map: Texture): Color | null {
  const img = map.image as
    | { data?: ArrayLike<number>; width?: number; height?: number }
    | HTMLImageElement
    | HTMLCanvasElement
    | ImageBitmap
    | undefined;
  if (!img) return null;

  if ('data' in img && img.data && img.data.length >= 4) {
    const data = img.data;
    const isFloat = data instanceof Float32Array;
    const pixelCount = Math.floor(data.length / 4);
    const step = Math.max(1, Math.floor(pixelCount / 256));
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    const tmp = new Color();
    for (let i = 0; i < pixelCount; i += step) {
      const idx = i * 4;
      const sr = isFloat ? data[idx]! : data[idx]! / 255;
      const sg = isFloat ? data[idx + 1]! : data[idx + 1]! / 255;
      const sb = isFloat ? data[idx + 2]! : data[idx + 2]! / 255;
      tmp.setRGB(sr, sg, sb);
      if (map.colorSpace === 'srgb') tmp.convertSRGBToLinear();
      r += tmp.r;
      g += tmp.g;
      b += tmp.b;
      n++;
    }
    return n > 0 ? new Color(r / n, g / n, b / n) : null;
  }

  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 16;
      canvas.height = 16;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img as CanvasImageSource, 0, 0, 16, 16);
      const px = ctx.getImageData(0, 0, 16, 16).data;
      let r = 0;
      let g = 0;
      let b = 0;
      const tmp = new Color();
      const count = 16 * 16;
      for (let i = 0; i < count; i++) {
        tmp.setRGB(px[i * 4]! / 255, px[i * 4 + 1]! / 255, px[i * 4 + 2]! / 255).convertSRGBToLinear();
        r += tmp.r;
        g += tmp.g;
        b += tmp.b;
      }
      return new Color(r / count, g / count, b / count);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * LV-8i-1b: the render hand-over. A pure three.js function (no React, no renderer, no tracer): clone-and-normalise the live scene into a
 * fresh `Scene` the path tracer can take. The live graph and its materials are never modified.
 *
 * Rules, in order, per object: tagged `render:'exclude'` => dropped with its subtree (counted by reason); an untagged `visible = false`
 * => dropped ("invisible"); lights and cameras => dropped (the rig below replaces them); untagged Line / Points / Sprite => dropped and
 * reported; a mesh whose materials all use a positive polygon offset (a platform / dropped-ceiling cap lying on a wall's inner face, which
 * the live view pushes BEHIND the wall) => dropped ("behind-wall", the opaque wall wins); `render:'keep'` => forced visible. Materials
 * follow `renderMaterials.ts`. Coplanar finish layers drawn with a NEGATIVE polygon offset + renderOrder (design floor / ceiling / wall
 * zones) are lifted 0.5 mm per renderOrder step toward the room. Lights: ALL live lights removed; the inventory's physical lights and
 * the daylight emitters are added (`renderLightRig.ts`).
 *
 * Lamp bodies (spec 9, B2): a fixture's own meshes (housing SHADE: the item group; PROXY: the captured group) get
 * `visibleToShadowRays = false`, which the WebGPU tracer honours (`PathtracerBVHComputeData`): the body stays visible to camera and
 * bounce rays, but never shadows the light inside it. Curtains: the opening's emitter is placed room-side of the curtain (see `daylightLights`).
 */

export const COPLANAR_LIFT_PER_STEP_M = 0.0005;
const REFUSED_MODES = new Set(['TOP_DOWN', 'TOP_3D', 'DOLLHOUSE', 'ELEVATION', 'FLOOR_PLAN']);

/** LV-8i: why a hand-over is refused; the texts belong to the UI (8i-1d). */
export const RENDER_REFUSALS = ['CAMERA_MODE', 'NOT_PERSPECTIVE', 'CAMERA_OUTSIDE'] as const;
export type RenderRefusal = (typeof RENDER_REFUSALS)[number];

export interface BuildRenderSceneOptions {
  /** The live view's camera (a clone is returned; the live one is not touched). */
  camera: Camera;
  /** The editor's `cameraMode`; the top-down, dollhouse, elevation and plan views are refused. */
  cameraMode?: string;
  /** Output aspect (width / height); default: the camera's own. */
  aspect?: number;
  /** The room the view draws (`effectiveRoom(room, scene)`): the camera must be inside its footprint, between the floor and the ceiling. */
  room: { floorPolygon: readonly (readonly [number, number])[]; ceilingHeight: number };
  /** `renderLighting(...)` of the same room + scene + web facts. */
  lighting: RenderLighting;
  /** The facts passed to `renderLighting`; only the curtain item ids are read here. */
  webFacts?: RenderWebFacts;
  /** S7-03 (B-4): view-independent lightmap bake mode skips camera-mode/perspective refusals and flattens opaque receivers to matte diffuse. */
  bakeMode?: boolean;
  /** S7-03 (B-2): resolved 2D IES photometric textures keyed by `RenderLight.id`. */
  iesByLightId?: ReadonlyMap<string, ParsedIesProfile>;
}

export interface RenderSceneReport {
  counts: { objects: number; meshes: number; materials: number; pointLights: number; spotLights: number; rectLights: number; daylightEmitters: number; directionalLights: number };
  /** LV-9 1a: the directional sun (off at night, with daylight off, or when no opening faces it). */
  sun: { on: boolean; lux: number; elevationDeg: number; glassMeshes: number; curtainUnoccluded: string[] };
  /** Dropped objects by reason (an exclude tag's reason, or 'invisible' | 'behind-wall' | 'light' | 'camera' | 'loading-placeholder' | 'line'). */
  excluded: Record<string, number>;
  unsupported: RenderUnsupported[];
  materials: { converted: number; basic: number; glass: number; restored: number; metalsRestored: number; highlightsCleared: number };
  coplanarLifted: number;
  estimatedLights: number;
  /** Requested photometry unavailable or invalid. An analytic distribution was substituted. */
  iesFallbacks?: number;
  /** Chandeliers without identifiable centres use the dimension-based ring. */
  estimatedBulbLayouts?: number;
  /** White point of the lighting (flux-weighted mean colour of lamps and daylight, Y = 1); the white balance of the picture works from it. */
  illuminantRgb: [number, number, number];
  /** A fixture light is on, or daylight reaches the room. */
  anyLightOn: boolean;
  /** Nothing lights the room: the view must say so plainly (spec 3). */
  dark: boolean;
  housing: { shade: number; proxy: number };
  curtainPushed: RigReport['curtainPushed'];
  /** Curtains that could not be cleared by moving the emitter (max push or blocked): their meshes stop shadowing the emitter instead. */
  curtainFallback: { openingId: string; reason: 'MAX_PUSH' | 'BLOCKED' }[];
  /** Emitting openings whose far side is unknown (interior doors / passages emit like the live fills; no policy change). */
  unknownExposureOpenings: string[];
  /** Lamp glow surfaces capped at `GLOW_NITS` and shade meshes given the v1 translucency. */
  glowSurfaces: number;
  translucentShades: number;
  /** CV3-10-2: built-in LED strips drawn as capped emitters on their diffuser face (the live wash quads are dropped, reason 'led-wash'). */
  ledEmitters: number;
  /** Daylight is on: the background is the two-tone sky / ground-tone picture (no ground geometry exists). */
  ground: boolean;
  cameraKind: 'perspective';
  /** Lint of the OUTPUT (strict stage); expected empty. */
  lint: RenderLintViolation[];
}

export type BuildRenderSceneResult =
  | { ok: true; scene: Scene; camera: PerspectiveCamera; report: RenderSceneReport; dispose(): void }
  | { ok: false; reason: RenderRefusal; message: string };

const materialsOf = (mesh: Object3D): Material[] => {
  const material = (mesh as Mesh).material as Material | Material[] | undefined;
  return Array.isArray(material) ? material : material ? [material] : [];
};

/** LV-8i: `Object3D.clone` round-trips userData through JSON, which throws on a cycle: clone without it, then copy what JSON allows. */
function cloneNode(source: Object3D): Object3D {
  const saved = source.userData;
  source.userData = {};
  let clone: Object3D;
  try {
    clone = source.clone(false);
  } finally {
    source.userData = saved;
  }
  try {
    clone.userData = JSON.parse(JSON.stringify(saved)) as Record<string, unknown>;
  } catch {
    clone.userData = typeof saved.render === 'string' ? { render: saved.render } : {};
  }
  return clone;
}

type Flags = Record<string, unknown>;

export function buildRenderScene(live: Object3D, options: BuildRenderSceneOptions): BuildRenderSceneResult {
  const { camera: liveCamera, cameraMode, bakeMode = false } = options;
  let lighting = options.lighting;
  if (!bakeMode) {
    if (cameraMode !== undefined && REFUSED_MODES.has(cameraMode))
      return { ok: false, reason: 'CAMERA_MODE', message: `Render is offered from the room camera only, not ${cameraMode}` };
    if (!(liveCamera as PerspectiveCamera).isPerspectiveCamera)
      return { ok: false, reason: 'NOT_PERSPECTIVE', message: 'Render needs a perspective camera' };
    // LV-8i: world pose (a camera inside a moved rig keeps its parents' transforms).
    liveCamera.updateWorldMatrix(true, false);
    const eye = new Vector3().setFromMatrixPosition(liveCamera.matrixWorld);
    if (!insidePolygon(eye.x, eye.z, options.room.floorPolygon) || eye.y <= 0 || eye.y >= options.room.ceilingHeight)
      return { ok: false, reason: 'CAMERA_OUTSIDE', message: 'The camera is outside the room (footprint, floor or ceiling)' };
  }

  const excluded: Record<string, number> = {};
  const skip = (reason: string): null => {
    excluded[reason] = (excluded[reason] ?? 0) + 1;
    return null;
  };
  const unsupported: RenderUnsupported[] = [];
  const stats: MaterialContext['stats'] = { converted: 0, basic: 0, glass: 0, highlightsCleared: 0, restored: 0, metalsRestored: 0 };
  const curtainIds = new Set(options.webFacts?.curtains?.keys() ?? []);
  const fixtureIds = new Set(lighting.lights.filter((l) => !l.captured && l.lumens > 0).map((l) => l.id));
  const materialCache = new Map<Material, Map<string, Material>>();
  const created = new Set<Material>();
  const itemGroups = new Map<string, Object3D>();
  const capturedGroups = new Map<string, Object3D>();
  const counts = { objects: 0, meshes: 0 };
  let coplanarLifted = 0;

  const convert = (source: Material, ctx: Omit<MaterialContext, 'unsupported' | 'stats'>): Material => {
    // LV-8i: glass depends on the mesh name too, so the cache key carries "is this a glass-named mesh"; shared materials stay shared.
    const role = ctx.itemId && fixtureIds.has(ctx.itemId) ? luminairePart(ctx.meshName, source) : null;
    const diffuser = role === 'emitter' || source.userData?.luminairePart === 'emitter';
    const key = `${ctx.noGlass || diffuser ? 'n' : 'g'}${isGlassName(ctx.meshName) ? 'G' : '-'}:${role ?? '-'}`;
    let perMaterial = materialCache.get(source);
    if (!perMaterial) materialCache.set(source, (perMaterial = new Map()));
    const hit = perMaterial.get(key);
    if (hit) return hit;
    // A diffuser is a light surface, not a transparent exterior aperture. Resolve before matte conversion.
    const made = toRenderMaterial(source, { ...ctx, noGlass: ctx.noGlass || diffuser, unsupported, stats });
    if (role) recordLuminairePart(made, role);
    if (bakeMode && role !== 'emitter' && role !== 'shade') {
      // S7-03 (B1/B-2): opaque matte diffuse receivers for lightmap baking:
      // flatten material.map into its mean linear albedo and drop specular/detail maps unconditionally.
      const std = made as MeshStandardMaterial & MeshPhysicalMaterial;
      const isTransmissive = typeof std.transmission === 'number' && std.transmission > 0.05;
      const hasNonBlackEmissive = Boolean(
        std.emissive && (std.emissive.r + std.emissive.g + std.emissive.b > 0.01 || std.emissiveMap),
      );
      const isEmissive = hasNonBlackEmissive && std.emissiveIntensity !== undefined && std.emissiveIntensity > 0.01;
      if (!isTransmissive && !isEmissive) {
        const original = std.clone();
        pairProbeMaterial(std, original);
        created.add(original);
        std.roughness = 1;
        std.metalness = 0;
        if (std.map) {
          const mean = meanLinearColorOfMap(std.map);
          if (mean && std.color) std.color.multiply(mean);
          std.map = null;
        }
        std.roughnessMap = null;
        std.metalnessMap = null;
        std.bumpMap = null;
        std.normalMap = null;
        std.aoMap = null;
        std.needsUpdate = true;
      }
    }
    perMaterial.set(key, made);
    created.add(made);
    return made;
  };

  const visit = (source: Object3D, parentItem: string | undefined, inCurtain: boolean): Object3D | null => {
    const flags = source as unknown as Flags;
    const tag = renderTagOf(source);
    if (tag === 'exclude') return skip(renderReasonOf(source));
    if (flags.isLight) return skip('light');
    if (flags.isCamera) return skip('camera');
    // CV3-10-2: the LED wash is a raster stand-in for the strip's light; the tracer lights the wall from the diffuser emitter itself.
    if (source.userData.ledWash === true) return skip('led-wash');
    if (!source.visible && tag !== 'keep') return skip('invisible');
    if (flags.isLine || flags.isLineSegments2 || flags.isPoints || flags.isSprite) {
      unsupported.push({ kind: 'object-type', ...(parentItem ? { itemId: parentItem } : {}), name: source.name || source.type, detail: `${source.type} is not drawn` });
      return skip('line');
    }
    const mats = materialsOf(source);
    if (flags.isMesh) {
      if (source.userData.renderPlaceholder === 'failed-fixture') {
        unsupported.push({ kind: 'failed-fixture', ...(parentItem ? { itemId: parentItem } : {}), name: source.name || source.type,
          detail: 'the fixture model failed to load; use the inferred source only for a temporary preview' });
        return skip('failed-fixture');
      }
      if (source.userData.renderPlaceholder === 'loading') {
        unsupported.push({ kind: 'loading-placeholder', ...(parentItem ? { itemId: parentItem } : {}), name: source.name || source.type, detail: 'the model has not loaded; the placeholder box is not rendered' });
        return skip('loading-placeholder');
      }
      // Furniture whose model failed is drawn as the box the editor shows; the note says so.
      if (source.userData.renderPlaceholder === 'failed-model') {
        unsupported.push({ kind: 'failed-model', ...(parentItem ? { itemId: parentItem } : {}), name: source.name || source.type, detail: 'the model failed to load; its placeholder box is drawn' });
      }
      // LV-8i: positive polygon offset = pushed behind the wall that lies on the same plane; the opaque wall wins in the render too.
      if (mats.length > 0 && mats.every((m) => m.polygonOffset && m.polygonOffsetFactor > 0)) return skip('behind-wall');
    }
    const itemId = placedItemIdOf(source) ?? capturedIdOf(source) ?? parentItem;
    const curtainHere = inCurtain || (placedItemIdOf(source) !== undefined && curtainIds.has(placedItemIdOf(source)!));
    const clone = cloneNode(source);
    clone.visible = true;
    if (flags.isMesh && source.userData.fixtureProxy) {
      (clone as Object3D & { visibleToShadowRays?: boolean }).visibleToShadowRays = false;
    }
    counts.objects++;
    const placed = placedItemIdOf(source);
    if (placed !== undefined) itemGroups.set(placed, clone);
    const captured = capturedIdOf(source);
    if (captured !== undefined) capturedGroups.set(captured, clone);
    if (flags.isMesh) {
      counts.meshes++;
      if (flags.isSkinnedMesh) unsupported.push({ kind: 'skinned-mesh', ...(itemId ? { itemId } : {}), name: source.name || source.type, detail: 'skinned mesh is drawn in its current pose through the live skeleton' });
      const ctx = { meshName: source.name, ...(itemId ? { itemId } : {}), noGlass: curtainHere };
      const converted = mats.map((m) => convert(m, ctx));
      (clone as Mesh).material = Array.isArray((source as Mesh).material) ? converted : converted[0]!;
    }
    for (const child of source.children) {
      const next = visit(child, itemId, curtainHere);
      if (next) clone.add(next);
    }
    return clone;
  };

  const scene = new Scene();
  scene.name = 'render-scene';
  const root = visit(live, undefined, false);
  if (root) {
    // The live root is a Scene: its children move to the render scene directly.
    for (const child of [...root.children]) scene.add(child);
  }
  scene.updateMatrixWorld(true);

  // LV-8i: coplanar finish layers (design floor / ceiling / wall zones): 0.5 mm per renderOrder step toward the room.
  scene.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    const name = mesh.name;
    const steps = mesh.renderOrder + 1;
    let worldDir: Vector3 | null = null;
    if (name.startsWith('design-floor-zone:')) worldDir = new Vector3(0, 1, 0);
    else if (name.startsWith('design-ceiling-zone:')) worldDir = new Vector3(0, -1, 0);
    else if (name.startsWith('design-wall-zone:')) worldDir = meanWorldNormal(mesh);
    if (!worldDir) return;
    if (worldDir.lengthSq() < 1e-9) {
      unsupported.push({ kind: 'coplanar', name, detail: 'no usable normal; layer left coplanar' });
      return;
    }
    mesh.position.add(parentLocal(mesh.parent, worldDir.clone().normalize().multiplyScalar(COPLANAR_LIFT_PER_STEP_M * steps)));
    coplanarLifted++;
  });
  scene.updateMatrixWorld(true);

  // LV-9 1b: a multi-bulb fixture's bulbs come from its model's bulb nodes when it has them.
  lighting = withGlbBulbs(lighting, itemGroups);

  // LV-10: only the emitting surface or an actual shade can be transparent to shadow rays.
  // A mixed mesh keeps its hardware shadow. The analytic ring never disables the entire fixture.
  const housing = { shade: 0, proxy: 0 };
  for (const light of lighting.lights) {
    if (light.housing !== 'SHADE' && light.housing !== 'PROXY') continue;
    const group = light.housing === 'PROXY' ? capturedGroups.get(light.id.replace(/^cap:/, '')) : itemGroups.get(light.id);
    if (!group) {
      unsupported.push({ kind: 'housing-missing', itemId: light.id, name: light.id, detail: `${light.housing} body not found in the scene; its light may be shadowed by its own body` });
      continue;
    }
    const proxy = light.housing === 'PROXY';
    group.traverse((o) => {
      if (!(o as Mesh).isMesh) return;
      if (!proxy && materialsOf(o).some((m) => luminairePart(o.name, m) === 'housing')) return;
      (o as Object3D & { visibleToShadowRays?: boolean }).visibleToShadowRays = false;
    });
    housing[light.housing === 'PROXY' ? 'proxy' : 'shade']++;
  }

  // LV-8i: lamp looks (glow cap, shade translucency), on per-mesh copies of the materials.
  const look = lampLook(lighting.lights, itemGroups, created);
  // LV-9 1d: the glow's own bounce share comes off the analytic light (total flux unchanged).
  if (look.lumens.size > 0) lighting = { ...lighting, lights: lighting.lights.map((l) => (look.lumens.has(l.id) ? { ...l, lumens: look.lumens.get(l.id)! } : l)) };
  const ledEmitters = builtInLedLook(scene, created);

  // LV-8i: lights. Curtains are measured from their meshes' own bounding boxes; the other items bound where an emitter may not move.
  const curtainBodies: CurtainBody[] = [...curtainIds].flatMap((id) => {
    const group = itemGroups.get(id);
    if (!group) return [];
    const meshesOf: Object3D[] = [];
    group.traverse((o) => (o as Mesh).isMesh && meshesOf.push(o));
    return [{ id, points: worldCornerPoints(group), meshes: meshesOf }];
  });
  const blockers = [...itemGroups]
    .filter(([id]) => !curtainIds.has(id))
    .map(([, group]) => boxOfPoints(worldCornerPoints(group)))
    .filter((box) => !box.isEmpty());
  const rig = newRigReport();
  // LV-9 1a: the sun is a directional light through the window geometry; the glass panes of the openings stop shadowing for it.
  const sun = sunLight(lighting.daylight);
  const glassMeshes = sun ? apertureGlass(scene, lighting.daylight.openings) : 0;
  const lights = [
    ...fixtureLights(lighting, rig, options.iesByLightId),
    ...daylightLights(lighting.daylight, curtainBodies, blockers, rig, { directionalSun: sun !== null }),
    ...(sun ? [sun, sun.target] : []),
  ];
  const env = applyEnvironment(scene, lighting.daylight);
  for (const light of lights) scene.add(light);
  scene.updateMatrixWorld(true);

  const camera = new PerspectiveCamera();
  if ((liveCamera as PerspectiveCamera | undefined)?.isPerspectiveCamera) {
    camera.copy(liveCamera as PerspectiveCamera, false);
    // LV-8i: the render camera is a root object: its pose is the live camera's WORLD pose.
    liveCamera.matrixWorld.decompose(camera.position, camera.quaternion, camera.scale);
    camera.aspect = options.aspect ?? (liveCamera as PerspectiveCamera).aspect;
  } else if (options.aspect) {
    camera.aspect = options.aspect;
  }
  camera.layers.set(0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);

  // LV-8i: dark = no light with lumens and no emitting opening (a listed light of 0 lm is off). CV3-10-2: a built-in LED emitter lights the room too.
  const anyLightOn = lighting.lights.some((l) => l.lumens > 0) || rig.daylightEmitters > 0 || sun !== null || ledEmitters > 0;
  const report: RenderSceneReport = {
    counts: { ...counts, materials: created.size, pointLights: rig.point, spotLights: rig.spot, rectLights: rig.rect + rig.disc, daylightEmitters: rig.daylightEmitters, directionalLights: sun ? 1 : 0 },
    sun: { on: sun !== null, lux: sun?.intensity ?? 0, elevationDeg: lighting.daylight.sun.elevationDeg, glassMeshes, curtainUnoccluded: rig.curtainUnoccluded },
    excluded,
    unsupported,
    materials: { converted: stats.converted, basic: stats.basic, glass: stats.glass, restored: stats.restored, metalsRestored: stats.metalsRestored, highlightsCleared: stats.highlightsCleared },
    coplanarLifted,
    estimatedLights: rig.estimated,
    estimatedBulbLayouts: lighting.lights.filter((l) => l.lumens > 0 && (l.bulbSource === 'RING' || l.bulbSource === 'SURFACE')).length,
    iesFallbacks: lighting.lights.filter((l) =>
      l.lumens > 0 && (l.profileId || l.customIesUrl) && !options.iesByLightId?.has(l.id),
    ).length,
    illuminantRgb: sceneIlluminant(lighting),
    anyLightOn,
    dark: !anyLightOn,
    housing,
    curtainPushed: rig.curtainPushed,
    curtainFallback: rig.curtainFallback,
    unknownExposureOpenings: rig.unknownExposure,
    glowSurfaces: look.glow,
    translucentShades: look.shades,
    ledEmitters,
    ground: env.background !== null,
    cameraKind: 'perspective',
    lint: renderSceneLint(scene, { stage: 'render' }),
  };
  return {
    ok: true,
    scene,
    camera,
    report,
    dispose() {
      for (const m of created) m.dispose();
      env.background?.dispose();
    },
  };
}

/** LV-8i: a world-space displacement as the parent's local one (the parent may be rotated or scaled). */
function parentLocal(parent: Object3D | null, world: Vector3): Vector3 {
  if (!parent) return world;
  return world.clone().applyMatrix3(new Matrix3().setFromMatrix4(parent.matrixWorld.clone().invert()));
}

/** LV-8i: the mean world normal of a mesh's geometry (the zone's facing). */
function meanWorldNormal(mesh: Mesh): Vector3 {
  const normal = mesh.geometry.getAttribute('normal');
  const sum = new Vector3();
  if (!normal) return sum;
  const v = new Vector3();
  for (let i = 0; i < normal.count; i++) sum.add(v.fromBufferAttribute(normal, i));
  return sum.transformDirection(mesh.matrixWorld);
}

/** LV-10: use the original role per slot. An arm and a diffuser may share a mesh or source material. */
function lampLook(
  lights: readonly RenderLight[],
  itemGroups: ReadonlyMap<string, Object3D>,
  created: Set<Material>,
): { glow: number; shades: number; lumens: Map<string, number> } {
  const out = { glow: 0, shades: 0, lumens: new Map<string, number>() };
  // A masked, unsplit housing still contributes through its authored emissive texture. The
  // entire surface is an upper bound on the area, so it cannot exceed the visible flux budget.
  const emits = (m: Material) => m.userData.luminairePart === 'emitter' || hasHousingMask(m);
  for (const light of lights) {
    if (light.captured || !(light.lumens > 0)) continue;
    const group = itemGroups.get(light.id);
    if (!group) continue;
    const colour = kelvinToLinearRgb(light.cctK);
    // LV-9 1d: the glow surfaces' world area sets their physical luminance.
    group.updateWorldMatrix(true, true);
    let area = 0;
    group.traverse((o) => {
      if ((o as Mesh).isMesh && materialsOf(o).some(emits)) area += worldArea(o as Mesh, emits);
    });
    const nits = glowNits(light.lumens, area);
    if (area > 0) out.lumens.set(light.id, analyticLumensWithGlow(light.lumens, area, nits));
    group.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      let glow = false;
      let translucent = false;
      const next = materialsOf(mesh).map((material) => {
        const m = material as MeshStandardMaterial;
        if (!m.isMeshStandardMaterial) return material;
        if (emits(m)) {
          const lit = withGlow(m, colour, nits);
          created.add(lit);
          glow = true;
          return lit;
        }
        if (light.housing === 'SHADE' && m.userData.luminairePart === 'shade' &&
            !((m as Partial<MeshPhysicalMaterial>).transmission ?? 0) && !m.userData.renderShade) {
          const shade = toTranslucentShade(m);
          created.add(shade);
          translucent = true;
          return shade;
        }
        return material;
      });
      if (glow || translucent) mesh.material = Array.isArray(mesh.material) ? next : next[0]!;
      if (glow) out.glow++;
      if (translucent) out.shades++;
    });
  }
  return out;
}

/** LV-9 1d: a mesh's surface area in world space (m²), triangles summed. */
export function worldArea(mesh: Mesh, include?: (material: Material) => boolean): number {
  const position = mesh.geometry?.getAttribute('position');
  if (!position) return 0;
  const index = mesh.geometry.getIndex();
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const at = (i: number, v: Vector3) => v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
  const count = index ? index.count : position.count;
  let area = 0;
  const slots = materialsOf(mesh);
  const groups = include && Array.isArray(mesh.material)
    ? mesh.geometry.groups.filter((g) => {
        const m = slots[g.materialIndex ?? 0];
        return m && include(m);
      }) : null;
  for (let i = 0; i + 2 < count; i += 3) {
    if (groups && !groups.some((g) => i >= g.start && i < g.start + g.count)) continue;
    const i0 = index ? index.getX(i) : i;
    const i1 = index ? index.getX(i + 1) : i + 1;
    const i2 = index ? index.getX(i + 2) : i + 2;
    at(i0, a);
    at(i1, b);
    at(i2, c);
    area += b.sub(a).cross(c.sub(a)).length() / 2;
  }
  return area;
}

/**
 * CV3-10-2 (spec §4.2): built-in wall / recess LED in the render. The diffuser face (hidden live, `userData.ledDiffuser`, only present while the
 * "Gizli LED" switch is on) becomes an emitter at the lamp-glow cap (`GLOW_NITS` x 3000 K), on the 16 mm face rather than the 8 mm strip so the
 * tracer sees a wider, dimmer source (fewer fireflies); the strip body itself (`userData.ledStrip`) loses its raster glow and stays a plain diffuser.
 */
function builtInLedLook(scene: Scene, created: Set<Material>): number {
  const colour = kelvinToLinearRgb(BUILT_IN_LED_KELVIN);
  let emitters = 0;
  scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const m = mesh.material as MeshStandardMaterial;
    if (!m.isMeshStandardMaterial) return;
    if (mesh.userData.ledDiffuser === true) {
      const glow = withGlow(m, colour);
      // CV3-11: a large emitter (a back-lit niche back) is a share of the strip cap.
      if (typeof mesh.userData.ledGlowScale === 'number') glow.emissiveIntensity = mesh.userData.ledGlowScale;
      created.add(glow);
      mesh.material = glow;
      emitters++;
    } else if (mesh.userData.ledStrip === true) {
      const plain = m.clone();
      plain.userData = { ...m.userData };
      plain.emissiveIntensity = 0;
      // CV3-11: the glow tint of a back-lit niche's strips must not tint the plain diffuser (the clone drops the shader patch).
      plain.vertexColors = false;
      created.add(plain);
      mesh.material = plain;
    }
  });
  return emitters;
}

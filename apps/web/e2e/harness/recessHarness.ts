/**
 * CV2-09b2 test-only harness. It is served by the Vite dev server from this e2e folder (never part of the app bundle) and
 * drives the REAL `recessMaterials.ts` in a real WebGL context with owned procedural meshes, so Playwright can probe
 * actual rendered pixels of the colour pass (lit and unlit) and of the directional, spot and point shadow passes.
 * `mask: false` is the negative control: the very same scene without the discard installed.
 */
import {
  AmbientLight,
  BoxGeometry,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Scene,
  SpotLight,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three';
import type { RecessCutout } from '@keyif/scene-engine';
import { createRecessState, installRecessMasks, writeRecessCutouts, type RecessInstall, type RecessState } from '../../src/editor/three/recessMaterials';

type HostKind = 'slab' | 'slab-six' | 'slab-transparent' | 'slab-basic' | 'cabinet' | 'cabinet-bowl';
type LightKind = 'ambient' | 'directional' | 'spot' | 'point';
export interface HarnessConfig {
  host: HostKind;
  light: LightKind;
  /** false = negative control: the discard is never installed. */
  mask: boolean;
  /** Host yaw (rad) of the nested transform chain; cutouts are built from `hole` through it. */
  yaw?: number;
  /** Hole centre in the host's local frame and its half extents (guest-local axes, already inset). */
  hole?: { x: number; z: number; hx: number; hz: number };
  /** Surface depth of the hole below the host top. */
  depth?: number;
}
export type Rgb = [number, number, number];

const W = 480;
const H = 360;
const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H, false);
renderer.shadowMap.enabled = true;
const gl = renderer.getContext();

const TOP = 0.9;
const DEFAULT_HOLE = { x: 0.35, z: 0, hx: 0.2, hz: 0.2 };
const camera = new PerspectiveCamera(16, W / H, 0.1, 60);
camera.up.set(0, 0, -1);
camera.position.set(0.3, 12, -0.2);
camera.lookAt(0.3, 0, -0.2);
camera.updateMatrixWorld();

const tan = '#c9a36b';
const blue = '#1f4fd6';

interface Built {
  scene: Scene;
  host: Mesh;
  outer: Group;
  state: RecessState | null;
  install: RecessInstall | null;
  cutout: RecessCutout | null;
  materials: Set<Material>;
  point: (local: { x: number; y: number; z: number }) => Vector3;
}
let current: Built | null = null;

function hostMesh(kind: HostKind): Mesh {
  const slab = kind.startsWith('slab');
  const geometry = slab ? new BoxGeometry(1.6, 0.1, 0.6) : new BoxGeometry(1.2, 0.9, 0.6);
  let material: Material | Material[];
  if (kind === 'slab-six')
    material = ['#c9a36b', '#a08050', '#c9a36b', '#806040', '#b09060', '#c9a36b'].map((color) => new MeshStandardMaterial({ color }));
  else if (kind === 'slab-transparent') material = new MeshStandardMaterial({ color: tan, transparent: true, opacity: 0.95 });
  else if (kind === 'slab-basic') material = new MeshBasicMaterial({ color: tan });
  else material = new MeshStandardMaterial({ color: tan, side: slab ? undefined : DoubleSide });
  const mesh = new Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.position.y = slab ? 0.85 : 0.45;
  return mesh;
}

function lightFor(kind: LightKind, hole: Vector3): { lights: Object3D[]; patch: (h: Vector3) => Vector3 } {
  const lights: Object3D[] = [new HemisphereLight('#ffffff', '#666666', 0.35)];
  const floorAlong = (origin: Vector3, direction: Vector3) => origin.clone().addScaledVector(direction, origin.y / -direction.y);
  if (kind === 'ambient') {
    lights.push(new AmbientLight('#ffffff', 1));
    return { lights, patch: (h) => new Vector3(h.x, 0, h.z) };
  }
  const position = new Vector3(hole.x - 2.4, 2, hole.z);
  const shadow = (light: DirectionalLight | SpotLight | PointLight) => {
    light.castShadow = true;
    light.shadow.mapSize.set(1024, 1024);
    light.shadow.bias = -0.0004;
    light.shadow.normalBias = 0.01;
  };
  if (kind === 'directional') {
    const light = new DirectionalLight('#ffffff', 3);
    // Travelling towards +x at about 31 degrees above the floor.
    light.position.copy(hole).add(new Vector3(-4, 2.4, 0));
    light.target.position.copy(hole);
    light.shadow.camera.left = -3;
    light.shadow.camera.right = 3;
    light.shadow.camera.top = 3;
    light.shadow.camera.bottom = -3;
    light.shadow.camera.near = 0.5;
    light.shadow.camera.far = 14;
    shadow(light);
    lights.push(light, light.target);
    return { lights, patch: (h) => floorAlong(h, new Vector3(4, -2.4, 0).normalize()) };
  }
  if (kind === 'spot') {
    const light = new SpotLight('#ffffff', 3, 0, Math.PI / 3.2, 0.2, 0);
    light.position.copy(position);
    light.target.position.copy(hole);
    light.shadow.camera.near = 0.3;
    light.shadow.camera.far = 10;
    shadow(light);
    lights.push(light, light.target);
    return { lights, patch: (h) => floorAlong(h, h.clone().sub(position).normalize()) };
  }
  const light = new PointLight('#ffffff', 3, 0, 0);
  light.position.copy(position);
  light.shadow.camera.near = 0.3;
  light.shadow.camera.far = 10;
  shadow(light);
  lights.push(light);
  return { lights, patch: (h) => floorAlong(h, h.clone().sub(position).normalize()) };
}

function collectMaterials(root: Object3D): Set<Material> {
  const found = new Set<Material>();
  root.traverse((object) => {
    const mesh = object as Mesh;
    for (const material of [mesh.material, mesh.customDepthMaterial, mesh.customDistanceMaterial].flat())
      if (material) found.add(material as Material);
  });
  return found;
}

function disposeAll(built: Built | null) {
  if (!built) return;
  built.install?.dispose();
  for (const material of collectMaterials(built.scene)) material.dispose();
  built.host.geometry.dispose();
}

function build(config: HarnessConfig): Built {
  disposeAll(current);
  const scene = new Scene();
  scene.background = null;
  const floor = new Mesh(new PlaneGeometry(14, 14), new MeshStandardMaterial({ color: '#808080' }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.05;
  floor.receiveShadow = true;
  scene.add(floor);

  // Nested transform chain: outer (yaw + offset) > inner (offset) > mesh.
  const outer = new Group();
  outer.position.set(0.3, 0, -0.2);
  outer.rotation.y = config.yaw ?? 0;
  const inner = new Group();
  inner.position.set(0.1, 0, 0.05);
  const host = hostMesh(config.host);
  inner.add(host);
  if (config.host === 'cabinet-bowl') {
    const bowl = new Mesh(new BoxGeometry(0.5, 0.02, 0.3), new MeshStandardMaterial({ color: blue }));
    bowl.position.set((config.hole ?? DEFAULT_HOLE).x, 0.71, (config.hole ?? DEFAULT_HOLE).z);
    inner.add(bowl);
  }
  outer.add(inner);
  scene.add(outer);
  scene.updateMatrixWorld(true);
  const point = (local: { x: number; y: number; z: number }) => new Vector3(local.x, local.y, local.z).applyMatrix4(inner.matrixWorld);

  const hole = config.hole ?? DEFAULT_HOLE;
  const holeWorld = point({ x: hole.x, y: TOP, z: hole.z });
  const { lights } = lightFor(config.light, holeWorld);
  for (const light of lights) scene.add(light);

  const built: Built = { scene, host, outer, state: null, install: null, cutout: null, materials: new Set(), point };
  if (config.mask) {
    built.state = createRecessState();
    built.install = installRecessMasks(host, built.state);
    built.cutout = {
      guestId: 'g',
      cx: holeWorld.x,
      cz: holeWorld.z,
      hx: hole.hx,
      hz: hole.hz,
      rotationY: config.yaw ?? 0,
      yMin: TOP - (config.depth ?? (config.host.startsWith('slab') ? 0.12 : 0.2)) - 0.001,
      yMax: TOP + 0.001,
    };
    writeRecessCutouts(built.state, [built.cutout]);
  }
  built.materials = collectMaterials(scene);
  current = built;
  return built;
}

function render(): number {
  renderer.render(current!.scene, camera);
  return renderer.info.programs?.length ?? 0;
}

function pixel(world: Vector3): Rgb {
  const ndc = world.clone().project(camera);
  const x = Math.round(((ndc.x + 1) / 2) * W);
  const y = Math.round(((ndc.y + 1) / 2) * H);
  const buffer = new Uint8Array(4);
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
  return [buffer[0]!, buffer[1]!, buffer[2]!];
}

/** Probes in the host's local frame at height `y`; `floor` probes are the lit patch and its shadow neighbour. */
function run(config: HarnessConfig) {
  const built = build(config);
  const hole = config.hole ?? DEFAULT_HOLE;
  const programs = render();
  const probes: Record<string, Rgb> = {
    hole: pixel(built.point({ x: hole.x, y: TOP, z: hole.z })),
    // Intact rim: 6 cm beyond the inset rectangle along the host-local +z axis (inside the host body).
    rim: pixel(built.point({ x: hole.x, y: TOP, z: hole.z + hole.hz + 0.08 })),
    rimX: pixel(built.point({ x: hole.x - hole.hx - 0.08, y: TOP, z: hole.z })),
  };
  if (config.light !== 'ambient') {
    const holeWorld = built.point({ x: hole.x, y: 0.85, z: hole.z });
    const { patch } = lightFor(config.light, built.point({ x: hole.x, y: TOP, z: hole.z }));
    const lit = patch(holeWorld);
    probes.patch = pixel(lit);
    // Shadow side: the same ray through the intact rim beside the hole lands in the slab's shadow.
    probes.shadow = pixel(patch(built.point({ x: hole.x, y: 0.85, z: hole.z + hole.hz + 0.08 })));
    probes.shadowFar = pixel(patch(built.point({ x: hole.x - hole.hx - 0.08, y: 0.85, z: hole.z })));
  }
  return { programs, probes, owned: built.state?.owned.length ?? 0, unsupported: built.state?.unsupported ?? 0, patchFailures: built.state?.patchFailures ?? 0 };
}

const programCount = () => renderer.info.programs?.length ?? 0;

/** Resource gates: warmed program count across add/drag/remove cycles, release after unmount, frame time record. */
function resources() {
  const built = build({ host: 'slab', light: 'directional', mask: true });
  const state = built.state!;
  const frames = (count: number) => {
    for (let frame = 0; frame < count; frame++) render();
  };
  const cutoutAt = (x: number, z: number, id: string): RecessCutout => ({ ...built.cutout!, cx: x, cz: z, guestId: id });
  const four = [cutoutAt(0.3, 0, 'a'), cutoutAt(-0.3, 0, 'b'), cutoutAt(-0.1, 0.1, 'c'), cutoutAt(0.6, -0.1, 'd')];
  const baseline = (() => {
    // Programs of a scene with no host at all (floor + hemisphere light): what the unmounted state must return to.
    const probeScene = new Scene();
    const floor = new Mesh(new PlaneGeometry(1, 1), new MeshStandardMaterial({ color: '#808080' }));
    floor.receiveShadow = true;
    probeScene.add(floor, new HemisphereLight('#ffffff', '#666666', 0.35));
    renderer.render(probeScene, camera);
    const count = programCount();
    floor.material.dispose();
    floor.geometry.dispose();
    return count;
  })();
  // Warm-up. Three bakes the light counts of the frame a depth/distance material first renders into its program, so the
  // first host settles over a few frames; an extra instance mounted and removed completes the variant set.
  frames(4);
  const hostOnly = programCount();
  const mountInstance = (index: number) => {
    const instance = new Mesh(built.host.geometry.clone(), new MeshStandardMaterial({ color: tan }));
    instance.castShadow = true;
    instance.receiveShadow = true;
    instance.position.set(0, 0.85, 1.5 + index * 0.001);
    built.scene.add(instance);
    const instanceState = createRecessState();
    const install = installRecessMasks(instance, instanceState);
    writeRecessCutouts(instanceState, [cutoutAt(0.35, 1.5, 'z')]);
    return {
      owned: () => instanceState.owned.length,
      remove() {
        install.dispose();
        built.scene.remove(instance);
        (instance.material as Material).dispose();
        instance.geometry.dispose();
      },
    };
  };
  let instance = mountInstance(0);
  frames(4);
  const withInstance = programCount();
  const ownedWhileMounted = instance.owned() + state.owned.length;
  instance.remove();
  frames(2);
  const afterFirstRemoval = programCount();
  // Steady state at fixed material and light configuration: add / drag / remove, 12 cycles. Host openings change by
  // uniform writes only; every extra instance reuses the warmed programs.
  const mounted = new Set<number>();
  const removed = new Set<number>();
  const hostOpenings = new Set<number>();
  for (let cycle = 1; cycle <= 12; cycle++) {
    writeRecessCutouts(state, [cutoutAt(0.3 + (cycle % 5) * 0.02, 0, 'a')]);
    hostOpenings.add(render());
    writeRecessCutouts(state, four.map((cutout, index) => ({ ...cutout, cx: cutout.cx + (cycle % 3) * 0.01 * (index + 1) })));
    hostOpenings.add(render());
    instance = mountInstance(cycle);
    frames(2);
    mounted.add(programCount());
    writeRecessCutouts(state, []);
    render();
    instance.remove();
    frames(1);
    removed.add(programCount());
  }
  // Frame time baseline with 0 and 4 masks (record only; D7). A 1x1 read-back forces the GPU work to finish.
  const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  const timed = (cutouts: RecessCutout[]) => {
    writeRecessCutouts(state, cutouts);
    frames(3);
    sync();
    const start = performance.now();
    frames(60);
    sync();
    return (performance.now() - start) / 60;
  };
  const withoutMasks = timed([]);
  const withMasks = timed(four);
  // Unmount: owned materials and programs are released, back to the floor-only baseline.
  const ownedBefore = state.owned.length;
  disposeAll(built);
  current = null;
  const probeScene = new Scene();
  const floor = new Mesh(new PlaneGeometry(1, 1), new MeshStandardMaterial({ color: '#808080' }));
  floor.receiveShadow = true;
  probeScene.add(floor, new HemisphereLight('#ffffff', '#666666', 0.35));
  renderer.render(probeScene, camera);
  return {
    baselinePrograms: baseline,
    hostOnlyPrograms: hostOnly,
    withInstancePrograms: withInstance,
    afterFirstRemovalPrograms: afterFirstRemoval,
    mountedPrograms: [...mounted],
    removedPrograms: [...removed],
    hostOpeningPrograms: [...hostOpenings],
    ownedWhileMounted,
    ownedBefore,
    ownedAfter: state.owned.length,
    afterUnmountPrograms: programCount(),
    frameMsWithoutMasks: withoutMasks,
    frameMsWithMasks: withMasks,
    renderer: gl.getParameter(gl.VERSION) as string,
  };
}

declare global {
  interface Window {
    recessHarness: { run: typeof run; resources: typeof resources; shaderErrors: string[]; webgl2: boolean };
  }
}
const shaderErrors: string[] = [];
const originalError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  shaderErrors.push(args.map(String).join(' '));
  originalError(...args);
};
window.recessHarness = { run, resources, shaderErrors, webgl2: gl instanceof WebGL2RenderingContext };

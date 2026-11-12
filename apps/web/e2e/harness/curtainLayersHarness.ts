/**
 * CV2-21b test-only harness (served by the Vite dev server from this e2e folder, never part of the app bundle). It draws a room with
 * windows in a real WebGL context using the REAL layered-rail geometry (`layeredWallRailGeometry`, `layeredKornisGeometry`), the REAL
 * render plan (`curtainLayerPlans`: layer order, fold scale, occlusion) and the REAL engine poses (`curtainOnRail`, `railHeight`). The
 * curtains are procedural pleated panels standing in for the GLBs (fold depth 0.10 / 0.13 m like the measured G3a depths), so Playwright can
 * take screenshots and a frame-time measurement without a catalogue. `fold` / `order` switched off are the negative controls.
 */
import {
  AmbientLight, BoxGeometry, Color, DirectionalLight, DoubleSide, Group, HemisphereLight, Mesh, MeshStandardMaterial,
  PerspectiveCamera, PlaneGeometry, Scene, WebGLRenderer, type BufferGeometry,
} from 'three';
import { emptyScene, rectangularRoomPolygon, type CurtainRail, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { curtainOnRail, railHeight, wallsOf } from '@keyif/scene-engine';
import { applyCurtainLayer, curtainLayerPlans } from '../../src/editor/curtainLayerRender';
import { layeredKornisGeometry, layeredWallRailGeometry } from '../../src/editor/three/railLayerGeometry';
import type { EditorProduct } from '../../src/editor/editor.api';

export interface HarnessConfig {
  mount: 'WALL' | 'CEILING';
  /** 1, 2 or 3 layers; curtains: 1 = a drape, 2 = tül + kadife, 3 = tül + blackout + kadife. */
  layers: 1 | 2 | 3;
  /** false: the fold compression is not applied (negative control: neighbouring folds interpenetrate). */
  fold?: boolean;
  /** false: render order is not applied (negative control for the blended tül). */
  order?: boolean;
  /** 'front' looks straight at the window, 'side' from an oblique corner, 'top' from above. */
  view?: 'front' | 'side' | 'top';
  /** Shift each layer's curtain along the rail (metres per layer step) so a back layer shows beside the front one, as with gathered curtains. */
  stagger?: number;
  /** Negative control for z-fighting: every layer's curtain on the SAME line with the same folds (the legacy stack), no order, no fold scale. */
  coplanar?: boolean;
  /** Touch-style occlusion skip: a curtain whose plan has an `occlusion` (covered by a closed drape in front) is not drawn. */
  skipOccluded?: boolean;
  /** Windows along the wall (benchmark: 3) and the triangles per curtain panel (benchmark: ~10k like a G3a pair). */
  windows?: number;
  segments?: number;
}

const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
const gl = renderer.getContext();

const ROOM_W = 7.2;
/** One curtain panel's width: narrower than the window wall bay, so staggered layers show beside each other. */
const CURTAIN_W = 1.0;
const room = (windows: number): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(ROOM_W, 3.6),
  ceilingHeight: 2.7,
  openings: Array.from({ length: windows }, (_, i) => ({
    id: `w${i}`, wallIndex: 0, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9,
    offset: windows === 1 ? (ROOM_W - 1.2) / 2 : 0.9 + (i * (ROOM_W - 1.8 - 1.2)) / (windows - 1), swing: 'NONE' as const,
  })),
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});

/** A pleated panel (origin bottom-centre, z-centred on the rod line), `amp` = peak-to-peak fold depth. */
function pleated(width: number, height: number, amp: number, folds: number, segments: number): BufferGeometry {
  const sx = Math.max(8, Math.round(Math.sqrt(segments / 2) * 1.6));
  const sy = Math.max(2, Math.round(segments / 2 / sx));
  const g = new PlaneGeometry(width, height, sx, sy);
  const p = g.attributes.position!;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    p.setZ(i, (amp / 2) * Math.sin((x / width) * folds * Math.PI * 2));
    p.setY(i, p.getY(i) + height / 2);
  }
  g.computeVertexNormals();
  return g;
}

interface Look { name: string; color: string; amp: number; tul: boolean; slug: string }
const LOOKS: Record<'tul' | 'blackout' | 'kadife' | 'drape', Look> = {
  tul: { name: 'Kruşe tül', color: '#efe9dc', amp: 0.1, tul: true, slug: 'perde' },
  blackout: { name: 'Karartma', color: '#4d4a55', amp: 0.06, tul: false, slug: 'perde' },
  kadife: { name: 'Kadife fon', color: '#8a3b3b', amp: 0.13, tul: false, slug: 'perde' },
  drape: { name: 'Keten fon', color: '#9a8466', amp: 0.1, tul: false, slug: 'perde' },
};
const LAYER_LOOKS: Record<1 | 2 | 3, (keyof typeof LOOKS)[]> = { 1: ['drape'], 2: ['tul', 'kadife'], 3: ['tul', 'blackout', 'kadife'] };

function build(cfg: HarnessConfig) {
  const windows = cfg.windows ?? 1;
  const roomDoc = room(windows);
  const wall = wallsOf(roomDoc.floorPolygon)[0]!;
  const scene = new Scene();
  scene.background = new Color('#1b1b1d');
  scene.add(new AmbientLight('#ffffff', 0.9), new HemisphereLight('#ffffff', '#8a8a8a', 0.5));
  const sun = new DirectionalLight('#fff4e0', 1.4);
  sun.position.set(2, 3, 5);
  scene.add(sun);
  const std = (color: string, extra: Partial<MeshStandardMaterial> = {}) => new MeshStandardMaterial({ color, roughness: 0.9, side: DoubleSide, ...extra });
  // Floor, ceiling, side walls.
  const floor = new Mesh(new PlaneGeometry(ROOM_W, 3.6), std('#b49b78'));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(ROOM_W / 2, 0, 1.8);
  const ceiling = new Mesh(new PlaneGeometry(ROOM_W, 3.6), std('#f1efe9'));
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.set(ROOM_W / 2, 2.7, 1.8);
  const side = (x: number) => {
    const m = new Mesh(new PlaneGeometry(3.6, 2.7), std('#d9d4c8'));
    m.rotation.y = Math.PI / 2;
    m.position.set(x, 1.35, 1.8);
    return m;
  };
  scene.add(floor, side(0), side(ROOM_W));
  if (cfg.view !== 'top') scene.add(ceiling);
  // The window wall (z = 0) with one opening per window (boxes around it) and a bright sky plane behind.
  const slab = (x0: number, x1: number, y0: number, y1: number) => {
    const m = new Mesh(new BoxGeometry(x1 - x0, y1 - y0, 0.1), std('#e6e1d6'));
    m.position.set((x0 + x1) / 2, (y0 + y1) / 2, -0.05);
    return m;
  };
  let cursor = 0;
  for (const o of roomDoc.openings) {
    scene.add(slab(cursor, o.offset, 0, 2.7), slab(o.offset, o.offset + o.width, 0, o.sillHeight), slab(o.offset, o.offset + o.width, o.sillHeight + o.height, 2.7));
    cursor = o.offset + o.width;
    const frame = new Mesh(new BoxGeometry(o.width + 0.06, o.height + 0.06, 0.04), std('#ffffff', { transparent: true, opacity: 0.0 }));
    frame.position.set(o.offset + o.width / 2, o.sillHeight + o.height / 2, -0.02);
    const sky = new Mesh(new PlaneGeometry(o.width, o.height), new MeshStandardMaterial({ color: '#cfe6ff', emissive: '#bcd8ff', emissiveIntensity: 1.0 }));
    sky.position.set(o.offset + o.width / 2, o.sillHeight + o.height / 2, -0.12);
    scene.add(frame, sky);
  }
  scene.add(slab(cursor, ROOM_W, 0, 2.7));

  // Rails, curtains: the real engine poses and the real render plan.
  const looks = LAYER_LOOKS[cfg.layers];
  const products: Record<string, EditorProduct> = {};
  const rails: CurtainRail[] = [];
  const items: PlacedItem[] = [];
  roomDoc.openings.forEach((o, w) => {
    const id = `r${w}`;
    const layers = cfg.layers === 1 ? undefined : looks.map((_l, k) => ({ itemId: `c${w}-${k}` }));
    const base: CurtainRail = { id, wallIndex: 0, offset: o.offset - 0.45, length: o.width + 0.9, height: 2.45, mount: cfg.mount, ...(layers ? { layers } : {}) };
    const rail: CurtainRail = { ...base, height: railHeight(base, roomDoc) };
    rails.push(rail);
    looks.forEach((look, k) => {
      const spec = LOOKS[look];
      const pid = `p-${look}`;
      products[pid] = { id: pid, slug: pid, name: spec.name, categorySlug: spec.slug, width: CURTAIN_W, depth: spec.amp + 0.005, height: 2.3, anchorType: 'WALL' } as unknown as EditorProduct;
      const shift = cfg.layers === 1 ? 0 : (k - (cfg.layers - 1) / 2) * (cfg.stagger ?? 0);
      const p = curtainOnRail(rail, wall, o.offset + o.width / 2 + shift, 2.3, rail.height, CURTAIN_W, cfg.layers === 1 || cfg.coplanar ? 0 : k);
      items.push({ id: `c${w}-${k}`, productId: pid, variantId: null, assetVersion: 1, position: { x: p.x, y: p.y, z: p.z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' });
    });
    // Hardware: layered rails use the real layered geometry; one layer is drawn as a plain rod / track for orientation.
    const hw = new Group();
    const metal = new MeshStandardMaterial({ color: cfg.mount === 'WALL' ? '#3a3a3c' : '#d8d8d4', metalness: 0.5, roughness: 0.4 });
    const geometry = cfg.mount === 'WALL' ? layeredWallRailGeometry({ ...rail, layers: rail.layers ?? [{}, {}] }, wall, rail.height) : layeredKornisGeometry({ ...rail, layers: rail.layers ?? [{}, {}] }, wall, rail.height + 0.04);
    if (geometry) hw.add(new Mesh(geometry.rods, metal), new Mesh(geometry.brackets, metal));
    scene.add(hw);
  });
  const sceneDoc = { ...emptyScene('h'), curtainRails: rails, items };
  const plans = curtainLayerPlans(sceneDoc, roomDoc, products);
  const segments = cfg.segments ?? 3000;
  for (const item of items) {
    const look = LOOKS[item.productId.slice(2) as keyof typeof LOOKS];
    const group = new Group();
    const mat = new MeshStandardMaterial({
      color: look.color, roughness: 0.95, side: DoubleSide, transparent: look.tul, opacity: look.tul ? 0.85 : 1, depthWrite: !look.tul,
    });
    // The coplanar control also tessellates the second curtain differently, so its depth is interpolated differently: a true depth tie.
    const panel = new Mesh(pleated(CURTAIN_W, 2.3, cfg.coplanar ? 0.1 : look.amp, 9, cfg.coplanar && item.id.endsWith('-1') ? Math.round(segments * 1.37) : segments), mat);
    group.add(panel);
    group.position.set(item.position.x, item.position.y, item.position.z);
    const plan = plans.get(item.id);
    if (plan && cfg.skipOccluded && plan.occlusion) group.visible = false;
    if (plan) applyCurtainLayer(group, cfg.order === false || cfg.coplanar ? 0 : plan.renderOrder, cfg.fold === false || cfg.coplanar ? 1 : plan.foldScale);
    scene.add(group);
  }
  const camera = new PerspectiveCamera(38, canvas.clientWidth / Math.max(1, canvas.clientHeight), 0.1, 40);
  const cx = ROOM_W / 2;
  const view = cfg.view ?? 'front';
  if (windows > 1) camera.position.set(cx, 1.5, 4.2);
  else if (view === 'front') camera.position.set(cx, 1.55, 4.9);
  else if (view === 'side') camera.position.set(cx + 1.9, 1.7, 3.3);
  else camera.position.set(cx + 0.3, 3.6, 2.6);
  camera.lookAt(cx, view === 'top' ? 2.3 : 1.45, 0);
  if (windows > 1) camera.fov = 70;
  // A portrait phone keeps the horizontal field of view of the landscape one.
  if (camera.aspect < 1) camera.fov = (2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) / camera.aspect) * 180) / Math.PI;
  camera.updateProjectionMatrix();
  return { scene, camera, plans };
}

function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  renderer.setPixelRatio(dpr);
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
}

declare global {
  interface Window {
    __renderCurtains: (cfg: HarnessConfig) => { items: number; plans: Record<string, { layer: number; renderOrder: number; foldScale: number }>; draw: { calls: number; triangles: number } };
    /** Renders `steps` frames with the camera jittered by `step` metres each and returns, for every consecutive pair, the share of pixels that changed a lot. */
    __jitter: (cfg: HarnessConfig, steps: number, step: number) => { maxChanged: number; meanChanged: number };
    __bench: (cfg: HarnessConfig, frames: number) => { msPerFrame: number; calls: number; triangles: number };
  }
}

window.__renderCurtains = (cfg) => {
  resize();
  const built = build(cfg);
  renderer.render(built.scene, built.camera);
  const plans = Object.fromEntries([...built.plans.entries()].map(([id, p]) => [id, { layer: p.layer, renderOrder: p.renderOrder, foldScale: p.foldScale }]));
  return { items: built.plans.size, plans, draw: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles } };
};

window.__jitter = (cfg, steps, step) => {
  resize();
  const built = build(cfg);
  const w = gl.drawingBufferWidth;
  const h = gl.drawingBufferHeight;
  const grab = () => {
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  };
  const fov0 = built.camera.fov;
  let previous: Uint8Array | null = null;
  const shares: number[] = [];
  for (let i = 0; i < steps; i++) {
    // A field-of-view nudge changes the depth rasterisation but not the parallax between layers (a camera move would shift layers against each other).
    built.camera.fov = fov0 + (i % 2 ? step : -step) * ((i % 3) + 1);
    built.camera.updateProjectionMatrix();
    renderer.render(built.scene, built.camera);
    const px = grab();
    if (previous) {
      let changed = 0;
      for (let k = 0; k < px.length; k += 4)
        if (Math.abs(px[k]! - previous[k]!) + Math.abs(px[k + 1]! - previous[k + 1]!) + Math.abs(px[k + 2]! - previous[k + 2]!) > 90) changed++;
      shares.push(changed / (w * h));
    }
    previous = px;
  }
  return { maxChanged: Math.max(...shares), meanChanged: shares.reduce((a, b) => a + b, 0) / shares.length };
};

window.__bench = (cfg, frames) => {
  resize();
  const built = build({ ...cfg, windows: 3, segments: cfg.segments ?? 10_000 });
  renderer.render(built.scene, built.camera);
  const pixel = new Uint8Array(4);
  const t0 = performance.now();
  for (let i = 0; i < frames; i++) {
    built.camera.position.x += i % 2 ? -0.001 : 0.001;
    renderer.render(built.scene, built.camera);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  }
  const ms = (performance.now() - t0) / frames;
  return { msPerFrame: ms, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
};

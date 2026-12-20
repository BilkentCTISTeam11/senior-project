// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { BoxGeometry, Group, Mesh, type MeshStandardMaterial, PerspectiveCamera, Raycaster, ShaderLib, Vector3, type Material } from 'three';
import { recessCutoutsByHost } from '@keyif/scene-engine';
import type { EditorProduct } from '../editor.api';
import { mapEditorAssetUrls } from '../editor.api';
import { dimsOf, recessRootGeometryMapOf, useEditorStore } from '../editor.store';
import { assetOf, counter, gateOffSink, guestItem, hostItem, loadScene, room, sceneOf, sink, state, tap } from '../recessTestKit';
import { onLampShadowRefresh } from './lampShadows';
import { PlacedItemMesh } from './PlacedItemMesh';
import { recessRenderRefusedNow } from './recessRenderIssues';

// CV2-09b2: real R3F tree and pointer dispatch (as surfaceGuestPicking.test.tsx), a stubbed renderer, procedural GLBs.
const device = vi.hoisted(() => ({ touch: false }));
const gltfLoads = vi.hoisted(() => [] as string[]);
// CV2-15: urls whose load is still in flight (useGLTF suspends on them) and urls passed to useGLTF.preload.
const pendingLoads = vi.hoisted(() => new Map<string, { promise: Promise<void>; resolve: () => void }>());
const preloads = vi.hoisted(() => [] as string[]);
vi.mock('../../lib/device', () => ({
  isTouchFirst: () => device.touch,
  deviceTier: () => (device.touch ? 'touch' : 'desktop'),
}));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
vi.mock('@react-three/drei', async () => {
  const { BoxGeometry, Group, Mesh, MeshStandardMaterial } = await import('three');
  return {
    Edges: () => null,
    // A cached GLTF: the same scene object is returned for a url every time, like drei's useGLTF cache.
    useGLTF: Object.assign((url: string) => {
      gltfLoads.push(url);
      const pending = pendingLoads.get(url);
      if (pending) throw pending.promise;
      const cached = cache.get(url);
      if (cached) return cached;
      const scene = new Group();
      const slab = url.includes('sink');
      // Host: a solid 2 x 0.9 x 0.6 body. Sink: only the bowl floor, so the host top hides it unless it is cut.
      const mesh = new Mesh(
        slab ? new BoxGeometry(0.5, 0.05, 0.3) : new BoxGeometry(2, 0.9, 0.6),
        new MeshStandardMaterial({ color: '#c9b9a0' }),
      );
      mesh.position.y = slab ? 0.025 : 0.45;
      scene.add(mesh);
      const loaded = { scene };
      cache.set(url, loaded);
      return loaded;
    }, { preload: (url: string) => void preloads.push(url) }),
  };
});
vi.mock('react-i18next', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
const cache = new Map<string, { scene: Group }>();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 800, height: 800, top: 0, left: 0 };
let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
let camera: PerspectiveCamera;

const stubRenderer = (target: HTMLCanvasElement) => ({
  domElement: target,
  xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
  shadowMap: { enabled: false, type: 0, needsUpdate: false },
  render: () => {},
  setSize: () => {},
  setPixelRatio: () => {},
  getPixelRatio: () => 1,
  dispose: () => {},
});
const pixelOver = (x: number, y: number, z: number) => {
  const ndc = new Vector3(x, y, z).project(camera);
  return { offsetX: ((ndc.x + 1) / 2) * SIZE.width, offsetY: ((1 - ndc.y) / 2) * SIZE.height };
};
async function click([x, y, z]: [number, number, number]) {
  const store = _roots.get(canvas)!.store.getState();
  const handlers = store.events.handlers!;
  const target = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), hasPointerCapture: () => false };
  const pointer = (type: string) => {
    const at = pixelOver(x, y, z);
    return {
      type, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, pointerType: device.touch ? 'touch' : 'mouse',
      ...at, clientX: at.offsetX, clientY: at.offsetY, target, stopPropagation: () => {}, preventDefault: () => {},
    } as unknown as PointerEvent;
  };
  store.scene.updateMatrixWorld(true);
  await act(async () => handlers.onPointerDown(pointer('pointerdown')));
  await act(async () => handlers.onPointerUp(pointer('pointerup')));
}

function Items() {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const selectedId = useEditorStore((s) => s.selectedId);
  return scene?.items.map((item) => (
    <PlacedItemMesh
      key={item.id}
      item={item}
      product={products[item.productId]!}
      selected={item.id === selectedId}
      blocked={false}
      warned={false}
      editable
    />
  ));
}

async function mount(products: EditorProduct[], items = [hostItem(), guestItem('s1', 'sink', 'host', { x: 3, y: 0.7, z: 3 })]) {
  loadScene(sceneOf(items), products);
  useEditorStore.setState({ selectedId: null, measurements: { room: false, dimensions: false, spacing: false, person: false } });
  root = createRoot(canvas);
  await root.configure({
    gl: stubRenderer(canvas) as never,
    camera,
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root!.render(<Items />));
}

const sceneRoot = () => _roots.get(canvas)!.store.getState().scene;
/** The draggable group of a placed item, found by its position. */
function groupAt(x: number, y: number, z: number): Group {
  const found = sceneRoot().children.find(
    (child) => Math.abs(child.position.x - x) < 1e-6 && Math.abs(child.position.y - y) < 1e-6 && Math.abs(child.position.z - z) < 1e-6,
  );
  if (!found) throw Error('no group at ' + [x, y, z]);
  return found as Group;
}
const meshesOf = (object: THREE.Object3D) => {
  const found: Mesh[] = [];
  object.traverse((o) => (o as Mesh).isMesh && found.push(o as Mesh));
  return found;
};
// frameloop 'never': bring world matrices up to date as a rendered frame would before every raycast.
const rayHits = (object: THREE.Object3D, raycaster: Raycaster) => {
  sceneRoot().updateMatrixWorld(true);
  return raycaster.intersectObject(object, true);
};
const downHits = (object: THREE.Object3D, x: number, z: number) =>
  rayHits(object, new Raycaster(new Vector3(x, 8, z), new Vector3(0, -1, 0)));
type Compile = (shader: unknown, renderer: unknown) => void;
function compiled(material: Material) {
  const shader = { vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader, uniforms: {} as Record<string, { value: unknown }> };
  (material.onBeforeCompile as Compile)(shader, {});
  return shader;
}

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  device.touch = false;
  gltfLoads.length = 0;
  pendingLoads.clear();
  preloads.length = 0;
  cache.clear();
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
  camera = new PerspectiveCamera(50, 1, 0.05, 200);
  camera.position.set(3, 8, 3);
  camera.up.set(0, 0, -1);
  camera.lookAt(3, 0, 3);
  camera.updateMatrixWorld();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('picking through an opening (C16)', () => {
  it('desktop: a press over the opening selects the recessed guest, the intact rim selects the host', async () => {
    await mount([counter(), sink()]);
    await click([3, 0.9, 3]);
    expect(state().selectedId).toBe('s1');
    await click([3.6, 0.9, 3.05]);
    expect(state().selectedId).toBe('host');
  });

  it('touch: the host hit box filters the opening too; rim and side stay intact', async () => {
    device.touch = true;
    await mount([counter(), sink()]);
    const host = groupAt(3, 0, 3);
    // Both the loaded triangles and the touch hit box of the host are dropped inside the opening.
    expect(downHits(host, 3.02, 3.01)).toHaveLength(0);
    expect(downHits(host, 3.6, 3.05).length).toBeGreaterThan(0);
    // A horizontal ray below the band hits the cabinet body.
    const side = rayHits(host, new Raycaster(new Vector3(-5, 0.3, 3.05), new Vector3(1, 0, 0)));
    expect(side.length).toBeGreaterThan(0);
    await click([3, 0.9, 3]);
    expect(state().selectedId).toBe('s1');
    await click([3.6, 0.9, 3.05]);
    expect(state().selectedId).toBe('host');
  });

  it('a proxy-box host (no current model, no triangles) is cut and picked the same way', async () => {
    const root0 = counter('counter', { currentValidatedAsset: null });
    await mount([root0, sink()]);
    // The legacy asset url must not be loaded for a recess participant without a current model.
    expect(gltfLoads.some((url) => url.includes('counter'))).toBe(false);
    const host = groupAt(3, 0, 3);
    expect(downHits(host, 3.02, 3.01)).toHaveLength(0);
    expect(downHits(host, 3.6, 3.05).length).toBeGreaterThan(0);
    const [box] = meshesOf(host);
    expect(box!.customDepthMaterial).toBeDefined();
    await click([3, 0.9, 3]);
    expect(state().selectedId).toBe('s1');
  });

  it('a rotated host is cut where its opening is, not where an unrotated one would be', async () => {
    const items = [hostItem('host', 'counter', { rotationY: Math.PI / 2 }), guestItem('s1', 'sink', 'host', { x: 3.4, y: 0.7, z: 3 }, { rotationY: Math.PI / 2 })];
    await mount([counter(), sink()], items);
    const host = groupAt(3, 0, 3);
    expect(downHits(host, 3.4, 3.01)).toHaveLength(0);
    expect(downHits(host, 3.0, 3.01).length).toBeGreaterThan(0);
  });
});

describe('model url (09b1 R8)', () => {
  it('touch tier: recess root and guest render the primary url; an ordinary item keeps its mobile derivative', async () => {
    device.touch = true;
    const products = mapEditorAssetUrls([counter(), sink(), tap('tap')]);
    // The root's displayed `asset` was mapped to the derivative, the strict-current primary url never is.
    expect(products[0]!.asset!.glbUrl).toContain('.mobile.glb');
    expect(products[0]!.currentValidatedAsset!.glbUrl).not.toContain('.mobile.glb');
    const items = [hostItem(), guestItem('s1', 'sink', 'host', { x: 3, y: 0.7, z: 3 }), { ...hostItem('t1', 'tap'), position: { x: 1, y: 0, z: 1 } }];
    await mount(products, items);
    expect(gltfLoads).toContain('https://cdn/counter-asset.glb');
    expect(gltfLoads).toContain('https://cdn/sink-asset.glb');
    expect(gltfLoads).not.toContain('https://cdn/counter-asset.mobile.glb');
    expect(gltfLoads).toContain('https://cdn/tap-asset.mobile.glb');
  });

  it('desktop: primary urls, never a pinned assetVersion url, for participants', async () => {
    const pinned = counter('counter', { assetVersions: [{ version: 1, glbUrl: 'https://cdn/counter-old.glb' }] });
    await mount([pinned, sink()]);
    expect(gltfLoads).toContain('https://cdn/counter-asset.glb');
    expect(gltfLoads).not.toContain('https://cdn/counter-old.glb');
  });

  it('an ordinary item still renders its pinned version url (unchanged)', async () => {
    const pinned = tap('tap');
    const withVersion = { ...pinned, assetVersions: [{ version: 1, glbUrl: 'https://cdn/tap-v1.glb' }] };
    await mount([counter(), withVersion], [hostItem(), { ...hostItem('t1', 'tap'), position: { x: 1, y: 0, z: 1 } }]);
    expect(gltfLoads).toContain('https://cdn/tap-v1.glb');
  });
});

describe('desktop recess root on the 1024 derivative (CV2-15)', () => {
  const primary = 'https://cdn/counter-asset.glb';
  const derivative = 'https://cdn/counter-asset.mobile.glb';
  const pend = (url: string) => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    pendingLoads.set(url, { promise, resolve });
    return () => {
      pendingLoads.delete(url);
      resolve();
    };
  };
  const geometryOf = (url: string) => meshesOf(cache.get(url)!.scene)[0]!.geometry;
  // The drawn body: every mesh except the invisible pick-outline box a surface candidate gets.
  const bodyOf = (group: Group) => meshesOf(group).filter((mesh) => !(mesh.material instanceof THREE.MeshBasicMaterial));

  it('keeps the derivative on screen while the primary loads, preloads it at pick start, then shows the cut primary', async () => {
    device.touch = false;
    await mount(mapEditorAssetUrls([counter(), sink()]), [hostItem()]);
    // A mapped root starts with the derivative.
    expect(gltfLoads).toContain(derivative);
    expect(gltfLoads).not.toContain(primary);
    const host = groupAt(3, 0, 3);
    expect(meshesOf(host)[0]!.geometry).toBe(geometryOf(derivative));

    const release = pend(primary);
    await act(async () => state().addItem(state().products.sink!));
    expect(state().surfacePick?.preview?.parentItemId).toBe('host');
    // The pick of a recess guest preloads the root's primary.
    expect(preloads).toContain(primary);
    // The preview made the root a participant: the primary is requested but pending.
    expect(gltfLoads).toContain(primary);
    // Still the derivative model, never the loading proxy box (whose geometry is not a cached GLTF's).
    const shown = bodyOf(host);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.geometry).toBe(geometryOf(derivative));

    await act(async () => release());
    await act(async () => {});
    const swapped = bodyOf(host);
    expect(swapped).toHaveLength(1);
    expect(swapped[0]!.geometry).toBe(geometryOf(primary));
    // The swapped-in primary carries the preview opening.
    expect(compiled(swapped[0]!.material as Material).uniforms.uRecessCount!.value).toBe(1);
    expect(downHits(host, 3.02, 3.01)).toHaveLength(0);
  });

  it('preloads only the candidate hosts of the active pick', async () => {
    // A recess-capable root too small for the 0.6 x 0.4 sink is never a candidate host.
    const mini = counter('mini', { width: 0.3, depth: 0.3 });
    await mount(mapEditorAssetUrls([counter(), mini, sink()]), [hostItem(), hostItem('m1', 'mini', { position: { x: 1, y: 0, z: 1 } })]);
    await act(async () => state().addItem(state().products.sink!));
    expect(state().surfacePick?.hostIds.has('host')).toBe(true);
    expect(state().surfacePick?.hostIds.has('m1')).toBe(false);
    expect(preloads).toContain(primary);
    expect(preloads).not.toContain('https://cdn/mini-asset.glb');
  });

  it('a refusal from the still-shown derivative is ignored; the primary refusing is shown', async () => {
    const unsupported = () => {
      const scene = new Group();
      const mesh = new Mesh(new BoxGeometry(2, 0.9, 0.6), new THREE.ShaderMaterial());
      mesh.position.y = 0.45;
      scene.add(mesh);
      return { scene };
    };
    cache.set(derivative, unsupported());
    await mount(mapEditorAssetUrls([counter(), sink()]), [hostItem()]);
    const release = pend(primary);
    cache.set(primary, unsupported());
    await act(async () => state().addItem(state().products.sink!));
    // The derivative is shown with the preview opening and cannot be cut: no notice, no refused marker.
    expect(state().placementNotice).toBeNull();
    expect(recessRenderRefusedNow()).toBe(false);
    await act(async () => release());
    await act(async () => {});
    expect(state().placementNotice).toBe('editor.recess.renderUnsupported');
    expect(recessRenderRefusedNow()).toBe(true);
  });

  it('a product change on the same item is not deferred: the loading proxy shows until the new model loads', async () => {
    await mount(mapEditorAssetUrls([counter(), counter('counter2')]), [hostItem()]);
    const host = groupAt(3, 0, 3);
    expect(bodyOf(host)[0]!.geometry).toBe(geometryOf(derivative));
    const next = 'https://cdn/counter2-asset.mobile.glb';
    const release = pend(next);
    await act(async () =>
      useEditorStore.setState((s) => ({
        scene: { ...s.scene!, items: s.scene!.items.map((item) => ({ ...item, productId: 'counter2' })) },
      })),
    );
    const loading = bodyOf(host);
    expect(loading).toHaveLength(1);
    expect(loading[0]!.geometry).not.toBe(geometryOf(derivative));
    expect((loading[0]!.material as MeshStandardMaterial).color.getHexString()).toBe('d9d2c8');
    await act(async () => release());
    await act(async () => {});
    expect(bodyOf(host)[0]!.geometry).toBe(geometryOf(next));
  });

  it('an ordinary pick (no recess guest) preloads nothing', async () => {
    await mount(mapEditorAssetUrls([counter(), tap('tap')]), [hostItem()]);
    await act(async () => state().addItem(state().products.tap!));
    expect(preloads).toEqual([]);
  });
});

describe('gate off (S-01): the renderer draws nothing different', () => {
  it('no hook, no shadow material, no raycast override and legacy urls for a scene that would otherwise be recessed', async () => {
    device.touch = true;
    const products = mapEditorAssetUrls([counter(), gateOffSink()]);
    await mount(products);
    for (const mesh of meshesOf(groupAt(3, 0, 3))) {
      for (const material of [mesh.material].flat() as Material[]) {
        expect(Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(material, 'customProgramCacheKey')).toBe(false);
      }
      expect(mesh.customDepthMaterial).toBeUndefined();
      expect(mesh.customDistanceMaterial).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(mesh, 'raycast')).toBe(false);
    }
    // Every hit is intact: nothing is filtered anywhere on the host.
    expect(downHits(groupAt(3, 0, 3), 3, 3).length).toBeGreaterThan(0);
    // The legacy mobile derivative is what a touch device loads for every item while the gate is off.
    expect(gltfLoads).toContain('https://cdn/counter-asset.mobile.glb');
    expect(gltfLoads).not.toContain('https://cdn/counter-asset.glb');
  });
});

describe('the feed is drawn exactly (S-03)', () => {
  const five = (order: number[]) =>
    order.map((i) => guestItem(`s${i}`, 'sink', 'host', { x: 2.15 + i * 0.4, y: 0.7, z: 3 }));
  const drawn = () => {
    const [mesh] = meshesOf(groupAt(3, 0, 3));
    const shader = compiled(mesh!.material as Material);
    const count = shader.uniforms.uRecessCount!.value as number;
    const a = (shader.uniforms.uRecessA!.value as { x: number; y: number; z: number; w: number }[]).slice(0, count);
    return { count, cx: a.map((v) => v.x) };
  };

  it('draws the four cutouts the engine returns for five children, whatever the item order, and shows the limitation', async () => {
    await mount([counter('counter', { width: 2.4 }), sink('sink', { width: 0.34, depth: 0.3 })], [hostItem(), ...five([3, 0, 4, 1, 2])]);
    const expected = recessCutoutsByHost(state().scene!, dimsOf(state().products), room.floorPolygon, recessRootGeometryMapOf(state().products)).get('host')!;
    expect(expected.overflow).toBe(true);
    expect(expected.cutouts).toHaveLength(4);
    const { count, cx } = drawn();
    expect(count).toBe(4);
    expect(cx).toEqual(expected.cutouts.map((c) => c.cx));
    // Five sinks stand on the host, four holes exist.
    expect(sceneRoot().children.length).toBeGreaterThanOrEqual(6);
  });

  it('the same cached GLTF in two hosts keeps different holes per instance', async () => {
    const items = [
      hostItem('h1', 'counter', { position: { x: 3, y: 0, z: 3 } }),
      hostItem('h2', 'counter', { position: { x: 3, y: 0, z: 5 } }),
      guestItem('a', 'sink', 'h1', { x: 2.5, y: 0.7, z: 3 }),
      guestItem('b', 'sink', 'h2', { x: 3.4, y: 0.7, z: 5 }),
      guestItem('c', 'sink', 'h2', { x: 2.6, y: 0.7, z: 5 }),
    ];
    await mount([counter(), sink()], items);
    const counts = [groupAt(3, 0, 3), groupAt(3, 0, 5)].map((g) => {
      const mesh = meshesOf(g)[0]!;
      const shader = compiled(mesh.material as Material);
      return [shader.uniforms.uRecessCount!.value, (shader.uniforms.uRecessA!.value as { x: number }[])[0]!.x];
    });
    expect(counts).toEqual([
      [1, 2.5],
      [2, 3.4], // ascending guest id: b before c
    ]);
    const [m1, m2] = [groupAt(3, 0, 3), groupAt(3, 0, 5)].map((g) => meshesOf(g)[0]!);
    expect(m1!.material).not.toBe(m2!.material);
    expect(m1!.customDepthMaterial).not.toBe(m2!.customDepthMaterial);
  });

  it('colour tint and variant behaviour is kept on a cut host', async () => {
    const tinted = counter('counter', { variants: [{ id: 'v1', name: 'Red', type: 'COLOUR', value: '#ff0000', priceDelta: 0, available: true }] });
    await mount([tinted, sink()], [hostItem('host', 'counter', { variantId: 'v1' }), guestItem('s1', 'sink', 'host', { x: 3, y: 0.7, z: 3 })]);
    const [mesh] = meshesOf(groupAt(3, 0, 3));
    const colour = (mesh!.material as MeshStandardMaterial).color;
    expect(colour.getHexString()).toBe('ff0000');
    expect(compiled(mesh!.material as Material).uniforms.uRecessCount!.value).toBe(1);
  });
});

describe('lifecycle: no stale masks, no leaks', () => {
  it('delete, undo and cancel update the mask without a new shader; unmount disposes the owned materials', async () => {
    await mount([counter(), sink()]);
    const host = groupAt(3, 0, 3);
    const [mesh] = meshesOf(host);
    const material = mesh!.material as Material;
    const version = material.version;
    const depth = mesh!.customDepthMaterial as Material;
    const distance = mesh!.customDistanceMaterial as Material;
    const count = () => compiled(material).uniforms.uRecessCount!.value;
    expect(count()).toBe(1);
    await act(async () => state().removeItem('s1'));
    expect(count()).toBe(0);
    expect(downHits(host, 3.02, 3.01).length).toBeGreaterThan(0); // no stale CPU mask either
    await act(async () => state().undo());
    expect(count()).toBe(1);
    expect(downHits(host, 3.02, 3.01)).toHaveLength(0);
    // The shader source and cache key never changed: only uniforms were written.
    expect(material.version).toBe(version);
    const disposed: Material[] = [];
    for (const owned of [depth, distance, material]) owned.addEventListener('dispose', () => disposed.push(owned));
    await act(async () => root?.unmount());
    root = undefined;
    expect(disposed).toEqual(expect.arrayContaining([depth, distance, material]));
    // The cached GLTF's own geometry and material are not the instance's (never disposed with it).
    const cached = [...cache.values()][0]!.scene;
    expect(meshesOf(cached)[0]!.material).not.toBe(material);
  });

  it('a pick preview shows its derived opening on the active host only and disappears on cancel', async () => {
    await mount([counter(), sink()], [hostItem()]);
    const host = groupAt(3, 0, 3);
    const [mesh] = meshesOf(host);
    expect(Object.prototype.hasOwnProperty.call(mesh!.material, 'onBeforeCompile')).toBe(false);
    await act(async () => state().addItem(state().products.sink!));
    expect(state().surfacePick?.preview).toBeTruthy();
    const material = mesh!.material as Material;
    expect(compiled(material).uniforms.uRecessCount!.value).toBe(1);
    expect(downHits(host, 3.02, 3.01)).toHaveLength(0);
    await act(async () => state().cancelSurfacePick());
    expect(compiled(material).uniforms.uRecessCount!.value).toBe(0);
    expect(downHits(host, 3.02, 3.01).length).toBeGreaterThan(0);
  });
});

describe('unsupported host materials fail visibly', () => {
  it('a ShaderMaterial host is replaced by its proxy and a notice is raised, never an uncut model', async () => {
    cache.set('https://cdn/counter-asset.glb', {
      scene: (() => {
        const scene = new Group();
        scene.add(new Mesh(new BoxGeometry(2, 0.9, 0.6), new THREE.ShaderMaterial()));
        return scene;
      })(),
    });
    await mount([counter(), sink()]);
    expect(state().placementNotice).toBe('editor.recess.renderUnsupported');
    // What remains below the host group is the (cut) placeholder box, not the unsupported mesh.
    const host = groupAt(3, 0, 3);
    const kinds = meshesOf(host).map((m) => (m.material as Material).type);
    expect(kinds).not.toContain('ShaderMaterial');
    // The explanation stays up for as long as the placeholder does (F6).
    expect(recessRenderRefusedNow()).toBe(true);
    // With no opening left there is nothing to cut: the model itself is shown again.
    await act(async () => state().removeItem('s1'));
    expect(meshesOf(groupAt(3, 0, 3)).map((m) => (m.material as Material).type)).toContain('ShaderMaterial');
    expect(recessRenderRefusedNow()).toBe(false);
  });

  it('a material that cannot be cloned is the cached GLTF\'s own: never hooked, never disposed, the host is refused (F4)', async () => {
    const shared = new THREE.MeshStandardMaterial();
    (shared as unknown as { clone?: unknown }).clone = undefined;
    const dispose = vi.fn();
    shared.addEventListener('dispose', dispose);
    const scene = new Group();
    scene.add(new Mesh(new BoxGeometry(2, 0.9, 0.6), shared));
    cache.set('https://cdn/counter-asset.glb', { scene });
    await mount([counter(), sink()]);
    expect(state().placementNotice).toBe('editor.recess.renderUnsupported');
    expect(Object.prototype.hasOwnProperty.call(shared, 'onBeforeCompile')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(scene.children[0], 'raycast')).toBe(false);
    await act(async () => root?.unmount());
    root = undefined;
    expect(dispose).not.toHaveBeenCalled();
    expect(recessRenderRefusedNow()).toBe(false);
  });
});

describe('textures are never disposed with an instance (F8)', () => {
  it('the clones dispose, the shared texture of the cached material does not', async () => {
    const texture = new THREE.Texture();
    const textureDispose = vi.fn();
    texture.addEventListener('dispose', textureDispose);
    const source = new THREE.MeshStandardMaterial({ map: texture, metalness: 1, roughness: 0.37 });
    const sourceDispose = vi.fn();
    source.addEventListener('dispose', sourceDispose);
    const scene = new Group();
    scene.add(new Mesh(new BoxGeometry(2, 0.9, 0.6), source));
    cache.set('https://cdn/counter-asset.glb', { scene });
    await mount([counter(), sink()]);
    const clone = meshesOf(groupAt(3, 0, 3))[0]!.material as MeshStandardMaterial;
    expect(clone).not.toBe(source);
    expect(clone.map).toBe(texture); // shared with the cached GLTF
    expect(clone.metalness).toBe(0);
    expect(source.metalness).toBe(1); // only the instance clone is normalised
    expect(clone.roughness).toBe(source.roughness);
    const cloneDispose = vi.fn();
    clone.addEventListener('dispose', cloneDispose);
    await act(async () => root?.unmount());
    root = undefined;
    expect(cloneDispose).toHaveBeenCalled();
    expect(textureDispose).not.toHaveBeenCalled();
    expect(sourceDispose).not.toHaveBeenCalled();
  });
});

describe('lamp shadow refresh frequency (F1)', () => {
  it('no refresh per pointer move of a drag; one at arm, on delete and on undo; poses outside a drag refresh', async () => {
    await mount([counter(), sink()]);
    let refreshes = 0;
    const off = onLampShadowRefresh(() => refreshes++);
    try {
      await act(async () => useEditorStore.setState({ dragging: true }));
      for (const x of [3.05, 3.1, 3.15, 3.2])
        await act(async () => state().moveItem('host', { x, y: 0, z: 3 }));
      expect(state().scene!.items.find((i) => i.id === 'host')!.position.x).toBeCloseTo(3.2, 3);
      expect(refreshes, 'four drag moves').toBe(0);
      await act(async () => useEditorStore.setState({ dragging: false }));
      // The drag-end refresh belongs to Lights.tsx (its own `dragging` effect); a pose change outside a drag does refresh here.
      await act(async () => state().moveItem('host', { x: 3.1, y: 0, z: 3 }));
      expect(refreshes).toBe(1);
      refreshes = 0;
      await act(async () => state().removeItem('s1'));
      expect(refreshes, 'delete').toBe(1);
      refreshes = 0;
      await act(async () => state().undo());
      // The restored sink's model mounting asks for its own (pre-existing) refresh as well.
      expect(refreshes, 'undo').toBeGreaterThanOrEqual(1);
      expect(refreshes, 'undo').toBeLessThanOrEqual(2);
    } finally {
      off();
    }
  });

  it('a moving pick preview does not refresh per move, appearing and cancelling do', async () => {
    await mount([counter(), sink()], [hostItem()]);
    let refreshes = 0;
    const off = onLampShadowRefresh(() => refreshes++);
    try {
      await act(async () => state().addItem(state().products.sink!));
      expect(refreshes, 'preview appears').toBe(1);
      refreshes = 0;
      for (const x of [3.0, 3.1, 3.2])
        await act(async () => state().previewSurface({ x, y: 5, z: 3 }, { x: 0, y: -1, z: 0 }));
      expect(refreshes, 'preview moves').toBe(0);
      await act(async () => state().cancelSurfacePick());
      expect(refreshes, 'cancel').toBe(1);
    } finally {
      off();
    }
  });
});

describe('a host taller than its opening top (backsplash), mouse and touch (F2)', () => {
  // Listing height 1.05, support top 0.9 from the map: the proxy box is 15 cm above the opening's yMax.
  const backsplash = () => {
    const current = assetOf('counter-asset', [2, 0.6, 1.05], { glbUrl: null, heightMap: { n: 1, min: [0], max: [0.9] } as never });
    return counter('counter', { height: 1.05, asset: current, currentValidatedAsset: current });
  };
  it.each([false, true])('a vertical ray over the opening is dropped, the rim and side are kept (touch=%s)', async (touch) => {
    device.touch = touch;
    await mount([backsplash(), sink()]);
    const cut = recessCutoutsByHost(state().scene!, dimsOf(state().products), room.floorPolygon, recessRootGeometryMapOf(state().products)).get('host')!.cutouts[0]!;
    expect(cut.yMax).toBeCloseTo(0.901, 3); // the opening's top is below the 1.05 box top
    const host = groupAt(3, 0, 3);
    expect(downHits(host, 3.02, 3.01)).toHaveLength(0);
    expect(downHits(host, 3.6, 3.05).length).toBeGreaterThan(0);
    const side = rayHits(host, new Raycaster(new Vector3(-5, 0.3, 3.05), new Vector3(1, 0, 0)));
    expect(side.length).toBeGreaterThan(0);
    await click([3, 1.05, 3]);
    expect(state().selectedId).toBe('s1');
  });
});

describe('geometry stays intact', () => {
  it('the opening never edits the host mesh or geometry', async () => {
    await mount([counter(), sink()]);
    const [mesh] = meshesOf(groupAt(3, 0, 3));
    const cachedMesh = meshesOf(cache.get('https://cdn/counter-asset.glb')!.scene)[0]!;
    expect(mesh!.geometry).toBe(cachedMesh.geometry);
    expect((mesh!.geometry as BoxGeometry).parameters.width).toBe(2);
    expect(mesh!.geometry).toBeInstanceOf(BoxGeometry);
  });
});

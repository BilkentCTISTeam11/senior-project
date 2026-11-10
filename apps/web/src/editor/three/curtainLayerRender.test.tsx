// @vitest-environment jsdom
/**
 * CV2-21b: the layered-rail hardware (draw calls, bracket rules, layer lines), the curtain render plan (fold scale, render order,
 * occlusion) and the real `PlacedItemMesh` in an R3F tree with a stubbed renderer: render order on every child mesh, fold scale on
 * the model's z, the touch occlusion skip and its revert. Legacy and one-layer rails are pinned by `curtainRailRender.legacy.test.tsx`.
 */
import { _roots, act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type Group, type Mesh, type MeshStandardMaterial, PerspectiveCamera } from 'three';
import { emptyScene, rectangularRoomPolygon, type CurtainRail, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { curtainOnRail, layerFoldScale, railHeight, railLayerStandoff, wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { loadScene, product } from '../recessTestKit';
import { cameraOnRoomSide, CURTAIN_RENDER_ORDER_BASE, curtainLayerPlans } from '../curtainLayerRender';
import { CeilingKornis } from './CeilingKornis';
import { PlacedItemMesh } from './PlacedItemMesh';
import { bracketAlongs, CLIP, clipAlongs, layeredKornisGeometry, layeredWallRailGeometry } from './railLayerGeometry';
import { meshesOf, mountElement, type Mounted } from './railRenderTestKit';
import { WallRail } from './WallRail';

const touch = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/device', () => ({ isTouchFirst: () => touch.on, deviceTier: () => 'desktop' }));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
vi.mock('@react-three/drei', async () => {
  const { BoxGeometry, Group, Mesh, MeshStandardMaterial } = await import('three');
  return {
    Edges: () => null,
    Html: () => null,
    useGLTF: (url: string) => {
      const cached = cache.get(url);
      if (cached) return cached;
      const scene = new Group();
      // Two panels, like a G3a pair.
      for (const x of [-0.35, 0.35]) {
        const panel = new Mesh(new BoxGeometry(0.6, 2.2, 0.1), new MeshStandardMaterial({ transparent: url.includes('tul'), opacity: url.includes('tul') ? 0.85 : 1 }));
        panel.position.set(x, 1.1, 0);
        scene.add(panel);
      }
      const loaded = { scene };
      cache.set(url, loaded);
      return loaded;
    },
  };
});
vi.mock('react-i18next', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
const cache = new Map<string, { scene: Group }>();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

// 4 x 3 room, wall 0 along z = 0 facing +z, one window.
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [{ id: 'w', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' }],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const wall = wallsOf(room.floorPolygon)[0]!;
const base = (mount: 'WALL' | 'CEILING', layers: CurtainRail['layers']): CurtainRail => ({
  id: 'r', wallIndex: 0, offset: 1.25, length: 1.5, height: mount === 'WALL' ? 2.45 : 2.66, mount, ...(layers ? { layers } : {}),
});
const curtainProduct = (id: string, name: string, depth: number): EditorProduct =>
  product(id, { anchorType: 'WALL', categorySlug: 'perde', name, width: 1.4, depth, height: 2.2 });

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

describe('layered wall rail hardware (§4.1)', () => {
  const n3 = base('WALL', [{}, {}, {}]);
  const rod = railHeight(n3, room);

  it('2 and 3 layers cost two meshes (rods, brackets); names and userData.base kept', async () => {
    for (const layers of [[{}, {}], [{}, {}, {}]]) {
      mounted = await mountElement(<WallRail rail={base('WALL', layers)} wall={wall} room={room} />);
      const group = mounted.scene.getObjectByName('curtain-rail-r')!;
      expect(group.children.map((c) => c.name)).toEqual(['rail-rods', 'rail-bracket']);
      expect(group.userData).toMatchObject({ railMount: 'WALL', layers: layers.length });
      for (const mesh of meshesOf(group)) expect((mesh.material as MeshStandardMaterial).userData).toEqual({ base: 1 });
      await mounted.unmount();
      mounted = undefined;
    }
  });

  it('one rod per layer on its own line: rods span the layer standoffs, the brackets reach the front rod', () => {
    const geometry = layeredWallRailGeometry(n3, wall, rod)!;
    geometry.rods.computeBoundingBox();
    geometry.brackets.computeBoundingBox();
    const rods = geometry.rods.boundingBox!;
    // z runs along +z away from the wall 0: back rod centre 0.22, front 0.42; the finial radius (0.022) adds to both ends.
    expect(rods.min.z).toBeCloseTo(railLayerStandoff(n3, 0) - 0.022, 6);
    expect(rods.max.z).toBeCloseTo(railLayerStandoff(n3, 2) + 0.022, 6);
    const front = railLayerStandoff(n3, 2);
    expect(geometry.brackets.boundingBox!.min.z).toBeCloseTo(0, 6);
    expect(geometry.brackets.boundingBox!.max.z).toBeCloseTo(front, 6);
    // Rod length: the finials sit on the ends.
    expect(rods.min.x).toBeCloseTo(n3.offset - 0.022, 6);
    expect(rods.max.x).toBeCloseTo(n3.offset + n3.length + 0.022, 6);
  });

  it('bracket count max(2, ceil(L / 1.0) + 1), end brackets 0.10 in from the ends', () => {
    const at = (length: number) => bracketAlongs({ offset: 0, length });
    expect(at(0.5)).toHaveLength(2);
    expect(at(1.5)).toHaveLength(3);
    expect(at(3.2)).toHaveLength(5);
    expect(at(1.5)[0]).toBeCloseTo(0.1, 9);
    expect(at(1.5)[2]).toBeCloseTo(1.4, 9);
    // A very short rail keeps its brackets on the rail (inset L / 4).
    expect(at(0.3)[0]).toBeCloseTo(0.075, 9);
  });

  it('a rail at a different height or offset moves the geometry with it', () => {
    const a = layeredWallRailGeometry(n3, wall, 2.4)!.rods;
    const b = layeredWallRailGeometry({ ...n3, offset: 2.25 }, wall, 2.0)!.rods;
    a.computeBoundingBox();
    b.computeBoundingBox();
    expect(b.boundingBox!.min.x - a.boundingBox!.min.x).toBeCloseTo(1, 5);
    expect(b.boundingBox!.min.y - a.boundingBox!.min.y).toBeCloseTo(-0.4, 5);
  });

  it('a mesh is built from the layered geometry only for two or three layers', () => {
    expect(layeredWallRailGeometry(base('WALL', [{}]), wall, rod)).toBeNull();
    expect(layeredWallRailGeometry(base('WALL', undefined), wall, rod)).toBeNull();
  });
});

describe('layered ceiling korniş hardware (§4.1)', () => {
  it('one track per layer on shared clips deepened by the pitch, two meshes, names kept', async () => {
    for (const n of [2, 3]) {
      const rail = base('CEILING', Array.from({ length: n }, () => ({})));
      mounted = await mountElement(<CeilingKornis room={room} rails={[rail]} />);
      const group = mounted.scene.getObjectByName('curtain-rail-r')!;
      expect(group.children.map((c) => c.name)).toEqual(['kornis-track', 'kornis-bracket']);
      expect(meshesOf(group)).toHaveLength(2);
      const top = railHeight(rail, room) + 0.04;
      const g = layeredKornisGeometry(rail, wall, top)!;
      g.rods.computeBoundingBox();
      g.brackets.computeBoundingBox();
      // Tracks at 0.22, 0.31, (0.40): the track depth 0.034 spans each line.
      expect(g.rods.boundingBox!.min.z).toBeCloseTo(0.22 - 0.017, 6);
      expect(g.rods.boundingBox!.max.z).toBeCloseTo(0.22 + (n - 1) * 0.09 + 0.017, 6);
      // The clips reach from the back track's line to the front one's (deepened to 0.05 + (n - 1) * 0.09) and clip every 0.8 m.
      const deep = CLIP.deep + (n - 1) * 0.09;
      expect(g.brackets.boundingBox!.max.z - g.brackets.boundingBox!.min.z).toBeCloseTo(deep, 6);
      expect(clipAlongs({ offset: 0, length: 1.5 })).toHaveLength(3);
      expect(clipAlongs({ offset: 0, length: 3.3 })).toHaveLength(5);
      await mounted.unmount();
      mounted = undefined;
    }
  });
});

describe('the curtain render plan (§4.2, §4.3)', () => {
  const tul = curtainProduct('tul', 'Kruşe tül', 0.1);
  const fon = curtainProduct('fon', 'Kadife fon', 0.13);
  const products = { tul, fon };
  const hung = (id: string, productId: string, rail: CurtainRail, layer: number, along = 2): PlacedItem => {
    const p = curtainOnRail(rail, wall, along, 2.2, railHeight(rail, room), 1.4, layer);
    return { id, productId, variantId: null, assetVersion: 1, position: { x: p.x, y: p.y, z: p.z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' };
  };
  const sceneOf = (rail: CurtainRail, items: PlacedItem[]): SceneDocument => ({ ...emptyScene('r'), curtainRails: [rail], items });

  it('layer order, fold scale from layerFoldScale, identical for every curtain of the rail', () => {
    const rail = base('CEILING', [{ itemId: 'back' }, { itemId: 'front' }]);
    const plans = curtainLayerPlans(sceneOf(rail, [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 1)]), room, products);
    expect(plans.get('back')).toMatchObject({ layer: 0, renderOrder: CURTAIN_RENDER_ORDER_BASE, railId: 'r' });
    expect(plans.get('front')).toMatchObject({ layer: 1, renderOrder: CURTAIN_RENDER_ORDER_BASE + 1 });
    const expected = layerFoldScale({ mount: 'CEILING' }, [0.1, 0.13]).scale;
    expect(plans.get('back')!.foldScale).toBeCloseTo(expected, 12);
    expect(plans.get('front')!.foldScale).toBeCloseTo(expected, 12);
    expect(expected).toBeCloseTo(0.696, 2);
  });

  it('no plan without a layered rail (legacy, one layer) so those curtains render as before; the empty answer is shared', () => {
    const legacy = base('WALL', undefined);
    const one = base('WALL', [{ itemId: 'a' }]);
    expect(curtainLayerPlans(sceneOf(legacy, [hung('a', 'tul', legacy, 0)]), room, products).size).toBe(0);
    expect(curtainLayerPlans(sceneOf(one, [hung('a', 'tul', one, 0)]), room, products).size).toBe(0);
    expect(curtainLayerPlans(null, room, products)).toBe(curtainLayerPlans(sceneOf(legacy, []), room, products));
  });

  it('cached per scene, room and products: the same object until one changes', () => {
    const rail = base('WALL', [{ itemId: 'back' }, { itemId: 'front' }]);
    const scene = sceneOf(rail, [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 1)]);
    const a = curtainLayerPlans(scene, room, products);
    expect(curtainLayerPlans(scene, room, products)).toBe(a);
    expect(curtainLayerPlans({ ...scene }, room, products)).not.toBe(a);
  });

  it('occlusion: a back curtain behind a closed drape that covers its span; not behind a tül, an open drape or a narrower one', () => {
    const occluded = (frontProduct: string, open?: number, frontAlong = 2) => {
      const rail: CurtainRail = { ...base('WALL', [{ itemId: 'back' }, { itemId: 'front', ...(open === undefined ? {} : { open }) }]) };
      const plans = curtainLayerPlans(sceneOf(rail, [hung('back', 'tul', rail, 0), hung('front', frontProduct, rail, 1, frontAlong)]), room, products);
      return plans.get('back')!.occlusion;
    };
    expect(occluded('fon')).toEqual({ wall: { x: wall.start[0], z: wall.start[1] }, normal: { x: wall.inwardNormal[0], z: wall.inwardNormal[1] } });
    expect(occluded('fon', 0.05)).not.toBeNull();
    expect(occluded('fon', 0.2)).toBeNull();
    expect(occluded('tul')).toBeNull();
    // The front curtain shifted along the rail no longer covers the whole span of the back one.
    expect(occluded('fon', undefined, 2.2)).toBeNull();
    // The front-most curtain is never occluded.
    const rail = base('WALL', [{ itemId: 'back' }, { itemId: 'front' }]);
    expect(curtainLayerPlans(sceneOf(rail, [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 1)]), room, products).get('front')!.occlusion).toBeNull();
  });

  it('cameraOnRoomSide: in front of the wall yes, behind it no', () => {
    const occ = { wall: { x: 0, z: 0 }, normal: { x: 0, z: 1 } };
    expect(cameraOnRoomSide(occ, { x: 2, z: 3 })).toBe(true);
    expect(cameraOnRoomSide(occ, { x: 2, z: -3 })).toBe(false);
  });
});

describe('PlacedItemMesh on a layered rail (R3F, stub renderer)', () => {
  let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
  let canvas: HTMLCanvasElement;
  const cameraAt = new PerspectiveCamera();
  const tul = curtainProduct('tul', 'Kruşe tül', 0.1);
  const fon = curtainProduct('fon', 'Kadife fon', 0.13);
  const rail: CurtainRail = { ...base('CEILING', [{ itemId: 'back' }, { itemId: 'front' }]), height: 2.66 };
  const hung = (id: string, productId: string, layer: number): PlacedItem => {
    const p = curtainOnRail(rail, wall, 2, 2.2, railHeight(rail, room), 1.4, layer);
    return { id, productId, variantId: null, assetVersion: 1, position: { x: p.x, y: p.y, z: p.z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' };
  };

  function Items({ selected }: { selected: string | null }) {
    const scene = useEditorStore((s) => s.scene);
    const products = useEditorStore((s) => s.products);
    return scene?.items.map((item) => (
      <PlacedItemMesh key={item.id} item={item} product={products[item.productId]!} selected={item.id === selected} blocked={false} warned={false} editable />
    ));
  }
  const mount = async (selected: string | null = null) => {
    canvas = document.createElement('canvas');
    root = createRoot(canvas);
    await root.configure({
      gl: {
        domElement: canvas,
        xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
        shadowMap: { enabled: false, type: 0, needsUpdate: false },
        render: () => {}, setSize: () => {}, setPixelRatio: () => {}, getPixelRatio: () => 1, dispose: () => {},
      } as never,
      camera: cameraAt,
      size: { width: 800, height: 800, top: 0, left: 0 },
      frameloop: 'never',
      events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
    });
    await act(async () => root!.render(<Items selected={selected} />));
  };
  const scene = () => _roots.get(canvas)!.store.getState().scene;
  /** The item group (position at the item) and its model clone. */
  const groupOf = (id: string): Group => {
    let found: Group | undefined;
    scene().traverse((o) => {
      if (!found && o.type === 'Group' && o.children.some((c) => (c as Mesh).isMesh === undefined && c.children.some((m) => (m as Mesh).isMesh)) && Math.abs(o.position.x - state().scene!.items.find((i) => i.id === id)!.position.x) < 1e-9 && Math.abs(o.position.z - state().scene!.items.find((i) => i.id === id)!.position.z) < 1e-9) found = o as Group;
    });
    return found!;
  };
  const state = () => useEditorStore.getState();
  const frame = async () => act(async () => advance(performance.now()));

  beforeEach(() => {
    touch.on = false;
    window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
    cache.clear();
    cameraAt.position.set(2, 1.5, 3);
  });
  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
  });

  const load = (items: PlacedItem[], layers: CurtainRail['layers'] = [{ itemId: 'back' }, { itemId: 'front' }]) =>
    loadScene({ ...emptyScene('r'), curtainRails: [{ ...rail, layers }], items }, [tul, fon], room);
  const curtainMeshes = (id: string) => {
    const meshes: Mesh[] = [];
    groupOf(id).traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      const height = (mesh.geometry as unknown as { parameters?: { height?: number } }).parameters?.height;
      if (mesh.geometry.type === 'BoxGeometry' && height === 2.2) meshes.push(mesh);
    });
    return meshes;
  };

  it('every child mesh of a curtain on a layered rail gets BASE + layer; the model z is scaled by the fold scale; the sheer draws first', async () => {
    load([hung('back', 'tul', 0), hung('front', 'fon', 1)]);
    await mount();
    const expected = layerFoldScale({ mount: 'CEILING' }, [0.1, 0.13]).scale;
    for (const [id, layer] of [['back', 0], ['front', 1]] as const) {
      const meshes = curtainMeshes(id);
      expect(meshes).toHaveLength(2);
      for (const m of meshes) {
        expect(m.renderOrder).toBe(CURTAIN_RENDER_ORDER_BASE + layer);
        expect(m.parent!.scale.z).toBeCloseTo(expected, 12);
      }
    }
    expect(curtainMeshes('back')[0]!.renderOrder).toBeLessThan(curtainMeshes('front')[0]!.renderOrder);
  });

  it('a curtain on a legacy rail is untouched (renderOrder 0, scale 1) and the model is reset when the rail loses its layers', async () => {
    load([hung('back', 'tul', 0), hung('front', 'fon', 0)], undefined);
    await mount();
    await act(async () => useEditorStore.getState().commit((s) => ({ ...s, curtainRails: [{ ...rail, layers: undefined }] as CurtainRail[] })));
    for (const id of ['back', 'front']) for (const m of curtainMeshes(id)) {
      expect(m.renderOrder).toBe(0);
      expect(m.parent!.scale.z).toBe(1);
    }
    // Layers again: applied; removed: reset.
    await act(async () => useEditorStore.getState().commit((s) => ({ ...s, curtainRails: [{ ...rail, layers: [{ itemId: 'back' }, { itemId: 'front' }] }] })));
    expect(curtainMeshes('front')[0]!.renderOrder).toBeGreaterThan(0);
    await act(async () => useEditorStore.getState().commit((s) => ({ ...s, curtainRails: [{ ...rail, layers: undefined }] as CurtainRail[] })));
    expect(curtainMeshes('front')[0]!.renderOrder).toBe(0);
    expect(curtainMeshes('front')[0]!.parent!.scale.z).toBe(1);
  });

  it('touch occlusion: the covered back curtain is hidden from the room side, shown from behind the wall, shown while selected; desktop never hides', async () => {
    touch.on = true;
    load([hung('back', 'tul', 0), hung('front', 'fon', 1)]);
    await mount();
    await frame();
    expect(groupOf('back').visible).toBe(false);
    expect(groupOf('front').visible).toBe(true);
    cameraAt.position.set(2, 1.5, -3);
    await frame();
    expect(groupOf('back').visible).toBe(true);
    cameraAt.position.set(2, 1.5, 3);
    await frame();
    expect(groupOf('back').visible).toBe(false);
    await act(async () => root!.render(<Items selected="back" />));
    await frame();
    expect(groupOf('back').visible).toBe(true);
    await act(async () => root!.render(<Items selected={null} />));
    await frame();
    expect(groupOf('back').visible).toBe(false);
    // An open front layer no longer covers it.
    await act(async () => useEditorStore.getState().commit((s) => ({ ...s, curtainRails: [{ ...rail, layers: [{ itemId: 'back' }, { itemId: 'front', open: 1 }] }] })));
    await frame();
    expect(groupOf('back').visible).toBe(true);
  });

  it('desktop: nothing is ever hidden', async () => {
    touch.on = false;
    load([hung('back', 'tul', 0), hung('front', 'fon', 1)]);
    await mount();
    await frame();
    expect(groupOf('back').visible).toBe(true);
  });
});

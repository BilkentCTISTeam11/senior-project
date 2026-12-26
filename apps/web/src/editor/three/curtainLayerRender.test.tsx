// @vitest-environment jsdom
/**
 * CV2-21b: the layered-rail hardware (draw calls, bracket rules, layer lines), the curtain render plan (fold scale, render order,
 * occlusion) and the real `PlacedItemMesh` in an R3F tree with a stubbed renderer: render order on every child mesh, fold scale on
 * the model's z, the touch occlusion skip and its revert. Legacy and one-layer rails are pinned by `curtainRailRender.legacy.test.tsx`.
 */
import { _roots, act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type Group, type Mesh, type MeshStandardMaterial, PerspectiveCamera, Raycaster, Vector3 } from 'three';
import { emptyScene, rectangularRoomPolygon, type CurtainRail, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { curtainOnRail, layerFoldScale, railHeight, railLayerStandoff, wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { loadScene, product } from '../recessTestKit';
import { cameraOnRoomSide, CURTAIN_GHOST_ALPHA, CURTAIN_RENDER_ORDER_BASE, curtainLayerPlans, layerGhosted, tapBelongsToFront, yieldsTapToFront } from '../curtainLayerRender';
import { CeilingKornis } from './CeilingKornis';
import { PlacedItemMesh } from './PlacedItemMesh';
import { useOpenFraction } from './useOpenProgress';
import { onLampShadowRefresh } from './lampShadows';
import { CURTAIN_KORNIS_GHOST, shellFade } from './shellFade';
import { bracketAlongs, CLIP, clipAlongs, layeredKornisGeometry, layeredWallRailGeometry } from './railLayerGeometry';
import { meshesOf, mountElement, type Mounted } from './railRenderTestKit';
import { WallRail } from './WallRail';

const touch = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/device', () => ({ isTouchFirst: () => touch.on, deviceTier: () => 'desktop' }));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
vi.mock('@react-three/drei', async () => {
  const { BoxGeometry, BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial, PlaneGeometry } = await import('three');
  return {
    Edges: () => null,
    Html: () => null,
    useGLTF: (url: string) => {
      const cached = cache.get(url);
      if (cached) return cached;
      const scene = new Group();
      if (url.includes('pair')) {
        // A merged G3a-like pair: ONE mesh whose geometry is two overlapping panels (two connected components), like the frozen GLBs.
        const grids = [[-0.7, 0.015], [-0.015, 0.7]].map(([a, b]) => {
          const g = new PlaneGeometry(b! - a!, 2.2, 6, 4);
          g.translate((a! + b!) / 2, 1.1, 0);
          return g;
        });
        const position: number[] = [];
        const index: number[] = [];
        for (const g of grids) {
          const base = position.length / 3;
          position.push(...g.getAttribute('position').array);
          index.push(...Array.from(g.getIndex()!.array, (i) => i + base));
        }
        const merged = new BufferGeometry();
        merged.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
        merged.setIndex(new BufferAttribute(new Uint16Array(index), 1));
        scene.add(new Mesh(merged, new MeshStandardMaterial()));
        const loaded = { scene };
        cache.set(url, loaded);
        return loaded;
      }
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
const curtainProduct = (id: string, name: string, depth: number, height = 2.2): EditorProduct =>
  product(id, { anchorType: 'WALL', categorySlug: 'perde', name, width: 1.4, depth, height });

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

  it('the plan carries the layer\'s open fraction (closed = 0), so only that curtain re-renders when it changes', () => {
    const rail: CurtainRail = { ...base('WALL', [{ itemId: 'back' }, { itemId: 'front', open: 0.6 }]) };
    const plans = curtainLayerPlans(sceneOf(rail, [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 1)]), room, products);
    expect(plans.get('back')!.open).toBe(0);
    expect(plans.get('front')!.open).toBe(0.6);
    const before = plans.get('back');
    const again = curtainLayerPlans(sceneOf({ ...rail, layers: [{ itemId: 'back' }, { itemId: 'front', open: 1 }] }, [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 1)]), room, { ...products });
    expect(again.get('back')).toBe(before);
    expect(again.get('front')!.open).toBe(1);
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
    const occ = occluded('fon')!;
    expect(occ).toMatchObject({ wall: { x: wall.start[0], z: wall.start[1] }, normal: { x: wall.inwardNormal[0], z: wall.inwardNormal[1] } });
    // The camera must be beyond the covering curtain's front face: layer 1 line 0.32 + half its depth 0.065.
    expect(occ.offset).toBeCloseTo(0.32 + 0.065, 9);
    // OCCLUSION_MAX_OPEN is 0.02 (21d): a nearly closed curtain still leaves slivers of the one behind.
    expect(occluded('fon', 0.02)).not.toBeNull();
    expect(occluded('fon', 0.05)).toBeNull();
    expect(occluded('fon', 0.2)).toBeNull();
    expect(occluded('tul')).toBeNull();
    // The front curtain shifted along the rail no longer covers the whole span of the back one.
    expect(occluded('fon', undefined, 2.2)).toBeNull();
    // The front-most curtain is never occluded.
    const rail = base('WALL', [{ itemId: 'back' }, { itemId: 'front' }]);
    expect(curtainLayerPlans(sceneOf(rail, [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 1)]), room, products).get('front')!.occlusion).toBeNull();
  });

  it('occlusion needs the front curtain at least as tall as the back one (vertical extent)', () => {
    const tallTul = curtainProduct('tulTall', 'Uzun tül', 0.1, 2.6);
    const shortFon = curtainProduct('fonShort', 'Kısa fon', 0.13, 2.2);
    const rail = base('WALL', [{ itemId: 'back' }, { itemId: 'front' }]);
    const planOf = (backId: string, frontId: string) =>
      curtainLayerPlans(sceneOf(rail, [hung('back', backId, rail, 0), hung('front', frontId, rail, 1)]), room, { ...products, tulTall: tallTul, fonShort: shortFon });
    expect(planOf('tulTall', 'fonShort').get('back')!.occlusion).toBeNull();
    // Within the 1 cm tolerance it still covers.
    expect(planOf('tul', 'fon').get('back')!.occlusion).not.toBeNull();
    const nearly = curtainProduct('fonNearly', 'Fon', 0.13, 2.195);
    expect(curtainLayerPlans(sceneOf(rail, [hung('back', 'tul', rail, 0), hung('front', 'fonNearly', rail, 1)]), room, { ...products, fonNearly: nearly }).get('back')!.occlusion).not.toBeNull();
  });

  it('plans are the same object after an unrelated change (no re-render of layered curtains)', () => {
    const rail = base('WALL', [{ itemId: 'back' }, { itemId: 'front' }]);
    const items = [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 1)];
    const a = curtainLayerPlans(sceneOf(rail, items), room, products).get('back');
    const b = curtainLayerPlans({ ...sceneOf(rail, items), name: 'other' } as SceneDocument, room, { ...products }).get('back');
    expect(b).toBe(a);
  });

  it('layerGhosted: the curtains in front of the selected one on its rail, never the selection itself or a curtain behind it', () => {
    const rail = base('WALL', [{ itemId: 'a' }, { itemId: 'b' }, { itemId: 'c' }]);
    const sc = sceneOf(rail, []);
    expect(layerGhosted(sc, 'a', 'b')).toBe(true);
    expect(layerGhosted(sc, 'a', 'c')).toBe(true);
    expect(layerGhosted(sc, 'b', 'c')).toBe(true);
    expect(layerGhosted(sc, 'b', 'a')).toBe(false);
    expect(layerGhosted(sc, 'c', 'a')).toBe(false);
    expect(layerGhosted(sc, 'a', 'a')).toBe(false);
    expect(layerGhosted(sc, null, 'b')).toBe(false);
    expect(layerGhosted(sc, 'zz', 'b')).toBe(false);
    expect(layerGhosted(sceneOf(base('WALL', undefined), []), 'a', 'b')).toBe(false);
  });

  it('touch pick preference: a tap inside the span of a closed front curtain belongs to it; outside, or behind an open one, to this curtain', () => {
    const rail = base('WALL', [{ itemId: 'back' }, { itemId: 'front' }]);
    const items = [hung('back', 'tul', rail, 0, 1.8), hung('front', 'fon', rail, 1, 2.3)];
    const plan = curtainLayerPlans(sceneOf(rail, items), room, products).get('back')!;
    // Front spans 1.6 .. 3.0 along the wall (wall 0 starts at x = 0, runs +x).
    expect(tapBelongsToFront(plan, { x: 2.5, y: 1.0, z: 0.3 })).toBe(true);
    expect(tapBelongsToFront(plan, { x: 1.3, y: 1.0, z: 0.3 })).toBe(false);
    // Above the front curtain's top or below its hem the tap is this curtain's: the vertical range counts.
    const frontY = items[1]!.position.y;
    expect(tapBelongsToFront(plan, { x: 2.5, y: frontY + 2.2 + 0.2, z: 0.3 })).toBe(false);
    expect(tapBelongsToFront(plan, { x: 2.5, y: frontY - 0.1, z: 0.3 })).toBe(false);
    const open = base('WALL', [{ itemId: 'back' }, { itemId: 'front', open: 0.6 }]);
    const openPlan = curtainLayerPlans(sceneOf(open, [hung('back', 'tul', open, 0, 1.8), hung('front', 'fon', open, 1, 2.3)]), room, products).get('back')!;
    expect(tapBelongsToFront(openPlan, { x: 2.5, y: 1.0, z: 0.3 })).toBe(false);
    expect(curtainLayerPlans(sceneOf(rail, items), room, products).get('front')!.frontSpans).toEqual([]);
    // The decision: touch only, and a selected curtain never yields.
    const tap = { x: 2.5, y: 1.0, z: 0.3 };
    expect(yieldsTapToFront(plan, { touch: true, selectedId: null, itemId: 'back' }, tap)).toBe(true);
    expect(yieldsTapToFront(plan, { touch: true, selectedId: 'back', itemId: 'back' }, tap)).toBe(false);
    expect(yieldsTapToFront(plan, { touch: false, selectedId: null, itemId: 'back' }, tap)).toBe(false);
    expect(yieldsTapToFront(null, { touch: true, selectedId: null, itemId: 'back' }, tap)).toBe(false);
  });

  it('cameraOnRoomSide: in front of the covering curtain yes, between the curtains or behind the wall no', () => {
    const occ = { wall: { x: 0, z: 0 }, normal: { x: 0, z: 1 }, offset: 0.385 };
    expect(cameraOnRoomSide(occ, { x: 2, z: 3 })).toBe(true);
    expect(cameraOnRoomSide(occ, { x: 2, z: 0.3 })).toBe(false);
    expect(cameraOnRoomSide(occ, { x: 2, z: 0.4 })).toBe(false);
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
  /** The item's outer group (the shell fade owns its `visible`) and its inner model group (the occlusion skip owns that one). */
  const groupOf = (id: string): Group => scene().getObjectByName(`placed-item-${id}`) as Group;
  const modelGroupOf = (id: string): Group => groupOf(id).getObjectByName('item-model') as Group;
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
    expect(modelGroupOf('back').visible).toBe(false);
    expect(modelGroupOf('front').visible).toBe(true);
    cameraAt.position.set(2, 1.5, -3);
    await frame();
    expect(modelGroupOf('back').visible).toBe(true);
    cameraAt.position.set(2, 1.5, 3);
    await frame();
    expect(modelGroupOf('back').visible).toBe(false);
    await act(async () => root!.render(<Items selected="back" />));
    await frame();
    expect(modelGroupOf('back').visible).toBe(true);
    await act(async () => root!.render(<Items selected={null} />));
    await frame();
    expect(modelGroupOf('back').visible).toBe(false);
    // An open front layer no longer covers it.
    await act(async () => useEditorStore.getState().commit((s) => ({ ...s, curtainRails: [{ ...rail, layers: [{ itemId: 'back' }, { itemId: 'front', open: 1 }] }] })));
    await frame();
    expect(modelGroupOf('back').visible).toBe(true);
  });

  it('the shell fade owns the outer group: an item on a faded wall stays invisible, legacy and layered, with or without occlusion', async () => {
    const legacyRail = { ...rail, layers: undefined } as CurtainRail;
    for (const layered of [false, true]) {
      for (const touchOn of [false, true]) {
        touch.on = touchOn;
        if (layered) load([hung('back', 'tul', 0), hung('front', 'fon', 1)]);
        else loadScene({ ...emptyScene('r'), curtainRails: [legacyRail], items: [hung('back', 'tul', 0), hung('front', 'fon', 0)] }, [tul, fon], room);
        // ELEVATION: a curtain on a korniş keeps a ghost in the views from outside, tested below.
        useEditorStore.setState({ cameraMode: 'ELEVATION' });
        await mount();
        shellFade.walls = [0];
        for (let i = 0; i < 3; i++) await frame();
        for (const id of ['back', 'front']) expect(groupOf(id).visible, `${layered ? 'layered' : 'legacy'} touch=${touchOn} ${id}`).toBe(false);
        // The wall comes back: both are visible again (the occlusion hides only the covered one, on its inner group).
        shellFade.walls = [1];
        for (let i = 0; i < 3; i++) await frame();
        for (const id of ['back', 'front']) expect(groupOf(id).visible).toBe(true);
        expect(modelGroupOf('back').visible).toBe(!(layered && touchOn));
        shellFade.walls = [];
        await act(async () => root?.unmount());
        root = undefined;
      }
    }
    useEditorStore.setState({ cameraMode: 'ORBIT' });
  });

  it('a curtain on a korniş keeps an unclickable 0.2 ghost when its wall fades, in ORBIT, DOLLHOUSE and TOP_3D only', async () => {
    load([hung('back', 'tul', 0), hung('front', 'fon', 1)]);
    await mount();
    const mesh = () => curtainMeshes('front')[0]!;
    const opacity = () => (mesh().material as MeshStandardMaterial).opacity;
    const stock = THREE.Mesh.prototype.raycast;
    shellFade.walls = [0];
    for (const cameraMode of ['ORBIT', 'DOLLHOUSE', 'TOP_3D'] as const) {
      await act(async () => useEditorStore.setState({ cameraMode }));
      await frame();
      expect(groupOf('front').visible, cameraMode).toBe(true);
      expect(opacity(), cameraMode).toBeCloseTo(CURTAIN_KORNIS_GHOST);
      expect(mesh().raycast, cameraMode).not.toBe(stock);
    }
    await act(async () => useEditorStore.setState({ cameraMode: 'ELEVATION' }));
    await frame();
    expect(groupOf('front').visible).toBe(false);
    await act(async () => useEditorStore.setState({ cameraMode: 'ORBIT' }));
    await act(async () => root!.render(<Items selected="front" />));
    await frame();
    expect(opacity()).toBeCloseTo(0.5);
    expect(mesh().raycast).toBe(stock);
    // A wall rail goes with its wall, rod and fabric together.
    await act(async () => root!.render(<Items selected={null} />));
    await act(async () => useEditorStore.getState().commit((s) => ({ ...s, curtainRails: [{ ...rail, mount: 'WALL' }] })));
    await frame();
    expect(groupOf('front').visible).toBe(false);
    shellFade.walls = [];
  });

  it('no per-frame shadow refresh: the occlusion and the fade ask once per change, never every frame', async () => {
    touch.on = true;
    load([hung('back', 'tul', 0), hung('front', 'fon', 1)]);
    let refreshes = 0;
    const off = onLampShadowRefresh(() => refreshes++);
    await mount();
    await frame();
    await frame();
    const settled = refreshes;
    shellFade.walls = [0];
    await frame();
    await frame();
    const faded = refreshes;
    for (let i = 0; i < 10; i++) await frame();
    expect(refreshes).toBe(faded);
    expect(settled).toBeGreaterThanOrEqual(1);
    expect(faded - settled).toBeLessThanOrEqual(2);
    shellFade.walls = [];
    off();
  });

  it('selecting a back curtain fades the curtains in front of it to the ghost alpha; deselecting restores them (render only, nothing saved)', async () => {
    load([hung('back', 'tul', 0), hung('front', 'fon', 1)]);
    await mount('back');
    const backBefore = curtainMeshes('back').map((m) => (m.material as MeshStandardMaterial).opacity);
    useEditorStore.getState().select('back');
    await act(async () => {});
    const saved = JSON.stringify(state().scene);
    const opacityOf = (id: string) => curtainMeshes(id).map((m) => (m.material as MeshStandardMaterial).opacity);
    await frame();
    await frame();
    expect(opacityOf('front').every((o) => Math.abs(o - CURTAIN_GHOST_ALPHA) < 1e-9)).toBe(true);
    expect(opacityOf('back')).toEqual(backBefore);
    expect(JSON.stringify(state().scene)).toBe(saved);
    // Selecting the front one (or nothing) restores them.
    await act(async () => useEditorStore.getState().select('front'));
    await frame();
    await frame();
    expect(opacityOf('front').every((o) => o === 1)).toBe(true);
  });

  describe('open state (21d)', () => {
    const pairTul = curtainProduct('pairtul', 'Kruşe tül', 0.1);
    const pairFon = curtainProduct('pairfon', 'Kadife fon', 0.13);
    const loadPair = (layers: CurtainRail['layers'], withPair = true) => {
      const items = [hung('back', withPair ? 'pairtul' : 'tul', 0), hung('front', withPair ? 'pairfon' : 'fon', 1)];
      loadScene({ ...emptyScene('r'), curtainRails: [{ ...rail, layers }], items }, withPair ? [pairTul, pairFon] : [tul, fon], room);
      useEditorStore.setState({ curtainLayersEnabled: true });
    };
    const panelsOf = (id: string) => [0, 1].map((p) => groupOf(id).getObjectByName(`panel${p}`) as Group | undefined);
    const settle = async () => {
      // The ease runs on the frame loop: advance past its 300 ms.
      const real = performance.now;
      let t = real.call(performance);
      performance.now = () => t;
      for (let i = 0; i < 6; i++) {
        t += 100;
        await frame();
      }
      performance.now = real;
    };

    it('a curtain on a layered rail is split into panel0 / panel1 and opens: the layer open fraction scales each panel about its outer edge', async () => {
      loadPair([{ itemId: 'back' }, { itemId: 'front', open: 1 }]);
      await mount();
      await settle();
      const [front0, front1] = panelsOf('front');
      expect(front0 && front1).toBeTruthy();
      expect(front0!.scale.x).toBeCloseTo(0.25, 6);
      expect(front1!.scale.x).toBeCloseTo(0.25, 6);
      expect(front0!.position.x).toBeCloseTo(-0.7, 6);
      expect(front1!.position.x).toBeCloseTo(0.7, 6);
      // The back layer is closed: split too, but at full width.
      const [back0, back1] = panelsOf('back');
      expect(back0!.scale.x).toBe(1);
      expect(back1!.scale.x).toBe(1);
      // The model root keeps the 21b fold scale on z only.
      expect(front0!.parent!.scale.x).toBe(1);
    });

    it('toggling open eases the panels over 300 ms (not a jump), and closing returns them', async () => {
      loadPair([{ itemId: 'back' }, { itemId: 'front' }]);
      await mount();
      await settle();
      expect(panelsOf('front')[0]!.scale.x).toBe(1);
      await act(async () => useEditorStore.getState().setCurtainLayerOpen('r', 1, 1));
      // One frame into the ease the value is between closed and open.
      const real = performance.now;
      let t = real.call(performance);
      performance.now = () => t;
      await frame();
      t += 120;
      await frame();
      const mid = panelsOf('front')[0]!.scale.x;
      performance.now = real;
      expect(mid).toBeLessThan(1);
      expect(mid).toBeGreaterThan(0.25);
      await settle();
      expect(panelsOf('front')[0]!.scale.x).toBeCloseTo(0.25, 6);
      await act(async () => useEditorStore.getState().setCurtainLayerOpen('r', 1, 0));
      await settle();
      expect(panelsOf('front')[0]!.scale.x).toBeCloseTo(1, 6);
    });

    it('the static shadow maps are asked once when the ease settles, not per frame and not on a model that was already open', async () => {
      let refreshes = 0;
      const off = onLampShadowRefresh(() => refreshes++);
      loadPair([{ itemId: 'back' }, { itemId: 'front', open: 1 }]);
      await mount();
      await settle();
      const atRest = refreshes;
      await settle();
      expect(refreshes).toBe(atRest);
      await act(async () => useEditorStore.getState().setCurtainLayerOpen('r', 1, 0));
      await settle();
      const settled = refreshes;
      expect(settled - atRest).toBe(1);
      await settle();
      expect(refreshes).toBe(settled);
      off();
    });

    it('the touch hit box follows the open fraction: two panel boxes, so a tap in the gap reaches the curtain behind', async () => {
      touch.on = true;
      loadPair([{ itemId: 'back' }, { itemId: 'front', open: 1 }]);
      await mount();
      await settle();
      scene().updateMatrixWorld(true);
      const boxes = (id: string) => (groupOf(id).children.filter((c) => c.name === 'touch-hit-box') as Mesh[]);
      expect(boxes('back')).toHaveLength(1);
      expect(boxes('front')).toHaveLength(2);
      const all = [...boxes('back'), ...boxes('front')];
      const firstHit = (x: number) => {
        const ray = new Raycaster(new Vector3(x, 1.2, 3), new Vector3(0, 0, -1));
        const hit = ray.intersectObjects(all, false)[0];
        return hit ? (all.indexOf(hit.object as Mesh) < boxes('back').length ? 'back' : 'front') : null;
      };
      // The front curtain's panels gather at the outer edges (x 1.3..1.475 and 2.525..2.7): the middle is the back curtain's.
      expect(firstHit(2.0)).toBe('back');
      expect(firstHit(1.4)).toBe('front');
      expect(firstHit(2.6)).toBe('front');
      // Closed again: one full-width box, the front curtain takes the middle.
      await act(async () => useEditorStore.getState().setCurtainLayerOpen('r', 1, 0));
      await settle();
      scene().updateMatrixWorld(true);
      expect(boxes('front')).toHaveLength(1);
    });

    it('a re-clone of the model in the middle of an ease keeps the current value (no jump back to closed or open)', async () => {
      const seen: number[] = [];
      function Probe({ target, apply }: { target: number; apply: (f: number) => void }) {
        useOpenFraction(target, apply);
        return null;
      }
      // A new function identity is what a re-cloned model hands the hook.
      const first = (f: number) => void seen.push(f);
      const second = (f: number) => void seen.push(f);
      const probeCanvas = document.createElement('canvas');
      const probeRoot = createRoot(probeCanvas);
      await probeRoot.configure({
        gl: { domElement: probeCanvas, xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} }, shadowMap: { enabled: false, type: 0, needsUpdate: false }, render: () => {}, setSize: () => {}, setPixelRatio: () => {}, getPixelRatio: () => 1, dispose: () => {} } as never,
        camera: new PerspectiveCamera(),
        size: { width: 100, height: 100, top: 0, left: 0 },
        frameloop: 'never',
        events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
      });
      const real = performance.now;
      let t = real.call(performance);
      performance.now = () => t;
      await act(async () => probeRoot.render(<Probe target={0} apply={first} />));
      await act(async () => probeRoot.render(<Probe target={1} apply={first} />));
      const probeAdvance = async () => act(async () => advance(performance.now()));
      await probeAdvance();
      t += 150;
      await probeAdvance();
      const mid = seen[seen.length - 1]!;
      expect(mid).toBeGreaterThan(0);
      expect(mid).toBeLessThan(1);
      // The re-clone: a new apply function. The current value is applied to it at once, and the ease carries on to the target.
      await act(async () => probeRoot.render(<Probe target={1} apply={second} />));
      expect(seen[seen.length - 1]).toBeCloseTo(mid, 12);
      t += 300;
      await probeAdvance();
      expect(seen[seen.length - 1]).toBe(1);
      performance.now = real;
      await act(async () => probeRoot.unmount());
    });

    it('a model that does not split (one component per mesh) squeezes whole: fallback C', async () => {
      loadPair([{ itemId: 'back' }, { itemId: 'front', open: 1 }], false);
      await mount();
      await settle();
      expect(panelsOf('front')).toEqual([undefined, undefined]);
      const root = curtainMeshes('front')[0]!.parent!;
      expect(root.scale.x).toBeCloseTo(0.25, 6);
      expect(modelGroupOf('front').visible).toBe(true);
    });

    it('a curtain on a legacy rail is never split and never opens', async () => {
      loadScene({ ...emptyScene('r'), curtainRails: [{ ...rail, layers: undefined } as CurtainRail], items: [hung('back', 'pairtul', 0)] }, [pairTul], room);
      await mount();
      await settle();
      expect(panelsOf('back')).toEqual([undefined, undefined]);
    });
  });

  it('desktop: nothing is ever hidden', async () => {
    touch.on = false;
    load([hung('back', 'tul', 0), hung('front', 'fon', 1)]);
    await mount();
    await frame();
    expect(modelGroupOf('back').visible).toBe(true);
  });
});

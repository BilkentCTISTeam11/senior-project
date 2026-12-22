// @vitest-environment jsdom
/**
 * 66-E E2b: the renderer follows `item.fold` (strict-current fold model, tier-mapped URL), a pinned older version is flat, and
 * the folded bounds reach the 2D plan and the measurement overlay through `effectiveProduct`. The draped model is placed by the
 * engine at y = seat - down: the renderer applies `item.position.y` unchanged (model origin bottom-centre, no extra offset).
 */
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type Group, PerspectiveCamera } from 'three';
import { act as reactAct } from 'react';
import { createRoot as createDomRoot } from 'react-dom/client';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { effectiveProduct, geometricSize } from '@keyif/scene-engine';
import { mapEditorAssetUrls, type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { FloorPlanView } from '../FloorPlanView';
import { loadScene, product, room } from '../recessTestKit';
import { itemOutline } from './MeasurementOverlay';
import { modelUrlOf } from '../modelUrl';
import { PlacedItemMesh } from './PlacedItemMesh';

const loaded: string[] = [];
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
vi.mock('../PlanHomeStairs', () => ({ PlanHomeStairs: () => null }));
vi.mock('@react-three/drei', async () => {
  const { BoxGeometry, Group, Mesh, MeshStandardMaterial } = await import('three');
  return {
    Edges: () => null,
    Html: () => null,
    useGLTF: (url: string) => {
      loaded.push(url);
      // Origin at the bottom centre: the box spans y 0..0.2 (a draped duvet is 0.2 m above its lowest hem here).
      const scene = new Group();
      const mesh = new Mesh(new BoxGeometry(1, 0.2, 2), new MeshStandardMaterial());
      mesh.position.set(0, 0.1, 0);
      scene.add(mesh);
      return { scene };
    },
  };
});
vi.mock('react-i18next', async (original) => ({ ...(await original<Record<string, unknown>>()), useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const asset = (version: number, glb: string, mobile: string | null, bounds: [number, number, number], extra: Partial<NonNullable<EditorProduct['asset']>> = {}) => ({
  id: `a${version}`, version, tier: 'T', glbUrl: glb, mobileGlbUrl: mobile,
  boundsWidth: bounds[0], boundsDepth: bounds[1], boundsHeight: bounds[2], ...extra,
});
const fold = { glbUrl: 'fold.glb', mobileGlbUrl: 'fold-m.glb', boundsWidth: 0.9, boundsDepth: 0.5, boundsHeight: 0.12, triangleCount: 1, fileSize: 1 };
// Accepted by the version-4 duvet rule (width = refW + 0.025 + 2 side, depth = refL + 0.008 - 0.55 + foot, height - down in 0.05..0.2).
const drape = { version: 4, side: 0.2, foot: 0.2, down: 0.25, refW: 1.475, refL: 2.642 };
const current = asset(2, 'draped.glb', 'draped-m.glb', [1.9, 2.3, 0.4], { drape, fold });
const duvet: EditorProduct = {
  ...product('duvet', { categorySlug: 'yorgan-nevresim', anchorType: 'SURFACE', width: 1.9, depth: 2.3, height: 0.4 }),
  drapeEnabled: true,
  asset: current,
  currentValidatedAsset: current,
  assetVersions: [
    { version: 1, glbUrl: 'v1.glb', mobileGlbUrl: 'v1-m.glb' },
    { version: 2, glbUrl: 'draped.glb', mobileGlbUrl: 'draped-m.glb' },
  ],
};
const flat: EditorProduct = {
  ...product('flat', { categorySlug: 'yorgan-nevresim', anchorType: 'SURFACE', width: 1.5, depth: 2, height: 0.1 }),
  asset: asset(1, 'flat.glb', 'flat-m.glb', [1.5, 2, 0.1]),
  assetVersions: [{ version: 1, glbUrl: 'flat.glb', mobileGlbUrl: 'flat-m.glb' }],
};
const placed = (id: string, productId: string, assetVersion: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, variantId: null, assetVersion, position: { x: 2, y: 0.17, z: 1.5 }, rotationY: 0, anchor: 'SURFACE', origin: 'MANUAL', ...extra,
});

describe('modelUrlOf with fold (66-E E2b)', () => {
  it('fold === true draws the strict-current fold model; without it, the draped model', () => {
    expect(modelUrlOf({ assetVersion: 2, fold: true }, duvet, false)).toBe('fold.glb');
    expect(modelUrlOf({ assetVersion: 2 }, duvet, false)).toBe('draped.glb');
    expect(modelUrlOf({ assetVersion: 2, fold: false }, duvet, false)).toBe('draped.glb');
  });
  it('the mobile tier (mapEditorAssetUrls, CV2-15) draws fold.mobileGlbUrl', () => {
    const [mapped] = mapEditorAssetUrls([duvet]);
    expect(mapped!.asset!.glbUrl).toBe('draped-m.glb');
    expect(modelUrlOf({ assetVersion: 2, fold: true }, mapped!, false)).toBe('fold-m.glb');
    expect(modelUrlOf({ assetVersion: 2 }, mapped!, false)).toBe('draped-m.glb');
  });
  it('a pinned older assetVersion is flat: its own GLB, no fold', () => {
    expect(modelUrlOf({ assetVersion: 1, fold: true }, duvet, false)).toBe('v1.glb');
    const [mapped] = mapEditorAssetUrls([duvet]);
    expect(modelUrlOf({ assetVersion: 1, fold: true }, mapped!, false)).toBe('v1-m.glb');
  });
  it('a product without fold metadata is unchanged, fold or not', () => {
    expect(modelUrlOf({ assetVersion: 1, fold: true }, flat, false)).toBe('flat.glb');
    expect(modelUrlOf({ assetVersion: 1 }, flat, false)).toBe('flat.glb');
  });
});

describe('effectiveProduct carries the folded bounds (66-E E2b)', () => {
  it('a folded item: folded bounds, folded URLs, no height map or drape; same identity otherwise', () => {
    const p = effectiveProduct({ fold: true, assetVersion: 2 }, duvet);
    expect(geometricSize(p)).toEqual({ width: 0.9, depth: 0.5, height: 0.12 });
    expect(p.asset).toMatchObject({ glbUrl: 'fold.glb', mobileGlbUrl: 'fold-m.glb', heightMap: null, drape: null });
    expect(p.currentValidatedAsset).toMatchObject({ boundsWidth: 0.9, drape: null });
    expect(effectiveProduct({ assetVersion: 2 }, duvet)).toBe(duvet);
    expect(effectiveProduct({ fold: true, assetVersion: 1 }, duvet)).toBe(duvet);
    expect(effectiveProduct({ fold: true, assetVersion: 1 }, flat)).toBe(flat);
  });
  it('the renderer follows the engine acceptance: no flag stamp, a non-drape leaf or a rejected drape is flat (no folded model)', () => {
    const noFlag = { ...duvet, drapeEnabled: undefined };
    expect(effectiveProduct({ fold: true, assetVersion: 2 }, noFlag)).toBe(noFlag);
    expect(modelUrlOf({ assetVersion: 2, fold: true }, noFlag, false)).toBe('draped.glb');
    const wrongLeaf = { ...duvet, categorySlug: 'kanepe' };
    expect(effectiveProduct({ fold: true, assetVersion: 2 }, wrongLeaf)).toBe(wrongLeaf);
    const badDrape = { ...current, drape: { ...drape, side: 0.01 } };
    const rejected = { ...duvet, asset: badDrape, currentValidatedAsset: badDrape };
    expect(effectiveProduct({ fold: true, assetVersion: 2 }, rejected)).toBe(rejected);
    expect(modelUrlOf({ assetVersion: 2, fold: true }, rejected, false)).toBe('draped.glb');
  });
  it('a config item keeps its own size even with fold set', () => {
    const cfg = { templateRev: 1, width: 0.6, height: 0.7, depth: 0.5, options: {} };
    expect(geometricSize(effectiveProduct({ config: cfg, fold: true, assetVersion: 2 }, duvet))).toEqual({ width: 0.6, depth: 0.5, height: 0.7 });
  });
});

describe('folded bounds reach the 2D plan and the measurement overlay', () => {
  beforeEach(() => vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1'));
  afterEach(() => vi.unstubAllEnvs());
  it('the overlay outline and the plan polygon of a folded item use the folded footprint', () => {
    loadScene({ ...emptyScene('r'), items: [placed('d', 'duvet', 2, { fold: true }), placed('e', 'duvet', 2, { position: { x: 3, y: 0.17, z: 1.5 } })] }, [duvet], room);
    const { scene, products } = useEditorStore.getState();
    const span = (id: string, axis: 0 | 1) => {
      const v = itemOutline(scene!, products, room.floorPolygon, id)!.map((c) => c[axis]);
      return Math.round((Math.max(...v) - Math.min(...v)) * 1000) / 1000;
    };
    expect([span('d', 0), span('d', 1)]).toEqual([0.9, 0.5]);
    expect([span('e', 0), span('e', 1)]).toEqual([1.9, 2.3]);
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const dom = createDomRoot(container);
    reactAct(() => dom.render(<FloorPlanView />));
    const spans = Array.from(container.querySelectorAll('g > polygon')).slice(-2).map((p) => {
      const xs = p.getAttribute('points')!.split(' ').map((pair) => Number(pair.split(',')[0]));
      return Math.round((Math.max(...xs) - Math.min(...xs)) * 1000) / 1000;
    });
    expect(spans).toEqual([0.9, 1.9]);
    reactAct(() => dom.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
});

describe('PlacedItemMesh (R3F, stub renderer)', () => {
  let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
  let canvas: HTMLCanvasElement;
  const cameraAt = new PerspectiveCamera();
  const mount = async () => {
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
    const Items = () => {
      const scene = useEditorStore((s) => s.scene);
      const products = useEditorStore((s) => s.products);
      return scene?.items.map((item) => <PlacedItemMesh key={item.id} item={item} product={products[item.productId]!} selected={false} blocked={false} warned={false} editable />);
    };
    await act(async () => root!.render(<Items />));
  };
  const groupOf = (id: string) => _roots.get(canvas)!.store.getState().scene.getObjectByName(`placed-item-${id}`) as Group;
  beforeEach(() => {
    vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1'); // the build declares draping: `load` keeps the fold and the products are stamped
    loaded.length = 0;
    window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await act(async () => root?.unmount());
    root = undefined;
  });

  it('draws the fold model for a folded item, the draped one otherwise, and applies position.y unchanged (model origin bottom-centre)', async () => {
    // Engine placement: y = seat - down = 0.42 - 0.25.
    loadScene({ ...emptyScene('r'), items: [placed('d', 'duvet', 2, { fold: true }), placed('e', 'duvet', 2, { position: { x: 3, y: 0.17, z: 1.5 } }), placed('f', 'flat', 1, { position: { x: 1, y: 0.42, z: 1.5 } })] }, [duvet, flat], room);
    await mount();
    expect(new Set(loaded)).toEqual(new Set(['fold.glb', 'draped.glb', 'flat.glb']));
    for (const [id, y] of [['d', 0.17], ['e', 0.17], ['f', 0.42]] as const) {
      const group = groupOf(id);
      expect(group.position.y).toBe(y);
      const model = group.getObjectByName('item-model')!;
      expect(model.position.y).toBe(0);
      expect(new THREE.Box3().setFromObject(model).min.y).toBeCloseTo(0, 6);
    }
  });
});

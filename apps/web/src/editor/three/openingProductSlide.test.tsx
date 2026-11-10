// @vitest-environment jsdom
import { _roots, act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { useEffect } from 'react';
import type * as UseOpenProgressModule from './useOpenProgress';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Box3, type Object3D, PerspectiveCamera } from 'three';
import { barnRailSpan, slideTravel } from '@keyif/scene-engine';
import { useOpeningGlass, type OpeningGlass } from './glazedOpenings';
import { OpeningProduct } from './RoomShell';
import { slideSpecOf } from './slidingProduct';
import { roundTrip, slideProduct, type SlideKind, syntheticDoorScene } from './slidingTestKit';

// CV2-16g1b-1b-render: the real `OpeningProduct` and `Model` in an R3F tree (stubbed renderer, synthetic GLBs with Slide_* nodes): anchoring, mirror,
// the sliding animation, the engine-drawn rail and the reported glass for each of the three modes.
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
const progress = vi.hoisted(() => ({ calls: 0 }));
vi.mock('./useOpenProgress', async (original) => {
  const actual = await original<typeof UseOpenProgressModule>();
  return {
    ...actual,
    useOpenProgress: (...args: Parameters<typeof actual.useOpenProgress>) => {
      progress.calls++;
      return actual.useOpenProgress(...args);
    },
  };
});
const models = vi.hoisted(() => new Map<string, { scene: unknown }>());
vi.mock('@react-three/drei', () => ({
  Edges: () => null,
  Line: () => null,
  Html: () => null,
  useGLTF: (url: string) => models.get(url),
}));
vi.mock('react-i18next', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 800, height: 800, top: 0, left: 0 };
let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
let clock = 5000;
const probe: { glass: ReadonlyMap<string, OpeningGlass> } = { glass: new Map() };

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

function GlassProbe() {
  const seen = useOpeningGlass();
  useEffect(() => {
    probe.glass = seen;
  }, [seen]);
  return null;
}

const KINDS: SlideKind[] = ['SURFACE', 'POCKET', 'IN_FRAME'];
const HOLE_H = 2.1;
beforeAll(async () => {
  for (const kind of KINDS) models.set(`${kind}.glb`, { scene: await roundTrip(syntheticDoorScene(kind)) });
});
beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  clock = 5000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
});

async function mount(kind: SlideKind, props: { swing?: string; open?: boolean; wallThickness?: number } = {}) {
  const product = slideProduct(kind);
  const holeWidth = kind === 'SURFACE' ? 0.9 : kind === 'POCKET' ? 0.9 : 1.8;
  // A fresh tree each time, so a mounted `open` is the settled initial state (no animation).
  await act(async () => root?.unmount());
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
  root = createRoot(canvas);
  await root.configure({
    gl: stubRenderer(canvas) as never,
    camera: new PerspectiveCamera(50, 1, 0.05, 200),
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () =>
    root!.render(
      <>
        <GlassProbe />
        <OpeningProduct
          opening={{ id: 'door', type: 'DOOR', width: holeWidth, height: HOLE_H, sillHeight: 0 }}
          finish={{} as never}
          url={`${kind}.glb`}
          wallThickness={props.wallThickness}
          leaf={{ swing: props.swing ?? 'INWARD_LEFT', open: props.open ?? false }}
          slide={slideSpecOf(product)}
        />
      </>,
    ),
  );
}
const sceneRoot = (): THREE.Scene => _roots.get(canvas)!.store.getState().scene;
const find = (name: string): Object3D => {
  let found: Object3D | undefined;
  sceneRoot().traverse((o) => {
    if (o.name === name && !found) found = o;
  });
  if (!found) throw Error('no node ' + name);
  return found;
};
const worldBox = (object: Object3D) => {
  sceneRoot().updateMatrixWorld(true);
  return new Box3().setFromObject(object);
};
const centreX = (name: string) => worldBox(find(name)).getCenter(new THREE.Vector3()).x;
const frame = async (ms: number) => {
  clock += ms;
  await act(async () => advance(clock));
};
/** The product group (the first group under the scene root that holds the model). */
const outerGroup = (): Object3D => sceneRoot().children.find((c) => c.children.length > 0)!;

describe('OpeningProduct for a slide product', () => {
  it.each(KINDS)('%s: no pivot and no rotation anywhere on the way down to the model, shut or open', async (kind) => {
    for (const open of [false, true]) {
      await mount(kind, { open });
      for (let node: Object3D | null = find(kind === 'IN_FRAME' ? 'Slide_Panel' : 'Slide_Leaf'); node && node !== sceneRoot(); node = node.parent)
        expect(Math.abs(node.rotation.x) + Math.abs(node.rotation.y) + Math.abs(node.rotation.z)).toBe(0);
    }
  });

  it('anchors SURFACE 0.05 behind the wall face for ANY wall thickness; POCKET and IN_FRAME centre on the wall', async () => {
    for (const thickness of [0.1, 0.3, 0.05]) {
      await mount('SURFACE', { wallThickness: thickness });
      expect(outerGroup().position.z).toBeCloseTo(-0.05);
      for (const kind of ['POCKET', 'IN_FRAME'] as const) {
        await mount(kind, { wallThickness: thickness });
        expect(outerGroup().position.z).toBeCloseTo(-thickness / 2);
        }
    }
  });

  it('SURFACE: shut the leaf is where it was authored (centred on the hole); open it slides (W+C)/2 toward the stack-left (-x)', async () => {
    await mount('SURFACE');
    expect(centreX('Slide_Leaf')).toBeCloseTo(0);
    await mount('SURFACE', { open: true });
    expect(centreX('Slide_Leaf')).toBeCloseTo(-slideTravel('SURFACE', 1.0, 0.9));
    // The non-zero node translation (x 0.3) is kept as the base of the move.
    expect(find('Slide_Leaf').position.x).toBeCloseTo(0.3 - 0.95);
    // The static floor guide and the hole centre stay.
    expect(centreX('Guide')).toBeCloseTo(0);
  });

  it('a RIGHT stack mirrors the model: the open leaf slides toward +x', async () => {
    await mount('SURFACE', { swing: 'INWARD_RIGHT', open: true });
    expect(centreX('Slide_Leaf')).toBeCloseTo(0.95);
    await mount('POCKET', { swing: 'OUTWARD_RIGHT', open: true });
    expect(centreX('Slide_Leaf')).toBeCloseTo(0.86);
    await mount('IN_FRAME', { swing: 'INWARD_RIGHT', open: true });
    expect(centreX('GlassMoving')).toBeCloseTo(0.45);
  });

  it('animates over 300 ms: frames in between show a partial slide, then it settles exactly', async () => {
    await mount('POCKET');
    // Re-mount shut, then open: toggle `open` on the same tree so the hook animates (not the snap-at-mount path).
    const render = (open: boolean) =>
      act(async () =>
        root!.render(
          <OpeningProduct
            opening={{ id: 'door', type: 'DOOR', width: 0.9, height: HOLE_H, sillHeight: 0 }}
            finish={{} as never}
            url="POCKET.glb"
            leaf={{ swing: 'INWARD_LEFT', open }}
            slide={slideSpecOf(slideProduct('POCKET'))}
          />,
        ),
      );
    await render(false);
    expect(centreX('Slide_Leaf')).toBeCloseTo(0);
    await render(true);
    await frame(0);
    expect(centreX('Slide_Leaf')).toBeCloseTo(0);
    await frame(150);
    expect(centreX('Slide_Leaf')).toBeCloseTo(-0.43);
    await frame(75);
    const partial = centreX('Slide_Leaf');
    expect(partial).toBeLessThan(-0.43);
    expect(partial).toBeGreaterThan(-0.86);
    await frame(300);
    expect(centreX('Slide_Leaf')).toBeCloseTo(-0.86);
    // Settled: further frames leave it alone.
    await frame(1000);
    expect(centreX('Slide_Leaf')).toBeCloseTo(-0.86);
    await render(false);
    await frame(0);
    await frame(400);
    expect(centreX('Slide_Leaf')).toBeCloseTo(0);
  });

  it('draws the engine rail for SURFACE only, with the spec numbers; a RIGHT stack mirrors it', async () => {
    await mount('POCKET');
    expect(sceneRoot().getObjectByName('slide-rail')).toBeUndefined();
    await mount('IN_FRAME');
    expect(sceneRoot().getObjectByName('slide-rail')).toBeUndefined();
    await mount('SURFACE');
    const { minX, maxX } = barnRailSpan(0.9, 1.0);
    const bar = worldBox(find('rail-bar'));
    expect(bar.min.x).toBeCloseTo(minX);
    expect(bar.max.x).toBeCloseTo(maxX);
    // Top at outer.height + 0.008 above the sill; the group's frame puts the sill at -height/2 (the opening's centre is the origin).
    expect(bar.max.y).toBeCloseTo(2.208 - HOLE_H / 2);
    expect(bar.min.y).toBeCloseTo(2.2 - HOLE_H / 2);
    // Front face at the wall face (z = 0 in the opening frame) + slide_depth.
    expect(bar.max.z).toBeCloseTo(0.095);
    expect(worldBox(find('rail-standoff')).min.z).toBeCloseTo(0);
    await mount('SURFACE', { swing: 'INWARD_RIGHT' });
    const mirrored = worldBox(find('rail-bar'));
    expect(mirrored.min.x).toBeCloseTo(-maxX);
    expect(mirrored.max.x).toBeCloseTo(-minX);
    // The open leaf stays inside the rail's span on both sides.
    await mount('SURFACE', { open: true });
    const leaf = worldBox(find('Slide_Leaf'));
    expect(leaf.min.x).toBeGreaterThan(minX);
    expect(leaf.max.x).toBeLessThan(maxX);
  });

  it('reports a sürme glass with the travel of its moving pane (shut bounds flipped for a RIGHT stack), and none for a barn or pocket', async () => {
    await mount('IN_FRAME');
    const g = probe.glass.get('door')!;
    expect(g.bounds!.minX).toBeCloseTo(-0.89);
    expect(g.bounds!.maxX).toBeCloseTo(0.89);
    expect(g.slideTravel).toBeCloseTo(0.9);
    // y is relative to the opening's centre: the model starts at the sill, -height/2.
    expect(g.bounds!.minY).toBeCloseTo(0.1 - HOLE_H / 2);
    await mount('IN_FRAME', { swing: 'INWARD_RIGHT' });
    const mirrored = probe.glass.get('door')!;
    expect(mirrored.bounds!.minX).toBeCloseTo(-0.89);
    expect(mirrored.slideTravel).toBeCloseTo(0.9);
    for (const kind of ['SURFACE', 'POCKET'] as const) {
      await mount(kind);
      expect(probe.glass.get('door')?.slideTravel).toBeUndefined();
    }
  });

  it('stands a SURFACE leaf 0.03 off the wall face (z = 0 of the opening frame) for any wall depth; POCKET centres on the wall', async () => {
    for (const thickness of [0.05, 0.1, 0.3]) {
      await mount('SURFACE', { wallThickness: thickness });
      const leaf = worldBox(find('Slide_Leaf'));
      expect(leaf.min.z).toBeCloseTo(0.03);
      expect(leaf.max.z).toBeCloseTo(0.07);
      await mount('POCKET', { wallThickness: thickness });
      const pocket = worldBox(find('Slide_Leaf'));
      expect((pocket.min.z + pocket.max.z) / 2).toBeCloseTo(-thickness / 2);
    }
  });

  it('two doors sharing one cached GLTF move independently: opening one leaves the other and the cached scene untouched', async () => {
    const cached = (models.get('SURFACE.glb')!.scene as THREE.Object3D).getObjectByName('Slide_Leaf')!;
    const baseX = cached.position.x;
    const element = (id: string, open: boolean) => (
      <OpeningProduct
        key={id}
        opening={{ id, type: 'DOOR', width: 0.9, height: HOLE_H, sillHeight: 0 }}
        finish={{} as never}
        url="SURFACE.glb"
        leaf={{ swing: 'INWARD_LEFT', open }}
        slide={slideSpecOf(slideProduct('SURFACE'))}
      />
    );
    await mount('SURFACE');
    await act(async () => root!.render(<>{element('a', true)}{element('b', false)}</>));
    const leaves: Object3D[] = [];
    sceneRoot().traverse((o) => o.name === 'Slide_Leaf' && leaves.push(o));
    expect(leaves).toHaveLength(2);
    const centres = leaves.map((l) => worldBox(l).getCenter(new THREE.Vector3()).x).sort((x, y) => x - y);
    expect(centres[0]).toBeCloseTo(-0.95);
    expect(centres[1]).toBeCloseTo(0);
    expect(cached.position.x).toBe(baseX);
    expect(leaves).not.toContain(cached);
    // Animate the other one open too: the cached scene still holds its authored translation.
    await act(async () => root!.render(<>{element('a', true)}{element('b', true)}</>));
    await frame(0);
    await frame(400);
    expect(cached.position.x).toBe(baseX);
  });

  it('a non-slide Model (a hinged-path product) mounts no SlideMover; a slide product mounts one', async () => {
    progress.calls = 0;
    await act(async () => root?.unmount());
    root = undefined;
    await mount('POCKET');
    expect(progress.calls).toBeGreaterThan(0);
    progress.calls = 0;
    canvas = document.createElement('canvas');
    root = createRoot(canvas);
    await root.configure({
      gl: stubRenderer(canvas) as never,
      camera: new PerspectiveCamera(50, 1, 0.05, 200),
      size: SIZE,
      frameloop: 'never',
      events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
    });
    await act(async () =>
      root!.render(
        <OpeningProduct
          opening={{ id: 'hinged', type: 'DOOR', width: 0.9, height: HOLE_H, sillHeight: 0 }}
          finish={{} as never}
          url="POCKET.glb"
          leaf={{ swing: 'INWARD_LEFT', open: true }}
        />,
      ),
    );
    expect(find('Slide_Leaf')).toBeDefined();
    expect(progress.calls).toBe(0);
  });
});

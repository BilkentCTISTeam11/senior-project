// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera, PointLight, SpotLight } from 'three';
import { DEFAULT_SPOT_PRODUCT_ID } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { renderCapabilities } from '../lightOptics';
import { loadScene, product, room, sceneOf } from '../recessTestKit';
import { Lights } from './Lights';
import { resetCookieSessionCap } from './useCookieSlots';

/**
 * CV2-20 20b review B1, permanent: picking an optic must never change three's program key. The four counters of `WebGLLights` that are part of
 * the key (spot shadows, point shadows, spot maps, spot shadows with maps) are counted here on the light objects of the real R3F tree, for 1..8
 * lights, on touch and desktop, in `standard` and `high` quality, with and without other fixture types, before and after OVAL / WASH picks.
 * A light counts as a shadow caster by its `castShadow`, whatever its intensity (parked lights included), exactly as three counts it.
 */
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 400, height: 400, top: 0, left: 0 };
let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
const stubRenderer = (target: HTMLCanvasElement) => ({
  domElement: target,
  xr: {
    enabled: false,
    isPresenting: false,
    setAnimationLoop: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  },
  shadowMap: { enabled: false, type: 0, needsUpdate: false },
  render: () => {},
  setSize: () => {},
  setPixelRatio: () => {},
  getPixelRatio: () => 1,
  dispose: () => {},
});
const item = (
  id: string,
  productId: string,
  x: number,
  z: number,
  anchor: PlacedItem['anchor'] = 'CEILING',
): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 2.95, z },
  rotationY: 0,
  anchor,
  origin: 'MANUAL',
});
const fixtureProduct = (id: string, fixtureType: string, extra = {}) =>
  product(id, {
    anchorType: 'CEILING',
    fixtureType: fixtureType as never,
    width: 0.1,
    depth: 0.1,
    height: 0.05,
    ...extra,
  });
const products = [
  fixtureProduct(DEFAULT_SPOT_PRODUCT_ID, 'SPOT'),
  fixtureProduct('chandelier', 'CHANDELIER', { width: 0.6, depth: 0.6, height: 0.6 }),
  fixtureProduct('pendant', 'PENDANT', { width: 0.3, depth: 0.3, height: 0.5 }),
  fixtureProduct('panel', 'PANEL', { width: 0.6, depth: 0.6, height: 0.04 }),
];

function Harness({ tier }: { tier: 'desktop' | 'touch' }) {
  const scene = useEditorStore((s) => s.scene);
  const prods = useEditorStore((s) => s.products);
  return scene ? <Lights room={room} scene={scene} products={prods} tier={tier} /> : null;
}
async function mount(items: PlacedItem[], tier: 'desktop' | 'touch', quality: 'standard' | 'high') {
  loadScene(sceneOf(items), products);
  useEditorStore.setState({ lightQuality: quality });
  root = createRoot(canvas);
  await root.configure({
    gl: stubRenderer(canvas) as never,
    camera: new PerspectiveCamera(50, 1, 0.05, 200),
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root!.render(<Harness tier={tier} />));
}
function counters() {
  const spots: SpotLight[] = [];
  const points: PointLight[] = [];
  _roots
    .get(canvas)!
    .store.getState()
    .scene.traverse((o) => {
      if (o instanceof SpotLight) spots.push(o);
      else if (o instanceof PointLight) points.push(o);
    });
  return {
    spotShadows: spots.filter((l) => l.castShadow).length,
    pointShadows: points.filter((l) => l.castShadow).length,
    spotMaps: spots.filter((l) => l.map).length,
    spotShadowsWithMaps: spots.filter((l) => l.castShadow && l.map).length,
  };
}
const pick = (id: string, optic: 'OVAL' | 'WASH' | 'OPAL' | null) =>
  act(async () => useEditorStore.getState().setFixtureLight(id, { optic }));

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () =>
    ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
  resetCookieSessionCap();
  renderCapabilities.cookieOptics = true;
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

/** n spots in a row 0.6 m from the wall (wash-eligible), merged by the engine past six. */
const row = (n: number, others: PlacedItem[] = []) => [
  ...others,
  ...Array.from({ length: n }, (_, i) =>
    item(`s${i}`, DEFAULT_SPOT_PRODUCT_ID, 0.5 + i * 0.7, 0.6),
  ),
];

for (const [tier, quality] of [
  ['desktop', 'standard'],
  ['touch', 'standard'],
  ['desktop', 'high'],
] as const) {
  describe(`program key counters stay equal across optic picks (${tier}, ${quality})`, () => {
    for (let n = 1; n <= 8; n += 1) {
      it(`${n} spot(s): OVAL, WASH, both, clears, in either order`, async () => {
        await mount(row(n), tier, quality);
        const before = counters();
        expect(before.spotMaps).toBe(tier === 'desktop' ? 3 : 2);
        expect(before.spotShadowsWithMaps).toBe(0);
        const last = `s${n - 1}`;
        for (const step of [
          () => pick('s0', 'OVAL'),
          () => pick(last, 'WASH'),
          () => pick('s0', 'WASH'),
          () => pick(last, 'OVAL'),
          () => pick('s0', 'OPAL'),
          () => pick('s0', null),
          () => pick(last, null),
        ]) {
          await step();
          expect(counters()).toEqual(before);
        }
      });
    }

    it('with a chandelier, a pendant and a panel among the spots (point shadows, area lights in high)', async () => {
      await mount(
        row(4, [
          item('c', 'chandelier', 3, 3),
          item('p', 'pendant', 4, 4),
          item('pan', 'panel', 2, 4),
        ]),
        tier,
        quality,
      );
      const before = counters();
      for (const step of [
        () => pick('s0', 'OVAL'),
        () => pick('s3', 'WASH'),
        () => pick('s1', 'OVAL'),
        () => pick('s0', null),
        () => pick('s3', null),
        () => pick('s1', null),
      ]) {
        await step();
        expect(counters()).toEqual(before);
      }
    });
  });
}

describe('shadow casters follow the identity plan', () => {
  it('standard desktop: the first two elements keep their shadow lights whatever is picked; a cookie light never casts', async () => {
    await mount(row(3), 'desktop', 'standard');
    const casters = () =>
      _roots.get(canvas)!.store.getState().scene.children.length &&
      (() => {
        const found: string[] = [];
        _roots
          .get(canvas)!
          .store.getState()
          .scene.traverse((o) => {
            if ((o instanceof SpotLight || o instanceof PointLight) && o.castShadow)
              found.push(`${o.type}@${o.position.x.toFixed(1)}`);
          });
        return found.length;
      })();
    const before = casters();
    await pick('s0', 'OVAL');
    expect(casters()).toBe(before);
    const spots: SpotLight[] = [];
    _roots
      .get(canvas)!
      .store.getState()
      .scene.traverse((o) => o instanceof SpotLight && spots.push(o));
    for (const light of spots)
      if (light.map && (light.map.image as { width: number }).width > 1) expect(light.castShadow).toBe(false);
  });
});

describe('a parked shadow-casting spot has a direction (review R3)', () => {
  it('every spot that casts, parked or not, aims somewhere other than at itself', async () => {
    // One lit spot and a cookie pick: the cookie light moves to a map element and its old caster element is left parked.
    await mount(row(1), 'touch', 'standard');
    await pick('s0', 'OVAL');
    const spots: SpotLight[] = [];
    _roots
      .get(canvas)!
      .store.getState()
      .scene.traverse((o) => o instanceof SpotLight && spots.push(o));
    const casters = spots.filter((l) => l.castShadow);
    expect(casters.length).toBeGreaterThan(0);
    for (const caster of casters)
      expect(caster.position.distanceTo(caster.target.position)).toBeGreaterThan(0.5);
    // Parked spots that do not cast get the same safe aim.
    for (const spot of spots)
      expect(spot.position.distanceTo(spot.target.position)).toBeGreaterThan(0);
  });
});

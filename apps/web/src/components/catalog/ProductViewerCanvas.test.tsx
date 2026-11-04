// @vitest-environment jsdom
import { Activity, act, StrictMode, useEffect, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fakeGltf,
  r3f,
  resetR3f,
  setGltfFailed,
  setGltfLoaded,
  setGltfPending,
  silenceIntrinsicWarnings,
  tick,
} from '../../test-r3f-viewer';
import type * as Three from 'three';
import type { Object3D } from 'three';
import { ModelViewer } from './ModelViewer';
import {
  HighTier,
  ProductViewerCanvas,
  useUpgradeLifecycle,
  type ModelTier,
  type PreviewProduct,
  type UpgradeLifecycle,
} from './ProductViewerCanvas';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@react-three/fiber', async () => (await import('../../test-r3f-viewer')).fiberMock);
vi.mock('@react-three/drei', async () => (await import('../../test-r3f-viewer')).dreiMock);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const pmrem = vi.hoisted(() => ({
  created: 0,
  targets: [] as { texture: object; dispose: () => void }[],
}));
vi.mock('three/examples/jsm/environments/RoomEnvironment.js', () => ({
  RoomEnvironment: class {
    dispose() {}
  },
}));
vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof Three>()),
  PMREMGenerator: class {
    constructor() {
      pmrem.created += 1;
    }
    fromScene() {
      const target = { texture: { id: pmrem.targets.length }, dispose: vi.fn() };
      pmrem.targets.push(target);
      return target;
    }
    dispose() {}
  },
}));

const LOW = '/sofa.glb?tier=low';
const HIGH = '/sofa.glb';
const product: PreviewProduct = {
  width: 2,
  depth: 0.9,
  height: 0.8,
  asset: { glbUrl: HIGH, mobileGlbUrl: LOW },
};

let root: Root | null = null;
let container: HTMLDivElement;
let low: ReturnType<typeof fakeGltf>;
let high: ReturnType<typeof fakeGltf>;
const calls = { ready: vi.fn(), error: vi.fn(), tiers: [] as ModelTier[] };

function viewer(props: Partial<Parameters<typeof ProductViewerCanvas>[0]> = {}): ReactElement {
  return (
    <ProductViewerCanvas
      product={product}
      urls={{ initial: LOW, upgrade: HIGH }}
      autoUpgrade={false}
      onReady={calls.ready}
      onError={calls.error}
      onTierChange={(tier) => calls.tiers.push(tier)}
      {...props}
    />
  );
}
async function render(ui: ReactElement) {
  root = createRoot(container);
  await act(async () => root!.render(ui));
}
async function frames(n = 1) {
  for (let i = 0; i < n; i++) await act(async () => tick());
}
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function unmount() {
  await act(async () => root!.unmount());
  root = null;
  // Disposal is deferred one macrotask (StrictMode-safe).
  await new Promise((resolve) => setTimeout(resolve, 5));
}
const hdButton = () =>
  container.querySelector<HTMLButtonElement>('[data-testid="product-viewer-hd"]');
const highGroup = () => container.querySelector('group[name="viewer-high-tier"]');
const lowGroup = () => container.querySelector('group[name="viewer-low-tier"]');
/** The props React last rendered on a DOM stand-in (booleans like `visible` are not reflected as attributes). */
function propsOf(element: Element | null): Record<string, unknown> | undefined {
  if (!element) return undefined;
  const key = Object.keys(element).find((k) => k.startsWith('__reactProps$'));
  return key ? (element as unknown as Record<string, Record<string, unknown>>)[key] : undefined;
}
const pressed = () => hdButton()?.getAttribute('aria-pressed');
const primitives = () => container.querySelectorAll('primitive').length;
async function pressHd() {
  await act(async () => hdButton()!.click());
}
/** Loads the high model and runs the per-frame upload + compile until the swap. */
async function completeUpgrade() {
  await act(async () => setGltfLoaded(HIGH, high.gltf));
  await settle();
  await frames(high.textures.length + 1);
  await settle();
}

beforeEach(() => {
  pmrem.created = 0;
  pmrem.targets = [];
  resetR3f();
  silenceIntrinsicWarnings();
  container = document.createElement('div');
  document.body.appendChild(container);
  low = fakeGltf();
  high = fakeGltf(3);
  setGltfLoaded(LOW, low.gltf);
  setGltfPending(HIGH);
  calls.ready.mockClear();
  calls.error.mockClear();
  calls.tiers = [];
});
afterEach(async () => {
  if (root) await unmount();
  container.remove();
  vi.restoreAllMocks();
});

describe('ProductViewerCanvas tiering', () => {
  it('opens on the derivative and requests nothing else until HD is pressed', async () => {
    await render(viewer());
    await frames(2);
    expect(calls.ready).toHaveBeenCalledTimes(1);
    expect(new Set(r3f.gltfRequests)).toEqual(new Set([LOW]));
    expect(hdButton()?.textContent).toBe('catalog.modelHd');
    expect(calls.tiers).toEqual(['low']);
  });

  it('HD loads the primary hidden, uploads one texture per frame, compiles, then swaps in one commit without a re-fit', async () => {
    await render(viewer());
    await frames(1);
    expect(r3f.boundsFit).toHaveBeenCalledTimes(1);
    await pressHd();
    expect(r3f.gltfRequests).toContain(HIGH);
    expect(hdButton()?.textContent).toBe('catalog.modelHdLoading');
    expect(hdButton()?.getAttribute('aria-disabled')).toBe('true');
    await act(async () => setGltfLoaded(HIGH, high.gltf));
    await settle();
    // Hidden layer mounted beside the still-visible derivative.
    expect(highGroup()?.getAttribute('visible')).not.toBe('true');
    expect(primitives()).toBe(2);
    for (let i = 1; i <= high.textures.length; i++) {
      await frames(1);
      expect(r3f.state.gl.initTexture).toHaveBeenCalledTimes(i);
    }
    expect(r3f.state.gl.compileAsync).not.toHaveBeenCalled();
    await frames(1);
    expect(r3f.state.gl.compileAsync).toHaveBeenCalledTimes(1);
    const [target, camera, scene] = r3f.state.gl.compileAsync.mock.calls[0]!;
    expect(target).toBeTruthy();
    expect(camera).toBe(r3f.state.camera);
    expect(scene).toBe(r3f.state.scene);
    await settle();
    // Swapped: one model left (the primary), visible, and the camera was never re-fitted.
    expect(primitives()).toBe(1);
    expect(highGroup()).not.toBeNull();
    expect(calls.tiers).toEqual(['low', 'high']);
    // CV2-15c: the button stays as a pressed toggle.
    expect(pressed()).toBe('true');
    expect(hdButton()?.hasAttribute('aria-disabled')).toBe(false);
    expect(r3f.boundsFit).toHaveBeenCalledTimes(1);
  });

  it('auto-upgrades on desktop only when the camera gets closer than the threshold', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { camera, controls } = r3f.state;
    controls.minDistance = 0.7;
    camera.position.set(0, 0, 3);
    await render(viewer({ autoUpgrade: true }));
    // Settle the fit: 0.4 s of steady frames at distance 3 → fitted = 3, threshold = max(1.8, 0.84) = 1.8.
    for (let i = 0; i < 6; i++) {
      now += 100;
      await frames(1);
    }
    camera.position.set(0, 0, 1.8);
    now += 16;
    await frames(1);
    expect(r3f.gltfRequests).not.toContain(HIGH);
    camera.position.set(0, 0, 1.799);
    now += 16;
    await frames(1);
    expect(r3f.gltfRequests).toContain(HIGH);
  });

  it('never auto-upgrades without autoUpgrade (touch browser: HD button only)', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    r3f.state.camera.position.set(0, 0, 3);
    await render(viewer({ autoUpgrade: false }));
    for (let i = 0; i < 6; i++) {
      now += 100;
      await frames(1);
    }
    r3f.state.camera.position.set(0, 0, 0.71);
    await frames(3);
    expect(r3f.gltfRequests).not.toContain(HIGH);
    expect(hdButton()).not.toBeNull();
  });

  it('a failed primary keeps the derivative silently and hides the button', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await render(viewer());
    await frames(1);
    await pressHd();
    await act(async () => setGltfFailed(HIGH, new Error('aborted')));
    await settle();
    expect(warn).toHaveBeenCalled();
    expect(calls.error).not.toHaveBeenCalled();
    expect(hdButton()).toBeNull();
    expect(primitives()).toBe(1);
    expect(calls.tiers).toEqual(['low']);
  });

  it('no upgrade requested: unmount never clears or disposes anything', async () => {
    await render(viewer());
    await frames(1);
    await unmount();
    expect(r3f.clear).not.toHaveBeenCalled();
    expect(low.geometryDispose).not.toHaveBeenCalled();
  });
});

describe('ProductViewerCanvas HD toggle (CV2-15c)', () => {
  it('starts unpressed; off after the swap keeps the primary visible until the derivative is ready, then disposes it', async () => {
    await render(viewer());
    await frames(1);
    expect(pressed()).toBe('false');
    await pressHd();
    expect(pressed()).toBe('true');
    await completeUpgrade();
    expect(calls.tiers).toEqual(['low', 'high']);
    expect(lowGroup()).toBeNull();
    const status = () => container.querySelector('[role="status"]')!.textContent;
    expect(status()).toBe('catalog.modelHdDone');

    await pressHd();
    // Switching back: the derivative is mounted hidden beside the still-visible primary; no loading box, no gap.
    expect(pressed()).toBe('false');
    expect(hdButton()!.getAttribute('aria-disabled')).toBe('true');
    expect(propsOf(highGroup())?.visible).toBe(true);
    expect(propsOf(lowGroup())?.visible).toBe(false);
    expect(container.querySelector('mesh[name="loading-box"]')).toBeNull();
    expect(calls.tiers).toEqual(['low', 'high']);
    expect(high.geometryDispose).not.toHaveBeenCalled();
    // Presses during the switch are ignored.
    await pressHd();
    expect(pressed()).toBe('false');

    await frames(1);
    expect(highGroup()).toBeNull();
    expect(propsOf(lowGroup())?.visible).toBe(true);
    expect(primitives()).toBe(1);
    expect(calls.tiers).toEqual(['low', 'high', 'low']);
    expect(high.geometryDispose).toHaveBeenCalledTimes(1);
    expect(high.materialDispose).toHaveBeenCalledTimes(1);
    expect(high.textureDispose).toHaveBeenCalledTimes(3);
    expect(r3f.clear).toHaveBeenCalledTimes(1);
    expect(r3f.clear).toHaveBeenCalledWith(HIGH);
    expect(low.geometryDispose).not.toHaveBeenCalled();
    expect(low.textureDispose).not.toHaveBeenCalled();
    expect(r3f.boundsFit).toHaveBeenCalledTimes(1);
    expect(hdButton()!.hasAttribute('aria-disabled')).toBe(false);
    expect(status()).toBe('catalog.modelHdOff');
    expect(calls.error).not.toHaveBeenCalled();
  });

  it('on again reloads and swaps; each cycle is disposed exactly once', async () => {
    await render(viewer());
    await frames(1);
    await pressHd();
    await completeUpgrade();
    await pressHd();
    await frames(1);
    expect(high.geometryDispose).toHaveBeenCalledTimes(1);
    const requests = r3f.gltfRequests.filter((u) => u === HIGH).length;
    await pressHd();
    expect(pressed()).toBe('true');
    expect(hdButton()!.textContent).toBe('catalog.modelHdLoading');
    expect(r3f.gltfRequests.filter((u) => u === HIGH).length).toBeGreaterThan(requests);
    await completeUpgrade();
    expect(calls.tiers).toEqual(['low', 'high', 'low', 'high']);
    expect(lowGroup()).toBeNull();
    await unmount();
    expect(high.geometryDispose).toHaveBeenCalledTimes(2);
    expect(high.textureDispose).toHaveBeenCalledTimes(6);
    expect(r3f.clear).toHaveBeenCalledTimes(2);
    expect(r3f.clear).not.toHaveBeenCalledWith(LOW);
    expect(low.geometryDispose).not.toHaveBeenCalled();
  });

  it('an explicit off after a desktop auto-upgrade wins: zooming closer never re-enables HD, the toggle does', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { camera, controls } = r3f.state;
    controls.minDistance = 0.7;
    camera.position.set(0, 0, 3);
    await render(viewer({ autoUpgrade: true }));
    for (let i = 0; i < 6; i++) {
      now += 100;
      await frames(1);
    }
    camera.position.set(0, 0, 1.5);
    now += 16;
    await frames(1);
    expect(r3f.gltfRequests).toContain(HIGH);
    expect(pressed()).toBe('true');
    await completeUpgrade();
    expect(calls.tiers.at(-1)).toBe('high');

    await pressHd();
    await frames(1);
    expect(calls.tiers.at(-1)).toBe('low');
    const requests = r3f.gltfRequests.filter((u) => u === HIGH).length;
    // Zoom out, let it settle, then come close again: the user's "off" holds.
    camera.position.set(0, 0, 3);
    for (let i = 0; i < 6; i++) {
      now += 100;
      await frames(1);
    }
    camera.position.set(0, 0, 0.8);
    now += 16;
    await frames(3);
    await settle();
    expect(r3f.gltfRequests.filter((u) => u === HIGH).length).toBe(requests);
    expect(pressed()).toBe('false');
    expect(calls.tiers.at(-1)).toBe('low');

    await pressHd();
    await completeUpgrade();
    expect(calls.tiers.at(-1)).toBe('high');
    expect(pressed()).toBe('true');
  });

  it('with auto-upgrade armed, on then off before any close-up: zooming in never re-enables HD', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { camera, controls } = r3f.state;
    controls.minDistance = 0.7;
    camera.position.set(0, 0, 3);
    await render(viewer({ autoUpgrade: true }));
    await frames(1);
    await pressHd();
    await completeUpgrade();
    expect(calls.tiers).toEqual(['low', 'high']);
    await pressHd();
    await frames(1);
    expect(calls.tiers).toEqual(['low', 'high', 'low']);
    const requests = r3f.gltfRequests.filter((u) => u === HIGH).length;
    // Settle the fit (no close-up so far: the trigger has never fired), then zoom well past the threshold.
    for (let i = 0; i < 6; i++) {
      now += 100;
      await frames(1);
    }
    camera.position.set(0, 0, 0.8);
    now += 16;
    await frames(3);
    await settle();
    expect(r3f.gltfRequests.filter((u) => u === HIGH).length).toBe(requests);
    expect(pressed()).toBe('false');
    expect(calls.tiers.at(-1)).toBe('low');
    expect(highGroup()).toBeNull();
  });

  it('a lost context after on then off takes the recover path', async () => {
    await render(viewer());
    await frames(1);
    await pressHd();
    await completeUpgrade();
    await pressHd();
    await frames(1);
    expect(r3f.clear).toHaveBeenCalledTimes(1);
    const lost = new Event('webglcontextlost', { cancelable: true });
    await act(async () => r3f.state.gl.domElement.dispatchEvent(lost));
    expect(lost.defaultPrevented).toBe(true);
    expect(calls.error).not.toHaveBeenCalled();
    expect(hdButton()).toBeNull();
    expect(calls.tiers.at(-1)).toBe('low');
    expect(primitives()).toBe(1);
    await unmount();
    expect(high.geometryDispose).toHaveBeenCalledTimes(1);
    expect(r3f.clear).toHaveBeenCalledTimes(1);
  });

  it('a user "on" before any close-up is not undone by zooming', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    r3f.state.controls.minDistance = 0.7;
    r3f.state.camera.position.set(0, 0, 3);
    await render(viewer({ autoUpgrade: true }));
    await frames(1);
    await pressHd();
    await completeUpgrade();
    for (let i = 0; i < 6; i++) {
      now += 100;
      await frames(1);
    }
    r3f.state.camera.position.set(0, 0, 0.8);
    await frames(3);
    expect(calls.tiers).toEqual(['low', 'high']);
    expect(pressed()).toBe('true');
  });
});

describe('ProductViewerCanvas upgrade lifecycle', () => {
  it('unmount while the primary is still loading clears its cache entry once, never the derivative', async () => {
    await render(viewer());
    await frames(1);
    await pressHd();
    await unmount();
    expect(r3f.clear).toHaveBeenCalledTimes(1);
    expect(r3f.clear).toHaveBeenCalledWith(HIGH);
    expect(high.geometryDispose).not.toHaveBeenCalled();
    expect(low.geometryDispose).not.toHaveBeenCalled();
  });

  it('unmount while prewarming disposes once and the late compile never swaps', async () => {
    let finishCompile!: () => void;
    r3f.state.gl.compileAsync.mockImplementation(
      () => new Promise<void>((resolve) => (finishCompile = resolve)),
    );
    await render(viewer());
    await frames(1);
    await pressHd();
    await act(async () => setGltfLoaded(HIGH, high.gltf));
    await settle();
    await frames(high.textures.length + 1);
    expect(r3f.state.gl.compileAsync).toHaveBeenCalledTimes(1);
    await unmount();
    expect(high.geometryDispose).toHaveBeenCalledTimes(1);
    expect(high.materialDispose).toHaveBeenCalledTimes(1);
    expect(high.textureDispose).toHaveBeenCalledTimes(3);
    expect(r3f.clear).toHaveBeenCalledTimes(1);
    expect(r3f.clear).toHaveBeenCalledWith(HIGH);
    await act(async () => finishCompile());
    expect(calls.tiers).toEqual(['low']);
    expect(low.geometryDispose).not.toHaveBeenCalled();
    expect(low.textureDispose).not.toHaveBeenCalled();
  });

  it('unmount after the swap disposes the primary once', async () => {
    await render(viewer());
    await frames(1);
    await pressHd();
    await completeUpgrade();
    expect(calls.tiers).toEqual(['low', 'high']);
    expect(high.geometryDispose).not.toHaveBeenCalled();
    await unmount();
    expect(high.geometryDispose).toHaveBeenCalledTimes(1);
    expect(high.textureDispose).toHaveBeenCalledTimes(3);
    expect(r3f.clear).toHaveBeenCalledTimes(1);
    expect(r3f.clear).not.toHaveBeenCalledWith(LOW);
    expect(low.geometryDispose).not.toHaveBeenCalled();
  });

  it('under StrictMode disposes exactly once, and only on the real unmount', async () => {
    await render(<StrictMode>{viewer()}</StrictMode>);
    await frames(1);
    await pressHd();
    await completeUpgrade();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(high.geometryDispose).not.toHaveBeenCalled();
    expect(r3f.clear).not.toHaveBeenCalled();
    expect(calls.tiers.at(-1)).toBe('high');
    await unmount();
    expect(high.geometryDispose).toHaveBeenCalledTimes(1);
    expect(r3f.clear).toHaveBeenCalledTimes(1);
    expect(r3f.clear).toHaveBeenCalledWith(HIGH);
  });

  it('a lost context after HD recovers on the derivative and disables the upgrade', async () => {
    await render(viewer());
    await frames(1);
    await pressHd();
    await completeUpgrade();
    const lost = new Event('webglcontextlost', { cancelable: true });
    await act(async () => r3f.state.gl.domElement.dispatchEvent(lost));
    expect(lost.defaultPrevented).toBe(true);
    expect(calls.error).not.toHaveBeenCalled();
    expect(calls.tiers.at(-1)).toBe('low');
    expect(primitives()).toBe(1);
    expect(highGroup()).toBeNull();
    expect(hdButton()).toBeNull();
    expect(high.geometryDispose).toHaveBeenCalledTimes(1);
    // The derivative comes back where the camera is: no re-fit.
    expect(r3f.boundsFit).toHaveBeenCalledTimes(1);
    await unmount();
    expect(high.geometryDispose).toHaveBeenCalledTimes(1);
    expect(r3f.clear).toHaveBeenCalledTimes(1);
  });

  it('the hidden model never reports prewarmed or failed after it unmounts', async () => {
    let finishCompile!: () => void;
    r3f.state.gl.compileAsync.mockImplementation(
      () => new Promise<void>((resolve) => (finishCompile = resolve)),
    );
    setGltfLoaded(HIGH, high.gltf);
    const onPrewarmed = vi.fn();
    const onFailed = vi.fn();
    await render(
      <HighTier
        url={HIGH}
        product={product}
        visible={false}
        alive={{ current: true }}
        onLoaded={() => {}}
        onPrewarmed={onPrewarmed}
        onFailed={onFailed}
      />,
    );
    await frames(high.textures.length + 1);
    expect(r3f.state.gl.compileAsync).toHaveBeenCalledTimes(1);
    await unmount();
    await act(async () => finishCompile());
    expect(onPrewarmed).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
    // Frames after unmount do nothing either.
    await frames(2);
    expect(r3f.state.gl.initTexture).toHaveBeenCalledTimes(3);
  });

  it('a lost context without an upgrade keeps the error behaviour', async () => {
    await render(viewer());
    await frames(1);
    await act(async () =>
      r3f.state.gl.domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true })),
    );
    expect(calls.error).toHaveBeenCalledTimes(1);
  });
});

describe('ProductViewerCanvas modal environment and accessibility', () => {
  it('builds the room environment once and rebuilds it after a WebGL context restore', async () => {
    await render(viewer({ environment: 'room' }));
    await frames(1);
    expect(pmrem.created).toBe(1);
    expect(r3f.state.scene.environment).toBe(pmrem.targets[0]!.texture);
    await act(async () => r3f.state.gl.domElement.dispatchEvent(new Event('webglcontextrestored')));
    expect(pmrem.created).toBe(2);
    expect(pmrem.targets[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(r3f.state.scene.environment).toBe(pmrem.targets[1]!.texture);
  });

  it('/embed (environment none) never builds an environment', async () => {
    await render(viewer());
    await frames(1);
    expect(pmrem.created).toBe(0);
    expect(r3f.state.scene.environment ?? null).toBeNull();
  });

  it('HD button: labelled, aria-disabled while loading (repeat presses ignored), status announces loading and done', async () => {
    await render(viewer());
    await frames(1);
    const status = () => container.querySelector('[role="status"]')!.textContent;
    expect(hdButton()!.getAttribute('aria-label')).toBe('catalog.modelHdLabel');
    expect(status()).toBe('');
    await pressHd();
    expect(hdButton()!.hasAttribute('disabled')).toBe(false);
    expect(hdButton()!.getAttribute('aria-disabled')).toBe('true');
    expect(status()).toBe('catalog.modelHdLoading');
    await pressHd();
    await pressHd();
    await completeUpgrade();
    expect(calls.tiers).toEqual(['low', 'high']);
    expect(r3f.state.gl.compileAsync).toHaveBeenCalledTimes(1);
    expect(status()).toBe('catalog.modelHdDone');
  });

  it('moves focus to the given target when the focused HD button disappears (failed primary)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const target = document.createElement('button');
    document.body.appendChild(target);
    const restoreFocus = vi.fn(() => target.focus());
    await render(viewer({ restoreFocus }));
    await frames(1);
    hdButton()!.focus();
    await pressHd();
    await act(async () => setGltfFailed(HIGH, new Error('aborted')));
    await settle();
    expect(hdButton()).toBeNull();
    expect(restoreFocus).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(target);
    target.remove();
  });

  it('the modal hands focus to its close button and rejects invalid dimensions', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    await render(
      <ModelViewer
        product={product}
        urls={{ initial: LOW, upgrade: HIGH }}
        alt="Sofa"
        onClose={() => {}}
      />,
    );
    await frames(1);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    hdButton()!.focus();
    await pressHd();
    await act(async () => setGltfFailed(HIGH, new Error('aborted')));
    await settle();
    expect(hdButton()).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('common.close');
    await unmount();
    vi.unstubAllGlobals();
    await render(
      <ModelViewer
        product={{ ...product, depth: 0 }}
        urls={{ initial: LOW, upgrade: HIGH }}
        alt="Sofa"
        onClose={() => {}}
      />,
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('productPreview.error');
    expect(container.querySelector('[data-testid="r3f-canvas"]')).toBeNull();
  });
});

describe('useUpgradeLifecycle release cycles (CV2-15c)', () => {
  it('a scene loaded after a release (an "on" racing the release) is still disposed on unmount', async () => {
    const clear = vi.fn();
    const first = fakeGltf();
    const second = fakeGltf();
    let life: UpgradeLifecycle | null = null;
    function Probe() {
      const value = useUpgradeLifecycle(HIGH, clear);
      useEffect(() => {
        life = value;
      }, [value]);
      return null;
    }
    await render(<Probe />);
    act(() => {
      life!.markStarted();
      life!.setLoaded(first.gltf.scene as Object3D);
      // The user pressed "on" (markStarted) before this release ran: the started flag is reset here.
      life!.markStarted();
      life!.release();
    });
    expect(first.geometryDispose).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
    // The new HighTier mounts and records its scene without another markStarted.
    act(() => life!.setLoaded(second.gltf.scene as Object3D));
    await unmount();
    expect(second.geometryDispose).toHaveBeenCalledTimes(1);
    expect(second.textureDispose).toHaveBeenCalledTimes(2);
    expect(clear).toHaveBeenCalledTimes(2);
    expect(first.geometryDispose).toHaveBeenCalledTimes(1);
  });

  it('nothing is recorded after the final disposal', async () => {
    const clear = vi.fn();
    const late = fakeGltf();
    let life: UpgradeLifecycle | null = null;
    function Probe() {
      const value = useUpgradeLifecycle(HIGH, clear);
      useEffect(() => {
        life = value;
      }, [value]);
      return null;
    }
    await render(<Probe />);
    act(() => life!.markStarted());
    const kept = life!;
    await unmount();
    expect(clear).toHaveBeenCalledTimes(1);
    kept.setLoaded(late.gltf.scene as Object3D);
    kept.release();
    expect(late.geometryDispose).not.toHaveBeenCalled();
    expect(clear).toHaveBeenCalledTimes(1);
  });
});

describe('useUpgradeLifecycle under Activity', () => {
  it('a hide/show cycle (effects torn down and re-run) never disposes a started upgrade', async () => {
    const clear = vi.fn();
    const loaded = fakeGltf();
    let life: UpgradeLifecycle | null = null;
    function Probe() {
      const value = useUpgradeLifecycle(HIGH, clear);
      useEffect(() => {
        life = value;
      }, [value]);
      return null;
    }
    root = createRoot(container);
    act(() =>
      root!.render(
        <Activity mode="visible">
          <Probe />
        </Activity>,
      ),
    );
    act(() => {
      life!.markStarted();
      life!.setLoaded(loaded.gltf.scene as Object3D);
    });
    // Hidden then visible again before any macrotask: the deferred disposal must be cancelled.
    act(() =>
      root!.render(
        <Activity mode="hidden">
          <Probe />
        </Activity>,
      ),
    );
    act(() =>
      root!.render(
        <Activity mode="visible">
          <Probe />
        </Activity>,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(loaded.geometryDispose).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    await unmount();
    expect(loaded.geometryDispose).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
  });
});

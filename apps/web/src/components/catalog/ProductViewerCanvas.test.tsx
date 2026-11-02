// @vitest-environment jsdom
import { act, StrictMode, type ReactElement } from 'react';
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
import {
  HighTier,
  ProductViewerCanvas,
  type ModelTier,
  type PreviewProduct,
} from './ProductViewerCanvas';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@react-three/fiber', async () => (await import('../../test-r3f-viewer')).fiberMock);
vi.mock('@react-three/drei', async () => (await import('../../test-r3f-viewer')).dreiMock);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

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
    expect(hdButton()?.disabled).toBe(true);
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
    expect(hdButton()).toBeNull();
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

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  fakeGltf,
  r3f,
  resetR3f,
  setGltfFailed,
  setGltfLoaded,
  setGltfPending,
  silenceIntrinsicWarnings,
  tick,
} from '../test-r3f-viewer';
import { ProductPreviewPage, type PreviewProduct } from './ProductPreviewPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const scene = vi.hoisted(() => ({ embedded: false, touch: false, post: vi.fn() }));
vi.mock('../embed/host', () => ({ isEmbedded: () => scene.embedded, postToHost: scene.post }));
vi.mock('../lib/device', () => ({ isTouchFirst: () => scene.touch }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { changeLanguage: vi.fn() } }),
}));
vi.mock('@react-three/fiber', async () => (await import('../test-r3f-viewer')).fiberMock);
vi.mock('@react-three/drei', async () => (await import('../test-r3f-viewer')).dreiMock);

const product: PreviewProduct = {
  width: 0.46,
  depth: 0.5,
  height: 0.82,
  asset: { glbUrl: '/full.glb', mobileGlbUrl: '/mobile.glb' },
};
const mounted: { root: Root; container: HTMLDivElement; client: QueryClient }[] = [];
async function mount() {
  const router = createMemoryRouter(
    [{ path: '/embed/product/:slug', Component: ProductPreviewPage }],
    { initialEntries: ['/embed/product/chair'] },
  );
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mounted.push({ root, container, client });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  return container;
}
async function findElement(container: HTMLElement, selector: string): Promise<HTMLElement> {
  await vi.waitFor(async () => {
    // React Query schedules observer notifications on the next task.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector(selector)).not.toBeNull();
  });
  return container.querySelector<HTMLElement>(selector)!;
}
beforeEach(() => {
  resetR3f();
  silenceIntrinsicWarnings();
  setGltfPending('/mobile.glb');
  setGltfPending('/full.glb');
  scene.touch = false;
  scene.embedded = false;
  scene.post.mockClear();
  window.history.replaceState({}, '', '/');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => product }));
});
afterEach(() => {
  for (const { root, container, client } of mounted.splice(0)) {
    act(() => root.unmount());
    client.clear();
    container.remove();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('renders a real-size wireframe proxy and dimension caption while the model loads', async () => {
  const container = await mount();
  const box = await findElement(container, 'mesh[name="loading-box"]');
  expect(box.querySelector('boxGeometry')?.getAttribute('args')).toBe('0.46,0.82,0.5');
  expect(box.getAttribute('position')).toBe('0,0.41,0');
  expect(container.querySelector('[data-testid="product-preview-loading"]')).not.toBeNull();
  expect(container.textContent).toContain('46 × 50 × 82 cm');
  expect(fetch).toHaveBeenCalledWith(
    '/api/v1/products/chair',
    expect.objectContaining({ credentials: 'omit' }),
  );
});

it.each(['standalone', 'app', 'app-web'])(
  'opens every host on the derivative; only a standalone browser can upgrade (%s)',
  async (host) => {
    window.history.replaceState({}, '', host === 'standalone' ? '/' : `/?host=${host}`);
    scene.embedded = host === 'app-web';
    const container = await mount();
    await findElement(container, 'mesh[name="loading-box"]');
    expect(r3f.gltfRequests[0]).toBe('/mobile.glb');
    await act(async () => setGltfLoaded('/mobile.glb', fakeGltf().gltf));
    await act(async () => tick());
    const main = container.querySelector('[data-testid="product-preview"]')!;
    expect(main.getAttribute('data-state')).toBe('ready');
    expect(main.getAttribute('data-model-tier')).toBe('low');
    expect(r3f.gltfRequests).not.toContain('/full.glb');
    const hd = container.querySelector('[data-testid="product-viewer-hd"]');
    expect(hd !== null).toBe(host === 'standalone');
  },
);

it('falls back to the primary when there is no derivative, with no upgrade', async () => {
  vi.mocked(fetch).mockResolvedValue({
    ok: true,
    json: async () => ({ ...product, asset: { glbUrl: '/full.glb', mobileGlbUrl: null } }),
  } as Response);
  const container = await mount();
  await findElement(container, 'mesh[name="loading-box"]');
  expect(r3f.gltfRequests[0]).toBe('/full.glb');
  await act(async () => setGltfLoaded('/full.glb', fakeGltf().gltf));
  await act(async () => tick());
  expect(container.querySelector('[data-testid="product-viewer-hd"]')).toBeNull();
});

it('a failed primary upgrade stays ready on the derivative and reports nothing to the host', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const container = await mount();
  await findElement(container, 'mesh[name="loading-box"]');
  await act(async () => setGltfLoaded('/mobile.glb', fakeGltf().gltf));
  await act(async () => tick());
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="product-viewer-hd"]')!.click(),
  );
  expect(r3f.gltfRequests).toContain('/full.glb');
  await act(async () => setGltfFailed('/full.glb', new Error('network')));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const main = container.querySelector('[data-testid="product-preview"]')!;
  expect(main.getAttribute('data-state')).toBe('ready');
  expect(main.getAttribute('data-model-tier')).toBe('low');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(scene.post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  expect(container.querySelector('[data-testid="product-viewer-hd"]')).toBeNull();
});

it.each(['404', 'no-asset', 'load-error'])(
  'shows an error and reports it to the embedded host (%s)',
  async (failure) => {
    scene.embedded = true;
    if (failure === '404') vi.mocked(fetch).mockResolvedValue({ ok: false } as Response);
    if (failure === 'no-asset')
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        json: async () => ({ ...product, asset: null }),
      } as Response);
    if (failure === 'load-error') setGltfFailed('/mobile.glb', new Error('GLB load failed'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const container = await mount();
    await findElement(container, '[role="alert"]');
    expect(scene.post).toHaveBeenCalledWith({ type: 'error', message: 'productPreview.error' });
    expect(container.querySelector('mesh[name="loading-box"]')).toBeNull();
    consoleError.mockRestore();
  },
);

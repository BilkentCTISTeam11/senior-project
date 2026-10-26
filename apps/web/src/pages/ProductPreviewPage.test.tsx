// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  LoadingBox,
  ProductPreviewPage,
  previewAssetUrl,
  type PreviewProduct,
} from './ProductPreviewPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const scene = vi.hoisted(() => ({ fail: false, url: '', embedded: false, post: vi.fn() }));
vi.mock('../embed/host', () => ({ isEmbedded: () => scene.embedded, postToHost: scene.post }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { changeLanguage: vi.fn() } }),
}));
vi.mock('@react-three/drei', () => ({
  Bounds: () => null,
  ContactShadows: () => null,
  OrbitControls: () => null,
  useGLTF: vi.fn(),
  useBounds: vi.fn(),
}));
vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  Canvas: ({ children }: { children: ReactNode }) => {
    if (scene.fail) throw new Error('GLB load failed');
    const bounds = Children.toArray(children).find(
      (child) => isValidElement(child) && 'children' in (child.props as object),
    ) as ReactElement<{
      children: ReactElement<{
        fallback: ReactElement<{ product: PreviewProduct }>;
        children: ReactElement<{ url: string }>;
      }>;
    }>;
    const suspense = bounds.props.children;
    scene.url = suspense.props.children.props.url;
    const box = LoadingBox(suspense.props.fallback.props);
    const geometry = Children.toArray(box.props.children)[0] as ReactElement<{ args: number[] }>;
    return (
      <div
        data-testid="loading-box"
        data-size={geometry.props.args.join(',')}
        data-position={box.props.position.join(',')}
      />
    );
  },
}));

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
  scene.url = '';
  scene.fail = false;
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
  const box = await findElement(container, '[data-testid="loading-box"]');
  expect(box.getAttribute('data-size')).toBe('0.46,0.82,0.5');
  expect(box.getAttribute('data-position')).toBe('0,0.41,0');
  expect(container.querySelector('[data-testid="product-preview-loading"]')).not.toBeNull();
  expect(container.textContent).toContain('46 × 50 × 82 cm');
  expect(fetch).toHaveBeenCalledWith(
    '/api/v1/products/chair',
    expect.objectContaining({ credentials: 'omit' }),
  );
});

it.each(['standalone', 'app', 'app-web'])('selects the appropriate GLB for %s', async (host) => {
  window.history.replaceState({}, '', host === 'standalone' ? '/' : `/?host=${host}`);
  scene.embedded = host === 'app-web';
  const container = await mount();
  await findElement(container, '[data-testid="loading-box"]');
  expect(scene.url).toBe(host === 'standalone' ? '/full.glb' : '/mobile.glb');
  expect(previewAssetUrl({ ...product, asset: { glbUrl: '/full.glb' } }, true)).toBe('/full.glb');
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
    scene.fail = failure === 'load-error';
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const container = await mount();
    await findElement(container, '[role="alert"]');
    expect(scene.post).toHaveBeenCalledWith({ type: 'error', message: 'productPreview.error' });
    expect(container.querySelector('[data-testid="loading-box"]')).toBeNull();
    consoleError.mockRestore();
  },
);

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { useAuthStore } from '../auth/auth.store';
import { useEditorStore } from '../editor/editor.store';
import i18n from '../i18n';
import { SharePage } from './SharePage';

vi.mock('../editor/three/Viewport', () => ({
  Viewport: () => <canvas data-testid="share-canvas" />,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let qc: QueryClient | undefined;
afterEach(() => {
  act(() => root?.unmount());
  qc?.clear();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});
const fallback = {
  design: {
    id: 'shared-design',
    name: 'Shared room design',
    scene: emptyScene('shared-room'),
    updatedAt: new Date(0).toISOString(),
    cost: { currency: 'TRY', lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] },
  },
  room: {
    id: 'shared-room',
    name: 'Room',
    area: 12,
    ceilingHeight: 3,
    document: {
      schemaVersion: 1,
      floorPolygon: [
        [0, 0],
        [4, 0],
        [4, 3],
        [0, 3],
      ],
      ceilingHeight: 3,
      openings: [],
      raisedAreas: [],
      ceilingAreas: [],
    },
  },
  products: [],
};
async function mount(payload: unknown, status = 200) {
  await i18n.changeLanguage('tr');
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status }));
  vi.stubGlobal('fetch', fetcher);
  window.matchMedia = vi
    .fn()
    .mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  // A stale owner credential must neither leak into the public request nor cause refresh/redirect.
  useAuthStore.setState({ accessToken: 'stale.token', principal: null });
  const router = createMemoryRouter([{ path: '/share/:token', element: <SharePage /> }], {
    initialEntries: ['/share/anonymous-token'],
  });
  const container = document.createElement('div');
  document.body.append(container);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc!}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(container.textContent).not.toContain('Yükleniyor'));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return { container, fetcher };
}

it('mounts a share read-only, omits credentials, preserves camera/cost controls and restores metadata', async () => {
  const response = import.meta.env.VITE_SHARE_SMOKE_RESPONSE;
  const payload = response ? JSON.parse(response) : fallback;
  const previousTitle = document.title;
  const { container, fetcher } = await mount(payload);
  await vi.waitFor(() => expect(container.querySelector('[data-testid="editor"]')).not.toBeNull());
  const s = useEditorStore.getState();
  expect(s.readOnly).toBe(true);
  expect(s.designId).toBe(payload.design.id);
  expect(container.textContent).toContain('Salt okunur');
  // GENEL-16: a guest sees credited models here (CC BY), so the credits are one tap away.
  expect(container.querySelector('header a[href="/credits"]')?.textContent).toBe('Lisanslar ve katkılar');
  expect(container.querySelector('canvas')).not.toBeNull();
  expect(container.querySelector('[aria-describedby="editor-save-status"]')).toBeNull();
  expect(container.querySelector('[data-testid="tool-rail"]')).toBeNull();
  expect(container.textContent).not.toContain('Ürün ekle');
  expect(document.title).toBe(payload.design.name);
  expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
  expect(document.querySelector('meta[name="referrer"]')?.getAttribute('content')).toBe('strict-origin');
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ credentials: 'omit', headers: {} });
  act(() => {
    s.select('item');
    s.setFloor('edited');
    s.openSheet('catalog');
  });
  expect(useEditorStore.getState().selectedId).toBeNull();
  expect(useEditorStore.getState().scene).toBe(s.scene);
  expect(useEditorStore.getState().sheet).toBeNull();
  act(() => {
    s.setCameraMode('FLOOR_PLAN');
  });
  expect(container.querySelector('svg')).not.toBeNull();
  act(() => {
    s.setCameraMode('ORBIT');
    s.openSheet('cost');
  });
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  act(() => root!.unmount());
  root = undefined;
  expect(document.title).toBe(previousTitle);
  expect(document.querySelector('meta[name="robots"]')).toBeNull();
  expect(document.querySelector('meta[name="referrer"]')).toBeNull();
});

it('restores an existing referrer policy on unmount', async () => {
  const meta = document.createElement('meta');
  meta.name = 'referrer';
  meta.content = 'no-referrer';
  document.head.append(meta);
  try {
    await mount(fallback);
    expect(meta.content).toBe('strict-origin');
    act(() => root!.unmount());
    root = undefined;
    expect(meta.content).toBe('no-referrer');
  } finally {
    meta.remove();
  }
});

it('shows a friendly invalid-link page after 404', async () => {
  const { container } = await mount(
    { code: 'NOT_FOUND', message: 'Sharing resource not found.' },
    404,
  );
  await vi.waitFor(() =>
    expect(container.textContent).toContain('Bu bağlantı geçersiz ya da kaldırılmış'),
  );
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/');
});

it('offers retry on network failure', async () => {
  const { container, fetcher } = await mount({ message: 'error' }, 500);
  await vi.waitFor(() => expect(container.textContent).toContain('Tekrar dene'));
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('never refreshes an anonymous public request on 401', async () => {
  const { fetcher } = await mount({ message: 'expired' }, 401);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  expect(useAuthStore.getState().accessToken).toBe('stale.token');
});

it('draws an off-platform product from its size alone, with a neutral name and no cost group (PRO-V1-8)', async () => {
  const id = 'external:3f0c1c55-7d3e-4a4c-9f1d-0d6a5b1c2e3f';
  const item = {
    id: 'e1', productId: id, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
    external: { kind: 'TABLE', width: 1.2, depth: 0.6, height: 0.4 },
  };
  const { container, fetcher } = await mount({ ...fallback, design: { ...fallback.design, scene: { ...emptyScene('shared-room'), items: [item] } } });
  await vi.waitFor(() => expect(container.querySelector('[data-testid="editor"]')).not.toBeNull());
  expect(useEditorStore.getState().products[id]).toMatchObject({ name: 'Platform dışı ürün', width: 1.2, thumbnailUrl: null, external: { row: null } });
  act(() => useEditorStore.getState().setCameraMode('FLOOR_PLAN'));
  expect(container.textContent).toContain('120×60');
  act(() => useEditorStore.getState().openSheet('cost'));
  expect(container.querySelector('[data-testid="cost-external"]')).toBeNull();
  // Only the share itself was asked for: a visitor never reads the owner's products.
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('renders a shared kitchen narrowed by filterSceneItems (CV3-01a)', async () => {
  const module = {
    id: 'm1', productId: 'module', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0,
    anchor: 'FLOOR', origin: 'MANUAL', runId: 'r1', runOffset: 0, config: { templateRev: 1, width: 0.9, height: 0.72, depth: 0.56, options: {} },
  };
  const run = { id: 'r1', kind: 'BASE', wall: { wallId: 'w0' }, fixedEnd: 'START', inset: 0 };
  const product = {
    id: 'module', slug: 'module', name: 'Modül', price: 0, currency: 'TRY', width: 0.6, depth: 0.56, height: 0.72,
    anchorType: 'FLOOR', fixtureType: 'NONE', thumbnailUrl: null, available: true,
    vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], asset: null, assetVersions: [],
  };
  const payload = { ...fallback, design: { ...fallback.design, scene: { ...emptyScene('shared-room'), items: [module], kitchenRuns: [run] } }, products: [product] };
  const { container } = await mount(payload);
  await vi.waitFor(() => expect(container.querySelector('[data-testid="editor"]')).not.toBeNull());
  const scene = useEditorStore.getState().scene!;
  expect(scene.kitchenRuns).toEqual([run]);
  expect(scene.items[0]).toMatchObject({ runId: 'r1', config: { width: 0.9 } });
  act(() => useEditorStore.getState().setCameraMode('FLOOR_PLAN'));
  expect(container.textContent).toContain('90×56');
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CAPTURE_REGISTRY, captureKeyLabel } from '@keyif/scene-schema';
import type { ProxyMesh } from '../../admin/products.api';
import { ApiError } from '../../api/client';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { AdminProxyMeshesPage } from './AdminProxyMeshesPage';

const mocks = vi.hoisted(() => ({ api: vi.fn(), upload: vi.fn(), list: vi.fn(), language: 'en' }));
vi.mock('../../components/catalog/ModelCanvas', () => ({ default: () => null }));
vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: mocks.api,
  apiUpload: mocks.upload,
}));
vi.mock('../../admin/api', () => ({ useAdminList: mocks.list }));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('../../catalog/categories.api', () => ({ useCategoryName: () => () => 'Category' }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({
    i18n: { language: mocks.language },
    t: (key: string) =>
      key
        .split('.')
        .reduce<unknown>(
          (value, part) => (value as Record<string, unknown>)?.[part],
          mocks.language === 'tr' ? tr : en,
        ) ?? key,
  }),
}));

let mesh: ProxyMesh;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const render = () =>
  act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AdminProxyMeshesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((node) => node.textContent === text)!;
const click = (text: string) =>
  act(async () => {
    expect(button(text)).toBeDefined();
    button(text).click();
  });
const selectKeys = (select: HTMLSelectElement, keys: string[]) =>
  act(() => {
    for (const option of select.options) option.selected = keys.includes(option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
// Flush React Query's scheduled mutation result notification without a server or browser.
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
beforeEach(() => {
  mocks.language = 'en';
  mocks.api
    .mockReset()
    .mockImplementation(async (url: string) =>
      url === '/admin/placement' ? { categories: [] } : {},
    );
  mocks.upload.mockReset().mockResolvedValue({});
  mesh = {
    id: 'proxy',
    code: 'sofa',
    name: 'Sofa',
    captureKeys: ['seating.sofa'],
    category: null,
    widthMinCm: 100,
    widthMaxCm: 300,
    depthMinCm: 50,
    depthMaxCm: 150,
    heightMinCm: 50,
    heightMaxCm: 150,
    anchorType: 'FLOOR',
    fixtureType: 'NONE',
    status: 'ACTIVE',
    boundsWidth: 2,
    boundsDepth: 1,
    boundsHeight: 1,
    fileSize: 1000,
    triangleCount: 10,
    usage: 0,
    checks: { normals: true, pivot: true, bounds: true, mobile: true },
  } as ProxyMesh;
  mocks.list.mockImplementation(() => ({ items: [mesh], total: 1, query: {} }));
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
});
it('lists live canonical keys, shows the saved keys, edits with an array and resets from refreshed mesh data', async () => {
  await render();
  expect(container.textContent).toContain(captureKeyLabel('seating.sofa', 'en'));
  await click(en.admin.proxy.edit);
  const select = container.querySelector<HTMLSelectElement>('select[multiple]')!;
  expect(Array.from(select.options, (option) => option.value)).toEqual(
    CAPTURE_REGISTRY.filter(
      (def) => !def.deprecated && def.key !== 'unknown' && ['item', 'fixture'].includes(def.role),
    ).map((def) => def.key),
  );
  selectKeys(select, ['seating.corner_sofa']);
  await click(en.common.save);
  await settle();
  expect(mocks.api).toHaveBeenCalledWith(
    '/admin/proxy-meshes/proxy',
    expect.objectContaining({
      method: 'PATCH',
      body: expect.objectContaining({ captureKeys: ['seating.corner_sofa'] }),
    }),
  );
  mesh = { ...mesh, captureKeys: ['seating.armchair'] };
  await render();
  await click(en.admin.proxy.edit);
  expect(
    Array.from(
      container.querySelector<HTMLSelectElement>('select[multiple]')!.selectedOptions,
      (option) => option.value,
    ),
  ).toEqual(['seating.armchair']);
});
it('creates with a JSON multipart captureKeys array', async () => {
  await render();
  await click(en.admin.proxy.add);
  const dialog = container.querySelector('[role="dialog"]')!;
  for (const [placeholder, value] of [
    ['koltuk-box-soft', 'new-sofa'],
    ['Koltuk / Box-soft', 'New sofa'],
  ]) {
    const input = dialog.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  selectKeys(dialog.querySelector('select[multiple]')!, ['seating.sofa', 'seating.corner_sofa']);
  const file = dialog.querySelector('input[type="file"]')!;
  act(() => {
    Object.defineProperty(file, 'files', { value: [new File(['glb'], 'sofa.glb')] });
    file.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(button(en.admin.proxy.upload).disabled).toBe(false);
  await click(en.admin.proxy.upload);
  await settle();
  expect(mocks.upload).toHaveBeenCalledOnce();
  const [url, form] = mocks.upload.mock.calls[0]!;
  expect(url).toBe('/admin/proxy-meshes');
  expect(form.get('captureKeys')).toBe('["seating.sofa","seating.corner_sofa"]');
  expect(form.get('file')).toBeInstanceOf(File);
});
it.each(['en', 'tr'])(
  'shows the localized capture key error for create and edit (%s)',
  async (language) => {
    mocks.language = language;
    const locale = language === 'tr' ? tr : en;
    const error = new ApiError({
      statusCode: 400,
      code: 'PROXY_CAPTURE_KEYS',
      message: 'Invalid keys',
    });
    mocks.api.mockImplementation(async (_url: string, options?: { method?: string }) => {
      if (options?.method === 'PATCH') throw error;
      return {};
    });
    await render();
    await click(locale.admin.proxy.edit);
    await click(locale.common.save);
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      locale.admin.proxy.errors.PROXY_CAPTURE_KEYS,
    );
    // A rejected create uses the same localized error mapping.
    mocks.upload.mockRejectedValue(error);
    await click(locale.admin.proxy.add);
    const dialog = container.querySelector('[role="dialog"]')!;
    const inputs = dialog.querySelectorAll<HTMLInputElement>('input[placeholder]');
    act(() => {
      for (const [i, value] of ['new-sofa', 'New sofa'].entries()) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          inputs[i],
          value,
        );
        inputs[i]!.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const file = dialog.querySelector('input[type="file"]')!;
      Object.defineProperty(file, 'files', { value: [new File(['glb'], 'sofa.glb')] });
      file.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click(locale.admin.proxy.upload);
    await settle();
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(
      locale.admin.proxy.errors.PROXY_CAPTURE_KEYS,
    );
  },
);

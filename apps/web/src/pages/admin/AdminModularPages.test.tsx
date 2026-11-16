// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, RouterProvider, Routes, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { click, tMock, type } from '../../admin/modular/testUtils';
import { detail, row } from '../../admin/modular.fixtures';
import type { ModularSystemSummary } from '../../admin/modular.api';
import { AdminModularNewPage } from './AdminModularNewPage';
import { AdminModularSystemPage } from './AdminModularSystemPage';
import { AdminModularSystemsPage } from './AdminModularSystemsPage';

const noop = () => undefined;
const summary = (id: string, name: string, status: ModularSystemSummary['status']): ModularSystemSummary => ({ ...detail({ status }), id, name, mappingCount: 4, currentRevision: undefined, revisions: undefined, mapping: undefined } as never);
const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  system: undefined as unknown,
  items: [] as unknown[],
  lastListParams: undefined as unknown,
}));
vi.mock('../../admin/modular.api', () => ({
  useModularSystems: (params: unknown) => {
    mocks.lastListParams = params;
    return { query: { isPending: false, isError: false, isSuccess: true, hasNextPage: false }, items: mocks.items, total: mocks.items.length };
  },
  useVendorSearch: (q: string) => ({ isPending: false, data: q.length >= 2 ? { items: [{ id: 'v1', companyName: 'Bagley Mobilya' }] } : undefined }),
  useCreateModularSystem: () => ({ mutate: mocks.create, isPending: false, isError: false }),
  useModularSystem: () => ({ isPending: false, isError: false, data: mocks.system, refetch: noop }),
  usePutModularMapping: () => ({ mutate: noop, isPending: false }),
  useModularCandidates: () => ({ isPending: true }),
  useUpdateModularSystem: () => ({ mutate: noop, reset: noop, isPending: false, isError: false }),
  useValidateModularSystem: () => ({ mutate: noop, isPending: false, isError: false }),
  useCreateModularRevision: () => ({ mutate: noop, isPending: false }),
  useModularRevisionPayload: () => ({ data: null, isPending: false }),
}));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryTree: () => ({
    data: [{ id: 'root', name: 'Mobilya', nameEn: null, slug: 'mobilya', depth: 0, productCount: 0, children: [{ id: 'mk', name: 'Modüler kanepe', nameEn: null, slug: 'moduler-kanepe', depth: 1, productCount: 0, children: [{ id: 'mk2', name: 'Köşe', nameEn: null, slug: 'kose', depth: 2, productCount: 0, children: [] }] }, { id: 'dp', name: 'Depolama', nameEn: null, slug: 'depolama', depth: 1, productCount: 0, children: [{ id: 'dp2', name: 'Kitaplık', nameEn: null, slug: 'kitaplik', depth: 2, productCount: 0, children: [] }] }] }],
  }),
}));
vi.mock('../../api/client', async () => (await import('../../admin/modular/testClientMock')).clientMock);
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false, areas: ['catalog'] } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tMock }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!;
beforeEach(() => {
  mocks.create.mockReset();
  mocks.items = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('the list renders rows with status chips and opens the new-system form from the action', () => {
  mocks.items = [summary('s1', 'Bagley', 'ACTIVE'), summary('s2', 'Elvas', 'DRAFT')];
  act(() => root.render(<MemoryRouter><Routes><Route path="*" element={<AdminModularSystemsPage />} /></Routes></MemoryRouter>));
  expect([...host.querySelectorAll('tbody tr')].map((r) => r.textContent)).toEqual([expect.stringContaining('Bagley'), expect.stringContaining('Elvas')]);
  expect(host.querySelector('a[href="/admin/modular-systems/s1"]')).not.toBeNull();
  expect(host.textContent).toContain('admin.modular.status.ACTIVE');
  const select = host.querySelector<HTMLSelectElement>('select')!;
  type(select, 'DRAFT');
  expect(mocks.lastListParams).toEqual({ status: 'DRAFT', vendorId: undefined });
  expect(button('admin.modular.new')).toBeTruthy();
});

it('the create form derives the slug from the name, offers the moduler-kanepe subtree and submits', async () => {
  act(() => root.render(
    <MemoryRouter initialEntries={['/admin/modular-systems/new']}>
      <Routes>
        <Route path="/admin/modular-systems/new" element={<AdminModularNewPage />} />
        <Route path="/admin/modular-systems/:id" element={<p>DETAIL</p>} />
      </Routes>
    </MemoryRouter>,
  ));
  const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submit.disabled).toBe(true);
  type(host.querySelector<HTMLInputElement>('input[aria-label="admin.modular.vendor.search"]')!, 'bag');
  await sleep(300);
  click(button('Bagley Mobilya'));
  type(host.querySelector<HTMLInputElement>('#mod-new-name')!, 'Çok Güzel Köşe');
  expect(host.querySelector<HTMLInputElement>('#mod-new-slug')!.value).toBe('cok-guzel-kose');
  expect([...host.querySelectorAll('#mod-new-cat option')].map((o) => o.textContent)).toEqual(['Modüler kanepe', '— Köşe']);
  expect(submit.disabled).toBe(false);
  act(() => void host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(mocks.create.mock.calls[0]![0]).toEqual({ vendorId: 'v1', name: 'Çok Güzel Köşe', slug: 'cok-guzel-kose', categoryId: 'mk', kind: 'SOFA' });
  act(() => mocks.create.mock.calls[0]![1].onSuccess({ id: 'new-id' }));
  expect(host.textContent).toBe('DETAIL');
});

it('MOD-9c: the kind radio (Kanepe default) switches the category tree to depolama and submits kind STORAGE', async () => {
  act(() => root.render(
    <MemoryRouter initialEntries={['/admin/modular-systems/new']}>
      <Routes>
        <Route path="/admin/modular-systems/new" element={<AdminModularNewPage />} />
      </Routes>
    </MemoryRouter>,
  ));
  const radio = (kind: string) => host.querySelector<HTMLInputElement>(`[data-testid="kind-${kind}"]`)!;
  const options = () => [...host.querySelectorAll<HTMLOptionElement>('#mod-new-cat option')].map((o) => o.textContent);
  expect(radio('SOFA').checked).toBe(true);
  expect(radio('SOFA').parentElement!.textContent).toBe('admin.modular.create.kindSofa');
  expect(radio('STORAGE').parentElement!.textContent).toBe('admin.modular.create.kindStorage');
  expect(host.querySelector('legend')!.textContent).toBe('admin.modular.create.kind');
  type(host.querySelector<HTMLSelectElement>('#mod-new-cat')!, 'mk2');
  click(radio('STORAGE'));
  expect(radio('STORAGE').checked).toBe(true);
  expect(options()).toEqual(['Depolama', '— Kitaplık']);
  // The sofa category picked before is dropped: the storage root is preselected.
  expect(host.querySelector<HTMLSelectElement>('#mod-new-cat')!.value).toBe('dp');
  type(host.querySelector<HTMLInputElement>('input[aria-label="admin.modular.vendor.search"]')!, 'bag');
  await sleep(300);
  click(button('Bagley Mobilya'));
  type(host.querySelector<HTMLInputElement>('#mod-new-name')!, 'Iris CX');
  type(host.querySelector<HTMLSelectElement>('#mod-new-cat')!, 'dp2');
  act(() => void host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(mocks.create.mock.calls[0]![0]).toEqual({ vendorId: 'v1', name: 'Iris CX', slug: 'iris-cx', categoryId: 'dp2', kind: 'STORAGE' });
  click(radio('SOFA'));
  expect(options()).toEqual(['Modüler kanepe', '— Köşe']);
});

it('pending mapping changes survive a tab switch, and leaving the page with them asks first', () => {
  mocks.system = detail({ mapping: [row('a', 'dove', 'p1', 1.4, 1)] });
  const id = (mocks.system as { id: string }).id;
  const router = createMemoryRouter(
    [
      { path: '/admin/modular-systems/:id', element: <AdminModularSystemPage /> },
      { path: '/elsewhere', element: <p>ELSEWHERE</p> },
    ],
    { initialEntries: [`/admin/modular-systems/${id}?tab=mapping`] },
  );
  act(() => root.render(<RouterProvider router={router} />));
  const count = () => host.querySelector('[data-testid="pending-count"]')?.textContent;
  click([...host.querySelectorAll<HTMLButtonElement>('[data-cell="a|dove"] button')].find((b) => b.textContent === 'admin.modular.mapping.remove'));
  expect(count()).toContain('"count":1');
  click(button('admin.modular.tabs.general'));
  expect(count()).toBeUndefined();
  click(button('admin.modular.tabs.mapping'));
  expect(count()).toContain('"count":1');
  // Leaving the page is held back until the admin confirms.
  act(() => void router.navigate('/elsewhere'));
  expect(host.textContent).toContain('admin.modular.leave.title');
  expect(host.textContent).not.toContain('ELSEWHERE');
  click([...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === 'admin.modular.leave.confirm'));
  expect(host.textContent).toContain('ELSEWHERE');
});

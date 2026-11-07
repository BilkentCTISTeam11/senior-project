// @vitest-environment jsdom
import { act } from 'react';
import type * as ReactI18next from 'react-i18next';
import type * as ProductsApi from '../../vendor/products.api';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryNode } from '../../catalog/categories.api';
import { VendorProductEditPage } from './VendorProductEditPage';

const mocks = vi.hoisted(() => ({
  tree: [] as CategoryNode[],
  create: vi.fn(),
  treeOptions: [] as unknown[],
  product: null as null | { data: unknown },
}));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryTree: (options?: unknown) => {
    mocks.treeOptions.push(options);
    return { data: mocks.tree };
  },
}));
vi.mock('../../vendor/access', () => ({ useVendorAccess: () => ({ canWrite: true, canPublish: true }) }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../vendor/products.api', async (importOriginal) => {
  const mutation = () => ({ isPending: false, mutateAsync: vi.fn() });
  return {
    ...(await importOriginal<typeof ProductsApi>()),
    useVendorProduct: () => mocks.product ?? {},
    useVendorProducts: () => ({ data: { items: [] } }),
    useVendorAssets: () => ({}),
    useCreateProduct: () => ({ isPending: false, mutateAsync: mocks.create }),
    useUpdateProduct: mutation,
    useActivateProduct: mutation,
    useUploadProductImage: mutation,
    useReorderImages: mutation,
    useDeleteImage: mutation,
    useUploadAsset: mutation,
    useMakeAssetCurrent: mutation,
    useUploadSurfaceTexture: mutation,
    useDeleteSurfaceTexture: mutation,
  };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const node = (id: string, children: CategoryNode[] = [], depth = 0): CategoryNode => ({
  id, slug: id, name: id, nameEn: null, depth, productCount: 0, children,
});
beforeEach(() => {
  mocks.tree = [node('root', [node('leaf', [], 1), node('group', [node('deep-leaf', [], 2)], 1)]), node('empty')];
  mocks.create.mockReset();
  mocks.treeOptions = [];
  mocks.product = null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<MemoryRouter><VendorProductEditPage /></MemoryRouter>));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
function picker(level: number): HTMLSelectElement {
  const label = [...host.querySelectorAll('label')].find(
    (entry) => entry.textContent === `vendorProducts.fields.categoryLevel${level + 1}`,
  );
  expect(label).toBeDefined();
  return document.getElementById(label!.htmlFor) as HTMLSelectElement;
}
function choose(level: number, value: string) {
  act(() => {
    const select = picker(level);
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
function save() {
  const button = [...host.querySelectorAll('button')].find(
    (entry) => entry.textContent === 'vendorProducts.form.saveDraft',
  );
  expect(button).toBeDefined();
  act(() => button!.click());
}
function expectCategoryError(level: number) {
  const select = picker(level);
  expect(select.disabled).toBe(false);
  expect(select.getAttribute('aria-invalid')).toBe('true');
  expect(select.className).toContain('border-danger-600');
  const descriptionId = select.getAttribute('aria-describedby');
  expect(descriptionId).toBeTruthy();
  expect(document.getElementById(descriptionId!)?.textContent).toBe('vendorProducts.validation.category');
  expect([...host.querySelectorAll('p')].filter(
    (entry) => entry.textContent === 'vendorProducts.validation.category',
  )).toHaveLength(1);
  for (let index = 0; index < level; index += 1) {
    expect(picker(index).hasAttribute('aria-invalid')).toBe(false);
    expect(picker(index).hasAttribute('aria-describedby')).toBe(false);
  }
}
function expectCategoryValid(level: number) {
  expect(picker(level).hasAttribute('aria-invalid')).toBe(false);
  expect(picker(level).hasAttribute('aria-describedby')).toBe(false);
  expect(picker(level).className).not.toContain('border-danger-600');
  expect(host.textContent).not.toContain('vendorProducts.validation.category');
}

describe('vendor form category validation', () => {
  it('associates the missing category error with the root and accepts an empty root leaf', () => {
    expect([...picker(0).options].map((option) => option.value)).toContain('empty');
    save();
    expectCategoryError(0);
    choose(0, 'empty');
    expectCategoryValid(0);
    save();
    expectCategoryValid(0);
    expect(mocks.create).not.toHaveBeenCalled(); // Other required fields still prevent saving.
  });

  it('rejects a parent and clears the child picker error after selecting a depth-one leaf', () => {
    choose(0, 'root');
    save();
    expectCategoryError(1);
    expect(mocks.create).not.toHaveBeenCalled();
    choose(1, 'leaf');
    expectCategoryValid(1);
    save();
    expectCategoryValid(1);
    expect([...host.querySelectorAll('label')].some(
      (entry) => entry.textContent === 'vendorProducts.fields.categoryLevel3',
    )).toBe(false);
  });

  it('uses the third actionable picker for a depth-two path and discards it on a root change', () => {
    choose(0, 'root');
    choose(1, 'group');
    save();
    expectCategoryError(2);
    expect(mocks.create).not.toHaveBeenCalled();
    choose(2, 'deep-leaf');
    expectCategoryValid(2);
    save();
    expectCategoryValid(2);
    choose(0, '');
    save();
    expectCategoryError(0);
    expect([...host.querySelectorAll('label')].some(
      (entry) => entry.textContent === 'vendorProducts.fields.categoryLevel2',
    )).toBe(false);
  });
});

describe('kind-aware form (CV2-03r)', () => {
  const radios = () => [...host.querySelectorAll<HTMLInputElement>('input[name="productKind"]')];

  it('offers a new surface finish only the Yüzey Malzemeleri categories', () => {
    act(() => root.unmount());
    mocks.tree = [node('mobilya', [node('kanepe', [], 1)]), node('yuzey-malzemeleri', [node('parke', [], 1)])];
    root = createRoot(host);
    act(() => root.render(<MemoryRouter><VendorProductEditPage /></MemoryRouter>));
    expect([...picker(0).options].map((option) => option.value)).toEqual(['', 'mobilya', 'yuzey-malzemeleri']);
    act(() => radios()[1]!.click());
    expect(radios()[1]!.checked).toBe(true);
    expect([...picker(0).options].map((option) => option.value)).toEqual(['', 'yuzey-malzemeleri']);
  });

  it('locks the kind radios on an existing product (products_kind_immutable)', () => {
    act(() => root.unmount());
    root = createRoot(host);
    act(() =>
      root.render(
        <MemoryRouter initialEntries={['/vendor/products/p1']}>
          <Routes>
            <Route path="/vendor/products/:id" element={<VendorProductEditPage />} />
          </Routes>
        </MemoryRouter>,
      ),
    );
    expect(radios()).toHaveLength(2);
    expect(radios().every((radio) => radio.disabled)).toBe(true);
  });
});

describe('CV2-16a: new categories and fixture types in the vendor form', () => {
  const editing = (categoryId: string, extra: Record<string, unknown> = {}) => {
    act(() => root.unmount());
    mocks.product = {
      data: {
        id: 'p1', slug: 'p1', currency: 'TRY', status: 'DRAFT', kind: 'OBJECT', name: 'Lineer', description: '', categoryId,
        price: 1200, width: 1.2, depth: 0.08, height: 0.05, anchorType: 'CEILING', fixtureType: 'LINEAR', materials: [],
        colours: [], styleTags: [], externalUrl: '', brand: '', sku: '', images: [], variants: [], isBundle: false,
        bundleMembers: [], createdAt: '', updatedAt: '', takenDownAt: null, takedownReason: null, ...extra,
      },
    };
    root = createRoot(host);
    act(() =>
      root.render(
        <MemoryRouter initialEntries={['/vendor/products/p1']}>
          <Routes>
            <Route path="/vendor/products/:id" element={<VendorProductEditPage />} />
          </Routes>
        </MemoryRouter>,
      ),
    );
  };

  it('asks for the sparse tree, so still-thin new categories are offered', () => {
    expect(mocks.treeOptions.length).toBeGreaterThan(0);
    expect(mocks.treeOptions.every((options) => (options as { sparse?: boolean } | undefined)?.sparse === true)).toBe(true);
    act(() => root.unmount());
    mocks.tree = [node('yuzey-malzemeleri', [node('parke', [], 1), node('zemin-kaplama', [], 1), node('tas', [], 1)])];
    root = createRoot(host);
    act(() => root.render(<MemoryRouter><VendorProductEditPage /></MemoryRouter>));
    choose(0, 'yuzey-malzemeleri');
    expect([...picker(1).options].map((option) => option.value)).toEqual(['', 'parke', 'zemin-kaplama', 'tas']);
    choose(1, 'zemin-kaplama');
    expect(picker(1).value).toBe('zemin-kaplama');
  });

  it('editing a product in a gated leaf resolves its category path, and PANEL/LINEAR are offered with their labels', () => {
    mocks.tree = [node('aydinlatma', [node('spot', [], 1), node('lineer-armatur', [], 1)]), node('tasarim-uygulamalari', [node('led-profil', [], 1)])];
    editing('lineer-armatur');
    expect(picker(0).value).toBe('aydinlatma');
    expect(picker(1).value).toBe('lineer-armatur');
    // The placement section (anchor, fixture type) is on the basic tab.
    const fixtureSelect = [...host.querySelectorAll('select')].find((select) =>
      [...select.options].some((option) => option.value === 'PANEL'),
    )!;
    expect(fixtureSelect).toBeDefined();
    expect(fixtureSelect.value).toBe('LINEAR');
    const labels = Object.fromEntries([...fixtureSelect.options].map((option) => [option.value, option.textContent]));
    expect(labels.PANEL).toBe('vendorProducts.fixtures.PANEL');
    expect(labels.LINEAR).toBe('vendorProducts.fixtures.LINEAR');
  });
});


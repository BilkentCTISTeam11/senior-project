// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as ReactI18next from 'react-i18next';
import type * as ProductsApi from '../../vendor/products.api';
import type * as ApiClient from '../../api/client';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter as Router, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryNode } from '../../catalog/categories.api';
import { VendorProductEditPage } from './VendorProductEditPage';

const mocks = vi.hoisted(() => ({
  tree: [] as CategoryNode[],
  create: vi.fn(),
  update: vi.fn(),
  api: vi.fn(),
  plan: { used: 0, limit: 5 },
  refetchPlan: vi.fn(),
  treeOptions: [] as unknown[],
  product: null as null | { data: unknown },
  features: undefined as undefined | { sampleRequests: boolean },
  ownProducts: [] as { id: string; name: string; isBundle: boolean; setPiecePrice: number | 'SOLD_OUT' | null }[],
  canPublish: true,
}));
vi.mock('../../api/client', async (importOriginal) => ({
  ...await importOriginal<typeof ApiClient>(),
  api: mocks.api,
}));
vi.mock('../../vendor/account.api', () => ({
  planKey: ['vendor', 'plan'],
  useVendorPlan: () => ({ data: { usage: [{ key: 'ai', ...mocks.plan }] }, isPending: false, refetch: mocks.refetchPlan }),
}));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryTree: (options?: unknown) => {
    mocks.treeOptions.push(options);
    return { data: mocks.tree };
  },
}));
vi.mock('../../vendor/access', () => ({ useVendorAccess: () => ({ canWrite: true, canPublish: mocks.canPublish }) }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string, options?: { amount?: string }) => (options?.amount ? `${key} ${options.amount}` : key) }),
}));
vi.mock('../../vendor/products.api', async (importOriginal) => {
  const mutation = () => ({ isPending: false, mutateAsync: vi.fn() });
  return {
    ...(await importOriginal<typeof ProductsApi>()),
    useVendorProduct: () => mocks.product ?? {},
    useVendorProducts: () => ({ data: { items: mocks.ownProducts, features: mocks.features } }),
    useVendorAssets: () => ({}),
    useCreateProduct: () => ({ isPending: false, mutateAsync: mocks.create }),
    useUpdateProduct: () => ({ isPending: false, mutateAsync: mocks.update }),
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
let queryClient: QueryClient;
function MemoryRouter(props: ComponentProps<typeof Router>) {
  return <QueryClientProvider client={queryClient}><Router {...props} /></QueryClientProvider>;
}
let root: Root;
let host: HTMLDivElement;
const node = (id: string, children: CategoryNode[] = [], depth = 0): CategoryNode => ({
  id, slug: id, name: id, nameEn: null, depth, productCount: 0, children,
});
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.tree = [node('root', [node('leaf', [], 1), node('group', [node('deep-leaf', [], 2)], 1)]), node('empty')];
  mocks.create.mockReset();
  mocks.update.mockReset();
  mocks.api.mockReset();
  mocks.plan = { used: 0, limit: 5 };
  mocks.refetchPlan.mockReset();
  mocks.treeOptions = [];
  mocks.product = null;
  mocks.features = undefined;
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


describe('AI-22 listing assistant', () => {
  const draft = {
    description: 'Önerilen ürün açıklaması.', materials: ['ahşap'], colours: ['bej'], styleTags: ['modern'],
    categoryNote: 'Fotoğraftaki ürünün kategorisini kontrol edin.', usage: { used: 1, limit: 5 },
  };
  function editProduct() {
    act(() => root.unmount());
    mocks.product = { data: {
      id: 'p1', slug: 'p1', currency: 'TRY', status: 'DRAFT', kind: 'OBJECT', name: 'Masa', description: 'Eski açıklama',
      categoryId: 'leaf', price: 1200, width: 1.2, depth: 0.8, height: 0.75, anchorType: 'FLOOR', fixtureType: 'NONE',
      materials: [], colours: [], styleTags: [], externalUrl: '', brand: '', sku: '', images: [], variants: [],
      isBundle: false, bundleMembers: [], createdAt: '', updatedAt: '', takenDownAt: null, takedownReason: null,
    } };
    mocks.update.mockResolvedValue(mocks.product.data);
    root = createRoot(host);
    act(() => root.render(
      <MemoryRouter initialEntries={['/vendor/products/p1']}>
        <Routes><Route path="/vendor/products/:id" element={<VendorProductEditPage />} /></Routes>
      </MemoryRouter>,
    ));
  }
  function button(text: string) {
    const result = [...host.querySelectorAll('button')].find((item) => item.textContent === text);
    expect(result).toBeDefined();
    return result!;
  }
  function click(text: string) { act(() => button(text).click()); }

  it('requests a draft, edits/removes suggestions and applies to the basic form without saving until Save', async () => {
    editProduct();
    mocks.api.mockResolvedValue(draft);
    click('vendorProducts.tabs.ai');
    await act(async () => button('vendorProducts.ai.generate').click());
    expect(mocks.api).toHaveBeenCalledExactlyOnceWith('/vendor/products/p1/ai/listing-draft', { method: 'POST', body: {} });
    expect(host.textContent).toContain(draft.categoryNote);
    const textarea = host.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Düzenlenmiş açıklama.');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Remove the colour suggestion before applying.
    act(() => host.querySelector<HTMLButtonElement>('li button')!.click());
    click('vendorProducts.ai.applyDescription');
    click('vendorProducts.ai.applyTags');
    expect(mocks.update).not.toHaveBeenCalled();
    click('vendorProducts.tabs.basic');
    expect(host.querySelector('textarea')!.value).toBe('Düzenlenmiş açıklama.');
    expect(host.textContent).toContain('ahşap');
    expect(host.textContent).toContain('modern');
    expect(host.textContent).not.toContain('bej');
    await act(async () => button('vendorProducts.form.saveDraft').click());
    expect(mocks.update).toHaveBeenCalledWith({ id: 'p1', input: expect.objectContaining({
      description: 'Düzenlenmiş açıklama.', materials: ['ahşap'], colours: [], styleTags: ['modern'],
    }) });
  });

  it('disables generation and explains when this month’s quota is reached', () => {
    mocks.plan = { used: 5, limit: 5 };
    editProduct();
    click('vendorProducts.tabs.ai');
    expect(button('vendorProducts.ai.generate').disabled).toBe(true);
    expect(host.textContent).toContain('vendorProducts.ai.errors.quota');
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('disables generation when AI is off', () => {
    mocks.plan = { used: 0, limit: 0 };
    editProduct();
    click('vendorProducts.tabs.ai');
    expect(button('vendorProducts.ai.generate').disabled).toBe(true);
    expect(host.textContent).toContain('vendorProducts.ai.errors.off');
  });

  it('requires saving a new product before requesting suggestions', () => {
    click('vendorProducts.tabs.ai');
    expect(button('vendorProducts.ai.generate').disabled).toBe(true);
    expect(host.textContent).toContain('vendorProducts.ai.saveFirst');
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it.each([
    ['VENDOR_AI_QUOTA', 'quota'], ['AI_NOT_ENABLED', 'off'], ['AI_NOT_CONFIGURED', 'notConfigured'], ['AI_UNAVAILABLE', 'network'],
  ])('maps %s to a translated message', async (code, key) => {
    editProduct();
    const { ApiError } = await import('../../api/client');
    mocks.api.mockRejectedValue(new ApiError({ statusCode: 429, code, message: 'error' }));
    click('vendorProducts.tabs.ai');
    await act(async () => button('vendorProducts.ai.generate').click());
    expect(host.textContent).toContain(`vendorProducts.ai.errors.${key}`);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('shows loading while generating and maps a network failure', async () => {
    editProduct();
    let reject!: (error: Error) => void;
    mocks.api.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
    click('vendorProducts.tabs.ai');
    click('vendorProducts.ai.generate');
    expect(button('vendorProducts.ai.loading').disabled).toBe(true);
    await act(async () => reject(new Error('network')));
    expect(host.textContent).toContain('vendorProducts.ai.errors.network');
    expect(button('vendorProducts.ai.generate').disabled).toBe(false);
  });

  it('maps an invalid output error without writing to the product', async () => {
    editProduct();
    const { ApiError } = await import('../../api/client');
    mocks.api.mockRejectedValue(new ApiError({ statusCode: 502, code: 'AI_INVALID_OUTPUT', message: 'invalid' }));
    click('vendorProducts.tabs.ai');
    await act(async () => button('vendorProducts.ai.generate').click());
    expect(host.textContent).toContain('vendorProducts.ai.errors.invalidOutput');
    expect(mocks.update).not.toHaveBeenCalled();
  });
});

describe('PRO-V1-25 "Bu ürün için numune gönderiyoruz"', () => {
  function edit(extra: Record<string, unknown> = {}) {
    act(() => root.unmount());
    mocks.product = { data: {
      id: 'p1', slug: 'p1', currency: 'TRY', status: 'DRAFT', kind: 'OBJECT', name: 'Kumaş', description: '',
      categoryId: 'leaf', price: 1200, width: 1.2, depth: 0.8, height: 0.75, anchorType: 'FLOOR', fixtureType: 'NONE',
      materials: [], colours: [], styleTags: [], externalUrl: '', brand: '', sku: '', images: [], variants: [],
      isBundle: false, bundleMembers: [], createdAt: '', updatedAt: '', takenDownAt: null, takedownReason: null, ...extra,
    } };
    mocks.update.mockResolvedValue(mocks.product.data);
    root = createRoot(host);
    act(() => root.render(
      <MemoryRouter initialEntries={['/vendor/products/p1']}>
        <Routes><Route path="/vendor/products/:id" element={<VendorProductEditPage />} /></Routes>
      </MemoryRouter>,
    ));
  }
  const box = () =>
    [...host.querySelectorAll('label')].find((l) => l.textContent === 'vendorProducts.samples.offers')?.querySelector('input') ?? null;
  const saved = async () => {
    await act(async () => save());
    return (mocks.update.mock.calls.at(-1)![0] as { input: Record<string, unknown> }).input;
  };

  it('shows the stored mark and saves the change', async () => {
    mocks.features = { sampleRequests: true };
    edit({ offersSamples: true });
    expect(box()!.checked).toBe(true);
    expect(document.getElementById(box()!.getAttribute('aria-describedby')!)!.textContent).toBe('vendorProducts.samples.hint');
    act(() => box()!.click());
    expect((await saved()).offersSamples).toBe(false);
  });

  it.each([
    ['the feature is off', { sampleRequests: false }, {}],
    ['an older API says nothing about it', undefined, {}],
    ['the product is a bundle', { sampleRequests: true }, { isBundle: true, bundleMembers: [
      { product: { id: 'm1', slug: 'm1', name: 'Üye', thumbnailUrl: null }, productId: 'm1', offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0 },
    ] }],
  ])('is not there, and nothing about it is sent, when %s', async (_name, features, extra) => {
    mocks.features = features;
    edit({ offersSamples: true, ...extra });
    expect(box()).toBeNull();
    expect(await saved()).not.toHaveProperty('offersSamples');
  });
});

describe('OC-42: a set with repeated members', () => {
  const member = (id: string, offsetX: number) => ({ offsetX, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: { id, name: id, slug: id, thumbnailUrl: null } });
  const edit = (bundleMembers: ReturnType<typeof member>[], extra: object = {}) => {
    act(() => root.unmount());
    mocks.product = { data: {
      id: 'p1', slug: 'p1', currency: 'TRY', status: 'DRAFT', kind: 'OBJECT', name: 'Sofa', description: '', categoryId: 'leaf',
      price: 1200, width: 1.2, depth: 0.8, height: 0.8, anchorType: 'FLOOR', fixtureType: 'NONE', materials: [],
      colours: [], styleTags: [], externalUrl: '', brand: '', sku: '', images: [], variants: [], isBundle: true, bundleMembers,
      createdAt: '', updatedAt: '', takenDownAt: null, takedownReason: null, ...extra,
    } };
    mocks.update.mockResolvedValue(mocks.product.data);
    root = createRoot(host);
    act(() => root.render(
      <MemoryRouter initialEntries={['/vendor/products/p1']}>
        <Routes><Route path="/vendor/products/:id" element={<VendorProductEditPage />} /></Routes>
      </MemoryRouter>,
    ));
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('vendorProducts.tabs.variants'))!.click());
  };
  const offsets = () => [...host.querySelectorAll('label')]
    .filter((l) => l.textContent === 'vendorProducts.bundle.offsetX')
    .map((l) => document.getElementById(l.htmlFor) as HTMLInputElement);
  const removes = () => [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="vendorProducts.actions.removeBundleMember"]')];
  const saved = async () => {
    await act(async () => save());
    return (mocks.update.mock.calls.at(-1)?.[0] as { input: { bundleMembers: unknown[] } } | undefined)?.input.bundleMembers;
  };
  const sofa = () => [member('module', 0), member('cushion', 0.2), member('cushion', 0.6)];

  it('keeps every copy', async () => {
    edit(sofa());
    expect(await saved()).toMatchObject([{ productId: 'module', offsetX: 0 }, { productId: 'cushion', offsetX: 0.2 }, { productId: 'cushion', offsetX: 0.6 }]);
  });

  it('changes one of two equal rows and leaves the other', async () => {
    edit(sofa());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(offsets()[1]!, '35');
      offsets()[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(await saved()).toMatchObject([{ productId: 'module' }, { productId: 'cushion', offsetX: 0.35 }, { productId: 'cushion', offsetX: 0.6 }]);
  });

  it('removes the chosen one of two equal rows', async () => {
    edit(sofa());
    act(() => removes()[1]!.click());
    expect(offsets().map((i) => i.value)).toEqual(['0', '60']);
    const members = await saved();
    expect(members).toHaveLength(2);
    expect(members).toMatchObject([{ productId: 'module' }, { productId: 'cushion', offsetX: 0.6 }]);
  });

  it('OC-43: tells the saving for the pieces on the screen, and a draft set by its own sentence', () => {
    const preview = () => host.querySelector('[data-testid="set-offer-preview"]')?.textContent;
    const setPiecePrices = { module: 1000, cushion: 300 };
    edit(sofa(), { setPiecePrices });
    expect(preview()).toBe('vendorProducts.bundle.offerDraft ₺400');
    edit(sofa(), { setPiecePrices, status: 'ACTIVE' });
    expect(preview()).toBe('vendorProducts.bundle.offer ₺400');
    // One cushion fewer, not saved: 1000 + 300 - 1200.
    act(() => removes()[1]!.click());
    expect(preview()).toBe('vendorProducts.bundle.offer ₺100');
    // The list answers before the detail; an unpublished piece is null there.
    mocks.ownProducts = [{ id: 'cushion', name: 'cushion', isBundle: false, setPiecePrice: null }];
    edit(sofa(), { setPiecePrices, status: 'ACTIVE' });
    expect(preview()).toBe('vendorProducts.bundle.noOfferPieces');
    mocks.ownProducts = [{ id: 'cushion', name: 'cushion', isBundle: false, setPiecePrice: 'SOLD_OUT' }];
    edit(sofa(), { setPiecePrices, status: 'ACTIVE' });
    expect(preview()).toBe('vendorProducts.bundle.noOfferSoldOut');
    mocks.canPublish = false;
    edit(sofa(), { setPiecePrices, status: 'DRAFT' });
    expect(preview()).toBe('vendorProducts.bundle.noOfferStore');
    mocks.canPublish = true;
    mocks.ownProducts = [];
    edit(sofa(), { price: 1200.5, setPiecePrices, status: 'ACTIVE' });
    expect(preview()).toBe('vendorProducts.bundle.offer ₺399,50');
    // An older API sends no prices: nothing is said.
    edit(sofa(), { status: 'ACTIVE' });
    expect(preview()).toBeUndefined();
  });

  it('takes at most 40 pieces', async () => {
    const add = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('vendorProducts.bundle.add'))!;
    edit(Array.from({ length: 39 }, (_, i) => member('cushion', i)));
    expect(add().disabled).toBe(false);
    act(() => add().click());
    expect(removes()).toHaveLength(40);
    expect(add().disabled).toBe(true);
    edit(Array.from({ length: 41 }, (_, i) => member('cushion', i)));
    expect(await saved()).toBeUndefined();
    expect(host.textContent).toContain('vendorProducts.validation.bundleMembersLimit');
  });
});

describe('GENEL-25: the price of a variant is never below zero', () => {
  const variant = (id: string, priceDelta: number) => ({ id, name: id, type: 'MATERIAL', value: id, priceDelta, available: true, sortOrder: 0 });
  beforeEach(() => {
    act(() => root.unmount());
    mocks.product = { data: {
      id: 'p1', slug: 'p1', currency: 'TRY', status: 'DRAFT', kind: 'OBJECT', name: 'Sehpa', description: '',
      categoryId: 'leaf', price: 3999, width: 1.2, depth: 0.8, height: 0.75, anchorType: 'FLOOR', fixtureType: 'NONE', materials: [],
      colours: [], styleTags: [], externalUrl: '', brand: '', sku: '', images: [], variants: [variant('v1', 0), variant('v2', 0)],
      isBundle: false, bundleMembers: [], createdAt: '', updatedAt: '', takenDownAt: null, takedownReason: null,
    } };
    mocks.update.mockResolvedValue(mocks.product.data);
    root = createRoot(host);
    act(() => root.render(
      <MemoryRouter initialEntries={['/vendor/products/p1']}>
        <Routes><Route path="/vendor/products/:id" element={<VendorProductEditPage />} /></Routes>
      </MemoryRouter>,
    ));
  });
  const inputs = (label: string) =>
    [...host.querySelectorAll('label')].filter((l) => l.textContent === label).map((l) => document.getElementById(l.htmlFor) as HTMLInputElement);
  const tab = (name: string) => act(() => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(`vendorProducts.tabs.${name}`))!.click());
  const deltas = () => { tab('variants'); return inputs('vendorProducts.variants.priceDelta'); };
  const price = () => { tab('basic'); return inputs('vendorProducts.fields.price')[0]!; };
  const type = (input: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const errorOf = (input: HTMLInputElement) => (input.getAttribute('aria-invalid') ? document.getElementById(input.getAttribute('aria-describedby')!)!.textContent : null);
  const trySave = () => act(async () => save());

  it('says it at the price difference, before sending, with the lowest difference that is possible', async () => {
    type(deltas()[1]!, '-9000');
    await trySave();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(deltas().map(errorOf)).toEqual([null, `vendorProducts.validation.variantPrice ${new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 0 }).format(-3999)}`]);
    type(deltas()[1]!, '-3999');
    expect(deltas().map(errorOf)).toEqual([null, null]);
    await trySave();
    expect(mocks.update).toHaveBeenCalledOnce();
  });

  it('a lower base price is judged too, and a new price takes the message away', async () => {
    type(deltas()[0]!, '-3000');
    type(price(), '2999.5');
    await trySave();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(errorOf(deltas()[0]!)).toContain('2.999,50');
    type(price(), '3000');
    expect(errorOf(deltas()[0]!)).toBeNull();
    await trySave();
    expect(mocks.update).toHaveBeenCalledOnce();
  });
});

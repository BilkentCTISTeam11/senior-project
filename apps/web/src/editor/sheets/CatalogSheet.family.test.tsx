// @vitest-environment jsdom
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as CatalogApi from '../../catalog/catalog.api';
import { type ProductCard } from '../../catalog/catalog.api';
import { cardFamily } from '../../catalog/family.fixtures';
import { testI18n } from '../../test-i18n';
import { CatalogSheet } from './CatalogSheet';
import { useEditorStore } from '../editor.store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
  cards: [] as unknown[],
  fetchProductsBatch: vi.fn(),
  fetchFamily: vi.fn(),
  addItem: vi.fn(),
  replaceItem: vi.fn(),
  me: undefined as unknown,
}));
vi.mock('../../catalog/categories.api', () => ({ useCategoryTree: () => ({ data: [] }) }));
vi.mock('../../auth/auth.api', () => ({ useMe: () => ({ data: mocks.me }) }));
vi.mock('../editor.api', () => ({ fetchProductsBatch: mocks.fetchProductsBatch, fetchFamily: mocks.fetchFamily }));
vi.mock('../../catalog/catalog.api', async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogApi>()),
  useInfiniteProducts: () => ({
    data: { pages: [{ items: mocks.cards }] },
    isPending: false,
    isPlaceholderData: false,
    hasNextPage: false,
  }),
}));

const card = (id: string, over: Partial<ProductCard> = {}): ProductCard =>
  ({
    id,
    slug: id,
    name: `Kanepe ${id}`,
    price: 58900,
    currency: 'TRY',
    width: 1.6,
    depth: 0.9,
    height: 0.8,
    anchorType: 'FLOOR',
    thumbnailUrl: null,
    images: [],
    has3d: true,
    mountable: false,
    carriesItems: false,
    isBundle: false,
    bundleItemCount: 0,
    averageScore: 0,
    reviewCount: 0,
    vendor: { id: 'v', slug: 'v', companyName: 'Lâl' },
    category: { id: 'c', slug: 'kanepe', name: 'Kanepe' },
    family: null,
    ...over,
  }) as ProductCard;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.fetchProductsBatch.mockReset();
  mocks.fetchFamily.mockReset();
  mocks.me = undefined;
  mocks.addItem.mockReset().mockReturnValue({ ok: true, value: 'x' });
  mocks.replaceItem.mockReset().mockReturnValue({ ok: true, value: undefined });
  useEditorStore.setState({
    scene: { items: [{ id: 'item', productId: 'm-gri' }] } as never,
    products: { 'm-gri': { id: 'm-gri', familyId: 'fam-1' } as never },
    addItem: mocks.addItem,
    replaceItem: mocks.replaceItem,
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(props: Partial<React.ComponentProps<typeof CatalogSheet>> = {}) {
  const i18n = await testI18n('tr');
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nextProvider i18n={i18n}>
          <CatalogSheet onClose={() => {}} {...props} />
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

it('shows one collapsed card per family with swatches and the price-from label; no interactive content nested in a button', async () => {
  mocks.cards = [card('m-gri', { family: cardFamily() }), card('solo')];
  await render();
  const swatches = host.querySelector('[data-testid="catalog-swatches"]')!;
  expect(swatches.querySelectorAll('button')).toHaveLength(5);
  expect(host.textContent).toContain("₺58.900'den");
  for (const button of host.querySelectorAll('button'))
    expect(button.querySelector('button')).toBeNull();
  expect(host.querySelectorAll('[data-testid="catalog-swatches"]')).toHaveLength(1);
});

it('tapping an eligible swatch fetches that member, rechecks and adds it (not the card representative)', async () => {
  mocks.cards = [card('m-gri', { family: cardFamily() })];
  const full = { id: 'm-deri', asset: { glbUrl: 'https://x/y.glb', version: 1 }, isBundle: false };
  mocks.fetchProductsBatch.mockResolvedValue([full]);
  await render();
  await act(async () =>
    host.querySelector<HTMLElement>('[data-testid="catalog-swatch-sofa-deri"]')!.click(),
  );
  expect(mocks.fetchProductsBatch).toHaveBeenCalledWith(['m-deri']);
  expect(mocks.addItem).toHaveBeenCalledWith(full);
});

it('a swatch without a 3D model or that does not match the search is dimmed and does nothing', async () => {
  const swatches = cardFamily().swatches.map((s) =>
    s.slug === 'sofa-bej'
      ? { ...s, has3d: false }
      : s.slug === 'sofa-deri'
        ? { ...s, matches: false }
        : s,
  );
  mocks.cards = [card('m-gri', { family: cardFamily({ swatches }) })];
  await render();
  for (const slug of ['sofa-bej', 'sofa-deri']) {
    const swatch = host.querySelector<HTMLElement>(`[data-testid="catalog-swatch-${slug}"]`)!;
    expect(swatch.getAttribute('aria-disabled')).toBe('true');
    await act(async () => swatch.click());
  }
  expect(mocks.fetchProductsBatch).not.toHaveBeenCalled();
});

it('replace mode hides the placed product’s own family and keeps other families and plain products', async () => {
  mocks.cards = [
    card('m-gri', { family: cardFamily() }),
    card('other-family', { family: cardFamily({ id: 'fam-2' }) }),
    card('solo'),
  ];
  await render({ mode: 'replace', replaceTarget: { kind: 'item', id: 'item' } });
  const names = [...host.querySelectorAll('p.line-clamp-2')].map((p) => p.textContent);
  expect(names).toEqual(['Kanepe other-family', 'Kanepe solo']);
});

it('add mode shows the family card (nothing is hidden)', async () => {
  mocks.cards = [card('m-gri', { family: cardFamily() })];
  await render();
  expect([...host.querySelectorAll('p.line-clamp-2')].map((p) => p.textContent)).toEqual([
    'Kanepe m-gri',
  ]);
});

it('CV2-04g S4: pickerScope EDITOR keeps the catalogue swatches and a swatch tap still places THAT member', async () => {
  mocks.cards = [card('m-gri', { family: cardFamily({ pickerScope: 'EDITOR' }) })];
  const full = { id: 'm-deri', asset: { glbUrl: 'https://x/y.glb', version: 1 }, isBundle: false };
  mocks.fetchProductsBatch.mockResolvedValue([full]);
  await render();
  const swatches = host.querySelector('[data-testid="catalog-swatches"]')!;
  expect(swatches.querySelectorAll('button')).toHaveLength(5);
  await act(async () =>
    host.querySelector<HTMLElement>('[data-testid="catalog-swatch-sofa-deri"]')!.click(),
  );
  expect(mocks.addItem).toHaveBeenCalledWith(full);
});

it('CV2-04g S2b: a recessed circle spot is placed with its family siblings as fallback members', async () => {
  mocks.cards = [card('m-gri', { family: cardFamily({ pickerScope: 'EDITOR' }) })];
  const spot = {
    id: 'm-deri',
    familyId: 'fam-1',
    asset: { glbUrl: 'https://x/y.glb', version: 1 },
    currentValidatedAsset: { recessShape: 'CIRCLE' },
    isBundle: false,
  };
  const sibling = { id: 'm-bej', asset: { glbUrl: 'https://x/z.glb', version: 1 } };
  mocks.fetchFamily.mockResolvedValue({
    members: [
      { productId: 'm-deri', available: true, has3d: true, axis: 'SIZE' },
      { productId: 'm-bej', available: true, has3d: true, axis: 'SIZE' },
      { productId: 'm-off', available: false, has3d: true, axis: 'SIZE' },
    ],
  });
  mocks.fetchProductsBatch.mockImplementation(async (ids: string[]) => (ids[0] === 'm-deri' ? [spot] : [sibling]));
  await render();
  await act(async () =>
    host.querySelector<HTMLElement>('[data-testid="catalog-swatch-sofa-deri"]')!.click(),
  );
  expect(mocks.fetchProductsBatch).toHaveBeenCalledWith(['m-bej']);
  expect(mocks.addItem).toHaveBeenCalledWith(spot, undefined, { fallbackMembers: [sibling] });
});

it('leaves a pending placement to the chooser: nothing added, the panel not closed by the card (CV2-12c-2)', async () => {
  const onClose = vi.fn();
  mocks.cards = [card('vase')];
  mocks.fetchProductsBatch.mockResolvedValue([
    {
      id: 'vase', name: 'Vazo', width: 0.4, depth: 0.2, height: 0.4, anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'],
      categorySlug: 'vazo-obje', fixtureType: 'NONE', variants: [], asset: { id: 'a', version: 1, glbUrl: '/inert.glb' },
    },
  ]);
  useEditorStore.setState({
    room: {
      schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 4), ceilingHeight: 2.7,
      openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    },
    scene: { schemaVersion: 1, roomId: 'r', items: [], walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null } } as never,
    sheet: 'catalog',
  });
  await render({ onClose });
  await act(async () => {
    host.querySelector<HTMLElement>('[data-product-id="vase"] button')!.click();
  });
  expect(useEditorStore.getState().placementChoice?.product.id).toBe('vase');
  expect(useEditorStore.getState().sheet).toBeNull();
  expect(mocks.addItem).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  useEditorStore.getState().cancelPlacement();
});

it('OC-42: a set that does not fit the plan whole is refused before a piece is placed, with the sentence of a single product', async () => {
  const addBundle = vi.fn(() => ({ ok: true, value: [] }));
  useEditorStore.setState({ addBundle: addBundle as never, room: null, scene: { items: [{ id: 'item', productId: 'm-gri' }], lighting: {} } as never });
  const piece = { offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: { id: 'p', asset: { glbUrl: 'https://x/y.glb', version: 1 } } };
  const set = { id: 'set', asset: null, isBundle: true, bundleMembers: [piece, piece, piece] };
  mocks.cards = [card('set', { isBundle: true, bundleItemCount: 3 })];
  mocks.fetchProductsBatch.mockResolvedValue([set]);
  const pick = () => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Kanepe set'))!.click());
  const i18n = await testI18n('tr');
  mocks.me = { entitlements: { placementsPerDesign: { limit: 3 } } }; // one piece is placed already
  await render();
  await pick();
  expect(addBundle).not.toHaveBeenCalled();
  expect(host.textContent).toContain(i18n.t('editor.placementLimit'));
  mocks.me = { entitlements: { placementsPerDesign: { limit: 4 } } };
  await render();
  await pick();
  expect(addBundle).toHaveBeenCalledExactlyOnceWith(set);
});

it('OC-43: a set in the editor catalogue shows what it saves; another product shows nothing', async () => {
  mocks.cards = [card('set', { isBundle: true, bundleItemCount: 11, price: 104490, setOffer: { partsTotal: 113640, saving: 9150, savingPercent: 8 } }), card('tek', { setOffer: null })];
  await render();
  expect([...host.querySelectorAll('[data-testid="set-offer"] p')].map((el) => el.textContent)).toEqual(['Parçalar tek tek: ₺113.640', 'Takım olarak ₺9.150 daha uygun (%8)']);
  expect([...host.querySelectorAll('.line-through')].map((el) => el.textContent)).toEqual(['₺113.640']);
  mocks.cards = [card('set', { isBundle: true, price: 100.5, setOffer: { partsTotal: 200.4, saving: 99.9, savingPercent: 49 } })];
  await render();
  for (const text of ['₺100,50', '₺200,40', '₺99,90']) expect(host.textContent).toContain(text);
});

/** GENEL-19: the catalogue opened from a window's card ("Perde seç") passes that card's rail to its add, while the visit lasts. */
const forRail = () => {
  const scene = { ...emptyScene('r'), curtainRails: [{ id: 'r2', wallIndex: 0, offset: 1, length: 2, height: 2.6, mount: 'CEILING' as const }] };
  act(() => {
    useEditorStore.setState({ scene });
    useEditorStore.getState().openCurtainPicker('r2', 'w2');
  });
};
const pickCard = () => host.querySelector<HTMLElement>('[data-product-id="solo"] button')!.click();

it('GENEL-19: passes the rail of the card for a curtain and for a set', async () => {
  mocks.cards = [card('solo')];
  const addBundle = vi.fn(() => ({ ok: true as const, value: [] }));
  useEditorStore.setState({ addBundle });
  forRail();
  const curtain = { id: 'solo', asset: { glbUrl: 'https://x/y.glb', version: 1 }, isBundle: false, categorySlug: 'perde' };
  mocks.fetchProductsBatch.mockResolvedValue([curtain]);
  await render();
  await act(async () => pickCard());
  expect(mocks.addItem).toHaveBeenCalledWith(curtain, undefined, { curtainRailId: 'r2' });
  forRail();
  const set = { ...curtain, isBundle: true, bundleMembers: [{ product: curtain }] };
  mocks.fetchProductsBatch.mockResolvedValue([set]);
  await act(async () => pickCard());
  expect(addBundle).toHaveBeenCalledWith(set, undefined, { curtainRailId: 'r2' });
});

it('GENEL-19: a product that arrives after the visit ended, even into a visit for another rail, does not take the rail', async () => {
  mocks.cards = [card('solo')];
  forRail();
  const curtain = { id: 'solo', asset: { glbUrl: 'https://x/y.glb', version: 1 }, isBundle: false, categorySlug: 'perde' };
  let arrive = (_: unknown[]) => {};
  mocks.fetchProductsBatch.mockReturnValue(new Promise((done) => { arrive = done; }));
  await render();
  await act(async () => pickCard());
  forRail();
  await act(async () => arrive([curtain]));
  expect(mocks.addItem).toHaveBeenCalledWith(curtain);
});

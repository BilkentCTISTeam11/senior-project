import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, Platform } from 'react-native';
import type { ReactNode } from 'react';
import type * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { client } from '../api/client';
import { readSurfaceCrop } from '../capture/objectCrops';
import { sampleScanV2 } from '../capture/sample';
import { clearSurfacePick, discardCapture, dismissSurfaceRow, reviewCapture, setSurfacePick, useCaptureStore } from '../capture/store';
import { SurfaceSuggestions } from '../capture/SurfaceSuggestions';
import CaptureSimilar from '../app/rooms/capture-similar';
import type { SurfaceSuggestion } from '../capture/types';
import i18n from '../i18n';

const mockParams: { cls?: string } = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn() },
  usePathname: () => '/rooms/capture-review',
  useLocalSearchParams: () => mockParams,
  Redirect: ({ href }: { href: string }) => { const { Text } = jest.requireActual('react-native'); return <Text testID="redirect">{href}</Text>; },
}));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), DELETE: jest.fn() } }));
jest.mock('../capture/objectCrops', () => ({ readSurfaceCrop: jest.fn(), objectCropStats: jest.fn(), deleteObjectCrops: jest.fn() }));
jest.mock('../auth/session', () => ({ useSession: Object.assign(() => 'guest', { getState: () => ({ principal: null, status: 'guest' }), subscribe: jest.fn(), setState: jest.fn() }) }));
jest.mock('../auth/requireAuth', () => ({ requireAuth: jest.fn() }));
jest.mock('../catalog/favorites', () => ({ useFavoriteIds: () => ({ data: [] }), useToggleFavorite: () => ({ mutate: jest.fn() }) }));

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const lane = (cls: string, key: string, n: number, extra: Partial<SurfaceSuggestion> = {}): SurfaceSuggestion => ({ cls, key, count: 2, approx: false, score: 0.8, items: [{ id: ID(n), score: 0.8, observations: 5, size: [0.4, 0.4] }, { id: ID(n + 50), score: 0.7, observations: 4, size: [0.3, 0.3] }], ...extra });
const ROWS = [
  lane('table_lamp', 'lighting.table_lamp', 1),
  lane('cushion', 'textiles.cushion', 2),                                            // kirlent has no products here: hidden
  lane('hob', 'appliances.hob', 3, { count: 1, items: [{ id: ID(3), score: 0.9, observations: 6, size: [0.5, 0.5] }] }),
  lane('microwave', 'appliances.microwave', 4, { count: 3, approx: true, items: [] }),   // count-only: "≈3", icon
  lane('decoration', 'decor', 5),                                                    // category with 0 products: hidden
];
const product = (id: string, slug: string, name: string, has3d = true) => ({
  id, slug, name, price: 100, currency: 'TRY', images: [], thumbnailUrl: null, has3d, vendor: { id: 'v', slug: 'v', companyName: 'Vendor' },
});
const PRODUCTS: Record<string, ReturnType<typeof product>[]> = {
  'masa-lambasi': [product('p-lamp-1', 'lamp-one', 'Lamp One'), product('p-lamp-2', 'lamp-two', 'Lamp Two (no model)', false), product('p-lamp-3', 'lamp-three', 'Lamp Three')],
  ocak: [product('p-hob-1', 'hob-one', 'Hob One')],
  mikrodalga: [product('p-mw-1', 'mw-one', 'Microwave One')],
  dekorasyon: [],
  kirlent: [],
};
const category = (slug: string, name: string, children: unknown[] = [], productCount = 3) => ({ id: slug, slug, name, productCount, children });
const CATEGORIES = [
  category('aydinlatma', 'Aydınlatma', [category('masa-lambasi', 'Masa lambası'), category('calisma-lambasi', 'Çalışma lambası'), category('avize', 'Avize', [], 0)]),
  category('mutfak', 'Mutfak', [category('ocak', 'Ocak')]),
];
const productCalls = () => (client.GET as jest.Mock).mock.calls.filter((c) => c[0] === '/api/v1/products').map((c) => queryString(c[1]) as ReturnType<typeof queryString> & { q?: string });
const queryString = (opts: unknown) => (opts as { params: { query: { category: string; has3d?: boolean; pageSize: number } } }).params.query;
function wrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return ({ children }: { children: ReactNode }) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}><QueryClientProvider client={qc}>{children}</QueryClientProvider></SafeAreaProvider>;
}
const originalOS = Platform.OS;

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
  (readSurfaceCrop as jest.Mock).mockResolvedValue(null);
  (client.GET as jest.Mock).mockImplementation(async (path: string, opts: unknown) => {
    if (path === '/api/v1/categories') return { response: { ok: true }, data: CATEGORIES };
    const q = queryString(opts);
    // The card asks for page size 1 (a count); the similar list for full pages.
    let items = PRODUCTS[q.category] ?? [];
    if (q.has3d) items = items.filter((p) => p.has3d);
    return { response: { ok: true }, data: { items: q.pageSize === 1 ? items.slice(0, 1) : items, total: items.length, page: 1, pageSize: q.pageSize } };
  });
  reviewCapture({ ...sampleScanV2(), surfaceSuggestions: ROWS }, true, 'Room', 'scan-1');
});
afterEach(async () => {
  delete PRODUCTS.kirlent;
  delete PRODUCTS['kutu-sepet'];
  await act(async () => { discardCapture(); });
  jest.restoreAllMocks();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  delete mockParams.cls;
  PRODUCTS.kirlent = [];
});

describe('SurfaceSuggestions card', () => {
  it('shows one row per class with a slug and products; hides the rest', async () => {
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface')).toBeTruthy());
    expect(screen.getByText('Masa/raf üstü')).toBeTruthy();
    expect(screen.getByText('Satıra dokununca bulunduğu yerleri planda görürsün; seçtiğin ürünü odaya ekleyip sen yerleştirirsin.')).toBeTruthy();
    expect(screen.getByTestId('capture-surface-row-table_lamp')).toBeTruthy();
    expect(screen.getByTestId('capture-surface-row-hob')).toBeTruthy();
    expect(screen.getByTestId('capture-surface-row-microwave')).toBeTruthy();
    expect(screen.queryByTestId('capture-surface-row-cushion')).toBeNull(); // the category (kirlent) has no products
    expect(screen.queryByTestId('capture-surface-row-decoration')).toBeNull(); // the category has no products
    // The hidden classes stay in the store (picks are keyed by class; the card only hides them).
    expect(useCaptureStore.getState().meta?.surfaceSuggestions).toHaveLength(5);
  });
  it('shows the count as ×N, ≈N for a count-only row, and none for no number', async () => {
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-microwave')).toBeTruthy());
    expect(screen.getByText('Masa lambası ×2')).toBeTruthy();
    expect(screen.getByText('Ocak ×1')).toBeTruthy();
    expect(screen.getByText('Mikrodalga fırın ≈3')).toBeTruthy();
    // A count-only row of decoration or box has no number (native sends 0).
    await act(async () => { useCaptureStore.setState({ meta: { ...useCaptureStore.getState().meta!, surfaceSuggestions: [lane('table_lamp', 'lighting.table_lamp', 1, { approx: true, count: 0, items: [] })] } }); });
    await waitFor(() => expect(screen.queryByText(/×|≈/)).toBeNull());
    expect(screen.getByText('Masa lambası')).toBeTruthy();
  });
  it('shows the best crop when there is one and the category icon otherwise', async () => {
    (readSurfaceCrop as jest.Mock).mockImplementation(async (_o: string, _s: string, ids: string[]) => ids.includes(ID(1)) ? 'data:image/jpeg;base64,AAAA' : null);
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-thumb-table_lamp')).toBeTruthy());
    // All the class's items go to one read, best first.
    expect(readSurfaceCrop).toHaveBeenCalledWith('owner', 'scan-1', [ID(1), ID(51)]);
    expect(screen.getByTestId('capture-surface-icon-hob')).toBeTruthy();
    // A count-only row has no item to read a crop for.
    expect(screen.getByTestId('capture-surface-icon-microwave')).toBeTruthy();
    expect((readSurfaceCrop as jest.Mock).mock.calls.some((c) => (c[2] as string[]).length === 0)).toBe(false);
  });
  it('keeps the buttons reachable: the row is not an accessibility element, its text carries the label', async () => {
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-table_lamp')).toBeTruthy());
    expect(screen.getByTestId('capture-surface-row-table_lamp').props.accessible).toBeUndefined();
    expect(screen.getByTestId('capture-surface-text-table_lamp').props.accessibilityLabel).toBe('Masa lambası, ×2 (1/3)');
    expect(screen.getByTestId('capture-surface-text-table_lamp').props.accessible).toBe(true);
    expect(screen.getByRole('button', { name: 'Benzerini bul: Masa lambası' })).toBeTruthy();
  });
  it('shows a row whose count query failed and hides only a definite zero', async () => {
    (client.GET as jest.Mock).mockImplementation(async (_p: string, opts: unknown) => {
      const q = queryString(opts);
      if (q.category === 'ocak') throw new Error('offline');
      const items = PRODUCTS[q.category] ?? [];
      return { response: { ok: true }, data: { items: items.slice(0, 1), total: items.length, page: 1, pageSize: q.pageSize } };
    });
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-hob')).toBeTruthy());
    expect(screen.getByTestId('capture-surface-row-table_lamp')).toBeTruthy();
    expect(screen.queryByTestId('capture-surface-row-decoration')).toBeNull();
  });
  it('reads again when the sidecar was not committed yet', async () => {
    jest.useFakeTimers();
    let committed = false;
    (readSurfaceCrop as jest.Mock).mockImplementation(async () => committed ? 'data:image/jpeg;base64,AAAA' : null);
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    expect(screen.queryByTestId('capture-surface-thumb-table_lamp')).toBeNull();
    committed = true;
    await act(async () => { await jest.advanceTimersByTimeAsync(1600); });
    expect(screen.getByTestId('capture-surface-thumb-table_lamp')).toBeTruthy();
    jest.useRealTimers();
  });
  it('"Benzerini bul" opens the similar list of that class', async () => {
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-find-hob')).toBeTruthy());
    expect(screen.getAllByText('Benzerini bul')).toHaveLength(3);
    await fireEvent.press(screen.getByTestId('capture-surface-find-hob'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/rooms/capture-similar', params: { cls: 'hob' } });
  });
  it('shows the picked product with Değiştir and Kaldır', async () => {
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-find-hob')).toBeTruthy());
    await act(async () => { setSurfacePick('hob', { productId: 'p-hob-1', name: 'Hob One' }); });
    expect(screen.getByTestId('capture-surface-pick-hob').props.children).toBe('Hob One');
    expect(screen.getByTestId('capture-surface-find-hob').props.accessibilityLabel).toBe('Ürünü değiştir: Ocak');
    expect(screen.getByText('Değiştir')).toBeTruthy();
    await act(async () => { clearSurfacePick('hob'); });
    expect(screen.queryByTestId('capture-surface-pick-hob')).toBeNull();
  });
  it('Kaldır drops the row and its pick, moves focus to the next row and announces it', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    jest.spyOn(jest.requireActual<typeof ReactNative>('react-native'), 'findNodeHandle').mockReturnValue(77);
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-remove-table_lamp')).toBeTruthy());
    await act(async () => { setSurfacePick('table_lamp', { productId: 'p-lamp-1', name: 'Lamp One' }); });
    await fireEvent.press(screen.getByTestId('capture-surface-remove-table_lamp'));
    expect(screen.queryByTestId('capture-surface-row-table_lamp')).toBeNull();
    expect(useCaptureStore.getState().surfaceDismissed).toEqual(['table_lamp']);
    expect(useCaptureStore.getState().surfacePicks).toEqual({});
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith('Masa lambası listeden kaldırıldı', { queue: true });
    expect(AccessibilityInfo.setAccessibilityFocus).toHaveBeenCalledWith(77);
    expect(screen.getByTestId('capture-surface-remove-hob').props.accessibilityLabel).toBe('Kaldır: Ocak');
  });
  it('announces the removal of the last row, which takes the card with it', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    await act(async () => { useCaptureStore.setState({ meta: { ...useCaptureStore.getState().meta!, surfaceSuggestions: [lane('hob', 'appliances.hob', 3)] } }); });
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-remove-hob')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('capture-surface-remove-hob'));
    expect(screen.queryByTestId('capture-surface')).toBeNull();
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith('Ocak listeden kaldırıldı', { queue: true });
  });
  it('keeps the label, buttons disabled while saving, and renders nothing without rows', async () => {
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-find-hob')).toBeTruthy());
    expect(screen.getByTestId('capture-surface-find-hob').props.accessibilityState?.disabled).toBe(true);
    await act(async () => { discardCapture(); });
    expect(screen.queryByTestId('capture-surface')).toBeNull();
  });
});

describe('capture-similar screen', () => {
  it('lists only the products of the class slug that have a 3D model, and asks the server the same', async () => {
    mockParams.cls = 'table_lamp';
    const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByText('Lamp One')).toBeTruthy());
    expect(screen.getByText('Lamp Three')).toBeTruthy();
    expect(screen.queryByText(/no model/)).toBeNull();
    const asked = productCalls();
    expect(asked.every((q) => q.category === 'masa-lambasi' && q.has3d === true)).toBe(true);
  });
  it('leaves bundles out of the list (the editor refuses a product without a glb)', async () => {
    mockParams.cls = 'table_lamp';
    const saved = PRODUCTS['masa-lambasi'];
    PRODUCTS['masa-lambasi'] = [...saved!, { ...product('p-bundle', 'lamp-bundle', 'Lamp Bundle'), isBundle: true } as never];
    const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByText('Lamp One')).toBeTruthy());
    expect(screen.queryByText('Lamp Bundle')).toBeNull();
    PRODUCTS['masa-lambasi'] = saved!;
  });
  it('"Ekle" sets the class pick, announces it and goes back', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    mockParams.cls = 'table_lamp';
    const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-similar-add-lamp-three')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('capture-similar-add-lamp-three'));
    expect(useCaptureStore.getState().surfacePicks).toEqual({ table_lamp: { productId: 'p-lamp-3', name: 'Lamp Three' } });
    expect(router.back).toHaveBeenCalled();
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalled();
  });
  it('marks the current pick and replaces it on another Ekle', async () => {
    mockParams.cls = 'table_lamp';
    setSurfacePick('table_lamp', { productId: 'p-lamp-1', name: 'Lamp One' });
    const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-similar-add-lamp-one')).toBeTruthy());
    expect(screen.getByTestId('capture-similar-add-lamp-one').props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-similar-add-lamp-three'));
    expect(useCaptureStore.getState().surfacePicks.table_lamp!.productId).toBe('p-lamp-3');
  });
  it('goes back to the review for an unknown class, a class without a row or after discard', async () => {
    for (const cls of ['sofa', 'not_a_class', undefined]) {
      if (cls) mockParams.cls = cls; else delete mockParams.cls;
      const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
      expect(screen.getByTestId('redirect').props.children).toBe('/rooms/capture-review');
      await screen.unmount();
    }
    mockParams.cls = 'table_lamp';
    discardCapture();
    const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
    expect(screen.getByTestId('redirect')).toBeTruthy();
  });
  it('shows the breadcrumb and the type chips, and moving between them changes the listed category', async () => {
    mockParams.cls = 'table_lamp';
    PRODUCTS['calisma-lambasi'] = [{ ...product('p-desk', 'desk-lamp', 'Desk Lamp'), category: { id: 'c', slug: 'calisma-lambasi', name: 'Çalışma lambası' } } as never];
    const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-similar-crumb-masa-lambasi')).toBeTruthy());
    expect(screen.getByTestId('capture-similar-crumb-all')).toBeTruthy();
    expect(screen.getByTestId('capture-similar-crumb-aydinlatma')).toBeTruthy();
    expect(screen.getByTestId('capture-similar-crumb-masa-lambasi').props.accessibilityState.selected).toBe(true);
    // A leaf offers its siblings (not the empty one): the type can be switched at once.
    expect(screen.queryByTestId('capture-similar-category-avize')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-similar-category-calisma-lambasi'));
    await waitFor(() => expect(screen.getByText('Desk Lamp')).toBeTruthy());
    // A product of another category than the detected class is accepted, with its type.
    await fireEvent.press(screen.getByTestId('capture-similar-add-desk-lamp'));
    expect(useCaptureStore.getState().surfacePicks.table_lamp).toEqual({ productId: 'p-desk', name: 'Desk Lamp', category: 'Çalışma lambası' });
    await fireEvent.press(screen.getByTestId('capture-similar-crumb-all'));
    expect(screen.queryByTestId('capture-similar-crumb-aydinlatma')).toBeNull();
    expect(screen.getByTestId('capture-similar-category-mutfak')).toBeTruthy();
    await waitFor(() => expect(productCalls().some((q) => !q.category && q.has3d)).toBe(true));
    delete PRODUCTS['calisma-lambasi'];
  });
  it('searches inside the category and offers "search everywhere" when it finds nothing', async () => {
    mockParams.cls = 'table_lamp';
    (client.GET as jest.Mock).mockImplementation(async (path: string, opts: unknown) => {
      if (path === '/api/v1/categories') return { response: { ok: true }, data: CATEGORIES };
      const q = queryString(opts) as { category?: string; q?: string };
      const items = q.q && q.category ? [] : [product('p-lamp-1', 'lamp-one', q.q ? 'Found Anywhere' : 'Lamp One')];
      return { response: { ok: true }, data: { items, total: items.length, page: 1, pageSize: 24 } };
    });
    const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByText('Lamp One')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('capture-similar-search'), 'lotus');
    await waitFor(() => expect(screen.getByTestId('capture-similar-everywhere')).toBeTruthy());
    expect(productCalls().some((q) => q.q === 'lotus' && q.category === 'masa-lambasi')).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-similar-everywhere'));
    await waitFor(() => expect(screen.getByText('Found Anywhere')).toBeTruthy());
    expect(productCalls().some((q) => q.q === 'lotus' && !q.category)).toBe(true);
    // The field kept the text.
    expect(screen.getByTestId('capture-similar-search').props.value).toBe('lotus');
  });
  it('shows the picked type on the review row', async () => {
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-table_lamp')).toBeTruthy());
    await act(async () => { setSurfacePick('table_lamp', { productId: 'p-desk', name: 'Desk Lamp', category: 'Çalışma lambası' }); });
    expect(screen.getByTestId('capture-surface-pick-category-table_lamp').props.children).toBe('Tür: Çalışma lambası');
    expect(screen.getByTestId('capture-surface-text-table_lamp').props.accessibilityLabel).toContain('Çalışma lambası');
  });
  it('shows an empty state when the category has no model in it', async () => {
    mockParams.cls = 'table_lamp';
    PRODUCTS['masa-lambasi'] = [product('x', 'x', 'No model', false)];
    const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByText('Bu kategoride 3B modeli olan ürün yok.')).toBeTruthy());
  });
});

describe('where the items stood (rev 3)', () => {
  const obj = (rawCategory: string, x: number, z: number, width: number, depth: number) => ({
    id: `o-${rawCategory}`, category: `x.${rawCategory}`, rawCategory, source: 'ROOMPLAN' as const, width, depth, height: 0.8, position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false,
  });
  const at = (n: number, pos?: [number, number]) => ({ id: ID(n), score: 0.8, observations: 5, size: [0.4, 0.4] as [number, number], ...(pos ? { at: pos } : {}) });
  const setScene = async (rows: SurfaceSuggestion[]) => {
    await act(async () => {
      const state = useCaptureStore.getState();
      useCaptureStore.setState({
        input: { ...state.input!, capturedObjects: [obj('table', 2, 2, 1.2, 0.8), obj('sofa', 5, 2, 2, 0.9), obj('bed', 8, 2, 2, 1.6)] },
        meta: { ...state.meta!, surfaceSuggestions: rows }, surfaceFocus: null,
      });
    });
  };
  beforeEach(() => { PRODUCTS['masa-lambasi'] = [product('p-lamp-1', 'lamp-one', 'Lamp One')]; PRODUCTS.mikrodalga = [product('p-mw-1', 'mw-one', 'Microwave One')]; });
  const lamp = (items: ReturnType<typeof at>[], extra: Partial<SurfaceSuggestion> = {}) => lane('table_lamp', 'lighting.table_lamp', 1, { count: items.length, items, ...extra });
  it('lists each item with the nearest RoomPlan object, numbered', async () => {
    await setScene([lamp([at(1, [2.2, 2.1]), at(2, [5, 2.9]), at(3, [20, 20])])]);
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-table_lamp')).toBeTruthy());
    expect(screen.getByTestId('capture-surface-where-table_lamp-1').props.children).toBe('1. masanın üstünde');
    expect(screen.getByTestId('capture-surface-where-table_lamp-2').props.children).toBe('2. kanepenin yanında');
    expect(screen.getByTestId('capture-surface-where-table_lamp-3').props.children).toBe('3. odada, eşyalardan uzakta');
  });
  it('highlights the items on the plan when the row is tapped, and again hides them', async () => {
    await setScene([lamp([at(1, [2.2, 2.1]), at(2)])]);
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-show-table_lamp')).toBeTruthy());
    expect(screen.queryByText('Plan üzerinde işaretli')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-surface-text-table_lamp'));
    expect(useCaptureStore.getState().surfaceFocus).toBe('table_lamp');
    expect(screen.getByTestId('capture-surface-marked-table_lamp').props.children).toBe('Plan üzerinde işaretli');
    expect(screen.getByTestId('capture-surface-show-table_lamp').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    await fireEvent.press(screen.getByTestId('capture-surface-show-table_lamp'));
    expect(useCaptureStore.getState().surfaceFocus).toBeNull();
    expect(screen.queryByTestId('capture-surface-marked-table_lamp')).toBeNull();
    // Removing a focused row drops the highlight with it.
    await fireEvent.press(screen.getByTestId('capture-surface-show-table_lamp'));
    expect(useCaptureStore.getState().surfaceFocus).toBe('table_lamp');
    await act(async () => { dismissSurfaceRow('table_lamp'); });
    expect(useCaptureStore.getState().surfaceFocus).toBeNull();
  });
  it('says so when no item has a position, and keeps the class listed when it was only counted', async () => {
    await setScene([lamp([at(1), at(2)]), lane('microwave', 'appliances.microwave', 4, { count: 3, approx: true, items: [] })]);
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-microwave')).toBeTruthy());
    expect(screen.getByTestId('capture-surface-where-table_lamp-1').props.children).toBe('1. konumu bulunamadı');
    expect(screen.getByTestId('capture-surface-where-microwave-none').props.children).toBe('konumu bulunamadı');
    expect(screen.getByText('Mikrodalga fırın ≈3')).toBeTruthy();
    // Nothing to show on the plan: no button, and a tap on the text focuses nothing.
    expect(screen.queryByTestId('capture-surface-show-table_lamp')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-surface-text-table_lamp'));
    expect(useCaptureStore.getState().surfaceFocus).toBeNull();
  });
  it('shows why there is no photo only in dev builds, and nothing when a crop exists', async () => {
    await setScene([lamp([at(1, [2, 2])]), lane('microwave', 'appliances.microwave', 4, { count: 3, approx: true, items: [] })]);
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-microwave')).toBeTruthy());
    expect(screen.getByTestId('capture-surface-photo-reason-table_lamp').props.children).toBe('fotoğraf kapalı');
    expect(screen.getByTestId('capture-surface-photo-reason-microwave').props.children).toBe('sayım, fotoğraf yok');
    await screen.unmount();
    // OBJECT_PHOTOS granted but no crop found (yet): a different reason.
    const granted = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} photos />, { wrapper: wrapper() });
    await waitFor(() => expect(granted.getByTestId('capture-surface-photo-reason-table_lamp')).toBeTruthy());
    expect(granted.getByTestId('capture-surface-photo-reason-table_lamp').props.children).toBe('fotoğraf yok');
    await granted.unmount();
    const dev = (globalThis as { __DEV__?: boolean }).__DEV__;
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    try {
      const prod = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
      await waitFor(() => expect(prod.getByTestId('capture-surface-row-microwave')).toBeTruthy());
      expect(prod.queryByTestId('capture-surface-photo-reason-table_lamp')).toBeNull();
      expect(prod.queryByTestId('capture-surface-photo-reason-microwave')).toBeNull();
      await prod.unmount();
    } finally { (globalThis as { __DEV__?: boolean }).__DEV__ = dev; }
    (readSurfaceCrop as jest.Mock).mockResolvedValue('data:image/jpeg;base64,AAAA');
    const withCrop = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(withCrop.getByTestId('capture-surface-thumb-table_lamp')).toBeTruthy());
    expect(withCrop.queryByTestId('capture-surface-photo-reason-table_lamp')).toBeNull();
  });
  it('names the cushion carrier and keeps the class slug for the similar list', async () => {
    PRODUCTS.kirlent = [product('p-k-1', 'kirlent-one', 'Kirlent One')];
    await setScene([lane('cushion', 'textiles.cushion', 2, { count: 3, items: [at(1, [8, 2]), at(2, [5.2, 2]), at(3, [2, 2])] })]);
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-cushion')).toBeTruthy());
    expect(screen.getByTestId('capture-surface-where-cushion-1').props.children).toBe('1. yatakta');
    expect(screen.getByTestId('capture-surface-where-cushion-2').props.children).toBe('2. koltuk/kanepede');
    expect(screen.getByTestId('capture-surface-where-cushion-3').props.children).toBe('3. odada, eşyalardan uzakta'); // a table is not a cushion carrier
    await fireEvent.press(screen.getByTestId('capture-surface-find-cushion'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/rooms/capture-similar', params: { cls: 'cushion' } });
  });
  it('M9-1f B1: a cushion row is shown by its match slug (kirlent) with "Benzerini bul", and the card records the classes it shows', async () => {
    PRODUCTS.kirlent = [product('p-k-1', 'kirlent-one', 'Kirlent One')];
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-cushion')).toBeTruthy());
    expect(screen.getByTestId('capture-surface-find-cushion')).toBeTruthy();
    // decoration has no product and stays hidden; the shown list is what the detection summary may describe.
    await waitFor(() => expect(useCaptureStore.getState().surfaceShown).toEqual(['table_lamp', 'cushion', 'hob', 'microwave']));
    // Dismissing a shown row leaves the shown list as the card renders it (the summary also drops dismissed rows).
    await act(async () => { dismissSurfaceRow('hob'); });
    await waitFor(() => expect(useCaptureStore.getState().surfaceShown).toEqual(['table_lamp', 'cushion', 'microwave']));
  });
  it('M9-1f B1: a row hidden for a missing catalogue (0 products) is not in the shown list', async () => {
    const screen = await render(<SurfaceSuggestions ownerKey="owner" rawScanId="scan-1" disabled={false} />, { wrapper: wrapper() });
    await waitFor(() => expect(screen.getByTestId('capture-surface-row-hob')).toBeTruthy());
    expect(useCaptureStore.getState().surfaceShown).not.toContain('cushion');
    expect(useCaptureStore.getState().surfaceShown).not.toContain('decoration');
  });
  it('the similar list asks for kirlent for any cushion carrier (bed only, sofa only, mixed), never yastik, and kutu-sepet for a box', async () => {
    PRODUCTS.kirlent = [product('p-k-1', 'kirlent-one', 'Kirlent One')];
    PRODUCTS['kutu-sepet'] = [product('p-b-1', 'box-one', 'Box One')];
    const asked = () => productCalls().map((q) => q.category);
    for (const where of [[8, 2], [5, 2], [2, 2]] as const) {
      jest.clearAllMocks();
      await setScene([lane('cushion', 'textiles.cushion', 2, { count: 1, items: [at(1, [...where])] })]);
      mockParams.cls = 'cushion';
      const screen = await render(<CaptureSimilar />, { wrapper: wrapper() });
      await waitFor(() => expect(screen.getByTestId('capture-similar-add-kirlent-one')).toBeTruthy());
      expect(new Set(asked())).toEqual(new Set(['kirlent']));
      await screen.unmount();
    }
    jest.clearAllMocks();
    await setScene([lane('box', 'decor', 3, { count: 1, items: [at(1, [2, 2])] })]);
    mockParams.cls = 'box';
    const box = await render(<CaptureSimilar />, { wrapper: wrapper() });
    await waitFor(() => expect(box.getByTestId('capture-similar-add-box-one')).toBeTruthy());
    expect(new Set(asked())).toEqual(new Set(['kutu-sepet']));
  });
});

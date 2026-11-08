// @vitest-environment jsdom
import type * as BuiltinFinishes from '../builtinFinishes';
// Task 60-F: the ceiling under the "Duvar ve tavan" sheet, the baseboard in "Odayı özelleştir", and the surface
// pickers' memory (tab, search, group, scroll) with auto-loading pages.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import { api } from '../../api/client';
import type * as SurfaceTextures from '../three/surfaceTextures';
import i18n from '../../i18n';
import { catalogQueryKey, readCatalogScroll, readSurfaceNav, resetCatalogMemory } from '../catalogMemory';
import { type EditorProduct, type RoomView } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { CEILING_MATERIALS } from '../materials';
import { oak, surfaceRoom, surfaceScene } from '../surfaceProducts.fixtures';
import { RoomSheet, type RoomTab } from './StyleSheets';

// CV2-19 C: these tests drive the Kütüphane tab; the built-ins are shown with the master switch on.
vi.mock('../builtinFinishes', async (original) => ({ ...(await original<typeof BuiltinFinishes>()), SHOW_BUILTIN_FINISHES: true }));
vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: vi.fn(),
}));
vi.mock('../three/surfaceTextures', async (original) => ({
  ...(await original<typeof SurfaceTextures>()),
  cachedSurfacePreview: () => 'data:image/png;base64,',
  surfacePreviewUrl: () => 'data:image/png;base64,',
}));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop', isTouchFirst: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roomView: RoomView = {
  designCount: 1,
  id: 'room',
  name: 'Oda',
  source: 'CONFIGURATOR_RECT',
  area: 11.52,
  ceilingHeight: 2.5,
  updatedAt: '2026-11-03T00:00:00Z',
  document: surfaceRoom,
};

const product = (id: string): EditorProduct => ({
  ...oak,
  id,
  name: `Yüzey ${id}`,
  variants: [],
  surface: { ...oak.surface!, productId: id },
});
/** Surface listing: `total` cards `s-<page>-<i>`, 24 per page; the batch answers with matching products. */
let total = 24;
/** Ids whose batch request is held until `release()`. */
let holdBatch: ((ids: string[]) => boolean) | null = null;
/** Ids served as no longer available (they are not rendered). */
let soldOut = new Set<string>();
/** Batches that fail (until cleared). */
let failBatch: ((ids: string[]) => boolean) | null = null;
/** Listing id prefix (a background refetch can return other ids). */
let prefix = 's';
let held: (() => void)[] = [];
const release = () => {
  for (const done of held.splice(0)) done();
};
function serve() {
  vi.mocked(api).mockImplementation((async (path: string) => {
    if (path.startsWith('/products/batch')) {
      const ids = decodeURIComponent(path.split('ids=')[1]!).split(',');
      if (holdBatch?.(ids)) await new Promise<void>((done) => held.push(done));
      if (failBatch?.(ids)) throw new Error('batch failed');
      return ids.map((id) => ({ ...product(id), available: !soldOut.has(id) }));
    }
    if (path.startsWith('/products?')) {
      const params = new URLSearchParams(path.split('?')[1]);
      const page = Number(params.get('page') ?? 1);
      const count = Math.max(0, Math.min(24, total - (page - 1) * 24));
      return {
        items: Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${page}-${i}` })),
        page,
        pageSize: 24,
        total,
      };
    }
    if (path.startsWith('/rooms/')) return roomView;
    throw new Error(`unexpected ${path}`);
  }) as typeof api);
}
const pagesRequested = () =>
  vi
    .mocked(api)
    .mock.calls.filter(([path]) => String(path).startsWith('/products?'))
    .map(([path]) => Number(new URLSearchParams(String(path).split('?')[1]).get('page')));

// Geometry (as in CatalogSheet.memory.test): the scroll box's top is at 100 px; card i sits at 100 + 50·i − scrollTop.
const scrollTops = new WeakMap<Element, number>();
let observers: { callback: IntersectionObserverCallback; target: Element | null; live: boolean }[] = [];
let root: Root;
let editor: HTMLDivElement;
let client: QueryClient;

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  resetCatalogMemory();
  total = 24;
  holdBatch = null;
  held = [];
  soldOut = new Set();
  failBatch = null;
  prefix = 's';
  observers = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      entry: (typeof observers)[number];
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback, target: null, live: true };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.target = target;
      }
      disconnect() {
        this.entry.live = false;
      }
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width: 768px'),
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      return scrollTops.get(this) ?? 0;
    },
    set(this: HTMLElement, value: number) {
      scrollTops.set(this, Math.max(0, value));
    },
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = this.closest('[data-sheet-content]')?.parentElement;
    const cards = box ? [...box.querySelectorAll('[data-product-id]')] : [];
    const index = cards.indexOf(this);
    const top = index < 0 ? 100 : 100 + 50 * index - (box ? box.scrollTop : 0);
    return { top, bottom: top + 40, left: 0, right: 0, width: 0, height: 40, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'room',
    name: 'd',
    version: 1,
    room: surfaceRoom,
    scene: { ...surfaceScene(), ceiling: { key: CEILING_MATERIALS[0]!.key } },
    products: [],
  });
  vi.mocked(api).mockReset();
  serve();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  editor = document.createElement('div');
  editor.dataset.testid = 'editor';
  document.body.appendChild(editor);
  root = createRoot(editor);
});
afterEach(() => {
  act(() => root.unmount());
  editor.remove();
  client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await new Promise((done) => setTimeout(done, 0));
  });
let session = 0;
/** Renders the open sheet on another tool without remounting `RoomSheet` (a menu switch). */
async function switchTool(tab: RoomTab) {
  act(() => useEditorStore.getState().openSheet(tab));
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <RoomSheet key={session} tab={tab} onClose={() => {}} />
      </QueryClientProvider>,
    ),
  );
  await flush();
}
async function mount(tab: RoomTab) {
  session += 1;
  const key = session;
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <RoomSheet key={key} tab={tab} onClose={() => {}} />
      </QueryClientProvider>,
    ),
  );
  await flush();
}
const buttons = () => [...editor.querySelectorAll('button')];
function button(text: string) {
  const found = buttons().find((b) => b.textContent?.trim() === text);
  expect(found, text).toBeDefined();
  return found!;
}
async function click(text: string) {
  act(() => button(text).click());
  await flush();
}
const chips = () =>
  [...editor.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
    .filter((b) => b.className.includes('rounded-full') && b.className.includes('h-9'))
    .map((b) => b.textContent);
const selectedTab = () => editor.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
const scrollBox = () => editor.querySelector('[data-sheet-content]')!.parentElement!;
const cardIds = () => [...editor.querySelectorAll<HTMLElement>('[data-product-id]')].map((el) => el.dataset.productId);
function scrollTo(top: number) {
  act(() => {
    scrollBox().scrollTop = top;
    scrollBox().dispatchEvent(new Event('scroll'));
  });
}
async function intersectSentinel() {
  const live = observers.filter((o) => o.live && o.target?.getAttribute('data-testid') === 'catalog-load-sentinel');
  expect(live.length).toBeGreaterThan(0);
  act(() => {
    for (const o of live)
      o.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
  });
  await flush();
}
function typeSearch(value: string) {
  const input = editor.querySelector<HTMLInputElement>('input[type="search"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Duvar ve tavan (F2)', () => {
  it('has the Tavan chip after the room walls; it shows the ceiling picker and writes only the ceiling', async () => {
    useEditorStore.getState().openSheet('wall');
    await mount('wall');
    expect(editor.querySelector('h2')?.textContent).toBe('Duvar ve tavan');
    expect(chips().slice(0, 6)).toEqual(['Tüm duvarlar', 'Duvar 1', 'Duvar 2', 'Duvar 3', 'Duvar 4', 'Tavan']);
    // No baseboard here any more (F3).
    expect(editor.querySelector('[role="switch"]')).toBeNull();
    const walls = useEditorStore.getState().scene!.walls;
    const defaultWall = useEditorStore.getState().scene!.defaultWall;
    await click('Tavan');
    expect(useEditorStore.getState().wallTarget).toBe('ceiling');
    // The legacy ceiling swatch is shown and pressed; a wall-library pick goes to the ceiling only.
    expect(button('Sıcak beyaz').getAttribute('aria-pressed')).toBe('true');
    const paint = editor.querySelectorAll<HTMLButtonElement>('.grid > button[aria-pressed="false"]')[0]!;
    act(() => paint.click());
    const scene = useEditorStore.getState().scene!;
    expect(scene.ceiling?.key).not.toBe(CEILING_MATERIALS[0]!.key);
    expect(scene.walls).toEqual(walls);
    expect(scene.defaultWall).toEqual(defaultWall);
    // Back on Duvar 2 a pick paints that wall, not the ceiling.
    const ceiling = scene.ceiling;
    await click('Duvar 2');
    const swatch = editor.querySelectorAll<HTMLButtonElement>('.grid > button[aria-pressed="false"]')[0]!;
    act(() => swatch.click());
    expect(useEditorStore.getState().scene!.ceiling).toEqual(ceiling);
    expect(useEditorStore.getState().scene!.walls.map((w) => w.wallIndex)).toEqual([1]);
  });

  it('a catalogue pick under Tavan sets a ceiling product', async () => {
    useEditorStore.getState().openSheet('wall', { target: { kind: 'ceiling' } });
    await mount('wall');
    expect(editor.querySelector('button[aria-pressed="true"].h-9')?.textContent).toBe('Tavan');
    await click('Katalog');
    expect(pagesRequested()).toEqual([1]);
    expect(vi.mocked(api).mock.calls.some(([path]) => String(path).includes('surfaceTarget=CEILING'))).toBe(true);
    act(() => buttons().find((b) => b.textContent?.includes('Yüzey s-1-0'))!.click());
    expect(useEditorStore.getState().scene!.ceiling?.productId).toBe('s-1-0');
  });
});

describe('Odayı özelleştir (F3)', () => {
  it('shows the baseboard as its own live section below "Ölçüleri kaydet", also without a room id', async () => {
    client.setQueryData(['room', 'room'], roomView);
    useEditorStore.getState().openSheet('room');
    await mount('room');
    expect(editor.querySelector('h2')?.textContent).toBe('Odayı özelleştir');
    const save = button('Ölçüleri kaydet');
    const section = editor.querySelector('[data-testid="baseboard-section"]')!;
    expect(save.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.textContent).toContain('Süpürgelik değişiklikleri hemen uygulanır.');

    // S3: the baseboard commits to the scene (undo) without touching the dimensions draft or the room API.
    const width = editor.querySelector<HTMLInputElement>('input[type="number"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(width, '350');
      width.dispatchEvent(new Event('input', { bubbles: true }));
    });
    vi.mocked(api).mockClear();
    const past = useEditorStore.getState().past.length;
    act(() => section.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    await flush();
    expect(useEditorStore.getState().scene!.baseboard).toBeTruthy();
    expect(useEditorStore.getState().past.length).toBe(past + 1);
    expect(api).not.toHaveBeenCalled();
    expect(editor.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe('350');
    // A pointer colour pick drops the phone sheet to small, which does not unmount: the draft survives.
    const colour = section.querySelectorAll<HTMLButtonElement>('.grid > button')[1]!;
    act(() => colour.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
    expect(editor.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe('350');
    act(() => useEditorStore.getState().undo());
    expect(useEditorStore.getState().past.length).toBe(past + 1);

    // Saving the dimensions goes to the room only: the undo history is unchanged.
    const before = useEditorStore.getState().past.length;
    act(() => button('Ölçüleri kaydet').click());
    await flush();
    expect(vi.mocked(api).mock.calls.some(([path, options]) => path === '/rooms/room' && options?.method === 'PATCH')).toBe(true);
    expect(useEditorStore.getState().past.length).toBe(before);

    // Without a room id the dimensions render nothing, the baseboard still shows.
    useEditorStore.setState({ roomId: null });
    await mount('room');
    expect(editor.querySelector('[data-testid="baseboard-section"]')).not.toBeNull();
  });
});

describe('surface memory (F4)', () => {
  it('remembers tab, search and group per surface type, WALL and CEILING independently', async () => {
    useEditorStore.getState().openSheet('wall');
    await mount('wall');
    await click('Katalog');
    typeSearch('meşe');
    await flush();
    await click('Tavan');
    // The ceiling has its own memory: it opens on the library; its group chip is kept.
    expect(selectedTab()).toBe('Kütüphane');
    await click('Boya');
    // 61-G: the Tavan chip selected the ceiling, so a reopen would land on Tavan (60-F N3); let go of it first.
    expect(useEditorStore.getState().selectedShell).toEqual({ kind: 'ceiling' });
    act(() => {
      useEditorStore.getState().select(null);
      useEditorStore.getState().openSheet('wall');
    });
    await mount('wall');
    expect(useEditorStore.getState().wallTarget).toBe('all');
    expect(selectedTab()).toBe('Katalog');
    expect(editor.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('meşe');
    await click('Tavan');
    expect(selectedTab()).toBe('Kütüphane');
    expect(button('Boya').getAttribute('aria-pressed')).toBe('true');
    expect(readSurfaceNav('WALL')).toMatchObject({ segment: 'catalog', q: 'meşe' });
    expect(readSurfaceNav('CEILING')).toMatchObject({ group: 'paint' });
    // The floor is separate too.
    await mount('floor');
    expect(selectedTab()).toBe('Kütüphane');
  });

  it('keeps the shown cards while the next page and its products load, then restores the scroll on reopen (B2, F4c)', async () => {
    total = 60;
    useEditorStore.getState().openSheet('floor');
    await mount('floor');
    await click('Katalog');
    expect(cardIds()).toHaveLength(24);
    holdBatch = (ids) => ids[0] === 's-2-0';
    await intersectSentinel();
    expect(pagesRequested()).toEqual([1, 2]);
    // The page-2 products are still loading: page 1 stays on screen and nothing else auto-loads.
    expect(cardIds()).toHaveLength(24);
    expect(observers.filter((o) => o.live && o.target)).toHaveLength(0);
    act(() => release());
    await flush();
    expect(cardIds()).toHaveLength(48);
    expect(editor.querySelector('.sr-only[role="status"]')?.textContent).toBe('24 ürün daha yüklendi');
    holdBatch = null;
    scrollTo(1520); // card 30 is the first visible one, 20 px above the box top
    const key = catalogQueryKey({ surface: 'FLOOR', kind: 'SURFACE', surfaceTarget: 'FLOOR', q: undefined, pageSize: 24 });
    expect(readCatalogScroll(key)).toEqual({ anchorId: 's-2-6', offset: -20, scrollTop: 1520, pages: 2 });
    // A pick keeps the list (the sheet only drops to small); a reopen restores the tab, pages and position.
    await mount('floor');
    expect(selectedTab()).toBe('Katalog');
    expect(cardIds()).toHaveLength(48);
    expect(scrollBox().scrollTop).toBe(1520);
    expect(pagesRequested().filter((p) => p === 3)).toEqual([]);
  });

  it('restores the library scroll on reopen but not on a chip switch inside an open sheet', async () => {
    useEditorStore.getState().openSheet('wall');
    await mount('wall');
    scrollTo(300);
    await mount('wall');
    expect(scrollBox().scrollTop).toBe(300);
    // Inside the open sheet, Tavan keeps the place (the chip just tapped stays in view).
    scrollTo(40);
    await click('Tavan');
    expect(scrollBox().scrollTop).toBe(40);
  });
});

describe('60-F review fixes', () => {
  it('a tool switch inside the open sheet starts at the top and restores that tool\'s own scroll', async () => {
    useEditorStore.getState().openSheet('floor');
    await mount('floor');
    scrollTo(300);
    await switchTool('wall');
    expect(scrollBox().scrollTop).toBe(0);
    scrollTo(120);
    await switchTool('floor');
    expect(scrollBox().scrollTop).toBe(300);
    // A chip switch inside one tool keeps the place.
    await switchTool('wall');
    expect(scrollBox().scrollTop).toBe(120);
    scrollTo(60);
    await click('Tavan');
    expect(scrollBox().scrollTop).toBe(60);
  });

  it('counts and announces rendered cards only, and focuses the first new one after the button', async () => {
    total = 48;
    soldOut = new Set(['s-2-0', 's-2-1', 's-2-2']);
    useEditorStore.getState().openSheet('floor');
    await mount('floor');
    await click('Katalog');
    expect(cardIds()).toHaveLength(24);
    vi.stubGlobal('IntersectionObserver', undefined);
    await mount('floor');
    act(() => button('Daha fazla göster').click());
    await flush();
    expect(cardIds()).toHaveLength(45);
    expect(editor.querySelector('.sr-only[role="status"]')?.textContent).toBe('21 ürün daha yüklendi');
    expect(document.activeElement?.closest<HTMLElement>('[data-product-id]')?.dataset.productId).toBe('s-2-3');
  });

  it('a failed page batch shows the error, stops, and "Tekrar dene" refetches only that batch', async () => {
    total = 72;
    failBatch = (ids) => ids[0] === 's-2-0';
    useEditorStore.getState().openSheet('floor');
    await mount('floor');
    await click('Katalog');
    await intersectSentinel();
    expect(cardIds()).toHaveLength(24);
    expect(editor.textContent).toContain('Diğer ürünler yüklenemedi.');
    // No auto-load while it failed.
    expect(observers.filter((o) => o.live && o.target)).toHaveLength(0);
    failBatch = null;
    const listings = pagesRequested().length;
    act(() => button('Tekrar dene').click());
    await flush();
    expect(cardIds()).toHaveLength(48);
    expect(pagesRequested()).toHaveLength(listings);
    expect(editor.textContent).not.toContain('Diğer ürünler yüklenemedi.');
  });

  it('a background listing refetch with other ids keeps the cards until their products arrive', async () => {
    useEditorStore.getState().openSheet('floor');
    await mount('floor');
    await click('Katalog');
    expect(cardIds()).toHaveLength(24);
    prefix = 'n';
    holdBatch = (ids) => ids[0] === 'n-1-0';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['products', 'infinite'] });
    });
    await flush();
    expect(cardIds()).toHaveLength(24);
    expect(cardIds()[0]).toBe('s-1-0');
    act(() => release());
    await flush();
    expect(cardIds()[0]).toBe('n-1-0');
  });

  it('names an applied catalogue product when the picker opens on Kütüphane', async () => {
    act(() => {
      useEditorStore.getState().addProducts([product('s-1-4')]);
      useEditorStore.getState().setCeiling({ key: CEILING_MATERIALS[0]!.key, productId: 's-1-4' });
      useEditorStore.getState().openSheet('wall', { target: { kind: 'ceiling' } });
    });
    await mount('wall');
    expect(selectedTab()).toBe('Katalog');
    await click('Kütüphane');
    await mount('wall');
    expect(selectedTab()).toBe('Kütüphane');
    expect(editor.querySelector('[data-testid="surface-current-product"]')?.textContent).toBe('Uygulanan ürün: Yüzey s-1-4');
  });

  it('the baseboard has no separator when the dimensions render nothing', async () => {
    useEditorStore.setState({ roomId: null });
    useEditorStore.getState().openSheet('room');
    await mount('room');
    expect(editor.querySelector('[data-testid="baseboard-section"]')!.className).not.toContain('border-t');
  });
});

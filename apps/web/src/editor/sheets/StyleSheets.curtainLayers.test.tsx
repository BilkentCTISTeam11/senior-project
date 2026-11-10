// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CurtainRail, type PlacedItem, RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { curtainOnRail, railHeight, wallsOf } from '@keyif/scene-engine';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { product } from '../recessTestKit';
import { CurtainLayerChips } from '../three/CurtainLayerChips';
import { RoomSheet } from './StyleSheets';

/**
 * CV2-21c §5.1/5.2: the "Katmanlar" block of the rail card and the layer chips of the selection toolbar: hidden with the flag off, the
 * count chips, one row per layer (front first) with Perde ekle / Değiştir / Kaldır / Öne al / Arkaya al, the shrink confirm, the legacy
 * stack notice with "Katmanlara ayır". The card is checked at a 375 px layout width (the rows are a vertical list of 44 px targets).
 */
vi.mock('../../api/client', () => ({ api: vi.fn(), isApiError: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.7, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  openings: [{ id: 'o1', wallIndex: 0, type: 'WINDOW', offset: 1.4, width: 1.2, height: 1.2, sillHeight: 0.9 }],
});
const curtain = (id: string, name: string, depth = 0.1) => product(id, { anchorType: 'WALL', categorySlug: 'perde', name, width: 1.4, depth, height: 2.2 });
const TUL = curtain('tul', 'Kruşe tül');
const FON = curtain('fon', 'Kadife fon', 0.13);
const wall = wallsOf(room.floorPolygon)[0]!;
const baseRail: CurtainRail = { id: 'r1', wallIndex: 0, offset: 1.25, length: 1.5, height: 2.45, mount: 'WALL' };
const hang = (rail: CurtainRail, id: string, productId: string, layer: number, along = 2.0): PlacedItem => {
  const h = curtainOnRail(rail, wall, along, 2.2, railHeight(rail, room), 1.4, layer);
  return { id, productId, variantId: null, assetVersion: 1, position: { x: h.x, y: h.y, z: h.z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' };
};

let root: Root;
let container: HTMLDivElement;
const store = () => useEditorStore.getState();
async function mount(opts: { enabled: boolean; layers?: CurtainRail['layers']; items?: (rail: CurtainRail) => PlacedItem[] }) {
  const rail = { ...baseRail, ...(opts.layers ? { layers: opts.layers } : {}) };
  const scene = { ...emptyScene('r'), curtainRails: [rail], items: opts.items?.(rail) ?? [] };
  store().load({ designId: 'd', roomId: 'r', name: 'd', version: 1, room, scene, products: [TUL, FON], curtainLayersEnabled: opts.enabled });
  container = document.createElement('div');
  container.style.width = '375px';
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RoomSheet tab="openings" onClose={() => {}} />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((done) => setTimeout(done, 25)); });
}
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(api).mockReset().mockImplementation(async (path: string) =>
    path.startsWith('/products/batch') ? [] : { items: [], page: 1, pageSize: 40, total: 0 },
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const block = () => container.querySelector('[data-testid="curtain-layer-controls"]');
const text = () => block()?.textContent ?? '';
const press = async (el: Element | null | undefined) => {
  if (!el) throw new Error('missing element');
  await act(async () => (el as HTMLElement).click());
};
const button = (label: string, within: ParentNode = container) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label || b.getAttribute('aria-label')?.startsWith(`${label} ·`));
const rows = () => [...container.querySelectorAll('[data-testid="curtain-layer-rows"] > li')];

describe('rail card "Katmanlar" block', () => {
  it('flag off: the card shows no layer control, whatever the rail holds', async () => {
    await mount({ enabled: false, layers: [{}, {}] });
    expect(container.querySelector('[data-testid="curtain-rail-controls"]')).not.toBeNull();
    expect(block()).toBeNull();
    expect(container.textContent).not.toContain('Katman');
  });

  it('flag on, legacy rail: the count chips with Tek active, no rows; Çift writes explicit layers', async () => {
    await mount({ enabled: true });
    expect(text()).toContain('Katman sayısı');
    expect(text()).toContain('Tek');
    expect(rows()).toHaveLength(0);
    await press(button('Çift'));
    expect(store().scene!.curtainRails![0]!.layers).toEqual([{}, {}]);
    expect(rows()).toHaveLength(2);
  });

  it('rows are front first with the curtain name or "Boş"; the labels follow the layer count', async () => {
    await mount({ enabled: true, layers: [{ itemId: 'a' }, {}, { itemId: 'c' }], items: (r) => [hang(r, 'a', 'tul', 0), hang(r, 'c', 'fon', 2)] });
    expect(rows().map((r) => r.getAttribute('data-layer'))).toEqual(['2', '1', '0']);
    expect(rows()[0]!.textContent).toContain('Ön katman (odaya yakın)');
    expect(rows()[0]!.textContent).toContain('Kadife fon');
    expect(rows()[1]!.textContent).toContain('Orta katman');
    expect(rows()[1]!.textContent).toContain('Boş');
    expect(rows()[2]!.textContent).toContain('Arka katman (pencereye yakın)');
    expect(rows()[2]!.textContent).toContain('Kruşe tül');
    // Filled rows offer Değiştir / Kaldır, an empty one Perde ekle.
    expect(rows()[0]!.textContent).toContain('Değiştir');
    expect(rows()[0]!.textContent).toContain('Kaldır');
    expect(rows()[1]!.textContent).toContain('Perde ekle');
    expect(rows()[1]!.textContent).not.toContain('Kaldır');
    // Every target is 44 px (min-h-11 / size-11) and the actions never wrap under the name column.
    for (const el of container.querySelectorAll('[data-testid="curtain-layer-rows"] button')) expect(el.className).toMatch(/min-h-11|size-11/);
  });

  it('2 layers are labelled Ön / Arka', async () => {
    await mount({ enabled: true, layers: [{}, {}] });
    expect(rows()[0]!.textContent).toContain('Ön');
    expect(rows()[1]!.textContent).toContain('Arka');
  });

  it('Perde ekle opens the perde picker scoped to that layer; Öne al / Arkaya al swap; Kaldır deletes the curtain and clears the slot', async () => {
    await mount({ enabled: true, layers: [{ itemId: 'a' }, {}], items: (r) => [hang(r, 'a', 'tul', 0)] });
    // The front row (layer 1) is empty.
    await press(rows()[0]!.querySelector('button'));
    expect(store().sheet).toBe('catalog');
    expect(store().layerTarget).toMatchObject({ railId: 'r1', layer: 1 });
    await act(async () => store().openSheet('openings'));
    await press(button('Öne al'));
    expect(store().scene!.curtainRails![0]!.layers).toEqual([{}, { itemId: 'a' }]);
    await press(button('Arkaya al'));
    expect(store().scene!.curtainRails![0]!.layers).toEqual([{ itemId: 'a' }, {}]);
    await press(button('Kaldır', container.querySelector('[data-testid="curtain-layer-rows"]')!));
    expect(store().scene!.items).toHaveLength(0);
    expect(store().scene!.curtainRails![0]!.layers).toEqual([{}, {}]);
  });

  it('shrinking over a curtain asks first, then deletes it in one step', async () => {
    await mount({ enabled: true, layers: [{ itemId: 'a' }, { itemId: 'b' }], items: (r) => [hang(r, 'a', 'tul', 0), hang(r, 'b', 'fon', 1)] });
    await press(button('Tek'));
    expect(container.querySelector('[data-testid="curtain-layer-confirm"]')!.textContent).toContain('Kaldırılan katmandaki perde de silinecek.');
    expect(store().scene!.items).toHaveLength(2);
    await press([...container.querySelectorAll('[data-testid="curtain-layer-confirm"] button')].find((b) => b.textContent === 'Perdeleri kaldır'));
    expect(store().scene!.items.map((i) => i.id)).toEqual(['a']);
    expect(store().scene!.curtainRails![0]!.layers).toEqual([{ itemId: 'a' }]);
    expect(container.querySelector('[data-testid="curtain-layer-confirm"]')).toBeNull();
  });

  it('the shrink confirm is an alert with the focus on its danger button, returns focus to the count chip on cancel, and goes away when the layers change', async () => {
    await mount({ enabled: true, layers: [{ itemId: 'a' }, { itemId: 'b' }], items: (r) => [hang(r, 'a', 'tul', 0), hang(r, 'b', 'fon', 1)] });
    await press(button('Tek'));
    const alert = container.querySelector('[data-testid="curtain-layer-confirm"]')!;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(document.activeElement?.textContent).toBe('Perdeleri kaldır');
    await press(button('Vazgeç', alert));
    expect(container.querySelector('[data-testid="curtain-layer-confirm"]')).toBeNull();
    await act(async () => { await Promise.resolve(); });
    expect(document.activeElement?.getAttribute('data-count-chip')).toBe('1');
    // Shown again, then the layers change underneath it (an undo or another edit): the stale confirm is dropped.
    await press(button('Tek'));
    expect(container.querySelector('[data-testid="curtain-layer-confirm"]')).not.toBeNull();
    await act(async () => store().swapCurtainLayers('r1', 0, 1));
    expect(container.querySelector('[data-testid="curtain-layer-confirm"]')).toBeNull();
  });

  it('a single layer is labelled neutrally (Katman), and the move buttons name their layer and curtain', async () => {
    await mount({ enabled: true, layers: [{ itemId: 'a' }], items: (r) => [hang(r, 'a', 'tul', 0)] });
    expect(rows()[0]!.textContent).toContain('Katman');
    expect(rows()[0]!.textContent).not.toContain('Arka katman');
    act(() => root.unmount());
    container.remove();
    await mount({ enabled: true, layers: [{ itemId: 'a' }, {}], items: (r) => [hang(r, 'a', 'tul', 0)] });
    const labels = [...container.querySelectorAll('[data-testid="curtain-layer-rows"] button[aria-label]')].map((b) => b.getAttribute('aria-label'));
    expect(labels).toContain('Öne al · Arka: Kruşe tül');
  });

  it('a legacy stack shows the notice and "Katmanlara ayır"; a rail with no stack shows neither', async () => {
    await mount({ enabled: true, items: (r) => [hang(r, 'a', 'tul', 0, 1.9), hang(r, 'b', 'fon', 0, 2.1)] });
    expect(container.querySelector('[data-testid="curtain-layer-legacy"]')!.textContent).toContain('Bu kornişte üst üste 2 perde var.');
    await press(button('Katmanlara ayır'));
    expect(store().scene!.curtainRails![0]!.layers).toEqual([{ itemId: 'a' }, { itemId: 'b' }]);
    expect(container.querySelector('[data-testid="curtain-layer-legacy"]')).toBeNull();
    act(() => root.unmount());
    container.remove();
    await mount({ enabled: true, items: (r) => [hang(r, 'a', 'tul', 0)] });
    expect(container.querySelector('[data-testid="curtain-layer-legacy"]')).toBeNull();
  });

  it('each live layer row has Kapalı / Açık chips (the state readable); Açık opens that layer, Kapalı closes it; an empty row and a single layer have none', async () => {
    await mount({ enabled: true, layers: [{ itemId: 'a' }, {}, { itemId: 'c' }], items: (r) => [hang(r, 'a', 'tul', 0), hang(r, 'c', 'fon', 2)] });
    const chipsOf = (layer: number) => [...container.querySelectorAll(`[data-testid="curtain-layer-rows"] li[data-layer="${layer}"] [data-open-chip]`)] as HTMLElement[];
    expect(chipsOf(1)).toHaveLength(0);
    expect(chipsOf(2).map((c) => c.textContent)).toEqual(['Kapalı', 'Açık']);
    expect(chipsOf(2).map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    await press(chipsOf(2)[1]);
    expect(store().scene!.curtainRails![0]!.layers![2]!.open).toBe(1);
    expect(chipsOf(2).map((c) => c.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    await press(chipsOf(2)[0]);
    expect('open' in store().scene!.curtainRails![0]!.layers![2]!).toBe(false);
    act(() => root.unmount());
    container.remove();
    await mount({ enabled: true, layers: [{ itemId: 'a' }], items: (r) => [hang(r, 'a', 'tul', 0)] });
    expect(container.querySelectorAll('[data-open-chip]')).toHaveLength(0);
  });

  it('the stack-back hint shows for a drape on a rail no longer than the window plus 0.30 m', async () => {
    await mount({ enabled: true, layers: [{}, { itemId: 'b' }], items: (r) => [hang(r, 'b', 'fon', 1)] });
    expect(text()).toContain('20–25 cm uzun');
  });
});

describe('selection toolbar layer chips', () => {
  async function mountChips(enabled: boolean, selected: string) {
    const rail: CurtainRail = { ...baseRail, layers: [{ itemId: 'a' }, {}, { itemId: 'c' }] };
    const scene = { ...emptyScene('r'), curtainRails: [rail], items: [hang(rail, 'a', 'tul', 0), hang(rail, 'c', 'fon', 2)] };
    store().load({ designId: 'd', roomId: 'r', name: 'd', version: 1, room, scene, products: [TUL, FON], curtainLayersEnabled: enabled });
    store().select(selected);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<CurtainLayerChips item={scene.items.find((i) => i.id === selected)!} />));
  }
  const chips = () => [...container.querySelectorAll('[data-testid="curtain-layer-chips"] button')];

  it('Arka · Orta · Ön with the selection pressed; tapping a filled chip selects that curtain; the empty one opens the scoped picker', async () => {
    await mountChips(true, 'a');
    expect(chips().map((c) => c.textContent)).toEqual(['Arka', '+ Orta', 'Ön']);
    expect(chips().map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', null, 'false']);
    await press(chips()[2]);
    expect(store().selectedId).toBe('c');
    await press(chips()[1]);
    expect(store().sheet).toBe('catalog');
    expect(store().layerTarget).toMatchObject({ railId: 'r1', layer: 1 });
  });

  it('Öne al / Arkaya al move the curtain one layer; the back one has no Arkaya al and the front one no Öne al', async () => {
    await mountChips(true, 'a');
    expect(button('Arkaya al')).toBeUndefined();
    await press(button('Öne al'));
    expect(store().scene!.curtainRails![0]!.layers).toEqual([{}, { itemId: 'a' }, { itemId: 'c' }]);
    act(() => root.unmount());
    container.remove();
    await mountChips(true, 'c');
    expect(button('Öne al')).toBeUndefined();
  });

  it('the toolbar has an Açık / Kapalı toggle for the selected curtain (pressed = open)', async () => {
    await mountChips(true, 'a');
    const toggle = () => button('Perdeyi aç / kapat')!;
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    await press(toggle());
    expect(store().scene!.curtainRails![0]!.layers![0]!.open).toBe(1);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    await press(toggle());
    expect('open' in store().scene!.curtainRails![0]!.layers![0]!).toBe(false);
  });

  it('flag off: nothing renders', async () => {
    await mountChips(false, 'a');
    expect(container.textContent).toBe('');
  });
});

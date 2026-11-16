// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as EditorApi from './editor.api';
import { testI18n } from '../test-i18n';
import { editorKeydown } from './editorShortcuts';
import { useEditorStore } from './editor.store';
import { loadGroup, compOf, guestOn, sceneItem, storedGroup, entryOf, SYSTEM_ID } from './modularStore.fixtures';
import { state } from './recessTestKit';
import { ModularSheet } from './sheets/ModularSheet';
import { SurfacePlacementUI } from './SurfacePlacementUI';
import { CatalogSheet } from './sheets/CatalogSheet';
import { VariantSheet } from './sheets/StyleSheets';
import { SelectedItemToolbar } from './three/PlacedItemMesh';

/** MOD-3b §3.2 UI: the group toolbar, the two-choice delete, the member finish picker and the catalogue tap (MOD-4). */
vi.mock('@react-three/drei', () => ({ Edges: () => null, Html: () => null, useGLTF: vi.fn() }));
vi.mock('@react-three/fiber', () => ({ useFrame: vi.fn(), useThree: vi.fn() }));
const api = vi.hoisted(() => ({
  byProduct: vi.fn(),
  bySlug: vi.fn(),
  fetchBatch: vi.fn(),
  modular: null as { systemId: string; slug: string; name: string; series?: unknown } | null,
  /** MOD-8: the options of every catalogue hook call. */
  listOptions: vi.fn(),
}));
vi.mock('../configurator/modular.api', () => ({ fetchModularByProduct: api.byProduct, fetchModularBySlug: api.bySlug }));
vi.mock('../catalog/catalog.api', () => ({ useInfiniteProducts: (_query: unknown, options?: unknown) => (api.listOptions(options), { data: { pages: [{ items: [{ id: 'p1', name: 'P1', price: 1, currency: 'TRY', width: 1, depth: 1, height: 1, has3d: true, bundleItemCount: 0, vendor: { companyName: 'V' }, anchorType: 'FLOOR', modular: api.modular }], nextCursor: null }] }, isLoading: false, hasNextPage: false, fetchNextPage: vi.fn() }), formatPrice: () => '1 TRY' }));
vi.mock('../catalog/categories.api', () => ({ useCategoryTree: () => ({ data: [] }) }));
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: null } } } }) }));
vi.mock('./editor.api', async (importOriginal) => ({ ...(await importOriginal<typeof EditorApi>()), fetchProductsBatch: api.fetchBatch }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= FakeResizeObserver;

let root: Root;
let host: HTMLDivElement;
let stored: ReturnType<typeof storedGroup>;

async function render(node: React.ReactNode) {
  const i18n = await testI18n('tr');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>{node}</I18nextProvider>
      </QueryClientProvider>,
    );
  });
}
const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === name || b.textContent === name) ?? null;
const labels = () => [...host.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].map((b) => b.getAttribute('aria-label'));
const click = (el: Element | null) => {
  if (!el) throw new Error('element not found');
  act(() => (el as HTMLElement).click());
};

beforeEach(() => {
  api.byProduct.mockReset();
  api.bySlug.mockReset();
  api.modular = null;
  api.listOptions.mockReset();
  api.fetchBatch.mockReset().mockResolvedValue([]);
  stored = storedGroup();
  loadGroup(stored.scene);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('group toolbar', () => {
  it('shows Yeniden yapılandır, Döndür ±15°, Çevir 180°, finish, Dağıt and Kaldır for a member, all 44 px, with the nudge in its tooltip', async () => {
    state().select('m1');
    await render(<SelectedItemToolbar />);
    expect(labels()).toEqual([
      'Araç çubuğunu sürükle',
      'Yeniden yapılandır',
      'Kaplama',
      'Döndür −15°',
      'Döndür +15°',
      'Çevir 180°',
      'Dağıt',
      'Kaldır',
      'Seçimi bırak',
    ]);
    const toolbar = host.querySelector<HTMLElement>('[role="toolbar"]')!;
    expect(toolbar.getAttribute('title')).toBe('Ok tuşları: kanepeyi 5 cm kaydır. R: 15° döndür.');
    for (const name of ['Yeniden yapılandır', 'Döndür −15°', 'Döndür +15°', 'Dağıt', 'Kaldır']) expect(button(name)!.className).toContain('size-11');
    // Duplicate, Değiştir and the mount switch are not offered for a group.
    expect(button('Çoğalt')).toBeNull();
    expect(button('Değiştir')).toBeNull();
  });

  it('Döndür turns the whole group by 15° in one undo step; the arrow keys nudge it 5 cm', async () => {
    state().select('m1');
    await render(<SelectedItemToolbar />);
    const before = compOf()!;
    click(button('Döndür +15°'));
    expect(compOf()!.rotationY).toBeCloseTo(before.rotationY + Math.PI / 12, 6);
    expect(state().past).toHaveLength(1);
    const x = sceneItem('m0').position.x;
    editorKeydown(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }), vi.fn());
    expect(state().past).toHaveLength(2);
    expect(sceneItem('m0').position.x).not.toBeCloseTo(x, 3);
    state().undo();
    state().undo();
    expect(compOf()!.rotationY).toBeCloseTo(before.rotationY, 9);
  });

  it('Çevir 180° (M9-7a) turns the whole group by 180° in one undo step', async () => {
    state().select('m1');
    await render(<SelectedItemToolbar />);
    const before = compOf()!;
    click(button('Çevir 180°'));
    expect(Math.abs(Math.abs(compOf()!.rotationY - before.rotationY) - Math.PI)).toBeLessThan(1e-6);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(compOf()!.rotationY).toBeCloseTo(before.rotationY, 9);
  });

  it('Yeniden yapılandır opens the sheet in reconfigure mode; Dağıt makes the members loose items', async () => {
    state().select('m1');
    await render(<SelectedItemToolbar />);
    click(button('Yeniden yapılandır'));
    expect(state().modularSheet).toEqual({ mode: 'reconfigure', compositionId: 'c1' });
    state().closeModularSheet();
    click(button('Dağıt'));
    expect(compOf()).toBeUndefined();
    expect(state().scene!.items.every((i) => i.compositionId === undefined)).toBe(true);
  });

  it('a read-only fallback group (revision unavailable) offers only Dağıt and Kaldır', async () => {
    loadGroup(stored.scene, { catalog: new Map() });
    state().select('m1');
    await render(<SelectedItemToolbar />);
    expect(labels().filter(Boolean).slice(1, -1)).toEqual(['Dağıt', 'Kaldır']);
    expect(host.querySelector('[role="toolbar"]')!.getAttribute('title')).toBeNull();
  });

  it('with the flag off or a non-ACTIVE system, Yeniden yapılandır and the finish picker are hidden; Dağıt and Kaldır stay', async () => {
    loadGroup(stored.scene, { enabled: false });
    state().select('m1');
    await render(<SelectedItemToolbar />);
    expect(button('Yeniden yapılandır')).toBeNull();
    expect(button('Kaplama')).toBeNull();
    expect(button('Dağıt')).not.toBeNull();
    expect(button('Kaldır')).not.toBeNull();
    loadGroup(stored.scene, { catalog: new Map([[SYSTEM_ID, { ...entryOf(), status: 'HIDDEN' as const }]]) });
    state().select('m1');
    await render(<SelectedItemToolbar />);
    expect(button('Yeniden yapılandır')).toBeNull();
  });
});

describe('record-less member and the arrow nudge', () => {
  it('a member whose group record is gone gets only Dağıt and Kaldır; Dağıt strips the claim', async () => {
    loadGroup({ ...stored.scene, compositions: undefined });
    state().select('m1');
    await render(<SelectedItemToolbar />);
    expect(labels().slice(1, -1)).toEqual(['Dağıt', 'Kaldır']);
    click(button('Dağıt'));
    expect(state().scene!.items.every((i) => i.compositionId === undefined)).toBe(true);
  });

  it('ignores key repeat, a toolbar focus and an open panel', () => {
    state().select('m1');
    const x = () => sceneItem('m0').position.x;
    const arrow = (init: KeyboardEventInit = {}) => editorKeydown(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true, ...init }), vi.fn());
    const before = x();
    arrow({ repeat: true });
    expect(x()).toBe(before);
    useEditorStore.setState({ sheet: 'cost' });
    arrow();
    expect(x()).toBe(before);
    useEditorStore.setState({ sheet: null });
    arrow();
    expect(x()).not.toBe(before);
  });

  it('MOD-FIX-01 F: a toolbar button focused by a mouse click does not block the arrows; keyboard focus there does', () => {
    state().select('m1');
    const x = () => sceneItem('m0').position.x;
    const arrow = () => editorKeydown(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }), vi.fn());
    const bar = document.createElement('div');
    bar.setAttribute('role', 'toolbar');
    const rotate = document.createElement('button');
    bar.appendChild(rotate);
    document.body.appendChild(bar);
    rotate.focus();
    const matches = vi.spyOn(rotate, 'matches');
    try {
      matches.mockImplementation((sel: string) => sel !== ':focus-visible'); // focus from a pointer click
      const before = x();
      arrow();
      expect(x()).not.toBe(before);
      matches.mockImplementation(() => true); // focus from Tab
      const after = x();
      arrow();
      expect(x()).toBe(after);
    } finally {
      matches.mockRestore();
      bar.remove();
    }
  });
});

describe('two-choice delete', () => {
  it('offers Modülü çıkar and Kanepeyi sil and lists the surface guests of each', async () => {
    loadGroup({ ...stored.scene, items: [...stored.scene.items, guestOn('g1', 'm1', stored.scene), guestOn('g2', 'm2', stored.scene)] });
    state().requestRemoveItem('m1');
    await render(<SurfacePlacementUI />);
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Kanepeden ne silinsin?');
    expect(dialog.textContent).toContain('Modülün üstündeki 1 ürün de kalkar.');
    expect(dialog.textContent).toContain('Kanepenin üstündeki 2 ürün de kalkar.');
    expect(host.querySelector('[data-testid="remove-module"]')).not.toBeNull();
    click(host.querySelector('[data-testid="remove-module"]'));
    expect(compOf()!.modules.map((m) => m.itemId)).toEqual(['m0', 'm2']);
    expect(state().scene!.items.some((i) => i.id === 'g1')).toBe(false);
    expect(state().scene!.items.some((i) => i.id === 'g2')).toBe(true);
    expect(state().deleteTarget).toBeNull();
  });

  it('Kanepeyi sil removes every member and its guests', async () => {
    loadGroup({ ...stored.scene, items: [...stored.scene.items, guestOn('g1', 'm1', stored.scene)] });
    state().requestRemoveItem('m0');
    await render(<SurfacePlacementUI />);
    click(host.querySelector('[data-testid="remove-group"]'));
    expect(state().scene!.items).toHaveLength(0);
    expect(compOf()).toBeUndefined();
    state().undo();
    expect(state().scene!.items).toHaveLength(4);
  });

  it('Modülü çıkar is disabled for a group that cannot be configured, Kanepeyi sil still works', async () => {
    loadGroup(stored.scene, { enabled: false });
    state().requestRemoveItem('m1');
    await render(<SurfacePlacementUI />);
    expect((host.querySelector('[data-testid="remove-module"]') as HTMLButtonElement).disabled).toBe(true);
    click(host.querySelector('[data-testid="remove-group"]'));
    expect(state().scene!.items).toHaveLength(0);
  });
});

describe('MOD-9c: storage wording', () => {
  const storageCatalog = () => new Map([[SYSTEM_ID, { ...entryOf(), kind: 'STORAGE' as const }]]);

  it('the toolbar of a storage group reads "Raf sistemi araçları" and its own nudge hint', async () => {
    loadGroup(stored.scene, { catalog: storageCatalog() });
    state().select('m1');
    await render(<SelectedItemToolbar />);
    const toolbar = host.querySelector<HTMLElement>('[role="toolbar"]')!;
    expect(toolbar.getAttribute('aria-label')).toBe('Raf sistemi araçları');
    expect(toolbar.getAttribute('title')).toBe('Ok tuşları: raf sistemini 5 cm kaydır. R: 15° döndür.');
  });

  it('the sofa toolbar keeps "Kanepe araçları"', async () => {
    state().select('m1');
    await render(<SelectedItemToolbar />);
    expect(host.querySelector('[role="toolbar"]')!.getAttribute('aria-label')).toBe('Kanepe araçları');
  });

  it('the delete dialog of a storage group offers "Raf sistemini sil" with storage wording', async () => {
    loadGroup({ ...stored.scene, items: [...stored.scene.items, guestOn('g1', 'm1', stored.scene)] }, { catalog: storageCatalog() });
    state().requestRemoveItem('m0');
    await render(<SurfacePlacementUI />);
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Raf sisteminden ne silinsin?');
    expect(dialog.textContent).toContain('Bir modülü çıkarabilir ya da tüm raf sistemini silebilirsin.');
    expect(dialog.textContent).toContain('Raf sisteminin üstündeki 1 ürün de kalkar.');
    expect(host.querySelector('[data-testid="remove-group"]')!.textContent).toBe('Raf sistemini sil');
    expect(dialog.textContent).not.toMatch(/kanepe/i);
  });

  it('the last module of a storage group points to "Raf sistemini sil"', async () => {
    const single = storedGroup(['laf-loveseat']);
    loadGroup(single.scene, { catalog: storageCatalog() });
    state().requestRemoveItem('m0');
    await render(<SurfacePlacementUI />);
    expect(host.querySelector('[role="dialog"]')!.textContent).toContain('Son modül çıkarılamaz. Raf sistemini sil.');
  });

  it('the sofa delete dialog is unchanged', async () => {
    state().requestRemoveItem('m0');
    await render(<SurfacePlacementUI />);
    expect(host.querySelector('[role="dialog"]')!.textContent).toContain('Kanepeden ne silinsin?');
    expect(host.querySelector('[data-testid="remove-group"]')!.textContent).toBe('Kanepeyi sil');
  });
});

describe('member finish picker', () => {
  it('offers only the finishes mapped for the module and a pick sets the module finish', async () => {
    // armless-chair is mapped in dove and stone only (not linen): the picker lists exactly those two.
    state().select('m1');
    await render(<VariantSheet onClose={vi.fn()} />);
    expect([...host.querySelectorAll('[data-testid^="member-finish-"]')].map((b) => b.getAttribute('data-testid'))).toEqual([
      'member-finish-dove',
      'member-finish-stone',
    ]);
    expect(host.querySelector('[data-testid="member-finish-dove"]')!.getAttribute('aria-pressed')).toBe('true');
    api.fetchBatch.mockResolvedValue([]);
    await act(async () => host.querySelector<HTMLElement>('[data-testid="member-finish-stone"]')!.click());
    expect(compOf()!.modules.find((m) => m.itemId === 'm1')!.finishKey).toBe('stone');
    expect(sceneItem('m1').productId).toBe('p-armless-chair-stone');
    expect(host.querySelector('[data-testid="member-finish-same"]')).not.toBeNull();
  });

  it('a loose item still gets the normal variant sheet', async () => {
    state().select('m1');
    const loose = { ...sceneItem('m1') };
    delete (loose as { compositionId?: string }).compositionId;
    useEditorStore.setState({ scene: { ...state().scene!, items: state().scene!.items.map((i) => (i.id === 'm1' ? loose : i)) } });
    await render(<VariantSheet onClose={vi.fn()} />);
    expect(host.querySelector('[data-testid="member-finishes"]')).toBeNull();
  });
});

describe('catalogue tap (MOD-4)', () => {
  const MODULAR = { systemId: SYSTEM_ID, slug: 'bagley', name: 'Bagley' };
  const tap = async () => {
    await render(<CatalogSheet onClose={vi.fn()} />);
    await act(async () => host.querySelector<HTMLElement>('[data-product-id="p1"] button')!.click());
  };
  it('offers Tek ürün ekle / Yapılandır for a modular card with no by-product request, and shows the badge', async () => {
    api.modular = MODULAR;
    await tap();
    expect(api.byProduct).not.toHaveBeenCalled();
    expect(api.fetchBatch).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="card-modular-badge"]')!.textContent).toBe('Modüler');
    expect(host.querySelector('[data-testid="choice-single"]')!.textContent).toBe('Tek ürün ekle');
    click(host.querySelector('[data-testid="configure-product"]'));
    expect(state().modularSheet).toEqual({ mode: 'new', systemSlug: 'bagley' });
  });
  it('Tek ürün ekle adds the single product', async () => {
    api.modular = MODULAR;
    await tap();
    await act(async () => host.ownerDocument.querySelector<HTMLElement>('[data-testid="choice-single"]')!.click());
    expect(api.fetchBatch).toHaveBeenCalledTimes(1);
  });
  it('focuses Tek ürün ekle, and Escape closes the choice without adding', async () => {
    api.modular = MODULAR;
    await tap();
    expect(document.activeElement).toBe(host.ownerDocument.querySelector('[data-testid="choice-single"]'));
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(host.ownerDocument.querySelector('[data-testid="modular-choice"]')).toBeNull();
    expect(api.fetchBatch).not.toHaveBeenCalled();
  });
  it('a non-modular card adds as before: no request but the batch, no badge, no choice', async () => {
    await tap();
    expect(api.byProduct).not.toHaveBeenCalled();
    expect(api.fetchBatch).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="card-modular-badge"]')).toBeNull();
    expect(host.querySelector('[data-testid="modular-choice"]')).toBeNull();
  });
  it('shows no badge and no choice with the flag off, even for a modular card', async () => {
    api.modular = MODULAR;
    loadGroup(stored.scene, { enabled: false });
    await tap();
    expect(host.querySelector('[data-testid="card-modular-badge"]')).toBeNull();
    expect(host.querySelector('[data-testid="modular-choice"]')).toBeNull();
    expect(api.byProduct).not.toHaveBeenCalled();
    expect(api.fetchBatch).toHaveBeenCalledTimes(1);
  });
  it('a stale modular card whose system now answers 404 opens the configurator not-found state', async () => {
    api.modular = MODULAR;
    api.bySlug.mockRejectedValue(Object.assign(new Error('404'), { statusCode: 404 }));
    await tap();
    click(host.querySelector('[data-testid="configure-product"]'));
    const request = state().modularSheet!;
    await render(<ModularSheet request={request} />);
    await vi.waitFor(() => expect(host.ownerDocument.querySelector('[data-testid="modular-sheet-error"]')).not.toBeNull());
    expect(api.bySlug).toHaveBeenCalledWith('bagley', expect.anything());
  });
});

describe('series card (MOD-8)', () => {
  const SERIES = {
    systemId: SYSTEM_ID,
    slug: 'bagley',
    name: 'Bagley',
    series: { moduleCount: 4, finishes: [{ key: 'dove', labelTr: 'Güvercin', labelEn: 'Dove', colourHex: '#cccccc' }], finishCount: 1, priceMin: 9000, currency: 'TRY' },
  };
  const collapse = () => (api.listOptions.mock.lastCall?.[0] as { collapseSeries?: boolean } | undefined)?.collapseSeries;
  it('the add list asks for series cards; a series card shows the system, its modules and "from" price', async () => {
    api.modular = SERIES;
    await render(<CatalogSheet onClose={vi.fn()} />);
    expect(collapse()).toBe(true);
    const card = host.querySelector('[data-product-id="p1"]')!;
    expect(card.textContent).toContain('Bagley');
    expect(card.textContent).not.toContain('P1');
    expect(card.querySelector('[data-testid="card-series-modules"]')!.textContent).toBe('4 modül');
    expect(card.textContent).toContain("Modüller 1 TRY'den");
    expect(card.querySelector('[data-testid="card-modular-badge"]')).not.toBeNull();
  });
  it('a tap on a series card opens the configurator for the system directly, without the single/configure choice', async () => {
    api.modular = SERIES;
    await render(<CatalogSheet onClose={vi.fn()} />);
    await act(async () => host.querySelector<HTMLElement>('[data-product-id="p1"] button')!.click());
    expect(host.ownerDocument.querySelector('[data-testid="modular-choice"]')).toBeNull();
    expect(state().modularSheet).toEqual({ mode: 'new', systemSlug: 'bagley' });
    expect(api.fetchBatch).not.toHaveBeenCalled();
    expect(api.byProduct).not.toHaveBeenCalled();
  });
  it('with the flag off a series card adds its product as before', async () => {
    api.modular = SERIES;
    loadGroup(stored.scene, { enabled: false });
    await render(<CatalogSheet onClose={vi.fn()} />);
    await act(async () => host.querySelector<HTMLElement>('[data-product-id="p1"] button')!.click());
    expect(state().modularSheet).toBeNull();
    expect(api.fetchBatch).toHaveBeenCalledTimes(1);
  });
  it('replace and add-on-top list single modules (no series collapse)', async () => {
    await render(<CatalogSheet mode="replace" replaceTarget={{ kind: 'item', id: 'm0' }} onClose={vi.fn()} />);
    expect(collapse()).toBe(false);
    await render(<CatalogSheet hostFilter="m0" onClose={vi.fn()} />);
    expect(collapse()).toBe(false);
  });
});

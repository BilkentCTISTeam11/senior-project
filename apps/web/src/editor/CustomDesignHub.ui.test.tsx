// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene } from '@keyif/scene-schema';
import { testI18n } from '../test-i18n';
import { ToolRail } from './chrome/ToolRail';
import { CUSTOM_DESIGN_TYPES, hubEnabled, visibleDesignTypes } from './customDesignTypes';
import { CustomDesignHub } from './CustomDesignHub';
import { useEditorStore } from './editor.store';
import { STORAGE_PRESET_KEYS } from './storage';
import { PERF_RUNS_ROOM } from './three/cabinetTestKit';
import { STORAGE_LINE_ID, STORAGE_LINE_JSON, storageCatalog, storageProductId, storageProducts } from './three/storageTestKit';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

/** CV3-09h §7.1: the "Özel tasarım" hub (gating, cards, runs) and its entry in the editor menu. */
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: 50 } } } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const seedKeys = Object.fromEntries(STORAGE_LINE_JSON.templates.map((t) => [storageProductId(t.seedKey), t.seedKey]));
const s = () => useEditorStore.getState();
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;

function load(flags: { furniture: boolean; storage: boolean }, catalog: 'ready' | 'unavailable' | 'loading' = 'ready') {
  s().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: emptyScene('perf-room'),
    products: storageProducts(), templates: storageCatalog(), customFurnitureEnabled: flags.furniture, customStorageEnabled: flags.storage,
  });
  useEditorStore.setState({ storageCatalog: { status: catalog, lineId: STORAGE_LINE_ID, seedKeys: catalog === 'ready' ? seedKeys : {} }, sheet: null });
}
async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
}
const card = (key: string) => container.querySelector<HTMLButtonElement>(`[data-testid="hub-card-${key}"]`);
const click = (el: Element) => act(() => (el as HTMLElement).click());
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

beforeEach(async () => {
  i18n = await testI18n('tr');
  // The hub reads the storage catalogue itself when idle; tests set it.
  useEditorStore.setState({ loadLineCatalog: vi.fn(async () => true) });
});
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  root = undefined as never;
});

describe('the registry', () => {
  it('shows nothing without customFurniture, the kitchen alone with only that flag, everything with both', () => {
    expect(visibleDesignTypes({ customFurniture: false, customStorage: true })).toEqual([]);
    expect(visibleDesignTypes({ customFurniture: true, customStorage: false }).map((t) => t.key)).toEqual(['kitchen']);
    expect(visibleDesignTypes({ customFurniture: true, customStorage: true })).toHaveLength(CUSTOM_DESIGN_TYPES.length);
    expect(hubEnabled({ customFurniture: true, customStorage: false })).toBe(false);
    expect(hubEnabled({ customFurniture: true, customStorage: true })).toBe(true);
  });

  it('every card has a title and a promise in Turkish and English; every preset is a known template', () => {
    for (const lang of [tr, en]) {
      const cards = (lang as unknown as { editor: { customDesign: { card: Record<string, { title: string; body: string }> } } }).editor.customDesign.card;
      for (const type of CUSTOM_DESIGN_TYPES) expect(cards[type.key]).toMatchObject({ title: expect.any(String), body: expect.any(String) });
    }
    for (const key of STORAGE_PRESET_KEYS) expect(storageCatalog().get(storageProductId(key === 'wardrobe-hinged' ? 'gardirop-kapakli' : 'tv-unitesi'))).toBeDefined();
  });
});

describe('CustomDesignHub', () => {
  it('lists the cards grouped Mutfak / Dolap ve depolama / Duvar tasarımı, the unreleased ones as "yakında"', async () => {
    load({ furniture: true, storage: true });
    await render(<CustomDesignHub onClose={() => undefined} />);
    const groups = [...container.querySelectorAll('h3')].map((h) => h.textContent);
    expect(groups.slice(0, 3)).toEqual(['Mutfak', 'Dolap ve depolama', 'Duvar tasarımı']);
    for (const key of ['kitchen', 'wardrobe', 'bookcase', 'tv', 'vestiyer']) expect(card(key)!.getAttribute('aria-disabled')).toBeNull();
    for (const key of ['wallPanel', 'wainscot']) {
      expect(card(key)!.getAttribute('aria-disabled')).toBe('true');
      expect(card(key)!.textContent).toContain('Yakında');
    }
    expect(card('wardrobe')!.textContent).toContain('Gardırop');
    expect(card('wardrobe')!.textContent).toContain('Tahmini aralık');
    // 44 px targets: every card is at least min-h-14 (56 px) and full width, in a vertical list.
    for (const key of ['kitchen', 'wardrobe', 'bookcase', 'tv', 'vestiyer']) expect(card(key)!.className).toMatch(/min-h-14.*w-full|w-full.*min-h-14/);
  });

  it('with only the kitchen flag there are no storage cards', async () => {
    load({ furniture: true, storage: false });
    await render(<CustomDesignHub onClose={() => undefined} />);
    expect(card('kitchen')).not.toBeNull();
    expect(card('wardrobe')).toBeNull();
    expect(card('wallPanel')).toBeNull();
  });

  it('a card opens its tool: the kitchen sheet, or the storage tool on its preset', async () => {
    load({ furniture: true, storage: true });
    useEditorStore.setState({ sheet: 'customDesign' });
    await render(<CustomDesignHub onClose={() => undefined} />);
    await click(card('bookcase')!);
    expect(s().sheet).toBe('kitchen');
    expect(s().storageTool).toEqual({ preset: 'bookcase', step: 1, tab: 'interior', runId: null });
    s().openSheet('customDesign');
    expect(s().storageTool).toBeNull();
    await click(card('kitchen')!);
    expect(s().sheet).toBe('kitchen');
    expect(s().storageTool).toBeNull();
  });

  it('a soon card does nothing when tapped', async () => {
    load({ furniture: true, storage: true });
    useEditorStore.setState({ sheet: 'customDesign' });
    await render(<CustomDesignHub onClose={() => undefined} />);
    await click(card('wallPanel')!);
    expect(s().sheet).toBe('customDesign');
  });

  it('a line without the template makes its card "yakında"; an unavailable line makes every storage card so', async () => {
    load({ furniture: true, storage: true });
    const { [storageProductId('tv-unitesi')]: _drop, ...without } = seedKeys;
    useEditorStore.setState({ storageCatalog: { status: 'ready', lineId: STORAGE_LINE_ID, seedKeys: without } });
    await render(<CustomDesignHub onClose={() => undefined} />);
    expect(card('tv')!.getAttribute('aria-disabled')).toBe('true');
    expect(card('wardrobe')!.getAttribute('aria-disabled')).toBeNull();
    act(() => useEditorStore.setState({ storageCatalog: { status: 'unavailable', lineId: null, seedKeys: {} } }));
    expect(card('wardrobe')!.getAttribute('aria-disabled')).toBe('true');
    expect(card('kitchen')!.getAttribute('aria-disabled')).toBeNull();
  });

  it('"Tasarımımdaki özel işler" lists the runs; a tap opens its tool (a storage run on "Tümü": nothing selected)', async () => {
    load({ furniture: true, storage: true });
    expect(s().createStorage({ preset: 'tv', picks: [{ wallId: 'w0' }], look: { frontFinish: 'mel-white', handle: 'bar-chrome', carcass: 'white' } }).ok).toBe(true);
    useEditorStore.setState({ sheet: 'customDesign', storageTool: null });
    await render(<CustomDesignHub onClose={() => undefined} />);
    const row = container.querySelector<HTMLButtonElement>('[data-testid="hub-run-0"]')!;
    expect(row.textContent).toContain('TV ünitesi');
    expect(row.textContent).toContain('1 modül');
    await click(row);
    expect(s().storageTool).toMatchObject({ preset: 'tv', runId: s().scene!.kitchenRuns![0]!.id });
    expect(s().sheet).toBe('kitchen');
    expect(s().selectedId).toBeNull();
  });

  it('no runs: no list', async () => {
    load({ furniture: true, storage: true });
    await render(<CustomDesignHub onClose={() => undefined} />);
    expect(container.querySelector('[data-testid="hub-runs"]')).toBeNull();
  });
});

describe('the editor menu entry', () => {
  it('opens the hub with a storage flag on, the kitchen sheet with only the kitchen flag', async () => {
    load({ furniture: true, storage: true });
    await render(<ToolRail />);
    await click(container.querySelector('button[aria-label="Özelleştir"]')!);
    await click(button('Özel tasarım')!);
    expect(s().sheet).toBe('customDesign');
    act(() => root.unmount());
    container.remove();
    load({ furniture: true, storage: false });
    await render(<ToolRail />);
    await click(container.querySelector('button[aria-label="Özelleştir"]')!);
    await click(button('Özel tasarım')!);
    expect(s().sheet).toBe('kitchen');
  });
});

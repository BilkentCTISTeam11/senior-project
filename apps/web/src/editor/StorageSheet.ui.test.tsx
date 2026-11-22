// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { testI18n } from '../test-i18n';
import { useEditorStore } from './editor.store';
import { StorageSheet } from './StorageSheet';
import { useStorageView } from './storageView.store';
import { PERF_RUNS_ROOM } from './three/cabinetTestKit';
import { STORAGE_LINE_ID, STORAGE_LINE_JSON, storageCatalog, storageProductId, storageProducts } from './three/storageTestKit';

/** CV3-09h: the storage sheet (wall pick, setup, run controls) on the real Turkish copy. */
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: 50 } } } }) }));
vi.mock('../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const seedKeys = Object.fromEntries(STORAGE_LINE_JSON.templates.map((t) => [storageProductId(t.seedKey), t.seedKey]));
const s = () => useEditorStore.getState();
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;

function load(preset: Parameters<ReturnType<typeof s>['openStorageTool']>[0] = 'wardrobe-hinged', ceiling = 2.6) {
  s().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: { ...PERF_RUNS_ROOM, ceilingHeight: ceiling }, scene: emptyScene('perf-room'),
    products: storageProducts(), templates: storageCatalog(), customFurnitureEnabled: true, customStorageEnabled: true,
  });
  useEditorStore.setState({ storageCatalog: { status: 'ready', lineId: STORAGE_LINE_ID, seedKeys } });
  s().openStorageTool(preset);
}
async function render() {
  const router = createMemoryRouter([{ path: '/', element: <I18nextProvider i18n={i18n}><StorageSheet onClose={() => s().openSheet(null)} /></I18nextProvider> }]);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<RouterProvider router={router} />));
}
const click = (el: Element) => act(() => (el as HTMLElement).click());
const button = (text: string | RegExp) =>
  [...container.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? '')))!;
const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const radios = (testId: string) => [...byId(testId).querySelectorAll<HTMLButtonElement>('[role="radio"]')];
const chip = (testId: string, text: string | RegExp) => radios(testId).find((r) => (typeof text === 'string' ? r.textContent?.trim() === text : text.test(r.textContent ?? '')))!;
const checked = (testId: string) => radios(testId).find((r) => r.getAttribute('aria-checked') === 'true')?.textContent?.trim();
const members = (): PlacedItem[] => s().scene!.items.filter((i) => i.runId !== undefined);
const mains = () => members().filter((i) => ['STORAGE', 'STORAGE_SLIDING'].includes(storageCatalog().get(i.productId)!.moduleType));

async function createOnWall(preset?: Parameters<typeof load>[0]) {
  await click(button(/^Duvar 1,/));
  await click(byId('storage-next'));
  if (preset) await click(chip('storage-type', { 'wardrobe-sliding': 'Sürgülü', 'wardrobe-open': 'Açık', 'wardrobe-hinged': 'Kapaklı' }[preset as 'wardrobe-open'] ?? 'Kapaklı'));
  await click(byId('storage-create'));
}

beforeEach(async () => {
  i18n = await testI18n('tr');
  useStorageView.setState({ open: {}, order: [], motion: {}, announcement: null });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('StorageSheet: pick and setup', () => {
  it('picks a wall (the next button waits for it), the setup offers the wardrobe types, height with "Tavana kadar" and the look; the plan is previewed', async () => {
    load();
    await render();
    expect(container.textContent).toContain('Duvarı seç');
    expect(byId('storage-next').hasAttribute('disabled')).toBe(true);
    await click(button(/^Duvar 1,/));
    expect(s().storageDraft!.picks).toEqual([{ wallId: 'w0' }]);
    expect(byId('storage-shape').textContent).toBe('Düz hat');
    await click(byId('storage-next'));
    expect(container.textContent).toContain('Gardırobu ayarla');
    expect(radios('storage-type').map((r) => r.textContent)).toEqual(['Kapaklı', 'Sürgülü', 'Açık']);
    expect(radios('storage-height').map((r) => r.textContent)).toEqual(['200 cm', '220 cm', '240 cm', '260 cm', '280 cm', 'Tavana kadar']);
    expect(checked('storage-height')).toBe('240 cm');
    expect([...container.querySelectorAll('[data-testid^="picker-row-"]')].map((r) => r.getAttribute('data-testid'))).toEqual(['picker-row-frontFinish', 'picker-row-handle', 'picker-row-carcass']);
    expect(byId('storage-summary').textContent).toMatch(/1 dizi, \d+ modül/);
    // Nothing is written before "Oluştur".
    expect(s().scene!.kitchenRuns ?? []).toEqual([]);
  });

  it('each setup control changes the draft: type, height, "Tavana kadar"', async () => {
    load();
    await render();
    await click(button(/^Duvar 1,/));
    await click(byId('storage-next'));
    await click(chip('storage-type', 'Sürgülü'));
    expect(s().storageDraft!.preset).toBe('wardrobe-sliding');
    expect(s().storageTool!.preset).toBe('wardrobe-sliding');
    await click(chip('storage-height', '280 cm'));
    expect(s().storageDraft!.height).toBe(2.8);
    await click(chip('storage-height', 'Tavana kadar'));
    expect(s().storageDraft!.height).toBe('ceiling');
    expect(checked('storage-height')).toBe('Tavana kadar');
  });

  it('Oluştur writes the run in one undo step and lands on the run sheet', async () => {
    load();
    await render();
    await createOnWall();
    expect(s().scene!.kitchenRuns).toHaveLength(1);
    expect(s().past).toHaveLength(1);
    expect(s().storageTool!.runId).toBe(s().scene!.kitchenRuns![0]!.id);
    expect(byId('storage-run')).not.toBeNull();
    expect(s().storageDraft).toBeNull();
    // Undo of the creation: the run is gone, the draft was spent, so the sheet is back on the walls.
    await act(async () => s().undo());
    expect(container.textContent).toContain('Duvarı seç');
  });

  it.each([
    ['wardrobe-sliding', 'Sürgülü', /^gardirop-surgulu/],
    ['wardrobe-open', 'Açık', /^gardirop-acik$/],
  ] as const)('creates the %s type from the wardrobe card', async (preset, label, seed) => {
    load();
    await render();
    await click(button(/^Duvar 1,/));
    await click(byId('storage-next'));
    await click(chip('storage-type', label));
    await click(byId('storage-create'));
    expect(mains().length).toBeGreaterThan(0);
    for (const i of mains()) expect(seedKeys[i.productId]).toMatch(seed);
    expect(preset).toBeTruthy();
  });

  it.each([
    ['bookcase', 'Kitaplığı ayarla', 'kitaplik'],
    ['tv', 'TV ünitesini ayarla', 'tv-unitesi'],
    ['vestiyer', 'Vestiyeri ayarla', 'vestiyer'],
  ] as const)('%s: its own setup, no wardrobe types, its template on the wall', async (preset, heading, seed) => {
    load(preset);
    await render();
    await click(button(/^Duvar 1,/));
    await click(byId('storage-next'));
    expect(container.textContent).toContain(heading);
    expect(byId('storage-type')).toBeNull();
    await click(byId('storage-create'));
    for (const i of mains()) expect(seedKeys[i.productId]).toBe(seed);
    expect(mains().length).toBeGreaterThan(0);
  });
});

describe('StorageSheet: the run sheet controls', () => {
  beforeEach(async () => {
    load();
    await render();
    await createOnWall();
  });

  it('height chips and "Tavana kadar" set the run; the chip follows the scene', async () => {
    expect(checked('storage-height')).toBe('240 cm');
    await click(chip('storage-height', '220 cm'));
    for (const i of mains()) expect(i.config!.height).toBe(2.2);
    expect(checked('storage-height')).toBe('220 cm');
    await click(chip('storage-height', 'Tavana kadar'));
    for (const i of mains()) expect(i.config!.height).toBeCloseTo(2.59, 6);
    expect(checked('storage-height')).toBe('Tavana kadar');
    expect(byId('storage-run').textContent).toContain('Şu an 259 cm');
    // The ceiling is the ceiling of the room: no BLOCK.
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });

  it('depth, front style, top box, metal, glass tint and decor each change the config of the run', async () => {
    await click(chip('storage-depth', '65 cm'));
    for (const i of mains()) expect(i.config!.depth).toBe(0.65);
    await click(chip('storage-front-style', 'Şeker'));
    for (const i of mains()) expect(i.config!.options.frontStyle).toBe('shaker');
    await click(chip('storage-top-box', '40 cm'));
    for (const i of mains()) expect(i.config!.options.topBox).toBe(400);
    await click(chip('storage-metal', 'Bronz'));
    for (const i of mains()) expect(i.config!.options.metal).toBe('bronze');
    await click(chip('storage-glass', 'Füme'));
    for (const i of mains()) expect(i.config!.options.glassTint).toBe('fume');
    const decor = byId('storage-decor') as HTMLInputElement;
    expect(decor.checked).toBe(true);
    await click(decor);
    for (const i of mains()) expect(i.config!.options.decor).toBe('none');
    expect(checked('storage-front-style')).toBe('Şeker');
    expect(checked('storage-top-box')).toBe('40 cm');
  });

  it('the finish rows open the shared picker with the storage texts and write the run look', async () => {
    await click(container.querySelector('[data-testid="picker-row-carcass"]')!);
    expect(s().kitchenPicker).toMatchObject({ kind: 'carcass', scope: 'run', tool: 'storage', runId: s().storageTool!.runId });
    const r = s().setLook({ runId: s().storageTool!.runId! }, { carcass: 'oak-light' });
    expect(r.ok).toBe(true);
    for (const i of mains()) expect(i.config!.carcass).toBe('oak-light');
  });

  it('a sheet control that a module cannot take says so', async () => {
    useEditorStore.setState((st) => ({ room: { ...st.room!, ceilingHeight: 1.9 } }));
    await click(chip('storage-height', 'Tavana kadar'));
    expect(byId('storage-note').textContent).toMatch(/modül bu değeri almadı/);
  });

  it('"Hepsini kapat" shows only while something is open and closes it', async () => {
    expect(container.querySelector('[data-testid="storage-close-all"]')).toBeNull();
    const id = mains()[0]!.id;
    await act(async () => {
      useStorageView.getState().register(id, [{ key: 'door-1', kind: 'HINGE', partKeys: [], zones: [] }]);
      useStorageView.getState().toggleItem(id);
    });
    await click(byId('storage-close-all'));
    expect(useStorageView.getState().order).toEqual([]);
  });

  it('lists the run\'s modules and "Modül ekle" opens the module picker for the storage line', async () => {
    expect(container.querySelector('[data-testid="kitchen-module-list"]')!.textContent).toContain('Dolap 1');
    await click(byId('kitchen-add-module'));
    expect(s().kitchenModulePicker).toBe(true);
    expect(s().storageTool).not.toBeNull();
  });

  it('"Yeni dolap" goes back to the walls', async () => {
    await click(button('Yeni dolap'));
    expect(s().storageTool!.runId).toBeNull();
    expect(container.textContent).toContain('Duvarı seç');
  });

  it('44 px targets: chips are h-11, the sheet buttons h-11', () => {
    for (const r of radios('storage-height')) expect(r.className).toContain('h-11');
    expect(button('Yeni dolap').className).toContain('h-11');
    expect(button('Kapat').className).toContain('h-11');
  });
});

describe('StorageSheet: a line that is not there', () => {
  it('says the tool is unavailable', async () => {
    load();
    useEditorStore.setState({ storageCatalog: { status: 'unavailable', lineId: null, seedKeys: {} } });
    await render();
    expect(container.textContent).toContain('Dolap aracı şu an kullanılamıyor.');
  });
});

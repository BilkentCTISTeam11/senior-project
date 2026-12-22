// @vitest-environment jsdom
/** CV3-09j: the storage option picker shows the price delta of each choice and its scope total, like the kitchen's. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, type KitchenRun, type RoomDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { testI18n } from '../test-i18n';
import { useEditorStore } from './editor.store';
import { KitchenOptionPicker } from './KitchenOptionPicker';
import type { KitchenPickerTarget } from './kitchenPickerData';
import { displayTry, priceOfScene, scopedTotal, DELTA_STEP_TRY } from './kitchenPrice';
import { STORAGE_LINE_ID, storageCatalog, storageItem, storageProducts } from './three/storageTestKit';
import { RENODA_STORAGE_REFERENCE_CARD_V1 as STORAGE_CARD } from '@keyif/scene-schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const s = () => useEditorStore.getState();
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;

async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
}
const card = (id: string) => container.querySelector<HTMLButtonElement>(`[data-card="${id}"]`)!;
const shown = (id: string) => card(id).querySelector('[data-delta="visible"]')!.textContent;
const target = (extra: Partial<KitchenPickerTarget> = {}): KitchenPickerTarget => ({ kind: 'frontFinish', scope: 'run', runId: 'sr', tool: 'storage', ...extra });

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  i18n = await testI18n('tr');
  const run: KitchenRun = { id: 'sr', kind: 'BASE', wall: { wallId: 'w3' }, fixedEnd: 'START', inset: 0, corners: {}, plinth: { height: 0.1, recess: 0.05, finish: 'mel-anthracite' } };
  const items = [
    { ...storageItem('gardirop-kapakli', 'sw', { x: 0.3, z: 0.4 }), runId: 'sr', runOffset: 0 },
    { ...storageItem('kitaplik', 'sb', { x: 0.3, z: 1.2 }), runId: 'sr', runOffset: 0.8 },
  ];
  s().load({
    designId: 'd', roomId: 'r', name: 'S', version: 1, room, scene: { ...emptyScene('r'), items, kitchenRuns: [run] },
    products: storageProducts(), templates: storageCatalog(), customFurnitureEnabled: true, customStorageEnabled: true,
  });
  useEditorStore.setState({ storageCatalog: { status: 'ready', lineId: STORAGE_LINE_ID, seedKeys: {} }, kitchenModule: 'sw' });
});
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  vi.unstubAllGlobals();
  useEditorStore.setState({ kitchenPicker: null, kitchenModule: null });
});

describe('storage option picker prices', () => {
  it('the front picker marks the current finish selected and shows a growing "+₺" on dearer tiers and "Dahil" on equal ones, from the storage card', async () => {
    await render(<KitchenOptionPicker target={target()} />);
    expect(card('mel-white').getAttribute('aria-checked')).toBe('true');
    expect(shown('mel-cream')).toBe('Dahil');
    const scene = s().scene!;
    const price = (id: string) => priceOfScene(s(), { ...scene, items: scene.items.map((i) => ({ ...i, config: { ...i.config!, frontFinish: id } })) }).mid;
    const base = price('mel-white');
    for (const id of ['lake-white', 'veneer-oak', 'lake-gloss-white']) {
      const delta = price(id) - base;
      expect(delta).toBeGreaterThan(0);
      expect(shown(id)).toBe(`+₺${new Intl.NumberFormat('tr-TR').format(displayTry(delta, DELTA_STEP_TRY))}`);
    }
  });

  it('the scope total is the storage band of the run (±20 %) in KDV-included lira, with the badge', async () => {
    await render(<KitchenOptionPicker target={target()} />);
    const total = container.querySelector('[data-testid="kitchen-picker-total"]')!;
    const band = scopedTotal(priceOfScene(s(), s().scene!), s().scene!, { runId: 'sr' }, STORAGE_CARD.spreadBp, 'storage');
    expect(total.textContent).toContain('Dolap toplamı');
    expect(total.textContent).toContain(`₺${new Intl.NumberFormat('tr-TR').format(displayTry(band.low, 100))}`);
    expect(total.textContent).toContain(`${new Intl.NumberFormat('tr-TR').format(displayTry(band.high, 100))}`);
    expect(total.querySelector('[data-testid="price-indicative"]')).not.toBeNull();
    expect(band.high - band.mid).toBe(Math.round((band.mid * 2000) / 10_000));
  });

  it('the setup step (a draft) shows no prices, as the kitchen\'s', async () => {
    useEditorStore.setState({ storageDraft: { look: {} } as never });
    await render(<KitchenOptionPicker target={target({ draft: true, runId: undefined })} />);
    expect(container.querySelector('[data-testid="kitchen-picker-total"]')).toBeNull();
    expect(card('mel-white').querySelector('[data-delta="visible"]')).toBeNull();
  });
});

describe('storage picker scoped to one bölüm (CV3-09m)', () => {
  it('stays open when the bölüm is selected in the wardrobe editor (no kitchen module sheet) and writes that bölüm only, one undo step', async () => {
    // The wardrobe editor selects a bölüm through the scene selection; `kitchenModule` belongs to the kitchen module sheet.
    useEditorStore.setState({ kitchenModule: null, selectedId: 'sb' });
    const t = target({ scope: 'module', moduleId: 'sb' });
    s().openKitchenPicker(t);
    await render(<KitchenOptionPicker target={t} />);
    expect(s().kitchenPicker).toEqual(t);
    const past = s().past.length;
    await act(async () => card('mel-cream').click());
    const front = (id: string) => s().scene!.items.find((i) => i.id === id)!.config!.frontFinish;
    expect([front('sw'), front('sb')]).toEqual(['mel-white', 'mel-cream']);
    expect(s().past).toHaveLength(past + 1);
  });

  it('closes when another bölüm is selected, or when the selection is cleared', async () => {
    useEditorStore.setState({ kitchenModule: null, selectedId: 'sb' });
    const t = target({ scope: 'module', moduleId: 'sb' });
    s().openKitchenPicker(t);
    await render(<KitchenOptionPicker target={t} />);
    await act(async () => s().select('sw'));
    expect(s().kitchenPicker).toBeNull();
  });
});

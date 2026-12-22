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

/** CV3-09h / 09m1: the storage sheet (the four-step creation flow, run controls) on the real Turkish copy. */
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

const wall = () => button(/^Duvar 1 ·/);
/** Picks the wall and goes on to step `n` (1-4). */
async function toStep(n: number) {
  await click(wall());
  for (let k = 1; k < n; k++) await click(byId('storage-next'));
}
async function createOnWall(preset?: Parameters<typeof load>[0], interior?: string) {
  await toStep(2);
  if (preset) await click(chip('storage-type', { 'wardrobe-sliding': 'Sürgülü', 'wardrobe-open': 'Açık', 'wardrobe-hinged': 'Kapaklı' }[preset as 'wardrobe-open'] ?? 'Kapaklı'));
  await click(byId('storage-next'));
  if (interior) await click(chip('storage-presets', new RegExp(`^${interior}`)));
  await click(byId('storage-next'));
  await click(byId('storage-create'));
}
const step = () => byId('storage-flow').getAttribute('data-step');
const cardNames = () => radios('storage-presets').map((r) => r.querySelector('span:nth-of-type(2)')!.textContent);

beforeEach(async () => {
  i18n = await testI18n('tr');
  useStorageView.setState({ open: {}, order: [], motion: {}, announcement: null });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('StorageSheet: the creation flow (09m1)', () => {
  it('step 1: the wall plan, a shape line and one primary button that waits for a wall; the stepper names the four steps', async () => {
    load();
    await render();
    expect(container.textContent).toContain('Dolabın duracağı duvarı seç');
    const items = [...byId('storage-stepper').querySelectorAll('li')];
    expect(items.map((li) => li.textContent)).toEqual(['1Duvar', '2Tür ve ölçü', '3İç düzen', '4Görünüm']);
    expect(items[0]!.querySelector('[aria-current="step"]')).not.toBeNull();
    expect(byId('storage-stepper').querySelectorAll('button')).toHaveLength(0); // nothing is done yet
    expect(byId('storage-next').hasAttribute('disabled')).toBe(true);
    expect(container.querySelector('[data-testid="storage-back"]')).toBeNull();
    await click(wall());
    expect(s().storageDraft!.picks).toEqual([{ wallId: 'w0' }]);
    expect(byId('storage-shape').textContent).toBe('Tek duvar');
    expect(wall().textContent).toMatch(/^Duvar 1 · [\d.,]+ m/);
    expect(wall().textContent).not.toContain('sıra');
    expect(byId('storage-next').hasAttribute('disabled')).toBe(false);
  });

  it('step 1: the legend is one line with an (i) toggle for the full one', async () => {
    load();
    await render();
    expect(container.textContent).toContain('Kapı ve pencereler işaretli');
    expect(container.querySelector('[data-testid="kitchen-plan-legend"]')).toBeNull();
    await click(byId('storage-legend-toggle'));
    expect(byId('storage-legend-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(byId('kitchen-plan-legend').textContent).toContain('kapı');
  });

  it('step 2: type cards, "Tavana kadar" first and the default when it fits, the resolved height and the fit line; the look is not here', async () => {
    load();
    await render();
    await toStep(2);
    expect(container.textContent).toContain('Gardırobu ayarla');
    expect(radios('storage-type').map((r) => r.textContent)).toEqual(['Kapaklı', 'Sürgülü', 'Açık']);
    expect(radios('storage-type').every((r) => r.querySelector('svg'))).toBe(true);
    expect(radios('storage-height').map((r) => r.textContent)).toEqual(['Tavana kadar', '200 cm', '220 cm', '240 cm', '260 cm', '280 cm']);
    expect(checked('storage-height')).toBe('Tavana kadar');
    expect(s().storageDraft!.height).toBe('ceiling');
    expect(byId('storage-height-now').textContent).toBe('Yükseklik: 259 cm');
    expect(byId('storage-fit').textContent).toMatch(/^[\d.,]+ m genişliğe \d+ bölüm$/);
    expect(container.querySelector('[data-testid^="picker-row-"]')).toBeNull();
    expect(container.textContent).not.toMatch(/dizi|modül/);
    // Nothing is written before "Oluştur".
    expect(s().scene!.kitchenRuns ?? []).toEqual([]);
  });

  describe('step 2: the width on the wall (09w)', () => {
    const builtCm = () => Math.round(mains().reduce((sum, i) => sum + i.config!.width, 0) * 100);
    const plannedCm = () => {
      const plan = s().previewStorage(s().storageDraft!);
      return 'refused' in plan ? null : Math.round(plan.members.reduce((sum, m) => sum + m.config.width, 0) * 100);
    };

    it('a new wardrobe does not fill the wall: the standard width, centred, "Tüm duvar" one tap away, the free space in cm', async () => {
      load();
      await render();
      await toStep(2);
      expect(s().storageDraft!.span).toEqual({ width: 2.4, align: 'center' });
      expect(checked('storage-width')).toBe('240 cm');
      expect(plannedCm()).toBe(240);
      expect(byId('storage-width-value').textContent).toBe('240 cm');
      expect(checked('storage-align')).toBe('Orta');
      expect(byId('storage-width-free').textContent).toMatch(/^Duvarda \d+ cm boş kalır$/);
      expect(byId('storage-fit').textContent).toMatch(/^2,40 m genişliğe \d+ bölüm$/);
      await click(chip('storage-width', 'Tüm duvar'));
      expect(s().storageDraft!.span).toEqual({ width: 'wall', align: 'center' });
      expect(byId('storage-width-free').textContent).toBe('Duvarın tamamını kaplar');
      expect(byId('storage-fit').textContent).toMatch(/ m duvara \d+ bölüm$/);
      expect(plannedCm()!).toBeGreaterThan(300);
      expect(container.querySelector('[data-testid="storage-width-stepper"]')).toBeNull();
    });

    it('the stepper snaps to buildable widths and the alignment follows the buttons; the ghost plan is exactly the chosen span', async () => {
      load();
      await render();
      await toStep(2);
      await click(byId('storage-width-dec10'));
      expect(s().storageDraft!.span).toEqual({ width: 2.3, align: 'center' });
      await click(byId('storage-width-inc1'));
      expect(byId('storage-width-value').textContent).toBe('231 cm');
      expect(plannedCm()).toBe(231);
      await click(chip('storage-align', 'Sağ'));
      expect(s().storageDraft!.span).toEqual({ width: 2.31, align: 'right' });
      expect(checked('storage-align')).toBe('Sağ');
      await click(chip('storage-align', 'Sol'));
      expect(s().storageDraft!.span!.align).toBe('left');
      // Back to a chosen width from "Tüm duvar" starts at the family's standard.
      await click(chip('storage-width', 'Tüm duvar'));
      await click(chip('storage-width', /cm$/));
      expect(s().storageDraft!.span).toEqual({ width: 2.4, align: 'left' });
    });

    it('creates the chosen width in one undo step; the standard widths per type (sliding 200 cm), a new type decides again', async () => {
      load();
      await render();
      await toStep(2);
      await click(chip('storage-type', 'Sürgülü'));
      expect(s().storageDraft!.span).toEqual({ width: 2, align: 'center' });
      await click(byId('storage-next'));
      await click(byId('storage-next'));
      await click(byId('storage-create'));
      expect(builtCm()).toBe(200);
      expect(s().past).toHaveLength(1);
    });

    it('bölüm count: only buildable counts, the default selected; a choice builds equal narrower bölüm in one undo step; a new width drops an unbuildable count', async () => {
      load();
      await render();
      await toStep(2);
      const labels = () => [...byId('storage-count').querySelectorAll('[role="radio"]')].map((b) => b.textContent);
      expect(labels()).toEqual(['2 bölüm · 120 cm', '3 bölüm · 80 cm', '4 bölüm · 60 cm', '5 bölüm · 48 cm', '6 bölüm · 40 cm']);
      expect(checked('storage-count')).toBe('2 bölüm · 120 cm');
      const named = byId('storage-count-label');
      expect(named.textContent).toBe('Bölüm sayısı');
      expect(byId('storage-count').querySelector('[role="radiogroup"]')!.getAttribute('aria-labelledby')).toBe(named.id);
      expect(s().storageDraft!.span).toEqual({ width: 2.4, align: 'center' });
      await click(chip('storage-count', '3 bölüm · 80 cm'));
      expect(s().storageDraft!.span).toEqual({ width: 2.4, align: 'center', count: 3 });
      expect(plannedCm()).toBe(240);
      expect(byId('storage-fit').textContent).toBe('2,40 m genişliğe 3 bölüm');
      await click(chip('storage-align', 'Sağ'));
      expect(s().storageDraft!.span).toEqual({ width: 2.4, align: 'right', count: 3 });
      await click(byId('storage-next'));
      await click(byId('storage-next'));
      await click(byId('storage-create'));
      expect(mains()).toHaveLength(3);
      expect(builtCm()).toBe(240);
      expect(s().past).toHaveLength(1);
    });

    it('bölüm count: a width that cannot hold the chosen count drops it back to the default; Tüm duvar and a narrow width offer no choice', async () => {
      load();
      await render();
      await toStep(2);
      await click(chip('storage-count', '6 bölüm · 40 cm'));
      for (let k = 0; k < 4; k++) await click(byId('storage-width-dec10'));
      expect(s().storageDraft!.span!.width).toBeLessThan(2.1);
      expect(s().storageDraft!.span!.count).toBeUndefined();
      await click(chip('storage-width', 'Tüm duvar'));
      expect(container.querySelector('[data-testid="storage-count"]')).toBeNull();
    });

    it('the vestiyer standard width is 120 cm', async () => {
      load('vestiyer');
      await render();
      await toStep(2);
      expect(s().storageDraft!.span).toEqual({ width: 1.2, align: 'center' });
    });

    it('two walls: no choice, a note, all the walls fill', async () => {
      load();
      await render();
      await click(wall());
      await click(button(/^Duvar 2 ·/));
      await click(byId('storage-next'));
      expect(byId('storage-width-multi').textContent).toContain('Köşeli yerleşimde');
      expect(container.querySelector('[data-testid="storage-width-stepper"]')).toBeNull();
      expect(s().storageDraft!.span).toBeUndefined();
    });
  });

  it.each([
    ['a ceiling above the template range', 3.4],
    ['a ceiling the template cannot reach', 1.9],
  ])('step 2: %s starts on the template standard height, not "Tavana kadar"', async (_name, ceiling) => {
    load('wardrobe-hinged', ceiling);
    await render();
    await toStep(2);
    expect(checked('storage-height')).toBe('240 cm');
    expect(s().storageDraft!.height).toBe(2.4);
  });

  it('step 2: each control changes the draft: type (clearing the height and the interior), height, "Tavana kadar"', async () => {
    load();
    await render();
    await toStep(2);
    await click(chip('storage-type', 'Sürgülü'));
    expect(s().storageDraft!.preset).toBe('wardrobe-sliding');
    expect(s().storageTool!.preset).toBe('wardrobe-sliding');
    expect(s().storageDraft!.interiorPreset).toBeUndefined();
    await click(chip('storage-height', '240 cm'));
    expect(s().storageDraft!.height).toBe(2.4);
    expect(byId('storage-height-now').textContent).toBe('Yükseklik: 240 cm');
    await click(chip('storage-height', 'Tavana kadar'));
    expect(s().storageDraft!.height).toBe('ceiling');
    expect(checked('storage-height')).toBe('Tavana kadar');
  });

  it('step 3: picture cards of the interior, the default preselected, no skip; a card sets the draft preset', async () => {
    load();
    await render();
    await toStep(3);
    expect(container.textContent).toContain('İçini nasıl kullanacaksın?');
    expect(cardNames()).toEqual(['Askı + çekmece', 'Uzun askı', 'Çift askı', 'Çekmeceli', 'Raflı']);
    expect(checked('storage-presets')).toContain('Askı + çekmece');
    for (const r of radios('storage-presets')) expect(r.querySelector('[data-testid="storage-elevation-thumb"]')).not.toBeNull();
    expect(byId('storage-interior-later').textContent).toBe('Sonra her sütunu tek tek değiştirebilirsin.');
    expect(container.textContent).not.toMatch(/Atla|Sonra karar/);
    expect(s().storageDraft!.interiorPreset).toBeUndefined();
    await click(chip('storage-presets', /^Uzun askı/));
    expect(s().storageDraft!.interiorPreset).toBe('longHang');
    expect(checked('storage-presets')).toContain('Uzun askı');
    // Every bölüm takes it: no "standart düzende kalır" note before Oluştur.
    expect(container.querySelector('[data-testid="storage-preset-skipped"]')).toBeNull();
    // The ghost's plan carries it.
    const plan = s().previewStorage(s().storageDraft!);
    if ('refused' in plan) throw new Error('refused');
    expect(plan.members.filter((m) => m.role === 'main').every((m) => m.config.interior!.bays.every((b) => b.zones.every((z) => z.kind === 'HANG')))).toBe(true);
    // The cards keep drawing the standard module (the picture of a card does not follow the chosen one).
    expect(radios('storage-presets')[0]!.querySelector('svg')!.innerHTML).not.toBe(radios('storage-presets')[1]!.querySelector('svg')!.innerHTML);
  });

  it('step 3: arrow keys move through the cards and choose; one Tab stop', async () => {
    load();
    await render();
    await toStep(3);
    const cards = radios('storage-presets');
    expect(cards.map((c) => c.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    await act(async () => cards[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(s().storageDraft!.interiorPreset).toBe('longHang');
  });

  it('step 3: a bookcase offers its own cards (a preset no module takes is not shown, see storage.tool.store.test); a TV unit only its ready layout', async () => {
    load('bookcase');
    await render();
    await toStep(3);
    expect(cardNames()).toEqual(['Standart', 'Kitaplık', 'Alt kapaklı kitaplık']);
    act(() => root.unmount());
    container.remove();
    load('tv');
    await render();
    await toStep(3);
    expect(cardNames()).toEqual(['Standart']);
    expect(container.textContent).toContain('Bu ünite hazır düzenle gelir');
  });

  it('step 4: the three finish pickers, the summary line, "Oluştur" as the one primary button', async () => {
    load();
    await render();
    await toStep(3);
    await click(chip('storage-presets', /^Uzun askı/));
    await click(byId('storage-next'));
    expect(step()).toBe('4');
    expect(container.textContent).toContain('Kapak, kulp ve gövde');
    expect([...container.querySelectorAll('[data-testid^="picker-row-"]')].map((r) => r.getAttribute('data-testid'))).toEqual(['picker-row-frontFinish', 'picker-row-handle', 'picker-row-carcass']);
    expect(byId('storage-summary-line').textContent).toMatch(/^Kapaklı gardırop · [\d.,]+ m × 259 cm · Uzun askı$/);
    expect(container.querySelector('[data-testid="storage-next"]')).toBeNull();
    expect(byId('storage-create').textContent).toBe('Oluştur');
  });

  it('every step has exactly one primary button, in the sticky footer', async () => {
    load();
    await render();
    for (let n = 1; n <= 4; n++) {
      if (n === 1) await click(wall());
      else await click(byId('storage-next'));
      expect(step()).toBe(String(n));
      const footer = byId('storage-footer');
      expect(footer.className).toContain('sticky');
      expect(footer.querySelectorAll('[data-testid="storage-next"], [data-testid="storage-create"]')).toHaveLength(1);
      expect([...footer.querySelectorAll('button')].filter((b) => /bg-(ink-950|emerald-600)/.test(b.className))).toHaveLength(1);
    }
  });

  it('back navigation: Geri and the stepper\'s done steps go back; the draft survives; focus moves to the step heading; later steps are not buttons', async () => {
    load();
    await render();
    await toStep(3);
    await click(chip('storage-presets', /^Çift askı/));
    await click(byId('storage-next'));
    expect([...byId('storage-stepper').querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Duvar adımına dön', 'Tür ve ölçü adımına dön', 'İç düzen adımına dön']);
    await click(byId('storage-stepper').querySelectorAll('button')[1]!);
    expect(step()).toBe('2');
    expect(s().storageTool!.step).toBe(2);
    expect(document.activeElement?.tagName).toBe('H3');
    expect(s().storageDraft!.interiorPreset).toBe('doubleHang');
    expect(byId('storage-stepper').querySelectorAll('button')).toHaveLength(1);
    await click(byId('storage-back'));
    expect(step()).toBe('1');
    expect(container.textContent).toContain('Dolabın duracağı duvarı seç');
    expect(s().storageDraft!.picks).toHaveLength(1);
  });

  it('un-picking the wall on step 1 keeps the later steps closed', async () => {
    load();
    await render();
    await toStep(2);
    await click(byId('storage-stepper').querySelectorAll('button')[0]!);
    await click(wall());
    expect(byId('storage-next').hasAttribute('disabled')).toBe(true);
    expect(step()).toBe('1');
  });

  it('Oluştur writes the run with the chosen interior in one undo step and lands on the run sheet', async () => {
    load();
    await render();
    await createOnWall('wardrobe-hinged', 'Uzun askı');
    expect(s().scene!.kitchenRuns).toHaveLength(1);
    expect(s().past).toHaveLength(1);
    expect(mains().length).toBeGreaterThan(1);
    for (const i of mains()) expect(i.config!.interior!.bays.every((b) => b.zones.every((z) => z.kind === 'HANG'))).toBe(true);
    expect(s().storageTool!.runId).toBe(s().scene!.kitchenRuns![0]!.id);
    expect(s().storageTool!.step).toBe(1);
    expect(byId('storage-run')).not.toBeNull();
    expect(s().storageDraft).toBeNull();
    // Undo of the creation (the interior included): the run is gone, the draft was spent, so the sheet is back on the walls.
    await act(async () => s().undo());
    expect(members()).toEqual([]);
    expect(container.textContent).toContain('Dolabın duracağı duvarı seç');
  });

  it('"Tavana kadar" with a long hang needs a top box and the summary says so (09m1 review)', async () => {
    load();
    await render();
    await toStep(3);
    await click(chip('storage-presets', /^Uzun askı/));
    await click(byId('storage-next'));
    expect(s().storageDraft!.height).toBe('ceiling');
    expect(byId('storage-topbox-note').textContent).toMatch(/^Tavana kadar için \d+ cm üst dolap eklendi\.$/);
    // Without the long hang there is nothing to say.
    await click(byId('storage-back'));
    await click(chip('storage-presets', /^Askı \+ çekmece/));
    await click(byId('storage-next'));
    expect(container.querySelector('[data-testid="storage-topbox-note"]')).toBeNull();
  });

  it('with the default card nothing is imposed: Devam, Devam, Oluştur builds what the plan without a preset builds', async () => {
    load();
    await render();
    await toStep(2);
    const bare = s().previewStorage({ ...s().storageDraft!, interiorPreset: undefined });
    if ('refused' in bare) throw new Error('refused');
    await click(byId('storage-next'));
    await click(byId('storage-next'));
    await click(byId('storage-create'));
    expect(mains().map((i) => i.config!.interior)).toEqual(bare.members.filter((m) => m.role === 'main').map((m) => m.config.interior));
  });

  it('modules that could not take the chosen layout stay standard and the run sheet says how many', async () => {
    load('bookcase');
    await render();
    await toStep(4);
    // A bookcase has no hanging zone (no card offers it; a draft kept from another type could still hold it).
    await act(async () => s().setStorageDraft({ ...s().storageDraft!, interiorPreset: 'longHang' }));
    await click(byId('storage-create'));
    expect(s().scene!.kitchenRuns).toHaveLength(1);
    expect(byId('storage-note').textContent).toMatch(/^\d+ bölüm bu düzene uymadı; standart düzende bırakıldı\.$/);
    expect(s().past).toHaveLength(1);
  });

  it('a read-only design refuses Oluştur, says so on step 4 and writes nothing', async () => {
    load();
    await render();
    await toStep(4);
    await act(async () => useEditorStore.setState({ readOnly: true }));
    await click(byId('storage-create'));
    expect(byId('storage-refusal').textContent).not.toBe('');
    expect(s().scene!.kitchenRuns ?? []).toEqual([]);
    expect(s().past).toHaveLength(0);
    expect(byId('storage-live').textContent).toBe(byId('storage-refusal').textContent);
  });

  it.each([
    ['wardrobe-sliding', 'Sürgülü', /^gardirop-surgulu/],
    ['wardrobe-open', 'Açık', /^gardirop-acik$/],
  ] as const)('creates the %s type from the wardrobe card', async (preset, label, seed) => {
    load();
    await render();
    await createOnWall(preset);
    expect(label).toBeTruthy();
    expect(mains().length).toBeGreaterThan(0);
    for (const i of mains()) expect(seedKeys[i.productId]).toMatch(seed);
  });

  it.each([
    ['bookcase', 'Kitaplığı ayarla', 'kitaplik'],
    ['tv', 'TV ünitesini ayarla', 'tv-unitesi'],
    ['vestiyer', 'Vestiyeri ayarla', 'vestiyer'],
  ] as const)('%s: its own setup, no wardrobe types, its template on the wall', async (preset, heading, seed) => {
    load(preset);
    await render();
    await toStep(2);
    expect(container.textContent).toContain(heading);
    expect(byId('storage-type')).toBeNull();
    await click(byId('storage-next'));
    await click(byId('storage-next'));
    await click(byId('storage-create'));
    for (const i of mains()) expect(seedKeys[i.productId]).toBe(seed);
    expect(mains().length).toBeGreaterThan(0);
  });
});

describe('StorageSheet: the wardrobe editor (09m2)', () => {
  const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
  const tab = (name: string) => byId(`storage-tab-${name}`);
  const zone = (k: string) => byId(`storage-zone-${k}`);
  const notice = () => byId('storage-interior-notice').textContent;
  const interiorOf = (i: PlacedItem) => i.config!.interior ?? null;

  beforeEach(async () => {
    load();
    await render();
    await createOnWall();
  });

  it('opens on İç düzen with "Tümü": the strip, the tabs, the pinned elevation and the hint', () => {
    expect(byId('storage-run').getAttribute('data-scope')).toBe('all');
    expect(tab('interior').getAttribute('aria-selected')).toBe('true');
    expect(byId('storage-tabs').getAttribute('role')).toBe('tablist');
    const strip = [...byId('storage-module-strip').querySelectorAll('[role="radio"]')];
    expect(strip).toHaveLength(1 + members().length);
    expect(strip[0]!.getAttribute('aria-checked')).toBe('true');
    expect(strip[0]!.textContent).toContain('Tümü');
    expect(byId('storage-scope-hint').textContent).toBe('Tüm bölümlere uygulanır');
    expect(byId('storage-select-hint').textContent).toBe('Değiştirmek istediğin alana dokun');
    // The elevation lives in the sticky block (it does not scroll away), the sticky footer has the three controls.
    expect(byId('storage-pin-slot').contains(byId('storage-elevation'))).toBe(true);
    expect(byId('storage-footer').textContent).toContain('Bitti');
    expect(byId('storage-summary-heading').textContent).toMatch(/Gardırop · [\d.,]+ m · \d+ cm · \d+ bölüm/);
  });

  it('labels the cells inside: the kind and the size with the unit, or the size alone in a narrow cell', () => {
    const labels = [...container.querySelectorAll('[data-testid^="storage-cell-label-"]')].map((n) => n.textContent);
    expect(labels.some((l) => /^Askı(?: · )?\d+ cm$/.test(l ?? ''))).toBe(true);
    // 09m3 review: every label that is drawn carries its size with the unit
    expect(labels.every((l) => /\d+ cm$/.test(l ?? ''))).toBe(true);
  });

  it('a strip chip selects the bölüm in the scene and scopes the editor ("Sadece 2. bölüm"); Tümü goes back', async () => {
    const second = members()[1]!;
    await click(byId(`storage-strip-${second.id}`));
    expect(s().selectedId).toBe(second.id);
    expect(byId('storage-run').getAttribute('data-scope')).toBe('one');
    expect(byId('storage-scope-hint').textContent).toBe('Sadece 2. bölüm');
    await click(byId('storage-strip-all'));
    expect(s().selectedId).toBeNull();
    expect(byId('storage-scope-hint').textContent).toBe('Tüm bölümlere uygulanır');
  });

  it('the strip is one radio group with arrow keys that choose', async () => {
    const all = byId('storage-strip-all');
    key(all, 'ArrowRight');
    expect(s().selectedId).toBe(members()[0]!.id);
    key(byId(`storage-strip-${members()[0]!.id}`), 'ArrowLeft');
    expect(s().selectedId).toBeNull();
  });

  it('the tabs switch panels with the arrow keys; the tab is view state (nothing written, no undo)', async () => {
    const before = s().scene;
    const past = s().past.length;
    key(tab('interior'), 'ArrowRight');
    expect(s().storageTool!.tab).toBe('look');
    expect(byId('storage-panel-look').hidden).toBe(false);
    expect(byId('storage-panel-interior').hidden).toBe(true);
    expect(container.querySelector('[data-testid="storage-elevation"]')).toBeNull();
    key(tab('look'), 'ArrowRight');
    expect(byId('storage-size')).not.toBeNull();
    expect(s().scene).toBe(before);
    expect(s().past).toHaveLength(past);
  });

  it('"Tümü": a change on a zone goes to every module in ONE undo step; the elevation stays after selecting', async () => {
    const past = s().past.length;
    await click(zone('b1z1'));
    expect(byId('storage-zone-panel')).not.toBeNull();
    expect(byId('storage-pin-slot').contains(byId('storage-elevation'))).toBe(true);
    const n0 = interiorOf(mains()[0]!)!.bays[0]!.zones[0]!.n;
    await click(byId('storage-count-plus'));
    for (const i of mains()) expect(interiorOf(i)!.bays[0]!.zones[0]!.n).toBe(n0! + 1);
    expect(s().past).toHaveLength(past); // a stepper chain is one entry once it settles
    expect(byId('storage-live').textContent).toBe('Tüm bölümlere uygulandı');
  });

  it('"Tümü": a module of another shape is skipped, counted and announced', async () => {
    const [, second] = mains();
    const v = second!.config!.interior!;
    await act(async () => {
      s().setModuleConfig(second!.id, { interior: { ...v, bays: v.bays.map((b, k) => (k === 0 ? { ...b, zones: b.zones.slice(0, -1).map((z, zi, all) => (zi === all.length - 1 ? { ...z, h: undefined } : z)) } : b)) } });
    });
    await act(async () => s().flushRunSteps());
    const shape = interiorOf(mains()[1]!)!.bays[0]!.zones.length;
    if (shape === interiorOf(mains()[0]!)!.bays[0]!.zones.length) return; // the template refused the reshape: nothing to skip
    await click(zone('b1z1'));
    await click(byId('storage-count-plus'));
    expect(notice()).toBe('1 bölümde uygulanamadı');
    expect(byId('storage-live').textContent).toMatch(/uygulandı, 1 bölümde uygulanamadı/);
  });

  it('a read-only design writes nothing from the editor', async () => {
    await click(zone('b1z1'));
    const before = s().scene;
    await act(async () => useEditorStore.setState({ readOnly: true }));
    await click(byId('storage-count-plus'));
    expect(s().scene).toBe(before);
    await act(async () => useEditorStore.setState({ readOnly: false }));
  });

  it('the ready layouts apply to every bölüm with Tümü', async () => {
    // At "Tavana kadar" a long hang would need a taller door set than the engine allows: the card is shown disabled, saying a top cupboard is needed.
    const card = byId('storage-editor-preset-longHang');
    expect(card.getAttribute('aria-disabled')).toBe('true');
    expect(byId('storage-editor-preset-needs-longHang').textContent).toBe('Üst dolap gerekir');
    const pastBefore = s().past.length;
    await click(card);
    expect(s().past).toHaveLength(pastBefore); // a disabled card does nothing
    // One tap on "Üst dolap ekle" adds the top cupboard and applies the layout: one undo step.
    await click(byId('storage-editor-preset-addbox-longHang'));
    for (const i of mains()) {
      expect(Number(i.config!.options.topBox)).toBeGreaterThan(0);
      expect(interiorOf(i)!.bays.every((b) => b.zones.every((z) => z.kind === 'HANG'))).toBe(true);
    }
    expect(s().past).toHaveLength(pastBefore + 1);
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    await act(async () => void s().undo());
    for (const i of mains()) expect(i.config!.options.topBox ?? 0).toBe(0);
    await act(async () => void s().setStorageRun(s().storageTool!.runId!, { height: 2.2 }));
    await click(byId('storage-editor-preset-longHang'));
    for (const i of mains()) expect(interiorOf(i)!.bays.every((b) => b.zones.every((z) => z.kind === 'HANG'))).toBe(true);
    expect(s().past).toHaveLength(3); // create, height, the layout: one step each
  });

  it('İç düzen: "LED aydınlatma" turns the priced LED option on for every bölüm (one undo step), and off for one selected bölüm (CV3-09r-6)', async () => {
    const toggle = () => byId('storage-led-toggle') as HTMLInputElement;
    expect(byId('storage-led').textContent).toContain('LED aydınlatma');
    expect(toggle().checked).toBe(false);
    const past = s().past.length;
    await click(toggle());
    for (const i of mains()) expect(i.config!.interior!.led).toBe(true);
    expect(s().past).toHaveLength(past + 1);
    expect(toggle().checked).toBe(true);
    const [first, second] = mains();
    await click(byId(`storage-strip-${second!.id}`));
    await click(toggle());
    expect(mains().find((i) => i.id === second!.id)!.config!.interior).not.toHaveProperty('led');
    expect(mains().find((i) => i.id === first!.id)!.config!.interior!.led).toBe(true);
  });

  it('Görünüm: the finish rows open the picker (no scope switch: the strip decides) and write the run look', async () => {
    await click(tab('look'));
    await click(container.querySelector('[data-testid="picker-row-carcass"]')!);
    expect(s().kitchenPicker).toMatchObject({ kind: 'carcass', scope: 'run', tool: 'storage', runId: s().storageTool!.runId });
    const r = s().setLook({ runId: s().storageTool!.runId! }, { carcass: 'oak-light' });
    expect(r.ok).toBe(true);
    for (const i of mains()) expect(i.config!.carcass).toBe('oak-light');
  });

  it('Görünüm with one bölüm: a picker choice and the chips change that bölüm only, one undo step each (CV3-09m)', async () => {
    const [first, second] = members();
    await click(byId(`storage-strip-${second!.id}`));
    await click(tab('look'));
    const past = s().past.length;
    await click(chip('storage-front-style', 'Çerçeveli'));
    expect(mains().map((i) => i.config!.options.frontStyle)).toEqual(['flat', 'shaker']);
    expect(s().past).toHaveLength(past + 1);
    await click(container.querySelector('[data-testid="picker-row-frontFinish"]')!);
    expect(s().kitchenPicker).toMatchObject({ kind: 'frontFinish', scope: 'module', moduleId: second!.id });
    // The picker (mounted by the editor shell) applies a module-scoped choice with `setModuleConfig`.
    await act(async () => void s().setModuleConfig(second!.id, { frontFinish: 'mel-anthracite' }));
    const fronts = mains().map((i) => i.config!.frontFinish);
    expect(fronts[0]).toBe(first!.config!.frontFinish);
    expect(fronts[1]).toBe('mel-anthracite');
    expect(s().past).toHaveLength(past + 2);
  });

  it('Görünüm names its scope and brings a bölüm back to the wardrobe look in one undo step (CV3-09m)', async () => {
    const [first, second] = members();
    await click(tab('look'));
    expect(byId('storage-look-scope').textContent).toBe('Tüm bölümler değişir');
    expect(container.querySelector('[data-testid="storage-look-reset"]')).toBeNull();
    await click(byId(`storage-strip-${second!.id}`));
    expect(byId('storage-look-scope').textContent).toBe('Sadece 2. bölüm değişir');
    expect(container.querySelector('[data-testid="storage-look-reset"]')).toBeNull();
    await act(async () => void s().setModuleConfig(second!.id, { frontFinish: 'mel-anthracite', options: { metal: 'bronze' } }));
    const past = s().past.length;
    await click(byId('storage-look-reset'));
    const [a, b] = mains();
    expect(b!.config!.frontFinish).toBe(a!.config!.frontFinish);
    expect(b!.config!.options.metal).toBe(a!.config!.options.metal);
    expect(a!.config!.frontFinish).toBe(first!.config!.frontFinish);
    expect(s().past).toHaveLength(past + 1);
    expect(container.querySelector('[data-testid="storage-look-reset"]')).toBeNull();
    await act(async () => void s().undo());
    expect(mains()[1]!.config!.frontFinish).toBe('mel-anthracite');
  });

  it('Görünüm hides Dolabın görünümüne dön while the editor is read-only or an AI run is in flight', async () => {
    const [, second] = members();
    await click(tab('look'));
    await click(byId(`storage-strip-${second!.id}`));
    await act(async () => void s().setModuleConfig(second!.id, { frontFinish: 'mel-anthracite' }));
    expect(container.querySelector('[data-testid="storage-look-reset"]')).not.toBeNull();
    for (const locked of [{ readOnly: true }, { aiPhase: 'pending' as const }]) {
      await act(async () => useEditorStore.setState(locked));
      expect(container.querySelector('[data-testid="storage-look-reset"]')).toBeNull();
      await act(async () => useEditorStore.setState({ readOnly: false, aiPhase: 'idle' }));
      expect(container.querySelector('[data-testid="storage-look-reset"]')).not.toBeNull();
    }
  });

  it('Görünüm: front style and metal change the run; the glass colour shows only with a glass front; decor sits under "Daha fazla seçenek"', async () => {
    await click(tab('look'));
    expect(container.querySelector('[data-testid="storage-glass"]')).toBeNull();
    // 09m3: every front-style chip carries its own picture
    const pics = [...container.querySelectorAll('[data-testid="storage-front-style"] [role="radio"] svg')].map((p) => p.getAttribute('data-testid'));
    expect(pics).toEqual(['front-style-flat', 'front-style-shaker', 'front-style-fluted', 'front-style-cane']);
    await click(chip('storage-front-style', 'Çerçeveli'));
    for (const i of mains()) expect(i.config!.options.frontStyle).toBe('shaker');
    await click(chip('storage-metal', 'Bronz'));
    for (const i of mains()) expect(i.config!.options.metal).toBe('bronze');
    const decor = byId('storage-decor') as HTMLInputElement;
    await click(decor);
    for (const i of mains()) expect(i.config!.options.decor).toBe('none');
    // A glass front somewhere brings the glass colour.
    await act(async () => {
      const first = mains()[0]!;
      s().setModuleConfig(first.id, { interior: { ...first.config!.interior!, bays: first.config!.interior!.bays.map((b, k) => (k === 0 ? { ...b, zones: b.zones.map((z, zi) => (zi === 0 ? { ...z, front: 'GLASS' as const } : z)) } : b)) } });
    });
    if (mains()[0]!.config!.interior!.bays[0]!.zones[0]!.front === 'GLASS') {
      expect(byId('storage-glass')).not.toBeNull();
      await click(chip('storage-glass', 'Füme'));
      expect(mains()[0]!.config!.options.glassTint).toBe('fume');
    }
  });

  it('Ölçüler with Tümü: height chips ("Tavana kadar" first), depth; a change reaches every module; the note counts skipped ones', async () => {
    await click(tab('size'));
    expect(radios('storage-height')[0]!.textContent).toBe('Tavana kadar');
    expect(checked('storage-height')).toBe('Tavana kadar');
    await click(chip('storage-height', '220 cm'));
    for (const i of mains()) expect(i.config!.height).toBe(2.2);
    await click(chip('storage-height', 'Tavana kadar'));
    for (const i of mains()) expect(i.config!.height).toBeCloseTo(2.59, 6);
    await click(chip('storage-depth', '65 cm'));
    for (const i of mains()) expect(i.config!.depth).toBe(0.65);
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    // Rarer options are behind "Daha fazla seçenek".
    await click(chip('storage-top-box', '40 cm'));
    for (const i of mains()) expect(i.config!.options.topBox).toBe(400);
    expect(byId('storage-size-more')).not.toBeNull();
    // On "Tümü" there is no pointer to "Tümü"; it is shown with one bölüm selected.
    expect(container.querySelector('[data-testid="storage-size-all-hint"]')).toBeNull();
  });

  it('Ölçüler: a ceiling a module cannot take says so', async () => {
    await click(tab('size'));
    useEditorStore.setState((st) => ({ room: { ...st.room!, ceilingHeight: 1.9 } }));
    await click(chip('storage-height', 'Tavana kadar'));
    expect(byId('storage-note').textContent).toMatch(/bölüm bu değeri almadı/);
  });

  it('Ölçüler with one bölüm: its width chips, the refusals said once; position and type under "Daha fazla seçenek"', async () => {
    await click(byId(`storage-strip-${members()[0]!.id}`));
    await click(tab('size'));
    expect(byId('storage-size-all-hint').textContent).toMatch(/Tümü'nden değişir/);
    expect(byId('storage-size-one')).not.toBeNull();
    expect(container.querySelector('[data-testid="storage-height"]')).toBeNull();
    expect(byId('kitchen-width-stepper')).not.toBeNull();
    // No sentence under a disabled chip; at most one shared line.
    expect(container.querySelectorAll('[data-testid="storage-size-one"] [role="radiogroup"] + span').length).toBe(0);
    expect(byId('storage-size-one-more')).not.toBeNull();
    expect(byId('storage-remove-section')).not.toBeNull();
  });

  it('"Kapakları aç" opens, then reads "Kapakları kapat" and closes', async () => {
    const id = mains()[0]!.id;
    await act(async () => {
      for (const m of mains()) useStorageView.getState().register(m.id, [{ key: `door-${m.id}`, kind: 'HINGE', partKeys: [], zones: [] }]);
    });
    expect(byId('storage-doors').textContent).toBe('Kapakları aç');
    await click(byId('storage-doors'));
    expect(useStorageView.getState().order).toContain(id);
    expect(byId('storage-doors').textContent).toBe('Kapakları kapat');
    await click(byId('storage-doors'));
    expect(useStorageView.getState().order).toEqual([]);
  });

  it('"Bölüm ekle" opens the module picker for the storage line', async () => {
    await click(tab('size'));
    await click(byId('kitchen-add-module'));
    expect(s().kitchenModulePicker).toBe(true);
    expect(s().storageTool).not.toBeNull();
  });

  it('"Bitti" closes the sheet; "Yeni dolap ekle" goes back to the walls', async () => {
    await click(tab('size'));
    await click(byId('storage-new-run'));
    expect(s().storageTool!.runId).toBeNull();
    expect(container.textContent).toContain('Dolabın duracağı duvarı seç');
  });

  it('"Bitti" calls the sheet close', async () => {
    await click(byId('storage-done'));
    expect(s().sheet).toBeNull();
  });

  it('44 px targets: tabs, chips and footer buttons are h-11', async () => {
    await act(async () => useStorageView.getState().register(mains()[0]!.id, [{ key: 'd', kind: 'HINGE', partKeys: [], zones: [] }]));
    for (const r of container.querySelectorAll('[role="tab"], [data-testid^="storage-strip-"]')) expect(r.className).toContain('h-11');
    expect(byId('storage-done').className).toContain('h-11');
    expect(byId('storage-doors').className).toContain('h-11');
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

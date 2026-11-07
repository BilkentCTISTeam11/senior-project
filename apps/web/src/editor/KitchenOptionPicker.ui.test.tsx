// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { testI18n } from '../test-i18n';
import { useEditorStore } from './editor.store';
import { editorKeydown } from './editorShortcuts';
import { KitchenLookRow } from './KitchenLookRow';
import { ANNOUNCE_DEBOUNCE_MS, columnsFor, deltaText, KitchenOptionPicker } from './KitchenOptionPicker';
import { KitchenModuleSheet } from './KitchenModuleSheet';
import { pickerStats, type KitchenPickerTarget } from './kitchenPickerData';
import { displayTry, priceOfScene } from './kitchenPrice';
import { applyModuleLook } from './kitchenLook';
import { LINE_ID, lineCatalog, lineProducts } from './three/cabinetTestKit';

/** CV3-05a5b: the option picker, its rows and their a11y. K2 (an L), plus a slotted guest and one module that refuses. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(3, 2.4), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const templates = lineCatalog();
const products = lineProducts();
const s = () => useEditorStore.getState();
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;
let ids: { host: string; broken: string; other: string; runId: string };
const frontKinds = (id: string) => templates.get(s().scene!.items.find((i) => i.id === id)!.productId)!.revisions.get(1)!.finishKinds.includes('frontFinish');

async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
}
const click = (el: Element) => act(() => (el as HTMLElement).click());
const press = (el: Element, key: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
const cards = () => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"][data-card]')];
const card = (id: string) => container.querySelector<HTMLButtonElement>(`[data-card="${id}"]`)!;
const text = (id: string) => container.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
const nameOf = (el: Element) => el.getAttribute('aria-labelledby')!.split(' ').map((id) => document.getElementById(id)!.textContent).join(' ');
const target = (extra: Partial<KitchenPickerTarget> = {}): KitchenPickerTarget => ({ kind: 'frontFinish', scope: 'kitchen', runId: ids.runId, moduleId: ids.host, ...extra });

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  i18n = await testI18n('tr');
  s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products, templates, customFurnitureEnabled: true });
  useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
  expect(s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } }).ok).toBe(true);
  const scene = s().scene!;
  const members = scene.items.filter((i) => i.runId !== undefined && i.config?.frontFinish && frontKinds(i.id));
  const [host, broken, other] = members;
  const items = scene.items
    .map((i) => (i.id === broken!.id ? { ...i, config: { ...i.config!, width: 9 } } : i))
    .concat({ ...host!, id: 'guest', slot: { hostItemId: host!.id, key: 'oven' }, config: { ...host!.config!, frontFinish: 'walnut' } });
  useEditorStore.setState({ scene: { ...scene, items }, past: [], future: [], runNotice: null });
  ids = { host: host!.id, broken: broken!.id, other: other!.id, runId: host!.runId! };
});
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useEditorStore.setState({ runDrag: null, kitchenPicker: null, kitchenModule: null });
});

describe('cards and deltas', () => {
  it('one card per visible option; its name is the label plus the delta, read once; the selected card says Seçili', async () => {
    await render(<KitchenOptionPicker target={target()} />);
    const visible = [...templates.values()][0]!.lineOptions.frontFinish.filter((o) => !o.hidden);
    expect(cards()).toHaveLength(visible.length);
    expect(card('white-matt').getAttribute('aria-checked')).toBe('true');
    expect(nameOf(card('white-matt'))).toBe('Mat beyaz Seçili');
    const dear = nameOf(card('lake-green-deep'));
    expect(dear).toMatch(/^Koyu yeşil lake \+₺[\d.]+$/);
    expect(dear.match(/₺/g)).toHaveLength(1);
    expect(nameOf(card('white-gloss'))).toMatch(/Dahil$/);
    expect(text('kitchen-picker-total')).toMatch(/^Mutfak toplamı yaklaşık ₺[\d.]+–₺[\d.]+Tahmini.*KDV dahil$/s);
  });

  it('a tap applies at once as ONE undo step; the shown delta equals the real change of the total (slotted guest and refused module in the kitchen)', async () => {
    await render(<KitchenOptionPicker target={target()} />);
    const before = priceOfScene(s(), s().scene!).mid;
    const shown = card('lake-green-deep').querySelector('[id*="-d-"]')!.textContent;
    await click(card('lake-green-deep'));
    expect(s().past).toHaveLength(1);
    const after = priceOfScene(s(), s().scene!).mid;
    expect(after).toBeGreaterThan(before);
    expect(shown).toBe(deltaText(i18n.t.bind(i18n) as never, after - before));
    // The guest and the module that refuses keep their finish; the picker stays open, and the refusing module makes the scope "Karışık".
    expect(s().scene!.items.find((i) => i.id === 'guest')!.config!.frontFinish).toBe('walnut');
    expect(s().scene!.items.find((i) => i.id === ids.broken)!.config!.frontFinish).not.toBe('lake-green-deep');
    expect(text('kitchen-picker-current')).toBe('Şimdiki: Karışık');
    expect(nameOf(card('white-matt'))).toMatch(/−₺[\d.]+$/);
    act(() => s().undo());
    expect(priceOfScene(s(), s().scene!).mid).toBe(before);
  });

  it('handle, carcass and worktop pickers: delta == total change for each', async () => {
    for (const [kind, option] of [['handle', 'bar-gold'], ['carcass', 'black-matt'], ['worktop', 'porcelain-marble']] as const) {
      act(() => root?.unmount());
      container?.remove();
      await render(<KitchenOptionPicker target={target({ kind })} />);
      const before = priceOfScene(s(), s().scene!).mid;
      const shown = card(option).querySelector('[id*="-d-"]')!.textContent;
      await click(card(option));
      const after = priceOfScene(s(), s().scene!).mid;
      expect(after).not.toBe(before);
      expect(shown).toBe(deltaText(i18n.t.bind(i18n) as never, after - before));
    }
  });

  it('display rounding and KDV are display only: ₺50 deltas, ₺100 totals, ×1.20', () => {
    expect(displayTry(100_000, 50)).toBe(1200);
    expect(displayTry(2_000, 50)).toBe(0);
    expect(displayTry(-25_000, 50)).toBe(-300);
    expect(columnsFor(320)).toBe(3);
    expect(columnsFor(100)).toBe(1);
  });
});

describe('scope, "Karışık", "Diziyle aynı", refusal', () => {
  it('the scope radio switches the baseline, the total and what a tap changes (module only)', async () => {
    await render(<KitchenOptionPicker target={target({ scope: 'module' })} />);
    const group = [...container.querySelectorAll('[role="radiogroup"]')][0]!;
    expect([...group.querySelectorAll('[role="radio"]')].map((r) => r.textContent)).toEqual(['Tüm mutfak', 'Bu dizi', 'Bu modül']);
    expect(text('kitchen-picker-total')).toMatch(/^Modül toplamı/);
    const moduleTotal = text('kitchen-picker-total');
    await click([...group.querySelectorAll('[role="radio"]')][0]!);
    expect(text('kitchen-picker-total')).toMatch(/^Mutfak toplamı/);
    expect(text('kitchen-picker-total')).not.toBe(moduleTotal);
    await click([...group.querySelectorAll('[role="radio"]')][2]!);
    await click(card('oak-light'));
    const changed = s().scene!.items.filter((i) => i.config?.frontFinish === 'oak-light').map((i) => i.id);
    expect(changed).toEqual([ids.host]);
  });

  it('the worktop picker offers no module scope', async () => {
    await render(<KitchenOptionPicker target={target({ kind: 'worktop', scope: 'run' })} />);
    const group = [...container.querySelectorAll('[role="radiogroup"]')][0]!;
    expect([...group.querySelectorAll('[role="radio"]')].map((r) => r.textContent)).toEqual(['Tüm mutfak', 'Bu dizi']);
  });

  it('mixed scope reads "Karışık", nothing is checked, deltas are against the most common value; "Diziyle aynı" leads in module scope', async () => {
    expect(s().setModuleConfig(ids.other, { frontFinish: 'oak-light' }).ok).toBe(true);
    await render(<KitchenOptionPicker target={target()} />);
    expect(text('kitchen-picker-current')).toBe('Şimdiki: Karışık');
    expect(cards().filter((c) => c.getAttribute('aria-checked') === 'true')).toHaveLength(0);
    expect(nameOf(card('white-matt'))).toMatch(/Dahil$/);
    // The delta is relative to the baseline "all white-matt": equals price(all oak-light) − price(all white-matt).
    const scene = s().scene!;
    const norm = (id: string) => {
      let sc = scene;
      for (const m of scene.items.filter((i) => i.runId && i.config && !i.slot && frontKinds(i.id))) {
        const out = applyModuleLook(sc, templates, m.id, { frontFinish: id });
        if (!('key' in out)) sc = out;
      }
      return priceOfScene(s(), sc).mid;
    };
    expect(nameOf(card('oak-light'))).toContain(deltaText(i18n.t.bind(i18n) as never, norm('oak-light') - norm('white-matt')));
    act(() => root.unmount());
    container.remove();
    await render(<KitchenOptionPicker target={target({ scope: 'module', moduleId: ids.host })} />);
    expect(cards()[0]!.getAttribute('data-card')).toBe('white-matt');
    act(() => root.unmount());
    container.remove();
    await render(<KitchenOptionPicker target={target({ scope: 'module', moduleId: ids.other })} />);
    expect(cards()[0]!.getAttribute('data-card')).toBe('__run');
    expect(nameOf(cards()[0]!)).toMatch(/^Diziyle aynı: Mat beyaz/);
    await click(cards()[0]!);
    expect(s().scene!.items.find((i) => i.id === ids.other)!.config!.frontFinish).toBe('white-matt');
  });

  it('a module that refuses leaves every card aria-disabled but focusable, with the reason; a click changes nothing', async () => {
    await render(<KitchenOptionPicker target={target({ scope: 'module', moduleId: ids.broken })} />);
    const c = card('oak-light');
    expect(c.getAttribute('aria-disabled')).toBe('true');
    expect(c.disabled).toBe(false);
    expect(document.getElementById(c.getAttribute('aria-describedby')!)!.textContent).toBe('Bu seçenek bu modül için uygun değil.');
    const before = s().scene;
    await click(c);
    expect(s().scene).toBe(before);
  });

  it('the row shows the current choice or "Karışık" and opens the picker', async () => {
    await render(<KitchenLookRow target={{ kind: 'frontFinish', scope: 'kitchen' }} />);
    const row = () => container.querySelector<HTMLButtonElement>('[data-testid="picker-row-frontFinish"]')!;
    expect(row().textContent).toBe('KapakMat beyaz');
    expect(nameOf(row())).toBe('Kapak Mat beyaz');
    act(() => void s().setModuleConfig(ids.other, { frontFinish: 'walnut' }));
    expect(row().textContent).toBe('KapakKarışık');
    await click(row());
    expect(s().kitchenPicker).toEqual({ kind: 'frontFinish', scope: 'kitchen' });
  });

  it('the setup draft: no scope, no price, a tap writes the draft look', async () => {
    useEditorStore.setState({ kitchenDraft: { picks: [], fridge: { kind: 'SOLO', width: 0.7 }, look: { frontFinish: 'white-matt', handle: 'bar-steel', carcass: 'white', worktop: 'oak' } } as never });
    await render(<KitchenOptionPicker target={{ kind: 'frontFinish', scope: 'kitchen', draft: true }} />);
    expect(container.querySelector('[data-testid="kitchen-picker-total"]')).toBeNull();
    expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(1);
    expect(nameOf(card('walnut'))).toBe('Ceviz');
    await click(card('walnut'));
    expect(s().kitchenDraft!.look!.frontFinish).toBe('walnut');
    expect(s().past).toHaveLength(0);
  });
});

describe('keyboard, close, Esc order, live region', () => {
  it('one Tab stop; arrows move by the measured column count, Home / End; Enter chooses', async () => {
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: (e: unknown[]) => void) {}
      observe(el: Element) { if (el.getAttribute('data-testid') === 'kitchen-picker-grid') this.cb([{ contentRect: { width: 320 } }]); }
      disconnect() {}
    });
    await render(<KitchenOptionPicker target={target()} />);
    const list = cards();
    expect(list.filter((c) => c.tabIndex === 0)).toHaveLength(1);
    expect(list[0]!.tabIndex).toBe(0);
    act(() => list[0]!.focus());
    press(list[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(list[3]);
    press(list[3]!, 'ArrowRight');
    expect(document.activeElement).toBe(list[4]);
    press(list[4]!, 'ArrowUp');
    expect(document.activeElement).toBe(list[1]);
    press(list[1]!, 'End');
    expect(document.activeElement).toBe(list.at(-1));
    press(list.at(-1)!, 'Home');
    expect(document.activeElement).toBe(list[0]);
    expect(list.filter((c) => c.tabIndex === 0)).toEqual([list[0]]);
    expect(s().past).toHaveLength(0);
    await click(list[2]!);
    expect(s().past).toHaveLength(1);
  });

  it('the sheet X (44 px) closes the picker; focus returns to the opener row', async () => {
    await render(
      <>
        <KitchenLookRow target={{ kind: 'handle', scope: 'kitchen' }} />
        {s().kitchenPicker && <KitchenOptionPicker target={s().kitchenPicker!} />}
      </>,
    );
    const row = container.querySelector<HTMLButtonElement>('[data-testid="picker-row-handle"]')!;
    row.focus();
    act(() => s().openKitchenPicker({ kind: 'handle', scope: 'kitchen' }));
    await act(async () => root.render(<I18nextProvider i18n={i18n}><KitchenLookRow target={{ kind: 'handle', scope: 'kitchen' }} /><KitchenOptionPicker target={s().kitchenPicker!} /></I18nextProvider>));
    const x = document.querySelector<HTMLButtonElement>('[data-testid="kitchen-picker-sheet"] button[aria-label="Kapat"], [role="dialog"] button[aria-label="Kapat"]')!;
    expect(x.className).toContain('size-11');
    await click(x);
    expect(s().kitchenPicker).toBeNull();
    await act(async () => root.render(<I18nextProvider i18n={i18n}><KitchenLookRow target={{ kind: 'handle', scope: 'kitchen' }} /></I18nextProvider>));
    expect(document.activeElement).toBe(row);
  });

  it('Esc closes the picker before the module sheet, then the module sheet, then the kitchen sheet', async () => {
    const key = (k: string) => editorKeydown(new KeyboardEvent('keydown', { key: k }), () => undefined);
    useEditorStore.setState({ sheet: 'kitchen' });
    act(() => s().openKitchenModule(ids.host));
    act(() => s().openKitchenPicker(target({ scope: 'module' })));
    key('Escape');
    expect(s().kitchenPicker).toBeNull();
    expect(s().kitchenModule).toBe(ids.host);
    key('Escape');
    expect(s().kitchenModule).toBeNull();
    expect(s().sheet).toBe('kitchen');
    key('Escape');
    expect(s().sheet).toBeNull();
    // From inside the picker the dialog handles it and the module sheet underneath stays.
    act(() => s().openKitchenModule(ids.host));
    await render(<><KitchenModuleSheet id={ids.host} /><KitchenOptionPicker target={target({ scope: 'module' })} /></>);
    act(() => s().openKitchenPicker(target({ scope: 'module' })));
    const dialogs = container.ownerDocument.querySelectorAll('[data-kitchen-picker] [role="dialog"]');
    await act(async () => void dialogs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(s().kitchenPicker).toBeNull();
    expect(s().kitchenModule).toBe(ids.host);
  });

  it('the live region says the result once, debounced; the same text twice is not spoken again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await render(<KitchenOptionPicker target={target()} />);
    expect(text('kitchen-picker-live')).toBe('');
    await click(card('lake-green-deep'));
    expect(text('kitchen-picker-live')).toBe('');
    await act(async () => void vi.advanceTimersByTime(ANNOUNCE_DEBOUNCE_MS + 10));
    expect(text('kitchen-picker-live')).toMatch(/^Kapak: Koyu yeşil lake uygulandı, \+₺[\d.]+\./);
    // Tapping another then back within the debounce speaks only the last text.
    await click(card('white-matt'));
    await click(card('lake-green-deep'));
    await act(async () => void vi.advanceTimersByTime(ANNOUNCE_DEBOUNCE_MS + 10));
    expect(text('kitchen-picker-live')).toMatch(/uygulandı/);
  });
});

describe('perf: frozen during a run drag', () => {
  it('no price evaluation and no render while a run drag writes the scene', async () => {
    await render(<KitchenOptionPicker target={target()} />);
    const settled = pickerStats.evaluations;
    const shown = text('kitchen-picker-total');
    act(() => useEditorStore.setState({ runDrag: {} as never }));
    for (let k = 0; k < 5; k++) {
      act(() => useEditorStore.setState({ scene: { ...s().scene!, items: s().scene!.items.map((i) => (i.id === ids.host ? { ...i, runOffset: (i.runOffset ?? 0) + 0.01 * (k + 1) } : i)) } }));
    }
    expect(pickerStats.evaluations).toBe(settled);
    expect(text('kitchen-picker-total')).toBe(shown);
    act(() => useEditorStore.setState({ runDrag: null }));
    expect(pickerStats.evaluations).toBeGreaterThan(settled);
  });
});

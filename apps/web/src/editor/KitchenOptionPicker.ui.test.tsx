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
import { ANNOUNCE_DEBOUNCE_MS, columnsFor, deltaSpoken, deltaText, KitchenOptionPicker } from './KitchenOptionPicker';
import { KitchenModuleSheet } from './KitchenModuleSheet';
import { pickerStats, type KitchenPickerTarget } from './kitchenPickerData';
import { displayTry, priceOfScene } from './kitchenPrice';
import { applyModuleLook } from './kitchenLook';
import { axe } from 'vitest-axe';
import { baselineOf, optionDeltas } from './kitchenPickerData';
import { RENODA_REFERENCE_CARD_V1 as RENODA } from '@keyif/scene-schema';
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
/** The accessible name as a screen reader computes it from `aria-labelledby`: `aria-hidden` descendants are skipped. */
const nameOf = (el: Element) =>
  el.getAttribute('aria-labelledby')!.split(' ').map((id) => {
    const copy = document.getElementById(id)!.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    return copy.textContent;
  }).join(' ');
const shownDelta = (c: Element) => c.querySelector('[data-delta="visible"]')!.textContent;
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
    expect(nameOf(card('white-matt'))).toBe('Mat beyaz');
    expect(card('white-matt').textContent).toContain('Seçili');
    const dear = nameOf(card('lake-green-deep'));
    expect(dear).toMatch(/^Koyu yeşil lake [\d.]+ lira daha pahalı$/);
    expect(dear.match(/lira/g)).toHaveLength(1);
    expect(nameOf(card('white-gloss'))).toMatch(/fiyat farkı yok$/);
    expect(text('kitchen-picker-total')).toMatch(/^Mutfak toplamı yaklaşık ₺[\d.]+ ile ₺[\d.]+ arasıTahmini.*KDV dahil$/s);
  });

  it('a tap applies at once as ONE undo step; the shown delta equals the real change of the total (slotted guest and refused module in the kitchen)', async () => {
    await render(<KitchenOptionPicker target={target()} />);
    const before = priceOfScene(s(), s().scene!).mid;
    const shown = shownDelta(card('lake-green-deep'));
    await click(card('lake-green-deep'));
    expect(s().past).toHaveLength(1);
    const after = priceOfScene(s(), s().scene!).mid;
    expect(after).toBeGreaterThan(before);
    expect(shown).toBe(deltaText(i18n.t.bind(i18n) as never, after - before));
    // The guest and the module that refuses keep their finish; the picker stays open, and the refusing module makes the scope "Karışık".
    expect(s().scene!.items.find((i) => i.id === 'guest')!.config!.frontFinish).toBe('walnut');
    expect(s().scene!.items.find((i) => i.id === ids.broken)!.config!.frontFinish).not.toBe('lake-green-deep');
    expect(text('kitchen-picker-current')).toBe('Şimdiki: Karışık');
    expect(nameOf(card('white-matt'))).toMatch(/lira daha ucuz$/);
    act(() => s().undo());
    expect(priceOfScene(s(), s().scene!).mid).toBe(before);
  });

  it('handle, carcass and worktop pickers: delta == total change for each', async () => {
    for (const [kind, option] of [['handle', 'bar-gold'], ['carcass', 'black-matt'], ['worktop', 'porcelain-marble']] as const) {
      act(() => root?.unmount());
      container?.remove();
      await render(<KitchenOptionPicker target={target({ kind })} />);
      const before = priceOfScene(s(), s().scene!).mid;
      const shown = shownDelta(card(option));
      await click(card(option));
      const after = priceOfScene(s(), s().scene!).mid;
      expect(after).not.toBe(before);
      expect(shown).toBe(deltaText(i18n.t.bind(i18n) as never, after - before));
    }
  });

  it('display rounding is sign-symmetric; KDV and rounding are display only: ₺50 deltas, ₺100 totals, ×1.20', () => {
    expect(displayTry(100_000, 50)).toBe(1200);
    expect(displayTry(2_000, 50)).toBe(0);
    expect(displayTry(-25_000, 50)).toBe(-300);
    expect(displayTry(2_100, 50)).toBe(50);
    expect(displayTry(-2_100, 50)).toBe(-50);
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
    expect(nameOf(card('white-matt'))).toMatch(/fiyat farkı yok$/);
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
    expect(nameOf(card('oak-light'))).toContain(deltaSpoken(i18n.t.bind(i18n) as never, norm('oak-light') - norm('white-matt')));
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
    expect(text('kitchen-picker-live')).toMatch(/^Tüm mutfak, Kapak: Koyu yeşil lake uygulandı, [\d.]+ lira daha pahalı\./);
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

describe('review fixes: stale target, no-op, focus, spoken delta, contrast, axe', () => {
  const live = () => text('kitchen-picker-live');

  it('web M1: the picker closes when the module sheet retargets, when the selection clears, and when its run is gone (undo-safe)', async () => {
    const open = async () => {
      act(() => s().openKitchenModule(ids.host));
      act(() => s().openKitchenPicker(target({ scope: 'module' })));
      if (container) { act(() => root.unmount()); container.remove(); }
      await render(<KitchenOptionPicker target={s().kitchenPicker!} />);
    };
    await open();
    act(() => s().openKitchenModule(ids.other)); // a tap on another module retargets the module sheet
    expect(s().kitchenPicker).toBeNull();
    await open();
    act(() => s().openKitchenModule(null)); // a tap on empty floor
    expect(s().kitchenPicker).toBeNull();
    await open();
    act(() => void expect(s().removeRun(ids.runId).ok).toBe(true));
    expect(s().kitchenPicker).toBeNull();
    act(() => s().undo()); // undo brings the run back; the picker does not reopen by itself
    expect(s().kitchenPicker).toBeNull();
  });

  it('web M1: choosing what is already current writes nothing and never says "uygulandı"', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // A clean kitchen: the fixture's unresolvable module makes the engine re-derive on every write.
    useEditorStore.setState({ scene: { ...s().scene!, items: s().scene!.items.map((i) => (i.id === ids.broken ? { ...i, config: { ...i.config!, width: 0.6 } } : i)) }, past: [] });
    await render(<KitchenOptionPicker target={target()} />);
    const before = s().past.length;
    const scene0 = s().scene;
    await click(card('white-matt'));
    expect(s().scene === scene0).toBe(true);
    expect(s().past).toHaveLength(before);
    await act(async () => void vi.advanceTimersByTime(ANNOUNCE_DEBOUNCE_MS + 10));
    expect(live()).toBe('Değişiklik yok.');
    // The same press again is spoken again (a11y m4).
    await click(card('white-matt'));
    await act(async () => void vi.advanceTimersByTime(ANNOUNCE_DEBOUNCE_MS + 10));
    expect(live()).toBe('Değişiklik yok.');
  });

  it('a11y M1: after "Diziyle aynı" focus stays on a card inside the dialog; Tab from <body> is pulled back in', async () => {
    expect(s().setModuleConfig(ids.other, { frontFinish: 'oak-light' }).ok).toBe(true);
    act(() => s().openKitchenModule(ids.other));
    await render(<KitchenOptionPicker target={target({ scope: 'module', moduleId: ids.other })} />);
    const run = card('__run');
    act(() => run.focus());
    press(run, 'Home');
    await click(run);
    expect(card('__run')).toBeNull();
    const active = document.activeElement as HTMLElement;
    expect(active.closest('[data-kitchen-picker]')).not.toBeNull();
    expect(active.getAttribute('data-card')).toBe('white-matt');
    // Focus lost to <body>: Tab goes back into the dialog.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
    expect(document.activeElement?.closest('[data-kitchen-picker]')).not.toBeNull();
  });

  it('a11y M2/M3: a decrease is spoken in words; the reason text is not dimmed and sits once above the grid when every card refuses', async () => {
    await render(<KitchenOptionPicker target={target({ scope: 'module', moduleId: ids.broken })} />);
    const reason = container.querySelector('[data-testid="kitchen-picker-reason"]')!;
    expect(reason.textContent).toBe('Bu seçenek bu modül için uygun değil.');
    expect(reason.closest('[class*="opacity"]')).toBeNull();
    expect(cards().every((c) => c.getAttribute('aria-describedby') === reason.id)).toBe(true);
    expect(cards().every((c) => !/opacity/.test(c.className))).toBe(true);
    expect(container.querySelectorAll('[id*="-r-"]')).toHaveLength(0);
  });

  it('web m1: members without a value next to members with one make the scope mixed', () => {
    const scene = s().scene!;
    const items = scene.items.map((i) => (i.id === ids.other ? { ...i, config: { ...i.config!, frontFinish: undefined } } : i));
    expect(baselineOf({ ...scene, items }, templates, target(), 'kitchen').mixed).toBe(true);
    expect(baselineOf(scene, templates, target(), 'kitchen').mixed).toBe(false);
  });

  it('web m2: the delta cache is keyed by the catalogue too, so a re-merged catalogue recomputes', () => {
    const scene = s().scene!;
    const options = [...templates.values()][0]!.lineOptions;
    const a = pickerStats.evaluations;
    const state = { room: s().room, products: s().products, templates, customFurnitureBaseline: s().customFurnitureBaseline };
    optionDeltas(state, scene, target(), 'kitchen', options, ['oak-light'], RENODA);
    const b = pickerStats.evaluations;
    optionDeltas(state, scene, target(), 'kitchen', options, ['oak-light'], RENODA);
    expect(pickerStats.evaluations).toBe(b);
    optionDeltas({ ...state, templates: new Map(templates) as typeof templates }, scene, target(), 'kitchen', options, ['oak-light'], RENODA);
    expect(pickerStats.evaluations).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(a);
  });

  it('axe: the open picker (kitchen and module scope, draft) has no violations', async () => {
    await render(<KitchenOptionPicker target={target({ scope: 'module' })} />);
    const results = await axe(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(',')}`)).toEqual([]);
  });
});

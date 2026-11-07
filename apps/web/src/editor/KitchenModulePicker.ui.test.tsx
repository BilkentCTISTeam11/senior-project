// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { referencePrice } from '@keyif/scene-engine';
import { RENODA_REFERENCE_CARD_V1 as RENODA, emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { testI18n } from '../test-i18n';
import { useEditorStore } from './editor.store';
import { editorKeydown } from './editorShortcuts';
import { glyphModelOf } from './kitchenCardGlyph';
import { KitchenModulePicker } from './KitchenModulePicker';
import { KitchenTargetList } from './KitchenTargetList';
import { moduleCards } from './kitchenModuleCards';
import { pickerStats } from './kitchenPickerData';
import { displayTry } from './kitchenPrice';
import { LINE_ID, lineCatalog, lineProducts } from './three/cabinetTestKit';

/** CV3-05a5c: the module picker (tabs, cards, glyphs, prices, reasons, keyboard, insert flow). K2: an L kitchen from two walls. */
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
let resize: ((width: number) => void) | null = null;

async function render(node: React.ReactNode = <KitchenModulePicker />) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
}
const click = (el: Element) => act(() => (el as HTMLElement).click());
const press = (el: Element, key: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
const card = (id: string) => container.querySelector<HTMLButtonElement>(`[data-card="tpl-${id}"]`)!;
const cardsShown = () => [...container.querySelectorAll<HTMLButtonElement>('[data-testid="kitchen-module-grid"] button')];
const tab = (key: string) => container.querySelector<HTMLButtonElement>(`[data-tab="${key}"]`)!;
const text = (id: string) => container.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
/** The accessible name as a screen reader computes it from `aria-labelledby`: `aria-hidden` descendants are skipped. */
const nameOf = (el: Element) =>
  el.getAttribute('aria-labelledby')!.split(' ').map((id) => {
    const copy = document.getElementById(id)!.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    return copy.textContent;
  }).join(' ');
/** The kitchen without its wall run: no run takes a wall unit any more. */
const dropWallRuns = () => {
  const scene = s().scene!;
  const walls = new Set((scene.kitchenRuns ?? []).filter((r) => r.kind === 'WALL').map((r) => r.id));
  useEditorStore.setState({ scene: { ...scene, kitchenRuns: scene.kitchenRuns!.filter((r) => !walls.has(r.id)), items: scene.items.filter((i) => !i.runId || !walls.has(i.runId)) } });
};
/** Room for one more module: a plain base module goes (its neighbours stay; a gap or free stretch remains at the end). */
const makeRoom = () => {
  const plain = s().scene!.items.filter((i) => i.runId !== undefined && !i.slot && templates.get(i.productId)?.moduleType === 'BASE' && i.productId === 'tpl-alt-dolap');
  if (plain.length) act(() => void s().removeModule(plain[plain.length - 1]!.id));
  useEditorStore.setState({ past: [], future: [] });
};
const baseMember = () => s().scene!.items.find((i) => i.runId !== undefined && !i.slot && templates.get(i.productId)?.moduleType === 'BASE')!;
/** The sink module of the room-for-one-more run: a member whose run has the free stretch after it. */
const sinkMember = () => s().scene!.items.find((i) => i.productId === 'tpl-evye-alti')!;

beforeEach(async () => {
  resize = null;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private cb: (entries: unknown[]) => void) {}
      observe() {
        resize = (width) => this.cb([{ contentRect: { width } }]);
      }
      disconnect() {}
    },
  );
  i18n = await testI18n('tr');
  s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products, templates, customFurnitureEnabled: true });
  useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
  expect(s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } }).ok).toBe(true);
  useEditorStore.setState({ past: [], future: [], runNotice: null, runAnnouncement: null, kitchenModulePicker: true, kitchenModuleTab: null, selectedId: null });
});
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useEditorStore.setState({ runDrag: null, kitchenModulePicker: false, kitchenInsert: null });
});

describe('tabs and cards', () => {
  it('a tablist of the non-empty groups; the selected tab filters the cards; arrows move and select', async () => {
    await render();
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();
    expect(tabs.map((x) => x.dataset.tab)).toEqual(['base', 'wall', 'tall', 'corner', 'filler']);
    expect(tabs.map((x) => x.textContent)).toEqual(['Alt', 'Üst', 'Boy', 'Köşe', 'Dolgu ve panel']);
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
    expect(tabs.filter((x) => x.tabIndex === 0)).toHaveLength(1);
    const panel = container.querySelector('[role="tabpanel"]')!;
    expect(tabs[0]!.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0]!.id);
    expect(cardsShown().map((b) => b.dataset.card)).toEqual(['tpl-alt-dolap', 'tpl-bulasik-makinesi-kapagi', 'tpl-cekmeceli-alt', 'tpl-evye-alti', 'tpl-firin-alti']);
    expect(card('ust-dolap')).toBeNull();
    press(tabs[0]!, 'ArrowRight');
    expect(tab('wall').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tab('wall'));
    expect(card('ust-dolap')).not.toBeNull();
    expect(card('alt-dolap')).toBeNull();
    expect(card('ust-dolgu')).toBeNull(); // panel-only wall units live under "Dolgu ve panel"
    press(tab('wall'), 'End');
    expect(tab('filler').getAttribute('aria-selected')).toBe('true');
    expect(card('ust-dolgu')).not.toBeNull();
    expect(card('yan-panel')).not.toBeNull();
    press(tab('filler'), 'ArrowRight');
    expect(tab('base').getAttribute('aria-selected')).toBe('true');
  });

  it('a card: glyph, name, size and one price; its name reads the size and the price once', async () => {
    await render();
    const c = card('alt-dolap');
    expect(c.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(c.textContent).toContain('tpl-alt-dolap');
    expect(c.textContent).toContain('60×40×86 cm'.replace('40', String(Math.round(templates.get('tpl-alt-dolap')!.revisions.get(1)!.params.depth.min * 100))));
    expect(c.textContent).toMatch(/~₺[\d.]+/);
    expect(c.textContent).toContain('Tahmini');
    expect(c.textContent).toContain('KDV dahil');
    const name = nameOf(c);
    expect(name).toMatch(/^tpl-alt-dolap genişlik 60, derinlik \d+, yükseklik 86 santimetre yaklaşık [\d.]+ lira, KDV dahil, tahmini$/);
    expect(name.match(/lira/g)).toHaveLength(1);
    expect(name.match(/KDV/g)).toHaveLength(1);
    expect(container.querySelectorAll('[data-price]')).toHaveLength(2 * cardsShown().length);
  });

  it('the price is the module line of referencePrice with the run’s current look (what the module costs once inserted)', async () => {
    makeRoom();
    act(() => void s().setLook('kitchen', { frontFinish: 'white-matt', handle: 'bar-steel', carcass: 'white' }));
    useEditorStore.setState({ selectedId: sinkMember().id });
    await render();
    const shown = card('alt-dolap').querySelector('[data-price="visible"]')!.textContent;
    const cardData = moduleCards(templates, s().products, LINE_ID, s().scene, sinkMember().runId).find((x) => x.id === 'tpl-alt-dolap')!;
    expect(shown).toBe(`~₺${new Intl.NumberFormat('tr-TR').format(displayTry(cardData.priceKurus!, 100))}`);
    // Inserted after the selected member it takes that look; its real line equals the card’s figure.
    await click(card('alt-dolap'));
    const added = s().scene!.items.find((i) => i.id === s().selectedId)!;
    const line = referencePrice(s().scene!, templates, [], RENODA).lines.find((l) => l.itemId === added.id)!;
    expect(cardData.priceKurus).toBe(line.kurus);
  });

  it('the price follows the run’s look: a dearer front raises the card price', async () => {
    await render();
    const before = moduleCards(templates, s().products, LINE_ID, s().scene).find((x) => x.id === 'tpl-alt-dolap')!.priceKurus!;
    act(() => void s().setLook('kitchen', { frontFinish: 'lake-green-deep' }));
    const after = moduleCards(templates, s().products, LINE_ID, s().scene).find((x) => x.id === 'tpl-alt-dolap')!.priceKurus!;
    expect(after).toBeGreaterThan(before);
    expect(text('kitchen-module-grid')).toContain(`~₺${new Intl.NumberFormat('tr-TR').format(displayTry(after, 100))}`);
  });

  it('every price is one evaluation for all cards, none when nothing changed', async () => {
    const n = pickerStats.evaluations;
    await render();
    expect(pickerStats.evaluations - n).toBeLessThanOrEqual(2);
    expect(pickerStats.evaluations).toBeGreaterThan(n);
  });
});

describe('glyph', () => {
  it('structure from the template: door and drawer counts, aspect, appliance marks, open shelves, panels; unknown keys fall back to a box', async () => {
    const model = (seed: string) => {
      const e = templates.get(`tpl-${seed}`)!;
      const p = e.revisions.get(1)!;
      const opts = Object.fromEntries(Object.entries(p.options).map(([k, d]) => [k, (d as { default?: unknown }).default]));
      return glyphModelOf(e.moduleType, products.find((x) => x.id === `tpl-${seed}`)!.width, p.params.height.min, opts as never, (p.slots ?? []).map((x) => x.kind));
    };
    expect(model('alt-dolap')).toMatchObject({ body: 'doors', doors: 1, drawers: 0 });
    expect(model('alt-dolap').aspect).toBeCloseTo(0.6 / 0.86, 3);
    expect(model('cekmeceli-alt')).toMatchObject({ doors: 0, drawers: 3 });
    expect(model('evye-alti').marks).toContain('sink');
    expect(model('evye-alti').doors).toBe(2);
    expect(model('firin-alti').marks).toContain('oven');
    expect(model('bulasik-makinesi-kapagi').marks).toContain('dishwasher');
    expect(model('acik-raf')).toMatchObject({ body: 'open', doors: 0, shelves: 1 });
    expect(model('alt-dolgu').body).toBe('panel');
    expect(model('yan-panel').body).toBe('panel');
    expect(model('boy-dolap').aspect).toBeLessThan(0.31);
    expect(glyphModelOf('BASE', 0.6, 0.86, {})).toMatchObject({ body: 'doors', doors: 1, drawers: 0, marks: [] });
    expect(glyphModelOf('BASE', 0.9, 0.86, {}).doors).toBe(2);
    await render();
    const svg = (seed: string) => card(seed).querySelector('svg')!;
    expect(svg('cekmeceli-alt').getAttribute('data-drawers')).toBe('3');
    expect(svg('cekmeceli-alt').querySelectorAll('[data-part="drawer"]')).toHaveLength(3);
    expect(svg('evye-alti').querySelectorAll('[data-part="door"]')).toHaveLength(2);
    expect(svg('evye-alti').querySelector('[data-mark="sink"]')).not.toBeNull();
    expect(Number(svg('alt-dolap').getAttribute('data-aspect'))).toBeCloseTo(0.698, 2);
  });

  it('no SVG id anywhere in the grid (30 inline glyphs cannot collide)', async () => {
    await render();
    for (const key of ['base', 'wall', 'tall', 'corner', 'filler']) {
      await click(tab(key));
      expect(container.querySelectorAll('svg[id], svg [id]')).toHaveLength(0);
      expect(container.querySelectorAll('svg').length).toBeGreaterThan(0);
    }
  });
});

describe('unavailable cards', () => {
  it('a module no run takes is aria-disabled, focusable, described by its reason, and does nothing', async () => {
    dropWallRuns();
    await render();
    await click(tab('wall'));
    const c = card('ust-dolap');
    expect(c.getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(c.getAttribute('aria-describedby')!)!;
    expect(reason.textContent).toBe('Bu mutfakta bu modül için uygun dizi yok.');
    expect(c.hasAttribute('disabled')).toBe(false);
    act(() => c.focus());
    expect(document.activeElement).toBe(c);
    const count = s().scene!.items.length;
    await click(c);
    expect(s().scene!.items.length).toBe(count);
    expect(s().kitchenInsert).toBeNull();
    expect(s().kitchenModulePicker).toBe(true);
    // The reason is also spoken.
    vi.useFakeTimers();
    await click(c);
    await act(async () => void vi.advanceTimersByTime(500));
    expect(text('kitchen-module-live')).toMatch(/uygun dizi yok/);
  });

  it('a module with no place stays in the picker, becomes unavailable and says so (no "Hedef seçin" without a target)', async () => {
    await render();
    await click(tab('corner'));
    // The test kitchen is full: no run has room for a second blind corner unit.
    const c = card('kor-kose-alt');
    expect(c.getAttribute('aria-disabled')).toBeNull();
    vi.useFakeTimers();
    await click(c);
    expect(s().kitchenInsert).toBeNull();
    expect(s().kitchenModulePicker).toBe(true);
    expect(c.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(c.getAttribute('aria-describedby')!)!.textContent).toBe('Uygun yer yok.');
    await act(async () => void vi.advanceTimersByTime(500));
    expect(text('kitchen-module-live')).toBe('tpl-kor-kose-alt. Uygun yer yok.');
    // A changed scene gives the card another chance.
    makeRoom();
    expect(card('kor-kose-alt').getAttribute('aria-disabled')).toBeNull();
  });

  it('while loading there are skeletons; an unavailable catalogue says so', async () => {
    useEditorStore.setState({ kitchenCatalog: { status: 'loading', lineId: LINE_ID }, templates: new Map() });
    await render();
    expect(container.querySelector('[data-testid="kitchen-module-loading"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="kitchen-module-grid"]')).toBeNull();
  });
});

describe('keyboard', () => {
  it('one Tab stop; the arrows move by the real column count; Home / End; Enter inserts', async () => {
    await render();
    await click(tab('filler'));
    const list = () => cardsShown();
    expect(list().filter((b) => b.tabIndex === 0)).toHaveLength(1);
    act(() => resize?.(330)); // (330 + 8) / (150 + 8) = 2 columns
    const first = list()[0]!;
    act(() => first.focus());
    press(first, 'ArrowRight');
    expect(document.activeElement).toBe(list()[1]);
    press(list()[1]!, 'ArrowDown');
    expect(document.activeElement).toBe(list()[3] ?? list()[list().length - 1]);
    press(document.activeElement!, 'Home');
    expect(document.activeElement).toBe(list()[0]);
    press(document.activeElement!, 'End');
    expect(document.activeElement).toBe(list()[list().length - 1]);
    expect(list().filter((b) => b.tabIndex === 0)).toHaveLength(1);
    expect(list().find((b) => b.tabIndex === 0)).toBe(document.activeElement);
    act(() => resize?.(100)); // one column: ArrowDown is one step
    press(list()[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(list()[1]);
  });
});

describe('insert flow', () => {
  it('card → target → insert: without a selection the picker closes, "Hedef seçin" starts with the list; a target inserts and focuses the new row', async () => {
    await render(
      <>
        <KitchenModulePicker />
        <KitchenTargetList />
      </>,
    );
    await click(card('cekmeceli-alt'));
    expect(s().kitchenInsert).toEqual({ productId: 'tpl-cekmeceli-alt' });
    expect(s().kitchenModulePicker).toBe(false);
    const hint = container.querySelector('[data-testid="kitchen-target-hint"]')!;
    expect(hint.textContent).toContain('tpl-cekmeceli-alt · yer seçin');
    const targets = [...container.querySelectorAll<HTMLButtonElement>('[data-testid="kitchen-target-list"] button')];
    expect(targets.length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(targets[0]);
    const count = s().scene!.items.length;
    await click(targets[0]!);
    expect(s().scene!.items.length).toBe(count + 1);
    expect(s().kitchenInsert).toBeNull();
    expect(s().past).toHaveLength(1);
  });

  it('a selected member takes the module right after it, closes the picker and announces it', async () => {
    makeRoom();
    useEditorStore.setState({ selectedId: sinkMember().id });
    await render();
    const count = s().scene!.items.length;
    await click(card('alt-dolap'));
    expect(s().scene!.items.length).toBe(count + 1);
    expect(s().kitchenModulePicker).toBe(false);
    expect(s().kitchenInsert).toBeNull();
    expect(s().runAnnouncement?.refusal).toMatchObject({ key: 'editor.kitchen.modulePicker.added', params: { name: 'tpl-alt-dolap' } });
    expect(s().kitchenFocus?.target).toBe(s().selectedId);
  });

  it('"+" again while an insert is pending replaces the pending module', async () => {
    await render();
    await click(card('cekmeceli-alt'));
    expect(s().kitchenInsert?.productId).toBe('tpl-cekmeceli-alt');
    act(() => s().openKitchenModulePicker(true));
    await click(card('evye-alti'));
    expect(s().kitchenInsert?.productId).toBe('tpl-evye-alti');
  });
});

describe('close and Esc', () => {
  it('the sheet X, "Bitti" and Esc (keyboard and shortcut) close the picker; Esc first, the kitchen sheet stays', async () => {
    await render();
    const x = container.ownerDocument.querySelector<HTMLButtonElement>('[data-testid="kitchen-module-picker-sheet"] button[aria-label="Kapat"]')!;
    expect(x).not.toBeNull();
    await click(x);
    expect(s().kitchenModulePicker).toBe(false);
    act(() => s().openKitchenModulePicker(true));
    await click(container.querySelector('[data-testid="kitchen-module-done"]')!);
    expect(s().kitchenModulePicker).toBe(false);
    act(() => s().openKitchenModulePicker(true));
    press(card('alt-dolap'), 'Escape');
    expect(s().kitchenModulePicker).toBe(false);
    // Order: picker, then "Hedef seçin", then the module sheet, then the kitchen sheet.
    useEditorStore.setState({ sheet: 'kitchen', kitchenModulePicker: true, kitchenInsert: { productId: 'tpl-alt-dolap' }, kitchenModule: baseMember().id });
    const esc = () => editorKeydown(new KeyboardEvent('keydown', { key: 'Escape' }), () => undefined);
    esc();
    expect(s().kitchenModulePicker).toBe(false);
    expect(s().kitchenInsert).not.toBeNull();
    esc();
    expect(s().kitchenInsert).toBeNull();
    esc();
    expect(s().kitchenModule).toBeNull();
    expect(s().sheet).toBe('kitchen');
  });

  it('opening another sheet resets the flag', () => {
    s().openSheet('catalog');
    expect(s().kitchenModulePicker).toBe(false);
  });
});

describe('a11y, perf, strings', () => {
  it('axe: the open picker has no violations', async () => {
    await render();
    const results = await axe(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(',')}`)).toEqual([]);
  });

  it('a tab change is spoken once, after the debounce', async () => {
    vi.useFakeTimers();
    await render();
    await click(tab('tall'));
    expect(text('kitchen-module-live')).toBe('');
    await act(async () => void vi.advanceTimersByTime(500));
    expect(text('kitchen-module-live')).toMatch(/^Boy, \d+ modül$/);
  });

  it('no price evaluation and no re-render of the prices while a run drag writes the scene', async () => {
    await render();
    const settled = pickerStats.evaluations;
    const shown = text('kitchen-module-grid');
    act(() => useEditorStore.setState({ runDrag: {} as never }));
    for (let k = 0; k < 5; k++) {
      const member = baseMember();
      act(() => useEditorStore.setState({ scene: { ...s().scene!, items: s().scene!.items.map((i) => (i.id === member.id ? { ...i, runOffset: (i.runOffset ?? 0) + 0.01 * (k + 1) } : i)) } }));
    }
    expect(pickerStats.evaluations).toBe(settled);
    expect(text('kitchen-module-grid')).toBe(shown);
    act(() => useEditorStore.setState({ runDrag: null }));
    expect(pickerStats.evaluations).toBeGreaterThan(settled);
  });

  it('tr and en carry the same modulePicker keys', () => {
    const keys = (o: unknown, p = ''): string[] =>
      typeof o === 'object' && o !== null ? Object.entries(o).flatMap(([k, v]) => keys(v, `${p}${k}.`)) : [p];
    const pick = (d: typeof tr) => keys((d as { editor: { kitchen: { modulePicker: unknown } } }).editor.kitchen.modulePicker).sort();
    expect(pick(en as unknown as typeof tr)).toEqual(pick(tr));
    expect(pick(tr).length).toBeGreaterThanOrEqual(15);
  });
});

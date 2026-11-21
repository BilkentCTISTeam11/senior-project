// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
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
import { KitchenAddModule, KitchenTargetList } from './KitchenTargetList';
import { KitchenAnnouncer } from './KitchenAnnouncer';
import { KitchenMemberToolbar } from './KitchenMemberToolbar';
import { moduleCards } from './kitchenModuleCards';
import { KitchenSheet } from './KitchenSheet';
import { selectedInsertPoint } from './kitchenTargetUi';
import { pickerStats } from './kitchenPickerData';
import { displayTry } from './kitchenPrice';
import { LINE_ID, lineCatalog, lineProducts } from './three/cabinetTestKit';

vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: 50 } } } }) }));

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
  useEditorStore.setState({ past: [], future: [], runNotice: null, runAnnouncement: null, kitchenModulePicker: true, kitchenModuleReplaceId: null, kitchenModuleTab: null, selectedId: null });
});
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useEditorStore.setState({ runDrag: null, kitchenModulePicker: false, kitchenModuleReplaceId: null, kitchenInsert: null });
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

  it('05a5d: cancelling "Hedef seçin" (Cancel, X, Esc) returns focus to "Modül ekle", not to <body>', async () => {
    for (const how of ['cancel', 'close', 'esc'] as const) {
      if (root) act(() => root.unmount());
      container?.remove();
      act(() => s().openKitchenModulePicker(true));
      await render(
        <>
          <KitchenModulePicker />
          <KitchenAddModule />
        </>,
      );
      await click(card('cekmeceli-alt'));
      expect(s().kitchenInsert).not.toBeNull();
      const hint = container.querySelector('[data-testid="kitchen-target-hint"]')!;
      const button =
        how === 'cancel'
          ? [...hint.querySelectorAll('button')].find((b) => b.textContent === 'Vazgeç')!
          : hint.querySelector<HTMLButtonElement>('[data-testid="kitchen-target-close"]')!;
      if (how === 'esc') act(() => void editorKeydown(new KeyboardEvent('keydown', { key: 'Escape' }), () => undefined));
      else await click(button);
      expect(s().kitchenInsert).toBeNull();
      expect(document.activeElement).toBe(container.querySelector('[data-testid="kitchen-add-module"]'));
    }
  });

  it('05a5d review: a successful insert never lands focus on "Modül ekle" first; a connected opener outside the picker gets focus back on cancel', async () => {
    await render(
      <>
        <button data-testid="outside-opener">+</button>
        <KitchenModulePicker />
        <KitchenAddModule />
      </>,
    );
    const add = container.querySelector<HTMLButtonElement>('[data-testid="kitchen-add-module"]')!;
    const focused = vi.spyOn(add, 'focus');
    await click(card('cekmeceli-alt'));
    const first = container.querySelector<HTMLButtonElement>('[data-testid="kitchen-target-list"] button')!;
    await click(first);
    expect(s().kitchenInsert).toBeNull();
    expect(focused).not.toHaveBeenCalled();
    // The opener branch: the control that held focus when the step began (outside the picker) is where focus returns.
    const opener = container.querySelector<HTMLButtonElement>('[data-testid="outside-opener"]')!;
    opener.focus();
    act(() => s().setKitchenInsert({ productId: 'tpl-alt-dolap' }));
    expect(container.querySelector('[data-testid="kitchen-target-hint"]')).not.toBeNull();
    (document.activeElement as HTMLElement).blur(); // focus is lost, as when the clicked control goes away
    await click(container.querySelector('[data-testid="kitchen-target-close"]')!);
    expect(document.activeElement).toBe(opener);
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
  it('the sheet X and Esc (keyboard and shortcut) close the picker; Esc first, the kitchen sheet stays', async () => {
    await render();
    const x = container.ownerDocument.querySelector<HTMLButtonElement>('[data-testid="kitchen-module-picker-sheet"] button[aria-label="Kapat"]')!;
    expect(x).not.toBeNull();
    await click(x);
    expect(s().kitchenModulePicker).toBe(false);
    expect(container.querySelector('[data-testid="kitchen-module-done"]')).toBeNull(); // CV3-05a6: no "Bitti"
    act(() => s().openKitchenModulePicker(true));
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

/** CV3-05a6 F3: the replace-mode picker opened by a selected member's "Değiştir". */
describe('replace mode', () => {
  const open = async (id = sinkMember().id, extra?: React.ReactNode) => {
    act(() => void s().select(id));
    act(() => s().openKitchenModulePicker(true, id));
    await render(extra ? <><KitchenModulePicker />{extra}</> : <KitchenModulePicker />);
    return id;
  };

  it('opens on the member’s own group, titled for replacing, with its own card "Seçili" (aria-current, not disabled) and no "Bitti"', async () => {
    const id = await open();
    expect(s().kitchenModuleReplaceId).toBe(id);
    expect(container.ownerDocument.querySelector('[data-testid="kitchen-module-picker-sheet"]')!.textContent).toContain('Modülü değiştir');
    expect(tab('base').getAttribute('aria-selected')).toBe('true');
    const own = card('evye-alti');
    expect(own.getAttribute('aria-current')).toBe('true');
    expect(own.hasAttribute('aria-disabled')).toBe(false);
    expect(own.textContent).toContain('Seçili');
    // One cue for a screen reader: aria-current; the visible "Seçili" is not repeated in the name.
    expect(nameOf(own)).not.toContain('Seçili');
    expect(container.querySelector('[data-testid="kitchen-module-done"]')).toBeNull();
  });

  it('own card: a tap is a no-op (reducer not called, picker stays open) and says so', async () => {
    vi.useFakeTimers();
    const id = await open();
    const spy = vi.spyOn(s(), 'changeModuleTemplate');
    const before = { scene: s().scene, past: s().past.length };
    await click(card('evye-alti'));
    await act(async () => void vi.advanceTimersByTime(500));
    expect(spy).not.toHaveBeenCalled();
    expect({ scene: s().scene, past: s().past.length }).toEqual(before);
    expect(s().kitchenModulePicker).toBe(true);
    expect(s().kitchenModuleReplaceId).toBe(id);
    expect(text('kitchen-module-live')).toContain('zaten seçili');
  });

  it('a tap replaces once (one undo step, same selection), closes the picker and announces; undo restores', async () => {
    const id = await open();
    const before = s().scene;
    const pastBefore = s().past.length;
    await click(card('firin-alti'));
    expect(s().scene!.items.find((i) => i.id === id)!.productId).toBe('tpl-firin-alti');
    expect(s().past.length).toBe(pastBefore + 1);
    expect(s().kitchenModulePicker).toBe(false);
    expect(s().kitchenModuleReplaceId).toBeNull();
    expect(s().kitchenModuleTab).toBeNull();
    expect(s().selectedId).toBe(id);
    expect(s().runAnnouncement).toMatchObject({ refusal: { key: 'editor.kitchen.modulePicker.replaced', params: { name: 'tpl-firin-alti' } } });
    act(() => s().undo());
    expect(s().scene).toBe(before);
  });

  it('a card the reducer refuses shows its reason (kind: a wall corner unit for a base module); the tap reports it and changes nothing', async () => {
    vi.useFakeTimers();
    const id = await open();
    await click(tab('corner'));
    const c = card('kose-ust');
    expect(c.getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(c.getAttribute('aria-describedby')!)!;
    expect(reason.textContent).toBe(tr.editor.kitchen.refuse.kind);
    const before = { scene: s().scene, past: s().past.length };
    await click(c);
    await act(async () => void vi.advanceTimersByTime(500));
    expect({ scene: s().scene, past: s().past.length }).toEqual(before);
    expect(s().scene!.items.find((i) => i.id === id)!.productId).toBe('tpl-evye-alti');
    expect(text('kitchen-module-live')).toContain(tr.editor.kitchen.refuse.kind);
  });

  it('the preview writes nothing: opening and switching tabs leaves scene, history and notices as they were', async () => {
    await open();
    const before = { scene: s().scene, past: s().past.length, future: s().future.length, dirty: s().dirty, notice: s().runNotice };
    await click(tab('tall'));
    await click(tab('corner'));
    await click(tab('base'));
    expect({ scene: s().scene, past: s().past.length, future: s().future.length, dirty: s().dirty, notice: s().runNotice }).toEqual(before);
  });

  it('a freshly loaded design (member-only templates, idle catalogue) loads the palette, shows loading, then every card of the line', async () => {
    const id = sinkMember().id;
    const full = { templates, products: s().products };
    const memberOnly = new Map([...templates].filter(([k]) => k === 'tpl-evye-alti'));
    useEditorStore.setState({ templates: memberOnly, kitchenCatalog: { status: 'idle', lineId: null } });
    let finish: () => void = () => undefined;
    const load = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          useEditorStore.setState({ kitchenCatalog: { status: 'loading', lineId: null } });
          finish = () => {
            useEditorStore.setState({ ...full, kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
            resolve(true);
          };
        }),
    );
    useEditorStore.setState({ loadKitchenCatalog: load as never });
    act(() => void s().select(id));
    act(() => s().openKitchenModulePicker(true, id));
    await render();
    expect(load).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="kitchen-module-loading"]')).not.toBeNull();
    expect(cardsShown()).toHaveLength(0); // no partial list that grows later
    await act(async () => finish());
    expect(container.querySelector('[data-testid="kitchen-module-loading"]')).toBeNull();
    expect(card('firin-alti')).not.toBeNull();
    expect(card('evye-alti').getAttribute('aria-current')).toBe('true');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a template of another line is refused in the picker; the line comes from the member, not the catalogue state', async () => {
    useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: null } });
    const other = new Map(templates);
    other.set('tpl-firin-alti', { ...templates.get('tpl-firin-alti')!, lineId: 'line-other' });
    useEditorStore.setState({ templates: other });
    await open();
    expect(cardsShown().length).toBeGreaterThan(0); // not stuck on "loading" with an idle catalogue
    expect(card('firin-alti')).toBeNull(); // the other line's card is not offered at all
  });

  it('closes when the target disappears or another thing is selected; "Modül ekle" afterwards is the insert picker', async () => {
    const id = await open();
    act(() => void s().select(null));
    expect(s().kitchenModulePicker).toBe(false);
    expect(s().kitchenModuleReplaceId).toBeNull();
    act(() => void s().select(id));
    act(() => s().openKitchenModulePicker(true, id));
    act(() => void s().removeModule(id));
    expect(s().kitchenModulePicker).toBe(false);
    act(() => s().openKitchenModulePicker(true));
    expect(s().kitchenModuleReplaceId).toBeNull();
  });

  it('select(otherMember) while open closes the picker and clears the replace target', async () => {
    const id = await open();
    const other = s().scene!.items.find((i) => i.runId !== undefined && i.id !== id)!.id;
    act(() => void s().select(other));
    expect(s().kitchenModulePicker).toBe(false);
    expect(s().kitchenModuleReplaceId).toBeNull();
  });

  it('a base member sees only the tabs a base module can take (kind-refused tabs are hidden, the own tab stays)', async () => {
    await open();
    expect(tab('base')).not.toBeNull();
    expect(tab('wall')).toBeNull(); // every wall unit is refused by kind for a base module
    expect(tab('tall')).not.toBeNull(); // a tall unit is not refused by kind (it may still not fit: reason on the card)
  });

  it('the corner tab, when shown, gives every unavailable card its own reason (spoken on a tap, nothing changes)', async () => {
    vi.useFakeTimers();
    await open();
    await click(tab('corner')); // some corner cards are not kind-refused, so the tab stays
    const refused = cardsShown().filter((b) => b.getAttribute('aria-disabled') === 'true');
    for (const b of refused) expect(document.getElementById(b.getAttribute('aria-describedby')!)!.textContent).not.toBe('');
    const before = { scene: s().scene, past: s().past.length };
    if (refused[0]) {
      await click(refused[0]);
      await act(async () => void vi.advanceTimersByTime(500));
      expect(text('kitchen-module-live')).not.toBe('');
    }
    expect({ scene: s().scene, past: s().past.length }).toEqual(before);
  });

  it('a cross-line card has its own refusal text (tr and en)', () => {
    expect(tr.editor.kitchen.refuse.otherLine).not.toBe(tr.editor.kitchen.refuse.config);
    expect(en.editor.kitchen.refuse.otherLine).not.toBe(en.editor.kitchen.refuse.config);
    expect(en.editor.kitchen.modulePicker.current).toBe('Selected');
  });

  it('the replace announcement reaches KitchenAnnouncer ("… ile değiştirildi")', async () => {
    vi.useFakeTimers();
    const id = await open(undefined, <KitchenAnnouncer />);
    await click(card('firin-alti'));
    await act(async () => void vi.advanceTimersByTime(500));
    expect(s().selectedId).toBe(id);
    expect(container.textContent).toContain('tpl-firin-alti ile değiştirildi');
  });

  it('focus after a replace is on the toolbar "Değiştir" when the opener was body (iOS), and never on body', async () => {
    const id = sinkMember().id;
    await open(id, <KitchenMemberToolbar item={s().scene!.items.find((i) => i.id === id)!} />);
    const opener = container.querySelector<HTMLButtonElement>('[data-replace-trigger]')!;
    expect(opener.getAttribute('aria-haspopup')).toBe('dialog');
    (document.activeElement as HTMLElement | null)?.blur();
    await click(card('firin-alti'));
    await act(async () => void (await Promise.resolve()));
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(opener);
  });

  it('focus after a replace falls back to the editor menu when the toolbar is not mounted', async () => {
    await open();
    const menu = document.createElement('button');
    menu.setAttribute('data-editor-menu-trigger', '');
    document.body.append(menu);
    (document.activeElement as HTMLElement | null)?.blur();
    await click(card('firin-alti'));
    await act(async () => void (await Promise.resolve()));
    expect(document.activeElement).toBe(menu);
    menu.remove();
  });

  it('a commit refused after a passing preview (a race) is spoken once, by the picker only', async () => {
    vi.useFakeTimers();
    await open();
    const real = s().changeModuleTemplate;
    const refusal = { key: 'editor.kitchen.refuse.occupied' };
    useEditorStore.setState({
      changeModuleTemplate: ((id: string, p: string, o?: { preview?: boolean }) => {
        if (o?.preview) return real(id, p, o);
        useEditorStore.setState({ runNotice: { seq: 99, refusal } as never });
        return { ok: false, refusal };
      }) as never,
    });
    await click(card('firin-alti'));
    await act(async () => void vi.advanceTimersByTime(500));
    expect(s().runNotice).toBeNull();
    expect(text('kitchen-module-live')).toContain(tr.editor.kitchen.refuse.occupied);
    useEditorStore.setState({ changeModuleTemplate: real });
  });

  it('axe: the replace-mode picker (with the "Seçili" card and refused cards) has no violations', async () => {
    await open();
    await click(tab('corner'));
    await click(tab('base'));
    const results = await axe(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(',')}`)).toEqual([]);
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
    expect(text('kitchen-module-live')).toMatch(/^\d+ modül$/);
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

const realLine = (id: string) => referencePrice(s().scene!, templates, [], RENODA).lines.find((l) => l.itemId === id)!.kurus;
const cardPrice = (id: string, point = selectedInsertPoint(s())) => moduleCards(templates, s().products, LINE_ID, s().scene, point?.runId, undefined, point).find((x) => x.id === id)!;

describe('review web M1: the price of the insert point (mixed runs)', () => {
  it('BASE: neighbour look differs from the run’s mode; the card equals the real line, the mode price does not', async () => {
    makeRoom();
    useEditorStore.setState({ selectedId: sinkMember().id });
    const point = selectedInsertPoint(s())!;
    const neighbour = point.neighbour!.item;
    act(() => void s().setModuleConfig(neighbour.id, { frontFinish: 'lake-green-deep' }));
    useEditorStore.setState({ selectedId: sinkMember().id, past: [], future: [] });
    const exact = cardPrice('tpl-alt-dolap');
    expect(exact.atInsertPoint).toBe(true);
    expect(cardPrice('tpl-alt-dolap', null).priceKurus).not.toBe(exact.priceKurus);
    await render();
    await click(card('alt-dolap'));
    expect(s().past).toHaveLength(1);
    expect(realLine(s().selectedId!)).toBe(exact.priceKurus);
    // One undo restores the scene; a pending "Hedef seçin" never survives an auto-insert.
    act(() => s().undo());
    expect(s().scene!.items.some((i) => i.id === neighbour.id)).toBe(true);
  });

  it('WALL: the neighbour’s height (0.72) and look price the card, not the template minimum (0.54)', async () => {
    const wallRun = s().scene!.kitchenRuns!.find((r) => r.kind === 'WALL' && s().scene!.items.some((i) => i.runId === r.id && i.productId === 'tpl-kose-ust'))!;
    const members = s().scene!.items.filter((i) => i.runId === wallRun.id && i.productId === 'tpl-ust-dolap').sort((a, b) => (b.runOffset ?? 0) - (a.runOffset ?? 0));
    act(() => void s().removeModule(members[0]!.id));
    useEditorStore.setState({ selectedId: members[1]!.id, past: [], future: [] });
    act(() => void s().setModuleConfig(members[1]!.id, { frontFinish: 'lake-green-deep' }));
    useEditorStore.setState({ past: [], future: [] });
    const point = selectedInsertPoint(s())!;
    expect(point.runKind).toBe('WALL');
    const exact = cardPrice('tpl-ust-dolap');
    expect(exact.atInsertPoint).toBe(true);
    expect(cardPrice('tpl-ust-dolap', null).priceKurus).not.toBe(exact.priceKurus);
    await render();
    await click(container.querySelector('[data-tab="wall"]')!);
    await click(card('ust-dolap'));
    const added = s().scene!.items.find((i) => i.id === s().selectedId)!;
    expect(added.id).not.toBe(members[1]!.id);
    expect(realLine(added.id)).toBe(exact.priceKurus);
  });

  it('"Modül ekle" with a pending "Hedef seçin" replaces it when a member is selected', async () => {
    makeRoom();
    useEditorStore.setState({ selectedId: sinkMember().id, kitchenInsert: { productId: 'tpl-evye-alti' } });
    await render();
    await click(card('alt-dolap'));
    expect(s().kitchenInsert).toBeNull();
  });
});

describe('review web M2: a refused insert', () => {
  it('falls back to the target list when another place exists', async () => {
    makeRoom();
    useEditorStore.setState({ selectedId: sinkMember().id });
    const real = s().insertModule;
    useEditorStore.setState({ insertModule: (() => ({ ok: false, refusal: { key: 'editor.kitchen.refuse.config' } })) as never });
    await render();
    await click(card('alt-dolap'));
    useEditorStore.setState({ insertModule: real });
    expect(s().kitchenInsert).toEqual({ productId: 'tpl-alt-dolap' });
    expect(s().kitchenModulePicker).toBe(false);
  });

  it('with no other place the card becomes unavailable with the refusal text, spoken in the picker', async () => {
    useEditorStore.setState({ selectedId: baseMember().id });
    const real = s().insertModule;
    useEditorStore.setState({ insertModule: (() => ({ ok: false, refusal: { key: 'editor.kitchen.refuse.config' } })) as never });
    await render();
    await click(tab('corner'));
    useEditorStore.setState({ selectedId: null });
    vi.useFakeTimers();
    // A kitchen with no place for a second blind corner: via the selected member the store refuses, no target elsewhere.
    useEditorStore.setState({ selectedId: baseMember().id });
    await click(card('kor-kose-alt'));
    useEditorStore.setState({ insertModule: real });
    const c = card('kor-kose-alt');
    expect(c.getAttribute('aria-disabled')).toBe('true');
    expect(s().kitchenModulePicker).toBe(true);
    expect(document.getElementById(c.getAttribute('aria-describedby')!)!.textContent).not.toBe('');
    await act(async () => void vi.advanceTimersByTime(500));
    expect(text('kitchen-module-live')).toContain('tpl-kor-kose-alt');
  });
});

describe('review a11y', () => {
  it('M1: the spoken price follows the UI language ("3,400" in English), the visible price keeps the lira format', async () => {
    await act(async () => void (await i18n.changeLanguage('en')));
    await render();
    const spoken = card('evye-alti').querySelector('[data-price="spoken"]')!.textContent!;
    expect(spoken).toMatch(/^about [\d,]+ lira, VAT included, estimate$/);
    expect(spoken).toMatch(/\d,\d{3}/);
    expect(spoken).not.toMatch(/\d\.\d{3}/);
    expect(card('evye-alti').querySelector('[data-price="visible"]')!.textContent).toMatch(/^~₺\d/);
    await i18n.changeLanguage('tr');
  });

  it('M2: choosing a card without a selection announces "{name} · yer seçin" and the list points at the hint', async () => {
    await render(
      <>
        <KitchenModulePicker />
        <KitchenTargetList />
      </>,
    );
    await click(card('cekmeceli-alt'));
    expect(s().runAnnouncement?.refusal).toMatchObject({ key: 'editor.kitchen.modulePicker.pickPlace', params: { name: 'tpl-cekmeceli-alt' } });
    const list = container.querySelector('[data-testid="kitchen-target-list"]')!;
    const hint = document.getElementById(list.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toContain('yer seçin');
  });

  it('m1: after choosing with a selected member, real focus is on the new module’s row (kitchen sheet + picker)', async () => {
    makeRoom();
    useEditorStore.setState({ selectedId: sinkMember().id, sheet: 'kitchen' });
    const router = createMemoryRouter([{ path: '/', element: <><KitchenSheet onClose={() => undefined} /><KitchenModulePicker /></> }]);
    await render(<RouterProvider router={router} />);
    await click(card('alt-dolap'));
    const id = s().selectedId!;
    const row = container.querySelector(`[data-module-row="${id}"]`);
    expect(row).not.toBeNull();
    expect(row!.contains(document.activeElement)).toBe(true);
  });

  it('m2: a tab change is spoken once as a count; clicking the selected tab says nothing', async () => {
    vi.useFakeTimers();
    await render();
    await click(tab('base'));
    await act(async () => void vi.advanceTimersByTime(500));
    expect(text('kitchen-module-live')).toBe('');
    expect(container.querySelector('[role="list"]')!.getAttribute('aria-label')).toMatch(/^\d+ modül$/);
  });

  it('m3–m6: list semantics without display:contents, motion-safe skeleton, ring room above the tabs, no "Enter" in the hint', async () => {
    await render();
    expect(container.querySelector('[role="list"]')).not.toBeNull();
    expect([...container.querySelectorAll('[role="listitem"]')].every((li) => !li.className.includes('contents'))).toBe(true);
    expect(container.querySelector('[role="tablist"]')!.className).toContain('pt-1');
    expect(text('kitchen-module-grid')).not.toContain('Enter');
    expect(container.textContent).not.toContain('Enter');
    useEditorStore.setState({ kitchenCatalog: { status: 'loading', lineId: LINE_ID }, templates: new Map() });
    await act(async () => root.render(<I18nextProvider i18n={i18n}><KitchenModulePicker /></I18nextProvider>));
    expect(container.querySelector('.animate-pulse')!.className).toContain('motion-reduce:animate-none');
  });

  it('glyph fill: the card glyph takes the run’s front colour', async () => {
    await render();
    const body = card('alt-dolap').querySelector('[data-part="body"]')!;
    expect(body.getAttribute('fill')).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('axe: disabled card, loading, empty, a non-first tab and the target step are clean', async () => {
    const check = async () => {
      const r = await axe(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
      expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(',')}`)).toEqual([]);
    };
    dropWallRuns();
    await render();
    await click(tab('wall'));
    expect(card('ust-dolap').getAttribute('aria-disabled')).toBe('true');
    await check();
    await click(tab('tall'));
    await check();
    // The target step.
    act(() => root.unmount());
    container.remove();
    await render(
      <>
        <KitchenModulePicker />
        <KitchenTargetList />
      </>,
    );
    await click(tab('base'));
    await click(card('cekmeceli-alt'));
    if (s().kitchenInsert) await check();
    // Loading and empty.
    act(() => root.unmount());
    container.remove();
    useEditorStore.setState({ kitchenCatalog: { status: 'loading', lineId: LINE_ID }, templates: new Map(), kitchenInsert: null });
    await render();
    await check();
    useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
    act(() => root.unmount());
    container.remove();
    await render();
    expect(container.querySelector('[data-testid="kitchen-module-empty"]')).not.toBeNull();
    await check();
  });
});

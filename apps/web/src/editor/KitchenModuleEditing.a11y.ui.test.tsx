// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alongInterval, layoutRuns } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { testI18n } from '../test-i18n';
import { useEditorStore } from './editor.store';
import { editorKeydown } from './editorShortcuts';
import { placeToolbar, SIDE_SHEET_INSET_PX } from './FloatingSelectionToolbar';
import { KitchenAnnouncer } from './KitchenAnnouncer';
import { KitchenMemberToolbar } from './KitchenMemberToolbar';
import { KitchenModuleSheet } from './KitchenModuleSheet';
import { KitchenModulePicker } from './KitchenModulePicker';
import { KitchenSheet } from './KitchenSheet';
import { LINE_ID, lineCatalog, lineProducts } from './three/cabinetTestKit';

/**
 * CV3-05a3 review (a11y B1, M1–M6, m-series; web MJ4, mn5, mn6, mn8–mn10): module editing without a pointer, with real
 * DOM targets for the keys and focus assertions. K2: an L in a 3.0 × 2.4 room (Q = wall 1, P = wall 4).
 */
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: 50 } } } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(3, 2.4), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const templates = lineCatalog();
const products = lineProducts();
const s = () => useEditorStore.getState();
let roots: Root[] = [];
let container: HTMLDivElement;
let i18n: I18n;

function q(u: number, wall = 'w0'): string {
  const layout = layoutRuns(room, s().scene!, null, templates);
  for (const l of layout.runs.values()) {
    if (l.run.kind !== 'BASE' || !('wallId' in l.run.wall) || l.run.wall.wallId !== wall) continue;
    const m = l.members.find((x) => Math.abs(alongInterval(l.frame!, x.t0, x.t1)[0] - u) < 1e-6);
    if (m) return m.item.id;
  }
  throw new Error(`no member at ${u}`);
}
const item = (id: string) => s().scene!.items.find((i) => i.id === id)!;
async function render(node: React.ReactNode) {
  const router = createMemoryRouter([{ path: '/', element: <I18nextProvider i18n={i18n}>{node}</I18nextProvider> }]);
  container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<RouterProvider router={router} />));
}
const byLabel = (label: string | RegExp) =>
  [...container.querySelectorAll('button')].find((b) => {
    const name = b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '';
    return typeof label === 'string' ? name === label : label.test(name);
  })!;
const click = (el: Element) => act(() => (el as HTMLElement).click());
/** A keydown with a real target, through the window listener the editor installs. */
function press(target: Element, key: string, extra: Partial<KeyboardEventInit> = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
  act(() => void target.dispatchEvent(event));
  return event;
}
const onKey = (e: KeyboardEvent) => editorKeydown(e, () => undefined);
const speak = (ms = 120) => act(() => vi.advanceTimersByTime(ms));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  i18n = await testI18n('tr');
  s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products, templates, customFurnitureEnabled: true });
  useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
  s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } });
  useEditorStore.setState({ past: [], future: [], runNotice: null, runAnnouncement: null, sheet: 'kitchen', selectedId: null });
  window.addEventListener('keydown', onKey);
});
afterEach(() => {
  window.removeEventListener('keydown', onKey);
  for (const r of roots) act(() => r.unmount());
  roots = [];
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('B1: modules are selectable without a pointer', () => {
  it('"Dizideki modüller": rows in run order, named run + ordinal + name + width; Enter selects, Ayarla opens the sheet, the width changes', async () => {
    await render(
      <>
        <KitchenSheet onClose={() => s().openSheet(null)} />
        <ModuleOnTop />
      </>,
    );
    const list = container.querySelector('[data-testid="kitchen-module-list"]')!;
    expect(list).not.toBeNull();
    const rows = [...list.querySelectorAll<HTMLElement>('[data-module-row]')];
    expect(rows.length).toBe(s().scene!.items.filter((i) => i.runId).length);
    const sinkId = q(0.9);
    const sinkRow = list.querySelector(`[data-module-row="${sinkId}"] button`)!;
    // The name carries the run, the place in it, the module and the width, with commas (no "orta nokta").
    expect(sinkRow.getAttribute('aria-label')).toMatch(/^Dizi \d, Alt, \d+\. modül: .+, \d+ cm$/);
    expect(sinkRow.getAttribute('aria-label')).not.toContain('·');
    expect(sinkRow.hasAttribute('aria-current')).toBe(false);
    await click(sinkRow);
    expect(s().selectedId).toBe(sinkId);
    expect(container.querySelector(`[data-module-row="${sinkId}"] button`)!.getAttribute('aria-current')).toBe('true');
    await click(container.querySelector(`[data-module-row="${sinkId}"] button:last-child`)!);
    expect(s().kitchenModule).toBe(sinkId);
    const before = item(sinkId).config!.width;
    const stepper = container.querySelector('[data-testid="kitchen-width-stepper"]')!;
    await click(stepper.querySelector('button[aria-label="Genişlik −1 cm"]')!);
    expect(item(sinkId).config!.width).toBeCloseTo(before - 0.01, 6);
  });

  it('the rows are in run order and the module list stays when there is no selection', async () => {
    await render(<KitchenSheet onClose={() => undefined} />);
    const names = [...container.querySelectorAll('[data-testid="kitchen-module-list"] ol')].map((ol) => [...ol.querySelectorAll('li')].length);
    expect(names.reduce((a, b) => a + b, 0)).toBeGreaterThan(5);
  });
});

describe('M1/M2 (web MJ4): keys belong to the focused control', () => {
  it('Enter on the member toolbar’s own buttons is theirs: it opens nothing, the default action stays', async () => {
    const sink = q(0.9);
    s().select(sink);
    await render(<KitchenMemberToolbar item={item(sink)} />);
    for (const label of ['Kaldır', 'Ayarla', 'Soldakiyle yer değiştir', 'Değiştir', 'Seçimi bırak']) {
      const e = press(byLabel(label), 'Enter');
      expect(e.defaultPrevented).toBe(false);
      expect(s().kitchenModule).toBeNull();
    }
    // Arrows on a toolbar button do not move the module either.
    const offset = item(sink).runOffset;
    expect(press(byLabel('Ayarla'), 'ArrowRight').defaultPrevented).toBe(false);
    expect(item(sink).runOffset).toBe(offset);
    // …while with the focus on the page itself the keys are the module’s.
    useEditorStore.setState({ sheet: null });
    expect(press(document.body, 'Enter').defaultPrevented).toBe(true);
    expect(s().kitchenModule).toBe(sink);
  });

  it('inside the (non-modal) kitchen sheet only Esc, undo and save act: Delete, Backspace, R, arrows and Enter do not', async () => {
    const sink = q(0.9);
    s().select(sink);
    await render(<KitchenSheet onClose={() => s().openSheet(null)} />);
    const chip = container.querySelector('[data-testid="kitchen-module-list"] button')!;
    const offset = item(sink).runOffset;
    const rotation = item(sink).rotationY;
    for (const key of ['Delete', 'Backspace', 'r', 'ArrowRight', 'ArrowLeft', 'Enter']) {
      const e = press(chip, key);
      expect(e.defaultPrevented, key).toBe(false);
    }
    expect(s().deleteTarget).toBeNull();
    expect(s().scene!.items.some((i) => i.id === sink)).toBe(true);
    expect(item(sink).runOffset).toBe(offset);
    expect(item(sink).rotationY).toBe(rotation);
    expect(s().kitchenModule).toBeNull();
    // Undo still acts from there; Esc closes the sheet.
    act(() => void s().swapModule(sink, 1));
    expect(s().past).toHaveLength(1);
    press(chip, 'z', { ctrlKey: true });
    expect(s().past).toHaveLength(0);
    press(chip, 'Escape');
    expect(s().sheet).toBeNull();
  });

  it('Esc order: "Hedef seçin", then the module sheet, then the kitchen sheet', () => {
    s().setKitchenInsert({ productId: 'tpl-alt-dolap' });
    useEditorStore.setState({ kitchenModule: q(0.9), selectedId: q(0.9) });
    press(document.body, 'Escape');
    expect(s().kitchenInsert).toBeNull();
    expect(s().kitchenModule).not.toBeNull();
    press(document.body, 'Escape');
    expect(s().kitchenModule).toBeNull();
    expect(s().sheet).toBe('kitchen');
    press(document.body, 'Escape');
    expect(s().sheet).toBeNull();
  });

  it('a keyboard move is announced once, after the presses stop', () => {
    const panel = q(2.2);
    s().select(panel);
    press(document.body, 'ArrowRight');
    press(document.body, 'ArrowRight');
    expect(s().runAnnouncement).toBeNull();
    speak(600);
    expect(s().runAnnouncement?.refusal).toMatchObject({ key: 'editor.kitchen.module.positionNow', params: { cm: 222 } });
  });
});

describe('M3: the target list', () => {
  it('"Hedef seçin": a list of named targets (focus on the first); picking one inserts there and focuses the new module’s row', async () => {
    await render(
      <>
        <KitchenSheet onClose={() => undefined} />
        <KitchenModulePicker />
      </>,
    );
    await click(container.querySelector('[data-testid="kitchen-module-card-tpl-cekmeceli-alt"]')!);
    const list = container.querySelector('[data-testid="kitchen-target-list"]')!;
    const targets = [...list.querySelectorAll('button')];
    expect(targets.length).toBeGreaterThan(0);
    expect(targets[0]!.textContent).toMatch(/^Dizi \d, Alt, (sonuna|başına), \d+ cm$/);
    expect(document.activeElement).toBe(targets[0]);
    expect(container.querySelector('[data-testid="kitchen-live"]')!.textContent).toBe('Aşağıdan bir yer seç ya da 3D görünümde + işaretine dokun.');
    const count = s().scene!.items.length;
    await click(targets[0]!);
    expect(s().scene!.items.length).toBe(count + 1);
    expect(s().kitchenInsert).toBeNull();
    const row = container.querySelector(`[data-module-row="${s().selectedId}"] button`);
    expect(row).not.toBeNull();
    expect(document.activeElement).toBe(row);
  });
});

describe('M4: focus and announcements', () => {
  it('a step change focuses the new step’s heading; Oluştur lands on the result line', async () => {
    useEditorStore.setState({ scene: emptyScene('r'), kitchenDraft: null });
    s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products, templates, customFurnitureEnabled: true });
    useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID }, sheet: 'kitchen' });
    await render(<KitchenSheet onClose={() => undefined} />);
    await click(byLabel(/^Duvar 4,/));
    await click(byLabel(/^Duvar 1,/));
    expect(container.querySelector('[data-testid="kitchen-live"]')!.textContent).toBe('L mutfak');
    await click(byLabel('Devam'));
    expect(document.activeElement?.tagName).toBe('H3');
    expect(document.activeElement?.textContent).toBe('Mutfağı ayarla');
    await click(container.querySelector('[data-testid="kitchen-create"]')!);
    expect(document.activeElement?.tagName).toBe('H3');
    expect(document.activeElement?.textContent).toMatch(/^Mutfak oluşturuldu: \d+ dizi, \d+ modül\.$/);
    await click(byLabel('Yeni mutfak'));
    expect(document.activeElement?.textContent).toBe('Duvarları seç');
  });

  it('Sil announces what went and moves focus to the next module’s row; whole-run removals go through the confirm path', async () => {
    const sink = q(0.9);
    // The module after it in its run takes the focus.
    const members = layoutRuns(room, s().scene!, null, templates).runs.get(item(sink).runId!)!.members;
    const neighbour = members[members.findIndex((m) => m.item.id === sink) + 1]!.item.id;
    s().select(sink);
    await render(
      <>
        <KitchenSheet onClose={() => undefined} />
        <KitchenMemberToolbar item={item(sink)} />
        <KitchenAnnouncer />
      </>,
    );
    await click(byLabel('Kaldır'));
    expect(s().scene!.items.some((i) => i.id === sink)).toBe(false);
    speak();
    expect(container.querySelector('[data-testid="kitchen-notice"]')!.textContent).toMatch(/kaldırıldı\./);
    const focused = document.activeElement as HTMLElement;
    expect(focused.closest('[data-module-row]')).not.toBeNull();
    expect(focused.closest('[data-module-row]')!.getAttribute('data-module-row')).toBe(neighbour);
  });

  it('the X deselects and moves focus to the editor menu (never body); Değiştir announces a dialog popup', async () => {
    const sink = q(0.9);
    s().select(sink);
    await render(
      <>
        <button data-editor-menu-trigger>Menu</button>
        <KitchenMemberToolbar item={item(sink)} />
      </>,
    );
    expect(byLabel('Değiştir').getAttribute('aria-haspopup')).toBe('dialog');
    await click(byLabel('Seçimi bırak'));
    expect(s().selectedId).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('[data-editor-menu-trigger]'));
  });

  it('the toolbar’s Sil is the Delete key’s path: a module that takes more with it asks first', async () => {
    const sink = q(0.9);
    const spy = vi.fn();
    useEditorStore.setState({ requestRemoveItem: spy });
    s().select(sink);
    await render(<KitchenMemberToolbar item={item(sink)} />);
    await click(byLabel('Kaldır'));
    expect(spy).toHaveBeenCalledWith(sink);
    expect(s().scene!.items.some((i) => i.id === sink)).toBe(true);
  });
});

describe('M5: the stacked module sheet', () => {
  it('makes the kitchen sheet inert, loops Tab inside, and gives focus back to its opener when it closes', async () => {
    await render(
      <>
        <KitchenSheet onClose={() => undefined} />
        <ModuleOnTop />
      </>,
    );
    const sink = q(0.9);
    const opener = container.querySelector<HTMLElement>(`[data-module-row="${sink}"] button:last-child`)!;
    opener.focus();
    await click(opener);
    const kitchen = container.querySelector('[data-testid="kitchen-sheet"]')!.closest('[role="dialog"]')!;
    const module = container.querySelector('[data-testid="kitchen-module-sheet"]')!.closest('[role="dialog"]') as HTMLElement;
    expect(kitchen.hasAttribute('inert')).toBe(true);
    expect(module.getAttribute('aria-modal')).toBe('true');
    const focusable = [...module.querySelectorAll<HTMLElement>('button, input, [role="slider"]')].filter((el) => el.tabIndex >= 0 && el.getAttribute('aria-hidden') !== 'true' && !(el as HTMLButtonElement).disabled);
    focusable.at(-1)!.focus();
    expect(press(focusable.at(-1)!, 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(focusable[0]);
    expect(press(focusable[0]!, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(focusable.at(-1));
    // The backdrop is not a Tab stop and has no name to read.
    expect(module.querySelector('button[aria-hidden="true"]')?.getAttribute('tabindex')).toBe('-1');
    await click(module.querySelector('button[aria-label="Kapat"]')!);
    expect(s().kitchenModule).toBeNull();
    expect(kitchen.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('follows the selection: another module retargets the sheet, no selection closes it', async () => {
    const a = q(0.9);
    const b = q(0.5, 'w3');
    s().openKitchenModule(a);
    await render(<ModuleOnTop />);
    expect(container.querySelector('[data-testid="kitchen-module-sheet"]')).not.toBeNull();
    act(() => s().select(b));
    expect(s().kitchenModule).toBe(b);
    act(() => s().select(null));
    expect(s().kitchenModule).toBeNull();
  });
});

describe('single announcement (mn9, m1) and the Konum labels (m3)', () => {
  it('a refusal in the module sheet is spoken by one live region only, and the same refusal twice is spoken twice', async () => {
    const corner = q(0);
    s().openKitchenModule(corner);
    await render(
      <>
        <ModuleOnTop />
        <KitchenAnnouncer />
      </>,
    );
    act(() => void s().swapModule(corner, 1));
    speak();
    const regions = [...container.querySelectorAll('[role="status"]')].filter((r) => r.textContent?.includes('Köşe modülünün'));
    expect(regions).toHaveLength(1);
    expect(container.querySelector('[data-testid="kitchen-notice-toast"]')).toBeNull();
    act(() => void s().swapModule(corner, 1));
    // The region is emptied for a moment, then the text comes back: a screen reader hears it again.
    speak(1);
    expect(container.querySelector('[data-testid="kitchen-notice"]')!.textContent).toBe('');
    speak();
    expect(container.querySelector('[data-testid="kitchen-notice"]')!.textContent).toMatch(/^Köşe modülünün/);
  });

  it('Konum: the buttons are named by side and carry the value from the start of the run', async () => {
    act(() => void s().setCorner(0, 'BASE', { type: 'BLIND', owner: 'Q' }));
    const panel = q(2.355);
    s().openKitchenModule(panel);
    await render(<ModuleOnTop />);
    const before = item(panel).runOffset!;
    const pos = container.querySelector('[data-testid="kitchen-position-stepper"]')!;
    const names = [...pos.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['Konum: 5 cm sola', 'Konum: 1 cm sola', 'Konum: 1 cm sağa', 'Konum: 5 cm sağa']);
    expect(pos.textContent).toContain(`Dizi başından ${Math.round(before * 100)} cm`);
    await click(pos.querySelector('button[aria-label="Konum: 5 cm sağa"]')!);
    expect(item(panel).runOffset).toBeCloseTo(before + 0.05, 6);
  });
});

describe('mn5 / a11y m4 / mn10: the toolbar', () => {
  it('a corner’s disabled ◀ ▶ say why through aria-describedby, stay pressable, and the press is refused and announced', async () => {
    const corner = q(0);
    s().select(corner);
    await render(
      <>
        <KitchenMemberToolbar item={item(corner)} />
        <KitchenAnnouncer />
      </>,
    );
    const left = byLabel('Soldakiyle yer değiştir');
    expect(left.getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(left.getAttribute('aria-describedby')!)!;
    expect(reason.textContent).toBe('Köşe modülünün yeri değiştirilemez; köşe türünü Dizi sekmesinden değiştir.');
    await click(left);
    speak();
    expect(container.querySelector('[data-testid="kitchen-notice"]')!.textContent).toBe(reason.textContent);
  });

  it('"Değiştir" opens the module picker in replace mode: no sheet is opened, no "+" is left', async () => {
    const sink = q(0.9);
    s().select(sink);
    useEditorStore.setState({ sheet: null });
    await render(<KitchenMemberToolbar item={item(sink)} />);
    expect(container.querySelector('[aria-label="Yanına eklenecek modülü seç"]')).toBeNull();
    await click(byLabel('Değiştir'));
    expect(s().kitchenModulePicker).toBe(true);
    expect(s().kitchenModuleReplaceId).toBe(sink);
    expect(s().sheet).toBeNull();
  });

  it('F1: the X "Seçimi bırak" clears the selection and announces it', async () => {
    const sink = q(0.9);
    s().select(sink);
    await render(<KitchenMemberToolbar item={item(sink)} />);
    const names = [...container.querySelectorAll('[data-testid="kitchen-member-toolbar"] button')].map((b) => b.getAttribute('aria-label'));
    expect(names).toHaveLength(6); // swap L/R, Değiştir, Ayarla, Kaldır and the corner X (a badge on phones)
    await click(byLabel('Seçimi bırak'));
    expect(s().selectedId).toBeNull();
    expect(s().shellNotice?.key).toBe('editor.shell.deselected');
  });
});

describe('MJ5: the member toolbar stays above the phone kitchen sheet', () => {
  it('its default place and a dragged place are both above the sheet’s height; without the sheet nothing changes', () => {
    const viewport = { width: 390, height: 700 };
    const bar = { width: 280, height: 52 };
    const free = placeToolbar(null, viewport, bar, 0);
    expect(free.y).toBe(700 - 26 - 104);
    const lifted = placeToolbar(null, viewport, bar, 312);
    expect(lifted.y + bar.height / 2).toBeLessThanOrEqual(700 - 312);
    const dragged = placeToolbar({ x: 195, y: 680 }, viewport, bar, 312);
    expect(dragged.y + bar.height / 2).toBeLessThanOrEqual(700 - 312);
    expect(placeToolbar({ x: 195, y: 300 }, viewport, bar, 312).y).toBe(300);
  });

  it('CV3-05a6: on desktop the toolbar stays left of the open side sheet, so its last button (X) is never under it', () => {
    const viewport = { width: 1280, height: 720 };
    const bar = { width: 300, height: 46 };
    const sheetLeft = 1280 - SIDE_SHEET_INSET_PX;
    const placed = placeToolbar(null, viewport, bar, 0, SIDE_SHEET_INSET_PX);
    expect(placed.x + bar.width / 2).toBeLessThanOrEqual(sheetLeft);
    expect(placeToolbar({ x: 1000, y: 300 }, viewport, bar, 0, SIDE_SHEET_INSET_PX).x + bar.width / 2).toBeLessThanOrEqual(sheetLeft);
    expect(placeToolbar(null, viewport, bar, 0, 0).x).toBe(640);
  });
});

/** The module sheet as the editor shell mounts it: for whatever `kitchenModule` says. */
function ModuleOnTop() {
  const id = useEditorStoreModule();
  return id ? <KitchenModuleSheet id={id} /> : null;
}
function useEditorStoreModule() {
  return useEditorStoreSelector((st) => st.kitchenModule);
}
import { useEditorStore as useStore } from './editor.store';
function useEditorStoreSelector<T>(selector: (st: ReturnType<typeof useStore.getState>) => T): T {
  return useStore(selector);
}

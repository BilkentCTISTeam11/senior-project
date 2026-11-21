// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { testI18n } from '../test-i18n';
import { useEditorStore } from './editor.store';
import { KitchenSheet } from './KitchenSheet';
import { ToolRail } from './chrome/ToolRail';
import { LINE_ID, lineCatalog, lineProducts } from './three/cabinetTestKit';

/** CV3-05a §6.1 (05a2): the Mutfak tool UI. */
const meLimit = { limit: 15 as number | null };
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: meLimit } } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room = (w: number, d: number, extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(w, d), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], ...extra,
});
const s = () => useEditorStore.getState();
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;

function load(r: RoomDocument, enabled = true) {
  s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room: r, scene: emptyScene('r'), products: lineProducts(), templates: lineCatalog(), customFurnitureEnabled: enabled });
  useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
}
let router: ReturnType<typeof createMemoryRouter>;
async function render(node: React.ReactNode) {
  router = createMemoryRouter([
    { path: '/', element: <I18nextProvider i18n={i18n}>{node}</I18nextProvider> },
    { path: '/plans', element: <p>plans</p> },
  ]);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<RouterProvider router={router} />));
}
const button = (text: string | RegExp) =>
  [...container.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? '')))!;
/** A radiogroup by its accessible name: its own label, the text it is labelled by, or its fieldset's legend. */
function groupNamed(name: string) {
  return [...container.querySelectorAll('[role="radiogroup"]')].find((g) => {
    const by = g.getAttribute('aria-labelledby');
    const text = g.getAttribute('aria-label') ?? (by ? document.getElementById(by)?.textContent : null) ?? g.closest('fieldset')?.querySelector('legend')?.textContent;
    return text === name;
  })!;
}
const labelled = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = (el: Element) => act(() => (el as HTMLElement).click());

beforeEach(async () => {
  i18n = await testI18n('tr');
  meLimit.limit = 15;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('KitchenSheet', () => {
  it('picks walls (button list, chain order), shows the shape, sets up and creates one undo step', async () => {
    load(room(3, 2.4));
    await render(<KitchenSheet onClose={() => s().openSheet(null)} />);
    // Non-modal (M9): no backdrop; the phone wrapper lets pointers through, the panel takes them and locks selection.
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.className).toContain('pointer-events-none');
    expect(container.querySelector('[data-testid="kitchen-sheet"]')!.className).toContain('pointer-events-auto');
    expect(container.querySelector('[data-testid="kitchen-sheet"]')!.className).toContain('select-none');
    expect(container.querySelector('[aria-label="İptal"].absolute')).toBeNull();
    // Tapped Q (wall 1) first, then P (wall 4): numbered in chain order (P, then Q).
    await click(button(/^Duvar 1,/));
    await click(button(/^Duvar 4,/));
    expect(button(/Duvar 4,/).textContent).toBe('Duvar 4, 2,40 m, sıra 1');
    expect(button(/Duvar 1,/).getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-testid="kitchen-shape"]')!.textContent).toBe('L mutfak');
    await click(button('Devam'));
    // Corner chips are a radio group; L preselected; fridge Solo 70 preselected.
    const corner = container.querySelector('[data-testid="kitchen-corner-0"] [role="radiogroup"]')!;
    expect([...corner.querySelectorAll('[role="radio"]')].map((r) => [r.textContent, r.getAttribute('aria-checked')])).toEqual([
      ['L köşe', 'true'], ['Kör köşe', 'false'], ['Köşesiz', 'false'],
    ]);
    const fridge = groupNamed('Buzdolabı');
    expect(fridge.querySelector('[aria-checked="true"]')!.textContent).toBe('Solo');
    expect(container.querySelector('[data-testid="kitchen-summary"]')!.textContent).toContain('4 dizi, 14 modül');
    // M2: the ghost and the summary share one plan.
    expect(container.querySelector('[data-testid="kitchen-placements"]')!.textContent).toBe('4 / 15 ürün');
    expect(container.textContent).toContain('90 cm (tavan 2,60 m)');
    // The ghost reads the same draft.
    expect(s().kitchenDraft!.picks).toHaveLength(2);
    await click(container.querySelector('[data-testid="kitchen-create"]')!);
    expect(s().scene!.kitchenRuns).toHaveLength(4);
    expect(s().past).toHaveLength(1);
    expect(container.querySelector('[data-testid="kitchen-done"]')!.textContent).toContain('4 dizi, 14 modül');
    expect(s().kitchenDraft).toBeNull();
  });

  it('Köşesiz offers "Devam eden duvar" as a radio pair named after the walls; a plan over the quota warns and blocks Oluştur', async () => {
    load(room(3, 2.4));
    await render(<KitchenSheet onClose={() => undefined} />);
    await click(button(/^Duvar 4,/));
    await click(button(/^Duvar 1,/));
    await click(button('Devam'));
    await click(button('Köşesiz'));
    expect(s().kitchenDraft!.corners![0]).toEqual({ type: 'NONE', owner: 'Q' });
    const pair = groupNamed('Devam eden duvar');
    expect([...pair.querySelectorAll('[role="radio"]')].map((r) => [r.textContent, r.getAttribute('aria-checked')])).toEqual([
      ['Duvar 1', 'true'], ['Duvar 4', 'false'],
    ]);
    await click(button('Duvar 4'));
    expect(s().kitchenDraft!.corners![0]).toEqual({ type: 'NONE', owner: 'P' });
    // m4: 4 placements over a limit of 3: the summary warns and Oluştur stays disabled.
    meLimit.limit = 3;
    await click(button('L köşe'));
    expect(container.querySelector('[data-testid="kitchen-will-exceed"]')!.textContent).toContain('Plan sınırına ulaştın.');
    expect((container.querySelector('[data-testid="kitchen-create"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('M3: the plans link saves first, and confirms before leaving unsaved edits', async () => {
    load(room(3, 2.4));
    meLimit.limit = 1;
    const onSave = vi.fn(async (): Promise<void> => undefined);
    await render(<KitchenSheet onClose={() => undefined} onSave={onSave} />);
    await click(button(/^Duvar 1,/));
    await click(button('Devam'));
    useEditorStore.setState({ dirty: true });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await click(container.querySelector('[data-testid="kitchen-plans-link"]')!);
    await act(async () => undefined);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe('/');
    // A successful save leaves without asking.
    onSave.mockImplementation(async () => useEditorStore.setState({ dirty: false }));
    await click(container.querySelector('[data-testid="kitchen-plans-link"]')!);
    await act(async () => undefined);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe('/plans');
    confirm.mockRestore();
  });

  it('M1: changing an earlier corner drops the later corners’ choices (no dead end); arrow keys move within a group', async () => {
    load(room(3, 2.4));
    await render(<KitchenSheet onClose={() => undefined} />);
    for (const n of [4, 1, 2]) await click(button(new RegExp(`^Duvar ${n},`)));
    await click(button('Devam'));
    const second = container.querySelector('[data-testid="kitchen-corner-1"]')!;
    await click([...second.querySelectorAll('button')].find((b) => b.textContent === 'Köşesiz')!);
    expect(Object.keys(s().kitchenDraft!.corners!)).toEqual(['1']);
    const first = container.querySelector('[data-testid="kitchen-corner-0"]')!;
    await click([...first.querySelectorAll('button')].find((b) => b.textContent === 'Köşesiz')!);
    expect(Object.keys(s().kitchenDraft!.corners!)).toEqual(['0']);
    expect(container.querySelectorAll('[data-testid^="kitchen-corner-"]')).toHaveLength(2);
    // m9: one Tab stop per group; the arrows choose.
    const fridge = groupNamed('Buzdolabı');
    const radios = [...fridge.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    await act(async () => radios[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(s().kitchenDraft!.fridge).toEqual({ kind: 'BUILT_IN' });
    // m5: Solo again keeps its width.
    await click(radios[0]!);
    await click(button('80 cm'));
    await click(radios[0]!);
    expect(s().kitchenDraft!.fridge).toEqual({ kind: 'SOLO', width: 0.8 });
  });

  it('m10/m11: walls with a run say so; the draft and step survive a remount (walkthrough) and go when the sheet closes', async () => {
    load(room(3, 2.4));
    s().createKitchen({ picks: [{ wallId: 'w0' }], fridge: { kind: 'NONE' }, wallUnits: false });
    useEditorStore.setState({ sheet: 'kitchen' });
    await render(<KitchenSheet onClose={() => s().openSheet(null)} />);
    // 05a3: a design with runs opens on its modules; "Yeni mutfak" starts a new setup.
    expect(container.querySelector('[data-testid="kitchen-modules"]')).not.toBeNull();
    await click(button('Yeni mutfak'));
    expect(button(/^Duvar 1,/).textContent).toBe('Duvar 1, 3,00 m, mutfak var');
    expect(button(/^Duvar 1,/).getAttribute('aria-describedby')).toBeTruthy();
    await click(button(/^Duvar 2,/));
    await click(button('Devam'));
    act(() => root.unmount());
    container.remove();
    await render(<KitchenSheet onClose={() => s().openSheet(null)} />);
    expect(container.querySelector('[data-testid="kitchen-summary"]')).not.toBeNull();
    expect(s().kitchenDraft!.picks).toEqual([{ wallId: 'w1' }]);
    act(() => s().openSheet(null));
    expect(s().kitchenDraft).toBeNull();
  });

  it('L is disabled with its reason when a door is within 0.90 m of the corner; a U in a narrow room is refused in the summary', async () => {
    load(room(3, 2.4, { openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', offset: 0.3, width: 0.8, sillHeight: 0, height: 2, swing: 'NONE' }] }));
    await render(<KitchenSheet onClose={() => undefined} />);
    await click(button(/^Duvar 4,/));
    await click(button(/^Duvar 1,/));
    await click(button('Devam'));
    const l = button('L köşe');
    expect(l.disabled).toBe(true);
    expect(document.getElementById(l.getAttribute('aria-describedby')!)!.textContent).toBe('L köşe sığmıyor: köşeye 90 cm içinde kapı var.');
    act(() => root.unmount());
    container.remove();
    load(room(1.8, 2.4));
    await render(<KitchenSheet onClose={() => undefined} />);
    for (const n of [4, 1, 2]) await click(button(new RegExp(`^Duvar ${n},`)));
    expect(container.querySelector('[data-testid="kitchen-shape"]')!.textContent).toBe('U mutfak');
    await click(button('Devam'));
    useEditorStore.setState({ kitchenDraft: { ...s().kitchenDraft!, fridge: { kind: 'NONE' } } });
    await act(async () => undefined);
    expect(container.querySelector('[data-testid="kitchen-summary"]')!.textContent).toContain('U mutfak için en az 90 cm gerekir');
    expect((container.querySelector('[data-testid="kitchen-create"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a chain refusal shows inline (walls not next to each other)', async () => {
    load(room(3, 2.4));
    await render(<KitchenSheet onClose={() => undefined} />);
    await click(button(/^Duvar 1,/));
    await click(button(/^Duvar 3,/));
    expect(container.textContent).toContain('Seçilen duvarlar birbirine bitişik olmalı.');
    expect(button('Devam').disabled).toBe(true);
  });
});

describe('entry (OD1)', () => {
  it('the Özelleştir menu offers Özel tasarım (the Mutfak tool) only with the flag on', async () => {
    load(room(3, 2.4));
    useEditorStore.setState({ sheet: null });
    await render(<ToolRail />);
    await click(labelled('Özelleştir'));
    expect(button('Özel tasarım')).toBeDefined();
    await click(button('Özel tasarım'));
    expect(s().sheet).toBe('kitchen');
    act(() => root.unmount());
    container.remove();
    load(room(3, 2.4), false);
    await render(<ToolRail />);
    await click(labelled('Özelleştir'));
    expect(button('Özel tasarım')).toBeUndefined();
  });
});

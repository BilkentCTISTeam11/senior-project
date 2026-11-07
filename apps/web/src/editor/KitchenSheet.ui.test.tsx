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
async function render(node: React.ReactNode) {
  const router = createMemoryRouter([{ path: '/', element: <I18nextProvider i18n={i18n}>{node}</I18nextProvider> }]);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<RouterProvider router={router} />));
}
const button = (text: string | RegExp) =>
  [...container.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? '')))!;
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
    await click(button(/^Duvar 1 ·/));
    await click(button(/^Duvar 4 ·/));
    expect(button(/Duvar 4 ·/).textContent).toMatch(/^1\. Duvar 4 · 2,40 m$/);
    expect(button(/Duvar 1 ·/).getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-testid="kitchen-shape"]')!.textContent).toBe('L mutfak');
    await click(button('Devam'));
    // Corner chips are a radio group; L preselected; fridge Solo 70 preselected.
    const corner = container.querySelector('[data-testid="kitchen-corner-0"] [role="radiogroup"]')!;
    expect([...corner.querySelectorAll('[role="radio"]')].map((r) => [r.textContent, r.getAttribute('aria-checked')])).toEqual([
      ['L köşe', 'true'], ['Kör köşe', 'false'], ['Köşesiz', 'false'],
    ]);
    const fridge = [...container.querySelectorAll('[role="radiogroup"]')].find((g) => g.getAttribute('aria-label') === 'Buzdolabı')!;
    expect(fridge.querySelector('[aria-checked="true"]')!.textContent).toBe('Solo');
    expect(container.querySelector('[data-testid="kitchen-summary"]')!.textContent).toContain('4 dizi, 14 modül');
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

  it('Köşesiz shows "Devam eden duvar" only with two allowed owners; the quota refusal names the plans link', async () => {
    load(room(3, 2.4));
    await render(<KitchenSheet onClose={() => undefined} />);
    await click(button(/^Duvar 4 ·/));
    await click(button(/^Duvar 1 ·/));
    await click(button('Devam'));
    await click(button('Köşesiz'));
    expect(s().kitchenDraft!.corners![0]).toEqual({ type: 'NONE', owner: 'Q' });
    const toggle = [...container.querySelectorAll('label')].find((l) => l.textContent?.startsWith('Devam eden duvar'));
    expect(toggle).toBeDefined();
    await click(toggle!.querySelector('input')!);
    expect(s().kitchenDraft!.corners![0]).toEqual({ type: 'NONE', owner: 'P' });
    // Over the quota (D9): the refusal says so, with the plans link and the wall-unit hint.
    meLimit.limit = 3;
    await click(button('L köşe'));
    await click(container.querySelector('[data-testid="kitchen-create"]')!);
    const refusal = container.querySelector('[data-testid="kitchen-refusal"]')!;
    expect(refusal.textContent).toContain('Plan sınırına ulaştın.');
    expect(refusal.textContent).toContain('Üst dolapları kapatmak');
    expect(refusal.querySelector('a')!.getAttribute('href')).toBe('/plans');
    expect(s().scene!.kitchenRuns ?? []).toEqual([]);
  });

  it('L is disabled with its reason when a door is within 0.90 m of the corner; a U in a narrow room is refused in the summary', async () => {
    load(room(3, 2.4, { openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', offset: 0.3, width: 0.8, sillHeight: 0, height: 2, swing: 'NONE' }] }));
    await render(<KitchenSheet onClose={() => undefined} />);
    await click(button(/^Duvar 4 ·/));
    await click(button(/^Duvar 1 ·/));
    await click(button('Devam'));
    const l = button('L köşe');
    expect(l.disabled).toBe(true);
    expect(document.getElementById(l.getAttribute('aria-describedby')!)!.textContent).toBe('L köşe sığmıyor: köşeye 90 cm içinde kapı var.');
    act(() => root.unmount());
    container.remove();
    load(room(1.8, 2.4));
    await render(<KitchenSheet onClose={() => undefined} />);
    for (const n of [4, 1, 2]) await click(button(new RegExp(`^Duvar ${n} ·`)));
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
    await click(button(/^Duvar 1 ·/));
    await click(button(/^Duvar 3 ·/));
    expect(container.textContent).toContain('Seçilen duvarlar birbirine bitişik olmalı.');
    expect(button('Devam').disabled).toBe(true);
  });
});

describe('entry (OD1)', () => {
  it('the Özelleştir menu offers Mutfak only with the flag on', async () => {
    load(room(3, 2.4));
    await render(<ToolRail />);
    await click(labelled('Özelleştir'));
    expect(button('Mutfak')).toBeDefined();
    await click(button('Mutfak'));
    expect(s().sheet).toBe('kitchen');
    act(() => root.unmount());
    container.remove();
    load(room(3, 2.4), false);
    await render(<ToolRail />);
    await click(labelled('Özelleştir'));
    expect(button('Mutfak')).toBeUndefined();
  });
});

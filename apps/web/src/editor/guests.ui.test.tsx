// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { testI18n } from '../test-i18n';
import { useEditorStore } from './editor.store';
import { GuestListSheet } from './sheets/GuestListSheet';
import { SelectedItemToolbar } from './three/PlacedItemMesh';
import { guestOf, guestProducts, guestRoom, guestScene, placed, tableProduct, vaseProduct, worldItems } from './guests.fixtures';

// The toolbar lives next to the 3D item meshes; their renderer hooks are not needed here.
vi.mock('@react-three/drei', () => ({ Edges: () => null, useGLTF: vi.fn() }));
vi.mock('@react-three/fiber', () => ({ useFrame: vi.fn(), useThree: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness() {
  const sheet = useEditorStore((s) => s.sheet);
  return (
    <>
      <SelectedItemToolbar />
      {sheet === 'guests' && <GuestListSheet onClose={() => useEditorStore.getState().openSheet(null)} />}
    </>
  );
}

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const state = () => useEditorStore.getState();
const click = (el: HTMLElement | null) => act(() => el!.click());
const flushFrames = () => act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))); });

function load(items = worldItems()) {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(items), products: guestProducts });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
}

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  i18n = await testI18n('tr');
  load();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<I18nextProvider i18n={i18n}><Harness /></I18nextProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('task 66-A toolbar buttons', () => {
  it('a host shows "Üzerindekiler" with its guest count, a host without guests shows it without a count', () => {
    act(() => state().select('table'));
    const button = q('[data-testid="guests-button"]')!;
    expect(button.getAttribute('aria-label')).toBe('Üzerindekiler, 1 ürün');
    expect(q('[data-testid="guests-count"]')!.textContent).toBe('1');
    act(() => state().removeItem('vase1'));
    act(() => state().select('table'));
    expect(q('[data-testid="guests-button"]')!.getAttribute('aria-label')).toBe('Üzerindekiler');
    expect(q('[data-testid="guests-count"]')).toBeNull();
  });

  it('a wardrobe (carries nothing) and a guest get no "Üzerindekiler"; a guest gets "Taşıyıcı", which selects its host', () => {
    act(() => state().select('wardrobe'));
    expect(q('[data-testid="guests-button"]')).toBeNull();
    expect(q('[data-testid="carrier-button"]')).toBeNull();
    act(() => state().select('vase1'));
    expect(q('[data-testid="guests-button"]')).toBeNull();
    const carrier = q('[data-testid="carrier-button"]')!;
    expect(carrier.getAttribute('aria-label')).toBe('Taşıyıcı: Masa');
    click(carrier);
    expect(state().selectedId).toBe('table');
    expect(q('[data-testid="guests-button"]')).not.toBeNull();
  });

  it('opens the list, which hides the toolbar; closing puts focus back on the button', async () => {
    act(() => state().select('table'));
    click(q('[data-testid="guests-button"]'));
    expect(state().sheet).toBe('guests');
    expect(q('[data-testid="guests-button"]')).toBeNull(); // the toolbar is hidden while a sheet is open
    expect(q('[data-testid="guests-panel"]')).not.toBeNull();
    act(() => state().openSheet(null)); // Escape goes through here
    await flushFrames();
    expect(document.activeElement).toBe(q('[data-testid="guests-button"]'));
  });
});

describe('task 66-A guest list sheet', () => {
  const open = (hostId: string) => act(() => state().openGuestList(hostId));

  it('lists a row per guest with thumbnail slot, name, variant and price, in placement order', () => {
    load([
      placed('table', tableProduct.id),
      guestOf('v1', vaseProduct.id, 'table', 3, 0.75, 3),
      guestOf('c1', 'cushion-p', 'table', 3.4, 0.75, 3, { variantId: 'cv' }),
    ]);
    open('table');
    const rows = qa('[data-testid="guest-row"]');
    expect(rows.map((r) => r.dataset.guestId)).toEqual(['v1', 'c1']);
    expect(rows[0]!.textContent).toContain('Vazo');
    expect(rows[0]!.querySelector('img')).not.toBeNull();
    expect(rows[1]!.textContent).toContain('Kırlent');
    expect(rows[1]!.textContent).toContain('Gri');
    // 50 TL + 10 TL variant: both rows show a price.
    expect(rows[1]!.textContent).toMatch(/60/);
    expect(q('[data-testid="guest-add"]')).not.toBeNull();
  });

  it('row buttons are 44 px targets with the guest named', () => {
    open('table');
    for (const id of ['guest-select', 'guest-replace', 'guest-remove']) expect(q(`[data-testid="${id}"]`)).not.toBeNull();
    expect(q('[data-testid="guest-replace"]')!.className).toContain('size-11');
    expect(q('[data-testid="guest-remove"]')!.className).toContain('size-11');
    expect(q('[data-testid="guest-replace"]')!.getAttribute('aria-label')).toBe('Vazo ürününü değiştir');
    expect(q('[data-testid="guest-remove"]')!.getAttribute('aria-label')).toBe('Vazo ürününü kaldır');
  });

  it('an empty host shows the empty state and "Üstüne ekle"', () => {
    load([placed('table', tableProduct.id)]);
    open('table');
    expect(qa('[data-testid="guest-row"]')).toHaveLength(0);
    expect(host.textContent).toContain('Üzerinde henüz ürün yok.');
    click(q('[data-testid="guest-add"]'));
    expect(state().sheet).toBe('catalog');
    expect(state().addOnTopHostId).toBe('table');
  });

  it('the row body selects the guest and closes the sheet; focus lands on "Taşıyıcı"', async () => {
    open('table');
    click(q('[data-testid="guest-select"]'));
    expect(state().sheet).toBeNull();
    expect(state().selectedId).toBe('vase1');
    await flushFrames();
    expect(document.activeElement).toBe(q('[data-testid="carrier-button"]'));
  });

  it('hovering or focusing a row highlights the guest in 3D', () => {
    open('table');
    const row = q('[data-testid="guest-row"]')!;
    act(() => { row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    expect(state().hoveredItemId).toBe('vase1');
    act(() => { row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
    expect(state().hoveredItemId).toBeNull();
    act(() => { q('[data-testid="guest-select"]')!.focus(); });
    expect(state().hoveredItemId).toBe('vase1');
  });

  it('remove drops that row only, one undo entry, and the list stays open', () => {
    load([...worldItems().slice(0, 1), guestOf('v1', vaseProduct.id, 'table', 3, 0.75, 3), guestOf('v2', vaseProduct.id, 'table', 3.4, 0.75, 3)]);
    open('table');
    const past = state().past.length;
    click(qa('[data-testid="guest-remove"]')[0]!);
    expect(qa('[data-testid="guest-row"]').map((r) => r.dataset.guestId)).toEqual(['v2']);
    expect(state().past.length).toBe(past + 1);
    expect(state().sheet).toBe('guests');
  });

  it('replace opens the catalogue on that guest and the list comes back on the same host', () => {
    open('table');
    click(q('[data-testid="guest-replace"]'));
    expect(state().sheet).toBe('catalog');
    expect(state().replaceTarget).toEqual({ kind: 'item', id: 'vase1' });
    act(() => state().openSheet(null));
    expect(q('[data-testid="guests-panel"]')!.dataset.hostId).toBe('table');
  });
});

// @vitest-environment jsdom
import type * as BuiltinFinishes from '../builtinFinishes';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { surfaceRoom, surfaceScene } from '../surfaceProducts.fixtures';
import { Sheet } from './Sheet';
import { RoomSheet } from './StyleSheets';

// CV2-19 C: these tests drive the Kütüphane tab; the built-ins are shown with the master switch on.
vi.mock('../builtinFinishes', async (original) => ({ ...(await original<typeof BuiltinFinishes>()), SHOW_BUILTIN_FINISHES: true }));
vi.mock('../../api/client', () => ({ api: vi.fn(async () => ({ items: [], page: 1, pageSize: 24, total: 0 })) }));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop', isTouchFirst: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let editor: HTMLDivElement;

/** `wide` answers `(min-width: 768px)`; every other query is false. */
function stubViewport(wide: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width: 768px') ? wide : false,
    addEventListener() {},
    removeEventListener() {},
  }));
}

function render(node: ReactNode) {
  act(() => {
    root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
  });
}

const slider = () => editor.querySelector<HTMLElement>('[role="slider"]');
const panel = () => editor.querySelector<HTMLElement>('[data-testid="editor-sheet-panel"]')!;
const content = () => panel().lastElementChild as HTMLElement;
const key = (target: HTMLElement, name: string) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  });

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'room',
    name: 'd',
    version: 1,
    room: surfaceRoom,
    scene: surfaceScene(),
    products: [],
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  editor = document.createElement('div');
  editor.dataset.testid = 'editor';
  container.appendChild(editor);
  root = createRoot(editor);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('phone', () => {
  beforeEach(() => stubViewport(false));

  it('S1-UX phase A: an expandable sheet has a chevron button that toggles half and full; a plain sheet has none', () => {
    act(() => useEditorStore.getState().openSheet('floor'));
    render(<Sheet title="Zemin" onClose={() => {}}><p>x</p></Sheet>);
    expect(editor.querySelector('[data-testid="sheet-expand"]')).toBeNull();
    render(<Sheet title="Zemin" onClose={() => {}} expandable fillHeight><p>x</p></Sheet>);
    const button = editor.querySelector<HTMLButtonElement>('[data-testid="sheet-expand"]')!;
    expect(panel().dataset.snap).toBe('half');
    expect(button.getAttribute('aria-label')).toBe('Paneli genişlet');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    act(() => button.click());
    expect(panel().dataset.snap).toBe('full');
    expect(button.getAttribute('aria-label')).toBe('Paneli küçült');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    act(() => button.click());
    expect(panel().dataset.snap).toBe('half');
  });

  it('S1-UX phase A2: a back action renders in the title row, before the title, and calls back', () => {
    act(() => useEditorStore.getState().openSheet('floor'));
    const onBack = vi.fn();
    render(<Sheet title="Zemin" onClose={() => {}} back={{ label: 'Geri', onClick: onBack }}><p>x</p></Sheet>);
    const back = editor.querySelector<HTMLButtonElement>('[data-testid="sheet-back"]')!;
    const heading = editor.querySelector('h2')!;
    expect(back.getAttribute('aria-label')).toBe('Geri');
    expect(back.parentElement).toBe(heading.parentElement);
    expect(back.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => back.click());
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('is a non-modal sheet without a backdrop; the handle slider steps through the snaps', () => {
    act(() => useEditorStore.getState().openSheet('floor'));
    render(
      <Sheet title="Zemin" onClose={() => {}}>
        <button type="button">Inside</button>
      </Sheet>,
    );
    const dialog = editor.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('false');
    // The only "Vazgeç" is the close button: no full-screen backdrop button.
    // The only button outside the content is the close X ("Kapat"): no full-screen backdrop button.
    expect([...editor.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Kapat',
      'Inside',
    ]);
    const handle = slider()!;
    expect(handle.getAttribute('aria-label')).toBe('Panel yüksekliği');
    expect(handle.getAttribute('aria-valuetext')).toBe('Yarım');
    expect(panel().dataset.snap).toBe('half');
    key(handle, 'ArrowUp');
    expect(useEditorStore.getState().sheetSnap).toBe('full');
    expect(handle.getAttribute('aria-valuetext')).toBe('Tam');
    key(handle, 'Home');
    expect(handle.getAttribute('aria-valuetext')).toBe('Küçük (içerik gizli)');
    expect(handle.getAttribute('aria-valuenow')).toBe('0');
    key(handle, 'Enter');
    expect(useEditorStore.getState().sheetSnap).toBe('half');
    key(handle, 'End');
    expect(useEditorStore.getState().sheetSnap).toBe('full');
    key(handle, 'ArrowDown');
    expect(useEditorStore.getState().sheetSnap).toBe('half');
    // A tap (or a screen reader double-tap) cycles to the next stop; handle changes are not announced again.
    act(() => handle.click());
    expect(useEditorStore.getState().sheetSnap).toBe('full');
    act(() => handle.click());
    expect(useEditorStore.getState().sheetSnap).toBe('small');
    expect(editor.querySelector('[data-testid="sheet-announcer"]')!.textContent).toBe('');
  });

  it('inerts and hides the content at small, moves focus to the handle and back, announces, publishes --editor-sheet-h', () => {
    act(() => useEditorStore.getState().openSheet('floor'));
    render(
      <Sheet title="Zemin" onClose={() => {}}>
        <button type="button">Inside</button>
      </Sheet>,
    );
    const inside = [...editor.querySelectorAll('button')].find((b) => b.textContent === 'Inside')!;
    act(() => inside.focus());
    expect(content().hasAttribute('inert')).toBe(false);
    act(() => useEditorStore.getState().collapseSheetAfterPick('floor'));
    expect(content().hasAttribute('inert')).toBe(true);
    expect(content().classList.contains('invisible')).toBe(true);
    expect(document.activeElement).toBe(slider());
    // Collapsed by a pick, not on the handle: announced.
    expect(editor.querySelector('[data-testid="sheet-announcer"]')!.textContent).toBe(
      'Panel yüksekliği: Küçük (içerik gizli)',
    );
    // jsdom measures 0: the fallback header (84) + no safe area.
    expect(editor.style.getPropertyValue('--editor-sheet-h')).toBe('84px');
    // Opening the sheet again returns focus to the control that had it.
    key(slider()!, 'ArrowUp');
    expect(document.activeElement).toBe(inside);
    act(() => root.unmount());
    expect(editor.style.getPropertyValue('--editor-sheet-h')).toBe('0px');
    root = createRoot(editor);
  });

  it('caps half/full at the natural height; a short panel has one open stop (S5)', () => {
    // Only the content-sized inner wrapper has a height (jsdom lays nothing out; padding computes to 0).
    const height = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.dataset.sheetContent !== undefined ? 200 : 0;
      });
    act(() => useEditorStore.getState().openSheet('variant'));
    render(
      <Sheet title="Varyant" onClose={() => {}}>
        <p>Short</p>
      </Sheet>,
    );
    expect(panel().style.height).toBe('200px');
    expect(slider()!.getAttribute('aria-valuemax')).toBe('1');
    expect(slider()!.getAttribute('aria-valuetext')).toBe('Tam');
    key(slider()!, 'ArrowDown');
    expect(useEditorStore.getState().sheetSnap).toBe('small');
    key(slider()!, 'ArrowUp');
    expect(panel().style.height).toBe('200px');
    height.mockRestore();
  });

  it('GENEL-05: a sheet that covers the top is as tall as the editor at full, whatever its content; the header stays above it', () => {
    const height = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.dataset.sheetContent !== undefined ? 200 : 0;
      });
    act(() => useEditorStore.getState().openSheet('catalog'));
    const close = vi.fn();
    render(<Sheet title="Katalog" onClose={close} coversTop><p>Short</p></Sheet>);
    expect(panel().style.height).toBe(`${window.innerHeight}px`);
    expect(panel().className).toContain('pt-[env(safe-area-inset-top)]');
    // The way out: the X in the title row, or the handle.
    act(() => editor.querySelector<HTMLButtonElement>('button[aria-label="Kapat"]')!.click());
    expect(close).toHaveBeenCalledOnce();
    key(slider()!, 'ArrowDown');
    expect(panel().dataset.snap).toBe('half');
    expect(panel().style.height).toBe(`${Math.round(window.innerHeight / 2)}px`);
    expect(panel().className).not.toContain('safe-area-inset-top');
    height.mockRestore();
  });

  it('a text field taking focus raises the sheet to full (B1, soft keyboard)', () => {
    act(() => useEditorStore.getState().openSheet('catalog'));
    act(() => useEditorStore.getState().setSheetSnap('half'));
    render(
      <Sheet title="Katalog" onClose={() => {}}>
        <input type="search" aria-label="Ara" />
      </Sheet>,
    );
    act(() => editor.querySelector('input')!.focus());
    expect(useEditorStore.getState().sheetSnap).toBe('full');
  });

  it('collapses after a pointer swatch pick, not after a keyboard one or a target chip (60-B, S6)', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    act(() => useEditorStore.getState().openSheet('wall'));
    render(<RoomSheet tab="wall" onClose={() => {}} />);
    const swatches = () => editor.querySelectorAll<HTMLButtonElement>('.grid > button[aria-pressed="false"]');
    const swatch = swatches()[0]!;
    const chip = [...editor.querySelectorAll('button')].find((b) => b.textContent === 'Duvar 2')!;
    act(() => chip.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
    expect(useEditorStore.getState().sheetSnap).toBe('half');
    const before = useEditorStore.getState().past.length;
    act(() => swatch.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })));
    expect(useEditorStore.getState().past.length).toBe(before + 1);
    expect(useEditorStore.getState().sheetSnap).toBe('half');
    const other = swatches()[1]!;
    act(() => other.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
    expect(useEditorStore.getState().sheetSnap).toBe('small');
  });
});

describe('desktop', () => {
  beforeEach(() => stubViewport(true));

  it('keeps the floating card: no slider, no height, no lift, no collapse', () => {
    act(() => useEditorStore.getState().openSheet('floor'));
    render(<RoomSheet tab="floor" onClose={() => {}} />);
    expect(slider()).toBeNull();
    expect(panel().style.height).toBe('');
    expect(content().hasAttribute('inert')).toBe(false);
    expect(editor.style.getPropertyValue('--editor-sheet-h')).toBe('0px');
    const swatch = editor.querySelectorAll<HTMLButtonElement>('.grid > button[aria-pressed="false"]')[0]!;
    act(() => swatch.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
    expect(useEditorStore.getState().sheetSnap).toBe('half');
  });
});

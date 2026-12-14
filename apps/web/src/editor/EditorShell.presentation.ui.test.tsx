// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactRouter from 'react-router';
import type * as AiSheet from './sheets/AiSheet';
import { testI18n } from '../test-i18n';
import { EditorShell } from './EditorShell';
import { useEditorStore } from './editor.store';
import { editorKeydown } from './editorShortcuts';
import { guestProducts, guestRoom, guestScene, worldItems } from './guests.fixtures';
import { PRESENTATION_EXIT_FADE_MS } from './chrome/PresentationExit';

/** S1-02 §5 (shell): what presentation mode removes and keeps, its exit button (P2) and its keys (§4). */
const mocks = vi.hoisted(() => ({ aiRuntime: { mounts: 0, unmounts: 0 }, storage: { mounts: 0, unmounts: 0 } }));
vi.mock('@react-three/fiber', async () => (await import('../test-r3f-viewer')).fiberMock);
vi.mock('@react-three/drei', async () => (await import('../test-r3f-viewer')).dreiMock);
vi.mock('react-router', async (importOriginal) => ({ ...(await importOriginal<typeof ReactRouter>()), useNavigate: () => vi.fn(), Link: ({ children }: { children?: React.ReactNode }) => <a href="/plans">{children}</a> }));
vi.mock('./three/Viewport', () => ({ Viewport: () => <canvas data-testid="viewport" /> }));
vi.mock('./sheets/CostSheet', () => ({
  CostSheet: () => null,
  useCostSummary: () => null,
  useShellCost: () => null,
  CostSummaryProvider: ({ children }: { children: React.ReactNode }) => children,
}));
/** A stand-in that counts its mounts (renderless runtime that must stay mounted in the mode). */
async function tracked(counter: { mounts: number; unmounts: number }, testId: string) {
  const { useEffect } = await import('react');
  return function Tracked() {
    useEffect(() => {
      counter.mounts += 1;
      return () => void (counter.unmounts += 1);
    }, []);
    return <span data-testid={testId} hidden />;
  };
}
vi.mock('./sheets/AiSheet', async (importOriginal) => ({
  ...(await importOriginal<typeof AiSheet>()),
  AiRuntime: await tracked(mocks.aiRuntime, 'ai-runtime'),
}));
vi.mock('./StorageLifecycle', async () => ({ StorageLifecycle: await tracked(mocks.storage, 'storage-lifecycle') }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let root: Root;
let host: HTMLDivElement;
let pageKeys: ((e: KeyboardEvent) => void) | null = null;
const save = vi.fn();
const state = () => useEditorStore.getState();
const q = (selector: string) => document.body.querySelector<HTMLElement>(selector);
const exitButton = () => q('[data-testid="presentation-exit"]');
const key = (init: KeyboardEventInit, target: EventTarget = document.body) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  act(() => void target.dispatchEvent(event));
  return event;
};
const tap = (el: Element | null, detail = 1) => {
  if (!el) throw new Error('element not found');
  act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail })));
};
const menuItem = (name: string) =>
  [...document.body.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) => el.textContent?.trim() === name) ?? null;

/** The §3 chrome the shell itself renders in this setup (a plain room, no flags). */
const CHROME = [
  '[data-testid="save-button"]',
  '[data-testid="running-total"]',
  '[data-testid="summary-button"]',
  '[data-testid="issues-button"]',
  '[data-testid="editor-bottom-row"]',
  '[aria-label="Kamera"]',
  '[aria-label="Araçlar"]',
  '[data-testid="surface-picker"]:not(.sr-only)',
];
const chromeLeft = () => CHROME.filter((selector) => q(selector) !== null);

async function render({
  readOnly = false,
  withPageKeys = true,
  pageKeysFirst = false,
}: { readOnly?: boolean; withPageKeys?: boolean; pageKeysFirst?: boolean } = {}) {
  const installPageKeys = () => {
    pageKeys = (event: KeyboardEvent) => editorKeydown(event, save);
    window.addEventListener('keydown', pageKeys);
  };
  // In EditorPage the page's keydown effect runs on its first mount, before the shell mounts (it waits for the load): the page
  // listener comes first. The default here installs it after the shell's; both orders must toggle once.
  if (withPageKeys && pageKeysFirst) installPageKeys();
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(worldItems()), products: guestProducts, readOnly });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null, aiPhase: 'idle', presenting: false, presentationOptions: { outline: true, sizeLabel: true } });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const i18n = await testI18n('tr');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <EditorShell topBar={<header data-testid="viewer-banner" />} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
  // What EditorPage installs (`editorKeydown`).
  if (withPageKeys && !pageKeysFirst) installPageKeys();
}

beforeEach(() => {
  mocks.aiRuntime.mounts = mocks.aiRuntime.unmounts = 0;
  mocks.storage.mounts = mocks.storage.unmounts = 0;
  save.mockReset();
});
afterEach(() => {
  if (pageKeys) window.removeEventListener('keydown', pageKeys);
  pageKeys = null;
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('S1-02: the shell in presentation mode', () => {
  it('removes every piece of chrome from the DOM, keeps the runtime mounted and shows only the labelled exit button', async () => {
    await render();
    // Before: all of it (the issues button only shows with issues; the surface picker banner only during a pick).
    expect(chromeLeft()).toEqual(CHROME.filter((s) => !s.includes('surface-picker') && !s.includes('issues-button')));
    expect(exitButton()).toBeNull();
    act(() => void state().enterPresentation());
    expect(chromeLeft()).toEqual([]);
    expect(q('[data-testid="viewer-banner"]')).toBeNull();
    expect(q('[data-testid="viewport"]')).not.toBeNull();
    expect(q('[data-testid="ai-runtime"]')).not.toBeNull();
    expect(q('[data-testid="storage-lifecycle"]')).not.toBeNull();
    expect(mocks.aiRuntime.unmounts).toBe(0);
    expect(mocks.storage.unmounts).toBe(0);
    // The live regions stay (sr-only); nothing else is visible text.
    expect(document.body.querySelectorAll('[role="status"][aria-live="polite"].sr-only').length).toBeGreaterThan(0);
    const exit = exitButton()!;
    expect(exit.getAttribute('aria-label')).toBe('Sunumdan çık');
    expect(exit.tagName).toBe('BUTTON');
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons).toEqual([exit]);
  });

  it('Escape leaves and everything comes back', async () => {
    await render();
    act(() => void state().enterPresentation());
    const event = key({ key: 'Escape' });
    expect(event.defaultPrevented).toBe(true);
    expect(state().presenting).toBe(false);
    expect(chromeLeft().length).toBeGreaterThan(5);
    expect(exitButton()).toBeNull();
  });

  it('P enters from a 3D view and leaves again; not with a modifier, not held, not in the plan', async () => {
    await render();
    key({ key: 'p', ctrlKey: true });
    key({ key: 'p', repeat: true });
    expect(state().presenting).toBe(false);
    key({ key: 'p' });
    expect(state().presenting).toBe(true);
    key({ key: 'P', shiftKey: true });
    expect(state().presenting).toBe(false);
    act(() => state().setCameraMode('FLOOR_PLAN'));
    key({ key: 'p' });
    expect(state().presenting).toBe(false);
  });

  it('P in a text field types (no entry, no exit)', async () => {
    await render();
    const field = document.createElement('input');
    document.body.appendChild(field);
    const event = key({ key: 'p' }, field);
    expect(event.defaultPrevented).toBe(false);
    expect(state().presenting).toBe(false);
    act(() => void state().enterPresentation());
    expect(key({ key: 'p' }, field).defaultPrevented).toBe(false);
    expect(state().presenting).toBe(true);
    field.remove();
  });

  it('Escape during a drag cancels only the drag; the next one leaves', async () => {
    await render();
    act(() => void state().enterPresentation());
    const cancelDrag = vi.fn(() => useEditorStore.setState({ dragging: false, dragPointerId: null }));
    useEditorStore.setState({ dragging: true, dragPointerId: 1, cancelDrag });
    key({ key: 'Escape' });
    expect(cancelDrag).toHaveBeenCalledTimes(1);
    expect(state().presenting).toBe(true);
    key({ key: 'Escape' });
    expect(state().presenting).toBe(false);
  });

  it('undo, redo and save work; every other shortcut is ignored', async () => {
    await render();
    state().select('table');
    act(() => void state().enterPresentation());
    const undo = vi.fn();
    const redo = vi.fn();
    const rotateItem = vi.fn();
    const requestRemoveItem = vi.fn();
    const duplicateItem = vi.fn();
    useEditorStore.setState({ undo, redo, rotateItem, requestRemoveItem, duplicateItem });
    expect(key({ key: 'z', ctrlKey: true }).defaultPrevented).toBe(true);
    key({ key: 'Z', metaKey: true, shiftKey: true });
    expect(key({ key: 's', ctrlKey: true }).defaultPrevented).toBe(true);
    key({ key: 'r' });
    key({ key: 'Delete' });
    key({ key: 'd', ctrlKey: true });
    key({ key: 'ArrowLeft' });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(rotateItem).not.toHaveBeenCalled();
    expect(requestRemoveItem).not.toHaveBeenCalled();
    expect(duplicateItem).not.toHaveBeenCalled();
    expect(state().selectedId).toBe('table');
    expect(state().presenting).toBe(true);
  });

  it('Ctrl/Cmd+Y redoes in presentation mode, never while typing in an input or in read-only mode', async () => {
    await render();
    act(() => void state().enterPresentation());
    const redo = vi.fn();
    act(() => useEditorStore.setState({ redo }));
    expect(key({ key: 'y', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(key({ key: 'y', metaKey: true }).defaultPrevented).toBe(true);
    expect(redo).toHaveBeenCalledTimes(2);
    expect(key({ key: 'y' }).defaultPrevented).toBe(false);
    expect(key({ key: 'y', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    expect(key({ key: 'y', ctrlKey: true, altKey: true }).defaultPrevented).toBe(false);
    expect(redo).toHaveBeenCalledTimes(2);
    const field = document.createElement('input');
    document.body.appendChild(field);
    try {
      expect(key({ key: 'y', ctrlKey: true }, field).defaultPrevented).toBe(false);
      expect(key({ key: 'y', metaKey: true }, field).defaultPrevented).toBe(false);
      expect(redo).toHaveBeenCalledTimes(2);
    } finally {
      field.remove();
    }
    act(() => useEditorStore.setState({ readOnly: true }));
    expect(key({ key: 'y', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(redo).toHaveBeenCalledTimes(2);
  });

  it('the exit button fades after 2 s, stays hit-testable: the first tap reveals, the second leaves', async () => {
    vi.useFakeTimers();
    await render();
    act(() => void state().enterPresentation());
    expect(exitButton()!.dataset.revealed).toBe('true');
    expect(exitButton()!.className).toContain('opacity-100');
    act(() => void vi.advanceTimersByTime(PRESENTATION_EXIT_FADE_MS - 1));
    expect(exitButton()!.dataset.revealed).toBe('true');
    act(() => void vi.advanceTimersByTime(1));
    expect(exitButton()!.dataset.revealed).toBe('false');
    expect(exitButton()!.className).toContain('opacity-0');
    tap(exitButton());
    expect(state().presenting).toBe(true);
    expect(exitButton()!.dataset.revealed).toBe('true');
    // It fades again after another 2 s; a tap while it is visible leaves.
    act(() => void vi.advanceTimersByTime(PRESENTATION_EXIT_FADE_MS));
    expect(exitButton()!.dataset.revealed).toBe('false');
    tap(exitButton());
    tap(exitButton());
    expect(state().presenting).toBe(false);
    expect(exitButton()).toBeNull();
  });

  it('a keyboard press on the transparent button leaves at once', async () => {
    vi.useFakeTimers();
    await render();
    act(() => void state().enterPresentation());
    act(() => void vi.advanceTimersByTime(PRESENTATION_EXIT_FADE_MS));
    tap(exitButton(), 0); // Enter / Space report detail 0
    expect(state().presenting).toBe(false);
  });

  it('the Kamera menu enters (closing it) and holds the two switches; the item is disabled with a reason in the plan', async () => {
    await render();
    act(() => q('[aria-label="Kamera"]')!.click());
    const outline = menuItem('Seçim çerçevesi')!;
    const label = menuItem('Ölçü etiketi')!;
    expect(outline.getAttribute('role')).toBe('menuitemcheckbox');
    expect(outline.getAttribute('aria-checked')).toBe('true');
    act(() => label.click());
    expect(state().presentationOptions).toEqual({ outline: true, sizeLabel: false });
    expect(menuItem('Ölçü etiketi')!.getAttribute('aria-checked')).toBe('false');
    act(() => menuItem('Sunum modu')!.click());
    expect(state().presenting).toBe(true);
    expect(q('[role="menu"]')).toBeNull();
    key({ key: 'Escape' });
    act(() => state().setCameraMode('FLOOR_PLAN'));
    act(() => q('[aria-label="Kamera"]')!.click());
    const item = menuItem('Sunum modu')!;
    expect(item.hasAttribute('disabled')).toBe(true);
    const reason = document.getElementById(item.getAttribute('aria-describedby')!);
    expect(reason?.textContent).toContain('3D');
  });
});

describe('S1-02: the read-only viewer', () => {
  it('Escape and P work for a viewer (the shell\'s own handler; no outline or size switches offered)', async () => {
    await render({ readOnly: true, withPageKeys: false });
    expect(q('[data-testid="viewer-banner"]')).not.toBeNull();
    key({ key: 'p' });
    expect(state().presenting).toBe(true);
    expect(q('[data-testid="viewer-banner"]')).toBeNull();
    key({ key: 'Escape' });
    expect(state().presenting).toBe(false);
    key({ key: 'p' });
    key({ key: 'p' });
    expect(state().presenting).toBe(false);
    act(() => q('[aria-label="Kamera"]')!.click());
    expect(menuItem('Sunum modu')).not.toBeNull();
    expect(menuItem('Seçim çerçevesi')).toBeNull();
  });

  it.each([false, true])('a read-only editor page has both listeners: one P toggles once (page listener first: %s)', async (pageKeysFirst) => {
    await render({ readOnly: true, withPageKeys: true, pageKeysFirst });
    key({ key: 'p' });
    expect(state().presenting).toBe(true);
    key({ key: 'p' });
    expect(state().presenting).toBe(false);
    key({ key: 'p' });
    expect(state().presenting).toBe(true);
    key({ key: 'Escape' });
    expect(state().presenting).toBe(false);
    key({ key: 'Escape' });
    expect(state().presenting).toBe(false);
  });
});

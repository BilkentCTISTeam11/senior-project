// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeComposeDraft } from '@keyif/scene-schema';
import { editorKeydown } from './editorShortcuts';
import { useEditorStore } from './editor.store';
import { loadGroup, storedGroup, storedGroupWithOttoman, SYSTEM_ID } from './modularStore.fixtures';
import { state } from './recessTestKit';
import { useEditorIntents } from './usePlaceProduct';

vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: 5 } } } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./editor.api', () => ({ fetchProductsBatch: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });

beforeEach(() => {
  loadGroup(storedGroup().scene);
  useEditorStore.setState({ designId: 'design' });
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('shortcuts while the configurator sheet is open (MOD-3 §3.4)', () => {
  it('Delete, R, Cmd+D and undo/redo are suspended; Cmd+S still saves; Escape is left to the sheet', () => {
    state().select('m1');
    state().rotateItem('m1', 0.1); // an undo step to prove undo does not run
    const save = vi.fn();
    state().openModularSheet({ mode: 'new' });
    const scene = state().scene;
    for (const init of [
      { key: 'Delete' },
      { key: 'Backspace' },
      { key: 'r' },
      { key: 'd', metaKey: true },
      { key: 'z', metaKey: true },
      { key: 'z', ctrlKey: true, shiftKey: true },
      { key: 'Escape' },
    ]) {
      const e = key(init);
      editorKeydown(e, save);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(state().deleteTarget).toBeNull();
    expect(state().scene).toBe(scene);
    expect(state().past).toHaveLength(1);
    expect(state().modularSheet).not.toBeNull();
    expect(save).not.toHaveBeenCalled();
    const s = key({ key: 's', metaKey: true });
    editorKeydown(s, save);
    expect(s.defaultPrevented).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('they work again once the sheet is closed', () => {
    state().select('m1');
    state().openModularSheet({ mode: 'new' });
    state().closeModularSheet();
    editorKeydown(key({ key: 'Delete' }), vi.fn());
    expect(state().deleteTarget).toBe('m1');
    state().cancelRemoveItem();
    editorKeydown(key({ key: 'd', metaKey: true }), vi.fn());
    expect(state().placementNotice).toBe('editor.modular.configureGroup');
  });
});

describe('a selected ottoman (MOD-7 7b-3)', () => {
  it('the arrow keys nudge and R turns the whole group, the ottoman included', () => {
    loadGroup(storedGroupWithOttoman().scene);
    state().select('o1');
    const before = state().scene!.items.map((i) => [i.id, i.position.x] as const);
    const arrow = key({ key: 'ArrowRight' });
    editorKeydown(arrow, vi.fn());
    expect(arrow.defaultPrevented).toBe(true);
    for (const [id, x] of before) expect(state().scene!.items.find((i) => i.id === id)!.position.x).toBeCloseTo(x + 0.05, 6);
    editorKeydown(key({ key: 'r' }), vi.fn());
    const comp = state().scene!.compositions![0]!;
    expect(comp.rotationY).toBeCloseTo(Math.PI / 12, 6);
    expect(comp.modules.find((m) => m.itemId === 'o1')!.pose).toBeDefined();
    expect(state().past).toHaveLength(2);
  });
});

describe('?compose= in the editor URL (MOD-3 §3.4)', () => {
  function Harness() {
    useEditorIntents('design', true);
    return null;
  }
  async function mount(search: string) {
    const router = createMemoryRouter([{ path: '/editor/design', element: <Harness /> }], { initialEntries: [`/editor/design${search}`] });
    const element = document.createElement('div');
    document.body.appendChild(element);
    const root = createRoot(element);
    await act(async () => {
      root.render(
        <StrictMode>
          <RouterProvider router={router} />
        </StrictMode>,
      );
    });
    return { router, unmount: () => act(() => root.unmount()) };
  }
  const draft = { s: SYSTEM_ID, r: 1, f: 'dove', m: [['laf-loveseat'], ['armless-chair'], ['raf-loveseat']] as [string][] };

  it('opens the configurator sheet prefilled, never adds anything, and strips the parameter', async () => {
    const before = state().scene;
    const view = await mount(`?perf=1&compose=${encodeComposeDraft(draft)}`);
    expect(state().modularSheet).toEqual({ mode: 'new', draft });
    expect(state().scene).toBe(before);
    expect(state().past).toHaveLength(0);
    expect(state().dirty).toBe(false);
    expect(view.router.state.location.search).toBe('?perf=1');
    view.unmount();
  });

  it('a link over the 2 kB cap or with a bad payload opens nothing', async () => {
    const huge = await mount(`?compose=${'A'.repeat(2049)}`);
    expect(state().modularSheet).toBeNull();
    expect(huge.router.state.location.search).toBe('');
    expect(state().placementNotice).toBe('editor.modular.composeInvalid');
    huge.unmount();
    const bad = await mount('?compose=%%%');
    expect(state().modularSheet).toBeNull();
    bad.unmount();
  });

  it('with the flag off the sheet stays closed', async () => {
    useEditorStore.setState({ modularEnabled: false });
    const view = await mount(`?compose=${encodeComposeDraft(draft)}`);
    expect(state().modularSheet).toBeNull();
    expect(state().scene!.compositions).toHaveLength(1);
    view.unmount();
  });
});

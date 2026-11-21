// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as EditorApi from './editor.api';
import type * as ReactRouter from 'react-router';
import { requiredSceneCapabilities, type ComposeDraft } from '@keyif/scene-schema';
import { ottomanView, storageView, view as publicView } from '../configurator/modular.fixtures';
import { fakeGltf, resetR3f, setGltfLoaded, silenceIntrinsicWarnings } from '../test-r3f-viewer';
import { testI18n } from '../test-i18n';
import { EditorShell } from './EditorShell';
import { useEditorStore } from './editor.store';
import { compOf, guestOn, loadGroup, sceneItem, sofaProducts, storedGroup } from './modularStore.fixtures';
import { state } from './recessTestKit';

/** MOD-3b §3.4: the `'modular'` sheet of the editor shell: Viewport swap, Escape and discard, place, reconfigure and the guests confirmation. */
const mocks = vi.hoisted(() => ({ viewport: { mounts: 0, unmounts: 0 }, bySlug: vi.fn(), byId: vi.fn(), byProduct: vi.fn(), batch: vi.fn() }));
vi.mock('@react-three/fiber', async () => (await import('../test-r3f-viewer')).fiberMock);
vi.mock('@react-three/drei', async () => (await import('../test-r3f-viewer')).dreiMock);
vi.mock('react-router', async (importOriginal) => ({ ...(await importOriginal<typeof ReactRouter>()), useNavigate: () => vi.fn(), Link: ({ children }: { children?: React.ReactNode }) => <a href="/plans">{children}</a> }));
vi.mock('./three/Viewport', async () => {
  const { useEffect } = await import('react');
  return {
    Viewport: () => {
      useEffect(() => {
        mocks.viewport.mounts += 1;
        return () => {
          mocks.viewport.unmounts += 1;
        };
      }, []);
      return <div data-testid="viewport" />;
    },
  };
});
// CV3 (main merge): the shell computes the cost once (`useShellCost`) and shares it through `CostSummaryProvider`.
vi.mock('./sheets/CostSheet', () => ({
  CostSheet: () => null,
  useCostSummary: () => null,
  useShellCost: () => null,
  CostSummaryProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../configurator/modular.api', () => ({ fetchModularBySlug: mocks.bySlug, fetchModularByProduct: mocks.byProduct, fetchModularById: mocks.byId }));
vi.mock('./editor.api', async (importOriginal) => ({ ...(await importOriginal<typeof EditorApi>()), fetchProductsBatch: mocks.batch }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= FakeResizeObserver;

let root: Root;
let host: HTMLDivElement;
let stored: ReturnType<typeof storedGroup>;
const q = (selector: string) => host.querySelector<HTMLElement>(selector);
const qa = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)];
const click = (el: Element | null) => {
  if (!el) throw new Error('element not found');
  act(() => (el as HTMLElement).click());
};
const escape = (target: Element | null) => act(() => void target!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
const ready = () => vi.waitFor(() => expect(q('[data-testid="modular-configurator"]')).not.toBeNull());
const open = async (request: Parameters<ReturnType<typeof state>['openModularSheet']>[0]) => {
  act(() => void state().openModularSheet(request));
  await ready();
};
const removeButtons = () => qa('[data-testid^="tile-"] button:not([aria-pressed])');

beforeEach(async () => {
  resetR3f();
  silenceIntrinsicWarnings();
  // Loaded, not pending: a never-resolving GLTF keeps a Suspense retry alive, which spins React's act() on a parent re-render.
  for (const row of publicView().mapping) setGltfLoaded(row.product.mobileGlb!, fakeGltf(0).gltf);
  mocks.viewport.mounts = 0;
  mocks.viewport.unmounts = 0;
  mocks.bySlug.mockReset().mockImplementation(async () => publicView());
  mocks.byId.mockReset().mockImplementation(async () => publicView());
  mocks.byProduct.mockReset().mockImplementation(async () => publicView());
  mocks.batch.mockReset().mockImplementation(async () => sofaProducts);
  stored = storedGroup();
  loadGroup(stored.scene);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const i18n = await testI18n('tr');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <EditorShell />
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('open / close cycle', () => {
  it('unmounts the Viewport while the sheet is open and mounts it again on close', async () => {
    expect(q('[data-testid="viewport"]')).not.toBeNull();
    expect(mocks.viewport).toEqual({ mounts: 1, unmounts: 0 });
    await open({ mode: 'new', systemSlug: 'bagley' });
    expect(q('[data-testid="viewport"]')).toBeNull();
    expect(mocks.viewport).toEqual({ mounts: 1, unmounts: 1 });
    expect(q('[data-testid="modular-sheet"]')!.getAttribute('data-mode')).toBe('new');
    click(q('[data-testid="modular-sheet-close"]'));
    expect(q('[data-testid="modular-sheet"]')).toBeNull();
    expect(q('[data-testid="viewport"]')).not.toBeNull();
    expect(mocks.viewport).toEqual({ mounts: 2, unmounts: 1 });
  });

  it('clears hover and the toolbar position and ends a drag before the Viewport goes', async () => {
    useEditorStore.setState({ hoveredItemId: 'm1', toolbarPosition: { x: 4, y: 5 } });
    state().setDragging(true, 1);
    await open({ mode: 'new', systemSlug: 'bagley' });
    expect(state()).toMatchObject({ dragging: false, hoveredItemId: null, toolbarPosition: null });
  });

  it('five open/close cycles leave exactly one Viewport mounted at the end', async () => {
    for (let i = 0; i < 5; i += 1) {
      await open({ mode: 'new', systemSlug: 'bagley' });
      click(q('[data-testid="modular-sheet-close"]'));
    }
    expect(mocks.viewport.mounts - mocks.viewport.unmounts).toBe(1);
  });

  it('is hidden when the flag is off (even if a request is set), and the Viewport stays', async () => {
    loadGroup(stored.scene, { enabled: false });
    expect(state().openModularSheet({ mode: 'new', systemSlug: 'bagley' })).toBe(false);
    act(() => void useEditorStore.setState({ modularSheet: { mode: 'new', systemSlug: 'bagley' } }));
    expect(q('[data-testid="modular-sheet"]')).toBeNull();
    expect(q('[data-testid="viewport"]')).not.toBeNull();
  });
});

describe('Escape and the discard confirmation', () => {
  it('closes at once when nothing was edited', async () => {
    await open({ mode: 'new', systemSlug: 'bagley' });
    escape(q('[data-testid="modular-configurator"]'));
    expect(q('[data-testid="modular-sheet"]')).toBeNull();
  });

  it('asks first when the draft is dirty; Escape in the dialog keeps editing, the confirm discards', async () => {
    await open({ mode: 'new', systemSlug: 'bagley' });
    click(removeButtons()[0]!);
    escape(q('[data-testid="modular-configurator"]'));
    expect(q('[data-testid="modular-discard"]')!.textContent).toContain('Değişiklikler silinsin mi?');
    expect(q('[data-testid="modular-sheet"]')).not.toBeNull();
    escape(q('[data-testid="modular-discard"]'));
    expect(q('[data-testid="modular-discard"]')).toBeNull();
    expect(q('[data-testid="modular-sheet"]')).not.toBeNull();
    click(q('[data-testid="modular-sheet-close"]'));
    click(q('[data-testid="modular-discard-confirm"]'));
    expect(q('[data-testid="modular-sheet"]')).toBeNull();
    expect(state().past).toHaveLength(0);
  });

  it('Escape still closes the sheet after a click on the canvas left focus on the body', async () => {
    await open({ mode: 'new', systemSlug: 'bagley' });
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(q('[data-testid="modular-sheet"]')).toBeNull();
  });

  it('suspends the editor shortcuts while open (Delete does not reach the selection)', async () => {
    state().select('m1');
    await open({ mode: 'new', systemSlug: 'bagley' });
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));
    expect(state().deleteTarget).toBeNull();
  });
});

describe('new group', () => {
  it('"Odaya yerleştir" places the draft as one group in one commit and closes the sheet', async () => {
    loadGroup({ ...stored.scene, items: [], compositions: undefined });
    await open({ mode: 'new', systemSlug: 'bagley' });
    await act(async () => q('[data-testid="place"]')!.click());
    await vi.waitFor(() => expect(q('[data-testid="modular-sheet"]')).toBeNull());
    expect(state().scene!.compositions).toHaveLength(1);
    expect(state().scene!.items).toHaveLength(3);
    expect(state().past).toHaveLength(1);
    expect(mocks.batch).toHaveBeenCalled();
  });

  it('keeps the sheet open and says why when the group cannot be placed', async () => {
    loadGroup({ ...stored.scene, items: [], compositions: undefined }, { limit: 0 });
    await open({ mode: 'new', systemSlug: 'bagley' });
    await act(async () => q('[data-testid="place"]')!.click());
    await vi.waitFor(() => expect(q('[data-testid="place-notice"]')).not.toBeNull());
    expect(q('[data-testid="modular-sheet"]')).not.toBeNull();
    expect(state().scene!.items).toHaveLength(0);
  });

  it('a ?compose= draft with no known slug opens prefilled through the by-id read', async () => {
    const other = '22222222-2222-4222-8222-222222222222';
    mocks.byId.mockImplementation(async () => publicView({ system: { ...publicView().system, id: other } }));
    const draft = { s: other, r: 1, f: 'dove', m: [['laf-loveseat'], ['armless-chair']] as [string][] };
    await open({ mode: 'new', draft });
    expect(mocks.byId).toHaveBeenCalledWith(draft.s, expect.anything());
    expect(mocks.bySlug).not.toHaveBeenCalled();
    expect(qa('[data-testid^="tile-"]')).toHaveLength(2);
  });
});

describe('MOD-9c: a storage system', () => {
  it('the sheet reads "Raf sistemi yapılandırıcı" and the configurator the storage wording; a sofa keeps "Kanepe yapılandırıcı"', async () => {
    await open({ mode: 'new', systemSlug: 'bagley' });
    expect(q('[data-testid="modular-sheet"]')!.getAttribute('aria-label')).toBe('Kanepe yapılandırıcı');
    escape(q('[data-testid="modular-sheet"]'));
    await vi.waitFor(() => expect(q('[data-testid="modular-sheet"]')).toBeNull());
    for (const row of storageView().mapping) setGltfLoaded(row.product.mobileGlb!, fakeGltf(0).gltf);
    mocks.bySlug.mockImplementation(async () => storageView());
    await open({ mode: 'new', systemSlug: 'iris-cx' });
    expect(q('[data-testid="modular-sheet"]')!.getAttribute('aria-label')).toBe('Raf sistemi yapılandırıcı');
    expect(q('[data-testid="dimensions"]')!.textContent).toBe('120 × 29 × 120 cm');
    expect(qa('[data-testid^="free-add-"]')).toEqual([]);
  });
});

describe('MOD-7 7b-2: a ?compose= draft with an ottoman', () => {
  it('opens prefilled with the ottoman and places the group with it (capability modular-v2)', async () => {
    for (const finish of ['dove', 'linen']) setGltfLoaded(`/footrest-${finish}-m.glb`, fakeGltf(0).gltf);
    mocks.byId.mockImplementation(async () => ottomanView());
    mocks.bySlug.mockImplementation(async () => ottomanView());
    loadGroup({ ...stored.scene, items: [], compositions: undefined });
    const draft: ComposeDraft = { s: ottomanView().system.id, r: 1, f: 'dove', m: [['laf-loveseat'], ['raf-loveseat']], o: [['footrest', 0.69, 1.7, 'linen']] };
    await open({ mode: 'new', draft });
    expect(qa('[data-testid^="tile-"]')).toHaveLength(3);
    expect(qa('[data-testid^="tile-"][data-free]')).toHaveLength(1);
    expect(q('[data-testid="notice"]')).toBeNull();
    await act(async () => q('[data-testid="place"]')!.click());
    await vi.waitFor(() => expect(q('[data-testid="modular-sheet"]')).toBeNull());
    const scene = state().scene!;
    const comp = scene.compositions![0]!;
    const ottoman = comp.modules.find((m) => m.pose !== undefined)!;
    expect(comp.modules).toHaveLength(3);
    expect([ottoman.moduleKey, ottoman.finishKey]).toEqual(['footrest', 'linen']);
    expect(ottoman.pose).toEqual({ x: 0.69, z: 1.7, rotationY: 0 });
    expect(scene.items).toHaveLength(3);
    expect(scene.items.find((i) => i.id === ottoman.itemId)!.productId).toBe('p-footrest-linen');
    expect(requiredSceneCapabilities(scene)).toContain('modular-v2');
  });
});

describe('reconfigure', () => {
  it('Uygula applies the edited draft; guests on a removed module need a confirmation first', async () => {
    loadGroup({ ...stored.scene, items: [...stored.scene.items, guestOn('g1', 'm2', stored.scene)] });
    await open({ mode: 'reconfigure', compositionId: 'c1' });
    expect(q('[data-testid="place"]')!.textContent).toBe('Uygula');
    expect(mocks.byProduct).toHaveBeenCalled();
    // Remove the last tile (raf-loveseat = m2, which carries the lamp).
    click(removeButtons().at(-1)!);
    await act(async () => q('[data-testid="place"]')!.click());
    await vi.waitFor(() => expect(q('[data-testid="modular-guests"]')).not.toBeNull());
    expect(q('[data-testid="modular-guests"]')!.textContent).toContain('1 ürünü');
    expect(compOf()!.modules).toHaveLength(3);
    await act(async () => q('[data-testid="modular-guests-confirm"]')!.click());
    await vi.waitFor(() => expect(q('[data-testid="modular-sheet"]')).toBeNull());
    expect(compOf()!.modules.map((m) => m.itemId)).toEqual(['m0', 'm1']);
    expect(state().scene!.items.some((i) => i.id === 'g1')).toBe(false);
    expect(state().past).toHaveLength(1);
    expect(sceneItem('m0').position.x).toBeGreaterThan(0);
  });

  it('cancelling the guests confirmation changes nothing', async () => {
    loadGroup({ ...stored.scene, items: [...stored.scene.items, guestOn('g1', 'm2', stored.scene)] });
    await open({ mode: 'reconfigure', compositionId: 'c1' });
    click(removeButtons().at(-1)!);
    await act(async () => q('[data-testid="place"]')!.click());
    await vi.waitFor(() => expect(q('[data-testid="modular-guests"]')).not.toBeNull());
    click(q('[data-testid="modular-guests-cancel"]'));
    expect(q('[data-testid="modular-guests"]')).toBeNull();
    expect(state().past).toHaveLength(0);
    expect(compOf()!.modules).toHaveLength(3);
  });
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { ApiError } from '../api/client';
import i18n from '../i18n';
import { flushBeforeSwitch } from './designSwitch';
import { useEditorStore } from './editor.store';
import { EditorPage } from './EditorPage';
import type * as EditorApi from './editor.api';
import type * as ReactI18next from 'react-i18next';

/** Task 68: switching /editor/A to /editor/B keeps EditorPage mounted; nothing of A may be saved into B or survive on B. */
const mocks = vi.hoisted(() => ({
  route: { id: 'A' },
  mutateAsync: vi.fn(),
  fetchModular: vi.fn(),
  design: {} as { data?: unknown },
  room: {} as { data?: unknown },
  fetchProducts: vi.fn(),
  shell: { props: null as null | Record<string, unknown> },
}));
vi.mock('react-router', () => ({ useParams: () => ({ designId: mocks.route.id }), useLocation: () => ({ key: 'test', state: null }), useNavigate: () => vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./EditorShell', () => ({
  EditorShell: (props: Record<string, unknown>) => {
    mocks.shell.props = props;
    return null;
  },
}));
vi.mock('./share/ShareDialog', () => ({ ShareDialog: () => <div data-testid="share" /> }));
vi.mock('./useOpeningsPersist', () => ({ useApplyOpeningProduct: () => vi.fn() }));
vi.mock('./useEditorDeepLink', () => ({ useEditorDeepLink: () => undefined }));
vi.mock('./usePlaceProduct', () => ({ useEditorIntents: () => ({ spotsAdded: 0, dismissSpots: () => undefined }) }));
// PRO-V1-8: the off-platform products are a react-query read of their own (EditorPage.external.test.tsx).
vi.mock('./external/externalItems', async (importOriginal) => ({ ...(await importOriginal<object>()), useDesignExternalProducts: () => ({ data: undefined, isError: false }) }));
vi.mock('./editor.api', async (importOriginal) => ({
  ...(await importOriginal<typeof EditorApi>()),
  fetchProductsBatch: mocks.fetchProducts,
  fetchModularCatalogueForScene: mocks.fetchModular,
  useDesign: () => mocks.design,
  useRoom: () => mocks.room,
  useSaveDesign: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
}));
const queryClient = new QueryClient();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
} as never;
const loadDesign = (designId: string, version: number) =>
  useEditorStore.getState().load({ designId, roomId: 'r', name: designId, version, products: [], room, scene: emptyScene('r') });
const ctrlS = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
const flush = () => useEditorStore.getState().flushDesignSave!();

describe('EditorPage: switching from one design to another', () => {
  let root: ReturnType<typeof createRoot>;
  let host: HTMLElement;
  let mounted = true;
  const originals = { restore: useEditorStore.getState().restoreBuiltinSurfaces, demote: useEditorStore.getState().demoteMatchItems };
  const render = () => act(() => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
  /** The route moves to `id` and the page renders (the store still holds the old design until `load()`). */
  const navigate = (id: string) => {
    mocks.route.id = id;
    render();
  };
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.route.id = 'A';
    mocks.mutateAsync.mockReset();
    mocks.fetchModular.mockReset();
    mocks.fetchModular.mockResolvedValue(null);
    mocks.fetchProducts.mockReset();
    mocks.fetchProducts.mockResolvedValue([]);
    mocks.design = {};
    mocks.room = {};
    mocks.shell.props = null;
    useEditorStore.setState({ designId: null, sheet: null, restoreBuiltinSurfaces: originals.restore, demoteMatchItems: originals.demote });
    loadDesign('A', 1);
    mounted = true;
    host = document.createElement('div');
    root = createRoot(host);
    render();
  });
  afterEach(() => {
    if (mounted) act(() => root.unmount());
    vi.useRealTimers();
  });

  it('with equal ids a save goes to that design and marks it saved', async () => {
    mocks.mutateAsync.mockResolvedValue({ version: 2, scene: useEditorStore.getState().scene });
    await act(async () => void (await flush()));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(mocks.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ designId: 'A', baseVersion: 1 }));
    expect(useEditorStore.getState().version).toBe(2);
  });

  it('G1: with the route on B and the store on A, autosave, flush and Ctrl+S send nothing', async () => {
    navigate('B');
    act(() => useEditorStore.setState({ dirty: true, lastChangeAt: Date.now() }));
    await act(async () => vi.advanceTimersByTime(60_000));
    let answer: string | null = 'x';
    await act(async () => {
      answer = await flush();
    });
    await act(async () => {
      ctrlS();
    });
    expect(answer).toBe('editor.switch.notReady');
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
  });

  it('G1: a retry after the store moved to B (inside the save loop) sends no second PUT', async () => {
    mocks.mutateAsync.mockImplementationOnce(async () => {
      loadDesign('B', 1); // the store moves on while the first request is in flight (the route id ref is still A: stale in the other direction)
      throw new ApiError({ statusCode: 422, code: 'MATCH_ORIGIN_INVALID', message: 'x', details: { itemIds: ['i'] } });
    });
    let answer: string | null = 'x';
    await act(async () => {
      answer = await flush();
    });
    expect(answer).toBeNull();
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it('Ctrl+S after a switch and a completed load of B PUTs to B, not A', async () => {
    mocks.mutateAsync.mockResolvedValue({ version: 8, scene: emptyScene('r') });
    navigate('B');
    act(() => loadDesign('B', 7));
    await act(async () => {
      ctrlS();
    });
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(mocks.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ designId: 'B', baseVersion: 7 }));
  });

  it('G2: a save of A that resolves after B was loaded leaves B untouched (version, dirty, modular catalogue)', async () => {
    let resolve!: (value: unknown) => void;
    mocks.mutateAsync.mockReturnValue(new Promise((r) => (resolve = r)));
    mocks.fetchModular.mockResolvedValue({ catalog: new Map([['p', {}]]), visibleProductIds: new Set(['p']) });
    const setModular = vi.fn();
    let pending!: Promise<string | null>;
    act(() => {
      pending = flush();
    });
    navigate('B');
    act(() => loadDesign('B', 5));
    act(() => useEditorStore.setState({ dirty: true, setModularCatalogue: setModular }));
    const baseline = useEditorStore.getState().validationBaseline;
    await act(async () => {
      resolve({ version: 2, scene: emptyScene('r') });
      await pending;
    });
    const s = useEditorStore.getState();
    expect(s.designId).toBe('B');
    expect(s.version).toBe(5);
    expect(s.dirty).toBe(true);
    expect(s.validationBaseline).toBe(baseline);
    expect(setModular).not.toHaveBeenCalled();
  });

  it('G3: the share dialog, the save banner and an outdated/too-large flag of A do not follow to B', async () => {
    mocks.mutateAsync.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'SCENE_CAPABILITY_REQUIRED', message: 'x' }));
    act(() => (mocks.shell.props!.onShare as () => void)());
    expect(host.querySelector('[data-testid="share"]')).not.toBeNull();
    await act(async () => void (await flush()));
    expect(mocks.shell.props!.saveError).toBe('apiErrors.SCENE_CAPABILITY_REQUIRED');
    // A is outdated: another save on A is refused without a request.
    await act(async () => void (await flush()));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);

    navigate('B');
    act(() => loadDesign('B', 3));
    expect(host.querySelector('[data-testid="share"]')).toBeNull();
    expect(mocks.shell.props!.saveError).toBeNull();
    mocks.mutateAsync.mockResolvedValue({ version: 4, scene: emptyScene('r') });
    await act(async () => void (await flush()));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    expect(useEditorStore.getState().version).toBe(4);
  });

  it('G3: a load error of A does not replace the page of B', async () => {
    mocks.design = { data: { id: 'A', roomId: 'r', name: 'A', version: 1, scene: emptyScene('r') } };
    mocks.room = { data: { id: 'r', document: room } };
    mocks.fetchProducts.mockRejectedValue(new Error('boom'));
    act(() => useEditorStore.setState({ designId: null }));
    render();
    await act(async () => undefined);
    expect(host.textContent).not.toBe('');
    mocks.design = {};
    mocks.room = {};
    navigate('B');
    act(() => loadDesign('B', 1));
    expect(host.textContent).toBe(''); // the (stubbed) shell, no error alert, no loading text
    expect(mocks.shell.props).not.toBeNull();
  });
  describe('a refused save of A that settles after B was loaded', () => {
    const refusals: Array<[string, () => ApiError]> = [
      ['SURFACE_PRODUCT_INVALID', () => new ApiError({ statusCode: 422, code: 'SURFACE_PRODUCT_INVALID', message: 'x', details: { field: 'FLOOR' } })],
      ['MATCH_ORIGIN_INVALID', () => new ApiError({ statusCode: 422, code: 'MATCH_ORIGIN_INVALID', message: 'x', details: { itemIds: ['i'] } })],
      ['SCENE_CAPABILITY_REQUIRED', () => new ApiError({ statusCode: 409, code: 'SCENE_CAPABILITY_REQUIRED', message: 'x' })],
      ['PAYLOAD_TOO_LARGE', () => new ApiError({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'x' })],
      ['QUOTA_EXCEEDED', () => new ApiError({ statusCode: 402, code: 'QUOTA_EXCEEDED', message: 'x' })],
      ['a generic error', () => new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'boom' })],
    ];
    it.each(refusals)('%s: B (scene, dirty, banner, save ability) stays untouched', async (_name, make) => {
      const restore = vi.fn(() => true);
      const demote = vi.fn();
      useEditorStore.setState({ restoreBuiltinSurfaces: restore, demoteMatchItems: demote });
      let reject!: (e: unknown) => void;
      mocks.mutateAsync.mockReturnValueOnce(new Promise((_, r) => (reject = r)));
      let pending!: Promise<string | null>;
      act(() => {
        pending = flush();
      });
      navigate('B');
      act(() => loadDesign('B', 5));
      act(() => useEditorStore.setState({ dirty: true }));
      const sceneB = useEditorStore.getState().scene;
      let answer: string | null = 'x';
      await act(async () => {
        reject(make());
        answer = await pending;
      });
      expect(answer).toBeNull();
      expect(restore).not.toHaveBeenCalled();
      expect(demote).not.toHaveBeenCalled();
      expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
      expect(useEditorStore.getState().scene).toBe(sceneB);
      expect(useEditorStore.getState().dirty).toBe(true);
      expect(mocks.shell.props!.saveError).toBeNull();
      // B can still save (neither outdated nor autosave-off leaked).
      mocks.mutateAsync.mockResolvedValue({ version: 6, scene: sceneB });
      await act(async () => void (await flush()));
      expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
      expect(mocks.mutateAsync).toHaveBeenLastCalledWith(expect.objectContaining({ designId: 'B' }));
      act(() => useEditorStore.setState({ dirty: true, lastChangeAt: Date.now() }));
      await act(async () => vi.advanceTimersByTime(60_000));
      expect(mocks.mutateAsync).toHaveBeenCalledTimes(3); // autosave of B is not switched off either
    });
  });

  describe('the same refusal in the same design behaves as before', () => {
    it('SURFACE_PRODUCT_INVALID restores the built-in surface and saves again', async () => {
      const restore = vi.fn(() => true);
      useEditorStore.setState({ restoreBuiltinSurfaces: restore });
      mocks.mutateAsync
        .mockRejectedValueOnce(new ApiError({ statusCode: 422, code: 'SURFACE_PRODUCT_INVALID', message: 'x', details: { field: 'FLOOR' } }))
        .mockResolvedValueOnce({ version: 2, scene: useEditorStore.getState().scene });
      await act(async () => void (await flush()));
      expect(restore).toHaveBeenCalledWith('FLOOR');
      expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    });
    it('MATCH_ORIGIN_INVALID demotes the named items and saves again', async () => {
      const demote = vi.fn();
      useEditorStore.setState({ demoteMatchItems: demote });
      mocks.mutateAsync
        .mockRejectedValueOnce(new ApiError({ statusCode: 422, code: 'MATCH_ORIGIN_INVALID', message: 'x', details: { itemIds: ['i'] } }))
        .mockResolvedValueOnce({ version: 2, scene: useEditorStore.getState().scene });
      await act(async () => void (await flush()));
      expect(demote).toHaveBeenCalledWith(['i']);
      expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    });
    it('PAYLOAD_TOO_LARGE shows its banner and a generic error shows its message', async () => {
      mocks.mutateAsync.mockRejectedValueOnce(new ApiError({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'x' }));
      await act(async () => void (await flush()));
      expect(mocks.shell.props!.saveError).toBe('apiErrors.PAYLOAD_TOO_LARGE');
      mocks.mutateAsync.mockRejectedValueOnce(new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'boom' }));
      let answer: string | null = null;
      await act(async () => {
        answer = await flush();
      });
      expect(answer).not.toBeNull();
      expect(mocks.shell.props!.saveError).toBe(answer);
    });
  });

  it('A to B to A in quick succession: the store (A) matches the route (A) and saving works', async () => {
    navigate('B');
    navigate('A');
    mocks.mutateAsync.mockResolvedValue({ version: 2, scene: useEditorStore.getState().scene });
    await act(async () => void (await flush()));
    expect(useEditorStore.getState().designId).toBe('A');
    expect(mocks.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ designId: 'A', baseVersion: 1 }));
    expect(useEditorStore.getState().version).toBe(2);
  });

  it('an autosave timer armed on A fires after the route moved to B: no request', async () => {
    act(() => useEditorStore.setState({ dirty: true, lastChangeAt: Date.now() }));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    navigate('B'); // the effect deps are unchanged, so the timer armed for A stays pending
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
  });

  it('an unmount during a flushBeforeSwitch retry leaves no unhandled rejection and no timer', async () => {
    const busy = i18n.t('editor.roomHeight.designSaveBusy');
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    act(() => useEditorStore.setState({ dirty: true }));
    const flushSpy = vi.fn(async () => busy);
    act(() => useEditorStore.setState({ flushDesignSave: flushSpy }));
    const result = flushBeforeSwitch('A');
    await act(async () => void (await Promise.resolve()));
    mounted = false;
    act(() => root.unmount());
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    queryClient.clear(); // the cache's own clean-up timers
    await expect(result).resolves.toEqual({ ok: false, message: busy });
    expect(flushSpy).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
    await Promise.resolve();
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

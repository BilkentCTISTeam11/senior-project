// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { ApiError } from '../api/client';
import { useEditorStore } from './editor.store';
import { EditorPage } from './EditorPage';
import type * as EditorApi from './editor.api';
import type * as ReactI18next from 'react-i18next';

/** Task 59 (architect 1): only Kaydet and Ctrl+S open the issues panel after a PLACEMENT_BLOCKED refusal. */
const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  shell: { props: null as null | Record<string, unknown> },
}));
vi.mock('react-router', () => ({ useParams: () => ({ designId: 'd' }), useLocation: () => ({ key: 'test', state: null }), useNavigate: () => vi.fn() }));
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
vi.mock('./useOpeningsPersist', () => ({ useApplyOpeningProduct: () => vi.fn() }));
vi.mock('./useEditorDeepLink', () => ({ useEditorDeepLink: () => undefined }));
vi.mock('./usePlaceProduct', () => ({ useEditorIntents: () => ({ spotsAdded: 0, dismissSpots: () => undefined }) }));
// PRO-V1-8: the off-platform products are a react-query read of their own (EditorPage.external.test.tsx).
vi.mock('./external/externalItems', async (importOriginal) => ({ ...(await importOriginal<object>()), useDesignExternalProducts: () => ({ data: undefined, isError: false }) }));
vi.mock('./editor.api', async (importOriginal) => ({
  ...(await importOriginal<typeof EditorApi>()),
  fetchProductsBatch: vi.fn(async () => []),
  useDesign: () => ({}),
  useRoom: () => ({}),
  useSaveDesign: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
}));
const queryClient = new QueryClient();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const blocked = () =>
  new ApiError({
    statusCode: 422,
    code: 'PLACEMENT_BLOCKED',
    message: 'x',
    details: { issues: [{ code: 'DOOR_SWING', severity: 'BLOCK', itemIds: ['a'], message: 'swing' }] },
  });

describe('EditorPage: the issues panel after a blocked save', () => {
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.mutateAsync.mockReset();
    mocks.mutateAsync.mockRejectedValue(blocked());
    useEditorStore.getState().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, products: [],
      room: {
        schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
        ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
      },
      scene: emptyScene('r'),
    });
    useEditorStore.setState({ sheet: null });
    root = createRoot(document.createElement('div'));
    act(() => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it('Kaydet: keeps the persistent save error and opens the panel', async () => {
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.shell.props!.saveError).toBe('editor.blockedSave');
    expect(useEditorStore.getState().sheet).toBe('issues');
  });

  it('Ctrl+S takes the same path', async () => {
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    });
    await act(async () => undefined);
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().sheet).toBe('issues');
  });

  it('stays closed when only products withdrawn meanwhile are the reason: the editor lists no issue for them', async () => {
    const gone = { code: 'UNKNOWN_PRODUCT', severity: 'BLOCK', itemIds: ['a'], message: 'gone' };
    const refuse = (issues: object[]) => mocks.mutateAsync.mockRejectedValue(new ApiError({ statusCode: 400, code: 'PLACEMENT_BLOCKED', message: 'x', details: { issues } }));
    refuse([gone]);
    await act(async () => { await (mocks.shell.props!.onSave as () => Promise<void>)(); });
    expect(mocks.shell.props!.saveError).toBe('editor.blockedSave');
    expect(useEditorStore.getState().sheet).toBeNull();
    refuse([gone, { ...gone, code: 'DOOR_SWING' }]);
    await act(async () => { await (mocks.shell.props!.onSave as () => Promise<void>)(); });
    expect(useEditorStore.getState().sheet).toBe('issues');
  });

  it('opens for withdrawn products when the editor finds a BLOCK of its own, such as a product row that is gone', async () => {
    const gone = { code: 'UNKNOWN_PRODUCT' as const, severity: 'BLOCK' as const, itemIds: ['a'], message: 'gone' };
    mocks.mutateAsync.mockRejectedValue(new ApiError({ statusCode: 400, code: 'PLACEMENT_BLOCKED', message: 'x', details: { issues: [gone] } }));
    act(() => useEditorStore.setState({ validation: { ok: false, issues: [gone], clearances: [] } }));
    await act(async () => { await (mocks.shell.props!.onSave as () => Promise<void>)(); });
    expect(useEditorStore.getState().sheet).toBe('issues');
  });

  it('autosave never opens it', async () => {
    act(() => useEditorStore.setState({ dirty: true, lastChangeAt: Date.now() }));
    await act(async () => vi.advanceTimersByTime(3 * 60 * 1000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(mocks.shell.props!.saveError).toBe('editor.blockedSave');
    expect(useEditorStore.getState().sheet).toBeNull();
  });

  it('the 61-H room form flush keeps sheet === "room"', async () => {
    act(() => useEditorStore.getState().openSheet('room'));
    let result: string | null = null;
    await act(async () => {
      result = await useEditorStore.getState().flushDesignSave!();
    });
    expect(result).toBe('editor.blockedSave');
    expect(useEditorStore.getState().sheet).toBe('room');
  });

  it('a successful save does not open it', async () => {
    mocks.mutateAsync.mockResolvedValue({ version: 2, scene: useEditorStore.getState().scene });
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(useEditorStore.getState().sheet).toBeNull();
  });
});

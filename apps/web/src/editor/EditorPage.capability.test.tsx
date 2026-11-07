// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { ApiError } from '../api/client';
import { useEditorStore } from './editor.store';
import { EditorPage } from './EditorPage';
import type * as EditorApi from './editor.api';
import type * as ReactI18next from 'react-i18next';

/** CV3-01a Part D: the editor declares its scene capabilities and stops saving on SCENE_CAPABILITY_REQUIRED. */
const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  shell: { props: null as null | Record<string, unknown> },
  design: {} as { data?: unknown },
  room: {} as { data?: unknown },
}));
vi.mock('react-router', () => ({ useParams: () => ({ designId: 'd' }), useNavigate: () => vi.fn() }));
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
vi.mock('./useEditorDeepLink', () => ({ useEditorDeepLink: () => undefined }));
vi.mock('./usePlaceProduct', () => ({ useEditorIntents: () => ({ spotsAdded: 0, dismissSpots: () => undefined }) }));
vi.mock('./editor.api', async (importOriginal) => ({
  ...(await importOriginal<typeof EditorApi>()),
  fetchProductsBatch: vi.fn(async () => []),
  useDesign: () => mocks.design,
  useRoom: () => mocks.room,
  useSaveDesign: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roomDoc = {
  schemaVersion: 1 as const, source: 'CONFIGURATOR_RECT' as const, originClass: 'C' as const, floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};

describe('EditorPage SCENE_CAPABILITY_REQUIRED', () => {
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.mutateAsync.mockReset();
    mocks.design = {};
    mocks.room = {};
    useEditorStore.getState().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, products: [],
      room: {
        schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
        ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
      },
      scene: emptyScene('r'),
    });
    root = createRoot(document.createElement('div'));
    act(() => root.render(<EditorPage />));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it('shows the reload message, stops autosave and refuses further saves', async () => {
    mocks.mutateAsync.mockRejectedValue(
      new ApiError({ statusCode: 409, code: 'SCENE_CAPABILITY_REQUIRED', message: 'x', details: { missing: ['custom-furniture-v1'] } }),
    );
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.shell.props!.saveError).toBe('apiErrors.SCENE_CAPABILITY_REQUIRED');
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    // An edit after the refusal never schedules an autosave, and a manual save does not reach the API.
    act(() => useEditorStore.setState({ dirty: true, lastChangeAt: Date.now() }));
    await act(async () => vi.advanceTimersByTime(3 * 60 * 1000));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(mocks.shell.props!.saveError).toBe('apiErrors.SCENE_CAPABILITY_REQUIRED');
  });
  it('413 PAYLOAD_TOO_LARGE stops autosave until a manual save succeeds', async () => {
    mocks.mutateAsync.mockRejectedValueOnce(new ApiError({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'x' }));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.shell.props!.saveError).toBe('apiErrors.PAYLOAD_TOO_LARGE');
    act(() => useEditorStore.setState({ dirty: true, lastChangeAt: Date.now() }));
    await act(async () => vi.advanceTimersByTime(3 * 60 * 1000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    // A manual save is still allowed; once it lands, autosave resumes.
    mocks.mutateAsync.mockResolvedValue({ version: 2, scene: useEditorStore.getState().scene });
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    act(() => useEditorStore.setState({ dirty: true, lastChangeAt: Date.now() + 1 }));
    await act(async () => vi.advanceTimersByTime(3 * 60 * 1000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(3);
  });
});

describe('design writes declare the scene capabilities', () => {
  it('sends X-Scene-Capabilities: custom-furniture-v1 since 03c, and v2 (run worktops) since 04c', async () => {
    const { SUPPORTED_SCENE_CAPABILITIES, sceneCapabilityHeaders, missingSceneCapabilities } = await vi.importActual<typeof EditorApi>('./editor.api');
    expect(SUPPORTED_SCENE_CAPABILITIES).toEqual(['custom-furniture-v1', 'custom-furniture-v2', 'recess-ceiling-v1']);
    expect(sceneCapabilityHeaders()).toEqual({ 'X-Scene-Capabilities': 'custom-furniture-v1,custom-furniture-v2,recess-ceiling-v1' });
    // A scene with a run worktop opens editable now (nothing missing).
    expect(missingSceneCapabilities({ items: [], kitchenRuns: [{ id: 'r', kind: 'BASE', wall: { wallId: 'w' }, fixedEnd: 'START', inset: 0, worktop: { finish: 'oak' } }] })).toEqual([]);
  });
});

describe('EditorPage opens a CV3 design editable since 03c (C-F10 read-only stays for later keys)', () => {
  it('loads a kitchen-run design editable, with no reload message', async () => {
    mocks.mutateAsync.mockReset();
    const run = { id: 'r1', kind: 'BASE' as const, wall: { wallId: 'w' }, fixedEnd: 'START' as const, inset: 0 };
    useEditorStore.setState({ designId: null });
    mocks.design = { data: { id: 'd', roomId: 'r', name: 'Mutfak', version: 3, scene: { ...emptyScene('r'), kitchenRuns: [run] } } };
    mocks.room = { data: { id: 'r', document: roomDoc } };
    vi.mocked((await import('./editor.api')).fetchProductsBatch).mockResolvedValue([]);
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<EditorPage />));
    await act(async () => undefined);
    const state = useEditorStore.getState();
    expect(state.designId).toBe('d');
    expect(state.scene!.kitchenRuns).toHaveLength(1);
    expect(state.readOnly).toBe(false);
    // CV2-04g: the saved design's ids resolve in saved mode (a hidden recessed spot must still load).
    expect(vi.mocked((await import('./editor.api')).fetchProductsBatch)).toHaveBeenCalledWith(expect.any(Array), { saved: true });
    expect(mocks.shell.props!.saveError ?? null).not.toBe('apiErrors.SCENE_CAPABILITY_REQUIRED');
    act(() => root.unmount());
  });
  it('MOD-1a: a design whose only modular content is a composition record opens read-only (modular-v1 not declared)', async () => {
    mocks.mutateAsync.mockReset();
    const composition = {
      id: 'c1', systemId: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d', systemRev: 1, finishKey: 'dove', anchorItemId: 'k0',
      position: { x: 1, z: 1 }, rotationY: 0, modules: [{ itemId: 'k0', moduleKey: 'seat' }],
    };
    useEditorStore.setState({ designId: null });
    mocks.design = { data: { id: 'd', roomId: 'r', name: 'Salon', version: 3, scene: { ...emptyScene('r'), compositions: [composition] } } };
    mocks.room = { data: { id: 'r', document: roomDoc } };
    vi.mocked((await import('./editor.api')).fetchProductsBatch).mockResolvedValue([]);
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<EditorPage />));
    await act(async () => undefined);
    const state = useEditorStore.getState();
    expect(state.designId).toBe('d');
    expect(state.readOnly).toBe(true);
    // The record is kept as loaded (never dropped by this build).
    expect(state.scene!.compositions).toEqual([composition]);
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
    act(() => root.unmount());
  });
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FLOOR_SURFACE_PRODUCT_ID, DEFAULT_WALL_SURFACE_PRODUCT_ID } from '@keyif/scene-engine';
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
  modularCatalogue: vi.fn(async (): Promise<unknown> => null),
  navigate: vi.fn(),
}));
vi.mock('./useOpeningsPersist', () => ({ useApplyOpeningProduct: () => vi.fn() }));
vi.mock('react-router', () => ({ useParams: () => ({ designId: 'd' }), useLocation: () => ({ key: 'test', state: null }), useNavigate: () => mocks.navigate }));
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
// PRO-V1-8: the off-platform products are a react-query read of their own (EditorPage.external.test.tsx).
vi.mock('./external/externalItems', async (importOriginal) => ({ ...(await importOriginal<object>()), useDesignExternalProducts: () => ({ data: undefined, isError: false }) }));
vi.mock('./editor.api', async (importOriginal) => ({
  ...(await importOriginal<typeof EditorApi>()),
  fetchProductsBatch: vi.fn(async () => []),
  fetchModularCatalogueForScene: mocks.modularCatalogue,
  useDesign: () => mocks.design,
  useRoom: () => mocks.room,
  useSaveDesign: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
}));
const queryClient = new QueryClient();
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
    act(() => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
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
  it('autosaves 10 s after the last edit, and each edit restarts the wait (ClickUp z8tj1hf692)', async () => {
    mocks.mutateAsync.mockResolvedValue({ version: 2, scene: useEditorStore.getState().scene });
    act(() => useEditorStore.setState({ dirty: true, lastChangeAt: Date.now() }));
    await act(async () => vi.advanceTimersByTime(9_000));
    act(() => useEditorStore.setState({ lastChangeAt: Date.now() + 1 }));
    await act(async () => vi.advanceTimersByTime(9_000));
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(mocks.mutateAsync.mock.calls[0]![0]).toMatchObject({ autosave: true });
  });
  it('renaming, undo and redo each schedule the autosave', async () => {
    mocks.mutateAsync.mockImplementation(async () => ({ version: 2, scene: useEditorStore.getState().scene }));
    act(() => useEditorStore.getState().setName('Yeni ad'));
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(mocks.mutateAsync.mock.calls[0]![0]).toMatchObject({ name: 'Yeni ad', autosave: true });
    // An undo or redo to another scene than the saved one (back to the saved one is clean: savedContent.test.ts).
    act(() => useEditorStore.getState().commit((scene) => ({ ...scene, floor: { key: 'floor/other' } })));
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    act(() => useEditorStore.getState().undo());
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(3);
    act(() => useEditorStore.getState().redo());
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(4);
  });
  it('an autosave over the plan quota shows the message and stops autosave instead of leaving for the plans page', async () => {
    mocks.navigate.mockReset();
    mocks.mutateAsync.mockRejectedValueOnce(new ApiError({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'x' }));
    act(() => useEditorStore.setState({ dirty: true, lastChangeAt: Date.now() }));
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.shell.props!.saveError).toBe('apiErrors.QUOTA_EXCEEDED');
    act(() => useEditorStore.setState({ lastChangeAt: Date.now() + 1 }));
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    // Kaydet still takes the user to the plans page.
    mocks.mutateAsync.mockRejectedValueOnce(new ApiError({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'x' }));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.navigate).toHaveBeenCalledWith('/plans', { state: { reason: 'quota' } });
  });
});

describe('CV2-19 C: a refused default surface product never leaves the design unsaveable', () => {
  let root: ReturnType<typeof createRoot>;
  const refused = (field = 'FLOOR') => new ApiError({ statusCode: 422, code: 'SURFACE_PRODUCT_INVALID', message: 'x', details: { field } });
  beforeEach(() => {
    mocks.mutateAsync.mockReset();
    mocks.design = {};
    mocks.room = {};
    const scene = emptyScene('r');
    useEditorStore.getState().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, products: [], room: roomDoc as never,
      scene: {
        ...scene,
        floor: { key: 'floor/oak-light', productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID },
        defaultWall: { key: 'wall/paint-white', productId: DEFAULT_WALL_SURFACE_PRODUCT_ID },
      },
    });
    useEditorStore.setState({ dirty: true });
    root = createRoot(document.createElement('div'));
    act(() => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
  });
  afterEach(() => act(() => root.unmount()));

  it('on a 422 SURFACE_PRODUCT_INVALID restores the built-in keys and retries the save once, which then settles', async () => {
    mocks.mutateAsync.mockRejectedValueOnce(refused());
    mocks.mutateAsync.mockImplementationOnce(async () => ({ version: 2, scene: useEditorStore.getState().scene }));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    const retried = mocks.mutateAsync.mock.calls[1]![0].scene;
    expect(retried.floor).toEqual({ key: 'floor/oak-light' });
    expect(retried.defaultWall.productId).toBe(DEFAULT_WALL_SURFACE_PRODUCT_ID); // the refusal named the floor only
    const state = useEditorStore.getState();
    expect(state.dirty).toBe(false);
    expect(state.version).toBe(2);
    expect(mocks.shell.props!.saveError ?? null).toBeNull();
  });

  it('retries only once: a second refusal surfaces as the save error', async () => {
    mocks.mutateAsync.mockRejectedValue(refused());
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    expect(mocks.shell.props!.saveError).toBeTruthy();
  });

  it('does not touch a refusal that is not about a default product', async () => {
    useEditorStore.getState().restoreBuiltinSurfaces('FLOOR');
    useEditorStore.getState().restoreBuiltinSurfaces('WALL');
    mocks.mutateAsync.mockRejectedValue(refused());
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it('autosave waits while the default-door sequence holds it, so a user edit meanwhile cannot race a door POST (no VERSION_CONFLICT)', async () => {
    vi.useFakeTimers();
    try {
      mocks.mutateAsync.mockResolvedValue({ version: 2, scene: useEditorStore.getState().scene });
      act(() => useEditorStore.setState({ autosaveHold: 1, dirty: true, lastChangeAt: Date.now() }));
      await act(async () => vi.advanceTimersByTime(3 * 60 * 1000));
      expect(mocks.mutateAsync).not.toHaveBeenCalled();
      // Releasing the hold re-arms the idle timer.
      act(() => useEditorStore.setState({ autosaveHold: 0, lastChangeAt: Date.now() + 1 }));
      await act(async () => vi.advanceTimersByTime(3 * 60 * 1000));
      expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is cause-specific: a refusal about the CEILING, with default floor and wall refs present, reverts nothing and does not retry', async () => {
    mocks.mutateAsync.mockRejectedValue(refused('CEILING'));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    const scene = useEditorStore.getState().scene!;
    expect(scene.floor.productId).toBe(DEFAULT_FLOOR_SURFACE_PRODUCT_ID);
    expect(scene.defaultWall.productId).toBe(DEFAULT_WALL_SURFACE_PRODUCT_ID);
  });

  it('a WALL refusal reverts the wall only; the floor default stays', async () => {
    mocks.mutateAsync.mockRejectedValueOnce(refused('WALL'));
    mocks.mutateAsync.mockImplementationOnce(async () => ({ version: 2, scene: useEditorStore.getState().scene }));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    const scene = useEditorStore.getState().scene!;
    expect(scene.defaultWall).toEqual({ key: 'wall/paint-white' });
    expect(scene.floor.productId).toBe(DEFAULT_FLOOR_SURFACE_PRODUCT_ID);
  });
});

describe('design writes declare the scene capabilities', () => {
  it('sends X-Scene-Capabilities: custom-furniture-v1 since 03c, and v2 (run worktops) since 04c', async () => {
    const { SUPPORTED_SCENE_CAPABILITIES, sceneCapabilityHeaders, missingSceneCapabilities } = await vi.importActual<typeof EditorApi>('./editor.api');
    // LV-8f-3: design-walls-v1 is declared (the build renders every kind of the family); the server flag stays off.
    expect(SUPPORTED_SCENE_CAPABILITIES).toEqual(['custom-furniture-v1', 'custom-furniture-v2', 'custom-furniture-v3', 'modular-v1', 'modular-v2', 'recess-ceiling-v1', 'curtain-layers-v1', 'skirting-v1', 'material-color-v1', 'design-zones-v1', 'design-walls-v1', 'design-wall-openings-v1', 'match-origin-v1', 'storage-shelf-v1', 'wall-treatments-v1', 'saved-cameras-v1', 'saved-cameras-v2', 'light-profiles-v1', 'light-lines-v1', 'external-products-v1', 'electrical-points-v1']);
    expect(sceneCapabilityHeaders()).toEqual({ 'X-Scene-Capabilities': 'custom-furniture-v1,custom-furniture-v2,custom-furniture-v3,modular-v1,modular-v2,recess-ceiling-v1,curtain-layers-v1,skirting-v1,material-color-v1,design-zones-v1,design-walls-v1,design-wall-openings-v1,match-origin-v1,storage-shelf-v1,wall-treatments-v1,saved-cameras-v1,saved-cameras-v2,light-profiles-v1,light-lines-v1,external-products-v1,electrical-points-v1' });
    // A scene with a run worktop opens editable now (nothing missing).
    expect(missingSceneCapabilities({ items: [], kitchenRuns: [{ id: 'r', kind: 'BASE', wall: { wallId: 'w' }, fixedEnd: 'START', inset: 0, worktop: { finish: 'oak' } }] })).toEqual([]);
  });

  it('LV-8 ADR-1: a scene with a free colour opens editable (material-color-v1 is declared)', async () => {
    const { missingSceneCapabilities } = await vi.importActual<typeof EditorApi>('./editor.api');
    expect(missingSceneCapabilities({ ...emptyScene('r'), floor: { key: 'floor/oak-light', colorHex: '#aabbcc' } })).toEqual([]);
  });
});

describe('LV-8 ADR-1 stage 1b: a design carrying a layer', () => {
  const zone = { id: 'tile', kind: 'FLOOR_ZONE' as const, polygon: [[1, 1], [2, 1], [2, 2], [1, 2]] as [number, number][], finish: { key: 'floor/tile-grey' } };
  const wall = { id: 'wz', kind: 'WALL_ZONE' as const, wallId: 'w0', from: 0, to: 1 };
  const future = { id: 'x', kind: 'SPA_POOL', depth: 2 };
  const openWith = async (designZones: unknown[]) => {
    mocks.mutateAsync.mockReset();
    useEditorStore.setState({ designId: null });
    mocks.design = { data: { id: 'd', roomId: 'r', name: 'Katman', version: 3, scene: { ...emptyScene('r'), designZones } } };
    mocks.room = { data: { id: 'r', document: roomDoc } };
    vi.mocked((await import('./editor.api')).fetchProductsBatch).mockResolvedValue([]);
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
    await act(async () => undefined);
    return root;
  };

  it('missingSceneCapabilities: floor zones, presets and (LV-8f-3) wall-family kinds are supported; openings and unknown kinds are not', async () => {
    const { missingSceneCapabilities } = await vi.importActual<typeof EditorApi>('./editor.api');
    const of = (designZones: unknown[]) => missingSceneCapabilities({ ...emptyScene('r'), designZones } as never);
    expect(of([zone])).toEqual([]);
    expect(of([wall])).toEqual([]);
    expect(of([{ id: 'sky', kind: 'CEILING_OPENING', x: 1, z: 1, width: 1, depth: 1, rotationY: 0, wellDepth: 0.1, host: 'ROOF' }])).toEqual(['design-openings-v1']);
    expect(of([zone, future])).toEqual(['design-zones-future']);
  });

  it('a floor-zone design opens editable and a save sends the layer back whole (round trip through the real payload)', async () => {
    const root = await openWith([zone]);
    expect(useEditorStore.getState().readOnly).toBe(false);
    expect(useEditorStore.getState().scene!.designZones).toEqual([zone]);
    mocks.mutateAsync.mockResolvedValue({ version: 4, scene: useEditorStore.getState().scene });
    act(() => useEditorStore.getState().setName('Yeni ad'));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    const sent = mocks.mutateAsync.mock.calls[0]![0].scene;
    expect(sent.designZones).toEqual([zone]);
    expect(JSON.parse(JSON.stringify(sent)).designZones).toEqual([zone]);
    act(() => root.unmount());
  });

  it('LV-8f-3: a wall zone design opens editable (design-walls-v1 is declared; this build renders every kind of the family)', async () => {
    const root = await openWith([wall]);
    expect(useEditorStore.getState().designId).toBe('d');
    expect(useEditorStore.getState().readOnly).toBe(false);
    act(() => root.unmount());
  });

  it.each([['an unknown future kind', [zone, future]]])('%s opens read-only (the build cannot render or edit it)', async (_name, zones) => {
    const root = await openWith(zones);
    expect(useEditorStore.getState().designId).toBe('d');
    expect(useEditorStore.getState().readOnly).toBe(true);
    act(() => root.unmount());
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
    await act(async () => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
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
  it('MOD-3b: a design whose only modular content is a composition record opens editable (modular-v1 is declared)', async () => {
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
    await act(async () => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
    await act(async () => undefined);
    const state = useEditorStore.getState();
    expect(state.designId).toBe('d');
    expect(state.readOnly).toBe(false);
    // The record is kept as loaded.
    expect(state.scene!.compositions).toEqual([composition]);
    act(() => root.unmount());
  });
});

describe('MOD-3b §3.1: EditorPage wires the modular catalogue', () => {
  const composition = {
    id: 'c1', systemId: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d', systemRev: 1, finishKey: 'dove', anchorItemId: 'k0',
    position: { x: 1, z: 1 }, rotationY: 0, modules: [{ itemId: 'k0', moduleKey: 'seat' }],
  };
  const catalog = new Map([['sys', { status: 'ACTIVE', vendorId: 'v', currentRev: 1, revisions: new Map(), mapping: new Map() }]]);

  it('passes the catalogue, the visible products and features.modular into load, and refreshes the catalogue after a save', async () => {
    mocks.mutateAsync.mockReset();
    mocks.modularCatalogue.mockReset().mockResolvedValue({ catalog, visibleProductIds: new Set(['p1']) });
    useEditorStore.setState({ designId: null });
    const scene = { ...emptyScene('r'), compositions: [composition] };
    mocks.design = { data: { id: 'd', roomId: 'r', name: 'Salon', version: 3, scene, features: { customFurniture: false, modular: true } } };
    mocks.room = { data: { id: 'r', document: roomDoc } };
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
    await act(async () => undefined);
    expect(mocks.modularCatalogue).toHaveBeenCalledWith('d', scene);
    let state = useEditorStore.getState();
    expect(state.modularEnabled).toBe(true);
    expect(state.modularCatalog).toBe(catalog);
    expect(state.modularVisibleProductIds).toEqual(new Set(['p1']));

    const refreshed = new Map([['sys2', { status: 'ACTIVE', vendorId: 'v', currentRev: 2, revisions: new Map(), mapping: new Map() }]]);
    mocks.modularCatalogue.mockResolvedValue({ catalog: refreshed, visibleProductIds: new Set(['p2']) });
    mocks.mutateAsync.mockResolvedValue({ version: 4, scene });
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    await act(async () => undefined);
    expect(mocks.modularCatalogue).toHaveBeenLastCalledWith('d', scene);
    state = useEditorStore.getState();
    expect([...state.modularCatalog!.keys()].sort()).toEqual(['sys', 'sys2']);
    expect(state.modularVisibleProductIds).toEqual(new Set(['p2']));
    act(() => root.unmount());
  });

  it('keeps the flag off when the design carries no features.modular', async () => {
    mocks.modularCatalogue.mockReset().mockResolvedValue(null);
    useEditorStore.setState({ designId: null });
    mocks.design = { data: { id: 'd', roomId: 'r', name: 'Salon', version: 3, scene: emptyScene('r') } };
    mocks.room = { data: { id: 'r', document: roomDoc } };
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
    await act(async () => undefined);
    expect(useEditorStore.getState().modularEnabled).toBe(false);
    expect(useEditorStore.getState().modularCatalog).toBeNull();
    act(() => root.unmount());
  });
});

describe('M9-4 P1c: a refused matcher origin never bricks the save', () => {
  let root: ReturnType<typeof createRoot>;
  const refused = () => new ApiError({ statusCode: 422, code: 'MATCH_ORIGIN_INVALID', message: 'x', details: { reason: 'not-a-scan-replacement', itemIds: ['m1'] } });
  const item = (id: string, origin: 'MATCH' | 'MANUAL') => ({ id, productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const, origin });
  beforeEach(() => {
    mocks.mutateAsync.mockReset();
    mocks.design = {};
    mocks.room = {};
    useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, products: [], room: roomDoc as never, scene: { ...emptyScene('r'), items: [item('m1', 'MATCH'), item('k', 'MATCH')] } });
    useEditorStore.setState({ dirty: true });
    root = createRoot(document.createElement('div'));
    act(() => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
  });
  afterEach(() => act(() => root.unmount()));

  it('turns the listed items into the user\'s own placements and saves once more (the other matcher item keeps its origin)', async () => {
    mocks.mutateAsync.mockRejectedValueOnce(refused());
    mocks.mutateAsync.mockImplementationOnce(async () => ({ version: 2, scene: useEditorStore.getState().scene }));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    const retried = mocks.mutateAsync.mock.calls[1]![0].scene.items as { id: string; origin: string }[];
    expect(retried.map((i) => [i.id, i.origin])).toEqual([['m1', 'MANUAL'], ['k', 'MATCH']]);
    expect(useEditorStore.getState().dirty).toBe(false);
    expect(mocks.shell.props!.saveError ?? null).toBeNull();
  });

  it('demotes once only: a second refusal is a plain save error, and a quota refusal after the demotion shows the normal quota message', async () => {
    mocks.mutateAsync.mockRejectedValue(refused());
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    expect(mocks.shell.props!.saveError).toBeTruthy();
    mocks.mutateAsync.mockReset();
    mocks.navigate.mockReset();
    useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, products: [], room: roomDoc as never, scene: { ...emptyScene('r'), items: [item('m1', 'MATCH')] } });
    useEditorStore.setState({ dirty: true });
    mocks.mutateAsync.mockRejectedValueOnce(refused()).mockRejectedValueOnce(new ApiError({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'x' }));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    // The demoted item now uses the quota: the normal quota path follows (a manual save goes to the plans page, an autosave shows the message).
    expect(mocks.navigate).toHaveBeenCalledWith('/plans', { state: { reason: 'quota' } });
  });
});

/**
 * Flag readiness 2026-12-01 (docs/ops/flag-readiness-2026-12-01.md): the server's `features` switch the editor's three on-mode
 * flags (the colour field, the curtain "Katmanlar" block, the modular configurator); off or absent they stay off, and a design
 * that already holds the content still opens editable with its content as stored.
 */
describe('flag readiness: features.curtainLayers / materialColor / modular drive the editor', () => {
  const stored = {
    ...emptyScene('r'),
    floor: { key: 'floor/oak-light', colorHex: '#aa3300' },
    curtainRails: [{ id: 'r1', wallIndex: 0, offset: 1, length: 1.5, height: 2.25, layers: [{}, {}] }],
  };
  const open = async (features?: Record<string, boolean>) => {
    mocks.mutateAsync.mockReset();
    mocks.modularCatalogue.mockReset().mockResolvedValue(null);
    useEditorStore.setState({ designId: null });
    mocks.design = { data: { id: 'd', roomId: 'r', name: 'Bayrak', version: 3, scene: stored, ...(features ? { features } : {}) } };
    mocks.room = { data: { id: 'r', document: roomDoc } };
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
    await act(async () => undefined);
    return root;
  };

  it('on: all three editor flags follow the server', async () => {
    const root = await open({ customFurniture: false, modular: true, curtainLayers: true, materialColor: true });
    const s = useEditorStore.getState();
    expect([s.curtainLayersEnabled, s.materialColorEnabled, s.modularEnabled]).toEqual([true, true, true]);
    expect(s.readOnly).toBe(false);
    act(() => root.unmount());
  });

  it.each([
    ['off', { customFurniture: false, modular: false, curtainLayers: false, materialColor: false }],
    ['absent (an older API)', undefined],
  ])('%s: the flags stay off and the stored colour and layers still load, editable', async (_label, features) => {
    const root = await open(features);
    const s = useEditorStore.getState();
    expect([s.curtainLayersEnabled, s.materialColorEnabled, s.modularEnabled]).toEqual([false, false, false]);
    expect(s.readOnly).toBe(false);
    expect(s.scene!.floor).toEqual({ key: 'floor/oak-light', colorHex: '#aa3300' });
    expect(s.scene!.curtainRails![0]!.layers).toEqual([{}, {}]);
    act(() => root.unmount());
  });
});

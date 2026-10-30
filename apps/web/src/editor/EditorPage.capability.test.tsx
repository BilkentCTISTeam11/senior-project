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
const mocks = vi.hoisted(() => ({ mutateAsync: vi.fn(), shell: { props: null as null | Record<string, unknown> } }));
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
vi.mock('./usePlaceProduct', () => ({ usePlaceProduct: () => ({}) }));
vi.mock('./editor.api', async (importOriginal) => ({
  ...(await importOriginal<typeof EditorApi>()),
  fetchProductsBatch: vi.fn(),
  useDesign: () => ({}),
  useRoom: () => ({}),
  useSaveDesign: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('EditorPage SCENE_CAPABILITY_REQUIRED', () => {
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.mutateAsync.mockReset();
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
});

describe('design writes declare the scene capabilities', () => {
  it('sends X-Scene-Capabilities, empty in 01a', async () => {
    const { SUPPORTED_SCENE_CAPABILITIES, sceneCapabilityHeaders } = await vi.importActual<typeof EditorApi>('./editor.api');
    expect(SUPPORTED_SCENE_CAPABILITIES).toEqual([]);
    expect(sceneCapabilityHeaders()).toEqual({ 'X-Scene-Capabilities': '' });
  });
});

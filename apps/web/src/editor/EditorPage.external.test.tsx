// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as ReactI18next from 'react-i18next';
import type * as EditorApi from './editor.api';
import { useEditorStore } from './editor.store';
import { EditorPage } from './EditorPage';
import { catalogueSofa, EXT_ID, externalItem, externalRoom, externalRow, placedItem, sceneWith } from './external/external.fixtures';
import type * as ExternalItems from './external/externalItems';

/** PRO-V1-8: how the editor loads off-platform products, and what it does when a save refuses one. */
const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  shell: { props: null as null | Record<string, unknown> },
  design: {} as { data?: unknown },
  room: {} as { data?: unknown },
  external: { data: undefined as unknown, isError: false },
  asked: [] as boolean[],
  t: (key: string) => key,
}));
vi.mock('./useOpeningsPersist', () => ({ useApplyOpeningProduct: () => vi.fn() }));
vi.mock('react-router', () => ({ useParams: () => ({ designId: 'd' }), useLocation: () => ({ key: 'test', state: null }), useNavigate: () => vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof ReactI18next>()), useTranslation: () => ({ t: mocks.t }) }));
vi.mock('./EditorShell', () => ({
  EditorShell: (props: Record<string, unknown>) => {
    mocks.shell.props = props;
    return null;
  },
}));
vi.mock('./useEditorDeepLink', () => ({ useEditorDeepLink: () => undefined }));
vi.mock('./usePlaceProduct', () => ({ useEditorIntents: () => ({ spotsAdded: 0, dismissSpots: () => undefined }) }));
vi.mock('./external/externalItems', async (importOriginal) => ({
  ...(await importOriginal<typeof ExternalItems>()),
  useDesignExternalProducts: (_id: string, enabled: boolean) => {
    mocks.asked.push(enabled);
    return mocks.external;
  },
}));
vi.mock('./editor.api', async (importOriginal) => ({
  ...(await importOriginal<typeof EditorApi>()),
  fetchProductsBatch: vi.fn(async () => [catalogueSofa]),
  fetchModularCatalogueForScene: vi.fn(async () => null),
  useDesign: () => mocks.design,
  useRoom: () => mocks.room,
  useSaveDesign: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = () => useEditorStore.getState();
const project = { id: 'p1', name: 'P' };
let root: ReturnType<typeof createRoot>;
const open = async (scene = sceneWith(externalItem('a', 1, 1), placedItem('s', 'sofa', 4, 4)), features: object = { externalProducts: true }) => {
  mocks.design = { data: { id: 'd', roomId: 'r', name: 'D', version: 1, scene, features } };
  mocks.room = { data: { id: 'r', document: externalRoom } };
  await rerender();
};
const rerender = async () => {
  await act(async () => root.render(<EditorPage />));
  await act(async () => undefined);
};
beforeEach(() => {
  useEditorStore.setState({ designId: null, scene: null });
  mocks.mutateAsync.mockReset();
  mocks.asked.length = 0;
  mocks.external = { data: { project, placeable: [externalRow()], placed: [] }, isError: false };
  root = createRoot(document.createElement('div'));
});
afterEach(() => act(() => root.unmount()));

describe('EditorPage with off-platform products (PRO-V1-8)', () => {
  it('waits for the rows, then opens with name and price', async () => {
    mocks.external = { data: undefined, isError: false };
    await open();
    expect(state().scene).toBeNull();
    mocks.external = { data: { project, placeable: [externalRow()], placed: [] }, isError: false };
    await rerender();
    expect(state().products[EXT_ID]!.external!.row!.price).toBe(12500);
    expect(state().externalProject).toEqual(project);
  });
  it('opens without them when the read fails, and takes them over once a later read works', async () => {
    mocks.external = { data: undefined, isError: true };
    await open();
    expect(state().products[EXT_ID]).toMatchObject({ name: 'editor.external.nameless', width: 1.2 });
    expect(state().externalFailed).toBe(true);
    mocks.external = { data: { project, placeable: [], placed: [externalRow()] }, isError: false };
    await rerender();
    expect(state().products[EXT_ID]!.name).toBe('Mermer sehpa');
    expect(state().externalFailed).toBe(false);
  });
  it('asks nothing while the feature is off and the design holds none', async () => {
    await open(sceneWith(placedItem('s', 'sofa', 4, 4)), {});
    expect(state().scene!.items).toHaveLength(1);
    expect(new Set(mocks.asked)).toEqual(new Set([false]));
    expect(state().externalProject).toBeNull();
  });
  it('a save that refuses a product gone from the project takes its items out, says so and saves the rest', async () => {
    await open();
    mocks.mutateAsync
      .mockRejectedValueOnce(new ApiError({ statusCode: 422, code: 'EXTERNAL_PRODUCT_INVALID', message: 'x', details: { itemIds: ['a'] } }))
      .mockImplementationOnce(async ({ scene }: { scene: unknown }) => ({ version: 2, scene }));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    expect(state().scene!.items.map((i) => i.id)).toEqual(['s']);
    expect(state().placementNotice).toBe('editor.external.removed');
    expect(mocks.shell.props!.saveError ?? null).toBeNull();
  });
  it('stops with the message when the refusal names nothing it can take out', async () => {
    await open();
    mocks.mutateAsync.mockRejectedValue(new ApiError({ statusCode: 422, code: 'EXTERNAL_PRODUCT_INVALID', message: 'x', details: { itemIds: ['gone'] } }));
    await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(state().scene!.items).toHaveLength(2);
    expect(mocks.shell.props!.saveError).toBeTruthy();
  });
});

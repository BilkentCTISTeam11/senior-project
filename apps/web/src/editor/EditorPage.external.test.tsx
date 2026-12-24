// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as ReactI18next from 'react-i18next';
import type * as EditorApi from './editor.api';
import { fetchProductsBatch } from './editor.api';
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
  external: { data: undefined as unknown, isError: false, refetch: vi.fn() },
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
const queryClient = new QueryClient();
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
  await act(async () => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
  await act(async () => undefined);
};
beforeEach(() => {
  useEditorStore.setState({ designId: null, scene: null });
  mocks.mutateAsync.mockReset();
  mocks.asked.length = 0;
  mocks.external = { data: { project, placeable: [externalRow()], placed: [] }, isError: false, refetch: vi.fn() };
  root = createRoot(document.createElement('div'));
});
afterEach(() => act(() => root.unmount()));

describe('EditorPage with off-platform products (PRO-V1-8)', () => {
  it('waits for the rows, then opens with name and price', async () => {
    mocks.external = { ...mocks.external, data: undefined, isError: false };
    await open();
    expect(state().scene).toBeNull();
    mocks.external = { ...mocks.external, data: { project, placeable: [externalRow()], placed: [] }, isError: false };
    await rerender();
    expect(state().products[EXT_ID]!.external!.row!.price).toBe(12500);
    expect(state().externalProject).toEqual(project);
  });
  it('opens without them when the read fails, and takes them over once a later read works', async () => {
    mocks.external = { ...mocks.external, data: undefined, isError: true };
    await open();
    expect(state().products[EXT_ID]).toMatchObject({ name: 'editor.external.nameless', width: 1.2 });
    expect(state().externalFailed).toBe(true);
    mocks.external = { ...mocks.external, data: { project, placeable: [], placed: [externalRow()] }, isError: false };
    await rerender();
    expect(state().products[EXT_ID]!.name).toBe('Mermer sehpa');
    expect(state().externalFailed).toBe(false);
  });
  it('opens a design without such products at once, and learns its project when the rows arrive', async () => {
    mocks.external = { ...mocks.external, data: undefined };
    await open(sceneWith(placedItem('s', 'sofa', 4, 4)));
    expect(state().scene!.items).toHaveLength(1);
    expect(state().externalProject).toBeNull();
    mocks.external = { ...mocks.external, data: { project, placeable: [externalRow()], placed: [] } };
    await rerender();
    expect(state().externalProject).toEqual(project);
  });
  it('a size or kind that changes while the design is open is checked at once; a new name is not', async () => {
    await open(sceneWith(externalItem('a', 3, 2.5)));
    const blocks = () => state().validation!.issues.filter((i) => i.severity === 'BLOCK');
    expect(blocks()).toEqual([]);
    const later = async (patch: Parameters<typeof externalRow>[0]) => {
      mocks.external = { ...mocks.external, data: { project, placeable: [externalRow(patch)], placed: [] } };
      await rerender();
    };
    const first = state().validation;
    await later({ name: 'Yeni ad' });
    expect(state().products[EXT_ID]!.name).toBe('Yeni ad');
    expect(state().validation).toBe(first);
    await later({ width: 20 });
    expect(blocks().map((i) => i.itemIds)).toEqual([['a']]);
    expect(state().dirty).toBe(false);
    await later({});
    expect(blocks()).toEqual([]);
  });
  it('an undo brings a product back as it is now: price, size and the issue of the new size', async () => {
    await open(sceneWith(externalItem('a', 3, 2.5)));
    act(() => state().removeItems(['a']));
    expect(state().scene!.items).toEqual([]);
    const before = { validation: state().validation, baseline: state().issueBaselineSeq };
    mocks.external = { ...mocks.external, data: { project, placeable: [externalRow({ width: 20, price: 9000 })], placed: [] } };
    await rerender();
    // Nothing of it is in the scene: nothing is checked, so nothing can be announced.
    expect(state().validation).toBe(before.validation);
    expect(state().issueBaselineSeq).toBe(before.baseline);
    act(() => state().undo());
    expect(state().scene!.items.map((i) => i.id)).toEqual(['a']);
    expect(state().products[EXT_ID]).toMatchObject({ width: 20, external: { row: { price: 9000 } } });
    expect(state().validation!.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.itemIds)).toEqual([['a']]);
  });
  it('a product that was never in the design stays out of its products', async () => {
    await open(sceneWith(placedItem('s', 'sofa', 4, 4)));
    expect(Object.keys(state().products)).toEqual(['sofa']);
  });
  describe('the catalogue products are read once, whenever the list arrives', () => {
    const rows = { project, placeable: [externalRow()], placed: [] };
    const batch = vi.mocked(fetchProductsBatch);
    beforeEach(() => batch.mockClear());
    it('during the load of a design without such products', async () => {
      mocks.external = { ...mocks.external, data: undefined };
      let answer!: (products: (typeof catalogueSofa)[]) => void;
      batch.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
      await open(sceneWith(placedItem('s', 'sofa', 4, 4)));
      mocks.external = { ...mocks.external, data: rows };
      await rerender();
      expect(state().scene).toBeNull();
      await act(async () => answer([catalogueSofa]));
      expect(state().scene!.items).toHaveLength(1);
      expect(state().externalProject).toEqual(project);
      expect(batch).toHaveBeenCalledTimes(1);
    });
    it('after a failed read, during the load of a design with some', async () => {
      mocks.external = { ...mocks.external, data: undefined, isError: true };
      let answer!: (products: (typeof catalogueSofa)[]) => void;
      batch.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
      await open();
      mocks.external = { ...mocks.external, data: rows, isError: false };
      await rerender();
      await act(async () => answer([catalogueSofa]));
      expect(state().products[EXT_ID]!.name).toBe('Mermer sehpa');
      expect(batch).toHaveBeenCalledTimes(1);
    });
    it.each(['list first', 'room first'])('for a design with some, %s', async (order) => {
      const scene = sceneWith(externalItem('a', 1, 1), placedItem('s', 'sofa', 4, 4));
      mocks.design = { data: { id: 'd', roomId: 'r', name: 'D', version: 1, scene, features: { externalProducts: true } } };
      const room = { data: { id: 'r', document: externalRoom } };
      mocks.room = order === 'room first' ? room : {};
      mocks.external = { ...mocks.external, data: order === 'list first' ? rows : undefined };
      await rerender();
      expect(state().scene).toBeNull();
      expect(batch).not.toHaveBeenCalled();
      mocks.room = room;
      mocks.external = { ...mocks.external, data: rows };
      await rerender();
      expect(state().products[EXT_ID]!.external!.row!.price).toBe(12500);
      expect(batch).toHaveBeenCalledTimes(1);
    });
  });
  it('a save refused as blocked reads the rows again, only when the design holds such products', async () => {
    const refuse = async () => {
      mocks.mutateAsync.mockRejectedValue(new ApiError({ statusCode: 400, code: 'PLACEMENT_BLOCKED', message: 'x' }));
      await act(async () => (mocks.shell.props!.onSave as () => Promise<void>)());
    };
    await open(sceneWith(placedItem('s', 'sofa', 4, 4)));
    await refuse();
    expect(mocks.external.refetch).not.toHaveBeenCalled();
    act(() => useEditorStore.setState({ scene: sceneWith(externalItem('a', 1, 1)) }));
    await refuse();
    expect(mocks.external.refetch).toHaveBeenCalledTimes(1);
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

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { PlacementOverview } from '../../admin/products.api';
import type * as ProductsApi from '../../admin/products.api';
import { AdminPlacementPage } from './AdminPlacementPage';

const mocks = vi.hoisted(() => ({
  readOnly: false,
  saving: false,
  deleting: false,
  deleteError: false,
  save: vi.fn(),
  remove: vi.fn(),
  data: {} as PlacementOverview,
}));
vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../../admin/products.api', async (original) => ({
  ...(await original<typeof ProductsApi>()),
  usePlacement: () => ({ data: mocks.data }),
  useSetPlacementRule: () => ({ mutate: mocks.save, isPending: mocks.saving }),
  useDeletePlacementRule: () => ({
    mutate: mocks.remove,
    isPending: mocks.deleting,
    isError: mocks.deleteError,
  }),
}));
vi.mock('../../admin/access.api', () => ({
  useAdminMe: () => ({ data: { readOnly: mocks.readOnly } }),
}));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryName: () => (c: { name: string }) => c.name,
}));
vi.mock('../../admin/components/AdminPage', () => ({
  AdminPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const render = () => act(() => root.render(<AdminPlacementPage />));
const checkbox = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
const choose = (id: string) =>
  act(() => {
    const select = host.querySelector<HTMLSelectElement>('#pl-cat')!;
    select.value = id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
beforeEach(() => {
  mocks.readOnly = mocks.saving = mocks.deleting = mocks.deleteError = false;
  mocks.save.mockClear();
  mocks.remove.mockClear();
  mocks.data = {
    anchors: [],
    fixtures: [],
    categories: ['a', 'b', 'new'].map((id) => ({
      id,
      name: id,
      depth: 0,
      parentId: null,
      isLeaf: true,
    })),
    rules: ['a', 'b'].map((categoryId) => ({
      categoryId,
      defaultAnchor: 'WALL',
      defaultFixture: 'SCONCE',
      allowedAnchors: ['WALL', 'FLOOR'],
      carriesItems: categoryId === 'b',
      products: 3,
      mismatched: 1,
      category: { id: categoryId, name: categoryId, depth: 0 },
    })),
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  render();
  act(() => button('admin.placement.tabs.rules').click());
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('loads false/true/new defaults and submits true/false with unchanged anchors and fixture', () => {
  expect(checkbox().checked).toBe(false);
  expect(checkbox().labels?.[0]?.textContent).toContain('admin.placement.carriesItems');
  act(() => checkbox().click());
  act(() => button('common.save').click());
  expect(mocks.save).toHaveBeenLastCalledWith({
    categoryId: 'a',
    defaultAnchor: 'WALL',
    defaultFixture: 'SCONCE',
    allowedAnchors: ['WALL', 'FLOOR'],
    carriesItems: true,
  });
  choose('b');
  expect(checkbox().checked).toBe(true);
  act(() => checkbox().click());
  act(() => button('common.save').click());
  expect(mocks.save).toHaveBeenLastCalledWith({
    categoryId: 'b',
    defaultAnchor: 'WALL',
    defaultFixture: 'SCONCE',
    allowedAnchors: ['WALL', 'FLOOR'],
    carriesItems: false,
  });
  choose('new');
  expect(checkbox().checked).toBe(false);
  // Already submitted values remain bound to their original category, even after a switch.
  expect(mocks.save.mock.calls[0]![0].categoryId).toBe('a');
  choose('a');
  expect(checkbox().checked).toBe(false);
});

it.each(['saving', 'deleting'] as const)(
  'disables support, save and delete while %s',
  (pending) => {
    mocks[pending] = true;
    render();
    expect(checkbox().matches(':disabled')).toBe(true);
    expect(button('common.save').disabled).toBe(true);
    expect(button('admin.placement.removeRule').disabled).toBe(true);
    act(() => checkbox().click());
    act(() => button('common.save').click());
    act(() => button('admin.placement.removeRule').click());
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  },
);

it('protects the labelled checkbox and mutations with the real read-only fieldset', () => {
  mocks.readOnly = true;
  render();
  expect(checkbox().closest('fieldset')?.disabled).toBe(true);
  expect(checkbox().matches(':disabled')).toBe(true);
  expect(button('common.save').matches(':disabled')).toBe(true);
  expect(button('admin.placement.removeRule').matches(':disabled')).toBe(true);
  act(() => checkbox().click());
  act(() => button('common.save').click());
  expect(checkbox().checked).toBe(false);
  expect(mocks.save).not.toHaveBeenCalled();
});

const resolveDelete = () =>
  act(() => {
    const [categoryId, callbacks] = mocks.remove.mock.lastCall! as [
      string,
      { onSuccess: (result: undefined, id: string) => void },
    ];
    mocks.data = {
      ...mocks.data,
      rules: mocks.data.rules.filter((r) => r.categoryId !== categoryId),
    };
    callbacks.onSuccess(undefined, categoryId);
    root.render(<AdminPlacementPage />);
  });

it('clears the deleted category draft after editing/saving true so a new rule defaults false', () => {
  act(() => checkbox().click());
  act(() => button('common.save').click());
  expect(mocks.save.mock.lastCall![0].carriesItems).toBe(true);
  act(() => button('admin.placement.removeRule').click());
  resolveDelete();
  expect(checkbox().checked).toBe(false);
  expect(button('admin.placement.removeRule')).toBeUndefined();
  act(() => button('common.save').click());
  expect(mocks.save.mock.lastCall![0].carriesItems).toBe(false);
});

it('preserves another category draft when the submitted deletion completes', () => {
  act(() => checkbox().click());
  act(() => button('admin.placement.removeRule').click());
  choose('b');
  act(() => checkbox().click());
  expect(checkbox().checked).toBe(false);
  resolveDelete();
  expect(host.querySelector<HTMLSelectElement>('#pl-cat')!.value).toBe('b');
  expect(checkbox().checked).toBe(false); // server b is true, so this proves the edited draft survived
  act(() => button('common.save').click());
  expect(mocks.save.mock.lastCall![0]).toMatchObject({ categoryId: 'b', carriesItems: false });
});

it('keeps the edited capability on failed deletion', () => {
  act(() => checkbox().click());
  act(() => button('admin.placement.removeRule').click());
  act(() => {
    const [categoryId, callbacks] = mocks.remove.mock.lastCall! as [
      string,
      {
        onError?: (error: Error, id: string) => void;
        onSettled?: (result: undefined, error: Error, id: string) => void;
      },
    ];
    const error = new Error('delete failed');
    callbacks.onError?.(error, categoryId);
    callbacks.onSettled?.(undefined, error, categoryId);
    mocks.deleteError = true;
    root.render(<AdminPlacementPage />);
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('admin.decision.failed');
  expect(checkbox().checked).toBe(true);
  expect(button('admin.placement.removeRule')).toBeDefined();
});

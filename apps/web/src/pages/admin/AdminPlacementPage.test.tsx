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
      updatedAt: '2026-10-27T10:00:00.000Z',
      defaultAnchor: 'WALL',
      defaultFixture: 'SCONCE',
      allowedAnchors: ['WALL', 'FLOOR'],
      carriesItems: categoryId === 'b',
      acceptsRecessed: categoryId === 'b',
      defaultRecessDepth: categoryId === 'b' ? 0.2 : null,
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
    expectedUpdatedAt: '2026-10-27T10:00:00.000Z',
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
    expectedUpdatedAt: '2026-10-27T10:00:00.000Z',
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

// CV2-09a1: host capability and fallback depth on the rule editor.
const recessBox = () => host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!;
const depthInput = () => host.querySelector<HTMLInputElement>('#pl-recess')!;
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

it('loads the recess host flag and fallback per category and submits them with the old fields', () => {
  expect(recessBox().labels?.[0]?.textContent).toContain('admin.placement.acceptsRecessed');
  expect(recessBox().checked).toBe(false);
  expect(depthInput().value).toBe('');
  act(() => recessBox().click());
  type(depthInput(), '0,35');
  act(() => button('common.save').click());
  expect(mocks.save).toHaveBeenLastCalledWith({
    categoryId: 'a',
    defaultAnchor: 'WALL',
    defaultFixture: 'SCONCE',
    allowedAnchors: ['WALL', 'FLOOR'],
    carriesItems: false,
    acceptsRecessed: true,
    defaultRecessDepth: 0.35,
    expectedUpdatedAt: '2026-10-27T10:00:00.000Z',
  });
  choose('b');
  expect(recessBox().checked).toBe(true);
  expect(depthInput().value).toBe('0.2');
  type(depthInput(), '');
  act(() => button('common.save').click());
  // acceptsRecessed is unchanged from the server value (true), so only the cleared default is sent (F-04).
  expect(mocks.save.mock.lastCall![0]).toMatchObject({ categoryId: 'b', defaultRecessDepth: null });
  expect(mocks.save.mock.lastCall![0]).not.toHaveProperty('acceptsRecessed');
  choose('new');
  expect(recessBox().checked).toBe(false);
  expect(depthInput().value).toBe('');
});

it.each(['0', '0,004', '-1', '1,6', 'abc', '1.5.1', '0x1', '1e-1', '.5'])('blocks an invalid fallback depth %s', (value) => {
  type(depthInput(), value);
  expect(button('common.save').disabled).toBe(true);
  expect(host.textContent).toContain('admin.placement.defaultRecessInvalid');
  act(() => button('common.save').click());
  expect(mocks.save).not.toHaveBeenCalled();
});

it.each(['0.005', '0,005', '0.01', '1.5', '1,5'])('accepts a fallback depth %s within 0.005..1.5 m', (value) => {
  type(depthInput(), value);
  expect(button('common.save').disabled).toBe(false);
});

it('disables the recess controls while saving or deleting and under the real read-only fieldset', () => {
  mocks.saving = true;
  render();
  expect(recessBox().matches(':disabled')).toBe(true);
  expect(depthInput().matches(':disabled')).toBe(true);
  mocks.saving = false;
  mocks.readOnly = true;
  render();
  expect(recessBox().closest('fieldset')?.disabled).toBe(true);
  expect(depthInput().matches(':disabled')).toBe(true);
  act(() => recessBox().click());
  expect(recessBox().checked).toBe(false);
});

it('F-04: an unchanged recess form sends neither recess field, a new rule sends no revision, and the fields are described for assistive tech', () => {
  act(() => button('common.save').click());
  const unchanged = mocks.save.mock.lastCall![0];
  expect(unchanged).not.toHaveProperty('acceptsRecessed');
  expect(unchanged).not.toHaveProperty('defaultRecessDepth');
  expect(unchanged).toHaveProperty('expectedUpdatedAt', '2026-10-27T10:00:00.000Z');
  choose('new');
  act(() => recessBox().click());
  act(() => button('common.save').click());
  const created = mocks.save.mock.lastCall![0];
  expect(created).toMatchObject({ categoryId: 'new', acceptsRecessed: true });
  expect(created).not.toHaveProperty('expectedUpdatedAt');
  expect(created).not.toHaveProperty('defaultRecessDepth');
  expect(depthInput().getAttribute('aria-describedby')).toBe('pl-recess-hint');
  type(depthInput(), '0x1');
  expect(depthInput().getAttribute('aria-describedby')).toBe('pl-recess-hint pl-recess-error');
  expect(depthInput().getAttribute('aria-invalid')).toBe('true');
  expect(host.querySelector('#pl-recess-error')?.parentElement?.getAttribute('aria-live')).toBe('polite');
});

it('shows no depth error before anything is typed', () => {
  expect(host.querySelector('#pl-recess-error')).toBeNull();
  expect(depthInput().hasAttribute('aria-invalid')).toBe(false);
});

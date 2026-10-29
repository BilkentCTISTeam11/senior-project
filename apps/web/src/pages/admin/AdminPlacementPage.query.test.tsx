// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type RequestOptions } from '../../api/client';
import type { PlacementOverview } from '../../admin/products.api';
import { AdminPlacementPage } from './AdminPlacementPage';

// Only the transport/layout/auth boundaries are mocked. Placement queries and mutations are real.
vi.mock('../../api/client', () => ({
  api: vi.fn(),
  isApiError: (error: unknown) => error instanceof Error && 'statusCode' in error,
}));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryName: () => (category: { name: string }) => category.name,
}));
vi.mock('../../admin/components/AdminPage', () => ({
  AdminPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const placementKey = ['admin', 'catalog', 'placement'];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const overview = (): PlacementOverview => ({
  anchors: [],
  fixtures: [],
  categories: ['a', 'b'].map((id) => ({ id, name: id, depth: 0, parentId: null, isLeaf: true })),
  rules: ['a', 'b'].map((categoryId) => ({
    categoryId,
    updatedAt: '2026-10-27T10:00:00.000Z',
    defaultAnchor: 'WALL',
    defaultFixture: 'SCONCE',
    allowedAnchors: ['WALL', 'FLOOR'],
    carriesItems: true,
    acceptsRecessed: false,
    defaultRecessDepth: null,
    products: 3,
    mismatched: 0,
    category: { id: categoryId, name: categoryId, depth: 0 },
  })),
});
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const checkbox = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const button = (text: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text);
const cached = () => client.getQueryData<PlacementOverview>(placementKey)!;
const click = (text: string) => act(() => button(text)!.click());
const choose = (selector: string, value: string) =>
  act(() => {
    const select = host.querySelector<HTMLSelectElement>(selector)!;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
// Flush React and QueryClient's scheduled observer notifications, with bounded assertion polling.
const until = (assertion: () => void) =>
  vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((done) => setTimeout(done, 0));
      });
      assertion();
    },
    { timeout: 1000, interval: 5 },
  );

beforeEach(() => {
  vi.mocked(api).mockReset();
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  client.setQueryData(placementKey, overview());
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <AdminPlacementPage />
      </QueryClientProvider>,
    ),
  );
  click('admin.placement.tabs.rules');
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
});

it.each([false, true])(
  'cancels stale GET and prevents true recreation during delayed refresh (other draft: %s)',
  async (switchCategory) => {
    const initial = cached();
    const otherRule = initial.rules[1];
    const stale = deferred<PlacementOverview>();
    const refresh = deferred<PlacementOverview>();
    const deletion = deferred<undefined>();
    const afterDelete = { ...initial, rules: initial.rules.filter((r) => r.categoryId !== 'a') };
    const getSignals: (AbortSignal | null | undefined)[] = [];
    let gets = 0;
    vi.mocked(api).mockImplementation((path: string, options?: RequestOptions) => {
      if (path === '/admin/placement') {
        getSignals.push(options?.signal);
        gets++;
        // Deliberately ignore AbortSignal at the transport boundary: even a late success must not
        // write a cancelled request's stale snapshot back to QueryClient.
        return gets === 1
          ? stale.promise
          : gets === 2
            ? refresh.promise
            : Promise.resolve(afterDelete);
      }
      if (path === '/admin/placement/rules/a' && options?.method === 'DELETE')
        return deletion.promise;
      if (path === '/admin/placement/rules/a' && options?.method === 'PUT')
        return Promise.resolve({});
      throw new Error(`Unexpected API call: ${path}`);
    });
    let oldRefetch!: Promise<void>;
    act(() => {
      oldRefetch = client.refetchQueries({ queryKey: placementKey, exact: true });
    });
    expect(gets).toBe(1);
    expect(getSignals[0]?.aborted).toBe(false);
    // Create the same-category true draft which the per-call W1 callback must later clear.
    act(() => {
      checkbox().click();
      checkbox().click();
    });
    expect(checkbox().checked).toBe(true);
    click('admin.placement.removeRule');
    await until(() =>
      expect(vi.mocked(api).mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(
        true,
      ),
    );
    if (switchCategory) {
      choose('#pl-cat', 'b');
      // Existing anchor fields can be edited while this request is pending. This creates another
      // category's draft, which deletion completion must not clear.
      choose('#pl-def', 'FLOOR');
    }
    await act(async () => {
      deletion.resolve(undefined);
      await oldRefetch;
    });
    await until(() => expect(gets).toBe(2));
    expect(getSignals[0]?.aborted).toBe(true);
    expect(cached().rules.some((r) => r.categoryId === 'a')).toBe(false);
    expect(cached().rules[0]).toStrictEqual(otherRule);
    expect(checkbox().matches(':disabled')).toBe(true);
    expect(button('common.save')!.disabled).toBe(true);
    click('common.save');
    expect(
      vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'PUT'),
    ).toHaveLength(0);

    await act(async () => {
      stale.resolve(initial);
    });
    await until(() => expect(client.getQueryState(placementKey)?.fetchStatus).toBe('fetching'));
    expect(cached().rules.some((r) => r.categoryId === 'a')).toBe(false);
    expect(button('common.save')!.disabled).toBe(true); // DELETE completed, GET still pending
    await act(async () => {
      refresh.resolve(afterDelete);
    });
    await until(() => expect(button('common.save')!.disabled).toBe(false));
    expect(cached().rules).toEqual([otherRule]);
    if (switchCategory) {
      expect(host.querySelector<HTMLSelectElement>('#pl-cat')!.value).toBe('b');
      expect(host.querySelector<HTMLSelectElement>('#pl-def')!.value).toBe('FLOOR');
      expect(checkbox().checked).toBe(true);
      choose('#pl-cat', 'a');
    }
    expect(checkbox().checked).toBe(false);
    expect(button('admin.placement.removeRule')).toBeUndefined();
    click('common.save');
    await until(() =>
      expect(
        vi.mocked(api).mock.calls.find(([, options]) => options?.method === 'PUT')?.[1]?.body,
      ).toMatchObject({ carriesItems: false }),
    );
  },
);

it.each([500, 409])(
  'retains existing cache/draft on failed DELETE %s and preserves conflict invalidation',
  async (statusCode) => {
    const initial = cached();
    const deletion = deferred<undefined>();
    const refresh = deferred<PlacementOverview>();
    let gets = 0;
    vi.mocked(api).mockImplementation((path: string, options?: RequestOptions) => {
      if (path === '/admin/placement') {
        gets++;
        return refresh.promise;
      }
      if (path === '/admin/placement/rules/a' && options?.method === 'DELETE')
        return deletion.promise;
      throw new Error(`Unexpected API call: ${path}`);
    });
    act(() => checkbox().click()); // edited false, while server/cache remains true
    click('admin.placement.removeRule');
    await until(() => expect(checkbox().matches(':disabled')).toBe(true));
    await act(async () => {
      deletion.reject(Object.assign(new Error('delete failed'), { statusCode }));
    });
    await until(() =>
      expect(host.querySelector('[role="alert"]')?.textContent).toBe('admin.decision.failed'),
    );
    expect(cached()).toBe(initial);
    expect(checkbox().checked).toBe(false);
    expect(button('admin.placement.removeRule')).toBeDefined();
    expect(gets).toBe(statusCode === 409 ? 1 : 0);
    if (statusCode === 409) {
      await act(async () => {
        refresh.resolve(initial);
      });
      await until(() => expect(client.getQueryState(placementKey)?.fetchStatus).toBe('idle'));
      expect(checkbox().checked).toBe(false);
      expect(cached().rules).toEqual(initial.rules);
    }
  },
);

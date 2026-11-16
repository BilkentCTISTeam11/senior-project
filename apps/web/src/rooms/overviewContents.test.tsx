// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HomeContents } from '@keyif/scene-engine';
import { ApiError } from '../api/client';
import type * as Client from '../api/client';
import { contentsL1, contentsL2 } from './homeBoxesTestKit';
import type { OverviewState } from './overviewStage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiMock = vi.fn();
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof Client>()), api: (...args: unknown[]) => apiMock(...args) }));
const { homeContentsKey, useHomeContents } = await import('./homes.api');
const { useOverviewContents } = await import('./overviewContents');

const OUT: OverviewState = { stage: 'out', levelId: null, spaceId: null };
const LEVEL1: OverviewState = { stage: 'level', levelId: 'l1', spaceId: null };
const ROOM1: OverviewState = { stage: 'room', levelId: 'l1', spaceId: 's-a' };
const LEVEL2: OverviewState = { stage: 'level', levelId: 'l2', spaceId: null };
const urls = () => apiMock.mock.calls.map(([url]) => url as string);
const byLevel = (url: string) => (url.includes('levelId=l2') ? contentsL2() : contentsL1());

let root: Root | undefined;
let client: QueryClient;
const seen: { data: HomeContents | undefined; error: boolean }[] = [];
/** React Query notifies observers on a timer (`setTimeout 0`): let it run inside act. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function mount(node: ReactNode) {
  const element = document.createElement('div');
  root = createRoot(element);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root!.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>); });
  await settle();
}
async function rerender(node: ReactNode) {
  await act(async () => { root!.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>); });
  await settle();
}
beforeEach(() => { apiMock.mockReset().mockImplementation(async (url: string) => byLevel(url)); seen.length = 0; });
afterEach(() => { act(() => root?.unmount()); root = undefined; });

function Stage({ state, enabled = true }: { state: OverviewState | null; enabled?: boolean }) {
  const data = useOverviewContents('h1', state, enabled);
  seen.push({ data, error: false });
  return null;
}
const last = () => seen.at(-1)!.data;

it('useHomeContents asks GET /homes/:id/contents?levelId= only with a home, a level and `enabled`, under the homes prefix', async () => {
  expect(homeContentsKey('h1', 'l1')).toEqual(['homes', 'h1', 'contents', 'l1']);
  const Probe = ({ home, level, enabled }: { home?: string; level?: string | null; enabled?: boolean }) => { useHomeContents(home, level, enabled); return null; };
  await mount(<Probe home="h1" level={null} />);
  await rerender(<Probe level="l1" />);
  await rerender(<Probe home="h1" level="l1" enabled={false} />);
  expect(apiMock).not.toHaveBeenCalled();
  await rerender(<Probe home="h1" level="l 1/x" />);
  expect(urls()).toEqual(['/homes/h1/contents?levelId=l%201%2Fx']);
});

it('never asks at the outside stage', async () => {
  await mount(<Stage state={OUT} />);
  await rerender(<Stage state={OUT} />);
  expect(apiMock).not.toHaveBeenCalled();
  expect(last()).toBeUndefined();
});

it('asks for the chosen level in the level stage, once, and the room stage of that level reuses it', async () => {
  await mount(<Stage state={LEVEL1} />);
  expect(urls()).toEqual(['/homes/h1/contents?levelId=l1']);
  expect(last()?.levelId).toBe('l1');
  const before = last();
  await rerender(<Stage state={ROOM1} />);
  expect(urls()).toEqual(['/homes/h1/contents?levelId=l1']);
  expect(last()).toBe(before); // the very same object: no rebuild downstream
});

it('asks only for levels that were chosen: going out asks nothing and keeps the last level for the fade out, another level asks for itself alone', async () => {
  await mount(<Stage state={LEVEL1} />);
  await rerender(<Stage state={OUT} />);
  expect(urls()).toEqual(['/homes/h1/contents?levelId=l1']);
  expect(last()?.levelId).toBe('l1'); // still handed on while the view leaves (the boxes fade with the stage)
  await rerender(<Stage state={LEVEL2} />);
  expect(urls()).toEqual(['/homes/h1/contents?levelId=l1', '/homes/h1/contents?levelId=l2']);
  expect(last()?.levelId).toBe('l2');
});

it('a home write (it invalidates the homes prefix) refetches the boxes of the chosen level, but never wakes the query at the outside stage', async () => {
  await mount(<Stage state={LEVEL1} />);
  await act(async () => { await client.invalidateQueries({ queryKey: ['homes'] }); });
  expect(urls()).toEqual(['/homes/h1/contents?levelId=l1', '/homes/h1/contents?levelId=l1']);
  await rerender(<Stage state={OUT} />);
  await act(async () => { await client.invalidateQueries({ queryKey: ['homes'] }); });
  await settle();
  expect(urls()).toHaveLength(2);
});

it('keeps the previous level\'s answer until the next level\'s answer is in (no drop at the first frame of a level change)', async () => {
  let release!: (v: HomeContents) => void;
  await mount(<Stage state={LEVEL1} />);
  apiMock.mockImplementationOnce(() => new Promise<HomeContents>((resolve) => { release = resolve; }));
  await rerender(<Stage state={LEVEL2} />);
  expect(last()?.levelId).toBe('l1'); // placeholder: the old level's answer until the new one is in
  await act(async () => { release(contentsL2()); });
  await settle();
  expect(last()?.levelId).toBe('l2');
});

it('the placeholder never carries one home\'s answer over to another home', async () => {
  const P = ({ home }: { home: string }) => { const q = useHomeContents(home, 'l1'); seen.push({ data: q.data ?? undefined, error: q.isError }); return null; };
  await mount(<P home="h1" />);
  expect(seen.at(-1)!.data?.levelId).toBe('l1');
  apiMock.mockImplementationOnce(() => new Promise(() => {}));
  await rerender(<P home="h2" />);
  expect(seen.at(-1)!.data).toBeUndefined();
});

it('a 404 (an older API, or the level is not the caller\'s) is no boxes and no error; any other failure is an error the views never show', async () => {
  apiMock.mockReset().mockRejectedValue(new ApiError({ statusCode: 404, code: 'ERROR', message: 'Cannot GET /api/v1/homes/h1/contents' }));
  const Probe = () => { const q = useHomeContents('h1', 'l1'); seen.push({ data: q.data ?? undefined, error: q.isError }); return null; };
  await mount(<Probe />);
  expect(seen.at(-1)).toEqual({ data: undefined, error: false });
  expect(client.getQueryData(homeContentsKey('h1', 'l1'))).toBeNull();
  // The stage hook turns it into `undefined`, as for no data.
  seen.length = 0;
  await rerender(<Stage state={LEVEL1} />);
  expect(last()).toBeUndefined();
  apiMock.mockReset().mockRejectedValue(new ApiError({ statusCode: 403, code: 'X', message: 'x' })); // not retried (`homeRetry`)
  client.clear();
  await rerender(<Probe />);
  expect(seen.at(-1)).toEqual({ data: undefined, error: true });
});

it('is off when the caller turns it off (the ?boxes=0 switch) and for no state', async () => {
  await mount(<Stage state={LEVEL1} enabled={false} />);
  await rerender(<Stage state={null} />);
  expect(apiMock).not.toHaveBeenCalled();
  expect(last()).toBeUndefined();
});

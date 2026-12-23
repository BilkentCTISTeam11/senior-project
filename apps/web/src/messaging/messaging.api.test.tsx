// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { type ThreadDetail, useOpenThread, useThread } from './messaging.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api }));
afterEach(() => mocks.api.mockReset());

const detail = (...bodies: string[]) =>
  ({
    thread: { id: 'thread' },
    messages: bodies.map((body, i) => ({
      id: `m${i}`,
      body,
      attachedDesign: { id: `d${i}`, name: `Tasarım ${i}` },
    })),
  }) as unknown as ThreadDetail;

it('GENEL-03: a question that joined an already cached conversation shows in it at once', async () => {
  // The app's own freshness: a conversation read in the last 30 s is not fetched again on opening.
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
  client.setQueryData(['inquiry', 'thread'], detail('İlk soru'));
  mocks.api.mockResolvedValue(detail('İlk soru', 'İkinci soru'));
  let open!: ReturnType<typeof useOpenThread>;
  const Compose = () => {
    open = useOpenThread();
    return null;
  };
  const Thread = () => (
    <ul>
      {useThread('thread').data?.messages.map((m) => (
        <li key={m.id}>{`${m.body} (${m.attachedDesign?.name})`}</li>
      ))}
    </ul>
  );
  const container = document.createElement('div');
  const root = createRoot(container);
  const show = (page: React.ReactNode) =>
    act(async () => root.render(<QueryClientProvider client={client}>{page}</QueryClientProvider>));

  await show(<Compose />);
  await act(async () => void (await open.mutateAsync({ vendorId: 'v', body: 'İkinci soru' })));
  await show(<Thread />);

  expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
    'İlk soru (Tasarım 0)',
    'İkinci soru (Tasarım 1)',
  ]);
  expect(mocks.api).toHaveBeenCalledTimes(1); // only the question itself
  await act(async () => root.unmount());
  client.clear();
});

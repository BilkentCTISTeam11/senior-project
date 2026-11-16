// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CAPABILITIES_TIMEOUT_MS, useServerCapability } from './capabilities';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe({ keyName }: { keyName: string }) {
  const { supported, pending } = useServerCapability(keyName);
  return <p data-testid="probe">{pending ? 'pending' : supported ? 'yes' : 'no'}</p>;
}
async function read(response: () => Promise<Response>, keyName = 'home-design@1') {
  vi.stubGlobal('fetch', vi.fn(response));
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}><Probe keyName={keyName} /></QueryClientProvider>); });
  await vi.waitFor(() => expect(element.textContent).not.toBe('pending'));
  const result = element.textContent;
  act(() => root.unmount());
  element.remove();
  return result;
}
const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

afterEach(() => vi.unstubAllGlobals());

describe('useServerCapability (GET /health capabilities)', () => {
  it('is true only when the server lists the key', async () => {
    expect(await read(() => json({ status: 'ok', capabilities: ['home-exterior@1', 'home-design@1'] }))).toBe('yes');
    expect(await read(() => json({ status: 'ok', capabilities: ['home-exterior@1'] }))).toBe('no');
  });
  it('is false for an answer without capabilities and for a failing health route', async () => {
    expect(await read(() => json({ status: 'ok' }))).toBe('no');
    expect(await read(() => Promise.resolve(new Response('', { status: 503 })))).toBe('no');
  });

  it('stops waiting for a hung /health after the timeout: unavailable for now, failed, one request, retry asks again', async () => {
    vi.useFakeTimers();
    const Capture = () => {
      const c = useServerCapability('home-design@1');
      return <button data-state={`${c.pending}/${c.supported}/${c.failed}`} onClick={c.retry} />;
    };
    const state = () => el.querySelector('button')!.getAttribute('data-state');
    const hang = vi.fn((_url: string, init?: { signal?: AbortSignal }) => new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    }));
    vi.stubGlobal('fetch', hang);
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    try {
      await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><Capture /></QueryClientProvider>); });
      expect(state()).toBe('true/false/false');
      await act(async () => { await vi.advanceTimersByTimeAsync(CAPABILITIES_TIMEOUT_MS + 50); });
      expect(state()).toBe('false/false/true');
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(hang).toHaveBeenCalledTimes(1); // no retry storm after a timeout
      await act(async () => { el.querySelector('button')!.click(); });
      expect(hang).toHaveBeenCalledTimes(2);
    } finally {
      act(() => root.unmount());
      el.remove();
      vi.useRealTimers();
    }
  });
});

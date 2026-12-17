// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FreshLink, type HeldLink, useHeldLink } from './heldLink';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Api = ReturnType<typeof useHeldLink>;
let api: Api;
let root: Root;
const options: { refresh?: () => Promise<FreshLink>; ttlMs?: number } = {};
function Probe({ identity, offered }: { identity: string; offered: string | null }) {
  const held = useHeldLink(identity, offered, options);
  // Handed out after the render, as a component would use it from an event.
  useEffect(() => {
    api = held;
  });
  return null;
}
const offer = (offered: string | null, identity = 'a1:t1') => act(async () => root.render(<Probe identity={identity} offered={offered} />));
const link = (): Pick<HeldLink, 'url' | 'attempt' | 'state'> => ({ url: api.link.url, attempt: api.link.attempt, state: api.link.state });

beforeEach(() => {
  delete options.refresh;
  delete options.ttlMs;
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe('useHeldLink', () => {
  it('keeps the first link of an identity whatever later responses offer', async () => {
    await offer('l1');
    await offer('l2');
    await offer('l3');
    expect(link()).toEqual({ url: 'l1', attempt: 0, state: 'ready' });
  });

  it('takes the offered link when the identity changes, and the first link of an identity that had none', async () => {
    await offer('l1');
    await offer('l2', 'a1:t2');
    expect(link()).toEqual({ url: 'l2', attempt: 0, state: 'ready' });
    await offer(null, 'a2:t1');
    expect(link().url).toBeNull();
    await offer('l3', 'a2:t1');
    expect(link()).toEqual({ url: 'l3', attempt: 0, state: 'ready' });
  });

  describe('without refresh (a review image): it never asks for a link itself', () => {
    it('after a load error it waits, and takes the link the next response brings, once', async () => {
      await offer('l1');
      await act(async () => api.onLoadError());
      expect(link()).toEqual({ url: 'l1', attempt: 0, state: 'waiting' });
      await offer('l1'); // a re-render with the same response is not a new link
      expect(link().state).toBe('waiting');
      await offer('l2');
      expect(link()).toEqual({ url: 'l2', attempt: 1, state: 'ready' });
      await offer('l3');
      expect(link().url).toBe('l2');
    });

    it('when a newer link is already on offer at the error, it takes that one at once', async () => {
      await offer('l1');
      await offer('l2');
      expect(link().url).toBe('l1');
      await act(async () => api.onLoadError());
      expect(link()).toEqual({ url: 'l2', attempt: 1, state: 'ready' });
    });

    it('a second error is final: later links are not taken until retry', async () => {
      await offer('l1');
      await act(async () => api.onLoadError());
      await offer('l2');
      await act(async () => api.onLoadError());
      expect(link()).toEqual({ url: 'l2', attempt: 1, state: 'failed' });
      await offer('l3');
      expect(link().state).toBe('failed');
      await act(async () => api.retry());
      expect(link().state).toBe('waiting');
      await offer('l3'); // the link that was already there when retry was pressed is not the fresh one
      expect(link().state).toBe('waiting');
      await offer('l4');
      expect(link()).toEqual({ url: 'l4', attempt: 1, state: 'ready' });
    });

    it('errors while not ready are ignored', async () => {
      await offer('l1');
      await act(async () => api.onLoadError());
      await act(async () => api.onLoadError());
      expect(link()).toEqual({ url: 'l1', attempt: 0, state: 'waiting' });
    });
  });

  describe('with refresh (the model viewer)', () => {
    it('a load error refreshes once and takes the fresh link, ignoring an older link that was on offer', async () => {
      options.refresh = vi.fn(async () => ({ identity: 'a1:t1', url: 'fresh' }));
      await offer('l1');
      await offer('l2'); // offered minutes ago; may have expired as well
      await act(async () => api.onLoadError());
      expect(options.refresh).toHaveBeenCalledTimes(1);
      expect(link()).toEqual({ url: 'fresh', attempt: 1, state: 'ready' });
      await act(async () => api.onLoadError());
      expect(options.refresh).toHaveBeenCalledTimes(1);
      expect(link().state).toBe('failed');
    });

    it('a refresh that fails or rejects ends in failed; one for another identity is left to the render', async () => {
      options.refresh = async () => null;
      await offer('l1');
      await act(async () => api.onLoadError());
      expect(link().state).toBe('failed');

      options.refresh = async () => Promise.reject(new Error('offline'));
      await offer('l1', 'b:t');
      await act(async () => api.onLoadError());
      expect(link().state).toBe('failed');

      options.refresh = async () => ({ identity: 'c:t2', url: 'other' });
      await offer('l1', 'c:t1');
      await act(async () => api.onLoadError());
      expect(link()).toEqual({ url: 'l1', attempt: 0, state: 'waiting' });
      await offer('other', 'c:t2');
      expect(link()).toEqual({ url: 'other', attempt: 0, state: 'ready' });
    });
  });

  describe('ttlMs', () => {
    it('a link that was never loaded is replaced by the next one offered once it is that old', async () => {
      vi.useFakeTimers();
      options.ttlMs = 300_000;
      await offer('l1');
      await act(async () => vi.advanceTimersByTime(299_000));
      await offer('l2');
      expect(link().url).toBe('l1');
      await act(async () => vi.advanceTimersByTime(1_000));
      expect(link()).toEqual({ url: 'l2', attempt: 0, state: 'ready' });
    });

    it('a loaded link is kept for good: nothing reloads after 300 s', async () => {
      vi.useFakeTimers();
      options.ttlMs = 300_000;
      await offer('l1');
      await act(async () => api.onLoaded());
      await act(async () => vi.advanceTimersByTime(900_000));
      await offer('l2');
      expect(link()).toEqual({ url: 'l1', attempt: 0, state: 'ready' });
    });

    it('without ttlMs an old unloaded link is kept (the model viewer has no load event)', async () => {
      vi.useFakeTimers();
      await offer('l1');
      await act(async () => vi.advanceTimersByTime(900_000));
      await offer('l2');
      expect(link().url).toBe('l1');
    });
  });
});

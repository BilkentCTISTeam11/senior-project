// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Link, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../auth/auth.store';
import { resetAiStoreForTests, useAiStore } from '../editor/ai/ai.store';
import { fixture, loadFixture } from '../editor/ai/aiTestKit';
import { useEditorStore } from '../editor/editor.store';
import { EmbedHost } from './EmbedHost';
import { resetEmbedForTests } from './host';
import { resetPlacePendingForTests, takePlacePending } from './placePending';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A signed JWT is not needed: the store only base64-decodes the payload. */
function fakeToken(): string {
  const payload = btoa(
    JSON.stringify({ sub: 'u1', email: 'u@test.local', role: 'END_USER', exp: Date.now() / 1000 + 600 }),
  );
  return `h.${payload}.s`;
}

function renderEditorRoute() {
  const router = createMemoryRouter(
    [
      {
        path: '/editor/:designId',
        element: (
          <EmbedHost>
            <div data-testid="editor">
              <Link to="/rooms">rooms</Link>
              <Link to="/editor/other">other design</Link>
            </div>
          </EmbedHost>
        ),
      },
      { path: '/rooms', element: <div data-testid="rooms">rooms page</div> },
    ],
    { initialEntries: ['/editor/d1'] },
  );
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root;
  act(() => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  const click = (text: string) => {
    const link = [...container.querySelectorAll('a')].find((a) => a.textContent === text)!;
    act(() => {
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
  };
  return { router, container, click, unmount: () => act(() => root.unmount()) };
}

const posted = (spy: ReturnType<typeof vi.fn>) =>
  spy.mock.calls.map(([raw]) => JSON.parse(raw as string) as { type: string; path?: string });

describe('EmbedHost', () => {
  beforeEach(() => {
    resetEmbedForTests();
    useAuthStore.getState().setTokens({ accessToken: fakeToken() });
    useEditorStore.setState({ sheet: null, dirty: false, version: 0, presenting: false });
  });
  afterEach(() => {
    delete window.ReactNativeWebView;
    resetEmbedForTests();
    document.body.innerHTML = '';
  });

  it('not embedded: navigation works as before', () => {
    const view = renderEditorRoute();
    view.click('rooms');
    expect(view.router.state.location.pathname).toBe('/rooms');
    expect(view.container.querySelector('[data-testid="rooms"]')).not.toBeNull();
    view.unmount();
  });

  it('embedded: leaving the editor posts nav to the host and stays on the editor', () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    const view = renderEditorRoute();
    expect(posted(postMessage).some((m) => m.type === 'ready')).toBe(true);

    view.click('rooms');
    expect(view.router.state.location.pathname).toBe('/editor/d1');
    expect(view.container.querySelector('[data-testid="editor"]')).not.toBeNull();
    expect(posted(postMessage)).toContainEqual({ type: 'nav', path: '/rooms' });

    // Moving between designs stays inside the editor.
    view.click('other design');
    expect(view.router.state.location.pathname).toBe('/editor/other');
    view.unmount();
  });

  it('embedded: host back closes an open sheet first, then asks to leave', () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    const view = renderEditorRoute();
    useEditorStore.setState({ sheet: 'catalog' });

    act(() => window.__keyifHostReceive?.(JSON.stringify({ type: 'host/back' })));
    expect(useEditorStore.getState().sheet).toBeNull();
    expect(posted(postMessage).filter((m) => m.type === 'nav')).toEqual([]);

    act(() => window.__keyifHostReceive?.({ type: 'host/back' }));
    expect(posted(postMessage)).toContainEqual({ type: 'nav', path: '/rooms' });
    view.unmount();
  });

  it('embedded: host back leaves presentation mode first (no nav), then asks to leave', () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    const view = renderEditorRoute();
    act(() => useEditorStore.setState({ presenting: true }));

    act(() => window.__keyifHostReceive?.({ type: 'host/back' }));
    expect(useEditorStore.getState().presenting).toBe(false);
    expect(posted(postMessage).filter((m) => m.type === 'nav')).toEqual([]);

    act(() => window.__keyifHostReceive?.({ type: 'host/back' }));
    expect(posted(postMessage)).toContainEqual({ type: 'nav', path: '/rooms' });
    view.unmount();
  });

  it('embedded: a placePending hand-off that arrives right after ready is queued for the editor (and posts ready first)', () => {
    resetPlacePendingForTests();
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    const view = renderEditorRoute();
    expect(posted(postMessage)).toContainEqual({ type: 'ready' });
    const message = { type: 'placePending', designId: 'd1', handoffId: 'h1', productIds: ['0192f0a1-7c3e-7000-8000-000000000001'], source: 'capture' };
    act(() => window.__keyifHostReceive?.(JSON.stringify(message)));
    act(() => window.__keyifHostReceive?.(message)); // a re-send with the same id replaces, never doubles
    expect(takePlacePending('other')).toEqual([]); // another design's page never takes it
    expect(takePlacePending('D1')).toEqual([message]);
    expect(takePlacePending('d1')).toEqual([]);
    act(() => window.__keyifHostReceive?.({ ...message, productIds: [] })); // invalid: ignored
    expect(takePlacePending('d1')).toEqual([]);
    view.unmount();
  });

  it('embedded: host back dispatches Escape for the editor disclosure marker before navigating', () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    const view = renderEditorRoute();
    const panel = document.createElement('div');
    panel.setAttribute('role', 'group');
    panel.setAttribute('data-editor-menu-open', '');
    view.container.appendChild(panel);
    const escape = vi.fn((event: KeyboardEvent) => {
      if (event.key === 'Escape') panel.remove();
    });
    window.addEventListener('keydown', escape);
    try {
      act(() => window.__keyifHostReceive?.({ type: 'host/back' }));
      expect(escape).toHaveBeenCalledTimes(1);
      expect(escape.mock.calls[0]![0].key).toBe('Escape');
      expect(view.container.querySelector('[data-editor-menu-open]')).toBeNull();
      expect(posted(postMessage).filter((m) => m.type === 'nav')).toEqual([]);
      act(() => window.__keyifHostReceive?.({ type: 'host/back' }));
      expect(posted(postMessage)).toContainEqual({ type: 'nav', path: '/rooms' });
    } finally {
      window.removeEventListener('keydown', escape);
      view.unmount();
    }
  });

  it('embedded: a running AI proposal request is not reported to the app as a save', async () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    // The propose body carries `baseVersion`, which is what makes a react-query mutation look like a save: it must not be one.
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const view = renderEditorRoute();
    loadFixture();
    useAiStore.getState().setForm({ brief: 'Sade bir oda', max: 50_000 });
    await act(async () => {
      useAiStore.getState().submit();
      await new Promise((resolve) => setTimeout(resolve, 20)); // the first send is scheduled on a 0 ms timer
    });
    expect(useEditorStore.getState().aiPhase).toBe('pending');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((vi.mocked(fetch).mock.calls[0]![1] as { body: string }).body).toContain('"baseVersion":' + fixture.request.baseVersion);
    const states = posted(postMessage).filter((m) => m.type === 'editor/state') as unknown as { saving: boolean }[];
    expect(states.length).toBeGreaterThan(0);
    expect(states.every((m) => m.saving === false)).toBe(true);
    resetAiStoreForTests();
    vi.unstubAllGlobals();
    view.unmount();
  });
});

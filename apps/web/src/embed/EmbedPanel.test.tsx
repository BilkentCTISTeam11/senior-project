// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Link, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequireRole } from '../auth/RequireAuth';
import { useAuthStore } from '../auth/auth.store';
import { EmbedPanel, panelErrorElement } from './EmbedPanel';
import { resetEmbedForTests } from './host';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const token = () => `h.${btoa(JSON.stringify({ sub: 'v1', email: 'v@test.local', role: 'VENDOR_USER', exp: Date.now() / 1000 + 600 }))}.s`;
let root: Root;
function renderPanel(initialEntries = ['/vendor']) {
  const router = createMemoryRouter([
    { path: '/vendor/*', element: <EmbedPanel prefix="/vendor"><RequireRole roles={['VENDOR_USER']}><div data-testid="panel"><Link to="/vendor/products">products</Link><Link to="/vendor/stock">stock</Link><Link to="/admin">admin</Link><Link to="/vendoritems">bad prefix</Link><Link to="/login">login</Link><Link to="/vendor/settings/password">password</Link></div></RequireRole></EmbedPanel> },
    { path: '*', element: <div data-testid="outside">outside</div> },
  ], { initialEntries });
  const container = document.createElement('div');
  document.body.appendChild(container);
  act(() => { root = createRoot(container); root.render(<RouterProvider router={router} />); });
  const click = (text: string) => act(() => { [...container.querySelectorAll('a')].find((a) => a.textContent === text)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
  return { router, container, click };
}
const messages = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.map(([raw]) => JSON.parse(raw as string));

describe('EmbedPanel', () => {
  beforeEach(() => { resetEmbedForTests(); useAuthStore.getState().setTokens({ accessToken: token() }); });
  afterEach(() => { act(() => root?.unmount()); delete window.ReactNativeWebView; resetEmbedForTests(); document.body.innerHTML = ''; });
  it('not embedded: passes through and permits ordinary navigation', () => {
    const view = renderPanel();
    expect(view.container.querySelector('[data-testid="panel"]')).not.toBeNull();
    view.click('admin');
    expect(view.router.state.location.pathname).toBe('/admin');
  });
  it('posts ready once and waits for a principal without redirecting RequireRole', () => {
    const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
    useAuthStore.getState().clear();
    const view = renderPanel();
    expect(view.router.state.location.pathname).toBe('/vendor');
    expect(view.container.querySelector('[role="status"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="panel"]')).toBeNull();
    expect(messages(postMessage)).toEqual([{ type: 'ready' }]);
    act(() => useAuthStore.getState().setTokens({ accessToken: token() }));
    expect(view.container.querySelector('[data-testid="panel"]')).not.toBeNull();
    expect(messages(postMessage)).toEqual([{ type: 'ready' }]);
  });
  it('blocks outside-prefix navigation and posts nav, including similar prefixes', () => {
    const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
    const view = renderPanel();
    for (const [link, path] of [['admin', '/admin'], ['bad prefix', '/vendoritems'], ['login', '/login'], ['password', '/vendor/settings/password']]) {
      view.click(link!);
      expect(view.router.state.location.pathname).toBe('/vendor');
      expect(messages(postMessage)).toContainEqual({ type: 'nav', path });
    }
    view.click('products');
    expect(view.router.state.location.pathname).toBe('/vendor/products');
  });
  it('back traverses only panel history and then asks the host to close', async () => {
    const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
    const view = renderPanel(['/admin', '/vendor']);
    view.click('products');
    view.click('stock');
    await act(async () => window.__keyifHostReceive?.({ type: 'host/back' }));
    expect(view.router.state.location.pathname).toBe('/vendor/products');
    await act(async () => window.__keyifHostReceive?.({ type: 'host/back' }));
    expect(view.router.state.location.pathname).toBe('/vendor');
    act(() => window.__keyifHostReceive?.({ type: 'host/back' }));
    expect(messages(postMessage)).toContainEqual({ type: 'nav', path: '/' });
    expect(view.router.state.location.pathname).toBe('/vendor');
  });
  it('session ending store clear posts login while keeping the loading state inside the panel', () => {
    const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
    const view = renderPanel();
    act(() => useAuthStore.getState().clear());
    expect(messages(postMessage)).toContainEqual({ type: 'nav', path: '/login' });
    expect(view.router.state.location.pathname).toBe('/vendor');
    expect(view.container.querySelector('[data-testid="outside"]')).toBeNull();
  });
});

describe('panel errorElement', () => {
  afterEach(() => { act(() => root?.unmount()); delete window.ReactNativeWebView; resetEmbedForTests(); document.body.innerHTML = ''; vi.restoreAllMocks(); });
  it.each([false, true])('embedded=%s closes the broken panel or preserves the default error UI', async (embedded) => {
    resetEmbedForTests();
    const postMessage = vi.fn();
    if (embedded) window.ReactNativeWebView = { postMessage };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const BrokenPage = () => { throw new Error('panel page crashed'); };
    const router = createMemoryRouter([{ path: '/vendor', element: <BrokenPage />, errorElement: panelErrorElement() }], { initialEntries: ['/vendor'] });
    const container = document.createElement('div'); document.body.appendChild(container);
    await act(async () => { root = createRoot(container); root.render(<RouterProvider router={router} />); });
    if (embedded) {
      expect(messages(postMessage)).toContainEqual({ type: 'nav', path: '/' });
      expect(container.querySelector('[role="status"]')).not.toBeNull();
    } else {
      expect(postMessage).not.toHaveBeenCalled();
      expect(container.textContent).toContain('Unexpected Application Error!');
      expect(container.textContent).toContain('panel page crashed');
    }
  });
});

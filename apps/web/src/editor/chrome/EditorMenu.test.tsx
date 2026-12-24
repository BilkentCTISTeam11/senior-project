// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { api } from '../../api/client';
import { useAuthStore } from '../../auth/auth.store';
import { EmbedHost } from '../../embed/EmbedHost';
import { resetEmbedForTests } from '../../embed/host';
import { type RoomView } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { EditorMenu } from './EditorMenu';

vi.mock('../../api/client', async (original) => ({
  ...await original<typeof ApiClient>(), api: vi.fn(),
}));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const saved: RoomView = {
  designCount: 1,
  id: 'r1', name: 'Living room', source: 'CONFIGURATOR_RECT', area: 12,
  ceilingHeight: 2.7, updatedAt: '2026-10-09T00:00:00Z',
  document: {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C',
    floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  },
};
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
const change = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const key = (input: HTMLInputElement, key: string) => act(() => {
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});
const blur = (input: HTMLInputElement) => act(() => {
  input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
});
let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
let router: ReturnType<typeof createMemoryRouter>;
const roomInput = () => container.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
const open = () => act(() => container.querySelector<HTMLButtonElement>('button')!.click());

async function render(cached = true) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  if (cached) qc.setQueryData(['room', 'r1'], saved);
  router = createMemoryRouter([
    { path: '/editor/:id', element: <EmbedHost><EditorMenu /></EmbedHost> },
  ], { initialEntries: ['/editor/d1'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  });
  open();
  await flush();
}

describe('EditorMenu room name', () => {
  beforeEach(() => {
    vi.mocked(api).mockReset().mockResolvedValue({ ...saved, name: 'Kitchen' });
    resetEmbedForTests();
    useAuthStore.getState().setTokens({ accessToken: `h.${btoa(JSON.stringify({
      sub: 'u1', email: 'u@test.local', role: 'END_USER', exp: Date.now() / 1000 + 600,
    }))}.s` });
    useEditorStore.setState({ roomId: 'r1', room: saved.document, name: 'Design', dirty: false, version: 4 });
  });
  afterEach(() => {
    act(() => root?.unmount());
    qc?.clear();
    delete window.ReactNativeWebView;
    resetEmbedForTests();
    document.body.innerHTML = '';
  });

  it('shows the query name with a visible label, and follows external cache changes', async () => {
    await render();
    expect(roomInput().value).toBe(saved.name);
    expect(roomInput().closest('label')!.textContent).toContain('editor.roomNameLabel');
    expect(roomInput().maxLength).toBe(80);
    act(() => qc.setQueryData(['room', 'r1'], { ...saved, name: 'External' }));
    await flush();
    expect(roomInput().value).toBe('External');
  });

  it('hides the field until the room query returns data', async () => {
    let resolve!: (room: RoomView) => void;
    vi.mocked(api).mockReturnValue(new Promise<RoomView>((r) => { resolve = r; }));
    await render(false);
    expect(roomInput()).toBeNull();
    await act(async () => resolve(saved));
    await flush();
    expect(roomInput().value).toBe(saved.name);
  });

  it('blur trims and PATCHes name only, updates the cache without dirtying or replacing geometry', async () => {
    await render();
    const original = useEditorStore.getState().room;
    change(roomInput(), '  Kitchen  ');
    expect(api).not.toHaveBeenCalled();
    blur(roomInput());
    await flush();
    expect(api).toHaveBeenCalledExactlyOnceWith('/rooms/r1', { method: 'PATCH', body: { name: 'Kitchen' } });
    expect(qc.getQueryData<RoomView>(['room', 'r1'])!.name).toBe('Kitchen');
    expect(useEditorStore.getState()).toMatchObject({ dirty: false, version: 4, name: 'Design' });
    expect(useEditorStore.getState().room).toBe(original);
  });

  it('Enter commits once and keeps focus in a read-only field, even if blur follows while pending', async () => {
    let resolve!: (room: RoomView) => void;
    vi.mocked(api).mockReturnValue(new Promise<RoomView>((r) => { resolve = r; }));
    await render();
    act(() => roomInput().focus());
    change(roomInput(), 'Kitchen');
    key(roomInput(), 'Enter');
    blur(roomInput());
    await flush();
    expect(roomInput().disabled).toBe(false);
    expect(roomInput().readOnly).toBe(true);
    expect(roomInput().getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(roomInput());
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => resolve({ ...saved, name: 'Kitchen' }));
    await flush();
    expect(roomInput().value).toBe('Kitchen');
    expect(roomInput().readOnly).toBe(false);
    expect(roomInput().getAttribute('aria-busy')).toBe('false');
    expect(document.activeElement).toBe(roomInput());
    expect(container.querySelector('[role="status"]')!.textContent).toBe('editor.roomNameSaved');
    change(roomInput(), 'Dining room');
    expect(container.querySelector('[role="status"]')!.textContent).toBe('');
  });

  it.each(['', '   ', 'x'.repeat(81)])('keeps invalid input %j and links the inline error until Escape reverts', async (value) => {
    await render();
    change(roomInput(), value);
    blur(roomInput());
    await flush();
    expect(api).not.toHaveBeenCalled();
    expect(roomInput().value).toBe(value);
    expect(roomInput().getAttribute('aria-invalid')).toBe('true');
    const id = roomInput().getAttribute('aria-describedby')!;
    expect(document.getElementById(id)!.querySelector('[role="alert"]')!.textContent).toBe('editor.roomNameInvalid');
    key(roomInput(), 'Escape');
    expect(roomInput().value).toBe(saved.name);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[data-editor-menu-open]')).not.toBeNull();
    await flush();
    expect(api).not.toHaveBeenCalled();
  });

  it('does not PATCH an unchanged trimmed name', async () => {
    await render();
    change(roomInput(), ` ${saved.name} `);
    key(roomInput(), 'Enter');
    expect(api).not.toHaveBeenCalled();
    expect(roomInput().value).toBe(saved.name);
  });

  it('keeps the draft on API failure and retries successfully with Enter', async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error('private server detail'));
    await render();
    change(roomInput(), 'Kitchen');
    key(roomInput(), 'Enter');
    await flush();
    expect(roomInput().value).toBe('Kitchen');
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('common.error');
    expect(qc.getQueryData<RoomView>(['room', 'r1'])!.name).toBe(saved.name);
    key(roomInput(), 'Enter');
    await flush();
    expect(api).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api).mock.calls[1]).toEqual(['/rooms/r1', { method: 'PATCH', body: { name: 'Kitchen' } }]);
    expect(qc.getQueryData<RoomView>(['room', 'r1'])!.name).toBe('Kitchen');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('Escape discards a retained API-error draft without retrying or closing the menu', async () => {
    vi.mocked(api).mockRejectedValue(new Error('private server detail'));
    await render();
    change(roomInput(), 'Kitchen');
    key(roomInput(), 'Enter');
    await flush();
    expect(roomInput().value).toBe('Kitchen');
    key(roomInput(), 'Escape');
    expect(roomInput().value).toBe(saved.name);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[data-editor-menu-open]')).not.toBeNull();
    await flush();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('first Escape reverts without PATCH or closing; second Escape closes', async () => {
    await render();
    change(roomInput(), 'Draft');
    key(roomInput(), 'Escape');
    expect(roomInput().value).toBe(saved.name);
    expect(container.querySelector('[data-editor-menu-open]')).not.toBeNull();
    expect(api).not.toHaveBeenCalled();
    key(roomInput(), 'Escape');
    expect(container.querySelector('[data-editor-menu-open]')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('button'));
  });

  it('host-back closes the actual disclosure and discards a focused draft without PATCH or navigation', async () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    await render();
    act(() => roomInput().focus());
    change(roomInput(), 'Discard me');
    act(() => window.__keyifHostReceive?.({ type: 'host/back' }));
    await flush();
    expect(container.querySelector('[data-editor-menu-open]')).toBeNull();
    expect(api).not.toHaveBeenCalled();
    expect(postMessage.mock.calls.map(([raw]) => JSON.parse(raw as string)).filter((m) => m.type === 'nav')).toEqual([]);
    open();
    expect(roomInput().value).toBe(saved.name);
  });

  it('GENEL-15: an answer with newer geometry reaches the editor too, not only the cache', async () => {
    const document = { ...saved.document, ceilingHeight: saved.document.ceilingHeight + 0.4 };
    vi.mocked(api).mockResolvedValue({ ...saved, name: 'Kitchen', document });
    await render();
    change(roomInput(), 'Kitchen');
    blur(roomInput());
    await flush();
    expect(qc.getQueryData<RoomView>(['room', 'r1'])!.document).toEqual(document);
    expect(useEditorStore.getState().room!.ceilingHeight).toBe(document.ceilingHeight);
  });

  it('a committed request updates its captured room cache even after the menu closes', async () => {
    let resolve!: (room: RoomView) => void;
    vi.mocked(api).mockReturnValue(new Promise<RoomView>((r) => { resolve = r; }));
    await render();
    change(roomInput(), 'Kitchen');
    blur(roomInput());
    // Backdrop click follows blur in the browser.
    act(() => container.querySelector<HTMLDivElement>('[aria-hidden="true"].fixed')!.click());
    expect(container.querySelector('[data-editor-menu-open]')).toBeNull();
    act(() => useEditorStore.setState({ roomId: 'r2' }));
    await act(async () => resolve({ ...saved, name: 'Kitchen' }));
    await flush();
    expect(qc.getQueryData<RoomView>(['room', 'r1'])!.name).toBe('Kitchen');
    expect(qc.getQueryData(['room', 'r2'])).toBeUndefined();
    expect(useEditorStore.getState().dirty).toBe(false);
  });
});

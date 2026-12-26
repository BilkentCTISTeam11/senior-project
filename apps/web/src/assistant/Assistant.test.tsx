// @vitest-environment jsdom
import { act, StrictMode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { emptyScene } from '@keyif/scene-schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testI18n } from '../test-i18n';
import { useAuthStore } from '../auth/auth.store';
import type { PlanList } from '../auth/auth.api';
import { Assistant } from './Assistant';
import { readChatResume, writeChatResume } from './chatResume';
import { AssistantDialog, FloatingAssistant } from './FloatingAssistant';
import { ChatText } from './ChatText';
import type { Recognition } from './useDictation';
import type { ProductCard } from './chat.api';
import { useEditorStore } from '../editor/editor.store';
import { clearDraftsForTests } from './draftMemory';
import { resetInteractionLog } from '../editor/ai-panel/interactionLog';
import { useAlternativesStore } from '../editor/alternatives/alternatives.store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let planCatalogue: Pick<PlanList, 'defaultMode' | 'creditCosts' | 'jobModes'> | undefined;
vi.mock('../auth/auth.api', () => ({
  usePlanCatalogue: () => ({ data: planCatalogue }),
}));
vi.mock('maplibre-gl', () => {
  class FakeMap {
    addControl() {
      return this;
    }
    fitBounds() {
      return this;
    }
    remove() {}
  }
  class FakeMarker {
    setLngLat() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {}
  }
  class FakeBounds {
    extend() {
      return this;
    }
  }
  return {
    Map: FakeMap,
    Marker: FakeMarker,
    NavigationControl: class {},
    LngLatBounds: FakeBounds,
  };
});
vi.mock('../catalog/categories.api', () => ({
  useCategoryNameBySlug: () => (slug: string) => slug,
}));
vi.mock('../geo/mapStyle', () => ({ MAP_STYLE_URL: 'test-style' }));
vi.mock('../components/catalog/FavoriteButton', () => ({
  FavoriteIconButton: ({ productId }: { productId: string }) => (
    <button data-favorite={productId}>Favorite</button>
  ),
}));
let root: Root;
let container: HTMLDivElement;
let control: ReadableStreamDefaultController<Uint8Array>;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
let requestSignal: AbortSignal | null | undefined;
const summary = { id: 'c1', title: 'Chairs', createdAt: '', updatedAt: '' };
const status = {
  currentPlan: { id: 'p1', code: 'free', name: 'Free' },
  enabled: true,
  tiers: ['fast', 'balanced'],
  creditsUsed: 0,
  creditsLeft: 20,
  dailyLeft: 30,
};
const product: ProductCard = {
  id: 'p1',
  slug: 'oak-chair',
  name: 'Oak chair',
  price: 100,
  currency: 'TRY',
  vendor: 'Shop',
  category: 'chair',
  dimsCm: null,
  colours: [],
  styleTags: [],
  image: '/chair.jpg',
};
const json = (data: unknown) =>
  new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
async function mount(child = <Assistant />, path = '/', language: 'en' | 'tr' = 'en') {
  const i18n = await testI18n(language);
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[path]}>{child}</MemoryRouter>
      </I18nextProvider>,
    ),
  );
}
const buttons = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].filter((button) =>
    button.textContent?.includes(text),
  );
async function click(text: string) {
  const target = buttons(text)[0];
  expect(target).toBeTruthy();
  await act(async () => target!.click());
}
async function clickLabel(label: string) {
  const target = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(target).not.toBeNull();
  await act(async () => target!.click());
}
const messagePosts = () => fetcher.mock.calls.filter(([url, init]) => String(url).endsWith('/messages') && init?.method === 'POST');
const postedText = (index = 0): string => JSON.parse(String(messagePosts()[index]![1]?.body)).text;
async function chooseMode(mode: string) {
  const select = container.querySelector<HTMLSelectElement>('#assistant-mode')!;
  await act(async () => {
    select.value = mode;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function emit(event: string, data: unknown, close = false) {
  await act(async () => {
    control.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    if (close) control.close();
  });
}
beforeEach(() => {
  clearDraftsForTests();
  planCatalogue = undefined;
  sessionStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  useAuthStore.setState({
    accessToken: 'test-token',
    principal: { id: 'u1', email: 'user@example.test', role: 'END_USER' },
  });
  fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.endsWith('/config')) return json({ enabled: true, anonymousEnabled: false });
    if (path.endsWith('/status')) return json(status);
    if (path.includes('/conversations?page='))
      return json({ items: [summary], page: 1, hasMore: false });
    if (path.endsWith('/conversations') && init?.method === 'POST') return json({ id: 'c2' });
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    if (path.endsWith('/messages')) {
      requestSignal = init?.signal;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(value) {
            control = value;
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    return json({
      id: 'c1',
      title: 'Chairs',
      messages: [{ id: 'old', role: 'assistant', text: 'Previous answer', products: [] }],
    });
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  useAuthStore.setState({ accessToken: null, principal: null });
});

describe('Assistant layout request cards', () => {
  const designId = '019a1122-1234-7123-8123-123456789abc';
  const request = {
    requestId: '019a1122-1234-7123-8123-abcdef012345', designId, baseVersion: 3,
    scope: 'whole-room', requestText: 'Rearrange the room, but keep the sofa in place.', protectedItemIds: ['protected-sofa'],
  };
  const alternativeCalls = () => fetcher.mock.calls.filter(([url]) => String(url).includes('/ai/layout-alternatives'));
  const mountWithEditor = async () => {
    useAlternativesStore.getState().reset();
    useEditorStore.setState({ designId, scene: emptyScene('room'), version: 3, dirty: false, readOnly: false, roomSavePending: false, aiPhase: 'idle' });
    await mount(<QueryClientProvider client={new QueryClient()}><Assistant designId={designId} /></QueryClientProvider>);
  };
  it('waits for a completed server turn and an explicit scope click, then sends the issued request only', async () => {
    vi.stubEnv('DEV', true); vi.stubEnv('VITE_DESIGN_ALTERNATIVES_DEV', 'on');
    const previousFetch = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => String(url).includes('/ai/layout-alternatives')
      ? new Response(JSON.stringify({ statusCode: 404, code: 'ALT_CHAT_REQUEST_NOT_FOUND' }), { status: 404 })
      : previousFetch(url, init));
    await mountWithEditor();
    await typeDraft(request.requestText);
    await clickLabel('Send');
    await emit('layout_alternatives_request', request);
    expect(container.querySelector('[data-testid="alt-chat-confirm"]')).toBeNull();
    await emit('done', { messageId: request.requestId }, true);
    expect(container.querySelector('[data-testid="alt-chat-request-text"]')?.textContent).toBe(request.requestText);
    expect(container.querySelector('[data-testid="alt-chat-protected"]')?.textContent).toContain('protected-sofa');
    expect(alternativeCalls()).toHaveLength(0);
    await click('Confirm scope and generate');
    const [url, sent] = alternativeCalls()[0]!;
    expect(String(url)).toBe(`/api/v1/designs/${designId}/ai/layout-alternatives`);
    expect(sent?.method).toBe('POST');
    expect(JSON.parse(String(sent?.body))).toEqual({ chatRequestId: request.requestId, confirmedScope: 'whole-room' });
    expect(container.textContent).toContain('layout request is unavailable');
  });

  it.each(['production build', 'gate off', 'wrong design', 'wrong message', 'incomplete turn', 'unresolved scope'] as const)('exposes no authorization for %s', async (caseName) => {
    vi.stubEnv('DEV', caseName !== 'production build'); vi.stubEnv('VITE_DESIGN_ALTERNATIVES_DEV', caseName === 'gate off' ? 'off' : 'on');
    await mountWithEditor();
    await typeDraft('Rearrange the room.'); await clickLabel('Send');
    if (caseName === 'unresolved scope') await emit('delta', { text: 'Which items should stay in place?' });
    else await emit('layout_alternatives_request', caseName === 'wrong design' ? { ...request, designId: request.requestId } : request);
    if (caseName === 'incomplete turn') await emit('error', { code: 'CHAT_FAILED' }, true);
    else await emit('done', { messageId: caseName === 'wrong message' ? designId : request.requestId }, true);
    expect(container.querySelector('[data-testid="alt-panel"]')).toBeNull();
    expect(alternativeCalls()).toHaveLength(0);
  });

  it('restores an owned history card without authorizing generation', async () => {
    vi.stubEnv('DEV', true); vi.stubEnv('VITE_DESIGN_ALTERNATIVES_DEV', 'on');
    writeChatResume('u1', designId, { conversationId: 'c1' });
    const previousFetch = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => String(url).endsWith('/conversations/c1')
      ? json({ messages: [
        { id: request.requestId, role: 'assistant', text: 'Confirm the scope.', products: [], layoutAlternativesRequest: request },
        { id: designId, role: 'assistant', text: 'An unrelated answer.', products: [], layoutAlternativesRequest: request },
      ] })
      : previousFetch(url, init));
    await mountWithEditor();
    expect(container.querySelectorAll('[data-testid="alt-chat-confirm"]')).toHaveLength(1);
    expect(alternativeCalls()).toHaveLength(0);
  });
});

describe('Assistant', () => {
  it('sends the full visible suggestion unchanged, as before AP-01a', async () => {
    await mount();
    const suggestion = buttons('Find comfortable sofas')[0]!;
    // click() matches a substring; f5d0df46 already sent this full localized prompt.
    expect(suggestion.textContent).toBe('Find comfortable sofas for a small living room.');
    await act(async () => suggestion.click());
    expect(postedText()).toBe(suggestion.textContent);
    await emit('done', { messageId: 'a1' }, true);
  });
  it('preserves a manually typed shorter message verbatim when sending and retrying', async () => {
    await mount(); await typeDraft('Find comfortable sofas'); await clickLabel('Send');
    expect(postedText()).toBe('Find comfortable sofas');
    await emit('error', { code: 'CHAT_FAILED' }, true); await click('Try again');
    expect(postedText(1)).toBe('Find comfortable sofas');
    await emit('done', { messageId: 'a2' }, true);
  });
  it('keeps the composer usable while busy, suppresses Enter and preserves the next draft', async () => {
    await mount();
    await click('Find comfortable sofas');
    const textarea = container.querySelector('textarea')!;
    expect(textarea.disabled).toBe(false);
    await typeDraft('My next draft');
    let enter!: KeyboardEvent;
    await act(async () => { enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); textarea.dispatchEvent(enter); });
    expect(enter.defaultPrevented).toBe(true);
    expect(messagePosts()).toHaveLength(1);
    expect(textarea.value).toBe('My next draft');
    expect(container.querySelector('button[aria-label="Send"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Stop"]')).not.toBeNull();
    expect(container.querySelector<HTMLSelectElement>('#assistant-mode')!.disabled).toBe(true);
    expect(container.querySelector('[role="log"]')?.getAttribute('aria-busy')).toBe('true');
    await emit('done', { messageId: 'a1' }, true);
    expect(textarea.value).toBe('My next draft');
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.disabled).toBe(false);
  });
  it('does not steal focus from a grounded link when streaming finishes', async () => {
    await mount(); await click('Find comfortable sofas');
    await emit('products', { items: [product] });
    await emit('delta', { text: '[chair](/p/oak-chair)' });
    const link = container.querySelector<HTMLAnchorElement>('[data-testid="assistant-text-bubble"] a[href="/p/oak-chair"]')!;
    expect(link).not.toBeNull(); link.focus();
    await emit('done', { messageId: 'a1' }, true);
    expect(document.activeElement).toBe(link);
  });
  it('lets the phone mode picker shrink without stretching its desktop content wrapper', async () => {
    await mount();
    const select = container.querySelector<HTMLSelectElement>('#assistant-mode')!;
    expect(select.classList.contains('min-w-0')).toBe(true); expect(select.classList.contains('truncate')).toBe(true);
    expect(select.classList.contains('w-full')).toBe(true); expect(select.classList.contains('h-9')).toBe(true);
    expect(select.classList.contains('max-sm:h-11')).toBe(true);
    const relative = select.parentElement!;
    expect(relative.classList.contains('min-w-0')).toBe(true); expect(relative.classList.contains('max-w-full')).toBe(true);
    expect(relative.classList.contains('flex-1')).toBe(false); expect(relative.classList.contains('grow')).toBe(false);
    const wrapper = relative.parentElement!;
    expect(wrapper.classList.contains('min-w-0')).toBe(true); expect(wrapper.classList.contains('flex-1')).toBe(true);
    expect(wrapper.parentElement!.classList.contains('min-w-0')).toBe(true);
  });
  it('hides completed progress chips and clears every chip when the reply ends', async () => {
    await mount(); await click('Find comfortable sofas');
    await emit('tool', { name: 'search_products', status: 'started' });
    expect(container.textContent).toContain('Searching the catalogue');
    await emit('tool', { name: 'search_products', status: 'done' });
    expect(container.textContent).not.toContain('Searching the catalogue');
    await emit('delta', { text: 'Finished answer' });
    await emit('done', { messageId: 'a1' }, true);
    expect(container.querySelector('[role="log"] [role="status"]')).toBeNull();
  });
  it('keeps a failed tool No result chip only until the turn ends', async () => {
    await mount(); await click('Find comfortable sofas');
    await emit('tool', { name: 'search_products', status: 'started' });
    await emit('tool', { name: 'search_products', status: 'error' });
    expect([...container.querySelectorAll('[role="status"]')].some((chip) => chip.textContent?.includes('No result'))).toBe(true);
    await emit('done', { messageId: 'a1' }, true);
    expect(container.textContent).not.toContain('No result');
    expect(container.querySelector('[role="log"] [role="status"]')).toBeNull();
  });
  it('stops only the current turn, clears progress and retries its text using the current mode without losing a draft', async () => {
    await mount(); await click('Find comfortable sofas');
    const originalSignal = requestSignal;
    await emit('tool', { name: 'search_products', status: 'started' });
    await emit('delta', { text: 'A partial stopped answer' });
    await clickLabel('Stop');
    expect(originalSignal?.aborted).toBe(true);
    expect(container.querySelector('[role="log"] .skeleton-shimmer')).toBeNull();
    expect(container.querySelector('[data-testid="assistant-text-bubble"]')?.textContent).toContain('A partial stopped answer');
    expect(container.textContent).toContain('Stopped'); expect(buttons('Try again')).toHaveLength(1);
    expect(container.textContent).not.toContain('Send a new message to continue');
    expect(document.activeElement).toBe(container.querySelector('textarea'));
    const stoppedLine = buttons('Try again')[0]!.parentElement!;
    expect(stoppedLine.tagName).toBe('P'); expect(stoppedLine.hasAttribute('role')).toBe(false);
    expect(buttons('Try again')[0]!.classList.contains('min-h-11')).toBe(true);
    await chooseMode('balanced'); await typeDraft('Keep this next draft');
    await click('Try again');
    expect(messagePosts()).toHaveLength(2);
    expect(JSON.parse(String(messagePosts()[1]![1]?.body))).toMatchObject({ text: postedText(), mode: 'balanced' });
    expect(container.querySelector('textarea')!.value).toBe('Keep this next draft');
    expect(container.querySelectorAll('[data-role="user"]')).toHaveLength(2);
    expect(container.textContent).toContain('A partial stopped answer');
    await emit('done', { messageId: 'a2' }, true);
  });
  it('does not send the draft typed while busy when Stop is clicked', async () => {
    await mount(); await click('Find comfortable sofas');
    await emit('delta', { text: 'A partial stopped answer' });
    await typeDraft('Typed while it was answering');
    await clickLabel('Stop');
    expect(messagePosts()).toHaveLength(1);
    expect(container.querySelector('textarea')!.value).toBe('Typed while it was answering');
    expect(container.querySelectorAll('[data-role="user"]')).toHaveLength(1);
    expect(container.textContent).toContain('Stopped');
  });
  it('uses the Turkish stopped and retry labels', async () => {
    await mount(<Assistant />, '/', 'tr');
    const suggestion = container.querySelector<HTMLButtonElement>('.ai-welcome button')!;
    await act(async () => suggestion.click());
    await emit('delta', { text: 'Kısmi yanıt' });
    await clickLabel('Durdur');
    expect(container.textContent).toContain('Durduruldu'); expect(buttons('Yeniden dene')).toHaveLength(1);
  });
  it('does not mark an earlier answer interrupted when stopped during a pending status refresh', async () => {
    await mount(); await click('Chairs');
    const implementation = fetcher.getMockImplementation()!;
    let finish!: (response: Response) => void;
    fetcher.mockImplementation((url, init) => String(url).endsWith('/status')
      ? new Promise<Response>((resolve) => { finish = resolve; }) : implementation(url, init));
    await typeDraft('New question'); await clickLabel('Send'); await clickLabel('Stop');
    expect(container.textContent).toContain('Previous answer');
    expect(container.textContent).not.toContain('Stopped'); expect(container.textContent).not.toContain('interrupted');
    expect(buttons('Try again')).toHaveLength(0); expect(messagePosts()).toHaveLength(0);
    await act(async () => finish(json(status)));
    expect(container.textContent).toContain('Previous answer'); expect(container.textContent).not.toContain('interrupted');
  });
  it('does not interrupt a terminal answer when Stop is clicked before the stream closes', async () => {
    await mount(); await click('Find comfortable sofas');
    await emit('delta', { text: 'Already complete answer' });
    await emit('done', { messageId: 'a1' }); // Deliberately leave the transport open.
    const signal = requestSignal;
    await clickLabel('Stop');
    expect(signal?.aborted).toBe(true);
    expect(container.querySelector('[data-testid="assistant-text-bubble"]')?.textContent).toBe('Already complete answer');
    expect(container.textContent).not.toContain('interrupted');
    expect(container.textContent).not.toContain('Stopped');
    expect(buttons('Try again')).toHaveLength(0);
  });
  it('releases the composer at done before the history refresh finishes', async () => {
    await mount(); await click('Find comfortable sofas');
    const implementation = fetcher.getMockImplementation()!;
    let finish!: (response: Response) => void;
    fetcher.mockImplementation((url, init) => String(url).includes('/conversations?page=')
      ? new Promise<Response>((resolve) => { finish = resolve; }) : implementation(url, init));
    await emit('delta', { text: 'Complete answer' });
    await emit('done', { messageId: 'a1' }, true);
    expect(finish).toBeTypeOf('function');
    expect(container.querySelector('button[aria-label="Send"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Stop"]')).toBeNull();
    await act(async () => finish(json({ items: [summary], page: 1, hasMore: false })));
    expect(container.textContent).not.toContain('interrupted');
  });
  it.each(['CHAT_FAILED', 'CHAT_TIMEOUT', 'CHAT_RATE_LIMITED', 'CHAT_BUSY'])('offers an explicit same-text retry for recoverable SSE %s', async (code) => {
    await mount(); await click('Find comfortable sofas');
    await emit('error', { code }, true);
    expect(buttons('Try again')).toHaveLength(1); expect(messagePosts()).toHaveLength(1);
    await click('Try again');
    expect(messagePosts()).toHaveLength(2);
    expect(JSON.parse(String(messagePosts()[1]![1]?.body))).toMatchObject({ text: postedText() });
    await emit('done', { messageId: 'a2' }, true);
  });
  it('offers an explicit retry when the spending fetch rejects with TypeError', async () => {
    const implementation = fetcher.getMockImplementation()!; let failed = false;
    fetcher.mockImplementation((url, init) => { if (String(url).endsWith('/messages') && !failed) { failed = true; return Promise.reject(new TypeError('Network lost')); } return implementation(url, init); });
    await mount(); await click('Find comfortable sofas');
    expect(buttons('Try again')).toHaveLength(1); expect(messagePosts()).toHaveLength(1);
    await click('Try again'); expect(messagePosts()).toHaveLength(2);
    expect(JSON.parse(String(messagePosts()[1]![1]?.body))).toMatchObject({ text: postedText() });
    await emit('done', { messageId: 'a2' }, true);
  });
  it.each(['CHAT_UPGRADE_REQUIRED', 'AI_RATE_LIMITED', 'AI_NOT_CONFIGURED', 'CHAT_DISABLED', 'TOKEN_INVALID', 'NOT_FOUND', 'IMAGE_INVALID'])('does not offer a retry for nonrecoverable SSE %s', async (code) => {
    await mount(); await click('Find comfortable sofas'); await emit('error', { code }, true);
    expect(buttons('Try again')).toHaveLength(0); expect(messagePosts()).toHaveLength(1);
  });
  it('keeps only New chat for CHAT_TOO_LONG', async () => {
    await mount(); await click('Find comfortable sofas'); await emit('error', { code: 'CHAT_TOO_LONG' }, true);
    const banner = container.querySelector('[role="alert"]')!;
    expect(banner.textContent).toContain('New chat'); expect(banner.textContent).not.toContain('Try again');
  });
  it('clears an old retry when an unrelated delete reports the same error without first clearing the banner', async () => {
    await mount(); await click('Find comfortable sofas');
    await emit('error', { code: 'CHAT_FAILED' }, true);
    expect(buttons('Try again')).toHaveLength(1);
    const implementation = fetcher.getMockImplementation()!;
    fetcher.mockImplementation((url, init) => init?.method === 'DELETE'
      ? Promise.resolve(new Response(JSON.stringify({ code: 'CHAT_FAILED' }), { status: 500 })) : implementation(url, init));
    // c1 is a different conversation from the failed turn's c2; no mode/error reset in between.
    await click('Delete');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('The answer could not be completed');
    expect(buttons('Try again')).toHaveLength(0);
    expect(messagePosts()).toHaveLength(1);
  });
  it('clears a failed-turn retry before an unrelated conversation deletion error', async () => {
    await mount(); await click('Find comfortable sofas'); await emit('error', { code: 'CHAT_FAILED' }, true);
    expect(buttons('Try again')).toHaveLength(1); await chooseMode('balanced');
    expect(buttons('Try again')).toHaveLength(0);
    const implementation = fetcher.getMockImplementation()!;
    fetcher.mockImplementation((url, init) => init?.method === 'DELETE'
      ? Promise.resolve(new Response(JSON.stringify({ code: 'CHAT_FAILED' }), { status: 500 })) : implementation(url, init));
    await click('Delete');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('The answer could not be completed');
    expect(buttons('Try again')).toHaveLength(0); expect(messagePosts()).toHaveLength(1);
  });

  it('restores the open conversation on remount without sending a message', async () => {
    await mount(<Assistant designId="design-a" />);
    await click('Chairs');
    expect(readChatResume('u1', 'design-a').conversationId).toBe('c1');
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(<Assistant designId="design-a" />);
    expect(container.textContent).toContain('Previous answer');
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
  it('isolates saved conversations by user and design, including the general assistant', async () => {
    writeChatResume('u1', 'design-a', { conversationId: 'c1' });
    writeChatResume('other-user', undefined, { conversationId: 'c1' });
    await mount(<Assistant designId="design-b" />);
    expect(container.textContent).not.toContain('Previous answer');
    expect(readChatResume('u1').conversationId).toBeNull();
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/conversations/c1'))).toBe(false);
  });
  it('clears the navigation pointer when starting a new chat', async () => {
    writeChatResume('u1', undefined, { conversationId: 'c1' });
    await mount();
    await click('New chat');
    expect(readChatResume('u1').conversationId).toBeNull();
    expect(container.textContent).not.toContain('Previous answer');
  });
  it('does not restore a conversation for a different signed-in user', async () => {
    writeChatResume('u1', undefined, { conversationId: 'c1' });
    await mount();
    expect(container.textContent).toContain('Previous answer');
    await act(async () => useAuthStore.setState({ principal: { id: 'u2', email: 'other@example.test', role: 'END_USER' } }));
    expect(container.textContent).not.toContain('Previous answer');
    expect(readChatResume('u2').conversationId).toBeNull();
  });
  it('does not reopen a late restore after New chat was clicked', async () => {
    writeChatResume('u1', undefined, { conversationId: 'c1' });
    const original = fetcher.getMockImplementation()!;
    let finish!: (response: Response) => void;
    fetcher.mockImplementation((url, init) => String(url).endsWith('/conversations/c1')
      ? new Promise<Response>((resolve) => { finish = resolve; })
      : original(url, init));
    await mount();
    await click('New chat');
    await act(async () => finish(json({ messages: [{ id: 'late', role: 'assistant', text: 'Late answer', products: [] }] })));
    expect(container.textContent).not.toContain('Late answer');
    expect(readChatResume('u1').conversationId).toBeNull();
  });
  it('quietly forgets a conversation that has been deleted', async () => {
    writeChatResume('u1', undefined, { conversationId: 'deleted' });
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation((url, init) => String(url).endsWith('/conversations/deleted')
      ? Promise.resolve(new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 }))
      : original(url, init));
    await mount();
    expect(readChatResume('u1').conversationId).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('textarea')).not.toBeNull();
  });
  it('streams text, tool chips, grounded cards, notices and usage with one authenticated spending POST', async () => {
    await mount();
    await click('Find comfortable sofas');
    expect(document.body.textContent).toContain('preparing an answer');
    // While waiting there is no copper bubble: only the "preparing an answer" row shimmers.
    expect(container.querySelector('[data-testid="assistant-text-bubble"]')).toBeNull();
    expect(container.querySelector('[role="status"] .skeleton-shimmer')).not.toBeNull();
    await emit('delta', { text: 'Here are some sofas.' });
    const bubble = container.querySelector('[data-testid="assistant-text-bubble"]')!;
    expect(bubble.className).toContain('bg-ai-bubble');
    expect(bubble.className).toContain('text-ai-bubble-ink');
    expect(bubble.className).toContain('rounded-bl-md');
    expect(bubble.className).toContain('max-w-[90%]');
    expect(bubble.querySelector('.skeleton-shimmer')).toBeNull();
    expect(bubble.closest('article')?.className).toContain('chat-reply-in');
    expect(bubble.previousElementSibling?.textContent).toContain('Renoda AI');
    await emit('tool', { name: 'search_products', status: 'started' });
    expect(document.body.textContent).toContain('Searching the catalogue');
    await emit('tier', { tier: 'balanced', model: 'claude-sonnet-5-5' });
    await emit('delta', { text: 'A **great** [chair](/p/oak-chair)' });
    expect(container.querySelector('strong')?.textContent).toBe('great');
    await emit('products', { items: [product] });
    expect(container.querySelector('[data-favorite="p1"]')).not.toBeNull();
    expect(bubble.querySelector('[data-favorite="p1"]')).toBeNull();
    expect(bubble.textContent).toContain('great');
    expect(bubble.querySelector('.skeleton-shimmer')).toBeNull();
    expect(bubble.textContent).not.toContain('Searching the catalogue');
    expect(container.querySelector('a[href="/p/oak-chair"]')).not.toBeNull();
    await emit('tool', { name: 'search_products', status: 'done' });
    expect(container.textContent).not.toContain('Searching the catalogue');
    await emit('notice', { code: 'max_tokens' });
    await emit('usage', { creditsLeft: 19, creditsUsed: 1, dailyLeft: 29 });
    await emit('done', { messageId: 'a1' }, true);
    expect(container.querySelectorAll('[role="status"]').length).toBe(1); // Only the max_tokens notice remains.
    expect(container.querySelectorAll('[role="status"] .skeleton-shimmer')).toHaveLength(0);
    expect(container.textContent).not.toContain('Searching the catalogue');
    expect(document.body.textContent).toContain('19 credits');
    expect(document.body.textContent).toContain('I shortened');
    expect(bubble.textContent).not.toContain('I shortened');
    const calls = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'));
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toMatchObject({
      method: 'POST',
      credentials: 'include',
      headers: { Authorization: 'Bearer test-token' },
    });
  });
  it('removes the empty reply bubble when the stream fails before any answer arrives', async () => {
    await mount();
    await click('Find comfortable sofas');
    expect(container.querySelector('[data-testid="assistant-text-bubble"]')).toBeNull();
    await emit('tier', { tier: 'balanced' });
    await emit('error', { code: 'CHAT_FAILED' }, true);
    expect(container.textContent).toContain('The answer could not be completed');
    expect(container.querySelector('[data-testid="assistant-text-bubble"]')).toBeNull();
    expect(container.querySelector('[data-role="user"]')).not.toBeNull();
  });
  it('keeps partial answer text in its bubble when a later stream failure occurs', async () => {
    await mount();
    await click('Find comfortable sofas');
    await emit('delta', { text: 'A partial answer' });
    await emit('error', { code: 'CHAT_FAILED' }, true);
    expect(container.querySelector('[data-testid="assistant-text-bubble"]')?.textContent).toContain('A partial answer');
    expect(container.textContent).toContain('The answer could not be completed');
  });

  it('clears provisional text on refusal and shows the canonical answer', async () => {
    await mount();
    await click('Find comfortable sofas');
    await emit('delta', { text: 'Discard this provisional answer' });
    await emit('notice', { code: 'reset_text' });
    await emit('notice', { code: 'refusal' });
    await emit('delta', { text: 'Canonical refusal' });
    await emit('done', { messageId: 'a2' }, true);
    expect(document.body.textContent).not.toContain('Discard this');
    expect(document.body.textContent).toContain('Canonical refusal');
  });
  it('offers an upgrade for a locked mode without spending, and switches to Fast explicitly', async () => {
    await mount();
    const strong = container.querySelector<HTMLOptionElement>('option[value="strong"]');
    expect(strong?.disabled).toBe(false);
    expect(strong?.textContent).toContain('Upgrade plan');
    await chooseMode('strong');
    expect(container.querySelector('a[href="/plans"]')).not.toBeNull();
    expect(document.body.textContent).toContain('Requested mode: Strong');
    await click('Find comfortable sofas');
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'))).toHaveLength(0);
    await click('Continue with Fast');
    expect(container.querySelector<HTMLSelectElement>('select')?.value).toBe('fast');
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'))).toHaveLength(0);
    await click('Find comfortable sofas');
    const spending = fetcher.mock.calls.find(([url]) => String(url).endsWith('/messages'))!;
    expect(JSON.parse(String(spending[1]?.body))).toMatchObject({ mode: 'fast' });
    await emit('done', { messageId: 'a1' }, true);
  });
  it('allows Strong on Plus and sends the explicit mode, with delegate progress', async () => {
    const implementation = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) =>
      String(url).endsWith('/status')
        ? json({
            ...status,
            currentPlan: { id: 'plus', code: 'user_plus_monthly', name: 'Plus' },
            tiers: ['fast', 'balanced', 'strong'],
          })
        : implementation(url, init),
    );
    await mount();
    expect(
      container.querySelector<HTMLOptionElement>('option[value="strong"]')?.textContent,
    ).toContain('Plus');
    await chooseMode('strong');
    expect(container.querySelector('a[href="/plans"]')).toBeNull();
    await click('Find comfortable sofas');
    const spending = fetcher.mock.calls.find(([url]) => String(url).endsWith('/messages'))!;
    expect(JSON.parse(String(spending[1]?.body))).toMatchObject({ mode: 'strong' });
    await emit('tool', { name: 'delegate', status: 'started' });
    expect(document.body.textContent).toContain('Shortlisting products');
    await emit('done', { messageId: 'a1' }, true);
  });
  it('keeps the draft and skips charging if a refreshed plan has lost the selected mode', async () => {
    const implementation = fetcher.getMockImplementation()!;
    let changed = false;
    fetcher.mockImplementation(async (url, init) =>
      String(url).endsWith('/status') && changed
        ? json({ ...status, modes: ['auto', 'fast'] })
        : implementation(url, init),
    );
    await mount();
    await chooseMode('balanced');
    await typeDraft('Keep this request');
    changed = true;
    await clickLabel('Send');
    expect(messagePosts()).toHaveLength(0);
    expect(container.querySelector('textarea')?.value).toBe('Keep this request');
    expect(container.querySelector('select')?.value).toBe('auto');
    expect(container.textContent).toContain('Requested mode: Balanced');
  });

  it('shows the API cost and makes modes excluded from chat unavailable', async () => {
    planCatalogue = {
      defaultMode: 'auto',
      creditCosts: { chat_message: { auto: 2, fast: 1, balanced: 3 } },
      jobModes: { chat_message: ['auto', 'fast'] },
    };
    await mount();
    expect(container.textContent).toContain('2 credits per message');
    const unavailable = container.querySelector<HTMLOptionElement>('option[value="balanced"]');
    expect(unavailable?.disabled).toBe(true);
    expect(unavailable?.textContent).toContain('Unavailable');
  });
  it('shows validated SSE plan and required-mode details rather than stale plan status', async () => {
    await mount();
    await click('Find comfortable sofas');
    await emit(
      'error',
      {
        code: 'CHAT_UPGRADE_REQUIRED',
        currentPlan: { id: 'server-plan', code: 'limited', name: 'Server Plan' },
        requiredTier: 'strong',
      },
      true,
    );
    expect(document.body.textContent).toContain('Your current plan: Server Plan');
    expect(document.body.textContent).toContain('Requested mode: Strong');
    expect(buttons('Continue with Fast')).toHaveLength(0);
  });
  it.each([
    { currentPlan: { id: 'p', code: 'x', name: { html: 'bad' } }, requiredTier: 'strong' },
    { currentPlan: { id: 'p', code: 'x', name: 'Unvalidated Plan' }, requiredTier: 'bogus' },
  ])('ignores malformed SSE upgrade details: %j', async (details) => {
    await mount();
    await click('Find comfortable sofas');
    await emit('error', { code: 'CHAT_UPGRADE_REQUIRED', ...details }, true);
    expect(document.body.textContent).toContain('Your current plan: Free');
    expect(document.body.textContent).not.toContain('Requested mode:');
    expect(document.body.textContent).not.toContain('Unvalidated Plan');
  });
  it('S6: CHAT_TURN_LIMIT says the answer got too long, with no plans upsell and no retry', async () => {
    await mount();
    await click('Find comfortable sofas');
    await emit('error', { code: 'CHAT_TURN_LIMIT' }, true);
    expect(document.body.textContent).toContain('The answer was cut because it got too long');
    expect(container.querySelector('a[href="/plans"]')).toBeNull();
    expect(buttons('Try again')).toHaveLength(0);
  });
  it('S6: MODE_NOT_IN_PLAN is the same upgrade card with the requested mode', async () => {
    await mount();
    await click('Find comfortable sofas');
    await emit('error', { code: 'MODE_NOT_IN_PLAN', currentPlan: { id: 'server-plan', code: 'user_free', name: 'Server Plan' }, requiredTier: 'balanced' }, true);
    expect(document.body.textContent).toContain('Your current plan: Server Plan');
    expect(document.body.textContent).toContain('Requested mode: Balanced');
    expect(container.querySelector('a[href="/plans"]')).not.toBeNull();
    expect(buttons('Try again')).toHaveLength(0);
  });
  it('S6: CREDITS_EXHAUSTED with the plan and the needed/total figures still renders the upgrade card', async () => {
    await mount();
    await click('Find comfortable sofas');
    await emit('error', { code: 'CREDITS_EXHAUSTED', currentPlan: { id: 'server-plan', code: 'user_free', name: 'Server Plan' }, needed: 2, total: 1 }, true);
    expect(document.body.textContent).toContain('Your current plan: Server Plan');
    expect(container.querySelector('a[href="/plans"]')).not.toBeNull();
    expect(buttons('Continue with Fast')).toHaveLength(0);
  });
  it('does not offer Fast after the server reports exhausted credits, even with stale status', async () => {
    await mount();
    await click('Find comfortable sofas');
    await emit('error', { code: 'CREDITS_EXHAUSTED' }, true);
    expect(container.querySelector('a[href="/plans"]')).not.toBeNull();
    expect(buttons('Continue with Fast')).toHaveLength(0);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'))).toHaveLength(1);
    expect(buttons('Try again')).toHaveLength(0);
  });
  it.each([{ creditsLeft: 0 }, { dailyLeft: 0 }, { tiers: ['balanced'] }])(
    'does not offer Fast without entitlement or remaining allowance: %j',
    async (limits) => {
      const implementation = fetcher.getMockImplementation()!;
      fetcher.mockImplementation(async (url, init) =>
        String(url).endsWith('/status')
          ? json({ ...status, ...limits })
          : implementation(url, init),
      );
      await mount();
      await chooseMode('strong');
      expect(container.querySelector('a[href="/plans"]')).not.toBeNull();
      expect(buttons('Continue with Fast')).toHaveLength(0);
    },
  );
  it('loads and deletes conversations and aborts a stream on identity changes', async () => {
    await mount();
    await click('Chairs');
    expect(document.body.textContent).toContain('Previous answer');
    expect(buttons('Delete')[0]!.className).toContain('size-11');
    expect(container.querySelector('[data-testid="assistant-text-bubble"]')?.className).toContain('font-medium');
    await click('Delete');
    expect(readChatResume('u1').conversationId).toBeNull();
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true);
    await click('Find comfortable sofas');
    expect(readChatResume('u1').conversationId).toBe('c2');
    await emit('delta', { text: 'Private answer' });
    await act(async () => useAuthStore.setState({ accessToken: null, principal: null }));
    expect(requestSignal?.aborted).toBe(true);
    expect(document.body.textContent).not.toContain('Private answer');
    expect(document.body.textContent).toContain('Sign in to chat');
  });
  it('does not retry a failed spending POST and reports a typed error', async () => {
    const implementation = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) =>
      String(url).endsWith('/messages')
        ? new Response(JSON.stringify({ code: 'AI_BUDGET_EXCEEDED' }), { status: 429 })
        : implementation(url, init),
    );
    await mount();
    await click('Find comfortable sofas');
    expect(document.body.textContent).toContain('usage limit');
    expect(buttons('Try again')).toHaveLength(0);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'))).toHaveLength(1);
  });
  it('clears private history when a spending POST revokes the session after status succeeds', async () => {
    const implementation = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) =>
      String(url).endsWith('/messages')
        ? new Response(JSON.stringify({ code: 'ACCOUNT_SUSPENDED' }), { status: 403 })
        : implementation(url, init),
    );
    await mount();
    expect(document.body.textContent).toContain('Chairs');
    await click('Find comfortable sofas');
    expect(useAuthStore.getState().principal).toBeNull();
    expect(document.body.textContent).not.toContain('Chairs');
    expect(document.body.textContent).toContain('Sign in to chat');
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'))).toHaveLength(1);
  });
  it('uses anonymous fast-only requests without persistent history', async () => {
    useAuthStore.setState({ accessToken: null, principal: null });
    const implementation = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) =>
      String(url).endsWith('/config')
        ? json({ enabled: true, anonymousEnabled: true })
        : implementation(url, init),
    );
    await mount();
    await click('Find comfortable sofas');
    await emit('delta', { text: 'Guest answer' });
    await emit('done', { messageId: null }, true);
    const call = fetcher.mock.calls.find(([url]) => String(url).endsWith('/anonymous/messages'))!;
    expect(JSON.parse(String(call[1]?.body))).toMatchObject({ mode: 'fast', history: [] });
    expect(call[1]?.headers).not.toHaveProperty('Authorization');
    expect(container.querySelector('details')).toBeNull();
    expect(localStorage.getItem('assistant')).toBeNull();
  });
  describe('R-091 request key', () => {
    const posted = (index: number): { requestKey?: string } => JSON.parse(String(messagePosts()[index]![1]?.body));
    const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/);
    it('reuses the key on every error retry and takes a new one for a new message', async () => {
      await mount(); await click('Find comfortable sofas');
      expect(posted(0).requestKey).toEqual(uuid);
      await emit('error', { code: 'CHAT_FAILED' }, true); await click('Try again');
      await emit('error', { code: 'CHAT_BUSY' }, true); await click('Try again');
      expect([posted(1).requestKey, posted(2).requestKey]).toEqual([posted(0).requestKey, posted(0).requestKey]);
      await emit('done', { messageId: 'a1' }, true);
      await typeDraft(postedText()); await clickLabel('Send');
      expect(posted(3).requestKey).toEqual(uuid); expect(posted(3).requestKey).not.toBe(posted(0).requestKey);
      await emit('done', { messageId: 'a2' }, true);
    });
    it('keeps the key when the connection drops', async () => {
      const implementation = fetcher.getMockImplementation()!; let failed = false;
      fetcher.mockImplementation((url, init) => { if (String(url).endsWith('/messages') && !failed) { failed = true; return Promise.reject(new TypeError('Network lost')); } return implementation(url, init); });
      await mount(); await click('Find comfortable sofas'); await click('Try again');
      expect(posted(1).requestKey).toBe(posted(0).requestKey);
      await emit('done', { messageId: 'a1' }, true);
    });
    it('takes a new key when the retry goes out in another mode', async () => {
      await mount(); await click('Find comfortable sofas');
      planCatalogue = { defaultMode: 'fast', creditCosts: {} as never, jobModes: { chat_message: ['auto', 'fast', 'balanced'] } as never };
      await emit('error', { code: 'CHAT_FAILED' }, true); await click('Try again');
      expect(posted(1)).not.toMatchObject({ mode: (posted(0) as { mode?: string }).mode });
      expect(posted(1).requestKey).toEqual(uuid); expect(posted(1).requestKey).not.toBe(posted(0).requestKey);
      await emit('done', { messageId: 'a1' }, true);
    });
    it('takes a new key for a resend after Stop', async () => {
      await mount(); await click('Find comfortable sofas');
      await emit('delta', { text: 'Partial' }); await clickLabel('Stop'); await click('Try again');
      expect(posted(1).requestKey).toEqual(uuid); expect(posted(1).requestKey).not.toBe(posted(0).requestKey);
      await emit('done', { messageId: 'a1' }, true);
    });
    it('explains a key conflict and offers no retry', async () => {
      await mount(); await click('Find comfortable sofas'); await emit('error', { code: 'AI_IDEMPOTENCY_CONFLICT' }, true);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('Send it as a new message');
      expect(buttons('Try again')).toHaveLength(0);
    });
  });
  it('retries an anonymous stopped turn with the original posted text and fast mode', async () => {
    useAuthStore.setState({ accessToken: null, principal: null });
    const implementation = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => String(url).endsWith('/config')
      ? json({ enabled: true, anonymousEnabled: true }) : implementation(url, init));
    await mount(); await click('Find comfortable sofas');
    const originalText = postedText();
    await emit('delta', { text: 'Guest answer' });
    await clickLabel('Stop');
    expect(requestSignal?.aborted).toBe(true); expect(container.textContent).toContain('Stopped');
    await click('Try again');
    const guestCalls = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/anonymous/messages'));
    expect(guestCalls).toHaveLength(2);
    for (const [, init] of guestCalls) expect(JSON.parse(String(init?.body))).not.toHaveProperty('requestKey');
    expect(JSON.parse(String(guestCalls[1]![1]?.body))).toMatchObject({ text: originalText, mode: 'fast', history: [{ role: 'user', text: originalText }, { role: 'assistant', text: 'Guest answer' }] });
    await emit('done', { messageId: null }, true);
  });
  describe('floating dialog motion', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it('traps dialog focus and handles Escape', async () => {
    const onClose = vi.fn();
    await mount(<AssistantDialog onClose={onClose} />);
    const dialog = document.querySelector('dialog')!;
    // The panel itself takes initial focus (no focus ring on a control); Tab from it reaches the first control.
    expect(document.activeElement).toBe(dialog);
    await act(async () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })));
    expect(document.activeElement).toBe(dialog.querySelector('a[href="/assistant"]'));
    expect(dialog.querySelectorAll('header')).toHaveLength(1);
    expect(dialog.querySelector('h1#assistant-heading')?.textContent).toBe('Renoda AI');
    expect(dialog.querySelector('.ai-panel-shell')).not.toBeNull();
    const first = dialog.querySelector<HTMLElement>('a[href="/assistant"]')!;
    first.focus();
    await act(async () =>
      first.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
      ),
    );
    // Shift+Tab on the first control wraps to the last enabled one (the mode picker while the send button is disabled).
    const focusable = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]),a[href],select:not([disabled]),textarea:not([disabled]),summary,[tabindex="0"]',
      ),
    ];
    expect(document.activeElement).toBe(focusable.at(-1));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Type with your voice');
    await act(async () =>
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(dialog.dataset.state).toBe('closing');
    expect(dialog.hasAttribute('inert')).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(400));
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('aborts and restores launcher focus when a streaming panel closes', async () => {
    await mount(<FloatingAssistant />, '/p/oak-chair');
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    await act(async () => trigger.click());
    await click('Find comfortable sofas');
    await emit('delta', { text: 'Partial answer' });
    const close = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Close Renoda AI"]',
    )!;
    await act(async () => close.click());
    const dialog = document.querySelector('dialog')!;
    expect(dialog.dataset.state).toBe('closing'); expect(dialog.hasAttribute('inert')).toBe(true);
    expect(requestSignal?.aborted).toBe(false);
    await act(async () => vi.advanceTimersByTime(399));
    expect(document.querySelector('dialog')).toBe(dialog); expect(requestSignal?.aborted).toBe(false);
    await act(async () => vi.advanceTimersByTime(1));
    expect(requestSignal?.aborted).toBe(true);
    expect(document.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('sets the opening origin from the launcher centre relative to the mounted dialog', async () => {
    vi.spyOn(HTMLDialogElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20, width: 440, height: 700 } as DOMRect);
    await mount(<FloatingAssistant />, '/p/oak-chair');
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ left: 280, top: 600, width: 48, height: 48 } as DOMRect);
    await act(async () => trigger.click());
    const dialog = document.querySelector('dialog')!;
    expect(dialog.style.getPropertyValue('--ai-origin')).toBe('294px 604px');
    expect(dialog.classList.contains('ai-dialog')).toBe(true);
    expect(dialog.classList.contains('motion-safe:animate-toast-in')).toBe(false);
  });
  it('leaves an omitted origin to the CSS bottom-right fallback', async () => {
    await mount(<AssistantDialog onClose={vi.fn()} />);
    const dialog = document.querySelector('dialog')!;
    expect(dialog.style.getPropertyValue('--ai-origin')).toBe('');
    expect(dialog.classList.contains('ai-dialog')).toBe(true);
  });
  it('finishes on a plain dialog animationend, ignoring child and backdrop animation events', async () => {
    await mount(<FloatingAssistant />, '/p/oak-chair');
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    await act(async () => trigger.click());
    await click('Find comfortable sofas'); await emit('delta', { text: 'Partial reply' });
    const dialog = document.querySelector('dialog')!;
    await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Close Renoda AI"]')!.click());
    await act(async () => dialog.querySelector('h1')!.dispatchEvent(new Event('animationend', { bubbles: true })));
    expect(document.querySelector('dialog')).toBe(dialog); expect(requestSignal?.aborted).toBe(false);
    const backdropEnd = new Event('animationend', { bubbles: true });
    Object.defineProperty(backdropEnd, 'pseudoElement', { value: '::backdrop' });
    await act(async () => dialog.dispatchEvent(backdropEnd));
    expect(document.querySelector('dialog')).toBe(dialog); expect(requestSignal?.aborted).toBe(false);
    await act(async () => dialog.dispatchEvent(new Event('animationend', { bubbles: true })));
    expect(document.querySelector('dialog')).toBeNull(); expect(requestSignal?.aborted).toBe(true);
    expect(document.activeElement).toBe(trigger);
    await act(async () => vi.advanceTimersByTime(400));
    expect(document.activeElement).toBe(trigger);
  });
  it('calls onClose once for Escape, native cancel, repeated close clicks, animation and fallback together', async () => {
    const onClose = vi.fn(); await mount(<AssistantDialog onClose={onClose} />);
    const dialog = document.querySelector('dialog')!;
    const cancel = new Event('cancel', { cancelable: true, bubbles: true });
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      dialog.dispatchEvent(cancel);
      const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close Renoda AI"]')!;
      close.click(); close.click();
    });
    expect(cancel.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled(); expect(dialog.hasAttribute('inert')).toBe(true);
    await act(async () => dialog.dispatchEvent(new Event('animationend', { bubbles: true })));
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTime(400));
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('handles a browser-native close immediately once and cancels an outstanding fallback', async () => {
    const onClose = vi.fn(); await mount(<AssistantDialog onClose={onClose} />);
    const dialog = document.querySelector('dialog')!;
    await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Close Renoda AI"]')!.click());
    await act(async () => {
      dialog.removeAttribute('open');
      dialog.dispatchEvent(new Event('close'));
      dialog.dispatchEvent(new Event('close'));
    });
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTime(400));
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('clears the exit timer when unmounted mid-close and does not later steal focus', async () => {
    const onClose = vi.fn(); await mount(<AssistantDialog onClose={onClose} />);
    const dialog = document.querySelector('dialog')!;
    await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Close Renoda AI"]')!.click());
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await act(async () => root.render(null));
    expect(vi.getTimerCount()).toBe(0);
    const elsewhere = document.createElement('button'); container.appendChild(elsewhere); elsewhere.focus();
    await act(async () => vi.advanceTimersByTime(400));
    expect(onClose).not.toHaveBeenCalled(); expect(document.activeElement).toBe(elsewhere);
  });
  it('resets closing guards after StrictMode cleanup and ignores its stale queued native close', async () => {
    const onClose = vi.fn(); await mount(<StrictMode><AssistantDialog onClose={onClose} /></StrictMode>);
    const dialog = document.querySelector('dialog')!;
    expect(dialog.open).toBe(true); expect(dialog.hasAttribute('inert')).toBe(false);
    expect(dialog.dataset.state).not.toBe('closing'); expect(onClose).not.toHaveBeenCalled();
    await act(async () => dialog.dispatchEvent(new Event('close'))); // Queued cleanup close arrives after replay reopened it.
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Close Renoda AI"]')!.click());
    expect(dialog.hasAttribute('inert')).toBe(true);
    await act(async () => vi.advanceTimersByTime(400));
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('never closes when the backdrop surface is clicked', async () => {
    const onClose = vi.fn(); await mount(<AssistantDialog onClose={onClose} />);
    const dialog = document.querySelector('dialog')!;
    await act(async () => dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 0, clientY: 0 })));
    await act(async () => vi.advanceTimersByTime(400));
    expect(onClose).not.toHaveBeenCalled(); expect(dialog.open).toBe(true);
    expect(dialog.hasAttribute('inert')).toBe(false); expect(dialog.dataset.state).not.toBe('closing');
  });
  });
  it.each(['/editor/design-1', '/rooms', '/assistant', '/vendor'])(
    'does not show a floating assistant on %s',
    async (path) => {
      await mount(<FloatingAssistant />, path);
      expect(container.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it('caps modes to the plan and shows the typed daily limit', async () => {
    const implementation = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) =>
      String(url).endsWith('/status')
        ? json({ ...status, tiers: ['fast'] })
        : implementation(url, init),
    );
    await mount();
    const balanced = container.querySelector<HTMLOptionElement>('option[value="balanced"]')!;
    expect(balanced.disabled).toBe(false);
    expect(balanced.textContent).toContain('Upgrade plan');
    await click('Find comfortable sofas');
    await emit('notice', { code: 'tier_capped' });
    await emit('error', { code: 'CHAT_DAILY_LIMIT' }, true);
    expect(document.body.textContent).toContain('daily message limit');
    expect(buttons('Try again')).toHaveLength(0);
    expect(document.body.textContent).toContain('best mode in your plan');
  });
  it('shows a store map with addresses and a stores-page link from a map event', async () => {
    await mount();
    await click('Find comfortable sofas');
    await emit('delta', { text: 'Ankara Bilkent mağazasında görebilirsin.' });
    await emit('map', {
      vendorName: 'Nova',
      vendorSlug: 'nova',
      locations: [
        {
          id: 'l1',
          name: 'Bilkent',
          address: 'Üniversiteler Mah.',
          city: 'Ankara',
          district: 'Çankaya',
          latitude: 39.87,
          longitude: 32.75,
        },
      ],
    });
    const map = container.querySelector('[data-testid="chat-store-map"]');
    expect(map?.textContent).toContain('Üniversiteler Mah.');
    expect(map?.querySelector('a[href="/map?vendor=nova"]')).not.toBeNull();
  });
  it('uses the branded user bubble while preserving its shape and send animation', async () => {
    await mount();
    await click('Find comfortable sofas');
    const article = container.querySelector('[data-role="user"]')!;
    const bubble = article.querySelector('div')!;
    expect(article.className).toContain('chat-send-in');
    expect(bubble.className).toContain('bg-emerald-600');
    expect(bubble.className).toContain('text-white');
    expect(bubble.className).toContain('rounded-br-md');
    expect(bubble.className).toContain('shadow-sm');
    await emit('done', { messageId: 'a1' }, true);
  });
  it('keeps user-bubble product links and list markers white, with default links unchanged', async () => {
    const text = '1. [chair](/p/oak-chair)\n- **Good**';
    await mount(<ChatText variant="user" products={[product]} text={text} />);
    expect(container.querySelector('a')?.className).toContain('text-white');
    expect(container.querySelector('a')?.className).toContain('decoration-white');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/p/oak-chair');
    expect(container.querySelector('ol')?.className).toContain('marker:text-white');
    expect(container.querySelector('ul')?.className).toContain('marker:text-white');
    await mount(<ChatText products={[product]} text={text} />);
    expect(container.querySelector('a')?.className).toContain('text-emerald-600');
  });

  it('continues the panel surface through the composer while retaining the full-page styling', async () => {
    await mount(<Assistant panel={{ active: true, view: 'chat', home: () => null, actions: null, onChat: () => undefined }} />);
    const composer = container.querySelector('form')!;
    expect(composer.className).toContain('bg-transparent');
    expect(composer.className).not.toContain('bg-white/85');
    expect(composer.className).not.toContain('border-t');
    expect(composer.className).not.toContain('backdrop-blur');
    expect(composer.className).not.toContain('ai-chat-surface');
    expect(composer.querySelector('.ai-composer')?.className).toContain('rounded-[28px]');
    expect(composer.querySelector('p.mt-2\\.5')?.className).toContain('text-ink-700');
    await mount(<Assistant />);
    expect(container.querySelector('form')?.className).toContain('bg-white/85');
    expect(container.querySelector('form')?.className).toContain('border-t');
    expect(container.querySelector('form p.mt-2\\.5')?.className).toContain('text-ink-500');
  });

  it('keeps assistant-bubble product links and list markers dark on the brand copper', async () => {
    await mount(<ChatText variant="assistant" products={[product]} text={'1. [chair](/p/oak-chair)\n- **Good**'} />);
    expect(container.querySelector('a')?.className).toContain('text-ai-bubble-ink');
    expect(container.querySelector('a')?.className).toContain('decoration-ai-bubble-ink');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/p/oak-chair');
    expect(container.querySelector('ol')?.className).toContain('marker:text-ai-bubble-ink');
    expect(container.querySelector('ul')?.className).toContain('marker:text-ai-bubble-ink');
  });

  it('renders numbered lists as an ordered list', async () => {
    await mount(<ChatText products={[]} text={'1. First\n2. Second\n- bullet'} />);
    expect(container.querySelectorAll('ol > li')).toHaveLength(2);
    expect(container.querySelectorAll('ul > li')).toHaveLength(1);
  });
  it('names the history and new-chat controls for screen readers on narrow screens', async () => {
    await mount();
    const summary = container.querySelector('summary')!;
    expect(summary.textContent).toContain('Chat history');
    expect(summary.querySelector('span')?.className).toContain('max-sm:sr-only');
    expect(buttons('New chat')[0]!.textContent).toContain('New chat');
  });
  it('collapses photo options behind a labelled toggle and withdraws consent when closed', async () => {
    await mount();
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Photo options"]')!;
    const panel = container.querySelector<HTMLElement>('#assistant-photo')!;
    expect(toggle.getAttribute('aria-controls')).toBe('assistant-photo');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.hidden).toBe(true);
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(container.querySelector('input[type="file"]')).not.toBeNull();
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });
  it('shows a lock icon on the mode picker only while a locked mode is selected', async () => {
    await mount();
    expect(container.querySelector('[data-testid="mode-lock"]')).toBeNull();
    await chooseMode('strong');
    expect(container.querySelector('[data-testid="mode-lock"]')).not.toBeNull();
    expect(container.querySelector('#assistant-mode')?.className).toContain('ai-chip--locked');
    await chooseMode('fast');
    expect(container.querySelector('[data-testid="mode-lock"]')).toBeNull();
  });
  it('renders markdown text safely and only links grounded products', async () => {
    await mount(
      <ChatText
        products={[product]}
        text={
          '<img src=x onerror=alert(1)>\n- **Good**\n[bad](javascript:alert) [external](https://evil.test) [chair](/p/oak-chair)'
        }
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(1);
    expect(container.querySelector('li strong')?.textContent).toBe('Good');
  });
});

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {JSON.stringify({ path: location.pathname, state: location.state })}
    </output>
  );
}
describe('design tools UI', () => {
  const designId = '019a1122-1234-7123-8123-123456789abc';
  const productId = '019a1122-1234-7123-8123-123456789abd';
  it('sends the open editor design and renders inert placement, fit and budget cards before confirmation', async () => {
    const confirmed = vi.fn();
    await mount(
      <>
        <Assistant designId={designId} onPlacementConfirmed={confirmed} />
        <LocationProbe />
      </>,
    );
    await click('Find comfortable sofas');
    const spending = fetcher.mock.calls.find(([url]) => String(url).endsWith('/messages'))!;
    expect(JSON.parse(spending[1]!.body as string)).toMatchObject({ designId });
    await emit('placement', { designId, products: [{ ...product, id: productId }] });
    await emit('fit', {
      designId,
      productId,
      fits: false,
      reasons: ['WALKWAY_TIGHT', 'ROUGH_CHECK_ONLY'],
    });
    await emit('budget', { budgetTry: 100, rows: [{ category: 'kanepe', shareTry: 100 }] });
    await emit('done', { messageId: 'a1' }, true);
    expect(document.body.textContent).toContain('Walkways may be tight');
    expect(container.querySelector('table')?.textContent).toContain('kanepe');
    expect(container.innerHTML).not.toMatch(/text-\[(11|15|15\.5)px\]/);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/propose'))).toBe(false);
    expect(confirmed).not.toHaveBeenCalled();
    await click('Place in design');
    expect(confirmed).toHaveBeenCalledOnce();
    const location = JSON.parse(container.querySelector('output')!.textContent!);
    expect(location).toEqual({
      path: `/editor/${designId}`,
      state: { chatPlacement: { kind: 'place', designId, productIds: [productId], userId: 'u1', cardId: expect.any(String) } },
    });
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/propose'))).toBe(false);
  });
  it('GENEL-29: a fit card without a tick says that the room outline leaves it open', async () => {
    await mount(<Assistant designId={designId} />);
    await click('Find comfortable sofas');
    await emit('fit', { designId, productId, fits: false, reasons: ['ROOM_SHAPE_UNCERTAIN', 'ROUGH_CHECK_ONLY'] });
    await emit('done', { messageId: 'a1' }, true);
    expect(container.textContent).toContain('Placement needs checking');
    expect(container.textContent).toContain('it is not certain that it fits');
    expect(container.textContent).not.toContain('The size check suggests it may fit');
  });
  it.each(['rearrange', 'replace'] as const)('renders an inert %s card and forwards its confirmed discriminated intent', async (kind) => {
    const confirmed = vi.fn();
    await mount(<><Assistant designId={designId} onPlacementConfirmed={confirmed} /><LocationProbe /></>);
    await click('Find comfortable sofas');
    const payload = kind === 'rearrange'
      ? { kind, designId, products: [], note: 'Keep windows clear' }
      : { kind, designId, itemId: 'old-item', itemName: 'Old sofa', product: { ...product, id: productId, name: 'New sofa', image: '/sofa.jpg' } };
    await emit('placement', payload); await emit('done', { messageId: 'a1' }, true);
    expect(confirmed).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/propose'))).toBe(false);
    if (kind === 'rearrange') expect(container.textContent).toContain('Keep windows clear');
    else expect(container.querySelector('img[src="/sofa.jpg"]')).not.toBeNull();
    await click(kind === 'rearrange' ? 'Arrange existing items' : 'Replace');
    expect(confirmed).toHaveBeenCalledOnce();
    const location = JSON.parse(container.querySelector('output')!.textContent!);
    expect(location.state.chatPlacement).toEqual({ designId, userId: 'u1', ...(kind === 'rearrange'
      ? { kind, note: 'Keep windows clear', cardId: expect.any(String) } : { kind, itemId: 'old-item', productId }) });
  });
  it('opens the single editor AI entry and reuses the assistant with its design context', async () => {
    const { ToolRail } = await import('../editor/chrome/ToolRail');
    const { useEditorStore } = await import('../editor/editor.store');
    useEditorStore.setState({ designId, room: null, scene: null });
    function EditorAssistantFixture() {
      const sheet = useEditorStore((state) => state.sheet);
      return <><ToolRail />{sheet === 'ai' && <Assistant designId={designId} />}</>;
    }
    useEditorStore.setState({ sheet: null });
    await mount(<EditorAssistantFixture />, `/editor/${designId}`);
    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="ai-fab"]');
    expect(trigger).not.toBeNull();
    // The rail FAB is the only entry: no second "Renoda AI" button next to it.
    expect([...container.querySelectorAll('button[aria-label="Renoda AI"]')]).toEqual([trigger]);
    await act(async () => trigger!.click());
    expect(useEditorStore.getState().sheet).toBe('ai');
    await click('Find comfortable sofas');
    const spending = fetcher.mock.calls.find(([url]) => String(url).endsWith('/messages'))!;
    expect(JSON.parse(spending[1]!.body as string)).toMatchObject({ designId });
    await emit('done', { messageId: 'a1' }, true);
  });
});

describe('photo and commerce chat', () => {
  class ControlledReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    abort = vi.fn();
    readAsDataURL = vi.fn();
    constructor() {
      readers.push(this);
    }
    finish() {
      this.result = 'data:image/jpeg;base64,aW1hZ2U=';
      this.onload?.();
    }
  }
  let readers: ControlledReader[];
  beforeEach(() => {
    readers = [];
    vi.stubGlobal('FileReader', ControlledReader);
  });
  async function consent() {
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => checkbox.click());
  }
  async function attach(file = new File(['image'], 'photo.jpg', { type: 'image/jpeg' })) {
    const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  it.each(['stop', 'error'] as const)('does not offer text retry after a photo turn ends with %s', async (ending) => {
    await mount(); await consent(); await attach(); await act(async () => readers[0]!.finish());
    await clickLabel('Send'); await emit('delta', { text: 'Photo reply' });
    if (ending === 'stop') { await clickLabel('Stop'); expect(container.textContent).toContain('Stopped'); }
    else await emit('error', { code: 'CHAT_FAILED' }, true);
    expect(buttons('Try again')).toHaveLength(0); expect(messagePosts()).toHaveLength(1);
  });
  it('keeps a new photo and draft while retrying an earlier stopped text-only turn', async () => {
    await mount(); await click('Find comfortable sofas'); await emit('delta', { text: 'Partial reply' }); await clickLabel('Stop');
    await consent(); await attach(); await act(async () => readers[0]!.finish()); await typeDraft('Draft for the new photo');
    expect(container.querySelector('img[alt="Selected photo"]')).not.toBeNull();
    await click('Try again');
    const posted = JSON.parse(String(messagePosts()[1]![1]?.body));
    expect(posted).toMatchObject({ text: postedText() }); expect(posted).not.toHaveProperty('image'); expect(posted).not.toHaveProperty('imageConsent');
    expect(container.querySelector('textarea')!.value).toBe('Draft for the new photo'); expect(container.querySelector('img[alt="Selected photo"]')).not.toBeNull();
    await emit('done', { messageId: 'a2' }, true);
  });
  it('requires consent, sends one photo only with explicit consent and leaves only a history placeholder', async () => {
    await mount();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    await consent();
    await attach();
    expect(container.querySelector('button[type="submit"]')?.hasAttribute('disabled')).toBe(true);
    await act(async () => readers[0]!.finish());
    expect(container.querySelector('img[alt="Selected photo"]')).not.toBeNull();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(),
    );
    const spending = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'));
    expect(spending).toHaveLength(1);
    expect(JSON.parse(String(spending[0]![1]?.body))).toMatchObject({
      text: 'Find products with a similar style to this photo',
      image: { mediaType: 'image/jpeg', data: 'aW1hZ2U=' },
      imageConsent: true,
    });
    expect(container.querySelector('img[alt="Selected photo"]')).toBeNull();
    expect(container.textContent).toContain('[Photo attached · not saved]');
    expect(JSON.stringify(localStorage)).not.toContain('aW1hZ2U=');
    await emit('done', { messageId: 'a1' }, true);
  });
  it('rejects invalid or oversized files before FileReader and clears a pending read when consent is revoked', async () => {
    await mount();
    await consent();
    await attach(new File(['gif'], 'photo.gif', { type: 'image/gif' }));
    expect(readers).toHaveLength(0);
    expect(container.textContent).toContain('Choose a valid JPEG');
    await attach(
      new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'large.jpg', { type: 'image/jpeg' }),
    );
    expect(readers).toHaveLength(0);
    expect(container.textContent).toContain('up to 4 MB');
    await attach();
    const pending = readers[0]!;
    await consent();
    expect(pending.abort).toHaveBeenCalledOnce();
    await act(async () => pending.finish());
    expect(container.querySelector('img[alt="Selected photo"]')).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });
  it('drops photo bytes on new conversation and ignores reads completing after an account change', async () => {
    await mount();
    await consent();
    await attach();
    await act(async () => readers[0]!.finish());
    await click('New chat');
    expect(container.querySelector('img[alt="Selected photo"]')).toBeNull();
    await consent();
    await attach();
    const pending = readers[1]!;
    await act(async () => useAuthStore.setState({ principal: null, accessToken: null }));
    await act(async () => pending.finish());
    expect(pending.abort).toHaveBeenCalledOnce();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(container.querySelector('img[alt="Selected photo"]')).toBeNull();
  });
  it('renders valid commerce events and clears cards on a refused response', async () => {
    await mount();
    await click('Find comfortable sofas');
    await emit('inquiry', {
      productId: '019a1122-1234-7123-8123-123456789abc',
      productSlug: 'chair',
      productName: 'Chair',
      vendorName: 'Shop',
      body: 'Delivery question',
    });
    expect(container.textContent).toContain('Delivery question');
    await emit('inquiry', {
      productId: '019a1122-1234-7123-8123-123456789abc',
      productSlug: 'chair',
      productName: 'Chair',
      vendorName: 'Shop',
      body: 'Second question',
    });
    expect(container.textContent).toContain('Delivery question');
    expect(container.textContent).toContain('Second question');
    await emit('modular', {
      systemId: '019a1122-1234-7123-8123-123456789abc',
      systemSlug: 'sofa',
      systemName: 'Sofa',
      url: '/configure/sofa',
      summary: 'Two modules',
    });
    expect(container.querySelector('a[href="/configure/sofa"]')).not.toBeNull();
    await emit('notice', { code: 'reset_text' });
    expect(container.textContent).not.toContain('Delivery question');
    expect(container.textContent).not.toContain('Second question');
    expect(container.querySelector('a[href="/configure/sofa"]')).toBeNull();
    await emit('done', { messageId: 'a1' }, true);
  });
});

describe('embedded editor assistant', () => {
  function Embedded() {
    const [view, setView] = useState<'home' | 'chat'>('home');
    return <>
      <button onClick={() => setView('home')}>Back to Home</button>
      <button onClick={() => setView('chat')}>Open existing chat</button>
      <Assistant panel={{ view, onChat: () => setView('chat'), onHome: () => setView('home'),
        home: ({ sendPrompt, disabled }) => <section data-testid="embedded-home"><h2>Room assistant home</h2><button disabled={disabled} onClick={() => sendPrompt('Find a chair')}>Home prompt</button></section>,
        actions: <><button onClick={() => setView('chat')}>Design room</button><button>Rearrange room</button><button>Find products</button></>,
      }} />
    </>;
  }
  it('reuses one session and spending request across Home, Chat and back navigation', async () => {
    await mount(<Embedded />);
    expect(container.querySelector('header')).toBeNull();
    expect(container.querySelector('[data-testid="embedded-home"]')).not.toBeNull();
    await click('Home prompt');
    expect(container.querySelector('[data-testid="embedded-home"]')).toBeNull();
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'))).toHaveLength(1);
    await emit('delta', { text: 'Existing streamed answer' });
    await emit('done', { messageId: 'a1' }, true);
    await click('Back to Home');
    expect(container.querySelector('[data-testid="embedded-home"]')).not.toBeNull();
    await click('Open existing chat');
    expect(container.textContent).toContain('Existing streamed answer');
    expect(document.activeElement).toBe(container.querySelector('textarea'));
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/config'))).toHaveLength(1);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'))).toHaveLength(1);
    await click('New chat');
    expect(container.querySelector('[data-testid="embedded-home"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Existing streamed answer');
  });
  it('adds the three Home actions to the existing consent-based photo menu and closes it with Escape', async () => {
    await mount(<Embedded />);
    const summary = container.querySelector<HTMLElement>('summary[aria-controls="assistant-actions-menu"]')!;
    const menu = summary.parentElement as HTMLDetailsElement;
    await act(async () => summary.click());
    expect(menu.open).toBe(true);
    expect(menu.textContent).toContain('Design room');
    expect(menu.textContent).toContain('Rearrange room');
    expect(menu.textContent).toContain('Find products');
    const photo = menu.querySelectorAll('button')[3]!;
    await act(async () => photo.click());
    expect(menu.open).toBe(false);
    expect(container.querySelector<HTMLElement>('#assistant-photo')?.hidden).toBe(false);
    expect(container.querySelector('input[type="file"]')).toBeNull();
    const consent = container.querySelector<HTMLInputElement>('#assistant-photo input[type="checkbox"]')!;
    await act(async () => consent.click());
    expect(container.querySelector('input[type="file"]')).not.toBeNull();
    await act(async () => summary.click());
    await act(async () => photo.click());
    expect(container.querySelector<HTMLElement>('#assistant-photo')?.hidden).toBe(true);
    expect(container.querySelector('input[type="file"]')).toBeNull();
    await act(async () => summary.click());
    await act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/messages'))).toBe(false);
  });
});


class ComposerRecognition implements Recognition {
  static instances: ComposerRecognition[] = [];
  lang = ''; continuous = false; interimResults = false; maxAlternatives = 0;
  onstart: Recognition['onstart'] = null; onend: Recognition['onend'] = null;
  onresult: Recognition['onresult'] = null; onerror: Recognition['onerror'] = null;
  start = vi.fn(); stop = vi.fn(); abort = vi.fn();
  constructor() { ComposerRecognition.instances.push(this); }
  result(text: string, isFinal = true) { this.onresult?.({ resultIndex: 0, results: [{ isFinal, length: 1, 0: { transcript: text } }] }); }
}
async function voiceStart() {
  const mic = container.querySelector<HTMLButtonElement>('button[aria-label="Type with your voice"]')!;
  expect(mic.disabled).toBe(false);
  await act(async () => mic.click());
  expect(container.textContent).toContain('Your browser or its provider may process your audio');
  await click('Start dictation');
  return ComposerRecognition.instances.at(-1)!;
}
async function typeDraft(text: string) {
  const textarea = container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, text);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
describe('assistant voice composer', () => {
  beforeEach(() => { ComposerRecognition.instances = []; vi.stubGlobal('SpeechRecognition', ComposerRecognition); });
  it('asks before starting, appends to typed text, never auto-sends and ignores late results after Send', async () => {
    await mount(); await typeDraft('Existing draft');
    const engine = await voiceStart();
    expect(engine.start).toHaveBeenCalledOnce();
    await act(async () => engine.result('spoken words', false));
    expect(container.querySelector('textarea')!.value).toBe('Existing draft');
    expect(container.textContent).toContain('spoken words');
    await act(async () => engine.result('spoken words'));
    expect(container.querySelector('textarea')!.value).toBe('Existing draft spoken words');
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/messages'))).toBe(false);
    const late = engine.onresult!;
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
    expect(engine.abort).toHaveBeenCalledOnce();
    const request = fetcher.mock.calls.find(([url]) => String(url).endsWith('/messages'))!;
    expect(JSON.parse(request[1]!.body as string).text).toBe('Existing draft spoken words');
    await act(async () => late({ resultIndex: 1, results: [{ isFinal: true, length: 1, 0: { transcript: 'stale private words' } }] }));
    expect(container.querySelector('textarea')!.value).toBe('');
    await emit('done', {}, true);
  });
  it('uses the selected spoken language and respects the existing 4,000 character limit', async () => {
    await mount(); await typeDraft('x'.repeat(3996));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Type with your voice"]')!.click());
    const language = [...container.querySelectorAll('select')].find((s) => s.id.endsWith('-language'))!;
    await act(async () => { language.value = 'tr-TR'; language.dispatchEvent(new Event('change', { bubbles: true })); });
    await click('Start dictation'); const engine = ComposerRecognition.instances.at(-1)!;
    expect(engine.lang).toBe('tr-TR');
    await act(async () => engine.result('konuşma'));
    expect(container.querySelector('textarea')!.value).toHaveLength(4000);
    expect(engine.abort).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/messages'))).toBe(false);
  });
  it('supports Safari and offers a keyboard-dictation fallback without spending requests if unsupported', async () => {
    vi.stubGlobal('SpeechRecognition', undefined); vi.stubGlobal('webkitSpeechRecognition', ComposerRecognition);
    await mount(); const engine = await voiceStart(); expect(engine.lang).toBe('en-US');
    await act(async () => engine.onerror?.({ error: 'service-not-allowed' }));
    expect(container.textContent).toContain('Siri settings');
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    // Trigger a normal render so support is detected again; the failed session is already released.
    await typeDraft('draft');
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Type with your voice"]')!.click());
    expect(container.textContent).toContain('keyboard dictation');
    expect(buttons('Start dictation')).toHaveLength(0);
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/messages'))).toBe(false);
  });
  it('releases dictation on New chat and when a mounted editor panel becomes inactive', async () => {
    function Panel() {
      const [active, change] = useState(true);
      return <><button onClick={() => change(false)}>Hide voice panel</button><Assistant panel={{ active, view: 'chat', home: () => null, actions: null, onChat: () => undefined }} /></>;
    }
    await mount(<Panel />); let engine = await voiceStart();
    await click('New chat'); expect(engine.abort).toHaveBeenCalledOnce();
    engine = await voiceStart();
    await click('Hide voice panel'); expect(engine.abort).toHaveBeenCalledOnce();
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Type with your voice"]')!.disabled).toBe(true);
  });
  it('ships Turkish voice copy and defaults recognition to the Turkish UI language', async () => {
    await mount(<Assistant />, '/', 'tr');
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Sesle yaz"]')!.click());
    expect(container.textContent).toContain('Renoda ses kaydetmez');
    await click('Sesle yazmaya başla');
    expect(ComposerRecognition.instances.at(-1)!.lang).toBe('tr-TR');
    expect(container.textContent).toContain('Mikrofon izni bekleniyor');
  });
  it('closes voice settings with Escape without closing the containing assistant', async () => {
    await mount(); const mic = container.querySelector<HTMLButtonElement>('button[aria-label="Type with your voice"]')!;
    await act(async () => mic.click()); const options = container.querySelector('[role="group"]')!;
    await act(async () => options.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(container.querySelector('[role="group"]')).toBeNull(); expect(document.activeElement).toBe(mic);
    expect(ComposerRecognition.instances).toHaveLength(0);
  });
});

describe('S1.3 interaction context', () => {
  const designId = '019a1122-1234-7123-8123-123456789abc';
  const sentBody = (index = 0) => JSON.parse(String(messagePosts()[index]![1]?.body));
  beforeEach(() => {
    resetInteractionLog();
    useEditorStore.setState({ designId, scene: { items: [] } as never, version: 5, dirty: false, readOnly: false, selectedId: 'chair-1', flushDesignSave: undefined });
  });
  afterEach(() => useEditorStore.setState({ designId: null, scene: null, selectedId: null, dirty: false }));
  it('sends the saved design version, the selection and the operations with every message of the open design', async () => {
    await mount(<Assistant designId={designId} />);
    await click('Find comfortable sofas');
    expect(sentBody().interaction).toEqual({ designId, designVersion: 5, selectedItemIds: ['chair-1'], operations: [] });
    await emit('placement', { designId, kind: 'rearrange', products: [], moveItemIds: ['sofa-1'], moveReferenceItemId: 'tv-1', destinationHint: { kind: 'closer', referenceId: 'tv-1', frame: 'reference' }, keepItemIds: ['chair-1'] });
    await emit('done', { messageId: 'a1' }, true);
    await typeDraft('a little more'); await clickLabel('Send');
    expect(sentBody(1).interaction).toMatchObject({ designVersion: 5, operations: [{ status: 'proposed', targetIds: ['sofa-1'], referenceIds: ['tv-1'], kind: 'closer', frame: 'reference' }] });
    expect(sentBody(1).interaction.operations[0].afterPoses).toBeUndefined();
    await emit('done', { messageId: 'a2' }, true);
  });
  it('S1.4 a card with a canonical destination is "proposed" with its kind and reference, like a hint', async () => {
    await mount(<Assistant designId={designId} />);
    await click('Find comfortable sofas');
    await emit('placement', { designId, kind: 'rearrange', products: [], moveItemIds: ['sofa-1'], canonicalDestination: [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }], userRequest: 'move the sofa a little closer to the TV' });
    await emit('done', { messageId: 'a1' }, true);
    await typeDraft('a little more'); await clickLabel('Send');
    expect(sentBody(1).interaction).toMatchObject({ operations: [{ status: 'proposed', targetIds: ['sofa-1'], referenceIds: ['tv-1'], kind: 'closer', amount: 'little' }] });
    await emit('done', { messageId: 'a2' }, true);
  });
  it('reads the version after the pre-send save (the saved version, not the one before it)', async () => {
    useEditorStore.setState({ dirty: true, flushDesignSave: async () => { useEditorStore.setState({ version: 6, dirty: false }); return null; } });
    await mount(<Assistant designId={designId} />);
    await click('Find comfortable sofas');
    expect(sentBody().interaction.designVersion).toBe(6);
    await emit('done', { messageId: 'a1' }, true);
  });
  it('omits it when no design is open, and when the editor holds another design', async () => {
    await mount(<Assistant />);
    await click('Find comfortable sofas');
    expect('interaction' in sentBody()).toBe(false);
    await emit('done', { messageId: 'a1' }, true);
    await act(async () => root.unmount()); root = createRoot(container);
    useEditorStore.setState({ designId: '019a1122-1234-7123-8123-000000000000' });
    await mount(<Assistant designId={designId} />);
    await click('Find comfortable sofas');
    expect('interaction' in sentBody(1)).toBe(false);
    await emit('done', { messageId: 'a2' }, true);
  });
});

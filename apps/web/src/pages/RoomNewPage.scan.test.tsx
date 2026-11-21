// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomNewPage } from './RoomNewPage';

const mocks = vi.hoisted(() => ({ embedded: false }));
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { onboardingSeen: true, entitlements: {} } }) }));
vi.mock('../embed/host', () => ({ isEmbedded: () => mocks.embedded }));
vi.mock('react-i18next', async (importOriginal) => ({ ...await importOriginal<typeof ReactI18next>(), useTranslation: () => ({ t: (key: string) => key, i18n: {} }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36';
const id = '0192f0a1-7c3e-7000-8000-000000000000';

let element: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

function device(userAgent: string, maxTouchPoints: number, width = 1024) {
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
}
function visibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}
async function renderPage(search = '') {
  const router = createMemoryRouter([{ path: '/rooms/new', element: <RoomNewPage /> }, { path: '/rooms', element: <p>list</p> }], { initialEntries: [`/rooms/new${search}`] });
  await act(async () => {
    root.render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
  });
}
const byTestId = (testId: string) => element.querySelector(`[data-testid="${testId}"]`);
const tap = (testId: string) => act(() => {
  const link = byTestId(testId) as HTMLAnchorElement;
  // jsdom cannot open a custom scheme; the handler runs before the default action.
  link.addEventListener('click', (event) => event.preventDefault(), { once: true });
  link.click();
});

beforeEach(() => {
  mocks.embedded = false;
  queryClient = new QueryClient();
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.useRealTimers();
  for (const key of ['userAgent', 'maxTouchPoints'] as const) delete (navigator as unknown as Record<string, unknown>)[key];
  delete (window as unknown as Record<string, unknown>).innerWidth;
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

it('shows both app links on iOS with exact hrefs, keeping a valid product to place', async () => {
  device(IPHONE, 5, 390);
  await renderPage(`?place=${id}`);
  expect(byTestId('rooms-new-scan-room')?.getAttribute('href')).toBe(`renoda://rooms/capture?mode=room&place=${id}`);
  expect(byTestId('rooms-new-scan-home')?.getAttribute('href')).toBe(`renoda://rooms/capture?mode=home&place=${id}`);
  expect(byTestId('rooms-new-scan-qr')).toBeNull();
  expect(element.textContent).toContain('rooms.scan.note');
  expect(element.textContent).not.toContain('rooms.captureSoon');
  expect(byTestId('rooms-new-scan-list')).toBeNull();
});

it('drops an invalid place from the iOS links', async () => {
  device(IPHONE, 5, 390);
  await renderPage('?place=evil');
  expect(byTestId('rooms-new-scan-room')?.getAttribute('href')).toBe('renoda://rooms/capture?mode=room');
});

it('shows the QR on a desktop and the toggle switches it to the home link', async () => {
  device(MAC, 0);
  await renderPage();
  expect(byTestId('rooms-new-scan-room')).toBeNull();
  const qr = () => byTestId('rooms-new-scan-qr')!;
  expect(qr().getAttribute('role')).toBe('img');
  expect(qr().getAttribute('data-link')).toBe('renoda://rooms/capture?mode=room');
  const roomPath = qr().querySelector('path')!.getAttribute('d');
  const toggle = byTestId('rooms-new-scan-qr-home') as HTMLButtonElement;
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  act(() => toggle.click());
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(qr().getAttribute('data-link')).toBe('renoda://rooms/capture?mode=home');
  expect(qr().querySelector('path')!.getAttribute('d')).not.toBe(roomPath);
});

it.each([
  ['embedded in the app', true, IPHONE, 5],
  ['a non-iOS phone', false, ANDROID, 5],
])('shows neither links nor QR when %s, only the fallback line', async (_name, embedded, userAgent, touch) => {
  mocks.embedded = embedded;
  device(userAgent, touch, 390);
  await renderPage();
  expect(byTestId('rooms-new-scan-room')).toBeNull();
  expect(byTestId('rooms-new-scan-home')).toBeNull();
  expect(byTestId('rooms-new-scan-qr')).toBeNull();
  expect(element.textContent).toContain('rooms.captureSoon');
});

it('shows the soft "not opened" hint after 4 s while the page stays visible, plus the list link', async () => {
  device(IPHONE, 5, 390);
  vi.useFakeTimers();
  await renderPage();
  tap('rooms-new-scan-room');
  expect(byTestId('rooms-new-scan-list')?.getAttribute('href')).toBe('/rooms');
  act(() => { vi.advanceTimersByTime(3999); });
  expect(byTestId('rooms-new-scan-not-opened')).toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(byTestId('rooms-new-scan-not-opened')?.textContent).toBe('rooms.scan.notOpened');
});

it.each([
  ['the page is hidden', () => visibility('hidden')],
  ['the page is left', () => window.dispatchEvent(new Event('pagehide'))],
])('does not show the hint when %s', async (_name, leave) => {
  device(IPHONE, 5, 390);
  vi.useFakeTimers();
  await renderPage();
  tap('rooms-new-scan-home');
  act(() => { leave(); });
  if (document.visibilityState === 'hidden') Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  act(() => { vi.advanceTimersByTime(5000); });
  expect(byTestId('rooms-new-scan-not-opened')).toBeNull();
});

it('still shows the hint when Safari blurs the page with its invalid-address alert', async () => {
  device(IPHONE, 5, 390);
  vi.useFakeTimers();
  await renderPage();
  tap('rooms-new-scan-room');
  act(() => { window.dispatchEvent(new Event('blur')); vi.advanceTimersByTime(4000); });
  expect(byTestId('rooms-new-scan-not-opened')).not.toBeNull();
});

it('refreshes the rooms when the page becomes visible again after a handoff, not before', async () => {
  device(IPHONE, 5, 390);
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  await renderPage();
  act(() => { visibility('hidden'); visibility('visible'); });
  expect(invalidate).not.toHaveBeenCalled();
  tap('rooms-new-scan-room');
  act(() => { visibility('hidden'); visibility('visible'); });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['rooms'] });
});

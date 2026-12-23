// @vitest-environment jsdom
// GENEL-02 (ClickUp z8tj1ha3rw): a full room or design quota leaves the person where they are, with their work.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../auth/auth.store';
import i18n from '../i18n';
import { InvitePage } from './InvitePage';
import { PlansPage } from './PlansPage';
import { RoomConfiguratorPage } from './RoomConfiguratorPage';
import { RoomsPage } from './RoomsPage';
import { RoomTemplatesPage } from './RoomTemplatesPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement;
let routes: Record<string, () => Response | Promise<Response>>;
let sent: { key: string; body: unknown }[];

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
const quota = (action: string) => () =>
  json({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'Compare plans to continue.', details: { action, used: 4, limit: 3 } }, 403);
const user = (id: string) => ({ id, email: `${id}@test.local`, role: 'END_USER' as const });
const room = { id: 'r1', name: 'Salon', area: 16, ceilingHeight: 2.7, source: 'TEMPLATE', homeId: null, updatedAt: '2026-01-01T00:00:00Z', templateKey: 'salon',
  document: { schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] } };
const design = { id: 'd1', roomId: 'r1', name: 'İlk tasarım', version: 1, itemCount: 0, thumbnailUrl: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

async function mount(url: string) {
  const router = createMemoryRouter([
    { path: '/rooms/new/configurator', element: <RoomConfiguratorPage /> },
    { path: '/rooms/new/templates', element: <RoomTemplatesPage /> },
    { path: '/rooms', element: <RoomsPage /> },
    { path: '/plans', element: <PlansPage /> },
    { path: '/invite/:code', element: <InvitePage /> },
    { path: '/editor/:id', element: <p>editor-opened</p> },
  ], { initialEntries: [url] });
  host = document.createElement('div');
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root = createRoot(host);
    root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  });
  await flush();
  return router;
}
const unmount = () => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; };
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
const named = (selector: string, text: string) => [...host.querySelectorAll<HTMLElement>(selector)].find((el) => (el.getAttribute('aria-label') ?? el.textContent)?.trim() === text)!;
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); await flush(); };
const field = (label: string) => document.getElementById([...host.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))!.htmlFor) as HTMLInputElement;
const type = async (label: string, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(label), value);
    field(label).dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? '';
const count = (key: string) => sent.filter((call) => call.key === key).length;
const SAVE = 'Kaydet ve düzenleyiciyi aç';

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  sent = [];
  routes = {
    'GET /users/me': () => json({ role: 'END_USER', onboardingSeen: true, consents: [], entitlements: { plan: { code: 'user_free' }, rooms: { used: 3, limit: 3 }, aiEnabled: false } }),
    'GET /plans?audience=END_USER': () => json({ plans: [], jobModes: {}, creditCosts: {} }),
    'GET /rooms': () => json([room]), 'GET /designs': () => json([design]), 'GET /homes': () => json([]),
    'GET /rooms/templates': () => json([room]),
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`;
    sent.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const handler = routes[key];
    if (!handler) throw new Error(`unexpected request ${key}`);
    return handler();
  }));
  useAuthStore.setState({ accessToken: 'test.token', principal: user('u1') });
});
afterEach(() => { unmount(); vi.unstubAllGlobals(); sessionStorage.clear(); useAuthStore.setState({ accessToken: null, principal: null }); });

/** The configurator with a room that was just refused. */
async function refusedRoom() {
  routes['POST /rooms/rect'] = quota('room.create');
  const router = await mount('/rooms/new/configurator?place=p1');
  await type('Oda adı', 'Emek');
  await type('Genişlik (cm)', '512');
  await click(named('button', SAVE));
  return router;
}

it('configurator: a full room quota keeps the page and the form and says what is full', async () => {
  const router = await refusedRoom();
  expect(router.state.location.pathname).toBe('/rooms/new/configurator');
  expect(alertText()).toContain('Oda hakkın dolu (3 / 3).');
  expect(alertText()).toContain('Çizimin bu sekmede saklanıyor');
  expect(field('Oda adı').value).toBe('Emek');
  expect(field('Genişlik (cm)').value).toBe('512');
});

it('configurator: plans and back restores the drawing with later edits and the placement address', async () => {
  const router = await refusedRoom();
  await type('Derinlik (cm)', '444');
  await click(named('a', 'Planlara bak'));
  expect(router.state.location.pathname).toBe('/plans');
  expect(host.textContent).toContain('3 / 3');
  await click(named('button', 'Geri'));
  expect(router.state.location.pathname + router.state.location.search).toBe('/rooms/new/configurator?place=p1');
  expect([field('Oda adı').value, field('Genişlik (cm)').value, field('Derinlik (cm)').value]).toEqual(['Emek', '512', '444']);
  expect(host.textContent).toContain('Kaydedilemeyen çizimin geri yüklendi');
});

it('configurator: the browser back button restores it too, and "start over" gives an empty form', async () => {
  const router = await refusedRoom();
  await click(named('a', 'Planlara bak'));
  await act(async () => { await router.navigate(-1); });
  await flush();
  expect(field('Oda adı').value).toBe('Emek');
  await click(named('button', 'Baştan başla'));
  expect(field('Oda adı').value).toBe('Yeni odam');
  expect(host.textContent).not.toContain('Kaydedilemeyen çizimin geri yüklendi');
  unmount();
  await mount('/rooms/new/configurator');
  expect(field('Oda adı').value).toBe('Yeni odam');
});

it('configurator: the draft is gone once the room is created', async () => {
  await refusedRoom();
  routes['POST /rooms/rect'] = () => json(room, 201);
  routes['POST /designs'] = () => json(design, 201);
  await click(named('button', SAVE));
  expect(host.textContent).toContain('editor-opened');
  unmount();
  await mount('/rooms/new/configurator');
  expect(field('Oda adı').value).toBe('Yeni odam');
});

it('configurator: another account on the same browser never sees the draft', async () => {
  await refusedRoom();
  unmount();
  useAuthStore.setState({ principal: user('u2') });
  await mount('/rooms/new/configurator');
  expect(field('Oda adı').value).toBe('Yeni odam');
});

it.each([
  ['a full design quota', quota('design.create'), 'Tasarım hakkın dolu (3 / 3).'],
  ['a server error', () => json({ statusCode: 500, code: 'INTERNAL_ERROR', message: 'x' }, 500), 'Beklenmeyen bir hata oluştu'],
])('configurator: a saved room whose design fails with %s is told, and no second room is made', async (_name, failure, text) => {
  routes['POST /rooms/rect'] = () => json(room, 201);
  routes['POST /designs'] = failure;
  const router = await mount('/rooms/new/configurator?place=0192f0a1-7c3e-7000-8000-000000000000');
  await click(named('button', SAVE));
  expect(host.textContent).toContain('“Salon” kaydedildi');
  expect(alertText()).toContain(text);
  expect(document.activeElement).toBe(host.querySelector('h2'));
  // Away and back: still the saved room, not a form that would create another one.
  await act(async () => { await router.navigate('/plans'); });
  await act(async () => { await router.navigate(-1); });
  await flush();
  expect(host.textContent).toContain('“Salon” kaydedildi');
  routes['POST /designs'] = () => json(design, 201);
  await click(named('button', 'Tasarımı oluştur'));
  expect(count('POST /rooms/rect')).toBe(1);
  expect(count('POST /designs')).toBe(2);
  expect(router.state.historyAction).toBe('REPLACE');
  expect(router.state.location.pathname).toBe('/editor/d1');
  expect(router.state.location.search).toContain('newRoom=1');
  expect(router.state.location.search).toContain('place=0192f0a1');
});

it('configurator: when the saved room was deleted meanwhile the form comes back', async () => {
  routes['POST /rooms/rect'] = () => json(room, 201);
  routes['POST /designs'] = quota('design.create');
  await mount('/rooms/new/configurator');
  await type('Oda adı', 'Emek');
  await click(named('button', SAVE));
  routes['POST /designs'] = () => json({ statusCode: 404, code: 'NOT_FOUND', message: 'x' }, 404);
  await click(named('button', 'Tasarımı oluştur'));
  expect(field('Oda adı').value).toBe('Emek');
  expect(alertText()).toContain('Bulunamadı');
});

/** A refusal that arrives only when `answer` is called. */
function pendingRefusal() {
  let answer!: () => void;
  const waiting = new Promise<void>((resolve) => { answer = resolve; });
  routes['POST /rooms/rect'] = async () => { await waiting; return quota('room.create')(); };
  return async () => { answer(); await flush(); };
}

it('configurator: an edit made while a second save runs is not overwritten in the kept drawing', async () => {
  await refusedRoom();
  const answer = pendingRefusal();
  await click(named('button', SAVE));
  await type('Oda adı', 'Daha yeni');
  await answer();
  unmount();
  await mount('/rooms/new/configurator');
  expect(field('Oda adı').value).toBe('Daha yeni');
});

it('configurator: a refusal that arrives after sign-out writes nothing', async () => {
  const answer = pendingRefusal();
  await mount('/rooms/new/configurator');
  await click(named('button', SAVE));
  unmount();
  useAuthStore.setState({ accessToken: null, principal: null });
  await answer();
  expect(sessionStorage).toHaveLength(0);
});

it('templates: a saved room deleted meanwhile is told on the page when no dialog is open', async () => {
  routes['POST /rooms/from-template'] = () => json(room, 201);
  routes['POST /designs'] = quota('design.create');
  const router = await mount('/rooms/new/templates');
  await click(host.querySelector('button.group')!);
  await click(named('button', 'Şablonu kullan'));
  await act(async () => { await router.navigate('/plans'); });
  await act(async () => { await router.navigate(-1); });
  await flush();
  routes['POST /designs'] = () => json({ statusCode: 404, code: 'NOT_FOUND', message: 'x' }, 404);
  await click(named('button', 'Tasarımı oluştur'));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(alertText()).toContain('Bulunamadı');
  expect(host.querySelector('button.group')).not.toBeNull();
});

it('templates: closing the dialog takes its error along', async () => {
  routes['POST /rooms/from-template'] = quota('room.create');
  await mount('/rooms/new/templates');
  await click(host.querySelector('button.group')!);
  await click(named('button', 'Şablonu kullan'));
  await click(named('button', 'Vazgeç'));
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('templates: a full room quota keeps the dialog and the name', async () => {
  routes['POST /rooms/from-template'] = quota('room.create');
  const router = await mount('/rooms/new/templates');
  await click(host.querySelector('button.group')!);
  await type('Oda adı', 'Şablon odam');
  await click(named('button', 'Şablonu kullan'));
  expect(router.state.location.pathname).toBe('/rooms/new/templates');
  expect(host.querySelector('[role="dialog"]')!.textContent).toContain('Oda hakkın dolu (3 / 3).');
  expect(field('Oda adı').value).toBe('Şablon odam');
});

it('templates: a saved room whose design is refused is told, and a retry makes only the design', async () => {
  routes['POST /rooms/from-template'] = () => json(room, 201);
  routes['POST /designs'] = quota('design.create');
  const router = await mount('/rooms/new/templates');
  await click(host.querySelector('button.group')!);
  await click(named('button', 'Şablonu kullan'));
  expect(host.textContent).toContain('“Salon” kaydedildi');
  expect(alertText()).toContain('Tasarım hakkın dolu (3 / 3).');
  routes['POST /designs'] = () => json(design, 201);
  await click(named('button', 'Tasarımı oluştur'));
  expect(count('POST /rooms/from-template')).toBe(1);
  expect(router.state.location.pathname).toBe('/editor/d1');
});

it('my rooms: the design dialog keeps its name and shows the refusal inside, once', async () => {
  routes['POST /designs'] = quota('design.create');
  const router = await mount('/rooms');
  await click(named('button', 'Yeni tasarım'));
  await type('Ad', 'İkinci');
  await click(named('button', 'Kaydet'));
  expect(router.state.location.pathname).toBe('/rooms');
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(host.querySelector('[role="dialog"]')!.textContent).toContain('Tasarım hakkın dolu (3 / 3).');
  expect(field('Ad').value).toBe('İkinci');
  await click(named('button', 'Vazgeç'));
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('my rooms: a refused duplicate is told on the page and does not follow into a dialog', async () => {
  routes['POST /designs/d1/duplicate'] = quota('design.create');
  const router = await mount('/rooms');
  await click(named('button', 'Tasarımı çoğalt'));
  expect(router.state.location.pathname).toBe('/rooms');
  expect(alertText()).toContain('Tasarım hakkın dolu (3 / 3).');
  await click(named('button', 'Yeni tasarım'));
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('my rooms: opening a room without a design keeps its dialog too', async () => {
  routes['GET /designs'] = () => json([]);
  routes['POST /designs'] = quota('design.create');
  const router = await mount('/rooms');
  await click(named('button', 'Aç'));
  await type('Ad', 'Benim adım');
  await click(named('button', 'Kaydet'));
  expect(router.state.location.pathname).toBe('/rooms');
  expect(host.querySelector('[role="dialog"]')!.textContent).toContain('Tasarım hakkın dolu (3 / 3).');
  expect(field('Ad').value).toBe('Benim adım');
});

it('invitation: a full quota is explained, the invitation stays usable and works once there is space', async () => {
  routes['GET /copy-invites/abc'] = () => json({ designName: 'Ortak salon', roomName: 'Salon', itemCount: 2, expiresAt: '2027-01-01T00:00:00Z' });
  routes['POST /copy-invites/abc/accept'] = quota('room.create');
  const router = await mount('/invite/abc');
  await click(named('button', 'Hesabıma kopyala'));
  expect(alertText()).toContain('Oda hakkın dolu (3 / 3).');
  expect(alertText()).toContain('Davet kullanılmadı');
  await click(named('a', 'Planlara bak'));
  await click(named('button', 'Geri'));
  expect(router.state.location.pathname).toBe('/invite/abc');
  routes['POST /copy-invites/abc/accept'] = () => json({ roomId: 'r9', designId: 'd9' }, 201);
  await click(named('button', 'Hesabıma kopyala'));
  expect(router.state.location.pathname).toBe('/editor/d9');
});

it('invitation: a room with too many products for the plan is not promised to work later', async () => {
  routes['GET /copy-invites/abc'] = () => json({ designName: 'Ortak salon', roomName: 'Salon', itemCount: 12, expiresAt: '2027-01-01T00:00:00Z' });
  routes['POST /copy-invites/abc/accept'] = () =>
    json({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'x', details: { action: 'design.place', used: 12, limit: 10, scope: 'perRoom' } }, 403);
  await mount('/invite/abc');
  await click(named('button', 'Hesabıma kopyala'));
  expect(alertText()).toContain('Davet kullanılmadı.');
  expect(alertText()).not.toContain('Yer açtıktan sonra');
});

it('plans: no way back is offered when the page was opened on its own', async () => {
  await mount('/plans');
  expect(named('button', 'Geri')).toBeUndefined();
});

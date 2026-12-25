// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type * as AuthApi from '../auth/auth.api';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type RoomStructure } from '@keyif/scene-schema';
import i18n from '../i18n';
import { useAuthStore } from '../auth/auth.store';
import { type AiRoomDraftResponse } from '../rooms/rooms.api';
import { RoomConfiguratorPage } from './RoomConfiguratorPage';

const me = vi.hoisted(() => ({ aiEnabled: true }));
vi.mock('../auth/auth.api', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthApi>()),
  useMe: () => ({ data: { entitlements: { aiEnabled: me.aiEnabled } } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let qc: QueryClient | undefined;
let container: HTMLElement;
let routes: Record<string, (body: unknown) => Response>;
let fetcher: ReturnType<typeof vi.fn>;

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
const aiError = (statusCode: number, code: string, details?: unknown) =>
  json({ statusCode, code, message: 'Provider text that must never be shown', details }, statusCode);

const column: RoomStructure = {
  id: 'ai-structure-1',
  kind: 'COLUMN',
  shape: 'RECT',
  x: 3,
  z: 2.5,
  width: 0.4,
  depth: 0.4,
  rotationY: 0,
};
const partition: RoomStructure = {
  id: 'ai-structure-2',
  kind: 'WALL',
  shape: 'RECT',
  x: 0.6,
  z: 0.05,
  width: 1.2,
  depth: 0.1,
  rotationY: 0,
};

const rectDraft = (structures: RoomStructure[] = []): AiRoomDraftResponse => ({
  operationId: 'op-1',
  draft: {
    kind: 'RECT',
    body: {
      name: 'Salon',
      ceilingHeight: 2.7,
      width: 4,
      depth: 5,
      openings: [
        { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.55, swing: 'INWARD_LEFT' },
        { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 0.5, swing: 'NONE' },
        { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 2.3, swing: 'NONE' },
      ],
      ...(structures.length > 0 ? { structures } : {}),
    },
  },
  document: {} as AiRoomDraftResponse['document'],
  summary: 'Salon · 4,00 × 5,00 m (20,0 m²) · tavan 2,70 m · 1 kapı, 2 pencere',
  assumptions: [
    { code: 'CEILING_DEFAULT', params: { value: 2.7 } },
    { code: 'OPENING_DISTRIBUTED', params: { wall: 'S', count: 2 } },
    { code: 'NOT_A_KNOWN_ASSUMPTION' },
  ],
  warnings: [
    { code: 'OPENING_DROPPED', params: { type: 'WINDOW', wall: 1, reason: 'NO_FREE_SPACE' } },
    { code: 'UNSUPPORTED', params: {} },
    { code: 'NOT_A_KNOWN_WARNING' },
  ],
  notes: ['Balkon çizilemedi.'],
});

const lShape = [
  [0, 0],
  [5, 0],
  [5, 2],
  [3, 2],
  [3, 4],
  [0, 4],
] as [number, number][];
const polygonDraft: AiRoomDraftResponse = {
  ...rectDraft(),
  draft: {
    kind: 'POLYGON',
    body: {
      name: 'L oda',
      ceilingHeight: 2.5,
      floorPolygon: lShape,
      openings: [
        { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 2, swing: 'INWARD_LEFT' },
      ],
    },
  },
  summary: 'L oda · 16,0 m²',
  assumptions: [],
  warnings: [],
  notes: [],
};

async function mount(url = '/rooms/new/configurator') {
  await i18n.changeLanguage('tr');
  fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const handler = routes[`${init?.method ?? 'GET'} ${path}`];
    if (!handler) throw new Error(`unexpected request ${init?.method ?? 'GET'} ${path}`);
    return handler(init?.body ? JSON.parse(String(init.body)) : undefined);
  });
  vi.stubGlobal('fetch', fetcher);
  const router = createMemoryRouter(
    [
      { path: '/rooms/new/configurator', element: <RoomConfiguratorPage /> },
      { path: '/editor/:id', element: <p>editor-opened</p> },
    ],
    { initialEntries: [url] },
  );
  container = document.createElement('div');
  document.body.append(container);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc!}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  return router;
}

const setValue = async (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  const proto = Object.getPrototypeOf(element) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};
const textbox = () => container.querySelector<HTMLTextAreaElement>('textarea')!;
const buttonByText = (text: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;
const inputByLabel = (label: string) => {
  const l = [...container.querySelectorAll('label')].find((x) => x.textContent?.startsWith(label))!;
  return document.getElementById(l.htmlFor) as HTMLInputElement;
};
const click = async (element: Element) => {
  await act(async () => {
    (element as HTMLElement).click();
  });
};
const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};
const askAi = async (text = '4x5 salon, kuzeyde kapı, güneyde iki pencere') => {
  await setValue(textbox(), text);
  await click(buttonByText('AI ile doldur'));
  await flush();
};
const calls = (key: string) => fetcher.mock.calls.filter(([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${String(url).replace('/api/v1', '')}` === key);

beforeEach(() => {
  me.aiEnabled = true;
  routes = {};
  useAuthStore.setState({ accessToken: 'test.token', principal: null });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  qc?.clear();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});

it('hides the AI card when the plan has no AI', async () => {
  me.aiEnabled = false;
  await mount();
  expect(container.querySelector('[data-testid="ai-room-draft"]')).toBeNull();
  expect(container.querySelector('textarea')).toBeNull();
});

it('focuses the text box for ?ai=1 and only enables the button for 3-2000 characters', async () => {
  await mount('/rooms/new/configurator?ai=1');
  expect(document.activeElement).toBe(textbox());
  expect(textbox().maxLength).toBe(2000);
  expect(buttonByText('AI ile doldur').disabled).toBe(true);
  await setValue(textbox(), 'ab');
  expect(buttonByText('AI ile doldur').disabled).toBe(true);
  await setValue(textbox(), 'abc');
  expect(buttonByText('AI ile doldur').disabled).toBe(false);
  expect(container.textContent).toContain('3 / 2000 karakter');
  await setValue(textbox(), 'a'.repeat(2000));
  expect(buttonByText('AI ile doldur').disabled).toBe(false);
  expect(container.textContent).toContain('2000 / 2000 karakter');
});

it('pre-fills the quick mode from a rectangle draft, sends text/locale/units, and saves with structures', async () => {
  routes['POST /rooms/ai/draft'] = () => json(rectDraft([column, partition]));
  routes['POST /rooms/rect'] = () => json({ id: 'room-1', name: 'Salon' }, 201);
  routes['POST /designs'] = () => json({ id: 'design-1' }, 201);
  const router = await mount();
  await setValue(container.querySelector('select')!, 'cm');
  await askAi('  400x500 salon  ');

  expect(calls('POST /rooms/ai/draft')).toHaveLength(1);
  expect(JSON.parse(String(calls('POST /rooms/ai/draft')[0]![1]!.body))).toEqual({
    text: '400x500 salon',
    locale: 'tr',
    units: 'cm',
  });
  expect(inputByLabel('Oda adı').value).toBe('Salon');
  expect(inputByLabel('Genişlik (cm)').value).toBe('400');
  expect(inputByLabel('Derinlik (cm)').value).toBe('500');
  expect(inputByLabel('Tavan yüksekliği (cm)').value).toBe('270');
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Dikdörtgen');
  // Nothing was saved yet.
  expect(calls('POST /rooms/rect')).toHaveLength(0);

  const result = container.querySelector('[data-testid="ai-room-draft-result"]')!.textContent!;
  expect(result).toContain('Salon · 4,00 × 5,00 m');
  expect(result).toContain('Tavan yüksekliği belirtilmedi; 2,7 m alındı.');
  expect(result).toContain('güney üzerindeki 2 açıklık');
  expect(result).not.toContain('NOT_A_KNOWN_ASSUMPTION');
  expect(result).toContain('Pencere eklenemedi (duvarda boş yer yok).');
  expect(result).toContain('Tarifindeki bir istek bu sürümde desteklenmiyor');
  expect(result).toContain('Taslağa eklenemeyenler');
  expect(result).toContain('İstediklerinden bir kısmı taslağa eklenemedi.');
  expect(result).toContain('Balkon çizilemedi.');
  expect(result).toContain('1 kolon');
  expect(result).toContain('1 bölme duvarı');
  expect(result).toContain('Oda oluşturulduktan sonra editörde düzenlenir.');

  await click(buttonByText('Kaydet ve düzenleyiciyi aç'));
  await flush();
  const body = JSON.parse(String(calls('POST /rooms/rect')[0]![1]!.body)) as Record<string, unknown>;
  expect(body).toMatchObject({ name: 'Salon', ceilingHeight: 2.7, width: 4, depth: 5 });
  expect(body.structures).toEqual([column, partition]);
  const openings = body.openings as Record<string, unknown>[];
  expect(openings).toHaveLength(3);
  expect(openings.every((opening) => !('id' in opening))).toBe(true);
  expect(router.state.location.pathname).toBe('/editor/design-1');
});

it('pre-fills the freeform mode from a polygon draft', async () => {
  routes['POST /rooms/ai/draft'] = () => json(polygonDraft);
  routes['POST /rooms/polygon'] = () => json({ id: 'room-2', name: 'L oda' }, 201);
  routes['POST /designs'] = () => json({ id: 'design-2' }, 201);
  await mount();
  await askAi();
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Serbest çizim');
  expect(container.textContent).toContain('Alan: 16,0 m²');
  expect(inputByLabel('Oda adı').value).toBe('L oda');
  expect(inputByLabel('Tavan yüksekliği (cm)').value).toBe('250');
  expect(container.querySelector('[data-testid="ai-room-draft-structures"]')).toBeNull();
  await click(buttonByText('Kaydet ve düzenleyiciyi aç'));
  await flush();
  const body = JSON.parse(String(calls('POST /rooms/polygon')[0]![1]!.body)) as Record<string, unknown>;
  expect(body.floorPolygon).toEqual(lShape);
  expect(body).not.toHaveProperty('structures');
  expect((body.openings as unknown[]).length).toBe(1);
});

it('carries structures along when the size changes and drops the ones that no longer fit', async () => {
  routes['POST /rooms/ai/draft'] = () => json(rectDraft([column, partition]));
  routes['POST /rooms/rect'] = () => json({ id: 'room-1', name: 'Salon' }, 201);
  routes['POST /designs'] = () => json({ id: 'design-1' }, 201);
  await mount();
  await askAi();
  expect(container.querySelector('[data-testid="ai-room-draft-structures"]')!.textContent).toContain('1 kolon');

  // The column stands at z = 2.5: a 2 m deep room leaves it outside, the partition on the north wall still fits.
  await setValue(inputByLabel('Derinlik (cm)'), '200');
  const area = container.querySelector('[data-testid="ai-room-draft-structures"]')!;
  const chips = [...area.querySelectorAll('li')].map((chip) => chip.textContent);
  expect(chips).toEqual(['1 bölme duvarı']);
  expect(area.textContent).toContain('1 kolon veya bölme duvarı odaya sığmadı, kaldırıldı.');
  await click(buttonByText('Kaydet ve düzenleyiciyi aç'));
  await flush();
  const body = JSON.parse(String(calls('POST /rooms/rect')[0]![1]!.body)) as { structures: RoomStructure[] };
  expect(body.structures.map((s) => s.id)).toEqual(['ai-structure-2']);
});

it('drops every structure that no longer fits and sends none', async () => {
  routes['POST /rooms/ai/draft'] = () => json(rectDraft([column]));
  routes['POST /rooms/rect'] = () => json({ id: 'room-1', name: 'Salon' }, 201);
  routes['POST /designs'] = () => json({ id: 'design-1' }, 201);
  await mount();
  await askAi();
  await setValue(inputByLabel('Derinlik (cm)'), '200');
  expect(container.querySelector('[data-testid="ai-room-draft-structures"]')!.textContent).toContain(
    'odaya sığmadı, kaldırıldı',
  );
  await click(buttonByText('Kaydet ve düzenleyiciyi aç'));
  await flush();
  expect(JSON.parse(String(calls('POST /rooms/rect')[0]![1]!.body))).not.toHaveProperty('structures');
});

it('asks before overwriting edits and does not call the API until confirmed', async () => {
  routes['POST /rooms/ai/draft'] = () => json(rectDraft());
  await mount();
  await setValue(inputByLabel('Oda adı'), 'Benim odam');
  await askAi();
  expect(calls('POST /rooms/ai/draft')).toHaveLength(0);
  expect(container.textContent).toContain('değişikliklerin üzerine yazılacak');
  await click(buttonByText('Vazgeç'));
  expect(container.textContent).not.toContain('değişikliklerin üzerine yazılacak');
  expect(inputByLabel('Oda adı').value).toBe('Benim odam');

  await click(buttonByText('AI ile doldur'));
  await click(buttonByText('Üzerine yaz'));
  await flush();
  expect(calls('POST /rooms/ai/draft')).toHaveLength(1);
  expect(inputByLabel('Oda adı').value).toBe('Salon');

  // Freshly filled = nothing to lose: the next draft goes straight out.
  await click(buttonByText('AI ile doldur'));
  await flush();
  expect(calls('POST /rooms/ai/draft')).toHaveLength(2);
});

it.each([
  { code: 'AI_BUSY', status: 429, text: 'Başka bir yapay zekâ isteğin şu anda çalışıyor', retry: true },
  { code: 'AI_RATE_LIMITED', status: 429, text: 'Çok sık istek gönderdin', retry: true },
  { code: 'AI_UNAVAILABLE', status: 503, text: 'Yapay zekâ şu anda yanıt vermiyor', retry: true },
  { code: 'AI_NOT_CONFIGURED', status: 503, text: 'Yapay zekâ özelliği şu anda kullanılamıyor', retry: false },
  { code: 'AI_BUDGET_EXCEEDED', status: 503, text: 'bu ay için geçici olarak kapalı', retry: false },
  { code: 'AI_DAILY_LIMIT', status: 429, text: 'Bugünkü yapay zekâ hakkın doldu', retry: false },
  { code: 'AI_DRAFT_LIMIT', status: 429, text: 'Bugün için oda taslağı hakkın doldu', retry: false },
  { code: 'AI_USER_BUDGET_EXCEEDED', status: 429, text: 'Bu ayki yapay zekâ kullanım sınırına ulaştın', retry: false },
  { code: 'AI_REFUSAL', status: 422, text: 'oda taslağı hazırlanamadı', retry: false },
  { code: 'AI_OUTPUT_FAILED', status: 502, text: 'geçerli bir yanıt veremedi', retry: true },
  { code: 'AI_TIMEOUT', status: 504, text: 'Yanıt çok uzun sürdü', retry: true },
  { code: 'AI_INPUT_TOO_LARGE', status: 422, text: 'Açıklama çok uzun', retry: false },
  { code: 'QUOTA_EXCEEDED', status: 403, text: 'Oda limitin dolmuş', retry: false },
  { code: 'SOMETHING_NEW', status: 500, text: 'Bir şeyler ters gitti', retry: false },
])('maps the $code error to friendly Turkish (retry offered: $retry)', async ({ code, status, text, retry }) => {
  routes['POST /rooms/ai/draft'] = () => aiError(status, code);
  await mount();
  await askAi();
  const alert = container.querySelector('[data-testid="ai-room-draft"] [role="alert"]')!;
  expect(alert.textContent).toContain(text);
  expect(alert.textContent).not.toContain('Provider text');
  expect(container.querySelector('[data-testid="ai-room-draft-result"]')).toBeNull();
  expect(!![...alert.querySelectorAll('button')].find((b) => b.textContent === 'Tekrar dene')).toBe(retry);
  // The form was not touched.
  expect(inputByLabel('Genişlik (cm)').value).toBe('420');
});

it('lists the reasons of an invalid draft and retries a busy request with the same body', async () => {
  routes['POST /rooms/ai/draft'] = () =>
    aiError(422, 'ROOM_DRAFT_INVALID', [{ code: 'RECT_DIMS' }, { code: 'WALL_REF' }, { code: 'UNKNOWN_ONE' }]);
  await mount();
  await askAi('çok büyük bir salon');
  let alert = container.querySelector('[data-testid="ai-room-draft"] [role="alert"]')!;
  expect(alert.textContent).toContain('Bu tarifle geçerli bir oda çıkaramadım');
  expect(alert.textContent).toContain('Genişlik ve derinlik 1–30 m arasında olmalı.');
  expect(alert.textContent).toContain('duvar anlaşılamadı');
  expect(alert.querySelectorAll('li')).toHaveLength(2);
  expect(alert.querySelector('button')).toBeNull();

  routes['POST /rooms/ai/draft'] = () => aiError(429, 'AI_BUSY');
  await click(buttonByText('AI ile doldur'));
  await flush();
  routes['POST /rooms/ai/draft'] = () => json(rectDraft());
  alert = container.querySelector('[data-testid="ai-room-draft"] [role="alert"]')!;
  await click([...alert.querySelectorAll('button')].find((b) => b.textContent === 'Tekrar dene')!);
  await flush();
  const requests = calls('POST /rooms/ai/draft').map(([, init]) => (init as RequestInit).body);
  expect(requests).toHaveLength(3);
  expect(requests[2]).toBe(requests[1]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(inputByLabel('Oda adı').value).toBe('Salon');
});

it('shows a generic message with retry when the network fails', async () => {
  await mount();
  routes['POST /rooms/ai/draft'] = () => {
    throw new TypeError('Failed to fetch');
  };
  await askAi();
  const alert = container.querySelector('[data-testid="ai-room-draft"] [role="alert"]')!;
  expect(alert.textContent).toContain('Bir şeyler ters gitti');
  expect(alert.textContent).toContain('Tekrar dene');
});

it('renders the English strings', async () => {
  routes['POST /rooms/ai/draft'] = () => aiError(429, 'AI_DRAFT_LIMIT');
  await mount();
  await act(async () => {
    await i18n.changeLanguage('en');
  });
  expect(container.textContent).toContain('Describe your room');
  await setValue(textbox(), 'a 4 by 5 living room');
  await click(buttonByText('Fill with AI'));
  await flush();
  expect(container.querySelector('[role="alert"]')!.textContent).toContain("used today's room drafts");
  expect(JSON.parse(String(calls('POST /rooms/ai/draft')[0]![1]!.body)).locale).toBe('en');
});

// ---- AI-04/05 web review fixes (W1-W4) ----

/** A request that stays open until `release` is called. */
const gate = () => {
  let release!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
const windowCards = () => [...container.querySelectorAll('p.font-medium')].filter((p) => /^\d+\. Pencere$/.test(p.textContent ?? ''));

it('W1: retry re-asks before overwriting edits and sends the current text', async () => {
  routes['POST /rooms/ai/draft'] = () => aiError(429, 'AI_BUSY');
  await mount();
  await askAi('eski tarif');
  await setValue(inputByLabel('Oda adı'), 'Benim odam');
  await setValue(textbox(), 'yeni tarif 4x5');
  routes['POST /rooms/ai/draft'] = () => json(rectDraft());
  const retry = () =>
    [...container.querySelectorAll('[data-testid="ai-room-draft"] [role="alert"] button')].find(
      (b) => b.textContent === 'Tekrar dene',
    )!;
  await click(retry());
  await flush();
  // Edits exist: the overwrite question comes first, nothing was sent yet (only the first failed call).
  expect(calls('POST /rooms/ai/draft')).toHaveLength(1);
  expect(container.textContent).toContain('değişikliklerin üzerine yazılacak');
  expect(inputByLabel('Oda adı').value).toBe('Benim odam');
  await click(buttonByText('Üzerine yaz'));
  await flush();
  const requests = calls('POST /rooms/ai/draft').map(([, init]) => JSON.parse(String((init as RequestInit).body)) as { text: string });
  expect(requests.map((r) => r.text)).toEqual(['eski tarif', 'yeni tarif 4x5']);
  expect(inputByLabel('Oda adı').value).toBe('Salon');
});

it('W1: retry with an untouched form and an edited text goes straight out with the new text; invalid text disables it', async () => {
  routes['POST /rooms/ai/draft'] = () => aiError(504, 'AI_TIMEOUT');
  await mount();
  await askAi('eski tarif');
  const retry = () =>
    [...container.querySelectorAll('[data-testid="ai-room-draft"] [role="alert"] button')].find(
      (b) => b.textContent === 'Tekrar dene',
    ) as HTMLButtonElement;
  await setValue(textbox(), 'ab');
  expect(retry().disabled).toBe(true);
  await setValue(textbox(), 'daha iyi tarif');
  routes['POST /rooms/ai/draft'] = () => json(rectDraft());
  await click(retry());
  await flush();
  const requests = calls('POST /rooms/ai/draft').map(([, init]) => JSON.parse(String((init as RequestInit).body)) as { text: string });
  expect(requests.map((r) => r.text)).toEqual(['eski tarif', 'daha iyi tarif']);
  expect(inputByLabel('Oda adı').value).toBe('Salon');
});

it('W2: the form is locked while a draft is pending, so the answer cannot overwrite later edits', async () => {
  const pending = gate();
  routes['POST /rooms/ai/draft'] = () => pending.promise as unknown as Response;
  await mount();
  await setValue(textbox(), '4x5 salon');
  await click(buttonByText('AI ile doldur'));
  await flush();
  const fieldset = container.querySelector('fieldset')!;
  expect(fieldset.disabled).toBe(true);
  expect(fieldset.hasAttribute('inert')).toBe(true);
  expect(inputByLabel('Oda adı').matches(':disabled')).toBe(true);
  expect(inputByLabel('Genişlik (cm)').matches(':disabled')).toBe(true);
  expect(container.querySelector<HTMLButtonElement>('[role="tab"]')!.matches(':disabled')).toBe(true);
  expect(textbox().disabled).toBe(true);
  expect(buttonByText('Kaydet ve düzenleyiciyi aç').disabled).toBe(true);

  await act(async () => {
    pending.release(json(rectDraft()));
  });
  await flush();
  expect(container.querySelector('fieldset')!.disabled).toBe(false);
  expect(container.querySelector('fieldset')!.hasAttribute('inert')).toBe(false);
  expect(inputByLabel('Oda adı').value).toBe('Salon');
  expect(textbox().disabled).toBe(false);
});

it('W2: the form unlocks again when the request fails', async () => {
  const pending = gate();
  routes['POST /rooms/ai/draft'] = () => pending.promise as unknown as Response;
  await mount();
  await askAi();
  expect(container.querySelector('fieldset')!.disabled).toBe(true);
  await act(async () => {
    pending.release(aiError(503, 'AI_UNAVAILABLE'));
  });
  await flush();
  expect(container.querySelector('fieldset')!.disabled).toBe(false);
});

it('W3: switching mode marks the draft structures as not applied and says so; switching back restores them', async () => {
  routes['POST /rooms/ai/draft'] = () => json(rectDraft([column, partition]));
  routes['POST /rooms/polygon'] = () => json({ id: 'room-2', name: 'Salon' }, 201);
  await mount();
  await askAi();
  expect(container.querySelector('[data-testid="ai-room-draft-hidden"]')).toBeNull();
  expect(container.querySelector('[data-testid="ai-room-draft-structures"]')!.textContent).toContain('1 kolon');

  const tab = (label: string) => [...container.querySelectorAll('[role="tab"]')].find((x) => x.textContent?.startsWith(label))!;
  await click(tab('Serbest çizim'));
  const hidden = container.querySelector('[data-testid="ai-room-draft-hidden"]')!;
  expect(hidden.textContent).toContain('2 kolon veya bölme duvarı');
  expect(hidden.textContent).toContain('“Dikdörtgen (hızlı)” modunda');
  expect(hidden.textContent).toContain('kaydedilmeyecek');
  expect(container.querySelector('[data-testid="ai-room-draft-structures"]')).toBeNull();

  await click(tab('Dikdörtgen'));
  expect(container.querySelector('[data-testid="ai-room-draft-hidden"]')).toBeNull();
  expect(container.querySelector('[data-testid="ai-room-draft-structures"]')!.textContent).toContain('1 kolon');
});

const windowedPolygon: AiRoomDraftResponse = {
  ...polygonDraft,
  draft: {
    kind: 'POLYGON',
    body: {
      name: 'L oda',
      ceilingHeight: 2.5,
      floorPolygon: lShape,
      openings: [
        { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 2, swing: 'INWARD_LEFT' },
        { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 3.5, swing: 'NONE' },
        { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 0.3, swing: 'NONE' },
      ],
    },
  },
};

it('W4: editing one edge length keeps AI openings that still fit and drops the one that no longer does', async () => {
  routes['POST /rooms/ai/draft'] = () => json(windowedPolygon);
  routes['POST /rooms/polygon'] = () => json({ id: 'room-2', name: 'L oda' }, 201);
  routes['POST /designs'] = () => json({ id: 'design-2' }, 201);
  await mount();
  await askAi();
  expect(container.querySelectorAll('[aria-label="Açıklığı kaldır"]')).toHaveLength(3);

  const dimension = [...container.querySelectorAll('svg text')].find((x) => /^5[.,]00/.test(x.textContent ?? ''))!;
  await act(async () => {
    dimension.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  const input = inputByLabel('1. duvar uzunluğu (cm)');
  await setValue(input, '400');
  await act(async () => {
    input.focus();
    input.blur();
  });
  // The 3.5 m window on the shortened wall no longer fits; door and the window on another wall stay.
  expect(container.querySelectorAll('[aria-label="Açıklığı kaldır"]')).toHaveLength(2);
  await click(buttonByText('Kaydet ve düzenleyiciyi aç'));
  await flush();
  const body = JSON.parse(String(calls('POST /rooms/polygon')[0]![1]!.body)) as {
    floorPolygon: number[][];
    openings: { wallIndex: number; type: string }[];
  };
  expect(body.floorPolygon[1]).toEqual([4, 0]);
  expect(body.openings.map((o) => [o.wallIndex, o.type])).toEqual([
    [0, 'DOOR'],
    [2, 'WINDOW'],
  ]);
});

it('PRO-V2-14: selecting a wall and leaving its length alone changes nothing: hand-placed openings and the millimetres stay', async () => {
  const exact = structuredClone(windowedPolygon);
  if (exact.draft.kind !== 'POLYGON') throw new Error('polygon fixture');
  exact.draft.body.floorPolygon = [[0, 0], [5.004, 0], [5.004, 2], [3, 2], [3, 4], [0, 4]];
  routes['POST /rooms/ai/draft'] = () => json(exact);
  routes['POST /rooms/polygon'] = () => json({ id: 'room-2', name: 'L oda' }, 201);
  routes['POST /designs'] = () => json({ id: 'design-2' }, 201);
  await mount();
  await askAi();
  // One more door by hand, on wall 1's hit line.
  await click(buttonByText('Kapı'));
  const hits = container.querySelectorAll('[data-testid="plan-panel"] line.cursor-pointer');
  await act(async () => { hits[3]!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  const cards = () => container.querySelectorAll('[data-testid="opening-card"]').length;
  expect(cards()).toBe(4);

  const dimension = [...container.querySelectorAll('svg text')].find((x) => /^5[.,]00/.test(x.textContent ?? ''))!;
  await act(async () => { dimension.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  const input = inputByLabel('1. duvar uzunluğu (cm)');
  expect(input.value).toBe('500');
  await act(async () => { input.focus(); input.blur(); });
  expect(cards()).toBe(4);

  // Typing a length applies it once; leaving the field again with the same text is no second change.
  await setValue(input, '520.4');
  await act(async () => { input.focus(); input.blur(); });
  const after = cards();
  await act(async () => { hits[3]!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(cards()).toBe(after + 1);
  await act(async () => { input.focus(); input.blur(); });
  expect(cards()).toBe(after + 1);
});

it('PRO-V2-14: an untouched wall length saves the drawn outline as it is', async () => {
  const exact = structuredClone(windowedPolygon);
  if (exact.draft.kind !== 'POLYGON') throw new Error('polygon fixture');
  exact.draft.body.floorPolygon = [[0, 0], [5.004, 0], [5.004, 2], [3, 2], [3, 4], [0, 4]];
  routes['POST /rooms/ai/draft'] = () => json(exact);
  routes['POST /rooms/polygon'] = () => json({ id: 'room-2', name: 'L oda' }, 201);
  routes['POST /designs'] = () => json({ id: 'design-2' }, 201);
  await mount();
  await askAi();
  const dimension = [...container.querySelectorAll('svg text')].find((x) => /^5[.,]00/.test(x.textContent ?? ''))!;
  await act(async () => { dimension.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  const input = inputByLabel('1. duvar uzunluğu (cm)');
  await act(async () => { input.focus(); input.blur(); });
  await click(buttonByText('Kaydet ve düzenleyiciyi aç'));
  await flush();
  const body = JSON.parse(String(calls('POST /rooms/polygon')[0]![1]!.body)) as { floorPolygon: number[][] };
  expect(body.floorPolygon[1]).toEqual([5.004, 0]);
});

it('W4: "Pencereyi kaldır" removes one window at a time and each window card can be removed alone', async () => {
  routes['POST /rooms/ai/draft'] = () => json(rectDraft());
  await mount();
  await askAi();
  expect(windowCards()).toHaveLength(2);
  // With several windows each card gets its own remove button.
  expect(container.querySelectorAll('[aria-label="Açıklığı kaldır"]')).toHaveLength(2);
  await click(container.querySelector('[aria-label="Açıklığı kaldır"]')!);
  expect(windowCards()).toHaveLength(1);
  // A single window: no per-card button, the toggle behaves as before.
  expect(container.querySelector('[aria-label="Açıklığı kaldır"]')).toBeNull();
  await click(buttonByText('Pencereyi kaldır'));
  expect(windowCards()).toHaveLength(0);
  expect(buttonByText('Pencere ekle')).toBeDefined();

});

it('W4: the toggle drops only the last of several windows', async () => {
  routes['POST /rooms/ai/draft'] = () => json(rectDraft());
  await mount();
  await askAi();
  await click(buttonByText('Pencereyi kaldır'));
  expect(windowCards()).toHaveLength(1);
  const offsets = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')]
    .filter((x) => x.min === '0')
    .map((x) => x.value);
  // The first window (offset 50 cm) is the one that stays.
  expect(offsets).toContain('50');
  expect(offsets).not.toContain('230');
});


it('preserves separate outward balcony and inward normal door swings when applying and saving an AI draft', async () => {
  const response = rectDraft();
  response.draft.body.openings = [
    { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'OUTWARD_LEFT' },
    { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
  ];
  routes['POST /rooms/ai/draft'] = () => json(response);
  routes['POST /rooms/rect'] = () => json({ id: 'room-1', name: 'Salon' }, 201);
  routes['POST /designs'] = () => json({ id: 'design-1' }, 201);
  await mount();
  await askAi('6x7 living room, two doors, one for balcony opens outwards and one for normal door inward left, one normal window');
  expect(calls('POST /rooms/rect')).toHaveLength(0);
  await click(buttonByText('Kaydet ve düzenleyiciyi aç'));
  await flush();
  const body = JSON.parse(String(calls('POST /rooms/rect')[0]![1]!.body));
  expect(body.openings.map((o: { swing: string }) => o.swing)).toEqual(['OUTWARD_LEFT', 'INWARD_LEFT']);
});

it('numbers doors and windows on the plan and the cards, and links the two (focus and tap)', async () => {
  routes['POST /rooms/ai/draft'] = () => json(rectDraft());
  await mount();
  await askAi();
  const cards = [...container.querySelectorAll('[data-testid="opening-card"]')];
  const groups = [...container.querySelectorAll('svg g[data-opening-id]')];
  expect(cards.length).toBeGreaterThanOrEqual(2);
  expect(groups).toHaveLength(cards.length);
  expect(cards[0]!.querySelector('p.font-medium')!.textContent).toMatch(/^1\. /);
  expect(groups.map((g) => g.querySelector('text')?.textContent)).toEqual(cards.map((_, index) => String(index + 1)));

  // Editing card 2 emphasises opening 2 on the plan, and only that one.
  await act(async () => {
    cards[1]!.querySelector<HTMLElement>('select')!.focus();
  });
  expect(groups[1]!.getAttribute('data-active')).toBe('true');
  expect(groups[0]!.hasAttribute('data-active')).toBe(false);
  expect(cards[1]!.getAttribute('data-active')).toBe('true');

  // Tapping opening 1 on the plan brings its card into view and focuses its first field.
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  const hit = container.querySelector(`[data-testid="plan-opening-${groups[0]!.getAttribute('data-opening-id')}"]`)!;
  await act(async () => {
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(cards[0]!.querySelector('select'));
  expect(groups[0]!.getAttribute('data-active')).toBe('true');
  expect(groups[1]!.hasAttribute('data-active')).toBe(false);
});

it('pins the plan beside the opening cards, and on narrow screens only once there are openings to edit', async () => {
  await mount();
  const panel = () => container.querySelector('[data-testid="plan-panel"]')!;
  // Quick mode always has openings: sticky on every width.
  expect(panel().className).toContain('lg:sticky');
  expect(panel().className).toContain('top-[3.6rem]');
  // Freeform before the room is closed: only the wide-screen column is pinned, the drawing grid scrolls on phones.
  await click([...container.querySelectorAll('[role="tab"]')].find((x) => x.textContent?.includes('Serbest çizim'))!);
  expect(panel().className).toContain('lg:sticky');
  expect(panel().className).not.toContain('top-[3.6rem]');
});

it('freeform drawing shows each finished wall length, a live line with its length, and a close hint', async () => {
  await mount();
  await click([...container.querySelectorAll('[role="tab"]')].find((x) => x.textContent?.includes('Serbest çizim'))!);
  const svg = container.querySelector<SVGSVGElement>('[data-testid="freeform-grid"]')!;
  // 600x480 box: one client pixel is one grid unit, 50 units are one metre.
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 480, right: 600, bottom: 480, x: 0, y: 0, toJSON: () => ({}) });
  const at = async (type: string, x: number, y: number) => {
    await act(async () => {
      svg.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
    });
  };
  const tapAt = async (x: number, y: number) => {
    await at('pointermove', x, y);
    await at('click', x, y);
  };

  expect(container.querySelector('[data-testid="freeform-live-line"]')).toBeNull();
  await tapAt(100, 100);
  // One corner: nothing to measure yet, but the live line already follows the pointer.
  await at('pointermove', 300, 100);
  expect(container.querySelector('[data-testid="freeform-live-line"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="freeform-live-length"]')!.textContent).toContain('4.00');

  await tapAt(300, 100);
  expect(container.querySelectorAll('[data-testid="freeform-edge-length"]')).toHaveLength(1);
  expect(container.querySelector('[data-testid="freeform-edge-length"]')!.textContent).toContain('4.00');

  await tapAt(300, 300);
  await at('pointermove', 105, 105);
  // Close to the first corner: the live line snaps to it and the close ring shows.
  expect(container.querySelector('[data-testid="freeform-close-hint"]')).not.toBeNull();

  await at('pointerout', 0, 0);
  expect(container.querySelector('[data-testid="freeform-live-line"]')).toBeNull();
});

it('keeps the door/window type picker with the pinned plan and adds the picked type on a wall tap', async () => {
  await mount();
  await click([...container.querySelectorAll('[role="tab"]')].find((x) => x.textContent?.includes('Serbest çizim'))!);
  const svg = container.querySelector<SVGSVGElement>('[data-testid="freeform-grid"]')!;
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 480, right: 600, bottom: 480, x: 0, y: 0, toJSON: () => ({}) });
  expect(container.querySelector('[data-testid="opening-tools"]')).toBeNull();
  for (const [x, y] of [[100, 100], [300, 100], [300, 300], [100, 300], [100, 100]] as const) {
    await act(async () => {
      svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
    });
  }
  const panel = container.querySelector('[data-testid="plan-panel"]')!;
  const tools = panel.querySelector('[data-testid="opening-tools"]')!;
  expect([...tools.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Kapı', 'Pencere']);
  // The opening cards' section no longer carries the picker.
  expect(container.querySelectorAll('[data-testid="opening-tools"]')).toHaveLength(1);

  await click([...tools.querySelectorAll('button')].find((b) => b.textContent === 'Pencere')!);
  // The wall hit areas are the transparent lines drawn over every wall of the closed plan.
  const wallHit = panel.querySelector('line.cursor-pointer')!;
  await act(async () => {
    wallHit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  const cards = [...container.querySelectorAll('[data-testid="opening-card"] p.font-medium')].map((p) => p.textContent);
  expect(cards).toEqual(['1. Pencere']);
});

it('places a tapped door where it was tapped, moves to a free gap when taken, and refuses when the wall is full', async () => {
  await mount();
  await click([...container.querySelectorAll('[role="tab"]')].find((x) => x.textContent?.includes('Serbest çizim'))!);
  const grid = container.querySelector<SVGSVGElement>('[data-testid="freeform-grid"]')!;
  const box = { left: 0, top: 0, width: 600, height: 480, right: 600, bottom: 480, x: 0, y: 0, toJSON: () => ({}) };
  grid.getBoundingClientRect = () => box;
  // A 4 x 4 m room: (2,2) (6,2) (6,6) (2,6) at 50 px per metre.
  for (const [x, y] of [[100, 100], [300, 100], [300, 300], [100, 300], [100, 100]] as const) {
    await act(async () => {
      grid.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
    });
  }
  const plan = container.querySelector('[data-testid="plan-panel"] svg')!;
  (plan as SVGSVGElement).getBoundingClientRect = () => box;
  // The plan is fitted into 600 x 480 with 42 px padding: 99 px per metre, wall 1 (z = 2) at y = 42, x = 99 * metres - 96.
  const tapWall1At = async (metres: number) => {
    const hit = container.querySelector('[data-testid="plan-panel"] line.cursor-pointer')!;
    await act(async () => {
      hit.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 99 * (2 + metres) - 96, clientY: 42 }));
    });
  };
  const offsets = () =>
    [...container.querySelectorAll<HTMLInputElement>('[data-testid="opening-card"] input[type="number"]')]
      .filter((input) => input.min === '0')
      .map((input) => input.value);

  await tapWall1At(1); // 0.9 m door centred 1 m along the wall
  expect(offsets()).toEqual(['55']);
  await tapWall1At(1); // that spot is taken: the nearest free gap instead (the wall's centre)
  expect(offsets()).toEqual(['55', '155']);
  await tapWall1At(1); // the next gap that fits
  expect(offsets()).toEqual(['55', '155', '250']);
  expect(container.querySelector('[data-testid="opening-notice"]')).toBeNull();
  await tapWall1At(3.5); // 4 m wall, no 0.9 m gap left: nothing is added and the user is told why
  expect(offsets()).toEqual(['55', '155', '250']);
  expect(container.querySelector('[data-testid="opening-notice"]')!.textContent).toContain('1. duvarda boş yer yok');
});

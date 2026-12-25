// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as Client from '../api/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { click, flush, mount } from '../buildings/testkit';
import { PLAN_ACK_KEY, resetPlanExportAck } from '../rooms/planExport';
import { testI18n } from '../test-i18n';
import { HomeDesignPage } from './HomeDesignPage';

type Call = { path: string; method?: string };
const state = vi.hoisted(() => ({ supported: true, furniture: true, api: undefined as unknown as (path: string, options?: { method?: string }) => Promise<unknown> }));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: (path: string, options?: { method?: string }) => state.api(path, options),
}));
vi.mock('../api/capabilities', () => ({ useServerCapability: (key: string) => ({ supported: key === 'home-design-furniture@1' ? state.supported && state.furniture : state.supported, pending: false }) }));
vi.mock('../rooms/HomeOverview', () => ({
  default: ({ state: stage, onStateChange, contents }: { state: { stage: string; levelId: string | null }; onStateChange: (s: unknown) => void; contents?: { levelId?: string } | null }) => (
    <div data-testid="overview" data-stage={stage.stage} data-level={stage.levelId ?? ''} data-contents={contents?.levelId ?? ''}>
      <button type="button" onClick={() => onStateChange({ stage: 'level', levelId: 'l1', spaceId: null })}>nav-level-l1</button>
    </div>
  ),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, levelId: string, name: string, x = 0) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [] },
});
const home = () => ({
  id: 'h1', name: 'My flat', customName: null, updatedAt: '2026-10-10T00:00:00Z',
  levels: [{ id: 'l1', name: 'Zemin', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Üst', elevation: 3, sortOrder: 1 }],
  spaces: [space('s-a', 'l1', 'Salon'), space('s-b', 'l1', 'Mutfak', 5), space('s-c', 'l2', 'Yatak')],
  connections: [],
});
const set = () => ({
  id: 'set1', homeId: 'h1', name: 'Yaz', createdAt: '2026-11-16T00:00:00Z', updatedAt: '2026-11-16T00:00:00Z',
  members: [{ roomId: 'room-s-a', spaceId: 's-a', designId: 'd-a', version: 1, itemCount: 4, updatedAt: '2026-11-16T00:00:00Z', thumbnailUrl: null }],
});
const costBody = () => ({
  homeDesignId: 'set1', currency: 'TRY', total: 15500, itemCount: 3,
  rooms: [
    { roomId: 'room-s-a', spaceId: 's-a', designId: 'd-a', itemCount: 2, total: 10000 },
    { roomId: 'room-s-b', spaceId: 's-b', designId: 'd-b', itemCount: 1, total: 5500 },
  ],
  vendors: [
    { vendorId: 'v1', vendorSlug: 'v-one', companyName: 'Vendor One', itemCount: 2, subtotal: 11500, acceptsInquiries: true },
    { vendorId: 'v2', vendorSlug: 'v-two', companyName: 'Vendor Two', itemCount: 1, subtotal: 4000, acceptsInquiries: false },
  ],
  lines: [
    { productId: 'p1', name: 'Koltuk', variantName: null, vendorId: 'v1', unitPrice: 5750, quantity: 2, subtotal: 11500, roomIds: ['room-s-a', 'room-s-b'] },
    { productId: 'p2', name: 'Masa', variantName: 'Meşe', vendorId: 'v2', unitPrice: 4000, quantity: 1, subtotal: 4000, roomIds: ['room-s-b'] },
  ],
  surfaceLines: [], configuredLines: [], runLines: [], unpriced: ['i9'],
});

let calls: Call[];
let ensureError: unknown;
beforeEach(() => {
  calls = [];
  ensureError = undefined;
  state.supported = true;
  state.furniture = true;
  state.api = async (path, options) => {
    calls.push({ path, method: options?.method });
    if (path === '/homes/h1') return home();
    if (path === '/home-designs/set1') return set();
    if (path.startsWith('/home-designs/set1/cost')) return costBody();
    if (path.startsWith('/home-designs/set1/contents')) return { levelId: new URL(path, 'http://x').searchParams.get('levelId'), boxes: [] };
    if (options?.method === 'PUT') {
      if (ensureError) throw ensureError;
      return { roomId: path.split('/').pop(), spaceId: 's', designId: 'd-new', version: 1, itemCount: 0, updatedAt: '', thumbnailUrl: null };
    }
    throw new Error(`unexpected ${path}`);
  };
});
afterEach(() => { document.body.innerHTML = ''; });

const routes = [
  { path: '/homes/:id/designs/:setId', element: <HomeDesignPage /> },
  { path: '/homes/:id', element: <p>home page</p> },
  { path: '/editor/:id', element: <p data-testid="editor-page">editor</p> },
];
const mountPage = () => mount(routes, '/homes/h1/designs/set1', 'tr');
const q = (el: Element, id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const costCalls = () => calls.filter((c) => c.path.startsWith('/home-designs/set1/cost')).map((c) => c.path);
const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('HomeDesignPage', () => {
  it('says so when the server does not publish home-design@1', async () => {
    state.supported = false;
    const { element, done } = await mountPage();
    expect(text(element)).toContain('henüz açık değil');
    expect(calls).toHaveLength(0);
    done();
  });

  it('shows the set name, the rooms by level with their design state and the overview with the set contents', async () => {
    const { element, done } = await mountPage();
    await flush();
    expect(q(element, 'home-design-title')?.textContent).toBe('Yaz');
    expect(text(q(element, 'set-room-state-room-s-a'))).toBe('Tasarım var · 4 ürün');
    expect(text(q(element, 'set-room-state-room-s-b'))).toBe('Henüz tasarım yok');
    expect(element.querySelectorAll('[data-testid^="set-room-room-"]')).toHaveLength(3);
    await click([...element.querySelectorAll('button')].find((b) => b.textContent === 'nav-level-l1') ?? null);
    await flush();
    expect(calls.map((c) => c.path)).toContain('/home-designs/set1/contents?levelId=l1');
    expect(calls.some((c) => c.path.startsWith('/homes/h1/contents'))).toBe(false);
    expect(q(element, 'overview')?.getAttribute('data-contents')).toBe('l1');
    done();
  });

  it('PRO-V1-3: "Mobilya planı" opens the plan export dialog for this set and fetches the set furniture only on download', async () => {
    const { element, done } = await mountPage();
    await flush();
    const open = q(element, 'home-design-furniture-plan');
    expect(text(open)).toBe('Mobilya planı');
    await click(open);
    await flush();
    expect(text(element.querySelector('#plan-export-title'))).toBe('Mobilya planını dışa aktar');
    expect(calls.some((c) => c.path.includes('/furniture'))).toBe(false);
    done();
  });

  it('PRO-V2-11: the ceiling plan is offered with the flag, and read for this set', async () => {
    const sheets = async () => {
      const { element, done } = await mountPage();
      await flush();
      await click(q(element, 'home-design-furniture-plan'));
      await flush();
      const select = [...element.querySelectorAll('select')].find((s) => s.querySelector('option[value="ceiling"]'));
      return { element, select, done };
    };
    const off = await sheets();
    expect(off.select).toBeUndefined();
    off.done();
    window.localStorage.setItem(PLAN_ACK_KEY, '1');
    resetPlanExportAck();
    vi.stubEnv('VITE_CEILING_PLAN', '1');
    const on = await sheets();
    await act(async () => { on.select!.value = 'ceiling'; on.select!.dispatchEvent(new Event('change', { bubbles: true })); });
    await click([...on.element.querySelectorAll('button')].find((b) => b.textContent === 'DXF indir') ?? null);
    await flush();
    expect(calls.filter((c) => c.path.includes('plan-rooms') || c.path.includes('furniture')).map((c) => c.path)).toEqual(['/home-designs/set1/plan-rooms']);
    // This server does not answer it: nothing is downloaded, and the dialog says why.
    expect(text(on.element.querySelector('[role="dialog"] [role="alert"]'))).toBe('Odaların tavan bilgisi alınamadı. Hiçbir dosya indirilmedi; yeniden dene.');
    on.done();
    vi.unstubAllEnvs();
  });

  it('PRO-V1-3: no "Mobilya planı" button when the server does not publish home-design-furniture@1', async () => {
    state.furniture = false;
    const { element, done } = await mountPage();
    await flush();
    expect(q(element, 'home-design-title')?.textContent).toBe('Yaz');
    expect(q(element, 'home-design-furniture-plan')).toBeNull();
    done();
  });

  it('"Tasarla" ensures the member first, then opens the editor with ?hd=<set>', async () => {
    const { element, router, done } = await mountPage();
    await flush();
    await click(q(element, 'set-room-design-room-s-b'));
    await flush();
    const put = calls.findIndex((c) => c.method === 'PUT');
    expect(calls[put]!.path).toBe('/home-designs/set1/members/room-s-b');
    expect(router.state.location.pathname).toBe('/editor/d-new');
    expect(router.state.location.search).toBe('?hd=set1');
    expect(q(element, 'editor-page')).not.toBeNull();
    done();
  });

  it('keeps the page and says why when ensure-member fails', async () => {
    ensureError = new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' });
    const { element, router, done } = await mountPage();
    await flush();
    await click(q(element, 'set-room-design-room-s-a'));
    await flush();
    expect(router.state.location.pathname).toBe('/homes/h1/designs/set1');
    expect(q(element, 'home-design-open-error')).not.toBeNull();
    expect((q(element, 'set-room-design-room-s-a') as HTMLButtonElement).disabled).toBe(false);
    done();
  });

  it('starts with the whole home (no rooms parameter), then a level, then chosen rooms', async () => {
    const { element, done } = await mountPage();
    await flush();
    expect(costCalls()).toEqual(['/home-designs/set1/cost']);
    expect(text(q(element, 'scope-summary'))).toBe('3 oda seçili');

    await click(q(element, 'scope-level-l1'));
    await flush();
    expect(costCalls().at(-1)).toBe('/home-designs/set1/cost?rooms=room-s-a,room-s-b');
    expect(q(element, 'scope-level-l1')?.getAttribute('aria-pressed')).toBe('true');
    expect(text(q(element, 'scope-summary'))).toBe('2 oda seçili');

    await click(q(element, 'scope-room-room-s-b')); // untick Mutfak: only Salon is left
    await flush();
    expect(costCalls().at(-1)).toBe('/home-designs/set1/cost?rooms=room-s-a');
    expect(q(element, 'scope-level-l1')?.getAttribute('aria-pressed')).toBe('false');
    expect(text(q(element, 'scope-summary'))).toBe('1 oda seçili');

    await click(q(element, 'scope-room-room-s-c')); // add Yatak
    await flush();
    expect(costCalls().at(-1)).toBe('/home-designs/set1/cost?rooms=room-s-a,room-s-c');
    done();
  });

  it('asks for no cost when no room is chosen', async () => {
    const { element, done } = await mountPage();
    await flush();
    for (const id of ['room-s-a', 'room-s-b', 'room-s-c']) await click(q(element, `scope-room-${id}`));
    await flush();
    expect(text(q(element, 'scope-summary'))).toBe('Hiç oda seçili değil.');
    expect(q(element, 'home-design-cost')).toBeNull();
    expect(costCalls()).toEqual(['/home-designs/set1/cost', '/home-designs/set1/cost?rooms=room-s-b,room-s-c', '/home-designs/set1/cost?rooms=room-s-c']);
    done();
  });

  it('cost sheet: the home total equals the sum of the room totals, lines name their rooms, vendors carry the inquiry flag, unpriced is noted', async () => {
    const { element, done } = await mountPage();
    await vi.waitFor(() => expect(q(element, 'home-design-cost')).not.toBeNull());
    const sheet = q(element, 'home-design-cost')!;
    const roomTotals = [...sheet.querySelectorAll('[data-testid="home-design-cost-room-total"]')].map((n) => text(n));
    expect(roomTotals).toEqual(['₺10.000', '₺5.500']);
    expect(text(q(sheet, 'home-design-cost-total'))).toBe('₺15.500'); // 10000 + 5500
    expect([...sheet.querySelectorAll('[data-testid="home-design-cost-room"]')].map((n) => text(n.firstElementChild))).toEqual(['Salon', 'Mutfak']);
    const lines = [...sheet.querySelectorAll('[data-testid="home-design-cost-line"]')];
    expect(lines).toHaveLength(2);
    expect(text(lines[0]!.querySelector('[data-testid="home-design-cost-line-rooms"]'))).toBe('Odalar: Salon, Mutfak');
    expect(text(lines[1]!)).toContain('Masa · Meşe');
    expect(text(lines[1]!.querySelector('[data-testid="home-design-cost-line-rooms"]'))).toBe('Odalar: Mutfak');
    const flags = [...sheet.querySelectorAll('[data-testid="home-design-cost-inquiry"]')];
    expect(flags.map((f) => f.getAttribute('data-accepts'))).toEqual(['true', 'false']);
    expect(text(flags[1]!)).toBe('Satıcı şu an talep almıyor');
    expect(text(q(sheet, 'home-design-cost-unpriced'))).toBe('1 ürünün fiyatı yok, toplama katılmadı.');
    done();
  });

  it('cost sheet: a scope without members says so', async () => {
    const base = state.api;
    state.api = async (path, options) => (path.startsWith('/home-designs/set1/cost') ? { ...costBody(), total: 0, itemCount: 0, rooms: [], vendors: [], lines: [], unpriced: [] } : base(path, options));
    const { element, done } = await mountPage();
    await vi.waitFor(() => expect(q(element, 'home-design-cost-nomembers')).not.toBeNull());
    done();
  });

  it('shows "not found" for a set that is not the user\'s', async () => {
    const base = state.api;
    state.api = async (path, options) => { if (path === '/home-designs/set1') throw new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' }); return base(path, options); };
    const { element, done } = await mountPage();
    await flush();
    expect(text(element)).toContain('Bu ev tasarımı bulunamadı.');
    done();
  });

  // A client of the test's own (the testkit's drops every query at once), to refetch and to leave and come back.
  const mountShared = async () => {
    const i18n = await testI18n('tr');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(routes, { initialEntries: ['/homes/h1/designs/set1'] });
    const element = document.createElement('div');
    document.body.appendChild(element);
    const root = createRoot(element);
    await act(async () => {
      root.render(<QueryClientProvider client={queryClient}><I18nextProvider i18n={i18n}><RouterProvider router={router} /></I18nextProvider></QueryClientProvider>);
    });
    return { element, router, queryClient, done: () => { act(() => root.unmount()); element.remove(); } };
  };
  const refetchHome = async (queryClient: QueryClient) => { await act(async () => { await queryClient.invalidateQueries({ queryKey: ['homes', 'h1'], exact: true }); }); await flush(); };

  it('drops a room deleted from the home out of "Seçili odalar" instead of asking the cost for it', async () => {
    const { element, queryClient, done } = await mountShared();
    await flush();
    await click(q(element, 'scope-room-room-s-c')); // untick Yatak: Salon + Mutfak
    expect(costCalls().at(-1)).toBe('/home-designs/set1/cost?rooms=room-s-a,room-s-b');
    const base = state.api;
    state.api = async (path, options) => {
      if (path === '/homes/h1') { const h = home(); return { ...h, spaces: h.spaces.filter((x) => x.id !== 's-b') }; }
      return base(path, options);
    };
    const mark = calls.length;
    await refetchHome(queryClient);
    await vi.waitFor(() => expect(text(q(element, 'scope-summary'))).toBe('1 oda seçili'));
    await vi.waitFor(() => expect(q(element, 'home-design-cost')).not.toBeNull());
    expect(costCalls().at(-1)).toBe('/home-designs/set1/cost?rooms=room-s-a');
    expect(calls.slice(mark).some((c) => c.path.includes('room-s-b'))).toBe(false);
    done();
  });

  it('shows the empty scope, not a request or an error, when every chosen room is gone', async () => {
    const { element, queryClient, done } = await mountShared();
    await flush();
    await click(q(element, 'scope-room-room-s-a'));
    await click(q(element, 'scope-room-room-s-c')); // only Mutfak left
    const before = costCalls().length;
    const base = state.api;
    state.api = async (path, options) => {
      if (path === '/homes/h1') { const h = home(); return { ...h, spaces: h.spaces.filter((x) => x.id !== 's-b') }; }
      return base(path, options);
    };
    await refetchHome(queryClient);
    await vi.waitFor(() => expect(text(q(element, 'scope-summary'))).toBe('Hiç oda seçili değil.'));
    expect(costCalls()).toHaveLength(before);
    expect(q(element, 'home-design-cost')).toBeNull();
    expect(q(element, 'home-design-cost-loading')).toBeNull();
    done();
  });

  it('names a room the page filtered out (invalid) by its type, never an empty row', async () => {
    const base = state.api;
    state.api = async (path, options) => {
      if (path === '/homes/h1') { const h = home(); h.spaces[1]!.room.invalid = true; h.spaces[1]!.room.name = ''; return h; }
      return base(path, options);
    };
    const { element, done } = await mountShared();
    await vi.waitFor(() => expect(q(element, 'home-design-cost')).not.toBeNull());
    const names = [...element.querySelectorAll('[data-testid="home-design-cost-room"]')].map((n) => text(n.firstElementChild));
    expect(names).toEqual(['Salon', 'Oturma odası']);
    expect(names.every((n) => n.length > 0)).toBe(true);
    done();
  });

  it('cost lines: run kinds in Turkish, configured lines, and rows that can wrap on a 390 px screen', async () => {
    const base = state.api;
    state.api = async (path, options) => (path.startsWith('/home-designs/set1/cost') ? {
      ...costBody(),
      surfaceLines: [{ target: 'FLOOR', productId: 'p3', name: 'Çok uzun adlı meşe parke koleksiyonu', variantName: null, vendorId: 'v1', unit: 'M2', unitPrice: 1235, area: 48.25, quantity: 48.25, total: 59567, roomIds: ['room-s-a'] }],
      configuredLines: [{ name: 'Gömme dolap 240 × 60', roomId: 'room-s-a' }],
      runLines: [{ kind: 'BASE', roomId: 'room-s-b' }, { kind: 'WALL' }, { kind: 'ISLAND' }],
    } : base(path, options));
    const { element, done } = await mountPage();
    await vi.waitFor(() => expect(q(element, 'home-design-cost-quote')).not.toBeNull());
    const quote = text(q(element, 'home-design-cost-quote'));
    expect(quote).toContain('Gömme dolap 240 × 60 · Salon');
    expect(quote).toContain('Alt dolap dizisi · Mutfak');
    expect(quote).toContain('Üst dolap dizisi');
    expect(quote).toContain('Mutfak dizisi');
    expect(quote).not.toMatch(/BASE|WALL|ISLAND/);
    for (const line of element.querySelectorAll('[data-testid="home-design-cost-line"]')) {
      const row = line.firstElementChild as HTMLElement;
      expect(row.className).toContain('flex-wrap');
      const name = row.firstElementChild as HTMLElement;
      expect(name.className).toContain('min-w-0');
      expect(name.className).toContain('break-words');
      expect(name.className).not.toContain('truncate');
    }
    const surface = [...element.querySelectorAll('[data-testid="home-design-cost-line"]')].find((l) => text(l).includes('parke'))!;
    expect(text(surface)).toContain('₺1.235/m² × 48,25 m²');
    expect(q(element, 'home-design-cost-csv')).not.toBeNull();
    done();
  });

  it('refetches the set, its cost and its contents when the page is opened again after the editor', async () => {
    const { element, router, done } = await mountShared();
    await flush();
    await click([...element.querySelectorAll('button')].find((b) => b.textContent === 'nav-level-l1') ?? null);
    await flush();
    const count = (prefix: string) => calls.filter((c) => c.path.startsWith(prefix)).length;
    const before = { set: calls.filter((c) => c.path === '/home-designs/set1').length, cost: count('/home-designs/set1/cost'), contents: count('/home-designs/set1/contents') };
    expect(before.set).toBe(1);
    await act(async () => { await router.navigate('/editor/d-a?hd=set1'); });
    await flush();
    expect(q(element, 'editor-page')).not.toBeNull();
    await act(async () => { await router.navigate(-1); });
    await flush();
    await flush();
    expect(calls.filter((c) => c.path === '/home-designs/set1').length).toBe(before.set + 1);
    expect(count('/home-designs/set1/cost')).toBe(before.cost + 1);
    expect(count('/home-designs/set1/contents')).toBeGreaterThan(before.contents);
    done();
  });

  it('shows "not found" when the set is deleted while the page is open', async () => {
    const { element, queryClient, done } = await mountShared();
    await flush();
    expect(q(element, 'home-design-title')).not.toBeNull();
    const base = state.api;
    state.api = async (path, options) => { if (path === '/home-designs/set1') throw new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' }); return base(path, options); };
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['home-designs', 'set1'], exact: true }); });
    await flush();
    expect(text(element)).toContain('Bu ev tasarımı bulunamadı.');
    expect(q(element, 'home-design-title')).toBeNull();
    done();
  });
});

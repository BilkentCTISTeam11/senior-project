// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../../buildings/testkit';
import type { EditorProduct } from '../../editor/editor.api';
import { ToastViewport, useToastStore } from '../../components/ui/Toast';
import type { ProjectDetail } from '../projects.api';
import { Moodboard } from './Moodboard';
import { MAX_TILES, type Tile } from './moodboard.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Call { path: string; method: string; body?: Record<string, unknown> }
const state = vi.hoisted(() => ({
  calls: [] as { path: string; method: string; body?: Record<string, unknown> }[],
  keepalive: undefined as boolean | undefined,
  handler: (_call: { path: string; method: string; body?: Record<string, unknown> }): unknown => undefined,
}));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string; body?: Record<string, unknown>; keepalive?: boolean } = {}) => {
    const call = { path, method: options.method ?? 'GET', body: options.body };
    if (call.method === 'PUT') state.keepalive = options.keepalive;
    state.calls.push(call);
    const result = await state.handler(call);
    if (result instanceof Error) throw result;
    return result;
  },
}));
vi.mock('../../auth/auth.store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuthStore: (select: (s: { principal: unknown }) => unknown) => select({ principal: { id: 'u1' } }),
}));
const { ApiError } = await vi.importActual<typeof Client>('../../api/client');
const apiError = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: code });

const base = '/projects/p1/moodboard';
const blank: Tile = {
  id: '', kind: 'NOTE', clientVisible: true, text: null, productId: null, productName: null, variantId: null, variantName: null, externalProduct: null, colorHex: null, photo: null,
};
const note = (id: string, text = `Note ${id}`): Tile => ({ ...blank, id, text, clientVisible: false });
const colour: Tile = { ...blank, id: 'c1', kind: 'COLOR', colorHex: '#c8b8a0', text: 'Sand' };
const sofaTile: Tile = { ...blank, id: 's1', kind: 'PRODUCT', productId: 'p1', productName: 'Old name' };
const sofa = {
  id: 'p1', slug: 'sofa', name: 'Linen sofa', price: 12_000, currency: 'TRY', available: true, displayOnly: false, thumbnailUrl: null,
  vendor: { id: 'v1', slug: 'v', companyName: 'Example Furniture' }, asset: null, assetVersions: [],
  variants: [{ id: 'oak', name: 'Oak', type: 'FINISH', value: 'oak', priceDelta: 500, available: true }],
} as unknown as EditorProduct;

let items: Tile[];
let products: () => unknown;
let proTools: boolean;
let refuse: (call: Call) => unknown;
const calls = (method: string) => state.calls.filter((c) => c.method === method);

afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  // They run on by themselves, and `pause` can jump over the wait before an order.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  document.body.innerHTML = '';
  useToastStore.setState({ toasts: [] });
  state.calls.length = 0;
  items = [note('a'), note('b'), note('c'), note('d')];
  products = () => [sofa];
  proTools = true;
  refuse = () => undefined;
  state.handler = async (call) => {
    const { path, method, body } = call;
    const refused = await refuse(call);
    if (refused) return refused;
    if (path === '/users/me') return { id: 'u1', entitlements: { proTools } };
    if (path.startsWith('/products/batch')) return products();
    if (path === base) return { items };
    if (method === 'PUT') {
      const ids = body!.ids as string[];
      if (ids.length !== items.length || !items.every((i) => ids.includes(i.id))) return apiError(409, 'MOODBOARD_CHANGED');
      items = ids.map((id) => items.find((i) => i.id === id)!);
      return { items };
    }
    if (method === 'POST') {
      const made = { ...blank, ...body, id: `new${items.length}` } as Tile;
      items = [...items, made];
      return made;
    }
    const id = path.split('/').pop()!;
    if (!items.some((i) => i.id === id)) return apiError(404, 'NOT_FOUND');
    if (method === 'DELETE') {
      items = items.filter((i) => i.id !== id);
      return undefined;
    }
    items = items.map((i) => (i.id === id ? { ...i, ...body } : i));
    return items.find((i) => i.id === id);
  };
});

/** The defaults of the app (main.tsx), without the second try. */
const appClient = () => new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: false } } });
async function board(features: Record<string, boolean> = { moodboard: true }, lng: 'tr' | 'en' = 'en') {
  const project = { id: 'p1', name: 'P', homes: [], features } as unknown as ProjectDetail;
  const client = appClient();
  const view = await mount([{ path: '/', Component: () => <QueryClientProvider client={client}><Moodboard project={project} /><ToastViewport /></QueryClientProvider> }], '/', lng);
  await flush();
  await flush();
  await flush();
  return { ...view, client };
}
const order = (el: Element) => [...el.querySelectorAll('[data-testid^="moodboard-tile-"]')].map((li) => li.getAttribute('data-testid')!.slice('moodboard-tile-'.length));
const mover = (el: Element, id: string, step: 1 | -1) => el.querySelector<HTMLButtonElement>(`[data-moves="${id}:${step}"]`)!;
const opener = (el: Element, id: string) => el.querySelector<HTMLButtonElement>(`[data-opens="${id}"]`)!;
const said = (el: Element) => el.querySelector('p[role="status"].sr-only')!.textContent;
/** A press of the mouse or a finger, without waiting for anything. */
const tap = (el: Element, x: number, y: number, timeStamp: number) =>
  act(async () => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    el.dispatchEvent(event);
  });
/** The order goes out a moment after the last press. */
const pause = (ms = 1050) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const showTab = async () => {
  await act(async () => { window.dispatchEvent(new Event('visibilitychange')); });
  await flush();
  await flush();
};
const hideTab = async () => {
  const shown = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  shown.mockRestore();
  await flush();
};
const escape = (el: Element | null) => act(async () => { el!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
/** What a screen reader is told by itself: every live region with this text. */
const spoken = (el: Element, text: string) =>
  [...el.querySelectorAll('[role="status"], [role="alert"]')].filter((r) => r.textContent!.includes(text) && !r.querySelector('[role="status"], [role="alert"]'));
const deferred = () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  return { gate, open };
};
const typeArea = (el: Element | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('the moodboard (PRO-V1-24, section 10)', () => {
  it('shows every kind of card, the palette, and what the client does not see', async () => {
    items = [
      sofaTile, colour, note('a', 'Warm\nlight'),
      { ...blank, id: 'e1', kind: 'EXTERNAL', externalProduct: { id: 'x', name: 'Kilim', photoUrl: 'https://cdn.example/kilim.webp' } },
      { ...blank, id: 'f1', kind: 'PHOTO', photo: { url: 'https://cdn.example/f.webp', width: 3, height: 2 } },
    ];
    const { element, done } = await board();
    const tile = (id: string) => element.querySelector(`[data-testid="moodboard-tile-${id}"]`)!;
    expect(tile('s1').textContent).toContain('Linen sofa');
    expect(tile('s1').textContent).toContain('Example Furniture');
    expect(tile('s1').textContent).toContain('₺12.000');
    expect(tile('s1').textContent).not.toContain('Hidden from the client');
    expect(tile('s1').querySelector('a')!.getAttribute('href')).toBe('/p/sofa');
    expect(tile('c1').textContent).toContain('#c8b8a0');
    expect(tile('a').textContent).toContain('Warm\nlight');
    expect(tile('a').textContent).toContain('Hidden from the client');
    expect(tile('e1').textContent).toContain('Off-platform product');
    expect(tile('e1').querySelector('img')!.getAttribute('src')).toBe('https://cdn.example/kilim.webp');
    expect(tile('f1').querySelector('a')!.getAttribute('aria-label')).toBe('Open the picture: Picture');
    expect(element.querySelector('[data-testid="moodboard-palette"]')!.textContent).toBe('Sand#c8b8a0');
    expect(element.textContent).toContain('5 / 60 cards');
    expect(state.calls.filter((c) => c.path.startsWith('/products/batch')).map((c) => c.path)).toEqual(['/products/batch?ids=p1&placement=saved']);
    // Neither is asked for: the off-platform list needs its own feature.
    expect(state.calls.some((c) => c.path.endsWith('/external-products'))).toBe(false);
    done();
  });

  it('keeps the cards and shows no price when the product facts cannot be read, and reads them again', async () => {
    items = [sofaTile];
    products = () => apiError(500, 'INTERNAL');
    const { element, done } = await board();
    expect(element.textContent).toContain('Old name');
    expect(element.textContent).not.toContain('₺');
    expect(element.textContent).toContain('could not be read');
    products = () => [sofa];
    await click(buttonByText(element, 'Try again'));
    await flush();
    expect(element.textContent).toContain('₺12.000');
    done();
  });

  it('takes the price away when a later read fails', async () => {
    items = [sofaTile];
    const { element, done } = await board();
    expect(element.textContent).toContain('₺12.000');
    products = () => apiError(500, 'INTERNAL');
    await showTab();
    expect(element.textContent).not.toContain('₺');
    expect(element.textContent).toContain('no prices are shown');
    done();
  });

  it('reads the facts again when its tab is shown again', async () => {
    items = [sofaTile];
    const { element, done } = await board();
    products = () => [{ ...sofa, price: 15_000 }];
    await showTab();
    expect(element.textContent).toContain('₺15.000');
    expect(element.textContent).not.toContain('₺12.000');
    done();
  });

  it('starts without the prices of the last visit', async () => {
    items = [sofaTile];
    const client = appClient(); // an answer stays in memory
    const project = { id: 'p1', name: 'P', homes: [], features: { moodboard: true } } as unknown as ProjectDetail;
    const { element, router, done } = await mount([
      { path: '/', Component: () => <QueryClientProvider client={client}><Moodboard project={project} /></QueryClientProvider> },
      { path: '/away', Component: () => null },
    ], '/');
    await flush();
    await flush();
    expect(element.textContent).toContain('₺12.000');
    await act(() => router.navigate('/away'));
    await flush();
    const { gate, open } = deferred();
    products = async () => { await gate; return [{ ...sofa, price: 15_000 }]; };
    await act(() => router.navigate('/'));
    await flush();
    await flush();
    expect(element.textContent).toContain('Old name');
    expect(element.textContent).not.toContain('₺');
    open();
    await flush();
    await flush();
    expect(element.textContent).toContain('₺15.000');
    done();
  });

  it('shows no price of an off-platform product once the list cannot be read, says so and reads it again', async () => {
    items = [{ ...blank, id: 'e1', kind: 'EXTERNAL', externalProduct: { id: 'x', name: 'Kilim', photoUrl: null } }];
    let fail = false;
    refuse = ({ path }) => (path.endsWith('/external-products') ? (fail ? apiError(500, 'INTERNAL') : [{ id: 'x', price: 8900 }]) : undefined);
    const { element, done } = await board({ moodboard: true, externalProducts: true });
    expect(element.textContent).toContain('₺8.900');
    fail = true;
    await showTab();
    expect(element.textContent).toContain('Kilim');
    expect(element.textContent).not.toContain('₺');
    expect(element.textContent).toContain('The prices of the off-platform products could not be read.');
    fail = false;
    await click(buttonByText(element, 'Try again'));
    await flush();
    expect(element.textContent).toContain('₺8.900');
    done();
  });

  it('says that the project is gone when reading again finds nothing', async () => {
    const { element, done } = await board();
    refuse = ({ path }) => (path === base ? apiError(404, 'NOT_FOUND') : undefined);
    await showTab();
    expect(element.querySelector('[role="alert"]')!.textContent).toBe('Project not found.');
    expect(order(element)).toEqual([]);
    expect(buttonByText(element, 'Try again')).toBeNull();
    done();
  });

  it('says what it is for when empty, and offers only what can be added', async () => {
    items = [];
    const { element, done } = await board();
    expect(element.textContent).toContain('No cards on the board yet');
    expect([...element.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Product', 'Material', 'Picture', 'Colour', 'Note']);
    done();
  });

  it('offers a retry when the board cannot be read', async () => {
    let fail = true;
    refuse = ({ path }) => (path === base && fail ? apiError(500, 'INTERNAL') : undefined);
    const { element, done } = await board();
    expect(element.querySelector('[role="alert"]')!.textContent).toContain('could not be loaded');
    fail = false;
    await click(buttonByText(element, 'Try again'));
    await flush();
    expect(order(element)).toEqual(['a', 'b', 'c', 'd']);
    done();
  });

  describe('order', () => {
    it('moves at once, says the new place and keeps the focus on the pressed button', async () => {
      const { gate, open } = deferred();
      refuse = async ({ method }) => (method === 'PUT' ? await gate : undefined);
      const { element, done } = await board();
      mover(element, 'a', 1).focus();
      await click(mover(element, 'a', 1));
      expect(order(element)).toEqual(['b', 'a', 'c', 'd']);
      expect(said(element)).toBe('Moved to position 2');
      expect(document.activeElement).toBe(mover(element, 'a', 1));
      await pause();
      open();
      await flush();
      expect(calls('PUT').map((c) => c.body)).toEqual([{ ids: ['b', 'a', 'c', 'd'] }]);
      expect(order(element)).toEqual(['b', 'a', 'c', 'd']);
      done();
    });

    it('sends quick presses as one order, and those made while it is on its way as the next one', async () => {
      const { gate, open } = deferred();
      refuse = async ({ method }) => (method === 'PUT' && calls('PUT').length === 1 ? await gate : undefined);
      const { element, done } = await board();
      await click(mover(element, 'a', 1));
      await click(mover(element, 'a', 1));
      expect(calls('PUT')).toHaveLength(0);
      await pause();
      expect(calls('PUT')).toHaveLength(1);
      await click(mover(element, 'a', 1));
      await pause();
      expect(order(element)).toEqual(['b', 'c', 'd', 'a']);
      expect(calls('PUT')).toHaveLength(1);
      open();
      await flush();
      await flush();
      expect(calls('PUT').map((c) => (c.body!.ids as string[]).join(''))).toEqual(['bcad', 'bcda']);
      expect(items.map((i) => i.id).join('')).toBe('bcda');
      expect(order(element)).toEqual(['b', 'c', 'd', 'a']);
      expect(said(element)).toBe('Moved to position 4');
      done();
    });

    it('stays far below the limit of writes when a card walks through a full board', async () => {
      items = Array.from({ length: 60 }, (_, i) => note(`n${i}`));
      const { element, done } = await board();
      for (let i = 0; i < 59; i++) await click(mover(element, 'n0', 1));
      await pause();
      expect(items[59]!.id).toBe('n0');
      expect(calls('PUT')).toHaveLength(1);
      done();
    });

    it('stays below the limit of 60 writes a minute when the presses are calm', async () => {
      items = Array.from({ length: 60 }, (_, i) => note(`n${i}`));
      const { element, done } = await board();
      for (let i = 0; i < 59; i++) {
        await click(mover(element, 'n0', 1));
        await pause(800);
      }
      await pause();
      expect(items[59]!.id).toBe('n0');
      expect(calls('PUT').length).toBeLessThan(10);
      done();
    });

    it('sends no order without a board', async () => {
      const { element, client, done } = await board();
      await click(mover(element, 'a', 1));
      client.removeQueries({ queryKey: ['projects', 'p1', 'moodboard'] });
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      await flush();
      expect(calls('PUT')).toHaveLength(0);
      done();
    });

    it('sends the order at once when the page is left or hidden, and before another write', async () => {
      const first = await board();
      await click(mover(first.element, 'a', 1));
      first.done();
      await flush();
      expect(items.map((i) => i.id).join('')).toBe('bacd');

      const second = await board();
      await click(mover(second.element, 'a', 1));
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      await flush();
      expect(items.map((i) => i.id).join('')).toBe('bcad');
      expect(state.keepalive).toBe(true);

      await click(mover(second.element, 'd', -1));
      await hideTab();
      expect(items.map((i) => i.id).join('')).toBe('bcda');

      await click(mover(second.element, 'a', -1));
      await click(buttonByText(second.element, 'Note'));
      await typeArea(byLabel(second.element, 'Note'), 'New');
      const before = calls('PUT').length;
      await click(buttonByText(second.element, 'Add'));
      expect(calls('PUT')).toHaveLength(before + 1);
      expect(state.calls.filter((c) => c.method !== 'GET').slice(-2).map((c) => c.method)).toEqual(['PUT', 'POST']);

      await click(mover(second.element, 'a', -1));
      await click(opener(second.element, 'b'));
      await click(second.element.querySelector('form input[type="checkbox"]'));
      await click(buttonByText(second.element, 'Save'));
      expect(state.calls.filter((c) => c.method !== 'GET').slice(-2).map((c) => c.method)).toEqual(['PUT', 'PATCH']);

      await click(mover(second.element, 'a', -1));
      await click(opener(second.element, 'b'));
      await click(buttonByText(second.element, 'Delete'));
      await click(buttonByText(second.element, 'Delete'));
      expect(state.calls.filter((c) => c.method !== 'GET').slice(-2).map((c) => c.method)).toEqual(['PUT', 'DELETE']);
      const sent = calls('PUT').length;
      await pause();
      expect(calls('PUT')).toHaveLength(sent);
      second.done();
    });

    it('is not put back by a read that began before the order was saved', async () => {
      const { element, done } = await board();
      const { gate, open } = deferred();
      const old = { items };
      let late = true;
      refuse = async ({ path, method }) => {
        if (path !== base || method !== 'GET' || !late) return undefined;
        late = false;
        await gate;
        return old;
      };
      await showTab();
      await click(mover(element, 'a', 1));
      await pause();
      expect(calls('PUT')).toHaveLength(1);
      open();
      await flush();
      await flush();
      expect(order(element)).toEqual(['b', 'a', 'c', 'd']);
      done();
    });

    it('keeps the focus on the moved card when the pointer presses the card that is there now', async () => {
      const { element, done } = await board();
      mover(element, 'd', -1).focus();
      await tap(mover(element, 'd', -1), 100, 100, 1000);
      mover(element, 'c', -1).focus(); // as the browser does on the press
      await tap(mover(element, 'c', -1), 100, 100, 1200);
      expect(order(element)).toEqual(['a', 'd', 'b', 'c']);
      expect(document.activeElement).toBe(mover(element, 'd', -1));
      done();
    });

    it('moves the same card on when the pointer presses again at the same spot', async () => {
      const { element, done } = await board();
      await tap(mover(element, 'd', -1), 100, 100, 1000);
      expect(order(element)).toEqual(['a', 'b', 'd', 'c']);
      // "c" is under the pointer now.
      await tap(mover(element, 'c', -1), 104, 98, 1300);
      expect(order(element)).toEqual(['a', 'd', 'b', 'c']);
      await tap(mover(element, 'b', -1), 104, 98, 1600);
      await pause();
      expect(order(element)).toEqual(['d', 'a', 'b', 'c']);
      expect(items.map((i) => i.id).join('')).toBe('dabc');
      // Later, elsewhere, or the other button: the card that is pressed.
      await tap(mover(element, 'c', -1), 104, 98, 9000);
      expect(order(element)).toEqual(['d', 'a', 'c', 'b']);
      await tap(mover(element, 'b', -1), 300, 98, 9200);
      expect(order(element)).toEqual(['d', 'a', 'b', 'c']);
      await tap(mover(element, 'd', 1), 300, 98, 9300);
      expect(order(element)).toEqual(['a', 'd', 'b', 'c']);
      done();
    });

    it('says the same place again for another card', async () => {
      const { element, done } = await board();
      await click(mover(element, 'a', 1));
      const first = element.querySelector('p[role="status"].sr-only span')!;
      await click(mover(element, 'c', -1));
      expect(order(element)).toEqual(['b', 'c', 'a', 'd']);
      expect(said(element)).toBe('Moved to position 2');
      expect(first.isConnected).toBe(false); // new text for a screen reader, not the old one unchanged
      done();
    });

    it('stops at the ends without a request', async () => {
      const { element, done } = await board();
      expect(mover(element, 'a', -1).getAttribute('aria-disabled')).toBe('true');
      expect(mover(element, 'd', 1).getAttribute('aria-disabled')).toBe('true');
      expect(mover(element, 'a', 1).getAttribute('aria-disabled')).toBe('false');
      await click(mover(element, 'a', -1));
      expect(calls('PUT')).toHaveLength(0);
      expect(said(element)).toBe('');
      done();
    });

    it('reads the board again when it changed elsewhere, says so and does not send the old order again', async () => {
      const { element, done } = await board();
      items = [note('z'), ...items.filter((i) => i.id !== 'b')];
      await click(mover(element, 'a', 1));
      expect(said(element)).toBe('Moved to position 2');
      await pause();
      await flush();
      expect(order(element)).toEqual(['z', 'a', 'c', 'd']);
      // On the board and where the person is, but told only once; and no longer that it has moved.
      expect(element.textContent!.split('The board has changed somewhere else')).toHaveLength(3);
      expect(spoken(element, 'The board has changed somewhere else')).toHaveLength(1);
      expect(said(element)).toBe('');
      expect(calls('PUT')).toHaveLength(1);
      act(() => useToastStore.setState({ toasts: [] }));
      await click(mover(element, 'a', 1));
      await pause();
      expect(items.map((i) => i.id).join('')).toBe('zcad');
      expect(element.textContent).not.toContain('The board has changed somewhere else');
      done();
    });

    it('closes only the notice when a form is open', async () => {
      const { element, done } = await board();
      items = [...items, note('z')];
      await click(mover(element, 'a', 1));
      await click(opener(element, 'c'));
      await typeArea(byLabel(element, 'Note'), 'Being typed');
      await pause();
      await flush();
      const notice = () => element.querySelector('[role="group"]')!.textContent!.includes('The board has changed somewhere else');
      expect(notice()).toBe(true);
      await click(buttonByText(element, 'Close'));
      expect(notice()).toBe(false);
      expect(byLabel(element, 'Note')?.value).toBe('Being typed');
      expect(document.activeElement).toBe(element.querySelector('[role="group"]')); // the pressed button is gone
      done();
    });

    it('drops the moves made while a refused order was on its way', async () => {
      const { gate, open } = deferred();
      refuse = async ({ method }) => {
        if (method !== 'PUT') return undefined;
        await gate;
        return apiError(429, 'RATE_LIMITED');
      };
      const { element, done } = await board();
      await click(mover(element, 'a', 1));
      await pause();
      await click(mover(element, 'a', 1));
      open();
      await flush();
      await flush();
      expect(order(element)).toEqual(['a', 'b', 'c', 'd']);
      expect(element.textContent).toContain('the cards are back in their places');
      await pause();
      expect(calls('PUT')).toHaveLength(1);
      done();
    });

    it('says that a lost answer may have saved the order', async () => {
      const { element, done } = await board();
      refuse = ({ method, body }) => {
        if (method !== 'PUT') return undefined;
        items = (body!.ids as string[]).map((id) => items.find((i) => i.id === id)!);
        return new TypeError('Failed to fetch');
      };
      await click(mover(element, 'a', 1));
      await pause();
      await flush();
      expect(order(element)).toEqual(['b', 'a', 'c', 'd']);
      expect(element.textContent).toContain('No answer came back. The order may have been saved; check the board.');
      expect(element.textContent).not.toContain('back in their places');
      done();
    });

    it('goes on with an order that was wanted while a card was being deleted', async () => {
      const { element, done } = await board();
      const { gate, open } = deferred();
      refuse = async ({ method }) => (method === 'DELETE' ? await gate : undefined);
      await click(opener(element, 'b'));
      await click(buttonByText(element, 'Delete'));
      await click(buttonByText(element, 'Delete'));
      await click(mover(element, 'a', 1));
      await pause();
      expect(calls('PUT')).toHaveLength(0); // the writes of a board wait for each other
      open();
      await flush();
      await flush();
      expect(calls('PUT').map((c) => c.body)).toEqual([{ ids: ['a', 'c', 'd'] }]);
      expect(order(element)).toEqual(['a', 'c', 'd']);
      done();
    });
  });

  describe('edit', () => {
    it('names its card and sends only what was changed', async () => {
      const { element, done } = await board();
      await click(opener(element, 'b'));
      const form = element.querySelector('form')!;
      expect(element.querySelector(`[id="${form.getAttribute('aria-labelledby')}"]`)!.textContent).toBe('Edit card 2: Note');
      expect(element.querySelector('[data-testid="moodboard-tile-b"]')!.className).toContain('ring-2');
      expect(document.activeElement).toBe(byLabel(element, 'Note'));
      await click(form.querySelector('input[type="checkbox"]'));
      await click(buttonByText(element, 'Save'));
      await flush();
      expect(calls('PATCH').map((c) => [c.path, c.body])).toEqual([[`${base}/items/b`, { clientVisible: true }]]);
      expect(element.querySelector('form')).toBeNull();
      expect(document.activeElement).toBe(opener(element, 'b'));
      expect(element.textContent).toContain('Saved');
      done();
    });

    it('moves a card to any place without another request', async () => {
      const { element, done } = await board();
      await click(opener(element, 'a'));
      await type(byLabel(element, 'Position'), '2');
      await click(buttonByText(element, 'Save'));
      await flush(); // at once, without the pause of the buttons
      expect(calls('PATCH')).toHaveLength(0);
      expect(items.map((i) => i.id).join('')).toBe('bcad');
      expect(said(element)).toBe('Moved to position 3');
      expect(document.activeElement).toBe(opener(element, 'a'));
      done();
    });

    it('chooses another variant for one that is gone, and never sends the one that is gone', async () => {
      items = [{ ...sofaTile, variantId: 'walnut', variantName: 'Walnut' }];
      const { element, done } = await board();
      expect(element.textContent).toContain('This option is no longer offered');
      expect(element.textContent).not.toContain('₺');
      await click(opener(element, 's1'));
      const select = byLabel(element, 'Option') as HTMLSelectElement;
      expect([...select.options].map((o) => [o.textContent, o.disabled])).toEqual([['Walnut (no longer offered)', true], ['Standard', false], ['Oak', false]]);
      await type(select, 'oak');
      await click(buttonByText(element, 'Save'));
      await flush();
      expect(calls('PATCH').map((c) => c.body)).toEqual([{ variantId: 'oak' }]);
      done();
    });

    it('goes back to the standard version with null', async () => {
      items = [{ ...sofaTile, variantId: 'oak', variantName: 'Oak' }];
      const { element, done } = await board();
      expect(element.textContent).toContain('₺12.500');
      await click(opener(element, 's1'));
      await type(byLabel(element, 'Option'), '');
      await click(buttonByText(element, 'Save'));
      expect(calls('PATCH').map((c) => c.body)).toEqual([{ variantId: null }]);
      done();
    });

    it('refuses an empty note and a wrong colour at the field', async () => {
      items = [note('a'), colour];
      const { element, done } = await board();
      await click(opener(element, 'a'));
      await typeArea(byLabel(element, 'Note'), '  ');
      await click(buttonByText(element, 'Save'));
      expect(element.textContent).toContain('Write your note.');
      await click(buttonByText(element, 'Cancel'));
      await click(opener(element, 'c1'));
      await type(byLabel(element, 'Colour code'), 'beige');
      await click(buttonByText(element, 'Save'));
      expect(element.textContent).toContain('Write a colour code');
      await type(byLabel(element, 'Colour code'), ' ABC ');
      await type(byLabel(element, 'Name of the colour (optional)'), '');
      await click(buttonByText(element, 'Save'));
      expect(calls('PATCH').map((c) => c.body)).toEqual([{ text: null, colorHex: '#aabbcc' }]);
      done();
    });

    it('keeps the form with its text when the change is refused, and closes with Escape', async () => {
      refuse = ({ method }) => (method === 'PATCH' ? apiError(429, 'RATE_LIMITED') : undefined);
      const { element, done } = await board();
      await click(opener(element, 'a'));
      await typeArea(byLabel(element, 'Note'), 'New');
      await click(buttonByText(element, 'Save'));
      expect(element.querySelector('form [role="alert"]')).not.toBeNull();
      expect(byLabel(element, 'Note')!.value).toBe('New');
      await escape(byLabel(element, 'Note'));
      expect(element.querySelector('form')).toBeNull();
      expect(document.activeElement).toBe(opener(element, 'a'));
      done();
    });

    it('says that the card is gone: on saving, and when a read shows it', async () => {
      const { element, done } = await board();
      await click(opener(element, 'b'));
      items = items.filter((i) => i.id !== 'b');
      await typeArea(byLabel(element, 'Note'), 'New');
      await click(buttonByText(element, 'Save'));
      await flush();
      expect(order(element)).toEqual(['a', 'c', 'd']);
      expect(element.textContent).toContain('This card has been deleted');
      expect(spoken(element, 'This card has been deleted')).toHaveLength(1);
      await click(buttonByText(element, 'Close'));
      expect(element.querySelector('[role="group"]')!.textContent).not.toContain('This card has been deleted');
      await click(opener(element, 'c'));
      items = items.filter((i) => i.id !== 'c');
      act(() => useToastStore.setState({ toasts: [] }));
      await showTab();
      expect(element.querySelector('form')).toBeNull();
      expect(spoken(element, 'This card has been deleted')).toHaveLength(1);
      expect(document.activeElement).toBe(element.querySelector('[role="group"]'));
      done();
    });

    it('does not send back what another tab changed while the form was open', async () => {
      const { element, done } = await board();
      await click(opener(element, 'b'));
      items = items.map((i) => (i.id === 'b' ? { ...i, text: 'From the other tab' } : i));
      await showTab();
      expect(byLabel(element, 'Note')!.value).toBe('Note b');
      await click(element.querySelector('form input[type="checkbox"]'));
      await click(buttonByText(element, 'Save'));
      expect(calls('PATCH').map((c) => c.body)).toEqual([{ clientVisible: true }]);
      done();
    });
  });

  describe('an answer that comes after its form was left', () => {
    const typing = async (element: Element, id: string) => {
      await click(opener(element, id));
      await typeArea(byLabel(element, 'Note'), 'Being typed');
      byLabel(element, 'Note')!.focus();
    };
    const untouched = (element: Element) => {
      expect(byLabel(element, 'Note')?.value).toBe('Being typed');
      expect(document.activeElement).toBe(byLabel(element, 'Note'));
    };
    const slow = (method: string) => {
      const { gate, open } = deferred();
      refuse = async (call) => (call.method === method ? await gate : undefined);
      return open;
    };

    it.each([['another card', 'c'], ['the same card again', 'a']])('of a save leaves the form of %s alone', async (_case, id) => {
      const open = slow('PATCH');
      const { element, done } = await board();
      await click(opener(element, 'a'));
      await typeArea(byLabel(element, 'Note'), 'Changed');
      await click(buttonByText(element, 'Save'));
      await click(buttonByText(element, 'Cancel'));
      await typing(element, id);
      open();
      await flush();
      await flush();
      expect(items[0]!.text).toBe('Changed');
      untouched(element);
      done();
    });

    it('of an add leaves the form of a card, and the next add, alone', async () => {
      const open = slow('POST');
      const { element, done } = await board();
      await click(buttonByText(element, 'Note'));
      await typeArea(byLabel(element, 'Note'), 'First');
      await click(buttonByText(element, 'Add'));
      await click(buttonByText(element, 'Cancel'));
      await click(buttonByText(element, 'Note'));
      await typeArea(byLabel(element, 'Note'), 'Being typed');
      byLabel(element, 'Note')!.focus();
      open();
      await flush();
      await flush();
      expect(items).toHaveLength(5);
      untouched(element);
      done();
    });

    it('of a delete leaves the form of another card alone, and a failure is told', async () => {
      let open = slow('DELETE');
      const { element, done } = await board();
      await click(opener(element, 'a'));
      await click(buttonByText(element, 'Delete'));
      await click(buttonByText(element, 'Delete'));
      await typing(element, 'c');
      open();
      await flush();
      await flush();
      expect(order(element)).toEqual(['b', 'c', 'd']);
      untouched(element);
      await click(buttonByText(element, 'Cancel'));

      const { gate, open: answer } = deferred();
      open = answer;
      refuse = async ({ method }) => {
        if (method !== 'DELETE') return undefined;
        await gate;
        return apiError(429, 'RATE_LIMITED');
      };
      await click(opener(element, 'b'));
      await click(buttonByText(element, 'Delete'));
      await click(buttonByText(element, 'Delete'));
      await typing(element, 'c');
      open();
      await flush();
      await flush();
      untouched(element);
      expect(spoken(element, '"Note, card 1" could not be deleted. Too many attempts')).toHaveLength(1);
      done();
    });

    /** Holds the answer of one method back, and then refuses. */
    const refusal = (method: string, error: () => Error) => {
      const { gate, open } = deferred();
      refuse = async (call) => {
        if (call.method !== method) return undefined;
        await gate;
        return error();
      };
      return async () => {
        open();
        await flush();
        await flush();
      };
    };
    const lost = () => new TypeError('Failed to fetch');
    const limited = () => apiError(429, 'RATE_LIMITED');

    it.each([
      ['refused', limited, '"Note, card 1" could not be saved. Too many attempts'],
      ['lost', lost, 'No answer came back. "Note, card 1" may have been saved; check the board.'],
      ['answered with 404', () => apiError(404, 'NOT_FOUND'), '"Note, card 1" could not be saved. Board or card not found.'],
    ])('of a save that is %s is told, and leaves the form of another card alone', async (_case, error, text) => {
      const answer = refusal('PATCH', error);
      const { element, done } = await board();
      await click(opener(element, 'a'));
      await typeArea(byLabel(element, 'Note'), 'Changed');
      await click(buttonByText(element, 'Save'));
      await click(buttonByText(element, 'Cancel'));
      await typing(element, 'c');
      await answer();
      expect(spoken(element, text)).toHaveLength(1);
      untouched(element);
      done();
    });

    it.each([
      ['refused', limited, '"Sand" could not be added. Too many attempts'],
      ['lost', lost, 'No answer came back. "Sand" may have been added; check the board.'],
    ])('of an add that is %s is told, and leaves the form of a card alone', async (_case, error, text) => {
      const answer = refusal('POST', error);
      const { element, done } = await board();
      await click(buttonByText(element, 'Colour'));
      await type(byLabel(element, 'Colour code'), '#c8b8a0');
      await type(byLabel(element, 'Name of the colour (optional)'), 'Sand');
      await click(buttonByText(element, 'Add'));
      await click(buttonByText(element, 'Cancel'));
      await typing(element, 'c');
      await answer();
      expect(spoken(element, text)).toHaveLength(1);
      untouched(element);
      done();
    });

    it('is told once when the form is still open: there', async () => {
      const { element, done } = await board();
      refuse = ({ method }) => (method === 'PATCH' || method === 'POST' ? limited() : undefined);
      await click(opener(element, 'a'));
      await typeArea(byLabel(element, 'Note'), 'Changed');
      await click(buttonByText(element, 'Save'));
      expect(spoken(element, 'Too many attempts')).toHaveLength(1);
      expect(element.querySelector('form')!.textContent).toContain('Too many attempts');
      await click(buttonByText(element, 'Cancel'));
      await click(buttonByText(element, 'Note'));
      await typeArea(byLabel(element, 'Note'), 'New');
      await click(buttonByText(element, 'Add'));
      expect(spoken(element, 'Too many attempts')).toHaveLength(1);
      expect(element.querySelector('form')!.textContent).toContain('Too many attempts');
      done();
    });

    it('is told on the next page when the board was left', async () => {
      const answer = refusal('PATCH', limited);
      const project = { id: 'p1', name: 'P', homes: [], features: { moodboard: true } } as unknown as ProjectDetail;
      const client = appClient();
      const { element, router, done } = await mount([
        { path: '/', Component: () => <QueryClientProvider client={client}><Moodboard project={project} /></QueryClientProvider> },
        { path: '/away', Component: ToastViewport },
      ], '/');
      await flush();
      await flush();
      await click(opener(element, 'a'));
      await typeArea(byLabel(element, 'Note'), 'Changed');
      await click(buttonByText(element, 'Save'));
      await act(() => router.navigate('/away'));
      await answer();
      expect(element.textContent).toContain('"Note, card 1" could not be saved.');
      done();
    });

    it('names the place that the card has now', async () => {
      const answer = refusal('DELETE', limited);
      const { element, done } = await board();
      await click(opener(element, 'b'));
      await click(buttonByText(element, 'Delete'));
      await click(buttonByText(element, 'Delete'));
      await click(mover(element, 'b', 1));
      await typing(element, 'd');
      await answer();
      expect(spoken(element, '"Note, card 3" could not be deleted.')).toHaveLength(1);
      done();
    });

    it('does not take the focus when no form is open', async () => {
      const open = slow('PATCH');
      const { element, done } = await board();
      await click(opener(element, 'a'));
      await typeArea(byLabel(element, 'Note'), 'Changed');
      await click(buttonByText(element, 'Save'));
      await click(buttonByText(element, 'Cancel'));
      mover(element, 'd', -1).focus();
      open();
      await flush();
      await flush();
      expect(document.activeElement).toBe(mover(element, 'd', -1));
      done();
    });
  });

  describe('delete', () => {
    const erase = async (element: Element, id: string) => {
      await click(opener(element, id));
      await click(buttonByText(element, 'Delete'));
      expect(element.textContent).toContain('from the board? This cannot be undone.');
      await click(buttonByText(element, 'Delete'));
      await flush();
    };

    it('asks first, and the focus goes to the next card, then the one before, then the add row', async () => {
      items = [note('a'), note('b'), note('c')];
      const { element, done } = await board();
      await click(opener(element, 'b'));
      await click(buttonByText(element, 'Delete'));
      expect(document.activeElement).toBe(buttonByText(element, 'Cancel'));
      await click(buttonByText(element, 'Cancel'));
      expect(calls('DELETE')).toHaveLength(0);
      expect(document.activeElement).toBe(buttonByText(element, 'Delete'));
      expect(calls('PATCH')).toHaveLength(0);
      await click(buttonByText(element, 'Cancel'));
      await erase(element, 'b');
      expect(order(element)).toEqual(['a', 'c']);
      expect(document.activeElement).toBe(opener(element, 'c'));
      await erase(element, 'c');
      expect(document.activeElement).toBe(opener(element, 'a'));
      await erase(element, 'a');
      expect(document.activeElement).toBe(buttonByText(element, 'Product'));
      expect(element.textContent).not.toContain('This card has been deleted');
      done();
    });

    it('counts a card that is gone already as deleted, and keeps the question after a refusal', async () => {
      const { element, done } = await board();
      items = items.filter((i) => i.id !== 'b');
      await erase(element, 'b');
      expect(order(element)).toEqual(['a', 'c', 'd']);
      expect(element.querySelector('[role="alert"]')).toBeNull();
      refuse = ({ method }) => (method === 'DELETE' ? apiError(429, 'RATE_LIMITED') : undefined);
      await erase(element, 'c');
      expect(order(element)).toEqual(['a', 'c', 'd']);
      expect(element.querySelector('[role="alert"]')!.textContent).toContain('Too many attempts');
      expect(document.activeElement).toBe(buttonByText(element, 'Cancel'));
      done();
    });

    it.each([['deleted', true], ['still there', false]])('after a lost answer says that it may be gone, and the focus goes on (%s)', async (_case, deleted) => {
      const { element, done } = await board();
      refuse = ({ method }) => {
        if (method !== 'DELETE') return undefined;
        if (deleted) items = items.filter((i) => i.id !== 'b');
        return new TypeError('Failed to fetch');
      };
      await erase(element, 'b');
      await flush();
      expect(order(element)).toEqual(deleted ? ['a', 'c', 'd'] : ['a', 'b', 'c', 'd']);
      expect(spoken(element, 'No answer came back. The card may have been deleted; check the board.')).toHaveLength(1);
      expect(document.activeElement).toBe(opener(element, 'c'));
      done();
    });

    it('cannot be left while it runs', async () => {
      const { gate, open } = deferred();
      refuse = async ({ method }) => (method === 'DELETE' ? await gate : undefined);
      const { element, done } = await board();
      await click(opener(element, 'b'));
      await click(buttonByText(element, 'Delete'));
      await click(buttonByText(element, 'Delete'));
      expect(buttonByText(element, 'Cancel')!.disabled).toBe(true);
      await escape(element.querySelector('form [role="alert"]'));
      expect(element.querySelector('form [role="alert"]')).not.toBeNull();
      await escape(byLabel(element, 'Note')); // a field above the question
      expect(element.querySelector('form [role="alert"]')).not.toBeNull();
      open();
      await flush();
      expect(order(element)).toEqual(['a', 'c', 'd']);
      done();
    });

    it('is not taken for one from somewhere else when a read shows it before the answer', async () => {
      const { gate, open } = deferred();
      refuse = async ({ method }) => {
        if (method !== 'DELETE') return undefined;
        items = items.filter((i) => i.id !== 'b');
        await gate;
        return undefined;
      };
      const { element, done } = await board();
      await click(opener(element, 'b'));
      await click(buttonByText(element, 'Delete'));
      await click(buttonByText(element, 'Delete'));
      await showTab();
      expect(order(element)).toEqual(['a', 'c', 'd']);
      expect(element.textContent).not.toContain('This card has been deleted');
      open();
      await flush();
      await flush();
      expect(element.textContent).not.toContain('This card has been deleted');
      expect(document.activeElement).toBe(opener(element, 'c'));
      done();
    });

    it('gives the focus back to "Cancel" after a refusal', async () => {
      const { gate, open } = deferred();
      refuse = async ({ method }) => {
        if (method !== 'DELETE') return undefined;
        await gate;
        return apiError(429, 'RATE_LIMITED');
      };
      const { element, done } = await board();
      await click(opener(element, 'b'));
      await click(buttonByText(element, 'Delete'));
      const yes = buttonByText(element, 'Delete')!;
      yes.focus(); // as the browser does on the press
      await click(yes);
      expect(document.activeElement).not.toBe(buttonByText(element, 'Cancel'));
      open();
      await flush();
      expect(document.activeElement).toBe(buttonByText(element, 'Cancel'));
      done();
    });

    it('is left with Escape without losing what was typed', async () => {
      const { element, done } = await board();
      await click(opener(element, 'b'));
      await typeArea(byLabel(element, 'Note'), 'Typed');
      await click(buttonByText(element, 'Delete'));
      await escape(document.activeElement);
      expect(element.querySelector('form [role="alert"]')).toBeNull();
      expect(byLabel(element, 'Note')!.value).toBe('Typed');
      expect(document.activeElement).toBe(buttonByText(element, 'Delete'));
      // Also from a field above the question.
      await click(buttonByText(element, 'Delete'));
      await escape(byLabel(element, 'Note'));
      expect(element.querySelector('form [role="alert"]')).toBeNull();
      expect(byLabel(element, 'Note')!.value).toBe('Typed');
      await escape(byLabel(element, 'Note'));
      expect(element.querySelector('form')).toBeNull();
      done();
    });
  });

  describe('add', () => {
    it('adds a colour and a note, and gives the focus back', async () => {
      const { element, done } = await board();
      await click(buttonByText(element, 'Colour'));
      await type(byLabel(element, 'Colour code'), '#C8B8A0');
      await click(buttonByText(element, 'Add'));
      expect(document.activeElement).toBe(buttonByText(element, 'Colour'));
      await click(buttonByText(element, 'Note'));
      await typeArea(byLabel(element, 'Note'), ' Two\nlines ');
      await click(buttonByText(element, 'Add'));
      expect(calls('POST').map((c) => c.body)).toEqual([{ kind: 'COLOR', colorHex: '#c8b8a0', text: null }, { kind: 'NOTE', text: 'Two\nlines' }]);
      expect(order(element)).toHaveLength(6);
      expect(element.textContent).toContain('6 / 60 cards');
      done();
    });

    it('after a lost answer reads the board again and says that the card may be there', async () => {
      const { element, done } = await board();
      refuse = ({ method, body }) => {
        if (method !== 'POST') return undefined;
        items = [...items, { ...note('lost'), ...body }];
        return new TypeError('Failed to fetch');
      };
      await click(buttonByText(element, 'Note'));
      await typeArea(byLabel(element, 'Note'), 'Once');
      await click(buttonByText(element, 'Add'));
      await flush();
      expect(element.textContent).toContain('It may have been added; check the board.');
      expect(order(element)).toEqual(['a', 'b', 'c', 'd', 'lost']);
      done();
    });

    it('is closed with its reason on a full board, also when another tab filled it', async () => {
      items = Array.from({ length: MAX_TILES - 1 }, (_, i) => note(`n${i}`));
      const { element, done } = await board();
      await click(buttonByText(element, 'Note'));
      await typeArea(byLabel(element, 'Note'), 'One too many');
      refuse = ({ method }) => {
        if (method !== 'POST') return undefined;
        items = [...items, note('other')];
        return apiError(409, 'MOODBOARD_LIMIT');
      };
      await click(buttonByText(element, 'Add'));
      await flush();
      expect(element.textContent).toContain('60 / 60 cards · The board is full. Delete a card to add another.');
      expect(buttonByText(element, 'Add')!.disabled).toBe(true);
      await click(buttonByText(element, 'Cancel'));
      expect(buttonByText(element, 'Colour')!.disabled).toBe(true);
      expect(buttonByText(element, 'Note')!.disabled).toBe(true);
      done();
    });
  });

  it('without Pro adds nothing and points to the plans, but orders, edits and deletes', async () => {
    proTools = false;
    const { element, done } = await board();
    expect(buttonByText(element, 'Note')).toBeNull();
    expect(element.querySelector('a[href="/plans"]')).not.toBeNull();
    await click(mover(element, 'a', 1));
    await pause();
    expect(items.map((i) => i.id).join('')).toBe('bacd');
    expect(opener(element, 'a')).not.toBeNull();
    done();
  });

  it('while the feature is off only shows and deletes', async () => {
    const { element, done } = await board({ moodboard: false });
    expect(element.textContent).toContain('turned off');
    expect(buttonByText(element, 'Note')).toBeNull();
    expect(element.querySelector('[data-moves]')).toBeNull();
    expect(opener(element, 'b').getAttribute('aria-label')).toBe('Delete Note, card 2');
    await click(opener(element, 'b'));
    expect(element.querySelector('form')).toBeNull();
    expect(element.querySelector('[role="alert"]')!.textContent).toContain('"Note, card 2"');
    await escape(document.activeElement);
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(opener(element, 'b'));
    await click(opener(element, 'b'));
    await click(buttonByText(element, 'Delete'));
    await flush();
    expect(order(element)).toEqual(['a', 'c', 'd']);
    expect(document.activeElement).toBe(opener(element, 'c'));
    done();
  });

  it('speaks Turkish, and calls a card "kart"', async () => {
    const { element, done } = await board({ moodboard: true }, 'tr');
    expect(element.textContent).toContain('4 / 60 kart');
    expect(mover(element, 'b', -1).getAttribute('aria-label')).toBe('Öne al: Not, 2. kart');
    await click(mover(element, 'd', -1));
    expect(said(element)).toBe('3. sıraya alındı');
    done();
  });
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../../buildings/testkit';
import { ToastViewport, useToastStore } from '../../components/ui/Toast';
import type { ProjectDetail } from '../projects.api';
import { AfterPicture } from './AfterPicture';
import { Moodboard } from './Moodboard';
import type { Tile } from './moodboard.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Call { path: string; method: string; body?: unknown; principalScope?: unknown; signal?: AbortSignal }
const state = vi.hoisted(() => ({
  calls: [] as { path: string; method: string; body?: unknown; principalScope?: unknown; signal?: AbortSignal }[],
  handler: (_call: { path: string; method: string; body?: unknown }): unknown => undefined,
}));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string; body?: unknown; principalScope?: unknown; signal?: AbortSignal } = {}) => {
    options.signal?.throwIfAborted();
    const call = { path, method: options.method ?? 'GET', body: options.body, principalScope: options.principalScope, signal: options.signal };
    state.calls.push(call);
    const broken = new Promise((resolve) => options.signal?.addEventListener('abort', () => resolve(Object.assign(new Error('Aborted'), { name: 'AbortError' }))));
    const result = await Promise.race([state.handler(call), broken]);
    if (result instanceof Error) throw result;
    return result;
  },
}));
const principal = { id: 'u1' };
vi.mock('../../auth/auth.store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuthStore: (select: (s: { principal: unknown }) => unknown) => select({ principal }),
  usePrincipal: () => principal,
}));
const { ApiError } = await vi.importActual<typeof Client>('../../api/client');
const apiError = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: code });
const lost = () => new TypeError('Failed to fetch');
/** As `principalScope` breaks a request off when the person signs out. */
const ended = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

const base = '/projects/p1/moodboard';
const blank: Tile = {
  id: '', kind: 'NOTE', clientVisible: true, text: null, productId: null, productName: null, variantId: null, variantName: null, externalProduct: null, colorHex: null, photo: null,
};
const note = (id: string): Tile => ({ ...blank, id, text: `Note ${id}` });
const picture = (id: string): Tile => ({ ...blank, id, kind: 'PHOTO', text: id, photo: { url: `https://cdn.example/${id}.webp`, width: 4, height: 3 } });
const card = (id: string, name: string, more: object = {}) => ({
  id, slug: id, name, price: 12_000, currency: 'TRY', displayOnly: false, thumbnailUrl: null, images: [], vendor: { id: 'v1', slug: 'v', companyName: 'Example Furniture' }, ...more,
});
const option = (id: string, name: string, available = true) => ({ id, name, type: 'FINISH', value: id, priceDelta: 0, available });
const product = (id: string, name: string, more: object = {}) => ({ ...card(id, name), available: true, asset: null, assetVersions: [], variants: [], ...more });
const kilim = { id: 'x1', name: 'Kilim', kind: 'RUG', anchor: 'FLOOR', width: 2, depth: 3, height: 0.01, price: 8900, supplierName: null, link: null, linkHost: null, photoUrl: null };

let items: Tile[];
let catalogue: ReturnType<typeof card>[];
let details: Record<string, ReturnType<typeof product> | undefined>;
let external: unknown[];
/** Answers instead of the server below; undefined leaves it to that. */
let first: (call: Call) => unknown;
/** What happens to a picture, by the name of its file. */
let photos: Record<string, () => unknown>;
const calls = (method: string, path = '') => state.calls.filter((c) => c.method === method && c.path.includes(path));
const sent = () => calls('POST', '/photos').map((c) => ((c.body as FormData).get('photo') as File).name);

afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  document.body.innerHTML = '';
  useToastStore.setState({ toasts: [] });
  state.calls.length = 0;
  items = [note('a'), note('b')];
  catalogue = [card('sofa', 'Linen sofa'), card('lamp', 'Brass lamp')];
  details = { sofa: product('sofa', 'Linen sofa', { variants: [option('gone', 'Walnut', false), option('oak', 'Oak'), option('ash', 'Ash')] }), lamp: product('lamp', 'Brass lamp') };
  external = [kilim];
  first = () => undefined;
  photos = {};
  state.handler = async (call) => {
    const { path, method, body } = call;
    const early = await first(call);
    if (early) return early;
    if (path === '/users/me') return { id: 'u1', entitlements: { proTools: true } };
    if (path.startsWith('/products/batch')) return new URLSearchParams(path.split('?')[1]).get('ids')!.split(',').flatMap((id) => details[id] ?? []);
    if (path.startsWith('/products?')) {
      const q = new URLSearchParams(path.split('?')[1]);
      const found = catalogue.filter((c) => c.name.toLowerCase().includes((q.get('q') ?? '').toLowerCase()));
      const page = Number(q.get('page') ?? 1);
      return { items: found.slice((page - 1) * 24, page * 24), page, pageSize: 24, total: found.length, facets: {} };
    }
    if (path === '/projects/p1/external-products') return external;
    if (path === base) return { items };
    if (method === 'PUT') {
      items = (body as { ids: string[] }).ids.map((id) => items.find((i) => i.id === id)!);
      return { items };
    }
    if (path === `${base}/photos`) {
      const { name } = (body as FormData).get('photo') as File;
      const other = await photos[name]?.();
      if (other) return other;
      items = [...items, picture(name)];
      return items.at(-1);
    }
    if (method === 'POST') {
      const { kind, productId, externalProductId } = body as { kind: Tile['kind']; productId?: string; externalProductId?: string };
      const made: Tile = {
        ...blank, id: `new${items.length}`, kind,
        ...(productId && { productId, productName: details[productId]?.name ?? null }),
        ...(externalProductId && { externalProduct: { id: externalProductId, name: 'Kilim', photoUrl: null } }),
      };
      items = [...items, made];
      return made;
    }
    if (method === 'DELETE') {
      items = items.filter((i) => !path.endsWith(`/${i.id}`));
      return undefined;
    }
    throw new Error(`${method} ${path}`);
  };
});

async function board(features: Record<string, boolean> = { moodboard: true, externalProducts: true }) {
  const project = { id: 'p1', name: 'P', homes: [], features } as unknown as ProjectDetail;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: false } } });
  const view = await mount([
    { path: '/', Component: () => <QueryClientProvider client={client}><Moodboard project={project} /><ToastViewport /></QueryClientProvider> },
    { path: '/away', Component: ToastViewport },
  ], '/');
  await settle();
  return view;
}
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };
const pause = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const deferred = () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  return { gate, open: async () => { open(); await settle(); } };
};
const escape = (el: Element | null) => act(async () => { el!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
const showTab = async () => {
  await act(async () => { window.dispatchEvent(new Event('visibilitychange')); });
  await settle();
};
const tile = (el: Element, id: string) => el.querySelector(`[data-testid="moodboard-tile-${id}"]`);
const opened = async (kind: string, features?: Record<string, boolean>) => {
  const view = await board(features);
  await click(buttonByText(view.element, kind));
  await settle();
  return view;
};

describe('the pickers of the moodboard (PRO-V1-24, 10.3)', () => {
  const row = (el: Element, id: string) => el.querySelector(`[data-pick="${id}"]`)!;
  const add = async (el: Element, id: string) => {
    await click(buttonByText(row(el, id), 'Add'));
    await settle();
  };
  const bodies = () => calls('POST', '/items').map((c) => c.body);

  it('offers every kind, and the off-platform one only while that feature is on', async () => {
    const names = (el: Element) => [...el.querySelectorAll('[data-opens]')].map((b) => b.textContent).filter(Boolean);
    const on = await board();
    expect(names(on.element)).toEqual(['Product', 'Material', 'Off-platform', 'Picture', 'Colour', 'Note']);
    on.done();
    const off = await board({ moodboard: true });
    expect(names(off.element)).toEqual(['Product', 'Material', 'Picture', 'Colour', 'Note']);
    off.done();
  });

  it('adds a product without options at once, marks it, and stays open for the next', async () => {
    const { element, done } = await opened('Product');
    expect(document.activeElement).toBe(byLabel(element, 'Search products'));
    expect(row(element, 'lamp').textContent).toContain('₺12.000');
    expect(row(element, 'lamp').textContent).not.toContain('On the board');
    buttonByText(row(element, 'lamp'), 'Add')!.focus();
    await add(element, 'lamp');
    expect(bodies()).toEqual([{ kind: 'PRODUCT', productId: 'lamp', variantId: null }]);
    expect(row(element, 'lamp').textContent).toContain('On the board');
    expect(document.activeElement).toBe(buttonByText(row(element, 'lamp'), 'Add'));
    expect(element.textContent).toContain('Added to the board');
    await add(element, 'lamp');
    expect(bodies()).toHaveLength(2);
    expect(useToastStore.getState().toasts.map((i) => i.message)).toEqual(['Added to the board']); // not one on the other
    done();
  });

  it('leaves the room of the hint to the open panel while the board is empty', async () => {
    items = [];
    const { element, done } = await opened('Product');
    expect(element.textContent).not.toContain('No cards on the board yet');
    await click(buttonByText(element, 'Close'));
    expect(element.textContent).toContain('No cards on the board yet');
    done();
  });

  it('asks for the option, the standard version first, and only for those that are offered', async () => {
    const { element, done } = await opened('Product');
    await add(element, 'sofa');
    expect(bodies()).toEqual([]);
    const select = byLabel(element, 'Option of Linen sofa') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Standard', 'Oak', 'Ash']);
    expect(document.activeElement).toBe(select);
    await escape(select);
    expect(byLabel(element, 'Option of Linen sofa')).toBeNull();
    expect(byLabel(element, 'Search products')).not.toBeNull(); // only the question is closed
    expect(document.activeElement).toBe(buttonByText(row(element, 'sofa'), 'Add'));

    await add(element, 'sofa');
    await type(byLabel(element, 'Option of Linen sofa'), 'oak');
    await add(element, 'sofa');
    await add(element, 'sofa');
    await add(element, 'sofa');
    expect(bodies()).toEqual([{ kind: 'PRODUCT', productId: 'sofa', variantId: 'oak' }, { kind: 'PRODUCT', productId: 'sofa', variantId: null }]);
    expect(document.activeElement).toBe(buttonByText(row(element, 'sofa'), 'Add'));
    done();
  });

  it('adds nothing when the product was withdrawn since the list was read', async () => {
    const { element, done } = await opened('Product');
    details.lamp = undefined;
    await add(element, 'lamp');
    expect(row(element, 'lamp').textContent).toContain('This product is no longer offered.');
    details.sofa = product('sofa', 'Linen sofa', { available: false });
    await add(element, 'sofa');
    expect(row(element, 'sofa').textContent).toContain('This product is no longer offered.');
    expect(bodies()).toEqual([]);
    done();
  });

  it('asks again with the options of now when the chosen one was withdrawn meanwhile', async () => {
    const { element, done } = await opened('Product');
    await add(element, 'sofa');
    await type(byLabel(element, 'Option of Linen sofa'), 'oak');
    details.sofa = product('sofa', 'Linen sofa', { variants: [option('oak', 'Oak', false), option('ash', 'Ash')] });
    first = ({ method }) => (method === 'POST' ? apiError(422, 'MOODBOARD_PRODUCT_INVALID') : undefined);
    await add(element, 'sofa');
    expect(row(element, 'sofa').textContent).toContain('This option is no longer offered. Choose another one.');
    expect([...(byLabel(element, 'Option of Linen sofa') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Standard', 'Ash']);
    // And the whole product.
    details.sofa = undefined;
    await add(element, 'sofa');
    expect(row(element, 'sofa').textContent).toContain('This product is no longer offered.');
    expect(byLabel(element, 'Option of Linen sofa')).toBeNull();
    expect(items).toHaveLength(2);
    done();
  });

  it('says in the row when the options cannot be read or the add fails, and can be pressed again', async () => {
    const { element, done } = await opened('Product');
    first = ({ path }) => (path.startsWith('/products/batch') ? apiError(500, 'INTERNAL') : undefined);
    await add(element, 'lamp');
    expect(row(element, 'lamp').textContent).toContain('The product could not be read. Try again.');
    first = ({ method }) => (method === 'POST' ? apiError(429, 'RATE_LIMITED') : undefined);
    await add(element, 'lamp');
    expect(row(element, 'lamp').textContent).toContain('Too many attempts');
    first = ({ method }) => (method === 'POST' ? lost() : undefined);
    await add(element, 'lamp');
    expect(row(element, 'lamp').textContent).toContain('It may have been added; check the board.');
    first = () => undefined;
    await add(element, 'lamp');
    expect(items).toHaveLength(3);
    expect(row(element, 'lamp').textContent).not.toContain('It may have been added');
    done();
  });

  it('tells a failed add whose list was closed meanwhile, with the name', async () => {
    const { gate, open } = deferred();
    const { element, done } = await opened('Product');
    first = async ({ method }) => {
      if (method !== 'POST') return undefined;
      await gate;
      return apiError(429, 'RATE_LIMITED');
    };
    await add(element, 'lamp');
    await click(buttonByText(element, 'Close'));
    await open();
    expect(element.querySelector('[role="group"]')!.textContent).toContain('"Brass lamp" could not be added. Too many attempts');
    done();
  });

  it('does not lose a pick in silence when the list is closed before its options are known', async () => {
    const { gate, open } = deferred();
    const { element, done } = await opened('Product');
    first = async ({ path }) => (path.startsWith('/products/batch') ? await gate : undefined);
    await add(element, 'sofa');
    await click(buttonByText(element, 'Close'));
    await open();
    expect(bodies()).toEqual([]);
    expect(element.querySelector('[role="group"]')!.textContent).toContain('"Linen sofa" could not be added. It has options');
    done();
  });

  it('searches, and shows more without losing the focus', async () => {
    catalogue = Array.from({ length: 30 }, (_, i) => card(`c${i}`, `Chair ${i}`));
    const { element, done } = await opened('Product');
    const lists = () => state.calls.filter((c) => c.path.startsWith('/products?')).map((c) => c.path);
    expect(lists()).toEqual(['/products?kind=OBJECT&pageSize=24&page=1']);
    expect(element.querySelectorAll('[data-pick]')).toHaveLength(24);
    await click(buttonByText(element, 'Show more'));
    await settle();
    expect(element.querySelectorAll('[data-pick]')).toHaveLength(30);
    expect(document.activeElement).toBe(buttonByText(row(element, 'c24'), 'Add'));
    expect(buttonByText(element, 'Show more')).toBeNull();
    await type(byLabel(element, 'Search products'), 'chair 2');
    await pause(350);
    await settle();
    expect(lists().at(-1)).toBe('/products?kind=OBJECT&q=chair+2&pageSize=24&page=1');
    expect(element.querySelectorAll('[data-pick]')).toHaveLength(11);
    await type(byLabel(element, 'Search products'), 'zzz');
    await pause(350);
    await settle();
    expect(element.textContent).toContain('Nothing was found.');
    done();
  });

  it('shows materials, also by surface', async () => {
    const { element, done } = await opened('Material');
    expect(byLabel(element, 'Search materials')).not.toBeNull();
    await type(byLabel(element, 'Surface'), 'WALL');
    await settle();
    expect(state.calls.filter((c) => c.path.startsWith('/products?')).map((c) => c.path)).toEqual([
      '/products?kind=SURFACE&pageSize=24&page=1', '/products?kind=SURFACE&surfaceTarget=WALL&pageSize=24&page=1',
    ]);
    done();
  });

  it('offers a retry when the list cannot be read', async () => {
    first = ({ path }) => (path.startsWith('/products?') ? apiError(500, 'INTERNAL') : undefined);
    const { element, done } = await opened('Product');
    expect(element.textContent).toContain('The list could not be loaded.');
    first = () => undefined;
    await click(buttonByText(element, 'Try again'));
    await settle();
    expect(row(element, 'lamp')).not.toBeNull();
    done();
  });

  it('closes with Escape and gives the focus back to its button; in a filled search field Escape stays there', async () => {
    const { element, done } = await opened('Material');
    await type(byLabel(element, 'Search materials'), 'oak');
    await escape(byLabel(element, 'Search materials'));
    expect(byLabel(element, 'Search materials')!.value).toBe(''); // not every browser empties it
    await escape(byLabel(element, 'Search materials'));
    expect(byLabel(element, 'Search materials')).toBeNull();
    expect(document.activeElement).toBe(buttonByText(element, 'Material'));
    done();
  });

  it('closes its buttons with the reason when another tab filled the board', async () => {
    items = Array.from({ length: 59 }, (_, i) => note(`n${i}`));
    const { element, done } = await opened('Product');
    first = ({ method }) => {
      if (method !== 'POST') return undefined;
      items = [...items.filter((i) => i.id !== 'other'), note('other')];
      return apiError(409, 'MOODBOARD_LIMIT');
    };
    await add(element, 'lamp');
    expect(element.textContent).toContain('60 / 60 cards · The board is full. Delete a card to add another.');
    expect(buttonByText(row(element, 'lamp'), 'Add')!.disabled).toBe(true);
    expect(buttonByText(row(element, 'sofa'), 'Add')!.disabled).toBe(true);
    done();
  });

  it('keeps the focus in the panel after the last pick that fits, and on the board when the button of a closed panel is off', async () => {
    items = Array.from({ length: 59 }, (_, i) => note(`n${i}`));
    const { element, done } = await opened('Product');
    buttonByText(row(element, 'lamp'), 'Add')!.focus();
    await add(element, 'lamp');
    expect(items).toHaveLength(60);
    expect(document.activeElement).toBe(element.querySelector('section[aria-label="Product"]'));
    await click(buttonByText(element, 'Close'));
    expect(buttonByText(element, 'Product')!.disabled).toBe(true);
    expect(document.activeElement).toBe(element.querySelector('[role="group"]'));
    done();
  });

  it('cannot add from the option question either once the board is full', async () => {
    items = Array.from({ length: 59 }, (_, i) => note(`n${i}`));
    const { element, done } = await opened('Product');
    await add(element, 'sofa');
    expect(buttonByText(row(element, 'sofa'), 'Add')!.disabled).toBe(false);
    items = [...items, note('other')];
    await showTab();
    expect(buttonByText(row(element, 'sofa'), 'Add')!.disabled).toBe(true);
    expect(buttonByText(row(element, 'sofa'), 'Cancel')!.disabled).toBe(false);
    done();
  });

  it('does not offer the results of the last search while a new one runs', async () => {
    const { gate, open } = deferred();
    const { element, done } = await opened('Product');
    const list = () => element.querySelector('ul[aria-label="Products to add"]')!;
    expect(list().getAttribute('aria-busy')).toBe('false');
    first = async ({ path }) => (path.includes('q=brass') ? await gate : undefined);
    await type(byLabel(element, 'Search products'), 'brass');
    const old = () => {
      expect(list().getAttribute('aria-busy')).toBe('true');
      expect(list().className).toContain('opacity-50');
      expect(buttonByText(row(element, 'sofa'), 'Add')!.disabled).toBe(true);
    };
    old(); // before it is sent
    await pause(350);
    old(); // and until it is answered
    await open();
    expect(element.querySelector('[data-pick="sofa"]')).toBeNull();
    expect(buttonByText(row(element, 'lamp'), 'Add')!.disabled).toBe(false);
    expect(list().className).not.toContain('opacity-50');
    done();
  });

  it('shows a product once that moved between two pages meanwhile', async () => {
    catalogue = Array.from({ length: 30 }, (_, i) => card(`c${i}`, `Chair ${i}`));
    const { element, done } = await opened('Product');
    catalogue = [card('new', 'Chair new'), ...catalogue]; // "c23" comes again at the top of the second page
    await click(buttonByText(element, 'Show more'));
    await settle();
    expect(element.querySelectorAll('[data-pick="c23"]')).toHaveLength(1);
    expect(element.querySelectorAll('[data-pick]')).toHaveLength(30);
    done();
  });

  it('says when a product is a display sample or its price an estimate', async () => {
    catalogue = [card('a1', 'Shown', { displayOnly: true, priceIndicative: true }), card('b1', 'Estimated', { priceIndicative: true }), card('c1', 'Sold')];
    const { element, done } = await opened('Product');
    const badges = (id: string) => ['display-only', 'price-indicative'].filter((name) => row(element, id).querySelector(`[data-testid="${name}"]`));
    expect([badges('a1'), badges('b1'), badges('c1')]).toEqual([['display-only'], ['price-indicative'], []]);
    done();
  });

  it('sends a waiting order before the pick, and the pick only for the person who made it', async () => {
    const { element, done } = await opened('Product');
    await click(element.querySelector('[data-moves="a:1"]'));
    await add(element, 'lamp');
    expect(state.calls.filter((c) => c.method !== 'GET').map((c) => c.method)).toEqual(['PUT', 'POST']);
    expect(calls('POST', '/items')[0]!.principalScope).toEqual({ id: 'u1' });
    done();
  });

  it('says nothing about a colour that was broken off with the session', async () => {
    const { element, done } = await opened('Colour');
    first = ({ method }) => (method === 'POST' ? ended() : undefined);
    await type(byLabel(element, 'Colour code'), '#aabbcc');
    await click(buttonByText(element.querySelector('form')!, 'Add'));
    await settle();
    expect(calls('POST', '/items')[0]!.principalScope).toEqual({ id: 'u1' });
    expect(element.querySelector('form [role="alert"]')).toBeNull();
    // Nor when its form was left meanwhile.
    const { gate, open } = deferred();
    first = async ({ method }) => {
      if (method !== 'POST') return undefined;
      await gate;
      return ended();
    };
    await click(buttonByText(element.querySelector('form')!, 'Add'));
    await escape(element.querySelector('form'));
    await open();
    expect(calls('POST', '/items')).toHaveLength(2);
    expect(useToastStore.getState().toasts).toEqual([]);
    done();
  });

  it('says nothing to the next page when the session ended during a pick', async () => {
    const { gate, open } = deferred();
    const { element, router, done } = await opened('Product');
    first = async ({ method }) => {
      if (method !== 'POST') return undefined;
      await gate;
      return ended();
    };
    await add(element, 'lamp');
    await act(() => router.navigate('/away'));
    await open();
    expect(useToastStore.getState().toasts).toEqual([]);
    done();
  });

  it('offers the off-platform products of this project only', async () => {
    const { element, done } = await opened('Off-platform');
    expect([...element.querySelectorAll('[data-pick]')].map((r) => r.getAttribute('data-pick'))).toEqual(['x1']);
    expect(row(element, 'x1').textContent).toContain('₺8.900');
    await add(element, 'x1');
    expect(bodies()).toEqual([{ kind: 'EXTERNAL', externalProductId: 'x1' }]);
    expect(row(element, 'x1').textContent).toContain('On the board');
    // Deleted elsewhere: the row says so.
    first = ({ method }) => (method === 'POST' ? apiError(422, 'MOODBOARD_PRODUCT_INVALID') : undefined);
    await add(element, 'x1');
    expect(row(element, 'x1').textContent).toContain('This product is no longer offered.');
    expect(state.calls.filter((c) => c.path.includes('external-products')).every((c) => c.path === '/projects/p1/external-products')).toBe(true);
    done();
  });

  it('leads to the project page when it has no off-platform product yet', async () => {
    external = [];
    const { element, done } = await opened('Off-platform');
    expect(element.querySelector('a[href="/projects/p1#platform-disi"]')).not.toBeNull();
    done();
  });
});

describe('the pictures of the moodboard (PRO-V1-24, 10.3)', () => {
  const file = (name: string, mime = 'image/jpeg', size = 10) => {
    const f = new File(['x'], name, { type: mime });
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };
  const choose = async (el: Element, ...files: (string | File)[]) => {
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: files.map((f) => (typeof f === 'string' ? file(f) : f)) });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
  };
  const line = (el: Element, name: string) => [...el.querySelectorAll('[data-file]')].find((li) => li.getAttribute('data-file') === name)!;
  const press = async (el: Element, text: string) => {
    await click(buttonByText(el, text));
    await settle();
  };

  it('says whose pictures may be added and the limits, and sends several one after the other', async () => {
    const { gate, open } = deferred();
    photos['1.jpg'] = async () => { await gate; };
    const { element, done } = await opened('Picture');
    expect(document.activeElement).toBe(buttonByText(element, 'Choose pictures'));
    expect(element.textContent).toContain('Only add pictures that you may use and show to your client.');
    expect(element.textContent).toContain('10 MB');
    expect(element.querySelector<HTMLInputElement>('input[type="file"]')!.multiple).toBe(true);
    await choose(element, '1.jpg', '2.jpg');
    expect(sent()).toEqual(['1.jpg']);
    expect(line(element, '1.jpg').textContent).toContain('Being sent');
    expect(line(element, '2.jpg').textContent).toContain('Waiting');
    expect(element.textContent).toContain('Stay on this page while pictures are being sent.');
    await open();
    expect(sent()).toEqual(['1.jpg', '2.jpg']);
    expect(line(element, '2.jpg').textContent).toContain('Added');
    expect(element.textContent).toContain('2 of 2 pictures added');
    expect(element.textContent).not.toContain('Stay on this page');
    expect(calls('POST', '/photos').every((c) => (c.principalScope as { id: string }).id === 'u1')).toBe(true);
    await press(element, 'Clear the list');
    expect(element.querySelector('[data-file]')).toBeNull();
    done();
  });

  it('names a file that cannot be used and goes on with the next', async () => {
    photos['broken.jpg'] = () => apiError(400, 'INVALID_IMAGE');
    photos['huge.png'] = () => apiError(400, 'PHOTO_TOO_COMPLEX');
    photos['proxy.jpg'] = () => apiError(413, 'PAYLOAD_TOO_LARGE');
    const { element, done } = await opened('Picture');
    await choose(element, file('a.heic', 'image/heic'), file('big.jpg', 'image/jpeg', 10 * 1024 * 1024 + 1), 'broken.jpg', 'huge.png', 'proxy.jpg', file('none', ''), 'good.jpg');
    expect(sent()).toEqual(['broken.jpg', 'huge.png', 'proxy.jpg', 'good.jpg']);
    for (const name of ['a.heic', 'big.jpg', 'none']) expect(line(element, name).textContent).toContain('Not added. JPEG, PNG or WebP');
    expect(line(element, 'broken.jpg').textContent).toContain('Not added. The picture could not be read');
    expect(line(element, 'huge.png').textContent).toContain('10 megapixels');
    expect(line(element, 'proxy.jpg').textContent).toContain('at most 10 MB');
    expect(line(element, 'good.jpg').textContent).toContain('Added');
    expect(buttonByText(element, 'Send the rest')).toBeNull();
    expect(buttonByText(line(element, 'broken.jpg'), 'Send again')).toBeNull(); // it would be refused again
    done();
  });

  it.each([['RATE_LIMITED', 'Too many attempts'], ['PHOTO_BUSY', 'Too many pictures are being processed']])('stops at %s, and sends the rest when asked', async (code, text) => {
    photos['2.jpg'] = () => apiError(429, code);
    const { element, done } = await opened('Picture');
    await choose(element, '1.jpg', '2.jpg', '3.jpg');
    expect(sent()).toEqual(['1.jpg', '2.jpg']);
    expect(line(element, '2.jpg').textContent).toContain(`Not sent. ${text}`);
    expect(line(element, '3.jpg').textContent).toContain('Waiting');
    photos = {};
    await press(element, 'Send the rest');
    expect(sent()).toEqual(['1.jpg', '2.jpg', '2.jpg', '3.jpg']);
    expect(element.textContent).toContain('3 of 3 pictures added');
    done();
  });

  it('sends nothing more once the board is known to hold 30 pictures or 60 cards', async () => {
    items = Array.from({ length: 29 }, (_, i) => picture(`p${i}`));
    const { element, done } = await opened('Picture');
    await choose(element, '1.jpg', '2.jpg', '3.jpg');
    expect(sent()).toEqual(['1.jpg']);
    expect(line(element, '2.jpg').textContent).toContain('Not sent. The board holds 30 pictures');
    expect(line(element, '3.jpg').textContent).toContain('Waiting');
    expect(buttonByText(element, 'Choose pictures')!.disabled).toBe(true);
    expect(buttonByText(element, 'Send the rest')!.disabled).toBe(true);
    // Closed, the list can still be reached; without a list the button is closed too, and the others are not.
    await press(element, 'Close');
    expect(buttonByText(element, 'Picture')!.disabled).toBe(false);
    await press(element, 'Picture');
    await press(element, 'Clear the list');
    await press(element, 'Close');
    expect(buttonByText(element, 'Picture')!.disabled).toBe(true);
    expect(buttonByText(element, 'Note')!.disabled).toBe(false);
    expect(element.textContent).toContain('The board holds 30 pictures');
    done();

    items = Array.from({ length: 59 }, (_, i) => note(`n${i}`));
    state.calls.length = 0;
    const full = await opened('Picture');
    await choose(full.element, '1.jpg', '2.jpg');
    expect(sent()).toEqual(['1.jpg']);
    expect(line(full.element, '2.jpg').textContent).toContain('Not sent. The board is full.');
    full.done();
  });

  it('waits when another tab filled the board while files wait, and goes on when there is room again', async () => {
    items = Array.from({ length: 28 }, (_, i) => picture(`p${i}`));
    photos['1.jpg'] = () => {
      items = [...items, picture('other1'), picture('other2')];
      return apiError(409, 'MOODBOARD_PHOTO_LIMIT');
    };
    const { element, done } = await opened('Picture');
    await choose(element, '1.jpg', '2.jpg');
    expect(sent()).toEqual(['1.jpg']);
    expect(line(element, '1.jpg').textContent).toContain('Not sent. The board holds 30 pictures');
    expect(buttonByText(element, 'Send the rest')!.disabled).toBe(true);
    items = items.slice(2);
    photos = {};
    await showTab();
    await press(element, 'Send the rest');
    expect(sent()).toEqual(['1.jpg', '1.jpg', '2.jpg']);
    done();
  });

  const focused = (el: Element) => document.activeElement?.closest('section') === el.querySelector('section[aria-label="Picture"]');

  it('keeps the focus in the panel when the pressed button goes', async () => {
    photos['1.jpg'] = lost;
    const { element, done } = await opened('Picture');
    await choose(element, '1.jpg', '2.jpg');
    const again = () => buttonByText(line(element, '1.jpg'), 'Send again')!;
    again().focus();
    await click(again());
    await settle();
    expect(focused(element)).toBe(true);
    const rest = buttonByText(element, 'Send the rest')!;
    rest.focus();
    await click(rest);
    await settle();
    expect(focused(element)).toBe(true);
    done();
  });

  it('keeps the focus in the panel at a limit too', async () => {
    items = Array.from({ length: 29 }, (_, i) => picture(`p${i}`));
    const { element, done } = await opened('Picture');
    expect(document.activeElement).toBe(buttonByText(element, 'Choose pictures'));
    await choose(element, '1.jpg', '2.jpg');
    expect(buttonByText(element, 'Choose pictures')!.disabled).toBe(true);
    expect(focused(element)).toBe(true);
    expect(document.activeElement).not.toBe(buttonByText(element, 'Choose pictures'));
    const clear = buttonByText(element, 'Clear the list')!;
    clear.focus();
    await click(clear);
    await settle();
    expect(focused(element)).toBe(true);
    done();
  });

  it('takes the same file again when it is chosen again', async () => {
    const { element, done } = await opened('Picture');
    const values: string[] = [];
    Object.defineProperty(element.querySelector('input[type="file"]'), 'value', { configurable: true, get: () => 'C:\\fakepath\\1.jpg', set: (v: string) => values.push(v) });
    await choose(element, '1.jpg');
    expect(values).toEqual(['']); // without it the browser tells of no change
    await choose(element, '1.jpg');
    expect(sent()).toEqual(['1.jpg', '1.jpg']);
    expect(element.textContent).toContain('2 of 2 pictures added');
    done();
  });

  describe('that is stopped', () => {
    const never = () => new Promise(() => undefined);

    it('breaks the request off, is looked for on the board, and lets the others wait', async () => {
      photos['1.jpg'] = never;
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg', '2.jpg');
      const stop = buttonByText(line(element, '1.jpg'), 'Stop')!;
      expect(stop.getAttribute('aria-label')).toBe('Stop sending: 1.jpg');
      expect(buttonByText(line(element, '2.jpg'), 'Stop')).toBeNull();
      stop.focus();
      await click(stop);
      await settle();
      expect(calls('POST', '/photos')[0]!.signal!.aborted).toBe(true);
      expect(line(element, '1.jpg').textContent).toContain('not on the board yet, but it may still arrive');
      expect(line(element, '2.jpg').textContent).toContain('Waiting');
      expect(sent()).toEqual(['1.jpg']);
      expect(focused(element)).toBe(true);
      // The server had it all the same.
      items = [...items, picture('late')];
      await showTab();
      expect(line(element, '1.jpg').textContent).toContain('It may have been added');
      await press(element, 'Send the rest');
      expect(sent()).toEqual(['1.jpg', '2.jpg']);
      done();
    });

    it('is never sent when it is stopped while it still waits for another write', async () => {
      const { gate, open } = deferred();
      first = async ({ method }) => { if (method === 'PUT') await gate; };
      const { element, done } = await opened('Picture');
      await click(element.querySelector('[data-moves="a:1"]'));
      await choose(element, '1.jpg');
      await press(element, 'Stop');
      await settle();
      expect(line(element, '1.jpg').textContent).toContain('it may still arrive');
      await open();
      expect(sent()).toEqual([]);
      done();
    });

    it('is looked for once more five seconds later, and only then counts as not added', async () => {
      photos['1.jpg'] = never;
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      await press(element, 'Stop');
      const reads = () => calls('GET').filter((c) => c.path === base).length;
      const before = reads();
      await pause(4500);
      expect(line(element, '1.jpg').textContent).toContain('it may still arrive');
      expect(reads()).toBe(before);
      await pause(1000);
      await settle();
      expect(reads()).toBe(before + 1);
      expect(line(element, '1.jpg').textContent).toContain('The picture could not be added.');
      await pause(20_000);
      expect(reads()).toBe(before + 1);
      done();
    });

    it('is found by that second look when the server was slow', async () => {
      photos['1.jpg'] = never;
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      await press(element, 'Stop');
      items = [...items, picture('late')];
      await pause(5500);
      await settle();
      expect(line(element, '1.jpg').textContent).toContain('It may have been added');
      expect(tile(element, 'late')!.textContent).toContain('Just added');
      done();
    });

    it('is not looked for again once it is sent again, taken out, or the page is left', async () => {
      const { element, router, done } = await opened('Picture');
      const reads = () => calls('GET').filter((c) => c.path === base).length;
      const stopOne = async () => {
        photos['1.jpg'] = never;
        await choose(element, '1.jpg');
        await press(element, 'Stop');
      };
      await stopOne();
      await press(line(element, '1.jpg'), 'Send again'); // on its way again
      let before = reads();
      await pause(6000);
      expect(reads()).toBe(before);
      expect(line(element, '1.jpg').textContent).toContain('Being sent');
      await press(element, 'Stop');
      await press(line(element, '1.jpg'), 'Take out of the list');
      before = reads();
      await pause(6000);
      expect(reads()).toBe(before);
      await stopOne();
      await act(() => router.navigate('/away'));
      before = reads();
      await pause(6000);
      expect(reads()).toBe(before);
      done();
    });

    it('is broken off when the page is left, so nothing waits for it after coming back', async () => {
      photos['1.jpg'] = never;
      const { element, router, done } = await opened('Picture');
      await choose(element, '1.jpg');
      await act(() => router.navigate('/away'));
      await settle();
      expect(calls('POST', '/photos')[0]!.signal!.aborted).toBe(true);
      await act(() => router.navigate('/'));
      await settle();
      await click(element.querySelector('[data-opens="b"]'));
      await click(buttonByText(element, 'Delete'));
      await click(buttonByText(element, 'Delete'));
      await settle();
      expect(calls('DELETE')).toHaveLength(1);
      done();
    });

    it('does not leave the focus on a button that goes when the picture has arrived', async () => {
      const { gate, open } = deferred();
      photos['1.jpg'] = async () => { await gate; };
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      buttonByText(element, 'Stop')!.focus();
      await open();
      expect(line(element, '1.jpg').textContent).toContain('Added');
      expect(focused(element)).toBe(true);
      done();
    });

    it('lets the writes go on that waited for it and said so', async () => {
      photos['1.jpg'] = never;
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      await press(element, 'Close');
      await click(element.querySelector('[data-opens="b"]'));
      await click(buttonByText(element, 'Delete'));
      expect(element.querySelector('form')!.textContent).not.toContain('A picture is being sent');
      await click(buttonByText(element, 'Delete'));
      expect(element.querySelector('form')!.textContent).toContain('A picture is being sent; this is saved after it.');
      expect(calls('DELETE')).toHaveLength(0);
      // The panel has the button that stops it.
      await escape(element.querySelector('form'));
      done();
    });

    it('gives the focus back to the button when the write that waited is refused', async () => {
      const text = 'A picture is being sent; this is saved after it.';
      first = ({ method, path }) => (method !== 'GET' && !path.endsWith('/photos') ? apiError(429, 'RATE_LIMITED') : undefined);
      const { gate, open } = deferred();
      photos['1.jpg'] = async () => { await gate; };
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      await press(element, 'Close');
      await press(element, 'Colour');
      await type(byLabel(element, 'Colour code'), '#aabbcc');
      buttonByText(element, 'Add')!.focus();
      await press(element, 'Add');
      expect(document.activeElement!.textContent).toBe(text);
      await open();
      expect(element.querySelector('form')!.textContent).toContain('Too many attempts');
      expect(document.activeElement).toBe(buttonByText(element, 'Add'));
      await press(element, 'Cancel');

      const second = deferred();
      photos['2.jpg'] = async () => { await second.gate; };
      await press(element, 'Picture');
      await choose(element, '2.jpg');
      await press(element, 'Close');
      await click(element.querySelector('[data-opens="a"]'));
      await click(element.querySelector('form input[type="checkbox"]'));
      buttonByText(element, 'Save')!.focus();
      await press(element, 'Save');
      expect(document.activeElement!.textContent).toBe(text);
      await second.open();
      expect(element.querySelector('form')!.textContent).toContain('Too many attempts');
      expect(document.activeElement).toBe(buttonByText(element, 'Save'));
      done();
    });

    it('is told once: by the focus when the pressed button lost it, otherwise by a live region that leaves the focus where somebody types', async () => {
      photos['1.jpg'] = never;
      const says = (el: Element) => [...el.querySelectorAll('p')].find((p) => p.textContent === 'A picture is being sent; this is saved after it.')!;
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      await press(element, 'Close');
      await press(element, 'Colour');
      const field = byLabel(element, 'Colour code') as HTMLInputElement;
      await type(field, '#aabbcc');
      field.focus();
      await act(async () => { field.form!.requestSubmit(); }); // Enter in the field
      await settle();
      expect(says(element).getAttribute('role')).toBe('status');
      expect(document.activeElement).toBe(field);
      await press(element, 'Cancel');
      await click(element.querySelector('[data-opens="b"]'));
      await click(buttonByText(element, 'Delete'));
      buttonByText(element.querySelector('form [role="alert"]')!, 'Delete')!.focus();
      await click(buttonByText(element.querySelector('form [role="alert"]')!, 'Delete'));
      expect(document.activeElement).toBe(says(element));
      expect(says(element).getAttribute('role')).toBeNull();
      expect(says(element).closest('[role="alert"], [role="status"], [aria-live]')).toBeNull();
      done();
    });

    it('is named only while it is really being sent and the write waits', async () => {
      const client = new QueryClient();
      const Shown = () => (
        <QueryClientProvider client={client}>
          {[[true, true], [true, false], [false, true]].map(([isPending, isPaused]) => (
            <div key={`${isPending}${isPaused}`} data-case={`${isPending}${isPaused}`}><AfterPicture projectId="p1" write={{ isPending: isPending!, isPaused: isPaused! }} /></div>
          ))}
        </QueryClientProvider>
      );
      const { element, done } = await mount([{ path: '/', Component: Shown }], '/');
      const shown = () => [...element.querySelectorAll('[data-case]')].filter((el) => el.textContent).map((el) => el.getAttribute('data-case'));
      const cache = client.getMutationCache();
      const start = (mutationKey: string[], fn: () => Promise<unknown>) =>
        act(async () => { void cache.build(client, { mutationKey, mutationFn: fn, scope: { id: 'moodboard:p1' } }).execute(undefined).catch(() => undefined); });
      expect(shown()).toEqual([]);
      // The picture itself waits for a write that runs.
      const { gate, open } = deferred();
      await start(['other'], () => gate);
      await start(['moodboard-photo', 'p1'], never);
      expect(shown()).toEqual([]);
      await open();
      expect(shown()).toEqual(['truetrue']);
      done();
    });

    it('says so in a pick, a new card and an edit too', async () => {
      photos['1.jpg'] = never;
      const text = 'A picture is being sent; this is saved after it.';
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      await press(element, 'Close');
      await press(element, 'Product');
      await add(element);
      expect(element.querySelector('[data-pick="lamp"]')!.textContent).toContain(text);
      await press(element, 'Close');
      await press(element, 'Colour');
      await type(byLabel(element, 'Colour code'), '#aabbcc');
      buttonByText(element, 'Add')!.focus();
      await press(element, 'Add');
      expect(element.querySelector('form')!.textContent).toContain(text);
      // The pressed button is off and has lost the focus: without it Escape would do nothing, for as long as the picture takes.
      expect(document.activeElement!.textContent).toBe(text);
      await escape(document.activeElement);
      expect(element.querySelector('form')).toBeNull();
      await click(element.querySelector('[data-opens="a"]'));
      await click(element.querySelector('form input[type="checkbox"]'));
      await press(element, 'Save');
      expect(element.querySelector('form')!.textContent).toContain(text);
      expect(calls('PATCH')).toHaveLength(0);
      // Stopped: all of them follow.
      await press(element, 'Cancel');
      await press(element, 'Picture');
      await press(element, 'Stop');
      await settle();
      expect(calls('POST', '/items')).toHaveLength(2);
      expect(calls('PATCH')).toHaveLength(1);
      done();
    });
    const add = async (element: Element) => {
      await click(buttonByText(element.querySelector('[data-pick="lamp"]')!, 'Add'));
      await settle();
    };
  });

  it('tells after closing only what became of the files of this run', async () => {
    photos['bad.jpg'] = () => apiError(400, 'INVALID_IMAGE');
    const { element, done } = await opened('Picture');
    await choose(element, 'bad.jpg');
    const { gate, open } = deferred();
    photos['1.jpg'] = async () => { await gate; };
    await choose(element, '1.jpg');
    await press(element, 'Close');
    await open();
    expect(useToastStore.getState().toasts.map((i) => i.message)).toEqual(['Added to the board']);
    done();

    // A file that was refused at once belongs to its run.
    const again = await opened('Picture');
    const second = deferred();
    photos['1.jpg'] = async () => { await second.gate; };
    await choose(again.element, '1.jpg', file('a.heic', 'image/heic'));
    await press(again.element, 'Close');
    await second.open();
    expect(again.element.querySelector('[role="group"]')!.textContent).toContain('Not every picture was added.');
    again.done();
  });

  it('says nothing on the next page about a picture that failed after the page was left', async () => {
    const { gate, open } = deferred();
    photos['1.jpg'] = async () => { await gate; return apiError(429, 'RATE_LIMITED'); };
    const { element, router, done } = await opened('Picture');
    await choose(element, '1.jpg', '2.jpg');
    await act(() => router.navigate('/away'));
    await open();
    expect(useToastStore.getState().toasts).toEqual([]);
    done();
  });

  describe('a lost answer', () => {
    const arrives = (id: string) => () => { items = [...items, picture(id)]; return lost(); };

    it('with a new picture on the board says that it may be this one, and marks it', async () => {
      photos['1.jpg'] = arrives('there');
      items = [...items, picture('old')];
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg', '2.jpg');
      expect(sent()).toEqual(['1.jpg']); // the rest waits
      expect(tile(element, 'old')!.textContent).not.toContain('Just added');
      expect(line(element, '1.jpg').textContent).toContain('It may have been added: check the new card. If you send it again, it may be there twice.');
      expect(tile(element, 'there')!.textContent).toContain('Just added');
      expect(tile(element, 'a')!.textContent).not.toContain('Just added');
      await press(line(element, '1.jpg'), 'Take out of the list');
      expect(tile(element, 'there')!.textContent).not.toContain('Just added');
      await press(element, 'Send the rest');
      expect(sent()).toEqual(['1.jpg', '2.jpg']);
      expect(tile(element, '2.jpg')!.textContent).not.toContain('Just added');
      done();
    });

    it('with none says that it was not added, and sends that one file again', async () => {
      photos['1.jpg'] = lost;
      items = [...items, picture('old')];
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg', '2.jpg');
      expect(line(element, '1.jpg').textContent).toContain('The picture could not be added.');
      photos = {};
      await press(line(element, '1.jpg'), 'Send again');
      expect(sent()).toEqual(['1.jpg', '1.jpg']);
      expect(line(element, '1.jpg').textContent).toContain('Added');
      expect(line(element, '1.jpg').textContent).not.toContain('twice');
      expect(line(element, '2.jpg').textContent).toContain('Waiting');
      done();
    });

    it('sees a picture that comes after the first look', async () => {
      photos['1.jpg'] = lost;
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      items = [...items, picture('late')];
      await showTab();
      expect(line(element, '1.jpg').textContent).toContain('It may have been added');
      expect(tile(element, 'late')!.textContent).toContain('Just added');
      done();
    });

    it('marks both when it was sent again and both arrived, until one is deleted', async () => {
      photos['1.jpg'] = arrives('there');
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      photos = {};
      await press(line(element, '1.jpg'), 'Send again');
      for (const id of ['there', '1.jpg']) expect(tile(element, id)!.textContent).toContain('May have been added twice');
      expect(line(element, '1.jpg').textContent).toContain('You can delete one of them.');
      items = items.filter((i) => i.id !== 'there');
      await showTab();
      expect(tile(element, '1.jpg')!.textContent).not.toContain('twice');
      expect(line(element, '1.jpg').textContent).not.toContain('delete one');
      done();
    });

    it('marks both also when the second answer is lost too', async () => {
      photos['1.jpg'] = arrives('there');
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      photos['1.jpg'] = arrives('again');
      await press(line(element, '1.jpg'), 'Send again');
      for (const id of ['there', 'again']) expect(tile(element, id)!.textContent).toContain('May have been added twice');
      done();
    });

    it('marks every new picture when there are two, for one may be from another tab', async () => {
      photos['1.jpg'] = () => { items = [...items, picture('mine'), picture('other')]; return lost(); };
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      for (const id of ['mine', 'other']) expect(tile(element, id)!.textContent).toContain('Just added');
      done();
    });

    it('does not take a picture of a later file for the lost one', async () => {
      photos['1.jpg'] = lost;
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg', '2.jpg');
      await press(element, 'Send the rest');
      expect(line(element, '1.jpg').textContent).toContain('The picture could not be added.');
      expect(element.textContent).not.toContain('Just added');
      photos['3.jpg'] = arrives('third');
      await choose(element, '3.jpg');
      expect(line(element, '1.jpg').textContent).toContain('The picture could not be added.');
      expect(line(element, '3.jpg').textContent).toContain('It may have been added');
      done();
    });

    it('that is taken out of the list does not leave its picture to another lost file', async () => {
      photos['1.jpg'] = lost;
      photos['2.jpg'] = arrives('second');
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      await choose(element, '2.jpg');
      expect(line(element, '1.jpg').textContent).toContain('The picture could not be added.');
      expect(line(element, '2.jpg').textContent).toContain('It may have been added');
      await press(line(element, '2.jpg'), 'Take out of the list');
      expect(line(element, '1.jpg').textContent).toContain('The picture could not be added.');
      expect(tile(element, 'second')!.textContent).not.toContain('Just added');
      done();
    });

    it('says so when the board cannot be read either', async () => {
      photos['1.jpg'] = () => {
        first = ({ path, method }) => (path === base && method === 'GET' ? apiError(500, 'INTERNAL') : undefined);
        return lost();
      };
      const { element, done } = await opened('Picture');
      await choose(element, '1.jpg');
      expect(line(element, '1.jpg').textContent).toContain('It may have been added; check the board.');
      done();
    });
  });

  it('goes on while the panel is closed, says how far it is, and points to the list when something was not added', async () => {
    const { gate, open } = deferred();
    photos['1.jpg'] = async () => { await gate; };
    photos['2.jpg'] = () => apiError(400, 'INVALID_IMAGE');
    const { element, done } = await opened('Picture');
    await choose(element, '1.jpg', '2.jpg');
    await press(element, 'Close');
    expect(element.textContent).toContain('0 of 2 pictures added');
    await open();
    expect(sent()).toEqual(['1.jpg', '2.jpg']);
    expect(element.querySelector('[role="group"]')!.textContent).toContain('Not every picture was added. The list of the pictures says why.');
    await press(element, 'Picture');
    expect(line(element, '2.jpg').textContent).toContain('Not added.');
    // With nothing left to say the line goes; the list stays until it is cleared.
    await press(line(element, '2.jpg'), 'Take out of the list');
    await press(element, 'Close');
    expect(element.textContent).not.toContain('pictures added');
    await press(element, 'Picture');
    expect(line(element, '1.jpg').textContent).toContain('Added');
    done();
  });

  it('sends no further picture after the page was left', async () => {
    const { gate, open } = deferred();
    photos['1.jpg'] = async () => { await gate; };
    const { element, router, done } = await opened('Picture');
    await choose(element, '1.jpg', '2.jpg');
    await act(() => router.navigate('/away'));
    await open();
    expect(sent()).toEqual(['1.jpg']);
    done();
  });

  it('asks nothing more when the upload was broken off with the session', async () => {
    photos['1.jpg'] = ended;
    const { element, done } = await opened('Picture');
    const reads = calls('GET', base).length;
    await choose(element, '1.jpg', '2.jpg');
    expect(sent()).toEqual(['1.jpg']);
    // Nothing is said or looked up for a person who is gone.
    expect(line(element, '1.jpg').textContent).toContain('Waiting');
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(calls('GET', base).length).toBeLessThanOrEqual(reads + 1);
    done();
  });

  it('sends a waiting order before the picture', async () => {
    const { element, done } = await opened('Picture');
    await click(element.querySelector('[data-moves="a:1"]'));
    await choose(element, '1.jpg');
    expect(state.calls.filter((c) => c.method !== 'GET').map((c) => c.method)).toEqual(['PUT', 'POST']);
    done();
  });

  it('takes a file out of the list, but not the one that is being sent', async () => {
    const { gate, open } = deferred();
    photos['1.jpg'] = async () => { await gate; };
    const { element, done } = await opened('Picture');
    await choose(element, '1.jpg', '2.jpg', '3.jpg');
    expect(buttonByText(line(element, '1.jpg'), 'Take out of the list')).toBeNull();
    await press(line(element, '2.jpg'), 'Take out of the list');
    expect(document.activeElement).not.toBe(document.body);
    await open();
    expect(sent()).toEqual(['1.jpg', '3.jpg']);
    done();
  });
});

describe('a notice and the question before a delete', () => {
  const ask = async (element: Element) => {
    await click(element.querySelector('[data-opens="b"]'));
    await click(buttonByText(element, 'Delete'));
  };
  const toasts = () => useToastStore.getState().toasts.map((t) => t.message);
  const refusedOrder = async (element: Element) => {
    first = ({ method }) => (method === 'PUT' ? apiError(429, 'RATE_LIMITED') : undefined);
    await click(element.querySelector('[data-moves="a:1"]'));
  };

  it('takes the toast away while the question stands, and shows it again after it', async () => {
    const { element, done } = await board();
    await refusedOrder(element);
    await pause(1050);
    expect(toasts()).toHaveLength(1);
    await ask(element);
    expect(toasts()).toEqual([]);
    await click(buttonByText(element, 'Cancel'));
    expect(toasts()).toHaveLength(1);
    done();
  });

  it('keeps one that comes meanwhile until the question is closed, and drops it when the notice was closed', async () => {
    const { element, done } = await board();
    await refusedOrder(element);
    await ask(element);
    await pause(1050);
    expect(toasts()).toEqual([]);
    expect(element.querySelector('[role="group"]')!.textContent).toContain('the cards are back in their places');
    await click(buttonByText(element, 'Close'));
    await click(buttonByText(element, 'Cancel'));
    expect(toasts()).toEqual([]);
    done();
  });
});

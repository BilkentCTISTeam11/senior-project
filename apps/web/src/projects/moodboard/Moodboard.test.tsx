// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../../buildings/testkit';
import type { EditorProduct } from '../../editor/editor.api';
import { ToastViewport } from '../../components/ui/Toast';
import type { ProjectDetail } from '../projects.api';
import { Moodboard } from './Moodboard';
import { MAX_TILES, type Tile } from './moodboard.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Call { path: string; method: string; body?: Record<string, unknown> }
const state = vi.hoisted(() => ({
  calls: [] as { path: string; method: string; body?: Record<string, unknown> }[],
  handler: (_call: { path: string; method: string; body?: Record<string, unknown> }): unknown => undefined,
}));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string; body?: Record<string, unknown> } = {}) => {
    const call = { path, method: options.method ?? 'GET', body: options.body };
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

beforeEach(() => {
  document.body.innerHTML = '';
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

async function board(features: Record<string, boolean> = { moodboard: true }, lng: 'tr' | 'en' = 'en') {
  const project = { id: 'p1', name: 'P', homes: [], features } as unknown as ProjectDetail;
  const view = await mount([{ path: '/', Component: () => <><Moodboard project={project} /><ToastViewport /></> }], '/', lng);
  await flush();
  await flush();
  await flush();
  return view;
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
    await act(async () => { window.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    await flush();
    expect(element.textContent).not.toContain('₺');
    expect(element.textContent).toContain('no prices are shown');
    done();
  });

  it('says what it is for when empty, and offers only what can be added', async () => {
    items = [];
    const { element, done } = await board();
    expect(element.textContent).toContain('No cards on the board yet');
    expect([...element.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Colour', 'Note']);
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
      open();
      await flush();
      expect(calls('PUT').map((c) => c.body)).toEqual([{ ids: ['b', 'a', 'c', 'd'] }]);
      expect(order(element)).toEqual(['b', 'a', 'c', 'd']);
      done();
    });

    it('loses no step of quick presses and never sends an older order after a newer one', async () => {
      const { gate, open } = deferred();
      refuse = async ({ method }) => (method === 'PUT' && calls('PUT').length === 1 ? await gate : undefined);
      const { element, done } = await board();
      for (let i = 0; i < 3; i++) await click(mover(element, 'a', 1));
      expect(order(element)).toEqual(['b', 'c', 'd', 'a']);
      expect(calls('PUT')).toHaveLength(1);
      open();
      await flush();
      await flush();
      // The first press alone, then all that came meanwhile in one.
      expect(calls('PUT').map((c) => (c.body!.ids as string[]).join(''))).toEqual(['bacd', 'bcda']);
      expect(items.map((i) => i.id).join('')).toBe('bcda');
      expect(order(element)).toEqual(['b', 'c', 'd', 'a']);
      expect(said(element)).toBe('Moved to position 4');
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
      await flush();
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
      await flush();
      await flush();
      expect(order(element)).toEqual(['z', 'a', 'c', 'd']);
      expect(element.textContent).toContain('The board has changed somewhere else');
      expect(calls('PUT')).toHaveLength(1);
      await click(mover(element, 'a', 1));
      await flush();
      expect(items.map((i) => i.id).join('')).toBe('zcad');
      expect(element.textContent).not.toContain('The board has changed somewhere else');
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
      await click(mover(element, 'a', 1));
      open();
      await flush();
      await flush();
      expect(order(element)).toEqual(['a', 'b', 'c', 'd']);
      expect(element.textContent).toContain('the cards are back in their places');
      expect(calls('PUT')).toHaveLength(1);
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
      await flush();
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
      await act(async () => { byLabel(element, 'Note')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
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
      await click(buttonByText(element, 'Close'));
      expect(element.textContent).not.toContain('This card has been deleted');
      await click(opener(element, 'c'));
      items = items.filter((i) => i.id !== 'c');
      await act(async () => { window.dispatchEvent(new Event('visibilitychange')); });
      await flush();
      expect(element.querySelector('form')).toBeNull();
      expect(element.textContent).toContain('This card has been deleted');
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
      expect(document.activeElement).toBe(buttonByText(element, 'Colour'));
      expect(element.textContent).not.toContain('This card has been deleted');
      done();
    });

    it('counts a card that is gone already as deleted, and keeps the question after a failure', async () => {
      const { element, done } = await board();
      items = items.filter((i) => i.id !== 'b');
      await erase(element, 'b');
      expect(order(element)).toEqual(['a', 'c', 'd']);
      expect(element.querySelector('[role="alert"]')).toBeNull();
      refuse = ({ method }) => (method === 'DELETE' ? apiError(500, 'INTERNAL') : undefined);
      await erase(element, 'c');
      expect(order(element)).toEqual(['a', 'c', 'd']);
      expect(element.textContent).toContain('Something went wrong');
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
    await flush();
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

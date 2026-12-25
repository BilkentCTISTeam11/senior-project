// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../auth/auth.store';
import { buttonByText, click, mount } from '../../buildings/testkit';
import { useToastStore } from '../../components/ui/Toast';
import { settle, submit, write } from '../../messaging/composerTestkit';
import { NewMessagePage } from './NewMessagePage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const server = vi.hoisted(() => ({
  posts: [] as { vendorId?: string; productId?: string; body: string }[],
  send: null as unknown as (body: { vendorId?: string }) => Promise<unknown>,
  read: null as unknown as (path: string) => unknown,
}));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options?: { method?: string; body?: { vendorId?: string; body: string } }) => {
    if (options?.method === 'POST') {
      server.posts.push(options.body!);
      return server.send(options.body!);
    }
    return server.read(path);
  },
}));
const shop = (vendorId: string, more = {}) => ({ vendorId, companyName: `Mağaza ${vendorId}`, itemCount: 1, subtotal: 100, ...more });
const design = (...vendors: object[]) => ({ id: 'd1', name: 'Salon', cost: { vendors, currency: 'TRY' } });
const notFound = () => new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' });
const sentTo = () => server.posts.map((p) => p.vendorId);
let page: Awaited<ReturnType<typeof mount>>;
const open = async (search: string) => {
  page = await mount(
    [
      { path: '/messages/new', Component: NewMessagePage },
      { path: '*', Component: () => null },
    ],
    `/messages/new${search}`,
    'tr',
  );
  await settle();
};
const ask = async () => {
  await submit(page.element);
  await settle();
};
const box = () => page.element.querySelector('textarea');
const alertText = () => page.element.querySelector('[role="alert"]')?.textContent ?? '';
const toasts = () => useToastStore.getState().toasts.map((x) => x.message).join('|');

beforeEach(() => {
  server.posts = [];
  server.read = () => design(shop('a'), shop('b'), shop('c'));
  server.send = async ({ vendorId }) => ({ thread: { id: `t-${vendorId}` }, messages: [] });
  useToastStore.setState({ toasts: [] });
  useAuthStore.setState({ accessToken: 'token', principal: { id: 'u', email: 'u@example.test', role: 'END_USER' } });
});
afterEach(() => {
  page.done();
  useAuthStore.setState({ principal: null, accessToken: null });
});

describe('GENEL-24: one question to several shops', () => {
  it('skips and names a shop that is gone; the others get one message each', async () => {
    server.send = async ({ vendorId }) => {
      if (vendorId === 'a') throw notFound();
      return { thread: { id: `t-${vendorId}` }, messages: [] };
    };
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await ask();
    expect(sentTo()).toEqual(['a', 'b', 'c']);
    expect(page.router.state.location.pathname).toBe('/messages/t-b');
    expect(toasts()).toBe('Mağaza a şu anda mesaj almıyor, bu yüzden atlandı.');
  });

  it('after a failure in the middle, names both sides and sends only to the rest', async () => {
    let down = true;
    server.send = async ({ vendorId }) => {
      if (vendorId === 'b' && down) throw new TypeError('Failed to fetch');
      return { thread: { id: `t-${vendorId}` }, messages: [] };
    };
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await ask();
    expect(sentTo()).toEqual(['a', 'b']);
    expect(alertText()).toContain('Mesajın gitti: Mağaza a');
    expect(alertText()).toContain('Gitmedi: Mağaza b, Mağaza c');
    expect(alertText()).toContain('Renoda’ya ulaşılamadı');
    expect(box()!.value).toBe('Teklif?');
    expect(page.element.querySelector('label')?.textContent).toBe('Mağaza b, Mağaza c için mesajın');
    expect(buttonByText(page.element, 'Kalanlara gönder')).not.toBeNull();
    down = false;
    await ask();
    expect(sentTo()).toEqual(['a', 'b', 'b', 'c']);
    expect(page.router.state.location.pathname).toBe('/messages/t-a');
  });

  it('a failure before any shop has it names no shop as reached, and sends to all next time', async () => {
    server.send = async () => { throw new TypeError('Failed to fetch'); };
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await ask();
    expect(alertText()).toBe('Mesajın gönderilemedi. Renoda’ya ulaşılamadı. Bağlantını kontrol edip tekrar dene.');
    server.send = async ({ vendorId }) => ({ thread: { id: `t-${vendorId}` }, messages: [] });
    await ask();
    expect(sentTo()).toEqual(['a', 'a', 'b', 'c']);
  });

  it('every shop gone: names them, stays, and asks nobody again', async () => {
    server.send = async () => { throw notFound(); };
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await ask();
    expect(page.router.state.location.pathname).toBe('/messages/new');
    expect(page.element.textContent).toContain('Mağaza a, Mağaza b, Mağaza c şu anda mesaj almıyor');
    expect(page.element.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    await ask();
    expect(server.posts).toHaveLength(3);
  });

  it('a design deleted meanwhile is said as that, not as shops that take no messages', async () => {
    server.send = async () => {
      server.read = () => { throw notFound(); };
      throw notFound();
    };
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await ask();
    expect(page.element.textContent).toContain('Bu tasarım bulunamadı');
    expect(page.element.textContent).not.toContain('mesaj almıyor');
    expect(box()).toBeNull();
  });

  it('sends once per shop when the form is sent again while the answers are slow', async () => {
    const answers: (() => void)[] = [];
    server.send = ({ vendorId }) => new Promise((resolve) => { answers.push(() => resolve({ thread: { id: `t-${vendorId}` }, messages: [] })); });
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await submit(page.element);
    for (let i = 0; i < 3; i++) {
      await submit(page.element);
      await act(async () => answers[i]!());
    }
    await settle();
    expect(sentTo()).toEqual(['a', 'b', 'c']);
  });
});

describe('GENEL-24: nothing to ask about', () => {
  it.each([
    ['?product=eski-koltuk', 'Bu ürün artık yayında değil', '/search'],
    ['?design=d1', 'Bu tasarım bulunamadı', '/rooms'],
    ['', 'Soru sormak için bir ürün veya satıcı seç.', '/search'],
  ])('/messages/new%s says so and offers a way on instead of an empty form', async (search, text, href) => {
    server.read = () => { throw notFound(); };
    await open(search);
    expect(page.element.textContent).toContain(text);
    expect(page.element.querySelector(`a[href="${href}"]`)).not.toBeNull();
    expect(box()).toBeNull();
  });

  it('a product that could not be loaded offers another try', async () => {
    server.read = () => { throw new TypeError('Failed to fetch'); };
    await open('?product=koltuk');
    expect(alertText()).toContain('Renoda’ya ulaşılamadı');
    server.read = () => ({ id: 'p1', slug: 'koltuk', name: 'Koltuk', images: [], vendor: { companyName: 'Mağaza a' } });
    await click(buttonByText(page.element, 'Tekrar dene'));
    await settle();
    expect(box()).not.toBeNull();
  });

  it('a product that goes away before the question is sent says that', async () => {
    server.read = () => ({ id: 'p1', slug: 'koltuk', name: 'Koltuk', images: [], vendor: { companyName: 'Mağaza a' } });
    server.send = async () => {
      server.read = () => { throw notFound(); };
      throw notFound();
    };
    await open('?product=koltuk');
    await write(box(), 'Stokta mı?');
    await ask();
    expect(page.element.textContent).toContain('Bu ürün artık yayında değil');
  });
});

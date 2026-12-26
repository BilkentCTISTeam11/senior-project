// @vitest-environment jsdom
import { onlineManager } from '@tanstack/react-query';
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
  onlineManager.setOnline(true);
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
    expect(alertText()).toContain('Gidip gitmediği belli değil: Mağaza b');
    expect(alertText()).toContain('Gitmedi: Mağaza c');
    expect(alertText()).toContain('Mesajının gidip gitmediğini doğrulayamadık');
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
    expect(alertText()).toBe('Gidip gitmediği belli değil: Mağaza aGitmedi: Mağaza b, Mağaza cMesajının gidip gitmediğini doğrulayamadık. Bağlantını kontrol et ve tekrar göndermeden önce mesajlarına bak.Mesajlarına yeni sekmede bak');
    const look = page.element.querySelector<HTMLAnchorElement>('[role="alert"] a')!;
    expect([look.getAttribute('href'), look.target, look.rel]).toEqual(['/messages', '_blank', 'noopener noreferrer']);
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
    expect(document.activeElement?.textContent).toContain('Bu tasarım bulunamadı');
  });

  it('one shop gone, then the connection drops: the page answers and still knows who has the message', async () => {
    server.send = async ({ vendorId }) => {
      if (vendorId === 'a') return { thread: { id: 't-a' }, messages: [] };
      server.read = () => { throw new TypeError('Failed to fetch'); };
      if (vendorId === 'b') throw notFound();
      onlineManager.setOnline(false);
      throw new TypeError('Failed to fetch');
    };
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await ask();
    expect(alertText()).toContain('Mesajın gitti: Mağaza a');
    expect(alertText()).toContain('Gidip gitmediği belli değil: Mağaza c');
    expect(alertText()).toContain('Gitmedi: Mağaza b');
    expect(box()!.readOnly).toBe(false);
    onlineManager.setOnline(true);
    server.read = () => design(shop('a'), shop('b'), shop('c'));
    server.send = async ({ vendorId }) => ({ thread: { id: `t-${vendorId}` }, messages: [] });
    await ask();
    expect(sentTo()).toEqual(['a', 'b', 'c', 'b', 'c']);
  });

  it('when nobody can tell why the shops answered 404, they count as not sent and can be tried again', async () => {
    server.send = async () => {
      server.read = () => { throw new ApiError({ statusCode: 500, code: 'INTERNAL_ERROR', message: 'x' }); };
      throw notFound();
    };
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await ask();
    expect(page.element.textContent).not.toContain('mesaj almıyor');
    expect(alertText()).toContain('Mesajın gönderilemedi.');
    server.send = async ({ vendorId }) => ({ thread: { id: `t-${vendorId}` }, messages: [] });
    await ask();
    expect(sentTo()).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
  });

  it('who has the message stays on the page while the text is edited', async () => {
    server.send = async ({ vendorId }) => {
      if (vendorId === 'b') throw new ApiError({ statusCode: 429, code: 'RATE_LIMITED', message: 'x' });
      return { thread: { id: `t-${vendorId}` }, messages: [] };
    };
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await ask();
    await write(box(), 'Teklif lütfen');
    expect(alertText()).toBe('Mesajın gitti: Mağaza aGitmedi: Mağaza b, Mağaza c');
  });

  it('leaving during the loop: the rest is sent, the person stays where they are and is told', async () => {
    const answers: (() => void)[] = [];
    server.read = () => design(shop('a'), shop('b'));
    server.send = ({ vendorId }) =>
      new Promise((resolve, reject) => {
        answers.push(() => (vendorId === 'a' ? resolve({ thread: { id: 't-a' }, messages: [] }) : reject(notFound())));
      });
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await submit(page.element);
    await act(async () => page.router.navigate('/elsewhere'));
    await act(async () => answers[0]!());
    await settle();
    await act(async () => answers[1]!());
    await settle();
    expect(page.router.state.location.pathname).toBe('/elsewhere');
    expect(toasts()).toBe('Mesajın gitti: Mağaza a · Gitmedi: Mağaza b');
  });

  it('signing out during the loop ends it, without a word to the next person', async () => {
    let answer!: () => void;
    server.send = () => new Promise((resolve) => { answer = () => resolve({ thread: { id: 't-a' }, messages: [] }); });
    await open('?design=d1');
    await write(box(), 'Teklif?');
    await submit(page.element);
    await act(async () => useAuthStore.setState({ principal: { id: 'u2', email: 'u2@example.test', role: 'END_USER' } }));
    await act(async () => answer());
    await settle();
    expect(sentTo()).toEqual(['a']);
    expect(page.router.state.location.pathname).toBe('/messages/new');
    expect(toasts()).toBe('');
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

describe('GENEL-24: a question about a product', () => {
  const failures = [
    ['sent', null, 'Mesajın gitti: Mağaza a'],
    ['refused', new ApiError({ statusCode: 429, code: 'RATE_LIMITED', message: 'x' }), 'Gitmedi: Mağaza a'],
    ['no answer', new TypeError('Failed to fetch'), 'Gidip gitmediği belli değil: Mağaza a'],
  ] as const;
  it.each(failures)('who left the page before the answer (%s) stays where they are and is told', async (_name, failure, told) => {
    let answer!: () => void;
    server.read = () => ({ id: 'p1', slug: 'koltuk', name: 'Koltuk', images: [], vendor: { id: 'a', companyName: 'Mağaza a' } });
    server.send = () =>
      new Promise((resolve, reject) => { answer = () => (failure ? reject(failure) : resolve({ thread: { id: 't-a' }, messages: [] })); });
    await open('?product=koltuk');
    await write(box(), 'Stokta mı?');
    await submit(page.element);
    await act(async () => page.router.navigate('/elsewhere'));
    await act(async () => answer());
    await settle();
    expect(page.router.state.location.pathname).toBe('/elsewhere');
    expect(toasts()).toBe(told);
  });

  it('without an answer it offers the messages in a new tab; after a refusal it does not', async () => {
    server.read = () => ({ id: 'p1', slug: 'koltuk', name: 'Koltuk', images: [], vendor: { id: 'a', companyName: 'Mağaza a' } });
    server.send = async () => { throw new TypeError('Failed to fetch'); };
    await open('?product=koltuk');
    await write(box(), 'Stokta mı?');
    await ask();
    expect(page.element.querySelector('[role="alert"] a')?.textContent).toBe('Mesajlarına yeni sekmede bak');
    server.send = async () => { throw new ApiError({ statusCode: 429, code: 'RATE_LIMITED', message: 'x' }); };
    await ask();
    expect(alertText()).toContain('Mesajın gönderilemedi.');
    expect(page.element.querySelector('[role="alert"] a')).toBeNull();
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
    expect(document.activeElement?.textContent).toContain('Bu ürün artık yayında değil');
  });
});

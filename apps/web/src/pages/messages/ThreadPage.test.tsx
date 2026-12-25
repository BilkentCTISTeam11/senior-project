// @vitest-environment jsdom
import { onlineManager, type QueryClient, useQueryClient } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../auth/auth.store';
import { buttonByText, click, mount } from '../../buildings/testkit';
import { useToastStore } from '../../components/ui/Toast';
import { enter, settle, submit, write } from '../../messaging/composerTestkit';
import { ThreadPage } from './ThreadPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => undefined;

const at = '2026-12-20T09:00:00.000Z';
const server = vi.hoisted(() => ({ thread: {} as Record<string, unknown>, reply: null as unknown as () => Promise<unknown>, posts: [] as unknown[], gets: [] as string[], hold: null as null | Promise<unknown>, read: null as null | (() => never), messages: [] as object[] }));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options?: { method?: string; body?: unknown }) => {
    if (options?.method === 'POST') {
      if (!path.endsWith('/messages')) return undefined;
      server.posts.push(options.body);
      return server.reply();
    }
    if (path === '/designs') return [{ id: 'd9', name: 'Mutfak', itemCount: 2 }];
    server.gets.push(path);
    if (server.hold) await server.hold;
    server.read?.();
    return { thread: { ...server.thread, id: path.split('/').pop() }, messages: server.messages };
  },
}));
const lost = () => new TypeError('Failed to fetch');
const mine = (id: string, body: string) => ({ id, body, senderId: 'u1', senderName: 'Alıcı', mine: true, sentAt: at, readAt: null, attachedDesign: null, quote: null });
const goTo = async (id: string) => {
  await act(async () => page.router.navigate(`/messages/${id}`));
  await settle();
};
const toasts = () => useToastStore.getState().toasts.map((x) => x.message).join('|');
const signIn = (id: string | null) =>
  act(async () => useAuthStore.setState({ principal: id ? { id, email: 'x@example.test', role: 'END_USER' } : null }));
const refused = (code: string, statusCode = 403) => new ApiError({ statusCode, code, message: 'x' });
let page: Awaited<ReturnType<typeof mount>>;
let cache: QueryClient;
const Page = () => {
  const client = useQueryClient();
  useEffect(() => {
    cache = client;
  }, [client]);
  return <ThreadPage />;
};
const open = async () => {
  page = await mount([{ path: '/messages/:id', Component: Page }, { path: '*', Component: () => null }], '/messages/t1', 'tr');
  await settle();
};
const box = () => page.element.querySelector('textarea');
const alertText = () => page.element.querySelector('[role="alert"]')?.textContent ?? null;
const status = () => [...page.element.querySelectorAll('[role="status"]')].map((e) => e.textContent).join(' ');

beforeEach(async () => {
  server.gets = [];
  server.hold = null;
  await signIn(null);
  await signIn('u1');
  useToastStore.setState({ toasts: [] });
  server.messages = [];
  server.posts = [];
  server.read = null;
  server.reply = async () => ({});
  server.thread = {
    status: 'OPEN', product: null, vendor: { id: 'v1', slug: 'dokuma', companyName: 'Dokuma Evi' }, user: { id: 'u1', name: 'Alıcı' },
    lastMessage: null, unreadCount: 0, lastMessageAt: at, createdAt: at, restricted: false, blockedByUser: false, vendorAvailable: true,
    professionalRequest: false, quoteRequest: false,
  };
});
afterEach(() => {
  onlineManager.setOnline(true);
  page.done();
});

describe('GENEL-24: the buyer sends a message', () => {
  it('sends one message for Enter twice and the button while the answer is on its way, then empties the box', async () => {
    let answer!: (value: unknown) => void;
    server.reply = () => new Promise((resolve) => { answer = resolve; });
    await open();
    await write(box(), 'Stokta mı?');
    await enter(box()!);
    await enter(box()!);
    await submit(page.element);
    expect(server.posts).toEqual([{ body: 'Stokta mı?', designId: undefined }]);
    expect(box()!.readOnly).toBe(true);
    await act(async () => answer({}));
    await settle();
    expect(box()!.value).toBe('');
    expect(box()!.readOnly).toBe(false);
    await write(box(), 'İkinci');
    await enter(box()!);
    expect(server.posts).toHaveLength(2);
  });

  it('says why a message was not sent, keeps the text, and sends it on the next try', async () => {
    server.reply = async () => { throw new TypeError('Failed to fetch'); };
    await open();
    await write(box(), 'Stokta mı?');
    await enter(box()!);
    await settle();
    expect(alertText()).toBe('Mesajının gidip gitmediğini doğrulayamadık. Bağlantını kontrol et ve tekrar göndermeden önce mesajlarına bak.');
    expect(box()!.value).toBe('Stokta mı?');
    server.reply = async () => ({});
    await enter(box()!);
    await settle();
    expect(alertText()).toBeNull();
    expect(box()!.value).toBe('');
  });

  it('does not hold a message back while the browser is offline', async () => {
    await open();
    act(() => onlineManager.setOnline(false));
    server.reply = async () => { throw new TypeError('Failed to fetch'); };
    await write(box(), 'Stokta mı?');
    await enter(box()!);
    await settle();
    expect(alertText()).toContain('Mesajının gidip gitmediğini doğrulayamadık');
  });

  it('keeps the conversation and the text when only the refresh fails', async () => {
    server.reply = async () => { throw refused('INTERNAL_ERROR', 500); };
    await open();
    await write(box(), 'Stokta mı?');
    server.read = () => { throw refused('INTERNAL_ERROR', 500); };
    await enter(box()!);
    await settle();
    expect(alertText()).toContain('Mesajının gidip gitmediğini doğrulayamadık');
    expect(box()?.value).toBe('Stokta mı?');
  });

  it('a conversation closed meanwhile: the reason, the state and the text, and no second request', async () => {
    server.reply = async () => {
      server.thread.status = 'CLOSED';
      throw refused('THREAD_CLOSED');
    };
    await open();
    await write(box(), 'Uzun bir mesaj');
    await enter(box()!);
    await settle();
    expect(alertText()).toContain('Bu görüşme kapatıldı.');
    expect(status()).toContain('Bu görüşme kapatıldı; mesajlar okunabilir ancak yeni mesaj yazılamaz.');
    expect(box()!.value).toBe('Uzun bir mesaj');
    expect(box()!.readOnly).toBe(true);
    await enter(box()!);
    expect(server.posts).toHaveLength(1);
  });

  it.each([
    [{ status: 'CLOSED' }, 'Bu görüşme kapatıldı; mesajlar okunabilir ancak yeni mesaj yazılamaz.'],
    [{ vendorAvailable: false }, 'Bu mağaza şu anda mesaj almıyor; mesajlar okunabilir ancak yeni mesaj yazılamaz.'],
    [{ vendorAvailable: false, status: 'CLOSED' }, 'Bu mağaza şu anda mesaj almıyor'],
    [{ blockedByUser: true }, 'Bu satıcıyı engelledin'],
  ])('%o: says so and offers no box', async (state, text) => {
    Object.assign(server.thread, state);
    await open();
    expect(status()).toContain(text);
    expect(box()).toBeNull();
    expect(page.element.querySelector('button[type="submit"]')).toBeNull();
  });

  it('a text for one shop does not stand in the box of the next one, and is there again on return', async () => {
    await open();
    await write(box(), 'Yalnız t1 için');
    await goTo('t2');
    expect(box()!.value).toBe('');
    await goTo('t1');
    expect(box()!.value).toBe('Yalnız t1 için');
  });

  it.each([
    [lost(), 'Dokuma Evi için yazdığın mesajın gidip gitmediği belli değil. Metin o görüşmede duruyor.', 'Mesajının gidip gitmediğini doğrulayamadık'],
    [refused('THREAD_RESTRICTED'), 'Dokuma Evi için yazdığın mesaj gitmedi. Metin o görüşmede duruyor.', 'Mesajın gönderilemedi.'],
  ])('a send that fails after the buyer left tells them, and the text waits in that conversation only', async (failure, told, reason) => {
    let fail!: (reason: unknown) => void;
    server.reply = () => new Promise((_resolve, reject) => { fail = reject; });
    await open();
    await write(box(), 'Önemli');
    await enter(box()!);
    await goTo('t2');
    await act(async () => fail(failure));
    await settle();
    expect(toasts()).toBe(told);
    expect(box()!.value).toBe('');
    expect(alertText()).toBeNull();
    await goTo('t1');
    expect(box()!.value).toBe('Önemli');
    expect(alertText()).toContain(reason);
    // It covers the box on a phone, and says nothing new here.
    expect(toasts()).toBe('');
  });

  it('who is back in the conversation when the send fails gets the reason there, and no toast', async () => {
    let fail!: (reason: unknown) => void;
    server.reply = () => new Promise((_resolve, reject) => { fail = reject; });
    await open();
    await write(box(), 'Önemli');
    await enter(box()!);
    await goTo('t2');
    await goTo('t1');
    await act(async () => fail(refused('THREAD_RESTRICTED')));
    await settle();
    expect(alertText()).toContain('Mesajın gönderilemedi.');
    expect(toasts()).toBe('');
  });

  it('the same text twice, the second one lost before the refresh: not taken for the first one', async () => {
    await open();
    server.reply = async () => {
      server.messages = [mine('m1', 'Merhaba')];
      server.hold = new Promise(() => undefined);
      return mine('m1', 'Merhaba');
    };
    await write(box(), 'Merhaba');
    await enter(box()!);
    await settle();
    expect(page.element.querySelectorAll('p.whitespace-pre-wrap')).toHaveLength(1);
    server.reply = async () => {
      server.hold = null;
      throw lost();
    };
    await write(box(), 'Merhaba');
    await enter(box()!);
    await settle();
    expect(server.posts).toHaveLength(2);
    expect(alertText()).toContain('Mesajının gidip gitmediğini doğrulayamadık');
    expect(box()!.value).toBe('Merhaba');
  });

  it('a message with the same text but another design is not taken for the lost one', async () => {
    server.reply = async () => {
      server.messages = [mine('m1', 'Bak')];
      throw lost();
    };
    await open();
    await click(page.element.querySelector('[aria-label="Tasarım ekle"]'));
    await settle();
    await click(buttonByText(page.element, 'Mutfak · 2'));
    await write(box(), 'Bak');
    await enter(box()!);
    await settle();
    expect(server.posts).toEqual([{ body: 'Bak', designId: 'd9' }]);
    expect(alertText()).toContain('Mesajının gidip gitmediğini doğrulayamadık');
    server.reply = async () => {
      server.messages = [mine('m1', 'Bak'), { ...mine('m2', 'Bak'), attachedDesign: { id: 'd9', name: 'Mutfak', summary: { lines: [], vendors: [], total: 0, currency: 'TRY' } } }];
      throw lost();
    };
    await enter(box()!);
    await settle();
    expect(alertText()).toBeNull();
    expect(box()!.value).toBe('');
  });

  it.each(['the send', 'the read after it'])('nothing of one person is read or kept for the next one, who came during %s', async (during) => {
    let fail!: (reason: unknown) => void;
    let release!: () => void;
    server.reply = () => new Promise((_resolve, reject) => { fail = reject; });
    await open();
    await write(box(), 'Gizli');
    await enter(box()!);
    await goTo('else/where');
    let put!: MockInstance;
    const next = async () => {
      await signIn(null);
      cache.clear();
      await signIn('u2');
      server.gets = [];
      put = vi.spyOn(cache, 'setQueryData');
    };
    if (during === 'the send') await next();
    else server.hold = new Promise<void>((resolve) => { release = resolve; });
    await act(async () => fail(lost()));
    await settle();
    if (during !== 'the send') {
      expect(server.gets).toContain('/inquiries/t1');
      await next();
      await act(async () => release());
      await settle();
    }
    expect(server.gets).toEqual([]);
    expect(put).not.toHaveBeenCalled();
    expect(toasts()).toBe('');
  });

  it('a message that is answered after another person signed in is not put into their cache', async () => {
    let answer!: (value: unknown) => void;
    server.reply = () => new Promise((resolve) => { answer = resolve; });
    await open();
    await write(box(), 'Gizli');
    await enter(box()!);
    await signIn('u2');
    await act(async () => answer(mine('m1', 'Gizli')));
    await settle();
    expect(page.element.textContent).not.toContain('Gizli');
  });

  it('a running send stays guarded when the buyer leaves and comes back', async () => {
    let answer!: (value: unknown) => void;
    server.reply = () => new Promise((resolve) => { answer = resolve; });
    await open();
    await write(box(), 'Bir kez');
    await enter(box()!);
    await goTo('t2');
    await goTo('t1');
    await enter(box()!);
    expect(server.posts).toHaveLength(1);
    await act(async () => answer({}));
    await settle();
    expect(box()!.value).toBe('');
    expect(toasts()).toBe('');
  });

  it('unsent texts go when the signed-in person changes, also one whose send is still running', async () => {
    let fail!: (reason: unknown) => void;
    server.reply = () => new Promise((_resolve, reject) => { fail = reject; });
    await open();
    await write(box(), 'Gizli');
    await enter(box()!);
    await signIn('u2');
    expect(box()!.value).toBe('');
    await act(async () => fail(lost()));
    await settle();
    expect(box()!.value).toBe('');
    expect(alertText()).toBeNull();
    expect(toasts()).toBe('');
    await write(box(), 'Yarım');
    await signIn(null);
    expect(box()!.value).toBe('');
  });

  it('a message that was stored although its answer got lost counts as sent', async () => {
    server.messages = [mine('m0', 'Bir kez')];
    server.reply = async () => {
      server.messages = [mine('m0', 'Bir kez'), mine('m1', 'Bir kez')];
      throw lost();
    };
    await open();
    await write(box(), 'Bir kez');
    await enter(box()!);
    await settle();
    expect(alertText()).toBeNull();
    expect(box()!.value).toBe('');
    expect(page.element.querySelectorAll('p.whitespace-pre-wrap')).toHaveLength(2);
  });

  it('an older message with the same text is not taken for the lost one', async () => {
    server.messages = [mine('m0', 'Bir kez')];
    server.reply = async () => { throw lost(); };
    await open();
    await write(box(), 'Bir kez');
    await enter(box()!);
    await settle();
    expect(alertText()).toContain('Mesajının gidip gitmediğini doğrulayamadık');
    expect(box()!.value).toBe('Bir kez');
  });

  it('no design can be attached or taken away while a send runs', async () => {
    let answer!: (value: unknown) => void;
    server.reply = () => new Promise((resolve) => { answer = resolve; });
    await open();
    const attach = () => page.element.querySelector<HTMLButtonElement>('[aria-label="Tasarım ekle"]')!;
    await click(attach());
    await settle();
    await click(buttonByText(page.element, 'Mutfak · 2'));
    await click(attach());
    await write(box(), 'Bak');
    await enter(box()!);
    for (const button of [attach(), buttonByText(page.element, 'Mutfak · 2'), buttonByText(page.element, 'Vazgeç')])
      expect((button as HTMLButtonElement).disabled).toBe(true);
    await act(async () => answer({}));
    await settle();
    expect(server.posts).toEqual([{ body: 'Bak', designId: 'd9' }]);
    expect(page.element.querySelector('form')!.textContent).not.toContain('Ekli tasarım');
  });

  it('the reason goes when the text is edited, and when the conversation is open again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.reply = async () => { throw refused('INTERNAL', 400); };
    await open();
    await write(box(), 'x');
    await enter(box()!);
    await settle();
    expect(alertText()).not.toBeNull();
    await write(box(), 'xy');
    expect(alertText()).toBeNull();

    server.reply = async () => {
      server.thread.status = 'CLOSED';
      throw refused('THREAD_CLOSED');
    };
    await enter(box()!);
    await settle();
    expect(alertText()).toContain('Bu görüşme kapatıldı.');
    server.thread.status = 'OPEN';
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
      await settle();
    } finally {
      vi.useRealTimers();
    }
    expect(box()!.readOnly).toBe(false);
    expect(alertText()).toBeNull();
    expect(box()!.value).toBe('xy');
  });

  it('an older API without the new fields still offers the box', async () => {
    delete server.thread.vendorAvailable;
    delete server.thread.blockedByUser;
    await open();
    expect(box()).not.toBeNull();
  });
});

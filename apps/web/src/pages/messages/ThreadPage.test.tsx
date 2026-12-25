// @vitest-environment jsdom
import { onlineManager } from '@tanstack/react-query';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import { mount } from '../../buildings/testkit';
import { enter, settle, submit, write } from '../../messaging/composerTestkit';
import { ThreadPage } from './ThreadPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => undefined;

const at = '2026-12-20T09:00:00.000Z';
const server = vi.hoisted(() => ({ thread: {} as Record<string, unknown>, reply: null as unknown as () => Promise<unknown>, posts: [] as unknown[], read: null as null | (() => never) }));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options?: { method?: string; body?: unknown }) => {
    if (options?.method === 'POST') {
      if (!path.endsWith('/messages')) return undefined;
      server.posts.push(options.body);
      return server.reply();
    }
    server.read?.();
    return { thread: { ...server.thread, id: path.split('/').pop() }, messages: [] };
  },
}));
const refused = (code: string, statusCode = 403) => new ApiError({ statusCode, code, message: 'x' });
let page: Awaited<ReturnType<typeof mount>>;
const open = async () => {
  page = await mount([{ path: '/messages/:id', Component: () => <ThreadPage scope="user" /> }], '/messages/t1', 'tr');
  await settle();
};
const box = () => page.element.querySelector('textarea');
const alertText = () => page.element.querySelector('[role="alert"]')?.textContent ?? null;
const status = () => [...page.element.querySelectorAll('[role="status"]')].map((e) => e.textContent).join(' ');

beforeEach(() => {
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
    expect(alertText()).toBe('Mesajın gönderilemedi. Renoda’ya ulaşılamadı. Bağlantını kontrol edip tekrar dene.');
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
    expect(alertText()).toContain('Mesajın gönderilemedi.');
  });

  it('keeps the conversation and the text when only the refresh fails', async () => {
    server.reply = async () => { throw refused('INTERNAL_ERROR', 500); };
    await open();
    await write(box(), 'Stokta mı?');
    server.read = () => { throw refused('INTERNAL_ERROR', 500); };
    await enter(box()!);
    await settle();
    expect(alertText()).toContain('Beklenmeyen bir hata oluştu');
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

  it('a text for one shop does not stand in the box of the next one', async () => {
    await open();
    await write(box(), 'Yalnız t1 için');
    await act(async () => page.router.navigate('/messages/t2'));
    await settle();
    expect(box()!.value).toBe('');
  });

  it('an older API without the new fields still offers the box', async () => {
    delete server.thread.vendorAvailable;
    delete server.thread.blockedByUser;
    await open();
    expect(box()).not.toBeNull();
  });
});

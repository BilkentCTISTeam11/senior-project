// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import { mount } from '../../buildings/testkit';
import { enter, settle, submit, write } from '../../messaging/composerTestkit';
import { useToastStore } from '../../components/ui/Toast';
import { useUnsent } from '../../messaging/useComposer';
import { VendorConversation } from './VendorConversation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => undefined;

const at = '2026-12-20T09:00:00.000Z';
const server = vi.hoisted(() => ({ thread: {} as Record<string, unknown>, reply: null as unknown as () => Promise<unknown>, posts: 0, down: false }));
vi.mock('../access', () => ({ useVendorAccess: () => ({ canPublish: true }) }));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options?: { method?: string }) => {
    if (options?.method === 'POST') {
      if (!path.endsWith('/messages')) return undefined;
      server.posts += 1;
      return server.reply();
    }
    if (server.down) throw new TypeError('Failed to fetch');
    return { thread: server.thread, messages: [] };
  },
}));
let page: Awaited<ReturnType<typeof mount>>;
const open = async () => {
  page = await mount([{ path: '/', Component: () => <VendorConversation threadId="t1" /> }], '/', 'tr');
  await settle();
};
const box = () => page.element.querySelector('textarea')!;

beforeEach(() => {
  useUnsent.setState({ texts: {} });
  useToastStore.setState({ toasts: [] });
  server.posts = 0;
  server.down = false;
  server.reply = async () => ({});
  server.thread = {
    id: 't1', status: 'OPEN', product: null, vendor: { id: 'v1', slug: 'dokuma', companyName: 'Dokuma Evi' }, user: { id: 'u1', name: 'Alıcı' },
    lastMessage: null, unreadCount: 0, lastMessageAt: at, createdAt: at, restricted: false, blockedByUser: false, vendorAvailable: true,
    professionalRequest: false, quoteRequest: false,
  };
});
afterEach(() => page.done());

describe('GENEL-24: the vendor answers', () => {
  it('sends one message for Enter twice and the button while the answer is on its way', async () => {
    let answer!: (value: unknown) => void;
    server.reply = () => new Promise((resolve) => { answer = resolve; });
    await open();
    await write(box(), 'Evet, stokta.');
    await enter(box());
    await enter(box());
    await submit(page.element);
    expect(server.posts).toBe(1);
    const quick = page.element.querySelector<HTMLButtonElement>('form button[type="button"]')!;
    expect(quick.disabled).toBe(true);
    await act(async () => answer({}));
    await settle();
    expect(box().value).toBe('');
  });

  it('announces why an answer was not sent and keeps the text and the conversation', async () => {
    server.reply = async () => {
      server.down = true;
      throw new TypeError('Failed to fetch');
    };
    await open();
    await write(box(), 'Evet, stokta.');
    await enter(box());
    await settle();
    expect(page.element.querySelector('[role="alert"]')?.textContent).toBe('Mesajınızın gidip gitmediğini doğrulayamadık. Bağlantınızı kontrol edin ve tekrar göndermeden önce mesajlarınıza bakın.');
    expect(box().value).toBe('Evet, stokta.');
  });

  it('an answer that fails after the vendor left: they are told in the portal, and the text is there on return', async () => {
    let fail!: (reason: unknown) => void;
    server.reply = () => new Promise((_resolve, reject) => { fail = reject; });
    page = await mount(
      [
        { path: '/', Component: () => <VendorConversation threadId="t1" /> },
        { path: '/else', Component: () => null },
      ],
      '/',
      'tr',
    );
    await settle();
    await write(box(), 'Evet, stokta.');
    await enter(box());
    await act(async () => page.router.navigate('/else'));
    await act(async () => fail(new ApiError({ statusCode: 403, code: 'THREAD_BLOCKED', message: 'x' })));
    await settle();
    expect(useToastStore.getState().toasts.map((x) => x.message)).toEqual([
      'Alıcı için yazdığınız mesaj gitmedi. Metin o görüşmede duruyor.',
    ]);
    await act(async () => page.router.navigate('/'));
    await settle();
    expect(box().value).toBe('Evet, stokta.');
    expect(page.element.querySelector('[role="alert"]')?.textContent).toBe('Mesajınız gönderilemedi. Bu görüşme engellendi.');
  });

  it.each([
    [{ restricted: true }, 'Bu görüşme Renoda ekibi tarafından kısıtlandı'],
    [{ blockedByUser: true }, 'Müşteri bu görüşmeyi engelledi'],
    [{ status: 'CLOSED' }, 'Bu konuşma kapalı'],
  ])('%o: says so and the composer is off, as the API refuses it', async (state, text) => {
    Object.assign(server.thread, state);
    await open();
    expect(page.element.textContent).toContain(text);
    expect(box().disabled).toBe(true);
    await submit(page.element);
    expect(server.posts).toBe(0);
  });

  it('a refusal that was not known on the page reads as a sentence', async () => {
    server.reply = async () => { throw new ApiError({ statusCode: 403, code: 'THREAD_BLOCKED', message: 'x' }); };
    await open();
    await write(box(), 'Merhaba');
    await enter(box());
    await settle();
    expect(page.element.querySelector('[role="alert"]')?.textContent).toBe('Mesajınız gönderilemedi. Bu görüşme engellendi.');
  });
});

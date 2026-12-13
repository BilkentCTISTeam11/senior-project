// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../auth/auth.store';
import { chatFetch, chatJson } from './chat.api';
afterEach(() => {
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});
it('refreshes a safe status read and sends a spending POST once with the fresh token', async () => {
  useAuthStore.setState({
    accessToken: 'expired',
    principal: { id: 'u1', email: 'a@example.test', role: 'END_USER' },
  });
  const token = `x.${btoa(JSON.stringify({ sub: 'u1', email: 'a@example.test', role: 'END_USER', exp: Date.now() / 1000 + 3600 }))}.x`;
  let statusReads = 0;
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    if (String(url).endsWith('/auth/refresh'))
      return new Response(JSON.stringify({ accessToken: token }), { status: 200 });
    if (String(url).endsWith('/status'))
      return new Response(
        JSON.stringify(statusReads++ ? { enabled: true } : { code: 'TOKEN_INVALID' }),
        { status: statusReads > 1 ? 200 : 401 },
      );
    return new Response(JSON.stringify({ code: 'TOKEN_INVALID' }), { status: 401 });
  });
  vi.stubGlobal('fetch', fetcher);
  const signal = new AbortController().signal;
  await expect(chatJson('/status', signal)).resolves.toEqual({ enabled: true });
  await expect(
    chatFetch('/conversations/c1/messages', signal, { text: 'Hello', mode: 'fast' }),
  ).rejects.toMatchObject({ code: 'TOKEN_INVALID' });
  const calls = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'));
  expect(calls).toHaveLength(1);
  expect(calls[0]![1]?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
  expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh'))).toHaveLength(
    1,
  );
});
it.each(['ACCOUNT_SUSPENDED', 'ADMIN_DISABLED', 'VENDOR_MEMBERSHIP_ENDED'])(
  'clears a revoked session on spending POST %s without retry',
  async (code) => {
    useAuthStore.setState({
      accessToken: 'token',
      principal: { id: 'u1', email: 'a@example.test', role: 'END_USER' },
    });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ code }), { status: 403 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(
      chatFetch('/conversations/c1/messages', new AbortController().signal, {
        text: 'Hello',
        mode: 'fast',
      }),
    ).rejects.toMatchObject({ code });
    expect(useAuthStore.getState().principal).toBeNull();
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

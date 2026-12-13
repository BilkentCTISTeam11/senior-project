import { createHostBridgeCore, STEP_UP_PROMPTS_PER_MINUTE } from '../embed/core';
import { injectedBootstrap } from '../embed/bridge';
import { parseHostToWeb, parseWebToHost } from '../editor/protocol';

/** M4 (docs/architecture/mobile-admin-vendor-access.md O5): the page's `auth/stepUp` in the shared bridge core. */
function core(stepUp?: (method: 'totp' | 'password') => Promise<boolean>) {
  const options = {
    send: jest.fn(),
    getToken: jest.fn(async () => 'fresh' as string | null),
    refresh: jest.fn(async () => 'refreshed'),
    locale: () => 'en' as const,
    onReady: jest.fn(),
    onMessage: jest.fn(),
    onAuthError: jest.fn(),
    sendTokenOnReady: true,
    ...(stepUp ? { stepUp: jest.fn(stepUp) } : {}),
  };
  return { options, bridge: createHostBridgeCore(options) };
}
const ask = (requestId: string, method: 'totp' | 'password' = 'totp') => ({ type: 'auth/stepUp', requestId, method });

it('parses auth/stepUp from the page and auth/stepUpResult from the host, never the other way round', () => {
  expect(parseWebToHost(ask('s1'))).toEqual(ask('s1'));
  expect(parseWebToHost({ ...ask('s1'), method: 'recovery' })).toBeNull();
  expect(parseHostToWeb({ type: 'auth/stepUpResult', requestId: 's1', ok: true })).toEqual({ type: 'auth/stepUpResult', requestId: 's1', ok: true });
  expect(parseHostToWeb(ask('s1'))).toBeNull();
  expect(parseWebToHost({ type: 'auth/stepUpResult', requestId: 's1', ok: true })).toBeNull();
});

it('a passed check sends a fresh token, then ok for the same request id; the page message never reaches onMessage', async () => {
  const { options, bridge } = core(async () => true);
  await bridge.receive(JSON.stringify(ask('s1', 'password')));
  expect(options.stepUp).toHaveBeenCalledWith('password');
  expect(options.send.mock.calls).toEqual([[{ type: 'auth/token', accessToken: 'fresh' }], [{ type: 'auth/stepUpResult', requestId: 's1', ok: true }]]);
  expect(options.onMessage).not.toHaveBeenCalled();
});

it('cancel or a failed prompt answers ok: false and sends no token', async () => {
  const cancelled = core(async () => false);
  await cancelled.bridge.receive(ask('s1'));
  expect(cancelled.options.send.mock.calls).toEqual([[{ type: 'auth/stepUpResult', requestId: 's1', ok: false }]]);
  const thrown = core(async () => { throw new Error('offline'); });
  await thrown.bridge.receive(ask('s2'));
  expect(thrown.options.send.mock.calls).toEqual([[{ type: 'auth/stepUpResult', requestId: 's2', ok: false }]]);
});

it('a host without a prompt (the editor) answers ok: false at once', async () => {
  const { options, bridge } = core();
  await bridge.receive(ask('s1'));
  expect(options.send.mock.calls).toEqual([[{ type: 'auth/stepUpResult', requestId: 's1', ok: false }]]);
});

it('one prompt at a time: a second request while one is open is refused at once', async () => {
  let release: (ok: boolean) => void = () => {};
  const { options, bridge } = core(() => new Promise<boolean>((resolve) => { release = resolve; }));
  const first = bridge.receive(ask('s1'));
  await bridge.receive(ask('s2'));
  expect(options.send.mock.calls).toEqual([[{ type: 'auth/stepUpResult', requestId: 's2', ok: false }]]);
  release(true);
  await first;
  expect(options.send).toHaveBeenLastCalledWith({ type: 'auth/stepUpResult', requestId: 's1', ok: true });
  expect(options.stepUp).toHaveBeenCalledTimes(1);
});

it('a reload while the prompt is open drops the answer', async () => {
  let release: (ok: boolean) => void = () => {};
  const { options, bridge } = core(() => new Promise<boolean>((resolve) => { release = resolve; }));
  const pending = bridge.receive(ask('s1'));
  bridge.reset();
  release(true);
  await pending;
  expect(options.send).not.toHaveBeenCalled();
});

it('a signed-out session after the check ends the panel instead of reporting success', async () => {
  const { options, bridge } = core(async () => true);
  options.getToken.mockResolvedValueOnce(null);
  await bridge.receive(ask('s1'));
  expect(options.onAuthError).toHaveBeenCalledTimes(1);
  expect(options.send.mock.calls).toEqual([[{ type: 'auth/stepUpResult', requestId: 's1', ok: false }]]);
});

it(`rate limits the prompts a page may open (${STEP_UP_PROMPTS_PER_MINUTE} a minute)`, async () => {
  const { options, bridge } = core(async () => false);
  for (let n = 0; n <= STEP_UP_PROMPTS_PER_MINUTE; n++) await bridge.receive(ask(`s${n}`));
  expect(options.stepUp).toHaveBeenCalledTimes(STEP_UP_PROMPTS_PER_MINUTE);
  expect(options.send).toHaveBeenCalledWith({ type: 'error', message: 'auth/stepUp rate limit exceeded' });
  expect(options.send).toHaveBeenLastCalledWith({ type: 'auth/stepUpResult', requestId: `s${STEP_UP_PROMPTS_PER_MINUTE}`, ok: false });
});

it('panels tell the page that this build has the prompt', () => {
  expect(injectedBootstrap({ locale: 'tr', stepUp: true }, 'https://web.example')).toContain('"stepUp":true');
  expect(injectedBootstrap({ locale: 'tr' }, 'https://web.example')).not.toContain('stepUp');
});

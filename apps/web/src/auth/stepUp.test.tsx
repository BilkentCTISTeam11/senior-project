// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../api/client';
import { setHostStepUpSupportForTests } from '../embed/bootstrap';
import { resetEmbedForTests } from '../embed/host';
import i18n from '../i18n';
import { useAuthStore } from './auth.store';
import { StepUpDialog } from './StepUpDialog';
import { resetStepUpForTests, useStepUpStore } from './stepUp';

/** M4: 403 STEP_UP_REQUIRED → one prompt, POST /auth/step-up, one retry. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
const render = (node: React.ReactNode) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
};
const cleanup = () => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
};
const waitFor = (check: () => void) => vi.waitFor(check, { timeout: 2000 });
const dialogs = () => document.querySelectorAll('[role="dialog"]');
const findInput = async (label: string) => {
  let input: HTMLInputElement | null = null;
  await waitFor(() => {
    const element = [...document.querySelectorAll('label')].find((l) => l.textContent === label);
    input = element ? document.getElementById(element.htmlFor) as HTMLInputElement | null : null;
    expect(input).toBeTruthy();
  });
  return input!;
};
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!;
const findButton = async (name: string) => { await waitFor(() => expect(button(name)).toBeTruthy()); return button(name); };
const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const click = (element: HTMLElement) => act(() => { element.click(); });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const required = (method: 'totp' | 'password') =>
  json(403, { statusCode: 403, code: 'STEP_UP_REQUIRED', message: 'm', details: { method, windowSeconds: 300 } });

type Call = { url: string; body?: string };

function server(handler: (call: Call, index: number) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url, body: init?.body as string | undefined };
    calls.push(call);
    return handler(call, calls.length - 1);
  }));
  return calls;
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  resetStepUpForTests();
  useAuthStore.getState().setTokens({ accessToken: 'header.eyJzdWIiOiJ1In0.sig' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetEmbedForTests();
  setHostStepUpSupportForTests(false);
  delete (window as { ReactNativeWebView?: unknown }).ReactNativeWebView;
});

describe('browser', () => {
  it('cancels a scoped sensitive request when the store changes during step-up', async () => {
    const session = (vendorId: string) => ({ accessToken: `header.${btoa(JSON.stringify({ sub: 'u', role: 'VENDOR_USER', vendorId }))}.sig` });
    useAuthStore.getState().setTokens(session('first'));
    const calls = server(() => required('password'));
    const request = api('/vendor/commerce/submerchant', {
      method: 'PUT', body: { iban: 'sandbox-only' }, principalScope: { id: 'u', vendorId: 'first' },
    });
    const cancelled = expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await waitFor(() => expect(useStepUpStore.getState().pending).toBeTruthy());
    useAuthStore.getState().setTokens(session('second'));
    await cancelled;
    useStepUpStore.getState().finish(true);
    expect(calls).toHaveLength(1);
  });
  it('asks for the password, posts it, then retries the request once', async () => {
    let passed = false;
    const calls = server((call) => {
      if (call.url.endsWith('/auth/step-up')) { passed = true; return json(200, { freshUntil: '2026-12-01T12:05:00.000Z', windowSeconds: 300 }); }
      return passed ? json(200, { closed: 2 }) : required('password');
    });
    render(<StepUpDialog />);
    const result = api<{ closed: number }>('/admin/accounts/a/sessions/close', { method: 'POST' });
    const input = await findInput('Password');
    type(input, 'secret-password');
    click(button('Confirm'));
    await expect(result).resolves.toEqual({ closed: 2 });
    expect(calls.map((c) => c.url)).toEqual(['/api/v1/admin/accounts/a/sessions/close', '/api/v1/auth/step-up', '/api/v1/admin/accounts/a/sessions/close']);
    expect(JSON.parse(calls[1]!.body!)).toEqual({ password: 'secret-password' });
    await waitFor(() => expect(dialogs()).toHaveLength(0));
  });

  it('a wrong code stays in the dialog with its message; concurrent requests share one prompt', async () => {
    let passed = false;
    const calls = server((call) => {
      if (call.url.endsWith('/auth/step-up')) {
        if (JSON.parse(call.body!).code === '000000') return json(403, { statusCode: 403, code: 'STEP_UP_CODE_INVALID', message: 'm' });
        passed = true;
        return json(200, { freshUntil: 'x', windowSeconds: 300 });
      }
      return passed ? json(200, { ok: true }) : required('totp');
    });
    render(<StepUpDialog />);
    const both = Promise.all([api('/vendor/team/invites', { method: 'POST', body: {} }), api('/vendor/me/plan', { method: 'POST', body: {} })]);
    type(await findInput('Code'), '000000');
    click(button('Confirm'));
    await waitFor(() => expect(document.body.textContent).toContain('That code is not right.'));
    expect(dialogs()).toHaveLength(1);
    type(await findInput('Code'), '123456');
    click(button('Confirm'));
    await expect(both).resolves.toEqual([{ ok: true }, { ok: true }]);
    expect(calls.filter((c) => c.url.endsWith('/auth/step-up'))).toHaveLength(2);
  });

  it('cancel gives up: the request fails with STEP_UP_REQUIRED and is not retried', async () => {
    const calls = server(() => required('password'));
    render(<StepUpDialog />);
    const result = api('/admin/settings', { method: 'PUT', body: {} }).catch((e: unknown) => e);
    click(await findButton('Cancel'));
    const error = await result;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('STEP_UP_REQUIRED');
    expect(calls).toHaveLength(1);
  });

  it('a second STEP_UP_REQUIRED after passing is not retried again', async () => {
    const calls = server((call) => (call.url.endsWith('/auth/step-up') ? json(200, {}) : required('password')));
    render(<StepUpDialog />);
    const result = api('/admin/settings', { method: 'PUT', body: {} }).catch((e: unknown) => e);
    type(await findInput('Password'), 'p');
    click(button('Confirm'));
    expect(((await result) as ApiError).code).toBe('STEP_UP_REQUIRED');
    expect(calls.map((c) => c.url.endsWith('/auth/step-up'))).toEqual([false, true, false]);
  });
});

describe('embedded in the app', () => {
  const posted: unknown[] = [];
  beforeEach(() => {
    posted.length = 0;
    (window as { ReactNativeWebView?: unknown }).ReactNativeWebView = { postMessage: (m: string) => posted.push(JSON.parse(m)) };
  });

  it('asks the app (never shows its own dialog) and retries once the app answers ok', async () => {
    setHostStepUpSupportForTests(true);
    let passed = false;
    server(() => (passed ? json(200, { ok: true }) : required('totp')));
    render(<StepUpDialog />);
    const result = api('/vendor/team/invites', { method: 'POST', body: {} });
    await waitFor(() => expect(posted).toHaveLength(1));
    const request = posted[0] as { type: string; requestId: string; method: string };
    expect(request).toMatchObject({ type: 'auth/stepUp', method: 'totp' });
    expect(dialogs()).toHaveLength(0);
    passed = true;
    act(() => window.__keyifHostReceive?.({ type: 'auth/stepUpResult', requestId: 'other', ok: true }));
    act(() => window.__keyifHostReceive?.({ type: 'auth/stepUpResult', requestId: request.requestId, ok: true }));
    await expect(result).resolves.toEqual({ ok: true });
  });

  it('an app build without the prompt gets STEP_UP_APP_UPDATE at once', async () => {
    server(() => required('password'));
    const error = await api('/vendor/me/plan', { method: 'POST', body: {} }).catch((e: unknown) => e);
    expect((error as ApiError).code).toBe('STEP_UP_APP_UPDATE');
    expect(posted).toEqual([]);
  });
});

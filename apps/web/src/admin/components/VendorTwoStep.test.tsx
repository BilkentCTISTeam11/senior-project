// @vitest-environment jsdom
// GENEL-17 (z8tj1j2xb0): the reset of a vendor's two-step verification on the store's admin page.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import i18n from '../../i18n';
import tr from '../../i18n/locales/tr.json';
import type * as Access from '../access.api';
import { VendorTwoStep } from './VendorTwoStep';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({ admin: vi.fn(), api: vi.fn(), embedded: false }));
vi.mock('../access.api', async (original) => ({ ...(await original<typeof Access>()), useAdminMe: mocks.admin }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api }));
vi.mock('../../embed/host', async (original) => ({ ...(await original<object>()), isEmbedded: () => mocks.embedded }));

const TR = tr.admin.vendorTwoStep;
const OWNER = { userId: 'u1', name: 'Ada', email: 'ada@test.local', role: 'OWNER' as const };
const MEMBER = { userId: 'u2', name: 'Can', email: 'can@test.local', role: 'MEMBER' as const };

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
const flush = () => act(async () => { for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const render = async (twoStepAccounts: Parameters<typeof VendorTwoStep>[0]['vendor']['twoStepAccounts'], contactPhone: string | null = '0212 000 00 00') => {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <VendorTwoStep vendor={{ id: 'v1', contactPhone, twoStepAccounts }} />
    </QueryClientProvider>,
  ));
  await flush();
};
const dialog = () => host.querySelector('[role="dialog"]');
const buttons = (within: ParentNode = host) => [...within.querySelectorAll('button')].filter((b) => b.textContent === TR.reset);
const click = async (el: Element | undefined) => { await act(async () => (el as HTMLElement).click()); await flush(); };
const write = (value: string) => act(async () => {
  const field = dialog()!.querySelector('textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('tr');
  mocks.embedded = false;
  mocks.admin.mockReturnValue({ data: { role: 'VENDOR_OPS', areas: ['vendors'], readOnly: false } });
  mocks.api.mockResolvedValue({ sessionsClosed: 1 });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
});

it('shows nothing while the server does not offer the code to vendors, with an older server, or in the phone\'s panel', async () => {
  await render(null);
  expect(host.innerHTML).toBe('');
  await render(undefined);
  expect(host.innerHTML).toBe('');
  mocks.embedded = true;
  await render([OWNER]);
  expect(host.innerHTML).toBe('');
});

it('says when nobody in the store has it on', async () => {
  await render([]);
  expect(host.textContent).toContain(TR.none);
  expect(buttons()).toHaveLength(0);
});

it('a read-only role cannot open the dialog, should a server name the accounts to it', async () => {
  mocks.admin.mockReturnValue({ data: { role: 'ANALYST', areas: ['vendors'], readOnly: true } });
  await render([OWNER]);
  expect(host.textContent).toContain('ada@test.local');
  expect(buttons()[0]!.closest('fieldset')!.disabled).toBe(true);
});

it('the dialog says what happens, how to check the person and what to do in the stolen case; a reason is required', async () => {
  await render([OWNER, MEMBER]);
  await click(buttons()[0]);
  const text = dialog()!.textContent;
  for (const part of [TR.dialogBody, TR.checkTitle, '0212 000 00 00', TR.stolen]) expect(text).toContain(part);
  expect(text).not.toContain(TR.checkMember);
  await click(buttons(dialog()!)[0]);
  expect(mocks.api).not.toHaveBeenCalled();
  expect(dialog()!.textContent).toContain(tr.admin.decision.noteRequired);
});

it('a member: the store owner is asked too; the reset names the person and the reason, then says that it is done', async () => {
  await render([OWNER, MEMBER], null);
  await click(buttons()[1]);
  expect(dialog()!.textContent).toContain(TR.checkMember);
  expect(dialog()!.textContent).toContain(TR.noPhone);
  await write('  Telefonunu kaybetti  ');
  await click(buttons(dialog()!)[0]);
  expect(mocks.api.mock.calls).toEqual([['/admin/vendors/v1/members/u2/mfa/reset', { method: 'POST', body: { reason: 'Telefonunu kaybetti' } }]]);
  expect(dialog()).toBeNull();
  expect(host.querySelector('[role="status"]')!.textContent).toContain('Can için sıfırlandı');
});

it('the dialog opens at its title: the focus on the reason does not scroll', async () => {
  const focus = vi.spyOn(HTMLTextAreaElement.prototype, 'focus');
  await render([OWNER]);
  await click(buttons()[0]);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(document.activeElement).toBe(dialog()!.querySelector('textarea'));
  focus.mockRestore();
});

it('another admin was faster: the dialog says so', async () => {
  mocks.api.mockRejectedValue(new ApiError({ statusCode: 409, code: 'MFA_NOT_SET_UP', message: 'x' }));
  await render([OWNER]);
  await click(buttons()[0]);
  await write('Telefonunu kaybetti');
  await click(buttons(dialog()!)[0]);
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe(tr.admin.errors.MFA_NOT_SET_UP);
});

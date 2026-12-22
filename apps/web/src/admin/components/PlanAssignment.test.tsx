// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { PlanAssignment } from './PlanAssignment';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  plans: vi.fn(),
  api: vi.fn(),
  embedded: false,
}));
vi.mock('../access.api', () => ({ useAdminMe: mocks.admin }));
vi.mock('../insights.api', () => ({ usePlans: mocks.plans }));
vi.mock('../../api/client', () => ({ api: mocks.api, isApiError: () => false }));
vi.mock('../../embed/host', () => ({ isEmbedded: () => mocks.embedded }));

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
const render = async (audience: 'END_USER' | 'VENDOR' = 'END_USER') => {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <PlanAssignment id="one" audience={audience} current={{ code: audience === 'VENDOR' ? 'vendor_free' : 'user_free', name: 'Free' }} />
    </QueryClientProvider>,
  ));
};

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('en');
  mocks.embedded = false;
  mocks.admin.mockReturnValue({ data: { role: 'SUPER_ADMIN', areas: ['settings'], readOnly: false } });
  mocks.plans.mockReturnValue({ isSuccess: true, data: { plans: [
    { id: 'f', code: 'user_free', name: 'Free', audience: 'END_USER' },
    { id: 'p', code: 'user_plus_monthly', name: 'Plus', audience: 'END_USER' },
    { id: 'vp', code: 'vendor_pro_monthly', name: 'Vendor Pro', audience: 'VENDOR' },
  ] } });
  mocks.api.mockResolvedValue({});
  client = new QueryClient();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
});

describe('admin plan assignment', () => {
  it('does not request the plan catalogue for a read-only or embedded admin', async () => {
    mocks.admin.mockReturnValueOnce({ data: { role: 'ANALYST', areas: ['settings'], readOnly: true } });
    await render();
    expect(mocks.plans).toHaveBeenLastCalledWith(false);
    expect(host.querySelector('form')).toBeNull();

    mocks.embedded = true;
    await render();
    expect(mocks.plans).toHaveBeenLastCalledWith(false);
    expect(host.querySelector('form')).toBeNull();
  });

  it.each([
    ['END_USER', 'user_plus_monthly', '/admin/users/one/plan'],
    ['VENDOR', 'vendor_pro_monthly', '/admin/vendors/one/plan'],
  ] as const)('submits only a plan in the %s audience through the admin API client', async (audience, code, path) => {
    await render(audience);
    const select = host.querySelector('select')!;
    const valid = Array.from(select.options).filter((option) => option.value && !option.disabled);
    expect(valid.map((option) => option.value)).toEqual([code]);
    await act(async () => {
      select.value = code;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(mocks.api).toHaveBeenCalledExactlyOnceWith(path, {
      method: 'POST',
      body: { planCode: code, note: undefined },
    });
  });
});

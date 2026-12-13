// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import type * as ApiClient from '../../api/client';
import { useAuthStore } from '../../auth/auth.store';
import { testI18n } from '../../test-i18n';
import { VendorAccessProvider } from '../../vendor/access';
import { type VendorMe } from '../../vendor/vendor.api';
import { VendorSandboxEnrollmentPage } from './VendorSandboxEnrollmentPage';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', async (original) => ({ ...await original<typeof ApiClient>(), api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

beforeEach(() => {
  api.mockReset();
  useAuthStore.setState({ principal: { id: 'owner', email: 'owner@example.test', role: 'VENDOR_USER', vendorId: 'store' } });
});

afterEach(() => {
  act(() => root?.unmount());
  client?.clear();
  container?.remove();
  useAuthStore.getState().clear();
});

async function mount(overrides: Partial<VendorMe> = {}) {
  const i18n = await testI18n('en');
  const vendor = { id: 'store', status: 'APPROVED', memberRole: 'OWNER', commerceAvailable: true, ...overrides } as VendorMe;
  container = document.createElement('div');
  document.body.appendChild(container);
  client = new QueryClient();
  root = createRoot(container);
  act(() => root.render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/vendor/orders/payment-enrollment']}><Routes>
      <Route path="/vendor/orders/payment-enrollment" element={<VendorAccessProvider vendor={vendor}><VendorSandboxEnrollmentPage /></VendorAccessProvider>} />
      <Route path="/vendor" element={<p>Vendor home</p>} />
    </Routes></MemoryRouter>
  </QueryClientProvider></I18nextProvider>));
  await settle();
}

it('keeps the form unavailable when sandbox enrollment is disabled', async () => {
  api.mockRejectedValue(new ApiError({ statusCode: 503, code: 'COMMERCE_SANDBOX_UNAVAILABLE', message: 'Fixture' }));
  await mount();
  expect(container.querySelector('form')).toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('currently unavailable');
});

it('redirects a team member without querying the enrollment endpoint', async () => {
  await mount({ memberRole: 'MEMBER' });
  expect(container.textContent).toBe('Vendor home');
  expect(api).not.toHaveBeenCalled();
});

it('checks the stored status after an enrollment response is lost', async () => {
  let submitted = false;
  api.mockImplementation(async (_endpoint: string, options: { method?: string } = {}) => {
    if (options.method === 'PUT') {
      submitted = true;
      throw new Error('Fixture transport error');
    }
    return { state: submitted ? 'RECONCILING' : 'NOT_STARTED', legalType: submitted ? 'PERSONAL' : null };
  });
  await mount();
  const form = container.querySelector('form')!;
  (form.elements.namedItem('iban') as HTMLInputElement).value = 'TR001234567890123456789012';
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await settle();
  expect(container.querySelector('form')).toBeNull();
  expect(container.querySelector('button')?.textContent).toBe('Recheck enrollment');
});

it('submits only the selected legal fields and rechecks an unresolved enrollment without sensitive details', async () => {
  let state = 'NOT_STARTED';
  api.mockImplementation(async (_endpoint: string, options: { method?: string } = {}) => {
    if (options.method === 'PUT') state = 'RECONCILING';
    if (options.method === 'POST') state = 'ACTIVE';
    return { state, legalType: state === 'NOT_STARTED' ? null : 'LIMITED_OR_JOINT_STOCK_COMPANY' };
  });
  await mount();
  const select = container.querySelector('select')!;
  act(() => {
    select.value = 'LIMITED_OR_JOINT_STOCK_COMPANY';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(container.querySelector('[name="identityNumber"]')).toBeNull();
  expect(container.querySelector('[name="taxNumber"]')).not.toBeNull();
  const details = { name: 'Fixture', email: 'owner@example.test', gsmNumber: '+905550000000', iban: 'TR001234567890123456789012',
    legalCompanyTitle: 'Fixture Company', taxOffice: 'Fixture Office', taxNumber: '1234567890', address: 'Fixture address' };
  const form = container.querySelector('form')!;
  for (const [key, value] of Object.entries(details)) (form.elements.namedItem(key) as HTMLInputElement).value = value;
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await settle();
  expect(api).toHaveBeenCalledWith('/vendor/commerce/submerchant', expect.objectContaining({ method: 'PUT',
    headers: { 'X-Commerce-Vendor-Id': 'store' }, principalScope: { id: 'owner', vendorId: 'store' },
    body: { ...details, type: 'LIMITED_OR_JOINT_STOCK_COMPANY' },
  }));
  expect(container.querySelector('form')).toBeNull();
  act(() => container.querySelector('button')!.click());
  await settle();
  expect(api).toHaveBeenCalledWith('/vendor/commerce/submerchant/recheck', expect.objectContaining({ method: 'POST', body: undefined }));
  expect(container.textContent).toContain('The sandbox payment account is active.');
  expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data))).not.toContain(details.iban);
});

it('keeps the payout IBAN transient and uses a status-only recheck after a lost reply', async () => {
  let state = 'NOT_STARTED';
  api.mockImplementation(async (endpoint: string, options: { method?: string } = {}) => {
    if (endpoint === '/vendor/commerce/submerchant') return { state: 'ACTIVE', legalType: 'PERSONAL' };
    if (endpoint.endsWith('/bank-change') && options.method === 'POST') {
      state = 'DISPATCHING';
      throw new Error('Fixture transport error');
    }
    if (endpoint.endsWith('/bank-change/recheck')) state = 'VERIFIED';
    return { state, canSubmit: state !== 'DISPATCHING', canRecheck: state === 'DISPATCHING', verifiedAt: null };
  });
  await mount();
  await settle();
  const form = container.querySelector('form')!;
  const iban = 'TR180006200119000006672315';
  (form.elements.namedItem('iban') as HTMLInputElement).value = iban;
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await settle();
  expect(api).toHaveBeenCalledWith('/vendor/commerce/submerchant/bank-change', expect.objectContaining({
    method: 'POST', body: { iban }, principalScope: { id: 'owner', vendorId: 'store' },
    headers: { 'Idempotency-Key': expect.any(String), 'X-Commerce-Vendor-Id': 'store' },
  }));
  expect(container.querySelector('[name="iban"]')).toBeNull();
  expect(container.textContent).toContain('Waiting for iyzico to verify the IBAN change.');
  act(() => container.querySelector('button')!.click());
  await settle();
  expect(api).toHaveBeenCalledWith('/vendor/commerce/submerchant/bank-change/recheck', expect.not.objectContaining({ body: expect.anything() }));
  expect(container.textContent).toContain('iyzico verified the sandbox IBAN.');
  expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data))).not.toContain(iban);
});

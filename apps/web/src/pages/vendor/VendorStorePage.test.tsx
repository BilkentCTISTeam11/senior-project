// @vitest-environment jsdom
import { act } from 'react';
import type * as ReactI18next from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VendorStorePage } from './VendorStorePage';

const mocks = vi.hoisted(() => ({
  inquiry: true,
  mutate: vi.fn(),
  isOwner: true,
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../vendor/access', () => ({
  useVendorAccess: () => ({ isOwner: mocks.isOwner, canWrite: true, vendor: { slug: 'shop' } }),
}));
vi.mock('../../vendor/store.api', () => ({
  useStoreProfile: () => ({
    isPending: false,
    isError: false,
    data: {
      companyName: 'Shop',
      slug: 'shop',
      description: null,
      contactEmail: null,
      contactPhone: null,
      websiteUrl: null,
      logoUrl: null,
      coverUrl: null,
      prepTime: null,
      returnPeriod: null,
      deliveryRegions: null,
      returnTerms: null,
      contactPrefs: { inquiry: mocks.inquiry, directions: true, website: true },
      descriptionMax: 500,
    },
  }),
  useStoreLocations: () => ({ data: [] }),
  useSaveLocation: () => ({ mutate: vi.fn() }),
  useUploadStoreImage: () => ({ mutate: vi.fn() }),
  useUpdateStoreProfile: () => ({ mutate: mocks.mutate, isPending: false, isError: false }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
function render() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<MemoryRouter><VendorStorePage /></MemoryRouter>));
}
beforeEach(() => {
  mocks.inquiry = true;
  mocks.isOwner = true;
  mocks.mutate.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('shows the inquiry switch in the contact card and sends the same contactPrefs mutation', () => {
  render();
  const input = host.querySelector<HTMLInputElement>('#store-inquiry')!;
  expect(input.closest('[data-testid="inquiry-switch"]')).not.toBeNull();
  expect(host.querySelector('label[for="store-inquiry"]')?.textContent).toBe('vendorStore.inquiry');
  expect(input.checked).toBe(true);
  expect(host.textContent).not.toContain('vendorStore.inquiryOff');
  act(() => input.click());
  expect(mocks.mutate).toHaveBeenCalledWith({ contactPrefs: { inquiry: false } });
});

it('shows the helper note when the switch is off', () => {
  mocks.inquiry = false;
  render();
  expect(host.querySelector<HTMLInputElement>('#store-inquiry')!.checked).toBe(false);
  expect(host.textContent).toContain('vendorStore.inquiryOff');
});

it('is read-only for non-owners', () => {
  mocks.isOwner = false;
  render();
  expect(host.querySelector<HTMLInputElement>('#store-inquiry')!.disabled).toBe(true);
});

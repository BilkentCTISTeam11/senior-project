// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type { i18n as I18n } from 'i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../../../api/client';
import { ApiError } from '../../../api/client';
import { captureTestI18n } from '../../../components/capture/captureTestI18n';
import en from '../../../i18n/locales/en.json';
import tr from '../../../i18n/locales/tr.json';
import { VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED } from '../../../lib/unreadSentences';
import { useVendorModelStatuses, VENDOR_MODEL_STATES, vendorModelStatusesOf } from '../../../vendor/vendorModels.api';
import { VendorModelChip, VendorModelLine } from './VendorModelStatus';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const mount = async (node: ReactNode) => {
  await act(async () => root.render(<QueryClientProvider client={client}><I18nextProvider i18n={i18n}><MemoryRouter>{node}</MemoryRouter></I18nextProvider></QueryClientProvider>));
  await act(async () => { for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
};
beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'tr' });
  mocks.api.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); client.clear(); });

const item = (state: string, patch: object = {}) => ({ productId: 'p1', state, roundStartedAt: null, ...patch }) as never;

it('is released (owner, 2026-12-22); switched off it shows nothing and asks the server nothing', async () => {
  expect(VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED).toBe(true);
  await mount(<VendorModelLine productId="p1" enabled={false} />);
  expect(host.textContent).toBe('');
  expect(mocks.api).not.toHaveBeenCalled();
});

it('the chip leads to the model; an approved or ended model has none, a failed one only without a 3D file', async () => {
  await mount(<>{VENDOR_MODEL_STATES.map((state) => <VendorModelChip key={state} item={item(state)} hasAsset />)}</>);
  const states = () => [...host.querySelectorAll('[data-testid="vendor-model-chip"]')].map((chip) => chip.getAttribute('data-state'));
  expect(states()).toEqual(['WORKING', 'PAUSED', 'QUESTION', 'READY', 'IN_REVIEW']);
  expect(host.querySelector('a')!.getAttribute('href')).toBe('/vendor/products/p1/photo-model');
  await mount(<VendorModelChip item={item('FAILED')} hasAsset={false} />);
  expect(states()).toEqual(['FAILED']);
});

it('the line says every state as a sentence in both languages, and how long a round has run', async () => {
  for (const texts of [tr, en]) for (const state of VENDOR_MODEL_STATES) expect(texts.vendorPhotoModel.journey.line[state]).toBeTruthy();
  mocks.api.mockResolvedValue({ items: [item('WORKING', { roundStartedAt: new Date(Date.now() - 12.5 * 60_000).toISOString() })] });
  await mount(<VendorModelLine productId="p1" enabled />);
  expect(host.querySelector('[role="status"]')!.textContent).toBe('Fotoğraflardan modeliniz hazırlanıyor. 12 dakikadır sürüyor.');
  expect(mocks.api).toHaveBeenCalledWith('/vendor/photo-models?productIds=p1');
});

it('one request for the products on screen, in any order; a closed feature shows nothing and is not asked again', async () => {
  const Probe = ({ ids }: { ids: string[] }) => <p>{useVendorModelStatuses(ids, true).status}</p>;
  mocks.api.mockRejectedValue(new ApiError({ statusCode: 403, code: 'PHOTO_MODEL_NOT_OPEN', message: '' }));
  client = new QueryClient();
  await mount(<><Probe ids={['b', 'a']} /><Probe ids={['a', 'b']} /></>);
  expect(mocks.api.mock.calls).toEqual([['/vendor/photo-models?productIds=a,b']]);
  expect(host.textContent).toBe('errorerror');
});

it('leaves out a state it does not know', () => {
  expect([...vendorModelStatusesOf({ items: [item('NEW_STATE'), item('READY'), null] }).values()].map((one) => one.state)).toEqual(['READY']);
  expect(vendorModelStatusesOf(null).size).toBe(0);
});

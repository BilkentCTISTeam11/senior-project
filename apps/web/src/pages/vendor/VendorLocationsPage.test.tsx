// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import { mount } from '../../buildings/testkit';
import { useToastStore } from '../../components/ui/Toast';
import { settle } from '../../messaging/composerTestkit';
import { VendorLocationsPage } from './VendorLocationsPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const server = vi.hoisted(() => ({ save: null as unknown as (path: string) => Promise<unknown>, saves: [] as string[] }));
vi.mock('../../vendor/access', () => ({ useVendorAccess: () => ({ isOwner: true, canWrite: true }) }));
vi.mock('../../vendor/components/LocationMap', () => ({ LocationMap: () => null }));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options?: { method?: string }) => {
    if (options?.method) {
      server.saves.push(path);
      return server.save(path);
    }
    if (path !== '/vendor/locations') return { contactPrefs: {} };
    return [{ id: 'l1', name: 'Merkez', address: 'Cadde 1', city: 'İzmir', district: null, latitude: null, longitude: null, verifiedAt: null, pinDeviationM: null, openingHours: null, appointmentOnly: false }];
  },
}));
let page: Awaited<ReturnType<typeof mount>>;
const toasts = () => useToastStore.getState().toasts.map((x) => x.message);
/** Changes the name and the opening hours, which are two requests, and saves. */
const changeAndSave = async () => {
  page = await mount([{ path: '/', Component: VendorLocationsPage }], '/', 'tr');
  await settle();
  const form = page.element.querySelector('[data-testid="location-detail"]')!;
  const name = form.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Merkez Mağaza');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => form.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
};

beforeEach(() => {
  server.saves = [];
  useToastStore.setState({ toasts: [] });
});
afterEach(() => page.done());

it('GENEL-24: says "saved" only after every request was answered', async () => {
  const answers: (() => void)[] = [];
  server.save = () => new Promise((resolve) => answers.push(() => resolve({})));
  await changeAndSave();
  expect(server.saves).toEqual(['/vendor/locations/l1', '/vendor/locations/l1/hours']);
  expect(toasts()).toEqual([]);
  await act(async () => answers[0]!());
  await settle();
  expect(toasts()).toEqual([]);
  await act(async () => answers[1]!());
  await settle();
  expect(toasts()).toEqual(['Konum kaydedildi.']);
});

it('GENEL-24: a refused save shows its reason and never "saved"', async () => {
  server.save = async (path) => {
    if (path.endsWith('/hours')) throw new ApiError({ statusCode: 429, code: 'RATE_LIMITED', message: 'x' });
    return {};
  };
  await changeAndSave();
  await settle();
  expect(toasts()).toEqual([]);
  expect(page.element.querySelector('[data-testid="location-detail"] [role="alert"]')).not.toBeNull();
});

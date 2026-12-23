// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { VendorAppealPage } from './VendorAppealPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = vi.hoisted(() => vi.fn());
vi.mock('../../api/client', async (original) => ({ ...(await original<object>()), api }));
vi.mock('../../vendor/access', () => ({
  useVendorAccess: () => ({ canPublish: false, canWrite: true, isOwner: true, vendor: {} }),
}));

const overview = (names: string[]) => ({
  status: 'SUSPENDED',
  decisionReason: null,
  decidedAt: null,
  deadlineAt: null,
  canAppeal: true,
  windowDays: 30,
  minMessage: 20,
  maxDocuments: 5,
  history: [],
  appeal: {
    id: 'a1',
    status: 'DRAFT',
    message: '',
    documents: names.map((name) => ({ name, size: 2048 })),
    createdAt: '2026-12-01T10:00:00Z',
    submittedAt: null,
    reviewedAt: null,
    decidedAt: null,
    response: null,
  },
});

it('a second click on remove cannot delete the next file: files go by position (GENEL-04)', async () => {
  let names = ['bir.pdf', 'iki.pdf'];
  let finish = () => {};
  api.mockImplementation((path: string, options?: { method?: string }) => {
    if (options?.method === 'DELETE')
      return new Promise<void>((done) => {
        finish = () => {
          names = names.slice(1);
          done();
        };
      });
    return Promise.resolve(path === '/vendor/appeal' ? overview(names) : {});
  });
  await i18n.changeLanguage('tr');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <VendorAppealPage />
        </QueryClientProvider>
      </MemoryRouter>,
    ),
  );
  const remove = (name: string) =>
    host.querySelector<HTMLButtonElement>(
      `[aria-label="${i18n.t('vendorAppeal.removeDoc', { name })}"]`,
    );
  await vi.waitFor(() => expect(remove('bir.pdf')).not.toBeNull());
  await act(async () => remove('bir.pdf')!.click());
  await act(async () => remove('bir.pdf')!.click());
  // The pending state reaches the page a moment after the click, later on a busy machine.
  await vi.waitFor(() => expect(remove('iki.pdf')!.disabled).toBe(true));
  expect(
    api.mock.calls.filter(([, o]) => (o as { method?: string } | undefined)?.method === 'DELETE'),
  ).toHaveLength(1);
  await act(async () => finish());
  await vi.waitFor(() => expect(remove('bir.pdf')).toBeNull());
  await vi.waitFor(() => expect(remove('iki.pdf')!.disabled).toBe(false));
  act(() => root.unmount());
});

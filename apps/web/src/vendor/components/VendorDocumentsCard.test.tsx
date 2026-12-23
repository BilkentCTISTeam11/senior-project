// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import i18n from '../../i18n';
import { VendorDocumentsCard } from './VendorDocumentsCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = vi.hoisted(() => vi.fn());
vi.mock('../../api/client', async (original) => ({ ...(await original<object>()), api }));

const overview = {
  documents: [{ id: 'd1', kind: 'AUTHORIZED_ID', name: 'ornek.pdf', size: 2048, contentType: 'application/pdf', createdAt: '2026-12-01T10:00:00Z' }],
  maxDocuments: 5, editable: true, request: null,
};

it('says so when a document could not be removed, and keeps it in the list (GENEL-04)', async () => {
  api.mockImplementation((_path: string, options?: { method?: string }) =>
    options?.method === 'DELETE'
      ? Promise.reject(new ApiError({ statusCode: 503, code: 'DOCUMENT_DELETE_FAILED', message: 'no' }))
      : Promise.resolve(overview));
  await i18n.changeLanguage('tr');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><VendorDocumentsCard /></QueryClientProvider>));
  await vi.waitFor(() => expect(host.textContent).toContain('ornek.pdf'));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="ornek.pdf belgesini kaldır"]')!.click());
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe('Belge kaldırılamadı. Tekrar dene.'));
  expect(host.textContent).toContain('ornek.pdf');
  act(() => root.unmount());
});

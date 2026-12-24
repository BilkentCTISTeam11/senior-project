// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { designExternalKey } from '../editor/external/externalItems';
import { useDeleteExternalProduct, useUploadExternalPhoto } from './externalProducts.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof Client>()), api: async () => undefined }));

/** PRO-V1-8: an open or recently opened design reads the products under its own key, so a write on the project page must reach it. */
describe('writing an off-platform product', () => {
  it.each(['delete', 'photo'] as const)('makes the lists of the project and of every design stale, never the design itself (%s)', async (kind) => {
    const qc = new QueryClient();
    const keys = { list: ['projects', 'p', 'external-products'], one: designExternalKey('d1'), two: designExternalKey('d2'), design: ['design', 'd1'], project: ['projects', 'p'] };
    for (const key of Object.values(keys)) qc.setQueryData(key, {});
    let write!: () => Promise<unknown>;
    function Probe() {
      const remove = useDeleteExternalProduct('p');
      const upload = useUploadExternalPhoto('p');
      write = () => (kind === 'delete' ? remove.mutateAsync('x') : upload.mutateAsync({ id: 'x', file: new File([], 'p.png') }));
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<QueryClientProvider client={qc}><Probe /></QueryClientProvider>));
    await act(async () => { await write(); });
    const stale = Object.fromEntries(Object.entries(keys).map(([name, key]) => [name, qc.getQueryState(key)!.isInvalidated]));
    expect(stale).toEqual({ list: true, one: true, two: true, design: false, project: false });
    act(() => root.unmount());
  });
});

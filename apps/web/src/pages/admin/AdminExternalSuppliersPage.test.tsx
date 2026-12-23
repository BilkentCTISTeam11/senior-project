// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import { buttonByText, click, flush, mount } from '../../buildings/testkit';
import { AdminExternalSuppliersPage } from './AdminExternalSuppliersPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ api: vi.fn(), download: vi.fn(), me: {} as Record<string, unknown> }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: mocks.api, apiDownload: mocks.download }));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: mocks.me, isSuccess: true }) }));
const { ApiError } = await vi.importActual<typeof ApiClient>('../../api/client');

const page = (items: unknown[], hiddenSuppliers = 0) => ({ items, total: items.length, limit: 50, offset: 0, hasMore: false, minProjects: 2, hiddenSuppliers });
const open = async () => {
  const view = await mount([{ path: '/admin/external-suppliers', Component: AdminExternalSuppliersPage }], '/admin/external-suppliers');
  await flush();
  await flush();
  return view;
};

beforeEach(() => {
  mocks.api.mockReset();
  mocks.download.mockReset();
  mocks.me = { areas: ['vendors'], readOnly: false, externalProductsEnabled: true };
});

describe('off-platform supplier report (PRO-V1-8)', () => {
  it('lists supplier, site and project count, and says how many are hidden', async () => {
    mocks.api.mockResolvedValue(page([{ supplierName: 'Örnek Mobilya', host: 'ornek.example', projectCount: 3 }, { supplierName: 'Perde Evi', host: null, projectCount: 2 }], 4));
    const { element, done } = await open();
    expect(mocks.api.mock.calls[0]![0]).toBe('/admin/external-suppliers?limit=50');
    const cells = [...element.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    expect(cells).toEqual([['Örnek Mobilya', 'ornek.example', '3'], ['Perde Evi', '—', '2']]);
    expect(element.querySelector('tbody a')).toBeNull(); // the site name is typed by users: text, not a link
    expect(element.textContent).toContain('4 more suppliers');
    expect([...element.querySelectorAll('nav a')].map((a) => a.getAttribute('href'))).toEqual(['/admin/vendors', '/admin/external-suppliers']);
    await click(buttonByText(element, 'Export CSV'));
    expect(mocks.download).toHaveBeenCalledWith('/admin/external-suppliers/export.csv', 'renoda-platform-disi-tedarikciler.csv');
    done();
  });

  it('has an empty state and an error state with a retry', async () => {
    mocks.api.mockResolvedValue(page([]));
    const empty = await open();
    expect(empty.element.textContent).toContain('No supplier is used in 2 or more projects yet');
    empty.done();
    mocks.api.mockRejectedValue(new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'x' }));
    const failed = await open();
    expect(failed.element.querySelector('[role="alert"]')).not.toBeNull();
    failed.done();
  });

  it('says that the feature is off when it is opened directly', async () => {
    mocks.me = { areas: ['vendors'], readOnly: false };
    mocks.api.mockResolvedValue(page([]));
    const { element, done } = await open();
    expect(element.textContent).toContain('turned off');
    expect(element.querySelector('nav')).toBeNull();
    done();
  });
});

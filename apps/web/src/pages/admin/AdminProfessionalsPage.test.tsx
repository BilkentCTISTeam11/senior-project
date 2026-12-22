// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import { ApiError } from '../../api/client';
import type { ProfessionalDetail, ProfessionalRow } from '../../admin/professionals.api';
import i18n from '../../i18n';
import { AdminProfessionalsPage } from './AdminProfessionalsPage';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  readOnly: false,
  decision: null as null | (() => Promise<unknown>),
  emailVerified: true,
}));
vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: mocks.api,
}));
vi.mock('../../admin/access.api', () => ({
  useAdminMe: () => ({ data: { readOnly: mocks.readOnly, areas: ['users'] } }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row: ProfessionalRow = {
  userId: 'u1',
  name: 'Ayşe Tasarım',
  email: 'a***@test.local',
  emailVerified: true,
  title: 'INTERIOR_ARCHITECT',
  officeName: 'Atölye',
  city: 'İzmir',
  status: 'PENDING',
  submittedAt: '2026-12-10T10:00:00.000Z',
  decidedAt: null,
  documentCount: 1,
};
const detail: ProfessionalDetail = {
  ...row,
  accountCreatedAt: '2026-01-01T00:00:00.000Z',
  registrationNo: 'IMO-1',
  websiteUrl: 'https://atolye.example',
  updatedAt: '2026-12-10T10:05:00.123Z',
  decisionReason: null,
  decidedBy: null,
  documents: [
    {
      id: 'd1',
      name: 'oda-kaydi.pdf',
      size: 1000,
      contentType: 'application/pdf',
      createdAt: '2026-12-10T10:01:00.000Z',
    },
  ],
  history: [],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as
    HTMLButtonElement | undefined;
const posts = () => mocks.api.mock.calls.filter(([, init]) => init?.method === 'POST');

const render = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/admin/users/professionals']}>
          <AdminProfessionalsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
  await settle();
};

beforeEach(async () => {
  await i18n.changeLanguage('en');
  mocks.readOnly = false;
  mocks.decision = null;
  mocks.emailVerified = true;
  mocks.api.mockReset().mockImplementation(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST')
      return mocks.decision
        ? mocks.decision()
        : { userId: 'u1', status: 'APPROVED', decidedAt: '2026-12-12T00:00:00.000Z' };
    if (url === '/admin/professionals/counts')
      return { PENDING: 1, APPROVED: 0, REJECTED: 0, REVOKED: 0 };
    if (url.startsWith('/admin/professionals?'))
      return {
        items: [{ ...row, emailVerified: mocks.emailVerified }],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false,
      };
    if (url === '/admin/professionals/u1') return { ...detail, emailVerified: mocks.emailVerified };
    return {};
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('AdminProfessionalsPage (PRO-V1-1)', () => {
  it('lists the pending queue and shows the application with its proof documents', async () => {
    await render();
    expect(
      mocks.api.mock.calls.some(
        ([url]) =>
          String(url).startsWith('/admin/professionals?') && String(url).includes('status=PENDING'),
      ),
    ).toBe(true);
    expect(container.textContent).toContain('Ayşe Tasarım');
    expect(container.textContent).toContain('IMO-1');
    expect(button('oda-kaydi.pdf')).toBeTruthy();
  });

  it('approve sends back the reviewed updatedAt (stale decisions are refused by the API)', async () => {
    await render();
    await act(async () => button('Verify')!.click());
    const confirm = Array.from(container.querySelectorAll('button'))
      .filter((b) => b.textContent?.trim() === 'Verify')
      .at(-1)!;
    await act(async () => confirm.click());
    await settle();
    expect(posts()).toHaveLength(1);
    expect(posts()[0]![0]).toBe('/admin/professionals/u1/approve');
    expect(posts()[0]![1].body).toMatchObject({ updatedAt: detail.updatedAt });
  });

  it('reject needs a reason for the applicant and carries updatedAt', async () => {
    await render();
    await act(async () => button('Reject')!.click());
    const dialog = container.querySelector('[role="dialog"]') ?? container;
    const select = dialog.querySelector('select')!;
    const note = dialog.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(
        select,
        'DOCUMENTS_INVALID',
      );
      select.dispatchEvent(new Event('change', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        note,
        'Oda kaydı okunamıyor',
      );
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const confirm = Array.from(dialog.querySelectorAll('button'))
      .filter((b) => b.textContent?.trim() === 'Reject')
      .at(-1)!;
    await act(async () => confirm.click());
    await settle();
    expect(posts()[0]![0]).toBe('/admin/professionals/u1/reject');
    expect(posts()[0]![1].body).toMatchObject({
      updatedAt: detail.updatedAt,
      reason: 'Oda kaydı okunamıyor',
      reasonCode: 'DOCUMENTS_INVALID',
    });
  });

  it('a read-only role sees the application but cannot open proof files or decide', async () => {
    mocks.readOnly = true;
    await render();
    expect(container.textContent).toContain('oda-kaydi.pdf');
    expect(button('oda-kaydi.pdf')).toBeUndefined();
    expect(button('Verify')!.closest('fieldset')!.disabled).toBe(true);
  });

  it('smoke B1: an application changed during review shows its own message, not "another admin decided"', async () => {
    mocks.decision = () =>
      Promise.reject(
        new ApiError({ statusCode: 409, code: 'PROFESSIONAL_CHANGED', message: 'changed' }),
      );
    await render();
    await act(async () => button('Verify')!.click());
    const dialog = container.querySelector('[role="dialog"]')!;
    await act(async () =>
      Array.from(dialog.querySelectorAll('button'))
        .filter((b) => b.textContent?.trim() === 'Verify')
        .at(-1)!
        .click(),
    );
    await settle();
    expect(dialog.textContent).toContain(i18n.t('admin.errors.PROFESSIONAL_CHANGED'));
    expect(dialog.textContent).not.toContain(i18n.t('admin.decision.conflict'));
  });

  it('smoke B4: a decision on a withdrawn application explains it and refreshes the queue', async () => {
    mocks.decision = () =>
      Promise.reject(
        new ApiError({ statusCode: 404, code: 'PROFESSIONAL_NOT_FOUND', message: 'gone' }),
      );
    await render();
    const listCalls = () =>
      mocks.api.mock.calls.filter(([url]) => String(url).startsWith('/admin/professionals?'))
        .length;
    const before = listCalls();
    await act(async () => button('Verify')!.click());
    const dialog = container.querySelector('[role="dialog"]')!;
    await act(async () =>
      Array.from(dialog.querySelectorAll('button'))
        .filter((b) => b.textContent?.trim() === 'Verify')
        .at(-1)!
        .click(),
    );
    await settle();
    expect(container.textContent).toContain(i18n.t('admin.errors.PROFESSIONAL_NOT_FOUND'));
    expect(container.textContent).not.toContain(i18n.t('admin.decision.failed'));
    expect(listCalls()).toBeGreaterThan(before);
  });

  it('smoke B3: an unverified e-mail is flagged in the queue and cannot be approved', async () => {
    mocks.emailVerified = false;
    await render();
    expect(container.textContent).toContain(i18n.t('admin.professionals.emailUnverified'));
    expect(container.textContent).toContain(i18n.t('admin.professionals.emailUnverifiedHint'));
    expect(button('Verify')!.disabled).toBe(true);
    expect(button('Reject')!.disabled).toBe(false);
  });

  it('the approve modal says "optional" once', async () => {
    await render();
    await act(async () => button('Verify')!.click());
    const dialog = container.querySelector('[role="dialog"]')!;
    expect((dialog.textContent!.match(/optional/gi) ?? []).length).toBe(1);
  });
});

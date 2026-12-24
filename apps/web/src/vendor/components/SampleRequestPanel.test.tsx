// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { useAuthStore } from '../../auth/auth.store';
import { buttonByText, click, flush } from '../../buildings/testkit';
import type { SampleView, ThreadDetail } from '../../messaging/messaging.api';
import { VendorInboxPage } from '../../pages/vendor/VendorInboxPage';
import { VendorInquiriesPage } from '../../pages/vendor/VendorInquiriesPage';
import { VendorInquiryDetailPage } from '../../pages/vendor/VendorInquiryDetailPage';
import type { SampleOutcome } from '../../projects/sampleRequests.api';
import { testI18n } from '../../test-i18n';
import type { InboxItem, InboxMetrics, InquiryContext } from '../inbox.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => undefined;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

type Call = { path: string; method: string; body?: unknown; options: Client.RequestOptions };
const state = vi.hoisted(() => ({
  calls: [] as unknown[],
  handler: (_call: unknown): unknown => undefined,
  canPublish: true,
}));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: Client.RequestOptions = {}) => {
    const call = { path, method: options.method ?? 'GET', body: options.body, options };
    state.calls.push(call);
    const result = await state.handler(call);
    if (result instanceof Error) throw result;
    return result;
  },
}));
vi.mock('../access', () => ({
  useVendorAccess: () => ({ canPublish: state.canPublish, canWrite: state.canPublish }),
  useOptionalVendorAccess: () => ({ canPublish: state.canPublish }),
}));
const { ApiError } = await vi.importActual<typeof Client>('../../api/client');
const refusal = (statusCode: number, code: string) =>
  new ApiError({ statusCode, code, message: code });
const calls = (method: string, end: string) =>
  (state.calls as Call[]).filter((c) => c.method === method && c.path.endsWith(end));

const at = '2026-12-20T09:00:00.000Z';
const address = {
  recipientName: 'Deneme Alıcı',
  phone: '0555 000 00 00',
  addressLine: 'Örnek Sok. 2',
  district: 'Çankaya',
  city: 'Ankara',
};
let sample: SampleView | null;
let item: InboxItem;
let metrics: InboxMetrics;
let addressAnswer: unknown;

const thread = (): ThreadDetail => ({
  thread: {
    id: 't1',
    status: item.status,
    product: null,
    vendor: { id: 'v1', slug: 'dokuma', companyName: 'Dokuma Evi' },
    user: { id: 'u1', name: 'Tasarımcı' },
    lastMessage: null,
    unreadCount: 0,
    lastMessageAt: at,
    createdAt: at,
    restricted: false,
    professionalRequest: false,
    quoteRequest: false,
    sampleRequest: sample !== null,
  },
  messages: [
    {
      id: 'm1',
      body: 'Merhaba',
      senderId: 'u1',
      senderName: 'Tasarımcı',
      mine: false,
      sentAt: at,
      readAt: null,
      attachedDesign: null,
      quote: null,
    },
  ],
  sample,
});
const context = (): InquiryContext => ({
  thread: {
    id: 't1',
    number: 7,
    status: item.status,
    routedAt: null,
    vendorNote: null,
    createdAt: at,
    awaitingReply: true,
    source: 'STORE',
    sampleRequest: item.sampleRequest,
  },
  customer: { id: 'u1', name: 'Tasarımcı', inquiryCount: 1 },
  product: null,
  design: null,
});
function base(call: Call): unknown {
  if (call.path.startsWith('/vendor/inquiries/overview'))
    return { items: [item], metrics, total: 1, limit: 50, hasMore: false };
  if (call.path.endsWith('/context')) return context();
  if (call.path.endsWith('/sample/address')) return addressAnswer;
  if (call.path === '/inquiries/t1') return thread();
  return null;
}

beforeEach(() => {
  state.calls.length = 0;
  state.handler = base as (call: unknown) => unknown;
  state.canPublish = true;
  addressAnswer = address;
  sample = {
    items: [
      {
        productId: 'p1',
        variantId: null,
        productName: 'Keten kumaş',
        variantName: 'Gri',
        sku: 'KT-1',
        kind: 'OBJECT',
      },
      {
        productId: null,
        variantId: null,
        productName: 'Meşe parke',
        variantName: null,
        sku: null,
        kind: 'SURFACE',
      },
    ],
    requestedAt: at,
    expiresAt: '2027-03-20T09:00:00.000Z',
    closedAt: null,
    outcome: null,
    hasAddress: true,
  };
  item = {
    id: 't1',
    number: 7,
    status: 'OPEN',
    routedAt: null,
    awaitingReply: true,
    priority: false,
    source: 'STORE',
    sampleRequest: true,
    product: null,
    customer: { id: 'u1', name: 'Tasarımcı' },
    lastMessage: null,
    unreadCount: 0,
    createdAt: at,
    lastMessageAt: at,
  };
  metrics = { total: 1, today: 1, unread: 0, awaiting: 1, priority: 0, routed: 0, closed: 0 };
  useAuthStore.setState({
    principal: { id: 'm1', email: 'm@example.test', role: 'VENDOR_USER', vendorId: 'v1' },
  });
});

async function shown(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const i18n = await testI18n('tr');
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const page = (children: ReactNode) => (
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>
  );
  await act(async () =>
    root.render(
      page(
        <Routes>
          <Route path="/vendor/inbox/:id?" Component={VendorInboxPage} />
          <Route path="/vendor/inquiries" Component={VendorInquiriesPage} />
          <Route path="/vendor/inquiries/:id" Component={VendorInquiryDetailPage} />
        </Routes>,
      ),
    ),
  );
  await flush();
  await flush();
  return {
    element,
    client,
    done: () => {
      act(() => root.unmount());
      element.remove();
    },
  };
}
const panel = (root: Element) => root.querySelector<HTMLElement>('[data-testid="sample-panel"]')!;
const heading = (root: Element) => panel(root).querySelector('h3');
const refresh = async (client: QueryClient) => {
  await act(async () => void (await client.invalidateQueries({ queryKey: ['inquiry', 't1'] })));
  await flush();
  await flush();
};

describe('PRO-V1-25 seller panel', () => {
  it('shows the samples with the stock code, and the address only after "Adresi göster"', async () => {
    const { element, done } = await shown('/vendor/inbox/t1');
    expect(panel(element).textContent).toContain('Keten kumaş · Gri');
    expect(panel(element).textContent).toContain('SKU: KT-1');
    expect(panel(element).textContent).toContain('Meşe parke');
    expect(calls('GET', '/address')).toHaveLength(0);
    await click(buttonByText(panel(element), 'Adresi göster'));
    await flush();
    for (const value of Object.values(address)) expect(panel(element).textContent).toContain(value);
    expect(panel(element).textContent).toMatch(/en geç 20[./]0?3[./]2027 tarihinde silinir/);
    const [call] = calls('GET', '/vendor/inquiries/t1/sample/address');
    expect(call!.options).toMatchObject({
      cache: 'no-store',
      principalScope: { id: 'm1', vendorId: 'v1' },
    });
    done();
  });

  it('hiding it, or the end of the request, takes the address out of the page and its cache', async () => {
    const { element, client, done } = await shown('/vendor/inbox/t1');
    const cached = () =>
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      );
    await click(buttonByText(panel(element), 'Adresi göster'));
    await flush();
    expect(cached()).toContain('Örnek Sok');
    await click(buttonByText(panel(element), 'Adresi gizle'));
    await flush();
    expect(cached()).not.toContain('Örnek Sok');
    await click(buttonByText(panel(element), 'Adresi göster'));
    await flush();
    sample = { ...sample!, closedAt: at, outcome: 'CANCELLED', hasAddress: false }; // the customer cancelled; the poll brings it
    await refresh(client);
    expect(element.textContent).not.toContain('Örnek Sok');
    expect(cached()).not.toContain('Örnek Sok');
    expect(panel(element).textContent).toContain('Müşteri iptal etti');
    done();
  });

  it('says when the address is gone, and offers a repeat after another error', async () => {
    addressAnswer = refusal(404, 'SAMPLE_ADDRESS_GONE');
    const gone = await shown('/vendor/inbox/t1');
    await click(buttonByText(panel(gone.element), 'Adresi göster'));
    await flush();
    expect(panel(gone.element).textContent).toContain('Adres şu anda görüntülenemiyor.');
    expect(buttonByText(panel(gone.element), 'Tekrar dene')).toBeNull();
    gone.done();

    addressAnswer = new Error('network');
    const failed = await shown('/vendor/inbox/t1');
    await click(buttonByText(panel(failed.element), 'Adresi göster'));
    await flush();
    addressAnswer = address;
    await click(buttonByText(panel(failed.element), 'Tekrar dene'));
    await flush();
    expect(panel(failed.element).textContent).toContain('Örnek Sok. 2');
    failed.done();
  });

  it('an open request whose address cannot be read says so without a reason', async () => {
    sample = { ...sample!, hasAddress: false };
    const { element, done } = await shown('/vendor/inbox/t1');
    expect(panel(element).textContent).toContain('Adres şu anda görüntülenemiyor.');
    expect(buttonByText(panel(element), 'Adresi göster')).toBeNull();
    done();
  });

  it('an account that is not approved gets neither the address nor the actions', async () => {
    state.canPublish = false;
    sample = { ...sample!, hasAddress: false };
    const { element, done } = await shown('/vendor/inbox/t1');
    expect(panel(element).textContent).toContain('Adresi yalnızca onaylı hesaplar görebilir.');
    expect(buttonByText(panel(element), 'Numune gönderildi')).toBeNull();
    expect(calls('GET', '/address')).toHaveLength(0);
    done();
  });

  it.each([
    ['Numune gönderildi', 'Evet, gönderildi', 'SENT'],
    ['Gönderemiyoruz', 'Evet, gönderemiyoruz', 'DECLINED'],
  ])('"%s" asks first, then ends the request', async (action, yes, outcome) => {
    const { element, done } = await shown('/vendor/inbox/t1');
    await click(buttonByText(panel(element), action));
    expect(panel(element).textContent).toContain('adres silinir ve müşteriye haber verilir');
    await click(buttonByText(panel(element), 'Vazgeç'));
    expect(calls('POST', '/sample/close')).toHaveLength(0);
    expect(document.activeElement).toBe(buttonByText(panel(element), action));
    await click(buttonByText(panel(element), action));
    await click(buttonByText(panel(element), yes));
    expect(calls('POST', '/vendor/inquiries/t1/sample/close')[0]!.body).toEqual({ outcome });
    await flush();
    expect(document.activeElement).toBe(heading(element));
    done();
  });

  it('a request that ended meanwhile says so and shows its state', async () => {
    const { element, done } = await shown('/vendor/inbox/t1');
    state.handler = ((call: Call) => {
      if (!call.path.endsWith('/sample/close')) return base(call);
      sample = { ...sample!, closedAt: at, outcome: 'CANCELLED', hasAddress: false };
      return refusal(409, 'SAMPLE_REQUEST_CLOSED');
    }) as (call: unknown) => unknown;
    await click(buttonByText(panel(element), 'Numune gönderildi'));
    await click(buttonByText(panel(element), 'Evet, gönderildi'));
    await flush();
    expect(panel(element).textContent).toContain('Bu numune talebi zaten kapanmış.');
    expect(panel(element).textContent).toContain('Müşteri iptal etti');
    expect(document.activeElement).toBe(heading(element));
    done();
  });

  it.each<[SampleOutcome, string]>([
    ['SENT', 'Gönderildi'],
    ['DECLINED', 'Gönderilemiyor'],
    ['VENDOR_CLOSED', 'Kapatıldı'],
    ['CANCELLED', 'Müşteri iptal etti'],
    ['RESTRICTED', 'Yazışma kısıtlandı'],
    ['EXPIRED', 'Süresi doldu'],
  ])('closed as %s: "%s", the address is deleted, no actions', async (outcome, text) => {
    sample = { ...sample!, closedAt: at, outcome, hasAddress: false };
    const { element, done } = await shown('/vendor/inbox/t1');
    expect(panel(element).querySelector('[data-testid="sample-state"]')!.textContent).toBe(text);
    expect(panel(element).textContent).toContain('Adres silindi.');
    expect(panel(element).querySelector('button')).toBeNull();
    done();
  });
});

describe('PRO-V1-25 closing the conversation', () => {
  it('with an open request asks first and says that the address goes', async () => {
    const { element, done } = await shown('/vendor/inbox/t1');
    await click(buttonByText(element, 'Kapat'));
    expect(element.querySelector('[role="alert"]')!.textContent).toContain(
      'talep de kapanır ve adres silinir',
    );
    expect(calls('POST', '/t1/close')).toHaveLength(0);
    await click(buttonByText(element, 'Kapat ve adresi sil'));
    expect(calls('POST', '/vendor/inquiries/t1/close')).toHaveLength(1);
    await flush();
    expect(document.activeElement).toBe(heading(element));
    done();
  });

  it('a failed close keeps the question and says so', async () => {
    state.handler = ((call: Call) =>
      call.path.endsWith('/t1/close') ? new Error('network') : base(call)) as (
      call: unknown,
    ) => unknown;
    const { element, done } = await shown('/vendor/inbox/t1');
    await click(buttonByText(element, 'Kapat'));
    await click(buttonByText(element, 'Kapat ve adresi sil'));
    await flush();
    expect(element.querySelector('[role="alert"]')!.textContent).toContain(
      'Bir şeyler ters gitti.',
    );
    done();
  });

  it.each([
    [
      'its request already ended',
      () => void (sample = { ...sample!, closedAt: at, outcome: 'SENT', hasAddress: false }),
    ],
    ['it is another conversation', () => void (sample = null)],
  ])('closes at once when %s', async (_name, arrange) => {
    arrange();
    const { element, done } = await shown('/vendor/inbox/t1');
    await click(buttonByText(element, 'Kapat'));
    expect(calls('POST', '/vendor/inquiries/t1/close')).toHaveLength(1);
    done();
  });
});

/** jsdom's Blob has no text(). */
const textOf = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(blob);
  });

describe('PRO-V1-25 seller lists', () => {
  it('the inbox and the conversation name it "Numune talebi" although the API says STORE', async () => {
    const { element, done } = await shown('/vendor/inbox/t1');
    expect(element.querySelector('aside')!.textContent).toContain('Numune talebi #TLP-00007');
    expect(element.querySelector('header')!.textContent).toContain('Numune talebi');
    expect(element.textContent).not.toContain('Mağaza sorusu');
    expect(element.textContent).toContain(
      'Teslimat adresi yalnızca açık numune talebinin içinde görünür',
    );
    done();
  });

  it('the meter counts samples, with last month and the total in the hint', async () => {
    metrics = {
      ...metrics,
      samplesThisMonth: 4,
      samplesThisMonthCancelled: 1,
      samplesLastMonth: 2,
      samplesTotal: 9,
    };
    const { element, done } = await shown('/vendor/inbox');
    const meter = element.querySelector('[data-testid="inbox-sample-meter"]')!;
    expect(meter.textContent).toBe('Bu ay 4 numune talebi · 1 iptal');
    expect(meter.getAttribute('title')).toBe('Geçen ay 2 · toplam 9');
    done();
  });

  it('no meter line while the API sends no sample numbers', async () => {
    const { element, done } = await shown('/vendor/inbox');
    expect(element.querySelector('[data-testid="inbox-sample-meter"]')).toBeNull();
    done();
  });

  it('request list and CSV say "Numune talebi" in the source column', async () => {
    let csv: Blob | undefined;
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: (blob: Blob) => ((csv = blob), 'blob:x'),
        revokeObjectURL: () => undefined,
      }),
    );
    const open = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { element, done } = await shown('/vendor/inquiries');
    expect(element.querySelector('[data-testid="vendor-inquiry-row"]')!.textContent).toContain(
      'Numune talebi',
    );
    await click(buttonByText(element, 'Talepleri dışa aktar'));
    const [header, row] = (await textOf(csv!)).split('\r\n');
    expect(row).toContain('"Numune talebi"');
    expect(header!.split(';')).toHaveLength(6);
    open.mockRestore();
    done();
  });

  it('the detail page names it, lists the samples and never the address', async () => {
    const { element, done } = await shown('/vendor/inquiries/t1');
    expect(element.textContent).toContain('Tasarımcı · Numune talebi ·');
    expect(element.textContent).toContain('Keten kumaş');
    expect(element.textContent).toContain('SKU: KT-1');
    expect(element.textContent).not.toContain('belirli bir ürüne bağlı değil');
    expect(calls('GET', '/address')).toHaveLength(0);
    done();
  });
});

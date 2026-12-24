// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import { buttonByText, byLabel, click, flush, mount, type } from '../buildings/testkit';
import { testI18n } from '../test-i18n';
import type { ProjectDetail } from './projects.api';
import { SampleRequestCard } from './SampleRequestCard';
import {
  addToSampleList,
  readSampleList,
  resetSampleListForTests,
  sampleLineKey,
} from './sampleList.store';
import {
  SAMPLE_NOTICE_VERSION,
  type RefusedSample,
  type SampleOutcome,
  type SamplePart,
  type SamplePreview,
  type SampleRequest,
} from './sampleRequests.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Call = {
  path: string;
  method: string;
  body?: Record<string, unknown>;
  options: Client.RequestOptions;
};
const state = vi.hoisted(() => ({
  calls: [] as unknown[],
  handler: (_call: unknown): unknown => undefined,
}));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: Client.RequestOptions = {}) => {
    const call = { path, method: options.method ?? 'GET', body: options.body, options };
    state.calls.push(call);
    const result = await state.handler(call);
    if (result instanceof Error) throw result;
    return result;
  },
}));
const { ApiError } = await vi.importActual<typeof Client>('../api/client');
const refusal = (statusCode: number, code: string) =>
  new ApiError({ statusCode, code, message: code });
const calls = (method: string, end: string) =>
  (state.calls as Call[]).filter((c) => c.method === method && c.path.endsWith(end));

const at = '2026-12-20T09:00:00.000Z';
const line = (n: number) => ({
  productId: `p${n}`,
  variantId: null,
  productName: `Kumaş ${n}`,
  variantName: null,
});
const item = (n: number) => ({ ...line(n), kind: 'OBJECT' as const });
const part = (id: string, over: Partial<SamplePart> = {}): SamplePart => ({
  id,
  threadId: `t-${id}`,
  vendorName: `Mağaza ${id}`,
  vendorSlug: `magaza-${id}`,
  vendorAvailable: true,
  items: [item(1)],
  expiresAt: '2027-03-20T09:00:00.000Z',
  closedAt: null,
  outcome: null,
  ...over,
});
const request = (over: Partial<SampleRequest> = {}): SampleRequest => ({
  id: 'r1',
  requestKey: 'old-key',
  createdAt: at,
  parts: [part('1')],
  ...over,
});

let pro = true;
let stored: SampleRequest[] | Error = [];
let preview: SamplePreview | Error;
let answer: (body: Record<string, unknown>) => unknown;
let features: ProjectDetail['features'];
const project = () => ({ id: 'a', name: 'Kafe', features }) as unknown as ProjectDetail;

function base(call: Call): unknown {
  if (call.path === '/users/me') return { id: 'u1', entitlements: { proTools: pro } };
  if (call.path.endsWith('/preview')) return preview;
  if (call.path.endsWith('/cancel'))
    return request({ parts: [part('1', { closedAt: at, outcome: 'CANCELLED' })] });
  if (call.method === 'POST') return answer(call.body!);
  return stored;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetSampleListForTests();
  state.calls.length = 0;
  state.handler = base as (call: unknown) => unknown;
  pro = true;
  stored = [];
  features = { sampleRequests: true };
  preview = {
    professional: false,
    vendors: [
      { vendorName: 'Dokuma Evi', vendorSlug: 'dokuma', items: [item(1), item(2)] },
      { vendorName: 'Parke Ustası', vendorSlug: 'parke', items: [item(3)] },
    ],
    refused: [],
  };
  answer = (body) => ({
    ...request({ requestKey: body.requestKey as string, parts: [part('1'), part('2')] }),
    replayed: false,
  });
  useAuthStore.setState({ principal: { id: 'u1', email: 'a@example.test', role: 'END_USER' } });
});
afterEach(() => {
  useAuthStore.setState({ principal: null });
  vi.restoreAllMocks();
});

async function shown(entry = '/projects/a') {
  const mounted = await mount(
    [{ path: '*', Component: () => <SampleRequestCard project={project()} /> }],
    entry,
    'tr',
  );
  await flush();
  await flush();
  await flush();
  return mounted;
}
const fill = async (root: Element, over: Record<string, string> = {}) => {
  const values = {
    'Alıcı adı': 'Deneme Alıcı',
    Adres: 'Örnek Mah. 1. Sok. No 2',
    İlçe: 'Çankaya',
    İl: 'Ankara',
    ...over,
  };
  for (const [label, value] of Object.entries(values)) await type(byLabel(root, label), value);
};
const sendButton = (root: Element) =>
  root.querySelector<HTMLButtonElement>('[data-testid="sample-send"]')!;
const send = async (root: Element) => {
  await click(sendButton(root));
  await flush();
  await flush();
};
const sentBodies = () => calls('POST', '/projects/a/sample-requests').map((c) => c.body!);
const collect = () => void addToSampleList('u1', 'a', [line(1), line(2), line(3)]);

describe('PRO-V1-25 card: who sees it', () => {
  it('the text version is the one the API accepts', () => {
    const api = readFileSync('../api/src/projects/sample-requests.rules.ts', 'utf8');
    expect(/SAMPLE_NOTICE_VERSION = (\d+)/.exec(api)?.[1]).toBe(String(SAMPLE_NOTICE_VERSION));
  });

  it.each([
    ['the feature is off', () => void (features = { sampleRequests: false })],
    ['an older API says nothing about it', () => void (features = undefined)],
    ['the user has no Pro tools', () => void (pro = false)],
  ])('nothing at all when %s and nothing was requested before', async (_name, arrange) => {
    collect();
    arrange();
    const { element, done } = await shown();
    expect(element.textContent).toBe('');
    done();
  });

  it('with the feature off, existing requests can still be seen and cancelled, but no list or form', async () => {
    features = { sampleRequests: false };
    collect();
    stored = [request()];
    const { element, done } = await shown();
    expect(element.querySelector('[data-testid="sample-requests"]')).not.toBeNull();
    expect(element.querySelector('[data-testid="sample-form"]')).toBeNull();
    expect(buttonByText(element, 'İptal et')).not.toBeNull();
    expect(calls('POST', '/preview')).toHaveLength(0);
    done();
  });

  it('an empty list says how to fill it and shows no address form', async () => {
    const { element, done } = await shown();
    expect(element.textContent).toContain('Listen boş');
    expect(byLabel(element, 'Adres')).toBeNull();
    expect(element.querySelector('a[href="/search"]')).not.toBeNull();
    done();
  });

  it('the link of the product page brings the focus here', async () => {
    const { element, done } = await shown('/projects/a#numune');
    expect(document.activeElement).toBe(element.querySelector('#numune'));
    done();
  });
});

describe('PRO-V1-25 card: the list', () => {
  beforeEach(collect);

  it('is grouped by seller and names both numbers on the button', async () => {
    const { element, done } = await shown();
    const groups = [...element.querySelectorAll('[data-testid="sample-vendor"]')].map(
      (g) => g.textContent,
    );
    expect(groups[0]).toContain('Dokuma Evi');
    expect(groups[0]).toContain('Kumaş 1 · Standart');
    expect(groups[1]).toContain('Parke Ustası');
    expect(sendButton(element).textContent).toBe('2 satıcıdan 3 numune iste');
    done();
  });

  it('"Çıkar" takes one line off, keeps the focus in the list and checks again', async () => {
    const { element, done } = await shown();
    await click(
      element.querySelector('[aria-label="Kumaş 3 · Standart numunesini listeden çıkar"]'),
    );
    expect(readSampleList('u1', 'a').map((i) => i.productId)).toEqual(['p1', 'p2']);
    expect(document.activeElement?.textContent).toBe('Listedeki numuneler');
    expect(element.querySelectorAll('[data-testid="sample-vendor"]')).toHaveLength(1);
    expect(calls('POST', '/preview').at(-1)!.body).toEqual({
      items: [
        { productId: 'p1', variantId: null },
        { productId: 'p2', variantId: null },
      ],
    });
    done();
  });

  it('marks refused lines with the reason, blocks the send and takes them off together', async () => {
    const refused: RefusedSample[] = [
      {
        productId: 'p2',
        variantId: null,
        productName: null,
        vendorName: null,
        reason: 'PRODUCT_UNAVAILABLE',
      },
      {
        productId: 'p3',
        variantId: null,
        productName: 'Kumaş 3',
        vendorName: 'Parke Ustası',
        reason: 'ALREADY_REQUESTED',
      },
    ];
    preview = {
      professional: false,
      vendors: [{ vendorName: 'Dokuma Evi', vendorSlug: 'dokuma', items: [item(1)] }],
      refused,
    };
    const { element, done } = await shown();
    const box = element.querySelector('[data-testid="sample-refused"]')!;
    expect(box.textContent).toContain('Kumaş 2 · Standart'); // the API does not name it: the list still knows
    expect(box.textContent).toContain('Bu ürün artık yayında değil.');
    expect(box.textContent).toContain('Bu numuneyi zaten istedin');
    expect(sendButton(element).disabled).toBe(true);
    await click(buttonByText(box, 'Bunları çıkar'));
    await flush();
    expect(readSampleList('u1', 'a').map((i) => i.productId)).toEqual(['p1']);
    expect(sendButton(element).disabled).toBe(false);
    done();
  });

  it('when the check fails the lines stay, can be removed, and it can be repeated', async () => {
    preview = new Error('network');
    const { element, done } = await shown();
    expect(element.querySelectorAll('[data-testid="sample-unchecked"] li')).toHaveLength(3);
    expect(sendButton(element).disabled).toBe(true);
    preview = {
      professional: false,
      vendors: [
        { vendorName: 'Dokuma Evi', vendorSlug: 'dokuma', items: [item(1), item(2), item(3)] },
      ],
      refused: [],
    };
    await click(buttonByText(element, 'Tekrar dene'));
    await flush();
    expect(sendButton(element).textContent).toBe('1 satıcıdan 3 numune iste');
    done();
  });
});

describe('PRO-V1-25 card: the send', () => {
  beforeEach(collect);

  it('asks for the missing address fields first and sends nothing', async () => {
    const { element, done } = await shown();
    await fill(element, { Adres: ' -- ' });
    await send(element);
    expect(sentBodies()).toEqual([]);
    expect(document.activeElement).toBe(byLabel(element, 'Adres'));
    expect(byLabel(element, 'Adres')!.getAttribute('aria-invalid')).toBe('true');
    expect(byLabel(element, 'Telefon (isteğe bağlı)')!.hasAttribute('aria-invalid')).toBe(false);
    done();
  });

  it('sends list, address and text version once, bound to the account; then list and address are gone', async () => {
    const { element, done } = await shown();
    await fill(element, { 'Telefon (isteğe bağlı)': '0555 000 00 00' });
    await send(element);
    expect(sentBodies()).toEqual([
      {
        requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
        items: [1, 2, 3].map((n) => ({ productId: `p${n}`, variantId: null })),
        address: {
          recipientName: 'Deneme Alıcı',
          phone: '0555 000 00 00',
          addressLine: 'Örnek Mah. 1. Sok. No 2',
          district: 'Çankaya',
          city: 'Ankara',
        },
        noticeVersion: SAMPLE_NOTICE_VERSION,
      },
    ]);
    expect(calls('POST', '/projects/a/sample-requests')[0]!.options.principalScope).toEqual({
      id: 'u1',
      vendorId: undefined,
    });
    expect(readSampleList('u1', 'a')).toEqual([]);
    expect(element.textContent).toContain('Numune talebi 2 satıcıya gönderildi.');
    expect(document.activeElement).toBe(element.querySelector('[data-testid="sample-notice"]'));
    await act(async () => void addToSampleList('u1', 'a', [line(4)]));
    expect(byLabel(element, 'Adres')!.value).toBe('');
    done();
  });

  it('never puts the address into the browser storage', async () => {
    answer = () => refusal(409, 'SAMPLE_DAILY_LIMIT');
    const { element, done } = await shown();
    await fill(element);
    await send(element);
    const kept = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    for (const value of ['Deneme Alıcı', 'Örnek Mah', 'Çankaya', 'Ankara'])
      expect(kept).not.toContain(value);
    done();
  });

  it('the address leaves the memory of the page after a success and when the page is left', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const held = () =>
      JSON.stringify(
        [...client.getMutationCache().getAll(), ...client.getQueryCache().getAll()].map(
          (e) => e.state,
        ),
      );
    const i18n = await testI18n('tr');
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <I18nextProvider i18n={i18n}>
            <MemoryRouter>
              <SampleRequestCard project={project()} />
            </MemoryRouter>
          </I18nextProvider>
        </QueryClientProvider>,
      ),
    );
    await flush();
    await flush();
    await fill(element);
    await send(element);
    expect(readSampleList('u1', 'a')).toEqual([]);
    expect(held()).not.toContain('Örnek Mah');

    answer = () => refusal(409, 'SAMPLE_DAILY_LIMIT');
    collect();
    await flush();
    await fill(element);
    await send(element);
    expect(held()).toContain('Örnek Mah'); // the refused send is still on the screen
    await act(async () => root.unmount());
    await flush();
    expect(held()).not.toContain('Örnek Mah');
    element.remove();
  });

  it('a refused send keeps list and address and says that nothing was sent', async () => {
    answer = () => refusal(409, 'SAMPLE_DAILY_LIMIT');
    const { element, done } = await shown();
    await fill(element);
    await send(element);
    expect(element.querySelector('[role="alert"]')!.textContent).toContain(
      'Hiçbir şey gönderilmedi: 24 saatte',
    );
    expect(readSampleList('u1', 'a')).toHaveLength(3);
    expect(byLabel(element, 'Adres')!.value).toBe('Örnek Mah. 1. Sok. No 2');
    done();
  });

  it('the same samples and address keep their key; a changed list or address gets a new one', async () => {
    answer = () => refusal(429, 'RATE_LIMITED');
    const { element, done } = await shown();
    await fill(element);
    await send(element);
    await send(element);
    await type(byLabel(element, 'Adres'), 'Başka Sok. No 5');
    await send(element);
    await click(
      element.querySelector('[aria-label="Kumaş 3 · Standart numunesini listeden çıkar"]'),
    );
    await flush();
    await send(element);
    const keys = sentBodies().map((b) => b.requestKey);
    expect(keys).toHaveLength(4);
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(3);
    done();
  });

  it('a refused key is not used again', async () => {
    answer = () => refusal(409, 'REQUEST_KEY_REUSED');
    const { element, done } = await shown();
    await fill(element);
    await send(element);
    await send(element);
    const [first, second] = sentBodies().map((b) => b.requestKey);
    expect(second).not.toBe(first);
    done();
  });

  it('when samples became unavailable meanwhile the list shows which', async () => {
    answer = () => {
      preview = {
        professional: false,
        vendors: [{ vendorName: 'Dokuma Evi', vendorSlug: 'dokuma', items: [item(1), item(2)] }],
        refused: [
          { ...line(3), productName: 'Kumaş 3', vendorName: 'Parke Ustası', reason: 'NO_SAMPLES' },
        ],
      };
      return refusal(409, 'SAMPLES_CHANGED');
    };
    const { element, done } = await shown();
    await fill(element);
    await send(element);
    expect(element.querySelector('[data-testid="sample-refused"]')!.textContent).toContain(
      'artık numune gönderilmiyor',
    );
    expect(element.textContent).toContain('Hiçbir şey gönderilmedi: listedeki bazı numuneler');
    done();
  });

  it('no answer but the request arrived: found by its key, the list is emptied', async () => {
    answer = (body) => {
      stored = [request({ requestKey: body.requestKey as string })];
      return new TypeError('Failed to fetch');
    };
    const { element, done } = await shown();
    await fill(element);
    await send(element);
    expect(element.textContent).toContain('Bağlantı koptu ama talebin ulaşmış');
    expect(readSampleList('u1', 'a')).toEqual([]);
    expect(element.querySelectorAll('[data-testid="sample-part"]')).toHaveLength(1);
    done();
  });

  it.each([
    ['a gateway error', () => refusal(504, 'ERROR')],
    ['a broken connection', () => new TypeError('Failed to fetch')],
  ])(
    '%s and the request did not arrive: everything stays and the next try has the same key',
    async (_name, failure) => {
      answer = failure;
      stored = [request()];
      const { element, done } = await shown();
      await fill(element);
      await send(element);
      expect(element.textContent).toContain('Talep ulaşmadı');
      expect(readSampleList('u1', 'a')).toHaveLength(3);
      await send(element);
      const [first, second] = sentBodies().map((b) => b.requestKey);
      expect(second).toBe(first);
      done();
    },
  );

  it('when even the check has no answer it does not claim either', async () => {
    const { element, done } = await shown();
    await fill(element);
    answer = () => {
      stored = new Error('network');
      return new TypeError('Failed to fetch');
    };
    await send(element);
    expect(element.textContent).toContain('aynı talep iki kez gitmez');
    expect(document.activeElement?.textContent).toMatch(/^Bağlantı koptu\./); // the button was disabled meanwhile
    done();
  });

  it('the replay of a cancelled request says that nothing was sent and offers a new one', async () => {
    const cancelled = { closedAt: at, outcome: 'CANCELLED' as SampleOutcome };
    answer = (body) => ({
      ...request({ requestKey: body.requestKey as string, parts: [part('1', cancelled)] }),
      replayed: true,
    });
    const { element, done } = await shown();
    await fill(element);
    await send(element);
    expect(element.textContent).toContain(
      'Hiçbir şey gönderilmedi: bu talep daha önce iptal edilmiş',
    );
    expect(readSampleList('u1', 'a')).toHaveLength(3);
    answer = (body) => ({ ...request({ requestKey: body.requestKey as string }), replayed: false });
    await click(buttonByText(element, 'Yeni talep olarak gönder'));
    await flush();
    const [first, second] = sentBodies().map((b) => b.requestKey);
    expect(second).not.toBe(first);
    expect(readSampleList('u1', 'a')).toEqual([]);
    done();
  });

  it('cancelling the request a lost send belonged to renews the key', async () => {
    const { element, done } = await shown();
    await fill(element);
    answer = (body) => {
      stored = new Error('network');
      lost = request({ requestKey: body.requestKey as string });
      return new TypeError('Failed to fetch');
    };
    let lost = request();
    await send(element);
    stored = [lost];
    // The load error of the sent requests offers a repeat; the lost request is there.
    await click(
      [...element.querySelectorAll('button')]
        .filter((b) => b.textContent === 'Tekrar dene')
        .at(-1)!,
    );
    await flush();
    await click(buttonByText(element, 'İptal et'));
    await click(buttonByText(element, 'Evet, iptal et'));
    await flush();
    answer = (body) => ({ ...request({ requestKey: body.requestKey as string }), replayed: false });
    await send(element);
    const [first, second] = sentBodies().map((b) => b.requestKey);
    expect(second).not.toBe(first);
    done();
  });

  it('an outdated text asks for a reload', async () => {
    answer = () => refusal(409, 'NOTICE_OUTDATED');
    const { element, done } = await shown();
    await fill(element);
    await send(element);
    expect(buttonByText(element, 'Sayfayı yenile')).not.toBeNull();
    expect(readSampleList('u1', 'a').map(sampleLineKey)).toHaveLength(3);
    done();
  });

  it('samples added in another tab while it is on its way stay on the list', async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    answer = async (body) => {
      await wait;
      return { ...request({ requestKey: body.requestKey as string }), replayed: false };
    };
    const { element, done } = await shown();
    await fill(element);
    await click(sendButton(element));
    expect(byLabel(element, 'Adres')!.closest('fieldset')!.disabled).toBe(true);
    await act(async () => void addToSampleList('u1', 'a', [line(9)]));
    release();
    await flush();
    await flush();
    expect(readSampleList('u1', 'a').map((i) => i.productId)).toEqual(['p9']);
    done();
  });
});

describe('PRO-V1-25 card: sent requests', () => {
  it.each([
    [null, 'Satıcıda'],
    ['SENT', 'Gönderildi'],
    ['DECLINED', 'Satıcı gönderemiyor'],
    ['VENDOR_CLOSED', 'Satıcı kapattı'],
    ['CANCELLED', 'İptal edildi'],
    ['RESTRICTED', 'Yazışma kısıtlandı'],
    ['EXPIRED', 'Süresi doldu'],
  ] as const)('state %s reads "%s"', async (outcome, text) => {
    stored = [request({ parts: [part('1', { outcome, closedAt: outcome && at })] })];
    const { element, done } = await shown();
    expect(element.querySelector('[data-testid="sample-state"]')!.textContent).toBe(text);
    expect(buttonByText(element, 'İptal et') !== null).toBe(outcome === null);
    expect(element.querySelector('a[href="/messages/t-1"]')).not.toBeNull();
    done();
  });

  it('an open request of a store that is unavailable says so and can be cancelled', async () => {
    stored = [request({ parts: [part('1', { vendorAvailable: false })] })];
    const { element, done } = await shown();
    expect(element.textContent).toContain('Mağaza şu anda kullanılamıyor');
    expect(buttonByText(element, 'İptal et')).not.toBeNull();
    done();
  });

  it('"İptal et" asks first; "Vazgeç" cancels nothing and gives the focus back', async () => {
    stored = [request()];
    const { element, done } = await shown();
    await click(buttonByText(element, 'İptal et'));
    expect(element.textContent).toContain(
      'Mağaza 1 satıcısına giden numune talebi iptal edilsin mi?',
    );
    await click(buttonByText(element, 'Vazgeç'));
    expect(calls('POST', '/cancel')).toHaveLength(0);
    expect(document.activeElement).toBe(buttonByText(element, 'İptal et'));
    await click(buttonByText(element, 'İptal et'));
    stored = [request({ parts: [part('1', { outcome: 'CANCELLED', closedAt: at })] })];
    await click(buttonByText(element, 'Evet, iptal et'));
    await flush();
    expect(calls('POST', '/sample-requests/1/cancel')).toHaveLength(1);
    expect(element.textContent).toContain('İptal edildi');
    expect(document.activeElement).toBe(element.querySelector('[data-testid="sample-notice"]'));
    done();
  });

  it('a second cancel in a row gives the focus to the message again', async () => {
    stored = [request({ parts: [part('1'), part('2')] })];
    const { element, done } = await shown();
    const notice = () => element.querySelector('[data-testid="sample-notice"]');
    for (const parts of [
      [part('1', { outcome: 'CANCELLED', closedAt: at }), part('2')],
      [
        part('1', { outcome: 'CANCELLED', closedAt: at }),
        part('2', { outcome: 'CANCELLED', closedAt: at }),
      ],
    ]) {
      await click(buttonByText(element, 'İptal et'));
      stored = [request({ parts })];
      await click(buttonByText(element, 'Evet, iptal et'));
      await flush();
      expect(notice()).not.toBeNull();
      expect(document.activeElement).toBe(notice());
    }
    done();
  });

  it('a cancel that failed gives the focus back to the button', async () => {
    stored = [request()];
    state.handler = ((call: Call) =>
      call.path.endsWith('/cancel') ? refusal(500, 'INTERNAL') : base(call)) as (
      call: unknown,
    ) => unknown;
    const { element, done } = await shown();
    await click(buttonByText(element, 'İptal et'));
    await click(buttonByText(element, 'Evet, iptal et'));
    await flush();
    expect(buttonByText(element, 'Evet, iptal et')).toBeNull();
    expect(document.activeElement).toBe(buttonByText(element, 'İptal et'));
    done();
  });

  it('a request the store closed meanwhile shows its new state', async () => {
    stored = [request()];
    state.handler = ((call: Call) => {
      if (!call.path.endsWith('/cancel')) return base(call);
      stored = [request({ parts: [part('1', { outcome: 'SENT', closedAt: at })] })];
      return refusal(409, 'SAMPLE_REQUEST_CLOSED');
    }) as (call: unknown) => unknown;
    const { element, done } = await shown();
    await click(buttonByText(element, 'İptal et'));
    await click(buttonByText(element, 'Evet, iptal et'));
    await flush();
    expect(element.textContent).toContain('Bu talep zaten kapanmış.');
    // Its button is gone: the focus is on the message.
    expect(document.activeElement?.textContent).toBe('Bu talep zaten kapanmış.');
    expect(element.querySelector('[data-testid="sample-state"]')!.textContent).toBe('Gönderildi');
    done();
  });

  it('a failed load offers a repeat and leaves the form usable', async () => {
    collect();
    stored = new Error('network');
    const { element, done } = await shown();
    expect(element.textContent).toContain('Gönderilen numune talepleri yüklenemedi.');
    expect(sendButton(element).disabled).toBe(false);
    stored = [request()];
    await click(buttonByText(element, 'Tekrar dene'));
    await flush();
    expect(element.querySelectorAll('[data-testid="sample-part"]')).toHaveLength(1);
    done();
  });
});

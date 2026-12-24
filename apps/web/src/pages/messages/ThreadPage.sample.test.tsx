// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { flush, mount } from '../../buildings/testkit';
import type { SampleView } from '../../messaging/messaging.api';
import { ThreadPage } from './ThreadPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => undefined;

const state = vi.hoisted(() => ({ sample: null as unknown }));
const at = '2026-12-20T09:00:00.000Z';
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async () => ({
    thread: {
      id: 't1',
      status: 'OPEN',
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
      sampleRequest: state.sample !== null,
    },
    messages: [],
    sample: state.sample,
  }),
}));
const sample: SampleView = {
  items: [
    {
      productId: 'p1',
      variantId: null,
      productName: 'Keten kumaş',
      variantName: 'Gri',
      sku: null,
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
  expiresAt: at,
  closedAt: null,
  outcome: null,
  hasAddress: true,
};

it.each([
  [null, 'Satıcıda'],
  ['SENT', 'Gönderildi'],
] as const)(
  'PRO-V1-25: the designer sees the samples and their state (%s) in the conversation',
  async (outcome, text) => {
    state.sample = { ...sample, outcome, closedAt: outcome && at };
    const { element, done } = await mount(
      [{ path: '/messages/:id', Component: () => <ThreadPage scope="user" /> }],
      '/messages/t1',
      'tr',
    );
    await flush();
    const strip = element.querySelector('[data-testid="thread-sample"]')!;
    expect(strip.textContent).toBe(`Numune talebi${text}Keten kumaş · Gri, Meşe parke`);
    done();
  },
);

it('PRO-V1-25: other conversations have no such strip', async () => {
  state.sample = null;
  const { element, done } = await mount(
    [{ path: '/messages/:id', Component: () => <ThreadPage scope="user" /> }],
    '/messages/t1',
    'tr',
  );
  await flush();
  expect(element.querySelector('[data-testid="thread-sample"]')).toBeNull();
  done();
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import type * as ReactI18next from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { meQueryKey, type Me } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import type { AssistantPanel } from '../../assistant/Assistant';
import { useAiStore, resetAiStoreForTests } from '../ai/ai.store';
import { buildReview } from '../ai/aiReview';
import { fixture, loadFixture, productsById, proposalOf } from '../ai/aiTestKit';
import { useEditorStore } from '../editor.store';
import { useAiPanelStore } from './ai-panel.store';
import { AiPanel } from './AiPanel';

/**
 * Case R35 (P0 mobile) — fast jsdom behavioral baseline for AiPanel + AiReview.
 * Layout / viewport / keyboard measurements live in `apps/web/e2e/ai-review-r35.spec.ts`
 * (real Chromium via Playwright); this suite pins the non-layout state and focus contracts.
 */

const mocks = vi.hoisted(() => ({ wide: false }));
vi.mock('../../lib/useMediaQuery', () => ({ useMediaQuery: () => mocks.wide }));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryNameBySlug: () => (slug: string | null | undefined) => slug ?? '',
}));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { resolvedLanguage: 'tr', language: 'tr' },
  }),
}));
vi.mock('../../assistant/Assistant', () => ({
  Assistant: ({ panel }: { panel: AssistantPanel }) => (
    <div data-testid="r35-assistant-stub" data-view={panel.view}>
      {panel.view === 'chat' && <div role="log">Odayı tasarla.</div>}
      <textarea id="assistant-input" aria-label="assistant-input" />
    </div>
  ),
}));
vi.mock('../sheets/Sheet', () => ({
  Sheet: ({
    children,
    title,
    onClose,
  }: {
    children: ReactNode;
    title: string;
    onClose: () => void;
  }) => (
    <section role="dialog" aria-label={title} data-testid="r35-phone-sheet">
      <button type="button" aria-label="phone-close" onClick={onClose}>
        Close
      </button>
      {children}
    </section>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;

function mountReviewPanel() {
  const proposal = proposalOf();
  proposal.band = null;
  proposal.warnings = [{ code: 'LAYOUT_QUALITY_FLOOR', itemIds: [] }];
  const products = productsById();
  const review = buildReview({
    proposal,
    current: fixture.request.scene,
    room: fixture.room,
    allowMove: false,
    products,
  });

  useAiStore.setState({
    designId: fixture.designId,
    phase: 'review',
    proposal,
    productsStatus: 'ready',
    review,
    previewScene: proposal.scene,
    previewValidation: { issues: [] } as never,
    previewError: null,
    suggestionUnsafe: false,
  });
  useAiPanelStore.setState({
    view: 'proposal',
    intent: null,
    blockedPlacement: null,
    inlinePlacement: false,
  });

  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AiPanel onClose={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  mocks.wide = false;
  resetAiStoreForTests();
  useAuthStore.setState({
    principal: { id: 'r35-user', role: 'END_USER', email: 'r35@test.local' },
  });
  loadFixture();
  useEditorStore.setState({ sheet: 'ai', sheetSnap: 'full' });
  useAiPanelStore.setState({
    view: 'chat',
    intent: null,
    blockedPlacement: null,
    inlinePlacement: false,
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData<Me>(meQueryKey, {
    id: 'r35-user',
    email: 'r35@test.local',
    name: 'R35 Test',
    role: 'END_USER',
    emailVerified: true,
    onboardingSeen: true,
    locale: 'tr',
    createdAt: '2026-01-01T00:00:00.000Z',
    vendor: null,
    entitlements: {
      plan: { id: 'p-pro', code: 'pro', name: 'Pro', period: 'MONTHLY' },
      rooms: { used: 1, limit: 64 },
      designs: { used: 1, limit: 64 },
      placementsPerDesign: { used: 1, limit: 64 },
      captureEnabled: false,
      aiEnabled: true,
      credits: {
        plan: { limit: 50, used: 4, remaining: 46, periodStart: '', periodEnd: '' },
        promo: 0,
        addon: 0,
        total: 46,
      },
      modes: ['auto', 'fast'],
      variantsEnabled: true,
    },
    consents: [],
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetAiStoreForTests();
  vi.restoreAllMocks();
});

function mountChatPanel() {
  useAiPanelStore.setState({
    view: 'chat',
    intent: null,
    blockedPlacement: null,
    inlinePlacement: false,
  });

  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AiPanel onClose={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

function findProposalStripDiscardButton(): HTMLButtonElement | null {
  return (
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="ai-panel-proposal-strip"] button',
      ),
    ].find((b) => b.textContent === 'editor.aiPanel.discard') ?? null
  );
}

function findFooterDiscardConfirmButton(): HTMLButtonElement | null {
  return (
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="ai-footer"] [role="status"] button',
      ),
    ].find((b) => b.textContent === 'editor.ai.discard') ?? null
  );
}

describe('Case R35 behavioral baseline (jsdom)', () => {
  it('R35 passing baseline: AiReview renders injected LAYOUT_QUALITY_FLOOR warning, price basis (ai-total), and enabled Apply button', () => {
    mountReviewPanel();
    const apply = document.querySelector<HTMLButtonElement>('[data-testid="ai-apply"]');
    const warning = document.querySelector<HTMLElement>('[data-testid="ai-quality-floor"]');
    const total = document.querySelector<HTMLElement>('[data-testid="ai-total"]');
    expect(apply).not.toBeNull();
    expect(apply?.disabled).toBe(false);
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain('editor.ai.warnings.LAYOUT_QUALITY_FLOOR');
    expect(total).not.toBeNull();
    expect(total?.textContent).toContain('editor.ai.totals.proposedOnly');
  });

  it('R35 preconditions: ProposalStrip discard and AiReview discard/confirm controls exist in review view', () => {
    mountReviewPanel();
    const stripCancel = findProposalStripDiscardButton();
    expect(stripCancel).not.toBeNull();

    const discard = document.querySelector<HTMLButtonElement>('[data-testid="ai-discard"]');
    expect(discard).not.toBeNull();
    act(() => discard?.click());

    const confirm = findFooterDiscardConfirmButton();
    expect(confirm).not.toBeNull();
  });

  it('R35 preconditions: chat Back button exists and can receive focus before clicking', () => {
    mountChatPanel();
    const back = document.querySelector<HTMLButtonElement>('[aria-label="editor.aiPanel.back"]');
    expect(back).not.toBeNull();
    back?.focus();
    expect(document.activeElement).toBe(back);
  });

  // Case R35: ProposalStrip Cancel calls `panel.show('home')`, leaving the chat thread (`view === 'home'`).
  // Guard: returning early if the control is missing causes `it.fails` to fail loudly instead of passing on a TypeError.
  it.fails('R35 gap: ProposalStrip Cancel keeps the user in the chat thread', () => {
    mountReviewPanel();
    const stripCancel = findProposalStripDiscardButton();
    if (!stripCancel) return;
    act(() => stripCancel.click());
    expect(useAiPanelStore.getState().view).toBe('chat');
  });

  // Case R35: AiReview footer Cancel (`ai-discard` -> confirm) calls `ai.discard()`, resetting phase to
  // `'idle'` while leaving `view === 'proposal'` (renders AiForm instead of returning to `'chat'`).
  it.fails('R35 gap: AiReview footer Cancel returns to the chat thread instead of AiForm', () => {
    mountReviewPanel();
    const discard = document.querySelector<HTMLButtonElement>('[data-testid="ai-discard"]');
    if (!discard) return;
    act(() => discard.click());
    const confirm = findFooterDiscardConfirmButton();
    if (!confirm) return;
    act(() => confirm.click());
    expect(useAiPanelStore.getState().view).toBe('chat');
  });

  // Case R35: Clicking the hero Back button (`editor.aiPanel.back`) switches `view` from `'chat'` to `'home'`,
  // unmounting the Back button and dropping `document.activeElement` to `document.body`.
  it.fails(
    'R35 gap: clicking Back from chat keeps focus inside the panel instead of document.body',
    () => {
      mountChatPanel();
      const back = document.querySelector<HTMLButtonElement>('[aria-label="editor.aiPanel.back"]');
      if (!back) return;
      back.focus();
      if (document.activeElement !== back) return;
      act(() => back.click());
      expect(document.activeElement).not.toBe(document.body);
    },
  );
});

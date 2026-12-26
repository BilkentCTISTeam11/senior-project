// @vitest-environment jsdom
/** Task 73: the price pill says the design is over budget without opening the sheet. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CostSummary } from '@keyif/scene-engine';
import type * as ReactRouter from 'react-router';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { EditorShell } from '../EditorShell';
import { guestProducts, guestRoom, guestScene, worldItems } from '../guests.fixtures';
import { writeBudget } from './budget';

const shell = vi.hoisted(() => ({ total: 500 }));
vi.mock('@react-three/fiber', async () => (await import('../../test-r3f-viewer')).fiberMock);
vi.mock('@react-three/drei', async () => (await import('../../test-r3f-viewer')).dreiMock);
vi.mock('react-router', async (importOriginal) => ({ ...(await importOriginal<typeof ReactRouter>()), useNavigate: () => vi.fn(), Link: ({ children }: { children?: React.ReactNode }) => <a href="/plans">{children}</a> }));
vi.mock('../three/Viewport', () => ({ Viewport: () => <canvas /> }));
vi.mock('../sheets/CostSheet', () => ({
  CostSheet: () => null,
  useCostSummary: () => null,
  useShellCost: () => ({ total: shell.total, currency: 'TRY', vendors: [], lines: [], surfaceLines: [], configuredLines: [], unpriced: [], itemCount: 0 }) as CostSummary,
  CostSummaryProvider: ({ children }: { children: React.ReactNode }) => children,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let root: Root;
let host: HTMLDivElement;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function render(readOnly = false) {
  useEditorStore.getState().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(worldItems()), products: guestProducts, readOnly });
  const i18n = await testI18n('tr');
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nextProvider i18n={i18n}>
          <EditorShell topBar={<header />} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  window.localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('price pill over budget (task 73)', () => {
  it('marks the pill and names the overrun, and clears with the budget', async () => {
    await render();
    expect(q('budget-over-mark')).toBeNull();
    act(() => writeBudget('d', 400));
    expect(q('budget-over-mark')!.querySelector('svg')).not.toBeNull();
    expect(q('running-total')!.getAttribute('aria-label')).toContain('Bütçe ₺100 aşıldı');
    act(() => writeBudget('d', 500));
    expect(q('budget-over-mark')).toBeNull();
    expect(q('running-total')!.getAttribute('aria-label')).not.toContain('aşıldı');
  });

  it('says nothing on a shared or read-only view', async () => {
    writeBudget('d', 1);
    await render(true);
    expect(q('budget-over-mark')).toBeNull();
    expect(q('running-total')!.getAttribute('aria-label')).not.toContain('aşıldı');
  });
});

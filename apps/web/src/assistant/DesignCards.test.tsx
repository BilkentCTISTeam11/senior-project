// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { DesignCards } from './DesignCards';
import { useAuthStore } from '../auth/auth.store';
import { useEditorStore } from '../editor/editor.store';
import { useAiPanelStore } from '../editor/ai-panel/ai-panel.store';
import type { Placement } from './chat.api';
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const designId = '019a1122-1234-7123-8123-123456789abc';
const productId = '019a1122-1234-7123-8123-123456789abd';
let locationKey = '';
function Location() { const location = useLocation(); useEffect(() => { locationKey = location.key; }); return null; }
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => { act(() => root?.unmount()); host?.remove(); useAiPanelStore.setState({ view: 'home', intent: null, blockedPlacement: null }); vi.restoreAllMocks(); });
it.each(['rearrange', 'replace', 'place'] as const)('queues an editor %s card without navigation or execution before confirmation', async (kind) => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  const product = { id: productId, slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'Vendor', category: 'sofa', dimsCm: {}, colours: [], styleTags: [], image: null };
  const placement: Placement = kind === 'replace' ? { kind, designId, itemId: 'target', product } : kind === 'place' ? { kind, designId, products: [product] } : { kind, designId, products: [], note: 'Keep the doorway clear' };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/editor/${designId}`]}><Location /><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter>));
  const before = locationKey;
  expect(useAiPanelStore.getState().intent).toBeNull();
  await act(async () => host!.querySelector('button')!.click());
  expect(locationKey).toBe(before);
  expect(useAiPanelStore.getState().intent?.value).toMatchObject({ kind, designId, userId: 'u' });
  expect(useAiPanelStore.getState().view).toBe('proposal');
});
it('maps a targeted rearrange card to an intent carrying only the named item ids', async () => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  const placement: Placement = { kind: 'rearrange', designId, products: [], note: 'next to the other armchair', moveItemIds: ['item-a'], moveReferenceItemId: 'item-b' };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/editor/${designId}`]}><Location /><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter>));
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'rearrange', designId, userId: 'u', note: 'next to the other armchair', moveItemIds: ['item-a'], moveReferenceItemId: 'item-b' });
});

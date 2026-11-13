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
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const designId = '019a1122-1234-7123-8123-123456789abc';
const productId = '019a1122-1234-7123-8123-123456789abd';
let locationKey = '';
function Location() { const location = useLocation(); useEffect(() => { locationKey = location.key; }); return null; }
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => { act(() => root?.unmount()); host?.remove(); useAiPanelStore.setState({ view: 'home', intent: null, blockedPlacement: null, replaceOutcomes: {} }); vi.restoreAllMocks(); });
it.each(['rearrange', 'replace', 'place'] as const)('queues an editor %s card without navigation or execution before confirmation', async (kind) => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  useAiPanelStore.setState({ view: 'chat' });
  const product = { id: productId, slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'Vendor', category: 'sofa', dimsCm: {}, colours: [], styleTags: [], image: null };
  const placement: Placement = kind === 'replace' ? { kind, designId, itemId: 'target', product } : kind === 'place' ? { kind, designId, products: [product] } : { kind, designId, products: [], note: 'Keep the doorway clear' };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/editor/${designId}`]}><Location /><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter>));
  const before = locationKey;
  expect(useAiPanelStore.getState().intent).toBeNull();
  await act(async () => host!.querySelector('button')!.click());
  expect(locationKey).toBe(before);
  expect(useAiPanelStore.getState().intent?.value).toMatchObject({ kind, designId, userId: 'u' });
  // Only the intents that need the proposal form open it; a replace is applied in place and the user stays in the chat.
  expect(useAiPanelStore.getState().view).toBe(kind === 'replace' ? 'chat' : 'proposal');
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
const render = async (placement: Placement) => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/editor/${designId}`]}><Location /><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter>));
};
it('wall-finish card shows the paint and its wall scope, applies nothing, and queues a wall_finish intent only on click', async () => {
  const placement: Placement = { kind: 'wall_finish', designId, walls: [1, 2, 3, 4], allWalls: true, requestedHex: '#1f4d2b', paint: { source: 'product', productId, slug: 'cam', name: 'İç Cephe Boyası – Çam Yeşili', vendor: 'Boyacı', image: null, hex: '#3a5a47', key: 'wall/paint-forest', deltaE: 9.4 } };
  await render(placement);
  const before = locationKey;
  expect(host!.textContent).toContain('İç Cephe Boyası – Çam Yeşili'); expect(host!.textContent).toContain('assistant.design.wallFinishAll'); expect(host!.textContent).toContain('Boyacı');
  expect(host!.textContent).toContain('assistant.design.wallFinishClose'); // a different shade than asked: told so
  expect((host!.querySelector('[data-testid="wall-finish-swatch"]') as HTMLElement).style.backgroundColor).toBe('rgb(58, 90, 71)');
  expect((host!.querySelector('[data-testid="wall-finish-requested"]') as HTMLElement).style.backgroundColor).toBe('rgb(31, 77, 43)');
  expect(useAiPanelStore.getState().intent).toBeNull(); expect(useEditorStore.getState().scene).toEqual(emptyScene('r'));
  useAiPanelStore.setState({ view: 'chat' });
  await act(async () => host!.querySelector('button')!.click());
  expect(locationKey).toBe(before); expect(useAiPanelStore.getState().view).toBe('chat'); // applied directly: the user stays in the chat
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'wall_finish', designId, userId: 'u', walls: [1, 2, 3, 4], allWalls: true, paint: { source: 'product', productId, key: 'wall/paint-forest' } });
  expect(useEditorStore.getState().scene).toEqual(emptyScene('r')); // the card never edits the design itself
});
it('library wall-finish card names the editor paint, lists wall numbers and hides the close-match note for an exact colour', async () => {
  await render({ kind: 'wall_finish', designId, walls: [2, 4], allWalls: false, requestedHex: '#2f4a3a', paint: { source: 'library', key: 'wall/paint-forest', hex: '#2f4a3a', deltaE: 0 } });
  expect(host!.textContent).toContain('editor.materials.paintForest'); expect(host!.textContent).toContain('assistant.design.wallFinishWalls');
  expect(host!.textContent).not.toContain('assistant.design.wallFinishClose'); expect(host!.querySelector('[data-testid="wall-finish-requested"]')).toBeNull();
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toMatchObject({ kind: 'wall_finish', walls: [2, 4], allWalls: false, paint: { source: 'library', key: 'wall/paint-forest' } });
});
it('rejects a malformed wall-finish payload from the stream', async () => {
  const { parsePlacement } = await import('./DesignCards');
  const good = { kind: 'wall_finish', designId, walls: [1], allWalls: false, requestedHex: null, paint: { source: 'library', key: 'wall/paint-forest', hex: '#2f4a3a', deltaE: 0 } };
  expect(parsePlacement(good)).toEqual(good);
  expect(parsePlacement({ ...good, walls: [] })).toBeUndefined(); expect(parsePlacement({ ...good, paint: { source: 'library', key: 'x', hex: 'red', deltaE: 0 } })).toBeUndefined();
  expect(parsePlacement({ ...good, designId: 'nope' })).toBeUndefined();
});

const openingPlacement = (extra: object = {}): Placement => ({ kind: 'opening_product', designId, opening: { id: 'win-1', type: 'WINDOW', wallNumber: 2, widthCm: 140, heightCm: 120, sillCm: 90 },
  product: { id: productId, slug: 'pvc', name: 'PVC window', price: 10, currency: 'TRY', vendor: 'V', category: 'pencere', dimsCm: {}, colours: [], styleTags: [], image: null }, fit: 'fits', sillKeptCm: 90, ...extra }) as Placement;
it('opening-product card names the opening and product, applies nothing, and queues an opening_product intent only on click', async () => {
  await render(openingPlacement({ replaces: 'Old window' }));
  useAiPanelStore.setState({ view: 'chat' });
  const before = locationKey;
  expect(host!.textContent).toContain('PVC window'); expect(host!.textContent).toContain('assistant.design.openingOnWall'); expect(host!.textContent).toContain('140 × 120 cm'); expect(host!.textContent).toContain('assistant.design.openingReplaces');
  expect(host!.querySelector('[data-testid="opening-fit"]')!.textContent).toBe('assistant.design.openingFits'); expect(host!.textContent).toContain('assistant.design.openingSillKept');
  expect(useAiPanelStore.getState().intent).toBeNull(); expect(useEditorStore.getState().scene).toEqual(emptyScene('r'));
  await act(async () => host!.querySelector('button')!.click());
  expect(locationKey).toBe(before);
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'opening_product', designId, userId: 'u', openingId: 'win-1', productId });
  expect(useAiPanelStore.getState().view).toBe('chat'); expect(useEditorStore.getState().scene).toEqual(emptyScene('r')); // applied directly: no proposal form
});
it('opening-product card says the opening is resized, and a door sets its sill; an interior wall opening has no wall number', async () => {
  await render(openingPlacement({ fit: 'resize', resizeTo: { widthCm: 180, heightCm: 120 }, sillKeptCm: undefined, sillSetCm: 5, opening: { id: 'sd-1', type: 'DOOR', wallNumber: null, widthCm: 90, heightCm: 205, sillCm: 0 } }));
  expect(host!.querySelector('[data-testid="opening-fit"]')!.textContent).toBe('assistant.design.openingResize');
  expect(host!.textContent).toContain('assistant.design.openingSillSet'); expect(host!.textContent).toContain('assistant.design.openingInterior'); expect(host!.textContent).not.toContain('assistant.design.openingSillKept');
});
it('a malformed opening-product card is dropped, never rendered as a different card', async () => {
  const { parsePlacement } = await import('./DesignCards');
  expect(parsePlacement(openingPlacement())).toBeDefined();
  expect(parsePlacement({ ...openingPlacement(), fit: 'maybe' })).toBeUndefined();
  expect(parsePlacement({ ...openingPlacement(), opening: { id: 'x', type: 'OPENING', wallNumber: 1, widthCm: 1, heightCm: 1, sillCm: 0 } })).toBeUndefined();
});

it('opening-product card states the resize even for a within-tolerance fit (the opening still changes by a few cm)', async () => {
  await render(openingPlacement({ fit: 'fits', resizeTo: { widthCm: 93, heightCm: 120 } }));
  expect(host!.querySelector('[data-testid="opening-fit"]')!.textContent).toBe('assistant.design.openingResize');
});
it('keeps the optional current-item facts of a replace card, and drops a card whose current block is malformed', async () => {
  const { parsePlacement } = await import('./DesignCards');
  const product = { id: productId, slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'Vendor', category: 'sofa', dimsCm: {}, colours: [], styleTags: [], image: null };
  const good = { kind: 'replace', designId, itemId: 'a', product, itemName: 'Old', current: { price: 5, currency: 'TRY', dimsCm: { width: 80, depth: 60, height: 70 } } };
  expect(parsePlacement(good)).toEqual(good);
  const { current: _current, ...legacy } = good;
  expect(parsePlacement(legacy)).toEqual(legacy);
  expect(parsePlacement({ ...good, current: { price: -1 } })).toBeUndefined();
});
